/**
 * One-call review of the working tree.
 *
 * Combines what the plugin already knows: git status/hunks, the index (symbols,
 * call graph, endpoints, config, mapper tables) and the previous HEAD version of
 * each changed file. The output is a compact brief: what changed, which symbols
 * the hunks touch, their direct callers, and the risks a reviewer must check
 * (public signature changes, endpoint path changes, config key changes).
 */

import { promises as fs } from 'node:fs'
import { isConfigFile, parseConfigFile } from './config-files.js'
import { gitShow, gitStatus } from './git.js'
import { parseJava } from './java/parser.js'

const MAX_FILES = 12
const MAX_TOUCHED = 8

function publicMethods(parsed) {
  const map = new Map()
  for (const member of parsed.members || []) {
    if (member.kind !== 'method') continue
    if (!member.owner || !/public/.test(member.modifiers || '')) continue
    // Constructors and static initialisers are not API in the same sense.
    if (!/^[a-z]/.test(member.name)) continue
    map.set(member.name + '/' + (member.arity ?? ''), member)
  }
  return map
}

function compareMembers(headText, currentText) {
  const head = publicMethods(parseJava(headText))
  const current = publicMethods(parseJava(currentText))
  const removed = []
  const changed = []
  for (const [key, member] of head) {
    if (!current.has(key)) {
      removed.push({ name: member.name, arity: member.arity, line: member.line, signature: member.signature })
      continue
    }
    const now = current.get(key)
    if (String(member.signature || '') !== String(now.signature || '')) {
      changed.push({
        name: now.name,
        arity: now.arity,
        before: member.signature,
        after: now.signature,
      })
    }
  }
  return { removed, changed }
}

function mappingsOf(list, file) {
  return new Set((list || []).filter(item => item.file === file).map(item => `${item.method} ${item.path}`))
}

/** Symbols whose line range contains a changed hunk (nearest declaration above). */
function touchedSymbols(symbols, hunks) {
  const flat = []
  for (const type of symbols.types || []) {
    flat.push({ kind: type.kind, name: type.name, fqn: type.fqn, line: type.line, member: false })
    for (const child of type.children || []) {
      if (child.kind !== 'method') continue
      flat.push({ kind: child.kind, name: child.name, fqn: type.fqn, line: child.line, member: true })
    }
  }
  flat.sort((a, b) => a.line - b.line)
  const touched = new Map()
  for (const hunk of hunks || []) {
    let hit = null
    for (const symbol of flat) {
      if (symbol.line <= (hunk.line || 1)) hit = symbol
      else break
    }
    if (!hit) continue
    touched.set(hit.fqn + '#' + hit.name, hit)
  }
  // A diff can arrive as one whole-file hunk (line endings, a formatter run or
  // `core.autocrlf` on some runners) or as no hunk at all. In both cases the
  // nearest-declaration mapping above has nothing to anchor to, so attribute
  // the change to every method instead of reporting "no touched symbols".
  if (touched.size === 0) {
    const wholeFile = !hunks || hunks.length === 0
      || hunks.some(hunk => (hunk.line || 1) <= 1)
      || (hunks.reduce((sum, hunk) => sum + (hunk.count || 1), 0) >= Math.max(20, flat.length * 2))
    if (wholeFile) for (const symbol of flat) if (symbol.member) touched.set(symbol.fqn + '#' + symbol.name, symbol)
  }
  return [...touched.values()].slice(0, MAX_TOUCHED)
}

