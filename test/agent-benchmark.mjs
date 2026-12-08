/**
 * Compare the agent tools with a grep + read baseline on a real index.
 * Reports tool calls, wall time and approximate tokens (chars / 4).
 *
 *   node test/agent-benchmark.mjs
 */
import { promises as fs, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const INDEX = join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh', 'code-view', 'index')
function persistedRoot() {
  try {
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    const parsed = JSON.parse(readFileSync(join(home, 'code-view', 'roots.json'), 'utf8'))
    return Array.isArray(parsed.roots) && parsed.roots[0] ? parsed.roots[0] : ''
  } catch { return '' }
}
const ROOT = process.env.DSH_CODE_VIEW_TEST_ROOT || persistedRoot()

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
  let dbFile
  try {
    const names = await fs.readdir(INDEX)
    const files = []
    for (const name of names) {
      if (!name.endsWith('.db')) continue
      files.push({ name, mtime: (await fs.stat(join(INDEX, name))).mtimeMs })
    }
    files.sort((a, b) => b.mtime - a.mtime)
    dbFile = files[0] && files[0].name
  } catch { /* no index */ }
  if (!dbFile) { console.log('SKIP no local index'); return }

  if (!ROOT) { console.log('SKIP no test root (set DSH_CODE_VIEW_TEST_ROOT)'); return }
  const dir = await fs.mkdtemp(join(tmpdir(), 'code-view-bench-'))
  for (const suffix of ['', '-wal', '-shm']) {
    try { await fs.copyFile(join(INDEX, dbFile + suffix), join(dir, dbFile + suffix)) } catch { /* optional */ }
  }
  const db = new DatabaseSync(join(dir, dbFile))
  const { createQuery } = await import('../host/index/query.js')
  const { registerAgentTools } = await import('../host/agent-tools.js')
  const query = createQuery({ store: { db, stats: () => ({ files: 0, types: 0, members: 0 }) }, log: () => {} })
  const tools = new Map()
  const ctx = { tools: { register: definition => { tools.set(definition.name, definition); return () => tools.delete(definition.name) } } }
  const session = { query, store: { db, stats: () => ({ files: 0, types: 0, members: 0 }) }, builder: { status: () => ({ state: 'ready' }) } }
  registerAgentTools({ ctx, getSession: () => session, getRoots: () => [ROOT], log: () => {} })

  const javaFiles = await walkJava(ROOT)
  const call = async (name, args) => {
    const started = Date.now()
    const value = await tools.get(name).execute(args, { signal: new AbortController().signal })
    return { value, ms: Date.now() - started, chars: String(value.text || '').length }
  }
  const report = []
  const add = (task, mode, result, calls) => report.push({ task, mode, calls, ms: result.ms, chars: result.chars, tokens: Math.ceil(result.chars / 4) })

  // 1. locate a symbol
  const search = await call('code_search', { query: 'CustomBiConfig', kind: 'symbol', limit: 10 })
  add('locate CustomBiConfig', 'tools', search, 1)
  {
    const started = Date.now()
    let chars = 0
    for (const file of javaFiles) {
      const text = await fs.readFile(file, 'utf8')
      if (text.includes('CustomBiConfig')) { chars = text.length; break }
    }
    report.push({ task: 'locate CustomBiConfig', mode: 'grep+read', calls: 2, ms: Date.now() - started, chars, tokens: Math.ceil(chars / 4) })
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

  // 3. references of a field (locate it through the search index)
  const fieldSearch = await call('code_search', { query: 'customBiConfigId', kind: 'symbol', limit: 20 })
  const field = (fieldSearch.value.items || []).find(item => item.kind === 'field')
  if (field) {
    const text = await fs.readFile(field.path, 'utf8')
    const lineText = text.split(/\r?\n/)[field.line - 1] || ''
    const column = Math.max(1, lineText.indexOf(field.name) + 1)
    const nav = await call('code_nav', { action: 'references', path: field.path, line: field.line, column, limit: 100 })
    add('references customBiConfigId', 'tools', nav, 1)
    const started = Date.now()
    let chars = 0
    const matched = new Set()
    for (const file of javaFiles) {
      const content = await fs.readFile(file, 'utf8')
      if (content.includes('customBiConfigId')) { matched.add(file); chars += content.length }
    }
    report.push({ task: 'references customBiConfigId', mode: 'grep+read', calls: 2, ms: Date.now() - started, chars, tokens: Math.ceil(chars / 4) })
  }

  // 4. context pack for the large-file method
  if (large && largeMethod) {
    const context = await call('code_context', { path: large.path, line: largeMethod.line, budget: 14000 })
    add('context ' + largeMethod.name, 'tools', context, 1)
    const started = Date.now()
    const text = await fs.readFile(large.path, 'utf8')
    report.push({ task: 'context ' + largeMethod.name, mode: 'read whole file', calls: 1, ms: Date.now() - started, chars: text.length, tokens: Math.ceil(text.length / 4) })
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
