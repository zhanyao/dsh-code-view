/**
 * Gap report: measure the three known weak spots before changing anything.
 *
 *   node tooling/gap-report.mjs [--root <dir>] [--index <dir>] [--json]
 *
 * 1. call graph accuracy — Lombok accessors, interface -> implementation, dynamic SQL
 * 2. verification closure — compile only, no test execution
 * 3. tool routing — are all registered tools covered by the prompt and the skill
 *
 * Read-only: it opens the index (the same throwaway DB the smoke tests build) and
 * runs code_verify once on a real file when a JDK is available.
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerAgentTools } from '../host/agent-tools.js'
import { CODE_VIEW_PROMPT } from '../host/instructions.js'
import { createQuery } from '../host/index/query.js'
import { createJavacService, findModuleRoot } from '../host/javac/engine.js'
import { openStore } from '../host/index/store.js'

const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)))

const args = process.argv.slice(2)
const arg = (name, fallback = '') => {
  const index = args.indexOf('--' + name)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}
const json = args.includes('--json')

function persistedRoot() {
  try {
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    const parsed = JSON.parse(readFileSync(join(home, 'code-view', 'roots.json'), 'utf8'))
    return Array.isArray(parsed.roots) && parsed.roots[0] ? parsed.roots[0] : ''
  } catch { return '' }
}

const root = resolve(arg('root', persistedRoot()))
const indexDir = resolve(arg('index', process.env.DSH_CODE_VIEW_TEST_INDEX || join(tmpdir(), 'dsh-code-view-callgraph')))
if (!root || !existsSync(indexDir)) {
  console.error('need a project root and a built index; run test/callgraph-smoke.mjs first or pass --root/--index')
  process.exit(2)
}

const store = openStore(indexDir, [root])
const db = store.db
const query = createQuery({ store, log: () => {} })
const out = []

/** 1. call graph: unresolved edges, Lombok accessors, interface targets, dynamic SQL. */
function callGraph() {
  const calls = Number(db.prepare('SELECT COUNT(*) AS n FROM calls').get().n)
  const unresolved = Number(db.prepare('SELECT COUNT(*) AS n FROM calls WHERE to_owner IS NULL').get().n)

  // Lombok-shaped calls: an accessor name with no declared member but a field.
  const memberKeys = new Set(db.prepare("SELECT t.fqn || '#' || m.name AS k FROM members m JOIN types t ON t.id = m.type_id WHERE m.kind = 'method'").all().map(row => row.k))
  const fieldKeys = new Set(db.prepare("SELECT t.fqn || '#' || lower(m.name) AS k FROM members m JOIN types t ON t.id = m.type_id WHERE m.kind = 'field'").all().map(row => row.k))
  const accessorCalls = db.prepare(`SELECT o.fqn AS fqn, c.name AS name, f.path AS path FROM calls c
    JOIN owners o ON o.id = c.to_owner JOIN files f ON f.id = c.file_id
    WHERE c.name GLOB 'get[A-Z]*' OR c.name GLOB 'set[A-Z]*' OR c.name GLOB 'is[A-Z]*' LIMIT 40000`).all()
  const lombokShaped = new Map()
  for (const call of accessorCalls) {
    if (memberKeys.has(call.fqn + '#' + call.name)) continue
    const prop = call.name.startsWith('is') ? call.name.slice(2) : call.name.slice(3)
    if (!fieldKeys.has(call.fqn + '#' + prop.toLowerCase())) continue
    lombokShaped.set(call.fqn + '#' + call.name, { fqn: call.fqn, name: call.name, path: call.path })
  }
  const lombokTypes = Number(db.prepare(`SELECT COUNT(*) AS n FROM annotations WHERE name IN ('Data','Getter','Setter','Value','Builder','Slf4j')`).get().n)

  // Interface -> implementation: calls that land on an interface method.
  const interfaceCalls = Number(db.prepare(`SELECT COUNT(*) AS n FROM calls c JOIN owners o ON o.id = c.to_owner
    JOIN types t ON t.fqn = o.fqn WHERE t.kind = 'interface'`).get().n)
  const interfaces = db.prepare("SELECT fqn, name FROM types WHERE kind = 'interface'").all()
  const implemented = interfaces.filter(row => db.prepare("SELECT 1 FROM types WHERE ',' || implements || ',' LIKE ? LIMIT 1").get('%,' + row.name + ',%'))

  // Dynamic SQL and BaseMapper calls without a table.
  const mapperCalls = db.prepare(`SELECT o.fqn AS fqn, c.name AS name, f.path AS path FROM calls c
    JOIN owners o ON o.id = c.to_owner JOIN files f ON f.id = c.file_id
    WHERE EXISTS (SELECT 1 FROM mappers m WHERE m.namespace = o.fqn)
      AND NOT EXISTS (SELECT 1 FROM table_refs t WHERE t.namespace = o.fqn AND t.statement = c.name) LIMIT 20000`).all()
  const tableNameAnnotations = Number(db.prepare("SELECT COUNT(*) AS n FROM annotations WHERE name = 'TableName'").get().n)
  let xmlFiles = 0
  let xmlWithDynamicTable = 0
  for (const row of db.prepare('SELECT path FROM xml_files').all()) {
    let text = ''
    try { text = readFileSync(row.path, 'utf8') } catch { continue }
    xmlFiles += 1
    if (/\$\{[^}]+\}/.test(text) && /<(select|insert|update|delete|sql)\b/i.test(text)) xmlWithDynamicTable += 1
  }

  return {
    calls, unresolved,
    lombok: { types: lombokTypes, calls: lombokShaped.size, samples: [...lombokShaped.values()].slice(0, 5) },
    interfaces: { total: interfaces.length, implemented: implemented.length, calls: interfaceCalls },
    mapper: { callsWithoutTable: mapperCalls.length, samples: mapperCalls.slice(0, 5), tableNameAnnotations, xmlFiles, xmlWithDynamicTable },
  }
}

