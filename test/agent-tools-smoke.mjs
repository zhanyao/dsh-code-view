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

/** Prefer the throwaway index from callgraph-smoke: it is the current schema. */
const INDEX = process.env.DSH_CODE_VIEW_TEST_INDEX || join(tmpdir(), 'dsh-code-view-callgraph')
const FALLBACK_INDEX = join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh', 'code-view', 'index')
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
      const stat = await fs.stat(join(dir, name))
      files.push({ name, mtime: stat.mtimeMs })
    }
    files.sort((a, b) => b.mtime - a.mtime)
    return files[0] ? { dir, name: files[0].name } : null
  } catch {
    return null
  }
}

async function main() {
  const found = (await newestDatabase(INDEX)) || (await newestDatabase(FALLBACK_INDEX))
  if (!found) {
    console.log('SKIP no local index database')
    return
  }
  const dbFile = found.name

  if (!ROOT) { console.log('SKIP no test root (set DSH_CODE_VIEW_TEST_ROOT)'); return }
  const dir = await fs.mkdtemp(join(tmpdir(), 'code-view-tools-'))
  for (const suffix of ['', '-wal', '-shm']) {
    const source = join(found.dir, dbFile + suffix)
    try { await fs.copyFile(source, join(dir, dbFile + suffix)) } catch { /* optional */ }
  }
  const db = new DatabaseSync(join(dir, dbFile))
  const { createQuery } = await import('../host/index/query.js')
  const { registerAgentTools, workingSetSnapshot } = await import('../host/agent-tools.js')
  const query = createQuery({ store: { db, stats: () => ({ files: 0, types: 0, members: 0 }) }, log: () => {} })
  const tools = new Map()
  const ctx = { tools: { register: definition => { tools.set(definition.name, definition); return () => tools.delete(definition.name) } } }
  const syncedPaths = []
  const session = {
    query,
    store: { db, stats: () => ({ files: 0, types: 0, members: 0 }) },
    builder: {
      status: () => ({ state: 'ready' }),
      reindexFile: async file => { syncedPaths.push(file); return { ok: true, parsed: true } },
      run: async () => ({}),
    },
  }
  const disposers = registerAgentTools({ ctx, getSession: () => session, getSessionForRoot: async () => session, getRoots: () => [ROOT], log: () => {} })
  if (!disposers.definitions || typeof disposers.definitions.get !== 'function') {
    throw new Error('tool definitions are not exposed for the page bridge')
  }

  const expected = ['code_status', 'code_sync', 'code_conventions', 'code_search', 'code_outline', 'code_read', 'code_edit', 'code_edits', 'code_write', 'code_nav', 'code_path', 'code_flow', 'code_impact', 'code_verify', 'code_test', 'code_audit', 'code_review', 'code_merge_check', 'code_diff', 'code_context']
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

  // code_sync with explicit paths must hand exactly those files to the builder.
  const syncTarget = join(ROOT, 'src', 'main', 'java', 'SyncProbe.java')
  const sync = await call('code_sync', { paths: [syncTarget] })
  if (!sync.ok) throw new Error('code_sync failed: ' + sync.text)
  if (!syncedPaths.includes(syncTarget)) throw new Error('code_sync did not re-index the requested file')

  // Pick a symbol from the index instead of naming project classes in the repo.
  const seed = db.prepare('SELECT name FROM types ORDER BY id LIMIT 1').get()
  if (!seed) throw new Error('index has no types')
  const search = await call('code_search', { query: seed.name, limit: 5 })
  if (!search.items.length) throw new Error('search returned nothing')

  const file = search.items[0].path
  const outline = await call('code_outline', { path: file })
  if (!outline.items.length) throw new Error('outline returned nothing')

  const read = await call('code_read', { path: file, symbol: outline.items[0].name, maxLines: 20 })
  if (!read.lines.length) throw new Error('read returned nothing')

  // The Code tab reads the working set from here: the file we just read must be
  // in it, with the tool that touched it.
  const working = workingSetSnapshot({ root: ROOT })
  if (!working.some(item => item.path === file)) throw new Error('working set did not record the read file')
  if (!working[0].tool) throw new Error('working set entry has no tool name')

  const nav = await call('code_nav', { action: 'definition', path: file, line: read.startLine, column: 1 })
  if (!nav.text) throw new Error('nav returned nothing')

  const context = await call('code_context', { path: file, line: read.startLine, budget: 8000 })
  if (!context.sections || context.sections.length === 0) throw new Error('context returned no sections')

  // A direct call edge from the index: the path tool must walk it.
  const edge = db.prepare(`
    SELECT fo.fqn AS from_type, fm.value AS from_member, too.fqn AS to_type, n.value AS name
    FROM calls c
    JOIN call_strings fm ON fm.id = c.from_member_id
    JOIN call_strings n ON n.id = c.name_id
    JOIN owners fo ON fo.id = c.from_owner
    JOIN owners too ON too.id = c.to_owner
    WHERE c.kind = 'call' AND fm.value <> ''
      AND fm.value GLOB '[a-z]*'
      AND n.value GLOB '[a-z]*'
      AND EXISTS (SELECT 1 FROM types t JOIN members m ON m.type_id = t.id WHERE t.fqn = too.fqn AND m.name = n.value)
    LIMIT 1
  `).get()
  if (edge) {
    const path = await call('code_path', { from: edge.from_type + '#' + edge.from_member, to: edge.to_type + '#' + edge.name })
    if (!path.ok) throw new Error('code_path did not find a direct call edge: ' + path.text)
    if (path.hops < 1) throw new Error('code_path returned no hops')
  }

  // Callers/callees come from the index now, so they must work without a JDK.
  const called = db.prepare(`
    SELECT t.fqn AS fqn, m.name AS name, m.line AS line, f.path AS path
    FROM members m JOIN types t ON t.id = m.type_id JOIN files f ON f.id = m.file_id
    WHERE m.kind = 'method' AND t.fqn <> '' AND m.name GLOB '[a-z]*'
      AND EXISTS (SELECT 1 FROM owners o JOIN calls c ON c.to_owner = o.id JOIN call_strings n ON n.id = c.name_id WHERE o.fqn = t.fqn AND n.value = m.name)
    LIMIT 1
  `).get()
  if (called) {
    const callers = await call('code_nav', { action: 'callers', path: called.path, line: called.line, column: 1, limit: 20 })
    if (!callers.locations.length) throw new Error('callers returned nothing for ' + called.fqn + '.' + called.name)
    if (callers.engine !== 'index') throw new Error('callers did not use the index: ' + callers.engine)

    const impact = await call('code_impact', { subject: called.fqn + '#' + called.name, depth: 2, includeEndpoints: false })
    if (!impact.ok) throw new Error('impact failed: ' + impact.text)
    if (impact.total < 1) throw new Error('impact found no callers for ' + called.fqn + '.' + called.name)
    if (!impact.levels.length) throw new Error('impact returned no levels')
  }
  const caller = db.prepare(`
    SELECT t.fqn AS fqn, m.name AS name, m.line AS line, f.path AS path
    FROM members m JOIN types t ON t.id = m.type_id JOIN files f ON f.id = m.file_id
    WHERE m.kind = 'method' AND t.fqn <> '' AND m.name GLOB '[a-z]*'
      AND EXISTS (
        SELECT 1 FROM types t2
        JOIN members m2 ON m2.type_id = t2.id
        JOIN owners o2 ON o2.fqn = t2.fqn
        JOIN calls c ON c.to_owner = o2.id AND c.name_id = (SELECT id FROM call_strings WHERE value = m2.name)
        JOIN owners o3 ON o3.id = c.from_owner
        JOIN call_strings fm ON fm.id = c.from_member_id
        WHERE o3.fqn = t.fqn AND fm.value = m.name
      )
    LIMIT 1
  `).get()
  if (caller) {
    const callees = await call('code_nav', { action: 'callees', path: caller.path, line: caller.line, column: 1, limit: 20 })
    if (!callees.locations.length) throw new Error('callees returned nothing for ' + caller.fqn + '.' + caller.name)
    if (callees.engine !== 'index') throw new Error('callees did not use the index: ' + callees.engine)
  }

  // Table impact reads the SQL side: mapper XML -> statements -> Java callers.
  const table = db.prepare(`
    SELECT table_name, COUNT(*) AS n FROM table_refs GROUP BY table_name ORDER BY n DESC LIMIT 1
  `).get()
  if (table) {
    const impact = await call('code_impact', { subject: 'table:' + table.table_name })
    if (!impact.ok) throw new Error('table impact failed: ' + impact.text)
    if (impact.kind !== 'table') throw new Error('table impact did not use table mode')
    if (!impact.mappers.length) throw new Error('table impact found no mapper statements for ' + table.table_name)
  }

  // Config impact joins application*.yml keys with annotation placeholders.
  const configKey = db.prepare(`
    SELECT key FROM config_refs WHERE kind = 'file' GROUP BY key ORDER BY COUNT(*) DESC LIMIT 1
  `).get()
  if (configKey) {
    const impact = await call('code_impact', { subject: 'config:' + configKey.key })
    if (!impact.ok) throw new Error('config impact failed: ' + impact.text)
    if (impact.kind !== 'config') throw new Error('config impact did not use config mode')
    if (!impact.definitions.length) throw new Error('config impact found no definitions for ' + configKey.key)
  }

  // Concept search over documentation text (CJK bigrams included).
  const documented = db.prepare("SELECT f.path AS path, d.body AS body FROM docs d JOIN files f ON f.id = d.file_id WHERE d.body <> '' LIMIT 20").all()
  const phrase = documented.map(row => (/([\u4e00-\u9fff]{2,4})/.exec(row.body) || [])[1]).find(Boolean)
  if (phrase) {
    const concept = await call('code_search', { query: phrase, kind: 'concept', limit: 5 })
    if (!concept.items.length) throw new Error('concept search found nothing for ' + phrase)
  }

  // Conventions are aggregates over the index; every project has some.
  const conventions = await call('code_conventions', { limit: 6 })
  if (!conventions.typeSuffixes.length) throw new Error('conventions found no type suffixes')
  if (!String(conventions.text).includes('type suffixes')) throw new Error('conventions text is missing the suffix line')

  // A review of a clean tree is an empty (but well-formed) report.
  const review = await call('code_review', { verify: false })
  if (!review.ok || !Array.isArray(review.files)) throw new Error('review returned no report')

  // Annotation search covers the annotation index (types and members).
  const annotationSearch = await call('code_search', { query: 'Transactional', kind: 'annotation', limit: 5 })
  if (!annotationSearch.items.length) throw new Error('annotation search returned nothing')
  if (!String(annotationSearch.items[0].name).startsWith('@')) throw new Error('annotation items should carry the @ prefix')

  // Text search is the grep replacement: the chunk index answers it.
  const textSearch = await call('code_search', { query: 'selectById', kind: 'text', limit: 40 })
  if (!textSearch.ok) throw new Error('text search failed: ' + textSearch.text)
  if (!textSearch.items.length) throw new Error('text search returned nothing')
  if (textSearch.indexed !== true) throw new Error('text search should use the chunk index')
  if (!/:\d+:\d+/.test(textSearch.text.split('\n')[1] || '')) throw new Error('text search should print path:line:col rows')

  // Audit rules must run and report their shape.
  const audit = await call('code_audit', { limit: 2 })
  if (!Array.isArray(audit.rules) || audit.rules.length === 0) throw new Error('audit returned no rules')
  if (typeof audit.total !== 'number') throw new Error('audit returned no total')
  // The page renders audit as a table: every rule needs an items array.
  if (!audit.rules.every(rule => Array.isArray(rule.items))) throw new Error('audit rule items missing for the UI')

  // A flow from a real method that calls something should reach a callee. The
  // first method with calls can be a config @Bean whose calls are all noise, so
  // try a few candidates and require that at least one expands.
  const candidates = db.prepare(`
    SELECT DISTINCT t.fqn AS fqn, m.name AS name FROM members m JOIN types t ON t.id = m.type_id
    WHERE m.kind = 'method' AND m.name GLOB '[a-z]*' AND EXISTS (
      SELECT 1 FROM owners o JOIN calls c ON c.from_owner = o.id JOIN call_strings fm ON fm.id = c.from_member_id WHERE o.fqn = t.fqn AND fm.value = m.name
    ) LIMIT 40
  `).all()
  let expanded = null
  for (const controller of candidates) {
    const flow = await call('code_flow', { entry: controller.fqn + '#' + controller.name, depth: 3, breadth: 2 })
    if (flow.ok && flow.nodes >= 2) { expanded = flow; break }
  }
  if (candidates.length > 0 && !expanded) throw new Error('no method produced a flow with callees')
  // The page renders the flow as a tree: the structured root must be there.
  if (expanded && (!expanded.tree || !Array.isArray(expanded.tree.children))) throw new Error('flow returned no tree for the UI')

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
