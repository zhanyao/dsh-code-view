import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseSurefire } from '../../host/test-runner.js'

test('a failing build reports totals and the failing test', () => {
  const output = [
    '[INFO] Running com.example.OrderServiceTest',
    '[ERROR] Tests run: 3, Failures: 1, Errors: 0, Skipped: 1, Time elapsed: 0.2 s <<< FAILURE!',
    '[ERROR] com.example.OrderServiceTest.testFind:12 expected:<1> but was:<2>',
  ].join('\n')
  const parsed = parseSurefire(output)
  assert.equal(parsed.tests, 3)
  assert.equal(parsed.failures, 1)
  assert.equal(parsed.errors, 0)
  assert.equal(parsed.skipped, 1)
  assert.equal(parsed.ok, false)
  assert.ok(parsed.classes.includes('com.example.OrderServiceTest'))
  assert.ok(parsed.failed.some(line => line.includes('testFind')))
})

test('a passing build is ok', () => {
  const parsed = parseSurefire('[INFO] Running com.example.OrderServiceTest\n[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 0')
  assert.equal(parsed.ok, true)
  assert.equal(parsed.tests, 2)
})

test('several modules are summed', () => {
  const parsed = parseSurefire([
    '[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 0',
    '[INFO] Tests run: 5, Failures: 2, Errors: 0, Skipped: 0',
  ].join('\n'))
  assert.equal(parsed.tests, 7)
  assert.equal(parsed.failures, 2)
  assert.equal(parsed.ok, false)
})
