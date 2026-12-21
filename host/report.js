/**
 * Local analytics for the report surface.
 *
 * Every `code_*` tool call records its duration, output size and a transparent
 * "baseline" estimate: how much the agent would have had to read without the
 * tool. The figures are estimates (chars/token + file bytes/4), never billing.
 *
 * The database lives under DSH_HOME and is deliberately separate from the code
 * index: index rebuilds/VACUUM must not touch the report, and a broken report
 * must never affect a tool result.
 */

import { mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const REPORT_DAYS = 180
const MAX_FILE_TOKENS = 400000
const MAX_BASELINE_FILES = 20
const MAX_BASELINE_TOKENS = 2000000

const ZERO_BASELINE = new Set([
  'code_status', 'code_sync', 'code_verify', 'code_test', 'code_audit',
  'code_review', 'code_conventions', 'code_diff', 'code_merge_check',
  'code_edit', 'code_edits', 'code_write',
])

/** Estimate tokens without a model tokenizer: ASCII ~4 chars, CJK ~1.5 chars. */
export function estimateTokens(text) {
  const value = String(text || '')
  let ascii = 0
  let other = 0
  for (const char of value) {
    if (char.codePointAt(0) < 128) ascii += 1
    else other += 1
  }
  return Math.ceil(ascii / 4 + other / 1.5)
}

export function estimateFileTokens(file) {
  try {
    const stat = statSync(file)
    if (!stat.isFile()) return 0
    return Math.min(MAX_FILE_TOKENS, Math.ceil(stat.size / 4))
  } catch {
    return 0
  }
}

function collectPaths(value, paths, depth = 0) {
  if (!value || depth > 8) return
  if (Array.isArray(value)) {
    for (const item of value) collectPaths(item, paths, depth + 1)
    return
  }
  if (typeof value !== 'object') return
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') {
      if ((key === 'path' || key === 'file_path') && /\.(java|xml|md|markdown|sql|ya?ml|properties|json|gradle|kts|ts|tsx|js|jsx|py|go|rs|vue|svelte)$/i.test(item)) paths.add(item)
      else if ((key === 'file' || key === 'absPath') && /[\\/]/.test(item)) paths.add(item)
      continue
    }
    collectPaths(item, paths, depth + 1)
  }
}

function deriveSubject(args, value) {
  const direct = args && (args.query || args.entry || args.subject || args.path || args.file_path || args.action || args.table || args.key)
  if (typeof direct === 'string' && direct.trim() !== '') return direct.trim().slice(0, 200)
  const paths = new Set()
  collectPaths(value, paths)
  if (args && typeof args.path === 'string') paths.add(args.path)
  for (const file of paths) return String(file).slice(0, 200)
  return ''
}

export function baselineTokens(tool, args, value) {
  if (ZERO_BASELINE.has(tool)) return 0
  const paths = new Set()
  const add = candidate => {
    if (typeof candidate !== 'string' || candidate === '') return
    paths.add(candidate)
  }
  add(args && args.path)
  collectPaths(value, paths)
  let total = 0
  let used = 0
  for (const file of paths) {
    if (used >= MAX_BASELINE_FILES) break
    const tokens = estimateFileTokens(file)
    if (tokens <= 0) continue
    total = Math.min(MAX_BASELINE_TOKENS, total + tokens)
    used += 1
  }
  return total
}

