/**
 * code_read / code_outline on content-only files (Markdown, SQL): a bare path
 * must read from line 1, and an empty Java symbol table must fall back to the
 * document outline. Uses a temp root and a fake index; no database is needed.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { registerAgentTools } from '../host/agent-tools.js'

const root = mkdtempSync(join(tmpdir(), 'cv-read-'))
writeFileSync(join(root, 'notes.md'), '# Title\n\nbody\n')
writeFileSync(join(root, 'schema.sql'), '-- comment\ncreate table t (id int);\n')

const tools = new Map()
const ctx = { tools: { register: definition => { tools.set(definition.name, definition); return () => tools.delete(definition.name) } } }
const session = {
  query: {
    fileSymbols: async () => ({ types: [] }),
    outline: async ({ path }) => path.endsWith('.md')
      ? { types: [{ name: 'notes.md', fqn: 'notes.md', kind: 'doc', line: 1, col: 1, children: [{ name: 'Title', kind: 'h1', line: 1, col: 1 }] }] }
      : { types: [{ name: 'schema.sql', fqn: 'schema.sql', kind: 'doc', line: 1, col: 1, children: [{ name: 'table t', kind: 'table', line: 2, col: 1 }] }] },
  },
  builder: { status: () => ({ state: 'ready' }) },
}
registerAgentTools({ ctx, getSession: () => session, getSessionForRoot: async () => session, getRoots: () => [root], log: () => {} })

const read = tools.get('code_read')
const outline = tools.get('code_outline')
if (!read || !outline) throw new Error('read/outline tools are not registered')

const markdown = await read.execute({ path: 'notes.md' })
if (!markdown.ok || markdown.startLine !== 1 || markdown.lines.length !== 4) throw new Error('bare markdown read did not start at line 1')
if (!markdown.text.includes('# Title')) throw new Error('markdown content missing')

const sql = await read.execute({ path: 'schema.sql', line: 2, maxLines: 1 })
if (!sql.ok || sql.startLine !== 2 || sql.lines.length !== 1) throw new Error('SQL line read did not respect the range')

const docOutline = await outline.execute({ path: 'notes.md' })
if (!docOutline.ok || !docOutline.items.length) throw new Error('markdown outline did not fall back to the document outline')
if (docOutline.items[0].name !== 'notes.md') throw new Error('markdown outline lost its container')

const sqlOutline = await outline.execute({ path: 'schema.sql' })
if (!sqlOutline.ok || !sqlOutline.items.some(item => item.name === 'table t')) throw new Error('SQL outline did not list the table')

let missingSymbol = false
try {
  await read.execute({ path: 'notes.md', symbol: 'Missing' })
} catch {
  missingSymbol = true
}
if (!missingSymbol) throw new Error('code_read should reject an unknown symbol')

rmSync(root, { recursive: true, force: true })
console.log('read tools smoke OK — bare path, content read, document outline')
