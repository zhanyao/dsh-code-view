/**
 * Test-runner parsing smoke test: Surefire totals and failing test names are
 * read back from Maven output. The run itself is exercised by code_test on a
 * real Maven module, not here.
 *
 *   node test/test-runner-smoke.mjs
 */
import { parseSurefire } from '../host/test-runner.js'

const failures = []
const check = (reason, ok) => { if (!ok) failures.push(reason) }

const failing = [
  '[INFO] Running com.example.service.OrderServiceTest',
  '[ERROR] Tests run: 3, Failures: 1, Errors: 0, Skipped: 1, Time elapsed: 0.21 s <<< FAILURE!',
  '[ERROR] com.example.service.OrderServiceTest.testFind:12 expected:<1> but was:<2>',
  '[INFO] BUILD FAILURE',
].join('\n')
const bad = parseSurefire(failing)
check('should count tests, got ' + bad.tests, bad.tests === 3)
check('should count failures, got ' + bad.failures, bad.failures === 1)
check('should count skipped, got ' + bad.skipped, bad.skipped === 1)
check('should list the test class, got ' + JSON.stringify(bad.classes), bad.classes.includes('com.example.service.OrderServiceTest'))
check('should list a failing test, got ' + JSON.stringify(bad.failed), bad.failed.some(line => line.includes('testFind')))
check('a failure should not be ok', bad.ok === false)

const passing = [
  '[INFO] Running com.example.service.OrderServiceTest',
  '[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.05 s',
  '[INFO] BUILD SUCCESS',
].join('\n')
const good = parseSurefire(passing)
check('a passing build should be ok', good.ok === true)
check('a passing build should still count tests, got ' + good.tests, good.tests === 2)

if (failures.length > 0) {
  for (const failure of failures) console.error('FAIL:', failure)
  process.exit(1)
}
console.log('test-runner smoke OK — surefire parsed')
