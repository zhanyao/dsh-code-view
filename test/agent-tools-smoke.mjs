/**
 * Smoke test for the agent-facing tools. It runs outside DSH, against a copy of
 * the local index database, with a fake `ctx.tools` registry.
 *
 *   node test/agent-tools-smoke.mjs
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

async function main() {
  let dbFile
  try {
    const names = await fs.readdir(INDEX)
    const files = []
    for (const name of names) {
      if (!name.endsWith('.db')) continue
      const stat = await fs.stat(join(INDEX, name))
      files.push({ name, mtime: stat.mtimeMs })
    }
    files.sort((a, b) => b.mtime - a.mtime)
    dbFile = files[0] && files[0].name
  } catch {
    console.log('SKIP no local index database')
    return
  }
  if (!dbFile) {
    console.log('SKIP no local index database')
    return
  }

  if (!ROOT) { console.log('SKIP no test root (set DSH_CODE_VIEW_TEST_ROOT)'); return }
  const dir = await fs.mkdtemp(join(tmpdir(), 'code-view-tools-'))
  for (const suffix of ['', '-wal', '-shm']) {
    const source = join(INDEX, dbFile + suffix)
    try { await fs.copyFile(source, join(dir, dbFile + suffix)) } catch { /* optional */ }
  }
  const db = new DatabaseSync(join(dir, dbFile))
  const { createQuery } = await import('../host/index/query.js')
  const { registerAgentTools } = await import('../host/agent-tools.js')
  const query = createQuery({ store: { db, stats: () => ({ files: 0, types: 0, members: 0 }) }, log: () => {} })
  const tools = new Map()
  const ctx = { tools: { register: definition => { tools.set(definition.name, definition); return () => tools.delete(definition.name) } } }
  const session = { query, store: { db, stats: () => ({ files: 0, types: 0, members: 0 }) }, builder: { status: () => ({ state: 'ready' }) } }
  const disposers = registerAgentTools({ ctx, getSession: () => session, getSessionForRoot: async () => session, getRoots: () => [ROOT], log: () => {} })

  const expected = ['code_status', 'code_search', 'code_outline', 'code_read', 'code_nav', 'code_diff', 'code_context']
  for (const name of expected) if (!tools.has(name)) throw new Error('missing tool ' + name)

  const call = async (name, args, exec = {}) => {
    const definition = tools.get(name)
    const value = await definition.execute(args, { signal: new AbortController().signal, ...exec })
    if (!value || typeof value !== 'object') throw new Error(name + ' returned no object')
    if (!value.text && !value.ok) throw new Error(name + ' returned no text')
    return value
  }

  const status = await call('code_status', {}, { agent: { session: { header: { cwd: ROOT } } } })
  if (!status.ok) throw new Error('status not ready')
  if (!String(status.text).includes('workspace:')) throw new Error('status did not report session workspace')

  const search = await call('code_search', { query: 'CustomBiConfig', limit: 5 })
  if (!search.items.length) throw new Error('search returned nothing')

  const file = search.items[0].path
  const outline = await call('code_outline', { path: file })
  if (!outline.items.length) throw new Error('outline returned nothing')

  const read = await call('code_read', { path: file, symbol: outline.items[0].name, maxLines: 20 })
  if (!read.lines.length) throw new Error('read returned nothing')

  const nav = await call('code_nav', { action: 'definition', path: file, line: read.startLine, column: 1 })
  if (!nav.text) throw new Error('nav returned nothing')

  const context = await call('code_context', { path: file, line: read.startLine, budget: 8000 })
  if (!context.sections || context.sections.length === 0) throw new Error('context returned no sections')

  const diff = await call('code_diff', {})
  if (!diff.text) throw new Error('diff returned nothing')

  for (const dispose of disposers) dispose()
  if (tools.size !== 0) throw new Error('tools were not disposed')
  db.close()
  await fs.rm(dir, { recursive: true, force: true })
  console.log('agent tools smoke OK — ' + expected.length + ' tools')
}

main().catch(error => {
  console.error('FAILED', error && error.message ? error.message : error)
  process.exitCode = 1
})
