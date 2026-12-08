/**
 * Export the SQLite index into small, model-readable documents inside the
 * project's `.dsh-code-view/` directory.
 *
 * Format: one JSON array per line (JSONL). Column names are defined once in
 * `metadata.json`, so every row stays line-addressable for grep while remaining
 * unambiguous to parse (unlike TSV, quotes/tabs/newlines are escaped by JSON).
 */
import { promises as fs } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const STATE_DIR = '.dsh-code-view'
const SYMBOLS_DIR = 'symbols'

const COLUMNS = {
  symbols: ['kind', 'name', 'fqn', 'path', 'line', 'signature'],
  files: ['rel', 'package', 'size', 'mtime'],
  mappers: ['namespace', 'name', 'kind', 'path', 'line'],
}

function relPath(root, path) {
  try { return relative(root, path).replace(/\\/g, '/') } catch { return String(path || '') }
}

function moduleOf(rel) {
  const text = String(rel || '').replace(/\\/g, '/')
  const parts = text.split('/').filter(Boolean)
  if (parts.length <= 1) return '(root)'
  return parts[0]
}

function safeName(name) {
  return String(name).replace(/[^A-Za-z0-9._-]+/g, '_') || 'root'
}

function dirOf(rel) {
  const parts = String(rel || '').replace(/\\/g, '/').split('/')
  if (parts.length <= 1) return '(root)'
  return parts.slice(0, Math.min(2, parts.length - 1)).join('/')
}

function jsonl(rows) {
  return rows.map(row => JSON.stringify(row)).join('\n') + '\n'
}

async function findGitDir(root) {
  let current = resolve(root)
  for (let depth = 0; depth < 30; depth += 1) {
    const candidate = join(current, '.git')
    try {
      const stat = await fs.stat(candidate)
      if (stat.isDirectory()) return candidate
    } catch { /* keep walking */ }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return ''
}

async function ignoreInGit(root) {
  const gitDir = await findGitDir(root)
  if (!gitDir) return
  const file = join(gitDir, 'info', 'exclude')
  try {
    await fs.mkdir(dirname(file), { recursive: true })
    let text = ''
    try { text = await fs.readFile(file, 'utf8') } catch { /* new file */ }
    if (text.split(/\r?\n/).includes('/' + STATE_DIR + '/')) return
    await fs.writeFile(file, text + (text.endsWith('\n') || text === '' ? '' : '\n') + '/' + STATE_DIR + '/\n', 'utf8')
  } catch { /* local ignore is best effort */ }
}

/**
 * Write INDEX.md / README.md / metadata.json / JSONL files. Returns metadata.
 * @param {{ db: import('node:sqlite').DatabaseSync, root: string, log?: Function }} options
 */
export async function exportIndexDocuments({ db, root, log }) {
  const stateDir = join(root, STATE_DIR)
  const symbolsDir = join(stateDir, SYMBOLS_DIR)
  await fs.mkdir(stateDir, { recursive: true })
  for (const legacy of ['symbols.tsv', 'files.tsv', 'mappers.tsv']) {
    await fs.rm(join(stateDir, legacy), { force: true })
  }
  await fs.rm(symbolsDir, { recursive: true, force: true })
  await fs.mkdir(symbolsDir, { recursive: true })
  await ignoreInGit(root)

  const files = db.prepare('SELECT path, rel, pkg, size, mtime FROM files ORDER BY rel').all()
  const types = db.prepare('SELECT name, fqn, kind, line FROM types').all()
  const members = db.prepare(`SELECT m.name AS name, m.kind AS kind, m.signature AS signature, m.line AS line,
      t.fqn AS container, f.rel AS path FROM members m JOIN types t ON t.id = m.type_id JOIN files f ON f.id = m.file_id`).all()
  const mappers = db.prepare('SELECT namespace, name, kind, path, line FROM mapper_statements ORDER BY namespace, name').all()
  const typePath = new Map(db.prepare('SELECT t.fqn AS fqn, f.rel AS rel FROM types t JOIN files f ON f.id = t.file_id').all().map(row => [row.fqn, row.rel]))

  await fs.writeFile(join(stateDir, 'files.jsonl'), jsonl(files.map(row => [row.rel, row.pkg, row.size, row.mtime])), 'utf8')

  const groups = new Map()
  const push = (module, row, path, kind) => {
    const entry = groups.get(module) || { rows: [], types: 0, members: 0, files: new Set() }
    entry.rows.push(row)
    if (kind === 'type') entry.types += 1
    else entry.members += 1
    if (path) entry.files.add(path)
    groups.set(module, entry)
  }
  for (const type of types) {
    const rel = typePath.get(type.fqn) || ''
    push(moduleOf(rel), ['type', type.name, type.fqn, rel, type.line, type.kind + ' ' + type.name], rel, 'type')
  }
  for (const member of members) {
    push(moduleOf(member.path), ['member', member.name, member.container, member.path, member.line, member.signature || member.kind], member.path, 'member')
  }

  const moduleDocs = []
  for (const [module, entry] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    entry.rows.sort((a, b) => String(a[3]).localeCompare(String(b[3])) || a[4] - b[4])
    const name = safeName(module) + '.jsonl'
    await fs.writeFile(join(symbolsDir, name), jsonl(entry.rows), 'utf8')
    moduleDocs.push({ module, file: SYMBOLS_DIR + '/' + name, types: entry.types, members: entry.members, files: entry.files.size })
  }

  await fs.writeFile(join(stateDir, 'mappers.jsonl'), jsonl(mappers.map(row => [row.namespace, row.name, row.kind, relPath(root, row.path), row.line])), 'utf8')

  const dirs = new Map()
  for (const file of files) {
    const key = dirOf(file.rel)
    const entry = dirs.get(key) || { files: 0, types: 0 }
    entry.files += 1
    dirs.set(key, entry)
  }
  for (const type of types) {
    const rel = typePath.get(type.fqn) || ''
    const entry = dirs.get(dirOf(rel))
    if (entry) entry.types += 1
  }

  const generatedAt = new Date().toISOString()
  const metadata = {
    root,
    generatedAt,
    files: files.length,
    types: types.length,
    members: members.length,
    mappers: mappers.length,
    format: 'jsonl-arrays',
    columns: COLUMNS,
    docs: {
      symbols: SYMBOLS_DIR + '/',
      files: 'files.jsonl',
      mappers: 'mappers.jsonl',
    },
    modules: moduleDocs,
  }
  await fs.writeFile(join(stateDir, 'metadata.json'), JSON.stringify(metadata, null, 2) + '\n', 'utf8')

  const top = [...dirs.entries()].sort((a, b) => b[1].files - a[1].files).slice(0, 40)
  const index = `# Code Index

Generated: ${generatedAt}
Root: \`${root}\`
Format: one JSON array per line; columns are defined in \`metadata.json\`.

| Metric | Count |
|---|---|
| Java files | ${files.length} |
| Types | ${types.length} |
| Members | ${members.length} |
| Mapper statements | ${mappers.length} |

The plugin rebuilds this directory; it is safe to delete. Git excludes it via
\`.git/info/exclude\`, and the local \`.gitignore\` here keeps it out of commits.

## Symbol files

Read only the module you need. Each line is a JSON array:

- symbols: \`["kind","name","fqn","path","line","signature"]\`
- files: \`["rel","package","size","mtime"]\`
- mappers: \`["namespace","name","kind","path","line"]\`

| Module | File | Types | Members |
|---|---|---|---|
${moduleDocs.map(item => `| \`${item.module}\` | \`${item.file}\` | ${item.types} | ${item.members} |`).join('\n')}

