/**
 * Config file readers: flatten `application*.yml` / `application*.properties`
 * into dotted keys with line numbers. Deliberately small — it understands the
 * shapes Spring Boot configs actually use (nested maps, lists, quoted values,
 * multi-line scalars, comments) and ignores everything it cannot prove.
 */

/** `application-prod.yml` -> `prod`; `application.yml` -> `''`. */
export function profileOf(fileName) {
  const base = String(fileName || '').split(/[\\/]/).pop() || ''
  const match = /^(?:application|bootstrap)(?:-([\w.-]+))?\.(ya?ml|properties)$/i.exec(base)
  return match ? (match[1] || '') : ''
}

export function isConfigFile(path) {
  const base = String(path || '').split(/[\\/]/).pop() || ''
  return /^(?:application|bootstrap)(?:-[\w.-]+)?\.(ya?ml|properties)$/i.test(base)
}

function stripComment(line) {
  let quote = null
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i]
    if (quote) {
      if (c === quote) quote = null
      continue
    }
    if (c === '"' || c === "'") { quote = c; continue }
    if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i)
  }
  return line
}

function unquote(value) {
  const text = String(value || '').trim()
  if (text.length >= 2 && ((text[0] === '"' && text.endsWith('"')) || (text[0] === "'" && text.endsWith("'")))) {
    return text.slice(1, -1)
  }
  return text
}

/** `key: value` / `key:` at one indentation level. */
function splitPair(text) {
  const match = /^([^:=]+?)\s*[:=]\s*(.*)$/.exec(text)
  if (!match) return null
  const key = unquote(match[1])
  if (!key) return null
  return { key, value: match[2] }
}

export function parseProperties(text) {
  const rows = []
  const lines = String(text || '').split(/\r\n|\r|\n/)
  let buffer = ''
  let startLine = 0
  const flush = () => {
    if (!buffer) return
    const split = splitPair(buffer.trim())
    if (split) rows.push({ key: split.key.trim(), value: unquote(split.value), line: startLine, kind: 'properties' })
    buffer = ''
    startLine = 0
  }
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i]
    if (!buffer && (raw.trim() === '' || /^\s*[#!]/.test(raw))) continue
    if (buffer) buffer += raw.trim()
    else {
      buffer = raw
      startLine = i + 1
    }
    if (buffer.trimEnd().endsWith('\\')) {
      buffer = buffer.trimEnd().slice(0, -1)
      continue
    }
    flush()
  }
  flush()
  return rows
}

export function parseYaml(text) {
  const rows = []
  const lines = String(text || '').split(/\r\n|\r|\n/)
  /** Stack of [indent, key] for the keys currently open. */
  const stack = []
  let blockIndent = -1

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i]
    if (raw.trim() === '') continue
    const indent = raw.length - raw.trimStart().length
    const line = stripComment(raw.trim())
    if (line.trim() === '') continue

    if (blockIndent >= 0) {
      // Inside a `|` / `>` scalar: skip until the indentation drops back.
      if (indent > blockIndent) continue
      blockIndent = -1
    }

    if (/^-\s+/.test(line) || line === '-') {
      const parent = stack.length > 0 ? stack[stack.length - 1][1] : ''
      const rest = line.replace(/^-\s*/, '')
      const pair = /^([\w.-]+)\s*:\s*(.*)$/.exec(rest)
      if (pair) {
        const key = parent ? parent + '.' + pair[1] : pair[1]
        if (pair[2] === '' || pair[2] === '|' || pair[2] === '>') {
          stack.push([indent, key])
          if (pair[2] === '|' || pair[2] === '>') blockIndent = indent
          continue
        }
        rows.push({ key, value: unquote(pair[2]), line: i + 1, kind: 'yaml' })
        continue
      }
      if (rest !== '' && parent) rows.push({ key: parent, value: unquote(rest), line: i + 1, kind: 'yaml' })
      continue
    }

    const pair = splitPair(line)
    if (!pair) continue
    while (stack.length > 0 && stack[stack.length - 1][0] >= indent) stack.pop()
    const fullKey = stack.length > 0 ? stack[stack.length - 1][1] + '.' + pair.key : pair.key
    const value = pair.value.trim()
    if (value === '' || value === '|' || value === '>') {
      stack.push([indent, fullKey])
      if (value === '|' || value === '>') blockIndent = indent
      continue
    }
    if (value.startsWith('&') || value.startsWith('*')) continue
    rows.push({ key: fullKey, value: unquote(value), line: i + 1, kind: 'yaml' })
  }
  return rows
}

export function parseConfigFile(path, text) {
  return /\.properties$/i.test(path) ? parseProperties(text) : parseYaml(text)
}
