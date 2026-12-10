import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isConfigFile, parseConfigFile, parseProperties, parseYaml, profileOf } from '../../host/config-files.js'

test('properties are flattened to dotted keys', () => {
  const rows = parseProperties('app.name=demo\napp.payment.key = abc\n')
  assert.deepEqual(rows.map(row => [row.key, row.value]), [
    ['app.name', 'demo'],
    ['app.payment.key', 'abc'],
  ])
})

test('yaml is flattened with line numbers', () => {
  const rows = parseYaml([
    'server:',
    '  port: 8080',
    'app:',
    '  payment:',
    '    timeout: 30',
  ].join('\n'))
  const byKey = new Map(rows.map(row => [row.key, row]))
  assert.equal(byKey.get('server.port').value, '8080')
  assert.equal(byKey.get('app.payment.timeout').value, '30')
  assert.equal(byKey.get('app.payment.timeout').line, 5)
})

test('parseConfigFile dispatches on the file name', () => {
  const yaml = parseConfigFile('application.yml', 'app:\n  a: 1\n')
  const properties = parseConfigFile('application.properties', 'app.a=1\n')
  assert.ok(yaml.every(row => row.kind === 'yaml'))
  assert.ok(properties.every(row => row.kind === 'properties'))
})

test('config files and profiles are recognised', () => {
  assert.equal(isConfigFile('application.yml'), true)
  assert.equal(isConfigFile('application-prod.properties'), true)
  assert.equal(isConfigFile('banner.txt'), false)
  assert.equal(profileOf('application-dev.yml'), 'dev')
  assert.equal(profileOf('application.yml'), '')
})
