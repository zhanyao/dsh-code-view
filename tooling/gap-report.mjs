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

/** Simple names that some class implements — one pass instead of a LIKE query per interface. */
function implementedNamesSet() {
  const set = new Set()
  for (const row of db.prepare('SELECT implements FROM types').all()) {
    for (const part of String(row.implements || '').split(',')) {
      const name = part.trim()
      if (name) set.add(name)
    }
  }
  return set
}

/** 1. call graph: unresolved edges, Lombok accessors, interface targets, dynamic SQL. */
function callGraph() {
  const calls = Number(db.prepare('SELECT COUNT(*) AS n FROM calls').get().n)
  const unresolved = Number(db.prepare('SELECT COUNT(*) AS n FROM calls WHERE to_owner IS NULL').get().n)

  // Lombok accessors: an accessor name with no declared member but a matching
  // field now resolves to the field at query time, so it is not a gap anymore.
  const memberKeys = new Set(db.prepare("SELECT t.fqn || '#' || m.name AS k FROM members m JOIN types t ON t.id = m.type_id WHERE m.kind = 'method'").all().map(row => row.k))
  const fieldKeys = new Set(db.prepare("SELECT t.fqn || '#' || lower(m.name) AS k FROM members m JOIN types t ON t.id = m.type_id WHERE m.kind = 'field'").all().map(row => row.k))
  const accessorCalls = db.prepare(`SELECT o.fqn AS fqn, c.name AS name, f.path AS path, fo.fqn AS from_type, c.from_member AS from_member
    FROM calls c JOIN owners o ON o.id = c.to_owner JOIN owners fo ON fo.id = c.from_owner JOIN files f ON f.id = c.file_id
    WHERE c.name GLOB 'get[A-Z]*' OR c.name GLOB 'set[A-Z]*' OR c.name GLOB 'is[A-Z]*' LIMIT 40000`).all()
  const lombokResolved = []
  const lombokTargets = new Map()
  let danglingAccessors = 0
  for (const call of accessorCalls) {
    if (memberKeys.has(call.fqn + '#' + call.name)) continue
    const match = /^(get|set|is)([A-Z][A-Za-z0-9_$]*)$/.exec(call.name)
    if (!match) { danglingAccessors += 1; continue }
    const property = match[2]
    const candidates = [property.charAt(0).toLowerCase() + property.slice(1), property]
    if (candidates.some(candidate => fieldKeys.has(call.fqn + '#' + candidate.toLowerCase()))) {
      lombokResolved.push({ fqn: call.fqn, name: call.name, path: call.path, fromType: call.from_type, fromMember: call.from_member })
      lombokTargets.set(call.fqn + '#' + call.name, { fqn: call.fqn, name: call.name, path: call.path })
    } else {
      danglingAccessors += 1
    }
  }
  const lombokTypes = Number(db.prepare(`SELECT COUNT(*) AS n FROM annotations WHERE name IN ('Data','Getter','Setter','Value','Builder','Slf4j')`).get().n)

  // Interface -> implementation: calls that land on an interface method.
  const interfaceCalls = Number(db.prepare(`SELECT COUNT(*) AS n FROM calls c JOIN owners o ON o.id = c.to_owner
    JOIN types t ON t.fqn = o.fqn WHERE t.kind = 'interface'`).get().n)
  const interfaces = db.prepare("SELECT fqn, name FROM types WHERE kind = 'interface'").all()
  const implementedNames = implementedNamesSet()
  const implemented = interfaces.filter(row => implementedNames.has(row.name))

  // Mapper calls without a table: load the reference set once, then filter.
  // BaseMapper<Entity> gives a table too (entity @TableName or snake_case).
  const tableRefs = new Set(db.prepare('SELECT namespace, statement FROM table_refs').all().map(row => row.namespace + '#' + row.statement))
  const typeTables = new Map(db.prepare('SELECT type_fqn, table_name FROM type_tables').all().map(row => [row.type_fqn, row.table_name]))
  const typeNames = new Map()
  for (const row of db.prepare('SELECT fqn, name FROM types').all()) {
    const list = typeNames.get(row.name) || []
    list.push(row.fqn)
    typeNames.set(row.name, list)
  }
  const baseMapperEntities = new Map()
  {
    const supersByType = new Map()
    for (const row of db.prepare('SELECT type_fqn, raw FROM type_supers').all()) {
      const list = supersByType.get(row.type_fqn) || []
      list.push(String(row.raw || ''))
      supersByType.set(row.type_fqn, list)
    }
    const baseCache = new Map()
    const isMapperBase = (fqn, depth = 0) => {
      if (!fqn || depth > 3) return false
      if (baseCache.has(fqn)) return baseCache.get(fqn)
      baseCache.set(fqn, false)
      let result = false
      for (const raw of supersByType.get(fqn) || []) {
        const simple = raw.split('<')[0].trim().split('.').pop()
        if (/BaseMapper$/.test(simple)) { result = true; break }
        const candidate = (typeNames.get(simple) || [])[0]
        if (candidate && isMapperBase(candidate, depth + 1)) { result = true; break }
      }
      baseCache.set(fqn, result)
      return result
    }
    for (const [typeFqn, raws] of supersByType) {
      for (const raw of raws) {
        const match = /^([A-Za-z0-9_.$]+)\s*<\s*([A-Za-z0-9_.$]+)/.exec(raw)
        if (!match || match[2].length <= 1) continue
        const baseSimple = match[1].split('.').pop()
        const baseFqn = (typeNames.get(baseSimple) || [])[0]
        if (!/BaseMapper$/.test(baseSimple) && !(baseFqn && isMapperBase(baseFqn))) continue
        const entity = (typeNames.get(match[2]) || [])[0]
        if (entity) { baseMapperEntities.set(typeFqn, entity); break }
      }
    }
  }
  const mapperTables = new Set()
  for (const [mapper, entity] of baseMapperEntities) {
    const table = typeTables.get(entity) || String(entity.split('.').pop()).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
    mapperTables.add(table)
  }
  const baseMapperFqns = [...baseMapperEntities.keys()]
  const mapperRows = db.prepare(`SELECT o.fqn AS fqn, c.name AS name, f.path AS path FROM calls c
    JOIN owners o ON o.id = c.to_owner JOIN files f ON f.id = c.file_id
    WHERE o.fqn IN (SELECT namespace FROM mappers)`).all()
  const baseMapperRows = baseMapperFqns.length > 0
    ? db.prepare(`SELECT o.fqn AS fqn, c.name AS name, f.path AS path FROM calls c
        JOIN owners o ON o.id = c.to_owner JOIN files f ON f.id = c.file_id
        WHERE o.fqn IN (${baseMapperFqns.map(() => '?').join(',')})`).all(...baseMapperFqns)
    : []
  const mapperCalls = [...mapperRows, ...baseMapperRows].filter(row => !tableRefs.has(row.fqn + '#' + row.name) && !baseMapperEntities.has(row.fqn))
  const tableNameAnnotations = Number(db.prepare("SELECT COUNT(*) AS n FROM annotations WHERE name = 'TableName'").get().n)
  const annotationRefs = Number(db.prepare("SELECT COUNT(*) AS n FROM table_refs WHERE kind = 'annotation'").get().n)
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
    lombok: { types: lombokTypes, targets: lombokTargets.size, calls: lombokResolved.length, dangling: danglingAccessors, samples: [...lombokTargets.values()].slice(0, 5) },
    interfaces: { total: interfaces.length, implemented: implemented.length, calls: interfaceCalls },
    mapper: { callsWithoutTable: mapperCalls.length, samples: mapperCalls.slice(0, 5), tableNameAnnotations, annotationRefs, xmlFiles, xmlWithDynamicTable, resolvedMappers: baseMapperEntities.size, resolvedTables: mapperTables.size, baseMapperFqns: [...baseMapperEntities.keys()].slice(0, 800) },
  }
}

