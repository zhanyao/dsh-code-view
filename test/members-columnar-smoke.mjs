/**
 * Members columnar shadow: every row must round-trip exactly before the
 * encoding can be considered for a production members store.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBuilder } from '../host/index/builder.js'
import { encodeMembers, readMembers } from '../host/index/members-columnar.js'
import { openStore } from '../host/index/store.js'

const root = join(import.meta.dirname, 'fixtures', 'callgraph')
const indexDir = mkdtempSync(join(tmpdir(), 'code-view-members-columnar-'))
const store = openStore(indexDir, [root])
const builder = createBuilder({ roots: [root], exclude: new Set(['.git']), store, log: () => {}, onIndexFinish: () => {} })
await builder.run()

const failures = []
const check = (reason, ok) => { if (!ok) failures.push(reason) }
const rows = store.db.prepare('SELECT * FROM members ORDER BY id').all()
const buffer = encodeMembers(rows)
const decoded = readMembers(buffer)
check('member row count should match, got ' + decoded.rows.length, decoded.rows.length === rows.length)
let mismatches = 0
for (let i = 0; i < rows.length; i += 1) {
  for (const field of ['id', 'type_id', 'file_id', 'arity', 'line', 'col']) {
    if (Number(rows[i][field] || 0) !== decoded.rows[i][field]) mismatches += 1
  }
  for (const field of ['kind', 'name', 'signature', 'type', 'params', 'modifiers', 'doc']) {
    if (String(rows[i][field] || '') !== decoded.rows[i][field]) mismatches += 1
  }
}
check('all member fields should round-trip, got ' + mismatches + ' mismatches', mismatches === 0)

store.close()
rmSync(indexDir, { recursive: true, force: true })
if (failures.length > 0) {
  for (const failure of failures) console.error('FAIL:', failure)
  process.exit(1)
}
console.log('members columnar OK — ' + rows.length + ' rows, ' + buffer.length + ' bytes')