/** 4. what each fix would recover, estimated from the same index (no reindex). */
function fixPreview(callGraph) {
  const interfaceCallsWithImpl = Number(db.prepare(`SELECT COUNT(*) AS n FROM calls c
    JOIN owners o ON o.id = c.to_owner JOIN types t ON t.fqn = o.fqn
    WHERE t.kind = 'interface' AND EXISTS (
      SELECT 1 FROM types s WHERE ',' || s.implements || ',' LIKE '%,' || t.name || ',%')`).get().n)
  const testClasses = Number(db.prepare("SELECT COUNT(*) AS n FROM types WHERE name GLOB '*Test'").get().n)
  const matchedTests = Number(db.prepare(`SELECT COUNT(*) AS n FROM types t WHERE t.name GLOB '*Test'
    AND EXISTS (SELECT 1 FROM types p WHERE p.name = substr(t.name, 1, length(t.name) - 4))`).get().n)

  // BaseMapper<Entity> + @TableName: today the parser drops generic arguments,
  // so the entity behind a mapper cannot be recovered without a schema change.
  const annotatedEntities = new Map()
  for (const row of db.prepare("SELECT DISTINCT owner_type FROM annotations WHERE name = 'TableName'").all()) {
    annotatedEntities.set(String(row.owner_type).split('.').pop(), row.owner_type)
  }
  const baseMappers = db.prepare("SELECT fqn, extends FROM types WHERE extends LIKE '%BaseMapper%'").all()
  let baseMapperCalls = 0
  for (const mapper of baseMappers) {
    const owner = db.prepare('SELECT id FROM owners WHERE fqn = ?').get(mapper.fqn)
    if (owner) baseMapperCalls += Number(db.prepare('SELECT COUNT(*) AS n FROM calls WHERE to_owner = ?').get(owner.id).n)
  }
  const genericArgsStored = baseMappers.filter(mapper => /BaseMapper\s*</.test(String(mapper.extends || ''))).length

  return {
    lombokEdges: callGraph.lombok.calls,
    lombokShareOfUnresolved: callGraph.unresolved ? Math.round((callGraph.lombok.calls / callGraph.unresolved) * 1000) / 10 : 0,
    interfaceCallsWithImpl,
    interfaceShare: callGraph.interfaces.calls ? Math.round((interfaceCallsWithImpl / callGraph.interfaces.calls) * 1000) / 10 : 0,
    baseMappers: baseMappers.length,
    baseMapperCalls,
    genericArgsStored,
    tableNameEntities: annotatedEntities.size,
    testClasses,
    matchedTests,
  }
}

/** 2. verification closure: compile runs, tests do not. */
async function verifyClosure() {
  const testFiles = Number(db.prepare("SELECT COUNT(*) AS n FROM files WHERE instr(path, 'src\\test') > 0 OR instr(path, 'src/test') > 0").get().n)
  const sample = db.prepare("SELECT f.path AS path FROM files f WHERE f.path LIKE '%.java' ORDER BY LENGTH(f.path) LIMIT 1").get()
  const javac = createJavacService({ dir: pluginRoot, indexDir: join(tmpdir(), 'dsh-code-view-gap-engine'), log: () => {} })
  const tools = new Map()
  registerAgentTools({
    ctx: { tools: { register: definition => { tools.set(definition.name, definition); return () => tools.delete(definition.name) } } },
    getSession: () => ({ query, store, builder: { status: () => ({ state: 'ready' }) } }),
    getRoots: () => [root],
    javac,
    findModuleRoot,
    log: () => {},
  })
  let result = null
  if (sample) {
    const started = Date.now()
    try {
      const value = await tools.get('code_verify').execute({ paths: [sample.path] }, {})
      result = {
        ms: Date.now() - started,
        ok: value.ok,
        errors: value.errors,
        warnings: value.warnings,
        otherErrors: value.otherErrors,
        hasTestsField: Object.prototype.hasOwnProperty.call(value, 'tests') || /\btests?\b/i.test(String(value.text || '')),
        text: String(value.text || '').split('\n').slice(0, 3).join(' / '),
      }
    } catch (error) {
      result = { error: String(error?.message || error) }
    } finally {
      try { javac.dispose() } catch { /* optional */ }
    }
  }
  return { testFiles, verify: result }
}

