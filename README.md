# dsh-code-view

[![Listed on dsh-plugin.org](https://dsh-plugin.org/badges/listed.svg)](https://dsh-plugin.org/plugins/zhanyao/dsh-code-view)
[![npm](https://img.shields.io/npm/v/@zhanyao666/dsh-code-view.svg)](https://www.npmjs.com/package/@zhanyao666/dsh-code-view)

[中文](#chinese) | [English](#english)

更新记录 / Changelog: [CHANGELOG.md](https://github.com/zhanyao/dsh-code-view/blob/main/CHANGELOG.md) · 发布流程 / Releasing: [docs/RELEASING.md](https://github.com/zhanyao/dsh-code-view/blob/main/docs/RELEASING.md)

<a id="chinese"></a>
## 中文

DSH 的 Java 代码查看器（可阅读、编辑保存）：会话顶部「代码」标签页（在「轨迹」之后），左侧项目树、右侧文件标签页，支持名称级索引与 javac 精确引擎两种跳转。

### 能力

- **入口**：`conversation.view` 标签页（id `code-view`，`order: 20`），显示在每个会话的「对话 / 轨迹 / 代码」里。
- **索引位置**：SQLite 索引固定放在项目根目录的 `.dsh-code-view/index/`（类似 `.git`）。可选地把索引导出成 AI 可读文档（默认关闭）：`exportDocs: true` 或点「⋯ → 导出索引文档」，支持 `jsonl` / `tsv` / `json`，大模块会自动按包拆分到 `symbols/<模块>/`；`.dsh-code-view/` 会写入 `.git/info/exclude`，不会进入版本库。目录内的 `manifest.json` 记录兼容 schema 与插件主版本；主版本或兼容 schema 变化时会自动清空生成物并重建索引，不需要手工删目录。
- **项目根**：默认没有目录；页内文件夹选择器选完后写入 `$DSH_HOME/code-view/roots.json`，**重启自动恢复最近一次目录**；顶部根名 chip 可随时更换。
- **项目树**：懒加载、目录/文件图标、排除 `target/logs/archives/node_modules/.git/.idea`、折叠全部；当前文件高亮并自动展开定位。
- **文件标签页**：多标签、去重、`×`/中键/`Ctrl+W` 关闭、按根记忆打开列表与活动文件；树中单击文件打开斜体**预览标签**（替换上一个预览），双击固定。
- **文档大纲**：YAML/JSON 的 key、SQL 的表/视图/索引，按层级显示在右侧大纲；侧栏顶部有过滤框，长文件也能快速定位。
- **非代码文件交给右侧预览**：Markdown、Office(doc/docx/ppt/pptx)、PDF、Excel/CSV、图片在点击时不再由本插件渲染，直接调用 DSH 右侧预览（`ctx.sidebarRight.openResource`）。
- **文件格式**：Java、XML/HTML（标签/属性）、SQL、JSON、YAML、properties/ini/conf、Markdown、Shell/cmd、Dockerfile、.gitignore/.editorconfig、纯文本都有对应高亮；二进制文件显示大小占位，不渲染乱码。
- **Lombok**：`getXxx()` / `setXxx()` / `isXxx()` 自动落到字段（含父类字段、通配符 import 的类型）。
- **Java 高亮**：关键字/类型/字符串/注释/注解/数字；空格与缩进原样保留；跟随宿主深浅主题。
- **外部类**：点击继承自依赖库的方法（如 MyBatis-Plus `BaseMapper.updateById`）会在只读标签页打开该类的源码（优先 `-sources.jar`，没有源码时用 `javap` 输出签名）。
- **MyBatis**：Mapper 接口方法 ↔ XML statement（namespace + id），Ctrl+Click 双向跳；XML 标签/属性值高亮，属性值可点。
- **右键菜单**：在文件标签、代码区、左侧项目树上右键，可复制文件名 / 相对路径 / 绝对路径 / 文件内容；已打开的文件还能关闭标签、关闭其他标签。
- **编辑保存**：文本文件标题栏「编辑」进入编辑模式（带行号），Ctrl+S 保存；保存前校验 mtime，磁盘已被改动会拒绝（409）而不是覆盖；超过 8000 行的文件只读。
- **Git 变更**：侧栏「变更」页列出工作区改动（M/A/D/U、±行数），点击跳到该文件首个改动行；只执行只读 git 查询。
- **文件内查找**：Ctrl+F，整文件高亮匹配、计数、Enter / Shift+Enter 上下一个、Aa 区分大小写、`词` 整词、`.*` 正则、Esc 关闭；代码区右侧的标记条显示全部命中位置，当前命中高亮。
- **全项目搜索**：Ctrl+Shift+F（或顶部 ⌕ 按钮），走 48 行分块的 FTS 内容索引（Java / Mapper XML / 配置 / Markdown / SQL），常用词约 **40–170 ms**（此前全量扫描约 2 秒），中间子串（如 `ectById`）用标识符 LIKE 候选约 **100 ms**；按文件名/命中数排序，支持分页「加载更多」、`Aa` / `词` / `.*` / 文件 glob / 范围、搜索历史、结果内过滤，并显示「已索引 / 扫描」状态。点击结果会打开文件并继续高亮全部命中。
- **预览与 Peek**：`Alt+点击` 标识符在弹层里查看定义处的上下文（带行号、目标行高亮，可一键打开文件），不打断当前标签。
- **代码折叠**：行号左侧 `▾/▸` 折叠花括号块（跳过注释与字符串）；跳转进入折叠区域会自动展开。
- **项目树过滤**：项目树顶部输入框按文件名即时过滤（走服务端快速打开），点击直接打开。
- **Git diff 视图**：变更面板每行 `Δ` 打开该文件的统一 diff，增删行着色。
- **类型层次**：Ctrl+H 查看当前类型的父类型/子类型，点击跳转。
- **对话引用**：右键「复制为对话引用」复制 `@相对路径`，可直接粘贴到 DSH 输入框。
- **Agent 工作集**：顶部「更多操作 → Agent 工作集」列出本次会话里 Agent 读过/改过的文件（工具名、行号、时间），点击跳到该位置；「跟随 Agent 阅读」开启后，页面会自动
- **Agent 报表**：右上角图表按钮打开弹窗，统计**全部 Agent 工具调用**（含 `pwsh` / `read` / `grep` 等原生工具）的次数 / 成功率 / 耗时 / 输出 token，以及 `code_*` 全量占比、排除 shell/Office/网络等非代码调用后的可比占比、工具分布、项目画像与最近调用；节省 token 只对 `code_*` 估算。支持 7 / 30 / 90 / 全部、CSV 导出和清空；页内面板调用不计入。“节省”是按避免读取相关文件估算，不是账单数据。打开 Agent 最新读取的文件。数据来自 `code_*` 工具的调用，只存在宿主进程内。
- **Agent 分析面板**：「更多操作 → Agent 调用链 / 影响面 / 改动审阅 / 代码检查 / 项目约定」在页面里直接跑 `code_flow`、`code_impact`、`code_review`、`code_audit`、`code_conventions`，结果以等宽文本弹窗展示，其中的 `文件:行号` 可点击直接跳转——和模型调用的是同一套实现，界面与 Agent 不会出现口径差异。
- **书签**：Ctrl+F11 在当前行切换书签，Shift+F11 打开全部书签（按文件分组、可过滤），持久化在 localStorage，行号处显示标记。
- **Search Everywhere**：Ctrl+Shift+S，统一检索文件、类、方法与 Mapper XML statement，支持 `Class.method` 限定与 `/` 文件、`#` 符号、`>` 动作前缀；↑/↓ 选择、回车跳转。
- **Spring 接口**：侧栏「接口」页扫描 `@RestController` / `@Controller` 的请求映射，合并类级 `@RequestMapping` 前缀，支持字符串常量、`{"/a","/b"}` 数组路径与 `RequestMethod.*`；行内显示 body/参数摘要，支持面板过滤与复制 cURL，点击跳到方法。
- **导航**：
  - Ctrl+Click / F12 定义
  - Shift+F12 引用（侧栏分组，R/W/D/C 标记读取、写入、声明、调用；字段会连带 Lombok getter/setter/is 访问器）
  - Ctrl+Alt+B 实现/父类型（双向）：接口/类 → 实现/子类；实现类 → 接口/父类；实现方法 → 接口方法
  - 实现方法上 Ctrl+Click/F12 会跳到它覆盖的接口/父类方法（多义时弹候选）
  - `new Foo(...)` 跳到构造器；`Foo::bar` / `this::bar` 跳到对应方法
  - 接收者推断：链式调用（`repo.find().bar()`）、`var f = repo.find()`、lambda 参数（`(Foo x) -> x.bar()` / `List<Foo>.forEach(x -> …)`）按返回类型/泛型推断
  - Ctrl+Alt+T 在 Java 类与对应的 `XTest` 之间切换（main/test 目录自动换算）
  - Ctrl+Alt+H 调用层次（调用者 / 被调用），面板与类型层次都支持逐层懒展开（▸）
  - Alt+←/→ 历史
  - Ctrl+P 快速打开（↑/↓/Enter）
  - 面包屑、大纲、悬停签名 + Javadoc 摘要（面包屑滚动时固定在顶部）
- **两种引擎**（状态栏「名称 / 精确」按钮切换，记忆在 localStorage）：
  - **名称级**：SQLite 索引，快；重载/泛型是近似。
  - **精确**：JDK 21 `javac` Tree API（`engine/CodeEngine.java`，按需编译到 `$DSH_HOME/code-view/index/engine-classes`）；按 Maven 模块启动一个 JVM，自动生成 classpath（`mvn -o dependency:build-classpath`）并用同级模块源码做 `-sourcepath`。首次查询需要分析模块（秒级），失败自动回退名称级。
- **性能**：全量重建 7,950 个 Java 文件约 **8 秒**（worker_threads 并行解析 + 多行批量插入 + `synchronous=OFF`；含 25 万条调用点、3,500 条表引用、530 条配置引用、6.6 万条文档，索引约 78 MB）；增量启动约 1 秒。快速打开改为服务端检索（约 0.2 秒，此前 ~2.2 秒）；引用查找并行读取（约 1.7 秒 → 0.5 秒）；代码区按视口虚拟化渲染（只挂载可见行 + 40 行预渲染，8,000 行文件不再一次性创建 8,000 个行节点）；代码行 memo 化，悬停/移动光标只重绘受影响行。
- **索引更新（按需，不监听文件）**：打开项目时自动做一次增量扫描；代码改动后用 `code_sync`（问 git 哪些文件变了，只重建这些文件）、顶部「更多操作 → 刷新索引」、`code_status { refresh: true }`（整树增量扫描）或 `node tooling/index.mjs --root .` 手动刷新。单文件重建只解析该文件并刷新文档索引，不扫全树。不挂 `fs.watch`：大仓库上递归监听会为构建产物和编辑器临时文件产生大量唤醒与句柄开销。
- **Lombok 访问器**：`getX` / `setX` / `isX` 在查询期解析到字段行（含父类链），`calleesOf` 结果标 `lombok: true`，`code_impact { subject: "Order#amount" }` 会把 getter/setter 调用方一起列出；不往库里写合成成员，大纲/搜索/审计计数不受影响。
- **MyBatis-Plus 表映射**：`BaseMapper<Entity>` 的泛型参数在索引里保留（`type_supers`），表名取实体上的 `@TableName`，没有则用类名的 snake_case；项目自定义的包装（如 `KelpBaseMapper<T> extends BaseMapper<T>`）会沿继承链解析。这样没有 XML 的 CRUD 调用（`selectById`/`insert`/`updateById`……）也能进 `code_flow` 的表节点和 `code_impact table:表名` 的影响面。实测示例后端 428 个 mapper → 414 张表，原先 2,812 条“无表”调用降到 163 条。
- **Mapper SQL 覆盖**：XML 里的 `<include refid>` 片段表会归到引用它的 statement；跨文件片段（同 namespace 的另一个 XML，或完全限定的 `namespace.id`）在整树索引结束后解析归并；`${schema}.t_order` 这类动态表名取字面量 `t_order`（纯占位符与 `t_order_${x}` 保持不解析）；`@Select/@Insert/@Update/@Delete` 注解 SQL 的表也进入同一张 `table_refs`，`code_impact table:表名` 能反查到注解方法。
- **配置绑定展开**：`@ConfigurationProperties(prefix = "app.payment")` 的字段在索引期展开成具体键（kebab-case，如 `app.payment.max-retries`），`code_impact config:app.payment.max-retries` 能定位到字段声明；查询写 camelCase（`app.payment.maxRetries`）会自动归一化。`Environment.getProperty("app.dynamic.key")` 这类代码里的读取点也会记录（kind `getProperty`）。
- **引用加速**：每个文件在索引里保存去重后的标识符列表（FTS5），`Shift+F12` 先查 FTS 得到候选文件、只扫描这些文件再给出精确行号；示例后端从约 365 ms 降到 **28 ms**。同时给 `types/members/calls/annotations` 补了 `file_id` 索引，单文件重建与原地全量重建保持线性（8,103 文件全量重解析约 12–23 秒，含内容索引与压实）。
- **内容搜索索引**：源文件按 48 行切块（含 1 行重叠），覆盖 Java / Mapper XML / application 配置 / Markdown / `.sql`；每块只索引去重词元；长标识符（默认 ≥16 字符，可用 `DSH_CODE_VIEW_SEGMENT_MIN` 调整）额外索引 camelCase/下划线词段，因此 `Payment` 能命中 `CustomerDeptPaymentRecordReq`。示例后端 `selectById` **2,038 ms → 43 ms**，`Payment` 覆盖 294/302（其余落在 <16 字符的词内），逐条回源校验无假阳性；删除的配置/文档/ SQL 文件会在下次构建时清理其 chunk。
- **索引体积**：内容/文档 FTS 为 contentless，标识符 FTS 外挂到 `file_terms`，注解名/所有者与调用名使用字典 ID；每 15 次构建或 7 天自动 `optimize` + `VACUUM`，也可用「更多操作 → 压缩索引」手动压实。示例后端 **280.8 MB → 101.3 MB**（schema 31，约 16 秒从零构建）。
- **Ctrl+点击延迟**：导航只等索引结果。精确模式下精确定义与索引并行，700 ms 内没返回就先按索引跳转，精确结果在后台缓存 60 秒供后续点击使用；实现/映射查询只保留 350 ms 优化窗口；悬停固定走索引，避免鼠标移动把精确引擎占满。
- **热更新**：`tooling/watch.mjs` 重建 `client.js`；Host 侧模块 resolve hook 让 `host/` 下任意文件改动自动重载。

### Agent 工具

插件把项目索引暴露给 DSH Agent（`code_status` / `code_sync` / `code_conventions` / `code_search` / `code_outline` / `code_read` / `code_nav` / `code_path` / `code_flow` / `code_impact` / `code_verify` / `code_test` / `code_audit` / `code_review` / `code_merge_check` / `code_diff` / `code_context` / `code_edit` / `code_edits` / `code_write`），用于比 `read` + `grep` 更省 token 的 Java 导航与上下文读取；读/搜工具只读，`code_edit` / `code_edits` / `code_write` 写索引文件并自动刷新索引，其中 `code_edits` 可一次改多个文件或多段。`code_impact` 支持 `table:<表名>`，从 Mapper SQL 反查表被哪些语句和 Java 方法使用；也支持 `config:<键名>`，把 `application*.yml/properties` 的定义（含各 profile）与 `@Value` / `@ConfigurationProperties` / `@ConditionalOnProperty` 的读取点对应起来；还支持 `endpoint:<METHOD> <path>`，列出服务端 Controller 方法、调用同一 URL 的 Feign 客户端，以及调用这些客户端的 Java 方法。`code_search { kind: "concept" }` 走 SQLite FTS5，匹配 Javadoc 与注释文本：中文按二元组切分，"退款" 可以命中 "计算退款金额的核心逻辑"。`code_search { kind: "text" }` 是 grep 的替代：支持正则 / 大小写 / 整词 / glob / 范围，返回 `文件:行:列 + 预览` 分组，并且和页面共用同一套内容索引。`code_verify` 用 javac 编译受影响的 Maven 模块（classpath 由 `mvn -o dependency:build-classpath` 缓存），返回目标文件的编译错误与警告，不写工作区、不跑测试；`code_test` 补上"测试通过"这半边——按调用关系（`src/test` 下的调用方）加 `XTest` 命名选出测试类，跑 `mvn -o test -Dtest=...` 并解析 Surefire 的通过/失败数。`code_flow` 从一个接口或方法出发，输出 Controller → Service → Mapper 的压缩调用树，并在 Mapper 节点上标出 SQL 表。`code_conventions` 汇总项目自己的写法（类型后缀、方法前缀、响应包装、包分层、Controller 是否直接调 Mapper、异常体系、测试占比），让 Agent 写出的代码贴合现有风格。`code_audit` 跑一组确定性规则：分层违规、重复接口路径、配置键"读了没定义 / 定义了没人读"、重复 Mapper statement、没人调用的 public 方法，以及代理失效类问题——`@Transactional` / `@Async` 标在 private 方法上、`@Transactional` / `@Async` / `@Cacheable` 自调用、`@Scheduled` 方法不是 public。`code_review` 把一次改动的审阅合成一次调用：改动符号与调用者数量、公开签名/接口路径/配置键变化、编译诊断、以及改动文件相关的审计发现。`code_merge_check` 在临时 worktree 里索引目标分支，找出合并后会编译失败的调用点（双向）以及签名变化。默认启用 `enforceCodeFirst`：索引就绪时，原生 `read` / `grep` / shell 读搜、以及索引文件的 `edit` / `write` 会被拒绝并返回具体替代调用；`mvn` / git / 日志 / 二进制 / 非索引语言仍走 shell。工具调用时优先使用**会话工作区**（含 `pom.xml` / `build.gradle` 时）作为项目根，没有构建文件则回退到页面手动选择的根；页面仍可手动切换目录。

插件会向系统提示注入一段简短的 Java/非 Java 路由说明（`agentInstructions: false` 可关闭），并在模型对 Java 文件使用 grep/read **或 shell 发现命令**时追加一次建议（默认直接写进工具结果，10 分钟冷却；`agentNudges: false` 可关闭）；默认的 `enforceCodeFirst` 会进一步拦截原生读/搜/编辑（见上）。插件还安装用户级 skill（`$DSH_HOME/skills/dsh-code-view/SKILL.md`）提示 Agent 何时使用这些工具；用法与预算见 [docs/AGENT.md](https://github.com/zhanyao/dsh-code-view/blob/main/docs/AGENT.md)。

## 性能基准

在示例 Java 后端（7,948 个 Java 文件）用 `test/agent-benchmark.mjs` 对比 `grep + read`（基线 = `grep -rn` 的全部命中行 + 打开一处命中读 80 行；方法是"读整个方法"的基线则为整文件）：

| 任务 | 工具 tokens | grep+read tokens | 比例 | 工具调用 |
|---|---:|---:|---:|---:|
| 定位类型 | 616 | 11,562 | 0.05x | 1 vs 2 |
| 读一个方法 | 887 | 132,865 | 0.01x | 1 vs 1 |
| 字段引用 | 180 | 889 | 0.20x | 1 vs 2 |
| 上下文包 | 1,583 | 132,865 | 0.012x | 1 vs 1 |
| 文本搜索（`selectById`，200 行） | 8,246 | 12,086 | 0.68x | 1 vs 1 |

查询速度（同一台机器，索引就绪，实测）：

| 场景 | 工具 | grep+read | 速度 |
|---|---:|---:|---:|
| 定位类型 | 26 ms | 180 ms | 6.9x |
| 读取方法（已知位置） | 1–4 ms | 1–4 ms | 约 1x（省的是 token） |
| 字段引用 | 28 ms（identifier FTS） | 1.6 s | 57x |
| 上下文包（已知位置） | 90 ms（含 callers 扫描） | 1–4 ms | 单文件读取更快，但 tokens 0.012x |
| 调用者 / 被调用者（索引） | 15–25 ms | 需 javac 分析，秒级 | 一个数量级 |
| 调用链 `code_path` | 1–5 ms | 需逐个文件阅读 | — |
| 影响面 `code_impact` | 5–20 ms | 需逐个读调用方 | — |
| 请求调用链 `code_flow` | 5–11 ms | 需逐个读中间文件 | — |
| 文本搜索 `selectById` | **43 ms**（分块内容索引） | 180–212 ms | 4x |

单文件 `read` 本身只要 1–4 ms，但必须先 `grep` 定位；工具把定位 + 读取合并成一次查询，同时返回的 token 少 1–2 个数量级。`code_context` 默认自动装配 callers，首次会做一次引用扫描（约 20–70 ms）；只需 callees 时传 `include: ['callees']` 可跳过。

同一台机器、索引就绪时的工具耗时：

- 定位 **26 ms**，读方法 **1–4 ms**，引用 **28 ms**，上下文包 **90 ms**（含 callers 扫描），文本搜索 **43 ms**
- 引用结果带 15 秒缓存与短 TTL 文本缓存；上下文包的 callees 走一次批量查询

## 稳定性与兼容性

- `.dsh-code-view/manifest.json` 记录 `compatSchema` 和插件主版本；任一不匹配会自动清理生成物并重建索引。
- SQLite `schemaVersion` 不匹配时**先重建、后删除**：旧行保留可查，构建器逐文件重解析并覆盖该文件的行，整轮结束后才移除已删除文件的行——升级期间不会出现“没有索引”的窗口。仅适用于增量型 schema 变更（新增表/列）；破坏性变更请设 `DSH_CODE_VIEW_SCHEMA_RESET=1` 先清空。
- 文本导出是可选的；重建时旧文档会被删除，避免读到过期内容。
- **宿主热重载失败**：改 `host/` 代码时如果某一代加载失败，路由会整体消失（页面表现为任意操作 404/405）。宿主现在把失败原因追加写入 `$DSH_HOME/code-view/host.log`，并自动重试 3 次；页面在收到无 JSON 的 404/405 时会提示「插件宿主未就绪，重新加载插件」。并发重载会被串行化，避免重复注册路由。
- 回归测试：`compat-smoke`、`agent-tools-smoke`、`client-smoke`、`parse-smoke`、`calls-smoke`、`callgraph-smoke`、`callgraph-fixture`、`verify-smoke`、`review-smoke`、`merge-smoke`、`incremental-smoke`、`adopt-smoke`、`sync-smoke`。

## 安全边界

- **只读 Git**：只执行 `status/diff/show/rev-parse`，通过 `execFile('git', argv)` 传参，不做 shell 字符串拼接。
- **构建命令**：精确引擎按需启动 `javac`/`java`；`mvn -o dependency:build-classpath` 与 `code_test` 的 `mvn -o test` 都限制在项目根、离线执行，不写源码。
- **文件写入**：项目根 `.dsh-code-view/`、`$DSH_HOME/code-view/`、用户级 skill；索引文档导出默认关闭。编辑器保存要先通过 mtime 校验，磁盘已被改动会拒绝覆盖。
- **网络**：插件运行时不发起外连；npm 发布只发生在维护者触发的 GitHub Actions（Trusted Publisher + provenance）。
- dsh.so 静态扫描的 `shellExec` / `childProcess` / `fsWrite` 12 个 warning 都对应上述预期行为（0 critical），逐条说明见 [docs/SECURITY.md](https://github.com/zhanyao/dsh-code-view/blob/main/docs/SECURITY.md)。

### CI 预热索引

索引可以脱离 DSH 生成并在另一台机器/另一条路径复用：

```powershell
node tooling/index.mjs --root . --json
# 归档 .dsh-code-view/index
```

检出到新路径后首次打开时，插件会把 CI 生成的数据库改名为当前根对应的文件名，并把里面记录的绝对路径前缀改写到新根（符号、调用图、表/配置/注解引用都保留，`rel` 本来就是相对路径）。没有旧索引时才重建。

映射规则很保守：只有当索引目录里恰好存在一个 `java-*.db`、且当前根不存在同名数据库时才接管；根列表长度不一致则不动。

## 快捷键

| 动作 | 快捷键 |
|---|---|
| 转到定义 | Ctrl+Click / F12 |
| 查找引用 | Shift+F12 |
| 转到实现 | Ctrl+Alt+B |
| 测试/源码切换 | Ctrl+Alt+T |
| 调用层次 | Ctrl+Alt+H |
| 后退 / 前进 | Alt+← / Alt+→ |
| 快速打开 | Ctrl+P |
| 转到行 | Ctrl+G |
| 文件结构 | Ctrl+F12 |
| 类型层次 | Ctrl+H |
| 最近文件 | Ctrl+E |
| 切换书签 | Ctrl+F11 |
| 书签列表 | Shift+F11 |
| 文件内查找 | Ctrl+F |
| 全项目搜索 | Ctrl+Shift+F |
| 保存编辑 | Ctrl+S |
| 关闭标签 | Ctrl+W |
| 关闭弹窗 | Esc |

### 配置（`cordis.patch.yml`）

```yaml
- id: code-view
  name: dsh-code-view
  config:
    exclude: [target, logs, archives, node_modules, .git, .idea]
    maxFileBytes: 8388608
    # 可选：导出可读索引文档（默认 false），格式 jsonl / tsv / json
    exportDocs: false
    docFormat: jsonl
    docSplitThreshold: 2000   # 超过该行数的模块按包拆分
    indexRefreshMinutes: 5    # 后台增量刷新间隔；0 表示只手动刷新
```

需要固定 JDK/Maven 时：`JAVA_HOME`、`DSH_CODE_VIEW_JAVA_HOME`、`DSH_CODE_VIEW_MVN`。
`DSH_CODE_VIEW_WORKERS=0` 可关闭 worker 并行解析。

### 页面设置

顶部 `⚙`（或「更多操作 → 设置」）打开页内设置面板，DSH 设置面板里也有 **代码查看** 分区；两处写同一份 `$DSH_HOME/code-view/settings.json`，优先于 bundle 配置：

- **排除目录**：逗号分隔，立即生效（项目树与后续构建都使用新集合）
- **后台增量刷新**：分钟数，0 表示只手动刷新，立即生效
- **构建后导出索引文档 / 系统提示路由说明 / grep-read 提示**：保存后，在下次插件加载或导出时生效
- **强制 code_***（`enforceCodeFirst`，默认开）：索引就绪时拦截原生 `read` / `grep` / shell 读搜与索引文件的 `edit` / `write`，返回具体的 `code_*` 替代调用；shell 仍可用于 mvn、git、日志、二进制和非索引语言

### 索引怎么更新

索引只在后台重建，任何前端操作（目录树、打开文件、编辑、Git diff）都不等索引：

1. **打开项目**：立即返回，索引在后台打开并做一次增量扫描（只重解析 size/mtime 变化的文件）
2. **定时刷新**：每 `indexRefreshMinutes` 分钟后台跑一次增量扫描（默认 5 分钟，`0` 关闭定时器，只保留手动刷新）；正在重建时跳过
3. **手动/精确**：Agent 用 `code_sync {}`（按 `git status` 只重解析改动文件；**非 git 项目自动退化为一次整树增量扫描**）、`code_sync { paths: [...] }`（指定文件，不需要 git）或 `code_sync { scan: true }`（整根增量扫描）；页面「更多操作 → 刷新索引」、`code_status { refresh: true }`、`node tooling/index.mjs --root .` 等价
4. 索引尚未就绪时，索引类接口返回 `409 index-starting`，页面会在下次轮询/操作时自动恢复

全量刷新（`full`）同样是**先重建、后删除**：旧行在重建期间保持可查，逐文件覆盖，整轮结束后才移除已删除文件的行——升级或强制刷新都不会出现“索引为空”的窗口。

重建时每 150 个文件提交一次事务并让出事件循环（worker 模式每 80 个结果一次），避免长时间占用主线程造成页面卡顿。

### 开发

```powershell
node tooling/build.mjs     # 生成 client.js + build.json
node tooling/watch.mjs     # 监听 client/，保存即构建（DSH 热替换）
```

### 测试与 CI

```powershell
npm test              # 单元测试 + 自包含回归
npm run test:lint     # 用 node --check 检查全部源码（client/main.js 由构建包裹，检查 client.js）
npm run test:unit     # node:test 纯函数单测（parser / mapper-xml / config-files / surefire）
npm run test:smoke    # 15 套自包含 smoke（fixture、git、javac 可选）
npm run test:index    # 需要示例项目索引的两套（没有索引时自动 SKIP）
```

GitHub Actions（`.github/workflows/ci.yml`）在 **ubuntu / windows / macOS** 三个 runner 上依次跑 `test:lint` → `test:unit` → `build` → `test:smoke` → `test:index`：`test:lint` 用 `node --check` 检查全部源码（构建产物除外）；JDK 缺失时 `verify-smoke` 自动跳过；`test:index` 在 CI 上没有示例项目，会打印 SKIP 并以 0 退出。`npm run build` 若产生差异，说明提交里漏了重新构建的 `client.js`。

### 接口（本机 HTTP，均需 `x-dsh-code-view: 1` 头）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/code-view/ping` | 版本、根目录、索引进度 |
| GET | `/code-view/version` | 客户端构建号（热更新兜底） |
| GET | `/code-view/status` | 索引状态与统计 |
| GET/POST | `/code-view/report` | Agent 报表（调用、耗时、估算节省、项目画像） |
| POST | `/code-view/report/export` | 导出报表 CSV |
| POST | `/code-view/report/clear` | 清空本机报表数据 |
| POST | `/code-view/index/compact` | FTS optimize + VACUUM，立即压缩索引 |
| GET | `/code-view/engine` | 精确引擎状态（JDK、最近错误、已分析模块） |
| POST | `/code-view/roots` | 设置项目根（并持久化） |
| POST | `/code-view/browse` | 文件夹选择器 |
| POST | `/code-view/tree` | 列目录 |
| POST | `/code-view/read` | 读文件（分页、mtime） |
| POST | `/code-view/write` | 保存文本（mtime 冲突校验） |
| POST | `/code-view/files` | 全部索引文件 |
| POST | `/code-view/define` | 定义（`engine` 可选 `index`/`javac`） |
| POST | `/code-view/implementations` | 实现/重写 |
| POST | `/code-view/implementations-at` | 从光标符号解析实现 |
| POST | `/code-view/mapper-at` | Mapper 接口 ↔ XML statement |
| POST | `/code-view/callers` | 调用者（javac） |
| POST | `/code-view/callees` | 被调用（javac） |
| POST | `/code-view/references` | 引用 |
| POST | `/code-view/outline` | 文件大纲 |
| POST | `/code-view/hover` | 签名 + Javadoc |
| POST | `/code-view/quick-open` | 文件名搜索 |
| POST | `/code-view/symbols` | 全局符号搜索 |
| POST | `/code-view/search` | 全文搜索（Java/XML/配置/Markdown；`regex`/`wholeWord`/`caseSensitive`/`glob`/`scope`） |
| POST | `/code-view/git` | Git 状态与 hunk 行号 |
| POST | `/code-view/external-class` | 读取依赖类源码（sources jar 或 javap） |
| POST | `/code-view/reindex` | 重建（`{ full: true }` 全量） |
| POST | `/code-view/client-log` | 客户端错误日志（错误边界使用） |

### 已知限制

- 精确引擎只解析到“当前声明本身”时会自动回退名称级索引，保证实现↔接口双向可达。
- 精确引擎按 Maven 模块分析；跨模块符号依赖 classpath + 同级源码 `-sourcepath`，缺失的第三方依赖会降级为未解析。
- 名称级解析在重载、泛型、接口分派、Lombok 上仍是近似；多义弹候选。
- 镜像模块（同一仓库的多份模块副本）存在同名声明；优先取路径最近的副本。
- 引用结果包含 import 与声明本身；注释内命中会标记（名称级）。
- 内容搜索按词元前缀 + camel 词段匹配：`ectById` 这类纯中间子串只有在索引无候选时才回退全量扫描，`regex` 始终全量扫描。
- 折叠按花括号扫描生成区间，不识别 XML 标签或 lambda 表达式边界。
- 预览标签不写入历史；双击固定后才像普通标签一样记录。
- 保存统一写 UTF-8；超过 8000 行的文件只读。

### 收录声明

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。

### 安装

从 npm 安装（与 GitHub 版本同一份内容，推荐）：

```powershell
dsh plugin --profile desktop add @zhanyao666/dsh-code-view
dsh plugin --profile web add @zhanyao666/dsh-code-view
```

从 GitHub 安装（Desktop / Web profile 二选一）：

```powershell
dsh plugin --profile desktop add git+https://github.com/zhanyao/dsh-code-view.git
dsh plugin --profile web add git+https://github.com/zhanyao/dsh-code-view.git
```

本地开发时也可以用 **Plugins → Add plugin** 选择本目录，或：

```powershell
dsh plugin --profile desktop add link:<本地绝对路径>
```

安装后在会话顶部「代码」标签使用。

---

<a id="english"></a>
## English

An IDEA-style Java code viewer for DeepSeek Harness: a **Code** tab at the top of every conversation (after **Trajectory**), a project tree on the left and file tabs on the right. Navigation works through a name-level SQLite index or an optional compiler-accurate javac engine.

### Features

- **Entry point**: a `conversation.view` tab (id `code-view`, `order: 20`), shown as **Chat / Trajectory / Code** in every session.
- **Index location**: the SQLite index lives in `.dsh-code-view/index/` at the project root (like `.git`). Portable AI-readable documents are optional (off by default): enable `exportDocs: true` or use **⋯ → Export index documents**; formats are `jsonl`, `tsv` or `json`, and large modules split by package under `symbols/<module>/`. The directory is added to `.git/info/exclude`. Its `manifest.json` records the compatibility schema and plugin major; when either changes the plugin clears generated state and rebuilds automatically.
- **Project root**: no directory by default; pick one with the in-page folder picker. The choice is stored in `$DSH_HOME/code-view/roots.json` and restored on restart. The root chip in the header switches directories at any time.
- **Project tree**: lazy-loaded levels, file/folder icons, `target/logs/archives/node_modules/.git/.idea` excluded, collapse-all; the current file is highlighted, expanded into view and scrolled to.
- **File tabs**: multiple tabs, de-duplicated, close with `×` / middle click / `Ctrl+W`; open tabs and the active file are remembered per root. A single click in the tree opens an italic **preview tab** (replacing the previous preview); double-click pins it.
- **Document outlines**: YAML/JSON keys and SQL tables/views/indexes, nested in the outline panel; the panel has a filter box for long files.
- **Non-code files use the right preview**: Markdown, Office (doc/docx/ppt/pptx), PDF, Excel/CSV and images are handed to DSH's right-side preview (`ctx.sidebarRight.openResource`) instead of being rendered by this plugin.
- **File formats**: Java, XML/HTML (tags/attributes), SQL, JSON, YAML, properties/ini/conf, Markdown, shell/cmd, Dockerfile, `.gitignore`/`.editorconfig` and plain text all get syntax highlighting; binaries show a size placeholder instead of garbage.
- **Lombok**: `getXxx()` / `setXxx()` / `isXxx()` resolve to the backing field (including inherited fields and types imported through wildcards).
- **Java highlighting**: keywords, types, strings, comments, annotations and numbers; whitespace and indentation preserved; follows the host light/dark theme.
- **External classes**: clicking a method inherited from a dependency (for example MyBatis-Plus `BaseMapper.updateById`) opens that class in a read-only tab, preferring its `-sources.jar` and falling back to `javap` signatures.
- **MyBatis**: Mapper interface methods ↔ XML statements (namespace + id), both directions with Ctrl+Click; XML tags and attribute values are highlighted and clickable.
- **Context menu**: right-click a file tab, the code area or a project-tree file to copy the file name, relative path, absolute path or contents; open files also offer close and close-others.
- **Editing and saving**: the **Edit** action in the title bar opens an editor with line numbers; `Ctrl+S` saves. Saves check the file mtime first and refuse to overwrite external changes (409); files over 8000 lines stay read-only.
- **Git changes**: the **Changes** panel lists working-tree modifications (`M/A/D/U`, added/removed counts); clicking a file jumps to its first changed line. Only read-only git commands are executed.
- **Find in file**: `Ctrl+F`, whole-file highlights, match counter, `Enter` / `Shift+Enter` for next/previous, `Aa` for case sensitivity, `词` for whole word, `.*` for regex, `Esc` to close; a right-edge marker strip shows every hit and the current one.
- **Search the project**: `Ctrl+Shift+F` (or the `⌕` button) runs a 48-line chunked FTS content index over Java / mapper XML / config / Markdown / SQL, typically **40–170 ms** for common terms; a middle substring such as `ectById` uses the identifier LIKE candidates (~100 ms). Results are ranked by file-name/matches, support a **Load more** page, case / whole word / regex / file glob / scope, search history and an in-result filter, with an indexed/scan badge. Clicking a result opens the file and highlights every occurrence.
- **Preview tabs and Peek**: `Alt+Click` a token opens its definition context in a popover (line numbers, target line highlighted, one click to open the file) without replacing the current tab.
- **Code folding**: the `▾/▸` gutter control folds brace blocks (comments and strings are skipped); a jump into a folded region expands it automatically.
- **Tree filter**: an input in the project tree filters files by name through the server quick-open and opens them on click.
- **Git diff view**: the `Δ` button on a changed file opens a unified diff with colored additions and deletions.
- **Type hierarchy**: `Ctrl+H` lists the current type's parents and children; click one to jump.
- **Chat reference**: the context menu copies `@relative/path`, ready to paste into the DSH composer.
- **Agent working set**: **More actions → Agent working set** lists the files the agent read or changed in this session (tool, line, time) and jumps to them on click; **Follow agent** auto-opens the file the agent is reading right now. The data comes from `code_*` tool calls and lives only in the host process.
- **Agent report**: the chart button in the top-right opens a popup with **all agent tool calls** (`pwsh` / `read` / `grep` included): calls, success rate, duration, output tokens, `code_*` share (all calls and a comparable share that excludes shell/Office/web/non-code work), tool breakdown, project profile and recent calls. Token savings are estimated only for `code_*` calls. Filter 7 / 30 / 90 days or all, export CSV, or clear; page-run panels are excluded. “Saved” is an avoided-reading estimate, not billing data.
- **Agent analysis panels**: **More actions → Agent call chain / Impact / Change review / Code audit / Conventions** run `code_flow`, `code_impact`, `code_review`, `code_audit` and `code_conventions` from the page and show the text result in a monospace modal; `file:line` references inside the result are clickable — the same implementations the model calls, so the page and the agent never disagree.
- **Bookmarks**: `Ctrl+F11` toggles a bookmark on the current line; `Shift+F11` lists all bookmarks grouped by file with filtering. They persist in localStorage and show a gutter marker.
- **Search Everywhere**: `Ctrl+Shift+S` searches files, classes, methods, mapper XML statements and commands in one list; supports `Class.method` qualification and `/` file, `#` symbol, `>` action prefixes; Enter opens the highlighted result.
- **Spring endpoints**: the **Endpoints** side panel scans `@RestController` / `@Controller` request mappings, applies the class-level `@RequestMapping` prefix, resolves string constants, `{"/a","/b"}` arrays and `RequestMethod.*`; rows show body/parameter summaries, support filtering and copying a cURL, and jump to the method on click.
- **Navigation**:
  - `Ctrl+Click` / `F12`: declaration
  - `Shift+F12`: references (grouped in the side panel, with R/W/D/C markers for read, write, declaration and call; field usages also include Lombok getter/setter/is accessors, with R/W/D totals in the header)
  - `Ctrl+Alt+B`: implementations and supertypes (both directions)
  - `Ctrl+Click` / `F12` on an overriding method jumps to the overridden interface/superclass method (candidates when ambiguous)
  - `new Foo(...)` jumps to the constructor; `Foo::bar` / `this::bar` to the method
  - Receiver inference: chained calls (`repo.find().bar()`), `var f = repo.find()`, and lambda parameters (`(Foo x) -> x.bar()` / `List<Foo>.forEach(x -> …)`) resolve through return types and generics
  - `Ctrl+Alt+T` toggles between a Java class and its `XTest` counterpart (main/test layout handled)
  - `Ctrl+Alt+H`: call hierarchy (callers / callees), with lazy `▸` expansion in both the call and type hierarchy panels
  - `Alt+←/→`: history
  - `Ctrl+P`: quick open (`↑`/`↓`/`Enter`)
  - Breadcrumbs, outline, hover signature and Javadoc summary (breadcrumbs stay fixed while scrolling)
- **Two engines** (toggle **Name / Precise** in the status bar, remembered in localStorage):
  - **Name-level**: SQLite index, fast; overloads and generics are approximate.
  - **Precise**: JDK 21 `javac` Tree API (`engine/CodeEngine.java`, compiled on demand into `$DSH_HOME/code-view/index/engine-classes`). One JVM per Maven module; the classpath is generated with `mvn -o dependency:build-classpath` and sibling module sources are passed as `-sourcepath`. The first query analyses the module (seconds); failures fall back to the name-level engine.
- **Performance**: a full rebuild of 7,950 Java files takes about **8 s** (worker_threads parsing, multi-row inserts, `synchronous=OFF`; it records ~250k call sites, 3,500 table references, 530 config references and 66k doc entries, and the index is about 78 MB); an incremental start is about 1 s. Quick open is a server-side search now (about 0.2 s instead of ~2.2 s); references read files in parallel (~1.7 s → 0.5 s); the code area renders virtualized rows (visible lines plus 40 rows of overscan, so an 8,000-line file no longer mounts 8,000 line nodes); code lines are memoized so hover and cursor moves only repaint affected rows.
- **Index updates (on demand, no file watching)**: opening a project runs one incremental scan; after code changes use `code_sync` (asks git what changed and re-parses only those files), **More actions → Refresh index**, `code_status { refresh: true }` (one incremental scan) or `node tooling/index.mjs --root .`. A single-file rebuild re-parses just that file and refreshes the doc index, without walking the tree. A recursive `fs.watch` is deliberately not used: on a large repository it wakes up for build output and editor temp files and holds handles for no benefit.
- **Lombok accessors**: `getX` / `setX` / `isX` resolve to the field line at query time (superclass chain included); `calleesOf` marks them `lombok: true` and `code_impact { subject: "Order#amount" }` lists the getter/setter callers. No synthetic members are written, so outline, search and audit counts stay honest.
- **MyBatis-Plus table mapping**: the `BaseMapper<Entity>` argument is kept in the index (`type_supers`); the table comes from `@TableName` on the entity, or the snake_case class name. Project wrappers such as `KelpBaseMapper<T> extends BaseMapper<T>` are followed up the chain, so CRUD calls without any XML (`selectById`, `insert`, `updateById`, …) reach the table node in `code_flow` and show up in `code_impact table:<name>`. On the sample backend 428 mappers resolve to 414 tables and "mapper calls without a table" drops from 2,812 to 163.
- **Mapper SQL coverage**: tables in `<include refid>` fragments are attributed to the statement that includes them; cross-file fragments (another XML with the same namespace, or a fully qualified `namespace.id`) are resolved after the tree is parsed; a dynamic name such as `${schema}.t_order` keeps its literal `t_order` (pure placeholders and `t_order_${x}` stay unresolved); and `@Select`/`@Insert`/`@Update`/`@Delete` annotation SQL is indexed into the same `table_refs`, so `code_impact table:<name>` finds annotation methods too.
- **Configuration binding expansion**: fields of a `@ConfigurationProperties(prefix = "app.payment")` class become concrete keys at index time (kebab-case, e.g. `app.payment.max-retries`), so `code_impact config:app.payment.max-retries` points at the field; a camelCase query is normalized automatically. Code-level reads such as `Environment.getProperty("app.dynamic.key")` are recorded too (kind `getProperty`).
- **Faster references**: each file stores its de-duplicated identifiers in FTS5, so Shift+F12 asks the index which files can contain the name and only scans those; on the sample backend it went from ~365 ms to **28 ms**. `file_id` indexes on `types/members/calls/annotations` keep single-file re-indexing and in-place rebuilds linear (a full 8,103-file re-parse takes ~12–23 s including the content index and compaction).
- **Content search index**: source files are sliced into 48-line chunks (one line of overlap), covering Java / mapper XML / application config / Markdown / `.sql`; each chunk indexes its distinct tokens, and long identifiers (default ≥16 characters, tunable with `DSH_CODE_VIEW_SEGMENT_MIN`) also contribute their camelCase/underscore segments, so `Payment` matches `CustomerDeptPaymentRecordReq`. On the sample backend `selectById` went from **2,038 ms to 43 ms**, `Payment` covers 294/302 occurrences (the rest live inside <16-character words), and an every-hit check against the sources reports no false positives. Chunks for deleted config/doc/SQL files are pruned on the next build.
- **Index size**: content and documentation FTS are contentless, identifier FTS is external content over `file_terms`, and annotation/call names use dictionary IDs; a full pass `optimize`s all FTS tables and `VACUUM`s, and incremental builds compact automatically after 15 builds or 7 days (or via **More actions → Compact index**). On the sample backend the index went from **280.8 MB to 101.3 MB** (schema 31; ~16 s from scratch).
- **Ctrl+Click latency**: navigation only waits for the index. In precise mode the precise definition runs in parallel with the index; if it is not back within 700 ms the jump uses the index result and the precise answer is cached for 60 s. Implementation/mapper refinement gets a 350 ms window, and hover always uses the index so mouse movement cannot saturate the precise engine.
- **Hot reload**: `tooling/watch.mjs` rebuilds `client.js`; a Host-side resolve hook reloads any change under `host/`.

### Agent tools

The plugin exposes its index to DSH agents as code tools (`code_status`, `code_sync`, `code_conventions`, `code_search`, `code_outline`, `code_read`, `code_nav`, `code_path`, `code_flow`, `code_impact`, `code_verify`, `code_audit`, `code_review`, `code_merge_check`, `code_diff`, `code_context`, `code_edit`, `code_edits`, `code_write`) for cheaper Java navigation and context reads than `read` + `grep`; read/search tools are read-only, while `code_edit` / `code_edits` / `code_write` write indexed files and refresh the index; `code_edits` can change several files or hunks in one call. `code_impact` also accepts `table:<name>` to resolve a database table to the mapper SQL and Java methods that touch it, `config:<key>` to join `application*.yml`/`properties` definitions (all profiles) with `@Value` / `@ConfigurationProperties` / `@ConditionalOnProperty` readers, and `endpoint:<METHOD> <path>` to list the server controller method, the Feign clients that call the same URL, and the Java methods that call those clients. `code_search { kind: "concept" }` uses SQLite FTS5 over Javadoc and comments: CJK is indexed as bigrams, so "退款" matches "计算退款金额的核心逻辑". `code_search { kind: "text" }` is the grep replacement: regex / case / whole word / glob / scope, returning `file:line:col + preview` groups from the same content index the page uses. `code_verify` compiles the affected Maven module with javac (classpath cached from `mvn -o dependency:build-classpath`) and reports errors/warnings for the requested files; it never writes into the workspace and never runs tests. `code_flow` renders a compressed controller → service → mapper tree for one endpoint or method, marking the SQL tables a mapper node reaches. `code_conventions` summarises how this project writes code (type suffixes, method prefixes, response wrapper, package layering, direct controller→mapper calls, exception style, test ratio) so generated code fits in. `code_audit` runs deterministic rules: layering violations, duplicate endpoint paths, config keys that are read but undefined (or defined but unread), duplicate mapper statement ids, public methods nobody calls, and proxy failures — `@Transactional`/`@Async` on private methods, `@Transactional`/`@Async`/`@Cacheable` self-invocation and non-public `@Scheduled` methods. `code_review` folds a change's review into one call: touched symbols with caller counts, public signature / endpoint / config key changes, compile diagnostics and audit hits for the changed files. Tools prefer the **session workspace** as the project root when it contains `pom.xml` / `build.gradle`; otherwise they fall back to the manually selected root. The page can still switch directories manually.

The plugin also injects a short routing section into the system prompt and appends an advisory note to Java grep/read results **or shell discovery commands** (embedded in the tool result, 10-minute cooldown; disable with `agentNudges: false`; prompt section disabled with `agentInstructions: false`). `enforceCodeFirst` (default on) additionally **blocks** native read/grep/shell reads and indexed-file edit/write with a concrete replacement; shell stays available for mvn, git, logs, binaries and non-indexed languages. It installs a user-level skill (`$DSH_HOME/skills/dsh-code-view/SKILL.md`) telling agents when to use the tools. See [docs/AGENT.md](https://github.com/zhanyao/dsh-code-view/blob/main/docs/AGENT.md).

## Benchmarks

On a sample Java backend (7,948 Java files), `test/agent-benchmark.mjs` compares the tools with `grep + read` (baseline = every `grep -rn` hit line plus one 80-line read around a hit; "read one method" compares against reading the whole file):

| Task | Tool tokens | grep+read tokens | Ratio | Calls |
|---|---:|---:|---:|---:|
| Locate a type | 616 | 11,562 | 0.05x | 1 vs 2 |
| Read one method | 887 | 132,865 | 0.01x | 1 vs 1 |
| Field references | 180 | 889 | 0.20x | 1 vs 2 |
| Context pack | 1,583 | 132,865 | 0.012x | 1 vs 1 |
| Text search (`selectById`, 200 rows) | 8,246 | 12,086 | 0.68x | 1 vs 1 |

Query speed (same machine, warm index, measured):

| Scenario | Tool | grep+read | Speed |
|---|---:|---:|---:|
| Locate a type | 26 ms | 180 ms | 6.9x |
| Read a method (known location) | 1–4 ms | 1–4 ms | about 1x (the win is tokens) |
| Field references | 28 ms (identifier FTS) | 1.6 s | 57x |
| Context pack (known location) | 90 ms (includes the callers scan) | 1–4 ms | single-file read is faster, but tokens are 0.012x |
| Callers / callees (index) | 15–25 ms | needs a javac analysis, seconds | an order of magnitude |
| Call chain `code_path` | 1–5 ms | one file read per hop | — |
| Impact `code_impact` | 5–20 ms | reads every caller by hand | — |
| Request flow `code_flow` | 5–11 ms | reads every intermediate file | — |
| Text search `selectById` | **43 ms** (chunked content index) | 180–212 ms | 4x |

A single-file `read` costs 1–2 ms, but needs a preceding `grep`; the tools combine
locate + read into one query and return 1–2 orders of magnitude fewer tokens.
`code_context` assembles callers by default, so its first call includes a reference
scan (about 20–70 ms); pass `include: ['callees']` to skip it.

Tool latency with a warm index: locate **26 ms**, read **1–4 ms**, references **28 ms**, context **90 ms** (includes the callers scan).

## Stability and compatibility

- `.dsh-code-view/manifest.json` records `compatSchema` and the plugin major; a mismatch clears generated state and rebuilds automatically.
- A SQLite `schemaVersion` mismatch now rebuilds **before** deleting: the old rows stay readable, the builder re-parses every file and overwrites that file's rows, and rows for deleted files are dropped only at the end — so an upgrade never leaves a window without an index. This assumes an additive schema change (new tables/columns); set `DSH_CODE_VIEW_SCHEMA_RESET=1` for a destructive one.
- The text export is optional; regeneration removes stale documents.
- **Failed host hot reload**: if one generation of a `host/` edit fails to load, every route disappears and the page shows 404/405 for any action. The host now appends the failure to `$DSH_HOME/code-view/host.log`, retries three times, and the page turns a bodiless 404/405 into "plugin host is not ready — reload the plugin". Concurrent reloads are serialized so routes are never registered twice.
- Regression tests: `compat-smoke`, `agent-tools-smoke`, `client-smoke`, `parse-smoke`, `calls-smoke`, `callgraph-smoke`, `callgraph-fixture`, `verify-smoke`, `review-smoke`, `merge-smoke`, `incremental-smoke`, `adopt-smoke`, `sync-smoke`.

## Security boundary

- **Read-only Git**: only `status/diff/show/rev-parse`, passed as an argv array through `execFile` — no shell string building.
- **Build commands**: the precise engine starts `javac`/`java` on demand; `mvn -o dependency:build-classpath` and `code_test`'s `mvn -o test` run offline at the project root and do not write source.
- **File writes**: `<project>/.dsh-code-view/`, `$DSH_HOME/code-view/`, and the user skill; index document export is off by default. Editor saves check mtime and refuse to overwrite a file changed on disk.
- **Network**: the running plugin makes no outbound requests; npm publishing happens only in maintainer-triggered GitHub Actions (Trusted Publisher + provenance).
- The dsh.so static-scan warnings (`shellExec` / `childProcess` / `fsWrite`, 12 total, 0 critical) map to those expected behaviours; see [docs/SECURITY.md](https://github.com/zhanyao/dsh-code-view/blob/main/docs/SECURITY.md).

### CI pre-warmed index

The index can be built without DSH and reused at another path:

```powershell
node tooling/index.mjs --root . --json
# archive .dsh-code-view/index
```

On the first open at a new checkout the plugin renames the CI database to the name the current root expects and re-points the absolute path prefixes inside it (symbols, call graph, table/config/annotation references all survive; `rel` was relative to begin with). It only rebuilds when there is no usable index.

Adoption is deliberately conservative: it requires exactly one foreign `java-*.db`, no database under the current name, and the same number of roots.

## Shortcuts

| Action | Shortcut |
|---|---|
| Go to declaration | Ctrl+Click / F12 |
| Find references | Shift+F12 |
| Go to implementation | Ctrl+Alt+B |
| Test/source switch | Ctrl+Alt+T |
| Call hierarchy | Ctrl+Alt+H |
| Back / forward | Alt+← / Alt+→ |
| Quick open | Ctrl+P |
| Go to line | Ctrl+G |
| File structure | Ctrl+F12 |
| Type hierarchy | Ctrl+H |
| Recent files | Ctrl+E |
| Toggle bookmark | Ctrl+F11 |
| Bookmarks | Shift+F11 |
| Find in file | Ctrl+F |
| Search project | Ctrl+Shift+F |
| Save edit | Ctrl+S |
| Close tab | Ctrl+W |
| Close popup | Esc |

### Compatibility matrix

| DSH host | dsh-code-view |
|---|---|
| `>=0.3.0-rc.1 <0.4.0` | `1.8.x` |
| `>=0.2.3-alpha.4 <0.3.0` | `1.7.x / 1.8.x` |
| `>=0.2.2-rc.5 <0.3.0` | `1.7.x / 1.8.x` |

`dsh-code-view` is self-contained: the Code tab, index, Git view and agent tools
do not require any sidebar plugin.

### Configuration (`cordis.patch.yml`)

```yaml
- id: code-view
  name: dsh-code-view
  config:
    exclude: [target, logs, archives, node_modules, .git, .idea]
    maxFileBytes: 8388608
```

To pin a JDK or Maven: `JAVA_HOME`, `DSH_CODE_VIEW_JAVA_HOME`, `DSH_CODE_VIEW_MVN`.
Set `DSH_CODE_VIEW_WORKERS=0` to disable worker parsing.

### Page settings

The `⚙` button (or **More actions → Settings**) opens the in-page settings panel; the DSH Settings panel also has a **Code View** section. Both write the same
`$DSH_HOME/code-view/settings.json` and override the bundle config:

- **Excluded folders** (comma separated) — applies immediately to the tree and later builds
- **Background refresh** in minutes (`0` = manual only) — applies immediately
- **Export index docs / system-prompt routing / grep-read nudge** — applied on the next plugin load or export
- **Enforce code_*** (`enforceCodeFirst`, default on) — while the index is ready, native `read` / `grep` / shell reads and indexed-file `edit` / `write` are blocked with a concrete `code_*` replacement; shell remains for mvn, git, logs, binaries and non-indexed languages

### Development

```powershell
node tooling/build.mjs     # build client.js + build.json
node tooling/watch.mjs     # watch client/, rebuild on save (DSH hot swap)
```

### Tests and CI

```powershell
npm test              # unit tests + self-contained regressions
npm run test:lint     # node --check across sources (client/main.js is wrapped by the build; client.js is checked)
npm run test:unit     # node:test pure functions (parser / mapper-xml / config-files / surefire)
npm run test:smoke    # 15 self-contained smoke tests (fixtures, git, javac optional)
npm run test:index    # the two that need a sample project index (they SKIP without one)
```

GitHub Actions (`.github/workflows/ci.yml`) runs `test:lint` → `test:unit` → `build` → `test:smoke` → `test:index` on **ubuntu / windows / macOS**: `test:lint` checks every source file with `node --check`; `verify-smoke` skips when no JDK is installed, and `test:index` prints SKIP and exits 0 without a sample project. If `npm run build` produces a diff, the committed `client.js` was stale.

### API (local HTTP; every call needs the `x-dsh-code-view: 1` header)

| Method | Path | Purpose |
|---|---|---|
| GET | `/code-view/ping` | Version, root, index progress |
| GET | `/code-view/version` | Client build id (hot-reload fallback) |
| GET | `/code-view/status` | Index state and stats |
| GET/POST | `/code-view/report` | Agent report (calls, latency, estimated savings, project profile) |
| POST | `/code-view/report/export` | Export the report as CSV |
| POST | `/code-view/report/clear` | Clear local report data |
| POST | `/code-view/index/compact` | FTS optimize + VACUUM to compact the index |
| GET | `/code-view/engine` | Precise engine state (JDK, last error, analysed modules) |
| POST | `/code-view/roots` | Set and persist the project root |
| POST | `/code-view/browse` | Folder picker listing |
| POST | `/code-view/tree` | List a directory |
| POST | `/code-view/read` | Read a file (pages, mtime) |
| POST | `/code-view/write` | Save a text file (mtime conflict check) |
| POST | `/code-view/files` | All indexed files |
| POST | `/code-view/define` | Declaration (`engine` = `index` or `javac`) |
| POST | `/code-view/implementations` | Implementations / overrides |
| POST | `/code-view/implementations-at` | Implementations resolved from the symbol under the cursor |
| POST | `/code-view/mapper-at` | Mapper interface ↔ XML statement |
| POST | `/code-view/callers` | Callers (javac) |
| POST | `/code-view/callees` | Callees (javac) |
| POST | `/code-view/references` | References |
| POST | `/code-view/outline` | File outline |
| POST | `/code-view/hover` | Signature and Javadoc |
| POST | `/code-view/quick-open` | File-name search |
| POST | `/code-view/symbols` | Global symbol search |
| POST | `/code-view/search` | Plain-text content search (Java/XML/config/Markdown; `regex` / `wholeWord` / `caseSensitive` / `glob` / `scope`) |
| POST | `/code-view/git` | Git status with hunk ranges |
| POST | `/code-view/external-class` | Read a dependency class source (sources jar or javap) |
| POST | `/code-view/reindex` | Rebuild the index (`{ full: true }` for a full rebuild) |
| POST | `/code-view/client-log` | Client error log used by the error boundary |

### Known limitations

- The precise engine falls back to the name-level index when it only resolves to the clicked declaration, so implementation ↔ interface navigation still works.
- The precise engine analyses one Maven module at a time; cross-module symbols rely on the classpath plus sibling `-sourcepath`, and missing third-party dependencies degrade to unresolved.
- Name-level resolution remains approximate for overloads, generics, interface dispatch and Lombok; ambiguous cases show candidates.
- Mirrored modules (multiple copies of the same module in one repository) contain duplicate declarations; the copy nearest to the current file wins.
- Reference results include imports and the declaration itself; comment hits are marked (name-level engine).
- Content search matches token prefixes plus camel segments: a pure middle substring such as `ectById` only falls back to a full scan when the index has no candidates, and `regex` always scans.
- Folding derives ranges from a brace scan; it does not understand XML tags or lambda expression boundaries.
- Preview tabs are not recorded in history; double-click pins a tab before it behaves like a normal one.
- Saving always writes UTF-8; files over 8000 lines are read-only.

### Listing authorization

This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display plugin information on that site.

### Installation

Install from npm (same content as the GitHub release, recommended):

```powershell
dsh plugin --profile desktop add @zhanyao666/dsh-code-view
dsh plugin --profile web add @zhanyao666/dsh-code-view
```

Install from GitHub (choose the Desktop or Web profile):

```powershell
dsh plugin --profile desktop add git+https://github.com/zhanyao/dsh-code-view.git
dsh plugin --profile web add git+https://github.com/zhanyao/dsh-code-view.git
```

For local development use **Plugins → Add plugin** and pick this directory, or:

```powershell
dsh plugin --profile desktop add link:<absolute path to the checkout>
```

After installation, open the **Code** tab at the top of a conversation.
