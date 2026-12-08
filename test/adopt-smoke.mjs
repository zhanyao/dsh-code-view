/**
 * Portable index smoke test: build an index under one absolute path, "import"
 * it into a checkout at another path (what a CI-built index artifact looks
 * like), and check that the plugin adopts it instead of rebuilding.
 *
 *   node test/adopt-smoke.mjs
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createBuilder } from '../host/index/builder.js'
import { createQuery } from '../host/index/query.js'
import { openStore } from '../host/index/store.js'

const base = mkdtempSync(join(tmpdir(), 'code-view-adopt-'))
const buildRoot = join(base, 'ci-workspace', 'app')
const checkoutRoot = join(base, 'developer', 'app')
const failures = []
const check = (reason, ok) => { if (!ok) failures.push(reason) }

const source = 'package com.example;\n\npublic class Calc {\n\n  public int add(int a, int b) {\n    return a + b;\n  }\n}\n'
const sourceRel = join('src', 'main', 'java', 'com', 'example', 'Calc.java')

try {
  mkdirSync(dirname(join(buildRoot, sourceRel)), { recursive: true })
  writeFileSync(join(buildRoot, sourceRel), source)

  const storeA = openStore(join(buildRoot, '.dsh-code-view', 'index'), [buildRoot])
  const builder = createBuilder({ roots: [buildRoot], exclude: new Set(['.git']), store: storeA, log: () => {}, onIndexFinish: () => {} })
  await builder.run()
  check('the CI index should contain the file', storeA.stats().files === 1)
  storeA.close()

  // Copy the whole state directory the way a CI artifact would be unpacked.
  mkdirSync(checkoutRoot, { recursive: true })
  cpSync(join(buildRoot, '.dsh-code-view'), join(checkoutRoot, '.dsh-code-view'), { recursive: true })
  cpSync(join(buildRoot, 'src'), join(checkoutRoot, 'src'), { recursive: true })

  const storeB = openStore(join(checkoutRoot, '.dsh-code-view', 'index'), [checkoutRoot])
  const stats = storeB.stats()
  check('the imported index should still hold the file, got ' + stats.files, stats.files === 1)
  check('the database should be renamed for the new root, got ' + storeB.file, storeB.file.includes('java-'))

  const query = createQuery({ store: storeB, log: () => {} })
  const symbols = await query.fileSymbols(join(checkoutRoot, sourceRel))
  check('symbols should be readable under the new root, got ' + JSON.stringify((symbols.types || []).map(t => t.fqn)), symbols.types.some(type => type.fqn === 'com.example.Calc'))

  const storedRoots = storeB.getMeta('roots')
  check('meta.roots should be re-pointed at the checkout, got ' + storedRoots, String(storedRoots).includes('developer'))
  storeB.close()

  // Opening the imported state a second time must be a no-op, not a rebuild.
  const storeC = openStore(join(checkoutRoot, '.dsh-code-view', 'index'), [checkoutRoot])
  check('a second open keeps the rows', storeC.stats().files === 1)
  storeC.close()
} catch (error) {
  failures.push('threw: ' + (error && error.message ? error.message : error))
} finally {
  try { rmSync(base, { recursive: true, force: true }) } catch { /* windows may hold a handle */ }
}

if (failures.length > 0) {
  for (const failure of failures) console.error('FAIL:', failure)
  process.exit(1)
}
console.log('adopt smoke OK — imported index reused')