/** 3. tool routing: does the prompt / installed skill mention every tool. */
function routing() {
  const tools = new Map()
  registerAgentTools({
    ctx: { tools: { register: definition => { tools.set(definition.name, definition); return () => tools.delete(definition.name) } } },
    getSession: () => ({ query, store, builder: { status: () => ({ state: 'ready' }) } }),
    getRoots: () => [root],
    log: () => {},
  })
  const names = [...tools.keys()]
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  let skill = ''
  try { skill = readFileSync(join(home, 'skills', 'dsh-code-view', 'SKILL.md'), 'utf8') } catch { /* not installed */ }
  const prompt = CODE_VIEW_PROMPT
  const coverage = names.map(name => ({
    name,
    inPrompt: prompt.includes(name),
    inSkill: skill.includes(name),
  }))
  return {
    tools: names.length,
    promptChars: prompt.length,
    skillChars: skill.length,
    skillInstalled: skill.length > 0,
    missingFromPrompt: coverage.filter(item => !item.inPrompt).map(item => item.name),
    missingFromSkill: coverage.filter(item => !item.inSkill).map(item => item.name),
  }
}

const report = {
  root,
  indexDir,
  stats: store.stats(),
  callGraph: callGraph(),
  verification: await verifyClosure(),
  routing: routing(),
}
report.preview = fixPreview(report.callGraph)

if (json) {
  console.log(JSON.stringify(report, null, 2))
} else {
  const g = report.callGraph
  const pct = (value, total) => total ? (Math.round((value / total) * 1000) / 10) + '%' : '0%'
  out.push(`# gap report — ${root}`)
  out.push(`index: ${report.stats.files} files · ${g.calls} call sites · ${report.stats.members} members`)
  out.push('')
  out.push('## 1. call graph')
  out.push(`- unresolved call targets (no owner type): ${g.unresolved} / ${g.calls} = ${pct(g.unresolved, g.calls)}`)
  out.push(`- Lombok-shaped accessor calls with no declared member: ${g.lombok.calls} (types with Lombok annotations: ${g.lombok.types})`)
  for (const sample of g.lombok.samples) out.push(`    ${sample.fqn.split('.').pop()}.${sample.name}  ${sample.path}`)
  out.push(`- calls landing on an interface: ${g.interfaces.calls}; interfaces: ${g.interfaces.total}, with an implementation: ${g.interfaces.implemented}`)
  out.push(`- mapper calls without any table: ${g.mapper.callsWithoutTable}`)
  for (const sample of g.mapper.samples) out.push(`    ${sample.fqn.split('.').pop()}.${sample.name}  ${sample.path}`)
  out.push(`- mapper XML files: ${g.mapper.xmlFiles}, with ${'${'}…${'}'} dynamic names: ${g.mapper.xmlWithDynamicTable}; @TableName annotations: ${g.mapper.tableNameAnnotations}`)
  out.push('')
  out.push('## 2. verification closure')
  out.push(`- test source files in the index: ${report.verification.testFiles}`)
  const verify = report.verification.verify
  out.push(verify && !verify.error
    ? `- code_verify on one file: ${verify.ms} ms, ok=${verify.ok}, errors=${verify.errors}, warnings=${verify.warnings}, otherErrors=${verify.otherErrors}, mentions tests: ${verify.hasTestsField}`
      + `\n    ${verify.text}`
    : `- code_verify: ${verify ? verify.error : 'no sample file'}`)
  out.push('')
  out.push('## 3. tool routing')
  out.push(`- tools: ${report.routing.tools}; system prompt: ${report.routing.promptChars} chars; skill: ${report.routing.skillChars} chars (installed: ${report.routing.skillInstalled})`)
  out.push(`- missing from prompt: ${report.routing.missingFromPrompt.join(', ') || 'none'}`)
  out.push(`- missing from skill: ${report.routing.missingFromSkill.join(', ') || 'none'}`)
  out.push('')
  out.push('## 4. fix preview (estimated from this index, no reindex)')
  out.push(`- Lombok accessor synthesis would add ${report.preview.lombokEdges} edge(s) = ${report.preview.lombokShareOfUnresolved}% of the unresolved targets`)
  out.push(`- interface -> implementation expansion would cover ${report.preview.interfaceCallsWithImpl} of ${g.interfaces.calls} interface calls (${report.preview.interfaceShare}%)`)
  out.push(`- BaseMapper mappers: ${report.preview.baseMappers} with ${report.preview.baseMapperCalls} call(s); generic arguments stored by the parser: ${report.preview.genericArgsStored} (entity -> @TableName entities: ${report.preview.tableNameEntities}), so entity/table mapping needs a parser change first`)
  out.push(`- test selection: ${report.preview.testClasses} test classes, ${report.preview.matchedTests} match a production class by name (X -> XTest)`)
  console.log(out.join('\n'))
}

store.close()
