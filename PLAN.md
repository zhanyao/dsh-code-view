# DSH 源码查看插件方案（Java 后端版）

> 版本 v0.4 · 2026-12-02 · 状态：待评审（关键决策已确认）
> 目标仓库：`<项目根目录>`（约 1 万 个 `.java`，约 45 MB）
> 形态：DeepSeek Harness（DSH）Web GUI 插件，**IDEA 式全屏页面**：左侧项目目录树，右侧打开的文件标签页，Ctrl+Click 跳转
> 已确认：索引根 = 整棵 `<项目根目录>`；读取路径由插件自己选择、**不耦合会话工作区**；快捷键按方案；聊天文件链接**暂不联动**；**插件必须支持热更新**。
>
> **变更记录**
> - v0.1 → v0.2：界面从"右侧栏 tab"改为"左侧栏入口 + 整页 IDE 布局"。
> - v0.2 → v0.3：确定根目录由插件配置决定、与工作区解耦；去掉会话文件读取依赖；聊天联动移出本期。
> - v0.3 → v0.4：新增"开发与热更新"设计（客户端原位替换、Host 动态重载、配置热重组），并纳入 P0 验收。

---

## 0. 一句话结论

在 DSH 里做一个**整页的 Java 代码阅读器**（打开方式：左侧栏「代码」入口 → 全屏页面）：**左边项目目录树、右边打开的文件标签页**，看起来和用起来都接近 IDEA；Host 侧维护"类 / 方法 / 字段"名称索引，支持 **Ctrl+Click / F12 跳定义、Shift+F12 查引用、Ctrl+Alt+B 转到实现、Alt+←/→ 回退、Ctrl+P 快速打开、大纲与面包屑**。项目根由插件配置决定，与当前会话工作区无关。不引入 Monaco，不依赖联网下载语言服务器，索引放 `DSH_HOME` 不写仓库。**1.5–2 周出可用第一版**；精确语义（重载、接口分派、Lombok 生成方法）留给第二阶段的 javac 引擎。

---

## 1. 目标与范围

### 1.1 要解决的问题

- IDEA 打开这个仓库太卡（10k Java 文件 + 大量生成物 + 1.7 GB 本地缓存），而日常大量场景只是"**边和 AI 聊边看代码**"。
- DSH 已有文件树和预览，但预览是"死文本"：不能点标识符跳转、不能查引用、不能回退。

### 1.2 本期做

| 项 | 说明 |
|---|---|
| 入口 | 左侧导航新增「代码」入口，打开整页 IDE 布局（与 Plugins 页同级的全局页面，不影响当前会话） |
| 项目根 | **由插件配置决定**（默认整棵 `<项目根目录>`），页面里显示根名；与当前会话的工作区无关 |
| 项目树 | 左侧固定栏：根目录、目录展开/折叠、文件图标、过滤框、当前文件定位；宽度可拖拽 |
| 文件标签页 | 右侧：多文件标签、活动文件高亮、关闭/关闭其他、溢出滚动、按 root 记忆打开列表 |
| 打开 .java | 树点击、Ctrl+P、跳转；只读渲染，行号、Java 高亮、折行、文件内查找、面包屑 |
| 跳转（名称级） | Ctrl+Click / F12 转到定义、转到实现（接口→实现类）、查找引用、前进/后退、快速打开、全局符号搜索 |
| 悬停 | 显示声明签名 + Javadoc 首段（非类型推导） |
| 索引 | Host 侧后台构建，按文件 mtime 增量；不写仓库；Git 友好 |
| 热更新 | 改客户端代码保存即原位替换（不刷新页面）；改 Host 代码动态重载（不重启 DSH）；配置改动自动重组 |
| 安全 | 只读；仅允许配置的根目录；Host 路由校验来源与自定义头 |

### 1.3 本期不做（明确划出）

- 编辑、保存、格式化、重构、重命名
- 编译、运行、调试、单测
- 真正类型推导（重载精确匹配、泛型展开、动态代理）→ 第二阶段
- 跨语言（TS/Python/Dart）→ 本期只 Java，接口预留
- **聊天里的文件链接联动**：本期不接管，`file.java#L42` 仍由现有右侧预览打开（后续再议）
- 依赖会话工作区：代码页不读 `session.cwd`，根目录只由插件配置决定
- 替代 IDEA 写代码：IDEA 仍是编辑/调试主场，本插件是"阅读伴侣"

---

## 2. 现状与约束（已核实）

