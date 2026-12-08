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
if (rebuild || store.stats().calls === 0) {
  console.log('indexing', roots[0], '->', store.file)
  await builder.run()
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
  SELECT fo.fqn AS from_type, c.from_member AS from_member, too.fqn AS to_type, c.name AS name
  FROM calls c
  JOIN owners fo ON fo.id = c.from_owner
  JOIN owners too ON too.id = c.to_owner
  WHERE c.kind = 'call' AND c.from_member <> ''
    AND EXISTS (
      SELECT 1 FROM types t JOIN members m ON m.type_id = t.id
      WHERE t.fqn = too.fqn AND m.name = c.name
    )
  ORDER BY c.id DESC LIMIT 400
`).all()

let checked = 0
let passed = 0
let elapsed = 0
const failures = []
for (const edge of edges) {
  if (checked >= 20) break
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

// Two-hop chains exercise the BFS itself, not just the direct-edge fast path.
const chains = store.db.prepare(`
  SELECT fa.fqn AS a_type, a.from_member AS a_member, tb.fqn AS c_type, b.name AS c_name
  FROM calls a
  JOIN owners fa ON fa.id = a.from_owner
  JOIN owners mo ON mo.id = a.to_owner
  JOIN calls b ON b.from_owner = a.to_owner AND b.from_member = a.name
  JOIN owners tb ON tb.id = b.to_owner
  WHERE a.kind = 'call' AND b.kind = 'call'
    AND EXISTS (SELECT 1 FROM types t JOIN members m ON m.type_id = t.id WHERE t.fqn = mo.fqn AND m.name = a.name)
    AND EXISTS (SELECT 1 FROM types t JOIN members m ON m.type_id = t.id WHERE t.fqn = tb.fqn AND m.name = b.name)
  LIMIT 200
`).all()
let deepChecked = 0
let deepPassed = 0
let deepMs = 0
let example = ''
for (const chain of chains) {
  if (deepChecked >= 10) break
  const from = await query.resolveSymbolRef(chain.a_type + '#' + chain.a_member)
  const to = await query.resolveSymbolRef(chain.c_type + '#' + chain.c_name)
  if (!from || !to) continue
  if (from.type === to.type && from.member === to.member) continue
  deepChecked += 1
  const begin = Date.now()
  const result = await query.callPath({ from, to, maxNodes: 150, maxDepth: 6 })
  deepMs += Date.now() - begin
  if (result.ok && result.hops >= 1 && result.hops <= 2) {
    deepPassed += 1
    if (!example) {
      example = result.nodes.map(node => `${node.type}.${node.member}`).join(' -> ')
    }
  } else if (failures.length < 10) {
    failures.push(`deep ${from.type}#${from.member} -> ${to.type}#${to.member}: ${result.reason || 'hops ' + result.hops}`)
  }
}
console.log(`two-hop chains: ${deepPassed}/${deepChecked} found, ${Math.round(deepMs / Math.max(1, deepChecked))} ms avg`)
if (example) console.log('example:', example)
if (deepChecked > 0 && deepPassed < deepChecked) {
  console.error('FAIL: some two-hop chains were not walkable')
  process.exit(1)
}

console.log('callgraph smoke OK —', stats.calls, 'call sites')
store.close()
