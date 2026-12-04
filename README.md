# dsh-code-view

DSH 的只读 Java 代码查看器：会话顶部「代码」标签页（在「轨迹」之后），左侧项目树、右侧文件标签页，支持名称级索引与 javac 精确引擎两种跳转。

## 能力

- **入口**：`conversation.view` 标签页（id `code-view`，`order: 20`），显示在每个会话的「对话 / 轨迹 / 代码」里。
- **项目根**：默认没有目录；页内文件夹选择器选完后写入 `$DSH_HOME/code-view/roots.json`，**重启自动恢复最近一次目录**；顶部根名 chip 可随时更换。
- **项目树**：懒加载、目录/文件图标、排除 `target/logs/archives/node_modules/.git/.idea`、折叠全部。
- **文件标签页**：多标签、去重、`×`/中键/`Ctrl+W` 关闭、按根记忆打开列表与活动文件。
- **文档大纲**：YAML/JSON 的 key、SQL 的表/视图/索引，按层级显示在右侧大纲
- **非代码文件交给右侧预览**：Markdown、Office(doc/docx/ppt/pptx)、PDF、Excel/CSV、图片在点击时不再由本插件渲染，直接调用 DSH 右侧预览（`ctx.sidebarRight.openResource`），本插件不再实现这些渲染器
- **文件格式**：Java、XML/HTML（标签/属性）、SQL、JSON、YAML、properties/ini/conf、Markdown、Shell/cmd、Dockerfile、.gitignore/.editorconfig、纯文本都有对应高亮；二进制文件显示大小占位，不渲染乱码
- **Lombok**：`getXxx()` / `setXxx()` / `isXxx()` 自动落到字段（含父类字段、通配符 import 的类型）；click 到字段声明
- **Java 高亮**：关键字/类型/字符串/注释/注解/数字；空格与缩进原样保留；跟随宿主深浅主题。
- **外部类**：点击继承自依赖库的方法（如 MyBatis-Plus `BaseMapper.updateById`）会在只读标签页打开该类的源码（优先 `-sources.jar`，没有源码时用 `javap` 输出签名）
- **MyBatis**：Mapper 接口方法 ↔ XML statement（namespace + id），Ctrl+Click 双向跳；XML 标签/属性值高亮，属性值可点
- **右键菜单**：在文件标签、代码区、左侧项目树上右键，可复制文件名 / 相对路径 / 绝对路径 / 文件内容；已打开的文件还能关闭标签、关闭其他标签
- **编辑保存**：文本文件标题栏「编辑」进入编辑模式（带行号），Ctrl+S 保存；保存前校验 mtime，磁盘已被改动会拒绝（409）而不是覆盖；超过 8000 行的文件只读
- **Git 变更**：侧栏「变更」页列出工作区改动（M/A/D/U、±行数），点击跳到该文件首个改动行；只执行只读 git 查询
- **文件内查找**：Ctrl+F，整文件高亮匹配、计数、Enter / Shift+Enter 上下一个、Aa 区分大小写、Esc 关闭
- **全项目搜索**：Ctrl+Shift+F（或顶部 ⌕ 按钮），扫描索引内的 Java 与 Mapper XML，按文件分组显示行号与预览，点击跳到对应行
- **导航**：
  - Ctrl+Click / F12 定义
  - Shift+F12 引用（侧栏分组）
  - Ctrl+Alt+B 实现/父类型（双向）：接口/类 → 实现/子类；实现类 → 接口/父类；实现方法 → 接口方法
  - 实现方法上 Ctrl+Click/F12 会跳到它覆盖的接口/父类方法（多义时弹候选）
  - Ctrl+Alt+H 调用层次（调用者 / 被调用）
  - Alt+←/→ 历史
  - Ctrl+P 快速打开（↑/↓/Enter）
  - 面包屑、大纲、悬停签名 + Javadoc 摘要
- **两种引擎**（状态栏「名称 / 精确」按钮切换，记忆在 localStorage）：
  - **名称级**：SQLite 索引，快；重载/泛型是近似。
  - **精确**：JDK 21 `javac` Tree API（`engine/CodeEngine.java`，按需编译到 `$DSH_HOME/code-view/index/engine-classes`）；按 Maven 模块启动一个 JVM，自动生成 classpath（`mvn -o dependency:build-classpath`）并用同级模块源码做 `-sourcepath`。首次查询需要分析模块（秒级），失败自动回退名称级。