| 事实 | 影响 |
|---|---|
| DSH Web 支持**全局页面**：左侧栏入口注册到 `sidebar.panellist`（list，root 作用域），页面组件注册到 root 作用域的 keyed `main` 槽位，用 `ctx.layout.selectPanel(id)` 选中（`ui-plugin-manager` 的 Plugins 页即此写法） | 可以做出与 IDEA 同级的整页布局：左树 + 右标签页，不必挤在右侧栏 |
| 右侧栏 tab 类型扩展点存在，但聊天文件链接本期**不联动** | 少一处集成；页面读取不经过 `workspaceFiles`，与工作区解耦 |
| 页面读文件走插件自己的只读路由（Host 直接读盘，路径白名单 = 配置的根） | 不依赖会话工作区；根目录由插件配置决定 |
| Host 插件可用 `webServer.register({kind:'exact', path, handler})` 注册 HTTP 路由（本机 `@example/dsh-manager` 已验证该用法） | 客户端 ↔ 索引服务走同源 HTTP，不必造 Typert Remote |
| 本安装**未包含** `dsh-lsp` / `dsh-lsp-stdio` / `dsh-tool-lsp` 包 | 不能直接复用 DSH 的 LSP seam |
| 当前直连 npm registry、Eclipse 下载站失败（未配代理时视为无外网） | **不能**依赖在线安装 jdtls / pyright / typescript-language-server，方案须离线自足 |
| 本机有 JDK 21、Maven 3.9、Flutter/Dart、Python 3 | 第二阶段 javac 精确引擎可行；本期不强依赖 |
| DSH 运行时是 Node 24（Electron `ELECTRON_RUN_AS_NODE`），带 `node:sqlite` | Host 索引可直接用 SQLite，无需第三方驱动 |
| `codegraph` 索引当前 `database is locked`，且 <项目> 的 DB 已达 5.4 GB | 不作为本方案主引擎 |
| 仓库 约 1 万 个 `.java`（module-a 约 8 千 / module-b 约 2 千 / tools 319），源码 UTF-8，Lombok 使用面很大（约 5 千 个文件） | 索引必须增量、必须有 Lombok 名称映射启发式 |
| 现有 `target/classes` 缺失、根目录没有聚合 pom | 第二阶段 javac 引擎需要先解决编译/classpath，属风险项 |

---

## 3. 方案总览

### 3.1 架构

```
┌────────────────────────── 浏览器（DSH Web / Desktop）──────────────────────────┐
│  client.js（插件浏览器半）                                                      │
│  ├─ 左侧栏入口：slots.register('sidebar.panellist', { id: 'code-view' })       │
│  ├─ 整页：slots.register('main', { key: 'code-view' }, CodeWorkspacePage)      │
│  │   ├─ 左：项目树（根目录/目录/文件，懒加载，过滤，当前文件定位）                │
│  │   ├─ 右：文件标签页 + 代码区（行号、高亮、面包屑、大纲/引用面板）             │
│  │   └─ 底部状态栏：索引状态 / 语言 / 编码 / 行列号                             │
│  ├─ 交互：Ctrl+Click / F12 跳转、Shift+F12 引用、Alt+←/→、Ctrl+P、Ctrl+F        │
│  └─ fetch('/code-view/*', { headers: {'x-dsh-code-view':'1'} })                │
└───────────────────────────────────┬─────────────────────────────────────────────┘
                                    │ 同源 HTTP（127.0.0.1）
┌───────────────────────────────────▼─────────────────────────────────────────────┐
│  index.js（插件 Host 半，运行在 DSH 进程）                                       │
│  ├─ routes.js   路由 + 来源校验 + 根目录白名单                                    │
│  ├─ index/      Java 扫描器 / 词法器 / 声明解析器 / SQLite 索引 / 增量构建        │
│  ├─ query/      define / references / outline / hover / quick-open / impls      │
│  └─ watcher     文件 mtime 检查、按需重索引、进度上报                              │
└───────────────────────────────────┬─────────────────────────────────────────────┘
                                    │ 只读文件系统
                    <项目根目录> 下的文件（不写仓库）
                    索引库：%DSH_HOME%\code-view\index\<rootHash>.db
```

### 3.2 关键取舍

| 决策 | 选择 | 理由 |
|---|---|---|
| 界面形态 | **左侧栏入口 + 整页 IDE 布局**（左树 / 右标签页） | 与 IDEA 的心智一致；右侧栏宽度不足以同时放树和代码 |
| 编辑器内核 | **自研只读渲染器**（虚拟化行 + 轻量 tokenizer） | Monaco 约 5 MB、需要 worker 与打包体系，且本插件只读；自研体积 < 200 KB，主题、命中高亮、行锚点完全可控 |
| 语言能力 | **自建名称级 Java 索引**，第二期加 javac 精确引擎 | 无外网、无 LSP 包；名称级已覆盖阅读场景 80%+，1.5–2 周可交付 |
| Host↔Client 通道 | **同源 HTTP 路由** | 与现有插件先例一致，无 Typert 代码生成链；只读 + 头校验即可 |
| 索引存储 | `node:sqlite`（Node 24 内置），WAL | 10k 文件的符号表用 SQLite 查询 <10 ms；避免自造文件格式 |
| 文件读取 | 代码页走插件只读路由（根目录白名单） | 页面不依赖会话工作区；路由侧做 realpath 白名单校验 |
| 结果不确定时 | **永远弹候选列表**，绝不静默猜 | 名称级解析必有歧义；读者要能判断"这是不是我要的定义" |

### 3.3 为什么不选其他路

- **继续 IDEA + 调优**：见效快（附录 A，约 1 小时），但仍是重 IDE，且与 AI 对话割裂；建议并行做，不作为替代。
- **VS Code / Trae**：本机未安装，且无外网装 Java 扩展；即便装上也是"另一个窗口"。
- **接 javac/LSP 精确引擎做首版**：4–6 周起，且 classpath/编译状态是硬门槛；先用名称级把产品闭环跑通。
- **codegraph 索引**：依赖外部工具与私有 DB，当前锁冲突、5.4 GB，且语义与本需求不完全对齐；放弃。

