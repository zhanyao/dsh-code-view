/**
 * Export the SQLite index into portable text documents for AI agents that
 * cannot query the database. The plugin itself always uses SQLite; this export
 * is optional and configurable (`exportDocs`, `docFormat`, `docSplitThreshold`).
 *
 * Formats:
 * - jsonl (default): one JSON array per line, columns in metadata.json
 * - tsv: tab-separated with a header row
 * - json: one { columns, rows } document per module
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

function cell(value) {
  return String(value == null ? '' : value).replace(/[\t\r\n]+/g, ' ').trim()
}

function dirOf(rel) {
  const parts = String(rel || '').replace(/\\/g, '/').split('/')
  if (parts.length <= 1) return '(root)'
  return parts.slice(0, Math.min(2, parts.length - 1)).join('/')
}

function extension(format) {
  if (format === 'tsv') return 'tsv'
  if (format === 'json') return 'json'
  return 'jsonl'
}

async function writeRows(path, rows, format, columns) {
  if (format === 'tsv') {
    const body = rows.map(row => row.map(cell).join('\t')).join('\n')
    await fs.writeFile(path, columns.join('\t') + '\n' + body + '\n', 'utf8')
    return
  }
  if (format === 'json') {
    await fs.writeFile(path, JSON.stringify({ columns, rows }) + '\n', 'utf8')
    return
  }
  await fs.writeFile(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8')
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

function normalizeFormat(value) {
  const text = String(value || 'jsonl').toLowerCase()
  return text === 'tsv' || text === 'json' ? text : 'jsonl'
}

/**
 * @param {{ db: import('node:sqlite').DatabaseSync, root: string, log?: Function,
 *   format?: 'jsonl'|'tsv'|'json', splitThreshold?: number }} options
 */
