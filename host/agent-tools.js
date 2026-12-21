/**
 * Agent-facing code reading tools.
 *
 * Registered on the Host `ctx.tools` registry by the Web app, backed by the same
 * index session that serves the page. Every tool is read-only, root-scoped and
 * returns a compact, budgeted answer instead of whole files.
 */
import { promises as fs, realpathSync } from 'node:fs'
import { AsyncLocalStorage } from 'node:async_hooks'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { gitDiff, gitStatus } from './git.js'
import { mergeCheck } from './merge-check.js'
import { buildReview } from './review.js'
import { runTests } from './test-runner.js'

const DEFAULT_SEARCH_LIMIT = 20
const MAX_SEARCH_LIMIT = 80
const DEFAULT_READ_LINES = 120
const MAX_READ_LINES = 400
const DEFAULT_CONTEXT_CHARS = 14000

const rootScope = new AsyncLocalStorage()

const metrics = { calls: 0, errors: 0, ms: 0, bytes: 0, byTool: Object.create(null) }

/**
 * Files the agent touched this session, newest last. The Code tab shows this as
 * its "working set": which files the conversation is actually reading, without
 * asking the model to narrate it.
 */
const workingSet = []
const WORKING_SET_LIMIT = 300

function noteFile({ path, tool, root, line }) {
  if (!path) return
  const existing = workingSet.find(item => item.path === path)
  const now = Date.now()
  if (existing) {
    workingSet.splice(workingSet.indexOf(existing), 1)
    existing.at = now
    existing.tool = tool
    existing.line = Number(line) || existing.line || 0
    existing.root = root || existing.root
    existing.hits = (existing.hits || 1) + 1
    workingSet.push(existing)
  } else {
    workingSet.push({ path, tool, root, line: Number(line) || 0, at: now, hits: 1 })
  }
  while (workingSet.length > WORKING_SET_LIMIT) workingSet.shift()
}

export function workingSetSnapshot({ root, limit = 80 } = {}) {
  return workingSet
    .filter(item => !root || item.root === root)
    .slice(-Math.max(1, Math.min(WORKING_SET_LIMIT, Number(limit) || 80)))
    .reverse()
    .map(item => ({ path: item.path, tool: item.tool, line: item.line || 0, at: item.at, hits: item.hits || 1 }))
}

export function clearWorkingSet() {
  workingSet.length = 0
}

function record(name, started, error, text) {
  const elapsed = Date.now() - started
  metrics.calls += 1
  metrics.ms += elapsed
  if (error) metrics.errors += 1
  metrics.bytes += Buffer.byteLength(String(text || ''), 'utf8')
  const bucket = metrics.byTool[name] || (metrics.byTool[name] = { calls: 0, ms: 0, errors: 0 })
  bucket.calls += 1
  bucket.ms += elapsed
  if (error) bucket.errors += 1
}

function indexGate(active) {
  if (!active.builder || typeof active.builder.status !== 'function') return null
  const state = active.builder.status()
  if (state && state.state !== 'ready') {
    try { active.builder.ensure() } catch { /* started by the host already */ }
    return { ok: false, reason: 'index-not-ready', index: state, text: 'The code index is still building (' + (state.done || 0) + '/' + (state.total || 0) + '). Retry in a moment.' }
  }
  return null
}

function fail(message, code = 'bad-arguments') {
  throw Object.assign(new Error(message), { code })
}

function asText(value) {
  if (typeof value === 'string') return value
  return JSON.stringify(value, null, 2)
}

/**
 * DSH validates tool results as lossless JSON. Tool payloads assembled from
 * optional query columns naturally contain `undefined` (for example a text
 * match without a column, or `next` on the final page); JSON.stringify hides
 * them but the validator rejects the raw object. Strip undefined properties,
 * normalize non-finite numbers, and keep the value JSON-safe.
 */
function losslessJson(value, seen = new WeakSet()) {
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return undefined
  if (value === null) return null
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    return Object.is(value, -0) ? 0 : value
  }
  if (typeof value === 'bigint') return String(value)
  if (typeof value !== 'object') return value
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()
  if (seen.has(value)) return null
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map(item => {
        const next = losslessJson(item, seen)
        return next === undefined ? null : next
      })
    }
    if (value instanceof Map) {
      return Object.fromEntries([...value.entries()].map(([key, item]) => [String(key), losslessJson(item, seen)]).filter(([, item]) => item !== undefined))
    }
    if (value instanceof Set) {
      return [...value].map(item => {
        const next = losslessJson(item, seen)
        return next === undefined ? null : next
      })
    }
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      const next = losslessJson(item, seen)
      if (next !== undefined) out[key] = next
    }
    return out
  } finally {
    // Only ancestor references are cycles; repeated sibling objects stay valid.
    seen.delete(value)
  }
}

function lineTag(number, text) {
  return String(number).padStart(5, ' ') + '  ' + text
}

function clip(value, max) {
  const text = String(value == null ? '' : value)
  return text.length > max ? text.slice(0, max) + '…' : text
}

function withinRoot(root, input) {
  if (!root) fail('no project root is selected', 'no-root')
  if (typeof input !== 'string' || input.trim() === '') fail('path is required')
  const absolute = isAbsolute(input) ? resolve(input) : resolve(join(root, input))
  const normalizedRoot = resolve(root)
  if (absolute !== normalizedRoot && !absolute.toLowerCase().startsWith(normalizedRoot.toLowerCase() + sep)) {
    // Windows CI temp directories mix 8.3 short names and long names. Compare
    // canonical paths, then re-spell the file into the root's registered form.
    try {
      const canonicalRoot = realpathSync.native(normalizedRoot)
      const canonicalFile = realpathSync.native(absolute)
      const rel = relative(canonicalRoot, canonicalFile)
      if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return join(normalizedRoot, rel)
    } catch { /* fall through to the error */ }
    fail('path is outside the project root', 'outside-root')
  }
  return absolute
}

function relativeTo(root, absolute) {
  try { return relative(root, absolute).replace(/\\/g, '/') } catch { return absolute }
}

async function readFileLines(path) {
  const text = await fs.readFile(path, 'utf8')
  return { text, lines: text.split(/\r\n|\r|\n/) }
}

function symbolLine(outline, symbol) {
  if (!symbol || !outline || !Array.isArray(outline.types)) return 0
  const needle = symbol.toLowerCase()
  for (const type of outline.types) {
    if (String(type.name).toLowerCase() === needle || String(type.fqn).toLowerCase() === needle || String(type.fqn).toLowerCase().endsWith('.' + needle)) return type.line
    for (const child of type.children || []) {
      if (String(child.name).toLowerCase() === needle) return child.line
    }
  }
  return 0
}

/**
 * `code_read` returns lines joined with `\n`, so an agent copying a snippet
 * from a CRLF file would never match `code_edit`'s raw text. Match on
 * LF-normalized text and restore the file's dominant newline on write.
 */
function replaceNormalized(before, oldText, newText, replaceAll) {
  const newline = before.includes('\r\n') ? '\r\n' : (before.includes('\r') ? '\r' : '\n')
  const normalize = value => String(value).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const source = normalize(before)
  const needle = normalize(oldText)
  const matches = source.split(needle).length - 1
  if (matches === 0) return { matches: 0, after: before }
  const replacement = normalize(newText)
  const next = replaceAll ? source.split(needle).join(replacement) : source.replace(needle, replacement)
  return { matches, after: newline === '\n' ? next : next.replace(/\n/g, newline) }
}

function findMember(outline, line) {
  let type = null
  for (const candidate of (outline && outline.types) || []) {
    if (candidate.line <= line) type = candidate
  }
  if (!type) return { type: null, member: null }
  let member = null
  for (const candidate of type.children || []) {
    if (candidate.line <= line) member = candidate
  }
  return { type, member }
}

function flattenItems(items, limit) {
  return (items || []).slice(0, limit).map(item => ({
    kind: item.kind,
    name: item.name,
    detail: clip(item.detail || item.signature || '', 180),
    path: item.path,
    line: item.line || 1,
    col: item.col || 1,
  }))
}

function textForItems(items) {
  return items.map(item => `${item.kind.padEnd(7)} ${item.name}  ${item.detail ? '— ' + item.detail : ''}  (${item.path}:${item.line})`).join('\n')
}

