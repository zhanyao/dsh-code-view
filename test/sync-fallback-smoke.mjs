/**
 * code_sync fallback smoke test: a project that is not a git repository (or a
 * machine without git) must still update the index instead of reporting "nothing
 * to sync" — it falls back to one incremental scan.
 *
 *   node test/sync-fallback-smoke.mjs
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { registerAgentTools } from '../host/agent-tools.js'
import { createBuilder } from '../host/index/builder.js'
import { createQuery } from '../host/index/query.js'
import { openStore } from '../host/index/store.js'

const root = mkdtempSync(join(tmpdir(), 'code-view-nogit-'))
const indexDir = mkdtempSync(join(tmpdir(), 'code-view-nogit-index-'))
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

  const tools = new Map()
  registerAgentTools({
    ctx: { tools: { register: definition => { tools.set(definition.name, definition); return () => tools.delete(definition.name) } } },
    getSession: () => ({ query, store, builder }),
    getSessionForRoot: async () => ({ query, store, builder }),
    getRoots: () => [root],
    log: () => {},
  })

  const before = await query.fileSymbols(file)
  check('initial index should contain add', before.types.some(type => type.children.some(child => child.name === 'add')))

  // Edit in a directory that was never `git init`-ed.
  writeFileSync(file, 'package com.example;\n\npublic class Calc {\n\n  public int sum(int a, int b) {\n    return a + b;\n  }\n}\n')
  const sync = await tools.get('code_sync').execute({}, {})
  check('code_sync should succeed without git, got ' + JSON.stringify(sync), sync.ok === true)
  check('it should report the scan fallback, got ' + JSON.stringify({ source: sync.source, fallback: sync.fallback }), sync.source === 'scan' && sync.fallback === true)
  check('it should re-parse the edited file, got parsed=' + sync.parsed, Number(sync.parsed) >= 1)
  check('the text should name the reason, got ' + sync.text, /not a git repository|git is not installed/.test(String(sync.text)))

  const after = await query.fileSymbols(file)
  const names = after.types.flatMap(type => type.children.map(child => child.name))
  check('the index should contain sum after the fallback sync, got ' + JSON.stringify(names), names.includes('sum'))
  check('the index should no longer contain add, got ' + JSON.stringify(names), !names.includes('add'))

  // Explicit paths keep working without git too.
  writeFileSync(file, 'package com.example;\n\npublic class Calc {\n\n  public int diff(int a, int b) {\n    return a - b;\n  }\n}\n')
  const direct = await tools.get('code_sync').execute({ paths: [file] }, {})
  check('explicit paths should not need git, got ' + JSON.stringify(direct.text || direct.reason), direct.ok === true && direct.source === 'paths')
  const directNames = (await query.fileSymbols(file)).types.flatMap(type => type.children.map(child => child.name))
  check('explicit-path sync should re-index the file, got ' + JSON.stringify(directNames), directNames.includes('diff'))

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
console.log('sync fallback smoke OK — non-git project scans')
