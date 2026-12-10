/**
 * Rebuild smoke test: a schema bump must not empty the index. The old rows stay
 * readable, the builder re-parses every file in place, and only then is the
 * generation considered complete.
 *
 *   node test/rebuild-smoke.mjs
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createBuilder } from '../host/index/builder.js'
import { createQuery } from '../host/index/query.js'
import { openStore } from '../host/index/store.js'

const root = mkdtempSync(join(tmpdir(), 'code-view-rebuild-'))
const indexDir = mkdtempSync(join(tmpdir(), 'code-view-rebuild-index-'))
const file = join(root, 'src', 'main', 'java', 'com', 'example', 'Calc.java')
const failures = []
const check = (reason, ok) => { if (!ok) failures.push(reason) }

try {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, 'package com.example;\n\npublic class Calc {\n\n  public int add(int a, int b) {\n    return a + b;\n  }\n}\n')

  // First build, then pretend the schema moved on.
  const storeA = openStore(indexDir, [root])
  const builderA = createBuilder({ roots: [root], exclude: new Set(['.git']), store: storeA, log: () => {}, onIndexFinish: () => {} })
  await builderA.run()
  check('initial build should index the file', storeA.stats().files === 1)
  storeA.setMeta('schemaVersion', '1') // older schema
  storeA.close()

  // Re-open: the rows must survive and a full re-parse must be requested.
  const storeB = openStore(indexDir, [root])
  check('a schema bump must keep the old rows readable, got ' + storeB.stats().files, storeB.stats().files === 1)
  check('a schema bump should request a full re-parse, got ' + storeB.getMeta('needsFullReparse'), storeB.getMeta('needsFullReparse') === '1')
  const queryB = createQuery({ store: storeB, log: () => {} })
  const symbols = await queryB.fileSymbols(file)
  check('queries must keep working while the rebuild is pending, got ' + JSON.stringify((symbols.types || []).map(t => t.fqn)), (symbols.types || []).some(type => type.children.some(child => child.name === 'add')))

  // The rebuild re-parses everything (not just changed files) and clears the flag.
  const builderB = createBuilder({ roots: [root], exclude: new Set(['.git']), store: storeB, log: () => {}, onIndexFinish: () => {} })
  const before = storeB.stats().files
  await builderB.run()
  const status = builderB.status()
  check('a forced run should re-parse every file, got parsed=' + status.parsed, status.parsed >= 1)
  check('the row count should stay stable, got ' + storeB.stats().files, storeB.stats().files === before)
  check('the flag should be cleared after a complete pass, got ' + storeB.getMeta('needsFullReparse'), storeB.getMeta('needsFullReparse') === '0')
  const after = await queryB.fileSymbols(file)
  check('symbols should still resolve after the rebuild, got ' + JSON.stringify((after.types || []).map(t => t.fqn)), (after.types || []).some(type => type.children.some(child => child.name === 'add')))

  // An explicit full refresh uses the same in-place path, not a delete-first one.
  const fullBefore = storeB.stats().files
  await builderB.run({ full: true })
  check('a full refresh should keep the rows during and after the run, got ' + storeB.stats().files, storeB.stats().files === fullBefore)
  check('a full refresh should clear the flag, got ' + storeB.getMeta('needsFullReparse'), storeB.getMeta('needsFullReparse') === '0')
  check('a full refresh should re-parse the file, got parsed=' + builderB.status().parsed, builderB.status().parsed >= 1)
  const finalStatus = builderB.status()
  check('status should report the phase, got ' + finalStatus.phase, finalStatus.phase === 'ready')
  check('status should report the full flag, got ' + finalStatus.full, finalStatus.full === true)
  check('status should report elapsed time, got ' + finalStatus.elapsedMs, finalStatus.elapsedMs > 0)
  check('status should report the pending flag as cleared, got ' + finalStatus.needsFullReparse, finalStatus.needsFullReparse === false)
  storeB.close()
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
console.log('rebuild smoke OK — old index stays readable')
