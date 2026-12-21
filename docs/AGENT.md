# Agent code-reading tools

[中文](#chinese) | [English](#english)

<a id="chinese"></a>
## 中文

`dsh-code-view` 把项目索引以代码工具的形式提供给 DSH Agent（读/搜工具只读，`code_edit` / `code_edits` / `code_write` 写索引文件并刷新索引）。目标是在 Java 导航上比
`read` + `grep` 使用更少的工具调用和更少的上下文，同时保留精确行读取。

### 工具

| 工具 | 用途 | 返回 |
|---|---|---|
| `code_status` | 查看根目录 / 索引状态 / 工具指标 | 根目录、索引状态、统计 |
| `code_sync` | 按需更新索引（不监听文件） | 重建了哪些文件、索引状态 |
| `code_conventions` | 归纳项目约定：类型后缀、方法前缀、响应包装、分层、异常、测试占比 | 带计数的统计摘要 |
| `code_search` | 查找符号、文件、Spring 接口、Mapper statement、注解、文档文本（`kind: "concept"`）、源码文本（`kind: "text"`，grep 替代，支持 regex/整词/glob/范围） | 位置 + 少量元数据 |
| `code_outline` | 查看文件声明/章节：Java 类型/方法/字段、Markdown 标题、YAML/JSON 键、SQL 表 | 带行号的骨架 |
| `code_read` | 读取文件、一个符号或有限行区间；裸 `path` 从第 1 行开始 | 带行号的代码片段 |
| `code_nav` | 定义 / 引用 / 实现 / 调用者 / 被调用 / 类型层次 | 位置与使用统计 |
| `code_path` | 两个方法之间的最短调用链 | 逐跳的方法位置与调用点 |
| `code_flow` | 一个请求的压缩调用链（Controller → Service → Mapper） | 带 SQL 表的分层调用树 |
| `code_impact` | 反向调用图：谁会被影响（`table:表名` 查 SQL、`config:键名` 查配置、`endpoint:GET /p` 查接口的上下游） | 分层调用者、接口与测试、Mapper 语句、配置定义与读取点、Feign 客户端与调用方 |
| `code_diff` | 查看工作区改动 | 变更文件列表或统一 diff |
| `code_verify` | 用 javac 编译受影响的 Maven 模块 | 目标文件的错误/警告（含相关文件） |
| `code_test` | 选出并运行覆盖改动的测试（调用关系 + `XTest` 命名） | 选中的测试类、Surefire 通过/失败数 |
| `code_audit` | 确定性质量规则：分层、重复接口、配置、Mapper、未调用方法 | 带位置与计数的发现清单 |
| `code_review` | 一次给出改动审阅包：改动符号、调用者、风险、验证与审计 | 逐文件的符号/风险清单 + 汇总 |
| `code_merge_check` | 语义级合并预检：索引目标分支，找出合并后会编译失败的调用点 | 双向断链清单 + 签名变化 |
| `code_context` | 组装带预算的上下文包 | 目标方法体、类型头、imports、Mapper、测试 |
| `code_edit` | Replace one hunk in one indexed file and refresh the index | Replacement count |
| `code_edits` | Replace several hunks/files in one call | Per-file replacement counts |
| `code_write` | Create or overwrite one indexed file and refresh the index | Bytes, created flag |
| `code_edit` | 单文件单段替换并刷新索引 | 替换数 |
| `code_edits` | 多文件/多段替换（一次调用） | 逐文件替换数 |
| `code_write` | 创建或覆盖一个文件并刷新索引 | 字节数、是否新建 |

读/搜工具只读；`code_edit` / `code_edits` / `code_write` 写索引文件并刷新索引。默认 `enforceCodeFirst` 会拦截原生 `read` / `grep` / shell 读搜以及索引文件的 `edit` / `write` / `apply_patch`，并返回具体替代调用；shell 仍用于 mvn、git、日志、二进制和非索引语言。工具优先使用会话工作区（含 `pom.xml` / `build.gradle`）作为项目根；没有构建文件时回退到页面手动选择的根。

### 什么时候使用

- **找定义** → `code_search`（symbol）或 `code_nav`（definition），不要先 grep。
- **动手写代码前** → `code_conventions`：看这个项目用什么响应包装、什么类后缀、Controller 会不会直接调 Mapper。
- **按含义找代码** → `code_search { kind: "concept" }`：匹配 Javadoc/注释（中文按二元组切分，"退款" 能命中 "计算退款金额"）。
- **找源码文本（grep 的替代）** → `code_search { kind: "text" }`：走分块内容索引，覆盖 Java / Mapper XML / 配置 / Markdown，支持 `regex` / `caseSensitive` / `wholeWord` / `glob` / `scope`，返回 `文件:行:列 + 预览`；比 grep 快且 token 少。
- **读一个方法或文档** → 先 `code_outline`，再 `code_read`；`code_read` 只给 `path` 时从第 1 行开始，Markdown/SQL/配置不需要先找行号。
- **解释调用流程** → `code_context`（可配合 `code_nav` 的 callers/callees），或直接用 `code_path` 拿整条链。
- **审查改动** → 先 `code_diff`，再对变更符号 `code_read`。
- **改完验证** → `code_verify`（默认验证工作区改动的 Java 文件）：用 javac 编译所在 Maven 模块，返回错误/警告；只看请求文件里的诊断，相关文件的报错多来自 Lombok 对隐式编译源文件的限制。
- **验证测试通过** → `code_test`：按调用关系找出 `src/test` 下调用改动类型的测试类（并回退到 `XTest` 命名），在所属模块跑 `mvn -o test -Dtest=...`，返回 Surefire 的 tests/failures/errors/skipped 与失败用例名；也可用 `classes` 直接指定。慢（秒到分钟），先 `code_verify` 再 `code_test`。
- **审查 / 重构前** → `code_audit`：分层违规、重复接口路径、未定义或未读取的配置键、重复 Mapper statement、没人调用的 public 方法（候选），以及代理失效类问题（`@Transactional`/`@Async` 标在 private 上、自调用、`@Scheduled` 非 public）。
- **报告完成前** → `code_review`：一次拿到改动符号、调用者数量、公开签名/接口路径/配置键变化、编译诊断和改动文件相关的审计发现。
- **合并 / 开 PR 前** → `code_merge_check`（默认对 `main`）：在临时 worktree 里索引目标分支，列出合并后会编译失败的调用点；首次调用要建索引（秒级到数十秒），同一 commit 复用时是增量。
- **非 Java 文件、任意精确行区间、跨文件正则** → 仍用 `read` / `grep`。

### 工作流

先看约定（写新代码前）：

```text
code_conventions { limit: 12 }
```

定位并读取：

```text
code_search { query: "CreateOrderReq", kind: "symbol" }
code_outline { path: ".../OrderService.java" }
code_read { path: ".../OrderService.java", symbol: "createOrder", maxLines: 120 }
```

追踪一个接口：

```text
code_search { query: "/orders", kind: "endpoint" }
code_context { path: ".../OrderController.java", symbol: "create", budget: 12000 }
code_nav { action: "callees", path: "...", line: 42 }
```

追踪一条调用链：

```text
code_path { from: "OrderController.create", to: "OrderRepository.insert" }
code_path { from: "src/main/java/OrderController.java:42", to: "OrderService" }
// OrderService#find/2 pins one overload (argument count)
```

理解一个请求：

```text
code_flow { entry: "POST /orders/{id}/cancel" }
code_flow { entry: "OrderController.cancel", depth: 5, breadth: 4 }
```

改动前评估影响：

```text
code_impact { subject: "OrderService#place", depth: 3 }
code_impact { subject: "table:order_item" }
code_impact { subject: "config:app.timeout" }
code_impact { subject: "endpoint:GET /orders/{id}" }
```

审查改动：

```text
code_diff {}
code_diff { path: ".../OrderService.java" }
code_verify { paths: [".../OrderService.java"] }
```

### 索引更新（不监听文件）

宿主不挂 `fs.watch`：大仓库上递归监听会为构建输出和编辑器临时文件产生大量唤醒与句柄开销。索引按需更新：

- `code_sync { paths }`：只重建指定文件（不需要 git）；不给路径时问 `git status` 哪些文件变了，只重建这些；**不是 git 仓库（或没装 git）时自动退化为一次整树增量扫描**
- `code_sync { scan: true }`：整树增量扫描（stat 所有文件，只重解析变化的）
- 页面「更多操作 → 刷新索引」、`code_status { refresh: true }` 等价于整树扫描
- 后台每 `indexRefreshMinutes` 分钟（默认 5，`0` 关闭）自动跑一次整树增量扫描，与前端请求无关
- 单文件重建会同时刷新该文件的符号、调用边与文档索引；删除文件会移除其行

写文件后（尤其是通过 shell 或编辑器改的），先 `code_sync` 再 `code_read` / `code_search`，否则可能读到旧索引。

### Lombok 访问器

`getX` / `setX` / `isX` 由 Lombok 生成时没有声明成员；查询层在查询期把它们解析到字段（含父类链）。`calleesOf` 的目标会落在字段声明行并标 `lombok: true`，`code_impact { subject: "Order#amount" }` 会列出 getter/setter 的调用方。不写合成成员，大纲、搜索与审计的计数保持真实。

### 索引文档

SQLite 是主数据源；文本导出是可选的（默认关闭）。用 `exportDocs: true` 或
「导出索引文档」菜单开启，可选 `docFormat`（`jsonl` / `tsv` / `json`）和
`docSplitThreshold`（大模块按包拆分的阈值）。

导出写在项目根目录的 `.dsh-code-view/`：

- `INDEX.md` — 统计、模块表、查询示例
- `symbols/<模块>.jsonl` — 大模块拆到 `symbols/<模块>/<包>.jsonl`
- `files.jsonl`、`mappers.jsonl`
- `metadata.json` — 列定义与统计

每行是一个独立 JSON 数组，`rg` 可逐行搜索，解析器也可以逐行读取。

### Agent skill

The plugin also registers a short system-prompt section (`dsh-code-view:routing`,
`order: 900`) telling the model to call `code_status` once and to route Java to
`code_*` while keeping `read`/`grep` for non-Java files. Disable it with
`agentInstructions: false`.

插件激活时会安装 `$DSH_HOME/skills/dsh-code-view/SKILL.md`（用户级 skill），
提示模型何时优先使用 `code_*` 而不是 `read`/`grep`。用户改过、没有 managed
标记的副本不会被覆盖。

### 预算与截断

- `code_search`：默认 20 条，最多 80；`kind: "text"` 默认 200 行、最多 600 行（按 `文件:行:列` 输出）。
- `code_read`：默认 120 行，最多 400。
- `code_context`：默认约 14,000 字符，最多 40,000；传 `include: ['precise']`
  可改用 javac 引擎解析 callers。
- `code_context` 默认自动装配 callees/callers（索引）；首次 callers 会触发一次引用扫描（约 20–70 ms），只需 callees 时传 `include: ['callees']`。
- `code_nav` 的 callers/callees 现在走索引（毫秒级，不需要 JDK）；索引无法解析的位置才回退到编译器引擎，返回里的 `engine` 字段标明来源。
- `code_path` 默认最多 7 跳、250 个节点、每个节点展开 10 条边，避免枢纽方法把搜索放大；重载方法是不同的调用图节点，`Type#method/2` 可精确指定参数个数。
- `code_flow` 默认 6 层、每层 4 个分支、最多 160 个节点；getter/setter、Stream、日志类调用会被过滤，Mapper 与 Service 优先展开；MyBatis-Plus `BaseMapper` 的方法没有 XML statement 时标 `[mapper]`，表名从 `BaseMapper<Entity>` 的实体（`@TableName` 或类名 snake_case）解析，项目自定义的 BaseMapper 包装（如 `KelpBaseMapper<T> extends BaseMapper<T>`）也支持；XML `<include refid>` 片段表、`${schema}.t_order` 里的字面量表名、以及 `@Select/@Insert/@Update/@Delete` 注解 SQL 的表都进入同一张表索引。
- 所有截断结果都会标记 `truncated`，并在适用时给出 `next`。
- 索引仍在构建时，工具返回 `reason: "index-not-ready"`，稍后重试。

### 指标

`code_status` 返回每个工具的调用次数、错误次数和平均耗时，可用于和
`read` + `grep` 基线对比。

### 安全

- 读/搜只读；`code_edit` / `code_edits` / `code_write` 只写项目根内的文件并刷新索引；不执行任意命令、不访问网络。
- 路径必须解析到已选项目根目录内。
- callers/callees 的精确解析依赖可选的 javac 引擎；不可用时返回
  `engine-unavailable`，不会猜测。

### 基准

在示例 Java 后端（7,948 个 Java 文件，含 13.2 万行的 Service）用
`test/agent-benchmark.mjs` 测得。基线 = `grep -rn` 的全部命中行 + 打开一处命中读 80 行；
"读一个方法" 的基线是读整个文件。

| 任务 | 工具 tokens | read+grep tokens | 比例 | 工具调用 |
|---|---:|---:|---:|---:|
| 定位类型 | 616 | 11,562 | 0.05x | 1 vs 2 |
| 读一个方法 | 887 | 132,865 | 0.01x | 1 vs 1 |
| 字段引用 | 180 | 889 | 0.20x | 1 vs 2 |
| 上下文包 | 1,583 | 132,865 | 0.012x | 1 vs 1 |

索引就绪时的工具耗时：定位 26 ms，读方法 1–4 ms，引用 28 ms，上下文包 90 ms（含 callers 扫描）。

查询速度（索引就绪）：

| 场景 | 工具 | grep+read | 速度 |
|---|---:|---:|---:|
| 定位类型 | 26 ms | 180 ms | 6.9x |
| 读取方法（已知位置） | 4 ms | 1 ms | 0.25x（省的是 token） |
| 字段引用 | 28 ms | 1,616 ms | 57x |
| 上下文包（已知位置） | 90 ms | 4 ms | 0.04x（省的是 token） |
| 调用者 / 被调用者 | 15–25 ms | 需 javac 分析，秒级 | 一个数量级 |
| `code_path` / `code_impact` / `code_flow` | 5–20 ms | 需逐个读中间文件 | — |
运行 `node test/agent-benchmark.mjs` 可复现；具体数值取决于项目。

---

<a id="english"></a>
## English

`dsh-code-view` exposes the project index to DSH agents as code tools (read/search tools are read-only; `code_edit` / `code_edits` / `code_write` write indexed files and refresh the index). The
goal is fewer tool calls and less prompt context than `read` + `grep` for Java
navigation, while keeping exact line reads available.

### Tools

| Tool | Use it for | Returns |
|---|---|---|
| `code_status` | Check root / index readiness / tool metrics | Root, index state, counts |
| `code_sync` | Update the index on demand (no file watching) | Which files were rebuilt, index state |
| `code_conventions` | Distil project conventions: suffixes, prefixes, response wrapper, layers, exceptions, test ratio | Counted summary |
| `code_search` | Find symbols, files, Spring endpoints, mapper statements, annotations, documentation text (`kind: "concept"`) or source text (`kind: "text"`, the grep replacement with regex/whole-word/glob/scope) | Locations + small metadata |
| `code_outline` | See declarations/sections: Java types/members, Markdown headings, YAML/JSON keys, SQL tables | Skeleton with line numbers |
| `code_read` | Read a file, one symbol body, or a bounded range; a bare `path` starts at line 1 | Line-numbered snippet |
| `code_nav` | Definition / references / implementations / callers / callees / type hierarchy | Locations and usage counts |
| `code_path` | Shortest call chain between two methods | Hop-by-hop locations and call sites |
| `code_flow` | Compressed request chain (controller → service → mapper) | Layered call tree with SQL tables |
| `code_impact` | Reverse call graph: what a change affects (`table:<name>` for SQL, `config:<key>` for settings, `endpoint:GET /p` for HTTP callers) | Callers by level, endpoints and tests, mapper statements, config definitions and readers, Feign clients and their callers |
| `code_diff` | Review working-tree changes | Changed files or unified diff |
| `code_verify` | Compile the affected Maven module with javac | Errors and warnings for the requested files (plus related files) |
| `code_test` | Select and run the tests that exercise a change (call graph + `XTest` naming) | Selected test classes and Surefire totals |
| `code_audit` | Deterministic rules: layering, duplicate endpoints, config, mappers, uncalled methods | Findings with locations and counts |
| `code_review` | One-call review of the working tree: touched symbols, callers, risks, verification, audit | Per-file symbols/risks plus totals |
| `code_merge_check` | Semantic merge pre-check: index the target branch and find call sites that break after the merge | Breaks in both directions plus signature changes |
| `code_context` | Assemble a budgeted context pack | Target body, type header, imports, mapper, tests |

Read/search tools are read-only; `code_edit` / `code_edits` / `code_write` write indexed files and refresh the index. `enforceCodeFirst` (default on) blocks native `read` / `grep` / shell reads and indexed-file `edit` / `write` / `apply_patch` with a concrete replacement; shell remains for mvn, git, logs, binaries and non-indexed languages. Tools prefer the session workspace (when it contains a `pom.xml` or `build.gradle`) as the project root and fall back to the manually selected root otherwise.

### When to use them

- **Find a definition** → `code_search` (symbol) or `code_nav` (definition), not grep.
- **Before writing code** → `code_conventions`: which response wrapper, which class suffixes, whether controllers call mappers directly.
- **Find code by meaning** → `code_search { kind: "concept" }` matches Javadoc/comments (CJK is indexed as bigrams, so "退款" hits "计算退款金额").
- **Find source text (replace grep)** → `code_search { kind: "text" }` uses the chunked content index over Java / mapper XML / config / Markdown, supports `regex` / `caseSensitive` / `wholeWord` / `glob` / `scope`, and returns `file:line:col + preview` rows; faster than grep and far fewer tokens.
- **Read a method or document** → `code_outline` first, then `code_read`; a bare `path` starts at line 1, so Markdown/SQL/config reads need no line.
- **Explain a call flow** → `code_context` (optionally with `code_nav` callers/callees), or `code_path` for the whole chain in one call.
- **Review edits** → `code_diff` first, then `code_read` on the changed symbols.
- **Verify an edit** → `code_verify` (defaults to working-tree Java files): javac compiles the owning Maven module and reports errors/warnings; trust diagnostics in the files you passed, related-file ones can come from Lombok on implicitly compiled sources.
- **Verify the tests** → `code_test`: finds test classes under `src/test` that call the changed types (falling back to the `XTest` name), runs `mvn -o test -Dtest=...` in the owning module and reports Surefire tests/failures/errors/skipped plus failing test names; `classes` runs an explicit list. Slow (seconds to minutes); run `code_verify` first.
- **Before a review or refactor** → `code_audit`: layering violations, duplicate endpoint paths, undefined or unread config keys, duplicate mapper statement ids, uncalled public methods (candidates), and proxy failures (`@Transactional`/`@Async` on private methods, self-invocation, non-public `@Scheduled`).
- **Before reporting done** → `code_review`: touched symbols, caller counts, public signature / endpoint / config changes, compile diagnostics and audit hits for the changed files in one call.
- **Before merging / opening a PR** → `code_merge_check` (defaults to `main`): indexes the target branch in a throwaway worktree and lists call sites that break after the merge. The first call builds that index (seconds to tens of seconds); a repeat call on the same commit is incremental.
- **Non-Java files, exact arbitrary ranges, or regex over many files** → `read` / `grep`.

### Workflows

Read the conventions first (before writing new code):

```text
code_conventions { limit: 12 }
```

Locate and read:

```text
code_search { query: "CreateOrderReq", kind: "symbol" }
code_outline { path: ".../OrderService.java" }
code_read { path: ".../OrderService.java", symbol: "createOrder", maxLines: 120 }
```

Trace an endpoint:

```text
code_search { query: "/orders", kind: "endpoint" }
code_context { path: ".../OrderController.java", symbol: "create", budget: 12000 }
code_nav { action: "callees", path: "...", line: 42 }
```

Trace a call chain:

```text
code_path { from: "OrderController.create", to: "OrderRepository.insert" }
code_path { from: "src/main/java/OrderController.java:42", to: "OrderService" }
// OrderService#find/2 pins one overload (argument count)
```

Understand one request:

```text
code_flow { entry: "POST /orders/{id}/cancel" }
code_flow { entry: "OrderController.cancel", depth: 5, breadth: 4 }
```

Assess impact before editing:

```text
code_impact { subject: "OrderService#place", depth: 3 }
code_impact { subject: "table:order_item" }
code_impact { subject: "config:app.timeout" }
code_impact { subject: "endpoint:GET /orders/{id}" }
```

Review changes:

```text
code_diff {}
code_diff { path: ".../OrderService.java" }
code_verify { paths: [".../OrderService.java"] }
```

### Index updates (no file watching)

The host does not mount `fs.watch`: on a large repository a recursive watch wakes up for build output and editor temp files and holds handles for no benefit. The index is updated on demand:

- `code_sync { paths }`: rebuild only the given files (no git required); with no paths it asks `git status` what changed and rebuilds exactly those; a directory that is not a git repository (or a machine without git) falls back to one incremental scan
- `code_sync { scan: true }`: one incremental scan of the whole root (stats every file, re-parses changed ones)
- **More actions → Refresh index** and `code_status { refresh: true }` are the same whole-tree scan
- The host also runs one whole-tree incremental scan every `indexRefreshMinutes` minutes (default 5, `0` disables); it never blocks a frontend request
- A single-file rebuild refreshes that file's symbols, call edges and doc index; deleting a file drops its rows

After writing files (especially from a shell or an editor), call `code_sync` before `code_read` / `code_search`, or you may read a stale index.

### Lombok accessors

`getX` / `setX` / `isX` have no declared member when Lombok generates them; the query layer resolves them to the field (superclass chain included) at query time. `calleesOf` then points at the field declaration line and marks the target `lombok: true`, while `code_impact { subject: "Order#amount" }` lists the getter/setter callers. No synthetic members are written, so outline, search and audit counts stay honest.

### Index documents

The SQLite index is the primary source; the text export is optional (default off).
Enable it with `exportDocs: true` or the **Export index documents** menu, and pick
`docFormat` (`jsonl` / `tsv` / `json`) plus `docSplitThreshold` for package splits.

Documents are written to `.dsh-code-view/` at the project root:

- `INDEX.md` — counts, module table, query recipes
- `symbols/<module>.jsonl` — large modules split into `symbols/<module>/<package>.jsonl`
- `files.jsonl`, `mappers.jsonl`
- `metadata.json` — column definitions and counts

Each JSONL line is a standalone array, so `rg` works and a parser can read rows
one at a time without loading the whole file.

### Agent skill

On activation the plugin installs `$DSH_HOME/skills/dsh-code-view/SKILL.md` (a
user-level skill). It tells the model when to prefer `code_*` over `read`/`grep`.
A user-edited copy without the managed marker is never overwritten.

### Advisory nudge

When the model uses `grep`/`read` on Java files, the plugin appends one
model-visible note after the result suggesting the `code_*` tools. It never
blocks the call and fires at most once per agent per ten minutes. Disable with
`agentNudges: false`.

## Budgets and truncation

- `code_search`: default 20 results, max 80; `kind: "text"` returns up to 200 lines by default (600 max) as `file:line:col` rows.
- `code_read`: default 120 lines, max 400.
- `code_context`: default ~14,000 characters, max 40,000; add `include: ['precise']` to resolve callers with the javac engine instead of the index.
- `code_context` adds callees/callers from the index by default (pass `include` to
  choose sections; `include: ['callees']` skips the first-call reference scan).
- `code_nav` callers/callees use the index (milliseconds, no JDK); the compiler
  engine is only a fallback for positions the index cannot resolve, and the
  `engine` field reports which one answered.
- `code_path` is bounded to 7 hops, 250 expanded nodes and 10 edges per node by
  default, so a hub method cannot blow up the search.
- `code_flow` is bounded to 6 levels, 4 branches per node and 160 nodes;
  accessor/stream/logging calls are filtered out and mappers/services are
  expanded first. MyBatis-Plus `BaseMapper` methods without an XML statement are
  marked `[mapper]`, and their table comes from the `BaseMapper<Entity>` entity
  (`@TableName`, or the snake_case class name); project wrappers such as
  `KelpBaseMapper<T> extends BaseMapper<T>` are followed too. XML `<include
  refid>` fragments, the literal side of `${schema}.t_order` and
  `@Select`/`@Insert`/`@Update`/`@Delete` SQL all feed the same table index.
- Every truncated result sets `truncated` and provides `next` where applicable.
- If the index is still building, tools return `reason: "index-not-ready"`; retry.

### Metrics

`code_status` returns per-tool call counts, error counts and average duration.
Use them to compare a task with the `read` + `grep` baseline.

### Safety

- Read/search tools are read-only; `code_edit` / `code_edits` / `code_write` write files inside the project root and refresh the index. No arbitrary command execution, no network.
- Paths must resolve inside the selected project root.
- Callers/callees answer from the index first; the optional javac engine is a
  fallback, so the tools still work without a JDK.

### Baseline

Measured with `test/agent-benchmark.mjs` on a sample Java backend (7,948 Java
files, 132k-line service file). The baseline is every `grep -rn` hit line plus
one 80-line read around a hit; "read one method" is compared against reading the
whole file.

| Task | Tool tokens | read+grep tokens | Ratio | Tool calls |
|---|---:|---:|---:|---:|
| locate a type | 616 | 11,562 | 0.05x | 1 vs 2 |
| read one method | 887 | 132,865 | 0.01x | 1 vs 1 |
| field references | 180 | 889 | 0.20x | 1 vs 2 |
| context pack | 1,583 | 132,865 | 0.012x | 1 vs 1 |

Tool latency with a warm index: locate 26 ms, read 1–4 ms, references 28 ms,
context 90 ms (includes the callers scan).

Query speed (warm index):

| Scenario | Tool | grep+read | Speed |
|---|---:|---:|---:|
| Locate a type | 26 ms | 180 ms | 6.9x |
| Read a method (known location) | 4 ms | 1 ms | 0.25x (the win is tokens) |
| Field references | 28 ms | 1,616 ms | 57x |
| Context pack (known location) | 90 ms | 4 ms | 0.04x (the win is tokens) |
| Callers / callees | 15–25 ms | javac analysis, seconds | an order of magnitude |
| `code_path` / `code_impact` / `code_flow` | 5–20 ms | read every intermediate file | — |

Run `node test/agent-benchmark.mjs`; values depend on the project.
