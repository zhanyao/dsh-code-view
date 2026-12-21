/**
 * Host half of dsh-code-view.
 *
 * Loaded through a cache-busted dynamic import from index.js, so editing this
 * file (or any host module) hot-reloads the routes without restarting DSH.
 *
 * Everything is read-only. The plugin starts with no project root: the user
 * picks a directory from the page, and the choice persists under DSH_HOME.
 */

import { promises as fs, readFileSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { createBuilder } from './index/builder.js'
import { createQuery } from './index/query.js'
import { openStore } from './index/store.js'
import { createReport } from './report.js'
import { gitCommitDiff, gitDiff, gitLog, gitStatus } from './git.js'
import { createJavacService, findModuleRoot } from './javac/engine.js'
import { exportIndexDocuments } from './index/export.js'
import { prepareStateDirectory } from './index/compat.js'
import { installAgentSkill } from './skill.js'
import { CODE_VIEW_PROMPT } from './instructions.js'
import { installCodeViewNudge } from './nudge.js'
import { registerAgentTools, workingSetSnapshot } from './agent-tools.js'
import { installCodeFirstGuard } from './enforce.js'
import { defineInJavaScript } from './js-define.js'

/** Bumped on every behaviour change; surfaced by /code-view/ping. */
export const HOST_VERSION = 4

const DEFAULT_EXCLUDE = ['target', 'logs', 'archives', 'node_modules', '.git', '.idea', '.dsh-code-view']
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024
const MAX_ENTRIES = 4000
const MAX_PAGE_LINES = 8000

const isWindows = process.platform === 'win32'

function normalizeRoots(config) {
  const raw = Array.isArray(config?.roots) ? config.roots.filter(value => typeof value === 'string' && value.trim() !== '') : []
  return raw.map(value => resolve(String(value)))
}

function normalizeExclude(config) {
  const raw = Array.isArray(config?.exclude) ? config.exclude : DEFAULT_EXCLUDE
  const set = new Set(raw.filter(value => typeof value === 'string' && value !== ''))
  set.add('.dsh-code-view')
  return set
}

function normalizeMaxBytes(config) {
  const value = Number(config?.maxFileBytes)
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_MAX_BYTES
}

function configDirectory(config) {
  if (typeof config?.configDir === 'string' && config.configDir.trim() !== '') return resolve(config.configDir)
  return join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'code-view')
}

function indexDirectory(config, roots) {
  if (typeof config?.indexDir === 'string' && config.indexDir.trim() !== '') return resolve(config.indexDir)
  const first = Array.isArray(roots) ? roots.find(value => typeof value === 'string' && value.trim() !== '') : ''
  if (first) return join(resolve(first), '.dsh-code-view', 'index')
  return join(configDirectory(config), 'index')
}

function rootsFile(config) {
  return join(configDirectory(config), 'roots.json')
}

function readPersistedRoots(config) {
  try {
    const parsed = JSON.parse(readFileSync(rootsFile(config), 'utf8'))
    if (Array.isArray(parsed?.roots)) return parsed.roots.filter(value => typeof value === 'string' && value.trim() !== '')
  } catch {
    // No saved choice yet.
  }
  return []
}

async function persistRoots(config, roots) {
  try {
    await fs.writeFile(rootsFile(config), JSON.stringify({ roots }, null, 2) + '\n', 'utf8')
  } catch {
    // The choice still lives for this process.
  }
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  })
  res.end(payload)
}

function sendError(res, status, code, message) {
  sendJson(res, status, { ok: false, error: { code, message } })
}

function deny(reason) {
  const error = new Error(reason)
  error.code = 'forbidden'
  return error
}

function sameOrigin(req) {
  const origin = req.headers.origin
  if (typeof origin !== 'string' || origin === '') return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

let trustFence = null

function guard(req, res, method) {
  if (trustFence) {
    try {
      const rejection = trustFence(req)
      if (rejection !== undefined) {
        res.statusCode = rejection
        res.end()
        return false
      }
    } catch { /* trust fence unavailable: the header and origin checks below still apply */ }
  }
  if (method !== undefined && req.method !== method) {
    sendError(res, 405, 'method-not-allowed', `${method} only`)
    return false
  }
  if (req.headers['x-dsh-code-view'] !== '1') {
    sendError(res, 403, 'forbidden', 'missing x-dsh-code-view header')
    return false
  }
  if (!sameOrigin(req)) {
    sendError(res, 403, 'forbidden', 'cross-origin request')
    return false
  }
  return true
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) {
        rejectPromise(Object.assign(new Error('body too large'), { code: 'too-large' }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')))
    req.on('error', rejectPromise)
  })
}

async function readJson(req) {
  const text = await readBody(req)
  if (text.trim() === '') return {}
  try {
    return JSON.parse(text)
  } catch {
    throw Object.assign(new Error('invalid JSON body'), { code: 'bad-request' })
  }
}

function isInside(root, candidate) {
  const a = isWindows ? root.toLowerCase() : root
  const b = isWindows ? candidate.toLowerCase() : candidate
  return b === a || b.startsWith(a + sep)
}

async function resolveTarget(roots, requested) {
  if (!roots || roots.length === 0) throw Object.assign(new Error('no project root selected'), { code: 'no-root' })
  if (typeof requested !== 'string' || requested.trim() === '') throw Object.assign(new Error('path required'), { code: 'bad-request' })
  const absolute = resolve(requested)
  if (!roots.some(root => isInside(root, absolute))) throw deny('path outside configured roots')
  let real = absolute
  try {
    real = await fs.realpath(absolute)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  if (!roots.some(root => isInside(root, real))) throw deny('path outside configured roots')
  return real
}

function errorStatus(error) {
  if (error?.code === 'forbidden') return 403
  if (error?.code === 'bad-request') return 400
  if (error?.code === 'no-root') return 409
  if (error?.code === 'ENOENT') return 404
  if (error?.code === 'too-large') return 413
  return 500
}

async function readBuild(dir) {
  try {
    const text = await fs.readFile(join(dir, 'build.json'), 'utf8')
    const parsed = JSON.parse(text)
    return typeof parsed?.build === 'string' ? parsed.build : 'unknown'
  } catch {
    return 'unknown'
  }
}

async function listDirectory(state, requested) {
  const dir = requested ? await resolveTarget(state.roots, requested) : state.roots[0]
  const info = await fs.stat(dir)
  if (!info.isDirectory()) throw Object.assign(new Error('not a directory'), { code: 'bad-request' })
  const dirents = await fs.readdir(dir, { withFileTypes: true })
  const entries = []
  for (const dirent of dirents) {
    if (state.exclude.has(dirent.name)) continue
    const full = join(dir, dirent.name)
    let isDir = dirent.isDirectory()
    let size
    if (dirent.isSymbolicLink()) {
      try {
        const target = await fs.stat(full)
        isDir = target.isDirectory()
        size = isDir ? undefined : target.size
      } catch {
        continue
      }
    }
    entries.push({ name: dirent.name, path: full, dir: isDir, size })
    if (entries.length >= MAX_ENTRIES) break
  }
  entries.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1))
  return { path: dir, name: basename(dir), entries, truncated: entries.length >= MAX_ENTRIES }
}