function ensureDirectory(file) {
  try { mkdirSync(dirname(file), { recursive: true }) } catch { /* the open below reports */ }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  root TEXT NOT NULL DEFAULT '',
  session_id TEXT NOT NULL DEFAULT '',
  tool TEXT NOT NULL,
  ok INTEGER NOT NULL,
  ms INTEGER NOT NULL,
  output_chars INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  baseline_tokens INTEGER NOT NULL,
  saved_tokens INTEGER NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'plugin'
);
CREATE INDEX IF NOT EXISTS idx_calls_at ON calls(at);
CREATE INDEX IF NOT EXISTS idx_calls_root_at ON calls(root, at);
CREATE INDEX IF NOT EXISTS idx_calls_tool ON calls(tool);
CREATE TABLE IF NOT EXISTS daily_rollup (
  day TEXT NOT NULL,
  root TEXT NOT NULL,
  tool TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  ms INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  saved_tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(day, root, tool)
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);
`

function noopReport(log) {
  return {
    file: '',
    available: false,
    record: () => {},
    query: () => ({ ok: false, reason: 'unavailable', text: 'The report database is unavailable.', summary: {}, tools: [], daily: [], recent: [], profile: null }),
    exportCsv: () => '',
    clear: () => 0,
    close: () => {},
    log,
  }
}

export function createReport({ file, log = () => {} }) {
  if (!file) return noopReport(log)
  let db = null
  try {
    ensureDirectory(file)
    db = new DatabaseSync(file)
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec(SCHEMA)
    // Retention is a bounded local log, not a permanent archive.
    const cutoff = Date.now() - REPORT_DAYS * 24 * 60 * 60 * 1000
    try { db.prepare('DELETE FROM calls WHERE at < ?').run(cutoff) } catch { /* best effort */ }
    try { db.prepare('DELETE FROM daily_rollup WHERE day < ?').run(new Date(cutoff).toISOString().slice(0, 10)) } catch { /* best effort */ }
  } catch (error) {
    log('report database unavailable: %s', error?.message)
    try { db?.close() } catch { /* ignore */ }
    return noopReport(log)
  }

  const insertCall = db.prepare(`
    INSERT INTO calls (at, root, session_id, tool, ok, ms, output_chars, output_tokens, baseline_tokens, saved_tokens, subject, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const upsertRollup = db.prepare(`
    INSERT INTO daily_rollup (day, root, tool, calls, errors, ms, output_tokens, saved_tokens)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(day, root, tool) DO UPDATE SET
      calls = calls + excluded.calls,
      errors = errors + excluded.errors,
      ms = ms + excluded.ms,
      output_tokens = output_tokens + excluded.output_tokens,
      saved_tokens = saved_tokens + excluded.saved_tokens
  `)

  let warned = false
  const record = entry => {
    try {
      const tool = String(entry.name || '')
      if (!tool) return
      const text = String(entry.text || '')
      const outputTokens = estimateTokens(text)
      const baseline = entry.ok === false ? 0 : (Number(entry.baseline) >= 0 ? Number(entry.baseline) : baselineTokens(tool, entry.args, entry.value))
      const saved = Math.max(0, baseline - outputTokens)
      const at = Date.now()
      const root = String(entry.root || '')
      const subject = String(entry.subject || deriveSubject(entry.args, entry.value) || '').slice(0, 200)
      insertCall.run(
        at, root, String(entry.sessionId || ''), tool, entry.ok === false ? 0 : 1,
        Math.max(0, Number(entry.ms) || 0), Buffer.byteLength(text, 'utf8'),
        outputTokens, baseline, saved, subject, String(entry.source || 'plugin'),
      )
      const day = new Date(at).toISOString().slice(0, 10)
      upsertRollup.run(day, root, tool, 1, entry.ok === false ? 1 : 0, Math.max(0, Number(entry.ms) || 0), outputTokens, saved)
    } catch (error) {
      if (!warned) {
        warned = true
        log('report record failed: %s', error?.message)
      }
    }
  }

  const filters = ({ days = 30, root = '', tool = '', source = 'agent' }) => {
    const since = Number(days) > 0 ? Date.now() - Math.max(1, Number(days)) * 24 * 60 * 60 * 1000 : 0
    const where = ['at >= ?']
    const params = [since]
    if (root) { where.push('root = ?'); params.push(String(root)) }
    if (tool) { where.push('tool = ?'); params.push(String(tool)) }
    if (source) { where.push('source = ?'); params.push(String(source)) }
    return { where: where.join(' AND '), params, since }
  }

  const query = ({ days = 30, root = '', tool = '', source = 'agent', profile = null, recentLimit = 50 } = {}) => {
    try {
      const { where, params } = filters({ days, root, tool, source })
      const summary = db.prepare(`
        SELECT COUNT(*) AS calls, COALESCE(SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END), 0) AS errors,
               COALESCE(SUM(ms), 0) AS ms, COALESCE(SUM(output_tokens), 0) AS output_tokens,
               COALESCE(SUM(baseline_tokens), 0) AS baseline_tokens, COALESCE(SUM(saved_tokens), 0) AS saved_tokens,
               COALESCE(SUM(CASE WHEN substr(tool, 1, 5) = 'code_' THEN 1 ELSE 0 END), 0) AS code_calls,
               COALESCE(SUM(CASE WHEN substr(tool, 1, 5) = 'code_' THEN output_tokens ELSE 0 END), 0) AS code_output_tokens,
               COALESCE(SUM(CASE WHEN substr(tool, 1, 5) = 'code_' THEN saved_tokens ELSE 0 END), 0) AS code_saved_tokens,
               COALESCE(SUM(CASE WHEN tool IN ('code_read','code_search','code_outline','code_nav','code_context','code_path','code_flow','code_impact') THEN 1 ELSE 0 END), 0) AS code_read_search_calls,
               COALESCE(SUM(CASE WHEN tool IN ('read','grep','rg','search') THEN 1 ELSE 0 END), 0) AS native_read_search_calls,
               COALESCE(SUM(CASE WHEN tool IN ('code_edit','code_edits','code_write') THEN 1 ELSE 0 END), 0) AS code_edit_calls,
               COALESCE(SUM(CASE WHEN tool IN ('edit','write','apply_patch') THEN 1 ELSE 0 END), 0) AS native_edit_calls,
               COALESCE(SUM(CASE WHEN tool IN ('read','grep','rg','search','edit','write','apply_patch') THEN 1 ELSE 0 END), 0) AS native_code_calls,
               COALESCE(SUM(CASE WHEN ms > 0 THEN 1 ELSE 0 END), 0) AS timed_calls,
               COUNT(DISTINCT session_id) AS sessions
        FROM calls WHERE ${where}
      `).get(...params)
      const tools = db.prepare(`
        SELECT tool, COUNT(*) AS calls, COALESCE(SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END), 0) AS errors,
               COALESCE(SUM(ms), 0) AS ms, COALESCE(SUM(output_tokens), 0) AS output_tokens,
               COALESCE(SUM(saved_tokens), 0) AS saved_tokens
        FROM calls WHERE ${where} GROUP BY tool ORDER BY calls DESC, tool ASC
      `).all(...params)
      const daily = db.prepare(`
        SELECT date(at / 1000, 'unixepoch') AS day, COUNT(*) AS calls,
               COALESCE(SUM(output_tokens), 0) AS output_tokens, COALESCE(SUM(saved_tokens), 0) AS saved_tokens,
               COALESCE(SUM(ms), 0) AS ms
        FROM calls WHERE ${where} GROUP BY day ORDER BY day ASC
      `).all(...params)
      const recent = db.prepare(`
        SELECT at, root, session_id, tool, ok, ms, output_tokens, baseline_tokens, saved_tokens, subject
        FROM calls WHERE ${where} ORDER BY at DESC LIMIT ?
      `).all(...params, Math.max(1, Math.min(200, Number(recentLimit) || 50)))
      const totalCalls = Number(summary?.calls || 0)
      const codeCalls = Number(summary?.code_calls || 0)
      const codeOutput = Number(summary?.code_output_tokens || 0)
      const saved = Number(summary?.saved_tokens || 0)
      const output = Number(summary?.output_tokens || 0)
      const timedCalls = Number(summary?.timed_calls || 0)
      const codeReadSearch = Number(summary?.code_read_search_calls || 0)
      const nativeReadSearch = Number(summary?.native_read_search_calls || 0)
      const codeEdit = Number(summary?.code_edit_calls || 0)
      const nativeEdit = Number(summary?.native_edit_calls || 0)
      const nativeCode = Number(summary?.native_code_calls || 0)
      return {
        ok: true,
        summary: {
          calls: totalCalls,
          codeCalls,
          nativeCalls: Math.max(0, totalCalls - codeCalls),
          codeShare: totalCalls > 0 ? codeCalls / totalCalls : 0,
          // Shell, job control, Office, web, MCP and orchestration calls are not
          // substitutes for code tools. Keep them out of the adoption ratio;
          // the all-call codeShare stays available for transparency.
          codeTaskShare: codeCalls + nativeCode > 0 ? codeCalls / (codeCalls + nativeCode) : 0,
          nativeCodeCalls: nativeCode,
          excludedCalls: Math.max(0, totalCalls - codeCalls - nativeCode),
          errors: Number(summary?.errors || 0),
          successRate: totalCalls > 0 ? (totalCalls - Number(summary?.errors || 0)) / totalCalls : 0,
          totalMs: Number(summary?.ms || 0),
          timedCalls,
          avgMs: timedCalls > 0 ? Number(summary?.ms || 0) / timedCalls : 0,
          outputTokens: output,
          codeOutputTokens: codeOutput,
          codeReadSearchCalls: codeReadSearch,
          nativeReadSearchCalls: nativeReadSearch,
          readSearchShare: codeReadSearch + nativeReadSearch > 0 ? codeReadSearch / (codeReadSearch + nativeReadSearch) : 0,
          codeEditCalls: codeEdit,
          nativeEditCalls: nativeEdit,
          editShare: codeEdit + nativeEdit > 0 ? codeEdit / (codeEdit + nativeEdit) : 0,
          baselineTokens: Number(summary?.baseline_tokens || 0),
          savedTokens: saved,
          savedRatio: saved + codeOutput > 0 ? saved / (saved + codeOutput) : 0,
          sessions: Number(summary?.sessions || 0),
          activeDays: Array.isArray(daily) ? daily.length : 0,
        },
        tools: (tools || []).map(row => ({
          tool: row.tool,
          calls: Number(row.calls || 0),
          errors: Number(row.errors || 0),
          ms: Number(row.ms || 0),
          outputTokens: Number(row.output_tokens || 0),
          savedTokens: Number(row.saved_tokens || 0),
        })),
        daily: (daily || []).map(row => ({
          day: row.day,
          calls: Number(row.calls || 0),
          outputTokens: Number(row.output_tokens || 0),
          savedTokens: Number(row.saved_tokens || 0),
          ms: Number(row.ms || 0),
        })),
        recent: (recent || []).map(row => ({
          at: Number(row.at || 0),
          root: row.root || '',
          sessionId: row.session_id || '',
          tool: row.tool || '',
          ok: Number(row.ok) === 1,
          ms: Number(row.ms || 0),
          outputTokens: Number(row.output_tokens || 0),
          baselineTokens: Number(row.baseline_tokens || 0),
          savedTokens: Number(row.saved_tokens || 0),
          subject: row.subject || '',
        })),
        profile,
        methodology: {
          tokenEstimator: 'ceil(ascii_chars / 4 + non_ascii_chars / 1.5)',
          fileBaseline: 'ceil(file_bytes / 4), capped at 20 files / 400k tokens per file',
          note: 'All agent tool calls are counted; codeTaskShare excludes shell, job control, file discovery, Office, web, MCP and orchestration calls, and compares code_* with native read/grep/edit/write/apply_patch only. Token savings are estimated only for code_* calls (native tools have no baseline). Not billing data; page-run panels are excluded.',
        },
      }
    } catch (error) {
      log('report query failed: %s', error?.message)
      return { ok: false, reason: 'report-query-failed', text: String(error?.message || error), summary: {}, tools: [], daily: [], recent: [], profile }
    }
  }

  const exportCsv = ({ days = 30, root = '', tool = '', source = 'agent' } = {}) => {
    try {
      const { where, params } = filters({ days, root, tool, source })
      const rows = db.prepare(`
        SELECT at, root, session_id, tool, ok, ms, output_tokens, baseline_tokens, saved_tokens, subject
        FROM calls WHERE ${where} ORDER BY at DESC LIMIT 5000
      `).all(...params)
      const header = 'at,root,session_id,tool,ok,ms,output_tokens,baseline_tokens,saved_tokens,subject'
      const escape = value => '"' + String(value ?? '').replace(/"/g, '""') + '"'
      return [header, ...rows.map(row => [
        new Date(Number(row.at || 0)).toISOString(), row.root, row.session_id, row.tool, row.ok,
        row.ms, row.output_tokens, row.baseline_tokens, row.saved_tokens, row.subject,
      ].map(escape).join(','))].join('\n')
    } catch (error) {
      log('report export failed: %s', error?.message)
      return ''
    }
  }

  const clear = () => {
    try {
      const result = db.prepare('DELETE FROM calls').run()
      db.prepare('DELETE FROM daily_rollup').run()
      return Number(result?.changes || 0)
    } catch (error) {
      log('report clear failed: %s', error?.message)
      return 0
    }
  }

  return {
    file,
    available: true,
    record,
    query,
    exportCsv,
    clear,
    close() {
      try { db.close() } catch { /* best effort */ }
    },
    log,
  }
}
