/**
 * Compare the agent tools with a grep + read baseline on a real index.
 * Reports tool calls, wall time and approximate tokens (chars / 4).
 *
 *   node test/agent-benchmark.mjs
 *
 * Uses the throwaway index built by callgraph-smoke (current schema); falls back
 * to the plugin's state directory when that is all there is.
 */
import { promises as fs, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const INDEX = process.env.DSH_CODE_VIEW_TEST_INDEX || join(tmpdir(), 'dsh-code-view-callgraph')
const FALLBACK = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'code-view', 'index')

function persistedRoot() {
  try {
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    const parsed = JSON.parse(readFileSync(join(home, 'code-view', 'roots.json'), 'utf8'))
    return Array.isArray(parsed.roots) && parsed.roots[0] ? parsed.roots[0] : ''
  } catch { return '' }
}
const ROOT = process.env.DSH_CODE_VIEW_TEST_ROOT || persistedRoot()

async function newestDatabase(dir) {
  try {
    const names = await fs.readdir(dir)
    const files = []
    for (const name of names) {
      if (!name.endsWith('.db')) continue
      files.push({ name, mtime: (await fs.stat(join(dir, name))).mtimeMs })
    }
    files.sort((a, b) => b.mtime - a.mtime)
    return files[0] ? { dir, name: files[0].name } : null
  } catch {
    return null
  }
}

async function walkJava(root) {
  const out = []
  const walk = async dir => {
    let entries
    try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.dsh-code-view') continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) { await walk(full); continue }
      if (entry.name.endsWith('.java')) out.push(full)
    }
  }
  await walk(root)
  return out
}

