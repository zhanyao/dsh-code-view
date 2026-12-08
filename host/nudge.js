/**
 * Advisory nudge: when the model greps or reads Java files, append one
 * model-visible note suggesting the indexed code tools. It never blocks,
 * rewrites, or repeats the call, and it fires at most once per agent per
 * ten minutes.
 */
import { randomUUID } from 'node:crypto'

const COOLDOWN_MS = 10 * 60 * 1000
const SUMMARY = 'Java code: prefer code_* tools'

function textBlocks(result) {
  const content = result && result.content
  if (!Array.isArray(content)) return ''
  return content.map(block => (block && block.type === 'text' ? block.text || '' : '')).join('\n')
}

export function installCodeViewNudge({ ctx, log }) {
  if (!ctx || typeof ctx.on !== 'function') return null
  const lastAdvice = new WeakMap()

  const listener = async (exec, result, next) => {
    const decision = await next()
    try {
      const agent = exec && exec.agent
      if (!agent) return decision
      const name = String(exec.name || '')
      if (name.startsWith('code_')) return decision
      const args = exec.arguments || {}
      const path = String(args.path || args.file || '')
      const body = textBlocks(result)
      const javaRead = name === 'read' && /\.java$/i.test(path)
      const javaGrep = (name === 'grep' || name === 'rg' || name === 'search') && /\.java(\b|:|$)/i.test(body + ' ' + path)
      if (!javaRead && !javaGrep) return decision

      const now = Date.now()
      const previous = lastAdvice.get(agent) || 0
      if (now - previous < COOLDOWN_MS) return decision
      lastAdvice.set(agent, now)

      const context = {
        role: 'user',
        id: 'dsh-code-view-' + randomUUID(),
        content: [{
          type: 'text',
          text: 'This result came from Java code. Prefer the indexed tools: `code_search` (find), `code_outline` + `code_read` (read a method), `code_context` (call chain), `code_nav` (references/implementations), and `code_status` once if you have not checked the index. Keep `read`/`grep` for non-Java files and exact line ranges.',
        }],
        source: { kind: 'dsh-code-view', form: 'notice', summary: SUMMARY },
      }
      return { ...decision, additionalContexts: [context, ...(decision.additionalContexts || [])] }
    } catch (error) {
      if (log) log('code-view nudge failed: %s', error?.message)
      return decision
    }
  }

  try {
    const dispose = ctx.on('tools/post-execute', listener)
    return typeof dispose === 'function' ? dispose : null
  } catch (error) {
    if (log) log('code-view nudge registration failed: %s', error?.message)
    return null
  }
}