export async function buildReview({ query, base, paths, limit = 8 }) {
  const status = await gitStatus(base)
  if (!status.available) return { ok: false, reason: 'not-a-repository', text: 'The project is not a Git repository.' }
  const wanted = Array.isArray(paths) && paths.length > 0 ? new Set(paths.map(item => String(item).replace(/\\/g, '/'))) : null
  const changed = (status.files || [])
    .filter(file => !wanted || wanted.has(file.rel.replace(/\\/g, '/')))
    .filter(file => file.status !== 'D')
    .slice(0, MAX_FILES)

  const files = []
  const risks = []
  for (const file of changed) {
    const entry = {
      rel: file.rel, status: file.status, added: file.added, removed: file.removed,
      symbols: [], risks: [],
    }
    if (/\.java$/i.test(file.rel)) {
      let currentText = ''
      try { currentText = await fs.readFile(file.path, 'utf8') } catch { /* unreadable */ }
      let symbols = await query.fileSymbols(file.path)
      if (!symbols || !symbols.types || symbols.types.length === 0) {
        // The indexed path and git's path can disagree (8.3 short names, case,
        // separators). Parse the file directly so hunks still map to symbols.
        try {
          const parsed = parseJava(currentText)
          symbols = {
            types: (parsed.types || []).map(type => ({
              kind: type.kind,
              name: type.name,
              fqn: type.fqn,
              line: type.line,
              children: (parsed.members || [])
                .filter(member => member.owner === type.fqn)
                .map(member => ({ name: member.name, kind: member.kind, line: member.line })),
            })),
          }
        } catch { /* keep the empty symbol list */ }
      }
      const touched = touchedSymbols(symbols, file.hunks)
      for (const symbol of touched) {
        const impact = await query.impactOf({ type: symbol.fqn, member: symbol.name, depth: 1 })
        entry.symbols.push({
          type: symbol.fqn, name: symbol.name, line: symbol.line,
          kind: symbol.member ? 'method' : 'type',
          callers: impact.total,
        })
      }

      const head = await gitShow(base, file.rel)
      if (head.ok) {
        const members = compareMembers(head.text, currentText)
        for (const item of members.removed) {
          entry.risks.push({ kind: 'public-api-removed', detail: `${item.name}/${item.arity} is gone from this file` })
        }
        for (const item of members.changed) {
          entry.risks.push({ kind: 'public-api-changed', detail: `${item.name}/${item.arity}: ${item.before} → ${item.after}` })
        }
        // Mapping changes are API changes too.
        const currentMappings = mappingsOf((await query.springMappings()).endpoints, file.path)
        const headMappings = mappingsOf(query.parseMappings(file.rel, head.text, 'server'), file.rel)
        const added = [...currentMappings].filter(item => !headMappings.has(item))
        const removed = [...headMappings].filter(item => !currentMappings.has(item))
        if (added.length) entry.risks.push({ kind: 'endpoint-added', detail: added.join(', ') })
        if (removed.length) entry.risks.push({ kind: 'endpoint-removed', detail: removed.join(', ') })
      }
    }
    // Config files change the runtime contract, not the API, but a removed key
    // breaks whichever @Value reads it.
    if (isConfigFile(file.rel)) {
      const head = await gitShow(base, file.rel)
      if (head.ok) {
        let currentText = ''
        try { currentText = await fs.readFile(file.path, 'utf8') } catch { /* unreadable */ }
        const headKeys = new Set(parseConfigFile(file.rel, head.text).map(row => row.key))
        const currentKeys = new Set(parseConfigFile(file.rel, currentText).map(row => row.key))
        const addedKeys = [...currentKeys].filter(key => !headKeys.has(key))
        const removedKeys = [...headKeys].filter(key => !currentKeys.has(key))
        if (addedKeys.length) entry.risks.push({ kind: 'config-added', detail: addedKeys.slice(0, 6).join(', ') })
        if (removedKeys.length) entry.risks.push({ kind: 'config-removed', detail: removedKeys.slice(0, 6).join(', ') })
      }
    }
    for (const risk of entry.risks) risks.push({ file: file.rel, ...risk })
    files.push(entry)
  }

  return {
    ok: true,
    branch: status.branch || '',
    repo: status.repo || base,
    files,
    risks,
    totals: {
      files: files.length,
      added: files.reduce((sum, file) => sum + file.added, 0),
      removed: files.reduce((sum, file) => sum + file.removed, 0),
      risks: risks.length,
      callers: files.reduce((sum, file) => sum + file.symbols.reduce((acc, symbol) => acc + symbol.callers, 0), 0),
    },
  }
}
