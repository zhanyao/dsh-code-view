/**
 * On-demand sync smoke test: edit a file without any watcher, then ask
 * code_sync to update the index from git; deleting the file must drop its rows.
 *
 *   node test/sync-smoke.mjs
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { registerAgentTools } from '../host/agent-tools.js'
import { createBuilder } from '../host/index/builder.js'
import { createQuery } from '../host/index/query.js'
import { openStore } from '../host/index/store.js'

const root = mkdtempSync(join(tmpdir(), 'code-view-sync-'))
const indexDir = mkdtempSync(join(tmpdir(), 'code-view-sync-index-'))
const file = join(root, 'src', 'main', 'java', 'com', 'example', 'Calc.java')
const failures = []
const check = (reason, ok) => { if (!ok) failures.push(reason) }
const git = args => execFileSync('git', args, { cwd: root, stdio: 'pipe', encoding: 'utf8' })

try {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, 'package com.example;\n\npublic class Calc {\n\n  public int add(int a, int b) {\n    return a + b;\n  }\n}\n')
  git(['init', '-q'])
  git(['config', 'user.email', 'sync@example.com'])
  git(['config', 'user.name', 'sync'])
  git(['add', '-A'])
  git(['commit', '-qm', 'init'])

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

  // Edit without touching the index: sync must find it through git.
  writeFileSync(file, 'package com.example;\n\npublic class Calc {\n\n  public int sum(int a, int b) {\n    return a + b;\n  }\n}\n')
  const sync = await tools.get('code_sync').execute({}, {})
  check('code_sync should report success, got ' + JSON.stringify(sync.text || sync.reason), sync.ok === true)
  check('code_sync should use git as the source, got ' + sync.source, sync.source === 'git')
  check('code_sync should re-index one file, got ' + JSON.stringify(sync.synced), sync.parsed === 1)

  const after = await query.fileSymbols(file)
  const names = after.types.flatMap(type => type.children.map(child => child.name))
  check('the index should contain sum after sync, got ' + JSON.stringify(names), names.includes('sum'))
  check('the index should no longer contain add, got ' + JSON.stringify(names), !names.includes('add'))

  // Deleting a file must remove its rows.
  rmSync(file)
  const removed = await tools.get('code_sync').execute({}, {})
  check('code_sync should report the removal, got ' + JSON.stringify(removed.synced), removed.removed === 1 || (removed.synced || []).some(item => item.removed))
  const gone = await query.fileSymbols(file)
  check('a deleted file should have no symbols, got ' + JSON.stringify(gone.types), gone.types.length === 0)

  // A clean tree is a no-op.
  git(['add', '-A'])
  git(['commit', '-qm', 'delete'])
  const clean = await tools.get('code_sync').execute({}, {})
  check('a clean tree should report nothing to sync, got ' + clean.text, clean.files === 0)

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
console.log('sync smoke OK — git-driven reindex')
