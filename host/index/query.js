/**
 * Read-only Java navigation queries over the symbol store: definition,
 * implementations, references, outline, hover, quick open and symbol search.
 *
 * Resolution is name based with a deterministic ranking; when more than one
 * declaration matches, the candidates are returned instead of guessing.
 */

import { promises as fs } from 'node:fs'
import { basename } from 'node:path'
import { lex } from '../java/lexer.js'
import { parseMapperXml } from '../java/mapper-xml.js'
import { parseJava } from '../java/parser.js'
import { matchExpression, tokenize } from './tokens.js'
import { encodeCsr, readCsr } from './csr.js'

const CACHE_LIMIT = 40
const cache = new Map()
const textCache = new Map()
const lineCache = new Map()
const TEXT_CACHE_LIMIT = 3000

async function readTextCached(path) {
  const text = decode(await fs.readFile(path))
  // Do not key a correctness-sensitive path on a timestamp: a same-size edit
  // can land in the same mtime/ctime tick. The OS page cache makes this read
  // cheap, while a stale hit would answer content search with old text.
  textCache.set(path, { text })
  if (textCache.size > TEXT_CACHE_LIMIT) {
    const oldest = textCache.keys().next().value
    if (oldest !== undefined) textCache.delete(oldest)
  }
  return text
}

async function readLinesCached(path) {
  const text = await readTextCached(path)
  const cached = lineCache.get(path)
  if (cached && cached.text === text) {
    lineCache.delete(path)
    lineCache.set(path, cached)
    return cached.lines
  }
  const lines = text.split(/\r\n|\r|\n/)
  lineCache.set(path, { text, lines })
  if (lineCache.size > 200) {
    const oldest = lineCache.keys().next().value
    if (oldest !== undefined) lineCache.delete(oldest)
  }
  return lines
}

function decode(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    try {
      return new TextDecoder('gbk', { fatal: true }).decode(buffer)
    } catch {
      return buffer.toString('latin1')
    }
  }
}

function stripGenerics(type) {
  return String(type || '')
    .replace(/<[^>]*>/g, '')
    .replace(/\[\s*\]/g, '')
    .split('.')
    .pop()
    .trim()
}

function simpleNameOf(fqn) {
  const parts = String(fqn || '').split('.')
  return parts[parts.length - 1]
}

function commonPrefixLength(a, b) {
  const pa = String(a).toLowerCase().split(/[\\/]+/)
  const pb = String(b).toLowerCase().split(/[\\/]+/)
  let n = 0
  while (n < pa.length && n < pb.length && pa[n] === pb[n]) n += 1
  return n
}

/** Duplicated module trees resolve to the nearest copy. */
function nearest(rows, path) {
  if (!rows || rows.length === 0) return null
  if (rows.length === 1) return rows[0]
  let best = rows[0]
  let bestScore = commonPrefixLength(best.path, path)
  for (const row of rows.slice(1)) {
    const score = commonPrefixLength(row.path, path)
    if (score > bestScore) {
      best = row
      bestScore = score
    }
  }
  return best
}

function tokenIndexAt(tokens, line, column) {
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (token.line !== line) {
      if (token.line > line) break
      continue
    }
    if (token.t !== 'id') continue
    if (column >= token.col && column < token.col + token.v.length) return i
  }
  return -1
}

function countArgs(tokens, index) {
  const next = tokens[index + 1]
  if (!next || next.v !== '(') return 0
  let depth = 0
  let commas = 0
  for (let i = index + 1; i < tokens.length; i += 1) {
    if (tokens[i].v === '(') depth += 1
    else if (tokens[i].v === ')') {
      depth -= 1
      if (depth === 0) return commas + (i === index + 2 ? 0 : 1)
    } else if (tokens[i].v === ',' && depth === 1) commas += 1
  }
  return -1
}

