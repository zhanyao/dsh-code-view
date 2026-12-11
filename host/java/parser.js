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

/** MyBatis annotation statements that carry SQL instead of an XML statement. */
const SQL_ANNOTATIONS = new Set(['Select', 'Insert', 'Update', 'Delete'])

const PRIMITIVES = new Set(['boolean', 'byte', 'char', 'short', 'int', 'long', 'float', 'double', 'void', 'var'])

/** `List<String>[]` -> `List`. Duplicated in the query layer on purpose (no shared module). */
function stripTypeText(value) {
  let text = String(value || '')
  text = text.replace(/<[^<>]*>/g, '')
  text = text.replace(/\[\s*\]/g, '')
  text = text.replace(/^\?+\s*(extends|super)\s+/, '')
  return text.trim()
}

function simpleTypeText(value) {
  const text = stripTypeText(value)
  const index = text.lastIndexOf('.')
  return index >= 0 ? text.slice(index + 1) : text
}

function isIdent(token) {
  return token && token.t === 'id'
}

/** Number of top-level arguments of the call whose `(` sits at openIndex. */
function arityAt(tokens, openIndex) {
  let depth = 0
  let commas = 0
  let empty = true
  for (let i = openIndex; i < tokens.length; i += 1) {
    const value = tokens[i].v
    if (value === '(' || value === '[' || value === '{') depth += 1
    else if (value === ')' || value === ']' || value === '}') {
      depth -= 1
      if (depth === 0) break
      continue
    } else if (depth === 1 && i > openIndex) {
      if (value === ',') commas += 1
      else empty = false
    }
  }
  return empty ? 0 : commas + 1
}

/**
 * `Type name` / `List<Foo> name` at index i inside a method body.
 * Returns the declared name and the declared type text, or null.
 */