---

## 4. 客户端设计（IDEA 式整页）

### 4.1 挂载：左侧栏「代码」入口 + 整页

```js
const PANEL_ID = 'code-view'          // 入口与页面共用的 id
const NS = 'codeView'

// ① 左侧导航入口（root 作用域，list 槽位）
ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
  name: 'sidebar.panellist', id: PANEL_ID, order: 10,
  label: () => t('panel'), locale: NS,
}, CodePanelIcon))

// ② 主区域整页（root 作用域，keyed 槽位；与 Plugins 页同一机制）
ctx.slots.inject('main', () => ctx.slots.register({
  name: 'main', key: PANEL_ID, locale: NS, store,
  inject: () => pageFace,
}, CodeWorkspacePage))

// ③ 打开页面
ctx.layout.selectPanel(PANEL_ID)
```

- 页面是**全局页**（属于 profile，不属于会话）：打开它不切换当前会话；关掉回到对话。
- 页面卸载后保留 module 级 store：树展开、打开标签、活动文件在切走再回来时保持。
- **根目录只来自插件配置**（`roots`，默认 `<项目根目录>`），不读 `session.cwd`；换项目 = 改配置或后续加"切换根"。

### 4.2 布局（参考 IDEA）

```
┌ DSH 左导航 ─────┬─ 代码页 ─────────────────────────────────────────────────────┐
│ + 新会话         │ ┌ 项目 ────────────┐ ┌ OrderController.java ×┬ OrderService.java ┐│
│ 会话 1           │ │ ⌕ 过滤…      ⟳ ⌄ │ │ ───────────────────────────────────────── ││
│ 会话 2           │ │ ▾ <项目根目录>│ │ com.example › OrderController › createOrder  ││
│ …                │ │  ▾ module-b│ │  1  package com.example.order;               ││
│                  │ │   ▾ src/main/java│ │  2                                        ││
│                  │ │    ▾ com/example/…  │ │  3  /** 创建订单 */                        ││
│                  │ │      OrderContr… │ │  4  @PostMapping("/orders")               ││
│                  │ │      OrderServi… │ │  5  public Result<OrderVO> createOrder(   ││
│                  │ │  ▸ backend-ai-…  │ │  6      @RequestBody CreateOrderReq r) {  ││
│                  │ └──────────────────┘ └───────────────────────────────────────────┘│
│                  │ 状态栏：索引 ready · Java · UTF-8 · Ln 42, Col 17                │
└──────────────────┴────────────────────────────────────────────────────────────────┘
```

- 左树固定宽（默认 280px，可拖拽 180–520px，双击分隔条复位）；顶部过滤框 + 刷新 + 折叠全部。
- 编辑器区：**标签栏**（文件图标 + 文件名 + ×，溢出横向滚动，中键关闭）→ **面包屑**（package › 类 › 成员，可点）→ **代码区**（行号槽 + 文本）。
- 工具面板：大纲 / 引用 / 搜索 默认放在代码区下方可折叠面板（IDEA 的 bottom tool window 心智），也允许浮动到右侧（P3）。
- 空态：无打开文件时显示 Ctrl+P 提示 + 最近打开；索引构建中在状态栏显示进度，不阻塞阅读。

### 4.3 项目树

- 根：配置的 `roots`（本期只有 `<项目根目录>`）；树头显示根名。配置多个根时提供下拉切换（P3）。
- 换项目（P3）：插件设置页/配置里改 `roots`，或页内"打开目录"（需在配置的 `pickerRoot` 下选择，且选择结果写回插件配置）；v0.1 以配置为准。
- 节点：目录可展开（懒加载 `POST /code-view/tree`，一次一层）；文件按类型给图标（Java 用 J 图标，xml/yml/md 用对应图标）。
- 排除：`target/`、`logs/`、`archives/`、`node_modules/`、`.git/`（与索引一致），默认不显示；树顶部提供「显示被排除项」开关（P3）。
- 定位：当前活动文件高亮；跳转到新文件时自动展开祖先并滚动到可见（复用 DSH 文件树的 reveal 规则）。
- 过滤框：按名称/路径模糊过滤，命中项保留祖先，回车打开第一个结果。
- 点击行为：单击选中并在右侧打开（阅读场景更顺手），双击等同；「在新标签打开」可用中键（P3）。

### 4.4 文件标签页

- 按**绝对路径**去重：同一文件只保留一个标签，再次打开只聚焦并定位行。
- 每个标签独立保存：滚动位置、跳转历史、折行开关、查找状态、大纲展开。
- 关闭：×、中键、Ctrl+W；关闭全部（Ctrl+Shift+W，P3）。
- 顺序：按打开顺序从左到右，活动标签高亮；标签栏右侧留「+」打开快速选择。
- 持久化（P3）：按 root 把打开列表与活动文件存 localStorage，DSH 重启/插件重载后恢复；不存滚动态。
- 只读：不出现编辑光标；支持选中复制；文件变更时标签显示「已更新 ⟳」提示（P3）。

### 4.5 渲染与性能