/** 1b. end-to-end: calleesOf on a real caller must show Lombok targets. */
async function lombokSample() {
  const memberKeys = new Set(db.prepare("SELECT t.fqn || '#' || m.name AS k FROM members m JOIN types t ON t.id = m.type_id WHERE m.kind = 'method'").all().map(row => row.k))
  const fieldKeys = new Set(db.prepare("SELECT t.fqn || '#' || lower(m.name) AS k FROM members m JOIN types t ON t.id = m.type_id WHERE m.kind = 'field'").all().map(row => row.k))
  const rows = db.prepare(`SELECT o.fqn AS fqn, c.name AS name, fo.fqn AS from_type, c.from_member AS from_member
    FROM calls c JOIN owners o ON o.id = c.to_owner JOIN owners fo ON fo.id = c.from_owner
    WHERE c.name GLOB 'get[A-Z]*' OR c.name GLOB 'set[A-Z]*' OR c.name GLOB 'is[A-Z]*' LIMIT 40000`).all()
  for (const call of rows) {
    if (memberKeys.has(call.fqn + '#' + call.name)) continue
    const match = /^(get|set|is)([A-Z][A-Za-z0-9_$]*)$/.exec(call.name)
    if (!match) continue
    const property = match[2]
    const candidates = [property.charAt(0).toLowerCase() + property.slice(1), property]
    if (!candidates.some(candidate => fieldKeys.has(call.fqn + '#' + candidate.toLowerCase()))) continue
    const declaration = db.prepare(`SELECT f.path AS path, m.line AS line FROM members m JOIN files f ON f.id = m.file_id
      JOIN types t ON t.id = m.type_id WHERE t.fqn = ? AND m.name = ? LIMIT 1`).get(call.from_type, call.from_member)
    if (!declaration) continue
    const callees = await query.calleesOf({ path: declaration.path, line: declaration.line, column: 1 })
    const lombok = (callees.locations || []).filter(location => location.lombok)
    if (lombok.length === 0) continue
    return {
      caller: call.from_type + '#' + call.from_member,
      targets: lombok.slice(0, 4).map(location => `${location.name}@${location.line}`),
    }
  }
  return null
}

