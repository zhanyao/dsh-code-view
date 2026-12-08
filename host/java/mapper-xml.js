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

const TABLE_PATTERN = /\b(?:from|join|into|update|delete\s+from)\s+([`"[]?)([A-Za-z_][\w.$]*)\1?/gi

function normalizeTable(name) {
  let value = String(name || '').trim()
  value = value.replace(/^[`"[]+/, '').replace(/[`"\]]+$/, '')
  if (!value || value.includes('${') || value.includes('#{')) return ''
  // Schema-qualified names keep only the last segment: `shop.order` -> `order`.
  const dot = value.lastIndexOf('.')
  if (dot >= 0) value = value.slice(dot + 1)
  return value.toLowerCase()
}

/** Tables referenced by one SQL statement body, de-duplicated. */
function tablesIn(body) {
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

/**
 * @param {string} text
 * @returns {{namespace:string, namespacePosition:{line:number,col:number}|null, statements:Array<{id:string, kind:string, line:number, col:number, tables:string[]}>}}
 */
export function parseMapperXml(text) {
  const starts = lineStarts(text)
  const result = { namespace: '', namespacePosition: null, statements: [] }
  const mapper = /<mapper\b/gi.exec(text)
  if (!mapper) return result
  const mapperEnd = tagEnd(text, mapper.index)
  if (mapperEnd < 0) return result
  const namespace = attribute(text, mapper.index + mapper[0].length, mapperEnd, 'namespace')
  if (namespace) {
    result.namespace = namespace.value
    result.namespacePosition = position(starts, namespace.offset)
  }
  for (const tag of STATEMENT_TAGS) {
    const pattern = new RegExp('<' + tag + '\\b', 'gi')
    let match
    while ((match = pattern.exec(text)) !== null) {
      const end = tagEnd(text, match.index)
      if (end < 0) break
      const id = attribute(text, match.index + match[0].length, end, 'id')
      if (id) {
        // Statement body: up to the matching close tag. `<select ... />` has none.
        let tables = []
        if (text[end - 1] !== '/') {
          const close = text.toLowerCase().indexOf('</' + tag, end + 1)
          if (close > 0) tables = tablesIn(text.slice(end + 1, close))
        }
        result.statements.push({ id: id.value, kind: tag, tables, ...position(starts, id.offset) })
      }
      pattern.lastIndex = end
    }
  }
  return result
}