export async function exportIndexDocuments({ db, root, log, format = 'jsonl', splitThreshold = 2000 }) {
  const formatName = normalizeFormat(format)
  const ext = extension(formatName)
  const threshold = Math.max(1, Number(splitThreshold) || 2000)
  const stateDir = join(root, STATE_DIR)
  const symbolsDir = join(stateDir, SYMBOLS_DIR)
  await fs.mkdir(stateDir, { recursive: true })
  for (const legacy of ['symbols.tsv', 'files.tsv', 'mappers.tsv']) await fs.rm(join(stateDir, legacy), { force: true })
  await fs.rm(symbolsDir, { recursive: true, force: true })
  await fs.mkdir(symbolsDir, { recursive: true })
  await ignoreInGit(root)

  const files = db.prepare('SELECT path, rel, pkg, size, mtime FROM files ORDER BY rel').all()
  const types = db.prepare('SELECT name, fqn, kind, line FROM types').all()
  const members = db.prepare(`SELECT m.name AS name, m.kind AS kind, m.signature AS signature, m.line AS line,
      t.fqn AS container, f.rel AS path FROM members m JOIN types t ON t.id = m.type_id JOIN files f ON f.id = m.file_id`).all()
  const mappers = db.prepare('SELECT namespace, name, kind, path, line FROM mapper_statements ORDER BY namespace, name').all()
  const typePath = new Map(db.prepare('SELECT t.fqn AS fqn, f.rel AS rel FROM types t JOIN files f ON f.id = t.file_id').all().map(row => [row.fqn, row.rel]))
  const packages = new Map(files.map(file => [file.rel, file.pkg || '']))

  await writeRows(join(stateDir, 'files.' + ext), files.map(row => [row.rel, row.pkg, row.size, row.mtime]), formatName, COLUMNS.files)

  const groups = new Map()
  const push = (module, row, path, kind, pkg) => {
    const entry = groups.get(module) || { rows: [], packages: new Map(), types: 0, members: 0, files: new Set() }
    entry.rows.push(row)
    const packageName = pkg || '(default)'
    const bucket = entry.packages.get(packageName) || []
    bucket.push(row)
    entry.packages.set(packageName, bucket)
    if (kind === 'type') entry.types += 1
    else entry.members += 1
    if (path) entry.files.add(path)
    groups.set(module, entry)
  }
  for (const type of types) {
    const rel = typePath.get(type.fqn) || ''
    const pkg = packages.get(rel) || ''
    push(moduleOf(rel), ['type', type.name, type.fqn, rel, type.line, type.kind + ' ' + type.name], rel, 'type', pkg)
  }
  for (const member of members) {
    const pkg = packages.get(member.path) || ''
    push(moduleOf(member.path), ['member', member.name, member.container, member.path, member.line, member.signature || member.kind], member.path, 'member', pkg)
  }

  const moduleDocs = []
  for (const [module, entry] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const split = entry.rows.length > threshold
    if (!split) {
      entry.rows.sort((a, b) => String(a[3]).localeCompare(String(b[3])) || a[4] - b[4])
      const name = safeName(module) + '.' + ext
      await writeRows(join(symbolsDir, name), entry.rows, formatName, COLUMNS.symbols)
      moduleDocs.push({ module, file: SYMBOLS_DIR + '/' + name, split: false, types: entry.types, members: entry.members, files: entry.files.size })
      continue
    }
    const moduleDirName = safeName(module)
    const moduleDir = join(symbolsDir, moduleDirName)
    await fs.mkdir(moduleDir, { recursive: true })
    const packageDocs = []
    for (const [pkg, rows] of [...entry.packages.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      rows.sort((a, b) => String(a[3]).localeCompare(String(b[3])) || a[4] - b[4])
      const name = safeName(pkg) + '.' + ext
      await writeRows(join(moduleDir, name), rows, formatName, COLUMNS.symbols)
      packageDocs.push({ package: pkg, file: SYMBOLS_DIR + '/' + moduleDirName + '/' + name, symbols: rows.length })
    }
    const moduleIndex = `# ${module}

Symbols split by package (${packageDocs.length} packages, ${entry.rows.length} rows).

| Package | File | Symbols |
|---|---|---|
${packageDocs.map(item => `| \`${item.package}\` | \`${item.file}\` | ${item.symbols} |`).join('\n')}
`
    await fs.writeFile(join(moduleDir, 'INDEX.md'), moduleIndex, 'utf8')
    moduleDocs.push({ module, dir: SYMBOLS_DIR + '/' + moduleDirName + '/', split: true, packages: packageDocs.length, types: entry.types, members: entry.members, files: entry.files.size })
  }

  await writeRows(join(stateDir, 'mappers.' + ext), mappers.map(row => [row.namespace, row.name, row.kind, relPath(root, row.path), row.line]), formatName, COLUMNS.mappers)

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
    format: formatName,
    splitThreshold: threshold,
    files: files.length,
    types: types.length,
    members: members.length,
    mappers: mappers.length,
    columns: COLUMNS,
    docs: { symbols: SYMBOLS_DIR + '/', files: 'files.' + ext, mappers: 'mappers.' + ext },
    modules: moduleDocs,
  }
  await fs.writeFile(join(stateDir, 'metadata.json'), JSON.stringify(metadata, null, 2) + '\n', 'utf8')

  const top = [...dirs.entries()].sort((a, b) => b[1].files - a[1].files).slice(0, 40)
  const formatHint = formatName === 'tsv'
    ? 'Files are tab-separated with a header row; grep works line by line.'
    : formatName === 'json'
      ? 'Each file is a JSON object with `columns` and `rows` arrays.'
      : 'Each line is a standalone JSON array; `rg` works line by line.'
  const index = `# Code Index

Generated: ${generatedAt}
Root: \`${root}\`
Format: ${formatName} — ${formatHint}

| Metric | Count |
|---|---|
| Java files | ${files.length} |
| Types | ${types.length} |
| Members | ${members.length} |
| Mapper statements | ${mappers.length} |

The plugin rebuilds this directory when export is enabled; it is safe to delete.
Git excludes it via \`.git/info/exclude\`, and the local \`.gitignore\` here keeps
it out of commits.

## Symbol files

Large modules are split by package (\`symbols/<module>/\`); small modules stay in
one file. Read only the package you need.

| Module | Document | Types | Members |
|---|---|---|---|
${moduleDocs.map(item => `| \`${item.module}\` | \`${item.split ? item.dir : item.file}\` | ${item.types} | ${item.members} |`).join('\n')}

Also see \`files.${ext}\` (file list) and \`mappers.${ext}\` (MyBatis statements).

## Directory map

| Directory | Java files | Types |
|---|---|---|
${top.map(([dir, entry]) => `| \`${dir}\` | ${entry.files} | ${entry.types} |`).join('\n')}

## Query recipes

\`\`\`sh
rg -n "OrderService" .dsh-code-view/symbols/
rg -n "selectById" .dsh-code-view/mappers.${ext}
\`\`\`

Use \`path\` and \`line\` to read the real source range.
`
  await fs.writeFile(join(stateDir, 'INDEX.md'), index, 'utf8')

  const readme = `# .dsh-code-view

Generated index documents for AI agents and humans (optional export).

- \`INDEX.md\` — overview, module table, query recipes
- \`symbols/\` — type/member locations; large modules split by package
- \`files.${ext}\` — Java file list
- \`mappers.${ext}\` — MyBatis mapper statements
- \`metadata.json\` — counts, format, columns, module list
- \`index/\` — SQLite index (primary source for the plugin)

Format: ${formatName}. Columns are listed in \`metadata.json\`; paths are relative
to the project root.
`
  await fs.writeFile(join(stateDir, 'README.md'), readme, 'utf8')
  await fs.writeFile(join(stateDir, '.gitignore'), '# Generated by dsh-code-view; never commit index output.\n*\n', 'utf8')

  if (log) log('index documents exported (%s): %s files, %s symbols, %s modules', formatName, files.length, types.length + members.length, moduleDocs.length)
  return metadata
}

export { STATE_DIR }
