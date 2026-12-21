/**
 * Advisory nudge: when the model greps or reads Java files, append one
 * model-visible note suggesting the indexed code tools. It never blocks,
 * rewrites, or repeats the call, and it fires at most once per agent per
 * ten minutes.
 */
import { randomUUID } from 'node:crypto'

const COOLDOWN_MS = 10 * 60 * 1000
const SUMMARY = 'Indexed source: prefer code_* tools'
const INDEXED_SOURCE = /\.(java|xml|ya?ml|properties|md|markdown|sql)(\b|:|$)/i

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
      const command = String(args.command || args.cmd || args.script || '')
      const body = textBlocks(result)
      const indexedRead = name === 'read' && INDEXED_SOURCE.test(path)
      const indexedGrep = (name === 'grep' || name === 'rg' || name === 'search') && INDEXED_SOURCE.test(body + ' ' + path)
      // Shell is the dominant discovery path for some agents; Get-ChildItem /
      // Select-String / Get-Content bypass the grep/read hint, so nudge those
      // when the command is clearly searching repository source.
      const shellName = /^(?:pwsh|powershell|bash|sh|shell|exec|run_command|terminal)$/i.test(name)
      const shellDiscovery = shellName &&
        /(?:get-childitem|select-string|get-content|grep|rg\b|find\b|cat\b|type\b|sed\b|awk\b)/i.test(command) &&
        /(?:\.java\b|\.xml\b|\.ya?ml\b|\.properties\b|\.md\b|\.markdown\b|\.sql\b|src[\\/]|docs?[\\/]|backend|controller|service|mapper|java\b)/i.test(command)
      if (!indexedRead && !indexedGrep && !shellDiscovery) return decision

      const now = Date.now()
      const previous = lastAdvice.get(agent) || 0
      if (now - previous < COOLDOWN_MS) return decision
      lastAdvice.set(agent, now)

      const note = shellDiscovery
        ? 'Note: this shell result came from repository discovery/reading. For indexed source (Java, mapper XML, application config, Markdown and SQL), prefer `code_search` (find text/symbols), then `code_outline` + `code_read` (read the relevant lines). Shell remains right for `mvn`, git, logs, binaries, non-indexed languages, or when `code_status` reports no root/index building.'
        : 'Note: this result came from indexed source. Prefer the indexed tools: `code_search` (find), `code_outline` + `code_read` (read a method or document), `code_context` (call chain), `code_nav` (references/implementations), and `code_status` once if you have not checked the index.'
      // Attach the note to the tool result itself. A separate user message is
      // easy for the model to treat as unrelated chatter; result content is the
      // thing it just asked for.
      const content = Array.isArray(decision.content)
        ? decision.content
        : (Array.isArray(result && result.content) ? result.content : [])
      if (decision.kind === 'accept' && (!('value' in decision) || decision.value === undefined)) {
        return { ...decision, content: [...content, { type: 'text', text: note }] }
      }
      const context = {
        role: 'user',
        id: 'dsh-code-view-' + randomUUID(),
        content: [{ type: 'text', text: note }],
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