- 行虚拟化：只渲染视口 ±20 行；10k 行文件滚动不掉帧。
- Tokenizer：单遍状态机（注释、字符串、字符、文本块、注解、关键字、数字、类型名首字母大写），每行输出 token 片段；主题只用 `--dsw-alias-*` 变量。
- 大文件：`/read` 按 5,000 行分页，滚到底自动续读；单行超 2 MB 视为异常文件，降级为"整文件纯文本 + 提示"。
- 查找：Ctrl+F（大小写/整词开关），结果面板 + 下一处/上一处；命中行高亮。
- 跳转落点：目标行 0.6 s 亮带（复用预览的交互习惯），列位置精确到标识符。

### 4.6 交互与快捷键

| 动作 | IDEA | 本插件（默认） | 备注 |
|---|---|---|---|
| 转到定义 | Ctrl+B / **Ctrl+Click** | **Ctrl+Click / F12** | 主交互是 Ctrl+Click；F12 备用 |
| 查找引用 | Alt+F7 | **Shift+F12** | 结果面板，可逐条跳 |
| 转到实现 | Ctrl+Alt+B | **Ctrl+Alt+B** | P1，接口→实现类 |
| 后退 / 前进 | Ctrl+Alt+←/→ | **Alt+← / Alt+→** | 每个标签独立历史 |
| 文件内符号 | Ctrl+F12 | **Ctrl+Shift+O** | 大纲弹窗 |
| 快速打开文件 | Ctrl+Shift+N | **Ctrl+P** | 树内所有可读文本文件 |
| 全局符号 | Ctrl+Alt+Shift+N | Ctrl+Alt+T（P2） | Ctrl+T 被浏览器占用 |
| 文件内查找 | Ctrl+F | Ctrl+F | |
| 关闭标签 | Ctrl+F4 | **Ctrl+W** | 仅页面内拦截，不影响浏览器 |

- 所有快捷键只在代码页持有焦点时拦截；悬停标识符显示下划线 + 手型光标，提示"Ctrl+Click 跳转"。
- 候选弹窗支持 ↑/↓/Enter/Esc；Shift+F12 结果面板支持 Enter 跳转。

### 4.7 与聊天 / 会话的联动

- 代码页是全局页：打开/关闭不影响当前会话与对话输入；可随时切回会话。
- **本期不做聊天联动**：`xxx.java#L42` 仍由现有右侧预览打开；代码页内没有"从聊天跳进来"的入口。
- 后续若需要：注册右侧栏 `java-code` tab 类型，或加"在代码页中打开"动作（通过页面 store + `selectPanel`），不影响本期结构。
- Agent 正在改的文件：标签页检测到版本变化时提示刷新（P3），避免看到旧内容。

### 4.8 状态

- 页面级：roots、树展开集合、过滤词、打开标签列表、活动标签、面板开合。
- 索引状态：`/status` 轮询（构建中 2 s，空闲 30 s），驱动状态栏与树上的"未索引"标记。
- 持久化：localStorage 仅存界面偏好（按 root 键）；不写会话、不写仓库。

### 4.9 热更新（硬性要求）

目标：**改代码不重启 DSH、不手动刷新页面**。

| 层 | 机制 | 触发 |
|---|---|---|
| 客户端 | 只写 `client/*.js`（源码）→ `tooling/build.mjs` 生成单文件 `client.js`；DSH 自带 `client-hmr` 轮询插件入口文件的 mtime/ctime/size（默认 500 ms），检测到变化后向页面推送 `rebuilt` 帧，浏览器**原位替换插件**（组件重挂载，React 状态丢失，页面级 store 保留） | 保存文件即生效 |
| 客户端兜底 | 页面每 2 s GET `/code-view/version`；构建号变化时 `location.reload()`（dev 开关，默认开） | DSH HMR 未启用或漏检 |
| Host | `index.js` 保持极薄；真正逻辑在 `host/app.js`，用 `import(url + '?v=' + 构建号)` 动态加载；`fs.watch(host/)` 防抖后：注销旧路由 → 重新 import → 注册新路由；失败保留旧版本并记录错误 | 保存 host 代码即生效 |
| 配置 | `roots` 等写在 profile patch；`dsh-hmr` 监听 patch 变更并重组，插件自动重启 | 改配置即生效 |
| 索引 | 按文件 mtime 增量重解析；热更新不触发全量重建 | 打开/跳转时 |

- 开发命令：`node tooling/watch.mjs`（内置 `fs.watch`，零第三方依赖，离线可用）。
- 构建：`node tooling/build.mjs` 产出 `client.js`（P0 起就包含，后续模块变多也不改流程）。
- 边界：热替换丢失组件内状态（打开的标签、滚动位置由页面 store/localStorage 恢复）；Host 替换失败保留旧版；正在执行的请求不受影响。

---

## 5. Host 设计

### 5.1 配置（`cordis.patch.yml`）

```yaml
- id: code-view
  name: dsh-code-view
  config:
    # 唯一允许读取/索引的根；与任何会话的工作区无关
    roots:
      - <项目根目录>
    # 只控制"符号索引"的抓取范围；项目树仍列出全部未排除文件（可纯文本查看）
    include: ['**/*.java']
    exclude: ['**/target/**', '**/.git/**', '**/node_modules/**', '**/logs/**', '**/archives/**', '**/dsh-manager/**']
    indexDir: !!js dshHomePath('code-view', 'index')
    maxFileBytes: 4194304
    referencesLimit: 2000
    buildConcurrency: 6
```