export function registerAgentTools({ ctx, getSession, getSessionForRoot, getRoots, javac, findModuleRoot, onToolCall, log }) {
  if (!ctx || !ctx.tools || typeof ctx.tools.register !== 'function') return []

  const disposers = []
  const names = []
  const contextCache = new Map()
  const root = () => rootScope.getStore() || ((getRoots ? getRoots()[0] : '') || '')
  const session = () => (getSession ? getSession() : null)
  const ready = () => {
    const active = session()
    if (!active || !active.query) fail('the code index is not ready; choose a project root first', 'no-root')
    return active
  }

  function sessionCwd(exec) {
    const cwd = exec && exec.agent && exec.agent.session && exec.agent.session.header && exec.agent.session.header.cwd
    return typeof cwd === 'string' && isAbsolute(cwd) ? cwd : ''
  }

  async function activeFor(exec) {
    const cwd = sessionCwd(exec)
    if (cwd && typeof getSessionForRoot === 'function') {
      try {
        const scoped = await getSessionForRoot(cwd)
        if (scoped && scoped.query) {
          rootScope.enterWith(scoped.roots[0])
          return scoped
        }
      } catch { /* fall back to the manually selected root */ }
    }
    const active = ready()
    if (active.roots && active.roots[0]) rootScope.enterWith(active.roots[0])
    return active
  }

  const definitions = new Map()

  const register = (name, definition) => {
    const execute = definition.execute
    definition = {
      ...definition,
      async execute(args, exec) {
        const started = Date.now()
        try {
          const value = losslessJson(await execute(args || {}, exec || {}))
          const text = value && typeof value === 'object' && value.text ? value.text : asText(value)
          record(name, started, false, text)
          if (typeof onToolCall === 'function') {
            try { onToolCall({ name, args: args || {}, exec: exec || {}, value, text, ms: Date.now() - started, ok: true }) } catch { /* analytics must not fail a tool */ }
          }
          return value
        } catch (error) {
          record(name, started, true, error && error.message)
          if (typeof onToolCall === 'function') {
            try { onToolCall({ name, args: args || {}, exec: exec || {}, value: null, text: String(error && error.message || error), ms: Date.now() - started, ok: false }) } catch { /* analytics must not fail a tool */ }
          }
          throw error
        }
      },
    }
    names.push(name)
    definitions.set(name, definition)
    const disposer = ctx.tools.register(definition)
    if (typeof disposer === 'function') disposers.push(disposer)
    return disposer
  }

  const output = {
    schema: { type: 'object' },
    render: (_args, value) => [{ type: 'text', text: value && value.text ? value.text : asText(value) }],
  }

  register('code_status', {
    name: 'code_status',
    description: 'Report the code index root, readiness, size and tool metrics. Call this first when you are unsure whether the Java index is available. Pass refresh:true after files changed outside the indexed session to run an incremental rebuild now.',
    parameters: {
      type: 'object',
      properties: {
        refresh: { type: 'boolean', description: 'Run an incremental rebuild before reporting (defaults to false)' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const active = session()
      if (!active) {
        return { ok: false, reason: 'no-root', root: '', text: 'No project root is selected. Ask the user to open the Code tab and choose a directory.' }
      }
      let refreshed = false
      if (args && args.refresh && active.builder && typeof active.builder.run === 'function') {
        // The index is refreshed on demand, never by watching the tree.
        await active.builder.run({})
        refreshed = true
      }
      const index = active.builder && typeof active.builder.status === 'function' ? active.builder.status() : {}
      const stats = active.store && typeof active.store.stats === 'function' ? active.store.stats() : {}
      let scannedAt = 0
      try { scannedAt = Number(active.store && active.store.getMeta ? active.store.getMeta('scanAt') || 0 : 0) } catch { /* optional */ }
      const text = [
        'root: ' + root(),
        'workspace: ' + (sessionCwd(exec) || ''),
        'index: ' + (index.state || 'unknown') + ' ' + (index.done || 0) + '/' + (index.total || 0)
          + (index.full ? ' (full rebuild)' : '')
          + (index.phase && index.phase !== 'ready' && index.phase !== 'idle' ? ' · ' + index.phase : '')
          + (index.elapsedMs ? ' · ' + (index.elapsedMs / 1000).toFixed(1) + 's' : ''),
        index.needsFullReparse ? 'pending: full re-parse on the next refresh' : '',
        'files: ' + (stats.files || 0) + '  types: ' + (stats.types || 0) + '  members: ' + (stats.members || 0) + '  calls: ' + (stats.calls || 0),
        'metrics: ' + metrics.calls + ' calls, ' + metrics.errors + ' errors, ' + Math.round(metrics.ms / Math.max(1, metrics.calls)) + ' ms avg',
        scannedAt ? 'last scan: ' + new Date(scannedAt).toISOString() : '',
        refreshed ? 'refreshed: yes (incremental)' : '',
      ].filter(Boolean).join('\n')
      return { ok: true, root: root(), index, stats, metrics, refreshed, scannedAt, text }
    },
  })

  register('code_sync', {
    name: 'code_sync',
    description: 'Update the index after files changed on disk, without watching the tree. With no arguments it asks git which files changed and re-indexes only those; a project that is not a git repository falls back to one incremental scan. Pass paths to sync exactly the files you edited. Java files are re-parsed individually, XML/config changes trigger one incremental scan. Prefer this over refresh:true after edits.',
    parameters: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: 'Files to re-index; defaults to the git working-tree changes' },
        scan: { type: 'boolean', description: 'Force one incremental scan of the whole root (stats every file, re-parses changed ones); defaults to false' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const active = await activeFor(exec)
      const gate = indexGate(active)
      if (gate) return gate
      const base = sessionCwd(exec) || root()
      if (!base) fail('no project root is selected', 'no-root')
      const builder = active.builder
      if (!builder || typeof builder.reindexFile !== 'function') {
        return { ok: false, reason: 'no-index', text: 'The code index is not ready.' }
      }

      const requested = Array.isArray(args.paths) && args.paths.length > 0
        ? args.paths.map(item => withinRoot(base, String(item)))
        : []
      let files = requested
      let source = 'paths'

      if (files.length === 0) {
        if (args.scan) {
          await builder.run({})
          const state = builder.status()
          return {
            ok: true,
            source: 'scan',
            parsed: state.parsed || 0,
            removed: state.removed || 0,
            index: state,
            text: `incremental scan: ${state.parsed || 0} parsed, ${state.removed || 0} removed`,
          }
        }
        const status = await gitStatus(base)
        // gitStatus reports {available:true, repo:null} for a directory that is
        // not a repository, so both cases mean "ask git failed" — not "no changes".
        const gitUsable = status.available && status.repo
        if (!gitUsable) {
          // Non-git projects (or a missing git binary) still get an update: one
          // incremental scan finds changed files by size/mtime and skips the rest.
          await builder.run({})
          const state = builder.status()
          const reason = status.available ? 'not a git repository' : 'git is not installed'
          return {
            ok: true,
            source: 'scan',
            fallback: true,
            reason,
            parsed: state.parsed || 0,
            removed: state.removed || 0,
            index: state,
            text: `${reason} — ran one incremental scan instead: ${state.parsed || 0} parsed, ${state.removed || 0} removed`,
          }
        }
        files = (status.files || []).map(file => join(status.repo || base, file.rel))
        source = 'git'
        if (files.length === 0) {
          return { ok: true, source, files: 0, parsed: 0, removed: 0, scanned: false, synced: [], index: builder.status(), text: 'Nothing to sync: the working tree has no changes.' }
        }
      }

      // A huge change set (branch switch, formatter run) is cheaper as one scan
      // than as hundreds of single-file transactions.
      if (files.length > 120) {
        await builder.run({})
        const state = builder.status()
        return {
          ok: true,
          source: source + '-batch',
          files: files.length,
          parsed: state.parsed || 0,
          removed: state.removed || 0,
          scanned: true,
          index: state,
          text: `${files.length} changed file(s): one incremental scan instead of per-file writes (${state.parsed || 0} parsed, ${state.removed || 0} removed)`,
        }
      }

      const java = files.filter(file => /\.java$/i.test(file))
      const others = files.filter(file => !/\.java$/i.test(file))
      const synced = []
      for (const file of java) {
        const result = await builder.reindexFile(file)
        synced.push({ path: relativeTo(base, file), ...result })
      }
      let scanned = false
      if (others.length > 0) {
        await builder.run({})
        scanned = true
      }

      const parsed = synced.filter(item => item.ok && item.parsed).length
      const removed = synced.filter(item => item.ok && item.removed).length
      const failed = synced.filter(item => !item.ok)
      const index = builder.status()
      const lines = [`sync (${source}): ${files.length} candidate(s), ${parsed} re-parsed, ${removed} removed` + (scanned ? ', one incremental scan for XML/config' : '')]
      for (const item of synced.filter(entry => entry.ok).slice(0, 20)) lines.push(`  ${item.path}${item.removed ? ' (removed)' : ''}`)
      for (const item of failed.slice(0, 5)) lines.push(`  skipped ${item.path}: ${item.reason}`)
      return { ok: failed.length === 0, source, files: files.length, parsed, removed, scanned, synced: synced.slice(0, 50), index, text: lines.join('\n') }
    },
  })

  register('code_conventions', {
    name: 'code_conventions',
    description: 'Summarise the conventions an agent should imitate in this project: type suffixes, method prefixes, controller response wrappers, package layering, direct controller→mapper calls, exception style and test ratio, all with counts. Call it before writing code in an unfamiliar module.',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: 'Entries per category, 5-30; defaults to 12' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const active = await activeFor(exec)
      const gate = indexGate(active)
      if (gate) return gate
      const base = root()
      const data = await active.query.conventions({ limit: args.limit })
      const format = list => (list || []).map(item => item.name + ' ' + item.count).join(' · ')
      const lines = []
      lines.push(`project conventions (${data.types} types · ${data.methods} methods · ${data.controllers} controllers)`)
      if (data.typeSuffixes.length) lines.push('type suffixes: ' + format(data.typeSuffixes))
      if (data.methodPrefixes.length) lines.push('method prefixes: ' + format(data.methodPrefixes))
      if (data.responseWrappers.length) lines.push('controller responses: ' + format(data.responseWrappers))
      if (data.annotations && data.annotations.length) lines.push('annotations: ' + format(data.annotations))
      if (data.layers.length) lines.push('package layers: ' + format(data.layers))
      const examples = (data.controllerMapperCalls.examples || [])
        .slice(0, 3)
        .map(item => `${item.type.split('.').pop()}.${item.member} (${relativeTo(base, item.path)}:${item.line})`)
      lines.push(`layering: ${data.controllerMapperCalls.count} controller → mapper direct call(s)` + (examples.length ? ' — ' + examples.join(', ') : ''))
      if (data.exceptions.length) lines.push('exceptions: ' + data.exceptions.map(item => item.name).join(' · '))
      lines.push(`tests: ${data.tests.tests} of ${data.tests.files} files (${data.tests.ratio}%)`)
      return { ok: true, ...data, text: lines.join('\n') }
    },
  })

  register('code_audit', {
    name: 'code_audit',
    description: 'Run deterministic code-quality rules over the index: controller→mapper layering violations, duplicate endpoint mappings, config keys read but never defined (and vice versa), duplicate mapper statement ids, and public service methods with no callers. Use it before a refactor or a review to find suspects quickly.',
    parameters: {
      type: 'object',
      properties: {
        rules: {
          type: 'array',
          items: { type: 'string', enum: ['layering', 'duplicate-endpoint', 'config-missing', 'config-unused', 'duplicate-mapper', 'unused-method', 'transactional-private', 'transactional-self-call', 'async-private', 'async-self-call', 'cache-self-call', 'scheduled-nonpublic'] },
          description: 'Optional subset of rules; defaults to all',
        },
        limit: { type: 'integer', description: 'Examples per rule, 1-20; defaults to 5' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const active = await activeFor(exec)
      const gate = indexGate(active)
      if (gate) return gate
      const base = root()
      const report = await active.query.audit({ rules: args.rules, limit: args.limit })
      const lines = [`audit: ${report.total} finding(s) in ${report.ruleCount} rule(s)`]
      for (const rule of report.rules) {
        if (rule.count === 0) continue
        lines.push('', `[${rule.severity}] ${rule.title} (${rule.count})`)
        for (const item of rule.items) {
          if (item.key) {
            lines.push(`  ${item.key}  ${item.path ? relativeTo(base, item.path) + ':' + item.line : ''}`.trim())
          } else if (item.namespace) {
            lines.push(`  ${item.namespace}.${item.statement}  (${item.count} definitions)`)
          } else if (item.items) {
            lines.push(`  ${item.key}`)
          } else if (item.type) {
            lines.push(`  ${item.type.split('.').pop()}.${item.member}  ${relativeTo(base, item.path)}:${item.line}`)
          }
        }
        if (rule.count > rule.items.length) lines.push(`  … ${rule.count - rule.items.length} more`)
      }
      if (report.total === 0) lines.push('No findings.')
      return { ok: true, ...report, text: lines.join('\n') }
    },
  })

  register('code_search', {
    name: 'code_search',
    description: 'Search the Java project index: symbols, files, Spring endpoints, MyBatis mappers, documentation text (kind "concept", works for Chinese comments), annotations, or plain source text (kind "text", the grep replacement). Returns locations and small metadata, never file bodies. Prefer this over grep and over shell Get-ChildItem/Select-String for repository Java, mapper XML, config, Markdown and SQL.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Name, path fragment, endpoint path, mapper id, Class.method, annotation (@Transactional), source text, or a concept such as "退款金额计算"' },
        kind: { type: 'string', enum: ['symbol', 'file', 'endpoint', 'mapper', 'concept', 'annotation', 'text', 'all'], description: 'Result kind; defaults to all' },
        limit: { type: 'integer', description: 'Max results, 1-80 for structured kinds (text: up to 600 lines); defaults to 20' },
        caseSensitive: { type: 'boolean', description: 'kind "text": match case; defaults to false' },
        wholeWord: { type: 'boolean', description: 'kind "text": match whole words only' },
        regex: { type: 'boolean', description: 'kind "text": treat query as a regular expression (falls back to a full scan)' },
        glob: { type: 'string', description: 'kind "text": only files whose name/path matches this glob, e.g. "*Service.java"' },
        scope: { type: 'string', description: 'kind "text": only files whose path contains this fragment, e.g. "backend-api/"' },
        offset: { type: 'integer', description: 'kind "text": skip this many matches (pagination; response carries next)' },
        symbolKind: { type: 'string', enum: ['class', 'interface', 'enum', 'record', 'method', 'field'], description: 'kind "symbol": only this declaration kind' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const term = String(args.query || '').trim()
      if (!term) fail('query is required')
      const limit = Math.max(1, Math.min(MAX_SEARCH_LIMIT, Number(args.limit) || DEFAULT_SEARCH_LIMIT))
      const kind = String(args.kind || 'all')
      const active = await activeFor(exec)
      const gate = indexGate(active)
      if (gate) return gate
      let items = []
      if (kind === 'file') {
        const result = await active.query.quickOpen({ query: term, limit })
        items = (result.files || []).map(file => ({ kind: 'file', name: file.name, detail: file.rel, path: file.path, line: 1, col: 1 }))
      } else if (kind === 'endpoint') {
        const result = await active.query.endpoints({})
        const needle = term.toLowerCase()
        items = (result.items || []).filter(item => (item.path + ' ' + item.controller + ' ' + item.name).toLowerCase().includes(needle))
          .slice(0, limit)
          .map(item => ({ kind: 'endpoint', name: item.method + ' ' + item.path, detail: item.controller + '.' + item.name, path: item.file, line: item.line, col: 1 }))
      } else if (kind === 'concept') {
        const result = await active.query.searchDocs({ query: term, limit })
        items = (result.results || []).map(row => ({ kind: 'doc', name: row.name, detail: row.preview, path: row.path, line: row.line, col: 1 }))
        if (items.length === 0) {
          return { ok: true, query: term, kind, items: [], fallback: Boolean(result.fallback), text: result.unavailable ? 'Concept search needs SQLite FTS5, which this build lacks.' : 'No documentation matches.' }
        }
      } else if (kind === 'annotation') {
        const result = await active.query.searchAnnotations({ name: term, limit })
        items = result.items || []
        if (items.length === 0) return { ok: true, query: term, kind, items: [], text: 'No annotation matches.' }
      } else if (kind === 'text') {
        const result = await active.query.searchContent({
          query: term,
          caseSensitive: args.caseSensitive === true,
          wholeWord: args.wholeWord === true,
          regex: args.regex === true,
          glob: String(args.glob || ''),
          scope: String(args.scope || ''),
          offset: Math.max(0, Number(args.offset) || 0),
          limit: Math.max(1, Math.min(600, Number(args.limit) || 200)),
        })
        if (result.invalid) return { ok: false, reason: 'bad-regex', query: term, kind, items: [], text: 'Invalid regular expression.' }
        const groups = (result.groups || []).slice(0, 80)
        const rows = []
        for (const group of groups) {
          for (const match of group.matches.slice(0, 20)) {
            rows.push({ kind: 'text', name: basename(group.path), detail: clip(match.preview, 160), path: group.path, line: match.line, col: match.col })
          }
        }
        const header = `text search: ${rows.length} match(es) in ${groups.length} file(s)${result.indexed ? ' · indexed' : ' · scan'}${result.truncated ? ' · truncated' : ''}${result.next ? ' · next offset=' + result.next : ''}`
        const text = rows.length
          ? [header, ...rows.map(row => `${relativeTo(root(), row.path)}:${row.line}:${row.col}  ${row.detail}`)].join('\n')
          : 'No text matches.'
        return { ok: true, query: term, kind, items: rows, indexed: result.indexed === true, truncated: result.truncated === true, next: result.next, text }
      } else {
        const result = await active.query.everywhere({ query: term, limit: MAX_SEARCH_LIMIT })
        items = flattenItems(result.items || [], MAX_SEARCH_LIMIT)
        if (kind === 'symbol') items = items.filter(item => item.kind === 'type' || item.kind === 'method' || item.kind === 'field')
        if (kind === 'mapper') items = items.filter(item => item.kind === 'mapper')
        if (args.symbolKind) {
          const wanted = String(args.symbolKind)
          items = items.filter(item => (wanted === 'method' || wanted === 'field')
            ? item.kind === wanted
            : item.kind === 'type' && (item.typeKind || 'class') === wanted)
        }
        items = items.slice(0, limit)
      }
      const text = items.length ? textForItems(items) : 'No matches.'
      return { ok: true, query: term, kind, items, truncated: items.length >= limit, text }
    },
  })

  register('code_outline', {
    name: 'code_outline',
    description: 'List the declarations or sections of one file with line numbers, without bodies. Covers Java types/members plus Markdown headings, YAML/JSON keys and SQL tables. Use it before reading indexed source.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path, absolute or relative to the project root' },
        includeFields: { type: 'boolean', description: 'Include fields; defaults to true' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const active = await activeFor(exec)
      const gate = indexGate(active)
      if (gate) return gate
      const file = withinRoot(root(), args.path)
      let outline = active.query.fileSymbols ? await active.query.fileSymbols(file) : null
      // Documents and content-only files have no Java symbols; fall back to the
      // document outline instead of returning an empty list.
      if (!outline || !Array.isArray(outline.types) || outline.types.length === 0) {
        outline = await active.query.outline({ path: file })
      }
      const includeFields = args.includeFields !== false
      noteFile({ path: file, tool: 'code_outline', root: root(), line: outline.types && outline.types[0] ? outline.types[0].line : 0 })
      const rows = []
      for (const type of outline.types || []) {
        rows.push({ kind: type.kind, name: type.name, line: type.line, container: type.fqn, signature: type.fqn, annotations: type.annotations || [] })
        for (const child of type.children || []) {
          if (!includeFields && (child.kind === 'field' || child.kind === 'enum-constant')) continue
          rows.push({ kind: child.kind, name: child.name, line: child.line, container: type.name, signature: child.signature || '', annotations: child.annotations || [] })
        }
      }
      const tags = row => (row.annotations && row.annotations.length ? '  @' + row.annotations.join(' @') : '')
      const text = rows.map(row => lineTag(row.line, `${row.kind.padEnd(9)} ${row.name}${row.signature && row.signature !== row.name ? '  ' + clip(row.signature, 120) : ''}${tags(row)}`)).join('\n')
      return { ok: true, path: file, rel: relativeTo(root(), file), items: rows, text: text || 'No symbols.' }
    },
  })

  register('code_read', {
    name: 'code_read',
    description: 'Read one indexed file or a bounded line range with line numbers. Pass only path to start at line 1, line to continue, or symbol to locate a Java declaration. Prefer it over native read and shell Get-Content/cat for Java, mapper XML, config, Markdown and SQL.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path, absolute or relative to the project root' },
        symbol: { type: 'string', description: 'Type or member name to locate; optional if line is given' },
        line: { type: 'integer', description: '1-based start line; defaults to the symbol line, or line 1 when neither is given' },
        maxLines: { type: 'integer', description: 'Max lines to return, 1-400; defaults to 120' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const active = await activeFor(exec)
      const gate = indexGate(active)
      if (gate) return gate
      const file = withinRoot(root(), args.path)
      const maxLines = Math.max(1, Math.min(MAX_READ_LINES, Number(args.maxLines) || DEFAULT_READ_LINES))
      let start = Number(args.line) || 0
      if (!start && args.symbol) {
        const outline = active.query.fileSymbols ? await active.query.fileSymbols(file) : await active.query.outline({ path: file })
        start = symbolLine(outline, args.symbol)
        if (!start) fail('symbol was not found in ' + relativeTo(root(), file), 'not-found')
      }
      // A bare path is a normal read request. Requiring `line` made agents fall
      // back to native read for Markdown, SQL and config files whose outline has
      // no Java symbols.
      if (!start) start = 1
      noteFile({ path: file, tool: 'code_read', root: root(), line: start })
      const lines = active.query && active.query.readLines ? await active.query.readLines(file) : (await readFileLines(file)).lines
      const end = Math.min(lines.length, start - 1 + maxLines)
      const slice = []
      for (let i = start - 1; i < end; i += 1) slice.push([i + 1, lines[i]])
      const text = slice.map(([number, value]) => lineTag(number, value)).join('\n')
      return {
        ok: true,
        path: file,
        rel: relativeTo(root(), file),
        startLine: start,
        endLine: end,
        totalLines: lines.length,
        truncated: end < lines.length,
        next: end < lines.length ? { line: end + 1 } : null,
        lines: slice,
        text,
      }
    },
  })

  register('code_edit', {
    name: 'code_edit',
    description: 'Replace text in one indexed file and refresh the index. Use this instead of native edit for Java/XML/config/Markdown/SQL: it re-indexes the file and reports the replacement count. For several hunks or files, use code_edits instead.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path (absolute or relative to the project root)' },
        oldText: { type: 'string', description: 'Exact text to replace' },
        newText: { type: 'string', description: 'Replacement text (may be empty to delete)' },
        replaceAll: { type: 'boolean', description: 'Replace every occurrence; defaults to the first one' },
        expectedMtime: { type: 'number', description: 'Refuse the write when the file mtime differs (milliseconds)' },
      },
      required: ['path', 'oldText', 'newText'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const active = await activeFor(exec)
      const gate = indexGate(active)
      if (gate) return gate
      const base = root() || sessionCwd(exec)
      const file = withinRoot(base, args.path)
      const oldText = String(args.oldText ?? '')
      const newText = String(args.newText ?? '')
      if (!oldText) fail('oldText is required', 'bad-request')
      let stat = null
      try { stat = await fs.stat(file) } catch { fail('file not found', 'not-found') }
      if (args.expectedMtime !== undefined && Math.abs(Number(args.expectedMtime) - stat.mtimeMs) > 1) {
        fail('file changed on disk since it was read', 'conflict')
      }
      const before = await fs.readFile(file, 'utf8')
      const replaced = replaceNormalized(before, oldText, newText, args.replaceAll === true)
      if (replaced.matches === 0) {
        fail('oldText was not found in ' + relativeTo(base, file) + ' (line endings are normalized; re-read the file after earlier edits)', 'not-found')
      }
      await fs.writeFile(file, replaced.after, 'utf8')
      try { await active.builder.reindexFile(file) } catch { /* the next scan catches up */ }
      noteFile({ path: file, tool: 'code_edit', root: base, line: 1 })
      const changed = args.replaceAll === true ? replaced.matches : 1
      return {
        ok: true,
        path: file,
        rel: relativeTo(base, file),
        replacements: changed,
        text: 'edited ' + relativeTo(base, file) + ' (' + changed + ' replacement' + (changed === 1 ? '' : 's') + '); index refreshed',
      }
    },
  })

  register('code_edits', {
    name: 'code_edits',
    description: 'Apply multiple exact-text edits across one or more indexed files in one call, then refresh the index. Use this instead of native apply_patch/edit when a change spans several hunks or files in Java/XML/config/Markdown/SQL. Every oldText is validated before any file is written.',
    parameters: {
      type: 'object',
      properties: {
        edits: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          description: 'Edits to apply in order; a file may appear more than once.',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'File path (absolute or relative to the project root)' },
              oldText: { type: 'string', description: 'Exact text to replace; line endings are normalized' },
              newText: { type: 'string', description: 'Replacement text (may be empty to delete)' },
              replaceAll: { type: 'boolean', description: 'Replace every occurrence in this edit; defaults to the first one' },
            },
            required: ['path', 'oldText', 'newText'],
            additionalProperties: false,
          },
        },
      },
      required: ['edits'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const active = await activeFor(exec)
      const gate = indexGate(active)
      if (gate) return gate
      const base = root() || sessionCwd(exec)
      const edits = Array.isArray(args.edits) ? args.edits : []
      if (edits.length === 0) fail('edits is required', 'bad-request')
      if (edits.length > 50) fail('at most 50 edits are allowed per call', 'bad-request')
      const staged = new Map()
      // Validate every edit against the current in-memory content first. A
      // failed oldText then leaves all files untouched instead of half-applied.
      for (let index = 0; index < edits.length; index += 1) {
        const edit = edits[index] || {}
        const file = withinRoot(base, edit.path)
        const oldText = String(edit.oldText ?? '')
        const newText = String(edit.newText ?? '')
        if (!oldText) fail('edits[' + index + '].oldText is required', 'bad-request')
        let stage = staged.get(file)
        if (!stage) {
          let before = ''
          try { before = await fs.readFile(file, 'utf8') } catch { fail('file not found: ' + relativeTo(base, file), 'not-found') }
          stage = { file, before, after: before, replacements: 0 }
          staged.set(file, stage)
        }
        const replaced = replaceNormalized(stage.after, oldText, newText, edit.replaceAll === true)
        if (replaced.matches === 0) {
          fail('edits[' + index + '].oldText was not found in ' + relativeTo(base, file) + ' (line endings are normalized; re-read the file after earlier edits)', 'not-found')
        }
        stage.after = replaced.after
        stage.replacements += edit.replaceAll === true ? replaced.matches : 1
      }
      const files = []
      let replacements = 0
      for (const stage of staged.values()) {
        if (stage.after !== stage.before) await fs.writeFile(stage.file, stage.after, 'utf8')
        try { await active.builder.reindexFile(stage.file) } catch { /* the next scan catches up */ }
        noteFile({ path: stage.file, tool: 'code_edits', root: base, line: 1 })
        files.push({ path: stage.file, rel: relativeTo(base, stage.file), replacements: stage.replacements })
        replacements += stage.replacements
      }
      return {
        ok: true,
        files,
        replacements,
        text: 'edited ' + files.length + ' file' + (files.length === 1 ? '' : 's') + ' (' + replacements + ' replacement' + (replacements === 1 ? '' : 's') + '); index refreshed',
      }
    },
  })

  register('code_write', {
    name: 'code_write',
    description: 'Create or overwrite one indexed file and refresh the index. Use it instead of native write for Java/XML/config/Markdown/SQL so the index and verification tools stay aligned.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path (absolute or relative to the project root)' },
        content: { type: 'string', description: 'Complete file content' },
        overwrite: { type: 'boolean', description: 'Required when the file already exists' },
        expectedMtime: { type: 'number', description: 'Refuse an overwrite when the file mtime differs (milliseconds)' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const active = await activeFor(exec)
      const gate = indexGate(active)
      if (gate) return gate
      const base = root() || sessionCwd(exec)
      const file = withinRoot(base, args.path)
      const content = String(args.content ?? '')
      let existing = null
      try { existing = await fs.stat(file) } catch { existing = null }
      if (existing && args.overwrite !== true) fail('file exists; pass overwrite:true to replace it', 'conflict')
      if (existing && args.expectedMtime !== undefined && Math.abs(Number(args.expectedMtime) - existing.mtimeMs) > 1) {
        fail('file changed on disk since it was read', 'conflict')
      }
      await fs.mkdir(dirname(file), { recursive: true })
      await fs.writeFile(file, content, 'utf8')
      try { await active.builder.reindexFile(file) } catch { /* the next scan catches up */ }
      noteFile({ path: file, tool: 'code_write', root: base, line: 1 })
      return {
        ok: true,
        path: file,
        rel: relativeTo(base, file),
        bytes: Buffer.byteLength(content, 'utf8'),
        created: !existing,
        text: (existing ? 'wrote ' : 'created ') + relativeTo(base, file) + '; index refreshed',
      }
    },
  })

  register('code_nav', {
    name: 'code_nav',
    description: 'Resolve Java navigation at a position: definition, references, implementations, callers/callees, or supertypes/subtypes. Returns locations and usage counts instead of code.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['definition', 'references', 'implementations', 'callers', 'callees', 'supertypes', 'subtypes', 'type_hierarchy'] },
        path: { type: 'string', description: 'File path, absolute or relative to the root' },
        line: { type: 'integer', description: '1-based line' },
        column: { type: 'integer', description: '1-based column; defaults to 1' },
        limit: { type: 'integer', description: 'Max locations, 1-300; defaults to 100' },
      },
      required: ['action', 'path', 'line'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const active = await activeFor(exec)
      const gate = indexGate(active)
      if (gate) return gate
      const file = withinRoot(root(), args.path)
      const line = Number(args.line) || 1
      const column = Number(args.column) || 1
      const limit = Math.max(1, Math.min(300, Number(args.limit) || 100))
      const action = String(args.action)
      noteFile({ path: file, tool: 'code_nav', root: root(), line })
      let locations = []
      let counts = null
      let symbol = ''
      let extra = null
      let engine = null
      if (action === 'definition') {
        const result = await active.query.definition({ path: file, line, column })
        locations = result.locations || []
        symbol = (locations[0] && locations[0].name) || ''
      } else if (action === 'references') {
        const result = await active.query.references({ path: file, line, column, limit })
        symbol = result.symbol || ''
        counts = result.counts || null
        for (const group of result.groups || []) {
          for (const match of group.matches || []) {
            locations.push({ path: group.path, line: match.line, col: match.column || 1, kind: match.access || 'reference', name: symbol, preview: clip(match.preview, 160) })
            if (locations.length >= limit) break
          }
          if (locations.length >= limit) break
        }
      } else if (action === 'implementations') {
        const result = await active.query.implementations({ path: file, line, column })
        locations = result.locations || []
      } else if (action === 'type_hierarchy' || action === 'supertypes' || action === 'subtypes') {
        const result = await active.query.typeHierarchy({ path: file, line, column })
        extra = { root: result.root, parents: result.parents || [], children: result.children || [] }
        if (action !== 'subtypes') locations.push(...(result.parents || []).map(item => ({ ...item, kind: 'supertype' })))
        if (action !== 'supertypes') locations.push(...(result.children || []).map(item => ({ ...item, kind: 'subtype' })))
      } else if (action === 'callers' || action === 'callees') {
        // The index answers callers/callees from recorded call sites (no JDK,
        // milliseconds). The javac engine stays as a fallback for positions
        // the index cannot resolve, e.g. lambdas and overload-sensitive code.
        const indexed = action === 'callers'
          ? await active.query.callersOf({ path: file, line, column, limit })
          : await active.query.calleesOf({ path: file, line, column, limit })
        locations = indexed.locations || []
        if (indexed.symbol) symbol = indexed.symbol
        engine = 'index'
        if (locations.length === 0 && javac && findModuleRoot) {
          try {
            const moduleRoot = (await findModuleRoot(file)) || root()
            const result = await javac.query(moduleRoot, { op: action, path: file, line, column })
            locations = (result.locations || []).slice(0, limit)
            engine = 'javac'
          } catch { /* keep the empty index answer */ }
        }
      } else {
        fail('unknown action ' + action)
      }
      const text = locations.length
        ? locations.map(item => `${String(item.kind || 'location').padEnd(12)} ${item.name || ''}  ${item.path || ''}:${item.line || 1}${item.preview ? '  ' + item.preview : ''}`).join('\n')
        : 'No locations.'
      return { ok: true, action, symbol, counts, engine, locations: locations.slice(0, limit), extra, text }
    },
  })

  register('code_path', {
    name: 'code_path',
    description: 'Find the shortest call chain between two Java methods (or into a type). Answers "how does this reach that" and "who eventually calls into this" without reading files. Accepts Type.method, pkg.Type#method, File.java:123 or a bare type name.',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Start method or type, e.g. OrderController.create, com.acme.OrderService#place, src/main/java/Foo.java:42' },
        to: { type: 'string', description: 'Target method, or a type to ask what reaches it' },
        maxDepth: { type: 'integer', description: 'Max hops, 1-12; defaults to 8' },
      },
      required: ['from', 'to'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const active = await activeFor(exec)
      const gate = indexGate(active)
      if (gate) return gate
      const fromText = String(args.from || '').trim()
      const toText = String(args.to || '').trim()
      if (!fromText || !toText) fail('from and to are required')
      const base = root()
      const resolve = (text) => {
        const match = /^(.*\.java):(\d+)(?::(\d+))?$/i.exec(text)
        if (match && !isAbsolute(match[1])) {
          return active.query.resolveSymbolRef(`${join(base, match[1])}:${match[2]}${match[3] ? ':' + match[3] : ''}`)
        }
        return active.query.resolveSymbolRef(text)
      }
      const [from, to] = await Promise.all([resolve(fromText), resolve(toText)])
      if (!from) {
        return { ok: false, reason: 'unknown-from', from: fromText, text: `Could not resolve "${fromText}" in the index. Use Type.method, pkg.Type#method or File.java:line.` }
      }
      if (!to) {
        return { ok: false, reason: 'unknown-to', to: toText, text: `Could not resolve "${toText}" in the index. Use Type.method, pkg.Type#method or File.java:line.` }
      }
      const result = await active.query.callPath({ from, to, maxDepth: args.maxDepth })
      const nodes = result.nodes || []
      const edges = result.edges || []
      const lines = []
      nodes.forEach((node, index) => {
        if (index > 0) {
          const edge = edges[index - 1] || {}
          lines.push(`  ↓ called at ${edge.path ? relativeTo(base, edge.path) : '?'}:${edge.line || 1}`)
        }
        lines.push(`${node.type}.${node.member}${node.arity != null ? '/' + node.arity : ''}  ${node.path ? relativeTo(base, node.path) : ''}:${node.line || 1}`)
      })
      const text = result.ok
        ? lines.join('\n')
        : `No call path found from ${from.type}${from.member ? '.' + from.member : ''} to ${to.type}${to.member ? '.' + to.member : ''} within ${result.hops || 0} hops.`
          + ' The chain may pass through code the index cannot resolve (reflection, lambdas, framework callbacks, dynamic proxies).'
      return {
        ok: Boolean(result.ok),
        reason: result.reason || null,
        hops: result.hops || 0,
        nodes: nodes.slice(0, 40),
        edges: edges.slice(0, 40),
        truncated: Boolean(result.truncated),
        text,
      }
    },
  })

  register('code_impact', {
    name: 'code_impact',
    description: 'Impact analysis for a change: reverse call graph (transitive callers, endpoints, tests) for a method, mapper SQL for table:<name>, definitions and readers for config:<key>, and server/Feign clients for endpoint:<METHOD> <path>. Accepts Type.method, pkg.Type#method, File.java:line or those prefixed subjects.',
    parameters: {
      type: 'object',
      properties: {
        subject: { type: 'string', description: 'Method to analyse: OrderService#place, com.acme.OrderService#place, or src/main/java/Foo.java:42' },
        depth: { type: 'integer', description: 'Levels of callers, 1-6; defaults to 3' },
        includeEndpoints: { type: 'boolean', description: 'Annotate callers exposed as HTTP endpoints; defaults to true' },
      },
      required: ['subject'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const active = await activeFor(exec)
      const gate = indexGate(active)
      if (gate) return gate
      const base = root()
      const subject = String(args.subject || '').trim()
      if (!subject) fail('subject is required')

      // `endpoint:GET /orders/{id}` — server side plus every Feign client that
      // calls the same URL, and the Java methods that call those clients.
      const endpointPrefix = /^endpoint:(.+)$/i.exec(subject)
      if (endpointPrefix) {
        const spec = endpointPrefix[1].trim()
        const parsed = /^(?:(GET|POST|PUT|DELETE|PATCH|ANY)\s+)?(\/.*)$/i.exec(spec)
        const report = await active.query.endpointImpact({ path: parsed ? parsed[2] : spec, method: parsed ? parsed[1] : '' })
        const displayPath = (report.servers[0] && report.servers[0].path) || (report.clients[0] && report.clients[0].path) || report.path
        const lines = [`impact of endpoint ${report.method === 'ANY' ? '' : report.method + ' '}${displayPath}`.replace('  ', ' ')]
        if (report.servers.length > 0) {
          lines.push(`server (${report.servers.length})`)
          for (const item of report.servers.slice(0, 6)) {
            lines.push(`  ${String(item.controller || '').split('.').pop()}.${item.name}  ${relativeTo(base, item.file)}:${item.line}`)
          }
        } else {
          lines.push('server: no controller mapping found in the index')
        }
        if (report.clients.length > 0) {
          lines.push('', `feign clients (${report.clients.length})`)
          for (const item of report.clients.slice(0, 10)) {
            lines.push(`  ${item.client}.${item.name}  ${relativeTo(base, item.file)}:${item.line}`)
          }
        } else {
          lines.push('', 'feign clients: none call this URL from this repository')
        }
        const callers = report.clients.flatMap(item => item.callers)
        if (callers.length > 0) {
          lines.push('', `callers of the client methods (${callers.length})`)
          for (const caller of callers.slice(0, 12)) {
            lines.push(`  ${caller.type.split('.').pop()}.${caller.member}  ${relativeTo(base, caller.path)}:${caller.line}`)
          }
          if (callers.length > 12) lines.push(`  … ${callers.length - 12} more`)
        }
        if (report.servers.length === 0 && report.clients.length === 0) {
          const { items } = await active.query.endpoints({})
          const similar = (items || []).filter(item => item.path && item.path.includes(report.path.split('/').filter(Boolean).pop() || '')).slice(0, 5)
          if (similar.length > 0) lines.push('', 'similar endpoints: ' + similar.map(item => item.method + ' ' + item.path).join(', '))
        }
        return { ok: true, kind: 'endpoint', ...report, text: lines.join('\n') }
      }

      // `config:app.timeout` — where the value is defined and where code reads it.
      const configPrefix = /^config:(.+)$/i.exec(subject)
      if (configPrefix) {
        const report = await active.query.configImpact({ key: configPrefix[1].trim() })
        const lines = [`impact of config ${report.key}`]
        if (report.definitions.length > 0) {
          lines.push(`defined in ${report.definitions.length} place(s)`)
          for (const item of report.definitions.slice(0, 12)) {
            const value = String(item.value || '').slice(0, 60)
            lines.push(`  ${relativeTo(base, item.path)}:${item.line}  = ${value}`)
          }
          if (report.definitions.length > 12) lines.push(`  … ${report.definitions.length - 12} more`)
        }
        if (report.usages.length > 0) {
          lines.push('', `read in ${report.usages.length} place(s)`)
          for (const item of report.usages.slice(0, 12)) {
            lines.push(`  ${relativeTo(base, item.path)}:${item.line}  ${item.source}${item.detail ? ' (default ' + item.detail + ')' : ''}`)
          }
          if (report.usages.length > 12) lines.push(`  … ${report.usages.length - 12} more`)
        }
        if (report.prefixes.length > 0) {
          lines.push('', 'bound by @ConfigurationProperties')
          for (const item of report.prefixes.slice(0, 8)) {
            lines.push(`  ${relativeTo(base, item.path)}:${item.line}  prefix ${item.key}`)
          }
        }
        if (report.related.definitions.length > 0 || report.related.usages.length > 0) {
          lines.push('', `related keys under ${report.key}.`)
          for (const item of report.related.definitions.slice(0, 10)) {
            lines.push(`  ${item.key}  ${relativeTo(base, item.path)}:${item.line}  = ${String(item.value || '').slice(0, 50)}`)
          }
          for (const item of report.related.usages.slice(0, 6)) {
            lines.push(`  ${item.key}  ${relativeTo(base, item.path)}:${item.line}  ${item.source}`)
          }
        }
        if (lines.length === 1) {
          lines.push('No definition or usage found in the index.')
          if (report.suggestions.length > 0) lines.push('similar keys: ' + report.suggestions.slice(0, 10).join(', '))
        }
        return { ok: true, kind: 'config', ...report, text: lines.join('\n') }
      }

      // `table:orders` (or a plain snake_case name that exists) switches to the
      // SQL side of the graph: mapper statements plus their Java callers.
      const tablePrefix = /^table:(.+)$/i.exec(subject)
      let tableName = tablePrefix ? tablePrefix[1].trim() : ''
      if (!tableName && /^[a-z][a-z0-9_]*$/.test(subject)) {
        const probe = await active.query.tableImpact({ table: subject, limit: 1 })
        if (probe.refs.length > 0) tableName = subject
      }
      if (tableName) {
        const report = await active.query.tableImpact({ table: tableName })
        const lines = [`impact of table ${report.table}`]
        if (report.refs.length === 0) {
          lines.push('No mapper SQL names this table in the index.')
          if (report.suggestions.length > 0) lines.push('similar tables: ' + report.suggestions.slice(0, 10).join(', '))
          return { ok: true, kind: 'table', table: report.table, refs: [], mappers: [], callers: [], suggestions: report.suggestions, text: lines.join('\n') }
        }
        lines.push(`${report.mappers.length} mapper statement(s) in ${report.refs.length} reference(s)`)
        const byNamespace = new Map()
        for (const mapper of report.mappers) {
          const key = mapper.namespace || '(anonymous)'
          const entry = byNamespace.get(key) || { namespace: key, path: mapper.path, count: 0, statements: [] }
          entry.count += 1
          if (!entry.path && mapper.path) entry.path = mapper.path
          if (entry.statements.length < 5) entry.statements.push(mapper.statement)
          byNamespace.set(key, entry)
        }
        const namespaces = [...byNamespace.values()].sort((a, b) => b.count - a.count)
        lines[1] = `${report.mappers.length} mapper statement(s) in ${namespaces.length} mapper class(es)`
        for (const entry of namespaces.slice(0, 12)) {
          lines.push(`  ${String(entry.namespace).split('.').pop()}  ${entry.path ? relativeTo(base, entry.path) : ''}  (${entry.count})  ` +
            entry.statements.join(', ') + (entry.count > entry.statements.length ? ' …' : ''))
        }
        if (namespaces.length > 12) lines.push(`  … ${namespaces.length - 12} more mapper classes`)
        if (report.callers.length > 0) {
          const byType = new Map()
          for (const caller of report.callers) {
            const entry = byType.get(caller.type) || { type: caller.type, path: caller.path, methods: [] }
            if (!entry.path && caller.path) entry.path = caller.path
            if (entry.methods.length < 4) entry.methods.push(caller.member)
            byType.set(caller.type, entry)
          }
          const classes = [...byType.values()]
          lines.push('', `called from ${report.callers.length} method(s) in ${classes.length} class(es)`)
          for (const entry of classes.slice(0, 12)) {
            lines.push(`  ${entry.type.split('.').pop()}  ${entry.path ? relativeTo(base, entry.path) : ''}  ${entry.methods.join(', ')}` +
              (entry.methods.length >= 4 ? ' …' : ''))
          }
          if (classes.length > 12) lines.push(`  … ${classes.length - 12} more classes`)
        } else {
          lines.push('', 'No Java callers found (BaseMapper methods or raw SQL may bypass the index).')
        }
        return { ok: true, kind: 'table', ...report, text: lines.join('\n') }
      }

      const positional = /^(.*\.java):(\d+)(?::(\d+))?$/i.exec(subject)
      const resolved = positional && !isAbsolute(positional[1])
        ? await active.query.resolveSymbolRef(`${join(base, positional[1])}:${positional[2]}${positional[3] ? ':' + positional[3] : ''}`)
        : await active.query.resolveSymbolRef(subject)
      if (!resolved) {
        return { ok: false, reason: 'unknown-subject', text: `Could not resolve "${subject}" in the index. Use Type.method or File.java:line.` }
      }
      const result = await active.query.impactOf({ type: resolved.type, member: resolved.member, arity: resolved.arity, depth: args.depth })
      noteFile({ path: resolved.path, tool: 'code_impact', root: base, line: resolved.line })

      const byController = new Map()
      if (args.includeEndpoints !== false) {
        try {
          const list = await active.query.endpoints({})
          for (const item of list.items || []) {
            const controller = String(item.controller || '')
            if (!controller) continue
            const routes = byController.get(controller) || []
            routes.push(`${item.method || 'ANY'} ${item.path || ''}`.trim())
            byController.set(controller, routes)
          }
        } catch { /* endpoints are optional enrichment */ }
      }
      const endpointsFor = (typeFqn) => {
        const simple = String(typeFqn || '').split('.').pop()
        return byController.get(simple) || []
      }
      const isTest = (path) => /[\\/]src[\\/]test[\\/]/i.test(path) || /Tests?\.java$/i.test(path) || /IT\.java$/i.test(path)

      const lines = []
      let endpointCount = 0
      let testCount = 0
      const affectedEndpoints = new Set()
      const affectedTests = new Set()
      const levelCounts = result.levels.map(level => level.length)
      lines.push(`impact of ${result.root.type}${result.root.member ? '.' + result.root.member : ''}` + (resolved.path ? `  (${relativeTo(base, resolved.path)}:${resolved.line})` : ''))
      lines.push(`${result.total}${result.truncated ? '+' : ''} caller${result.total === 1 ? '' : 's'} in ${result.levels.length} level${result.levels.length === 1 ? '' : 's'}` +
        (levelCounts.length ? ' — ' + levelCounts.map((count, index) => 'L' + (index + 1) + ' ' + count).join(', ') : ''))
      for (const node of result.levels.flat()) {
        for (const route of endpointsFor(node.type)) affectedEndpoints.add(route)
        if (isTest(node.path)) affectedTests.add(node.type.split('.').pop())
      }
      for (const route of endpointsFor(resolved.type)) affectedEndpoints.add(route)
      endpointCount = affectedEndpoints.size
      testCount = affectedTests.size
      if (endpointCount > 0) lines.push('endpoints: ' + [...affectedEndpoints].slice(0, 8).join(', ') + (endpointCount > 8 ? ' …' : ''))
      if (testCount > 0) lines.push('tests: ' + [...affectedTests].slice(0, 6).join(', ') + (testCount > 6 ? ' …' : ''))
      const SHOWN = 10
      for (const level of result.levels) {
        lines.push('')
        lines.push(`L${level[0].level}`)
        for (const node of level.slice(0, SHOWN)) {
          const routes = endpointsFor(node.type)
          const tags = []
          if (routes.length > 0) tags.push(routes.slice(0, 2).join(' / '))
          if (isTest(node.path)) tags.push('test')
          lines.push(`  ${node.type.split('.').pop()}.${node.member}${node.arity != null ? '/' + node.arity : ''}  ${node.path ? relativeTo(base, node.path) : ''}:${node.line}` +
            (node.site ? `  ← call at :${node.site.line}` : '') + (tags.length ? '  [' + tags.join('; ') + ']' : ''))
        }
        if (level.length > SHOWN) lines.push(`  … ${level.length - SHOWN} more in this level`)
      }
      if (result.levels.length === 0) lines.push('No callers found in the index (entry point, reflection, or framework callbacks).')
      if (result.truncated) lines.push('', 'Truncated: raise `depth` for more levels, or analyse a more specific method.')
      const text = lines.slice(0, 80).join('\n')
      return {
        ok: true,
        root: result.root,
        total: result.total,
        truncated: result.truncated,
        levelCounts,
        levels: result.levels.slice(0, 4).map(level => level.slice(0, 40).map(node => ({
          type: node.type, member: node.member, path: node.path, line: node.line,
          site: node.site, level: node.level, test: isTest(node.path), endpoints: endpointsFor(node.type),
        }))),
        endpoints: endpointCount,
        tests: testCount,
        text,
      }
    },
  })

  register('code_verify', {
    name: 'code_verify',
    description: 'Compile the affected Maven module(s) with javac and report errors and warnings for the given Java files (or for the working-tree changes). Use it after editing Java to catch broken references before finishing. It never writes into the workspace and never runs tests.',
    parameters: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: 'Java files to verify; defaults to working-tree changes' },
        limit: { type: 'integer', description: 'Max diagnostics, 1-200; defaults to 60' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const base = sessionCwd(exec) || root()
      if (!base) fail('no project root is selected', 'no-root')
      if (!javac || typeof javac.verify !== 'function' || typeof findModuleRoot !== 'function') {
        return { ok: false, reason: 'engine-unavailable', text: 'javac verification is unavailable in this session.' }
      }
      const limit = Math.max(1, Math.min(200, Number(args.limit) || 60))

      let files = []
      if (Array.isArray(args.paths) && args.paths.length > 0) {
        files = args.paths.map(item => withinRoot(base, String(item))).filter(file => /\.java$/i.test(file))
      } else {
        const status = await gitStatus(base)
        if (!status.available) return { ok: false, reason: 'not-a-repository', text: 'The project is not a Git repository; pass paths explicitly.' }
        const changed = (status.files || []).filter(file => file.status !== 'D' && /\.java$/i.test(file.rel))
        files = changed.map(file => join(status.repo || base, file.rel))
      }
      if (files.length === 0) return { ok: true, checked: 0, items: [], text: 'Nothing to verify: no changed Java files.' }
      for (const file of files) noteFile({ path: file, tool: 'code_verify', root: base, line: 0 })

      const byModule = new Map()
      for (const file of files) {
        const moduleRoot = (await findModuleRoot(file)) || ''
        const bucket = byModule.get(moduleRoot) || []
        bucket.push(file)
        byModule.set(moduleRoot, bucket)
      }
      if ([...byModule.keys()].every(key => !key)) {
        return { ok: false, reason: 'no-module', files: files.map(file => relativeTo(base, file)), text: 'No pom.xml above the given files; javac verification needs a Maven module to resolve the classpath.' }
      }

      const modules = []
      const items = []
      for (const [moduleRoot, moduleFiles] of [...byModule.entries()].slice(0, 3)) {
        if (!moduleRoot) continue
        try {
          const result = await javac.verify(moduleRoot, moduleFiles)
          const wanted = new Set(moduleFiles.map(file => resolve(file).toLowerCase()))
          for (const item of result.items) {
            const absolute = isAbsolute(item.path) ? resolve(item.path) : resolve(join(moduleRoot, item.path))
            items.push({
              path: absolute,
              rel: relativeTo(base, absolute),
              line: item.line || 1,
              severity: item.severity,
              message: clip(item.message, 400),
              target: wanted.has(absolute.toLowerCase()),
            })
          }
          modules.push({ root: relativeTo(base, moduleRoot), files: moduleFiles.length, errors: result.items.filter(i => i.severity === 'error').length, code: result.code })
        } catch (error) {
          modules.push({ root: relativeTo(base, moduleRoot), files: moduleFiles.length, error: String(error?.message || error) })
        }
      }

      const target = items.filter(item => item.target)
      const others = items.filter(item => !item.target)
      const targetErrors = target.filter(item => item.severity === 'error').length
      const targetWarnings = target.filter(item => item.severity === 'warning').length
      const otherErrors = others.filter(item => item.severity === 'error').length
      const failedModules = modules.filter(module => module.error)
      const shown = [...target, ...others].slice(0, limit)
      const lines = []
      if (failedModules.length > 0) {
        for (const module of failedModules) lines.push(`could not verify ${module.root || '.'}: ${module.error}`)
      }
      if (shown.length === 0) {
        if (failedModules.length === 0) lines.push(`No diagnostics: ${modules.map(module => module.files + ' file(s) in ' + (module.root || '.')).join(', ')} compile cleanly.`)
      } else {
        lines.push(`${targetErrors} error(s), ${targetWarnings} warning(s) in the requested file(s)` +
          (otherErrors > 0 ? `; ${otherErrors} more in related files` : ''))
        let currentFile = ''
        for (const item of shown) {
          if (item.rel !== currentFile) {
            currentFile = item.rel
            lines.push('')
            lines.push(currentFile)
          }
          lines.push(`  ${item.line.toString().padStart(5)}  ${item.severity.padEnd(7)} ${item.message}${item.target ? '' : '  (other file)'}`)
        }
        if (target.length + others.length > shown.length) lines.push(`… ${target.length + others.length - shown.length} more`)
        if (targetErrors === 0 && otherErrors > 0) {
          lines.push('', 'Note: diagnostics in related files often come from annotation processing (Lombok) on implicitly compiled sources, not from your edit.')
        }
      }
      return {
        ok: targetErrors === 0 && failedModules.length === 0,
        checked: files.length,
        modules,
        errors: targetErrors,
        warnings: targetWarnings,
        otherErrors,
        items: shown.map(item => ({ rel: item.rel, line: item.line, severity: item.severity, message: item.message, target: item.target })),
        text: lines.join('\n'),
      }
    },
  })

  register('code_test', {
    name: 'code_test',
    description: 'Select the tests that exercise the given files or symbols (call-graph callers under src/test plus the XTest naming convention) and run them with Maven (`mvn -o test -Dtest=...`), parsing Surefire totals. Slow (seconds to minutes) — use code_verify for a compile-only check.',
    parameters: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: 'Files whose tests to run; defaults to the git working-tree changes' },
        classes: { type: 'array', items: { type: 'string' }, description: 'Explicit test classes to run instead of selecting them' },
        timeoutMs: { type: 'integer', description: 'Kill the run after this many milliseconds (default 900000)' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const active = await activeFor(exec)
      const gate = indexGate(active)
      if (gate) return gate
      const base = sessionCwd(exec) || root()
      if (!base) fail('no project root is selected', 'no-root')
      const requested = Array.isArray(args.paths) && args.paths.length > 0
        ? args.paths.map(item => withinRoot(base, String(item)))
        : []
      let classes = Array.isArray(args.classes) ? args.classes.map(item => String(item)).filter(Boolean).slice(0, 40) : []
      let selection = []
      if (classes.length === 0) {
        let files = requested
        if (files.length === 0) {
          const status = await gitStatus(base)
          if (status.available && status.repo) files = (status.files || []).map(file => join(status.repo || base, file.rel))
        }
        const types = []
        for (const file of files) {
          try {
            const symbols = await active.query.fileSymbols(file)
            for (const type of symbols.types || []) types.push(type.fqn)
          } catch { /* a deleted file has no symbols */ }
        }
        selection = types.length > 0 ? await active.query.testsFor({ types }) : []
        classes = selection.map(row => row.name)
      }
      if (classes.length === 0) {
        return { ok: true, classes: [], selection: [], text: 'No tests found for the given files (no test callers and no XTest class).' }
      }
      const moduleDir = typeof findModuleRoot === 'function'
        ? await findModuleRoot(requested[0] || base)
        : base
      const result = await runTests({ cwd: moduleDir || base, classes, timeoutMs: args.timeoutMs })
      const summary = result.summary || { tests: 0, failures: 0, errors: 0, skipped: 0 }
      const lines = [
        'tests: ' + classes.join(', '),
        `ran: ${summary.tests || 0}  failures: ${summary.failures || 0}  errors: ${summary.errors || 0}  skipped: ${summary.skipped || 0}`,
        'module: ' + relativeTo(root(), moduleDir || base),
        result.timedOut ? 'timed out after ' + (args.timeoutMs || 900000) + ' ms' : 'exit: ' + result.code,
      ]
      if ((summary.failed || []).length > 0) {
        lines.push('failed:')
        for (const failure of summary.failed.slice(0, 10)) lines.push('  ' + clip(failure, 160))
      }
      if (!result.ok && !result.timedOut) {
        const tail = String(result.output || '').trim().split('\n').slice(-6).join('\n')
        if (tail) lines.push('', tail)
      }
      return {
        ok: Boolean(result.ok),
        classes,
        selection,
        summary,
        exitCode: result.code ?? null,
        timedOut: Boolean(result.timedOut),
        command: result.command || '',
        text: lines.join('\n'),
      }
    },
  })

  register('code_flow', {
    name: 'code_flow',
    description: 'Compressed call chain from an entry point down to the data layer: controller → service → mapper, with the SQL tables reached. Accepts an endpoint path (GET /orders/{id}), Type.method or File.java:line. Use it to understand one request without reading the intermediate files.',
    parameters: {
      type: 'object',
      properties: {
        entry: { type: 'string', description: 'GET /orders/{id}, /orders/{id}, OrderController.create, or a File.java:line reference' },
        depth: { type: 'integer', description: 'Max call depth, 1-10; defaults to 6' },
        breadth: { type: 'integer', description: 'Max callees per node, 1-10; defaults to 4' },
        budget: { type: 'integer', description: 'Approximate max characters, 1000-20000; defaults to 8000' },
      },
      required: ['entry'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const active = await activeFor(exec)
      const gate = indexGate(active)
      if (gate) return gate
      const base = root()
      const entry = String(args.entry || '').trim()
      if (!entry) fail('entry is required')
      const budget = Math.max(1000, Math.min(20000, Number(args.budget) || 8000))

      let start = null
      let endpoint = null
      const endpointText = /^(?:(GET|POST|PUT|DELETE|PATCH|ANY)\s+)?(\/.*)$/i.exec(entry)
      if (endpointText || /^endpoint:/i.test(entry)) {
        const wanted = endpointText ? endpointText[2] : entry.replace(/^endpoint:/i, '')
        const wantedMethod = endpointText ? String(endpointText[1] || '').toUpperCase() : ''
        const list = await active.query.endpoints({})
        const items = (list.items || []).filter(item => {
          if (!item.path) return false
          const samePath = item.path === wanted || item.path.replace(/\{[^}]+\}/g, '{}') === wanted.replace(/\{[^}]+\}/g, '{}')
          if (!samePath) return false
          return !wantedMethod || String(item.method || '').toUpperCase() === wantedMethod
        })
        const hit = items[0]
        if (!hit) {
          const sample = (list.items || []).filter(item => item.path && item.path.toLowerCase().includes(wanted.toLowerCase())).slice(0, 5)
          return {
            ok: false,
            reason: 'unknown-endpoint',
            text: `No endpoint matches "${entry}".` + (sample.length ? '\nDid you mean: ' + sample.map(item => item.method + ' ' + item.path).join(', ') : ''),
          }
        }
        endpoint = hit
        // The endpoint line is the mapping annotation, not the method; resolve
        // the controller type from the file contents instead.
        try {
          const symbols = await active.query.fileSymbols(hit.file)
          const type = (symbols.types || []).find(item => item.name === hit.controller) || (symbols.types || [])[0]
          if (type) {
            const member = (type.children || []).find(child => child.name === hit.name && child.kind === 'method')
            start = {
              type: type.fqn,
              member: hit.name,
              path: hit.file,
              line: member ? member.line : (type.line || hit.line),
              kind: 'method',
            }
          }
        } catch { /* fall back to the position */ }
        if (!start) start = await active.query.resolveSymbolRef(`${hit.file}:${hit.line}`)
        if (!start) start = { type: hit.controller || '', member: hit.name || '', path: hit.file, line: hit.line }
      } else {
        const positional = /^(.*\.java):(\d+)(?::(\d+))?$/i.exec(entry)
        start = positional && !isAbsolute(positional[1])
          ? await active.query.resolveSymbolRef(`${join(base, positional[1])}:${positional[2]}${positional[3] ? ':' + positional[3] : ''}`)
          : await active.query.resolveSymbolRef(entry)
      }
      if (!start || !start.type || !start.member) {
        return { ok: false, reason: 'unknown-entry', text: `Could not resolve "${entry}". Use an endpoint path, Type.method or File.java:line.` }
      }
      noteFile({ path: start.path, tool: 'code_flow', root: base, line: start.line })

      const flow = await active.query.flowOf({
        type: start.type,
        member: start.member,
        depth: args.depth,
        breadth: args.breadth,
      })
      flow.root.path = start.path
      flow.root.line = start.line

      const lines = []
      lines.push(`flow: ${endpoint ? String(endpoint.method || 'ANY') + ' ' + endpoint.path + ' → ' : ''}${start.type.split('.').pop()}.${start.member}  ${start.path ? relativeTo(base, start.path) : ''}:${start.line || 1}`)
      lines.push(`${flow.nodes} node(s)${flow.truncated ? ' (truncated)' : ''}${flow.tables.length ? ' · tables: ' + flow.tables.join(', ') : ''}`)
      const walk = (node, indent) => {
        if (lines.join('\n').length > budget) return
        const location = node.path ? `${relativeTo(base, node.path)}:${node.line || 1}` : ''
        const tags = []
        if (node.tables && node.tables.length) tags.push('SQL: ' + node.tables.join(', '))
        else if (node.mapper) tags.push('mapper')
        const suffix = tags.length ? '  [' + tags.join(' · ') + ']' : ''
        lines.push('  '.repeat(indent) + `${node.type.split('.').pop()}.${node.member}${node.arity != null ? '/' + node.arity : ''}  ${location}${suffix}`)
        for (const child of node.children) {
          if (lines.join('\n').length > budget) return
          walk(child, indent + 1)
        }
      }
      walk(flow.root, 0)
      if (flow.truncated) lines.push('… truncated: lower breadth/depth or raise maxNodes')
      return {
        ok: true,
        entry,
        endpoint: endpoint ? { method: endpoint.method, path: endpoint.path } : null,
        start: { type: start.type, member: start.member, path: start.path, line: start.line },
        nodes: flow.nodes,
        tables: flow.tables,
        truncated: flow.truncated,
        tree: flow.root,
        text: lines.join('\n'),
      }
    },
  })

  register('code_review', {
    name: 'code_review',
    description: 'Review the working-tree changes in one call: changed files and hunks, the symbols each hunk touches with their direct caller counts, structural risks (public signature / endpoint path / config key changes), optional javac verification, and audit findings limited to the changed files. Use it before reporting a change as done.',
    parameters: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: 'Limit the review to these files; defaults to all working-tree changes' },
        verify: { type: 'boolean', description: 'Also compile the changed Java files; defaults to true' },
        limit: { type: 'integer', description: 'Max files/symbols to report, 1-20; defaults to 8' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const active = await activeFor(exec)
      const gate = indexGate(active)
      if (gate) return gate
      const base = sessionCwd(exec) || root()
      if (!base) fail('no project root is selected', 'no-root')
      const review = await buildReview({ query: active.query, base, paths: args.paths, limit: args.limit })
      if (!review.ok) return review
      for (const file of review.files) {
        noteFile({ path: join(review.repo || base, file.rel), tool: 'code_review', root: base, line: 0 })
      }

      let verify = null
      if (args.verify !== false) {
        const javaFiles = review.files.filter(file => /\.java$/i.test(file.rel)).map(file => join(review.repo || base, file.rel))
        const definition = definitions.get('code_verify')
        if (definition && javaFiles.length > 0) {
          verify = await definition.execute({ paths: javaFiles, limit: 40 }, exec)
        }
      }

      const changedPaths = new Set(review.files.map(file => String(file.rel).replace(/\\/g, '/')))
      const audit = await active.query.audit({ limit: 3 })
      const auditHits = []
      for (const rule of audit.rules) {
        const items = (rule.items || []).filter(item => {
          const rel = path => relative(review.repo || base, path).replace(/\\/g, '/')
          if (item.path) return changedPaths.has(rel(item.path))
          if (Array.isArray(item.items)) return item.items.some(candidate => candidate.path && changedPaths.has(rel(candidate.path)))
          return false
        })
        if (items.length > 0) auditHits.push({ rule: rule.title, id: rule.id, count: items.length, items })
      }

      const lines = [`review: ${review.totals.files} file(s) (+${review.totals.added} -${review.totals.removed})${review.branch ? ', branch ' + review.branch : ''}`]
      for (const file of review.files.slice(0, 12)) {
        lines.push('')
        lines.push(`${file.status} ${file.rel}  +${file.added} -${file.removed}`)
        if (file.symbols.length > 0) {
          lines.push('  symbols: ' + file.symbols.map(symbol => `${symbol.type.split('.').pop()}.${symbol.name} (${symbol.callers})`).join(', '))
        }
        for (const risk of file.risks) lines.push(`  risk[${risk.kind}]: ${risk.detail}`)
      }
      if (verify) {
        lines.push('', `verify: ${verify.ok ? 'no errors' : verify.errors + ' error(s)'}` + (verify.warnings ? `, ${verify.warnings} warning(s)` : '') +
          (verify.otherErrors ? ` (${verify.otherErrors} in related files)` : ''))
      }
      if (auditHits.length > 0) {
        lines.push('', 'audit in changed files: ' + auditHits.map(hit => `${hit.rule} (${hit.count})`).join(', '))
      }
      if (review.risks.length === 0 && !(verify && verify.errors)) {
        lines.push('', 'No structural risks found; still read the hunks before reporting done.')
      }
      return {
        ok: true,
        ...review,
        verify,
        audit: auditHits,
        text: lines.join('\n'),
      }
    },
  })

  register('code_merge_check', {
    name: 'code_merge_check',
    description: 'Check a branch for semantic merge breaks: index the target branch in a throwaway git worktree, compare symbol tables, and report methods you deleted or re-typed together with the call sites on the other branch that still call them (and the reverse). Slow by nature: it indexes the other branch (seconds).',
    parameters: {
      type: 'object',
      properties: {
        branch: { type: 'string', description: 'Target branch, defaults to main (origin/main and master are tried as fallbacks)' },
        limit: { type: 'integer', description: 'Max breaks per direction, 1-100; defaults to 20' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const active = await activeFor(exec)
      const gate = indexGate(active)
      if (gate) return gate
      const base = sessionCwd(exec) || root()
      if (!base) fail('no project root is selected', 'no-root')
      const status = await gitStatus(base)
      if (!status.available || !status.repo) {
        return { ok: false, reason: 'not-a-repository', text: 'The project is not a Git repository.' }
      }
      if (!active.store) return { ok: false, reason: 'no-index', text: 'The code index is not ready.' }
      const relativeBase = relative(status.repo, base).replace(/\\/g, '/')
      const subdir = relativeBase.startsWith('..') ? '' : relativeBase

      const report = await mergeCheck({
        repo: status.repo,
        currentStore: active.store,
        branch: String(args.branch || 'main'),
        subdir,
        limit: args.limit,
        log,
      })
      if (!report.ok) return report

      const lines = [`merge check against ${report.branch} (${report.commit.slice(0, 8)}): ${report.files.theirs} file(s) there, ${report.files.mine} here`]
      const theirs = report.breaks.filter(item => item.direction === 'theirs-calls-deleted-here')
      const mine = report.breaks.filter(item => item.direction === 'here-calls-deleted-there')
      if (theirs.length > 0) {
        lines.push('', `${theirs.length} call(s) on ${report.branch} would break (method deleted here)`)
        for (const item of theirs.slice(0, 12)) {
          lines.push(`  ${item.target.type.split('.').pop()}.${item.target.name}/${item.target.arity ?? ''}  ${item.target.rel}:${item.target.line}`)
          lines.push(`    called by ${item.caller.type.split('.').pop()}.${item.caller.member}  ${item.caller.rel}:${item.caller.line}`)
        }
      }
      if (mine.length > 0) {
        lines.push('', `${mine.length} call(s) here would break (method deleted on ${report.branch})`)
        for (const item of mine.slice(0, 12)) {
          lines.push(`  ${item.target.type.split('.').pop()}.${item.target.name}/${item.target.arity ?? ''}  ${item.target.rel}:${item.target.line}`)
          lines.push(`    called by ${item.caller.type.split('.').pop()}.${item.caller.member}  ${item.caller.rel}:${item.caller.line}`)
        }
      }
      if (report.changed.length > 0) {
        lines.push('', `${report.changed.length} signature change(s) to check`)
        for (const item of report.changed.slice(0, 10)) {
          lines.push(`  ${item.type.split('.').pop()}.${item.name}/${item.arity ?? ''}: ${item.mine} → ${item.theirs}`)
        }
      }
      if (report.breaks.length === 0) lines.push('', 'No semantic merge breaks found between the two branches.')
      return { ok: true, ...report, text: lines.join('\n') }
    },
  })

  register('code_diff', {
    name: 'code_diff',
    description: 'Read working-tree changes: changed file list or a unified diff for one file. Use it before reading changed code when reviewing or explaining edits.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional file path; when omitted, lists changed files' },
        includePatch: { type: 'boolean', description: 'Include a unified diff for the file; defaults to true' },
      },
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const base = sessionCwd(exec) || root()
      if (!base) fail('no project root is selected', 'no-root')
      const status = await gitStatus(base)
      if (!status.available) return { ok: false, reason: 'not-a-repository', text: 'The project is not a Git repository.' }
      const files = status.files || []
      if (!args.path) {
        const text = files.map(file => `${file.status.padEnd(2)} ${file.rel}  +${file.added} -${file.removed}`).join('\n') || 'No working-tree changes.'
        return { ok: true, branch: status.branch || '', files: files.map(file => ({ rel: file.rel, status: file.status, added: file.added, removed: file.removed })), text }
      }
      const file = withinRoot(base, args.path)
      const rel = relative(status.repo || base, file).replace(/\\/g, '/')
      if (/\.java$/i.test(file)) noteFile({ path: file, tool: 'code_diff', root: base, line: 0 })
      const result = await gitDiff(base, rel)
      if (result.ok === false) return { ok: false, reason: 'diff-unavailable', text: result.error || 'Unable to read diff.' }
      const text = clip(result.diff || '', 60000) || 'No textual diff for this file.'
      return { ok: true, rel, diff: result.diff || '', truncated: (result.diff || '').length > 60000, text }
    },
  })

  register('code_context', {
    name: 'code_context',
    description: 'Assemble a budgeted context pack for one symbol: target body, enclosing type header, imports, mapper/endpoint links and related tests. Prefer this over reading many files when explaining or changing a method.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path, absolute or relative to the root' },
        line: { type: 'integer', description: '1-based line of the target symbol; defaults to the first type' },
        symbol: { type: 'string', description: 'Optional type or member name to locate' },
        budget: { type: 'integer', description: 'Approximate max characters, 2000-40000; defaults to 14000' },
        include: { type: 'array', items: { type: 'string', enum: ['endpoint', 'tests', 'mapper', 'callers', 'callees', 'precise'] }, description: 'Optional sections to include' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output,
    async execute(args, exec) {
      const active = await activeFor(exec)
      const gate = indexGate(active)
      if (gate) return gate
      const file = withinRoot(root(), args.path)
      const outline = active.query.fileSymbols ? await active.query.fileSymbols(file) : await active.query.outline({ path: file })
      let line = Number(args.line) || symbolLine(outline, args.symbol) || (outline.types[0] && outline.types[0].line) || 1
      noteFile({ path: file, tool: 'code_context', root: root(), line })
      const { lines } = await readFileLines(file)
      const { type, member } = findMember(outline, line)
      if (!type) fail('no type found at this position', 'not-found')
      const budget = Math.max(2000, Math.min(40000, Number(args.budget) || DEFAULT_CONTEXT_CHARS))
      const include = new Set(Array.isArray(args.include) ? args.include : ['endpoint', 'tests', 'mapper', 'callees', 'callers'])
      let indexedAt = ''
      try { indexedAt = String(active.store && active.store.getMeta ? active.store.getMeta('indexedAt') || '' : '') } catch { /* optional */ }
      const contextKey = [file, line, budget, [...include].sort().join(','), indexedAt].join('|')
      const cachedContext = contextCache.get(contextKey)
      if (cachedContext && Date.now() - cachedContext.at < 15000) return cachedContext.result
      const sections = []
      let used = 0
      const push = (title, from, to, reason) => {
        const start = Math.max(1, from)
        const end = Math.min(lines.length, to)
        if (end < start) return
        const content = []
        for (let i = start - 1; i < end; i += 1) content.push([i + 1, lines[i]])
        const text = content.map(([number, value]) => lineTag(number, value)).join('\n')
        if (used + text.length > budget) return
        used += text.length
        sections.push({ title, reason, startLine: start, endLine: end, lines: content, text })
      }
      const imports = []
      for (let i = 0; i < Math.min(lines.length, 1000); i += 1) {
        if (/^\s*import\s/.test(lines[i])) imports.push([i + 1, lines[i]])
      }
      if (imports.length) {
        const text = imports.slice(0, 40).map(([number, value]) => lineTag(number, value)).join('\n')
        if (used + text.length <= budget) {
          used += text.length
          sections.push({ title: 'imports', reason: 'referenced types', startLine: imports[0][0], endLine: imports[0][0], lines: imports.slice(0, 40), text })
        }
      }
      push('type ' + type.name, type.line, Math.min(type.line + 24, (member && member.line - 1) || type.line + 24), 'enclosing type declaration')
      if (member) {
        const siblings = (type.children || []).filter(item => item.line > member.line)
        const next = siblings.length ? Math.min(...siblings.map(item => item.line)) - 1 : member.line + 79
        push('target ' + member.name, member.line, Math.min(next, member.line + 119), 'target symbol body')
      } else {
        push('target ' + type.name, type.line, type.line + 79, 'target type body')
      }
      if (member && member.kind === 'method' && (include.has('callees') || include.has('callers'))) {
        const siblings = (type.children || []).filter(item => item.line > member.line)
        const bodyEnd = siblings.length ? Math.min(...siblings.map(item => item.line)) - 1 : member.line + 119
        const bodyText = lines.slice(member.line - 1, bodyEnd).join('\n')
        if (include.has('callees')) {
          const skip = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'new', 'super', 'this', 'synchronized', 'try', 'do', 'throw', 'assert', 'case'])
          const names = new Set()
          for (const match of bodyText.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
            if (!skip.has(match[1])) names.add(match[1])
          }
          const found = []
          const nameList = [...names].slice(0, 20)
          let rows = []
          try { rows = active.query.symbolsByName ? active.query.symbolsByName(nameList, 80) : [] } catch { /* index fallback */ }
          const byName = new Map()
          for (const row of rows) {
            const bucket = byName.get(row.name) || []
            bucket.push(row)
            byName.set(row.name, bucket)
          }
          for (const name of names) {
            if (found.length >= 10) break
            const candidates = byName.get(name) || []
            const hit = candidates.find(row => String(row.fqn || '').includes(type.fqn)) || candidates[0]
            if (hit) found.push({ name: hit.name, path: hit.path, line: hit.line, detail: hit.signature || hit.kind })
          }
          if (found.length) {
            const text = found.map(item => `${item.name}  ${item.path}:${item.line}`).join('\n')
            if (used + text.length <= budget) {
              used += text.length
              sections.push({ title: 'callees', reason: 'methods called by the target (index match)', items: found, text })
            }
          }
        }
        if (include.has('callers') && !include.has('precise')) {
          try {
            const result = await active.query.references({ path: file, line: member.line, column: 1, limit: 300 })
            const rows = []
            const seen = new Set()
            for (const group of result.groups || []) {
              for (const match of group.matches || []) {
                if (rows.length >= 10) break
                if (!String(match.preview || '').includes(member.name + '(')) continue
                if (group.path === file && match.line === member.line) continue
                const key = group.path + ':' + match.line
                if (seen.has(key)) continue
                seen.add(key)
                rows.push({ name: member.name, path: group.path, line: match.line, detail: match.preview })
              }
              if (rows.length >= 10) break
            }
            if (rows.length) {
              const text = rows.map(item => `${item.path}:${item.line}  ${item.detail}`).join('\n')
              if (used + text.length <= budget) {
                used += text.length
                sections.push({ title: 'callers', reason: 'call sites of the target (index)', items: rows, text })
              }
            }
          } catch { /* best effort */ }
        }
      }
      if (member && member.kind === 'method' && include.has('callers') && include.has('precise') && javac && findModuleRoot) {
        try {
          const moduleRoot = (await findModuleRoot(file)) || root()
          const result = await javac.query(moduleRoot, { op: 'callers', path: file, line: member.line, column: 1 })
          const rows = (result.locations || []).slice(0, 12).map(item => `${item.name || ''}  ${item.path || ''}:${item.line || 1}`)
          if (rows.length) {
            const body = rows.join('\n')
            if (used + body.length <= budget) {
              used += body.length
              sections.push({ title: 'callers (javac)', reason: 'precise compiler call sites', items: result.locations.slice(0, 12), text: body })
            }
          }
        } catch { /* precise engine unavailable: keep the index callers if present */ }
      }
      if (include.has('mapper') && /(mapper|dao)/i.test(file)) try {
        const mapper = await active.query.mapperAt({ path: file, line: member ? member.line : type.line, column: 1 })
        if (mapper && (mapper.path || mapper.statement)) {
          sections.push({ title: 'mapper', reason: 'MyBatis mapping', text: asText(mapper) })
          used += asText(mapper).length
        }
      } catch { /* not a mapper */ }
      try {
        const tests = await active.query.quickOpen({ query: type.name + 'Test', limit: 5 })
        const rows = (tests.files || []).map(item => ({ name: item.name, rel: item.rel }))
        if (rows.length) {
          const text = rows.map(item => item.rel).join('\n')
          if (used + text.length <= budget) {
            used += text.length
            sections.push({ title: 'related tests', reason: 'same-name test files', items: rows, text })
          }
        }
      } catch { /* optional */ }
      if (include.has('endpoint') && /controller/i.test(file)) {
        try {
          const result = await active.query.endpoints({})
          const rel = relativeTo(root(), file)
          const matches = (result.items || []).filter(item => item.file === file || relativeTo(root(), item.file) === rel).slice(0, 8)
          if (matches.length) {
            const body = matches.map(item => item.method + ' ' + item.path + '  (' + item.controller + '.' + item.name + ':' + item.line + ')').join('\n')
            if (used + body.length <= budget) {
              used += body.length
              sections.push({ title: 'endpoint', reason: 'Spring request mapping', items: matches, text: body })
            }
          }
        } catch { /* endpoint scan is optional */ }
      }
      const text = sections.map(section => `## ${section.title}\n${section.text}`).join('\n\n')
      const result = {
        ok: true,
        path: file,
        rel: relativeTo(root(), file),
        target: { type: type.name, fqn: type.fqn, member: member ? member.name : '', line: member ? member.line : type.line },
        sections,
        budget,
        used,
        truncated: used >= budget,
        text: text || 'No context could be assembled.',
      }
      contextCache.set(contextKey, { at: Date.now(), result })
      if (contextCache.size > 40) {
        const oldest = contextCache.keys().next().value
        if (oldest !== undefined) contextCache.delete(oldest)
      }
      return result
    },
  })

  disposers.names = names
  disposers.names = names
  disposers.definitions = definitions
  return disposers
}
