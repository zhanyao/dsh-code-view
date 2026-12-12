/**
 * Call-graph smoke test against the persisted project root.
 *
 * Rebuilds the index (schema v2 adds the call-site table), then picks real call
 * edges from the database and checks that `callPath` can walk each of them in
 * one hop. Project-agnostic on purpose: it proves the graph works without
 * hard-coding any repository, class or module name.
 */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerAgentTools } from '../host/agent-tools.js'
import { createBuilder } from '../host/index/builder.js'
import { createQuery } from '../host/index/query.js'
import { openStore } from '../host/index/store.js'

const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const rootsFile = join(DSH_HOME, 'code-view', 'roots.json')
if (!existsSync(rootsFile)) {
  console.log('SKIP — no roots.json; open the Code tab and pick a root first')
  process.exit(0)
}

const roots = (JSON.parse(await readFile(rootsFile, 'utf8')).roots || []).filter(Boolean)
if (roots.length === 0) {
  console.log('SKIP — roots.json has no root')
  process.exit(0)
}

const exclude = new Set(['target', 'logs', 'archives', 'node_modules', '.git', '.idea', '.dsh-code-view'])
// A throwaway index directory: the running plugin owns the project-local one
// and SQLite would otherwise refuse the schema upgrade while it lives there.
const indexDir = process.env.DSH_CODE_VIEW_TEST_INDEX || join(tmpdir(), 'dsh-code-view-callgraph')
const store = openStore(indexDir, roots)
const started = Date.now()
const builder = createBuilder({ roots, exclude, store, log: () => {}, onIndexFinish: () => {} })
const rebuild = process.argv.includes('--reindex')
let terms = 0
try { terms = store.db.prepare('SELECT COUNT(*) AS n FROM terms_fts').get().n } catch { /* optional */ }
if (rebuild || store.stats().calls === 0) {
  console.log('indexing', roots[0], '->', store.file)
  await builder.run()
} else if (terms === 0) {
  // The identifier index (references fast path) only exists after a re-parse.
  console.log('re-parsing for the identifier index')
  await builder.run({ full: true })
}
const stats = store.stats()
console.log('indexed in', Date.now() - started, 'ms:', JSON.stringify(stats))
if (!stats.calls) {
  console.error('FAIL: no call sites recorded')
  process.exit(1)
}

const query = createQuery({ store, log: () => {} })
// Only edges whose target member is actually declared in source are walkable:
// Lombok-generated accessors and other code-gen leaves no member row, and the
// graph is expected to stop there.
const edges = store.db.prepare(`
  SELECT fo.fqn AS from_type, fm.value AS from_member, too.fqn AS to_type, n.value AS name
  FROM calls c
  JOIN call_strings fm ON fm.id = c.from_member_id
  JOIN call_strings n ON n.id = c.name_id
  JOIN owners fo ON fo.id = c.from_owner
  JOIN owners too ON too.id = c.to_owner
  WHERE c.kind = 'call' AND fm.value <> ''
    AND EXISTS (
      SELECT 1 FROM types t JOIN members m ON m.type_id = t.id
      WHERE t.fqn = too.fqn AND m.name = n.value
    )
  ORDER BY c.id DESC LIMIT 400
`).all()

let checked = 0
let passed = 0
let elapsed = 0
const failures = []
for (const edge of edges) {
  if (checked >= 12) break
  const from = await query.resolveSymbolRef(edge.from_type + '#' + edge.from_member)
  const to = await query.resolveSymbolRef(edge.to_type + '#' + edge.name)
  if (!from || !to) continue
  if (from.type === to.type && from.member === to.member) continue
  checked += 1
  const begin = Date.now()
  const result = await query.callPath({ from, to })
  elapsed += Date.now() - begin
  if (result.ok && result.hops >= 1) {
    passed += 1
  } else if (failures.length < 5) {
    failures.push(`${from.type}#${from.member} -> ${to.type}#${to.member}: ${result.reason || 'no path'}`)
  }
}

if (checked === 0) {
  console.error('FAIL: no resolvable call edges to check')
  process.exit(1)
}
for (const failure of failures) console.error('  missed:', failure)
console.log(`call path: ${passed}/${checked} direct edges found, ${Math.round(elapsed / checked)} ms avg`)
if (passed < checked) {
  console.error('FAIL: some direct call edges were not walkable')
  process.exit(1)
}

// Multi-hop chains are covered deterministically by test/callgraph-fixture.mjs;
// on a real repository the direct-edge phase is the stable check.

console.log('callgraph smoke OK —', stats.calls, 'call sites')
store.close()
