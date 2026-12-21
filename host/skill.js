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
   \`code_conventions\` — read the project's own style (suffixes, response
   wrapper, layers, exceptions) before writing new code.
   \`code_sync\` — after editing files, update the index (git-driven; a non-git project falls back to one incremental scan; no watching).
2. \`code_search { query, kind }\` — find symbols, files, endpoints, mappers,
   annotations (\`kind: "annotation"\`), documentation text
   (\`kind: "concept"\`, Chinese included) or source text (\`kind: "text"\`, the
   grep replacement; supports regex/case/whole-word/glob).
3. \`code_outline { path }\` — see types/methods/fields with line numbers.
4. \`code_read { path, symbol | line, maxLines }\` — read only the snippet you need;
   a bare \`path\` starts at line 1, so Markdown/SQL/config reads do not need a line.
5. \`code_context { path, line | symbol }\` — get the target body plus type header,
   imports, callees, callers, mapper/endpoint and related tests in one budgeted call.
6. \`code_nav { action, path, line }\` — definition, references, implementations,
   callers, callees, supertypes/subtypes.
7. \`code_path { from, to }\` — shortest call chain between two methods, or the
   chain that reaches a type. Accepts \`Type.method\` or \`File.java:line\`.
   \`code_flow { entry }\` shows the whole request path (controller → service →
   mapper, with SQL tables) for an endpoint or method.
8. \`code_impact { subject, depth }\` — reverse call graph: transitive callers,
   affected HTTP endpoints and tests. Run it before changing a method. Pass
   \`table:<name>\`, \`config:<key>\` or \`endpoint:GET /path\` to switch to SQL,
   configuration or cross-module Feign impact.
9. \`code_diff\` — changed files or a unified diff before reading changed code.
10. \`code_verify { paths? }\` — compile the affected Maven module with javac and
    report errors for the files you touched (defaults to working-tree changes).
    Run it after editing; it never writes into the workspace.
11. \`code_test { paths?, classes? }\` — select the tests that call the changed
    types (or use the XTest name) and run them with Maven, reporting Surefire
    totals and failing tests. Slow; run \`code_verify\` first.
12. \`code_audit { rules? }\` — deterministic findings: controller→mapper
    layering, duplicate endpoint mappings, config keys never defined or never
    read, duplicate mapper statement ids, uncalled public service methods, and
    proxy failures (@Transactional/@Async private or self-invoked, non-public
    @Scheduled).
13. \`code_review { paths?, verify? }\` — one-call review of the working tree:
    touched symbols with caller counts, public signature / endpoint / config
    changes, javac verification and audit hits for the changed files.
14. \`code_merge_check { branch? }\` — index the target branch in a throwaway
    worktree and report call sites there that would break after the merge.

## Editing

\`code_edit\` replaces one hunk in one indexed file; \`code_edits\` applies several
hunks/files in one call; \`code_write\` creates or overwrites a file. They refresh
the index after writing, so verification and the next search see the change.

## Rules

- Do not read a whole Java file first; outline, then read the symbol.
- Use \`code_context\` when explaining or changing a method: it assembles the call
  chain and related files within a character budget.
- \`callers\` / \`callees\` come from the index (fast, no JDK); the compiler engine
  is only a fallback for positions the index cannot resolve.
- \`code_path\` answers "how does this reach that" in one call; reach for it
  before grepping through intermediate classes.
- \`code_impact\` answers "what breaks if I change this"; check it before editing
  a shared method.
- \`code_verify\` answers "did my edit compile"; run it after editing Java and
  trust only diagnostics in the files you passed (related-file ones can come
  from Lombok on implicitly compiled sources).
- Every result reports \`truncated\` and often \`next\`; continue only if needed.
- Read/search tools are read-only; edit/write tools are root-scoped and refresh the index.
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
