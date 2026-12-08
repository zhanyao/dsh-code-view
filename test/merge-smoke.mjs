/**
 * Merge-check smoke test: a method is deleted on the feature branch while the
 * main branch still calls it. The semantic merge check must report that call
 * site (direction "theirs calls deleted here").
 *
 *   node test/merge-smoke.mjs
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createBuilder } from '../host/index/builder.js'
import { openStore } from '../host/index/store.js'
import { mergeCheck } from '../host/merge-check.js'

const root = mkdtempSync(join(tmpdir(), 'code-view-merge-'))
const indexDir = mkdtempSync(join(tmpdir(), 'code-view-merge-index-'))
const serviceFile = join(root, 'src', 'main', 'java', 'com', 'example', 'Service.java')
const controllerFile = join(root, 'src', 'main', 'java', 'com', 'example', 'Controller.java')

const git = args => execFileSync('git', args, { cwd: root, stdio: 'pipe', encoding: 'utf8' })
const failures = []
const check = (reason, ok) => { if (!ok) failures.push(reason) }

try {
  mkdirSync(dirname(serviceFile), { recursive: true })
  writeFileSync(serviceFile, 'package com.example;\n\npublic class Service {\n\n  public String place(String id) {\n    return id;\n  }\n}\n')
  writeFileSync(controllerFile, 'package com.example;\n\npublic class Controller {\n\n  private final Service service = new Service();\n\n  public String create(String id) {\n    return service.place(id);\n  }\n}\n')
  git(['init', '-q'])
  git(['config', 'user.email', 'merge@example.com'])
  git(['config', 'user.name', 'merge'])
  git(['add', '-A'])
  git(['commit', '-qm', 'main'])
  git(['branch', '-M', 'main'])

  // Feature branch: rename the method, so main's call site no longer compiles.
  git(['checkout', '-q', '-b', 'feature'])
  writeFileSync(serviceFile, 'package com.example;\n\npublic class Service {\n\n  public String placeV2(String id) {\n    return id;\n  }\n}\n')
  git(['add', '-A'])
  git(['commit', '-qm', 'feature'])

  const store = openStore(indexDir, [root])
  const builder = createBuilder({ roots: [root], exclude: new Set(['.git']), store, log: () => {}, onIndexFinish: () => {} })
  await builder.run()

  const report = await mergeCheck({ repo: root, currentStore: store, branch: 'main' })
  check('merge check should be ok, got ' + (report.text || report.reason), report.ok === true)
  check('should resolve the main branch, got ' + report.branch, report.branch === 'main')
  check('should report a break on the main side, got ' + JSON.stringify(report.breaks), report.breaks.length >= 1)
  const hit = report.breaks.find(item => item.direction === 'theirs-calls-deleted-here')
  check('the deleted method should be reported', Boolean(hit))
  if (hit) {
    check('target should be Service.place, got ' + hit.target.name, hit.target.name === 'place')
    check('caller should be Controller.create, got ' + hit.caller.member, hit.caller.member === 'create')
    check('caller path should be repo-relative, got ' + hit.caller.rel, hit.caller.rel.endsWith('Controller.java'))
  }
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
console.log('merge smoke OK — semantic break detected')
