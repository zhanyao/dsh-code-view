import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseJava } from '../../host/java/parser.js'

test('parses package, annotations, members and modifiers', () => {
  const parsed = parseJava([
    'package com.example.service;',
    '/** Doc for Svc. */',
    '@Service',
    'public class Svc {',
    '  private final OrderMapper mapper;',
    '  @Transactional',
    '  public Order find(long id) {',
    '    return mapper.selectById(id);',
    '  }',
    '}',
  ].join('\n'))
  assert.equal(parsed.package, 'com.example.service')
  assert.equal(parsed.types.length, 1)
  const type = parsed.types[0]
  assert.equal(type.fqn, 'com.example.service.Svc')
  assert.equal(type.kind, 'class')
  assert.deepEqual(type.annotations, ['Service'])
  const field = type.members.find(member => member.name === 'mapper')
  assert.ok(field)
  assert.equal(field.kind, 'field')
  assert.equal(field.modifiers, 'private final')
  const method = type.members.find(member => member.name === 'find')
  assert.equal(method.kind, 'method')
  assert.equal(method.modifiers, 'public')
  assert.deepEqual(method.annotations, ['Transactional'])
})

test('records calls with the receiver type and arity', () => {
  const parsed = parseJava([
    'package com.example.service;',
    'public class Svc {',
    '  public Order find(long id) {',
    '    return mapper.selectById(id);',
    '  }',
    '}',
  ].join('\n'))
  assert.equal(parsed.calls.length, 1)
  const call = parsed.calls[0]
  assert.equal(call.name, 'selectById')
  assert.equal(call.fromType, 'com.example.service.Svc')
  assert.equal(call.fromMember, 'find')
  assert.equal(call.kind, 'call')
  assert.equal(call.arity, 1)
})

test('keeps raw supertypes and @TableName values', () => {
  const parsed = parseJava([
    'package com.example.mapper;',
    'import com.example.model.Order;',
    '@TableName("t_order")',
    'public class Order {',
    '  private Long id;',
    '}',
    'interface OrderMapper extends BaseMapper<Order> { }',
  ].join('\n'))
  const order = parsed.types.find(type => type.name === 'Order')
  const mapper = parsed.types.find(type => type.name === 'OrderMapper')
  assert.equal(order.tableName, 't_order')
  assert.deepEqual(mapper.extends, ['BaseMapper'])
  assert.deepEqual(mapper.superRaw, [{ keyword: 'extends', raw: 'BaseMapper<Order>' }])
})

test('captures annotation SQL for mapper methods', () => {
  const parsed = parseJava([
    'package com.example.mapper;',
    'public interface OrderMapper {',
    '  @Select("SELECT * FROM t_order WHERE id = #{id}")',
    '  Order selectById(Long id);',
    '}',
  ].join('\n'))
  const method = parsed.members.find(member => member.name === 'selectById')
  assert.ok(method)
  assert.deepEqual(method.annotations, ['Select'])
  assert.deepEqual(method.sql, { kind: 'select', text: 'SELECT * FROM t_order WHERE id = #{id}' })
})

test('captures the @ConfigurationProperties prefix', () => {
  const parsed = parseJava([
    'package com.example.config;',
    '@ConfigurationProperties(prefix = "app.payment")',
    'public class AppProperties {',
    '  private int timeout;',
    '}',
  ].join('\n'))
  const type = parsed.types[0]
  assert.equal(type.configPrefix, 'app.payment')
  assert.ok(type.members.some(member => member.name === 'timeout'))
})

test('collects identifiers for the reference index', () => {
  const parsed = parseJava([
    'package com.example;',
    'public class Calc {',
    '  int add(int a, int b) {',
    '    return a + b + add(a, b);',
    '  }',
    '}',
  ].join('\n'))
  assert.ok(parsed.identifiers.includes('add'))
  assert.ok(parsed.identifiers.includes('Calc'))
  assert.equal(parsed.identifiers.filter(name => name === 'add').length, 1)
})

test('reads a nested class as its own type with the container fqn', () => {
  const parsed = parseJava([
    'package com.example;',
    'public class Outer {',
    '  static class Inner {',
    '    void ping() { }',
    '  }',
    '}',
  ].join('\n'))
  const inner = parsed.types.find(type => type.name === 'Inner')
  assert.ok(inner)
  assert.equal(inner.container, 'com.example.Outer')
  assert.equal(inner.fqn, 'com.example.Outer.Inner')
})
