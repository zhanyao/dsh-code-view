/**
 * Lightweight definition lookup for JavaScript/TypeScript files shown by the
 * code viewer. The persistent index is Java/XML/config; plugin sources are
 * resolved by scanning the neighboring JS/TS tree on demand.
 */
import { promises as fs } from 'node:fs'
import { extname, join, resolve } from 'node:path'

const JS_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx'])
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', 'target', '.dsh-code-view'])
const MAX_FILES = 2500
const MAX_BYTES = 1024 * 1024

function decode(buffer) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer) } catch { return buffer.toString('utf8') }
}

function wordAt(line, column) {
  const text = String(line || '')
  const index = Math.max(0, Math.min(text.length, Number(column || 1) - 1))
  let start = index
  let end = index
  while (start > 0 && /[A-Za-z0-9_$]/.test(text[start - 1])) start -= 1
  while (end < text.length && /[A-Za-z0-9_$]/.test(text[end])) end += 1
  return text.slice(start, end)
}

function escape(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function declarationOf(text, name) {
  const n = escape(name)
  const patterns = [
    new RegExp(`\\b(?:export\\s+)?(?:async\\s+)?function\\s+(${n})\\b`),
    new RegExp(`\\bclass\\s+(${n})\\b`),
    new RegExp(`\\b(?:interface|type|enum)\\s+(${n})\\b`),
    new RegExp(`\\b(?:const|let|var)\\s+(${n})\\s*(?::[^=]+)?=`),
    new RegExp(`^\\s*(?:export\\s+)?(?:async\\s+)?(${n})\\s*\\([^)]*\\)\\s*\\{`),
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(text)
    if (match) return match
  }
  return null
}

async function findInFile(file, name) {
  try {
    const stat = await fs.stat(file)
    if (!stat.isFile() || stat.size > MAX_BYTES) return null
    const text = decode(await fs.readFile(file))
    const match = declarationOf(text, name)
    if (!match) return null
    const before = text.slice(0, match.index)
    const line = before.split(/\r\n|\r|\n/).length
    const lineStart = before.lastIndexOf('\n') + 1
    const col = match.index - lineStart + 1
    return { path: file, line, col, name, kind: 'js', signature: match[0].trim().slice(0, 120) }
  } catch { return null }
}

function resolveModule(fromFile, specifier) {
  if (!specifier || !specifier.startsWith('.')) return null
  const base = resolve(join(resolve(fromFile, '..'), specifier))
  const candidates = [base, ...Array.from(JS_EXTENSIONS, ext => base + ext), ...Array.from(JS_EXTENSIONS, ext => join(base, 'index' + ext))]
  return candidates
}

async function firstExisting(paths) {
  for (const path of paths) {
    try { if ((await fs.stat(path)).isFile()) return path } catch { /* next */ }
  }
  return null
}

async function walk(dir, files) {
  if (files.length >= MAX_FILES) return
  let entries
  try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return }
  for (const entry of entries) {
    if (files.length >= MAX_FILES) return
    if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) { await walk(full, files); continue }
    if (JS_EXTENSIONS.has(extname(entry.name).toLowerCase())) files.push(full)
  }
}

/** Resolve an identifier at a position to the most likely JS/TS declaration. */
export async function defineInJavaScript({ path, line, column }) {
  const file = resolve(String(path || ''))
  if (!JS_EXTENSIONS.has(extname(file).toLowerCase())) {
    return { ok: false, name: '', locations: [], reason: 'not-javascript' }
  }
  let text
  try { text = decode(await fs.readFile(file)) } catch { return { ok: false, name: '', locations: [], reason: 'read-failed' } }
  const lines = String(text).split(/\r\n|\r|\n/)
  const sourceLine = lines[Math.max(0, Math.min(lines.length - 1, Number(line || 1) - 1))] || ''
  const name = wordAt(sourceLine, column)
  if (!name) return { ok: false, name: '', locations: [], reason: 'no-identifier' }

  const locations = []
  const add = value => {
    if (!value) return
    if (locations.some(item => item.path === value.path && item.line === value.line)) return
    locations.push(value)
  }

  // Relative imports are the common case in plugin code and are cheap to resolve.
  for (const importLine of lines) {
    if (!/\bfrom\s+['"]/.test(importLine)) continue
    const match = /\bfrom\s+['"]([^'"]+)['"]/.exec(importLine)
    if (!match || !new RegExp(`\\b${escape(name)}\\b`).test(importLine)) continue
    const target = await firstExisting(resolveModule(file, match[1]) || [])
    if (target) add(await findInFile(target, name))
  }
  add(await findInFile(file, name))

  if (locations.length === 0) {
    const files = []
    await walk(resolve(file, '..'), files)
    for (const candidate of files) {
      if (locations.length >= 20) break
      add(await findInFile(candidate, name))
    }
  }
  return { ok: locations.length > 0, name, locations, reason: locations.length > 0 ? '' : 'not-found' }
}
