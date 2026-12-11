/**
 * Review smoke test: builds a throwaway git repo, changes a public signature
 * and a config key, indexes it and checks that code_review reports both as
 * risks (plus the touched symbols).
 *
 *   node test/review-smoke.mjs
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBuilder } from '../host/index/builder.js'
import { createQuery } from '../host/index/query.js'
import { openStore } from '../host/index/store.js'
import { buildReview } from '../host/review.js'

const here = dirname(fileURLToPath(import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'code-view-review-'))
const indexDir = mkdtempSync(join(tmpdir(), 'code-view-review-index-'))
const mathFile = join(root, 'src', 'main', 'java', 'com', 'example', 'Calc.java')
const configFile = join(root, 'application.yml')

const git = args => execFileSync('git', args, { cwd: root, stdio: 'pipe', encoding: 'utf8' })
const failures = []
const check = (reason, ok) => { if (!ok) failures.push(reason) }
let diagnostics = null

try {
  mkdirSync(dirname(mathFile), { recursive: true })
  writeFileSync(mathFile, 'package com.example;\n\npublic class Calc {\n\n  public int add(int a, int b) {\n    return a + b;\n  }\n}\n')
  writeFileSync(configFile, 'app:\n  timeout: 30\n')
  git(['init', '-q'])
  git(['config', 'user.email', 'review@example.com'])
  git(['config', 'user.name', 'review'])
  git(['add', '-A'])
  git(['commit', '-qm', 'init'])

  // Change the public signature and add a config key.
  writeFileSync(mathFile, 'package com.example;\n\npublic class Calc {\n\n  public int add(int a, int b, int c) {\n    return a + b + c;\n  }\n}\n')
  writeFileSync(configFile, 'app:\n  timeout: 30\n  retries: 3\n')

  const store = openStore(indexDir, [root])
  const builder = createBuilder({ roots: [root], exclude: new Set(['.git']), store, log: () => {}, onIndexFinish: () => {} })
  await builder.run()
  const query = createQuery({ store, log: () => {} })

  const review = await buildReview({ query, base: root })
  diagnostics = {
    ok: review.ok,
    reason: review.reason || '',
    files: (review.files || []).map(file => ({
      rel: file.rel,
      status: file.status,
      added: file.added,
      removed: file.removed,
      hunks: file.hunks,
      symbols: (file.symbols || []).map(symbol => symbol.name),
      risks: (file.risks || []).map(risk => risk.kind + ':' + risk.detail),
    })),
    text: String(review.text || '').slice(0, 400),
  }
  check('review should be ok, got ' + (review.text || review.reason), review.ok === true)
  check('review should see both changed files, got ' + review.files.length, review.files.length === 2)

  const java = review.files.find(file => file.rel.endsWith('Calc.java'))
  const yml = review.files.find(file => file.rel.endsWith('application.yml'))
  check('java file should be in the review', Boolean(java))
  check('config file should be in the review', Boolean(yml))

  if (java) {
    check('the changed method should be reported as a touched symbol, got ' + JSON.stringify(java.symbols), java.symbols.some(symbol => symbol.name === 'add'))
    check('removing add/2 should be a public-api risk, got ' + JSON.stringify(java.risks), java.risks.some(risk => risk.kind === 'public-api-removed' && risk.detail.includes('add')))
  }
  if (yml) {
    check('the new config key should be a risk, got ' + JSON.stringify(yml.risks), yml.risks.some(risk => risk.kind === 'config-added' && risk.detail.includes('app.retries')))
  }
} catch (error) {
  failures.push('threw: ' + (error && error.message ? error.message : error))
} finally {
  try { rmSync(root, { recursive: true, force: true }) } catch { /* windows may hold a handle */ }
  try { rmSync(indexDir, { recursive: true, force: true }) } catch { /* optional */ }
}

if (failures.length > 0) {
  for (const failure of failures) console.error('FAIL:', failure)
  // `::error` turns the diagnostic into a check-run annotation, which stays
  // readable from the API even when the job log download is unreachable.
  try {
    console.log('::error title=review-smoke::' + failures.join(' | ').replace(/[\r\n]+/g, ' ').slice(0, 1200))
    console.log('::error title=review-diagnostics::' + JSON.stringify(diagnostics || {}).replace(/[\r\n]+/g, ' ').slice(0, 3500))
  } catch { /* annotation is best effort */ }
  process.exit(1)
}
console.log('review smoke OK — risks detected')