export function createQuery({ store, log }) {
  const db = store.db
  const refCache = new Map()
  const outlineCache = new Map()
  const conventionCache = { value: null, key: '', at: 0 }
  const REF_CACHE_TTL = 15000
  const statements = {
    typeByFqn: db.prepare('SELECT t.*, f.path AS path FROM types t JOIN files f ON f.id = t.file_id WHERE t.fqn = ? LIMIT 5'),
    typesByName: db.prepare('SELECT t.*, f.path AS path FROM types t JOIN files f ON f.id = t.file_id WHERE t.name = ? LIMIT 40'),
    typesInPackage: db.prepare('SELECT t.*, f.path AS path FROM types t JOIN files f ON f.id = t.file_id WHERE t.name = ? AND f.pkg = ? LIMIT 40'),
    membersOfType: db.prepare('SELECT m.*, f.path AS path, t.fqn AS ownerFqn FROM members m JOIN files f ON f.id = m.file_id JOIN types t ON t.id = m.type_id WHERE m.type_id = ? AND m.name = ? LIMIT 40'),
    membersByName: db.prepare('SELECT m.*, f.path AS path, t.fqn AS ownerFqn FROM members m JOIN files f ON f.id = m.file_id JOIN types t ON t.id = m.type_id WHERE m.name = ? LIMIT 40'),
    memberById: db.prepare('SELECT m.*, f.path AS path, t.fqn AS ownerFqn, t.kind AS ownerKind FROM members m JOIN files f ON f.id = m.file_id JOIN types t ON t.id = m.type_id WHERE m.id = ?'),
    typeById: db.prepare('SELECT t.*, f.path AS path FROM types t JOIN files f ON f.id = t.file_id WHERE t.id = ?'),
    subtypes: db.prepare(`SELECT t.*, f.path AS path FROM types t JOIN files f ON f.id = t.file_id
      WHERE t.extends LIKE ? OR t.implements LIKE ? LIMIT 60`),
    quickOpen: db.prepare(`SELECT path, rel FROM files WHERE rel LIKE ? ORDER BY length(rel) LIMIT 400`),
    symbols: db.prepare(`SELECT t.name AS name, t.kind AS kind, t.fqn AS fqn, t.line AS line, t.col AS col, f.path AS path
      FROM types t JOIN files f ON f.id = t.file_id WHERE t.name LIKE ? LIMIT 30`),
    memberSymbols: db.prepare(`SELECT m.name AS name, m.kind AS kind, m.signature AS signature, m.line AS line, m.col AS col,
      f.path AS path, t.fqn AS fqn FROM members m JOIN files f ON f.id = m.file_id JOIN types t ON t.id = m.type_id
      WHERE m.name LIKE ? LIMIT 30`),
    filePaths: db.prepare('SELECT path FROM files'),
    mapperSearch: db.prepare('SELECT name, kind, namespace, path, line, col FROM mapper_statements WHERE name LIKE ? LIMIT 30'),
    typesSearch: db.prepare(`SELECT t.name AS name, t.kind AS kind, t.fqn AS fqn, t.line AS line, t.col AS col, f.path AS path
      FROM types t JOIN files f ON f.id = t.file_id
      WHERE t.name LIKE ? AND (? = '' OR t.fqn LIKE ? OR t.name LIKE ?) LIMIT 30`),
    membersSearch: db.prepare(`SELECT m.name AS name, m.kind AS kind, m.signature AS signature, m.line AS line, m.col AS col,
      f.path AS path, t.fqn AS fqn FROM members m JOIN files f ON f.id = m.file_id JOIN types t ON t.id = m.type_id
      WHERE m.name LIKE ? AND (? = '' OR t.fqn LIKE ? OR t.name LIKE ?) LIMIT 30`),
    callsFrom: db.prepare(`SELECT n.value AS name, c.arity AS arity, c.kind AS kind, o.fqn AS to_type,
      c.to_simple AS to_simple, c.line AS line, c.col AS col, f.path AS path
      FROM calls c JOIN call_strings n ON n.id = c.name_id JOIN files f ON f.id = c.file_id LEFT JOIN owners o ON o.id = c.to_owner
      WHERE c.from_owner = ? AND c.from_member_id = (SELECT id FROM call_strings WHERE value = ?) LIMIT 600`),
    callsTo: db.prepare(`SELECT n.value AS name, c.arity AS arity, c.kind AS kind, o.fqn AS from_type,
      fm.value AS from_member, c.line AS line, c.col AS col, f.path AS path
      FROM calls c JOIN call_strings n ON n.id = c.name_id JOIN call_strings fm ON fm.id = c.from_member_id
      JOIN files f ON f.id = c.file_id JOIN owners o ON o.id = c.from_owner
      WHERE c.to_owner = ? AND c.name_id = (SELECT id FROM call_strings WHERE value = ?) LIMIT 1200`),
    callsToType: db.prepare(`SELECT n.value AS name, c.arity AS arity, c.kind AS kind, o.fqn AS from_type,
      fm.value AS from_member, c.line AS line, c.col AS col, f.path AS path
      FROM calls c JOIN call_strings n ON n.id = c.name_id JOIN call_strings fm ON fm.id = c.from_member_id
      JOIN files f ON f.id = c.file_id JOIN owners o ON o.id = c.from_owner
      WHERE c.to_owner = ? LIMIT 1200`),
    ownerId: db.prepare('SELECT id FROM owners WHERE fqn = ?'),
    tableRefsByName: db.prepare('SELECT * FROM table_refs WHERE table_name = ? ORDER BY path, line LIMIT 600'),
    supersOfType: db.prepare('SELECT keyword, raw FROM type_supers WHERE type_fqn = ? LIMIT 20'),
    allBaseMapperSupers: db.prepare("SELECT type_fqn, raw FROM type_supers WHERE raw LIKE '%BaseMapper%'"),
    tableOfType: db.prepare('SELECT table_name FROM type_tables WHERE type_fqn = ? LIMIT 1'),
    tableNames: db.prepare('SELECT DISTINCT table_name FROM table_refs WHERE table_name LIKE ? ORDER BY table_name LIMIT 100'),
    configRefsByKey: db.prepare("SELECT * FROM config_refs WHERE key = ? AND kind <> 'file' ORDER BY path, line LIMIT 300"),
    configDefsByKey: db.prepare("SELECT * FROM config_refs WHERE key = ? AND kind = 'file' ORDER BY path, line LIMIT 200"),
    configDefsUnder: db.prepare("SELECT * FROM config_refs WHERE kind = 'file' AND key LIKE ? ORDER BY key, path LIMIT 300"),
    configRefsUnder: db.prepare("SELECT * FROM config_refs WHERE kind <> 'file' AND key LIKE ? ORDER BY key, path LIMIT 300"),
    configKeysLike: db.prepare('SELECT DISTINCT key FROM config_refs WHERE key LIKE ? ORDER BY key LIMIT 100'),
    configKeyCount: db.prepare('SELECT COUNT(*) AS n FROM config_refs'),
    configPrefixes: db.prepare("SELECT * FROM config_refs WHERE kind = 'prefix' LIMIT 5000"),
    memberOfType: db.prepare(`SELECT m.name AS name, m.kind AS kind, m.line AS line, m.col AS col, m.arity AS arity,
      m.signature AS signature, f.path AS path FROM members m JOIN files f ON f.id = m.file_id
      JOIN types t ON t.id = m.type_id WHERE t.fqn = ? AND m.name = ? LIMIT 20`),
    memberAtLine: db.prepare(`SELECT m.name AS name, m.line AS line, t.fqn AS fqn FROM members m
      JOIN files f ON f.id = m.file_id JOIN types t ON t.id = m.type_id
      WHERE f.path = ? AND m.line <= ? ORDER BY m.kind = 'method' DESC, m.line DESC LIMIT 1`),
    tableRefsByStatement: db.prepare('SELECT table_name FROM table_refs WHERE namespace = ? AND statement = ? LIMIT 20'),
    mapperStatementByName: db.prepare('SELECT * FROM mapper_statements WHERE namespace = ? AND name = ? LIMIT 10'),
    mapperRoot: db.prepare('SELECT * FROM mappers WHERE namespace = ? LIMIT 3'),
    allTypeNames: db.prepare('SELECT name FROM types'),
    controllerReturns: db.prepare(`SELECT m.type AS type, COUNT(*) AS n FROM members m JOIN types t ON t.id = m.type_id
      WHERE m.kind = 'method' AND (t.name LIKE '%Controller' OR t.name LIKE '%Resource') AND m.type <> ''
      GROUP BY m.type ORDER BY n DESC LIMIT 30`),
    methodNames: db.prepare("SELECT name FROM members WHERE kind = 'method'"),
    controllerMapperCalls: db.prepare(`SELECT fo.fqn AS from_type, fm.value AS member, f.path AS path, c.line AS line
      FROM calls c JOIN call_strings fm ON fm.id = c.from_member_id
      JOIN owners fo ON fo.id = c.from_owner JOIN owners too ON too.id = c.to_owner
      JOIN files f ON f.id = c.file_id
      WHERE fo.fqn LIKE '%Controller' AND too.fqn LIKE '%Mapper' LIMIT 20`),
    exceptionTypes: db.prepare("SELECT name, extends FROM types WHERE name LIKE '%Exception' LIMIT 200"),
    packageCounts: db.prepare('SELECT f.pkg AS pkg, COUNT(*) AS n FROM files f GROUP BY f.pkg'),
    testFileCount: db.prepare("SELECT COUNT(*) AS n FROM files WHERE instr(path, 'src\\test') > 0 OR instr(path, 'src/test') > 0"),
    totalFileCount: db.prepare('SELECT COUNT(*) AS n FROM files'),
    configAll: db.prepare('SELECT key, kind, detail, path, line FROM config_refs LIMIT 8000'),
    duplicateMapperStatements: db.prepare(`SELECT namespace, name, COUNT(*) AS n FROM mapper_statements
      GROUP BY namespace, name HAVING n > 1 ORDER BY n DESC LIMIT 50`),
    unusedServiceMethods: db.prepare(`SELECT t.fqn AS fqn, t.name AS type_name, m.name AS name, m.line AS line, f.path AS path
      FROM members m JOIN types t ON t.id = m.type_id JOIN files f ON f.id = m.file_id
      WHERE m.kind = 'method' AND m.modifiers LIKE '%public%' AND t.kind = 'class'
        AND (t.name LIKE '%ServiceImpl' OR t.name LIKE '%QueryImpl' OR t.name LIKE '%Manager')
        AND m.name GLOB '[a-z]*'
        AND instr(f.path, 'src\\test') = 0 AND instr(f.path, 'src/test') = 0
        AND NOT EXISTS (SELECT 1 FROM owners o JOIN calls c ON c.to_owner = o.id JOIN call_strings n ON n.id = c.name_id WHERE o.fqn = t.fqn AND n.value = m.name)
        AND NOT EXISTS (SELECT 1 FROM members im JOIN types it ON it.id = im.type_id WHERE it.kind = 'interface' AND im.kind = 'method' AND im.name = m.name)
      LIMIT 400`),
    annotationsByName: db.prepare(`SELECT n.name AS name, o.fqn AS owner_type, a.owner_member AS owner_member,
      a.member_kind AS member_kind, a.line AS line, f.path AS path
      FROM annotations a JOIN annotation_names n ON n.id = a.name_id JOIN owners o ON o.id = a.owner_type_id JOIN files f ON f.id = a.file_id
      WHERE n.name LIKE ? ORDER BY o.fqn, a.line LIMIT 200`),
    annotationCounts: db.prepare('SELECT n.name AS name, COUNT(*) AS n FROM annotations a JOIN annotation_names n ON n.id = a.name_id GROUP BY n.name ORDER BY n DESC LIMIT 40'),
    // One pass over the proxy-sensitive annotations; the audit sorts the rows
    // into rules (private target, self-invocation, non-public @Scheduled).
    proxyAnnotations: db.prepare(`SELECT n.name AS annotation, t.fqn AS fqn, m.name AS name, m.line AS line,
      m.modifiers AS modifiers, f.path AS path,
      EXISTS (SELECT 1 FROM owners o JOIN calls c ON c.from_owner = o.id
        JOIN call_strings cn ON cn.id = c.name_id JOIN call_strings cfm ON cfm.id = c.from_member_id
        WHERE o.fqn = t.fqn AND c.to_owner = o.id AND cn.value = m.name AND cfm.value <> m.name) AS self_call
      FROM annotations a JOIN annotation_names n ON n.id = a.name_id JOIN owners o ON o.id = a.owner_type_id
      JOIN files f ON f.id = a.file_id JOIN types t ON t.fqn = o.fqn
      JOIN members m ON m.type_id = t.id AND m.name = a.owner_member AND m.kind = 'method'
      WHERE n.name IN ('Transactional', 'Async', 'Cacheable', 'CachePut', 'CacheEvict', 'Scheduled')
      GROUP BY n.name, t.fqn, m.name LIMIT 2000`),
    membersOfTypeAll: db.prepare(`SELECT m.name AS name, m.kind AS kind, m.line AS line, m.arity AS arity
      FROM members m JOIN types t ON t.id = m.type_id WHERE t.fqn = ? LIMIT 80`),
  }
  // Optional FTS5 index over per-file identifiers: references asks which files
  // can contain the name instead of reading every Java file.
  let termsSearch = null
  let fileById = null
  let termsLike = null
  try {
    termsSearch = db.prepare('SELECT rowid AS file_id FROM terms_fts WHERE terms MATCH ? LIMIT 400')
    fileById = db.prepare('SELECT path FROM files WHERE id = ? LIMIT 1')
    termsLike = db.prepare('SELECT file_id FROM file_terms WHERE terms LIKE ? LIMIT 500')
  } catch { /* FTS5 unavailable: references keep the full scan */ }

  async function loadFile(path) {
    const stat = await fs.stat(path)
    const cached = cache.get(path)
    if (cached && cached.mtime === stat.mtimeMs && cached.size === stat.size) return cached
    const text = await readTextCached(path)
    const parsed = parseJava(text)
    const tokens = lex(text)
    const record = { path, text, parsed, tokens, mtime: stat.mtimeMs, size: stat.size, lines: text.split(/\r\n|\r|\n/) }
    cache.set(path, record)
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value)
    return record
  }

  function typeLocation(row, confidence) {    return {
      path: row.path,
      line: row.line,
      col: row.col,
      endLine: null,
      kind: row.kind,
      name: row.name,
      container: row.container || '',
      signature: row.fqn,
      confidence,
    }
  }

  function memberLocation(row, confidence) {
    return {
      path: row.path,
      line: row.line,
      col: row.col,
      kind: row.kind,
      name: row.name,
      container: row.ownerFqn || '',
      signature: row.signature || row.name,
      confidence,
    }
  }

  function resolveTypeByName(name, file) {
    const simple = stripGenerics(name)
    if (!simple) return null
    if (simple.includes('.')) {
      const direct = nearest(statements.typeByFqn.all(simple), file.path)
      if (direct) return direct
    }
    const parsed = file.parsed
    for (const imported of parsed.imports) {
      if (imported.isStatic) continue
      if (simpleNameOf(imported.target) === simple) {
        const row = nearest(statements.typeByFqn.all(imported.target), file.path)
        if (row) return row
      }
    }
    for (const imported of parsed.imports) {
      if (imported.isStatic || !imported.wild) continue
      const row = nearest(statements.typeByFqn.all(imported.target.replace(/\.$/, '') + '.' + simple), file.path)
      if (row) return row
    }
    if (parsed.package) {
      const samePackage = nearest(statements.typeByFqn.all(parsed.package + '.' + simple), file.path)
      if (samePackage) return samePackage
    }
    const local = parsed.types.find(type => type.name === simple)
    if (local) {
      const row = nearest(statements.typeByFqn.all(local.fqn), file.path)
      if (row) return row
    }
    const rows = statements.typesByName.all(simple)
    const fqns = new Set(rows.map(row => row.fqn))
    if (rows.length === 1) return rows[0]
    if (fqns.size === 1 && rows.length > 0) return nearest(rows, file.path)
    return null
  }

  function findMemberInTypeChain(typeRow, name, arity, seen = new Set(), depth = 0) {
    if (!typeRow || depth > 4) return []
    const key = typeRow.id
    if (seen.has(key)) return []
    seen.add(key)
    const direct = statements.membersOfType.all(typeRow.id, name)
    if (direct.length > 0) {
      if (arity !== undefined && arity !== null && arity >= 0) {
        const byArity = direct.filter(member => member.arity === null || member.arity === arity)
        if (byArity.length > 0) return byArity
      }
      return direct
    }
    const results = []
    for (const parent of [...(typeRow.extends || '').split(','), ...(typeRow.implements || '').split(',')]) {
      const parentName = parent.trim()
      if (!parentName) continue
      const parentRow = nearest(store.db.prepare('SELECT t.*, f.path AS path FROM types t JOIN files f ON f.id = t.file_id WHERE t.name = ? LIMIT 5').all(stripGenerics(parentName)), typeRow.path)
      if (parentRow) results.push(...findMemberInTypeChain(parentRow, name, arity, seen, depth + 1))
    }
    return results
  }


  /** Methods declared by supertypes with the same name/arity (the overridden side). */
  function superMethodsOf(typeRow, name, arity, seen = new Set(), depth = 0) {
    if (!typeRow || depth > 4) return []
    const results = []
    for (const parent of [...(typeRow.extends || '').split(','), ...(typeRow.implements || '').split(',')]) {
      const parentName = parent.trim()
      if (!parentName) continue
      const parentRow = nearest(store.db.prepare('SELECT t.*, f.path AS path FROM types t JOIN files f ON f.id = t.file_id WHERE t.name = ? LIMIT 5').all(stripGenerics(parentName)), typeRow.path)
      if (!parentRow || seen.has(parentRow.id)) continue
      seen.add(parentRow.id)
      const members = statements.membersOfType.all(parentRow.id, name).filter(member => member.kind === 'method')
      const matching = members.filter(member => member.arity === null || arity === undefined || member.arity === arity)
      results.push(...matching)
      results.push(...superMethodsOf(parentRow, name, arity, seen, depth + 1))
    }
    return results
  }
  function enclosing(parsed, line) {
    let type = null
    for (const candidate of parsed.types) {
      if (candidate.line <= line) type = candidate
    }
    let member = null
    for (const candidate of parsed.members) {
      if (candidate.owner === (type ? type.fqn : '') && candidate.line <= line) member = candidate
    }
    return { type, member }
  }

  function localDeclarations(file, name, beforeLine) {
    const results = []
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const patterns = [
      new RegExp(`\\b([A-Za-z_$][\\w$.<>\\[\\]]*)\\s+${escaped}\\b(?=\\s*[=;,)\\s])`, 'g'),
      new RegExp(`\\b([A-Za-z_$][\\w$.<>\\[\\]]*)\\s+${escaped}\\b(?=\\s*:)`, 'g'),
      new RegExp(`\\bvar\\s+${escaped}\\b\\s*=`, 'g'),
    ]
    const skip = new Set(['return', 'throw', 'new', 'else', 'case', 'yield', 'assert', 'if', 'for', 'while', 'switch', 'catch'])
    for (let i = 0; i < beforeLine && i < file.lines.length; i += 1) {
      const lineText = file.lines[i]
      for (const pattern of patterns) {
        pattern.lastIndex = 0
        const match = pattern.exec(lineText)
        if (!match) continue
        const type = match[1] || 'var'
        if (skip.has(type)) continue
        results.push({ type, line: i + 1, col: match.index + match[0].length - name.length + 1 })
        break
      }
    }
    return results
  }

  function stripTypeArgs(text) {
    return String(text || '').replace(/<[^>]*>/g, '').trim()
  }

  function firstTypeArgument(text) {
    const match = /<([^<>]+)>/.exec(String(text || ''))
    if (!match) return ''
    return stripTypeArgs(match[1].split(',')[0])
  }

  async function memberReturnType(typeRow, name, arity, file, depth = 0) {
    if (!typeRow || depth > 4) return null
    const found = findMemberInTypeChain(typeRow, name, arity)
    if (found.length === 0) return null
    const type = stripTypeArgs(found[0].type || found[0].returnType || '')
    return type ? resolveTypeByName(type, file) : null
  }

  /** `new Foo(...)` / `recv.method(...)` used by `var x = <expr>`. */
  async function expressionType(text, file, line, owner, depth = 0) {
    const expr = String(text || '').trim()
    if (!expr || depth > 3) return null
    const created = /^new\s+([A-Za-z_$][\w$]*)/.exec(expr)
    if (created) return resolveTypeByName(created[1], file)
    const call = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/.exec(expr)
    if (call) {
      const receiverRow = await receiverByName(call[1].split('.').pop(), file, line, owner, depth + 1)
      return memberReturnType(receiverRow, call[2], -1, file, depth + 1)
    }
    return null
  }

  async function inferVarDeclaration(file, name, declLine, line, owner, depth) {
    const lineText = file.lines[declLine - 1] || ''
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = new RegExp(`\\bvar\\s+${escaped}\\s*=\\s*(.+?);?\\s*$`).exec(lineText)
    if (!match) return null
    return expressionType(match[1], file, declLine, owner, depth + 1)
  }

  /** Lambda element type from `items.forEach(item -> ...)` where items is a List<Foo>. */
  async function inferLambdaCollection(file, name, line, owner, depth = 0) {
    if (depth > 3) return null
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    for (let i = line - 1; i >= Math.max(0, line - 8); i -= 1) {
      const text = file.lines[i] || ''
      if (!new RegExp(`\\b${escaped}\\s*->`).test(text)) continue
      const stream = /([A-Za-z_$][\w$]*)\s*\.\s*stream\(\s*\)\s*\.\s*(?:forEach|map|filter|flatMap|anyMatch|allMatch|noneMatch)\s*\(/.exec(text)
      const call = stream || /([A-Za-z_$][\w$]*)\s*\.\s*(?:forEach|map|filter|flatMap|anyMatch|allMatch|noneMatch)\s*\(/.exec(text)
      if (!call) continue
      const locals = localDeclarations(file, call[1], i + 1)
      if (locals.length === 0) continue
      const generic = firstTypeArgument(locals[locals.length - 1].type)
      if (generic) {
        const row = resolveTypeByName(generic, file)
        if (row) return row
      }
    }
    return null
  }

  async function receiverByName(name, file, line, owner, depth = 0) {
    if (!name || depth > 4) return null
    if (/^[A-Z]/.test(name)) return resolveTypeByName(name, file)
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // Explicit lambda parameter, e.g. `(Foo item) -> item.bar()`.
    for (let i = line - 1; i >= Math.max(0, line - 12); i -= 1) {
      const lambda = new RegExp(`\\(?\\s*([A-Z][\\w$.<>]*)\\s+${escaped}\\s*\\)?\\s*->`).exec(file.lines[i] || '')
      if (lambda) {
        const row = resolveTypeByName(stripTypeArgs(lambda[1]), file)
        if (row) return row
      }
    }
    const fields = owner && Array.isArray(owner.members) ? owner.members : []
    const memberField = fields.find(member => member.kind === 'field' && member.name === name)
    if (memberField) {
      const row = resolveTypeByName(stripTypeArgs(memberField.type), file)
      if (row) return row
    }
    const locals = localDeclarations(file, name, line)
    if (locals.length > 0) {
      const last = locals[locals.length - 1]
      if (last.type === 'var') return inferVarDeclaration(file, name, last.line, line, owner, depth)
      const row = resolveTypeByName(stripTypeArgs(last.type), file)
      if (row) return row
    }
    return inferLambdaCollection(file, name, line, owner, depth)
  }

  /** Receiver at a token index, following call chains (`repo.find().bar()`). */
  async function receiverTypeAt(index, file, line, owner, depth = 0) {
    const tokens = file.tokens
    const token = tokens[index]
    if (!token || depth > 4) return null
    if (token.v === ')') {
      let level = 0
      let j = index
      for (; j >= 0; j -= 1) {
        if (tokens[j].v === ')') level += 1
        else if (tokens[j].v === '(') {
          level -= 1
          if (level === 0) break
        }
      }
      const methodToken = tokens[j - 1]
      if (methodToken && tokens[j - 2] && tokens[j - 2].v === '.') {
        const receiverRow = await receiverTypeAt(j - 3, file, line, owner, depth + 1)
        return memberReturnType(receiverRow, methodToken.v, countArgs(tokens, j - 1), file, depth + 1)
      }
      return null
    }
    return receiverByName(token.v, file, line, owner, depth)
  }

  async function receiverType(receiverToken, file, line, owner) {
    return receiverByName(receiverToken.v, file, line, owner, 0)
  }


  function reachesExternalBaseMapper(typeRow, depth = 0, seen = new Set()) {
    if (!typeRow || depth > 5 || seen.has(typeRow.id)) return false
    seen.add(typeRow.id)
    for (const parent of [...(typeRow.extends || '').split(','), ...(typeRow.implements || '').split(',')]) {
      const name = stripGenerics(parent)
      if (!name) continue
      if (/(^|[.$])BaseMapper$/.test(name)) return true
      const row = nearest(statements.typesByName.all(name), typeRow.path)
      if (row && reachesExternalBaseMapper(row, depth + 1, seen)) return true
    }
    return false
  }


  async function importFqn(simpleName, path) {
    try {
      const parsed = (await loadFile(path)).parsed
      for (const imported of parsed.imports) {
        if (imported.isStatic) continue
        if (imported.target.split('.').pop() !== simpleName) continue
        return imported.target
      }
    } catch { /* not a readable source file */ }
    return simpleName.includes('.') ? simpleName : null
  }

  /** Walk project supertypes and return the first external parent plus its member. */
  async function externalParent(typeRow, member) {
    let current = typeRow
    const seen = new Set()
    for (let depth = 0; depth < 5 && current; depth += 1) {
      if (seen.has(current.id)) break
      seen.add(current.id)
      let next = null
      for (const parent of [...(current.extends || '').split(','), ...(current.implements || '').split(',')]) {
        const rawParent = String(parent || '').trim()
        if (!rawParent) continue
        const dotted = rawParent.replace(/<[^>]*>/g, '').trim()
        if (dotted.includes('.')) return { fqn: dotted, member }
        const parentName = stripGenerics(rawParent)
        if (!parentName) continue
        const row = nearest(statements.typesByName.all(parentName), current.path)
        if (row) { next = row; continue }
        const fqn = await importFqn(parentName, current.path)
        if (fqn) return { fqn, member }
      }
      current = next
    }
    return null
  }

  async function externalReceiver(name, file) {
    if (!name || name === 'this' || name === 'super') return null
    if (!/^[A-Z]/.test(name)) return null
    const fqn = await importFqn(name, file.path)
    return fqn ? { fqn, member: '' } : null
  }
  /** Lombok getters/setters/isXxx resolve to the backing field of the receiver type. */
  function lombokField(typeRow, name) {
    const match = /^(get|set|is)([A-Z][A-Za-z0-9_]*)$/.exec(name)
    if (!match) return null
    const rest = match[2]
    const candidates = [rest[0].toLowerCase() + rest.slice(1), rest]
    if (match[1] === 'is') candidates.push('is' + rest)
    for (const candidate of candidates) {
      const rows = findMemberInTypeChain(typeRow, candidate, undefined).filter(row => row.kind === 'field')
      if (rows.length > 0) return rows[0]
    }
    return null
  }

  function memberNote(typeRow, name) {
    if (reachesExternalBaseMapper(typeRow)) {
      return '未找到 ' + typeRow.name + '.' + name + '：它继承自 MyBatis-Plus BaseMapper，项目内没有源码。'
    }
    return '未找到 ' + typeRow.name + ' 及其父类型中的 ' + name + '（可能来自外部依赖）。'
  }
  async function definition({ path, line, column, arity }) {
    const file = await loadFile(path)
    const index = tokenIndexAt(file.tokens, line, column)
    if (index < 0) return { confidence: 'none', locations: [], candidates: [] }
    const token = file.tokens[index]
    const name = token.v
    const { type: owner, member: enclosingMember } = enclosing(file.parsed, line)
    const ownerFqn = owner ? owner.fqn : (enclosingMember ? enclosingMember.owner : '')
    const ownerRow = ownerFqn ? statements.typeByFqn.get(ownerFqn) : null

    let receiver = null
    if (index >= 2 && file.tokens[index - 1].v === '.') receiver = file.tokens[index - 2]
    // The lexer emits `::` as two separate `:` symbols.
    const doubleColon = index >= 3 && file.tokens[index - 1].v === ':' && file.tokens[index - 2].v === ':'
    const methodRef = doubleColon || (index >= 2 && file.tokens[index - 1].v === '::')
    const refOwnerIndex = doubleColon ? index - 3 : index - 2
    const isNew = index >= 1 && file.tokens[index - 1].v === 'new'
    const callArity = arity === undefined ? countArgs(file.tokens, index) : arity

    const candidates = []
    const loc = (row, confidence) => candidates.push(memberLocation(row, confidence))

    // 0a. `new Foo(...)`: jump to the constructor, not the type. An implicit
    // default constructor has no member row, so fall through to the type.
    if (isNew && /^[A-Z]/.test(name)) {
      const typeRow = resolveTypeByName(name, file) || nearest(statements.typesByName.all(name), file.path)
      if (typeRow) {
        const ctors = statements.membersOfType.all(typeRow.id, typeRow.name)
          .filter(row => row.kind === 'method' && (!row.type || row.type === ''))
        const byArity = ctors.filter(row => row.arity === null || row.arity === callArity)
        if (byArity.length === 1) return { confidence: 'constructor', locations: [memberLocation(byArity[0], 'constructor')], candidates: [] }
        if (byArity.length > 1) return { confidence: 'constructor', locations: [], candidates: dedupe(byArity.map(row => memberLocation(row, 'constructor'))).slice(0, 20) }
      }
    }

    // 0b. `Foo::bar` / `this::bar`: the token before `::` is the receiver type.
    if (methodRef) {
      const ownerToken = file.tokens[refOwnerIndex]
      const targetTypeRow = (ownerToken.v === 'this' || ownerToken.v === 'super')
        ? ownerRow
        : (/^[A-Z]/.test(ownerToken.v) ? resolveTypeByName(ownerToken.v, file) : await receiverTypeAt(refOwnerIndex, file, line, owner))
      if (targetTypeRow) {
        const found = findMemberInTypeChain(targetTypeRow, name, -1)
        if (found.length === 1) return { confidence: 'method-ref', locations: [memberLocation(found[0], 'method-ref')], candidates: [] }
        if (found.length > 1) return { confidence: 'method-ref', locations: [], candidates: dedupe(found.map(row => memberLocation(row, 'method-ref'))).slice(0, 20) }
      }
    }

    // 0. a capitalized identifier is usually a type: prefer the type over a
    // same-named constructor or field.
    if (!receiver && /^[A-Z]/.test(name)) {
      const typeRow = resolveTypeByName(name, file)
      if (typeRow) return { confidence: 'type', locations: [typeLocation(typeRow, 'type')], candidates: [] }
      for (const row of statements.typesByName.all(name)) candidates.push(typeLocation(row, 'global-type'))
    }

    // 1. receiver.member
    if (receiver) {
      const receiverName = receiver.v
      const targetTypeRow = (receiverName === 'this' || receiverName === 'super') ? ownerRow : await receiverTypeAt(index - 2, file, line, owner)
      if (!targetTypeRow) {
        const external = await externalReceiver(receiverName, file)
        return { confidence: 'external', locations: [], candidates: [], note: '无法解析接收者 ' + receiverName + ' 的类型（外部依赖或未声明的变量）。', external }
      }
      const found = findMemberInTypeChain(targetTypeRow, name, callArity)
      if (found.length === 1) return { confidence: 'member', locations: [memberLocation(found[0], 'member')], candidates: [] }
      for (const row of found) loc(row, 'member')
      if (found.length === 0) {
        const field = lombokField(targetTypeRow, name)
        if (field) return { confidence: 'lombok', locations: [memberLocation(field, 'lombok')], candidates: [] }
        const external = await externalParent(targetTypeRow, name)
        return { confidence: 'external', locations: [], candidates: [], note: memberNote(targetTypeRow, name), external }
      }
    }

    // 2. local variable / parameter named `name` (clicking the variable itself)
    const locals = localDeclarations(file, name, line)
    if (!receiver && locals.length > 0) {
      const last = locals[locals.length - 1]
      return {
        confidence: 'local',
        locations: [{ path, line: last.line, col: last.col, kind: 'local', name, signature: last.type + ' ' + name, container: ownerFqn, confidence: 'local' }],
        candidates: [],
      }
    }

    // 3. members of the enclosing type (fields and methods)
    if (ownerRow) {
      const found = findMemberInTypeChain(ownerRow, name, callArity)
      const declarationClick = found.length === 1 && found[0].line === line && Math.abs(found[0].col - column) < found[0].name.length + 2
      if (declarationClick) {
        const supers = superMethodsOf(ownerRow, name, callArity)
        if (supers.length === 1) return { confidence: 'override', locations: [memberLocation(supers[0], 'override')], candidates: [] }
        if (supers.length > 1) return { confidence: 'override', locations: [], candidates: dedupe(supers.map(row => memberLocation(row, 'override'))).slice(0, 20) }
      }
      if (found.length === 1) return { confidence: 'same-type', locations: [memberLocation(found[0], 'same-type')], candidates: [] }
      for (const row of found) loc(row, 'same-type')
    }

    // 4. explicit imports (types and static members)
    for (const imported of file.parsed.imports) {
      const simple = simpleNameOf(imported.target)
      if (imported.wild || (imported.isStatic ? simple !== name : simple !== name)) continue
      const typeRow = nearest(statements.typeByFqn.all(imported.target), file.path)
      if (typeRow) {
        if (typeRow.name === name) return { confidence: 'import', locations: [typeLocation(typeRow, 'import')], candidates: [] }
        if (imported.isStatic) {
          const members = findMemberInTypeChain(typeRow, name, callArity)
          if (members.length === 1) return { confidence: 'static-import', locations: [memberLocation(members[0], 'static-import')], candidates: [] }
          for (const row of members) loc(row, 'static-import')
        }
      }
    }

    // 5. same package types
    if (file.parsed.package) {
      const samePackage = statements.typesInPackage.all(name, file.parsed.package)
      const sameFqns = new Set(samePackage.map(row => row.fqn))
      if (samePackage.length > 0 && sameFqns.size === 1) {
        return { confidence: 'package', locations: [typeLocation(nearest(samePackage, file.path), 'package')], candidates: [] }
      }
      for (const row of samePackage) candidates.push(typeLocation(row, 'package'))
    }

    // 6. wildcard imports
    for (const imported of file.parsed.imports) {
      if (!imported.wild) continue
      const row = nearest(statements.typeByFqn.all(imported.target + '.' + name), file.path)
      if (row) candidates.push(typeLocation(row, 'wildcard'))
    }

    // 7. global types / members
    const globalTypes = statements.typesByName.all(name)
    const globalFqns = new Set(globalTypes.map(row => row.fqn))
    if (globalTypes.length > 0 && globalFqns.size === 1) {
      return { confidence: 'global-type', locations: [typeLocation(nearest(globalTypes, file.path), 'global-type')], candidates: [] }
    }
    for (const row of globalTypes) candidates.push(typeLocation(row, 'global-type'))
    const globalMembers = statements.membersByName.all(name)
    if (globalTypes.length === 0) {
      const byArity = globalMembers.filter(member => member.arity === null || member.arity === callArity || callArity < 0)
      if (byArity.length === 1) return { confidence: 'global-member', locations: [memberLocation(byArity[0], 'global-member')], candidates: [] }
      for (const row of byArity) candidates.push(memberLocation(row, 'global-member'))
    }

    return { confidence: candidates.length > 0 ? 'candidates' : 'none', locations: [], candidates: dedupe(candidates).slice(0, 25) }
  }

  function dedupe(list) {
    const seen = new Set()
    return list.filter(item => {
      const key = item.path + ':' + item.line + ':' + item.col + ':' + item.name
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }

  function documentOutline(path, text) {
    const textLines = text.split(/\r\n|\r|\n/)
    const ext = String(path).toLowerCase().split('.').pop()
    const items = []
    if (ext === 'md' || ext === 'markdown') {
      let fence = false
      textLines.forEach((raw, index) => {
        if (/^\s*```/.test(raw)) { fence = !fence; return }
        if (fence) return
        const match = /^(#{1,6})\s+(.*)$/.exec(raw)
        if (match) items.push({ name: '  '.repeat(match[1].length - 1) + match[2].trim(), kind: 'h' + match[1].length, line: index + 1, col: 1 })
      })
      return items
    }
    if (ext === 'yml' || ext === 'yaml') {
      textLines.forEach((raw, index) => {
        if (/^\s*#/.test(raw)) return
        const match = /^(\s*)([\w.$-]+)\s*:/.exec(raw)
        if (match) items.push({ name: '  '.repeat(Math.floor(match[1].length / 2)) + match[2], kind: 'key', line: index + 1, col: match[1].length + 1 })
      })
      return items
    }
    if (ext === 'json') {
      textLines.forEach((raw, index) => {
        const match = /^(\s*)"([^"]+)"\s*:/.exec(raw)
        if (match) items.push({ name: '  '.repeat(Math.floor(match[1].length / 2)) + match[2], kind: 'key', line: index + 1, col: match[1].length + 2 })
      })
      return items
    }
    if (ext === 'sql') {
      textLines.forEach((raw, index) => {
        const trimmed = raw.trim()
        if (trimmed === '' || trimmed.startsWith('--') || trimmed.startsWith('/*')) return
        const match = /\bcreate\s+(?:or\s+replace\s+)?(table|view|index|sequence)\s+(?:if\s+not\s+exists\s+)?([\w."`]+)/i.exec(raw)
        if (match) items.push({ name: match[1].toLowerCase() + ' ' + match[2].replace(/["`]/g, ''), kind: 'table', line: index + 1, col: match.index + 1 })
      })
      return items
    }
    return items
  }

  async function fileSymbols(path) {
    try {
      const fileRow = db.prepare('SELECT id FROM files WHERE path = ? LIMIT 1').get(path)
      if (!fileRow) return { types: [] }
      const typeRows = db.prepare('SELECT id, name, fqn, kind, line, col, container FROM types WHERE file_id = ?').all(fileRow.id)
      if (typeRows.length === 0) return { types: [] }
      const placeholders = typeRows.map(() => '?').join(',')
      const memberRows = db.prepare(`SELECT type_id AS typeId, name, kind, line, col, signature FROM members WHERE type_id IN (${placeholders})`).all(...typeRows.map(type => type.id))
      const byType = new Map()
      for (const member of memberRows) {
        const bucket = byType.get(member.typeId) || []
        bucket.push({ name: member.name, kind: member.kind, line: member.line, col: member.col, signature: member.signature })
        byType.set(member.typeId, bucket)
      }
      const typeFqns = typeRows.map(type => type.fqn)
      const typeAnnotations = new Map()
      const memberAnnotations = new Map()
      try {
        const rows = db.prepare(`SELECT o.fqn AS owner_type, a.owner_member, n.name AS name FROM annotations a JOIN annotation_names n ON n.id = a.name_id JOIN owners o ON o.id = a.owner_type_id WHERE o.fqn IN (${typeFqns.map(() => '?').join(',')})`)
          .all(...typeFqns)
        for (const row of rows) {
          if (row.owner_member) {
            const key = row.owner_type + '#' + row.owner_member
            const list = memberAnnotations.get(key) || []
            list.push(row.name)
            memberAnnotations.set(key, list)
          } else {
            const list = typeAnnotations.get(row.owner_type) || []
            list.push(row.name)
            typeAnnotations.set(row.owner_type, list)
          }
        }
      } catch { /* annotations are optional */ }
      return {
        types: typeRows.map(type => ({
          name: type.name,
          fqn: type.fqn,
          kind: type.kind,
          line: type.line,
          col: type.col,
          container: type.container,
          annotations: typeAnnotations.get(type.fqn) || [],
          children: (byType.get(type.id) || []).map(child => ({
            ...child,
            annotations: memberAnnotations.get(type.fqn + '#' + child.name) || [],
          })),
        })),
      }
    } catch { return { types: [] } }
  }

  async function outline({ path }) {
    const cachedOutline = outlineCache.get(path)
    if (cachedOutline && Date.now() - cachedOutline.at < 15000) return cachedOutline.value
    if (/\.(ya?ml|json|md|markdown|sql)$/i.test(path)) {
      const text = await readTextCached(path)
      const items = documentOutline(path, text)
      const types = items.length > 0
        ? [{ name: basename(path), fqn: basename(path), kind: 'doc', line: 1, col: 1, container: '', children: items }]
        : []
      const value = { package: '', types, imports: [] }
      outlineCache.set(path, { at: Date.now(), value })
      return value
    }
    const file = await loadFile(path)
    const types = file.parsed.types.map(type => ({
      name: type.name,
      fqn: type.fqn,
      kind: type.kind,
      line: type.line,
      col: type.col,
      container: type.container,
      annotations: type.annotations || [],
      children: file.parsed.members
        .filter(member => member.owner === type.fqn)
        .map(member => ({
          name: member.name,
          kind: member.kind,
          line: member.line,
          col: member.col,
          signature: member.signature,
          annotations: member.annotations || [],
        })),
    }))
    const value = { package: file.parsed.package, types, imports: file.parsed.imports }
    outlineCache.set(path, { at: Date.now(), value })
    if (outlineCache.size > 80) {
      const oldest = outlineCache.keys().next().value
      if (oldest !== undefined) outlineCache.delete(oldest)
    }
    return value
  }

  async function hover({ path, line, column }) {
    const result = await definition({ path, line, column })
    const location = result.locations[0]
    if (!location) {
      const file = await loadFile(path)
      const index = tokenIndexAt(file.tokens, line, column)
      if (index < 0) return { signature: '', doc: '', kind: 'unknown' }
      const token = file.tokens[index]
      const text = file.lines[line - 1] || ''
      return { signature: text.trim(), doc: '', kind: 'text', name: token.v }
    }
    if (location.kind === 'local') return { signature: location.signature, doc: '', kind: 'local' }
    const memberRow = db.prepare('SELECT * FROM members WHERE file_id = (SELECT id FROM files WHERE path = ?) AND line = ? AND name = ? LIMIT 3')
      .get(location.path, location.line, location.name)
    if (memberRow) {
      let annotations = []
      try {
        annotations = db.prepare('SELECT n.name AS name FROM annotations a JOIN annotation_names n ON n.id = a.name_id JOIN owners o ON o.id = a.owner_type_id WHERE o.fqn = ? AND a.owner_member = ?').all(location.container || '', memberRow.name).map(row => row.name)
      } catch { /* optional */ }
      return {
        signature: memberRow.signature,
        doc: memberRow.doc || '',
        kind: memberRow.kind,
        name: memberRow.name,
        owner: location.container,
        annotations,
      }
    }
    const typeRow = db.prepare('SELECT * FROM types WHERE file_id = (SELECT id FROM files WHERE path = ?) AND line = ? LIMIT 3')
      .get(location.path, location.line)
    if (typeRow) {
      let annotations = []
      try {
        annotations = db.prepare('SELECT n.name AS name FROM annotations a JOIN annotation_names n ON n.id = a.name_id JOIN owners o ON o.id = a.owner_type_id WHERE o.fqn = ? AND a.owner_member IS NULL').all(typeRow.fqn).map(row => row.name)
      } catch { /* optional */ }
      return { signature: typeRow.fqn + ' (' + typeRow.kind + ')', doc: typeRow.doc || '', kind: typeRow.kind, name: typeRow.name, annotations }
    }
    return { signature: location.signature || location.name, doc: '', kind: location.kind, name: location.name }
  }

  async function implementations({ path, line, column }) {
    const file = await loadFile(path)
    const index = tokenIndexAt(file.tokens, line, column)
    if (index < 0) return { locations: [], candidates: [] }
    const name = file.tokens[index].v
    const { type: owner } = enclosing(file.parsed, line)
    const ownerRow = owner ? statements.typeByFqn.get(owner.fqn) : null
    const typeTarget = /^[A-Z]/.test(name) ? resolveTypeByName(name, file) : null
    const member = typeTarget || !ownerRow ? null : (findMemberInTypeChain(ownerRow, name, countArgs(file.tokens, index))[0] || null)
    const targetName = member ? member.name : name
    const targetType = typeTarget || ownerRow

    const locations = []
    if (targetType && member) {
      // concrete method: first show the declarations it overrides
      const supers = superMethodsOf(targetType, targetName, member.arity)
      for (const row of supers) locations.push(memberLocation(row, 'overridden'))
      if (locations.length === 0) {
        const subtypes = statements.subtypes.all('%' + simpleNameOf(targetType.fqn) + '%', '%' + simpleNameOf(targetType.fqn) + '%')
        for (const subtype of subtypes) {
          const rows = findMemberInTypeChain(subtype, targetName, undefined)
          for (const row of rows) locations.push(memberLocation(row, 'override'))
        }
      }
    } else if (targetType) {
      // type target: its implementors / subclasses
      const subtypes = statements.subtypes.all('%' + simpleNameOf(targetType.fqn) + '%', '%' + simpleNameOf(targetType.fqn) + '%')
      for (const subtype of subtypes) locations.push(typeLocation(subtype, 'implementation'))
      // A class with no known subtypes answers with the types it extends/implements.
      if (locations.length === 0) {
        for (const parent of [...(targetType.extends || '').split(','), ...(targetType.implements || '').split(',')]) {
          if (!parent.trim()) continue
          const parentRow = nearest(statements.typesByName.all(stripGenerics(parent)), targetType.path)
          if (parentRow) locations.push(typeLocation(parentRow, 'supertype'))
        }
      }
    } else {
      const subtypes = statements.subtypes.all('%' + name + '%', '%' + name + '%')
      for (const subtype of subtypes) locations.push(typeLocation(subtype, 'implementation'))
    }
    return { locations: dedupe(locations).slice(0, 50), candidates: [] }
  }


  /** Resolve the symbol under the cursor, then walk to its implementations or super declarations. */
  async function implementationsAt({ path, line, column }) {
    const def = await definition({ path, line, column })
    if (def.confidence === 'override' || !def.locations || def.locations.length !== 1) return { locations: [], prefer: false }
    const target = def.locations[0]
    let file
    try { file = await loadFile(target.path) } catch { return { locations: [], prefer: false } }
    let type = null
    for (const candidate of file.parsed.types) if (candidate.line <= target.line) type = candidate
    if (!type) return { locations: [], prefer: false }
    const typeRow = nearest(statements.typeByFqn.all(type.fqn), target.path)
    if (!typeRow) return { locations: [], prefer: false }
    let member = null
    for (const candidate of file.parsed.members) if (candidate.owner === type.fqn && candidate.name === target.name && candidate.line <= target.line) member = candidate
    if (member) {
      const supers = superMethodsOf(typeRow, member.name, member.arity)
      if (supers.length > 0) return { locations: dedupe(supers.map(row => memberLocation(row, 'overridden'))).slice(0, 50), prefer: false, direction: 'super' }
      const prefer = type.kind === 'interface' || String(member.modifiers || '').includes('abstract')
      if (!prefer) return { locations: [], prefer: false }
      const subtypes = statements.subtypes.all('%' + simpleNameOf(typeRow.fqn) + '%', '%' + simpleNameOf(typeRow.fqn) + '%')
      const locations = []
      for (const subtype of subtypes) {
        for (const row of findMemberInTypeChain(subtype, member.name, undefined)) locations.push(memberLocation(row, 'implementation'))
      }
      return { locations: dedupe(locations).slice(0, 50), prefer: true, direction: 'impl' }
    }
    const subtypes = statements.subtypes.all('%' + simpleNameOf(typeRow.fqn) + '%', '%' + simpleNameOf(typeRow.fqn) + '%')
    return { locations: dedupe(subtypes.map(row => typeLocation(row, 'implementation'))).slice(0, 50), prefer: false, direction: 'impl' }
  }

  /** MyBatis mapper navigation: interface method <-> XML statement id. */
  async function mapperAt({ path, line, column }) {
    if (/\.xml$/i.test(path)) {
      const text = decode(await fs.readFile(path))
      const parsed = parseMapperXml(text)
      const clickLine = text.split(/\r\n|\r|\n/)[line - 1] || ""
      if (parsed.namespace && parsed.namespacePosition && parsed.namespacePosition.line === line
          && column >= parsed.namespacePosition.col && column < parsed.namespacePosition.col + parsed.namespace.length) {
        const typeRow = nearest(statements.typeByFqn.all(parsed.namespace), path)
        if (typeRow) return { locations: [typeLocation(typeRow, 'mapper')], kind: 'mapper' }
      }
      let hit = null
      for (const statement of parsed.statements) {
        if (statement.line === line && column >= statement.col && column < statement.col + statement.id.length) { hit = statement; break }
      }
      if (!hit) hit = parsed.statements.find(statement => statement.line === line) || null
      if (!hit || !parsed.namespace) return { locations: [] }
      const typeRow = nearest(statements.typeByFqn.all(parsed.namespace), path)
      if (!typeRow) return { locations: [] }
      const members = statements.membersOfType.all(typeRow.id, hit.id)
      if (members.length > 0) return { locations: dedupe(members.map(row => memberLocation(row, 'mapper'))).slice(0, 10), kind: 'mapper' }
      return { locations: [typeLocation(typeRow, 'mapper')], kind: 'mapper' }
    }
    const def = await definition({ path, line, column })
    const target = def.locations && def.locations[0]
    if (!target) {
      const file = await loadFile(path)
      const index = tokenIndexAt(file.tokens, line, column)
      if (index < 0) return { locations: [] }
      const name = file.tokens[index].v
      const { type: owner } = enclosing(file.parsed, line)
      let ownerRow = owner ? nearest(statements.typeByFqn.all(owner.fqn), path) : null
      if (index >= 2 && file.tokens[index - 1].v === '.') {
        const receiverRow = await receiverTypeAt(index - 2, file, line, owner)
        if (receiverRow) ownerRow = receiverRow
      }
      if (!ownerRow) return { locations: [] }
      const rows = store.statements.mapperStatements.all(ownerRow.fqn, name)
      if (rows.length === 0) return { locations: [] }
      return { locations: dedupe(rows.map(row => ({ path: row.path, line: row.line, col: row.col, name: row.name, kind: 'mapper-xml', signature: row.kind + ' ' + row.name, container: ownerRow.fqn, confidence: 'mapper' }))).slice(0, 10), kind: 'mapper' }
    }
    let namespace = target.container || ""
    if (!namespace && (target.kind === 'class' || target.kind === 'interface' || target.kind === 'enum')) {
      const row = store.db.prepare('SELECT t.*, f.path AS path FROM types t JOIN files f ON f.id = t.file_id WHERE f.path = ? AND t.line = ? LIMIT 3').get(target.path, target.line)
      if (row) namespace = row.fqn
    }
    if (!namespace) return { locations: [] }
    const xmlStatements = store.statements.mapperStatements.all(namespace, target.name)
    if (xmlStatements.length > 0) {
      return { locations: dedupe(xmlStatements.map(row => ({ path: row.path, line: row.line, col: row.col, name: row.name, kind: 'mapper-xml', signature: row.kind + ' ' + row.name, container: namespace, confidence: 'mapper' }))).slice(0, 10), kind: 'mapper' }
    }
    if (target.kind !== 'method') {
      const roots = store.statements.mapperRoot.all(namespace)
      if (roots.length > 0) return { locations: roots.map(row => ({ path: row.path, line: row.line, col: row.col, name: namespace, kind: 'mapper-xml', signature: namespace, container: '', confidence: 'mapper' })), kind: 'mapper' }
    }
    return { locations: [] }
  }
  /**
   * Plain-text search across indexed Java and mapper XML files.
   *
   * A 16-line chunk index (content_fts) narrows the scan to the chunks that can
   * contain the query; regex, whole-word, case and glob filters are applied to
   * the candidate lines. When the chunk index is incomplete (old index, FTS5
   * missing) or the query has no indexable token (e.g. punctuation only), the
   * old full scan runs as a correctness fallback.
   */
  const SEARCH_WORD = /[A-Za-z0-9_$]/
  const CONTENT_CHUNK_LINES = 48

  let contentChunkSearch = null
  let contentIndexStatus = null
  let contentExtraPaths = null
  try {
    contentChunkSearch = db.prepare(`SELECT f.path AS path, c.start_line AS start_line
      FROM content_chunks c JOIN content_files f ON f.id = c.file_id
      WHERE c.id IN (SELECT rowid FROM content_fts WHERE content_fts MATCH ?) ORDER BY f.path, c.start_line LIMIT ?`)
    contentIndexStatus = db.prepare(`SELECT
      ((SELECT COUNT(*) FROM files) + (SELECT COUNT(*) FROM xml_files)) AS expected,
      (SELECT COUNT(*) FROM content_files WHERE kind IN ('java', 'xml')) AS actual`)
    contentExtraPaths = db.prepare("SELECT path FROM content_files WHERE kind NOT IN ('java', 'xml')")
  } catch { /* FTS5 unavailable: keep the full scan */ }

  function globRegExp(glob) {
    const text = String(glob || '').trim()
    if (!text) return null
    const source = text.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
    try { return new RegExp('(?:^|[/\\\\])' + source + '$', 'i') } catch { return null }
  }

  /** Tokens a prefix query can use: identifiers and CJK runs. */
  function contentFragments(needle) {
    const parts = String(needle).match(/[A-Za-z0-9_$]{2,}|[\u3400-\u9fff]{2,}/g) || []
    return [...new Set(parts)].slice(0, 6)
  }

  function contentFtsExpr(needle) {
    const parts = contentFragments(needle)
    if (parts.length === 0) return []
    const exprs = []
    const whole = parts.map(part => '"' + part.replace(/"/g, '""') + '"*').join(' AND ')
    exprs.push(whole)
    // A query that is itself a partial camel run (`DeptPayment`) is answered by
    // the camel segments indexed for long identifiers.
    const camel = [...new Set(parts.flatMap(part => String(part).split(/(?=[A-Z][a-z])|[_$]+/)).filter(part => part.length >= 3))].slice(0, 8)
    const camelExpr = camel.map(part => '"' + part.replace(/"/g, '""') + '"*').join(' AND ')
    if (camelExpr && camelExpr !== whole) exprs.push(camelExpr)
    return exprs
  }

  function literalHits(line, needle, caseSensitive, wholeWord) {
    const hay = caseSensitive ? line : line.toLowerCase()
    const hits = []
    let from = 0
    while (hits.length < 50) {
      const at = hay.indexOf(needle, from)
      if (at < 0) break
      if (!wholeWord
        || (!SEARCH_WORD.test(line[at - 1] || '') && !SEARCH_WORD.test(line[at + needle.length] || ''))) {
        hits.push({ col: at + 1 })
      }
      from = at + Math.max(1, needle.length)
    }
    return hits
  }

  function regexHits(re, line) {
    re.lastIndex = 0
    const hits = []
    let match
    while ((match = re.exec(line)) !== null && hits.length < 50) {
      if (match[0] === '') { re.lastIndex += 1; continue }
      hits.push({ col: match.index + 1 })
    }
    return hits
  }

  function contentMatcher({ query, caseSensitive, wholeWord, regex }) {
    const raw = String(query || '')
    if (regex) {
      try {
        const source = wholeWord ? '\\b(?:' + raw + ')\\b' : raw
        const re = new RegExp(source, caseSensitive ? 'g' : 'gi')
        return line => regexHits(re, line)
      } catch {
        return null
      }
    }
    const needle = caseSensitive ? raw : raw.toLowerCase()
    if (!needle) return null
    return line => literalHits(line, needle, caseSensitive, wholeWord)
  }

  async function searchContent({ query, caseSensitive = false, wholeWord = false, regex = false, glob = '', scope = '', offset = 0, limit = 300 } = {}) {
    const raw = String(query || '')
    if (raw.trim().length < 2) return { groups: [], truncated: false, scanned: 0, indexed: false }
    const matcher = contentMatcher({ query: raw, caseSensitive, wholeWord, regex })
    if (!matcher) return { groups: [], truncated: false, scanned: 0, indexed: false, invalid: true }
    const skip = Math.max(0, Number(offset) || 0)
    const cap = Math.max(1, Math.min(2000, skip + (Number(limit) || 300)))
    const pathFilter = globRegExp(glob)
    const scopeText = String(scope || '').trim().toLowerCase().replace(/\\/g, '/')
    const inScope = path => !scopeText || String(path).toLowerCase().replace(/\\/g, '/').includes(scopeText)
    const allow = path => inScope(path) && (!pathFilter || pathFilter.test(path))
    const groups = new Map()
    const seen = new Set()
    const texts = new Map()
    let total = 0
    let scanned = 0
    let truncated = false
    let indexed = false

    const textOf = async path => {
      if (texts.has(path)) return texts.get(path)
      const text = await readTextCached(path)
      texts.set(path, text)
      return text
    }

    const collect = async (path, lines, from, to) => {
      for (let i = from; i < to && total < cap; i += 1) {
        for (const hit of matcher(lines[i])) {
          const key = path + ':' + (i + 1) + ':' + hit.col
          if (seen.has(key)) continue
          seen.add(key)
          let group = groups.get(path)
          if (!group) { group = { path, name: basename(path), matches: [] }; groups.set(path, group) }
          group.matches.push({ line: i + 1, col: hit.col, preview: lines[i].trim().slice(0, 200) })
          total += 1
          if (total >= cap) { truncated = true; return }
        }
      }
    }

    // Fast path: candidate chunks from the content index.
    if (!regex && contentChunkSearch && contentIndexStatus) {
      try {
        const status = contentIndexStatus.get()
        const complete = status && status.expected > 0 && status.actual >= status.expected
        const exprs = contentFtsExpr(raw)
        if (complete && exprs.length > 0) {
          indexed = true
          const chunkLimit = Math.min(20000, Math.max(1200, cap * 8))
          // Union the candidate chunks of every expression: the camel-segment
          // form can match chunks the whole-token prefix misses and vice versa.
          const candidates = new Map()
          for (const expr of exprs) {
            let rows = []
            try { rows = contentChunkSearch.all(expr, chunkLimit) } catch { rows = [] }
            for (const row of rows) candidates.set(row.path + '#' + row.start_line, row)
            if (candidates.size >= chunkLimit) break
          }
          const rows = [...candidates.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.start_line - b.start_line))
          if (rows.length === 0) {
            // An FTS miss only proves no *token* starts with the query; a middle
            // substring could still match, so fall back instead of returning [].
            indexed = false
          } else {
            for (const row of rows) {
              if (!allow(row.path)) continue
              let text
              try { text = await textOf(row.path) } catch { continue }
              if (text.includes('\u0000')) continue
              scanned += 1
              const lines = text.split(/\r\n|\r|\n/)
              const from = Math.max(0, row.start_line - 1)
              // One extra line covers a match that straddles the chunk boundary.
              const to = Math.min(lines.length, from + CONTENT_CHUNK_LINES + 1)
              await collect(row.path, lines, from, to)
              if (truncated) break
            }
          }
        }
      } catch { indexed = false }
    }

    // Middle substrings (`ectById`): the identifier trigram index names the
    // files that can contain the fragment, so only those are scanned instead of
    // the whole tree.
    if (!indexed && !regex && termsLike && fileById) {
      const fragments = contentFragments(raw).filter(part => part.length >= 3).slice(0, 4)
      if (fragments.length > 0) {
        const fileIds = new Set()
        for (const part of fragments) {
          try {
            for (const row of termsLike.all('%' + part.replace(/[%_]/g, '') + '%')) fileIds.add(row.file_id)
          } catch { /* LIKE unavailable for this query */ }
        }
        if (fileIds.size > 0) {
          indexed = true
          for (const id of fileIds) {
            if (total >= cap) break
            const row = fileById.all(id)[0]
            if (!row || !allow(row.path)) continue
            let text
            try { text = await textOf(row.path) } catch { continue }
            if (text.includes('\u0000')) continue
            scanned += 1
            const lines = text.split(/\r\n|\r|\n/)
            await collect(row.path, lines, 0, lines.length)
          }
        }
      }
    }

    // Fallback: full scan (also covers regex queries, which FTS cannot answer).
    if (!indexed) {
      const files = statements.filePaths.all()
      const seenPaths = new Set()
      for (const row of files) {
        if (total >= cap) break
        seenPaths.add(row.path)
        if (!allow(row.path)) continue
        let text
        try { text = await textOf(row.path) } catch { continue }
        if (text.includes('\u0000')) continue
        scanned += 1
        const lines = text.split(/\r\n|\r|\n/)
        await collect(row.path, lines, 0, lines.length)
      }
      if (total < cap) {
        for (const row of store.statements.allXmlFiles.all()) {
          if (total >= cap) break
          if (seenPaths.has(row.path)) continue
          if (!allow(row.path)) continue
          let text
          try { text = await textOf(row.path) } catch { continue }
          if (text.includes('\u0000')) continue
          scanned += 1
          const lines = text.split(/\r\n|\r|\n/)
          await collect(row.path, lines, 0, lines.length)
        }
      }
      // Config and Markdown are indexed too, but only the full scan needs their
      // paths explicitly (the chunk index covers them on the fast path).
      if (total < cap && contentExtraPaths) {
        for (const row of contentExtraPaths.all()) {
          if (total >= cap) break
          if (seenPaths.has(row.path)) continue
          if (!allow(row.path)) continue
          let text
          try { text = await textOf(row.path) } catch { continue }
          if (text.includes('\u0000')) continue
          scanned += 1
          const lines = text.split(/\r\n|\r|\n/)
          await collect(row.path, lines, 0, lines.length)
        }
      }
    }

    const ordered = [...groups.values()].sort((a, b) => {
      const term = raw.toLowerCase()
      const score = group => (String(group.path || '').toLowerCase().includes(term) || String(group.name || '').toLowerCase().includes(term) ? 1 : 0)
      return score(b) - score(a)
        || b.matches.length - a.matches.length
        || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    })
    let remainingSkip = skip
    let emitted = 0
    const sliced = []
    for (const group of ordered) {
      if (emitted >= cap - skip) break
      let matches = group.matches
      if (remainingSkip > 0) {
        if (matches.length <= remainingSkip) { remainingSkip -= matches.length; continue }
        matches = matches.slice(remainingSkip)
        remainingSkip = 0
      }
      matches = matches.slice(0, cap - skip - emitted)
      if (matches.length > 0) {
        sliced.push({ ...group, matches })
        emitted += matches.length
      }
    }
    return { groups: sliced, truncated, scanned, indexed, next: truncated || total >= cap ? skip + emitted : undefined }
  }

  function lineAt(text, index) {
    let line = 1
    for (let i = 0; i < index && i < text.length; i += 1) if (text[i] === '\n') line += 1
    return line
  }

  function firstPath(args) {
    const match = /["']([^"']*)["']/.exec(args)
    return match ? match[1] : ''
  }

  function splitTopLevel(value) {
    const parts = []
    let current = ''
    let depth = 0
    let quote = ''
    for (let i = 0; i < value.length; i += 1) {
      const ch = value[i]
      if (quote) {
        current += ch
        if (ch === '\\') { current += value[i + 1] || ''; i += 1 }
        else if (ch === quote) quote = ''
        continue
      }
      if (ch === '"' || ch === "'") { quote = ch; current += ch; continue }
      if (ch === '{' || ch === '(') depth += 1
      if (ch === '}' || ch === ')') depth -= 1
      if (ch === ',' && depth === 0) { parts.push(current.trim()); current = ''; continue }
      current += ch
    }
    if (current.trim()) parts.push(current.trim())
    return parts
  }

  function balancedArgs(source, openIndex) {
    let depth = 0
    let quote = ''
    for (let i = openIndex; i < source.length; i += 1) {
      const ch = source[i]
      if (quote) {
        if (ch === '\\') i += 1
        else if (ch === quote) quote = ''
        continue
      }
      if (ch === '"' || ch === "'") { quote = ch; continue }
      if (ch === '(') depth += 1
      else if (ch === ')') {
        depth -= 1
        if (depth === 0) return { args: source.slice(openIndex + 1, i), end: i + 1 }
      }
    }
    return null
  }

  function annotationEnd(source, from) {
    let index = from
    while (index < source.length) {
      const at = source.indexOf('@', index)
      if (at < 0) return index
      const between = source.slice(index, at)
      if (/[^\s]/.test(between)) return index
      const name = /^@[\w.]+/.exec(source.slice(at))
      if (!name) return index
      let after = at + name[0].length
      const paren = source.slice(after).match(/^\s*\(/)
      if (paren) {
        const open = after + paren[0].length - 1
        const found = balancedArgs(source, open)
        if (!found) return index
        after = found.end
      }
      index = after
    }
    return index
  }

  function pathValues(expression, constants, depth = 0) {
    if (depth > 4) return []
    let value = String(expression || '').trim()
    if (!value) return []
    value = value.replace(/^(?:value|path)\s*=\s*/i, '').trim()
    if (value.startsWith('{') && value.endsWith('}')) {
      return splitTopLevel(value.slice(1, -1)).flatMap(part => pathValues(part, constants, depth + 1))
    }
    if (value.startsWith('[') && value.endsWith(']')) {
      return splitTopLevel(value.slice(1, -1)).flatMap(part => pathValues(part, constants, depth + 1))
    }
    const literal = /^"((?:[^"\\]|\\.)*)"$/.exec(value)
    if (literal) return [literal[1].replace(/\\(.)/g, '$1')]
    const sum = splitTopLevel(value)
    if (sum.length > 1 && !/[{}]/.test(value)) {
      const parts = sum.map(part => pathValues(part, constants, depth + 1))
      if (parts.every(part => part.length === 1)) return [parts.map(part => part[0]).join('')]
    }
    const name = /^([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*))?$/.exec(value)
    if (name) {
      const direct = constants.get(name[1])
      if (direct !== undefined) return [direct]
      const qualified = name[2] ? constants.get(name[1] + '.' + name[2]) : undefined
      if (qualified !== undefined) return [qualified]
    }
    return []
  }

  function parseMappings(filePath, text, kind = 'server') {
    const constants = new Map()
    const field = /(?:static\s+final|final\s+static|static)\s+String\s+(\w+)\s*=\s*"((?:[^"\\]|\\.)*)"/g
    const plain = /(?:^|\n)\s*(?:private|public|protected|static|final|\s)+String\s+(\w+)\s*=\s*"((?:[^"\\]|\\.)*)"/g
    for (const pattern of [field, plain]) {
      let hit
      while ((hit = pattern.exec(text)) !== null) if (!constants.has(hit[1])) constants.set(hit[1], hit[2].replace(/\\(.)/g, '$1'))
    }

    const results = []
    const classMatch = /(?:^|\n)\s*(?:public\s+)?(?:final\s+)?(?:abstract\s+)?(?:class|interface)\s+(\w+)/.exec(text)
    const owner = classMatch ? classMatch[1] : basename(filePath).replace(/\.java$/i, '')
    const classPattern = kind === 'feign' ? /@FeignClient\s*\(/g : /@RequestMapping\s*\(/g
    let prefixes = ['']
    if (classMatch) {
      const before = text.slice(Math.max(0, classMatch.index - 1200), classMatch.index)
      const matches = [...before.matchAll(classPattern)]
      if (matches.length > 0) {
        const last = matches[matches.length - 1]
        const open = last.index + last[0].length - 1
        const found = balancedArgs(before, open)
        if (found) {
          const attrs = splitTopLevel(found.args)
          // @FeignClient(name/value) is the service id, only `path` prefixes URLs.
          const relevant = kind === 'feign' ? attrs.filter(attr => /^\s*path\s*=/i.test(attr)) : attrs
          const values = []
          for (const attr of relevant) values.push(...pathValues(attr, constants))
          if (values.length > 0) prefixes = values
        }
      }
    }

    const annotation = /@(Get|Post|Put|Delete|Patch|Request)Mapping\b/g
    let match
    while ((match = annotation.exec(text)) !== null) {
      const rest = text.slice(annotation.lastIndex)
      const paren = /^\s*\(/.exec(rest)
      let args = ''
      let after = annotation.lastIndex
      if (paren) {
        const found = balancedArgs(text, annotation.lastIndex + paren[0].length - 1)
        if (!found) continue
        args = found.args
        after = found.end
      }
      const signatureStart = annotationEnd(text, after)
      const afterText = text.slice(signatureStart, signatureStart + 500)
      const classDecl = /\b(?:class|interface)\s+\w+/.exec(afterText)
      const methodMatch = /(?:public|protected|private|static|final|synchronized|abstract|native|default|\s)+[\w<>\[\],.?]+\s+(\w+)\s*\(/.exec(afterText)
      if (!methodMatch) continue
      if (classDecl && classDecl.index < methodMatch.index) continue

      let httpMethods = []
      if (match[1] === 'Request') {
        httpMethods = [...args.matchAll(/RequestMethod\.(\w+)/g)].map(item => item[1])
        if (httpMethods.length === 0) httpMethods = ['ANY']
      } else {
        httpMethods = [match[1].toUpperCase()]
      }

      const pathAttrs = splitTopLevel(args).filter(attr => !/^(?:method|consumes|produces|headers|params|name)\s*=/i.test(attr))
      const paths = []
      for (const attr of pathAttrs) paths.push(...pathValues(attr, constants))
      const effective = paths.length > 0 ? paths : ['']
      const openRel = methodMatch[0].indexOf('(')
      const openAbs = signatureStart + methodMatch.index + openRel
      const signature = balancedArgs(text, openAbs)
      const params = []
      let bodyType = null
      if (signature) {
        for (const part of splitTopLevel(signature.args)) {
          const inKind = /@RequestBody/.test(part) ? 'body'
            : /@PathVariable/.test(part) ? 'path'
              : /@RequestHeader/.test(part) ? 'header'
                : /@RequestParam/.test(part) ? 'query'
                  : null
          if (!inKind) continue
          const cleaned = part.replace(/@\w+(?:\([^)]*\))?/g, ' ').replace(/[;,]$/, '').trim()
          const words = cleaned.split(/\s+/).filter(Boolean)
          if (words.length === 0) continue
          const name = words[words.length - 1].replace(/\[\]$/, '')
          const type = words.length > 1 ? words.slice(0, -1).join(' ') : 'Object'
          params.push({ name, type, in: inKind, required: !/required\s*=\s*false/.test(part) })
          if (inKind === 'body' && !bodyType) bodyType = type
        }
      }
      const consumes = firstPath((/consumes\s*=\s*([^,)]*)/.exec(args) || [])[1] || '')
      const produces = firstPath((/produces\s*=\s*([^,)]*)/.exec(args) || [])[1] || '')
      const line = lineAt(text, match.index)
      for (const prefix of prefixes) {
        for (const sub of effective) {
          for (const httpMethod of httpMethods) {
            results.push({
              [kind === 'feign' ? 'client' : 'controller']: owner,
              name: methodMatch[1],
              method: httpMethod,
              path: (prefix + sub).replace(/\/{2,}/g, '/') || '/',
              file: filePath,
              line,
              col: 1,
              params,
              bodyType,
              consumes: consumes || null,
              produces: produces || null,
            })
          }
        }
      }
    }
    return results
  }

  let springCache = { at: 0, endpoints: [], feign: [] }

  /**
   * One pass over the source files collects both sides of the HTTP contract:
   * Spring MVC endpoints (server) and @FeignClient interfaces (client). Cached
   * for 30 s; both lists share the same text cache as the rest of the queries.
   */
  async function springMappings({ refresh = false } = {}) {
    if (!refresh && springCache.at > 0 && Date.now() - springCache.at < 30_000) {
      return { ...springCache, cached: true }
    }
    const endpoints = []
    const feign = []
    for (const row of statements.filePaths.all()) {
      let text
      try { text = await readTextCached(row.path) } catch { continue }
      const server = text.includes('@RestController') || text.includes('@Controller')
      const client = text.includes('@FeignClient')
      if (!server && !client) continue
      if (server) endpoints.push(...parseMappings(row.path, text, 'server'))
      if (client) feign.push(...parseMappings(row.path, text, 'feign'))
      if (endpoints.length >= 1200) break
    }
    endpoints.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))
    feign.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))
    springCache = { at: Date.now(), endpoints, feign }
    return { endpoints, feign, cached: false }
  }

  /** Spring MVC endpoints under the configured root (heuristic annotation scan). */
  async function endpoints({ refresh = false } = {}) {
    const { endpoints: items, cached } = await springMappings({ refresh })
    return { items, cached }
  }

  function normalizeHttpPath(value) {
    let path = String(value || '').trim()
    if (!path) return '/'
    path = path.replace(/^https?:\/\/[^/]+/i, '')
    path = path.replace(/\{[^}]*\}/g, '{}').replace(/\/+$/, '')
    return path || '/'
  }

  /**
   * Endpoint impact: who serves a URL and which Feign clients call it, plus the
   * Java methods that call those clients. This is the cross-module question
   * ("who calls this API") that neither grep nor the call graph answers alone.
   */
  async function endpointImpact({ path, method }) {
    const wanted = normalizeHttpPath(path)
    const verb = String(method || '').toUpperCase()
    const matches = item => normalizeHttpPath(item.path) === wanted && (!verb || !item.method || item.method === 'ANY' || String(item.method).toUpperCase() === verb)
    const { endpoints: servers, feign } = await springMappings()
    const server = servers.filter(matches)
    const clients = []
    for (const item of feign.filter(matches)) {
      let fqn = ''
      let callers = []
      try {
        const symbols = await fileSymbols(item.file)
        const type = (symbols.types || []).find(entry => entry.name === item.client) || (symbols.types || [])[0]
        if (type) {
          fqn = type.fqn
          const rows = statements.callsTo.all(ownerIdOf(fqn), item.name)
          const seen = new Set()
          for (const row of rows) {
            const key = row.from_type + '#' + row.from_member
            if (seen.has(key)) continue
            seen.add(key)
            const declaration = statements.memberOfType.all(row.from_type, row.from_member)[0]
            callers.push({
              type: row.from_type, member: row.from_member,
              path: declaration ? declaration.path : row.path,
              line: declaration ? declaration.line : row.line,
            })
          }
        }
      } catch { /* keep the client without callers */ }
      clients.push({ ...item, fqn, callers })
    }
    return {
      path: wanted,
      method: verb || 'ANY',
      servers: server,
      clients,
      serverCount: server.length,
      clientCount: clients.length,
      callerCount: clients.reduce((sum, item) => sum + item.callers.length, 0),
    }
  }

  /** Search Everywhere: files, types, members and mapper statements in one list. */
  async function everywhere({ query, limit = 60 }) {
    const term = String(query || '').trim()
    if (term === '') return { items: [] }
    const split = /^(.*?)(?::::|#|\.)([A-Za-z_$][\w$]*)$/.exec(term)
    const container = split && !term.includes('/') ? split[1].split(/[.:#]/).filter(Boolean).pop() || '' : ''
    const nameTerm = split && !term.includes('/') ? split[2] : term
    const like = '%' + nameTerm + '%'
    const fullLike = '%' + term + '%'
    const containerLike = '%' + container + '%'
    const lower = nameTerm.toLowerCase()
    const rank = name => (String(name).toLowerCase().startsWith(lower) ? 0 : 1)
    const items = []
    for (const row of statements.quickOpen.all(fullLike).slice(0, 20)) {
      items.push({ kind: 'file', name: basename(row.rel), detail: row.rel, path: row.path, line: 1, col: 1 })
    }
    for (const row of statements.typesSearch.all(like, container, containerLike, containerLike).slice(0, 15)) {
      items.push({ kind: 'type', typeKind: row.kind, name: row.name, detail: row.fqn, path: row.path, line: row.line, col: row.col || 1 })
    }
    for (const row of statements.membersSearch.all(like, container, containerLike, containerLike).slice(0, 15)) {
      items.push({ kind: row.kind === 'method' ? 'method' : 'field', name: row.name, detail: (row.fqn || '') + (row.signature ? ' · ' + row.signature : ''), path: row.path, line: row.line, col: row.col || 1 })
    }
    for (const row of statements.mapperSearch.all(like).slice(0, 15)) {
      items.push({ kind: 'mapper', name: row.name, detail: row.kind + ' · ' + row.namespace, path: row.path, line: row.line, col: row.col || 1 })
    }
    items.sort((a, b) => rank(a.name) - rank(b.name) || a.name.length - b.name.length)
    return { items: items.slice(0, Math.max(1, Math.min(200, Number(limit) || 60))) }
  }
  function capitalize(name) {
    return name ? name[0].toUpperCase() + name.slice(1) : name
  }

  function simpleTypeName(value) {
    const match = /([A-Za-z_$][\w$]*)/.exec(String(value || ''))
    return match ? match[1] : ''
  }

  function typeNode(row) {
    return { name: row.name, fqn: row.fqn, kind: row.kind, path: row.path, line: row.line, external: false }
  }

  async function typeHierarchy({ path, line, column, fqn }) {
    let row = fqn ? statements.typeByFqn.get(fqn) : null
    if (!row) {
      const file = await loadFile(path)
      const index = tokenIndexAt(file.tokens, line, column)
      const name = index >= 0 ? file.tokens[index].v : basename(path).replace(/\.java$/i, '')
      const rows = statements.typesByName.all(name)
      row = rows.find(item => item.path === path) || rows[0]
    }
    if (!row) return { root: null, parents: [], children: [] }

    const supers = []
    for (const raw of [row.extends, ...String(row.implements || '').split(',')]) {
      const name = simpleTypeName(raw)
      if (name && !supers.includes(name)) supers.push(name)
    }
    const parents = []
    for (const name of supers) {
      const candidate = statements.typesByName.all(name)[0]
      parents.push(candidate ? typeNode(candidate) : { name, fqn: name, kind: 'type', path: '', line: 1, external: true })
    }

    const children = []
    const seen = new Set([row.fqn])
    const direct = statements.subtypes.all('%' + row.name + '%', '%' + row.name + '%')
    for (const candidate of direct) {
      if (seen.has(candidate.fqn)) continue
      const extendsName = simpleTypeName(candidate.extends)
      const implNames = String(candidate.implements || '').split(',').map(simpleTypeName)
      if (extendsName !== row.name && !implNames.includes(row.name)) continue
      seen.add(candidate.fqn)
      children.push(typeNode(candidate))
    }
    return { root: typeNode(row), parents, children }
  }

  function classifyAccess(term, baseName, lineText, matchIndex) {
    const rest = lineText.slice(matchIndex + term.length)
    if (term === 'set' + capitalize(baseName)) return 'write'
    if (term === 'get' + capitalize(baseName) || term === 'is' + capitalize(baseName)) return 'read'
    if (/^\s*(\+\+|--)/.test(rest)) return 'write'
    if (/^\s*[+\-*/%&|^]?=(?!=)/.test(rest)) return 'write'
    if (/^\s*\(/.test(rest)) return 'call'
    const escaped = baseName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp('(?:private|public|protected|static|final|volatile|transient)\\s+[\\w<>\\[\\],.?]+\\s+' + escaped + '\\b').test(lineText)) return 'declaration'
    return 'read'
  }

  async function references({ path, line, column, limit = 800 }) {
    let indexedAt = ''
    try { indexedAt = String(store.getMeta('indexedAt') || '') } catch { /* optional */ }
    const cacheKey = [path, line, column, limit, indexedAt].join('|')
    const cachedRefs = refCache.get(cacheKey)
    if (cachedRefs && Date.now() - cachedRefs.at < REF_CACHE_TTL) return cachedRefs.result
    const file = await loadFile(path)
    const index = tokenIndexAt(file.tokens, line, column)
    if (index < 0) return { symbol: '', groups: [], truncated: false }
    const name = file.tokens[index].v

    let targetKind = ''
    try {
      const definitionResult = await definition({ path, line, column })
      targetKind = (definitionResult.locations && definitionResult.locations[0] && definitionResult.locations[0].kind) || ''
    } catch { /* fall back to name-only scanning */ }

    const declarationLine = (file.lines && file.lines[line - 1]) || ''
    if (targetKind === 'local' && /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:private|public|protected|static|final|volatile|transient)\b/.test(declarationLine)) {
      targetKind = 'field'
    }

    const accessor = /^(get|set|is)([A-Z]\w*)$/.exec(name)
    let baseName = name
    let names = [name]
    if (targetKind === 'field') {
      baseName = name
      names = [name, 'get' + capitalize(name), 'set' + capitalize(name), 'is' + capitalize(name)]
    } else if (accessor) {
      baseName = accessor[2][0].toLowerCase() + accessor[2].slice(1)
      names = [baseName, 'get' + capitalize(baseName), 'set' + capitalize(baseName), 'is' + capitalize(baseName)]
    }
    names = [...new Set(names)]

    const escapedNames = names.map(item => item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    const probe = new RegExp('\\b(?:' + escapedNames.join('|') + ')\\b')
    let files = statements.filePaths.all()
    // Fast path: the FTS index over per-file identifiers narrows the scan to
    // files that contain at least one of the queried names. A miss (old index,
    // non-identifier query, no FTS5) falls back to the full scan.
    if (termsSearch && fileById) {
      try {
        const found = new Map()
        for (const term of names) {
          if (found.size >= 600) break
          const expr = '"' + String(term).replace(/"/g, '""') + '"'
          for (const row of termsSearch.all(expr)) {
            const file = fileById.all(row.file_id)[0]
            if (file && !found.has(file.path)) found.set(file.path, { path: file.path })
          }
        }
        if (found.size > 0) files = [...found.values()]
      } catch { /* fall back to the full scan */ }
    }
    const groups = []
    let total = 0
    let truncated = false
    const counts = { read: 0, write: 0, call: 0, declaration: 0 }
    const CONCURRENCY = 32
    const linePattern = new RegExp('\\b(' + escapedNames.join('|') + ')\\b', 'g')
    for (let offset = 0; offset < files.length && total < limit; offset += CONCURRENCY) {
      const batch = files.slice(offset, offset + CONCURRENCY)
      const texts = await Promise.all(batch.map(async row => {
        try {
          const content = await readTextCached(row.path)
          return probe.test(content) ? content : null
        } catch {
          return null
        }
      }))
      for (let k = 0; k < batch.length; k += 1) {
        if (total >= limit) { truncated = true; break }
        const content = texts[k]
        if (!content) continue
        const textLines = content.split(/\r\n|\r|\n/)
        const matches = []
        for (let i = 0; i < textLines.length; i += 1) {
          linePattern.lastIndex = 0
          let match
          while ((match = linePattern.exec(textLines[i])) !== null) {
            const term = match[1]
            const trimmed = textLines[i].trim()
            const comment = trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')
            const access = comment ? 'comment' : classifyAccess(term, baseName, textLines[i], match.index)
            if (access in counts) counts[access] += 1
            matches.push({ line: i + 1, column: match.index + 1, preview: trimmed.slice(0, 200), inComment: comment, access })
            total += 1
            if (total >= limit) { truncated = true; break }
          }
          if (total >= limit) break
        }
        if (matches.length > 0) groups.push({ path: batch[k].path, name: basename(batch[k].path), matches })
      }
    }
    const result = { symbol: baseName, kind: targetKind || 'symbol', counts, groups, truncated }
    refCache.set(cacheKey, { at: Date.now(), result })
    if (refCache.size > 60) {
      const oldest = refCache.keys().next().value
      if (oldest !== undefined) refCache.delete(oldest)
    }
    return result
  }

  // ---- call graph --------------------------------------------------------
  //
  // Call sites are recorded by the parser (index time) with a resolved owner
  // FQN when the receiver is a field/static/imported type, and a simple name
  // otherwise. Path queries walk those edges breadth first; a target counts as
  // resolved when the index actually has a member with that name on the type
  // (or on one of its project supertypes).

  function lastSegment(value) {
    const text = String(value || '').replace(/<[^<>]*>/g, '').trim()
    const index = text.lastIndexOf('.')
    return index >= 0 ? text.slice(index + 1) : text
  }

  // Lombok getters/setters are generated, never parsed, so they have no member
  // rows. Resolve them to the field at query time instead of writing synthetic
  // members into the database (outline, search and audit keep their counts).
  const ACCESSOR_NAME = /^(get|set|is)([A-Z][A-Za-z0-9_$]*)$/
  const accessorCache = new Map()

  function fieldOfType(type, fieldName, seen = new Set(), depth = 0) {
    if (!type || depth > 3 || seen.has(type)) return null
    seen.add(type)
    for (const row of statements.memberOfType.all(type, fieldName)) {
      if (row.kind === 'field' || row.kind === 'enum-constant') {
        return { path: row.path, line: row.line, name: row.name, owner: type }
      }
    }
    const typeRow = statements.typeByFqn.all(type)[0]
    if (!typeRow) return null
    for (const raw of String(typeRow.extends || '').split(',')) {
      const parent = lastSegment(raw)
      if (!parent) continue
      for (const candidate of statements.typesByName.all(parent).slice(0, 2)) {
        const found = fieldOfType(candidate.fqn, fieldName, seen, depth + 1)
        if (found) return found
      }
    }
    return null
  }

  /** Field behind a Lombok accessor name: getAmount/setAmount/isActive -> amount/active. */
  function accessorFieldOf(type, name) {
    const match = ACCESSOR_NAME.exec(String(name || ''))
    if (!match) return null
    const key = type + '|' + name
    if (accessorCache.has(key)) return accessorCache.get(key)
    const property = match[2]
    // getURL -> URL (JavaBeans keeps the second capital), getAmount -> amount.
    const candidates = [...new Set([property.charAt(0).toLowerCase() + property.slice(1), property])]
    let found = null
    for (const candidate of candidates) {
      found = fieldOfType(type, candidate)
      if (found) break
    }
    if (accessorCache.size > 20_000) accessorCache.clear()
    accessorCache.set(key, found)
    return found
  }

  function memberRowsOf(type, name, seen = new Set(), depth = 0) {
    if (!type || depth > 3 || seen.has(type)) return []
    seen.add(type)
    const direct = statements.memberOfType.all(type, name)
    if (direct.length > 0) {
      return direct.map(row => ({ path: row.path, line: row.line, arity: row.arity, kind: row.kind }))
    }
    const row = statements.typeByFqn.all(type)[0]
    if (!row) return []
    // A declared member anywhere in the chain wins over a generated accessor:
    // an entity may override a getter while a same-named field still exists.
    const results = []
    for (const raw of [...String(row.extends || '').split(','), ...String(row.implements || '').split(',')]) {
      const parent = lastSegment(raw)
      if (!parent) continue
      for (const candidate of statements.typesByName.all(parent).slice(0, 2)) {
        results.push(...memberRowsOf(candidate.fqn, name, seen, depth + 1))
      }
    }
    if (results.length > 0) return results
    // No declaration anywhere: a Lombok-generated accessor, resolved to its field.
    const field = accessorFieldOf(type, name)
    if (field) {
      return [{
        path: field.path,
        line: field.line,
        arity: null,
        kind: 'field',
        synthetic: true,
        field: field.name,
        fieldOwner: field.owner,
      }]
    }
    return []
  }

  const CALL_CACHE = new Map()
  const ownerIdCache = new Map()
  const implCache = new Map()

  function ownerIdOf(fqn) {
    if (!fqn) return -1
    const cached = ownerIdCache.get(fqn)
    if (cached !== undefined) return cached
    const row = statements.ownerId.all(fqn)[0]
    const id = row ? Number(row.id) : -1
    if (ownerIdCache.size > 40_000) ownerIdCache.clear()
    ownerIdCache.set(fqn, id)
    return id
  }

  /** Classes that implement (or extend) an indexed interface. */
  function implementationsOf(typeRow) {
    if (!typeRow || typeRow.kind !== 'interface') return []
    const cached = implCache.get(typeRow.fqn)
    if (cached) return cached
    const name = typeRow.name
    const result = []
    for (const row of statements.subtypes.all('%' + name + '%', '%' + name + '%')) {
      if (row.fqn === typeRow.fqn) continue
      const implemented = String(row.implements || '').split(',').map(lastSegment)
      const extended = String(row.extends || '').split(',').map(lastSegment)
      if (!implemented.includes(name) && !extended.includes(name)) continue
      result.push(row)
    }
    implCache.set(typeRow.fqn, result)
    return result
  }

  /** Interfaces a class implements that declare the same method (impact alias). */
  function interfaceAliases(type, member) {
    const row = statements.typeByFqn.all(type)[0]
    if (!row) return []
    const aliases = []
    for (const raw of String(row.implements || '').split(',')) {
      const name = lastSegment(raw)
      if (!name) continue
      for (const candidate of statements.typesByName.all(name).slice(0, 3)) {
        if (candidate.kind !== 'interface') continue
        if (statements.memberOfType.all(candidate.fqn, member).length === 0) continue
        aliases.push(candidate.fqn)
        break
      }
    }
    return aliases.slice(0, 3)
  }

  function isFieldMember(type, member) {
    return statements.memberOfType.all(type, member).some(row => row.kind === 'field')
  }

  /** getAmount / setAmount / isAmount for the field `amount`. */
  function accessorNamesOf(field) {
    const cap = field.charAt(0).toUpperCase() + field.slice(1)
    return ['get' + cap, 'set' + cap, 'is' + cap]
  }

  /**
   * Call sites that reach a member. A field also reaches through its Lombok
   * accessors, so `code_impact` on `Order#amount` lists getAmount/setAmount calls.
   */
  let csrState = null

  function ensureCsr() {
    if (csrState) return csrState
    const owners = new Map(db.prepare('SELECT id, fqn FROM owners').all().map(row => [row.id, row.fqn]))
    const stringRows = db.prepare('SELECT id, value FROM call_strings').all()
    const strings = new Map(stringRows.map(row => [row.id, row.value]))
    const stringIds = new Map(stringRows.map(row => [row.value, row.id]))
    const files = new Map(db.prepare('SELECT id, path FROM files').all().map(row => [row.id, row.path]))
    const edgeCount = Number(db.prepare('SELECT COUNT(*) AS n FROM calls').get().n || 0)
    const cached = store.loadCsr?.()
    let reader = null
    let simpleValues = []
    let kindValues = []
    if (cached && Number(cached.edge_count) === edgeCount) {
      try {
        reader = readCsr(cached.data)
        simpleValues = JSON.parse(store.getMeta('csrSimple') || '[]')
        kindValues = JSON.parse(store.getMeta('csrKind') || '[]')
        if (!Array.isArray(simpleValues) || !Array.isArray(kindValues)) reader = null
      } catch { reader = null }
    }
    if (!reader) {
      const rows = db.prepare('SELECT id, from_owner, from_member_id, name_id, to_owner, to_simple, arity, kind, file_id, line, col FROM calls ORDER BY id').all()
      const simpleIds = new Map()
      const kindIds = new Map()
      simpleValues = []
      kindValues = []
      const encoded = rows.map(call => {
        if (!simpleIds.has(call.to_simple || '')) {
          simpleIds.set(call.to_simple || '', simpleValues.length)
          simpleValues.push(call.to_simple || '')
        }
        if (!kindIds.has(call.kind || '')) {
          kindIds.set(call.kind || '', kindValues.length)
          kindValues.push(call.kind || '')
        }
        return {
          ...call,
          to_simple_id: simpleIds.get(call.to_simple || ''),
          kind_id: kindIds.get(call.kind || ''),
        }
      })
      const buffer = encodeCsr(encoded)
      reader = readCsr(buffer)
      try { store.saveCsr?.(buffer, rows.length, simpleValues, kindValues) } catch { /* optional */ }
    }
    const edgeRow = edge => ({
      from_type: owners.get(edge.from_owner) || '',
      from_member: strings.get(edge.from_member_id) || '',
      name: strings.get(edge.name_id) || '',
      to_type: owners.get(edge.to_owner) || '',
      to_simple: simpleValues[edge.to_simple_id] || '',
      arity: edge.arity > 0 ? edge.arity - 1 : null,
      kind: kindValues[edge.kind_id] || '',
      path: files.get(edge.file_id) || '',
      line: edge.line,
      col: edge.col,
    })
    csrState = { reader, edgeRow, stringIds }
    return csrState
  }

  function csrRows(type, member, direction) {
    if (process.env.DSH_CODE_VIEW_CSR === '0') return null
    const owner = ownerIdOf(type)
    if (owner === null) return []
    try {
      const { reader, edgeRow, stringIds } = ensureCsr()
      const memberId = stringIds.get(member)
      if (memberId === undefined) return []
      return (direction === 'callers' ? reader.callers(owner, memberId) : reader.callees(owner, memberId)).map(edgeRow)
    } catch {
      return null
    }
  }

  function callSitesOf(type, member) {
    if (!member) return statements.callsToType.all(ownerIdOf(type))
    const csr = csrRows(type, member, 'callers')
    const rows = csr == null ? statements.callsTo.all(ownerIdOf(type), member) : csr
    if (!isFieldMember(type, member)) return rows
    const extra = []
    for (const accessor of accessorNamesOf(member)) {
      const accessorRows = csr == null ? statements.callsTo.all(ownerIdOf(type), accessor) : csrRows(type, accessor, 'callers')
      for (const row of accessorRows || []) {
        extra.push({ ...row, viaAccessor: accessor })
      }
    }
    return rows.concat(extra)
  }

  // MyBatis-Plus: BaseMapper<Entity> + @TableName (or the snake_case default)
  // gives mapper CRUD calls a real table, without any XML statement.
  const mapperTableCache = new Map()
  const mapperTableListCache = new Map()

  function snakeCase(name) {
    return String(name || '').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
  }

  function bestTypeByName(simple, nearFqn) {
    const candidates = statements.typesByName.all(simple)
    if (candidates.length <= 1) return candidates[0] || null
    const nearPkg = String(nearFqn || '').slice(0, Math.max(0, String(nearFqn || '').lastIndexOf('.')))
    const score = row => {
      const pkg = String(row.fqn).slice(0, Math.max(0, String(row.fqn).lastIndexOf('.')))
      let shared = 0
      while (shared < pkg.length && shared < nearPkg.length && pkg[shared] === nearPkg[shared]) shared += 1
      return shared
    }
    return candidates.slice().sort((a, b) => score(b) - score(a))[0]
  }

  const mapperBaseCache = new Map()

  /**
   * True when a type is a MyBatis-Plus mapper base: MyBatis-Plus `BaseMapper`
   * itself, or a project wrapper such as `KelpBaseMapper<T> extends BaseMapper<T>`.
   */
  function isMapperBase(fqn, depth = 0) {
    if (!fqn || depth > 3) return false
    const cached = mapperBaseCache.get(fqn)
    if (cached !== undefined) return cached
    mapperBaseCache.set(fqn, false) // cycle guard while resolving
    let result = false
    for (const row of statements.supersOfType.all(fqn)) {
      const base = String(row.raw || '').split('<')[0].trim()
      const simple = base.split('.').pop()
      if (/BaseMapper$/.test(simple)) { result = true; break }
      const candidate = bestTypeByName(simple, fqn)
      if (candidate && isMapperBase(candidate.fqn, depth + 1)) { result = true; break }
    }
    mapperBaseCache.set(fqn, result)
    return result
  }

  function entityOfMapper(mapperFqn) {
    for (const row of statements.supersOfType.all(mapperFqn)) {
      const match = /^([A-Za-z0-9_.$]+)\s*<\s*([A-Za-z0-9_.$]+)/.exec(String(row.raw || ''))
      if (!match) continue
      // Skip a raw generic parameter (`BaseMapper<T>` on the base itself).
      if (match[2].length <= 1) continue
      const baseSimple = match[1].split('.').pop()
      const baseCandidate = bestTypeByName(baseSimple, mapperFqn)
      const isBase = /BaseMapper$/.test(baseSimple) || (baseCandidate && isMapperBase(baseCandidate.fqn))
      if (!isBase) continue
      const candidate = bestTypeByName(match[2], mapperFqn)
      if (candidate) return candidate
    }
    return null
  }

  function tableOfMapper(mapperFqn) {
    const cached = mapperTableCache.get(mapperFqn)
    if (cached && Date.now() - cached.at < 60_000) return cached.value
    let value = ''
    const entity = entityOfMapper(mapperFqn)
    if (entity) {
      const row = statements.tableOfType.all(entity.fqn)[0]
      value = row ? row.table_name : snakeCase(entity.name)
    }
    if (mapperTableCache.size > 3000) mapperTableCache.clear()
    mapperTableCache.set(mapperFqn, { at: Date.now(), value })
    return value
  }

  /** Mapper namespaces that reach a table through BaseMapper<Entity>. */
  function mappersForTable(table) {
    const wanted = String(table || '').trim().toLowerCase()
    if (!wanted) return []
    const cached = mapperTableListCache.get(wanted)
    if (cached && Date.now() - cached.at < 60_000) return cached.value
    const result = []
    for (const row of statements.allBaseMapperSupers.all()) {
      if (result.length >= 40) break
      if (tableOfMapper(row.type_fqn) === wanted) result.push(row.type_fqn)
    }
    if (mapperTableListCache.size > 500) mapperTableListCache.clear()
    mapperTableListCache.set(wanted, { at: Date.now(), value: result })
    return result
  }

  function callTargets(call) {
    const cacheKey = String(call.to_type || '') + '|' + String(call.to_simple || '') + '|' + call.name
    if (CALL_CACHE.has(cacheKey)) return CALL_CACHE.get(cacheKey)
    const results = []
    const seenTypes = new Set()
    const collect = (type, isInterface) => {
      if (!type || seenTypes.has(type)) return
      seenTypes.add(type)
      for (const row of memberRowsOf(type, call.name)) {
        results.push({
          type,
          member: call.name,
          path: row.path,
          line: row.line,
          arity: row.arity,
          interface: Boolean(isInterface),
          ...(row.synthetic ? { lombok: true, field: row.field } : {}),
        })
      }
    }
    if (call.to_type) {
      const row = statements.typeByFqn.all(call.to_type)[0]
      collect(call.to_type, row && row.kind === 'interface')
    }
    // A call through an interface is an edge to every implementation: without
    // this the chain stops at the interface and the concrete method never shows.
    if (call.to_type) {
      const row = statements.typeByFqn.all(call.to_type)[0]
      if (row && row.kind === 'interface' && results.length > 0) {
        for (const impl of implementationsOf(row).slice(0, 3)) {
          for (const target of memberRowsOf(impl.fqn, call.name)) {
            if (results.some(item => item.type === impl.fqn && item.member === call.name)) continue
            results.push({
              type: impl.fqn,
              member: call.name,
              path: target.path,
              line: target.line,
              arity: target.arity,
              impl: true,
              ...(target.synthetic ? { lombok: true, field: target.field } : {}),
            })
          }
        }
      }
    }
    const mapperTarget = fqn => {
      const table = tableOfMapper(fqn)
      results.push({
        type: fqn, member: call.name, path: '', line: 0, arity: call.arity ?? null, mapper: true,
        ...(table ? { tables: [table] } : {}),
      })
    }
    const isBaseMapper = fqn => isMapperBase(fqn)
    if (results.length === 0 && call.name && call.to_type) {
      // MyBatis-Plus `BaseMapper.insert(...)` (and any XML-only statement) has no
      // Java declaration; the mapper XML gives us the target location instead,
      // which is what makes a flow reach the SQL layer.
      const statement = statements.mapperStatementByName.all(call.to_type, call.name)[0]
      if (statement) {
        results.push({ type: call.to_type, member: call.name, path: statement.path, line: statement.line, arity: call.arity ?? null, mapper: true })
      } else if (statements.mapperRoot.all(call.to_type).length > 0 || isBaseMapper(call.to_type)) {
        // No XML statement: a BaseMapper CRUD call; the entity behind
        // BaseMapper<Entity> gives the table.
        mapperTarget(call.to_type)
      }
    }
    if (results.length === 0 && call.to_simple) {
      const candidates = statements.typesByName.all(call.to_simple)
      const baseMapper = candidates.find(row => isBaseMapper(row.fqn))
      if (candidates.length === 1) collect(candidates[0].fqn)
      else {
        const withMember = candidates.filter(row => memberRowsOf(row.fqn, call.name).length > 0)
        if (withMember.length === 1) collect(withMember[0].fqn)
      }
      if (results.length === 0 && baseMapper) mapperTarget(baseMapper.fqn)
    }
    if (CALL_CACHE.size > 4000) CALL_CACHE.clear()
    CALL_CACHE.set(cacheKey, results)
    return results
  }

  function nodeKey(type, member, arity = null) {
    const base = String(type || '') + '#' + String(member || '')
    // Two overloads are two different call-graph nodes; the argument count is
    // part of the identity when it is known.
    return arity === null || arity === undefined || arity === '' ? base : base + '/' + arity
  }

  function bareNode(node) {
    return { type: node.type, member: node.member, path: node.path || '', line: node.line || 1, arity: node.arity ?? null }
  }

  /**
   * Shortest call chain between two methods (or into a type when the target
   * has no member). Breadth first over indexed call edges; bounded in depth,
   * node count and per-node fan-out so a hub method cannot explode the query.
   */
  async function callPath({ from, to, maxDepth = 7, maxNodes = 250, maxFanout = 10 }) {
    const start = from && from.type ? from : null
    const goal = to && to.type ? to : null
    if (!start || !goal) return { ok: false, reason: 'unresolved', nodes: [], edges: [] }

    const sameNode = start.member && goal.member && start.type === goal.type && start.member === goal.member
      && (start.arity == null || goal.arity == null || Number(start.arity) === Number(goal.arity))
    if (sameNode) {
      return { ok: true, hops: 0, nodes: [bareNode({ ...start, member: start.member })], edges: [] }
    }

    const isGoal = node => node.type === goal.type
      && (!goal.member || node.member === goal.member)
      && (goal.arity == null || node.arity == null || Number(node.arity) === Number(goal.arity))
    const startNodes = start.member
      ? [{ type: start.type, member: start.member, path: start.path, line: start.line, arity: start.arity ?? null }]
      : statements.membersOfTypeAll.all(start.type).slice(0, 40)
        .map(row => ({ type: start.type, member: row.name, path: start.path, line: row.line, arity: row.arity ?? null }))
    if (startNodes.length === 0) return { ok: false, reason: 'unknown-symbol', nodes: [], edges: [] }

    const depthLimit = Math.max(1, Math.min(12, Number(maxDepth) || 8))
    const nodeLimit = Math.max(20, Math.min(2000, Number(maxNodes) || 400))
    const fanout = Math.max(2, Math.min(40, Number(maxFanout) || 12))
    const queue = startNodes.map(node => [node])
    const visited = new Set(startNodes.map(node => nodeKey(node.type, node.member, node.arity)))
    let expansions = 0
    while (queue.length > 0 && expansions < nodeLimit) {
      const path = queue.shift()
      const current = path[path.length - 1]
      if (path.length > 1 && isGoal(current)) {
        return {
          ok: true,
          hops: path.length - 1,
          nodes: path.map(bareNode),
          edges: path.slice(1).map(node => node.via),
          truncated: false,
        }
      }
      if (path.length - 1 >= depthLimit) continue
      expansions += 1
      const calls = csrRows(current.type, current.member, 'callees')
        ?? statements.callsFrom.all(ownerIdOf(current.type), current.member)
      const queued = new Set()
      // A path can only end with a call whose name is the goal member, so the
      // direct hit is checked first and independent of the fan-out cap.
      if (goal.member) {
        for (const call of calls) {
          if (call.name !== goal.member) continue
          for (const target of callTargets(call)) {
            if (target.type !== goal.type) continue
            if (goal.arity != null && target.arity != null && Number(target.arity) !== Number(goal.arity)) continue
            const hit = [...path, { ...target, via: { path: call.path, line: call.line, col: call.col } }]
            return { ok: true, hops: hit.length - 1, nodes: hit.map(bareNode), edges: hit.slice(1).map(node => node.via), truncated: false }
          }
        }
      }
      let pushed = 0
      for (const call of calls) {
        if (pushed >= fanout) break
        for (const target of callTargets(call)) {
          const key = nodeKey(target.type, target.member, target.arity)
          if (visited.has(key) || queued.has(key)) continue
          queued.add(key)
          visited.add(key)
          queue.push([...path, { ...target, via: { path: call.path, line: call.line, col: call.col } }])
          pushed += 1
          if (pushed >= fanout) break
        }
      }
    }
    return { ok: false, reason: 'no-path', hops: 0, nodes: [], edges: [], truncated: queue.length > 0 }
  }

  /** The method (or type) that owns a file position, tolerant of coarse columns. */
  async function symbolAt(path, line, column) {
    try {
      const resolved = await definition({ path, line, column })
      const location = (resolved.locations || [])[0]
      if (location && location.kind === 'method' && location.container) {
        return { symbol: location.name || '', type: location.container, member: location.name || '' }
      }
      if (location && ['type', 'interface', 'enum', 'record'].includes(location.kind)) {
        return { symbol: location.name || '', type: location.signature || location.name || '', member: '' }
      }
    } catch { /* fall through to the line lookup */ }
    try {
      const row = statements.memberAtLine.get(path, Number(line) || 1)
      if (row) return { symbol: row.name, type: row.fqn, member: row.name }
    } catch { /* no member at that line */ }
    return { symbol: '', type: '', member: '' }
  }

  /** Index-based callers of the method at a position (no JDK required). */
  async function callersOf({ path, line, column, limit = 200 }) {
    const max = Math.max(1, Math.min(500, Number(limit) || 200))
    const { symbol, type, member } = await symbolAt(path, line, column)
    if (!type) return { symbol, type: '', member: '', locations: [] }
    const rows = callSitesOf(type, member)
    const locations = []
    const seen = new Set()
    const push = (row, viaInterface) => {
      if (locations.length >= max) return
      const key = row.from_type + '#' + row.from_member + ':' + row.line
      if (seen.has(key)) return
      seen.add(key)
      locations.push({
        path: row.path, line: row.line, col: row.col || 1, name: row.from_member,
        kind: 'caller', container: row.from_type, viaInterface: viaInterface || null,
        viaAccessor: row.viaAccessor || null,
      })
    }
    for (const row of rows) push(row, '')
    // Callers that go through the interface are callers of this implementation.
    if (member) {
      for (const alias of interfaceAliases(type, member)) {
        if (locations.length >= max) break
        for (const row of statements.callsTo.all(ownerIdOf(alias), member)) push(row, alias)
      }
    }
    return { symbol, type, member, locations }
  }

  /** Index-based callees of the method at a position (no JDK required). */
  async function calleesOf({ path, line, column, limit = 200 }) {
    const max = Math.max(1, Math.min(500, Number(limit) || 200))
    const { symbol, type, member } = await symbolAt(path, line, column)
    if (!type || !member) return { symbol, type, member, locations: [] }
    const locations = []
    const seen = new Set()
    const csr = csrRows(type, member, 'callees')
    for (const row of (csr == null ? statements.callsFrom.all(ownerIdOf(type), member) : csr)) {
      if (locations.length >= max) break
      for (const target of callTargets(row)) {
        if (locations.length >= max) break
        const key = target.type + '#' + target.member
        if (seen.has(key)) continue
        seen.add(key)
        locations.push({
          path: target.path, line: target.line, col: 1, name: target.member,
          kind: 'callee', container: target.type, via: { path: row.path, line: row.line },
          ...(target.lombok ? { lombok: true, field: target.field } : {}),
        })
      }
    }
    return { symbol, type, member, locations }
  }

  /**
   * Reverse call graph: who calls this method, transitively. Levels are ordered
   * by distance (1 = direct callers). Endpoint and test markers are attached so
   * an agent can tell a risky change from a safe one without reading callers.
   */
  async function impactOf({ type, member, arity = null, depth = 3, maxNodes = 250 }) {
    const depthLimit = Math.max(1, Math.min(6, Number(depth) || 3))
    const nodeLimit = Math.max(10, Math.min(1000, Number(maxNodes) || 250))
    const rootArity = arity === null || arity === undefined || arity === '' ? null : Number(arity)
    const levels = []
    const seen = new Set([nodeKey(type, member || '', rootArity)])
    let frontier = [{ type, member: member || '', arity: rootArity, path: '', line: 1 }]
    let total = 0
    let truncated = false
    for (let level = 0; level < depthLimit && frontier.length > 0; level += 1) {
      const next = []
      for (const node of frontier) {
        let rows = callSitesOf(node.type, node.member)
        // Only call sites with the same argument count reach a specific overload.
        if (node.arity !== null && node.arity !== undefined) {
          rows = rows.filter(row => row.arity == null || Number(row.arity) === Number(node.arity))
        }
        // A change to an implementation method also affects whoever calls it
        // through the interface.
        if (node.member) {
          const aliasRows = []
          for (const alias of interfaceAliases(node.type, node.member)) {
            for (const row of statements.callsTo.all(ownerIdOf(alias), node.member)) {
              if (row.arity != null && node.arity != null && Number(row.arity) !== Number(node.arity)) continue
              aliasRows.push({ ...row, viaInterface: alias })
            }
          }
          if (aliasRows.length > 0) rows = rows.concat(aliasRows)
        }
        const local = new Set()
        for (const row of rows) {
          const declaration = statements.memberOfType.all(row.from_type, row.from_member)[0]
          const callerArity = declaration && declaration.arity != null ? Number(declaration.arity) : null
          const key = nodeKey(row.from_type, row.from_member, callerArity)
          if (seen.has(key) || local.has(key)) continue
          local.add(key)
          seen.add(key)
          total += 1
          if (total > nodeLimit) { truncated = true; break }
          next.push({
            type: row.from_type,
            member: row.from_member,
            arity: callerArity,
            path: declaration ? declaration.path : row.path,
            line: declaration ? declaration.line : row.line,
            site: { path: row.path, line: row.line, col: row.col },
            level: level + 1,
            viaInterface: row.viaInterface || null,
            viaAccessor: row.viaAccessor || null,
          })
        }
        if (truncated) break
      }
      if (next.length === 0) break
      levels.push(next)
      if (truncated) break
      frontier = next
    }
    return { root: { type, member: member || '', arity: rootArity }, levels, total, truncated }
  }

  /**
   * "Who touches this table": mapper statements that name it, plus the Java
   * methods that call those mapper methods. Table names come from mapper XML
   * parsing, so this works for dynamic SQL too as long as the table literal is
   * written out.
   */
  async function tableImpact({ table, limit = 300 }) {
    const name = String(table || '').trim().toLowerCase()
    if (!name) return { table: '', refs: [], mappers: [], callers: [], suggestions: [] }
    const refs = statements.tableRefsByName.all(name)
    const baseMappers = mappersForTable(name)
    if (refs.length === 0 && baseMappers.length === 0) {
      const suggestions = statements.tableNames.all('%' + name + '%').map(row => row.table_name)
      return { table: name, refs: [], mappers: [], callers: [], suggestions }
    }
    const max = Math.max(1, Math.min(600, Number(limit) || 300))
    const mappers = new Map()
    const callers = []
    const seen = new Set()
    const pushCaller = row => {
      const callerKey = row.from_type + '#' + row.from_member
      if (seen.has(callerKey)) return
      seen.add(callerKey)
      if (callers.length >= max) return
      const declaration = statements.memberOfType.all(row.from_type, row.from_member)[0]
      callers.push({
        type: row.from_type, member: row.from_member,
        path: declaration ? declaration.path : row.path,
        line: declaration ? declaration.line : row.line,
        via: { path: row.path, line: row.line },
      })
    }
    for (const ref of refs) {
      const key = String(ref.namespace || '') + '#' + String(ref.statement || '')
      if (!mappers.has(key)) {
        mappers.set(key, {
          namespace: ref.namespace || '', statement: ref.statement || '',
          kind: ref.kind || '', path: ref.path, line: ref.line,
        })
      }
      if (!ref.namespace || !ref.statement) continue
      for (const row of statements.callsTo.all(ownerIdOf(ref.namespace), ref.statement)) pushCaller(row)
    }
    // MyBatis-Plus mapper CRUD has no XML statement: the table comes from
    // BaseMapper<Entity> (+ @TableName), so the namespace still reaches it.
    for (const namespace of baseMappers) {
      const key = namespace + '#*'
      if (!mappers.has(key)) mappers.set(key, { namespace, statement: '*', kind: 'basemapper', path: '', line: 0 })
      for (const row of statements.callsToType.all(ownerIdOf(namespace))) pushCaller(row)
    }
    return { table: name, refs: refs.slice(0, max), mappers: [...mappers.values()], callers, suggestions: [] }
  }

  /**
   * Config key impact: where the value is defined (application*.yml/properties,
   * all profiles) and where the code reads it (`@Value`,
   * `@ConfigurationProperties`, `@ConditionalOnProperty`). When the key is a
   * prefix rather than a leaf, the definitions/usages below it are returned.
   */
  async function configImpact({ key, limit = 200 }) {
    const name = String(key || '').trim()
    const max = Math.max(1, Math.min(400, Number(limit) || 200))
    if (!name) return { key: '', definitions: [], usages: [], prefixes: [], related: { definitions: [], usages: [] }, suggestions: [] }
    const collect = key => ({
      definitions: statements.configDefsByKey.all(key).slice(0, max).map(row => ({
        path: row.path, line: row.line || 1, value: row.detail || '', source: row.source || '',
      })),
      usages: statements.configRefsByKey.all(key).slice(0, max).map(row => ({
        path: row.path, line: row.line || 1, kind: row.kind, source: row.source || '', detail: row.detail || '',
      })),
    })
    let { definitions, usages } = collect(name)
    // Spring relaxed binding: @ConfigurationProperties fields are indexed in
    // kebab-case, so a camelCase query (app.payment.maxRetries) still resolves.
    const kebab = name.split('.').map(part => part.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()).join('.')
    if (definitions.length === 0 && usages.length === 0 && kebab !== name) {
      ({ definitions, usages } = collect(kebab))
    }
    let related = { definitions: [], usages: [] }
    if (definitions.length === 0) {
      related = {
        definitions: statements.configDefsUnder.all(name + '.%').slice(0, max)
          .map(row => ({ key: row.key, path: row.path, line: row.line || 1, value: row.detail || '' })),
        usages: statements.configRefsUnder.all(name + '.%').slice(0, max)
          .map(row => ({ key: row.key, path: row.path, line: row.line || 1, kind: row.kind, source: row.source || '' })),
      }
    }
    const prefixes = []
    for (const row of statements.configPrefixes.all()) {
      if (row.key === name || name.startsWith(row.key + '.')) {
        prefixes.push({ key: row.key, path: row.path, line: row.line || 1, source: row.source || '' })
      }
    }
    const empty = definitions.length === 0 && usages.length === 0
      && related.definitions.length === 0 && related.usages.length === 0
    let suggestions = []
    if (empty) {
      suggestions = statements.configKeysLike.all('%' + name + '%').map(row => row.key)
      if (suggestions.length === 0) {
        // A typo in one segment still shares the leading namespace.
        const head = name.split('.')[0]
        suggestions = statements.configKeysLike.all(head + '.%').map(row => row.key).slice(0, 40)
      }
    }
    return { key: name, definitions, usages, prefixes, related, suggestions }
  }

  /**
   * Concept search over documentation text. The query is tokenized the same way
   * as the index (Latin words + CJK bigrams) so "退款" finds "计算退款金额".
   * Falls back to OR when AND is too strict, and to nothing when FTS5 is absent.
   */
  async function searchDocs({ query: term, limit = 20 }) {
    const text = String(term || '').trim()
    const max = Math.max(1, Math.min(80, Number(limit) || 20))
    if (!text) return { query: text, results: [], fallback: false }
    const tokens = tokenize(text)
    if (tokens.length === 0) return { query: text, results: [], fallback: false }
    const run = (expression) => {
      try {
        return db.prepare(`SELECT f.path AS path, d.line AS line, d.kind AS kind, d.name AS name, d.body AS body,
          bm25(docs_fts) AS score
          FROM docs_fts JOIN docs d ON d.id = docs_fts.rowid JOIN files f ON f.id = d.file_id
          WHERE docs_fts MATCH ? ORDER BY score LIMIT ?`).all(expression, max)
      } catch {
        return null
      }
    }
    let rows = run(matchExpression(tokens, 'AND'))
    let fallback = false
    if (rows === null) return { query: text, results: [], fallback: false, unavailable: true }
    if (rows.length === 0) {
      rows = run(matchExpression(tokens, 'OR')) || []
      fallback = rows.length > 0
    }
    return {
      query: text,
      fallback,
      results: rows.map(row => ({
        path: row.path,
        line: row.line,
        kind: row.kind || 'doc',
        name: row.name,
        preview: clipText(row.body, 220),
        score: Math.round(Number(row.score || 0) * 1000) / 1000,
      })),
    }
  }

  function clipText(value, max) {
    const text = String(value || '').replace(/\s+/g, ' ').trim()
    return text.length > max ? text.slice(0, max) + '…' : text
  }

  // Accessors, stream plumbing and logging drown a call chain without adding
  // information; a flow should read like Controller -> Service -> Repository.
  const FLOW_NOISE = /^(get|set|is|has)[A-Z0-9_]|^(toString|hashCode|equals|of|valueOf|builder|build|toBuilder|stream|map|filter|forEach|collect|toList|toMap|join|format|parse|log|debug|info|warn|error|trace|println|print)$/

  function flowNoise(call, target) {
    if (call.kind === 'new') return true
    if (FLOW_NOISE.test(call.name) || FLOW_NOISE.test(target.member)) return true
    const simple = String(target.type || '').split('.').pop()
    return /^(String|Objects|Collections|Arrays|Optional|Stream|Collectors|Math|Integer|Long|Boolean|Double|Float|BigDecimal|LocalDate|LocalDateTime|Instant|UUID|System|Logger|LoggerFactory|Assert|Assertions)$/.test(simple)
  }

  /**
   * Compressed call chain from an entry point (usually a controller method) to
   * the data layer. Bounded in depth, fan-out and node count; mapper nodes carry
   * the tables their statements touch, so a flow also says which SQL it reaches.
   */
  async function flowOf({ type, member, depth = 6, breadth = 4, maxNodes = 160 }) {
    const maxDepth = Math.max(1, Math.min(10, Number(depth) || 6))
    const fanout = Math.max(1, Math.min(10, Number(breadth) || 4))
    const limit = Math.max(10, Math.min(500, Number(maxNodes) || 160))
    const tables = new Set()
    const visited = new Set([nodeKey(type, member || '')])
    let count = 1
    let truncated = false

    const visit = async (node, level) => {
      if (level >= maxDepth || count >= limit) return
      const candidates = []
      const local = new Set()
      const outgoing = csrRows(node.type, node.member, 'callees')
        ?? statements.callsFrom.all(ownerIdOf(node.type), node.member)
      for (const call of outgoing) {
        for (const target of callTargets(call)) {
          if (flowNoise(call, target)) continue
          const key = nodeKey(target.type, target.member, target.arity)
          if (local.has(key)) continue
          local.add(key)
          const refs = statements.tableRefsByStatement.all(target.type, target.member)
          // Keep the chain meaningful when the fan-out is small: SQL first,
          // then services/repositories, then everything else.
          const priority = refs.length > 0 ? 0
            : /(Mapper|Repository|Dao|Repo|Service|Manager|Handler|Provider)$/.test(String(target.type).split('.').pop()) ? 1 : 2
          candidates.push({ target, refs, priority })
        }
      }
      candidates.sort((a, b) => a.priority - b.priority)
      // When an interface call has implementations, show the concrete method
      // instead of the interface: the chain should read Controller -> Service ->
      // Repository, not stop at the declaration.
      const preferImpl = candidates.some(candidate => candidate.target.impl)
      const visible = preferImpl
        ? candidates.filter(candidate => !(candidate.target.interface && !candidate.target.impl))
        : candidates
      for (const candidate of visible.slice(0, fanout)) {
        const { target, refs } = candidate
        if (count >= limit) { truncated = true; node.truncated = true; break }
        const child = {
          type: target.type,
          member: target.member,
          arity: target.arity ?? null,
          path: target.path,
          line: target.line,
          level: level + 1,
          children: [],
        }
        if (target.impl) child.impl = true
        if (refs.length > 0) {
          child.tables = [...new Set(refs.map(row => row.table_name))]
          for (const table of child.tables) tables.add(table)
          child.mapper = true
        } else if (target.mapper) {
          child.mapper = true
          if (target.tables && target.tables.length > 0) {
            child.tables = target.tables
            for (const table of target.tables) tables.add(table)
          }
        }
        node.children.push(child)
        count += 1
        const key = nodeKey(target.type, target.member, target.arity)
        if (visited.has(key)) { child.dup = true; continue }
        visited.add(key)
        await visit(child, level + 1)
      }
    }

    const root = { type, member: member || '', path: '', line: 1, level: 0, children: [] }
    await visit(root, 0)
    return { root, nodes: count, tables: [...tables].sort(), truncated }
  }

  // ---- project conventions ------------------------------------------------
  //
  // A statistical digest of how this codebase writes code: the shapes an agent
  // should imitate (response wrapper, suffixes, layering, exception style)
  // without reading hundreds of files. Aggregates only; examples are capped.

  const CONVENTION_LAYERS = ['controller', 'service', 'mapper', 'query', 'dto', 'vo', 'req', 'resp', 'entity', 'domain', 'config', 'util', 'common', 'client', 'job', 'listener', 'convert']

  function typeSuffix(name) {
    const parts = String(name || '').match(/[A-Z][a-z0-9]*|[A-Z]+(?![a-z])/g) || []
    if (parts.length < 2) return ''
    const last = parts[parts.length - 1]
    if (last === 'Impl' && parts.length >= 3) return parts[parts.length - 2] + last
    return last
  }

  function topN(counts, limit) {
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([name, count]) => ({ name, count }))
  }

  async function conventions({ limit = 12 } = {}) {
    const max = Math.max(5, Math.min(30, Number(limit) || 12))
    let indexKey = ''
    try { indexKey = String(store.getMeta('indexedAt') || '') } catch { /* optional */ }
    if (conventionCache.value && conventionCache.key === indexKey && Date.now() - conventionCache.at < 60_000) {
      return { ...conventionCache.value, cached: true }
    }

    const typeNames = statements.allTypeNames.all().map(row => row.name)
    const suffixCounts = new Map()
    for (const name of typeNames) {
      const suffix = typeSuffix(name)
      if (!suffix || suffix.length < 2) continue
      suffixCounts.set(suffix, (suffixCounts.get(suffix) || 0) + 1)
    }

    const prefixCounts = new Map()
    for (const row of statements.methodNames.all()) {
      const match = /^[a-z]+/.exec(String(row.name || ''))
      if (!match) continue
      prefixCounts.set(match[0], (prefixCounts.get(match[0]) || 0) + 1)
    }

    const wrappers = new Map()
    for (const row of statements.controllerReturns.all()) {
      const type = String(row.type || '').split('<')[0].trim()
      if (!type) continue
      wrappers.set(type, (wrappers.get(type) || 0) + Number(row.n || 0))
    }

    const layerCounts = new Map()
    for (const row of statements.packageCounts.all()) {
      const segments = String(row.pkg || '').split('.').map(part => part.toLowerCase())
      for (const segment of new Set(segments)) {
        if (CONVENTION_LAYERS.includes(segment)) {
          layerCounts.set(segment, (layerCounts.get(segment) || 0) + Number(row.n || 0))
        }
      }
    }

    const violations = statements.controllerMapperCalls.all().map(row => ({
      type: row.from_type, member: row.member, path: row.path, line: row.line,
    }))

    const exceptions = statements.exceptionTypes.all().map(row => ({
      name: row.name,
      runtime: /(^|\.)(RuntimeException|Exception)$/.test(String(row.extends || '')) || / RuntimeException$/.test(String(row.extends || '')),
    }))
    const exceptionNames = new Map()
    for (const item of exceptions) exceptionNames.set(item.name, (exceptionNames.get(item.name) || 0) + 1)

    let files = 0
    let tests = 0
    try {
      files = Number(statements.totalFileCount.get().n || 0)
      tests = Number(statements.testFileCount.get().n || 0)
    } catch { /* optional */ }

    const result = {
      types: typeNames.length,
      methods: statements.methodNames.all().length,
      controllers: typeNames.filter(name => /Controller$|Resource$/.test(name)).length,
      typeSuffixes: topN(suffixCounts, max),
      methodPrefixes: topN(prefixCounts, max),
      responseWrappers: topN(wrappers, max),
      layers: topN(layerCounts, max),
      annotations: topN(new Map(statements.annotationCounts.all().map(row => [row.name, Number(row.n || 0)])), Math.min(10, max)),
      controllerMapperCalls: { count: violations.length, examples: violations.slice(0, 3) },
      exceptions: topN(exceptionNames, Math.min(8, max)),
      tests: { files, tests, ratio: files ? Math.round((tests / files) * 1000) / 10 : 0 },
    }
    conventionCache.value = result
    conventionCache.key = indexKey
    conventionCache.at = Date.now()
    return { ...result, cached: false }
  }

  // ---- audit --------------------------------------------------------------
  //
  // Deterministic rules over the index. Each finding is a location the agent can
  // open, not a metric: the point is "look here", not "score this project".

  const AUDIT_RULES = [
    { id: 'layering', title: 'controller calls a mapper directly', severity: 'high' },
    { id: 'duplicate-endpoint', title: 'duplicate endpoint mapping', severity: 'high' },
    { id: 'config-missing', title: 'config key read but never defined', severity: 'medium' },
    { id: 'config-unused', title: 'config key defined but never read', severity: 'low' },
    { id: 'duplicate-mapper', title: 'duplicate mapper statement id', severity: 'medium' },
    { id: 'unused-method', title: 'public service method without callers (candidate)', severity: 'low' },
    { id: 'transactional-private', title: '@Transactional on a private method (never proxied)', severity: 'high' },
    { id: 'transactional-self-call', title: '@Transactional method called from its own class (proxy bypassed)', severity: 'medium' },
    { id: 'async-private', title: '@Async on a private method (never proxied)', severity: 'high' },
    { id: 'async-self-call', title: '@Async method called from its own class (runs synchronously)', severity: 'medium' },
    { id: 'cache-self-call', title: '@Cacheable/@CacheEvict method called from its own class (cache bypassed)', severity: 'medium' },
    { id: 'scheduled-nonpublic', title: '@Scheduled method is not public', severity: 'medium' },
  ]

  async function audit({ rules, limit = 5 } = {}) {
    const wanted = Array.isArray(rules) && rules.length > 0 ? new Set(rules) : null
    const examples = Math.max(1, Math.min(20, Number(limit) || 5))
    const findings = []

    if (!wanted || wanted.has('layering')) {
      const rows = statements.controllerMapperCalls.all()
      findings.push({
        ...AUDIT_RULES[0],
        count: rows.length,
        items: rows.slice(0, examples).map(row => ({ type: row.from_type, member: row.member, path: row.path, line: row.line })),
      })
    }

    if (!wanted || wanted.has('duplicate-endpoint')) {
      const { endpoints } = await springMappings()
      const groups = new Map()
      for (const item of endpoints) {
        const key = (item.method || 'ANY') + ' ' + normalizeHttpPath(item.path)
        const bucket = groups.get(key) || []
        bucket.push(item)
        groups.set(key, bucket)
      }
      const duplicates = []
      for (const [key, items] of groups) {
        const owners = new Set(items.map(item => (item.controller || '') + '#' + item.name))
        if (owners.size <= 1) continue
        duplicates.push({
          key,
          items: items.slice(0, 4).map(item => ({ controller: item.controller, member: item.name, path: item.file, line: item.line })),
        })
      }
      findings.push({ ...AUDIT_RULES[1], count: duplicates.length, items: duplicates.slice(0, examples) })
    }

    if (!wanted || wanted.has('config-missing') || wanted.has('config-unused')) {
      const rows = statements.configAll.all()
      const definitions = rows.filter(row => row.kind === 'file')
      const usages = rows.filter(row => row.kind === 'value' || row.kind === 'condition')
      const prefixes = rows.filter(row => row.kind === 'prefix').map(row => row.key)
      const defined = new Set(definitions.map(row => row.key))
      const used = new Set(usages.map(row => row.key))
      const underPrefix = key => prefixes.some(prefix => key === prefix || key.startsWith(prefix + '.'))
      // Framework keys are read by Spring itself, not by project code; reporting
      // them as "unused" would bury the project's own dead settings.
      const framework = /^(spring|server|management|logging|mybatis|mybatis-plus|pagehelper|eureka|feign|ribbon|gateway|dubbo|redis|kafka|rocketmq|rabbitmq|datasource|jpa|hibernate|mvc|servlet|tomcat|security|oauth|jwt|swagger|springdoc|knife4j|xxl-job|shiro|druid|hikari|mongo|elasticsearch|minio|oss|s3|zipkin|sleuth|actuator|profiles|debug|info|trace)\./i
      // ENV_STYLE names are read by external tools (dataway, docker, k8s), not
      // by @Value in this repository.
      const envStyle = key => /^[A-Z0-9_]+$/.test(key)
      if (!wanted || wanted.has('config-missing')) {
        // Single-segment names are usually dynamic placeholders (`${sql}`), not
        // configuration keys.
        const missing = usages.filter(row => !defined.has(row.key) && !underPrefix(row.key) && row.key.includes('.') && !envStyle(row.key))
        const unique = [...new Map(missing.map(row => [row.key, row])).values()]
        findings.push({
          ...AUDIT_RULES[2],
          count: unique.length,
          items: unique.slice(0, examples).map(row => ({ key: row.key, path: row.path, line: row.line })),
        })
      }
      if (!wanted || wanted.has('config-unused')) {
        const unused = definitions.filter(row => !used.has(row.key) && !underPrefix(row.key) && !framework.test(row.key) && !envStyle(row.key))
        const unique = [...new Map(unused.map(row => [row.key, row])).values()]
        findings.push({
          ...AUDIT_RULES[3],
          count: unique.length,
          items: unique.slice(0, examples).map(row => ({ key: row.key, path: row.path, line: row.line })),
        })
      }
    }

    if (!wanted || wanted.has('duplicate-mapper')) {
      const rows = statements.duplicateMapperStatements.all()
      findings.push({
        ...AUDIT_RULES[4],
        count: rows.length,
        items: rows.slice(0, examples).map(row => ({ namespace: row.namespace, statement: row.name, count: row.n })),
      })
    }

    if (!wanted || wanted.has('unused-method')) {
      const rows = statements.unusedServiceMethods.all()
      findings.push({
        ...AUDIT_RULES[5],
        count: rows.length,
        items: rows.slice(0, examples).map(row => ({ type: row.fqn, member: row.name, path: row.path, line: row.line })),
      })
    }

    if (!wanted || wanted.has('transactional-private') || wanted.has('transactional-self-call')
      || wanted.has('async-private') || wanted.has('async-self-call') || wanted.has('cache-self-call') || wanted.has('scheduled-nonpublic')) {
      const rows = statements.proxyAnnotations.all()
      const buckets = new Map([
        ['transactional-private', []], ['transactional-self-call', []],
        ['async-private', []], ['async-self-call', []],
        ['cache-self-call', []], ['scheduled-nonpublic', []],
      ])
      const CACHE = new Set(['Cacheable', 'CachePut', 'CacheEvict'])
      for (const row of rows) {
        const isPrivate = /(^|\s)private(\s|$)/.test(String(row.modifiers || ''))
        const item = { type: row.fqn, member: row.name, path: row.path, line: row.line }
        if (isPrivate && row.annotation === 'Transactional') buckets.get('transactional-private').push(item)
        if (isPrivate && row.annotation === 'Async') buckets.get('async-private').push(item)
        if (Number(row.self_call) === 1 && row.annotation === 'Transactional') buckets.get('transactional-self-call').push(item)
        if (Number(row.self_call) === 1 && row.annotation === 'Async') buckets.get('async-self-call').push(item)
        if (Number(row.self_call) === 1 && CACHE.has(row.annotation)) buckets.get('cache-self-call').push(item)
        if (row.annotation === 'Scheduled' && !/\bpublic\b/.test(String(row.modifiers || ''))) buckets.get('scheduled-nonpublic').push(item)
      }
      for (const [id, items] of buckets) {
        if (wanted && !wanted.has(id)) continue
        const rule = AUDIT_RULES.find(entry => entry.id === id)
        if (!rule) continue
        const unique = [...new Map(items.map(item => [item.type + '#' + item.member, item])).values()]
        findings.push({ ...rule, count: unique.length, items: unique.slice(0, examples) })
      }
    }

    return {
      rules: findings,
      total: findings.reduce((sum, finding) => sum + finding.count, 0),
      ruleCount: findings.filter(finding => finding.count > 0).length,
    }
  }

  /** Where an annotation is used: type declarations and members. */
  async function searchAnnotations({ name, limit = 40 }) {
    const clean = String(name || '').trim().replace(/^@/, '')
    if (!clean) return { items: [] }
    const max = Math.max(1, Math.min(200, Number(limit) || 40))
    const rows = statements.annotationsByName.all('%' + clean + '%')
    return {
      items: rows.slice(0, max).map(row => ({
        kind: 'annotation',
        name: '@' + row.name,
        detail: row.owner_member
          ? String(row.owner_type).split('.').pop() + '.' + row.owner_member
          : String(row.owner_type).split('.').pop(),
        path: row.path,
        line: row.line || 1,
        col: 1,
      })),
    }
  }

  function findTypeRow(text) {
    const clean = String(text || '').trim()
    if (!clean) return null
    const direct = statements.typeByFqn.all(clean)[0]
    if (direct) return direct
    const rows = statements.typesByName.all(lastSegment(clean))
    if (rows.length === 0) return null
    if (rows.length === 1) return rows[0]
    return rows.find(row => row.fqn === clean || row.fqn.endsWith('.' + clean)) || null
  }

  /**
   * Resolve an agent-friendly symbol reference:
   *   `src/main/java/Foo.java:42`  positional
   *   `com.acme.Foo#bar` / `Foo.bar`  type + member
   *   `Foo` / `com.acme.Foo`  type only
   */
  async function resolveSymbolRef(ref) {
    const text = String(ref || '').trim()
    if (!text) return null
    const positional = /^(.*\.java):(\d+)(?::(\d+))?$/i.exec(text)
    if (positional) {
      const path = positional[1]
      const line = Number(positional[2])
      const column = Number(positional[3] || 1)
      try {
        const result = await definition({ path, line, column })
        const location = (result.locations || [])[0]
        if (location) {
          const isType = ['type', 'interface', 'enum', 'record', 'annotation'].includes(location.kind)
          return {
            type: isType ? (location.signature || location.name) : (location.container || location.name),
            member: isType ? '' : location.name,
            path: location.path || path,
            line: location.line || line,
            kind: location.kind,
            ref: text,
          }
        }
      } catch { /* fall through to the name form */ }
      // Annotation lines and other untyped positions: use the nearest member.
      try {
        const resolved = await symbolAt(path, line, column)
        if (resolved && resolved.type) {
          return {
            type: resolved.type,
            member: resolved.member || '',
            path,
            line,
            kind: resolved.member ? 'method' : 'type',
            ref: text,
          }
        }
      } catch { /* unresolved */ }
      return null
    }
    const dotted = /^([\w.$]+)[.#]([A-Za-z_$][\w$]*)(?:\/(\d+))?$/.exec(text)
    if (dotted && /^[a-z]/.test(dotted[2])) {
      const row = findTypeRow(dotted[1])
      if (!row) return null
      const members = statements.memberOfType.all(row.fqn, dotted[2])
      const wantedArity = dotted[3] === undefined ? null : Number(dotted[3])
      const member = wantedArity === null
        ? members[0]
        : (members.find(candidate => candidate.arity != null && Number(candidate.arity) === wantedArity) || members[0])
      return {
        type: row.fqn,
        member: dotted[2],
        arity: wantedArity === null ? (member && member.arity != null ? Number(member.arity) : null) : wantedArity,
        path: member ? member.path : row.path,
        line: member ? member.line : row.line,
        kind: member ? member.kind : 'method',
        ref: text,
      }
    }
    const row = findTypeRow(text)
    if (!row) return null
    return { type: row.fqn, member: '', path: row.path, line: row.line, kind: row.kind, ref: text }
  }

  async function quickOpen({ query = '', limit = 50 }) {
    const rows = statements.quickOpen.all('%' + query + '%')
    const needle = query.toLowerCase()
    const scored = rows.map(row => {
      const rel = String(row.rel)
      const lower = rel.toLowerCase()
      const name = basename(rel).toLowerCase()
      let score = 0
      if (name.startsWith(needle)) score = 3
      else if (name.includes(needle)) score = 2
      else if (lower.includes(needle)) score = 1
      return { path: row.path, rel, name: basename(rel), score }
    }).sort((a, b) => b.score - a.score || a.rel.length - b.rel.length)
    return { files: scored.slice(0, limit) }
  }

  function symbolsByName(names, limit = 40) {
    const clean = [...new Set((names || []).filter(name => typeof name === 'string' && /^[A-Za-z_$][\w$]*$/.test(name)))].slice(0, 50)
    if (clean.length === 0) return []
    const placeholders = clean.map(() => '?').join(',')
    try {
      return db.prepare(`SELECT m.name AS name, m.kind AS kind, m.signature AS signature, m.line AS line, m.col AS col,
        f.path AS path, t.fqn AS fqn FROM members m JOIN files f ON f.id = m.file_id JOIN types t ON t.id = m.type_id
        WHERE m.name IN (${placeholders}) LIMIT ?`).all(...clean, Math.max(1, Math.min(200, Number(limit) || 40)))
    } catch { return [] }
  }

  async function symbols({ query = '', limit = 40 }) {
    const types = statements.symbols.all(query + '%')
    const members = statements.memberSymbols.all(query + '%')
    const results = [
      ...types.map(row => ({ ...row, signature: row.fqn })),
      ...members.map(row => ({ ...row, signature: row.signature })),
    ].slice(0, limit)
    return { symbols: results }
  }

  function status() {
    return { stats: store.stats(), indexedAt: Number(store.getMeta('indexedAt') || 0) }
  }

  /**
   * Tests that exercise the given types/members: callers under src/test from
   * the call graph, plus the XTest/XTests naming convention.
   */
  async function testsFor({ types = [], members = [], limit = 20 }) {
    const max = Math.max(1, Math.min(100, Number(limit) || 20))
    const found = new Map()
    const isTestPath = path => /[\\/]src[\\/]test[\\/]/.test(String(path || ''))
    const add = row => { if (row && !found.has(row.fqn)) found.set(row.fqn, row) }
    const callersQuery = db.prepare(`SELECT DISTINCT t.fqn AS fqn, t.name AS name, f.path AS path, 'call' AS via
      FROM calls c JOIN owners o ON o.id = c.from_owner
      JOIN types t ON t.fqn = o.fqn JOIN files f ON f.id = t.file_id
      WHERE c.to_owner = ? LIMIT 40`)
    const callerByMember = db.prepare(`SELECT DISTINCT t.fqn AS fqn, t.name AS name, f.path AS path, 'call' AS via
      FROM calls c JOIN call_strings n ON n.id = c.name_id JOIN owners o ON o.id = c.from_owner
      JOIN types t ON t.fqn = o.fqn JOIN files f ON f.id = t.file_id
      WHERE c.to_owner = ? AND n.value = ? LIMIT 40`)
    for (const type of types) {
      const owner = ownerIdOf(type)
      if (owner >= 0) {
        for (const row of callersQuery.all(owner)) {
          if (isTestPath(row.path)) add(row)
        }
      }
      const simple = String(type).split('.').pop()
      for (const suffix of ['Test', 'Tests', 'IT']) {
        for (const row of statements.typesByName.all(simple + suffix)) {
          add({ fqn: row.fqn, name: row.name, path: row.path, via: 'name' })
        }
      }
    }
    for (const member of members || []) {
      const owner = ownerIdOf(member.type)
      if (owner < 0) continue
      for (const row of callerByMember.all(owner, member.name)) {
        if (isTestPath(row.path)) add(row)
      }
    }
    return [...found.values()].slice(0, max)
  }

  return { definition, implementations, implementationsAt, mapperAt, endpoints, everywhere, references, typeHierarchy, symbolsByName, fileSymbols, outline, readLines: readLinesCached, hover, quickOpen, symbols, searchContent, status, loadFile, callPath, resolveSymbolRef, callersOf, calleesOf, impactOf, tableImpact, configImpact, testsFor, searchDocs, flowOf, conventions, endpointImpact, springMappings, audit, parseMappings, searchAnnotations }
}
