/**
 * Headless index build: the CI half of "pre-warmed index".
 *
 *   node tooling/index.mjs --root . [--index <dir>] [--full] [--json]
 *
 * Builds the same SQLite index the plugin uses into `<root>/.dsh-code-view/index`
 * (override with --index). Archive that directory in CI; on a checkout at a
 * different absolute path the plugin adopts it on first open (paths are
 * re-pointed, symbols and the call graph stay valid).
 */
import { dirname, join, resolve } from 'node:path'
import { prepareStateDirectory } from '../host/index/compat.js'
import { createBuilder } from '../host/index/builder.js'
import { openStore } from '../host/index/store.js'

const EXCLUDE = new Set(['target', 'logs', 'archives', 'node_modules', '.git', '.idea', '.dsh-code-view'])

function arg(name, fallback = '') {
  const index = process.argv.indexOf('--' + name)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

async function main() {
  const root = resolve(arg('root', process.cwd()))
  const indexDir = resolve(arg('index', join(root, '.dsh-code-view', 'index')))
  const full = process.argv.includes('--full')
  const json = process.argv.includes('--json')
  const started = Date.now()

  await prepareStateDirectory({ root, stateDir: dirname(indexDir) })
  const store = openStore(indexDir, [root])
  const builder = createBuilder({
    roots: [root],
    exclude: EXCLUDE,
    store,
    log: message => { if (!json) console.error(String(message)) },
    onIndexFinish: () => {},
  })
  await builder.run({ full })
  const stats = store.stats()
  const result = {
    ok: true,
    root,
    database: store.file,
    stats,
    ms: Date.now() - started,
    state: builder.status().state,
    error: builder.status().error || null,
  }
  store.close()

  if (json) console.log(JSON.stringify(result, null, 2))
  else {
    console.log(`indexed ${stats.files} file(s): ${stats.types} types, ${stats.members} members, ${stats.calls} calls, ${stats.tableRefs} table refs, ${stats.docs} docs`)
    console.log(`database: ${result.database}`)
    console.log(`elapsed: ${result.ms} ms`)
  }
  process.exit(result.error ? 1 : 0)
}

main().catch(error => {
  console.error('FAILED', error && error.stack ? error.stack : error)
  process.exit(1)
})
