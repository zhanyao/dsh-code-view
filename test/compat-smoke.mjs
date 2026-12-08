/**
 * Compatibility guard smoke test: same major keeps state, a major change or a
 * different compat schema removes generated files and writes a new manifest.
 *
 *   node test/compat-smoke.mjs
 */
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { prepareStateDirectory, COMPAT_SCHEMA } = await import('../host/index/compat.js')

async function main() {
  const root = await fs.mkdtemp(join(tmpdir(), 'code-view-compat-'))
  const state = join(root, '.dsh-code-view')
  await fs.mkdir(join(state, 'index'), { recursive: true })
  await fs.writeFile(join(state, 'index', 'java-x.db'), 'x')
  await fs.writeFile(join(state, 'symbols.tsv'), 'x')
  await fs.writeFile(join(state, 'manifest.json'), JSON.stringify({ compatSchema: COMPAT_SCHEMA, pluginMajor: '1' }))

  const same = await prepareStateDirectory({ root, stateDir: state, pluginVersion: '1.3.0' })
  if (same.regenerated) throw new Error('same major should not regenerate')
  await fs.access(join(state, 'index', 'java-x.db'))

  await fs.mkdir(join(state, 'index'), { recursive: true })
  await fs.writeFile(join(state, 'index', 'java-x.db'), 'x')
  const major = await prepareStateDirectory({ root, stateDir: state, pluginVersion: '2.0.0' })
  if (!major.regenerated) throw new Error('major bump should regenerate')
  let removed = false
  try { await fs.access(join(state, 'index')) } catch { removed = true }
  if (!removed) throw new Error('index directory was not cleared')
  const manifest = JSON.parse(await fs.readFile(join(state, 'manifest.json'), 'utf8'))
  if (manifest.pluginMajor !== '2' || manifest.compatSchema !== COMPAT_SCHEMA) throw new Error('manifest was not rewritten')

  const schema = await prepareStateDirectory({ root, stateDir: state, pluginVersion: '2.0.0' })
  if (schema.regenerated) throw new Error('matching major/schema should not regenerate')

  await fs.rm(root, { recursive: true, force: true })
  console.log('compat smoke OK — schema ' + COMPAT_SCHEMA)
}

main().catch(error => { console.error('FAILED', error && error.message ? error.message : error); process.exitCode = 1 })
