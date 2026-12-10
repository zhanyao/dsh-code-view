/**
 * Targeted test runs: the "verify" half that compilation cannot do.
 *
 * Selection happens in the query layer (`query.testsFor`) from the call graph,
 * this module only knows how to run Maven and read Surefire's summary back.
 */
import { spawn } from 'node:child_process'
import { pickMvn } from './javac/engine.js'

/** Parse Surefire/Maven output: totals, test classes and failing test names. */
export function parseSurefire(output) {
  const text = String(output || '')
  const summary = { tests: 0, failures: 0, errors: 0, skipped: 0 }
  for (const match of text.matchAll(/Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)/g)) {
    summary.tests += Number(match[1])
    summary.failures += Number(match[2])
    summary.errors += Number(match[3])
    summary.skipped += Number(match[4])
  }
  const classes = [...new Set([...text.matchAll(/(?:Running|Tests run:.*in)\s+([\w.$]+)/g)].map(match => match[1]))]
  const failed = [...new Set([...text.matchAll(/\[ERROR\]\s+([\w.$]+(?:#[\w$]+)?[^\n]*)/g)].map(match => match[1]))].slice(0, 20)
  return { ...summary, classes, failed, ok: summary.failures === 0 && summary.errors === 0 }
}

export function runTests({ cwd, classes, timeoutMs = 900000 }) {
  const mvn = pickMvn()
  const args = ['-o', '-B', '-DskipITs', '-DfailIfNoTests=false', '-Dtest=' + classes.join(','), 'test']
  return new Promise(resolvePromise => {
    let output = ''
    let child = null
    let settled = false
    const finish = result => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise(result)
    }
    const timer = setTimeout(() => {
      try { child?.kill() } catch { /* already gone */ }
      finish({ ok: false, timedOut: true, code: -1, output: output.slice(-8000), summary: parseSurefire(output), command: mvn + ' ' + args.join(' ') })
    }, Math.max(30_000, Math.min(3_600_000, Number(timeoutMs) || 900_000)))
    try {
      child = spawn(mvn, args, { cwd, windowsHide: true })
    } catch (error) {
      finish({ ok: false, code: -1, output: String(error?.message || error) })
      return
    }
    child.stdout.on('data', chunk => { output += chunk; if (output.length > 400_000) output = output.slice(-200_000) })
    child.stderr.on('data', chunk => { output += chunk; if (output.length > 400_000) output = output.slice(-200_000) })
    child.on('error', error => finish({ ok: false, code: -1, output: output + String(error?.message || error) }))
    child.on('close', code => finish({ ok: code === 0, code, output, summary: parseSurefire(output), command: mvn + ' ' + args.join(' ') }))
  })
}