- 换项目：改 `roots`（插件设置页或 `cordis.patch.yml`）。v0.1 单根；多根切换与页内"添加目录"（限定在配置的父目录内选择）放 P3。
- 根之外的一切路径在路由层直接拒绝（realpath 校验），不存在"借用会话工作区"的路径。

### 5.2 索引模型（SQLite，schema v1）

```sql
meta(key TEXT PRIMARY KEY, value TEXT);           -- schemaVersion, rootHash, indexedAt
files(id INTEGER PRIMARY KEY, path TEXT UNIQUE, rel TEXT, size INT, mtime INT, package TEXT, module TEXT);
types(id INTEGER PRIMARY KEY, file_id INT, fqn TEXT, name TEXT, kind TEXT,  -- class/interface/enum/record/annotation
      line INT, col INT, end_line INT, container INT, extends TEXT, implements TEXT, javadoc TEXT);
members(id INTEGER PRIMARY KEY, type_id INT, kind TEXT,  -- method/ctor/field/enumconst
        name TEXT, signature TEXT, return_type TEXT, params TEXT, arity INT,
        line INT, col INT, modifiers TEXT, javadoc TEXT);
imports(id INTEGER PRIMARY KEY, file_id INT, target TEXT, is_static INT, wildcard INT);
-- 索引：types(name), types(fqn), members(name), members(type_id), members(arity), files(rel), imports(file_id)
```

- 10k 文件、45 MB 源码 → 预计 DB 120–180 MB，首次构建 20–40 s，按文件 mtime 增量 < 50 ms/文件。
- 索引目录在 `DSH_HOME`，卸载插件可整目录删除，仓库零残留。

### 5.3 Java 解析器（自研，单遍）

1. 读取字节 → UTF-8 解码；非法时回退 GBK（可配置），失败则标记 `encoding-error` 并跳过索引（仍可只读预览）。
2. 词法：处理 `//`、`/* */`、`/** */`、字符串、字符、文本块 `"""`、`\uXXXX`；产出 token 流。
3. 声明扫描：维护 `{}` 深度与"待绑定注解/Javadoc"队列，识别
   - `package` / `import`（含 `static`、`*`）
   - 顶层与嵌套 `class/interface/enum/record/@interface`
   - 方法 / 构造器 / 字段 / 枚举常量，签名与参数类型、arity、起始行
   - 每个声明的 Javadoc 首段（供悬停）
4. Lombok 映射：不生成方法，查询时把 `getX/setX/isX` 映射到字段 `x`，`builder()` 映射到 `@Builder` 类型；`@Data/@Getter` 类同样适用。

> 解析器不追求 100% Java 语法覆盖，但必须"**不误报**"：无法识别的位置降级为"未索引"，而不是给出错行号。

### 5.4 跳转解析算法（名称级，带置信度）

输入：文件 F、光标行列、光标处标识符 W、可能的接收者链（如 `orderService.create`）与实参个数。

按优先级尝试，命中即返回；不确定则返回候选：

1. **局部**：F 内作用域可见的参数/局部变量/字段声明（声明位置在光标之前，取出类型 T）→ 同文件定义；置信度 `local`。
2. **成员**：接收者链顶端能解析为类型 T（来自局部/字段/类名）时，在 T 及其 `extends/implements` 链里查成员 W，按 arity 过滤；唯一则 `member`。
3. **显式 import**：`import a.b.C` 命中类名 C；`import static a.b.C.m` 命中成员 m → `import`。
4. **同包**：F 所在 package 下同名类型 → `package`。
5. **通配 import**：通配包内同名类型 → `wildcard`。
6. **全局**：索引内同名类型/成员；按同模块 > 同包 > arity 匹配排序 → `global`。
7. 仍多义：返回候选列表（最多 20 条，含文件、行、签名、Javadoc 首行），前端弹"选择声明"面板，**绝不静默跳**。

`转到实现`：若 W 解析为接口/抽象类，查索引里 `implements/extends` 指向它的类型；多个则列表。

### 5.5 引用查找

- 取 W 与可选限定名，扫描索引内包含该词的 `.java` 文件（先用文件内容快速预筛，再逐文件 tokenizer 过滤注释/字符串内的假命中）。
- 按文件分组，返回 `{path, line, column, preview, inComment}`，上限 `referencesLimit`，超出标记 `truncated`。
- 结果面板按"文件 → 次数"折叠；点条目跳到对应行列。

### 5.6 HTTP 接口（同源，`/code-view/*`）

| 方法 | 路径 | 请求 | 响应 |
|---|---|---|---|
| GET | `/code-view/ping` | — | `{ok, version, roots, index:{state, done, total}}` |
| POST | `/code-view/tree` | `{path?, depth?}` | `{entries:[{name, path, kind:'dir'\|'file', size?}]}`（懒加载一层；根目录省略 `path`） |
| POST | `/code-view/read` | `{path, offset, limit}` | `{text, eof, version, encoding}`（根目录内，只读） |
| POST | `/code-view/define` | `{path, line, column, arity?}` | `{confidence, locations[], candidates[]}` |
| POST | `/code-view/implementations` | `{path, line, column}` | `{locations[]}` |
| POST | `/code-view/references` | `{path, line, column, limit?}` | `{symbol, groups[], truncated}` |
| POST | `/code-view/hover` | `{path, line, column}` | `{signature, kind, doc, location}` |
| POST | `/code-view/outline` | `{path}` | `{items:[{name, kind, line, children}]}` |
| POST | `/code-view/quick-open` | `{query, limit?}` | `{files:[{path, rel, name, score}]}` |
| POST | `/code-view/symbols` | `{query, limit?}` | `{symbols:[...]}` |
| GET | `/code-view/status` | — | 索引进度/耗时/错误 |
| POST | `/code-view/reindex` | `{full?}` | `{started}` |