function decodeText(buffer) {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buffer), encoding: 'utf-8' }
  } catch {
    try {
      return { text: new TextDecoder('gbk', { fatal: true }).decode(buffer), encoding: 'gbk' }
    } catch {
      return { text: buffer.toString('latin1'), encoding: 'latin1' }
    }
  }
}

async function readTextFile(state, requested, offset, limit) {
  const file = await resolveTarget(state.roots, requested)
  const info = await fs.stat(file)
  if (!info.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'bad-request' })
  if (info.size > state.maxFileBytes) throw Object.assign(new Error(`file larger than ${state.maxFileBytes} bytes`), { code: 'too-large' })
  const buffer = await fs.readFile(file)
  if (buffer.subarray(0, 8192).includes(0)) {
    return { path: file, name: basename(file), encoding: 'binary', offset: 1, lines: [], totalLines: 0, bytes: info.size, mtime: Math.floor(info.mtimeMs), eof: true, binary: true }
  }
  const { text, encoding } = decodeText(buffer)
  const lines = text.split(/\r\n|\r|\n/)
  const first = Math.max(1, Math.floor(Number(offset) || 1))
  const size = Math.min(MAX_PAGE_LINES, Math.max(1, Math.floor(Number(limit) || MAX_PAGE_LINES)))
  const start = first - 1
  const page = lines.slice(start, start + size)
  return { path: file, name: basename(file), encoding, offset: first, lines: page, totalLines: lines.length, bytes: info.size, mtime: Math.floor(info.mtimeMs), eof: start + page.length >= lines.length }
}

/** Directory listing for the in-app folder picker (directories only, any location). */
async function browseDirectories(requested) {
  if (typeof requested !== 'string' || requested.trim() === '') {
    const entries = [{ name: '主目录', path: homedir(), dir: true }]
    if (isWindows) {
      for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
        const root = letter + ':\\'
        try { await fs.access(root); entries.push({ name: root, path: root, dir: true }) } catch { /* absent drive */ }
      }
    } else {
      entries.push({ name: '/', path: '/', dir: true })
    }
    return { path: '', parent: null, entries }
  }
  const dir = resolve(requested)
  const info = await fs.stat(dir)
  if (!info.isDirectory()) throw Object.assign(new Error('not a directory'), { code: 'bad-request' })
  const dirents = await fs.readdir(dir, { withFileTypes: true })
  const entries = []
  for (const dirent of dirents) {
    if (!dirent.isDirectory()) continue
    if (dirent.name === 'node_modules' || dirent.name.startsWith('.')) continue
    entries.push({ name: dirent.name, path: join(dir, dirent.name), dir: true })
    if (entries.length >= 1000) break
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  const parent = dirname(dir)
  return { path: dir, parent: parent === dir ? '' : parent, entries }
}

function pluginVersionOf(dir) {
  try { return String(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version || '') } catch { return '' }
}

/**
 * Create the index session for one root list (null when there is no root).
 *
 * The index is refreshed explicitly (open, "refresh index", `code_sync`,
 * `code_status { refresh: true }`, or tooling/index.mjs), not by watching the
 * tree: a recursive fs.watch on a large repository costs handles and wakeups for
 * every build output and editor temp file.
 */
/**
 * A query-layer failure renames the index to `<db>.broken-<timestamp>` before a
 * clean rebuild. Those copies can be hundreds of MB and older code never
 * removed them, so startup prunes them and a successful recovery deletes its
 * own backup. The index is reproducible from source; the backup only protects a
 * recovery that is still in progress.
 */
function pruneBrokenIndexes(indexDir, log) {
  let names = []
  try { names = readdirSync(indexDir) } catch { return 0 }
  let removed = 0
  for (const name of names) {
    if (!/\.broken-\d+(?:-(?:wal|shm))?$/.test(name)) continue
    const file = join(indexDir, name)
    try {
      const bytes = statSync(file).size
      unlinkSync(file)
      removed += 1
      log(`removed stale index backup ${name} (${Math.round(bytes / 1048576)} MB)`)
    } catch { /* a host may still hold the sidecar; retry next start */ }
  }
  return removed
}

async function createSession({ roots, exclude, indexDir, log, onIndexFinish, pluginVersion }) {
  if (roots.length === 0) return null
  await prepareStateDirectory({ root: roots[0], stateDir: dirname(indexDir), pluginVersion, log })
  pruneBrokenIndexes(indexDir, log)
  let store = openStore(indexDir, roots)
  let builder = createBuilder({ roots, exclude, store, log, onIndexFinish })
  let query = null
  try {
    query = createQuery({ store, log })
  } catch (error) {
    // A pre-calls index (or a half-written database) makes the query layer
    // throw at prepare time. Move it aside and start a clean one instead of
    // keeping a session that can never answer: the builder then fills it.
    log('query init failed; replacing the index database', error)
    const broken = store.file
    try { store.close() } catch { /* verbose */ }
    try { renameSync(broken, broken + '.broken-' + Date.now()) } catch { /* verbose */ }
    store = openStore(indexDir, roots)
    builder = createBuilder({ roots, exclude, store, log, onIndexFinish })
    query = createQuery({ store, log })
    try {
      for (const suffix of ['', '-wal', '-shm']) {
        try { unlinkSync(broken + suffix) } catch { /* sidecars may be held */ }
      }
      log('removed recovered index backup ' + basename(broken))
    } catch { /* recovered backup cleanup is best effort */ }
  }
  const timer = setTimeout(() => builder.autoStart(), 2500)
  return {
    store,
    builder,
    query,
    roots,
    dispose() {
      clearTimeout(timer)
      builder.stop()
      store.close()
    },
  }
}

