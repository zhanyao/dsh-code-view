/**
 * Compatibility guard for the project-local `.dsh-code-view` directory.
 *
 * The SQLite schema has its own version check, but a plugin major release can
 * change the directory layout, the DB file convention or the export format.
 * The manifest records the compatibility schema and the plugin major that wrote
 * the state. A mismatch removes generated state so the normal startup path
 * rebuilds it from source.
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'

/** Bump when the on-disk layout or DB file convention changes incompatibly. */
export const COMPAT_SCHEMA = 1

const GENERATED = [
  'index',
  'symbols',
  'INDEX.md',
  'README.md',
  'metadata.json',
  'manifest.json',
  'files.jsonl',
  'files.tsv',
  'files.json',
  'mappers.jsonl',
  'mappers.tsv',
  'mappers.json',
]

function majorOf(version) {
  return String(version || '').split('.')[0] || '0'
}

async function readManifest(file) {
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/**
 * Ensure `.dsh-code-view` is compatible with this plugin version. When it is
 * not, generated files are removed (never user files) and a new manifest is
 * written; the index builder then recreates everything.
 *
 * @param {{ root: string, stateDir: string, pluginVersion?: string, log?: Function }} options
 * @returns {Promise<{ regenerated: boolean, previous?: object|null }>}
 */
export async function prepareStateDirectory({ root, stateDir, pluginVersion = '', log }) {
  await fs.mkdir(stateDir, { recursive: true })
  const manifestFile = join(stateDir, 'manifest.json')
  const previous = await readManifest(manifestFile)
  const pluginMajor = majorOf(pluginVersion)
  const compatible = Boolean(
    previous
    && previous.compatSchema === COMPAT_SCHEMA
    && previous.pluginMajor === pluginMajor,
  )
  if (compatible) {
    try {
      await fs.writeFile(manifestFile, JSON.stringify({ ...previous, schemaDir: '.dsh-code-view', checkedAt: new Date().toISOString(), root }, null, 2) + '\n', 'utf8')
    } catch { /* manifest refresh is best effort */ }
    return { regenerated: false, previous }
  }

  if (previous) {
    if (log) log('incompatible .dsh-code-view state (schema %s, major %s); regenerating', previous.compatSchema, previous.pluginMajor)
  } else {
    if (log) log('no .dsh-code-view manifest; regenerating state')
  }
  for (const name of GENERATED) {
    await fs.rm(join(stateDir, name), { recursive: true, force: true })
  }
  const manifest = {
    schemaDir: '.dsh-code-view',
    compatSchema: COMPAT_SCHEMA,
    pluginVersion: String(pluginVersion || ''),
    pluginMajor,
    root,
    generatedAt: new Date().toISOString(),
  }
  await fs.writeFile(manifestFile, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  return { regenerated: true, previous }
}
