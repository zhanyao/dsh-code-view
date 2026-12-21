/**
 * Report recorder: token estimates, baseline, aggregation and export.
 * Uses a throwaway database and files; no project index is needed.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createReport, estimateTokens, baselineTokens } from '../host/report.js'

const dir = mkdtempSync(join(tmpdir(), 'cv-report-'))
const sourceFile = join(dir, 'Foo.java')
writeFileSync(sourceFile, 'class Foo {\n' + '  void bar() { System.out.println("x"); }\n'.repeat(20) + '}\n')

const report = createReport({ file: join(dir, 'report.db'), log: () => {} })
if (!report.available) throw new Error('report database did not open')

const text = 'Foo.java:1  class Foo'
report.record({
  name: 'code_read',
  args: { path: sourceFile, line: 1, maxLines: 2 },
  value: { path: sourceFile },
  text,
  ms: 12,
  ok: true,
  root: dir,
  sessionId: 'session-1',
  source: 'agent',
})
report.record({
  name: 'code_status',
  args: {},
  value: { ok: true },
  text: 'ready',
  ms: 2,
  ok: true,
  root: dir,
  sessionId: 'session-1',
  source: 'agent',
})
report.record({
  name: 'code_verify',
  args: { paths: [sourceFile] },
  value: null,
  text: 'compile failed',
  ms: 40,
  ok: false,
  root: dir,
  sessionId: 'session-2',
  source: 'agent',
})
report.record({
  name: 'pwsh',
  args: { command: 'Get-ChildItem' },
  value: null,
  text: 'native tool output',
  ms: 0,
  ok: true,
  root: dir,
  sessionId: 'session-1',
  source: 'agent',
})
report.record({
  name: 'code_edit',
  args: { path: sourceFile, oldText: 'old', newText: 'new' },
  value: { path: sourceFile },
  text: 'edited Foo.java',
  ms: 8,
  ok: true,
  root: dir,
  sessionId: 'session-2',
  source: 'agent',
})
report.record({
  name: 'read',
  args: { file_path: sourceFile },
  value: null,
  text: 'native read output',
  ms: 1,
  ok: true,
  root: dir,
  sessionId: 'session-2',
  source: 'agent',
})
report.record({
  name: 'edit',
  args: { path: sourceFile },
  value: null,
  text: 'native edit',
  ms: 1,
  ok: true,
  root: dir,
  sessionId: 'session-2',
  source: 'agent',
})

const result = report.query({ days: 30, root: dir })
if (result.summary.calls !== 7) throw new Error('expected 7 calls, got ' + result.summary.calls)
if (result.summary.codeCalls !== 4) throw new Error('expected 4 code_* calls, got ' + result.summary.codeCalls)
if (result.summary.nativeCalls !== 3) throw new Error('expected 3 native calls, got ' + result.summary.nativeCalls)
if (result.summary.codeReadSearchCalls !== 1) throw new Error('expected one code read/search call')
if (result.summary.nativeReadSearchCalls !== 1) throw new Error('expected one native read/search call')
if (result.summary.readSearchShare !== 0.5) throw new Error('expected a 50% read/search share')
if (result.summary.codeEditCalls !== 1) throw new Error('expected one code edit call')
if (result.summary.nativeEditCalls !== 1) throw new Error('expected one native edit call')
if (result.summary.editShare !== 0.5) throw new Error('expected a 50% edit share')
if (result.summary.nativeCodeCalls !== 2) throw new Error('expected two comparable native calls')
if (result.summary.codeTaskShare !== 4 / 6) throw new Error('expected a 4/6 comparable code share')
if (result.summary.excludedCalls !== 1) throw new Error('expected one excluded non-code call')
if (result.summary.sessions !== 2) throw new Error('expected 2 sessions, got ' + result.summary.sessions)
if (!(result.summary.savedTokens > 0)) throw new Error('expected a positive estimate for code_read')
if (!result.tools.some(row => row.tool === 'code_read')) throw new Error('code_read missing from tools')
if (!result.recent.some(row => row.tool === 'code_read')) throw new Error('code_read missing from recent')
if (result.recent.find(row => row.tool === 'code_verify').ok !== false) throw new Error('failed call should be marked not ok')
if (!String(result.recent.find(row => row.tool === 'read').subject).includes('Foo.java')) throw new Error('native read subject should record file_path')
if (result.profile !== null) throw new Error('profile should stay null without one')

const csv = report.exportCsv({ days: 30, root: dir })
if (!csv.includes('code_read') || !csv.includes('code_verify') || !csv.includes('pwsh')) throw new Error('csv export is missing calls')
const cleared = report.clear()
if (cleared !== 7) throw new Error('expected 7 rows cleared, got ' + cleared)
if (report.query({ days: 30 }).summary.calls !== 0) throw new Error('query should be empty after clear')
report.close()

if (estimateTokens('abcd') !== 1) throw new Error('ASCII token estimate changed')
if (!(baselineTokens('code_read', { path: sourceFile }, { path: sourceFile }) > 0)) throw new Error('baseline should see the file')
if (baselineTokens('code_status', {}, {}) !== 0) throw new Error('status has no read baseline')

rmSync(dir, { recursive: true, force: true })
console.log('report smoke OK — estimates, baseline, aggregation, export, clear')
