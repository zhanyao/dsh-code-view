/**
 * Syntax-check every source file with `node --check`.
 *
 * A plain-JS plugin has no type system; this is the cheap lint gate that still
 * catches unbalanced braces, stray backticks inside the schema template literal
 * and other mistakes before the test suite runs.
 */

import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = process.cwd()
const skip = new Set(['node_modules', '.git', '.dsh-code-view', 'dist', 'build', 'coverage'])
const files = []

const walk = dir => {
  for (const name of readdirSync(dir)) {
    if (skip.has(name)) continue
    const full = join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      walk(full)
      continue
    }
    if (/\.(js|mjs)$/i.test(name)) files.push(full)
  }
}

walk(root)

const failures = []
for (const file of files) {
  // client/main.js ends with `return { inject, apply }` inside the loader
  // envelope that tooling/build.mjs wraps around it; the raw source is not a
  // valid standalone module and the built client.js is checked instead.
  if (file.endsWith('client/main.js') || file.endsWith('client\\main.js')) continue
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (result.status !== 0) failures.push({ file: file.slice(root.length + 1), message: (result.stderr || '').trim().slice(0, 600) })
}

if (failures.length > 0) {
  for (const failure of failures) console.error('FAIL:', failure.file, '\n' + failure.message)
  process.exit(1)
}
console.log('syntax OK — ' + files.length + ' files')