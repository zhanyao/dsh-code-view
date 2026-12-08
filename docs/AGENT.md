# Agent code-reading tools

`dsh-code-view` exposes the project index to DSH agents as read-only tools. The
goal is fewer tool calls and less prompt context than `read` + `grep` for Java
navigation, while keeping exact line reads available.

## Tools

| Tool | Use it for | Returns |
|---|---|---|
| `code_status` | Check root / index readiness / tool metrics | Root, index state, counts |
| `code_search` | Find symbols, files, Spring endpoints, mapper statements | Locations + small metadata |
| `code_outline` | See a file's types/methods/fields | Skeleton with line numbers |
| `code_read` | Read one symbol body or a bounded range | Line-numbered snippet |
| `code_nav` | Definition / references / implementations / callers / callees / type hierarchy | Locations and usage counts |
| `code_diff` | Review working-tree changes | Changed files or unified diff |
| `code_context` | Assemble a budgeted context pack | Target body, type header, imports, mapper, tests |

All tools are read-only and stay inside the selected project root.

## When to use them

- **Find a definition** → `code_search` (symbol) or `code_nav` (definition), not grep.
- **Read a method** → `code_outline` first, then `code_read`; do not read a whole Java file by default.
- **Explain a call flow** → `code_context` (optionally with `code_nav` callers/callees).
- **Review edits** → `code_diff` first, then `code_read` on the changed symbols.
- **Non-Java files, exact arbitrary ranges, or regex over many files** → `read` / `grep`.

## Workflows

### Locate and read

```text
code_search { query: "CreateOrderReq", kind: "symbol" }
code_outline { path: ".../OrderService.java" }
code_read { path: ".../OrderService.java", symbol: "createOrder", maxLines: 120 }
```

### Trace an endpoint

```text
code_search { query: "/orders", kind: "endpoint" }
code_context { path: ".../OrderController.java", symbol: "create", budget: 12000 }
code_nav { action: "callees", path: "...", line: 42 }
```

### Review changes

```text
code_diff {}
code_diff { path: ".../OrderService.java" }
```

## Budgets and truncation

- `code_search`: default 20 results, max 80.
- `code_read`: default 120 lines, max 400.
- `code_context`: default ~14,000 characters, max 40,000.
- Every truncated result sets `truncated` and provides `next` where applicable.
- If the index is still building, tools return `reason: "index-not-ready"`; retry.

## Metrics

`code_status` returns per-tool call counts, error counts and average duration.
Use them to compare a task with the `read` + `grep` baseline.

## Safety

- Read-only: no file writes, no command execution, no network.
- Paths must resolve inside the selected project root.
- Callers/callees use the optional javac engine; when it is unavailable the tool
  reports `engine-unavailable` rather than guessing.
