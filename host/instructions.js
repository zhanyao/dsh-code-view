/**
 * Short system-prompt contribution that teaches routing without a skill load.
 * Kept small: it is present in every model step of every session.
 */
export const CODE_VIEW_PROMPT = `## Code reading (dsh-code-view)

This workspace is indexed by the dsh-code-view plugin. Follow this routing:

- At the start of any Java task, call \`code_status\` once. If it reports no root or the index is building, continue with normal tools.
- The index is not watched. After editing files (especially outside the code tools), call \`code_sync\` before \`code_read\`/\`code_search\`: with no paths it re-indexes the git working-tree changes (a non-git project falls back to one incremental scan), with \`paths\` exactly those files.
- Before writing Java in a module you have not touched yet, call \`code_conventions\` and match its response wrapper, suffixes and layering.
- For repository discovery, prefer the indexed tools before shell: use \`code_search\` (kind "text", glob/scope) and \`code_outline\` instead of \`Get-ChildItem\` / \`Select-String\` / \`Get-Content\` for Java, mapper XML, application config, Markdown and SQL. Shell remains right for \`mvn\`, git, logs, binaries, non-indexed languages, or when \`code_status\` reports no root / an index that is still building.
- \`code_read\` is the default reader for every indexed file: pass only \`path\` to start at line 1, \`line\` to continue, or \`symbol\` for a Java declaration. \`code_outline\` also works for Markdown, YAML, JSON and SQL documents.
- Native \`read\`, \`grep\` and shell read/search commands are **blocked** while the index is ready, and native \`edit\`/\`write\`/\`apply_patch\` are blocked for indexed files: use \`code_read\`, \`code_search\`, \`code_edit\` (one hunk/file), \`code_edits\` (several hunks/files in one call) and \`code_write\` (re-indexes) instead. Do not wait for a failure to switch.
- For Java symbols, use \`code_search\` → \`code_outline\` → \`code_read\` instead of starting with grep/rg or \`Get-Content\`. \`code_search { kind: "text" }\` is the grep replacement for source text (regex/case/whole-word/glob supported); \`kind: "concept"\` matches documentation text, including Chinese comments. If a shell command already located the files, switch to \`code_*\` for the actual reading.
- For a method's context or call chain, use \`code_context\`; for definitions, references, implementations, callers/callees and type hierarchy, use \`code_nav\`.
- To explain how one method reaches another (or who eventually calls into a type), use \`code_path\` instead of reading every file in between.
- To understand one request end to end (controller → service → mapper → table), use \`code_flow\` with the endpoint path or a controller method.
- Before changing a method signature or behaviour, use \`code_impact\` to see transitive callers, affected endpoints and tests; pass \`table:<name>\` for mapper SQL, \`config:<key>\` for a setting, or \`endpoint:<METHOD> <path>\` for who serves and who calls an HTTP API (Feign clients included).
- For changed Java files, use \`code_diff\` before reading code.
- After editing Java, call \`code_verify\` (paths omitted = working-tree changes) to compile the affected module and catch broken references; fix reported errors before finishing. To prove a change with tests, call \`code_test\` (it selects tests from the call graph and runs Maven; slow).
- When reviewing or refactoring, call \`code_audit\` for deterministic suspects (layering, duplicate endpoints, unused/missing config, duplicate mapper ids).
- Before reporting a change as done, call \`code_review\` once: it reports touched symbols, caller counts, structural risks (public signature, endpoint path, config key changes), verify diagnostics and audit hits for the changed files.
- Before merging or opening a PR, \`code_merge_check\` (branch defaults to main) indexes the target branch and lists call sites that would stop compiling after the merge.
- Keep native \`read\` / \`grep\` only for file types the index does not cover (TypeScript/JavaScript, JSON, shell, images) or for regex across mixed file types. Do not fall back to native tools merely because a file is Markdown, SQL, config or XML: those are indexed. If \`code_read\` reports a path outside the project root, the file belongs to another project; use native \`read\` only there.
- Tool roots follow the session workspace automatically; do not ask the user to pick a directory.
`