代码页统一用 `/tree` + `/read` 访问根目录内文件（与当前会话无关）；不做会话工作区读取，也不注册右侧栏 tab 类型。若以后要联动聊天，再增加对应接口与 tab 类型，不影响本期。

### 5.7 安全

- 只读：不提供写/删/执行接口。
- 路径：所有入参先规范化，再校验 realpath 落在 `roots` 内（Windows 大小写不敏感、拒绝 `..`、拒绝指向根外的 symlink/junction）。
- 请求：POST 必须带 `x-dsh-code-view: 1` 自定义头（跨站无法预检通过），并校验 `Origin`/`Sec-Fetch-Site` 为同源；GET 接口同样校验来源。
- 资源上限：单文件 4 MB、引用 2,000 条、请求体 1 MB、并发构建 6。
- 索引库放 `DSH_HOME`，不随仓库同步。

### 5.8 编码与大文件

- UTF-8 优先，失败回退 GBK/GB18030（Java 老项目常见）；响应带回 `encoding`，前端状态栏显示。
- `target/`、`logs/`、`archives/`、`node_modules/` 默认排除；生成物不索引。
- 2 MB 以上单文件走分页读取，跳转仍可用（按行偏移读取目标页）。

---

## 6. 关键决策（ADR 摘要）

| # | 决策 | 状态 | 影响 |
|---|---|---|---|
| D1 | 名称级索引先行，精确引擎二期 | 已定（用户选择） | 1.5–2 周可用；接受重载/Lombok 的近似 |
| D2 | 自研 Java 词法+声明扫描，不引第三方解析器 | 已定 | 无新增依赖；需自测边界语法 |
| D3 | 整页 IDE 布局：左侧栏入口 + `main` 页；树/标签页自绘 | 已定（用户要求） | 与 IDEA 心智一致；页面只读 |
| D4 | 不确定即候选弹窗 | 已定 | 避免"跳错"毁掉信任 |
| D5 | 索引在 `DSH_HOME`，不写仓库 | 已定 | 仓库零污染；卸载可清 |
| D6 | 客户端经同源 HTTP 访问 Host | 已定 | 与现有插件一致；需做 CSRF 防护 |
| D7 | 根目录由插件配置决定，不读会话工作区 | 已定（用户拍板） | 换项目改配置；路由按根白名单校验 |
| D8 | 聊天文件链接本期不联动 | 已定（用户拍板） | 少一处集成，后续可加 |

---

## 7. 实施计划

> 按 1 名熟手、可全职投入估算；工期为净编码 + 自测，不含评审等待。

### 7.1 阶段与工期

| 阶段 | 内容 | 工期 | 交付 |
|---|---|---|---|
| **P0 骨架** | bundle 包结构、左侧栏入口 + `main` 页面注册、双栏骨架（树 + 标签页占位）、Host 路由 ping/tree/read、构建与监听工具（热更新）、`node:sqlite` 可用性、安装到 desktop profile 并打开页面 | 3 天 | 可安装、能打开页面、树能列目录、改代码热更新 |
| **P1 索引与查询** | 词法器/声明解析、SQLite 构建与增量、define/implementations/outline/hover/quick-open/read/tree 接口 | 4 天 | 10k 文件索引 + 查询可用 |
| **P2 查看器与交互** | tokenizer 高亮、虚拟化、行号、面包屑、标签页管理、候选弹窗、跳转历史、Ctrl+P、文件内查找 | 5 天 | 主流程闭环，可日常用 |
| **P3 打磨验收** | 引用面板、实现跳转、树过滤/定位/排除开关、状态/进度、编码回退、标签持久化、i18n、图标与详情页、10k 文件性能实测、UX 走查、单测 | 3 天 | 可交付 v0.1 |
| **P4（可选）精确引擎** | javac Tree API 服务、classpath 发现、精确重载/类型悬停、调用层次 | 2–3 周 | v0.2 |

合计：**P0–P3 约 15 个工作日（3 周自然日）**，其中"第一版可用"在 P2 结束（约第 12 天）。

### 7.2 P0 验证清单（决定方案是否成立）

