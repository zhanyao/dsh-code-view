/**
 * A small Java lexer: enough structure for declarations, highlighting and
 * "is this offset inside a comment/string" checks. It is not a full compiler.
 */

const KEYWORDS = new Set([
  'abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const',
  'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'final', 'finally', 'float',
  'for', 'goto', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'long', 'native',
  'new', 'package', 'private', 'protected', 'public', 'return', 'short', 'static', 'strictfp',
  'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient', 'try', 'void',
  'volatile', 'while', 'true', 'false', 'null', 'record', 'sealed', 'permits', 'yield', 'var',
  'non-sealed',
])

const ID_START = /[A-Za-z_$]/
const ID_PART = /[A-Za-z0-9_$]/

/**
 * Tokenize Java source.
 * @param {string} text
 * @returns {Array<{t:string, v:string, line:number, col:number}>} tokens without whitespace.
 */
export function lex(text) {
  const tokens = []
  const n = text.length
  let i = 0
  let line = 1
  let col = 1

  const push = (t, v, startLine, startCol) => tokens.push({ t, v, line: startLine, col: startCol })

  while (i < n) {
    const c = text[i]

    if (c === '\n') { line += 1; col = 1; i += 1; continue }
    if (c === '\r') { i += 1; continue }
    if (c === ' ' || c === '\t' || c === '\f') { col += 1; i += 1; continue }

    if (c === '/' && text[i + 1] === '/') {
      const startLine = line
      const startCol = col
      let value = ''
      i += 2; col += 2
      while (i < n && text[i] !== '\n') { value += text[i]; i += 1; col += 1 }
      push('cmt', value, startLine, startCol)
      continue
    }

    if (c === '/' && text[i + 1] === '*') {
      const startLine = line
      const startCol = col
      const doc = text[i + 2] === '*'
      let value = ''
      i += 2; col += 2
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') { line += 1; col = 1 } else col += 1
        value += text[i]
        i += 1
      }
      i += 2; col += 2
      push(doc ? 'doc' : 'cmt', value, startLine, startCol)
      continue
    }

    if (c === '"' && text.startsWith('"""', i)) {
      const startLine = line
      const startCol = col
      let value = ''
      i += 3; col += 3
      while (i < n && !text.startsWith('"""', i)) {
        if (text[i] === '\n') { line += 1; col = 1 } else col += 1
        value += text[i]
        i += 1
      }
      i += 3; col += 3
      push('str', value, startLine, startCol)
      continue
    }

    if (c === '"' || c === "'") {
      const quote = c
      const startLine = line
      const startCol = col
      let value = ''
      i += 1; col += 1
      while (i < n && text[i] !== quote) {
        if (text[i] === '\\') {
          value += text[i]
          i += 1; col += 1
          if (i < n) { value += text[i]; i += 1; col += 1 }
          continue
        }
        if (text[i] === '\n') break
        value += text[i]
        i += 1; col += 1
      }
      i += 1; col += 1
      push(quote === '"' ? 'str' : 'chr', value, startLine, startCol)
      continue
    }

    if (ID_START.test(c)) {
      const startLine = line
      const startCol = col
      let value = ''
      while (i < n && ID_PART.test(text[i])) { value += text[i]; i += 1; col += 1 }
      push(KEYWORDS.has(value) ? 'kw' : 'id', value, startLine, startCol)
      continue
    }

    if (c >= '0' && c <= '9') {
      const startLine = line
      const startCol = col
      let value = ''
      while (i < n && /[0-9A-Fa-fxX._lLfFdDpPeE+-]/.test(text[i])) {
        // Stop before `+`/`-` that is not part of an exponent suffix.
        if ((text[i] === '+' || text[i] === '-') && !/[eEpP]/.test(text[i - 1])) break
        value += text[i]; i += 1; col += 1
      }
      push('num', value, startLine, startCol)
      continue
    }

    push('sym', c, line, col)
    i += 1; col += 1
  }

  return tokens
}

/** First paragraph of a javadoc body, with leading `*` stripped. */
export function docSummary(doc) {
  if (!doc) return ''
  const lines = doc.split(/\r?\n/).map(part => part.replace(/^\s*\*?\s?/, '').trim())
  const paragraph = []
  for (const part of lines) {
    if (part === '') {
      if (paragraph.length > 0) break
      continue
    }
    if (/^@\w+/.test(part)) break
    paragraph.push(part)
  }
  return paragraph.join(' ').slice(0, 400)
}