function localDeclarationAt(tokens, i, end) {
  let j = i + 1
  if (j < end && tokens[j].v === '<') {
    let depth = 0
    while (j < end) {
      if (tokens[j].v === '<') depth += 1
      else if (tokens[j].v === '>') {
        depth -= 1
        j += 1
        if (depth <= 0) break
        continue
      }
      j += 1
    }
  }
  if (j >= end) return null
  const nameToken = tokens[j]
  if (!isIdent(nameToken)) return null
  const after = tokens[j + 1]
  if (!after || !/^(=|\;|,|:|\)|\]|\{)$/.test(after.v)) return null
  const typeToken = tokens[i]
  if (typeToken.t === 'kw' && !PRIMITIVES.has(typeToken.v)) return null
  return { name: nameToken.v, type: typeToken.v, next: j }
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
  const result = { package: '', imports: [], types: [], members: [], calls: [], configRefs: [], identifiers: [] }
  // Every identifier in the file, de-duplicated: the reference search uses an
  // FTS index over these lists to skip files that cannot contain a name.
  {
    const ids = new Set()
    for (const token of tokens) {
      if (token.t !== 'id') continue
      if (token.v.length < 2 || token.v.length > 160) continue
      ids.add(token.v)
      if (ids.size >= 2000) break
    }
    result.identifiers = [...ids]
  }
  const typeStack = []
  let i = 0
  let depth = 0
  let pendingDoc = ''
  let pendingModifiers = ''
  let pendingAnnotations = []
  let pendingTableName = ''
  let pendingConfigPrefix = ''
  let pendingAnnotationSql = null; pendingConfigPrefix = ''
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

    if (token.t === 'doc') { pendingDoc = docSummary(token.v); i += 1; continue }
    if (token.t === 'cmt') { i += 1; continue }
    if (token.v === ';') { pendingDoc = ''; pendingModifiers = ''; pendingAnnotations = []; pendingTableName = ''; pendingAnnotationSql = null; pendingConfigPrefix = ''; i += 1; continue }
    if (token.v === '}') {
      depth -= 1
      while (typeStack.length > 0 && depth < typeStack[typeStack.length - 1].bodyDepth) typeStack.pop()
      pendingDoc = ''
      pendingModifiers = ''
      pendingAnnotations = []
      pendingTableName = ''; pendingAnnotationSql = null; pendingConfigPrefix = ''
      i += 1
      continue
    }
    if (token.v === '{') { depth += 1; pendingModifiers = ''; pendingAnnotations = []; pendingTableName = ''; pendingAnnotationSql = null; pendingConfigPrefix = ''; i += 1; continue }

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
      const nameParts = []
      let j = i + 1
      while (j < tokens.length && (tokens[j].t === 'id' || tokens[j].v === '.')) { nameParts.push(tokens[j].v); j += 1 }
      let argsEnd = j
      let annotationValue = ''
      let annotationSql = ''
      const simpleName = nameParts[nameParts.length - 1] || ''
      if (tokens[j] && tokens[j].v === '(') {
        const open = j
        const end = findMatching(tokens, j, '(', ')')
        argsEnd = end >= 0 ? end : j
        const strings = []
        for (let k = open + 1; k < (end >= 0 ? end : tokens.length); k += 1) {
          if (tokens[k].t === 'str') strings.push(tokens[k].v)
        }
        // @TableName("t_order") / @TableName(value = "t_order"): MyBatis-Plus
        // entity-to-table mapping, kept for BaseMapper CRUD resolution.
        if (simpleName === 'TableName' && strings.length > 0) annotationValue = strings[0]
        // @ConfigurationProperties(prefix = "app.payment"): the field names below
        // become concrete keys at index time.
        if (simpleName === 'ConfigurationProperties' && strings.length > 0) pendingConfigPrefix = strings[0]
        // @Select/@Insert/@Update/@Delete carry SQL that never appears in XML;
        // its tables feed the same table_refs table as the XML statements.
        if (SQL_ANNOTATIONS.has(simpleName) && strings.length > 0) annotationSql = strings.join(' ')
        j = end >= 0 ? end + 1 : j + 1
      }
      const annotation = nameParts.join('.')
      if (annotation) {
        pendingAnnotations.push(annotation)
        if (annotationValue) pendingTableName = annotationValue
        if (annotationSql) pendingAnnotationSql = { kind: simpleName.toLowerCase(), text: annotationSql }
        captureConfigRefs(tokens, i, argsEnd, annotation, result)
      }
      i = j
      continue
    }

    // modifiers: collected here because the member parser starts after them
    if (token.t === 'kw' && MODIFIERS.has(token.v)) {
      pendingModifiers = pendingModifiers ? pendingModifiers + ' ' + token.v : token.v
      i += 1
      continue
    }

    // type declarations
    if (token.t === 'kw' && TYPE_KEYWORDS.has(token.v)) {
      const parsed = parseTypeDecl(tokens, i, token.v, result, typeStack, depth, pendingDoc)
      if (parsed) {
        parsed.type.annotations = pendingAnnotations.slice()
        if (pendingTableName) parsed.type.tableName = pendingTableName
        if (pendingConfigPrefix) parsed.type.configPrefix = pendingConfigPrefix
        pendingDoc = ''
        pendingModifiers = ''
        pendingAnnotations = []
        pendingTableName = ''; pendingAnnotationSql = null; pendingConfigPrefix = ''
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
      member.annotations = pendingAnnotations.slice()
      if (pendingAnnotationSql) {
        member.sql = pendingAnnotationSql
        pendingAnnotationSql = null; pendingConfigPrefix = ''
      }
      if (pendingModifiers) {
        member.modifiers = (pendingModifiers + (member.modifiers ? ' ' + member.modifiers : '')).trim()
        pendingModifiers = ''
      }
      pendingAnnotations = []
      attach(member)
      pendingDoc = member.doc ? '' : ''
      if (member.kind === 'method' && member.hasBody) {
        // Scan the body instead of skipping it: call sites and local variable
        // types are what turn the declaration index into a call graph.
        const bodyStart = member.next - 1
        const bodyEnd = findMatching(tokens, bodyStart, '{', '}')
        if (bodyEnd > bodyStart) {
          scanBody(tokens, bodyStart + 1, bodyEnd, { type: owner && owner.type, method: member }, result)
          i = bodyEnd + 1
          continue
        }
      }
      i = member.next
      continue
    }

    i += 1
  }

  resolveCalls(result)
  return result
}

/**
 * Walk a method body (token range) and record call sites plus the local
 * variable types needed to guess a receiver type. Purely lexical, so it stays
 * cheap on a 10k-file repository.
 */