async function main() {
  const found = (await newestDatabase(INDEX)) || (await newestDatabase(FALLBACK))
  if (!found) { console.log('SKIP no local index'); return }
  if (!ROOT) { console.log('SKIP no test root (set DSH_CODE_VIEW_TEST_ROOT)'); return }

  const dir = await fs.mkdtemp(join(tmpdir(), 'code-view-bench-'))
  for (const suffix of ['', '-wal', '-shm']) {
    try { await fs.copyFile(join(found.dir, found.name + suffix), join(dir, found.name + suffix)) } catch { /* optional */ }
  }
  const db = new DatabaseSync(join(dir, found.name))
  const { createQuery } = await import('../host/index/query.js')
  const { registerAgentTools } = await import('../host/agent-tools.js')
  const store = { db, stats: () => ({ files: 0, types: 0, members: 0 }) }
  const query = createQuery({ store, log: () => {} })
  const tools = new Map()
  const ctx = { tools: { register: definition => { tools.set(definition.name, definition); return () => tools.delete(definition.name) } } }
  const session = { query, store, builder: { status: () => ({ state: 'ready' }) } }
  registerAgentTools({ ctx, getSession: () => session, getRoots: () => [ROOT], log: () => {} })

  const javaFiles = await walkJava(ROOT)
  const call = async (name, args) => {
    const started = Date.now()
    const value = await tools.get(name).execute(args, { signal: new AbortController().signal })
    return { value, ms: Date.now() - started, chars: String(value.text || '').length }
  }
  const report = []
  const add = (task, mode, result, calls) => report.push({ task, mode, calls, ms: result.ms, chars: result.chars, tokens: Math.ceil(result.chars / 4) })

  /** What `grep -rn` would print: path:line:text for every match, capped. */
  const grepBaseline = async (term, maxLines = 4000) => {
    const started = Date.now()
    const lines = []
    let first = null
    for (const file of javaFiles) {
      const text = await fs.readFile(file, 'utf8').catch(() => '')
      if (!text.includes(term)) continue
      if (!first) first = { file, text }
      const parts = text.split(/\r?\n/)
      for (let i = 0; i < parts.length && lines.length < maxLines; i += 1) {
        if (parts[i].includes(term)) lines.push(file + ':' + (i + 1) + ':' + parts[i].trim().slice(0, 200))
      }
      if (lines.length >= maxLines) break
    }
    return { lines, first, ms: Date.now() - started }
  }

  // 1. locate a symbol: pick the first indexed type so the benchmark works on
  // any repository (no project-specific names in this file).
  const seed = db.prepare('SELECT name FROM types ORDER BY id LIMIT 1').get()
  const symbol = seed ? seed.name : 'Service'
  const search = await call('code_search', { query: symbol, kind: 'symbol', limit: 10 })
  add('locate ' + symbol, 'tools', search, 1)
  {
    const { lines, first, ms } = await grepBaseline(symbol, 200)
    // A real agent also opens one hit and reads around it (~80 lines).
    const contextLines = first ? first.text.split(/\r?\n/).slice(0, 80).join('\n') : ''
    const chars = lines.join('\n').length + contextLines.length
    report.push({ task: 'locate ' + symbol, mode: 'grep+read', calls: 2, ms, chars, tokens: Math.ceil(chars / 4) })
  }

  // 2. read a method from the largest Java file (a realistic long file)
  const large = db.prepare("SELECT path, rel FROM files WHERE rel LIKE '%.java' ORDER BY size DESC LIMIT 1").get()
  let largeMethod = null
  if (large) {
    const outline = await call('code_outline', { path: large.path })
    largeMethod = (outline.value.items || []).find(item => item.kind === 'method')
    const name = largeMethod ? largeMethod.name : (outline.value.items[1] && outline.value.items[1].name)
    const read = await call('code_read', { path: large.path, symbol: name, maxLines: 80 })
    add('read ' + (name || 'symbol'), 'tools', read, 1)
    const started = Date.now()
    const text = await fs.readFile(large.path, 'utf8')
    report.push({ task: 'read ' + (name || 'symbol'), mode: 'read whole file', calls: 1, ms: Date.now() - started, chars: text.length, tokens: Math.ceil(text.length / 4) })
  }

  // 3. references of a field: grep output across the tree, then reading one hit.
  // A long field name is a realistic, specific search term.
  const fieldRow = db.prepare(`SELECT m.name AS name, m.line AS line, f.path AS path FROM members m
    JOIN files f ON f.id = m.file_id WHERE m.kind = 'field' AND m.name GLOB '[a-z]*'
    ORDER BY LENGTH(m.name) DESC LIMIT 20`).get()
  if (fieldRow) {
    const text = await fs.readFile(fieldRow.path, 'utf8').catch(() => '')
    const lineText = text.split(/\r?\n/)[fieldRow.line - 1] || ''
    const column = Math.max(1, lineText.indexOf(fieldRow.name) + 1)
    const nav = await call('code_nav', { action: 'references', path: fieldRow.path, line: fieldRow.line, column, limit: 100 })
    add('references ' + fieldRow.name, 'tools', nav, 1)
    const { lines, first, ms } = await grepBaseline(fieldRow.name, 400)
    const contextLines = first ? first.text.split(/\r?\n/).slice(0, 80).join('\n') : ''
    const chars = lines.join('\n').length + contextLines.length
    report.push({ task: 'references ' + fieldRow.name, mode: 'grep+read', calls: 2, ms, chars, tokens: Math.ceil(chars / 4) })
  }

  // 4. context pack for the large-file method
  if (large && largeMethod) {
    const context = await call('code_context', { path: large.path, line: largeMethod.line, budget: 14000 })
    add('context ' + largeMethod.name, 'tools', context, 1)
    const started = Date.now()
    const text = await fs.readFile(large.path, 'utf8')
    report.push({ task: 'context ' + largeMethod.name, mode: 'read whole file', calls: 1, ms: Date.now() - started, chars: text.length, tokens: Math.ceil(text.length / 4) })
  }

  // 5. plain-text search (the grep replacement): the chunk index should answer
  // a common identifier without scanning every file.
  {
    const term = 'selectById'
    const toolSearch = await call('code_search', { query: term, kind: 'text', limit: 200 })
    add('text search ' + term, 'tools', toolSearch, 1)
    const { lines, ms } = await grepBaseline(term, 200)
    report.push({ task: 'text search ' + term, mode: 'grep', calls: 1, ms, chars: lines.join('\n').length, tokens: Math.ceil(lines.join('\n').length / 4) })
  }

  console.log('task'.padEnd(34), 'mode'.padEnd(16), 'calls', 'ms'.padStart(6), 'tokens'.padStart(8))
  for (const row of report) console.log(String(row.task).padEnd(34), String(row.mode).padEnd(16), String(row.calls).padStart(5), String(row.ms).padStart(6), String(row.tokens).padStart(8))
  for (const task of [...new Set(report.map(row => row.task))]) {
    const tool = report.find(row => row.task === task && row.mode === 'tools')
    const base = report.find(row => row.task === task && row.mode !== 'tools')
    if (tool && base && base.tokens > 0) console.log(`ratio ${task}: tokens ${(tool.tokens / base.tokens).toFixed(2)}x, calls ${tool.calls}/${base.calls}`)
    if (tool && base) console.log(`speed ${task}: tools ${tool.ms}ms vs baseline ${base.ms}ms (${(base.ms / Math.max(1, tool.ms)).toFixed(2)}x)`)
  }
  db.close()
  await fs.rm(dir, { recursive: true, force: true })
}

main().catch(error => { console.error('FAILED', error && error.message ? error.message : error); process.exitCode = 1 })