/** 4b. take a real class -> interface call and check the flow reaches the implementation. */
async function flowExpansionSample() {
  const rows = db.prepare(`SELECT fo.fqn AS from_type, c.from_member AS from_member, o.fqn AS to_type, c.name AS name
    FROM calls c JOIN owners fo ON fo.id = c.from_owner JOIN owners o ON o.id = c.to_owner
    JOIN types ft ON ft.fqn = fo.fqn
    WHERE ft.kind = 'class'
      AND EXISTS (SELECT 1 FROM types t WHERE t.fqn = o.fqn AND t.kind = 'interface'
        AND EXISTS (SELECT 1 FROM types impl WHERE ',' || impl.implements || ',' LIKE '%,' || t.name || ',%'))
    LIMIT 40`).all()
  for (const row of rows) {
    // Depth 2 is enough to see one hop; keep the sample cheap on hub methods.
    const flow = await query.flowOf({ type: row.from_type, member: row.from_member, depth: 2, breadth: 4 })
    const nodes = []
    const walk = node => { for (const child of node.children || []) { nodes.push(child); walk(child) } }
    walk(flow.root)
    const implNodes = nodes.filter(node => node.impl)
    if (implNodes.length === 0) continue
    return {
      from: row.from_type,
      member: row.from_member,
      target: row.to_type,
      nodes: nodes.length,
      implNodes: implNodes.map(node => node.type.split('.').pop() + '#' + node.member).slice(0, 4),
    }
  }
  return null
}