1. 左侧栏 `sidebar.panellist` 入口 + `main` 页注册成功，`ctx.layout.selectPanel('code-view')` 能切到页面；切回会话不丢状态。
2. 页面内双栏骨架可用：左树通过 `/tree` 列出 `<项目根目录>` 根与子目录；右侧标签页能打开一个 `.java` 并渲染纯文本。
3. `/read` 只按配置的根工作：根外路径（含 `..`、symlink）被拒绝；不依赖任何会话/工作区。
4. `webServer.register` 在 Desktop profile 的 127.0.0.1 上可访问；自定义头/Origin 校验生效。
5. Host 进程内 `require('node:sqlite')` 可用（Node 24），WAL 打开 10k 文件的库无异常。
6. 客户端 `require('react')` 来自浏览器模块表；插件 client bundle 能被加载（参考 `@example/dsh-manager` 的单文件打包方式）。
7. `plugin_manager install_bundle` 安装后，重启 DSH 仍生效；卸载后无残留。
8. 热更新：`node tooling/watch.mjs` 运行中改 `client/*.js`，页面插件在 ~2 s 内原位更新（不刷新）；改 `host/app.js` 后 `/code-view/ping` 的版本号与行为随之变化（不重启 DSH）。

任一项不通过，回到方案层改（预计影响 ≤ 3 天）。

### 7.3 里程碑

| 里程碑 | 判据 |
|---|---|
| M1 空壳可装 | 第 3 天：左侧栏出现「代码」，页面能列树、打开文件 |

> **P0 状态（2026-12-02）**：已完成并安装到 desktop profile。已验证：左侧栏入口、整页布局、目录懒加载、打开 Java 文件、路由鉴权（403）、Host 热重载（generation 2）、`node:sqlite` 可用、`tooling/build.mjs` + 冒烟测试。
>
> **P1/P2 状态（2026-12-02）**：Java 索引（约 1 万 文件 / 12,268 类型 / 111,017 成员，库 33 MB；全量 ~85 s，增量 ~1 s）与 define / implementations / references / outline / hover / quick-open 接口已上线；客户端完成高亮、Ctrl+Click / F12、Shift+F12 引用面板、Ctrl+Alt+B 实现、Alt+←/→ 历史、Ctrl+P 快速打开、面包屑、大纲。Host 侧全模块热重载（resolve hook）已验证。
>
> **v0.5 状态（2026-12-03）**：入口改为会话顶部「代码」标签（`conversation.view`，排在「轨迹」之后），不再占用左侧栏；**默认无项目根**，首次打开用页内文件夹选择器选目录，选择持久化到 `$DSH_HOME/code-view/roots.json`，重启后自动恢复；修复代码区空格丢失（空白 token 原样渲染）；界面重做（深/浅主题自动识别、图标、标签页、面包屑、悬停提示、快速打开键盘操作、标签与会话恢复）。
>
> **v0.6 状态（2026-12-03）**：P4 精确引擎落地 —— `engine/CodeEngine.java`（JDK 21 javac Tree API）按 Maven 模块分析，提供定义/引用/实现/调用层次/悬停；`engine` 参数可切换（状态栏「名称/精确」），失败自动回退名称级；自动 classpath + 同级源码 `-sourcepath`。索引性能：worker_threads 并行解析 + 多行批量插入 + `synchronous=OFF`，7,943 文件全量重建 **3.4 s**（此前 ~67 s）。调用层次 UI（Ctrl+Alt+H）已接入。
| M2 索引可用 | 第 7 天：Ctrl+Click 能跳到同文件/跨文件定义 |
| M3 可日常阅读 | 第 12 天：多标签、Ctrl+P、引用、大纲、回退齐备 |
| M4 v0.1 交付 | 第 15 天：验收全过 + 文档/图标/详情页 |

---

## 8. 验收标准

**功能**

- 左侧栏出现「代码」入口；打开后是整页：左侧项目树、右侧标签页，1440×900 下不发生横向溢出。
- 树：根与子目录懒加载 ≤ 150 ms；10k 文件展开流畅；当前文件自动定位；过滤框可用。
- 标签页：同一文件去重、切换保持滚动位置、Ctrl+W 关闭、活动标签正确；重开页面保留打开列表（P3）。
- 打开任意 `.java`（含 10k 行大文件），首屏 ≤ 300 ms；滚动 60 fps。
- 在 50 个手工样本上，Ctrl+Click / F12 命中正确目标 ≥ 90%：同文件局部/字段、显式 import、static import、同包、通配 import、父类方法、接口实现、Lombok getter/setter 映射。
- 多义场景 100% 弹候选，不出现静默误跳。
- 引用查找对 module-c 中一个常用方法返回完整分组结果（≤ 2,000 条，标注截断），排除注释/字符串内假命中。
- 索引构建：10k 文件 ≤ 45 s；单文件改动增量 ≤ 300 ms 可见。
- 热更新：改客户端代码保存后 ≤ 2 s 页面生效、无需刷新；改 Host 代码后接口版本变化、无需重启 DSH；两者均不丢失会话。
- （P3）聊天里 `xxx.java#L42` 可在代码页打开并落在确切行列。

**质量**

- 只读：全仓库无文件被修改（可用 `git status` 验证）。
- 安全：非根目录路径、`..`、根外 symlink 全部拒绝；跨站 POST 被拒。
- 桌面端（DSH Desktop）与浏览器访问 `127.0.0.1:<port>` 均可用。
- 中英文文案齐备；深浅色主题正常；卸载后无孤儿进程/文件。

---

## 9. 风险与对策

