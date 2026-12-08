/**
 * Install a small user-level skill so agents know when to use the code index
 * tools instead of raw read/grep. The file is managed only when it carries our
 * marker; a user-edited copy is left untouched.
 */
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const MARKER = '<!-- managed-by: dsh-code-view -->'
const NAME = 'dsh-code-view'

const BODY = `${MARKER}
---
name: ${NAME}
description: Read Java code through the DSH code index: locate symbols, read a method with its type context, trace callers/callees, and review diffs with fewer tool calls than grep+read.
whenToUse: When the user asks where a Java symbol is defined, what calls it, how a method or endpoint works, or to review changed Java files in a project already opened in the Code tab.
---

# Reading Java with the code index

Prefer the \`code_*\` tools over \`read\` + \`grep\` for Java navigation. The index
returns small locations and bounded snippets; \`read\` is still right for exact
non-indexed ranges, non-Java files, and regex over many files.

## Workflow

1. \`code_status\` — confirm the root and that the index is ready.
2. \`code_search { query, kind }\` — find symbols, files, endpoints or mappers.
3. \`code_outline { path }\` — see types/methods/fields with line numbers.
4. \`code_read { path, symbol | line, maxLines }\` — read only the snippet you need.
5. \`code_context { path, line | symbol }\` — get the target body plus type header,
   imports, callees, callers, mapper/endpoint and related tests in one budgeted call.
6. \`code_nav { action, path, line }\` — definition, references, implementations,
   callers, callees, supertypes/subtypes.
7. \`code_diff\` — changed files or a unified diff before reading changed code.

## Rules

- Do not read a whole Java file first; outline, then read the symbol.
- Use \`code_context\` when explaining or changing a method: it assembles the call
  chain and related files within a character budget.
- Treat \`callees\` / \`callers\` from context as index matches; use \`code_nav\`
  when you need the precise compiler engine.
- Every result reports \`truncated\` and often \`next\`; continue only if needed.
- All tools are read-only and root-scoped.
`

export async function installAgentSkill({ log } = {}) {
  try {
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    const dir = join(home, 'skills', NAME)
    const file = join(dir, 'SKILL.md')
    let current = ''
    try { current = await fs.readFile(file, 'utf8') } catch { /* new */ }
    if (current && !current.includes(MARKER)) return false
    if (current === BODY) return false
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(file, BODY, 'utf8')
    if (log) log('agent skill installed: %s', file)
    return true
  } catch (error) {
    if (log) log('agent skill install failed: %s', error?.message)
    return false
  }
}
