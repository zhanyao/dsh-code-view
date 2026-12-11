# Security boundary

dsh-code-view runs inside the DSH host process and reads a user-chosen Java
project. This document lists exactly what it executes, what it writes, and what
it never does. It is the reference for static-scan warnings (for example the
`dsh.so` records, which flag `shellExec`, `childProcess` and `fsWrite` as
heuristic warnings).

## What it executes

| Command | Where | Why |
|---|---|---|
| `git status --porcelain`, `git diff`, `git show`, `git rev-parse` | project root | change list, diff view, merge check; argv array through `execFile` (no shell string) |
| `javac` / `java` | project root | the optional precise engine compiles a Maven module into a managed child process |
| `mvn -o dependency:build-classpath` | project root | classpath for the precise engine (`-o` = offline) |
| `mvn -o test -Dtest=<classes>` | project root | `code_test` writes no source and runs only the selected tests |
| Node worker threads | project root | parse Java files for the index |

No `eval`, no `shell: true`, no remote command execution, no network upload.
Commands are limited to the selected project root except `git`, which is
read-only.

## What it writes

| Path | Content | When |
|---|---|---|
| `<project>/.dsh-code-view/index/` | SQLite index (also excluded from Git) | background indexing |
| `<project>/.dsh-code-view/manifest.json` | schema/plugin version | index setup |
| `<project>/**/*.java`, mapper XML, config, Markdown, SQL | one indexed file | only when an agent calls `code_edit` / `code_write` (or the page saves an edit); mtime-checked and immediately re-indexed |
| `$DSH_HOME/code-view/roots.json` | last selected root | user picks a directory |
| `$DSH_HOME/code-view/settings.json` | page/settings-panel preferences | Save |
| `$DSH_HOME/code-view/host.log`, `client.log` | diagnostics | errors/hot-reload issues |
| `$DSH_HOME/skills/dsh-code-view/SKILL.md` | user-level agent skill | plugin activation |
| optional export documents | `symbols/<module>/…` under the project root | only when export is enabled |

The editor writes a **source file** only when the user presses Save; the write
checks the file's mtime first and refuses to overwrite a file changed on disk
(HTTP 409). Files over 8000 lines are read-only.

## Network and publishing

The plugin makes no outbound requests. `npm publish` runs only in GitHub Actions
with a trusted publisher (provenance), and `dsh.so`/market lists are updated by
their own crawlers from the public repository.

## Trust decisions for users

- Installing a plugin runs third-party code with the user's permissions; review
  the source or pin a commit/tag before installing.
- The precise engine executes the project's own build commands; use it only on
  projects you trust.
- Tool approvals in DSH remain the outer control; this plugin does not bypass
  them.

## Static-scan warning mapping (dsh.so)

The 12 warnings on the dsh.so record are all expected items from the categories
above: `shellExec` is the `git` argv call, `childProcess` is `javac`/`java` and
the development watcher, `fsWrite` is the index/manifest/export/skill/classpath
writes. There is no critical finding; the scan is heuristic, not an audit.