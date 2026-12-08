/**
 * Tokenizer shared by the documentation index and its queries.
 *
 * Latin identifiers are lower-cased and split on camelCase/underscores; CJK runs
 * are expanded into overlapping bigrams (plus single characters for one-char
 * runs), which is what makes "退款" match inside "计算退款金额" without a
 * language model. FTS5's own tokenizers cannot do this: unicode61 keeps a whole
 * Chinese run as one token, and trigram needs three characters.
 */

const CJK = '\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff'

export function tokenize(text) {
  const source = String(text || '')
  const out = []
  const pattern = new RegExp(`([A-Za-z][A-Za-z0-9_]*)|([0-9]+)|([${CJK}]+)`, 'g')
  let match
  while ((match = pattern.exec(source)) !== null) {
    if (match[1]) {
      const word = match[1]
      out.push(word.toLowerCase())
      const parts = word.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[\s_]+/).filter(Boolean)
      for (const part of parts) {
        const lower = part.toLowerCase()
        if (lower !== word.toLowerCase()) out.push(lower)
      }
    } else if (match[2]) {
      out.push(match[2])
    } else if (match[3]) {
      const run = match[3]
      if (run.length === 1) out.push(run)
      for (let i = 0; i + 1 < run.length; i += 1) out.push(run.slice(i, i + 2))
    }
  }
  return [...new Set(out)]
}

/** FTS5 MATCH expression: every token must appear, phrases quoted. */
export function matchExpression(tokens, operator = 'AND') {
  return tokens.map(token => '"' + token.replace(/"/g, '') + '"').join(' ' + operator + ' ')
}
