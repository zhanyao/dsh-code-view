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
const edits = tools.get('code_edits')
if (!edits) throw new Error('code_edits is not registered')
const write = tools.get('code_write')
if (!write) throw new Error('code_write is not registered')

const edited = await edit.execute({ path: 'src/Main.java', oldText: 'old()', newText: 'next()' })
if (!edited.ok || edited.replacements !== 1) throw new Error('code_edit did not report one replacement')
if (!readFileSync(file, 'utf8').includes('next()')) throw new Error('code_edit did not write the file')
if (reindexed.length !== 1) throw new Error('code_edit did not reindex')

// code_read joins lines with LF; a CRLF file must still accept a copied LF
// snippet without forcing the agent back to a native editor.
const crlf = join(root, 'src', 'Crlf.java')
writeFileSync(crlf, 'class Crlf {\r\n  void old() {}\r\n}\r\n')
const crlfEdit = await edit.execute({
  path: 'src/Crlf.java',
  oldText: 'class Crlf {\n  void old() {}',
  newText: 'class Crlf {\n  void next() {}',
})
if (!crlfEdit.ok || crlfEdit.replacements !== 1) throw new Error('code_edit did not replace CRLF content')
const crlfText = readFileSync(crlf, 'utf8')
if (!crlfText.includes('next()')) throw new Error('code_edit did not write CRLF content')
if (!crlfText.includes('\r\n')) throw new Error('code_edit did not preserve CRLF line endings')
if (reindexed.length !== 2) throw new Error('code_edit did not reindex CRLF file')

// Multiple hunks/files in one call replace the common apply_patch path.
const first = join(root, 'src', 'First.java')
const second = join(root, 'src', 'Second.java')
writeFileSync(first, 'class First { void a() {} }\n')
writeFileSync(second, 'class Second { void b() {} }\n')
const batch = await edits.execute({
  edits: [
    { path: 'src/First.java', oldText: 'void a()', newText: 'void a2()' },
    { path: 'src/First.java', oldText: 'class First', newText: 'class FirstRenamed' },
    { path: 'src/Second.java', oldText: 'void b()', newText: 'void b2()' },
  ],
})
if (!batch.ok || batch.files.length !== 2 || batch.replacements !== 3) throw new Error('code_edits did not apply the batch')
if (!readFileSync(first, 'utf8').includes('class FirstRenamed { void a2() {} }')) throw new Error('code_edits lost a same-file hunk')
if (!readFileSync(second, 'utf8').includes('void b2()')) throw new Error('code_edits did not write the second file')
if (reindexed.length !== 4) throw new Error('code_edits did not reindex every touched file')

// A failed oldText in the second edit must leave the first file untouched.
writeFileSync(first, 'class First { void a() {} }\n')
let atomicFailure = false
try {
  await edits.execute({
    edits: [
      { path: 'src/First.java', oldText: 'void a()', newText: 'void shouldNotLand()' },
      { path: 'src/Second.java', oldText: 'missing text', newText: 'nope' },
    ],
  })
} catch {
  atomicFailure = true
}
if (!atomicFailure) throw new Error('code_edits should reject a missing oldText')
if (readFileSync(first, 'utf8').includes('shouldNotLand')) throw new Error('code_edits wrote a partial batch')

const created = await write.execute({ path: 'src/New.java', content: 'class New {}\n' })
if (!created.ok || !created.created) throw new Error('code_write did not create the file')
if (!readFileSync(join(root, 'src', 'New.java'), 'utf8').includes('class New')) throw new Error('code_write content missing')
if (reindexed.length !== 5) throw new Error('code_write did not reindex')

let outside = false
try {
  await write.execute({ path: join(root, '..', 'Outside.java'), content: 'class Outside {}\n' })
} catch {
  outside = true
}
if (!outside) throw new Error('code_write should reject a path outside the root')

rmSync(root, { recursive: true, force: true })
console.log('write tools smoke OK — edit/write, reindex, root boundary')
