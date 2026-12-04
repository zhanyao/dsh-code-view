/** Parse a few real Java files and print what the declaration parser found. */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseJava } from '../host/java/parser.js'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const samples = process.argv.slice(2)
if (samples.length === 0) {
  samples.push(join(root, 'test', 'fixtures', 'Sample.java'))
}

for (const file of samples) {
  const text = await readFile(file, 'utf8')
  const parsed = parseJava(text)
  console.log('==', file)
  console.log('package:', parsed.package, '| imports:', parsed.imports.length, '| types:', parsed.types.length, '| members:', parsed.members.length)
  for (const type of parsed.types) {
    console.log(`  ${type.kind} ${type.fqn} :${type.line} extends=${type.extends.join(',')} implements=${type.implements.join(',')}`)
    for (const member of type.members) {
      console.log(`    ${member.kind} ${member.name}${member.arity !== null && member.arity !== undefined ? '/' + member.arity : ''} :${member.line}  ${member.signature}`)
    }
  }
}