function scanBody(tokens, start, end, caller, result) {
  const type = caller.type
  const method = caller.method
  const fields = new Map()
  if (type && Array.isArray(type.members)) {
    for (const member of type.members) {
      if (member.kind === 'field' || member.kind === 'enumconst') fields.set(member.name, member.type || '')
    }
  }
  const locals = new Map()
  for (const param of method.params || []) {
    if (param && param.name) locals.set(param.name, { type: param.type, line: 0 })
  }

  const hintOf = (receiver) => {
    if (!receiver) return ''
    if (/^[A-Z]/.test(receiver)) return receiver
    const field = fields.get(receiver)
    if (field) return field
    const local = locals.get(receiver)
    if (local) return local.type
    return ''
  }

  for (let i = start; i < end; i += 1) {
    const token = tokens[i]
    if (token.t !== 'id') continue
    const prev = tokens[i - 1]
    const next = tokens[i + 1]

    // Environment.getProperty("key") reads a configuration key outside an
    // annotation, so record it next to @Value/@ConditionalOnProperty refs.
    if (token.v === 'getProperty' && next && next.v === '(' && tokens[i + 2] && tokens[i + 2].t === 'str') {
      const key = String(tokens[i + 2].v || '').trim()
      if (/^[A-Za-z0-9_][\w.\-[\]]*$/.test(key) && key.length <= 200) {
        const receiver = prev && prev.v === '.' && tokens[i - 2] ? tokens[i - 2].v : ''
        result.configRefs.push({
          key,
          kind: 'getProperty',
          source: receiver && receiver !== 'System' ? receiver : 'System',
          detail: '',
          line: token.line,
          col: token.col,
        })
      }
    }

    // Foo::bar and this::bar are call edges too; they are not invocations, so
    // record the reference and skip the call-with-arguments path.
    if (tokens[i - 1] && tokens[i - 1].v === ':' && tokens[i - 2] && tokens[i - 2].v === ':') {
      const owner = tokens[i - 3]
      if (owner && (owner.t === 'id' || owner.v === 'this' || owner.v === 'super')) {
        result.calls.push({
          fromType: type ? type.fqn : '',
          fromMember: method.name,
          fromLine: method.line,
          fromArity: method.arity === undefined ? null : method.arity,
          name: token.v,
          arity: null,
          kind: 'method-ref',
          line: token.line,
          col: token.col,
          receiver: owner.v,
          hint: hintOf(owner.v),
        })
        continue
      }
    }

    // `Type name` / `List<Foo> name`: remember the local's declared type.
    if (next && next.t === 'id' && (!prev || (prev.v !== '.' && prev.v !== '@'))) {
      const declaration = localDeclarationAt(tokens, i, end)
      if (declaration) {
        locals.set(declaration.name, { type: declaration.type, line: token.line })
        continue
      }
    }

    if (prev && prev.v === '@') continue

    let open = -1
    let kind = 'call'
    if (next && next.v === '(') {
      open = i + 1
    } else if (prev && prev.v === 'new' && next && next.v === '<') {
      // `new ArrayList<>(...)`
      const close = findMatching(tokens, i + 1, '<', '>')
      if (close > 0 && tokens[close + 1] && tokens[close + 1].v === '(') {
        open = close + 1
        kind = 'new'
      }
    }
    if (open < 0) continue
    if (kind === 'call' && prev && prev.v === 'new') kind = 'new'

    const close = findMatching(tokens, open, '(', ')')
    if (close < 0) continue
    // A body brace right after the parameter list means a declaration (e.g. an
    // anonymous class), never an invocation.
    if (tokens[close + 1] && tokens[close + 1].v === '{') continue

    let receiver = ''
    if (prev && prev.v === '.') {
      const before = tokens[i - 2]
      if (before && before.t === 'id') receiver = before.v
      else if (before && (before.v === 'this' || before.v === 'super')) receiver = before.v
      // chained calls (`a.b().c()`, `Optional.of(x).map(...)`) stay unresolved
      else if (before) receiver = '?'
    }

    result.calls.push({
      fromType: type ? type.fqn : '',
      fromMember: method.name,
      fromLine: method.line,
      fromArity: method.arity === undefined ? null : method.arity,
      name: token.v,
      arity: arityAt(tokens, open),
      kind,
      line: token.line,
      col: token.col,
      receiver,
      hint: hintOf(receiver),
    })
  }
}

