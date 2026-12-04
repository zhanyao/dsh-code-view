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

const CACHE_LIMIT = 40
const cache = new Map()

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
  }

  async function loadFile(path) {
    const stat = await fs.stat(path)
    const cached = cache.get(path)
    if (cached && cached.mtime === stat.mtimeMs && cached.size === stat.size) return cached
    const text = decode(await fs.readFile(path))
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
      new RegExp(`\\b([A-Z][\\w$.<>\\[\\]]*)\\s+${escaped}\\b(?=\\s*[=;,)\\s])`, 'g'),
      new RegExp(`\\b([A-Z][\\w$.<>\\[\\]]*)\\s+${escaped}\\b(?=\\s*:)`, 'g'),
    ]
    for (let i = 0; i < beforeLine && i < file.lines.length; i += 1) {
      const lineText = file.lines[i]
      for (const pattern of patterns) {
        pattern.lastIndex = 0
        const match = pattern.exec(lineText)
        if (match) {
          results.push({ type: match[1], line: i + 1, col: match.index + match[0].length - name.length + 1 })
          break
        }
      }
    }
    return results
  }

  function receiverType(receiverToken, file, line, owner) {
    const name = receiverToken.v
    if (/^[A-Z]/.test(name)) {
      return resolveTypeByName(name, file)
    }
    const fields = owner && Array.isArray(owner.members) ? owner.members : []
    const memberField = fields.find(member => member.kind === 'field' && member.name === name)
    if (memberField) return resolveTypeByName(memberField.type, file)
    const locals = localDeclarations(file, name, line)
    if (locals.length > 0) return resolveTypeByName(locals[locals.length - 1].type, file)
    return null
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
    const callArity = arity === undefined ? countArgs(file.tokens, index) : arity

    const candidates = []
    const loc = (row, confidence) => candidates.push(memberLocation(row, confidence))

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
      const targetTypeRow = (receiverName === 'this' || receiverName === 'super') ? ownerRow : receiverType(receiver, file, line, owner)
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

  async function outline({ path }) {
    if (/\.(ya?ml|json|md|markdown|sql)$/i.test(path)) {
      const text = decode(await fs.readFile(path))
      const items = documentOutline(path, text)
      const types = items.length > 0
        ? [{ name: basename(path), fqn: basename(path), kind: 'doc', line: 1, col: 1, container: '', children: items }]
        : []
      return { package: '', types, imports: [] }
    }
    const file = await loadFile(path)
    const types = file.parsed.types.map(type => ({
      name: type.name,
      fqn: type.fqn,
      kind: type.kind,
      line: type.line,
      col: type.col,
      container: type.container,
      children: file.parsed.members
        .filter(member => member.owner === type.fqn)
        .map(member => ({ name: member.name, kind: member.kind, line: member.line, col: member.col, signature: member.signature })),
    }))
    return { package: file.parsed.package, types, imports: file.parsed.imports }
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
      return {
        signature: memberRow.signature,
        doc: memberRow.doc || '',
        kind: memberRow.kind,
        name: memberRow.name,
        owner: location.container,
      }
    }
    const typeRow = db.prepare('SELECT * FROM types WHERE file_id = (SELECT id FROM files WHERE path = ?) AND line = ? LIMIT 3')
      .get(location.path, location.line)
    if (typeRow) return { signature: typeRow.fqn + ' (' + typeRow.kind + ')', doc: typeRow.doc || '', kind: typeRow.kind, name: typeRow.name }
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
        const receiverRow = receiverType(file.tokens[index - 2], file, line, owner)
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
  /** Plain-text search across indexed Java and mapper XML files. */
  async function searchContent({ query, caseSensitive = false, limit = 300 }) {
    const needleRaw = String(query || '')
    if (needleRaw.length < 2) return { groups: [], truncated: false, scanned: 0 }
    const needle = caseSensitive ? needleRaw : needleRaw.toLowerCase()
    const cap = Math.max(1, Math.min(2000, Number(limit) || 300))
    const groups = []
    let total = 0
    let truncated = false
    let scanned = 0
    const visit = async row => {
      if (total >= cap) { truncated = true; return }
      let content
      try { content = decode(await fs.readFile(row.path)) } catch { return }
      if (content.includes('\u0000')) return
      scanned += 1
      const lines = content.split(/\r\n|\r|\n/)
      const matches = []
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]
        const hay = caseSensitive ? line : line.toLowerCase()
        let from = 0
        while (total + matches.length < cap) {
          const at = hay.indexOf(needle, from)
          if (at < 0) break
          matches.push({ line: i + 1, col: at + 1, preview: line.trim().slice(0, 200) })
          from = at + Math.max(1, needle.length)
        }
        if (total + matches.length >= cap) { truncated = true; break }
      }
      total += matches.length
      if (matches.length) groups.push({ path: row.path, name: basename(row.path), matches })
    }
    for (const row of statements.filePaths.all()) {
      await visit(row)
      if (total >= cap) break
    }
    if (total < cap) {
      for (const row of store.statements.allXmlFiles.all()) {
        await visit(row)
        if (total >= cap) break
      }
    }
    return { groups, truncated, scanned }
  }
  async function references({ path, line, column, limit = 800 }) {
    const file = await loadFile(path)
    const index = tokenIndexAt(file.tokens, line, column)
    if (index < 0) return { symbol: '', groups: [], truncated: false }
    const name = file.tokens[index].v
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const probe = new RegExp('\\b' + escaped + '\\b')
    const files = statements.filePaths.all()
    const groups = []
    let total = 0
    let truncated = false
    const CONCURRENCY = 24
    const linePattern = new RegExp('\\b' + escaped + '\\b', 'g')
    for (let offset = 0; offset < files.length && total < limit; offset += CONCURRENCY) {
      const batch = files.slice(offset, offset + CONCURRENCY)
      const texts = await Promise.all(batch.map(async row => {
        try {
          const text = decode(await fs.readFile(row.path))
          return probe.test(text) ? text : null
        } catch {
          return null
        }
      }))
      for (let k = 0; k < batch.length; k += 1) {
        if (total >= limit) { truncated = true; break }
        const text = texts[k]
        if (!text) continue
        const textLines = text.split(/\r\n|\r|\n/)
        const matches = []
        for (let i = 0; i < textLines.length; i += 1) {
          linePattern.lastIndex = 0
          let match
          while ((match = linePattern.exec(textLines[i])) !== null) {
            const trimmed = textLines[i].trim()
            const comment = trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')
            matches.push({ line: i + 1, column: match.index + 1, preview: trimmed.slice(0, 200), inComment: comment })
            total += 1
            if (total >= limit) { truncated = true; break }
          }
          if (total >= limit) break
        }
        if (matches.length > 0) groups.push({ path: batch[k].path, name: basename(batch[k].path), matches })
      }
    }
    return { symbol: name, groups, truncated }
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

  return { definition, implementations, implementationsAt, mapperAt, references, outline, hover, quickOpen, symbols, searchContent, status, loadFile }
}
