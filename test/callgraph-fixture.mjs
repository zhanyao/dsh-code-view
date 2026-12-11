/**
 * Deterministic call-graph test over a tiny fixture project (A -> B -> C -> D),
 * plus a mapper XML that names a table. Unlike the big-repo smoke test, every
 * expected hop is known, so it also exercises multi-hop BFS and table impact.
 *
 *   node test/callgraph-fixture.mjs
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createBuilder } from '../host/index/builder.js'
import { createQuery } from '../host/index/query.js'
import { openStore } from '../host/index/store.js'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, 'fixtures', 'callgraph')
const indexDir = mkdtempSync(join(tmpdir(), 'code-view-fixture-'))
const exclude = new Set(['target', 'logs', 'node_modules', '.git', '.idea'])
const store = openStore(indexDir, [root])
const builder = createBuilder({ roots: [root], exclude, store, log: () => {}, onIndexFinish: () => {} })
await builder.run()
const query = createQuery({ store, log: () => {} })

const failures = []
const check = (reason, ok) => { if (!ok) failures.push(reason) }

const stats = store.stats()
check('expected at least 4 call sites, got ' + stats.calls, stats.calls >= 4)
check('expected table references, got ' + stats.tableRefs, stats.tableRefs >= 2)

const a = await query.resolveSymbolRef('com.example.A#a')
const b = await query.resolveSymbolRef('com.example.B#b')
const c = await query.resolveSymbolRef('com.example.C#c')
const d = await query.resolveSymbolRef('com.example.D#d')
check('could not resolve fixture symbols', Boolean(a && b && c && d))

if (a && b && c && d) {
  const one = await query.callPath({ from: a, to: b })
  check('A.a -> B.b should be 1 hop, got ' + one.hops, one.ok && one.hops === 1)

  const three = await query.callPath({ from: a, to: d })
  check('A.a -> D.d should be 3 hops, got ' + three.hops + ' (' + three.reason + ')', three.ok && three.hops === 3)
  if (three.ok) {
    const names = three.nodes.map(node => node.type.split('.').pop() + '.' + node.member)
    check('unexpected chain: ' + names.join(' -> '), names.join(' -> ') === 'A.a -> B.b -> C.c -> D.d')
  }

  const reachType = await query.callPath({ from: a, to: { type: 'com.example.D' } })
  check('A.a should reach type D', reachType.ok)

  const impact = await query.impactOf({ type: d.type, member: d.member, depth: 3 })
  check('impact of D.d should find 3 callers, got ' + impact.total, impact.total === 3)
  check('impact levels should be 3, got ' + impact.levels.length, impact.levels.length === 3)

  const callers = await query.callersOf({ path: d.path, line: d.line, column: 1 })
  check('callersOf(D.d) should find C.c', callers.locations.some(row => row.name === 'c'))
}

const table = await query.tableImpact({ table: 'order_item' })
check('table impact should find mapper statements, got ' + table.mappers.length, table.mappers.length >= 1)
check('table impact should find the mapper namespace', table.mappers.some(row => row.namespace === 'com.example.mapper.OrderMapper'))
check('table impact should find a Java caller', table.callers.some(row => row.member === 'find'))

const missing = await query.tableImpact({ table: 'order_ite' })
check('a unknown table should suggest close names', missing.suggestions.includes('order_item'))

const config = await query.configImpact({ key: 'app.timeout' })
check('config should be defined in application.yml, got ' + config.definitions.length, config.definitions.length >= 1)
check('config should be read through @Value, got ' + config.usages.length, config.usages.some(row => row.kind === 'value'))
check('config should find the @ConfigurationProperties prefix', config.prefixes.some(row => row.key === 'app'))

const prefix = await query.configImpact({ key: 'app' })
check('prefix impact should list keys under it, got ' + prefix.related.definitions.length, prefix.related.definitions.some(row => row.key === 'app.timeout'))

// @ConfigurationProperties fields are expanded into concrete keys at index time.
const binding = await query.configImpact({ key: 'app.timeout' })
check('a bound field should appear as a binding usage, got ' + JSON.stringify(binding.usages.map(row => row.kind)), binding.usages.some(row => row.kind === 'binding' && /AppProperties\.java$/.test(row.path)))
const kebab = await query.configImpact({ key: 'app.max-retries' })
check('the kebab-case binding key should exist, got ' + JSON.stringify(kebab.usages.map(row => row.detail)), kebab.usages.some(row => row.kind === 'binding' && row.detail === 'maxRetries'))
const camel = await query.configImpact({ key: 'app.maxRetries' })
check('a camelCase query should be normalized to kebab-case, got ' + JSON.stringify(camel.usages.map(row => row.kind)), camel.usages.some(row => row.kind === 'binding'))

const missingConfig = await query.configImpact({ key: 'app.timeot' })
check('a unknown config key should suggest close names', missingConfig.suggestions.includes('app.timeout'))

const concept = await query.searchDocs({ query: '退款金额' })
check('concept search should find the Chinese javadoc, got ' + concept.results.length, concept.results.some(row => row.path.endsWith('D.java')))
const conceptShort = await query.searchDocs({ query: '退款' })
check('concept search should match a two-character query', conceptShort.results.some(row => row.path.endsWith('D.java')))
const conceptLatin = await query.searchDocs({ query: 'refund' })
check('concept search should ignore a term that is not documented', conceptLatin.results.length === 0)

// Feign client <-> controller matching, plus the client's Java callers.
const spring = await query.springMappings()
check('should find the fixture controller endpoint, got ' + spring.endpoints.length, spring.endpoints.some(row => row.path === '/orders/{id}' && row.method === 'GET'))
check('should find the fixture feign method, got ' + spring.feign.length, spring.feign.some(row => row.path === '/orders/{id}' && row.client === 'OrderClient'))
const endpointImpact = await query.endpointImpact({ path: '/orders/{id}', method: 'GET' })
check('endpoint impact should find the server', endpointImpact.servers.length === 1)
check('endpoint impact should find the feign client', endpointImpact.clients.length === 1)
check('endpoint impact should find the feign caller', endpointImpact.clients.some(row => row.callers.some(caller => caller.member === 'findBy')))

// Annotation index and the transaction rules built on it.
const annotations = await query.searchAnnotations({ name: 'Transactional' })
check('annotations should be indexed, got ' + annotations.items.length, annotations.items.length >= 3)
const audit = await query.audit({ limit: 5 })
const rule = id => audit.rules.find(item => item.id === id)
check('@Transactional on a private method should be reported, got ' + JSON.stringify(rule('transactional-private')), (rule('transactional-private') || {}).count >= 1)
check('@Transactional self-invocation should be reported, got ' + JSON.stringify(rule('transactional-self-call')), (rule('transactional-self-call') || {}).count >= 1)
check('@Async on a private method should be reported, got ' + JSON.stringify(rule('async-private')), (rule('async-private') || {}).count >= 1)
check('@Async self-invocation should be reported, got ' + JSON.stringify(rule('async-self-call')), (rule('async-self-call') || {}).count >= 1)
check('@Cacheable self-invocation should be reported, got ' + JSON.stringify(rule('cache-self-call')), (rule('cache-self-call') || {}).count >= 1)
check('a non-public @Scheduled method should be reported, got ' + JSON.stringify(rule('scheduled-nonpublic')), (rule('scheduled-nonpublic') || {}).count >= 1)
const conventions = await query.conventions({ limit: 10 })
check('conventions should count annotations, got ' + JSON.stringify(conventions.annotations), conventions.annotations.some(item => item.name === 'Transactional'))

// The reading surfaces (fileSymbols / outline) should surface annotations too.
const txPath = join(root, 'src', 'com', 'example', 'service', 'TxService.java')
const txSymbols = await query.fileSymbols(txPath)
check('fileSymbols should carry member annotations', ((txSymbols.types || [])[0] || { children: [] }).children.some(child => child.name === 'outer' && (child.annotations || []).includes('Transactional')))
const txOutline = await query.outline({ path: txPath })
check('outline should carry member annotations', ((txOutline.types || [])[0] || { children: [] }).children.some(child => child.name === 'tick' && (child.annotations || []).includes('Scheduled')))

// Interface -> implementation: a call through the interface must reach the
// implementation, and the implementation's callers include interface callers.
const implPay = await query.resolveSymbolRef('com.example.service.PaymentImpl#pay')
const clientCheckout = await query.resolveSymbolRef('com.example.service.PaymentClient#checkout')
check('fixture should resolve PaymentImpl.pay and PaymentClient.checkout', Boolean(implPay && clientCheckout))
if (implPay && clientCheckout) {
  const callers = await query.callersOf({ path: implPay.path, line: implPay.line, column: 1 })
  const viaInterface = callers.locations.find(row => row.name === 'checkout')
  check('callers of the implementation should include the interface caller, got ' + JSON.stringify(callers.locations.map(l => l.name)), Boolean(viaInterface))
  check('the interface caller should be marked with the interface fqn, got ' + JSON.stringify(viaInterface), Boolean(viaInterface && viaInterface.viaInterface === 'com.example.service.Payment'))

  const impact = await query.impactOf({ type: 'com.example.service.PaymentImpl', member: 'pay', depth: 2 })
  check('impact of the implementation should include the interface caller, got ' + JSON.stringify(impact.levels.flat().map(n => n.member)), impact.levels.flat().some(node => node.member === 'checkout'))

  const flow = await query.flowOf({ type: 'com.example.service.PaymentClient', member: 'checkout', depth: 3, breadth: 3 })
  const flowTypes = (flow.root.children || []).map(node => node.type)
  check('flow should expand the interface call to the implementation, got ' + JSON.stringify(flowTypes), flowTypes.includes('com.example.service.PaymentImpl'))
}

// Lombok accessors: getX/setX/isX resolve to the field at query time, and a
// field's impact includes its accessor callers.
const amountField = await query.resolveSymbolRef('com.example.model.Order#amount')
check('resolveSymbolRef should resolve a field with its kind, got ' + JSON.stringify(amountField), Boolean(amountField && amountField.kind === 'field'))
const callerMethod = await query.resolveSymbolRef('com.example.service.LombokCaller#apply')
check('fixture should resolve LombokCaller.apply', Boolean(callerMethod))
if (amountField && callerMethod) {
  const callees = await query.calleesOf({ path: callerMethod.path, line: callerMethod.line, column: 1 })
  const lombok = (callees.locations || []).filter(row => row.lombok)
  check('callees should include Lombok-generated accessors, got ' + JSON.stringify(callees.locations.map(l => l.name)), lombok.length >= 3)
  const getAmount = lombok.find(row => row.name === 'getAmount')
  check('getAmount should point at the field line, got ' + JSON.stringify(getAmount), Boolean(getAmount && getAmount.line === amountField.line))
  check('getAmount should be marked as a field target, got ' + JSON.stringify(getAmount), Boolean(getAmount && getAmount.field === 'amount'))

  const impact = await query.impactOf({ type: 'com.example.model.Order', member: 'amount', depth: 2 })
  const affected = impact.levels.flat().map(node => node.member)
  check('field impact should list the accessor caller, got ' + JSON.stringify(affected), affected.includes('apply'))

  const fieldCallers = await query.callersOf({ path: amountField.path, line: amountField.line, column: 1 })
  check('field callers should include the accessor caller, got ' + JSON.stringify(fieldCallers.locations.map(l => l.name)), fieldCallers.locations.some(row => row.name === 'apply'))
  check('field callers should mark the accessor, got ' + JSON.stringify(fieldCallers.locations), fieldCallers.locations.some(row => row.viaAccessor === 'getAmount' || row.viaAccessor === 'setAmount' || row.viaAccessor === 'isActive'))
}

// MyBatis-Plus BaseMapper<Entity>: no XML, the table comes from @TableName or
// the snake_case class name, and the reverse table impact still finds callers.
const orderTable = await query.tableImpact({ table: 't_order' })
check('table t_order should be reached from BaseMapper, got ' + JSON.stringify(orderTable.mappers.map(m => m.namespace)), orderTable.mappers.some(row => row.namespace === 'com.example.mapper.OrderCrudMapper' && row.kind === 'basemapper'))
check('table t_order callers should include loadOrder, got ' + JSON.stringify(orderTable.callers.map(c => c.member)), orderTable.callers.some(c => c.member === 'loadOrder'))
check('annotation SQL should reach the table index, got ' + JSON.stringify(orderTable.mappers), orderTable.mappers.some(row => row.namespace === 'com.example.mapper.OrderCrudMapper' && row.statement === 'selectById' && row.kind === 'annotation'))

const itemTable = await query.tableImpact({ table: 'order_item' })
check('an <include> fragment should contribute its table, got ' + JSON.stringify(itemTable.mappers), itemTable.mappers.some(row => row.statement === 'selectWithInclude'))
check('a ${schema}.table name should resolve to the literal table, got ' + JSON.stringify(itemTable.mappers), itemTable.mappers.some(row => row.statement === 'selectDynamic'))

const userTable = await query.tableImpact({ table: 'customer_user' })
check('a table without @TableName should use the snake_case name, got ' + JSON.stringify(userTable.mappers.map(m => m.namespace)), userTable.mappers.some(row => row.namespace === 'com.example.mapper.CustomerUserMapper'))
check('table customer_user callers should include loadUser, got ' + JSON.stringify(userTable.callers.map(c => c.member)), userTable.callers.some(c => c.member === 'loadUser'))

// Cross-file `<include refid>` (same namespace in another mapper file) and the
// fully qualified form.
const crossTable = await query.tableImpact({ table: 'shared_cross_table' })
check('a cross-file include should contribute its table, got ' + JSON.stringify(crossTable.mappers), crossTable.mappers.some(row => row.statement === 'selectCrossInclude'))
check('a qualified cross-file include should contribute its table, got ' + JSON.stringify(crossTable.mappers), crossTable.mappers.some(row => row.statement === 'selectQualifiedInclude'))

// Environment.getProperty readers and plain SQL content search.
const dynamicConfig = await query.configImpact({ key: 'app.dynamic.key' })
check('Environment.getProperty should be indexed, got ' + JSON.stringify(dynamicConfig.usages), dynamicConfig.usages.some(row => row.kind === 'getProperty'))
const sqlHit = await query.searchContent({ query: 'CrossSqlMarker' })
check('content search should cover .sql files, got ' + JSON.stringify(sqlHit.groups.map(g => g.name)), sqlHit.groups.some(group => group.path.endsWith('legacy.sql')))
const middleHit = await query.searchContent({ query: 'ectById' })
check('identifier trigram should find a middle substring, got ' + JSON.stringify(middleHit.groups.map(g => g.name)), middleHit.indexed === true && middleHit.groups.length > 0)
const paged = await query.searchContent({ query: 'selectById', limit: 1 })
check('text search should expose a next offset when truncated, got ' + JSON.stringify({ next: paged.next, groups: paged.groups.length }), typeof paged.next === 'number')

// A method reference (`this::run`) is a call edge from the enclosing method.
const navSource = join(root, 'src', 'com', 'example', 'NavigationFixture.java')
const selfRefLine = readFileSync(navSource, 'utf8').split(/\r\n|\r|\n/).findIndex(line => line.includes('Runnable selfRef()')) + 1
const selfRefCallees = await query.calleesOf({ path: navSource, line: selfRefLine, column: 1 })
check('a method reference should be a call edge, got ' + JSON.stringify(selfRefCallees.locations.map(l => l.name)), selfRefCallees.locations.some(row => row.name === 'run'))

const crudFlow = await query.flowOf({ type: 'com.example.service.BaseMapperService', member: 'loadOrder', depth: 3, breadth: 3 })
const crudNodes = []
const collectCrud = node => { for (const child of node.children || []) { crudNodes.push(child); collectCrud(child) } }
collectCrud(crudFlow.root)
check('flow should reach the BaseMapper target, got ' + JSON.stringify(crudNodes.map(n => n.type)), crudNodes.some(node => node.type === 'com.example.mapper.OrderCrudMapper'))
check('the BaseMapper flow node should carry t_order, got ' + JSON.stringify(crudFlow.tables), (crudFlow.tables || []).includes('t_order'))

// Test selection: a test class that calls the production type is found through
// the call graph, including its src/test path.
const selectedTests = await query.testsFor({ types: ['com.example.service.OrderService'] })
const orderServiceTest = selectedTests.find(row => row.name === 'OrderServiceTest')
check('testsFor should find OrderServiceTest, got ' + JSON.stringify(selectedTests.map(row => row.name)), Boolean(orderServiceTest))
check('the selected test should live under src/test, got ' + JSON.stringify(orderServiceTest), Boolean(orderServiceTest && /[\\/]src[\\/]test[\\/]/.test(orderServiceTest.path)))
check('the selected test should explain the match, got ' + JSON.stringify(orderServiceTest), Boolean(orderServiceTest && orderServiceTest.via === 'call'))

// Overloads are distinct call-graph nodes: the argument count is part of the
// key, and a symbol ref can name one overload explicitly (Type#method/2).
const findOne = await query.resolveSymbolRef('com.example.service.OrderService#find/1')
const findTwo = await query.resolveSymbolRef('com.example.service.OrderService#find/2')
check('resolveSymbolRef should pin the 1-arg overload, got ' + JSON.stringify(findOne), Boolean(findOne && Number(findOne.arity) === 1))
check('resolveSymbolRef should pin the 2-arg overload, got ' + JSON.stringify(findTwo), Boolean(findTwo && Number(findTwo.arity) === 2))
check('the two overloads should have different lines, got ' + JSON.stringify([findOne && findOne.line, findTwo && findTwo.line]), Boolean(findOne && findTwo && findOne.line !== findTwo.line))

const byId = await query.resolveSymbolRef('com.example.service.OverloadClient#byId')
const byIdAndCode = await query.resolveSymbolRef('com.example.service.OverloadClient#byIdAndCode')
if (byId && byIdAndCode && findOne && findTwo) {
  const pathOne = await query.callPath({ from: byId, to: findOne, maxDepth: 4 })
  check('code_path should reach the 1-arg overload, got ' + JSON.stringify(pathOne.nodes.map(n => n.member)), pathOne.ok === true)
  check('the path should end at arity 1, got ' + JSON.stringify(pathOne.nodes.map(n => n.arity)), pathOne.nodes.length > 0 && Number(pathOne.nodes[pathOne.nodes.length - 1].arity) === 1)
  const pathTwo = await query.callPath({ from: byIdAndCode, to: findTwo, maxDepth: 4 })
  check('code_path should reach the 2-arg overload, got ' + pathTwo.text, pathTwo.ok === true)
  check('the path should end at arity 2, got ' + JSON.stringify(pathTwo.nodes.map(n => n.arity)), pathTwo.nodes.length > 0 && Number(pathTwo.nodes[pathTwo.nodes.length - 1].arity) === 2)

  const impactOne = await query.impactOf({ type: 'com.example.service.OrderService', member: 'find', arity: 1, depth: 2 })
  const callersOne = impactOne.levels.flat().map(node => node.member)
  check('arity-1 impact should include byId, got ' + JSON.stringify(callersOne), callersOne.includes('byId'))
  check('arity-1 impact should not include byIdAndCode, got ' + JSON.stringify(callersOne), !callersOne.includes('byIdAndCode'))
  const impactTwo = await query.impactOf({ type: 'com.example.service.OrderService', member: 'find', arity: 2, depth: 2 })
  const callersTwo = impactTwo.levels.flat().map(node => node.member)
  check('arity-2 impact should include byIdAndCode, got ' + JSON.stringify(callersTwo), callersTwo.includes('byIdAndCode'))
  check('arity-2 impact should not include byId, got ' + JSON.stringify(callersTwo), !callersTwo.includes('byId'))
}

// Content search uses the 16-line chunk index; options filter the candidate
// lines without falling back to the full scan.
const contentHit = await query.searchContent({ query: 'PaymentImpl' })
check('content search should find a class name in Java sources, got ' + JSON.stringify(contentHit.groups.map(g => g.name)), contentHit.groups.some(group => group.path.endsWith('PaymentImpl.java')))
check('content search should use the chunk index, got ' + JSON.stringify(contentHit), contentHit.indexed === true)
const xmlHit = await query.searchContent({ query: 'order_item' })
check('content search should cover mapper XML, got ' + JSON.stringify(xmlHit.groups.map(g => g.name)), xmlHit.groups.some(group => group.path.endsWith('OrderMapper.xml')))
const globHit = await query.searchContent({ query: 'pay', glob: '*Payment.java' })
check('glob should restrict content search to matching files, got ' + JSON.stringify(globHit.groups.map(g => g.name)), globHit.groups.length > 0 && globHit.groups.every(group => group.path.endsWith('Payment.java')))
const wholeHit = await query.searchContent({ query: 'pay', wholeWord: true })
check('whole-word search should still find the method, got ' + JSON.stringify(wholeHit.groups.length), wholeHit.groups.length > 0)
const regexHit = await query.searchContent({ query: 'pay\\w+', regex: true })
check('regex search should scan and match, got ' + JSON.stringify(regexHit.groups.length), regexHit.groups.length > 0 && regexHit.indexed === false)
const configHit = await query.searchContent({ query: 'jdbc:mysql' })
check('content search should cover config files, got ' + JSON.stringify(configHit.groups.map(g => g.name)), configHit.groups.some(group => group.path.endsWith('application.yml')))
const markdownHit = await query.searchContent({ query: 'ContentSearchMarker' })
check('content search should cover Markdown, got ' + JSON.stringify(markdownHit.groups.map(g => g.name)), markdownHit.groups.some(group => group.path.endsWith('README.md')))
const scopedHit = await query.searchContent({ query: 'Payment', scope: 'service' })
check('scope should restrict content search, got ' + JSON.stringify(scopedHit.groups.map(g => g.name)), scopedHit.groups.length > 0 && scopedHit.groups.every(group => group.path.toLowerCase().includes('service')))

// Constructor and method-reference navigation: `new Foo(...)` lands on the
// matching constructor, `x::run` / `this::run` on the method.
const navFixture = join(root, 'src', 'com', 'example', 'NavigationFixture.java')
const navCaller = join(root, 'src', 'com', 'example', 'NavigationCaller.java')
const navLines = readFileSync(navFixture, 'utf8').split(/\r\n|\r|\n/)
const callerLines = readFileSync(navCaller, 'utf8').split(/\r\n|\r|\n/)
const ctorLine = keyword => navLines.findIndex(line => line.includes(keyword)) + 1
const runLine = navLines.findIndex(line => line.trim() === 'void run() {') + 1
const callerLine = (index, needle, last = false) => {
  const line = callerLines[index - 1]
  const at = last ? line.lastIndexOf(needle) : line.indexOf(needle)
  return { line: index, column: at + 1 }
}
const zeroCall = callerLine(5, 'new NavigationFixture')
const zeroDef = await query.definition({ path: navCaller, line: zeroCall.line, column: zeroCall.column + 4 })
check('new Foo() should resolve to the 0-arg constructor, got ' + JSON.stringify(zeroDef.locations), zeroDef.confidence === 'constructor' && zeroDef.locations[0] && zeroDef.locations[0].line === ctorLine('public NavigationFixture() {'))
const oneCall = callerLine(6, 'new NavigationFixture')
const oneDef = await query.definition({ path: navCaller, line: oneCall.line, column: oneCall.column + 4 })
check('new Foo(1) should resolve to the 1-arg constructor, got ' + JSON.stringify(oneDef.locations), oneDef.confidence === 'constructor' && oneDef.locations[0] && oneDef.locations[0].line === ctorLine('public NavigationFixture(int value) {'))
const refCall = callerLine(7, 'run', true)
const refDef = await query.definition({ path: navCaller, line: refCall.line, column: refCall.column })
check('obj::run should resolve to the method, got ' + JSON.stringify(refDef.locations), refDef.confidence === 'method-ref' && refDef.locations[0] && refDef.locations[0].line === runLine)
const thisRefLine = navLines.findIndex(line => line.includes('this::run')) + 1
const thisRef = { line: thisRefLine, column: navLines[thisRefLine - 1].lastIndexOf('run') + 1 }
const thisDef = await query.definition({ path: navFixture, line: thisRef.line, column: thisRef.column })
check('this::run should resolve to the method, got ' + JSON.stringify(thisDef.locations), thisDef.confidence === 'method-ref' && thisDef.locations[0] && thisDef.locations[0].line === runLine)

// Chained calls, `var` initializers and lambda parameters infer the receiver.
const chainPath = join(root, 'src', 'com', 'example', 'ChainClient.java')
const fooPath = join(root, 'src', 'com', 'example', 'Foo.java')
const barLine = readFileSync(fooPath, 'utf8').split(/\r\n|\r|\n/).findIndex(line => line.includes('void bar()')) + 1
const chainLines = readFileSync(chainPath, 'utf8').split(/\r\n|\r|\n/)
const barAt = line => ({ line, column: chainLines[line - 1].lastIndexOf('bar') + 1 })
const assertBar = (label, line) => query.definition({ path: chainPath, ...barAt(line) }).then(result => {
  check(label + ', got ' + JSON.stringify(result.locations), result.locations && result.locations[0] && result.locations[0].line === barLine)
})
const chainLine = pattern => chainLines.findIndex(line => line.includes(pattern)) + 1
await assertBar('chained repo.find().bar() should resolve through the return type', chainLine('repo.find().bar()'))
await assertBar('var found = repo.find() should infer Foo for found.bar()', chainLine('found.bar()'))
await assertBar('List<Foo>.forEach(item -> item.bar()) should infer Foo', chainLine('item.bar()'))
await assertBar('(Foo value) -> value.bar() should use the explicit lambda type', chainLine('value.bar()'))

store.close()
rmSync(indexDir, { recursive: true, force: true })

if (failures.length > 0) {
  for (const failure of failures) console.error('FAIL:', failure)
  process.exit(1)
}
console.log('callgraph fixture OK —', stats.calls, 'calls,', stats.tableRefs, 'table refs')