For members, \`fqn\` is the owning type and \`path\` is repository-relative.

## Directory map

| Directory | Java files | Types |
|---|---|---|
${top.map(([dir, entry]) => `| \`${dir}\` | ${entry.files} | ${entry.types} |`).join('\n')}

## Query recipes

Find a symbol by name across all modules:

\`\`\`sh
rg -n '"OrderService"' .dsh-code-view/symbols/
\`\`\`

List methods of a class (second column is the owning fqn):

\`\`\`sh
rg -n '"com\\.example\\.OrderService"' .dsh-code-view/symbols/backend-common.jsonl | rg '"member"'
\`\`\`

Find mapper statements:

\`\`\`sh
rg -n 'selectById' .dsh-code-view/mappers.jsonl
\`\`\`

Each JSON array can be parsed on its own; use the \`path\` and \`line\` fields to
read the real source range.
`
  await fs.writeFile(join(stateDir, 'INDEX.md'), index, 'utf8')

  const readme = `# .dsh-code-view

Generated index documents for AI agents and humans. Do not edit by hand.

- \`INDEX.md\` — overview, module table, query recipes
- \`symbols/<module>.jsonl\` — one JSON array per type/member
- \`files.jsonl\` — Java file list with package
- \`mappers.jsonl\` — MyBatis mapper statements
- \`metadata.json\` — counts, columns and module list
- \`index/\` — SQLite index used by the plugin

Every JSONL line is a standalone JSON array; column order is listed in
\`metadata.json\` under \`columns\`. Paths are relative to the project root.
`
  await fs.writeFile(join(stateDir, 'README.md'), readme, 'utf8')

  await fs.writeFile(join(stateDir, '.gitignore'), '# Generated by dsh-code-view; never commit index output.\n*\n', 'utf8')

  if (log) log('index documents exported: %s files, %s symbols in %s modules', files.length, types.length + members.length, moduleDocs.length)
  return metadata
}

export { STATE_DIR }
