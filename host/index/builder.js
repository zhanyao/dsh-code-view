/**
 * Background Java index builder: scan roots, parse changed files, write the
 * symbol store. Incremental by (size, mtime); removed files are pruned.
 *
 * Parsing runs in `worker_threads` (one chunk per worker) when the pending set
 * is large; the main thread only writes SQLite batches. Small rebuilds stay on
 * the main thread to avoid worker startup cost.
 */

import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import { cpus } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { Worker } from 'node:worker_threads'
import { parseConfigFile, isConfigFile } from '../config-files.js'
import { parseMapperXml } from '../java/mapper-xml.js'
import { parseJava } from '../java/parser.js'

const MAX_FILES = 200_000
const WORKER_FILE = new URL('./parser-worker.js', import.meta.url)

function hashBuffer(buffer) {
  return createHash('blake2b512').update(buffer).digest().subarray(0, 32)
}

function hashText(text) {
  return hashBuffer(Buffer.from(String(text ?? ''), 'utf8'))
}

function decode(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    try {
      return new TextDecoder('gbk', { fatal: true }).decode(buffer)
    } catch {
      return buffer.toString('latin1')
    }
  }
}

async function collectJavaFiles(roots, exclude) {
  const paths = []
  const walk = async dir => {
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (exclude.has(entry.name)) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
        continue
      }
      if (entry.isSymbolicLink()) continue
      if (!entry.name.endsWith('.java')) continue
      paths.push(full)
      if (paths.length >= MAX_FILES) return
    }
  }
  for (const root of roots) await walk(root)
  // Stat in parallel: cold filesystems (antivirus, network drives) make the
  // sequential version the dominant cost of a scan.
  const found = []
  const CONCURRENCY = 100
  for (let index = 0; index < paths.length; index += CONCURRENCY) {
    const chunk = paths.slice(index, index + CONCURRENCY)
    const stats = await Promise.all(chunk.map(candidate => fs.stat(candidate).catch(() => null)))
    stats.forEach((stat, offset) => {
      if (stat && stat.isFile()) found.push({
        path: chunk[offset],
        size: stat.size,
        mtime: Math.floor(stat.mtimeMs),
        ctime: Math.floor(stat.ctimeMs),
        ino: String(stat.ino || ''),
      })
    })
  }
  return found
}

async function collectXmlFiles(roots, exclude) {
  const paths = []
  const walk = async dir => {
    let entries
    try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (exclude.has(entry.name)) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) { await walk(full); continue }
      if (entry.isSymbolicLink()) continue
      if (!/\.xml$/i.test(entry.name)) continue
      paths.push(full)
    }
  }
  for (const root of roots) await walk(root)
  const found = []
  const CONCURRENCY = 100
  for (let index = 0; index < paths.length; index += CONCURRENCY) {
    const chunk = paths.slice(index, index + CONCURRENCY)
    const stats = await Promise.all(chunk.map(candidate => fs.stat(candidate).catch(() => null)))
    stats.forEach((stat, offset) => {
      if (stat && stat.isFile() && stat.size <= 4 * 1024 * 1024) found.push({
        path: chunk[offset], size: stat.size, mtime: Math.floor(stat.mtimeMs),
        ctime: Math.floor(stat.ctimeMs), ino: String(stat.ino || ''),
      })
    })
  }
  return found
}
async function collectConfigFiles(roots, exclude) {
  const paths = []
  const walk = async dir => {
    let entries
    try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (exclude.has(entry.name)) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) { await walk(full); continue }
      if (entry.isSymbolicLink()) continue
      if (!isConfigFile(entry.name)) continue
      paths.push(full)
    }
  }
  for (const root of roots) await walk(root)
  const found = []
  for (const path of paths) {
    try {
      const stat = await fs.stat(path)
      if (stat.isFile() && stat.size <= 2 * 1024 * 1024) found.push({
        path, size: stat.size, mtime: Math.floor(stat.mtimeMs),
        ctime: Math.floor(stat.ctimeMs), ino: String(stat.ino || ''),
      })
    } catch { /* vanished */ }
  }
  return found
}