- **性能**：全量重建 7,943 个 Java 文件约 **3.4 秒**（worker_threads 并行解析 + 多行批量插入 + `synchronous=OFF`）；增量启动约 1 秒。
- **性能优化**：快速打开改为服务端检索，不再下载 2.8 MB 文件清单（首次约 0.2 秒，此前 ~2.2 秒）；引用查找并行读取文件（约 1.7 秒 → 0.5 秒）；代码行组件 memo 化，悬停/移动光标只重绘受影响行；Git 变更的逐文件 diff 并行执行；状态轮询降频到 8 秒/4 秒。
- **热更新**：`tooling/watch.mjs` 重建 `client.js`；Host 侧模块 resolve hook 让 `host/` 下任意文件改动自动重载。

## 快捷键

| 动作 | 快捷键 |
|---|---|
| 转到定义 | Ctrl+Click / F12 |
| 查找引用 | Shift+F12 |
| 转到实现 | Ctrl+Alt+B |
| 调用层次 | Ctrl+Alt+H |
| 后退 / 前进 | Alt+← / Alt+→ |
| 快速打开 | Ctrl+P |
| 文件内查找 | Ctrl+F |
| 全项目搜索 | Ctrl+Shift+F |
| 保存编辑 | Ctrl+S |
| 关闭标签 | Ctrl+W |
| 关闭弹窗 | Esc |

## 配置（`cordis.patch.yml`）

```yaml
- id: code-view
  name: dsh-code-view
  config:
    exclude: [target, logs, archives, node_modules, .git, .idea]
    maxFileBytes: 8388608
```

需要固定 JDK/Maven 时：`JAVA_HOME`、`DSH_CODE_VIEW_JAVA_HOME`、`DSH_CODE_VIEW_MVN`。
`DSH_CODE_VIEW_WORKERS=0` 可关闭 worker 并行解析。

## 开发

```powershell
node tooling/build.mjs     # 生成 client.js + build.json
node tooling/watch.mjs     # 监听 client/，保存即构建（DSH 热替换）
```

## 接口（只读，均需 `x-dsh-code-view: 1` 头）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/code-view/ping` | 版本、根目录、索引进度 |
| GET | `/code-view/version` | 客户端构建号（热更新兜底） |
| GET | `/code-view/status` | 索引状态与统计 |
| GET | `/code-view/engine` | 精确引擎状态（JDK、最近错误、已分析模块） |
| POST | `/code-view/roots` | 设置项目根（并持久化） |
| POST | `/code-view/browse` | 文件夹选择器 |
| POST | `/code-view/tree` | 列目录 |
| POST | `/code-view/read` | 读文件 |
| POST | `/code-view/files` | 全部文件（快速打开） |
| POST | `/code-view/define` | 定义（`engine` 可选 `index`/`javac`） |
| POST | `/code-view/implementations` | 实现/重写 |
| POST | `/code-view/references` | 引用 |
| POST | `/code-view/outline` | 文件大纲 |
| POST | `/code-view/hover` | 签名 + Javadoc |
| POST | `/code-view/callers` | 调用者（javac） |
| POST | `/code-view/callees` | 被调用（javac） |
| POST | `/code-view/quick-open` | 文件名搜索 |
| POST | `/code-view/symbols` | 全局符号搜索 |
| POST | `/code-view/reindex` | 重建（`{ full: true }` 全量） |

## 已知限制

- 精确引擎只解析到“当前声明本身”时会自动回退名称级索引，保证实现↔接口双向可达。
- 精确引擎按 Maven 模块分析；跨模块符号依赖 classpath + 同级源码 `-sourcepath`，缺失的第三方依赖会降级为未解析。
- 名称级解析在重载、泛型、接口分派、Lombok 上仍是近似；多义弹候选。
- 镜像模块（同一仓库的多份模块副本）存在同名声明；优先取路径最近的副本。
- 引用结果包含 import 与声明本身；注释内命中会标记（名称级）。

## 安装

**Plugins → Add plugin** 选择本目录，或 `plugin_manager install_bundle`。