/**
 * Second pass over the recorded call sites: turn receiver hints and imports
 * into owner FQNs. Unresolvable receivers keep an empty type plus the simple
 * name, which the query layer can still match when it is unambiguous.
 */
function resolveCalls(result) {
  if (!Array.isArray(result.calls) || result.calls.length === 0) return
  const imports = new Map()
  const staticImports = new Map()
  for (const imported of result.imports || []) {
    const target = String(imported.target || '').replace(/\.\*$/, '')
    const simple = target.split('.').pop()
    if (imported.isStatic) {
      if (!imported.wild) staticImports.set(simple, target.split('.').slice(0, -1).join('.'))
      continue
    }
    if (!imported.wild) imports.set(simple, target)
  }
  const packageName = result.package || ''
  const typesBySimple = new Map()
  for (const type of result.types || []) typesBySimple.set(type.name, type.fqn)

  const resolve = (text) => {
    const clean = simpleTypeText(text)
    if (!clean) return ''
    if (clean.includes('.')) return clean
    if (imports.has(clean)) return imports.get(clean)
    if (typesBySimple.has(clean)) return typesBySimple.get(clean)
    // Same-package types are not imported; the guess is verified by the query
    // layer, which ignores FQNs that do not exist in the index.
    return packageName ? packageName + '.' + clean : clean
  }

  for (const call of result.calls) {
    let toType = ''
    if (call.receiver === '?') {
      toType = ''
    } else if (call.kind === 'new') {
      toType = resolve(call.name)
    } else if (call.receiver === '') {
      toType = staticImports.get(call.name) || call.fromType
    } else if (call.receiver === 'this' || call.receiver === 'super') {
      toType = call.fromType
    } else if (call.hint) {
      toType = resolve(call.hint)
    }
    call.toType = toType || ''
    call.toSimple = call.hint ? simpleTypeText(call.hint) : (toType ? toType.split('.').pop() : '')
    delete call.receiver
    delete call.hint
  }
}

/**
 * Config keys referenced from annotations: `${a.b:default}` placeholders in any
 * annotation argument, `@ConfigurationProperties("a.b")` prefixes and
 * `@ConditionalOnProperty(name = "a.b")` switches.
 */
function captureConfigRefs(tokens, start, end, annotation, result) {
  const strings = []
  for (let k = start; k < end; k += 1) {
    if (tokens[k].t === 'str') strings.push(tokens[k])
  }
  if (strings.length === 0) return
  const at = tokens[start]
  const push = (key, kind, detail) => {
    const text = String(key || '').trim()
    if (!text || text.length > 200) return
    result.configRefs.push({ key: text, kind, source: annotation, detail: detail || '', line: at.line, col: at.col })
  }
  if (annotation.endsWith('ConfigurationProperties')) {
    push(strings[0].v, 'prefix', '')
    return
  }
  if (annotation.endsWith('ConditionalOnProperty')) {
    for (const token of strings) {
      if (/^[A-Za-z][\w.-]*\.[\w.-]+$/.test(token.v)) { push(token.v, 'condition', ''); break }
    }
    return
  }
  // Config keys only: `${a.b:default}`. Javadoc-style `{@link Foo}` inside a
  // string must not look like a key, hence the restricted character set.
  const pattern = /\$\{([A-Za-z0-9_][\w.\-[\]]*)(?::([^}]*))?\}/g
  for (const token of strings) {
    pattern.lastIndex = 0
    let match
    while ((match = pattern.exec(token.v)) !== null) push(match[1], 'value', match[2] || '')
  }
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
    superRaw: [],
    tableName: '',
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
            const start = i
            const parsed = parseTypeName(tokens, i)
            names.push(parsed.text)
            // Keep the raw form too: `BaseMapper<Order>` carries the entity that
            // the Java-side list intentionally drops.
            const raw = tokens.slice(start, parsed.next).map(token => token.v).join('')
            if (raw) type.superRaw.push({ keyword: keywordName, raw })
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