| # | 风险 | 概率/影响 | 对策 |
|---|---|---|---|
| R1 | 名称级解析在重载/接口分派/Lombok 上不准 | 高 / 中 | 候选弹窗 + arity/接收者类型启发式；P4 javac 精确引擎兜底 |
| R2 | 10k 文件索引耗时/内存超预期 | 中 / 高 | 流式解析、并发 6、只存声明不存全部 token；先只索引 `src/main/java`；进度可见 |
| R3 | 索引与磁盘不同步（Agent 正在改代码） | 高 / 中 | 每次查询校验目标文件 mtime 并局部重解析；P2 接入 fs 变更事件；提供"重建索引" |
| R4 | Host 路由被本机恶意页面利用 | 中 / 高 | 自定义头 + Origin 校验、根目录白名单、realpath 校验、只读、限流 |
| R5 | DSH 版本升级导致扩展点变化 | 中 / 中 | 只用文档化 seat；README 记录已验证 DSH 版本；升级后跑 P0 清单 |
| R6 | 期望管理：被当成"完整 IDE" | 高 / 中 | 明示非目标；保留 IDEA 用于编辑/调试；P4 逐项补齐 |
| R7 | 源文件非 UTF-8 或语法怪异 | 中 / 低 | 编码回退 + 解析失败降级为纯文本，不影响查看 |
| R8 | `node:sqlite` 在目标 DSH 版本不可用 | 低 / 高 | P0 首日验证；不可用则退化为 JSON/自定义倒排索引（工期 +2 天） |

---

## 10. 待确认

1. **"转到实现"是否进第一版**：额外约 0.5 天，强烈建议进（Spring 项目使用频率极高）。
2. **树的范围**：项目树显示全部文件（xml/yml/md 也能以纯文本打开），还是只显示 `.java`？建议全部（更接近 IDEA）。
3. **根目录切换**：v0.1 只认配置里的单个根（换项目改配置/设置页），还是首版就要页内"打开目录"选择器？建议 v0.1 先配置单根，P3 再加切换与多根。

---

## 附录 A：IDEA 先止血（今天就能做）

1. Settings → Build Tools/Compiler 与 Project Structure 中把 `target/`、`archives/`、`logs/`、`tools/generated/`、`node_modules/`、`.dsh-*` 标记为 **Excluded**；如果 IDEA 打开的是 `<项目>` 根，把 `.codegraph/`（5.4 GB）也排除。
2. `Help → Change Memory Settings`：`-Xmx` 提到 4096–6144 MB（机器内存允许时），并开启 `-XX:+UseG1GC`。
3. 关闭不用的插件（Spring 全家桶按需、数据库工具、前端框架支持等），阅读时开 **Power Save Mode**。
4. 只打开需要看的模块（`module-b` 或 `module-a`），不要同时打开两个变体 + Flutter/TS 工程。
5. 确认 `.idea` 里没有把 `target` 当源码根（`Project Structure → Modules` 检查）。

## 附录 B：插件目录结构与安装

```
dsh-code-view/
  package.json          # name, exports, dsh.bundle.patch, dsh.client
  cordis.patch.yml      # insert: id code-view / config: roots, exclude...
  index.js              # Host 半：apply(ctx) 注册路由、启动索引服务
  host/
    config.js  routes.js  security.js
    index/  lexer.js  java-parser.js  db.js  builder.js
    query/  define.js  references.js  outline.js  quick-open.js  hover.js
    fs/read.js
  client.js             # 浏览器半（单文件，React.createElement 写法）
  client/               # 组件源码（由 tooling/bundle-client.mjs 内联到 client.js）
  locale/zh.json  locale/en.json
  docs/DETAIL.md  icon.svg  docs/preview.svg
  test/  fixtures/  *.test.js
```

安装方式（二选一）：

- 让我用 `plugin_manager install_bundle` 安装（需要一次审批）；
- 或 GUI：**Plugins → Add plugin**，选择本地目录 `dsh-code-view`。

安装后：左侧导航出现「代码」入口 → 打开整页（左树 + 右标签页，根 = 配置的 `<项目根目录>`）→ 点 `.java` 即可阅读与 Ctrl+Click 跳转；聊天与工作区都不受影响。

> 页面挂载要点（P0 验证）：`sidebar.panellist` 入口与 `main` 页面共用同一个 id；页面组件注册到 root 作用域的 keyed `main` 槽位；`ctx.layout.selectPanel(id)` 切换。可参考已装插件 `@example/dsh-manager` 的单文件打包与 React 写法，以及 DSH 自带 Plugins 页的实现（`dsh-client-ui-plugin-manager`）。

## 附录 C：第二阶段——javac 精确引擎（v0.2）

- 用 JDK 21 的 `com.sun.source` Tree API 写一个常驻小进程：`JavacTask.parse + analyze`，`Trees.getElement(path)` 返回 `Element`（类型/方法/字段/重载精确），`DocTrees` 取 Javadoc。
- classpath：`mvn -o dependency:build-classpath`（离线依赖本机 `.m2`）+ 各模块 `target/classes`；失败则按模块降级。
- 性能：8k 文件全量 attribution 约 1–2 GB 内存、60–120 s；按模块懒加载并缓存。
- 收益：重载/泛型/继承/Lombok 边界、精确"查找引用"（Element → 引用集合）、调用层次、类型悬停。
- 与 v0.1 共存：同一份 define/references 接口，指定 `engine: 'javac' | 'index'`，失败自动回退。
