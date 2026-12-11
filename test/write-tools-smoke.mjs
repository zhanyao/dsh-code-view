/**
 * code_edit / code_write: write, re-index, and preserve the root boundary.
 * Uses a temp project and a fake builder; no real index is needed.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { registerAgentTools } from '../host/agent-tools.js'

const root = mkdtempSync(join(tmpdir(), 'cv-write-'))
const file = join(root, 'src', 'Main.java')
const { mkdirSync } = await import('node:fs')
mkdirSync(join(root, 'src'), { recursive: true })
writeFileSync(file, 'class Main { void old() {} }\n')

const tools = new Map()
const reindexed = []
const ctx = { tools: { register: definition => { tools.set(definition.name, definition); return () => tools.delete(definition.name) } } }
const session = {
  query: {},
  builder: {
    status: () => ({ state: 'ready' }),
    reindexFile: async path => { reindexed.push(path); return { ok: true } },
    run: async () => ({}),
  },
}
registerAgentTools({ ctx, getSession: () => session, getSessionForRoot: async () => session, getRoots: () => [root], log: () => {} })

const edit = tools.get('code_edit')
if (!edit) throw new Error('code_edit is not registered')
const write = tools.get('code_write')
if (!write) throw new Error('code_write is not registered')

const edited = await edit.execute({ path: 'src/Main.java', oldText: 'old()', newText: 'next()' })
if (!edited.ok || edited.replacements !== 1) throw new Error('code_edit did not report one replacement')
if (!readFileSync(file, 'utf8').includes('next()')) throw new Error('code_edit did not write the file')
if (reindexed.length !== 1) throw new Error('code_edit did not reindex')

const created = await write.execute({ path: 'src/New.java', content: 'class New {}\n' })
if (!created.ok || !created.created) throw new Error('code_write did not create the file')
if (!readFileSync(join(root, 'src', 'New.java'), 'utf8').includes('class New')) throw new Error('code_write content missing')
if (reindexed.length !== 2) throw new Error('code_write did not reindex')

let outside = false
try {
  await write.execute({ path: join(root, '..', 'Outside.java'), content: 'class Outside {}\n' })
} catch {
  outside = true
}
if (!outside) throw new Error('code_write should reject a path outside the root')

rmSync(root, { recursive: true, force: true })
console.log('write tools smoke OK — edit/write, reindex, root boundary')