export function createBuilder({ roots, exclude, store, log, onIndexFinish }) {
  const progress = {
    state: 'idle',
    phase: 'idle',
    full: false,
    done: 0,
    total: 0,
    parsed: 0,
    removed: 0,
    startedAt: 0,
    finishedAt: 0,
    error: null,
    generation: 0,
    workers: 0,
  }
  let running = null
  let stopped = false
  let lastFinished = 0
  let knownPaths = new Set()
  let bulkContent = false
  const contentQueue = []

  const fullWarmup = () => process.env.DSH_CODE_VIEW_WARMUP === 'always'
  const workers = new Set()

  function writeEntry(entry, parsed, text = '', hash = null) {
    const rel = relative(roots[0], entry.path).split(sep).join('/')
    const meta = {
      hash: hash || (text ? hashText(text) : null),
      ctime: entry.ctime,
      ino: entry.ino,
      deferContent: bulkContent,
    }
    store.writeFile(entry.path, rel, entry.size, entry.mtime, parsed, true, knownPaths.has(entry.path), text, meta)
    if (bulkContent && text) contentQueue.push({ path: entry.path, kind: 'java', text, meta })
    progress.parsed += 1
  }

  async function indexInline(list) {
    // Small transactions plus a yield between them: the index build is
    // background work and must not hold the event loop long enough to make the
    // page stutter (SQLite calls are synchronous).
    const COMMIT_EVERY = 150
    let batch = 0
    store.begin()
    try {
      for (const entry of list) {
        if (stopped) break
        try {
          const buffer = await fs.readFile(entry.path)
          const text = decode(buffer)
          const parsed = parseJava(text)
          writeEntry(entry, parsed, text, hashBuffer(buffer))
          batch += 1
          if (batch >= COMMIT_EVERY) {
            store.commit()
            store.begin()
            batch = 0
            await new Promise(resolve => setImmediate(resolve))
          }
        } catch (error) {
          log('index file failed', entry.path, error?.message)
        }
        progress.done += 1
        if (progress.done % 25 === 0) await new Promise(resolve => setImmediate(resolve))
      }
      store.commit()
    } catch (error) {
      store.rollback()
      throw error
    }
  }

  async function indexWithWorkers(list) {
    const count = Math.min(6, Math.max(2, (cpus()?.length || 4) - 1))
    progress.workers = count
    const chunks = Array.from({ length: count }, () => [])
    list.forEach((entry, index) => chunks[index % count].push(entry))
    let chain = Promise.resolve()
    let failure = null

    await Promise.all(chunks.map(chunk => new Promise(resolvePromise => {
      if (chunk.length === 0) { resolvePromise(); return }
      const worker = new Worker(WORKER_FILE)
      workers.add(worker)
      const finish = () => {
        workers.delete(worker)
        // A worker keeps its message listener (and the process) alive after it
        // has delivered everything; terminate it once its chunk is done.
        try { void worker.terminate() } catch { /* already gone */ }
        resolvePromise()
      }
      worker.on('message', message => {
        if (failure) return
        if (message?.type === 'batch') {
          chain = chain.then(async () => {
            if (stopped) return
            store.begin()
            try {
              for (const result of message.results) {
                progress.done += 1
                if (result.parsed) writeEntry(result, result.parsed, result.text, result.hash)
              }
              store.commit()
            } catch (error) {
              store.rollback()
              throw error
            }
            // Let pending HTTP requests and timers run between batches.
            await new Promise(resolve => setImmediate(resolve))
          }).catch(error => {
            failure = error
            try { worker.terminate() } catch { /* already gone */ }
            finish()
          })
        } else if (message?.type === 'done') {
          chain.then(finish).catch(error => {
            failure = error
            finish()
          })
        }
      })
      worker.on('error', error => {
        failure = failure || error
        finish()
      })
      worker.on('exit', finish)
      worker.postMessage({ type: 'start', files: chunk, batchSize: 80 })
    })))

    await chain
    progress.workers = 0
    if (failure) throw failure
  }

  async function index(rootFiles) {
    const known = new Map()
    for (const row of store.statements.allFiles.all()) known.set(row.path, row)
    knownPaths = new Set(known.keys())
    const seen = new Set()
    const pending = []
    // A schema bump asks for a full re-parse while the old rows stay readable.
    const forced = typeof store.getMeta === 'function' && store.getMeta('needsFullReparse') === '1'
    for (const entry of rootFiles) {
      seen.add(entry.path)
      const previous = known.get(entry.path)
      if (forced || !previous || !previous.hash
        || previous.size !== entry.size || previous.mtime !== entry.mtime
        || String(previous.ctime || '') !== String(entry.ctime || '')
        || String(previous.ino || '') !== String(entry.ino || '')) pending.push(entry)
    }
    progress.total = rootFiles.length
    progress.done = forced ? 0 : rootFiles.length - pending.length
    progress.parsed = 0
    progress.removed = 0
    progress.full = forced
    progress.phase = 'java'
    progress.state = 'building'
    progress.startedAt = Date.now()
    progress.error = null

    if (pending.length > 0) {
      const useWorkers = pending.length >= 400 && process.env.DSH_CODE_VIEW_WORKERS !== '0'
      if (useWorkers) {
        try {
          await indexWithWorkers(pending)
        } catch (error) {
          log('worker indexing failed, finishing inline', error)
          await indexInline(pending.filter(entry => !known.has(entry.path)))
        }
      } else {
        await indexInline(pending)
      }
    }

    for (const [path, row] of known) {
      if (!seen.has(path)) {
        store.removeFile(row.id)
        progress.removed += 1
      }
    }

    await indexXml()
    await indexConfigFiles()
    await indexMarkdownFiles()
    if (bulkContent && contentQueue.length > 0) {
      try { store.writeContentBulk(contentQueue) } finally { contentQueue.length = 0 }
    }
    // Deleted config/Markdown/SQL files must not keep answering content search.
    try { progress.contentPruned = store.pruneContent() } catch { progress.contentPruned = 0 }
    if (progress.parsed > 0 || progress.removed > 0) {
      try { progress.docsFts = store.rebuildDocs() } catch { progress.docsFts = false }
      try { store.rebuildCsr() } catch { /* CSR cache is optional */ }
    }

    // The whole tree has been re-parsed, so the next run can skip unchanged files.
    if (forced && !stopped) store.setMeta('needsFullReparse', '0')

    store.setMeta('indexedAt', String(Date.now()))
    store.setMeta('scanAt', String(Date.now()))
    store.setMeta('roots', roots.join('|'))
    progress.phase = 'ready'
    progress.state = 'ready'
    progress.finishedAt = Date.now()
    // Refresh SQLite planner statistics without a full ANALYZE.
    try { store.db.exec('PRAGMA optimize') } catch { /* optional */ }
    // First queries after a rebuild would otherwise read the fresh pages from
    // disk one by one; a sequential pass is far cheaper.
    if (typeof store.warm === 'function') {
      try { progress.warmupBytes = store.warm() } catch { /* optional */ }
    }
  }

  async function indexXml() {
    progress.phase = 'xml'
    const known = new Map()
    for (const row of store.statements.allXmlFiles.all()) known.set(row.path, row)
    const seen = new Set()
    const pending = []
    const forced = typeof store.getMeta === 'function' && store.getMeta('needsFullReparse') === '1'
    const xmlEntries = await collectXmlFiles(roots, exclude)
    for (const entry of xmlEntries) {
      seen.add(entry.path)
      const previous = known.get(entry.path)
      if (forced || !previous || previous.size !== entry.size || previous.mtime !== entry.mtime) pending.push(entry)
    }
    progress.xmlTotal = seen.size
    progress.xmlParsed = 0
    // Parse every mapper XML so a statement can inherit tables from an `<sql>`
    // fragment in another file of the same namespace (or a qualified `ns.id`).
    const parsedXml = []
    for (const entry of xmlEntries) {
      if (stopped) break
      try {
        const source = decode(await fs.readFile(entry.path))
        parsedXml.push({ entry, parsed: parseMapperXml(source), source })
      } catch (error) {
        log('mapper xml failed', entry.path, error?.message)
      }
    }
    const fragments = new Map()
    for (const { parsed } of parsedXml) {
      for (const fragment of parsed.fragments || []) {
        const key = (parsed.namespace || '') + '#' + fragment.id
        const previous = fragments.get(key)
        fragments.set(key, {
          tables: [...new Set([...(previous?.tables || []), ...(fragment.tables || [])])],
          includes: [...(previous?.includes || []), ...(fragment.includes || [])],
        })
      }
    }
    const resolveRef = (namespace, id, depth = 0, trail = new Set()) => {
      if (depth > 5) return []
      const key = namespace + '#' + id
      if (trail.has(key)) return []
      trail.add(key)
      const fragment = fragments.get(key)
      if (!fragment) return []
      const tables = new Set(fragment.tables)
      for (const include of fragment.includes) {
        const at = include.lastIndexOf('.')
        const nextNs = at > 0 ? include.slice(0, at) : namespace
        const nextId = at > 0 ? include.slice(at + 1) : include
        for (const table of resolveRef(nextNs, nextId, depth + 1, trail)) tables.add(table)
      }
      return [...tables]
    }
    for (const { entry, parsed, source } of parsedXml) {
      if (stopped) break
      for (const statement of parsed.statements || []) {
        const tables = new Set(statement.tables || [])
        for (const include of statement.includes || []) {
          const at = include.lastIndexOf('.')
          const refNs = at > 0 ? include.slice(0, at) : (parsed.namespace || '')
          const refId = at > 0 ? include.slice(at + 1) : include
          for (const table of resolveRef(refNs, refId)) tables.add(table)
        }
        statement.tables = [...tables]
      }
      try {
        const meta = { hash: hashText(source), ctime: entry.ctime, ino: entry.ino, deferContent: bulkContent }
        store.writeXmlFile(entry.path, entry.size, entry.mtime, parsed, source, meta)
        if (bulkContent) contentQueue.push({ path: entry.path, kind: 'xml', text: source, meta })
      } catch (error) {
        log('mapper xml failed', entry.path, error?.message)
      }
      progress.xmlParsed += 1
      if (progress.xmlParsed % 50 === 0) await new Promise(resolve => setImmediate(resolve))
    }
    for (const [path, row] of known) {
      if (!seen.has(path)) store.removeXmlFile(row.id, path)
    }
  }
  async function indexConfigFiles() {
    progress.phase = 'config'
    const rows = []
    for (const entry of await collectConfigFiles(roots, exclude)) {
      if (stopped) break
      try {
        const buffer = await fs.readFile(entry.path)
        const text = decode(buffer)
        for (const row of parseConfigFile(entry.path, text)) rows.push({ ...row, path: entry.path })
        const meta = {
          size: entry.size, mtime: entry.mtime, ctime: entry.ctime, ino: entry.ino, hash: hashBuffer(buffer),
        }
        if (bulkContent) contentQueue.push({ path: entry.path, kind: 'config', text, meta })
        else store.writeContentFile(entry.path, 'config', text, meta)
        progress.configFiles = (progress.configFiles || 0) + 1
      } catch (error) {
        log('config file failed', entry.path, error?.message)
      }
    }
    store.writeConfigFiles(rows)
  }

  /**
   * Markdown is reading material too: index the repository docs so content
   * search covers README/设计文档, not just Java and mapper XML. Bounded so a
   * docs-heavy repository cannot dominate a build.
   */
  async function indexMarkdownFiles() {
    progress.phase = 'markdown'
    const MAX_FILES = 800
    const MAX_BYTES = 512 * 1024
    let count = 0
    let sqlCount = 0
    for (const root of roots) {
      const stack = [{ dir: root, depth: 0 }]
      while (stack.length > 0 && count < MAX_FILES && !stopped) {
        const { dir, depth } = stack.pop()
        let entries = []
        try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { continue }
        for (const entry of entries) {
          if (stopped || count >= MAX_FILES) break
          if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.dsh-code-view') continue
          const full = join(dir, entry.name)
          if (entry.isDirectory()) {
            if (depth < 8) stack.push({ dir: full, depth: depth + 1 })
          } else if (/\.(md|markdown|sql)$/i.test(entry.name)) {
            try {
              const stat = await fs.stat(full)
              const buffer = await fs.readFile(full)
              let text = decode(buffer)
              if (text.length > MAX_BYTES) text = text.slice(0, MAX_BYTES)
              const sql = /\.sql$/i.test(entry.name)
              const meta = {
                size: stat.size, mtime: Math.floor(stat.mtimeMs),
                ctime: Math.floor(stat.ctimeMs), ino: String(stat.ino || ''), hash: hashBuffer(buffer),
              }
              if (bulkContent) contentQueue.push({ path: full, kind: sql ? 'sql' : 'markdown', text, meta })
              else store.writeContentFile(full, sql ? 'sql' : 'markdown', text, meta)
              count += 1
              if (sql) sqlCount += 1
            } catch { /* skip unreadable docs */ }
          }
        }
      }
    }
    progress.markdownFiles = count
    progress.sqlFiles = sqlCount
  }

  /**
   * Re-parse one file after it changed on disk (editor save, agent edit).
   * Keeps the index fresh without rescanning the whole tree; deleting the file
   * removes its rows. XML/config changes are left to a normal incremental run.
   */
  async function reindexFile(filePath) {
    // A build owns the connection's transaction; let its next pass pick the file
    // up instead of opening a nested transaction.
    if (running) return { ok: false, reason: 'building' }
    let normalized = resolve(filePath)
    const root = roots.map(item => resolve(item)).find(item => normalized === item || normalized.toLowerCase().startsWith(item.toLowerCase() + sep))
    if (!root) {
      // Windows CI temp directories mix 8.3 short names and long names; match
      // canonical paths and re-spell the file into the registered root's form so
      // the row keys agree with the build.
      const canonical = async value => { try { return await fs.realpath(value) } catch { return resolve(value) } }
      const canonicalFile = await canonical(normalized)
      for (const candidate of roots.map(item => resolve(item))) {
        const canonicalRoot = await canonical(candidate)
        if (canonicalFile === canonicalRoot || canonicalFile.toLowerCase().startsWith(canonicalRoot.toLowerCase() + sep)) {
          normalized = join(candidate, relative(canonicalRoot, canonicalFile))
          return reindexFile(normalized)
        }
      }
      return { ok: false, reason: 'outside-root' }
    }
    let stat = null
    try { stat = await fs.stat(normalized) } catch { stat = null }

    if (!stat || !stat.isFile()) {
      const row = store.statements.fileByPath.get(normalized)
      if (row) {
      store.removeFile(row.id)
      } else if (store.removeXmlByPath(normalized)) {
        // XML content and mapper rows are gone with the file.
      } else if (store.statements.contentFileByPath.get(normalized)) {
        store.removeContent(normalized)
      } else {
        return { ok: false, reason: 'missing' }
      }
      try { store.rebuildDocs() } catch { /* optional */ }
      progress.removed += 1
      try { store.clearCsr() } catch { /* optional */ }
      return { ok: true, removed: true }
    }

    const ext = normalized.slice(normalized.lastIndexOf('.') + 1).toLowerCase()
    if (ext !== 'java') {
      const ctime = Math.floor(stat.ctimeMs)
      const ino = String(stat.ino || '')
      const buffer = await fs.readFile(normalized)
      const text = decode(buffer)
      const hash = hashBuffer(buffer)
      if (ext === 'xml') {
        const parsed = parseMapperXml(text)
        store.writeXmlFile(normalized, stat.size, Math.floor(stat.mtimeMs), parsed, text, { hash, ctime, ino })
        progress.parsed += 1
        try { store.clearCsr() } catch { /* optional */ }
        return { ok: true, parsed: true, hash }
      }
      const kind = ext === 'md' || ext === 'markdown' ? 'markdown' : ext === 'sql' ? 'sql' : isConfigFile(normalized) ? 'config' : ''
      if (!kind) return { ok: false, reason: 'unsupported' }
      store.writeContentFile(normalized, kind, text, {
        size: stat.size, mtime: Math.floor(stat.mtimeMs), ctime, ino, hash,
      })
      progress.parsed += 1
      try { store.clearCsr() } catch { /* optional */ }
      return { ok: true, parsed: true, hash }
    }

    try {
      const ctime = Math.floor(stat.ctimeMs)
      const ino = String(stat.ino || '')
      const existing = store.statements.fileByPath.get(normalized)
      // The fast path is metadata only. ctime/ino catch a same-size, same-mtime
      // rewrite that size/mtime alone would miss.
      if (existing && existing.hash
        && existing.size === stat.size
        && existing.mtime === Math.floor(stat.mtimeMs)
        && String(existing.ctime || '') === String(ctime)
        && String(existing.ino || '') === ino) {
        return { ok: true, skipped: true, unchanged: true }
      }
      const buffer = await fs.readFile(normalized)
      const text = decode(buffer)
      const hash = hashBuffer(buffer)
      const parsed = parseJava(text)
      const rel = relative(root, normalized).split(sep).join('/')
      const existed = Boolean(existing)
      store.writeFile(normalized, rel, stat.size, Math.floor(stat.mtimeMs), parsed, false, existed, text, {
        hash, ctime, ino,
      })
      try { store.clearCsr() } catch { /* optional */ }
      try { store.rebuildDocs() } catch { /* optional */ }
      progress.parsed += 1
      progress.finishedAt = Date.now()
      return { ok: true, parsed: true, hash }
    } catch (error) {
      log('reindex file failed', normalized, error?.message)
      return { ok: false, reason: String(error?.message || error) }
    }
  }

  async function run(options = {}) {
    if (running) return running
    const forcedFull = options.full === true || store.getMeta('needsFullReparse') === '1'
    running = (async () => {
      progress.generation += 1
      try { store.db.exec('PRAGMA synchronous = OFF') } catch { /* optional */ }
      if (options.full) {
        // Rebuild in place instead of deleting first: the previous rows stay
        // readable while every file is re-parsed and overwritten, so a full
        // refresh has no "no index" window either.
        store.setMeta('needsFullReparse', '1')
      }
      try {
        bulkContent = forcedFull || store.stats().files === 0
        const files = await collectJavaFiles(roots, exclude)
        await index(files)
      } catch (error) {
        progress.state = 'error'
        progress.phase = 'error'
        progress.error = String(error?.message || error)
        log('index build failed', error)
      } finally {
        try { store.db.exec('PRAGMA synchronous = NORMAL') } catch { /* optional */ }
        // A full rebuild rewrites every row; incremental builds grow the FTS
        // segments. Compact on a full pass immediately, otherwise defer a quiet
        // `optimize` + `VACUUM` until the build counter/time threshold trips.
        let builds = 0
        try { builds = store.noteBuild ? store.noteBuild() : 0 } catch { builds = 0 }
        const needs = !progress.error && (forcedFull || (builds > 0 && store.needsReclaim && store.needsReclaim()))
        if (needs && forcedFull) {
          try { progress.vacuumed = store.reclaim() } catch { progress.vacuumed = false }
        } else if (needs) {
          const timer = setTimeout(() => {
            if (stopped || running) return
            try { store.reclaim() } catch { /* best effort */ }
          }, 30_000)
          if (timer && typeof timer.unref === 'function') timer.unref()
        }
        lastFinished = Date.now()
        bulkContent = false
        running = null
        if (!progress.error) {
          try { store.checkpoint?.() } catch { /* active readers keep the WAL */ }
        }
        if (typeof onIndexFinish === 'function') {
          try { void onIndexFinish(progress) } catch { /* export must not break indexing */ }
        }
      }
    })()
    return running
  }

  return {
    progress,
    run,
    reindexFile,
    ensure(full = false) {
      if (running || stopped) return
      if (full || Date.now() - lastFinished > 60_000) void run({ full })
    },
    /** Background warm-up: skip when a recent scan already covered this root. */
    autoStart() {
      if (running || stopped) return
      let needsFullReparse = false
      try { needsFullReparse = store.getMeta('needsFullReparse') === '1' } catch { /* optional */ }
      const scanAt = Number(store.getMeta('scanAt') || 0)
      const stats = store.stats()
      if (!needsFullReparse && !fullWarmup() && stats.files > 0 && Date.now() - scanAt < 10 * 60_000) return
      void run({ full: needsFullReparse })
    },
    stop() {
      stopped = true
      for (const worker of workers) {
        try { worker.terminate() } catch { /* already gone */ }
      }
      workers.clear()
    },
    status() {
      let needsFullReparse = false
      try { needsFullReparse = store.getMeta('needsFullReparse') === '1' } catch { /* optional */ }
      const elapsedMs = progress.startedAt ? (progress.finishedAt || Date.now()) - progress.startedAt : 0
      return { ...progress, needsFullReparse, elapsedMs, stats: store.stats() }
    },
  }
}
