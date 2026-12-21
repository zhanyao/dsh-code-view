/**
 * JavaScript definition lookup used by Ctrl+click in plugin source files.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineInJavaScript } from '../host/js-define.js'

const root = mkdtempSync(join(tmpdir(), 'code-view-js-define-'))
const failures = []
const check = (reason, ok) => { if (!ok) failures.push(reason) }
try {
  const a = join(root, 'a.js')
  const b = join(root, 'b.js')
  writeFileSync(b, 'export function helper() {}\n')
  writeFileSync(a, "import { helper } from './b.js'\nexport function main() { return helper() }\n")

  const local = await defineInJavaScript({ path: a, line: 1, column: 11 })
  check('import should resolve to b.js helper, got ' + JSON.stringify(local.locations), local.ok && local.locations.some(item => item.path === b && item.line === 1))

  const same = await defineInJavaScript({ path: a, line: 2, column: 18 })
  check('local function should resolve, got ' + JSON.stringify(same.locations), same.ok && same.locations.some(item => item.path === a && item.line === 2))
} finally {
  rmSync(root, { recursive: true, force: true })
}

if (failures.length > 0) {
  for (const failure of failures) console.error('FAIL:', failure)
  process.exit(1)
}
console.log('js define smoke OK — relative import and local function')
