/**
 * Call-site extraction smoke test: parses a fixture and prints every recorded
 * call with its resolved owner FQN. Exits non-zero when a known call is
 * missing or resolved to the wrong owner.
 */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseJava } from '../host/java/parser.js'

const here = dirname(fileURLToPath(import.meta.url))
const file = process.argv[2] || join(here, 'fixtures', 'Calls.java')
const parsed = parseJava(await readFile(file, 'utf8'))

console.log('calls:', parsed.calls.length)
for (const call of parsed.calls) {
  console.log(
    `  ${call.fromType}.${call.fromMember} -> ${call.toType || '?'}#${call.name}/${call.arity}` +
    `${call.kind === 'new' ? ' (new)' : ''}${call.toSimple && !call.toType ? ' simple=' + call.toSimple : ''}` +
    `  at ${call.line}:${call.col}`,
  )
}

const calls = parsed.calls
const has = (fromMember, name, toType) =>
  calls.some(call => call.fromMember === fromMember && call.name === name && (!toType || call.toType === toType))

const cases = [
  ['expected a field-receiver call', has('place', 'find', 'com.example.users.UserService')],
  ['expected a field-receiver call on the repository', has('save', 'insert', 'com.example.orders.OrderRepository')],
  ['expected an unqualified call to resolve to the owner type', has('place', 'save', 'com.example.orders.OrderService')],
  ['expected an unqualified call to stay on the owner for unknown methods', has('place', 'requireNonNull')],
  ['expected a constructor call to resolve', has('place', 'Order', 'com.example.orders.Order')],
  ['expected a chained call to be kept without an owner', calls.some(call => call.name === 'orElseThrow' && !call.toType)],
]

let failed = 0
for (const [reason, ok] of cases) {
  if (!ok) {
    failed += 1
    console.error('FAIL:', reason)
  }
}
if (calls.length === 0) {
  failed += 1
  console.error('FAIL: no call sites were recorded')
}
if (failed > 0) process.exit(1)
console.log('calls smoke OK —', calls.length, 'call sites')
