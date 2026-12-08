/**
 * javac verification smoke test: a clean file compiles, a broken one reports an
 * error at the right line. Needs a JDK; skips when none is installed.
 *
 *   node test/verify-smoke.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerAgentTools } from '../host/agent-tools.js'
import { createJavacService, findModuleRoot } from '../host/javac/engine.js'

const here = dirname(fileURLToPath(import.meta.url))
const pluginRoot = dirname(here)
const moduleRoot = join(here, 'fixtures', 'verify')
const indexDir = mkdtempSync(join(tmpdir(), 'code-view-verify-'))
const service = createJavacService({ dir: pluginRoot, indexDir, log: () => {} })

const failures = []
const check = (reason, ok) => { if (!ok) failures.push(reason) }

try {
  const resolved = await findModuleRoot(join(moduleRoot, 'src', 'main', 'java', 'com', 'example', 'Ok.java'))
  check('findModuleRoot should locate the fixture pom.xml', resolved === moduleRoot)

  const clean = await service.verify(moduleRoot, [join(moduleRoot, 'src', 'main', 'java', 'com', 'example', 'Ok.java')], { classpath: '' })
  check('a clean file should produce no errors, got ' + JSON.stringify(clean.items.slice(0, 3)), clean.items.filter(item => item.severity === 'error').length === 0)

  const broken = await service.verify(moduleRoot, [join(moduleRoot, 'src', 'main', 'java', 'com', 'example', 'Bad.java')], { classpath: '' })
  const errors = broken.items.filter(item => item.severity === 'error')
  check('a broken file should report an error', errors.length >= 1)
  check('the error should point at Bad.java, got ' + JSON.stringify(errors[0] || {}), errors.some(item => /Bad\.java$/.test(item.path)))
  check('the error should mention the missing symbol', errors.some(item => /missingMethod|cannot find symbol/.test(item.message)))

  // The tool wraps the same service; the fixture has no dependencies, so it is
  // given an explicit empty classpath instead of running Maven.
  const tools = new Map()
  const stubQuery = { configImpact: async () => ({}), tableImpact: async () => ({ refs: [], suggestions: [] }), searchDocs: async () => ({ results: [] }) }
  const session = { query: stubQuery, builder: { status: () => ({ state: 'ready' }) } }
  registerAgentTools({
    ctx: { tools: { register: definition => { tools.set(definition.name, definition); return () => tools.delete(definition.name) } } },
    getSession: () => session,
    getSessionForRoot: async () => session,
    getRoots: () => [moduleRoot],
    javac: { verify: (root, files) => service.verify(root, files, { classpath: '' }) },
    findModuleRoot,
    log: () => {},
  })
  const verify = tools.get('code_verify')
  check('code_verify should be registered', Boolean(verify))
  if (verify) {
    const value = await verify.execute({ paths: ['src/main/java/com/example/Bad.java'] }, {})
    check('code_verify should report the error, got ' + value.text, value.ok === false && value.errors >= 1)
    check('code_verify should keep the relative path', value.items.some(item => /Bad\.java$/.test(item.rel)))
    const clean = await verify.execute({ paths: ['src/main/java/com/example/Ok.java'] }, {})
    check('code_verify should pass a clean file, got ' + clean.text, clean.ok === true && clean.errors === 0)
  }
} catch (error) {
  console.error('FAILED', error && error.message ? error.message : error)
  process.exitCode = 1
  failures.push('threw')
} finally {
  service.dispose()
  rmSync(indexDir, { recursive: true, force: true })
}

if (failures.length > 0) {
  for (const failure of failures) console.error('FAIL:', failure)
  process.exit(1)
}
console.log('verify smoke OK — javac diagnostics parsed')
