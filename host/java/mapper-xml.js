/**
 * Minimal MyBatis mapper XML reader: the mapper namespace and every statement
 * id with its exact source position. Attribute order and line breaks inside a
 * tag are tolerated; malformed XML simply yields fewer entries.
 */

function lineStarts(text) {
  const starts = [0]
  for (let i = 0; i < text.length; i += 1) if (text[i] === '\n') starts.push(i + 1)
  return starts
}

function position(starts, offset) {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (starts[mid] <= offset) low = mid
    else high = mid - 1
  }
  return { line: low + 1, col: offset - starts[low] + 1 }
}

function attribute(text, tagStart, tagEnd, name) {
  const slice = text.slice(tagStart, tagEnd)
  const pattern = new RegExp('\\b' + name + '\\s*=\\s*(["\'])([^"\']*)\\1')
  const match = pattern.exec(slice)
  if (!match) return null
  const value = match[2]
  const valueOffset = tagStart + match.index + match[0].length - value.length - 1
  return { value, offset: valueOffset }
}

function tagEnd(text, start) {
  let quote = null
  for (let i = start; i < text.length; i += 1) {
    const c = text[i]
    if (quote) {
      if (c === quote) quote = null
      continue
    }
    if (c === '"' || c === "'") { quote = c; continue }
    if (c === '>') return i
  }
  return -1
}

const STATEMENT_TAGS = ['select', 'insert', 'update', 'delete', 'sql', 'resultMap']

const TABLE_PATTERN = /\b(?:from|join|into|update|delete\s+from)\s+([`"[]?)([A-Za-z0-9_$][\w.${}]*)\1?/gi

/** `${schema}.t_order` -> t_order; `t_order_${suffix}` and `${table}` stay unresolved. */
function dynamicTableName(value) {
  const parts = String(value).split('.')
  const literals = []
  for (const part of parts) {
    if (!part.includes('${')) {
      if (part) literals.push(part)
      continue
    }
    // A segment that is only a placeholder carries no literal name; a mixed
    // segment (`t_order_${x}`) is too ambiguous to guess.
    if (!/^\$\{[^}]*\}$/.test(part)) return ''
  }
  return literals.length > 0 ? literals[literals.length - 1].toLowerCase() : ''
}

function normalizeTable(name) {
  let value = String(name || '').trim()
  value = value.replace(/^[`"[]+/, '').replace(/[`"\]]+$/, '')
  if (!value || value.includes('#{')) return ''
  if (value.includes('${')) return dynamicTableName(value)
  // Schema-qualified names keep only the last segment: `shop.order` -> `order`.
  const dot = value.lastIndexOf('.')
  if (dot >= 0) value = value.slice(dot + 1)
  return value.toLowerCase()
}

/** Tables referenced by one SQL statement body, de-duplicated. */
export function tablesInSql(body) {
  const found = new Map()
  TABLE_PATTERN.lastIndex = 0
  let match
  while ((match = TABLE_PATTERN.exec(body)) !== null) {
    const name = normalizeTable(match[2])
    if (!name || found.has(name)) continue
    found.set(name, match.index)
  }
  return [...found.keys()]
}

const tablesIn = tablesInSql

/**
 * @param {string} text
 * @returns {{namespace:string, namespacePosition:{line:number,col:number}|null, statements:Array<{id:string, kind:string, line:number, col:number, tables:string[]}>}}
 */
export function parseMapperXml(text) {
  const starts = lineStarts(text)
  const result = { namespace: '', namespacePosition: null, statements: [], fragments: [] }
  const mapper = /<mapper\b/gi.exec(text)
  if (!mapper) return result
  const mapperEnd = tagEnd(text, mapper.index)
  if (mapperEnd < 0) return result
  const namespace = attribute(text, mapper.index + mapper[0].length, mapperEnd, 'namespace')
  if (namespace) {
    result.namespace = namespace.value
    result.namespacePosition = position(starts, namespace.offset)
  }
  const raw = []
  for (const tag of STATEMENT_TAGS) {
    const pattern = new RegExp('<' + tag + '\\b', 'gi')
    let match
    while ((match = pattern.exec(text)) !== null) {
      const end = tagEnd(text, match.index)
      if (end < 0) break
      const id = attribute(text, match.index + match[0].length, end, 'id')
      if (id) {
        // Statement body: up to the matching close tag. `<select ... />` has none.
        let body = ''
        if (text[end - 1] !== '/') {
          const close = text.toLowerCase().indexOf('</' + tag, end + 1)
          if (close > 0) body = text.slice(end + 1, close)
        }
        raw.push({ id: id.value, kind: tag, body, ...position(starts, id.offset) })
      }
      pattern.lastIndex = end
    }
  }

  // <sql> fragments can carry FROM/JOIN clauses; a statement that includes one
  // via <include refid="..."> inherits its tables.
  const fragments = new Map()
  for (const statement of raw) {
    if (statement.kind === 'sql') fragments.set(statement.id, statement.body)
  }
  const INCLUDE = /<include\b[^>]*\brefid\s*=\s*["']([^"']+)["'][^>]*>/gi
  const tablesWithIncludes = (body, depth = 0) => {
    const tables = tablesInSql(body)
    if (depth > 3) return tables
    for (const match of String(body).matchAll(INCLUDE)) {
      const ref = match[1].trim().split('.').pop()
      const fragment = fragments.get(ref)
      if (!fragment) continue
      for (const table of tablesWithIncludes(fragment, depth + 1)) {
        if (!tables.includes(table)) tables.push(table)
      }
    }
    return tables
  }

  for (const statement of raw) {
    const includes = [...String(statement.body).matchAll(INCLUDE)].map(match => match[1].trim())
    const record = {
      id: statement.id,
      kind: statement.kind,
      tables: tablesWithIncludes(statement.body),
      includes,
      line: statement.line,
      col: statement.col,
    }
    // Fragments are indexed by (namespace, id) at build time so a statement in
    // one mapper file can inherit tables from an `<sql>` fragment in another
    // file of the same namespace (or a fully qualified `namespace.id`).
    if (statement.kind === 'sql') result.fragments.push(record)
    result.statements.push(record)
  }
  return result
}
