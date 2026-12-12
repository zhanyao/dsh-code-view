/**
 * Code-first enforcement.
 *
 * The prompt and post-execute nudge only advise; real models kept using
 * `pwsh` / `read` / `grep` / `edit` / `write` for repository work. This guard
 * denies those calls (with a concrete replacement) while the index is ready.
 * Shell for builds, git, logs, binaries and non-indexed languages stays allowed.
 * Everything is configurable through `enforceCodeFirst`.
 */

import { isAbsolute, resolve, sep } from 'node:path'

const INDEXED = /\.(java|xml|ya?ml|properties|md|markdown|sql)$/i
const SHELL = /^(?:pwsh|powershell|bash|sh|shell|exec|run_command|terminal)$/i
const SHELL_READ = /(?:get-childitem|select-string|get-content|grep|rg\b|find\b|cat\b|sed\b|awk\b)/i
const SHELL_NOT_READ = /(?:mvn|mvnw|gradle|git\b|npm|pnpm|yarn|node\b|javac|curl|invoke-webrequest|set-content|out-file|remove-item|new-item|move-item|copy-item|python|pytest|docker|kubectl|>)/i
const LOG_PATH = /(?:[\\/]logs?[\\/]|\.log\b)/i
const INTERNAL_PATH = /(?:\.dsh-code-view|node_modules|\.git[\\/]|target[\\/]|dist[\\/]|build[\\/])/i
const REPO_HINT = /(?:\.java\b|\.xml\b|src[\\/]|backend|controller|service|mapper|java\b)/i

function inside(root, path) {
  if (!root || !path) return false
  try {
    const absolute = isAbsolute(path) ? resolve(path) : resolve(root, path)
    const normalizedRoot = resolve(root)
    return absolute === normalizedRoot || absolute.toLowerCase().startsWith(normalizedRoot.toLowerCase() + sep)
  } catch {
    return false
  }
}

function argPath(args) {
  return String(args?.path || args?.file || args?.file_path || '')
}

export function classifyToolCall(exec, { root = '', ready = false } = {}) {
  if (!exec || !exec.agent) return null
  const name = String(exec.name || '')
  const args = exec.arguments || {}
  const path = argPath(args)

  if (name === 'read' && INDEXED.test(path) && inside(root, path)) {
    return {
      deny: true,
      reason: 'dsh-code-view blocked native read: use `code_read` for indexed files. Retry with code_read {"path":' + JSON.stringify(path) + ',"line":1}; it returns a bounded range and reports truncation.',
    }
  }

  if ((name === 'grep' || name === 'rg' || name === 'search') && outsideLog(path) && inside(root, path || root)) {
    const query = String(args.query || args.pattern || args.regex || '')
    return {
      deny: true,
      reason: 'dsh-code-view blocked native ' + name + ': use `code_search { kind: "text" }` for Java/XML/config/Markdown/SQL source text. Retry with code_search {"kind":"text","query":' + JSON.stringify(query || '<text>') + '}; it supports glob/scope/regex flags.',
    }
  }

  if (SHELL.test(name)) {
    const command = String(args.command || args.cmd || args.script || '')
    if (command && SHELL_READ.test(command) && !SHELL_NOT_READ.test(command) && !LOG_PATH.test(command) && !INTERNAL_PATH.test(command) && REPO_HINT.test(command)) {
      return {
        deny: true,
        reason: 'dsh-code-view blocked a shell read/search: use `code_search` (find), `code_outline` + `code_read` (read lines), `code_nav` (references), or `code_flow`/`code_impact`. Keep pwsh for mvn, git, logs, binaries and non-indexed languages.',
      }
    }
  }

  if (name === 'edit' && INDEXED.test(path) && inside(root, path)) {
    return {
      deny: true,
      reason: 'dsh-code-view blocked native edit for an indexed file: use `code_edit` (it re-indexes after writing). Retry with code_edit {"path":' + JSON.stringify(path) + ',"oldText":<same old_string>,"newText":<same new_string>,"replaceAll":false}.',
    }
  }

  if (name === 'write' && INDEXED.test(path) && inside(root, path)) {
    return {
      deny: true,
      reason: 'dsh-code-view blocked native write for an indexed file: use `code_write` with the same path and content; it writes, refreshes the index, and returns the change summary.',
    }
  }

  return null
}

function outsideLog(path) {
  return !LOG_PATH.test(path)
}

export function installCodeFirstGuard({ ctx, getSession, getRoots, enabled = () => true }) {
  if (!ctx || !ctx.tools || typeof ctx.tools.guard !== 'function') return null
  try {
    const dispose = ctx.tools.guard(exec => {
      try {
        if (!enabled()) return undefined
        const active = getSession && getSession()
        const root = getRoots ? (getRoots()[0] || '') : ''
        if (!root || !active || !active.builder || typeof active.builder.status !== 'function') return undefined
        const state = active.builder.status()
        const ready = state && state.state === 'ready'
        const decision = classifyToolCall(exec, { root, ready })
        if (!decision) return undefined
        if ((exec.name === 'read' || exec.name === 'grep' || exec.name === 'rg' || exec.name === 'search') && !ready) return undefined
        return decision.reason
      } catch {
        return undefined
      }
    })
    return typeof dispose === 'function' ? dispose : null
  } catch {
    return null
  }
}