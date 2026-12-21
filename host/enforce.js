/**
 * Code-first enforcement.
 *
 * The prompt and post-execute nudge only advise; real models kept using
 * `pwsh` / `read` / `grep` / `edit` / `write` for repository work. This guard
 * denies those calls (with a concrete replacement) while the index is ready.
 * Shell for builds, git, logs, binaries and non-indexed languages stays allowed.
 * Everything is configurable through `enforceCodeFirst`.
 */

import { basename, isAbsolute, resolve, sep } from 'node:path'

const INDEXED = /\.(java|xml|ya?ml|properties|md|markdown|sql)$/i
const NON_INDEXED = /\.(js|mjs|cjs|jsx|tsx|ts|css|scss|html|json|txt|sh|ps1|bat|cmd|py|go|rs|php|rb)$/i
/* The shell command carries filters and pipes after the extension, so the path
   checks above (which are end-anchored) cannot be reused for its detection. */
const INDEXED_IN_COMMAND = /\.(java|xml|ya?ml|properties|md|markdown|sql)\b/i
const NON_INDEXED_IN_COMMAND = /\.(js|mjs|cjs|jsx|tsx|ts|css|scss|html|json|txt|sh|ps1|bat|cmd|py|go|rs|php|rb)\b/i
const SHELL = /^(?:pwsh|powershell|bash|sh|shell|exec|run_command|terminal)$/i
const SHELL_READ = /(?:get-childitem|select-string|get-content|grep|rg\b|find\b|cat\b|sed\b|awk\b)/i
const SHELL_NOT_READ = /(?:mvn|mvnw|gradle|git\b|npm|pnpm|yarn|node\b|javac|curl|invoke-webrequest|set-content|out-file|remove-item|new-item|move-item|copy-item|python|pytest|docker|kubectl|>)/i
const LOG_PATH = /(?:[\\/]logs?[\\/]|\.log\b)/i
const INTERNAL_PATH = /(?:\.dsh-code-view|node_modules|\.git[\\/]|target[\\/]|dist[\\/]|build[\\/])/i
const SOURCE_PATH = /(?:^|[\\/])(?:src|backend|controller|service|mapper|repository)(?:[\\/_-]|$)/i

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

/**
 * A shell command is a read/search of the code index only when it actually
 * points at the selected root, an indexed file type, or a directory inside the
 * shell's working directory. A generic `service`/`backend` word in a path must
 * not block reading an unrelated JS/TS plugin file.
 */
function shellReadsIndexed(command, root, args = {}) {
  const text = String(command || '')
  if (NON_INDEXED_IN_COMMAND.test(text) && !INDEXED_IN_COMMAND.test(text)) return false
  const normalizedRoot = resolve(root || '').replace(/\\/g, '/').toLowerCase()
  const normalizedCommand = text.replace(/\\/g, '/').toLowerCase()
  const rootName = basename(root || '').toLowerCase()
  const touchesRoot = normalizedRoot !== '' && (
    normalizedCommand.includes(normalizedRoot) ||
    (rootName !== '' && normalizedCommand.includes(rootName))
  )
  const workdir = String(args.workdir || args.cwd || '')
  const workdirInside = Boolean(root && workdir && inside(root, workdir))
  return touchesRoot || workdirInside || INDEXED_IN_COMMAND.test(text) || SOURCE_PATH.test(text)
}

function classifyShellRead(args) {
  const command = String(args.command || args.cmd || args.script || '')
  return command && SHELL_READ.test(command)
    && !SHELL_NOT_READ.test(command)
    && !LOG_PATH.test(command)
    && !INTERNAL_PATH.test(command)
}

/** File headers in the DSH apply_patch format, including a move destination. */
function patchPaths(patch) {
  const text = Array.isArray(patch) ? patch.join('\n') : String(patch || '')
  const paths = []
  const pattern = /^\s*\*\*\* (?:Update File|Add File|Delete File|Move to):\s*(.+?)\s*$/gm
  let match
  while ((match = pattern.exec(text))) paths.push(match[1])
  return [...new Set(paths)]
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

  if (name === 'grep' || name === 'rg' || name === 'search') {
    const glob = String(args.glob || '')
    const nonIndexedTarget = NON_INDEXED.test(path) || NON_INDEXED.test(glob)
    if (!nonIndexedTarget && outsideLog(path) && inside(root, path || root)) {
      const query = String(args.query || args.pattern || args.regex || '')
      return {
        deny: true,
        reason: 'dsh-code-view blocked native ' + name + ': use `code_search { kind: "text" }` for Java/XML/config/Markdown/SQL source text. Retry with code_search {"kind":"text","query":' + JSON.stringify(query || '<text>') + '}; it supports glob/scope/regex flags.',
      }
    }
  }

  if (SHELL.test(name)) {
    const argsForShell = args || {}
    if (classifyShellRead(argsForShell) && shellReadsIndexed(argsForShell.command || argsForShell.cmd || argsForShell.script || '', root, argsForShell)) {
      return {
        deny: true,
        reason: 'dsh-code-view blocked a shell read/search of indexed source: use `code_search` (find), `code_outline` + `code_read` (read lines), `code_nav` (references), or `code_flow`/`code_impact`. Shell for mvn, git, logs, binaries and non-indexed JS/TS/CSS stays allowed.',
      }
    }
  }

  if (name === 'edit' && INDEXED.test(path) && inside(root, path)) {
    return {
      deny: true,
      reason: 'dsh-code-view blocked native edit for an indexed file: use `code_edit` (it re-indexes after writing). Retry with code_edit {"path":' + JSON.stringify(path) + ',"oldText":<same old_string>,"newText":<same new_string>,"replaceAll":false}.',
    }
  }

  if (name === 'apply_patch') {
    const patch = args.patch ?? args.input ?? args.content ?? args.text ?? ''
    const touched = patchPaths(patch).filter(candidate => INDEXED.test(candidate) && inside(root, candidate))
    if (touched.length > 0) {
      return {
        deny: true,
        reason: 'dsh-code-view blocked native apply_patch for indexed source (' + touched.slice(0, 5).join(', ') + '): use `code_edits` for several hunks/files, `code_edit` for one file, or `code_write` for a new file; they refresh the index and keep verification aligned.',
      }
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