export async function createApp({ ctx, config, version, dir }) {
  trustFence = req => ctx.connection.requestRejection(req)
  const configured = normalizeRoots(config)
  const persisted = readPersistedRoots(config)
  const initialRoots = configured.length > 0 ? configured : persisted
  const exclude = normalizeExclude(config)
  const maxFileBytes = normalizeMaxBytes(config)
  const state = { roots: [...initialRoots], exclude, maxFileBytes }
  const log = (...args) => {
    try { ctx.logger?.warn?.(...args) } catch { /* logging is best effort */ }
  }
  const disposers = []
  void installAgentSkill({ log })
  let autoExportDocs = config?.exportDocs === true
  const pluginVersion = pluginVersionOf(dir)
  let session = null
  let sessionOpening = null
  let openAttempts = 0
  // The index is opened in the background: the page can list and read files
  // immediately, and the index-backed features show "starting" until ready.
  const openSession = roots => {
    const targets = [...roots]
    openAttempts += 1
    sessionOpening = (async () => {
      if (targets.length === 0) { session = null; return null }
      const attempt = openAttempts
      let timer = null
      try {
        // A wedged open (locked database, slow disk) must not leave the session
        // pending forever; the request path waits at most 8 s on this promise.
        const created = await Promise.race([
          createSession({ roots: targets, exclude, indexDir: indexDirectory(config, targets), log, pluginVersion, onIndexFinish: () => { if (autoExportDocs) void exportDocs() } }),
          new Promise(resolve => { timer = setTimeout(() => resolve(null), 20000) }),
        ]).finally(() => { if (timer) clearTimeout(timer) })
        if (!created) {
          log('session open timed out after 20 s')
          // One delayed retry: a transient lock usually clears by then.
          if (attempt === openAttempts) {
            setTimeout(() => { if (!session && openAttempts === attempt) void openSession(state.roots) }, 5000)
          }
          return null
        }
        // Roots changed while opening: drop the stale session instead of showing it.
        if (state.roots.join('|') !== targets.join('|')) {
          try { created?.dispose() } catch { /* already gone */ }
          return null
        }
        session = created
        return created
      } catch (error) {
        log('session open failed: %s', error?.message)
        return null
      }
    })()
    return sessionOpening
  }
  void openSession(state.roots)
  const javac = createJavacService({ dir, indexDir: indexDirectory(config, state.roots), log })
  // Background freshness: an incremental scan on a timer, never on the request
  // path. Files whose size/mtime did not change are skipped, and a build that is
  // already running is left alone. 0 disables the timer (manual refresh only).
  const rawRefresh = Number(config?.indexRefreshMinutes)
  const refreshMinutes = Number.isFinite(rawRefresh) ? Math.max(0, Math.min(120, rawRefresh)) : 5
  const refreshJob = () => {
    if (!session || !session.builder || typeof session.builder.run !== 'function') return
    const state = session.builder.status()
    if (state && state.state === 'building') return
    void Promise.resolve(session.builder.run({})).catch(error => log('scheduled refresh failed: %s', error?.message))
  }
  let refreshTimer = null
  const scheduleRefresh = minutes => {
    if (refreshTimer) clearInterval(refreshTimer)
    refreshTimer = minutes > 0 ? setInterval(refreshJob, minutes * 60_000) : null
    if (refreshTimer && typeof refreshTimer.unref === 'function') refreshTimer.unref()
  }
  scheduleRefresh(refreshMinutes)
  const exportDocs = async () => {
    if (!session || !session.store || !state.roots[0]) return
    try {
      await exportIndexDocuments({ db: session.store.db, root: state.roots[0], log, format: config?.docFormat, splitThreshold: config?.docSplitThreshold })
    } catch (error) {
      log('index document export failed: %s', error?.message)
    }
  }
  // User settings edited from the page; they override the bundle config and are
  // stored under DSH_HOME so a plugin update does not lose them.
  const settingsFile = join(configDirectory(config), 'settings.json')
  const settings = {
    exclude: [...exclude],
    indexRefreshMinutes: refreshMinutes,
    exportDocs: autoExportDocs,
    agentInstructions: config?.agentInstructions !== false,
    agentNudges: config?.agentNudges !== false,
    enforceCodeFirst: config?.enforceCodeFirst !== false,
  }
  const applyExclude = list => {
    const next = new Set(list)
    // Never index the plugin's own state directory, even when the user clears
    // every exclusion in the settings page.
    next.add('.dsh-code-view')
    state.exclude = next
    exclude.clear()
    for (const item of next) exclude.add(item)
  }
  try {
    const stored = JSON.parse(await fs.readFile(settingsFile, 'utf8'))
    if (Array.isArray(stored.exclude)) {
      const list = stored.exclude.filter(item => typeof item === 'string' && item.trim() !== '').slice(0, 50)
      settings.exclude = list
      applyExclude(list)
    }
    if (Number.isFinite(Number(stored.indexRefreshMinutes))) {
      settings.indexRefreshMinutes = Math.max(0, Math.min(120, Number(stored.indexRefreshMinutes)))
      scheduleRefresh(settings.indexRefreshMinutes)
    }
    if (typeof stored.exportDocs === 'boolean') {
      settings.exportDocs = stored.exportDocs
      autoExportDocs = stored.exportDocs
    }
    if (typeof stored.agentInstructions === 'boolean') settings.agentInstructions = stored.agentInstructions
    if (typeof stored.agentNudges === 'boolean') settings.agentNudges = stored.agentNudges
    if (typeof stored.enforceCodeFirst === 'boolean') settings.enforceCodeFirst = stored.enforceCodeFirst
  } catch { /* defaults until the first save */ }
  const persistSettings = async () => {
    await fs.writeFile(settingsFile, JSON.stringify(settings, null, 2) + '\n', 'utf8')
  }

  // Local-only report data: tool calls and estimated avoided reads. Kept in a
  // separate database so index rebuilds/VACUUM never touch it.
  const report = createReport({ file: join(configDirectory(config), 'report.db'), log })
  const reportToolCall = entry => {
    let rootPath = ''
    try {
      // Prefer the selected index root. The session cwd can be a parent
      // workspace (e.g. haitun-AI vs haitun-AI-server/backend-ai-server) and
      // would otherwise scatter the report across unrelated roots.
      if (state.roots[0]) rootPath = resolve(state.roots[0])
      else {
        const cwd = entry?.exec?.agent?.session?.header?.cwd
        if (typeof cwd === 'string' && cwd.trim() !== '') rootPath = resolve(cwd)
      }
    } catch { /* keep the configured root */ }
    const sessionId = entry?.exec?.agent?.session?.id || entry?.exec?.agent?.session?.header?.id || ''
    report.record({ ...entry, root: rootPath, sessionId, source: entry?.exec?.agent ? 'agent' : 'ui' })
  }
  // Native tools (pwsh/read/grep/edit/...) are recorded too, so the report
  // reflects the agent's real call volume. Only code_* calls carry a read
  // baseline; native calls count toward calls/tokens but never toward savings.
  const recordNativeTool = async (exec, next) => {
    const started = Date.now()
    const name = String(exec?.name || '')
    const measurement = !exec?.agent || !name || name.startsWith('code_') ? null : { started }
    try {
      const result = await next()
      if (measurement) {
        try {
          const content = result && Array.isArray(result.content) ? result.content : []
          const text = content.map(block => (block && block.type === 'text' ? block.text || '' : '')).join('\n')
          let rootPath = ''
          try {
            if (state.roots[0]) rootPath = resolve(state.roots[0])
            else {
              const cwd = exec?.agent?.session?.header?.cwd
              if (typeof cwd === 'string' && cwd.trim() !== '') rootPath = resolve(cwd)
            }
          } catch { /* configured root fallback */ }
          const sessionId = exec?.agent?.session?.id || exec?.agent?.session?.header?.id || ''
          report.record({
            name,
            args: exec?.arguments || {},
            value: null,
            text,
            ms: Math.max(0, Date.now() - started),
            ok: !(result && (result.isError === true || result.error)),
            root: rootPath,
            sessionId,
            source: 'agent',
          })
        } catch (error) {
          log('native tool telemetry failed: %s', error?.message)
        }
      }
      return result
    } catch (error) {
      if (measurement) {
        try {
          report.record({
            name,
            args: exec?.arguments || {},
            value: null,
            text: String(error && error.message || error),
            ms: Math.max(0, Date.now() - started),
            ok: false,
            root: state.roots[0] ? resolve(state.roots[0]) : '',
            sessionId: exec?.agent?.session?.id || exec?.agent?.session?.header?.id || '',
            source: 'agent',
          })
        } catch { /* telemetry must not mask the tool error */ }
      }
      throw error
    }
  }
  try {
    if (ctx && typeof ctx.on === 'function') {
      const dispose = ctx.on('tools/execute', recordNativeTool)
      if (typeof dispose === 'function') disposers.push(dispose)
    }
  } catch (error) {
    log('native tool telemetry registration failed: %s', error?.message)
  }
  const rootSessions = new Map()
  const getSessionForRoot = async requested => {
    let key
    try { key = resolve(String(requested || '')) } catch { return null }
    if (!key) return null
    if (state.roots[0] && key.toLowerCase() === state.roots[0].toLowerCase()) {
      // Tools may wait for the background open; the page never does.
      if (!session && sessionOpening) await sessionOpening
      return session
    }
    const cached = rootSessions.get(key)
    if (cached) {
      cached.at = Date.now()
      return cached.session
    }
    let info
    try { info = await fs.stat(key) } catch { return null }
    if (!info.isDirectory()) return null
    const markers = ['pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts']
    let isProject = false
    for (const marker of markers) {
      try { await fs.stat(join(key, marker)); isProject = true; break } catch { /* next marker */ }
    }
    if (!isProject) return null
    const created = await createSession({ roots: [key], exclude, indexDir: indexDirectory(config, [key]), log, pluginVersion })
    if (!created) return null
    try { created.builder.ensure() } catch { /* builder starts on its own */ }
    rootSessions.set(key, { session: created, at: Date.now() })
    while (rootSessions.size > 4) {
      const oldest = [...rootSessions.entries()].filter(([path]) => path !== key).sort((a, b) => a[1].at - b[1].at)[0]
      if (!oldest) break
      rootSessions.delete(oldest[0])
      try { oldest[1].session.dispose() } catch { /* best effort */ }
    }
    return created
  }

  if (settings.agentNudges !== false) {
    const disposeNudge = installCodeViewNudge({ ctx, log })
    if (typeof disposeNudge === 'function') disposers.push(disposeNudge)
  }

  if (settings.agentInstructions !== false && ctx.systemPrompt && typeof ctx.systemPrompt.section === 'function') {
    try {
      disposers.push(ctx.systemPrompt.section({ name: 'dsh-code-view:routing', order: 900, text: CODE_VIEW_PROMPT }))
    } catch (error) {
      log('system prompt section failed: %s', error?.message)
    }
  }

  if (ctx.tools && typeof ctx.tools.register === 'function') {
    try {
      const toolDisposers = registerAgentTools({ ctx, getSession: () => session, getSessionForRoot, getRoots: () => state.roots, javac, findModuleRoot, onToolCall: reportToolCall, log })
      state.agentTools = Array.isArray(toolDisposers.names) ? toolDisposers.names : []
      state.toolDefinitions = toolDisposers.definitions || null
      for (const dispose of toolDisposers) {
        if (typeof dispose === 'function') disposers.push(dispose)
      }
    } catch (error) {
      log('agent tools registration failed: %s', error?.message)
    }
  }

  try {
    const disposeGuard = installCodeFirstGuard({
      ctx,
      getSession: () => session,
      getRoots: () => state.roots,
      enabled: () => settings.enforceCodeFirst !== false,
    })
    if (typeof disposeGuard === 'function') disposers.push(disposeGuard)
  } catch (error) {
    log('code-first guard registration failed: %s', error?.message)
  }

  const emptyIndex = () => ({ state: 'idle', done: 0, total: 0, parsed: 0, removed: 0, startedAt: 0, finishedAt: 0, error: null, generation: 0, stats: { files: 0, types: 0, members: 0, calls: 0 } })

  const register = (path, handler) => {
    disposers.push(ctx.webServer.register({ kind: 'exact', path, handler }))
  }

  register('/code-view/ping', async (req, res) => {
    if (!guard(req, res, 'GET')) return
    try {
      const build = await readBuild(dir)
      sendJson(res, 200, {
        ok: true,
        hostVersion: HOST_VERSION,
        generation: version,
        build,
        roots: state.roots,
        root: state.roots[0] || null,
        index: session ? session.builder.status() : emptyIndex(),
      })
    } catch (error) {
      sendError(res, 500, 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/version', async (req, res) => {
    if (!guard(req, res, 'GET')) return
    try {
      const build = await readBuild(dir)
      let pkg = null
      try { pkg = JSON.parse(await fs.readFile(join(dir, 'package.json'), 'utf8')) } catch { /* optional */ }
      sendJson(res, 200, {
        ok: true,
        build,
        hostVersion: HOST_VERSION,
        generation: version,
        name: pkg?.name || 'dsh-code-view',
        version: pkg?.version || '',
        repository: pkg?.repository?.url || '',
      })
    } catch (error) {
      sendError(res, 500, 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/index/compact', async (req, res) => {
    if (!guard(req, res, 'POST')) return
    const active = await needSession(res)
    if (!active) return
    try {
      const file = active.store.file
      let before = 0
      let after = 0
      try { before = statSync(file).size } catch { /* optional */ }
      const ok = active.store.reclaim()
      try { after = statSync(file).size } catch { /* optional */ }
      sendJson(res, 200, { ok, before, after, saved: Math.max(0, before - after) })
    } catch (error) {
      sendError(res, 500, 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/report', async (req, res) => {
    const method = String(req.method || 'GET').toUpperCase()
    if (method === 'GET' && !guard(req, res, 'GET')) return
    if (method !== 'GET' && !guard(req, res, 'POST')) return
    try {
      const body = method === 'POST' ? await readJson(req) : {}
      const days = Math.max(0, Math.min(365, Number(body.days ?? 30) || 0))
      let root = ''
      if (typeof body.root === 'string' && body.root.trim() !== '') {
        try { root = resolve(body.root) } catch { root = String(body.root) }
      }
      const tool = String(body.tool || '')
      const profile = (() => {
        if (!session || !session.store || !session.store.db) return null
        const count = sql => {
          try { return Number(session.store.db.prepare(sql).get()?.n || 0) } catch { return 0 }
        }
        let indexBytes = 0
        try { indexBytes = statSync(session.store.file).size } catch { /* optional */ }
        const state = session.builder && typeof session.builder.status === 'function' ? session.builder.status() : {}
        let indexedAt = 0
        try { indexedAt = Number(session.store.getMeta('indexedAt') || 0) } catch { /* optional */ }
        let schema = ''
        try { schema = String(session.store.getMeta('schemaVersion') || '') } catch { /* optional */ }
        return {
          files: count('SELECT COUNT(*) AS n FROM files'),
          types: count('SELECT COUNT(*) AS n FROM types'),
          members: count('SELECT COUNT(*) AS n FROM members'),
          calls: count('SELECT COUNT(*) AS n FROM calls'),
          tableRefs: count('SELECT COUNT(*) AS n FROM table_refs'),
          configRefs: count('SELECT COUNT(*) AS n FROM config_refs'),
          indexBytes,
          indexState: state && state.state ? state.state : '',
          buildMs: state && state.startedAt && state.finishedAt ? Math.max(0, state.finishedAt - state.startedAt) : 0,
          indexedAt,
          schema,
        }
      })()
      let payload = report.query({ days, root, tool, profile })
      // Session cwd and the selected root can differ (workspace vs project).
      // Never show an empty report just because the scope spelling differs.
      if (root && payload.summary && Number(payload.summary.calls || 0) === 0) {
        payload = { ...report.query({ days, root: '', tool, profile }), scope: 'all', requestedRoot: root }
      } else {
        payload = { ...payload, scope: root ? 'root' : 'all' }
      }
      sendJson(res, 200, { ok: true, ...payload })
    } catch (error) {
      sendError(res, 500, 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/report/export', async (req, res) => {
    if (!guard(req, res, 'POST')) return
    try {
      const body = await readJson(req)
      let root = ''
      if (typeof body.root === 'string' && body.root.trim() !== '') {
        try { root = resolve(body.root) } catch { root = String(body.root) }
      }
      const csv = report.exportCsv({ days: Math.max(0, Math.min(365, Number(body.days ?? 30) || 0)), root, tool: String(body.tool || '') })
      sendJson(res, 200, { ok: true, csv, filename: 'dsh-code-view-report.csv' })
    } catch (error) {
      sendError(res, 500, 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/report/clear', async (req, res) => {
    if (!guard(req, res, 'POST')) return
    try {
      sendJson(res, 200, { ok: true, removed: report.clear() })
    } catch (error) {
      sendError(res, 500, 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/tree', async (req, res) => {
    if (!guard(req, res, 'POST')) return
    try {
      const body = await readJson(req)
      if (state.roots.length === 0) {
        sendJson(res, 200, { ok: true, path: null, name: '', entries: [], truncated: false, roots: [] })
        return
      }
      const listing = await listDirectory(state, body.path)
      sendJson(res, 200, { ok: true, ...listing, roots: state.roots })
    } catch (error) {
      sendError(res, errorStatus(error), error?.code ?? 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/browse', async (req, res) => {
    if (!guard(req, res, 'POST')) return
    try {
      const body = await readJson(req)
      const listing = await browseDirectories(body.path)
      sendJson(res, 200, { ok: true, ...listing })
    } catch (error) {
      sendError(res, errorStatus(error), error?.code ?? 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/settings', async (req, res) => {
    if (req.method === 'GET') {
      if (!guard(req, res, 'GET')) return
      sendJson(res, 200, { ok: true, settings })
      return
    }
    if (!guard(req, res, 'POST')) return
    try {
      const body = await readJson(req)
      if (Array.isArray(body.exclude)) {
        const list = body.exclude.filter(item => typeof item === 'string' && item.trim() !== '').slice(0, 50)
        settings.exclude = list
        applyExclude(list)
      }
      if (body.indexRefreshMinutes !== undefined) {
        const minutes = Math.max(0, Math.min(120, Number(body.indexRefreshMinutes) || 0))
        settings.indexRefreshMinutes = minutes
        scheduleRefresh(minutes)
      }
      if (typeof body.exportDocs === 'boolean') {
        settings.exportDocs = body.exportDocs
        autoExportDocs = body.exportDocs
      }
      if (typeof body.agentInstructions === 'boolean') settings.agentInstructions = body.agentInstructions
      if (typeof body.agentNudges === 'boolean') settings.agentNudges = body.agentNudges
      if (typeof body.enforceCodeFirst === 'boolean') settings.enforceCodeFirst = body.enforceCodeFirst
      await persistSettings()
      sendJson(res, 200, { ok: true, settings })
    } catch (error) {
      sendError(res, errorStatus(error), error?.code ?? 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/roots', async (req, res) => {
    if (!guard(req, res, 'POST')) return
    try {
      const body = await readJson(req)
      const requested = Array.isArray(body.roots) ? body.roots.filter(value => typeof value === 'string' && value.trim() !== '') : []
      const next = []
      for (const value of requested) {
        const absolute = resolve(value)
        const info = await fs.stat(absolute)
        if (!info.isDirectory()) throw Object.assign(new Error('not a directory: ' + absolute), { code: 'bad-request' })
        next.push(absolute)
      }
      if (session) {
        try { session.dispose() } catch { /* best effort */ }
      }
      session = null
      state.roots = next
      await persistRoots(config, next)
      // Pick the new root quickly; the index catches up in the background.
      javac.dispose()
      void openSession(next)
      sendJson(res, 200, { ok: true, roots: state.roots, index: emptyIndex(), starting: next.length > 0 })
    } catch (error) {
      sendError(res, errorStatus(error), error?.code ?? 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/read', async (req, res) => {
    if (!guard(req, res, 'POST')) return
    try {
      const body = await readJson(req)
      const page = await readTextFile(state, body.path, body.offset, body.limit)
      sendJson(res, 200, { ok: true, ...page })
    } catch (error) {
      sendError(res, errorStatus(error), error?.code ?? 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/write', async (req, res) => {
    if (!guard(req, res, 'POST')) return
    try {
      const body = await readJson(req)
      const file = await resolveTarget(state.roots, body.path)
      const info = await fs.stat(file)
      if (!info.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'bad-request' })
      if (info.size > state.maxFileBytes) throw Object.assign(new Error('file larger than ' + state.maxFileBytes + ' bytes'), { code: 'too-large' })
      const text = String(body.text === undefined ? '' : body.text)
      if (Buffer.byteLength(text, 'utf8') > state.maxFileBytes) throw Object.assign(new Error('text larger than ' + state.maxFileBytes + ' bytes'), { code: 'too-large' })
      const baseMtime = body.baseMtime === undefined || body.baseMtime === null ? null : Number(body.baseMtime)
      if (baseMtime !== null && Math.floor(info.mtimeMs) !== baseMtime) {
        return sendJson(res, 409, { ok: false, error: { code: 'conflict', message: 'file changed on disk', mtime: Math.floor(info.mtimeMs) } })
      }
      await fs.writeFile(file, text, 'utf8')
      const after = await fs.stat(file)
      sendJson(res, 200, { ok: true, mtime: Math.floor(after.mtimeMs), bytes: after.size })
    } catch (error) {
      sendError(res, errorStatus(error), error?.code ?? 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/git', async (req, res) => {
    if (!guard(req, res, 'POST')) return
      const active = await needSession(res)
    if (!active) return
    try {
      const body = await readJson(req)
      const base = body.path ? await resolveTarget(state.roots, String(body.path)) : state.roots[0]
      const result = await gitStatus(base)
      sendJson(res, 200, { ok: true, ...result })
    } catch (error) {
      sendError(res, errorStatus(error), error?.code ?? 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/git-log', async (req, res) => {
    if (!guard(req, res, 'POST')) return
    const active = await needSession(res)
    if (!active) return
    try {
      const body = await readJson(req)
      const requested = body.path ? String(body.path) : ''
      const file = requested || state.roots[0] || ''
      const result = await gitLog(file, requested)
      sendJson(res, 200, { ok: true, ...result })
    } catch (error) {
      sendError(res, errorStatus(error), error?.code ?? 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/git-commit-diff', async (req, res) => {
    if (!guard(req, res, 'POST')) return
    const active = await needSession(res)
    if (!active) return
    try {
      const body = await readJson(req)
      const file = body.path ? String(body.path) : ''
      let base = file || state.roots[0] || ''
      try {
        if (file && (await fs.stat(file)).isDirectory()) base = file
      } catch { /* keep the supplied path */ }
      const result = await gitCommitDiff(base, file, body.hash)
      sendJson(res, 200, { ok: true, ...result })
    } catch (error) {
      sendError(res, errorStatus(error), error?.code ?? 'internal', String(error?.message ?? error))
    }
  })
  register('/code-view/type-hierarchy', async (req, res) => {
    if (!guard(req, res, 'POST')) return
      const active = await needSession(res)
    if (!active) return
    try {
      const body = await readJson(req)
      const result = await active.query.typeHierarchy({ path: String(body.path || ''), line: Number(body.line) || 1, column: Number(body.column) || 1, fqn: body.fqn ? String(body.fqn) : '' })
      sendJson(res, 200, { ok: true, ...result })
    } catch (error) {
      sendError(res, errorStatus(error), error?.code ?? 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/git-diff', async (req, res) => {
    if (!guard(req, res, 'POST')) return
      const active = await needSession(res)
    if (!active) return
    try {
      const body = await readJson(req)
      let base = state.roots[0]
      if (body.path) {
        base = await resolveTarget(state.roots, String(body.path))
        try {
          if ((await fs.stat(base)).isFile()) base = dirname(base)
        } catch { /* keep the supplied directory */ }
      }
      const result = await gitDiff(base, String(body.rel || ''))
      sendJson(res, 200, result)
    } catch (error) {
      sendError(res, errorStatus(error), error?.code ?? 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/everywhere', async (req, res) => {
    if (!guard(req, res, 'POST')) return
      const active = await needSession(res)
    if (!active) return
    try {
      const body = await readJson(req)
      ensureIndexSoon(active)
      const result = await active.query.everywhere({ query: String(body.query || ''), limit: Number(body.limit) || 60 })
      sendJson(res, 200, { ok: true, ...result })
    } catch (error) {
      sendError(res, errorStatus(error), error?.code ?? 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/endpoints', async (req, res) => {
    if (!guard(req, res, 'POST')) return
      const active = await needSession(res)
    if (!active) return
    try {
      const body = await readJson(req)
      ensureIndexSoon(active)
      const result = await active.query.endpoints({ refresh: body.refresh === true })
      sendJson(res, 200, { ok: true, ...result })
    } catch (error) {
      sendError(res, errorStatus(error), error?.code ?? 'internal', String(error?.message ?? error))
    }
  })
  register('/code-view/engine', async (req, res) => {
    if (!guard(req, res, 'GET')) return
    try { await javac.ensureCompiled() } catch { /* status carries the error */ }
    sendJson(res, 200, { ok: true, ...javac.status() })
  })

  register('/code-view/export-docs', async (req, res) => {
    if (!guard(req, res, 'POST')) return
      const active = await needSession(res)
    if (!active) return
    try {
      const metadata = await exportIndexDocuments({ db: active.store.db, root: state.roots[0], log, format: config?.docFormat, splitThreshold: config?.docSplitThreshold })
      sendJson(res, 200, { ok: true, ...metadata })
    } catch (error) {
      sendError(res, errorStatus(error), error?.code ?? 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/agent-tools', async (req, res) => {
    if (!guard(req, res, 'GET')) return
    sendJson(res, 200, { ok: true, tools: state.agentTools || [] })
  })

  /**
   * Run one of the agent tools from the page (call chain, impact, review).
   * Same implementations the model calls, so the UI and the agent never drift.
   */
  register('/code-view/tool', async (req, res) => {
    if (!guard(req, res, 'POST')) return
    try {
      const body = await readJson(req)
      const name = String(body.name || '')
      const definition = state.toolDefinitions && typeof state.toolDefinitions.get === 'function'
        ? state.toolDefinitions.get(name)
        : null
      if (!definition) return sendError(res, 404, 'unknown-tool', 'unknown tool: ' + name)
      const value = await definition.execute(body.args || {}, {})
      sendJson(res, 200, { ok: true, value })
    } catch (error) {
      sendError(res, 500, 'tool-failed', String(error?.message ?? error))
    }
  })

  register('/code-view/status', async (req, res) => {
    if (!guard(req, res, 'GET')) return
    let index
    try {
      index = session ? session.builder.status() : emptyIndex()
    } catch (error) {
      index = { ...emptyIndex(), state: 'error', error: String(error?.message ?? error) }
    }
    sendJson(res, 200, {
      ok: true,
      roots: state.roots,
      pluginDir: dir,
      index,
      starting: Boolean(sessionOpening),
      workingSet: workingSetSnapshot({ root: state.roots[0], limit: 80 }),
    })
  })

  register('/code-view/working-set', async (req, res) => {
    if (!guard(req, res, 'GET')) return
    const root = state.roots[0] || ''
    const items = workingSetSnapshot({ root, limit: 100 }).map(item => ({
      ...item,
      rel: root ? relative(root, item.path).replace(/\\/g, '/') : item.path,
      name: basename(item.path),
    }))
    sendJson(res, 200, { ok: true, root, items })
  })

  register('/code-view/reindex', async (req, res) => {
    if (!guard(req, res, 'POST')) return
    try {
      const body = await readJson(req)
      // Explicit refresh: start an incremental run right away. ensure() would
      // skip it when the last build was under a minute ago, which is exactly
      // the case after an edit.
      if (session) void session.builder.run({ full: Boolean(body.full) })
      sendJson(res, 200, { ok: true, index: session ? session.builder.status() : emptyIndex() })
    } catch (error) {
      sendError(res, 500, 'internal', String(error?.message ?? error))
    }
  })

  /** Resolve after `promise` settles or `ms` passes, without leaving a timer behind. */
  const waitFor = (promise, ms) => new Promise(resolve => {
    let settled = false
    const timer = setTimeout(() => { if (!settled) { settled = true; resolve(false) } }, ms)
    const done = value => { if (!settled) { settled = true; clearTimeout(timer); resolve(value) } }
    promise.then(() => done(true), () => done(false))
  })

  const needSession = async res => {
    if (session && session.query) return session
    // Opening the database is quick; wait for it rather than failing the click
    // that happened right after the project was opened.
    if (sessionOpening) {
      await waitFor(sessionOpening, 8000)
      if (session && session.query) return session
      if (session) {
        sendError(res, 500, 'index-init-failed', 'the code index could not be opened; reload the dsh-code-view plugin')
        return null
      }
      sendError(res, 409, 'index-starting', 'the code index is starting; retry in a moment')
      return null
    }
    sendError(res, 409, 'no-root', 'no project root selected')
    return null
  }

  const preciseOps = new Set(['define', 'implementations', 'references', 'hover'])

  register('/code-view/js-define', async (req, res) => {
    if (!guard(req, res, 'POST')) return
    try {
      const body = await readJson(req)
      const result = await defineInJavaScript({
        path: resolve(String(body.path || '')),
        line: Number(body.line),
        column: Number(body.column),
      })
      sendJson(res, 200, { ok: true, ...result })
    } catch (error) {
      sendError(res, 500, 'internal', String(error?.message ?? error))
    }
  })

  // Navigation must not kick off a repository scan: previously every click
  // after one idle minute started an incremental build (config + Markdown
  // walks included) and the first Ctrl+Click of the minute felt stuck.
  let lastEnsureAt = 0
  const ensureIndexSoon = active => {
    const now = Date.now()
    if (now - lastEnsureAt < 5 * 60_000) return
    lastEnsureAt = now
    try { active.builder.ensure() } catch { /* builder starts on its own */ }
  }

  // Precise results are stable for a file revision; caching them keeps the
  // second Ctrl+Click on the same token instant even when the engine is warm.
  const preciseCache = new Map()
  const PRECISE_TTL = 60_000
  const preciseKey = (name, path, body) => name + ':' + path + ':' + (Number(body.line) || 0) + ':' + (Number(body.column) || 0)

  const runPrecise = async (name, path, body) => {
    const moduleRoot = (await findModuleRoot(path)) || state.roots[0]
    return javac.query(moduleRoot, { op: name, path, line: Number(body.line) || 0, column: Number(body.column) || 0 })
  }

  const normalizePrecise = (name, precise) => {
    const result = { ...precise }
    delete result.ms
    if (name === 'references' && Array.isArray(result.groups)) {
      result.groups = result.groups.map(group => ({
        path: group.path,
        name: basename(group.path),
        matches: (group.matches || []).map(match => ({ ...match, preview: '', inComment: false })),
      }))
    }
    return result
  }

  const queryRoute = (name, handler) => {
    register('/code-view/' + name, async (req, res) => {
      if (!guard(req, res, 'POST')) return
        const active = await needSession(res)
      if (!active) return
      try {
        const body = await readJson(req)
        const path = resolve(String(body.path))
        await resolveTarget(state.roots, path)
        ensureIndexSoon(active)
        // Start the index answer immediately; it also covers the case where the
        // precise engine is cold, dead or simply slower than a jump should be.
        const indexPromise = handler(active.query, body).catch(() => null)
        if (body.engine !== 'javac' || !preciseOps.has(name)) {
          const result = await indexPromise
          if (result) sendJson(res, 200, { ok: true, engine: 'index', ...result })
          else sendJson(res, 200, { ok: true, engine: 'index', locations: [], groups: [] })
          return
        }
        const key = preciseKey(name, path, body)
        const cached = preciseCache.get(key)
        if (cached && Date.now() - cached.at < PRECISE_TTL) {
          sendJson(res, 200, { ok: true, engine: 'javac', ...normalizePrecise(name, cached.value) })
          return
        }
        const precisePromise = runPrecise(name, path, body).then(value => {
          if (value && value.ok) preciseCache.set(key, { at: Date.now(), value })
          return value
        }).catch(error => {
          log('javac query failed: %s', error?.message)
          return null
        })
        const precise = await new Promise(resolve => {
          const timer = setTimeout(() => resolve(null), 700)
          precisePromise.then(value => { clearTimeout(timer); resolve(value) })
        })
        if (precise) {
          const locations = (precise && precise.locations) || []
          const selfOnly = locations.length === 1 && locations[0].path && resolve(String(locations[0].path)).toLowerCase() === path.toLowerCase() && Number(locations[0].line) === Number(body.line)
          const useful = precise && precise.ok && !selfOnly && (locations.length > 0
            || (precise.groups && precise.groups.length > 0)
            || (precise.signature && precise.signature.length > 0))
          if (useful) {
            sendJson(res, 200, { ok: true, engine: 'javac', ...normalizePrecise(name, precise) })
            return
          }
        }
        // Engine still cold: answer from the index now and let the precise
        // analysis finish in the background so the next jump is warm.
        const result = await indexPromise
        if (result) sendJson(res, 200, { ok: true, engine: 'index', ...result })
        else sendJson(res, 200, { ok: true, engine: 'index', locations: [], groups: [] })
      } catch (error) {
        sendError(res, errorStatus(error), error?.code ?? 'internal', String(error?.message ?? error))
      }
    })
  }

  queryRoute('define', (query, body) => query.definition({
    path: resolve(String(body.path)), line: Number(body.line), column: Number(body.column),
    arity: body.arity === undefined ? undefined : Number(body.arity),
  }))
  queryRoute('implementations', (query, body) => query.implementations({
    path: resolve(String(body.path)), line: Number(body.line), column: Number(body.column),
  }))
  queryRoute('references', (query, body) => query.references({
    path: resolve(String(body.path)), line: Number(body.line), column: Number(body.column),
    limit: Number(body.limit) || 800,
  }))
  queryRoute('outline', (query, body) => query.outline({ path: resolve(String(body.path)) }))
  queryRoute('hover', (query, body) => query.hover({
    path: resolve(String(body.path)), line: Number(body.line), column: Number(body.column),
  }))

  const preciseRoute = (name, op) => {
    register('/code-view/' + name, async (req, res) => {
      if (!guard(req, res, 'POST')) return
        const active = await needSession(res)
      if (!active) return
      try {
        const body = await readJson(req)
        const file = resolve(String(body.path))
        await resolveTarget(state.roots, file)
        const moduleRoot = (await findModuleRoot(file)) || state.roots[0]
        const result = await javac.query(moduleRoot, { op, path: file, line: Number(body.line) || 0, column: Number(body.column) || 0 })
        sendJson(res, 200, { ok: true, engine: 'javac', locations: result.locations || [] })
      } catch (error) {
        sendError(res, 500, 'javac-unavailable', String(error?.message || error))
      }
    })
  }

  preciseRoute('callers', 'callers')
  preciseRoute('callees', 'callees')

  const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml' }

  register('/code-view/raw', async (req, res) => {
    if (!guard(req, res, 'POST')) return
      const active = await needSession(res)
    if (!active) return
    try {
      const body = await readJson(req)
      const file = await resolveTarget(state.roots, body.path)
      const info = await fs.stat(file)
      if (!info.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'bad-request' })
      if (info.size > 16 * 1024 * 1024) throw Object.assign(new Error('image larger than 16 MB'), { code: 'too-large' })
      const mime = IMAGE_TYPES[file.toLowerCase().split('.').pop()] || 'application/octet-stream'
      const data = await fs.readFile(file)
      res.writeHead(200, { 'content-type': mime, 'content-length': data.length, 'cache-control': 'no-store', 'x-dsh-code-view': '1' })
      res.end(data)
    } catch (error) {
      sendError(res, errorStatus(error), error?.code ?? 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/external-class', async (req, res) => {
    if (!guard(req, res, 'POST')) return
      const active = await needSession(res)
    if (!active) return
    try {
      const body = await readJson(req)
      const fqn = String(body.fqn || '').trim()
      if (!/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(fqn)) return sendError(res, 400, 'invalid', 'bad class name')
      const file = body.file ? resolve(String(body.file)) : null
      const moduleRoot = (file && (await findModuleRoot(file))) || state.roots[0]
      const result = await javac.readExternal(moduleRoot, fqn)
      sendJson(res, 200, { ok: true, engine: 'javac', ...result })
    } catch (error) {
      sendError(res, 500, 'external-unavailable', String(error?.message || error))
    }
  })

  register('/code-view/search', async (req, res) => {
    if (!guard(req, res, 'POST')) return
      const active = await needSession(res)
    if (!active) return
    try {
      const body = await readJson(req)
      ensureIndexSoon(active)
      const result = await active.query.searchContent({
        query: String(body.query || ''),
        caseSensitive: body.caseSensitive === true,
        wholeWord: body.wholeWord === true,
        regex: body.regex === true,
        glob: String(body.glob || ''),
        scope: String(body.scope || ''),
        offset: Number(body.offset) || 0,
        limit: Number(body.limit) || 300,
      })
      sendJson(res, 200, { ok: true, ...result })
    } catch (error) {
      sendError(res, errorStatus(error), error?.code ?? 'internal', String(error?.message ?? error))
    }
  })
  register('/code-view/mapper-at', async (req, res) => {
    if (!guard(req, res, 'POST')) return
      const active = await needSession(res)
    if (!active) return
    try {
      const body = await readJson(req)
      const file = resolve(String(body.path))
      await resolveTarget(state.roots, file)
      ensureIndexSoon(active)
      const result = await active.query.mapperAt({ path: file, line: Number(body.line) || 0, column: Number(body.column) || 0 })
      sendJson(res, 200, { ok: true, engine: 'index', ...result })
    } catch (error) {
      sendError(res, errorStatus(error), error?.code ?? 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/implementations-at', async (req, res) => {
    if (!guard(req, res, 'POST')) return
      const active = await needSession(res)
    if (!active) return
    try {
      const body = await readJson(req)
      const file = resolve(String(body.path))
      await resolveTarget(state.roots, file)
      ensureIndexSoon(active)
      const result = await active.query.implementationsAt({ path: file, line: Number(body.line) || 0, column: Number(body.column) || 0 })
      sendJson(res, 200, { ok: true, engine: 'index', ...result })
    } catch (error) {
      sendError(res, errorStatus(error), error?.code ?? 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/client-log', async (req, res) => {
    if (!guard(req, res, 'POST')) return
    try {
      const body = await readJson(req)
      const file = join(configDirectory(config), 'client.log')
      await fs.appendFile(file, JSON.stringify({ time: new Date().toISOString(), message: body.message, stack: body.stack, url: body.url }) + '\n', 'utf8')
      sendJson(res, 200, { ok: true })
    } catch (error) {
      sendError(res, 500, 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/quick-open', async (req, res) => {
    if (!guard(req, res, 'POST')) return
      const active = await needSession(res)
    if (!active) return
    try {
      const body = await readJson(req)
      const result = await active.query.quickOpen({ query: String(body.query || ''), limit: Number(body.limit) || 50 })
      sendJson(res, 200, { ok: true, ...result })
    } catch (error) {
      sendError(res, 500, 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/files', async (req, res) => {
    if (!guard(req, res, 'POST')) return
      const active = await needSession(res)
    if (!active) return
    try {
      await readJson(req)
      const rows = active.store.db.prepare('SELECT path, rel FROM files ORDER BY rel').all()
      sendJson(res, 200, { ok: true, files: rows.map(row => ({ path: row.path, rel: row.rel, name: row.rel.split('/').pop() })) })
    } catch (error) {
      sendError(res, 500, 'internal', String(error?.message ?? error))
    }
  })

  register('/code-view/symbols', async (req, res) => {
    if (!guard(req, res, 'POST')) return
      const active = await needSession(res)
    if (!active) return
    try {
      const body = await readJson(req)
      const result = await active.query.symbols({ query: String(body.query || ''), limit: Number(body.limit) || 40 })
      sendJson(res, 200, { ok: true, ...result })
    } catch (error) {
      sendError(res, 500, 'internal', String(error?.message ?? error))
    }
  })

  return {
    version,
    roots: state.roots,
    async dispose() {
      if (refreshTimer) clearInterval(refreshTimer)
      while (disposers.length > 0) {
        const disposer = disposers.pop()
        try {
          if (typeof disposer === 'function') await disposer()
          else if (disposer && typeof disposer.dispose === 'function') await disposer.dispose()
        } catch {
          // A route that never registered needs no teardown.
        }
      }
      for (const entry of rootSessions.values()) {
        try { entry.session.dispose() } catch { /* best effort */ }
      }
      rootSessions.clear()
      javac.dispose()
      report.close()
      if (session) session.dispose()
      session = null
    },
  }
}