/** 4. what each fix would recover, estimated from the same index (no reindex). */
function fixPreview(callGraph) {
  const implementedNames = implementedNamesSet()
  const interfaceFqns = db.prepare("SELECT fqn, name FROM types WHERE kind = 'interface'").all()
    .filter(row => implementedNames.has(row.name))
    .map(row => row.fqn)
  const interfaceCallsWithImpl = interfaceFqns.length > 0
    ? Number(db.prepare(`SELECT COUNT(*) AS n FROM calls c JOIN owners o ON o.id = c.to_owner
        WHERE o.fqn IN (${interfaceFqns.map(() => '?').join(',')})`).get(...interfaceFqns).n)
    : 0
  const typeNames = new Set(db.prepare('SELECT name FROM types').all().map(row => row.name))
  const testNames = [...typeNames].filter(name => name.endsWith('Test'))
  const testClasses = testNames.length
  const matchedTests = testNames.filter(name => typeNames.has(name.slice(0, -4))).length

  // BaseMapper<Entity> + @TableName: today the parser drops generic arguments,
  // so the entity behind a mapper cannot be recovered without a schema change.
  const annotatedEntities = new Map()
  for (const row of db.prepare("SELECT DISTINCT owner_type FROM annotations WHERE name = 'TableName'").all()) {
    annotatedEntities.set(String(row.owner_type).split('.').pop(), row.owner_type)
  }
  const baseMappers = callGraph.mapper.baseMapperFqns || []
  const baseMapperCalls = baseMappers.length > 0
    ? Number(db.prepare(`SELECT COUNT(*) AS n FROM calls c JOIN owners o ON o.id = c.to_owner
        WHERE o.fqn IN (${baseMappers.map(() => '?').join(',')})`).get(...baseMappers).n)
    : 0
  const genericArgsStored = baseMappers.length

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
  if (!args.includes('--verify')) return { testFiles, verify: { skipped: 'pass --verify to compile one file (cold Maven classpath can take minutes)' } }
  const sample = db.prepare("SELECT f.path AS path FROM files f WHERE f.path LIKE '%.java' ORDER BY LENGTH(f.path) LIMIT 1").get()
  const javac = createJavacService({ dir: pluginRoot, indexDir: join(homedir(), '.dsh', 'code-view', 'gap-engine'), log: () => {} })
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

const timings = {}
const mark = (label, started) => { timings[label] = Date.now() - started }
let section = Date.now()
const callGraphReport = callGraph()
mark('callGraph', section); section = Date.now()
const verification = await verifyClosure()
mark('verification', section); section = Date.now()
const routingReport = routing()
mark('routing', section); section = Date.now()
const report = {
  root,
  indexDir,
  stats: store.stats(),
  callGraph: callGraphReport,
  verification,
  routing: routingReport,
}
report.preview = fixPreview(report.callGraph)
mark('preview', section); section = Date.now()
report.flowSample = await flowExpansionSample()
report.lombokSample = await lombokSample()
mark('flowSample', section)
if (args.includes('--timing')) console.error('timings', JSON.stringify(timings))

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
  out.push(`- Lombok accessor targets resolved to a field at query time: ${g.lombok.targets} distinct (${g.lombok.calls} call sites; ${g.lombok.types} Lombok annotations; these were the old gap)`)
  out.push(`- accessor calls still dangling (no member, no field): ${g.lombok.dangling}`)
  for (const sample of g.lombok.samples) out.push(`    ${sample.fqn.split('.').pop()}.${sample.name}  ${sample.path}`)
  out.push(`- calls landing on an interface: ${g.interfaces.calls}; interfaces: ${g.interfaces.total}, with an implementation: ${g.interfaces.implemented}`)
  out.push(`- mapper calls without any table: ${g.mapper.callsWithoutTable}`)
  for (const sample of g.mapper.samples) out.push(`    ${sample.fqn.split('.').pop()}.${sample.name}  ${sample.path}`)
  out.push(`- mapper XML files: ${g.mapper.xmlFiles}, with ${'${'}…${'}'} dynamic names: ${g.mapper.xmlWithDynamicTable}; @TableName annotations: ${g.mapper.tableNameAnnotations}; annotation SQL refs: ${g.mapper.annotationRefs || 0}`)
  out.push('')
  out.push('## 2. verification closure')
  out.push(`- test source files in the index: ${report.verification.testFiles}`)
  const verify = report.verification.verify
  out.push(verify && verify.skipped
    ? `- code_verify: ${verify.skipped}`
    : verify && !verify.error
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
  out.push(`- Lombok accessors resolve to the field: ${report.preview.lombokEdges} call site(s) over ${report.callGraph.lombok.targets} target(s), ${report.preview.lombokShareOfUnresolved}% of the previously unresolved call sites`)
  out.push(`- interface -> implementation expansion would cover ${report.preview.interfaceCallsWithImpl} of ${g.interfaces.calls} interface calls (${report.preview.interfaceShare}%)`)
  out.push(`- BaseMapper mappers: ${report.preview.baseMappers} with ${report.preview.baseMapperCalls} call(s); ${g.mapper.resolvedMappers} mapper(s) resolve to ${g.mapper.resolvedTables} table(s) through @TableName/snake_case`)
  out.push(`- test selection: ${report.preview.testClasses} test classes, ${report.preview.matchedTests} match a production class by name (X -> XTest)`)
  if (report.flowSample) {
    const sample = report.flowSample
    out.push(`- flow sample ${sample.from.split('.').pop()}.${sample.member}: ${sample.nodes} node(s), implementation nodes: ${sample.implNodes.length ? sample.implNodes.join(', ') : 'none'}`)
  } else {
    out.push('- flow sample: no interface call with a concrete flow found')
  }
  out.push(report.lombokSample
    ? `- Lombok sample ${report.lombokSample.caller.split('.').pop()}: callees resolve to ${report.lombokSample.targets.join(', ')}`
    : '- Lombok sample: no resolvable accessor caller found')
  console.log(out.join('\n'))
}

store.close()
