/**
 * CSR shadow check: encode the real calls table, then compare every edge and
 * every caller/callee bucket against SQLite. The production query path is not
 * changed yet; this proves the representation before it is wired in.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBuilder } from '../host/index/builder.js'
import { encodeCsr, readCsr } from '../host/index/csr.js'
import { openStore } from '../host/index/store.js'

const root = join(import.meta.dirname, 'fixtures', 'callgraph')
const indexDir = mkdtempSync(join(tmpdir(), 'code-view-csr-'))
const store = openStore(indexDir, [root])
const builder = createBuilder({ roots: [root], exclude: new Set(['.git']), store, log: () => {}, onIndexFinish: () => {} })
await builder.run()

const failures = []
const check = (reason, ok) => { if (!ok) failures.push(reason) }
const calls = store.db.prepare('SELECT * FROM calls ORDER BY id').all()
check('the build should persist a CSR cache, got ' + JSON.stringify(store.loadCsr() && store.loadCsr().edge_count), store.loadCsr() && Number(store.loadCsr().edge_count) === calls.length)
const simpleIds = new Map()
const kindIds = new Map()
for (const call of calls) {
  if (!simpleIds.has(call.to_simple || '')) simpleIds.set(call.to_simple || '', simpleIds.size)
  if (!kindIds.has(call.kind || '')) kindIds.set(call.kind || '', kindIds.size)
}
const encoded = calls.map(call => ({
  ...call,
  to_simple_id: simpleIds.get(call.to_simple || ''),
  kind_id: kindIds.get(call.kind || ''),
}))
const csr = readCsr(encodeCsr(encoded))
check('edge count should match SQLite, got ' + csr.edgeCount, csr.edgeCount === calls.length)

let edgeFailures = 0
for (let i = 0; i < calls.length; i += 1) {
  const actual = csr.edgeAt(i)
  const expected = encoded[i]
  if (actual.from_owner !== expected.from_owner
    || actual.from_member_id !== expected.from_member_id
    || actual.name_id !== expected.name_id
    || actual.to_owner !== (expected.to_owner || 0)
    || actual.to_simple_id !== expected.to_simple_id
    || actual.arity !== (expected.arity == null ? 0 : expected.arity + 1)
    || actual.kind_id !== expected.kind_id
    || actual.file_id !== expected.file_id
    || actual.line !== expected.line
    || actual.col !== expected.col) edgeFailures += 1
}
check('all edge fields should round-trip, got ' + edgeFailures + ' failures', edgeFailures === 0)

const outBuckets = new Map()
const inBuckets = new Map()
for (const call of calls) {
  const out = (call.from_owner || 0) + '|' + (call.from_member_id || 0)
  const incoming = (call.to_owner || 0) + '|' + (call.name_id || 0)
  outBuckets.set(out, (outBuckets.get(out) || 0) + 1)
  inBuckets.set(incoming, (inBuckets.get(incoming) || 0) + 1)
}
for (const [key, count] of outBuckets) {
  const [owner, member] = key.split('|').map(Number)
  check('callee bucket ' + key + ' should match, got ' + csr.callees(owner, member).length, csr.callees(owner, member).length === count)
}
for (const [key, count] of inBuckets) {
  const [owner, member] = key.split('|').map(Number)
  check('caller bucket ' + key + ' should match, got ' + csr.callers(owner, member).length, csr.callers(owner, member).length === count)
}

store.close()
rmSync(indexDir, { recursive: true, force: true })
if (failures.length > 0) {
  for (const failure of failures) console.error('FAIL:', failure)
  process.exit(1)
}
console.log('csr shadow OK — ' + csr.edgeCount + ' edges, ' + csr.outKeys + ' out keys, ' + csr.inKeys + ' in keys, ' + csr.bytes + ' bytes')
