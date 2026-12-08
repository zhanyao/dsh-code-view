/**
 * Incremental reindex smoke test: editing a file must update the index without
 * a full rebuild, and deleting it must drop its rows.
 *
 *   node test/incremental-smoke.mjs
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createBuilder } from '../host/index/builder.js'
import { createQuery } from '../host/index/query.js'
import { openStore } from '../host/index/store.js'

const root = mkdtempSync(join(tmpdir(), 'code-view-incremental-'))
const indexDir = mkdtempSync(join(tmpdir(), 'code-view-incremental-index-'))
const file = join(root, 'src', 'main', 'java', 'com', 'example', 'Calc.java')
const failures = []
const check = (reason, ok) => { if (!ok) failures.push(reason) }

try {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, 'package com.example;\n\npublic class Calc {\n\n  public int add(int a, int b) {\n    return a + b;\n  }\n}\n')

  const store = openStore(indexDir, [root])
  const builder = createBuilder({ roots: [root], exclude: new Set(['.git']), store, log: () => {}, onIndexFinish: () => {} })
  await builder.run()
  const query = createQuery({ store, log: () => {} })

  const before = await query.fileSymbols(file)
  check('initial index should contain add, got ' + JSON.stringify(before.types.map(t => t.children.map(c => c.name))), before.types.some(type => type.children.some(child => child.name === 'add')))

  writeFileSync(file, 'package com.example;\n\npublic class Calc {\n\n  public int sum(int a, int b) {\n    return a + b;\n  }\n}\n')
  const updated = await builder.reindexFile(file)
  check('reindexFile should report success, got ' + JSON.stringify(updated), updated.ok === true)

  const after = await query.fileSymbols(file)
  const names = after.types.flatMap(type => type.children.map(child => child.name))
  check('the index should contain sum after the edit, got ' + JSON.stringify(names), names.includes('sum'))
  check('the index should no longer contain add, got ' + JSON.stringify(names), !names.includes('add'))

  rmSync(file)
  const removed = await builder.reindexFile(file)
  check('deleting the file should remove it, got ' + JSON.stringify(removed), removed.ok === true && removed.removed === true)
  const gone = await query.fileSymbols(file)
  check('a deleted file should have no symbols, got ' + JSON.stringify(gone.types), gone.types.length === 0)

  store.close()
} catch (error) {
  failures.push('threw: ' + (error && error.message ? error.message : error))
} finally {
  try { rmSync(root, { recursive: true, force: true }) } catch { /* windows may hold a handle */ }
  try { rmSync(indexDir, { recursive: true, force: true }) } catch { /* optional */ }
}

if (failures.length > 0) {
  for (const failure of failures) console.error('FAIL:', failure)
  process.exit(1)
}
console.log('incremental smoke OK — edit and delete reflected')
