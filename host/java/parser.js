/**
 * Declaration parser for Java: package, imports, types and their members.
 *
 * Token based, deliberately tolerant: it records what it can prove and leaves
 * the rest out instead of guessing. Method bodies are skipped, which is what
 * keeps a 10k-file repository cheap to index.
 */

import { docSummary, lex } from './lexer.js'

const MODIFIERS = new Set([
  'public', 'protected', 'private', 'static', 'final', 'abstract', 'native', 'synchronized',
  'transient', 'volatile', 'strictfp', 'default', 'sealed', 'non-sealed',
])

const TYPE_KEYWORDS = new Set(['class', 'interface', 'enum', 'record'])

function isIdent(token) {
  return token && token.t === 'id'
}

/** Join tokens into a readable type/signature string. */
function render(tokens) {
  let out = ''
  for (const token of tokens) {
    const value = token.v
    if (out === '') {
      out = value
      continue
    }
    if (/^[<[.(\]]/.test(value) || /[<[.(]$/.test(out) || value === '>' || out.endsWith('>')) {
      out += value
    } else if (value === ',' || value === ';' || value === ')' || value === ']') {
      out += value
    } else {
      out += ' ' + value
    }
  }
  return out.replace(/\s+/g, ' ').trim()
}

function splitTopLevel(tokens, separator = ',') {
  const parts = []
  let current = []
  let paren = 0
  let angle = 0
  let bracket = 0
  for (const token of tokens) {
    if (token.v === '(') paren += 1
    else if (token.v === ')') paren -= 1
    else if (token.v === '<') angle += 1
    else if (token.v === '>') angle -= 1
    else if (token.v === '[') bracket += 1
    else if (token.v === ']') bracket -= 1
    if (token.v === separator && paren === 0 && angle === 0 && bracket === 0) {
      parts.push(current)
      current = []
      continue
    }
    current.push(token)
  }
  if (current.length > 0) parts.push(current)
  return parts
}

function stripModifiers(tokens) {
  let i = 0
  while (i < tokens.length && tokens[i].t === 'kw' && MODIFIERS.has(tokens[i].v)) i += 1
  return tokens.slice(i)
}

function parseTypeName(tokens, index) {
  // "com.foo.Bar<X>" -> { text: 'com.foo.Bar', next }
  const parts = []
  let i = index
  while (i < tokens.length) {
    const token = tokens[i]
    if (token.t === 'id' || token.v === '.') {
      parts.push(token.v)
      i += 1
      continue
    }
    if (token.v === '<') {
      let depth = 0
      while (i < tokens.length) {
        if (tokens[i].v === '<') depth += 1
        else if (tokens[i].v === '>') {
          depth -= 1
          if (depth === 0) { i += 1; break }
        }
        i += 1
      }
      continue
    }
    break
  }
  const text = parts.join('').replace(/^\.+/, '')
  return { text, next: i }
}

function findMatching(tokens, index, open, close) {
  let depth = 0
  for (let i = index; i < tokens.length; i += 1) {
    if (tokens[i].v === open) depth += 1
    else if (tokens[i].v === close) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

/**
 * Parse one Java source file.
 * @param {string} text
 * @returns {{
 *   package: string,
 *   imports: Array<{target:string, isStatic:boolean, wild:boolean}>,
 *   types: Array<object>,
 *   members: Array<object>,
 * }}
 */
export function parseJava(text) {
  const tokens = lex(text)
  const result = { package: '', imports: [], types: [], members: [] }
  const typeStack = []
  let i = 0
  let depth = 0
  let methodDepth = null
  let pendingDoc = ''
  let index = 0

  const currentType = () => (typeStack.length > 0 ? typeStack[typeStack.length - 1] : null)

  const attach = (member) => {
    member.id = index
    index += 1
    result.members.push(member)
    const owner = currentType()
    if (owner) owner.type.members.push(member)
    return member
  }

  while (i < tokens.length) {
    const token = tokens[i]

    if (methodDepth !== null) {
      if (token.v === '{') depth += 1
      else if (token.v === '}') {
        depth -= 1
        if (depth < methodDepth) methodDepth = null
      }
      i += 1
      continue
    }

    if (token.t === 'doc') { pendingDoc = docSummary(token.v); i += 1; continue }
    if (token.t === 'cmt') { i += 1; continue }
    if (token.v === ';') { pendingDoc = ''; i += 1; continue }
    if (token.v === '}') {
      depth -= 1
      while (typeStack.length > 0 && depth < typeStack[typeStack.length - 1].bodyDepth) typeStack.pop()
      pendingDoc = ''
      i += 1
      continue
    }
    if (token.v === '{') { depth += 1; i += 1; continue }

    // package / import
    if (token.t === 'kw' && token.v === 'package') {
      const parsed = parseTypeName(tokens, i + 1)
      result.package = parsed.text
      i = parsed.next
      continue
    }
    if (token.t === 'kw' && token.v === 'import') {
      let j = i + 1
      let isStatic = false
      if (tokens[j] && tokens[j].v === 'static') { isStatic = true; j += 1 }
      const parsed = parseTypeName(tokens, j)
      let wild = parsed.text.endsWith('.*')
      let next = parsed.next
      if (tokens[next] && tokens[next].v === '*') { wild = true; next += 1 }
      result.imports.push({ target: parsed.text.replace(/\.\*$/, '').replace(/\.$/, ''), isStatic, wild })
      i = next
      continue
    }

    // annotations (skip, remember the name for nothing structural)
    if (token.v === '@') {
      if (tokens[i + 1] && tokens[i + 1].v === 'interface') {
        i += 2
        continue
      }
      let j = i + 1
      while (j < tokens.length && (tokens[j].t === 'id' || tokens[j].v === '.')) j += 1
      if (tokens[j] && tokens[j].v === '(') {
        const end = findMatching(tokens, j, '(', ')')
        j = end >= 0 ? end + 1 : j + 1
      }
      i = j
      continue
    }

    // modifiers
    if (token.t === 'kw' && MODIFIERS.has(token.v)) { i += 1; continue }

    // type declarations
    if (token.t === 'kw' && TYPE_KEYWORDS.has(token.v)) {
      const parsed = parseTypeDecl(tokens, i, token.v, result, typeStack, depth, pendingDoc)
      if (parsed) {
        pendingDoc = ''
        if (parsed.brace >= 0) {
          depth += 1
          typeStack.push({ bodyDepth: depth, type: parsed.type })
        }
        i = parsed.next
        continue
      }
    }

    // member: method or field
    const member = parseMember(tokens, i, depth, currentType(), pendingDoc)
    if (member) {
      const owner = currentType()
      if (owner && owner.type.kind === 'enum' && member.kind === 'field' && member.rawNameOnly) {
        member.kind = 'enumconst'
      }
      attach(member)
      pendingDoc = member.doc ? '' : ''
      if (member.kind === 'method' && member.hasBody) {
        depth += 1
        methodDepth = depth
      }
      i = member.next
      continue
    }

    i += 1
  }

  return result
}

function parseTypeDecl(tokens, start, keyword, result, typeStack, depth, doc) {
  let i = start + 1
  const owner = typeStack.length > 0 ? typeStack[typeStack.length - 1].type : null
  const nameToken = tokens[i]
  if (!isIdent(nameToken)) return null
  const name = nameToken.v
  const container = owner ? owner.fqn : ''
  const pkg = result.package || ''
  const fqn = container ? container + '.' + name : (pkg ? pkg + '.' + name : name)
  const type = {
    name,
    fqn,
    kind: keyword,
    line: nameToken.line,
    col: nameToken.col,
    container,
    package: pkg,
    extends: [],
    implements: [],
    doc: doc || '',
    members: [],
  }
  i += 1

  if (keyword === 'record' && tokens[i] && tokens[i].v === '(') {
    const end = findMatching(tokens, i, '(', ')')
    if (end >= 0) {
      const params = splitTopLevel(tokens.slice(i + 1, end))
      for (const param of params) {
        const idents = param.filter(token => token.t === 'id')
        if (idents.length >= 2) {
          const paramName = idents[idents.length - 1]
          const paramType = render(param.slice(0, param.indexOf(paramName)))
          type.members.push({
            id: -1,
            kind: 'field',
            name: paramName.v,
            type: paramType,
            line: paramName.line,
            col: paramName.col,
            arity: null,
            signature: paramType + ' ' + paramName.v,
            modifiers: 'record component',
            doc: '',
            owner: fqn,
          })
        }
      }
      i = end + 1
    }
  }

  // extends / implements / permits lists until the body brace
  let brace = -1
  while (i < tokens.length) {
    const token = tokens[i]
    if (token.v === '{') { brace = i; break }
    if (token.v === ';') { break }
    if (token.t === 'kw' && (token.v === 'extends' || token.v === 'implements' || token.v === 'permits')) {
      const keywordName = token.v
      i += 1
      const names = []
      while (i < tokens.length && tokens[i].v !== '{' && tokens[i].v !== ';') {
        if (tokens[i].t === 'id' || tokens[i].v === '.' || tokens[i].v === '<' || tokens[i].v === '>' || tokens[i].v === ',' || tokens[i].v === '?' || tokens[i].v === '[' || tokens[i].v === ']') {
          if (tokens[i].t === 'id') {
            // capture a qualified name, ignoring generic arguments
            const parsed = parseTypeName(tokens, i)
            names.push(parsed.text)
            i = parsed.next
            continue
          }
          i += 1
          continue
        }
        break
      }
      if (keywordName === 'extends') type.extends.push(...names.filter(Boolean))
      if (keywordName === 'implements') type.implements.push(...names.filter(Boolean))
      continue
    }
    i += 1
  }

  result.types.push(type)
  return { type, brace, next: brace >= 0 ? brace + 1 : i }
}

function parseMember(tokens, start, depth, currentType, doc) {
  // Enum constants come before any member: IDENT [ "(" args ")" ] [ "{" body "}" ] ","|";"
  if (currentType && currentType.type.kind === 'enum' && tokens[start] && tokens[start].t === 'id') {
    const nameToken = tokens[start]
    let j = start + 1
    let arity = 0
    if (tokens[j] && tokens[j].v === '(') {
      const close = findMatching(tokens, j, '(', ')')
      if (close < 0) return null
      arity = splitTopLevel(tokens.slice(j + 1, close)).length
      j = close + 1
    }
    if (tokens[j] && tokens[j].v === '{') {
      const close = findMatching(tokens, j, '{', '}')
      j = close >= 0 ? close + 1 : j
    }
    if (tokens[j] && (tokens[j].v === ',' || tokens[j].v === ';')) {
      const terminator = tokens[j].v
      return {
        kind: 'enumconst',
        name: nameToken.v,
        owner: currentType.type.fqn,
        type: currentType.type.name,
        returnType: currentType.type.name,
        params: [],
        arity,
        line: nameToken.line,
        col: nameToken.col,
        modifiers: '',
        signature: nameToken.v + (arity > 0 ? '(' + arity + ' args)' : ''),
        doc: doc || '',
        next: terminator === ',' ? j + 1 : j + 1,
      }
    }
  }

  // Scan the declaration header: stop at ';', '{', '=' (field) or '(' (method).
  let i = start
  let paren = 0
  let angle = 0
  let header = []
  let sawParen = -1

  while (i < tokens.length) {
    const token = tokens[i]
    if (token.v === '(' && angle === 0 && paren === 0) { sawParen = i; break }
    if (token.v === '<') angle += 1
    else if (token.v === '>') angle = Math.max(0, angle - 1)
    if (angle === 0 && (token.v === ';' || token.v === '{' || token.v === '=' || token.v === '}')) break
    header.push(token)
    i += 1
  }

  if (sawParen >= 0) {
    const nameToken = tokens[sawParen - 1]
    if (!nameToken || nameToken.t !== 'id') return null
    const close = findMatching(tokens, sawParen, '(', ')')
    if (close < 0) return null
    const paramsRaw = splitTopLevel(tokens.slice(sawParen + 1, close))
    const params = []
    for (const raw of paramsRaw) {
      const cleaned = raw.filter(token => token.v !== 'final' && token.v !== '@')
      const idents = cleaned.filter(token => token.t === 'id')
      if (idents.length === 0) continue
      const paramName = idents[idents.length - 1]
      const paramType = render(cleaned.slice(0, cleaned.indexOf(paramName)))
      params.push({ name: paramName.v, type: paramType })
    }
    const prefix = header.slice(0, header.indexOf(nameToken))
    const returnType = render(stripModifiers(prefix))
    const modifiers = header.filter(token => token.t === 'kw' && MODIFIERS.has(token.v)).map(token => token.v).join(' ')
    // Skip throws and find the body or ';'
    let j = close + 1
    while (j < tokens.length && tokens[j].v !== '{' && tokens[j].v !== ';') j += 1
    const hasBody = j < tokens.length && tokens[j].v === '{'
    const signature = (returnType ? returnType + ' ' : '') + nameToken.v + '(' + params.map(param => param.type + ' ' + param.name).join(', ') + ')'
    return {
      kind: 'method',
      name: nameToken.v,
      owner: currentType ? currentType.type.fqn : '',
      returnType,
      params,
      arity: params.length,
      line: nameToken.line,
      col: nameToken.col,
      modifiers,
      signature,
      doc: doc || '',
      hasBody,
      next: hasBody ? j + 1 : (j < tokens.length ? j + 1 : j),
    }
  }

  // Field or enum constant: the name is the last identifier before '=' / ';' / ','
  let j = i
  if (tokens[j] && tokens[j].v === '=') {
    // field with initializer: name is the last identifier in the header
    const idents = header.filter(token => token.t === 'id')
    const nameToken = idents[idents.length - 1]
    if (!nameToken) return null
    const typeTokens = stripModifiers(header.slice(0, header.indexOf(nameToken)))
    const type = render(typeTokens)
    const modifiers = header.filter(token => token.t === 'kw' && MODIFIERS.has(token.v)).map(token => token.v).join(' ')
    let end = j + 1
    let paren = 0
    let brace = 0
    while (end < tokens.length) {
      const token = tokens[end]
      if (token.v === '(') paren += 1
      else if (token.v === ')') paren -= 1
      else if (token.v === '{') brace += 1
      else if (token.v === '}') { if (brace > 0) brace -= 1; else break }
      else if (token.v === ';' && paren === 0 && brace === 0) break
      end += 1
    }
    return {
      kind: 'field',
      name: nameToken.v,
      owner: currentType ? currentType.type.fqn : '',
      type,
      returnType: type,
      params: [],
      arity: null,
      line: nameToken.line,
      col: nameToken.col,
      modifiers,
      signature: (type ? type + ' ' : '') + nameToken.v,
      doc: doc || '',
      rawNameOnly: header.length === 1,
      next: Math.min(end + 1, tokens.length),
    }
  }

  if (tokens[j] && tokens[j].v === ';') {
    const idents = header.filter(token => token.t === 'id')
    if (idents.length === 0) return null
    // enum constant: only one identifier and the owner is an enum
    if (currentType && currentType.type.kind === 'enum' && idents.length === 1) {
      const nameToken = idents[0]
      return {
        kind: 'enumconst',
        name: nameToken.v,
        owner: currentType.type.fqn,
        type: currentType.type.name,
        returnType: currentType.type.name,
        params: [],
        arity: null,
        line: nameToken.line,
        col: nameToken.col,
        modifiers: '',
        signature: nameToken.v,
        doc: doc || '',
        next: j + 1,
      }
    }
    const nameToken = idents[idents.length - 1]
    const type = render(stripModifiers(header.slice(0, header.indexOf(nameToken))))
    const modifiers = header.filter(token => token.t === 'kw' && MODIFIERS.has(token.v)).map(token => token.v).join(' ')
    return {
      kind: 'field',
      name: nameToken.v,
      owner: currentType ? currentType.type.fqn : '',
      type,
      returnType: type,
      params: [],
      arity: null,
      line: nameToken.line,
      col: nameToken.col,
      modifiers,
      signature: (type ? type + ' ' : '') + nameToken.v,
      doc: doc || '',
      rawNameOnly: header.length === 1,
      next: j + 1,
    }
  }

  return null
}
