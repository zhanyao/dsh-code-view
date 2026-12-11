/**
 * The post-execute nudge must attach its note to the tool result (not only as a
 * separate user message), trigger on shell discovery, and stay silent for
 * code_* tools and during the cooldown.
 */

import { installCodeViewNudge } from '../host/nudge.js'

let listener = null
const ctx = { on: (name, handler) => { listener = handler; return () => {} } }
if (!installCodeViewNudge({ ctx, log: () => {} })) throw new Error('nudge did not register')
if (typeof listener !== 'function') throw new Error('nudge listener missing')

const agent = {}
const exec = {
  name: 'pwsh',
  agent,
  arguments: { command: 'Get-ChildItem -Recurse -Filter *.java | Select-String "GoodsService"' },
}
const result = { content: [{ type: 'text', text: 'native output' }] }
const decision = await listener(exec, result, async () => ({ kind: 'accept' }))
if (!Array.isArray(decision.content) || decision.content.length < 2) throw new Error('note was not appended to result content')
if (!String(decision.content[1].text).includes('code_search')) throw new Error('note does not mention code_search')
if (decision.content[0].text !== 'native output') throw new Error('original content was lost')

const afterCooldown = await listener(exec, result, async () => ({ kind: 'accept' }))
if (afterCooldown.content && afterCooldown.content.length > 1) throw new Error('cooldown did not suppress the second note')

const codeDecision = await listener({ name: 'code_search', agent, arguments: {} }, { content: [] }, async () => ({ kind: 'accept' }))
if (!codeDecision || codeDecision.content) throw new Error('code_* should not be nudged')

const build = await listener({ name: 'pwsh', agent: {}, arguments: { command: 'mvn -o test' } }, { content: [{ type: 'text', text: 'ok' }] }, async () => ({ kind: 'accept' }))
if (build.content && build.content.length > 1) throw new Error('build commands should not be nudged')

console.log('nudge smoke OK — shell note embedded, code/build/cooldown suppressed')