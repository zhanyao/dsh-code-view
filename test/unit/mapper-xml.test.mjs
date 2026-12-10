import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseMapperXml } from '../../host/java/mapper-xml.js'

const XML = [
  '<mapper namespace="com.example.OrderMapper">',
  '  <select id="selectById">SELECT * FROM t_order WHERE id = #{id}</select>',
  '  <insert id="insert">INSERT INTO t_order (id, amount) VALUES (#{id}, #{amount})</insert>',
  '  <update id="updateJoin">UPDATE a JOIN b ON a.id = b.id SET a.x = 1</update>',
  '  <sql id="cols">id, name</sql>',
  '  <delete id="removeById">DELETE FROM t_order WHERE id = #{id}</delete>',
  '</mapper>',
].join('\n')

test('reads the mapper namespace', () => {
  const parsed = parseMapperXml(XML)
  assert.equal(parsed.namespace, 'com.example.OrderMapper')
  assert.ok(parsed.namespacePosition.line >= 1)
})

test('collects statements with their tables', () => {
  const parsed = parseMapperXml(XML)
  const byId = new Map(parsed.statements.map(statement => [statement.id, statement]))
  assert.equal(parsed.statements.length, 5)
  assert.deepEqual(byId.get('selectById').tables, ['t_order'])
  assert.deepEqual(byId.get('insert').tables, ['t_order'])
  assert.deepEqual(byId.get('removeById').tables, ['t_order'])
  assert.equal(byId.get('selectById').kind, 'select')
})

test('an sql fragment has no tables of its own', () => {
  const parsed = parseMapperXml(XML)
  const fragment = parsed.statements.find(statement => statement.id === 'cols')
  assert.ok(fragment)
  assert.equal(fragment.kind, 'sql')
  assert.deepEqual(fragment.tables, [])
})

test('a file without a mapper tag parses to an empty result', () => {
  const parsed = parseMapperXml('<configuration></configuration>')
  assert.equal(parsed.namespace, '')
  assert.deepEqual(parsed.statements, [])
})

test('an include fragment contributes its tables to the statement', () => {
  const parsed = parseMapperXml([
    '<mapper namespace="com.example.OrderMapper">',
    '  <sql id="fromClause">from order_item</sql>',
    '  <select id="selectWithInclude"><include refid="fromClause"/> where id = #{id}</select>',
    '</mapper>',
  ].join('\n'))
  const statement = parsed.statements.find(row => row.id === 'selectWithInclude')
  assert.deepEqual(statement.tables, ['order_item'])
})

test('${schema}.table keeps the literal table name', () => {
  const parsed = parseMapperXml([
    '<mapper namespace="com.example.OrderMapper">',
    '  <select id="selectDynamic">select * from ${schema}.order_item where id = #{id}</select>',
    '  <select id="selectPlaceholder">select * from ${table} where id = #{id}</select>',
    '  <select id="selectSuffix">select * from order_${suffix} where id = #{id}</select>',
    '</mapper>',
  ].join('\n'))
  const byId = new Map(parsed.statements.map(row => [row.id, row]))
  assert.deepEqual(byId.get('selectDynamic').tables, ['order_item'])
  assert.deepEqual(byId.get('selectPlaceholder').tables, [])
  assert.deepEqual(byId.get('selectSuffix').tables, [])
})
