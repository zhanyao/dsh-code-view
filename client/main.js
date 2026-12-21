/**
 * dsh-code-view — browser half.
 *
 * IDEA-style page: project tree, file tabs, Java highlighting, Ctrl+Click
 * definition jumps, references, outline, quick open, breadcrumbs.
 *
 * `tooling/build.mjs` wraps this file in the loader envelope and stamps the
 * build id into `__BUILD_ID__`; `tooling/watch.mjs` rebuilds on save.
 */

const React = require('react')
const h = React.createElement

const PANEL_ID = 'code-view'
const NS = 'codeView'
const BUILD = '__BUILD_ID__'
const API = '/code-view'

const DELEGATED_EXTENSIONS = new Set(['md', 'markdown', 'doc', 'docx', 'ppt', 'pptx', 'pdf', 'xlsx', 'xls', 'csv', 'tsv', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'svg'])


const KEYWORDS = new Set([
  'abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const',
  'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'final', 'finally', 'float',
  'for', 'goto', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'long', 'native',
  'new', 'package', 'private', 'protected', 'public', 'return', 'short', 'static', 'strictfp',
  'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient', 'try', 'void',
  'volatile', 'while', 'true', 'false', 'null', 'record', 'sealed', 'permits', 'yield', 'var',
  'non-sealed',
])

const DICT = {
  zh: {
    panel: '代码', title: '代码', project: '项目',
    emptyTitle: '打开一个文件',
    emptyHint: '从左侧项目树选择，或使用快速打开',
    emptyKeys: [['Ctrl+P', '快速打开'], ['Ctrl+Click', '跳转定义'], ['Shift+F12', '查找引用'], ['Ctrl+Shift+F', '全项目搜索']],
    loading: '加载中…', close: '关闭', refresh: '刷新', collapse: '折叠全部', lines: '行',
    settingsTitle: '代码查看', save: '保存', savedToast: '设置已保存',
    excludeLabel: '排除目录（逗号分隔）', refreshLabel: '后台增量刷新（分钟，0 = 关闭）',
    exportLabel: '构建后导出索引文档', instrLabel: '向系统提示注入工具路由说明', nudgeLabel: 'grep/read 时提示使用 code_* 工具',
    enforceLabel: '强制 code_*（拦截原生 read/grep/shell 读与 edit/write）',
    settingsHint: '排除目录、后台刷新和强制 code_* 立即生效；导出在下次构建时生效；Agent 提示开关在下次插件加载时生效',
    settingsSubtitle: '配置索引范围、刷新策略与 Agent 工具行为',
    settingsStatus: '索引状态', settingsFiles: '文件', settingsTypes: '类型', settingsMembers: '成员', settingsCalls: '调用边',
    settingsScope: '索引范围', settingsScopeHint: '逗号分隔的目录名；留空时仍会排除插件自己的 .dsh-code-view 目录。',
    settingsMaintenance: '索引维护', settingsRefreshHint: '0 表示关闭定时刷新；修改后立即重新计时。',
    settingsAgent: 'Agent 行为', settingsAgentHint: '控制系统提示、工具提示和原生工具拦截。',
    settingsRefreshIndex: '刷新索引', settingsCompactIndex: '压缩索引', settingsRefreshStarted: '索引刷新已开始',
    settingsCompacted: '索引已压缩', settingsStatusError: '索引异常',
    settingsChecking: '检测中…', settingsNoProject: '未选择项目',
    settingsNoProjectHint: '打开「代码」页并选择项目目录后，这里会显示索引状态。',
    searchPlaceholder: '按文件名搜索…', noResult: '没有匹配的文件', quickOpen: '快速打开',
    outline: '大纲', references: '引用', candidates: '选择声明', noDefinition: '这里没有可跳转的定义', peekOpen: '打开文件', noTestPair: '没有找到对应的测试/源码文件',
    noReferences: '没有找到引用', indexBuilding: '索引中', indexReady: '索引就绪',
    indexIdle: '索引未开始', indexFull: '全量', indexPhaseXml: 'XML', indexPhaseConfig: '配置', indexPendingFull: '待全量重建',
    failed: '加载失败', symbols: '个符号', files: '个文件',
    openedPreview: '已在右侧预览打开',
    findPlaceholder: '在当前文件中查找', findPrev: '上一个', findNext: '下一个', findWholeWord: '整词', findRegex: '正则', findInvalid: '正则无效',
    caseSensitive: '区分大小写', searching: '搜索中…', searchHint: '输入至少 2 个字符',
    noCursor: '先把光标放在标识符上（或 Ctrl+Click 一次）',
    noRoot: '还没有选择项目目录', openFolder: '打开项目目录', pickerTitle: '选择项目目录',
    hostDown: '插件宿主未就绪：到「插件管理」里禁用再启用 dsh-code-view，或刷新页面后重试',
    choose: '打开此目录', cancel: '取消', up: '上一级',
  },
  en: {
    panel: 'Code', title: 'Code', project: 'Project',
    emptyTitle: 'Open a file',
    emptyHint: 'Pick one from the project tree, or use quick open',
    emptyKeys: [['Ctrl+P', 'Quick open'], ['Ctrl+Click', 'Go to definition'], ['Shift+F12', 'Find references']],
    loading: 'Loading…', close: 'Close', refresh: 'Refresh', collapse: 'Collapse all', lines: 'lines',
    settingsTitle: 'Code View', save: 'Save', savedToast: 'Settings saved',
    excludeLabel: 'Excluded folders (comma separated)', refreshLabel: 'Background refresh (minutes, 0 = off)',
    exportLabel: 'Export index documents after a build', instrLabel: 'Inject tool routing into the system prompt', nudgeLabel: 'Nudge grep/read toward code_* tools',
    enforceLabel: 'Enforce code_* (block native read/grep/shell reads and edit/write)',
    settingsHint: 'Exclusion, refresh and enforcement apply now; export applies on the next build; agent hints apply on the next plugin load',
    settingsSubtitle: 'Configure index scope, refresh policy and agent tooling behaviour',
    settingsStatus: 'Index status', settingsFiles: 'Files', settingsTypes: 'Types', settingsMembers: 'Members', settingsCalls: 'Call edges',
    settingsScope: 'Index scope', settingsScopeHint: 'Comma-separated folder names; the plugin always excludes its own .dsh-code-view directory.',
    settingsMaintenance: 'Index maintenance', settingsRefreshHint: '0 disables periodic refresh; changes restart the timer immediately.',
    settingsAgent: 'Agent behaviour', settingsAgentHint: 'Control prompt routing, tool nudges and native-tool enforcement.',
    settingsRefreshIndex: 'Refresh index', settingsCompactIndex: 'Compact index', settingsRefreshStarted: 'Index refresh started',
    settingsCompacted: 'Index compacted', settingsStatusError: 'Index error',
    settingsChecking: 'Checking…', settingsNoProject: 'No project selected',
    settingsNoProjectHint: 'Open the Code page and choose a project directory to see its index status here.',
    searchPlaceholder: 'Search by file name…', noResult: 'No matching files', quickOpen: 'Quick open',
    outline: 'Outline', references: 'References', candidates: 'Choose declaration', noDefinition: 'No definition here', peekOpen: 'Open file', noTestPair: 'No matching test/source file',
    noReferences: 'No references found', indexBuilding: 'Indexing', indexReady: 'Index ready',
    indexIdle: 'Index idle', indexFull: 'full', indexPhaseXml: 'XML', indexPhaseConfig: 'config', indexPendingFull: 'full rebuild pending',
    failed: 'Failed to load', symbols: 'symbols', files: 'files',
    openedPreview: 'Opened in the right preview',
    findPlaceholder: 'Find in file', findPrev: 'Previous', findNext: 'Next', findWholeWord: 'Whole word', findRegex: 'Regex', findInvalid: 'Invalid regex',
    caseSensitive: 'Match case', searching: 'Searching…', searchHint: 'Type at least 2 characters',
    noCursor: 'Put the cursor on an identifier first',
    noRoot: 'No project folder selected', openFolder: 'Open project folder', pickerTitle: 'Choose project folder',
    hostDown: 'Plugin host is not ready: disable and re-enable dsh-code-view in the plugin manager, then retry',
    choose: 'Open this folder', cancel: 'Cancel', up: 'Up',
  },
}

function detectLanguage() {
  const language = (typeof navigator !== 'undefined' && navigator.language) || 'zh'
  return language.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

function localT() {
  const dict = DICT[detectLanguage()] || DICT.en
  return key => (dict[key] !== undefined ? dict[key] : key)
}

async function api(path, body, attempt = 0) {
  const init = body === undefined
    ? { method: 'GET', headers: { 'x-dsh-code-view': '1' } }
    : { method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-code-view': '1' }, body: JSON.stringify(body) }
  const response = await fetch(API + path, init)
  let payload = null
  try {
    payload = await response.json()
  } catch {
    // A non-JSON body is reported by status below.
  }
  if (!response.ok || (payload && payload.ok === false)) {
    const code = payload && payload.error ? payload.error.code : ''
    // The host opens the index in the background; a click during that window
    // retries instead of surfacing "the index is starting" as an error.
    if (code === 'index-starting' && attempt < 2) {
      await new Promise(resolve => setTimeout(resolve, 600))
      return api(path, body, attempt + 1)
    }
    // 404/405 with no JSON body means the host routes are not registered at all
    // (a failed hot reload), not that this particular call was wrong.
    const routesDown = !payload && (response.status === 404 || response.status === 405)
    const dict = DICT[detectLanguage()] || DICT.en
    const hint = routesDown && dict.hostDown ? ' · ' + dict.hostDown : ''
    const message = payload && payload.error && payload.error.message
      ? payload.error.message
      : 'HTTP ' + response.status + hint
    throw new Error(message)
  }
  return payload
}

function basename(path) {
  const parts = String(path).split(/[\\/]/)
  return parts[parts.length - 1]
}

function extname(path) {
  const name = basename(path)
  const index = name.lastIndexOf('.')
  return index < 0 ? '' : name.slice(index + 1).toLowerCase()
}

/* ── Java highlighter ───────────────────────────────────────────────────── */

function scanLine(text, mode) {
  const tokens = []
  let i = 0

  if (mode === 'block' || mode === 'doc') {
    const end = text.indexOf('*/')
    if (end < 0) {
      tokens.push({ v: text, cls: mode === 'doc' ? 'doc' : 'cmt', col: 1 })
      return { tokens, mode }
    }
    tokens.push({ v: text.slice(0, end + 2), cls: mode === 'doc' ? 'doc' : 'cmt', col: 1 })
    i = end + 2
    mode = 'code'
  }

  while (i < text.length) {
    const c = text[i]
    if (c === ' ' || c === '\t') {
      let j = i
      while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j += 1
      tokens.push({ v: text.slice(i, j), cls: 'ws', col: i + 1 })
      i = j
      continue
    }
    if (c === '/' && text[i + 1] === '/') {
      tokens.push({ v: text.slice(i), cls: 'cmt', col: i + 1 })
      break
    }
    if (c === '/' && text[i + 1] === '*') {
      const doc = text[i + 2] === '*'
      const end = text.indexOf('*/', i + 2)
      if (end < 0) {
        tokens.push({ v: text.slice(i), cls: doc ? 'doc' : 'cmt', col: i + 1 })
        return { tokens, mode: doc ? 'doc' : 'block' }
      }
      tokens.push({ v: text.slice(i, end + 2), cls: doc ? 'doc' : 'cmt', col: i + 1 })
      i = end + 2
      continue
    }
    if (c === '"') {
      if (text.startsWith('"""', i)) {
        const end = text.indexOf('"""', i + 3)
        const stop = end < 0 ? text.length : end + 3
        tokens.push({ v: text.slice(i, stop), cls: 'str', col: i + 1 })
        i = stop
        continue
      }
      let j = i + 1
      while (j < text.length && text[j] !== '"') { if (text[j] === '\\') j += 1; j += 1 }
      tokens.push({ v: text.slice(i, Math.min(j + 1, text.length)), cls: 'str', col: i + 1 })
      i = j + 1
      continue
    }
    if (c === "'") {
      let j = i + 1
      while (j < text.length && text[j] !== "'") { if (text[j] === '\\') j += 1; j += 1 }
      tokens.push({ v: text.slice(i, Math.min(j + 1, text.length)), cls: 'chr', col: i + 1 })
      i = j + 1
      continue
    }
    if (c === '@' && /[A-Za-z_]/.test(text[i + 1] || '')) {
      let j = i + 1
      while (j < text.length && /[A-Za-z0-9_$.]/.test(text[j])) j += 1
      tokens.push({ v: text.slice(i, j), cls: 'ann', col: i + 1 })
      i = j
      continue
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i
      while (j < text.length && /[A-Za-z0-9_$]/.test(text[j])) j += 1
      const word = text.slice(i, j)
      const cls = KEYWORDS.has(word) ? 'kw' : (/^[A-Z]/.test(word) ? 'typ' : 'id')
      tokens.push({ v: word, cls, col: i + 1 })
      i = j
      continue
    }
    if (/[0-9]/.test(c)) {
      let j = i
      while (j < text.length && /[0-9A-Fa-fxX._lLfFdD]/.test(text[j])) j += 1
      tokens.push({ v: text.slice(i, j), cls: 'num', col: i + 1 })
      i = j
      continue
    }
    tokens.push({ v: c, cls: 'op', col: i + 1 })
    i += 1
  }

  return { tokens, mode }
}

function tokenize(text) {
  const lines = []
  let mode = 'code'
  for (const raw of text.split(/\r?\n/)) {
    const scanned = scanLine(raw, mode)
    lines.push(scanned.tokens)
    mode = scanned.mode
  }
  return lines
}


function tokenizeXml(text) {
  const lines = []
  let comment = false
  for (const raw of text.split(/\r?\n/)) {
    const tokens = []
    let i = 0
    while (i < raw.length) {
      if (comment) {
        const end = raw.indexOf('-->', i)
        if (end < 0) { tokens.push({ v: raw.slice(i), cls: 'cmt', col: i + 1 }); i = raw.length; break }
        tokens.push({ v: raw.slice(i, end + 3), cls: 'cmt', col: i + 1 })
        i = end + 3; comment = false; continue
      }
      if (raw.startsWith('<!--', i)) { comment = true; tokens.push({ v: '<!--', cls: 'cmt', col: i + 1 }); i += 4; continue }
      const c = raw[i]
      if (c === '<') {
        let j = i + 1
        if (raw[j] === '/') j += 1
        let k = j
        while (k < raw.length && /[A-Za-z0-9_:.-]/.test(raw[k])) k += 1
        tokens.push({ v: raw.slice(i, j), cls: 'punct', col: i + 1 })
        if (k > j) tokens.push({ v: raw.slice(j, k), cls: 'tag', col: j + 1, interactive: true })
        i = k
        continue
      }
      if (c === '>' || c === '/' || c === '=') { tokens.push({ v: c, cls: 'punct', col: i + 1 }); i += 1; continue }
      let j = i
      while (j < raw.length && raw[j] !== '<' && raw[j] !== '>' && raw[j] !== '"' && raw[j] !== "'" && raw[j] !== '=') j += 1
      if (j > i) {
        const chunk = raw.slice(i, j)
        const isAttribute = /^[A-Za-z_:][A-Za-z0-9_:.-]*$/.test(chunk.trim())
        tokens.push({ v: chunk, cls: isAttribute ? 'attr' : 'text', col: i + 1 })
        i = j
        continue
      }
      if (c === '"' || c === "'") {
        let k = i + 1
        while (k < raw.length && raw[k] !== c) k += 1
        tokens.push({ v: raw.slice(i, Math.min(k + 1, raw.length)), cls: 'str', col: i + 1, interactive: true })
        i = Math.min(k + 1, raw.length)
        continue
      }
      i += 1
    }
    lines.push(tokens)
  }
  return lines
}


const SQL_WORDS = new Set((
  'select from where and or not null is in like between case when then else end insert into values update set delete ' +
  'join left right inner outer full on as group by order having limit offset union all create table drop alter index ' +
  'primary key foreign references default constraint unique count sum avg min max distinct exists asc desc if begin commit rollback'
).split(/\s+/))

const SHELL_WORDS = new Set((
  'if then else elif fi for while do done case esac function return exit export local echo cd read set unset source eval exec test shift break continue'
).split(/\s+/))

const JS_WORDS = new Set((
  'async await break case catch class const continue debugger default delete do else export extends false finally for ' +
  'from function if import in instanceof let new null of return super switch this throw true try typeof undefined var void ' +
  'while with yield interface type enum namespace implements private protected public readonly declare abstract as satisfies'
).split(/\s+/))

const PY_WORDS = new Set((
  'and as assert async await break class continue def del elif else except finally for from global if import in is lambda ' +
  'nonlocal not or pass raise return try while with yield match case'
).split(/\s+/))
const CS_WORDS = new Set((
  'abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum ' +
  'event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace ' +
  'new null object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc ' +
  'static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using virtual void volatile while ' +
  'async await record var'
).split(/\s+/))
const C_WORDS = new Set((
  'auto break case char const continue default do double else enum extern float for goto if inline int long register return short ' +
  'signed sizeof static struct switch typedef union unsigned void volatile while class public private protected template typename ' +
  'namespace using new delete override virtual constexpr nullptr true false'
).split(/\s+/))
const GO_WORDS = new Set((
  'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return ' +
  'select struct switch type var true false nil'
).split(/\s+/))
const RUST_WORDS = new Set((
  'as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref ' +
  'return self Self static struct super trait true type unsafe use where while'
).split(/\s+/))
const PHP_WORDS = new Set((
  'abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare ' +
  'endfor endforeach endif endswitch endwhile eval exit extends final finally fn for foreach function global goto if implements ' +
  'include instanceof interface isset list match namespace new null or print private protected public readonly require return static ' +
  'switch throw trait try unset use var while yield'
).split(/\s+/))
const RUBY_WORDS = new Set((
  'alias and begin break case class def defined do else elsif end ensure false for if in module next nil not or redo rescue retry ' +
  'return self super then true undef unless until when while yield'
).split(/\s+/))
const SWIFT_WORDS = new Set((
  'associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private protocol public ' +
  'rethrows static struct subscript typealias var break case continue default defer do else fallthrough for guard if in repeat ' +
  'return switch where while as Any catch false is nil super self Self throw throws true try'
).split(/\s+/))
const KOTLIN_WORDS = new Set((
  'as break class continue do else false for fun if in interface is null object package return super this throw true try typealias ' +
  'typeof val var when while by catch constructor delegate dynamic field file finally get import init param property receiver set ' +
  'setparam where actual abstract annotation companion const crossinline data enum expect external final infix inline inner internal ' +
  'lateinit noinline open operator out override private protected public reified sealed suspend tailrec vararg'
).split(/\s+/))
const LUA_WORDS = new Set((
  'and break do else elseif end false for function goto if in local nil not or repeat return then true until while'
).split(/\s+/))
const CSS_WORDS = new Set((
  'important media supports keyframes import charset namespace page font-face from to and not only screen print all'
).split(/\s+/))

const LANGUAGE_DEFS = {
  python: { words: PY_WORDS, lineComment: '#', block: false, quotes: '"\'', identifiers: false },
  csharp: { words: CS_WORDS, lineComment: '//', block: true, quotes: '"\'', identifiers: false },
  c: { words: C_WORDS, lineComment: '//', block: true, quotes: '"\'', identifiers: false },
  cpp: { words: C_WORDS, lineComment: '//', block: true, quotes: '"\'', identifiers: false },
  go: { words: GO_WORDS, lineComment: '//', block: true, quotes: '"`', identifiers: false },
  rust: { words: RUST_WORDS, lineComment: '//', block: true, quotes: '"\'', identifiers: false },
  php: { words: PHP_WORDS, lineComment: '//', block: true, quotes: '"\'', identifiers: false },
  ruby: { words: RUBY_WORDS, lineComment: '#', block: false, quotes: '"\'', identifiers: false },
  swift: { words: SWIFT_WORDS, lineComment: '//', block: true, quotes: '"', identifiers: false },
  kotlin: { words: KOTLIN_WORDS, lineComment: '//', block: true, quotes: '"\'', identifiers: false },
  lua: { words: LUA_WORDS, lineComment: '--', block: false, quotes: '"\'', identifiers: false },
  css: { words: CSS_WORDS, lineComment: '//', block: true, quotes: '"\'', identifiers: false },
}

function languageOf(value) {
  const ext = extname(String(value || '')).toLowerCase().replace(/^\./,'')
  const name = basename(String(value || '')).toLowerCase()
  if (ext === 'java') return 'java'
  if (['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx'].includes(ext)) return 'js'
  if (ext === 'py') return 'python'
  if (ext === 'cs') return 'csharp'
  if (ext === 'c') return 'c'
  if (['h', 'cpp', 'cc', 'cxx', 'hpp', 'hh', 'hxx'].includes(ext)) return 'cpp'
  if (ext === 'go') return 'go'
  if (ext === 'rs') return 'rust'
  if (ext === 'php') return 'php'
  if (ext === 'rb') return 'ruby'
  if (ext === 'swift') return 'swift'
  if (ext === 'kt' || ext === 'kts') return 'kotlin'
  if (ext === 'lua') return 'lua'
  if (ext === 'vue') return 'vue'
  if (ext === 'svelte') return 'svelte'
  if (['css', 'scss', 'less'].includes(ext)) return 'css'
  if (ext === 'xml' || ext === 'xsd' || ext === 'xsl') return 'xml'
  if (ext === 'html' || ext === 'htm') return 'html'
  if (ext === 'sql') return 'sql'
  if (ext === 'json') return 'json'
  if (ext === 'yml' || ext === 'yaml') return 'yaml'
  if (ext === 'properties' || ext === 'ini' || ext === 'cfg' || ext === 'conf' || ext === 'config') return 'props'
  if (ext === 'md' || ext === 'markdown') return 'md'
  if (ext === 'sh' || ext === 'bash' || ext === 'cmd' || ext === 'bat' || ext === 'ps1') return 'shell'
  if (name === 'dockerfile' || name.startsWith('dockerfile.') || name === '.gitignore' || name === '.editorconfig') return 'props'
  return 'text'
}

function tokenizePlain(text) {
  return text.split(/\r?\n/).map(line => (line ? [{ v: line, cls: 'text', col: 1 }] : []))
}

function tokenizeByLanguage(text, language) {
  if (language === 'java') return tokenize(text)
  if (language === 'js') return tokenizeJavaScript(text)
  if (language === 'vue' || language === 'svelte') return tokenizeFramework(text)
  if (language === 'xml' || language === 'html') return tokenizeXml(text)
  if (language === 'sql') return tokenizeSql(text)
  if (language === 'json') return tokenizeJson(text)
  if (language === 'yaml') return tokenizeYaml(text)
  if (language === 'props') return tokenizeProps(text)
  if (language === 'md') return tokenizeMarkdown(text)
  if (language === 'shell') return tokenizeShell(text)
  const def = LANGUAGE_DEFS[language]
  if (def) return tokenizeCLike(text, def)
  return tokenizePlain(text)
}

function tokenizeFramework(text) {
  const lines = text.split(/\r?\n/)
  const output = lines.map(line => (line ? [{ v: line, cls: 'text', col: 1 }] : []))
  let start = -1
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (start < 0 && /<script\b/i.test(line)) {
      start = index
      continue
    }
    if (start >= 0 && /<\/script>/i.test(line)) {
      const block = lines.slice(start + 1, index).join('\n')
      const scripted = tokenizeJavaScript(block)
      for (let offset = 0; offset < scripted.length; offset += 1) output[start + 1 + offset] = scripted[offset]
      start = -1
    }
  }
  return output
}

function tokenizeJavaScript(text) {
  return tokenizeCLike(text, {
    lineComment: '//', block: true, keywords: JS_WORDS, quotes: '"\'`', identifiers: true,
  })
}

function tokenizeSql(text) {
  return tokenizeCLike(text, { lineComment: '--', block: true, keywords: SQL_WORDS, quotes: "'\"" })
}

function tokenizeShell(text) {
  return tokenizeCLike(text, { lineComment: '#', block: false, keywords: SHELL_WORDS, quotes: "'\"", variables: true })
}

function tokenizeCLike(text, options) {
  const lines = []
  let block = false
  for (const raw of text.split(/\r?\n/)) {
    const tokens = []
    let i = 0
    while (i < raw.length) {
      if (block) {
        const end = raw.indexOf('*/', i)
        const stop = end < 0 ? raw.length : end + 2
        tokens.push({ v: raw.slice(i, stop), cls: 'cmt', col: i + 1 })
        i = stop
        if (end >= 0) block = false
        continue
      }
      const rest = raw.slice(i)
      if (options.lineComment && rest.startsWith(options.lineComment)) {
        tokens.push({ v: raw.slice(i), cls: 'cmt', col: i + 1 })
        break
      }
      if (options.block && rest.startsWith('/*')) {
        tokens.push({ v: '/*', cls: 'cmt', col: i + 1 })
        block = true
        i += 2
        continue
      }
      const c = raw[i]
      if (options.quotes.includes(c)) {
        let j = i + 1
        while (j < raw.length && raw[j] !== c) j += 1
        tokens.push({ v: raw.slice(i, Math.min(j + 1, raw.length)), cls: 'str', col: i + 1 })
        i = Math.min(j + 1, raw.length)
        continue
      }
      if (/\d/.test(c)) {
        let j = i
        while (j < raw.length && /[\d.]/.test(raw[j])) j += 1
        tokens.push({ v: raw.slice(i, j), cls: 'num', col: i + 1 })
        i = j
        continue
      }
      if (options.variables && c === '$') {
        let j = i + 1
        while (j < raw.length && /[A-Za-z0-9_{}]/.test(raw[j])) j += 1
        tokens.push({ v: raw.slice(i, j), cls: 'var', col: i + 1 })
        i = j
        continue
      }
      if (/[A-Za-z_]/.test(c)) {
        let j = i
        while (j < raw.length && /[A-Za-z0-9_]/.test(raw[j])) j += 1
        const word = raw.slice(i, j)
        const keyword = options.keywords.has(word.toLowerCase())
        tokens.push({
          v: word, cls: keyword ? 'kw' : 'word', col: i + 1,
          ...(options.identifiers && !keyword ? { interactive: true } : {}),
        })
        i = j
        continue
      }
      tokens.push({ v: c, cls: '[(),;.*=<>+\\-/|!:]'.includes(c) ? 'punct' : 'text', col: i + 1 })
      i += 1
    }
    lines.push(tokens)
  }
  return lines
}

function tokenizeJson(text) {
  return text.split(/\r?\n/).map(raw => {
    const tokens = []
    let i = 0
    while (i < raw.length) {
      const c = raw[i]
      if (c === '"') {
        let j = i + 1
        while (j < raw.length) {
          if (raw[j] === '\\') { j += 2; continue }
          if (raw[j] === '"') { j += 1; break }
          j += 1
        }
        tokens.push({ v: raw.slice(i, j), cls: 'str', col: i + 1 })
        i = j
        continue
      }
      if (/[-\d]/.test(c)) {
        let j = i + 1
        while (j < raw.length && /[\d.eE+-]/.test(raw[j])) j += 1
        tokens.push({ v: raw.slice(i, j), cls: 'num', col: i + 1 })
        i = j
        continue
      }
      if (/[A-Za-z]/.test(c)) {
        let j = i
        while (j < raw.length && /[A-Za-z]/.test(raw[j])) j += 1
        const word = raw.slice(i, j)
        tokens.push({ v: word, cls: /^(true|false|null)$/.test(word) ? 'kw' : 'text', col: i + 1 })
        i = j
        continue
      }
      tokens.push({ v: c, cls: /[{}\[\],:]/.test(c) ? 'punct' : 'text', col: i + 1 })
      i += 1
    }
    return tokens
  })
}

function tokenizeYaml(text) {
  return text.split(/\r?\n/).map(raw => {
    if (raw.trim() === '') return []
    if (/^\s*#/.test(raw)) return [{ v: raw, cls: 'cmt', col: 1 }]
    const match = /^(\s*)([\w.$-]+)(\s*:\s*)(.*)$/.exec(raw)
    if (match) {
      const tokens = []
      if (match[1]) tokens.push({ v: match[1], cls: 'text', col: 1 })
      tokens.push({ v: match[2], cls: 'key', col: match[1].length + 1 })
      tokens.push({ v: match[3], cls: 'punct', col: match[1].length + match[2].length + 1 })
      const rest = match[4]
      if (rest) {
        const cls = /^(true|false|null|~)$/.test(rest.trim()) ? 'kw' : /^['"]/.test(rest.trim()) ? 'str' : 'text'
        tokens.push({ v: rest, cls, col: match[1].length + match[2].length + match[3].length + 1 })
      }
      return tokens
    }
    return [{ v: raw, cls: 'text', col: 1 }]
  })
}

function tokenizeProps(text) {
  return text.split(/\r?\n/).map(raw => {
    if (/^\s*[#!]/.test(raw)) return [{ v: raw, cls: 'cmt', col: 1 }]
    const match = /^(\s*)([^=:\s][^=:]*?)(\s*[=:]\s*)(.*)$/.exec(raw)
    if (!match) return raw ? [{ v: raw, cls: 'text', col: 1 }] : []
    return [
      { v: match[1], cls: 'text', col: 1 },
      { v: match[2], cls: 'key', col: match[1].length + 1 },
      { v: match[3], cls: 'punct', col: match[1].length + match[2].length + 1 },
      { v: match[4], cls: 'str', col: match[1].length + match[2].length + match[3].length + 1 },
    ]
  })
}

function tokenizeMarkdown(text) {
  const TICK = String.fromCharCode(96)
  const fencePattern = new RegExp('^\\s*' + TICK + TICK + TICK)
  const inlinePattern = new RegExp('(' + TICK + '[^' + TICK + ']*' + TICK + '|\\[[^\\]]*\\]\\([^)]*\\))', 'g')
  const lines = []
  let fence = false
  for (const raw of text.split(/\r?\n/)) {
    if (fencePattern.test(raw)) { lines.push([{ v: raw, cls: 'cmt', col: 1 }]); fence = !fence; continue }
    if (fence) { lines.push(raw ? [{ v: raw, cls: 'str', col: 1 }] : []); continue }
    if (/^\s*#{1,6}\s/.test(raw)) { lines.push([{ v: raw, cls: 'head', col: 1 }]); continue }
    if (/^\s*>/.test(raw)) { lines.push([{ v: raw, cls: 'cmt', col: 1 }]); continue }
    const tokens = []
    let last = 0
    let match
    while ((match = inlinePattern.exec(raw))) {
      if (match.index > last) tokens.push({ v: raw.slice(last, match.index), cls: 'text', col: last + 1 })
      tokens.push({ v: match[0], cls: match[0].startsWith(TICK) ? 'str' : 'link', col: match.index + 1 })
      last = match.index + match[0].length
    }
    if (last < raw.length) tokens.push({ v: raw.slice(last), cls: 'text', col: last + 1 })
    lines.push(tokens)
  }
  return lines
}

/* ── theme ──────────────────────────────────────────────────────────────── */

const STYLES = `
.cv-root { position:relative; z-index:5; display:flex; flex-direction:column;
  height:100%; min-height:0; overflow:hidden;
  font-family: var(--dsh-font-family-text, var(--dsw-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif));
  font-size: 13px; line-height: 1.45; }
.cv-root.cv-dark {
  --cv-bg: var(--dsw-alias-bg-base, #131519);
  --cv-panel: var(--dsw-alias-bg-layer-1, #191c22);
  --cv-panel-2: var(--dsw-alias-bg-overlay, #1e222a);
  --cv-code-bg: var(--dsw-alias-bg-document-preview, var(--dsw-alias-bg-base, #0f1115));
  --cv-border: var(--dsw-alias-border-l3, var(--dsw-alias-border-l2, #272c35));
  --cv-border-soft: var(--dsw-alias-border-l1, #20242b);
  --cv-text: var(--dsw-alias-label-primary, #dce0e6);
  --cv-muted: var(--dsw-alias-label-secondary, #8d95a3);
  --cv-faint: var(--dsw-alias-label-tertiary, color-mix(in srgb, var(--dsw-alias-label-secondary, #8d95a3) 62%, transparent));
  --cv-accent: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, #4d8dff));
  --cv-accent-soft: color-mix(in srgb, var(--cv-accent) 16%, transparent);
  --cv-hover: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, var(--dsw-alias-label-primary, #dce0e6) 6%, transparent));
  --cv-active: var(--dsw-alias-interactive-bg-hover-accent, color-mix(in srgb, var(--dsw-alias-brand-primary, #4d8dff) 16%, transparent));
  --cv-kw: #c792ea; --cv-typ: #ffcb6b; --cv-str: #c3e88d; --cv-num: #f78c6c;
  --cv-cmt: #667085; --cv-ann: #82aaff; --cv-op: #89ddff; --cv-ident: var(--cv-text);
  --cv-shadow: 0 18px 48px var(--dsw-alias-bg-mask-3, rgba(0,0,0,.5));
  --cv-cur-line: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,.035));
  color-scheme: dark;
}
.cv-root.cv-light {
  --cv-bg: var(--dsw-alias-bg-base, #ffffff);
  --cv-panel: var(--dsw-alias-bg-layer-1, #f7f8fa);
  --cv-panel-2: var(--dsw-alias-bg-overlay, #eef1f5);
  --cv-code-bg: var(--dsw-alias-bg-document-preview, var(--dsw-alias-bg-base, #ffffff));
  --cv-border: var(--dsw-alias-border-l3, var(--dsw-alias-border-l2, #e2e6ec));
  --cv-border-soft: var(--dsw-alias-border-l1, #edf0f4);
  --cv-text: var(--dsw-alias-label-primary, #1f2328);
  --cv-muted: var(--dsw-alias-label-secondary, #5f6b7a);
  --cv-faint: var(--dsw-alias-label-tertiary, color-mix(in srgb, var(--dsw-alias-label-secondary, #5f6b7a) 72%, transparent));
  --cv-accent: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, #0969da));
  --cv-accent-soft: color-mix(in srgb, var(--cv-accent) 12%, transparent);
  --cv-hover: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, var(--dsw-alias-label-primary, #1f2328) 6%, transparent));
  --cv-active: var(--dsw-alias-interactive-bg-hover-accent, color-mix(in srgb, var(--dsw-alias-brand-primary, #0969da) 12%, transparent));
  --cv-kw: #cf222e; --cv-typ: #953800; --cv-str: #0a3069; --cv-num: #0550ae;
  --cv-cmt: #6e7781; --cv-ann: #8250df; --cv-op: #57606a; --cv-ident: var(--cv-text);
  --cv-shadow: 0 18px 48px var(--dsw-alias-bg-mask-3, rgba(31,35,40,.16));
  --cv-cur-line: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.03));
  color-scheme: light;
}
.cv-root { background: var(--cv-bg); color: var(--cv-text); max-height:100%; }

.cv-icon { display:block; flex:0 0 auto; }

/* header */
.cv-head { display:flex; align-items:center; gap:10px; height:44px; padding:0 12px;
  background: var(--cv-panel); border-bottom:1px solid var(--cv-border); flex:0 0 auto; }
.cv-brand { display:flex; align-items:center; gap:8px; font-weight:600; font-size:13px; letter-spacing:.2px; }
.cv-brand-icon { display:flex; align-items:center; justify-content:center; width:24px; height:24px;
  border-radius:7px; background: var(--cv-accent-soft); color: var(--cv-accent); }
.cv-root-chip { display:flex; align-items:center; gap:6px; max-width:46%;
  padding:3px 8px; border-radius:6px; color: var(--cv-muted); font-size:11.5px;
  background: var(--cv-panel-2); border:1px solid var(--cv-border-soft); }
.cv-root-chip span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.cv-head-spacer { flex:1 1 auto; }
.cv-icon-btn { display:inline-flex; align-items:center; justify-content:center; gap:6px;
  height:26px; min-width:26px; padding:0 7px; border:0; border-radius:7px; cursor:pointer;
  background:transparent; color: var(--cv-muted); font:inherit; font-size:11.5px; }
.cv-icon-btn:hover { background: var(--cv-hover); color: var(--cv-text); }
.cv-icon-btn.is-on { background: var(--cv-accent-soft); color: var(--cv-accent); }

/* body layout */
.cv-body { display:flex; flex:1 1 auto; min-height:0; overflow:hidden; }
.cv-tree-pane { display:flex; flex-direction:column; min-width:200px; max-width:560px;
  background: var(--cv-bg); border-right:1px solid var(--cv-border); flex:0 0 auto; }
.cv-tree-head { display:flex; align-items:center; gap:6px; height:32px; padding:0 10px 0 12px;
  color: var(--cv-muted); font-size:11px; font-weight:600; letter-spacing:.6px; text-transform:uppercase; }
.cv-tree-head .cv-head-spacer { flex:1 1 auto; }
.cv-tree-body { flex:1 1 auto; overflow:auto; padding:2px 6px 12px; }
.cv-row { display:flex; align-items:center; gap:6px; height:26px; padding-right:8px;
  border-radius:6px; cursor:pointer; white-space:nowrap; color: var(--cv-text); font-size:12.5px; }
.cv-row:hover { background: var(--cv-hover); }
.cv-row.is-active { background: var(--cv-active); box-shadow: inset 2px 0 0 var(--cv-accent); }
.cv-row.is-active .cv-row-name { color: var(--cv-text); font-weight:600; }
.cv-row-name { overflow:hidden; text-overflow:ellipsis; }
.cv-row.is-git-M .cv-row-name { color:#d29922; }
.cv-row.is-git-A .cv-row-name { color:#3fb950; }
.cv-row.is-git-D .cv-row-name { color:#f85149; text-decoration:line-through; }
.cv-row.is-git-U .cv-row-name { color:#58a6ff; }
.cv-git-badge { flex:0 0 auto; width:14px; text-align:center; font-size:9px; font-weight:700; border-radius:3px;
  background:var(--cv-panel-2); color:var(--cv-faint); }
.cv-git-badge.st-M { color:#d29922; } .cv-git-badge.st-A { color:#3fb950; }
.cv-git-badge.st-D { color:#f85149; } .cv-git-badge.st-U { color:#58a6ff; }
.cv-row-faint { color: var(--cv-faint); }
.cv-chevron { display:flex; align-items:center; justify-content:center; width:14px; height:14px;
  color: var(--cv-faint); transition: transform .12s ease; }
.cv-chevron.is-open { transform: rotate(90deg); }
.cv-file-icon { display:flex; align-items:center; justify-content:center; width:16px; height:16px; flex:0 0 auto; }
.cv-resizer { width:5px; margin-left:-1px; cursor: col-resize; background: transparent; flex:0 0 auto; }
.cv-resizer:hover { background: var(--cv-accent-soft); }

/* editor */
.cv-editor { overflow:hidden; display:flex; flex-direction:column; flex:1 1 auto; min-width:0; background: var(--cv-code-bg); }
.cv-tabs { display:flex; align-items:stretch; height:36px; overflow-x:auto; flex:0 0 auto;
  background: var(--cv-panel); border-bottom:1px solid var(--cv-border); scrollbar-width:none; }
.cv-tabs::-webkit-scrollbar { height:0; }
.cv-tab { display:flex; align-items:center; gap:7px; padding:0 8px 0 12px; max-width:240px;
  border-right:1px solid var(--cv-border-soft); cursor:pointer; color: var(--cv-muted); font-size:12.5px;
  position:relative; }
.cv-tab:hover { background: var(--cv-hover); color: var(--cv-text); }
.cv-tab.is-active { background: var(--cv-code-bg); color: var(--cv-text); }
.cv-tab.is-active::before { content:''; position:absolute; left:0; right:0; top:0; height:2px; background: var(--cv-accent); }
.cv-tab-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.cv-tab-x { display:flex; align-items:center; justify-content:center; width:18px; height:18px; border-radius:5px;
  color: var(--cv-faint); opacity:0; }
.cv-tab.is-active .cv-tab-x, .cv-tab:hover .cv-tab-x { opacity:1; }
.cv-tab-x:hover { background: var(--cv-hover); color: var(--cv-text); }
.cv-bread { display:flex; align-items:center; gap:2px; height:30px; padding:0 12px; flex:0 0 auto; position:sticky; top:0; z-index:6;
  color: var(--cv-faint); font-size:11.5px; overflow:hidden; white-space:nowrap;
  border-bottom:1px solid var(--cv-border-soft); background: var(--cv-code-bg); }
.cv-crumb { padding:2px 5px; border-radius:5px; cursor:pointer; color: var(--cv-muted); }
.cv-crumb:hover { background: var(--cv-hover); color: var(--cv-text); }
.cv-crumb-sep { color: var(--cv-faint); opacity:.7; }
.cv-code-wrap { flex:1 1 auto; min-height:0; overflow:auto; background: var(--cv-code-bg);
  font-family: var(--dsh-font-family-code, var(--dsw-alias-font-mono, ui-monospace, "JetBrains Mono", "Cascadia Code", Consolas, monospace));
  font-size: 12.8px; line-height: 20px; tab-size: 4; }
.cv-code { min-width:100%; padding:10px 0 40px; }
.cv-code-area { flex:1 1 auto; min-height:0; position:relative; display:flex; }
.cv-find-marks { position:absolute; top:0; right:0; bottom:0; width:8px; pointer-events:none; overflow:hidden; z-index:3; }
.cv-find-mark { position:absolute; right:2px; width:4px; height:3px; border-radius:1px; background: rgba(255,200,0,.45); }
.cv-find-mark.is-current { width:6px; background: var(--cv-accent); }
.cv-line { display:flex; white-space:pre; }
.cv-line:hover { background: var(--cv-cur-line); }
.cv-line.is-current { background: var(--cv-cur-line); }
.cv-line.is-flash { background: var(--cv-accent-soft); }
.cv-bm { width:14px; flex:0 0 auto; text-align:center; color: var(--cv-accent); font-size:9px; line-height:20px; user-select:none; }
.cv-fold { width:12px; flex:0 0 auto; text-align:center; color: var(--cv-faint); cursor:pointer; user-select:none; font-size:10px; line-height:20px; }
.cv-fold.is-empty { cursor:default; }
.cv-fold:hover { color: var(--cv-text); }
.cv-line.is-bookmarked .cv-ln { color: var(--cv-accent); }
.cv-ln { width:58px; flex:0 0 auto; text-align:right; padding-right:16px;
  color: var(--cv-faint); user-select:none; font-variant-numeric: tabular-nums; }
.cv-src { flex:1 1 auto; padding-right:24px; }
.cv-t-id, .cv-t-typ { cursor:pointer; }
.cv-t-id:hover, .cv-t-typ:hover { text-decoration: underline; text-underline-offset:2px; text-decoration-color: var(--cv-accent); }
.cv-t-kw { color: var(--cv-kw); }
.cv-t-typ { color: var(--cv-typ); }
.cv-t-str, .cv-t-chr { color: var(--cv-str); }
.cv-t-num { color: var(--cv-num); }
.cv-t-cmt, .cv-t-doc { color: var(--cv-cmt); font-style: italic; }
.cv-t-ann { color: var(--cv-ann); }
.cv-t-op { color: var(--cv-op); }
.cv-t-tag { color: #7ee787; }
.cv-t-kw { color: #ff7b72; }
.cv-image-wrap { flex: 1 1 auto; min-height: 0; display: flex; align-items: center; justify-content: center; overflow: auto; padding: 18px; background: var(--cv-code-bg); }
.cv-image { max-width: 100%; max-height: 100%; object-fit: contain; background: #fff; box-shadow: 0 2px 14px rgba(0,0,0,.25); }
.cv-md-scroll { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 20px 30px; background: var(--cv-code-bg); }
.cv-md-body { max-width: 880px; color: var(--cv-text); font-size: 13.5px; line-height: 1.75; }
.cv-md-body h1, .cv-md-body h2, .cv-md-body h3, .cv-md-body h4 { margin: 18px 0 8px; line-height: 1.35; }
.cv-md-body h1 { font-size: 20px; } .cv-md-body h2 { font-size: 17px; } .cv-md-body h3 { font-size: 15px; }
.cv-md-body p { margin: 8px 0; }
.cv-md-body code { background: rgba(127,127,127,.16); padding: 1px 4px; border-radius: 4px; font-family: var(--cv-mono); }
.cv-md-body pre { background: rgba(127,127,127,.12); padding: 10px 12px; border-radius: 6px; overflow: auto; }
.cv-md-body blockquote { margin: 8px 0; padding: 2px 12px; border-left: 3px solid var(--cv-border); color: var(--cv-muted); }
.cv-md-body ul, .cv-md-body ol { padding-left: 22px; margin: 6px 0; }
.cv-md-body hr { border: none; border-top: 1px solid var(--cv-border); margin: 16px 0; }
.cv-md-body a { color: #58a6ff; }
.cv-t-num { color: #79c0ff; }
.cv-t-key { color: #7ee787; }
.cv-t-head { color: #79c0ff; font-weight: 600; }
.cv-t-link { color: #58a6ff; text-decoration: underline; }
.cv-t-var { color: #ffa657; }
.cv-t-word { color: var(--cv-text); }
.cv-t-attr { color: #d2a8ff; }
.cv-t-text { color: var(--cv-text); }
.cv-t-punct { color: var(--cv-muted); }
.cv-t-id { color: var(--cv-ident); }

/* status bar */
.cv-status { display:flex; align-items:center; gap:14px; height:26px; padding:0 12px; flex:0 0 auto;
  background: var(--cv-panel); border-top:1px solid var(--cv-border); color: var(--cv-muted); font-size:11px; }
.cv-status-item { display:flex; align-items:center; gap:6px; white-space:nowrap; overflow:hidden; }
.cv-status-path { max-width:42%; overflow:hidden; text-overflow:ellipsis; }
.cv-dot { width:7px; height:7px; border-radius:50%; background: var(--cv-faint); flex:0 0 auto; }
.cv-dot.is-ready { background: #3fb950; }
.cv-dot.is-building { background: #d29922; }

/* side panel */
.cv-call-toggle { width:12px; flex:0 0 auto; text-align:center; color: var(--cv-faint); cursor:pointer; user-select:none; font-size:10px; }
.cv-call-toggle.is-empty { cursor:default; }
.cv-call-toggle:hover { color: var(--cv-text); }
.cv-call-path { margin-left:auto; max-width:42%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:10px; color: var(--cv-faint); }
.cv-settings { width:min(560px, 86vw); }
.cv-about { width:min(480px, 86vw); }
.cv-about-version { padding:8px 16px 0; font-size:13px; font-weight:600; }
.cv-about-build { color:var(--cv-faint); font-weight:400; font-size:11px; }
.cv-about-desc { padding:6px 16px; font-size:12px; color:var(--cv-muted); line-height:1.55; }
.cv-about-links { display:flex; flex-wrap:wrap; gap:12px; padding:4px 16px 10px; }
.cv-about-link { color:var(--cv-accent); font-size:11.5px; text-decoration:none; }
.cv-about-link:hover { text-decoration:underline; }
.cv-about-meta { padding:0 16px 10px; font-size:10.5px; color:var(--cv-faint); }
.cv-report { width:min(980px, 94vw); max-height:88vh; display:flex; flex-direction:column; }
.cv-report-head { display:flex; align-items:center; gap:8px; padding:10px 14px; border-bottom:1px solid var(--cv-border-soft); flex-wrap:wrap; }
.cv-report-title { font-size:13px; font-weight:600; }
.cv-report-root { font-size:11px; color:var(--cv-faint); max-width:240px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.cv-report-message { padding:6px 14px; font-size:11px; color:var(--cv-muted); }
.cv-report-body { overflow:auto; padding:0 14px 14px; }
.cv-report-empty { padding:24px 14px; color:var(--cv-muted); font-size:12px; text-align:center; }
.cv-report-kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(96px,1fr)); gap:8px; margin:12px 0 6px; }
.cv-report-kpi { background:var(--cv-panel-2); border:1px solid var(--cv-border-soft); border-radius:7px; padding:8px 10px; display:flex; flex-direction:column; gap:2px; }
.cv-report-kpi-value { font-size:17px; font-weight:600; }
.cv-report-kpi-label { font-size:10px; color:var(--cv-faint); text-transform:uppercase; letter-spacing:.3px; }
.cv-report-meta { font-size:11px; color:var(--cv-muted); margin:2px 0 10px; }
.cv-report-columns { display:flex; gap:10px; margin-bottom:10px; }
.cv-report-card { flex:1; min-width:0; background:var(--cv-panel); border:1px solid var(--cv-border-soft); border-radius:8px; padding:10px; }
.cv-report-section-title { font-size:11px; font-weight:600; color:var(--cv-muted); margin-bottom:8px; }
.cv-report-chart { width:100%; height:150px; display:block; }
.cv-report-legend { font-size:10px; color:var(--cv-faint); margin-top:4px; }
.cv-report-tool { display:flex; align-items:center; gap:8px; font-size:11px; padding:2px 0; }
.cv-report-tool-name { flex:0 0 120px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--cv-text); }
.cv-report-tool-bar { flex:1 1 auto; height:6px; background:var(--cv-panel-2); border-radius:4px; overflow:hidden; }
.cv-report-tool-bar span { display:block; height:100%; background:var(--cv-accent); border-radius:4px; }
.cv-report-tool-count { flex:0 0 42px; text-align:right; color:var(--cv-muted); font-size:10.5px; }
.cv-report-profile { display:grid; grid-template-columns:repeat(8,1fr); gap:8px; margin:10px 0; }
.cv-report-profile-item { background:var(--cv-panel-2); border:1px solid var(--cv-border-soft); border-radius:6px; padding:6px 8px; display:flex; flex-direction:column; }
.cv-report-profile-item span:first-child { font-size:13px; font-weight:600; }
.cv-report-profile-item span:last-child { font-size:9.5px; color:var(--cv-faint); }
.cv-report-table { width:100%; border-collapse:collapse; font-size:11px; }
.cv-report-table th { text-align:left; font-weight:600; color:var(--cv-faint); font-size:10px; padding:4px 6px; border-bottom:1px solid var(--cv-border); }
.cv-report-table td { padding:4px 6px; border-bottom:1px solid var(--cv-border-soft); color:var(--cv-text); vertical-align:top; }
.cv-report-subject { color:var(--cv-muted); max-width:360px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.cv-report-method { font-size:10px; color:var(--cv-faint); line-height:1.5; margin-top:8px; }
@media (max-width: 820px) {
  .cv-report-kpis { grid-template-columns:repeat(3,1fr); }
  .cv-report-columns { flex-direction:column; }
  .cv-report-profile { grid-template-columns:repeat(4,1fr); }
}
.cv-settings-form { display:flex; flex-direction:column; gap:12px; padding:14px 16px; }
.cv-settings-row { display:flex; flex-direction:column; gap:6px; }
.cv-settings-label { font-size:12px; color: var(--cv-muted); }
.cv-settings-input { height:28px; border:1px solid var(--cv-border); border-radius:6px; background: var(--cv-panel-2); color: var(--cv-text); padding:0 8px; font-size:12px; outline:none; }
.cv-settings-input:focus { border-color: var(--cv-accent); }
.cv-settings-check { display:flex; align-items:center; gap:8px; font-size:12px; color: var(--cv-text); }
.cv-settings-hint { font-size:11px; color: var(--cv-faint); line-height:1.5; }
.cv-settings-actions { display:flex; justify-content:flex-end; gap:8px; padding:10px 16px 14px; }

/* native Settings → Code index page */
.cv-settings-section { display:flex; flex-direction:column; height:100%; overflow:auto; z-index:auto; background:var(--cv-bg); }
.cv-settings-wrap { display:flex; flex:1 1 auto; flex-direction:column; gap:16px; max-width:780px; min-height:100%; margin:0 auto; padding:28px 28px 18px; box-sizing:border-box; }
.cv-settings-header { display:flex; align-items:flex-start; justify-content:space-between; gap:16px; }
.cv-settings-heading { margin:0; font-size:20px; font-weight:650; letter-spacing:-.2px; color:var(--cv-text); }
.cv-settings-subheading { margin-top:6px; font-size:12px; line-height:1.5; color:var(--cv-muted); }
.cv-settings-badge { display:inline-flex; align-items:center; gap:6px; flex:0 0 auto; padding:4px 9px; border:1px solid var(--cv-border); border-radius:999px; background:var(--cv-panel-2); font-size:10.5px; color:var(--cv-muted); white-space:nowrap; }
.cv-settings-badge::before { content:''; width:6px; height:6px; border-radius:50%; background:var(--cv-faint); }
.cv-settings-badge.is-ready::before { background:#3fb950; }
.cv-settings-badge.is-building::before { background:#d29922; }
.cv-settings-badge.is-error::before { background:#f85149; }
.cv-settings-card { background:var(--cv-panel); border:1px solid var(--cv-border); border-radius:12px; padding:16px 18px; box-sizing:border-box; }
.cv-settings-card-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; }
.cv-settings-card-title { margin:0; font-size:13px; font-weight:600; color:var(--cv-text); }
.cv-settings-card-desc { margin-top:4px; font-size:11.5px; line-height:1.5; color:var(--cv-faint); }
.cv-settings-stats { display:grid; grid-template-columns:repeat(auto-fit,minmax(96px,1fr)); gap:8px; margin-top:12px; }
.cv-settings-stat { display:flex; flex-direction:column; gap:2px; padding:9px 10px; border:1px solid var(--cv-border-soft); border-radius:8px; background:var(--cv-panel-2); min-width:0; }
.cv-settings-stat b { font-size:15px; font-weight:600; color:var(--cv-text); }
.cv-settings-stat span { font-size:10px; color:var(--cv-faint); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.cv-settings-root { margin-top:10px; font-size:11px; color:var(--cv-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.cv-settings-card .cv-settings-row { margin-top:12px; }
.cv-settings-section .cv-settings-form { display:flex; flex:1 1 auto; flex-direction:column; gap:16px; padding:0; }
.cv-settings-section .cv-settings-label { font-size:12px; font-weight:500; color:var(--cv-text); }
.cv-settings-section .cv-settings-input { width:100%; height:32px; box-sizing:border-box; padding:0 10px; background:var(--cv-panel-2); }
.cv-settings-check { display:flex; align-items:flex-start; gap:9px; margin-top:10px; padding-top:10px; border-top:1px solid var(--cv-border-soft); font-size:12px; line-height:1.45; color:var(--cv-text); }
.cv-settings-check input { flex:0 0 auto; margin:2px 0 0; accent-color:var(--cv-accent); }
.cv-settings-check span { min-width:0; }
.cv-settings-actions-row { display:flex; flex-wrap:wrap; gap:8px; margin-top:14px; }
.cv-settings-message { padding:9px 11px; border-radius:7px; background:var(--cv-panel-2); color:var(--cv-muted); font-size:11.5px; }
.cv-settings-footer { position:sticky; bottom:0; display:flex; justify-content:flex-end; gap:10px; margin-top:0; padding:8px 0 4px; background:linear-gradient(to top, var(--cv-bg) 70%, transparent); }
.cv-settings-footer-note { margin-top:auto; padding:2px 2px 0; font-size:11px; line-height:1.5; color:var(--cv-faint); }
.cv-settings-footer .cv-settings-hint { margin-right:auto; }
.cv-settings-footer .cv-find-btn { flex:0 0 auto; white-space:nowrap; min-width:72px; height:30px; }
.cv-side { width:300px; min-width:240px; max-width:420px; display:flex; flex-direction:column;
  border-left:1px solid var(--cv-border); background: var(--cv-panel); flex:0 0 auto; }
.cv-side-head { display:flex; align-items:center; gap:4px; height:34px; padding:0 8px;
  border-bottom:1px solid var(--cv-border); }
.cv-side-tab { padding:4px 8px; border-radius:6px; font-size:11.5px; color: var(--cv-muted); cursor:pointer; }
.cv-side-tab:hover { background: var(--cv-hover); }
.cv-side-tab.is-active { background: var(--cv-accent-soft); color: var(--cv-accent); }
.cv-side-body { flex:1 1 auto; overflow:auto; padding:6px 0 16px; }
.cv-side-section { padding:4px 12px; font-size:10.5px; letter-spacing:.5px; text-transform:uppercase;
  color: var(--cv-faint); }
.cv-side-filter { margin:6px 10px; width:calc(100% - 20px); height:24px; border:1px solid var(--cv-border); border-radius:5px;
  background: var(--cv-panel-2); color: var(--cv-text); padding:0 6px; font-size:11px; outline:none; }
.cv-side-filter:focus { border-color: var(--cv-accent); }
.cv-out-row { display:flex; align-items:center; gap:8px; height:24px; padding:0 12px;
  font-size:12px; cursor:pointer; white-space:nowrap; }
.cv-out-row:hover { background: var(--cv-hover); }
.cv-kind { flex:0 0 auto; width:34px; text-align:center; font-size:9.5px; text-transform:uppercase;
  letter-spacing:.4px; color: var(--cv-faint); }
.cv-kind.k-method { color: #7ee787; }
.cv-kind.k-field { color: var(--cv-typ); }
.cv-kind.k-class, .cv-kind.k-interface, .cv-kind.k-enum { color: var(--cv-ann); }
.cv-ref-group { padding:6px 0 2px; }
.cv-ref-file { display:flex; align-items:center; gap:6px; padding:3px 12px; font-size:11px;
  color: var(--cv-muted); }
.cv-ref-file-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.cv-ref-count { margin-left:auto; color: var(--cv-faint); }
.cv-ref-row { display:flex; gap:8px; padding:2px 12px 2px 26px; font-size:11.5px; cursor:pointer;
  white-space:nowrap; overflow:hidden; }
.cv-ref-row:hover { background: var(--cv-hover); }
.cv-ref-line { color: var(--cv-faint); flex:0 0 auto; font-variant-numeric: tabular-nums; }
.cv-ref-preview { overflow:hidden; text-overflow:ellipsis; opacity:.92; }
.cv-ref-row.is-comment .cv-ref-preview { opacity:.5; }
.cv-ref-access { flex:0 0 auto; width:14px; text-align:center; font-size:9px; font-weight:700; border-radius:3px; color: var(--cv-faint); background: var(--cv-panel-2); }
.cv-ref-access.a-write { color:#f0883e; }
.cv-ref-access.a-declaration { color:#58a6ff; }
.cv-ref-summary { padding:4px 12px 5px; font-size:10.5px; letter-spacing:.02em; color: var(--cv-faint); border-bottom:1px solid var(--cv-border-soft); }
.cv-ref-filter { margin-right:8px; cursor:pointer; border-radius:4px; padding:1px 5px; }
.cv-ref-filter.is-on { background: var(--cv-panel-2); color: var(--cv-text); }

.cv-tree-empty { display:flex; flex-direction:column; align-items:center; gap:10px; padding:44px 16px;
  color: var(--cv-muted); font-size:12px; text-align:center; }
.cv-primary-btn { height:30px; padding:0 14px; border-radius:8px; border:1px solid transparent;
  background: var(--cv-accent); color:#fff; font:inherit; font-size:12px; cursor:pointer; }
.cv-primary-btn:hover { filter: brightness(1.08); }
.cv-primary-btn[disabled] { opacity:.45; cursor:default; }
.cv-picker { width:min(620px, 88%); margin-top:10vh; background: var(--cv-panel);
  border:1px solid var(--cv-border); border-radius:12px; box-shadow: var(--cv-shadow);
  display:flex; flex-direction:column; max-height:64vh; overflow:hidden; }
.cv-picker-head { display:flex; align-items:center; gap:8px; padding:12px 14px;
  border-bottom:1px solid var(--cv-border); color: var(--cv-faint); }
.cv-picker-title { color: var(--cv-text); font-weight:600; font-size:12.5px; }
.cv-picker-path { margin-left:auto; color: var(--cv-muted); font-size:11px; overflow:hidden;
  text-overflow:ellipsis; white-space:nowrap; max-width:60%; }
.cv-picker-list { overflow:auto; padding:6px; min-height:180px; }
.cv-picker-row { display:flex; align-items:center; gap:9px; height:32px; padding:0 10px;
  border-radius:7px; cursor:pointer; font-size:12.5px; }
.cv-picker-row:hover { background: var(--cv-hover); }
.cv-picker-foot { display:flex; align-items:center; gap:8px; padding:10px 12px;
  border-top:1px solid var(--cv-border); }

/* empty / misc */
.cv-empty { flex:1 1 auto; display:flex; flex-direction:column; align-items:center; justify-content:center;
  gap:10px; color: var(--cv-muted); user-select:none; }
.cv-empty-icon { color: var(--cv-faint); opacity:.75; }
.cv-empty-title { font-size:14px; font-weight:600; color: var(--cv-text); }
.cv-empty-hint { font-size:12px; }
.cv-keys { display:flex; gap:14px; margin-top:6px; }
.cv-key { display:flex; align-items:center; gap:6px; font-size:11px; color: var(--cv-faint); }
.cv-kbd { padding:1px 6px; border-radius:5px; background: var(--cv-panel-2);
  border:1px solid var(--cv-border); font-family: ui-monospace, Consolas, monospace; font-size:10.5px; color: var(--cv-muted); }
.cv-msg { padding:14px 12px; color: var(--cv-muted); font-size:12px; }
.cv-err { color: #f85149; }

/* palette + modal */
.cv-mask { position:absolute; inset:0; z-index:30; display:flex; align-items:flex-start; justify-content:center;
  background: rgba(8,10,14,.48); }
.cv-palette { width:min(680px, 88%); margin-top:9vh; background: var(--cv-panel);
  border:1px solid var(--cv-border); border-radius:12px; box-shadow: var(--cv-shadow); overflow:hidden;
  display:flex; flex-direction:column; max-height:62vh; }
.cv-palette-head { display:flex; align-items:center; gap:8px; padding:0 14px; height:46px;
  border-bottom:1px solid var(--cv-border); color: var(--cv-faint); }
.cv-palette-input { flex:1 1 auto; border:0; outline:0; background:transparent; color: var(--cv-text);
  font:inherit; font-size:13.5px; }
.cv-palette-list { overflow:auto; padding:6px; }
.cv-palette-item { display:flex; align-items:center; gap:9px; height:34px; padding:0 10px; border-radius:7px;
  cursor:pointer; font-size:12.5px; }
.cv-palette-item:hover { background: var(--cv-hover); }
.cv-palette-item.is-active { background: var(--cv-accent-soft); }
.cv-palette-name { flex:0 0 auto; }
.cv-palette-path { margin-left:auto; color: var(--cv-faint); font-size:11px; overflow:hidden;
  text-overflow:ellipsis; white-space:nowrap; max-width:62%; direction: rtl; text-align:left; }
.cv-palette-empty { padding:18px; text-align:center; color: var(--cv-muted); font-size:12px; }
.cv-modal { width:min(720px, 90%); margin-top:12vh; background: var(--cv-panel);
  border:1px solid var(--cv-border); border-radius:12px; box-shadow: var(--cv-shadow); overflow:hidden; }
.cv-modal-title { padding:12px 16px; font-size:12px; color: var(--cv-muted); border-bottom:1px solid var(--cv-border); }
.cv-modal-list { max-height:56vh; overflow:auto; padding:6px; }
.cv-cand { display:flex; flex-direction:column; gap:2px; padding:8px 10px; border-radius:7px; cursor:pointer; }
.cv-cand:hover { background: var(--cv-hover); }
.cv-cand-top { display:flex; align-items:baseline; gap:8px; }
.cv-cand-name { font-weight:600; font-size:12.5px; }
.cv-cand-kind { font-size:10px; text-transform:uppercase; color: var(--cv-faint); }
.cv-cand-path { font-size:11px; color: var(--cv-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }

.cv-code-col { display:flex; flex-direction:column; flex:1 1 auto; min-width:0; min-height:0; }
.cv-find { display:flex; align-items:center; gap:6px; padding:6px 10px; border-bottom:1px solid var(--cv-border); background: var(--cv-panel); flex:0 0 auto; }
.cv-find-input { flex:1 1 auto; min-width:0; height:26px; padding:0 8px; border-radius:6px; border:1px solid var(--cv-border); background: var(--cv-panel-2); color: var(--cv-text); font:inherit; font-size:12px; outline:none; }
.cv-find-input:focus { border-color: var(--cv-accent); }
.cv-find-count { font-size:11px; color: var(--cv-muted); white-space:nowrap; }
.cv-find-btn { min-width:24px; height:24px; padding:0 5px; border-radius:5px; border:1px solid transparent; background:transparent; color: var(--cv-muted); cursor:pointer; font-size:12px; }
.cv-find-btn:hover { background: var(--cv-hover); color: var(--cv-text); }
.cv-find-btn.is-on { color: var(--cv-accent); border-color: var(--cv-border); }
.cv-hit { background: color-mix(in srgb, #ffd33d 32%, transparent); border-radius:2px; }
.cv-hit-active { background: color-mix(in srgb, #ff9f1a 55%, transparent); box-shadow: inset 0 0 0 1px rgba(255,159,26,.7); }
.cv-search { max-height:64vh; display:flex; flex-direction:column; }
.cv-search-status { padding:8px 14px; font-size:11.5px; color: var(--cv-muted); border-bottom:1px solid var(--cv-border); }
.cv-search-opts { display:flex; align-items:center; gap:6px; padding:6px 14px; border-bottom:1px solid var(--cv-border); }
.cv-search-glob { flex:1 1 auto; min-width:0; height:22px; border:1px solid var(--cv-border); border-radius:5px; background:var(--cv-panel-2); color:var(--cv-text); padding:0 6px; font-size:11px; outline:none; }
.cv-search-glob:focus { border-color: var(--cv-accent); }
.cv-search-history { display:flex; flex-wrap:wrap; gap:6px; padding:6px 14px; border-bottom:1px solid var(--cv-border); }
.cv-search-chip { border:1px solid var(--cv-border); background:var(--cv-panel-2); color:var(--cv-muted); border-radius:10px; padding:2px 9px; font-size:11px; cursor:pointer; max-width:220px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.cv-search-chip:hover { color:var(--cv-text); border-color: var(--cv-accent); }
.cv-search-filter { margin:6px 14px 0; height:22px; border:1px solid var(--cv-border); border-radius:5px; background:var(--cv-panel-2); color:var(--cv-text); padding:0 6px; font-size:11px; outline:none; }
.cv-search-filter:focus { border-color: var(--cv-accent); }
.cv-peek { width:min(760px, 86vw); max-height:70vh; background:var(--cv-code-bg); border:1px solid var(--cv-border); border-radius:10px; box-shadow:0 18px 48px rgba(0,0,0,.35); overflow:hidden; display:flex; flex-direction:column; }
.cv-peek-head { display:flex; align-items:center; gap:8px; padding:8px 12px; border-bottom:1px solid var(--cv-border); }
.cv-peek-title { flex:1 1 auto; font-size:12px; color:var(--cv-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.cv-peek-btn { border:1px solid var(--cv-border); background:var(--cv-panel-2); color:var(--cv-text); border-radius:6px; padding:2px 8px; font-size:11px; cursor:pointer; }
.cv-peek-btn:disabled { opacity:.45; cursor:default; }
.cv-peek-empty { padding:18px; color:var(--cv-faint); font-size:12px; }
.cv-peek-code { margin:0; padding:8px 0; overflow:auto; font-size:12px; line-height:20px; }
.cv-peek-line { display:flex; padding:0 12px; white-space:pre; }
.cv-peek-line.is-hit { background: rgba(255,200,0,.12); }
.cv-peek-num { width:48px; flex:0 0 auto; text-align:right; padding-right:12px; color:var(--cv-faint); user-select:none; }
.cv-peek-text { color:var(--cv-text); }
.cv-search-list { max-height:52vh; overflow:auto; }
.cv-search-group { padding:4px 6px; }
.cv-search-file { font-size:11.5px; color: var(--cv-muted); padding:4px 6px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.cv-search-row { display:flex; gap:10px; padding:4px 10px; border-radius:6px; cursor:pointer; font-size:12px; }
.cv-search-row:hover { background: var(--cv-hover); }
.cv-search-line { color: var(--cv-faint); font-size:11px; flex:0 0 auto; }
.cv-search-preview { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color: var(--cv-text); }
.cv-search-more { padding:6px 14px 10px; display:flex; justify-content:center; }
.cv-search-more-btn { border:1px solid var(--cv-border); background:var(--cv-panel-2); color:var(--cv-text); border-radius:6px; padding:3px 12px; font-size:11px; cursor:pointer; }
.cv-search-more-btn:hover { border-color: var(--cv-accent); color: var(--cv-accent); }
.cv-everywhere { max-height: 64vh; display:flex; flex-direction:column; }
.cv-goto { width: 340px; }
.cv-structure { max-height: 62vh; display:flex; flex-direction:column; }
.cv-api-row { display:flex; align-items:center; gap:8px; padding:5px 8px; border-radius:6px; cursor:pointer; font-size:11.5px; }
.cv-api-row:hover { background: var(--cv-hover); }
.cv-api-method { flex:0 0 auto; width:52px; text-align:center; font-size:9.5px; font-weight:700; border-radius:4px; padding:1px 0; background: var(--cv-panel-2); color: var(--cv-muted); }
.cv-api-method.m-get { color:#3fb950; } .cv-api-method.m-post { color:#58a6ff; } .cv-api-method.m-put { color:#d29922; } .cv-api-method.m-delete { color:#f85149; } .cv-api-method.m-patch { color:#a371f7; }
.cv-api-path { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-family:ui-monospace,Consolas,monospace; }
.cv-api-controller { flex:0 0 auto; max-width:42%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color: var(--cv-faint); font-size:10px; }
.cv-api-filter { width:100%; margin:4px 0 2px; height:24px; padding:0 8px; border-radius:6px; border:1px solid var(--cv-border); background: var(--cv-panel-2); color: var(--cv-text); font:inherit; font-size:11px; outline:none; }
.cv-api-detail { flex:0 0 auto; max-width:30%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color: var(--cv-muted); font-size:10px; }
.cv-api-copy { flex:0 0 auto; border:0; background:transparent; color: var(--cv-faint); cursor:pointer; padding:0 2px; font-size:11px; }
.cv-api-copy:hover { color: var(--cv-accent); }
.cv-tree-filter { width: 92px; height: 20px; padding: 0 6px; border-radius: 5px; border: 1px solid var(--cv-border); background: var(--cv-panel-2); color: var(--cv-text); font: inherit; font-size: 10.5px; outline: none; }
.cv-tree-result { display:flex; gap:6px; align-items:baseline; padding:3px 8px; border-radius:5px; cursor:pointer; font-size:11.5px; }
.cv-tree-result:hover { background: var(--cv-hover); }
.cv-tree-result-name { flex:0 0 auto; }
.cv-tree-result-rel { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color: var(--cv-faint); font-size:10px; }
.cv-diff { width: 920px; max-width: 92vw; max-height: 76vh; display:flex; flex-direction:column; }
.cv-diff-body { overflow:auto; padding:8px 0 18px; font-family: ui-monospace, Consolas, monospace; font-size:11.5px; line-height:1.55; }
.cv-tool-view { padding:10px 14px; max-height:70vh; overflow:auto; }
.cv-tool-summary { font-size:12px; color: var(--cv-muted); margin-bottom:8px; }
.cv-tool-summary.is-bad { color:#f85149; }
.cv-tool-meta { margin-top:8px; font-size:10.5px; color:var(--cv-faint); }
.cv-diag-list { display:flex; flex-direction:column; gap:2px; }
.cv-diag-row { display:flex; gap:8px; padding:5px 6px; border-radius:5px; cursor:pointer; font-size:11.5px; align-items:flex-start; }
.cv-diag-row:hover { background: var(--cv-hover); }
.cv-diag-row.is-err { border-left:2px solid #f85149; }
.cv-diag-row.is-warn { border-left:2px solid #d29922; }
.cv-diag-sev { flex:0 0 52px; font-size:9.5px; font-weight:700; text-transform:uppercase; color:var(--cv-muted); }
.cv-diag-loc { flex:0 0 auto; max-width:38%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
  color:var(--cv-accent); font-family:ui-monospace,Consolas,monospace; font-size:10.5px; }
.cv-diag-msg { flex:1 1 auto; min-width:0; color:var(--cv-text); }
.cv-diag-other { flex:0 0 auto; color:var(--cv-faint); font-size:10px; }
.cv-stat-grid { display:flex; gap:8px; margin-bottom:10px; }
.cv-stat { flex:1; background:var(--cv-panel-2); border:1px solid var(--cv-border-soft); border-radius:6px; padding:8px;
  display:flex; flex-direction:column; }
.cv-stat-value { font-size:18px; font-weight:600; }
.cv-stat-label { font-size:10px; color:var(--cv-faint); text-transform:uppercase; letter-spacing:.4px; }
.cv-chip-row { display:flex; flex-wrap:wrap; gap:6px; margin:6px 0 10px; }
.cv-chip { background:var(--cv-panel-2); border:1px solid var(--cv-border); border-radius:999px; padding:2px 8px;
  font-size:10.5px; color:var(--cv-muted); cursor:pointer; }
.cv-chip:hover { border-color:var(--cv-accent); color:var(--cv-text); }
.cv-review-risk { display:flex; gap:8px; padding:5px 6px; border-bottom:1px solid var(--cv-border-soft); font-size:11.5px; }
.cv-risk-kind { flex:0 0 90px; color:var(--cv-muted); font-size:10px; text-transform:uppercase; }
.cv-risk-detail { flex:1 1 auto; min-width:0; }
.cv-diff-line { white-space:pre; padding:0 12px; }
.cv-diff-line.add { background: rgba(63,185,80,.13); }
.cv-diff-line.del { background: rgba(248,81,73,.13); }
.cv-diff-line.hunk { color: var(--cv-accent); background: var(--cv-panel-2); }
.cv-tool-view { overflow:auto; max-height:70vh; padding:8px 10px 16px; font-size:11.5px; }
.cv-flow-row { display:flex; gap:8px; align-items:baseline; padding:2px 6px; border-radius:4px; white-space:nowrap; }
.cv-flow-row:hover { background: var(--cv-hover); }
.cv-flow-branch { color: var(--cv-faint); font-size:10px; }
.cv-flow-name { font-family: ui-monospace, Consolas, monospace; color: var(--cv-text); }
.cv-flow-dup { color: var(--cv-faint); }
.cv-flow-link { color: var(--cv-accent); cursor:pointer; font-size:10.5px; text-decoration:none; }
.cv-flow-link:hover { text-decoration:underline; }
.cv-chip { border:1px solid var(--cv-border); border-radius:6px; padding:0 5px; font-size:9.5px; color:var(--cv-muted); }
.cv-chip-table { color: var(--cv-accent); border-color: var(--cv-accent-soft); }
.cv-audit-head { display:flex; gap:8px; align-items:baseline; margin:10px 2px 2px; padding-bottom:3px; border-bottom:1px solid var(--cv-border); }
.cv-audit-title { font-weight:600; }
.cv-audit-count { margin-left:auto; color: var(--cv-muted); font-size:10.5px; }
.cv-audit-row { display:flex; gap:8px; align-items:baseline; padding:2px 6px 2px 14px; border-radius:4px; }
.cv-audit-row:hover { background: var(--cv-hover); }
.cv-audit-item { font-family: ui-monospace, Consolas, monospace; }
.cv-audit-detail { color: var(--cv-muted); font-size:10.5px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:50%; }
.cv-audit-more { color: var(--cv-faint); padding:2px 14px; font-size:10.5px; }
.cv-git-diff { flex:0 0 auto; border:0; background:transparent; color: var(--cv-faint); cursor:pointer; font-size:11px; padding:0 3px; }
.cv-git-diff:hover { color: var(--cv-accent); }
.cv-type { max-height: 64vh; }
.cv-type-row { display:flex; align-items:center; gap:8px; padding:4px 10px; border-radius:5px; cursor:pointer; font-size:11.5px; }
.cv-type-row:hover { background: var(--cv-hover); }

.cv-edit { display:flex; flex:1 1 auto; min-width:0; min-height:0; height:100%; background: var(--cv-code-bg); }
.cv-edit-gutter { flex:0 0 auto; overflow:hidden; padding:10px 8px; text-align:right; color: var(--cv-faint); font-family: ui-monospace, Consolas, monospace; font-size:13px; line-height:1.6; background: var(--cv-panel); border-right:1px solid var(--cv-border); user-select:none; }
.cv-edit-ln { height:20.8px; }
.cv-root .cv-edit-area { flex:1 1 auto; min-width:0; min-height:120px; border:0; outline:0; resize:none; padding:10px 14px; background: var(--cv-code-bg) !important; color: var(--cv-text) !important; -webkit-text-fill-color: var(--cv-text); caret-color: var(--cv-text); font-family: ui-monospace, Consolas, monospace; font-size:13px; line-height:1.6; white-space:pre; overflow:auto; tab-size:2; }
.cv-git-head { display:flex; align-items:center; gap:8px; padding:6px 8px; }
.cv-git-branch { font-size:11.5px; color: var(--cv-muted); }
.cv-git-count { font-size:11px; color: var(--cv-faint); margin-left:auto; }
.cv-git-row { display:flex; align-items:center; gap:7px; padding:4px 8px; border-radius:6px; cursor:pointer; font-size:12px; }
.cv-git-row:hover { background: var(--cv-hover); }
.cv-git-row.is-compact { margin:6px 8px; padding:7px 8px; border:1px solid var(--cv-border-soft); border-radius:8px; background:var(--cv-panel-2); }
.cv-git-row.is-compact:hover { border-color:var(--cv-border); background:var(--cv-hover); }
.cv-git-status { flex:0 0 auto; width:19px; height:19px; display:flex; align-items:center; justify-content:center;
  text-align:center; font-size:9.5px; font-weight:700; border-radius:5px; background: var(--cv-panel-2); color: var(--cv-muted); }
.cv-git-status.st-M { color: #d29922; } .cv-git-status.st-A { color: #3fb950; } .cv-git-status.st-D { color: #f85149; } .cv-git-status.st-U { color: #58a6ff; }
.cv-git-name { flex:0 0 auto; max-width:45%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.cv-git-rel { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color: var(--cv-faint); font-size:10.5px; direction:rtl; text-align:left; }
.cv-git-time { flex:1 1 auto; color:var(--cv-muted); font-size:10.5px; font-variant-numeric:tabular-nums; }
.cv-git-delta { display:flex; align-items:center; gap:3px; flex:0 0 auto; }
.cv-git-add, .cv-git-del { padding:1px 4px; border-radius:4px; font-size:9.5px; font-weight:600; font-variant-numeric:tabular-nums; }
.cv-git-add { color:#3fb950; background:color-mix(in srgb, #3fb950 13%, transparent); }
.cv-git-del { color:#f85149; background:color-mix(in srgb, #f85149 13%, transparent); }
.cv-git-diff-link { display:inline-flex; align-items:center; justify-content:center; gap:3px; flex:0 0 auto;
  height:30px; min-width:62px; padding:0 10px;
  border:1px solid var(--cv-border-soft); border-radius:5px; background:transparent; color:var(--cv-muted);
  font:inherit; font-size:10.5px; cursor:pointer; touch-action:manipulation; }
.cv-git-diff-link:hover { color:var(--cv-text); border-color:var(--cv-border); background:var(--cv-panel); }
.cv-git-diff-arrow { font-size:13px; line-height:1; opacity:.65; }
.cv-git-latest { display:flex; align-items:baseline; gap:6px; margin:2px 8px 8px; padding:6px 8px;
  border:1px solid var(--cv-border-soft); border-radius:7px; background:var(--cv-panel-2); }
.cv-git-latest-label { flex:0 0 auto; color:var(--cv-faint); font-size:9.5px; }
.cv-git-latest-subject { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
  font-size:11px; color:var(--cv-text); }
.cv-git-history { margin-top:12px; padding-top:8px; border-top:1px solid var(--cv-border-soft); }
.cv-git-history-head { display:flex; align-items:center; justify-content:space-between; padding:0 8px 5px;
  font-size:10px; letter-spacing:.06em; text-transform:uppercase; color:var(--cv-faint); }
.cv-git-commit { display:flex; align-items:baseline; gap:7px; padding:5px 8px; border-radius:6px; cursor:pointer; }
.cv-git-commit:hover { background:var(--cv-hover); }
.cv-git-commit-hash { flex:0 0 auto; color:var(--cv-accent); font-family:ui-monospace,Consolas,monospace; font-size:10px; }
.cv-git-commit-subject { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:11.5px; }
.cv-git-commit-date { flex:0 0 auto; color:var(--cv-faint); font-size:9.5px; font-variant-numeric:tabular-nums; }

/* tooltip */
.cv-tip { position:fixed; z-index:40; max-width:520px; padding:9px 11px; border-radius:8px;
  background: var(--cv-panel-2); border:1px solid var(--cv-border); box-shadow: var(--cv-shadow);
  color: var(--cv-text); font-size:11.5px; pointer-events:none; }
.cv-tip-sig { font-family: ui-monospace, Consolas, monospace; font-size:11.5px; white-space:pre-wrap; }
.cv-tip-doc { margin-top:6px; color: var(--cv-muted); white-space:pre-wrap; }

.cv-root, .cv-root * { scrollbar-width: thin; scrollbar-color: transparent transparent; }
.cv-root *:hover { scrollbar-color: color-mix(in srgb, var(--cv-muted) 38%, transparent) transparent; }
.cv-root ::-webkit-scrollbar { width:7px; height:7px; }
.cv-root ::-webkit-scrollbar-thumb { background: transparent; border-radius:8px; border:2px solid transparent; background-clip: padding-box; }
.cv-root *:hover::-webkit-scrollbar-thumb { background: color-mix(in srgb, var(--cv-muted) 38%, transparent); background-clip: padding-box; }
.cv-root ::-webkit-scrollbar-thumb:hover { background: color-mix(in srgb, var(--cv-muted) 58%, transparent); background-clip: padding-box; }
.cv-root ::-webkit-scrollbar-track, .cv-root ::-webkit-scrollbar-corner { background: transparent; }
.cv-menu-mask { position:fixed; inset:0; z-index:60; }
.cv-menu { position:fixed; min-width:196px; padding:5px; background: var(--cv-panel); border:1px solid var(--cv-border); border-radius:8px; box-shadow: var(--cv-shadow); font-size:12px; }
.cv-menu-item { padding:6px 10px; border-radius:6px; cursor:pointer; color: var(--cv-text); white-space:nowrap; }
.cv-menu-item:hover { background: var(--cv-hover); }
.cv-menu-sep { height:1px; margin:4px 6px; background: var(--cv-border); }

/* ============================================================
   Modern theme overrides
   ============================================================ */

.cv-root.cv-dark {
  --cv-bg: #0b0e14;
  --cv-panel: #10141c;
  --cv-panel-2: #171c26;
  --cv-code-bg: #0b0e14;
  --cv-border: #232a37;
  --cv-border-soft: #1a202b;
  --cv-text: #e7ebf3;
  --cv-muted: #9aa6b8;
  --cv-faint: #68758a;
  --cv-accent: #7c9cff;
  --cv-accent-soft: rgba(124, 156, 255, .15);
  --cv-hover: rgba(255, 255, 255, .05);
  --cv-active: rgba(124, 156, 255, .12);
  --cv-shadow: 0 24px 64px rgba(0, 0, 0, .55);
  --cv-cur-line: rgba(124, 156, 255, .055);
}

.cv-root.cv-light {
  --cv-bg: #f7f8fc;
  --cv-panel: #ffffff;
  --cv-panel-2: #f0f3f9;
  --cv-code-bg: #ffffff;
  --cv-border: #e4e8f0;
  --cv-border-soft: #edf0f6;
  --cv-text: #1a1f2b;
  --cv-muted: #5c6879;
  --cv-faint: #94a0b2;
  --cv-accent: #3b6ce0;
  --cv-accent-soft: rgba(59, 108, 224, .10);
  --cv-active: rgba(59, 108, 224, .09);
  --cv-hover: rgba(18, 28, 45, .045);
  --cv-shadow: 0 24px 64px rgba(23, 32, 48, .18);
  --cv-cur-line: rgba(59, 108, 224, .05);
}

.cv-root { background: var(--cv-bg); }

.cv-root *::-webkit-scrollbar { width: 10px; height: 10px; }
.cv-root *::-webkit-scrollbar-track { background: transparent; }
.cv-root *::-webkit-scrollbar-thumb {
  background: var(--cv-border);
  border: 3px solid transparent;
  background-clip: content-box;
  border-radius: 999px;
}
.cv-root *::-webkit-scrollbar-thumb:hover { background: var(--cv-muted); background-clip: content-box; }

.cv-tab, .cv-row, .cv-icon-btn, .cv-palette-item, .cv-side-tab, .cv-ref-row,
.cv-git-row, .cv-api-row, .cv-out-row, .cv-tree-result, .cv-type-row {
  transition: background .12s ease, color .12s ease, border-color .12s ease;
}

/* header */
.cv-root .cv-head {
  height: 48px;
  padding: 0 14px;
  gap: 12px;
  background: linear-gradient(180deg, var(--cv-panel), color-mix(in srgb, var(--cv-panel) 88%, var(--cv-bg)));
  border-bottom: 1px solid var(--cv-border);
  backdrop-filter: blur(10px);
}
.cv-root .cv-brand { font-size: 13px; font-weight: 650; letter-spacing: .2px; gap: 9px; }
.cv-root .cv-brand-icon {
  width: 26px; height: 26px; border-radius: 8px;
  background: linear-gradient(135deg, var(--cv-accent), color-mix(in srgb, var(--cv-accent) 55%, #b78cff));
  color: #fff;
  box-shadow: 0 2px 10px var(--cv-accent-soft);
}
.cv-root .cv-root-chip {
  height: 26px; padding: 0 10px; border-radius: 999px;
  background: var(--cv-panel-2);
  border: 1px solid var(--cv-border-soft);
  font-size: 11px; color: var(--cv-muted);
}
.cv-root .cv-icon-btn {
  height: 28px; min-width: 28px; padding: 0 9px;
  border-radius: 8px; font-size: 11.5px; font-weight: 500;
}
.cv-root .cv-icon-btn:hover { background: var(--cv-panel-2); color: var(--cv-text); }
.cv-root .cv-icon-btn.is-on { background: var(--cv-accent-soft); color: var(--cv-accent); }

/* tabs */
.cv-root .cv-tabs {
  height: 40px; padding: 0 10px; gap: 2px;
  background: var(--cv-bg);
  border-bottom: 1px solid var(--cv-border-soft);
  align-items: flex-end;
}
.cv-root .cv-tab {
  height: 30px; padding: 0 12px; margin-bottom: 4px;
  border-radius: 9px 9px 0 0;
  border: 1px solid transparent;
  color: var(--cv-muted); font-size: 11.5px;
}
.cv-root .cv-tab:hover { background: var(--cv-hover); color: var(--cv-text); }
.cv-root .cv-tab.is-active {
  background: var(--cv-code-bg);
  border-color: var(--cv-border);
  border-bottom-color: var(--cv-code-bg);
  color: var(--cv-text);
  font-weight: 600;
  box-shadow: 0 -4px 14px rgba(0, 0, 0, .10);
}

/* tree */
.cv-root .cv-tree-pane { background: var(--cv-panel); border-right: 1px solid var(--cv-border); }
.cv-root .cv-tree-head {
  height: 36px; padding: 0 10px 0 14px;
  font-size: 10px; letter-spacing: .09em; color: var(--cv-faint);
}
.cv-root .cv-tree-filter {
  height: 24px; width: 104px; padding: 0 8px;
  border-radius: 7px; border: 1px solid var(--cv-border-soft);
  background: var(--cv-panel-2); color: var(--cv-text);
  font: inherit; font-size: 10.5px; outline: none;
}
.cv-root .cv-tree-filter:focus { border-color: var(--cv-accent); box-shadow: 0 0 0 2px var(--cv-accent-soft); }
.cv-root .cv-tree-clear { border:0; background:transparent; color: var(--cv-faint); cursor:pointer; font-size:13px; padding:0 2px; }
.cv-root .cv-tree-clear:hover { color: var(--cv-text); }
.cv-root .cv-tree-body { padding: 4px 6px 14px; }
.cv-root .cv-row {
  height: 28px; padding-right: 8px; margin: 1px 0;
  border-radius: 7px; font-size: 12.5px;
}
.cv-root .cv-row:hover { background: var(--cv-hover); }
.cv-root .cv-row.is-active {
  background: linear-gradient(90deg, var(--cv-accent-soft), transparent 85%);
  box-shadow: inset 2px 0 0 var(--cv-accent);
}
.cv-root .cv-row.is-active .cv-row-name { font-weight: 600; }
.cv-root .cv-tree-result { padding: 5px 8px; margin: 1px 0; border-radius: 7px; }
.cv-root .cv-tree-result:hover { background: var(--cv-hover); }

/* code */
.cv-root .cv-code-wrap { background: var(--cv-code-bg); }
.cv-root .cv-code { padding: 10px 0 36px; }
.cv-root .cv-line { min-height: 20px; }
.cv-root .cv-line:hover { background: var(--cv-hover); }
.cv-root .cv-line.is-current { background: var(--cv-cur-line); box-shadow: inset 2px 0 0 var(--cv-accent); }
.cv-root .cv-ln { width: 56px; padding-right: 14px; color: var(--cv-faint); font-size: 11px; opacity: .8; }
.cv-root .cv-src { padding-right: 32px; }
.cv-root .cv-bm { width: 14px; color: var(--cv-accent); }
.cv-root .cv-code-wrap { font-size: 12.6px; line-height: 20px; }

/* find bar */
.cv-root .cv-find {
  margin: 8px 10px 0;
  padding: 5px 8px;
  border-radius: 10px;
  background: var(--cv-panel);
  border: 1px solid var(--cv-border);
  box-shadow: 0 8px 24px rgba(0, 0, 0, .16);
}
.cv-root .cv-find-input { height: 26px; border-radius: 7px; background: var(--cv-panel-2); }
.cv-root .cv-find-btn { height: 24px; min-width: 24px; border-radius: 6px; }

/* side pane */
.cv-root .cv-side { background: var(--cv-panel); border-left: 1px solid var(--cv-border); }
.cv-root .cv-side-head {
  height: 38px; padding: 0 10px; gap: 4px;
  border-bottom: 1px solid var(--cv-border-soft);
  background: var(--cv-panel);
}
.cv-root .cv-side-tab {
  padding: 4px 10px; border-radius: 7px;
  font-size: 11px; color: var(--cv-muted); cursor: pointer;
}
.cv-root .cv-side-tab:hover { background: var(--cv-hover); color: var(--cv-text); }
.cv-root .cv-side-tab.is-active { background: var(--cv-panel-2); color: var(--cv-text); font-weight: 600; }
.cv-root .cv-side-section {
  margin: 10px 12px 4px; padding: 0;
  font-size: 9.5px; letter-spacing: .1em; color: var(--cv-faint);
}
.cv-root .cv-ref-file, .cv-root .cv-git-row, .cv-root .cv-api-row, .cv-root .cv-out-row, .cv-root .cv-type-row {
  border-radius: 7px; margin: 1px 6px; padding-left: 8px; padding-right: 8px;
}
.cv-root .cv-ref-row { margin: 0 6px; border-radius: 6px; padding-left: 18px; }
.cv-root .cv-ref-row:hover, .cv-root .cv-git-row:hover, .cv-root .cv-api-row:hover,
.cv-root .cv-out-row:hover, .cv-root .cv-type-row:hover { background: var(--cv-hover); }
.cv-root .cv-ref-summary {
  margin: 6px 8px 4px; padding: 5px 8px;
  border-radius: 8px; background: var(--cv-panel-2);
  font-size: 10px; display: flex; gap: 4px; align-items: center;
}
.cv-root .cv-ref-filter { padding: 1px 6px; border-radius: 5px; cursor: pointer; }
.cv-root .cv-ref-filter.is-on { background: var(--cv-accent-soft); color: var(--cv-accent); }
.cv-root .cv-kind {
  min-width: 22px; padding: 0 4px; height: 15px; line-height: 15px;
  border-radius: 4px; background: var(--cv-panel-2);
  font-size: 8.5px; letter-spacing: .02em; text-align: center;
}

/* status bar */
.cv-root .cv-status {
  height: 26px; padding: 0 12px;
  background: var(--cv-panel);
  border-top: 1px solid var(--cv-border-soft);
  font-size: 10.5px; color: var(--cv-faint);
}
.cv-root .cv-status-item { padding: 0 7px; }
.cv-root .cv-status-item + .cv-status-item { border-left: 1px solid var(--cv-border-soft); }

/* empty state */
.cv-root .cv-empty { padding: 60px 20px; gap: 12px; }
.cv-root .cv-empty-icon {
  width: 64px; height: 64px; border-radius: 20px;
  display: flex; align-items: center; justify-content: center;
  background: var(--cv-accent-soft); color: var(--cv-accent);
}
.cv-root .cv-empty-title { font-size: 14px; font-weight: 600; }
.cv-root .cv-empty-hint { font-size: 11.5px; color: var(--cv-muted); max-width: 380px; }

/* modals / palette */
.cv-root .cv-mask { background: rgba(3, 6, 12, .52); backdrop-filter: blur(5px); }
.cv-root .cv-palette {
  border-radius: 14px;
  border: 1px solid var(--cv-border);
  background: var(--cv-panel);
  box-shadow: var(--cv-shadow);
  overflow: hidden;
}
.cv-root .cv-palette-head {
  padding: 10px 12px;
  border-bottom: 1px solid var(--cv-border-soft);
  background: var(--cv-panel);
}
.cv-root .cv-palette-input {
  height: 34px; padding: 0 11px;
  border-radius: 9px;
  background: var(--cv-panel-2);
  border: 1px solid transparent;
  color: var(--cv-text); font-size: 12px;
}
.cv-root .cv-palette-input:focus { border-color: var(--cv-accent); box-shadow: 0 0 0 3px var(--cv-accent-soft); outline: none; }
.cv-root .cv-palette-list { padding: 6px; }
.cv-root .cv-palette-item {
  height: 32px; padding: 0 10px; border-radius: 8px; gap: 10px;
}
.cv-root .cv-palette-item.is-active {
  background: var(--cv-accent-soft);
  box-shadow: inset 2px 0 0 var(--cv-accent);
}
.cv-root .cv-search-status { padding: 6px 14px; font-size: 10px; color: var(--cv-faint); border-bottom: 1px solid var(--cv-border-soft); }

/* menu */
.cv-root .cv-menu {
  border-radius: 12px; padding: 6px;
  border: 1px solid var(--cv-border);
  background: var(--cv-panel);
  box-shadow: var(--cv-shadow);
  backdrop-filter: blur(8px);
}
.cv-root .cv-menu-item { border-radius: 7px; padding: 7px 10px; font-size: 12px; }
.cv-root .cv-menu-item:hover { background: var(--cv-accent-soft); color: var(--cv-text); }

/* toast */
.cv-root .cv-toast {
  border-radius: 999px; padding: 7px 14px;
  background: color-mix(in srgb, var(--cv-panel) 85%, #000);
  border: 1px solid var(--cv-border);
  box-shadow: var(--cv-shadow);
  font-size: 11.5px;
}

/* diff */
.cv-root .cv-diff-line.add { background: rgba(63, 185, 80, .14); }
.cv-root .cv-diff-line.del { background: rgba(248, 81, 73, .14); }
.cv-root .cv-diff-line.hunk { color: var(--cv-accent); background: var(--cv-panel-2); font-weight: 600; }

/* misc */
.cv-root .cv-primary-btn {
  height: 32px; padding: 0 16px; border-radius: 9px; border: 0;
  background: linear-gradient(135deg, var(--cv-accent), color-mix(in srgb, var(--cv-accent) 60%, #b78cff));
  color: #fff; font-weight: 600; cursor: pointer;
  box-shadow: 0 6px 18px var(--cv-accent-soft);
}
.cv-root .cv-msg { font-size: 11.5px; color: var(--cv-muted); padding: 10px 12px; }
.cv-root .cv-err { color: #f85149; }


/* polish */
.cv-root .cv-ln { border-right: 1px solid var(--cv-border-soft); }
.cv-root .cv-line.is-current .cv-ln { color: var(--cv-accent); }
.cv-root .cv-tab-x { border-radius: 6px; }
.cv-root .cv-tree-filter { width: 88px; }
.cv-root .cv-side-tab { font-size: 10.5px; padding: 4px 8px; }
.cv-root .cv-status { box-shadow: 0 -1px 0 var(--cv-border-soft); }

/* ============================================================
   Eye-comfort pass: low chroma, warm neutrals, quiet chrome
   ============================================================ */

.cv-root.cv-dark {
  --cv-bg: #16181c;
  --cv-panel: #1b1e23;
  --cv-panel-2: #22262c;
  --cv-code-bg: #16181c;
  --cv-border: #2a2f36;
  --cv-border-soft: #21252b;
  --cv-text: #c6ccd4;
  --cv-muted: #8f98a2;
  --cv-faint: #6d7681;
  --cv-accent: #8ea7c4;
  --cv-accent-soft: rgba(142, 167, 196, .13);
  --cv-hover: rgba(255, 255, 255, .035);
  --cv-active: rgba(142, 167, 196, .10);
  --cv-cur-line: rgba(255, 255, 255, .022);
  --cv-kw: #b3a2cd;
  --cv-typ: #c4ab80;
  --cv-str: #9fbb98;
  --cv-num: #c39480;
  --cv-cmt: #7e8894;
  --cv-ann: #9fb2c6;
  --cv-op: #a9b4c0;
  --cv-ident: #c6ccd4;
  --cv-shadow: 0 16px 40px rgba(0, 0, 0, .38);
}

.cv-root.cv-light {
  --cv-bg: #f6f4ef;
  --cv-panel: #fbf9f4;
  --cv-panel-2: #f0ece3;
  --cv-code-bg: #fbf9f4;
  --cv-border: #e3ded3;
  --cv-border-soft: #ece7dd;
  --cv-text: #30343a;
  --cv-muted: #646c76;
  --cv-faint: #8d949d;
  --cv-accent: #526f93;
  --cv-accent-soft: rgba(82, 111, 147, .09);
  --cv-active: rgba(82, 111, 147, .08);
  --cv-hover: rgba(40, 45, 52, .04);
  --cv-cur-line: rgba(82, 111, 147, .045);
  --cv-kw: #6d5892;
  --cv-typ: #875c26;
  --cv-str: #436c48;
  --cv-num: #8a4f38;
  --cv-cmt: #6d737b;
  --cv-ann: #4c6b8a;
  --cv-op: #5f6873;
  --cv-ident: #30343a;
  --cv-shadow: 0 16px 40px rgba(30, 35, 42, .12);
}

/* warm eye mode (default): lower blue, paper-like warmth */
.cv-root.cv-dark.cv-eye {
  --cv-bg: #191713;
  --cv-panel: #1e1b16;
  --cv-panel-2: #27231d;
  --cv-code-bg: #191713;
  --cv-border: #302a22;
  --cv-border-soft: #262119;
  --cv-text: #cac3b7;
  --cv-muted: #968e80;
  --cv-faint: #6f685c;
  --cv-accent: #a98f6c;
  --cv-accent-soft: rgba(169, 143, 108, .14);
  --cv-hover: rgba(255, 245, 225, .04);
  --cv-active: rgba(169, 143, 108, .11);
  --cv-cur-line: rgba(255, 240, 210, .028);
  --cv-kw: #b09ac0;
  --cv-typ: #c3a87a;
  --cv-str: #9db58f;
  --cv-num: #c08f78;
  --cv-cmt: #7f786c;
  --cv-ann: #9fb0c3;
  --cv-op: #a9a294;
  --cv-ident: #cac3b7;
}

.cv-root.cv-light.cv-eye {
  --cv-bg: #f4f0e6;
  --cv-panel: #faf7ef;
  --cv-panel-2: #efe9dc;
  --cv-code-bg: #fbf8f0;
  --cv-border: #e2dbcc;
  --cv-border-soft: #ebe5d9;
  --cv-text: #34312b;
  --cv-muted: #6b6457;
  --cv-faint: #918a7d;
  --cv-accent: #7a6a4f;
  --cv-accent-soft: rgba(122, 106, 79, .10);
  --cv-active: rgba(122, 106, 79, .08);
  --cv-hover: rgba(60, 52, 38, .04);
  --cv-cur-line: rgba(122, 106, 79, .04);
  --cv-kw: #6f5a8a;
  --cv-typ: #8a5f2a;
  --cv-str: #466b45;
  --cv-num: #8a4f38;
  --cv-cmt: #6f695d;
  --cv-ann: #4f6a86;
  --cv-op: #6a6358;
  --cv-ident: #34312b;
}

/* quieter chrome: no gradients, no blur, fewer shadows */
.cv-root .cv-head {
  height: 46px;
  background: var(--cv-panel);
  backdrop-filter: none;
  border-bottom: 1px solid var(--cv-border-soft);
}
.cv-root .cv-brand-icon {
  background: var(--cv-accent-soft);
  color: var(--cv-accent);
  box-shadow: none;
}
.cv-root .cv-icon-btn:hover { background: var(--cv-hover); }
.cv-root .cv-icon-btn.is-on { background: var(--cv-accent-soft); color: var(--cv-accent); }

.cv-root .cv-tabs { height: 38px; border-bottom: 1px solid var(--cv-border-soft); }
.cv-root .cv-tab { height: 29px; margin-bottom: 4px; border-radius: 8px 8px 0 0; }
.cv-root .cv-tab.is-active {
  background: var(--cv-code-bg);
  border-color: var(--cv-border-soft);
  border-bottom-color: var(--cv-code-bg);
  box-shadow: none;
  font-weight: 600;
}

.cv-root .cv-row { height: 27px; }
.cv-root .cv-row.is-active {
  background: var(--cv-panel-2);
  box-shadow: inset 2px 0 0 var(--cv-accent);
}
.cv-root .cv-tree-head { color: var(--cv-faint); }

.cv-root .cv-code-wrap { font-size: 13px; line-height: 20px; letter-spacing: .11px; }
.cv-root .cv-ln { border-right: 1px solid var(--cv-border-soft); opacity: .72; }
.cv-root .cv-line.is-current { box-shadow: none; }
.cv-root .cv-line.is-current .cv-ln { color: var(--cv-muted); opacity: .9; }

.cv-root .cv-side { border-left: 1px solid var(--cv-border-soft); }
.cv-root .cv-side-tab.is-active { background: var(--cv-panel-2); font-weight: 500; }
.cv-root .cv-status { color: var(--cv-faint); }

.cv-selection-pop { position:fixed; z-index:90; padding:2px; border-radius:7px;
  background:var(--cv-panel); border:1px solid var(--cv-border); box-shadow:var(--cv-shadow); }
.cv-selection-pop button { height:24px; padding:0 9px; border:0; border-radius:5px;
  background:var(--cv-accent); color:#fff; font:inherit; font-size:11px; cursor:pointer; }
.cv-selection-pop button:hover { filter:brightness(1.08); }
.cv-selection-pop-body { z-index:2147483647 !important; height:28px; padding:0 11px;
  border:0 !important; border-radius:6px; background:#1f6feb !important; color:#fff !important;
  font-family:inherit; font-size:11.5px; font-weight:600; cursor:pointer;
  text-shadow:0 1px 2px rgba(0,0,0,.35); box-shadow:0 8px 24px rgba(0,0,0,.35); }
.cv-selection-pop-body:hover { filter:brightness(1.08); }

.cv-root .cv-mask { background: rgba(10, 10, 10, .42); backdrop-filter: none; }
.cv-root .cv-palette {
  box-shadow: var(--cv-shadow);
  border-color: var(--cv-border);
  background: var(--cv-panel);
}
.cv-root .cv-palette-item.is-active {
  background: var(--cv-panel-2);
  box-shadow: inset 2px 0 0 var(--cv-accent);
}
.cv-root .cv-find { box-shadow: 0 4px 16px rgba(0, 0, 0, .10); }
.cv-root .cv-toast {
  background: var(--cv-panel);
  box-shadow: 0 8px 24px rgba(0, 0, 0, .18);
}

/* selection should be visible without glare */
.cv-root .cv-hit { background: rgba(169, 143, 108, .20) !important; }
.cv-root .cv-hit-active { background: rgba(169, 143, 108, .34) !important; }


/* header redesign */
.cv-root .cv-head { height: 54px; gap: 10px; padding: 0 14px; }
.cv-root .cv-project {
  display:flex; align-items:center; gap:8px; max-width:260px; height:32px; padding:0 10px;
  border-radius:9px; border:1px solid var(--cv-border-soft); background:var(--cv-panel-2);
  color:var(--cv-text); cursor:pointer; font:inherit; font-size:12px;
}
.cv-root .cv-project:hover { border-color: var(--cv-border); }
.cv-root .cv-project-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:600; }
.cv-root .cv-project-chev { color: var(--cv-faint); font-size:10px; }
.cv-root .cv-search-trigger {
  flex:0 1 520px; height:32px; display:flex; align-items:center; gap:9px; padding:0 10px;
  border-radius:9px; border:1px solid var(--cv-border-soft); background:var(--cv-bg);
  color:var(--cv-muted); cursor:pointer; font:inherit; text-align:left;
}
.cv-root .cv-search-trigger:hover { border-color: var(--cv-border); background: var(--cv-panel-2); }
.cv-root .cv-search-icon { font-size:14px; color: var(--cv-faint); }
.cv-root .cv-search-label { flex:1 1 auto; font-size:11.5px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.cv-root .cv-search-kbd {
  flex:0 0 auto; font-size:9.5px; color:var(--cv-faint);
  border:1px solid var(--cv-border-soft); border-radius:5px; padding:1px 5px; background:var(--cv-panel);
}
.cv-root .cv-action-btn {
  height:30px; padding:0 12px; border-radius:8px; border:1px solid var(--cv-border);
  background:var(--cv-panel-2); color:var(--cv-text); cursor:pointer; font:inherit;
  font-size:11.5px; font-weight:500;
}
.cv-root .cv-action-btn:hover { border-color: var(--cv-accent); }
.cv-root .cv-action-btn.primary { background: var(--cv-accent); color:#fff; border-color:transparent; }
.cv-root .cv-head-menu { min-width: 250px; }
.cv-root .cv-menu-hint { float:right; margin-left:28px; color:var(--cv-faint); font-size:10.5px; }
.cv-root .cv-menu-item.is-on { color: var(--cv-accent); }

/* modern document bar */
.cv-root .cv-tabs {
  position: relative;
  height: 46px; padding: 7px 10px;
  display: flex; align-items: center; gap: 8px;
  background: var(--cv-code-bg);
  border-bottom: 1px solid var(--cv-border-soft);
}
.cv-root .cv-tab-row { display:flex; align-items:center; gap:6px; flex:1 1 auto; min-width:0; overflow-x:auto; }
.cv-root .cv-tab-row::-webkit-scrollbar { height: 0; }
.cv-root .cv-tab {
  height: 30px; padding: 0 9px 0 10px; max-width: 240px;
  border-radius: 999px; border: 1px solid transparent;
  background: transparent; color: var(--cv-muted);
  display: flex; align-items: center; gap: 7px; font-size: 11.5px;
  cursor: pointer; flex: 0 0 auto;
}
.cv-root .cv-tab:hover { background: var(--cv-hover); color: var(--cv-text); }
.cv-root .cv-tab.is-active {
  background: var(--cv-panel-2); border-color: var(--cv-border-soft);
  color: var(--cv-text); font-weight: 600;
}
.cv-root .cv-tab-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.cv-root .cv-tab-x {
  width: 16px; height: 16px; border-radius: 50%;
  display:flex; align-items:center; justify-content:center;
  opacity: 0; transition: opacity .12s, background .12s;
}
.cv-root .cv-tab.is-active .cv-tab-x, .cv-root .cv-tab:hover .cv-tab-x { opacity: .7; }
.cv-root .cv-tab-x:hover { background: var(--cv-hover); opacity: 1; }
.cv-root .cv-tab-dirty { width:5px; height:5px; border-radius:50%; background: var(--cv-accent); }
.cv-root .cv-tab-switcher {
  flex:0 0 auto; height:30px; padding:0 11px; border-radius:999px;
  border:1px solid var(--cv-border-soft); background:var(--cv-panel);
  color:var(--cv-muted); cursor:pointer; font:inherit; font-size:10.5px;
  display:flex; align-items:center; gap:6px;
}
.cv-root .cv-tab-switcher:hover { border-color: var(--cv-border); color: var(--cv-text); }
.cv-root .cv-tab-mask { position:fixed; inset:0; z-index:65; }
.cv-root .cv-tab-menu {
  position:absolute; right:10px; top:42px; z-index:70;
  width:300px; max-height:52vh; overflow:auto;
  background:var(--cv-panel); border:1px solid var(--cv-border);
  border-radius:12px; box-shadow:var(--cv-shadow); padding:6px;
}
.cv-root .cv-tab-menu-item {
  display:flex; align-items:center; gap:8px;
  padding:6px 8px; border-radius:7px; cursor:pointer; font-size:11.5px;
}
.cv-root .cv-tab-menu-item:hover, .cv-root .cv-tab-menu-item.is-active { background: var(--cv-hover); }
.cv-root .cv-tab-menu-path {
  margin-left:auto; max-width:130px; overflow:hidden; text-overflow:ellipsis;
  white-space:nowrap; color:var(--cv-faint); font-size:9.5px;
}
`

/* ── icons ──────────────────────────────────────────────────────────────── */

function pathIcon(d, extra) {
  return h('path', { d, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round', ...extra })
}

function IconCode({ size = 16 }) {
  return h('svg', { className: 'cv-icon', width: size, height: size, viewBox: '0 0 16 16' },
    pathIcon('M5.6 3.4 2.2 8l3.4 4.6M10.4 3.4 13.8 8l-3.4 4.6'))
}

function IconChevron({ size = 12 }) {
  return h('svg', { className: 'cv-icon', width: size, height: size, viewBox: '0 0 16 16' },
    pathIcon('M6 3.5 10.5 8 6 12.5'))
}

function IconFolder({ open = false, size = 16 }) {
  if (open) {
    return h('svg', { className: 'cv-icon', width: size, height: size, viewBox: '0 0 16 16', style: { color: 'var(--cv-typ)' } },
      h('path', { d: 'M1.8 12.4 3.6 5.6h10.6l-1.8 6.8z', fill: 'currentColor', opacity: .9 }),
      h('path', { d: 'M1.8 5.2V3.4h4.2l1.3 1.5h5.1v1', fill: 'currentColor', opacity: .55 }))
  }
  return h('svg', { className: 'cv-icon', width: size, height: size, viewBox: '0 0 16 16', style: { color: 'var(--cv-typ)' } },
    h('path', { d: 'M1.8 3.6h4.1l1.3 1.5h7v7.3H1.8z', fill: 'currentColor', opacity: .9 }))
}

function IconFile({ ext, size = 16 }) {
  const colors = {
    java: '#e76f00', xml: '#8b949e', md: '#58a6ff', log: '#8b949e', yml: '#7ee787', yaml: '#7ee787',
    json: '#e3b341', properties: '#8b949e', sql: '#f0883e', sh: '#7ee787', ps1: '#58a6ff',
  }
  const color = colors[ext] || 'var(--cv-faint)'
  return h('svg', { className: 'cv-icon', width: size, height: size, viewBox: '0 0 16 16', style: { color } },
    h('path', { d: 'M3.6 1.6h5.2l3.6 3.6v9.2H3.6z', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinejoin: 'round' }),
    h('path', { d: 'M8.8 1.8v3.6h3.5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.1 }),
    ext === 'java' ? h('text', { x: 7.6, y: 12.4, 'text-anchor': 'middle', fontSize: 5.4, fontWeight: 700, fill: 'currentColor' }, 'J') : null)
}

function IconSearch({ size = 15 }) {
  return h('svg', { className: 'cv-icon', width: size, height: size, viewBox: '0 0 16 16' },    h('circle', { cx: 7, cy: 7, r: 4.2, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3 }),
    pathIcon('M10.2 10.2 13.5 13.5'))
}

function IconSettings({ size = 15 }) {
  return h('svg', { className: 'cv-icon', width: size, height: size, viewBox: '0 0 16 16' },
    h('circle', { cx: 8, cy: 8, r: 2.1, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3 }),
    h('path', {
      d: 'M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M12.4 3.6l-1.2 1.2M4.8 11.2l-1.2 1.2',
      fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round',
    }))
}

function IconChart({ size = 15 }) {
  return h('svg', { className: 'cv-icon', width: size, height: size, viewBox: '0 0 16 16' },
    h('path', { d: 'M2.5 13.5V9.2M6.2 13.5V5.6M9.9 13.5V7.4M13.6 13.5V2.8', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' }),
    h('path', { d: 'M1.8 13.8h12.6', fill: 'none', stroke: 'currentColor', strokeWidth: 1.1, opacity: .6 }))
}

function IconRefresh({ size = 15 }) {
  return h('svg', { className: 'cv-icon', width: size, height: size, viewBox: '0 0 16 16' },
    h('path', { d: 'M13 8a5 5 0 1 1-1.6-3.7', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
    h('path', { d: 'M13.2 2.4v3.4H9.8', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' }))
}

function IconOutline({ size = 15 }) {
  return h('svg', { className: 'cv-icon', width: size, height: size, viewBox: '0 0 16 16' },
    pathIcon('M3 4h10M3 8h7M3 12h9'))
}

function IconRefs({ size = 15 }) {
  return h('svg', { className: 'cv-icon', width: size, height: size, viewBox: '0 0 16 16' },
    pathIcon('M6.2 9.8 9.8 6.2M7 4.6 8.5 3.1a2.6 2.6 0 0 1 3.7 3.7L10.7 8.3M9 11.4l-1.5 1.5a2.6 2.6 0 0 1-3.7-3.7L5.3 7.7'))
}

function IconClose({ size = 13 }) {
  return h('svg', { className: 'cv-icon', width: size, height: size, viewBox: '0 0 16 16' },
    pathIcon('M4 4l8 8M12 4l-8 8'))
}

function IconBuilding({ size = 15 }) {
  return h('svg', { className: 'cv-icon', width: size, height: size, viewBox: '0 0 16 16' },
    h('circle', { cx: 8, cy: 8, r: 5.4, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeDasharray: '2.4 2.2' }))
}

/* ── components ─────────────────────────────────────────────────────────── */

function PanelIcon(props) {
  const size = (props && props.size) || 16
  return h('span', { style: { display: 'flex', alignItems: 'center', justifyContent: 'center' } }, h(IconCode, { size }))
}

function FileIcon({ path, open = false, size = 16 }) {
  if (open) return h(IconFolder, { open: false, size })
  return h(IconFile, { ext: extname(path), size })
}

function TreeRow({ entry, depth, open, active, gitStatus, onToggle, onOpen, onMenu }) {
  const left = 8 + depth * 12
  return h('div', {
    className: 'cv-row' + (active ? ' is-active' : '') + (gitStatus ? ' is-git-' + gitStatus : ''),
    style: { paddingLeft: left },
    title: entry.path,
    'data-path': entry.path,
    onClick: () => (entry.dir ? onToggle(entry) : onOpen(entry, true)),
    onContextMenu: event => { if (entry.dir) return; event.preventDefault(); onMenu(event, entry.path) },
    onDoubleClick: () => (entry.dir ? null : onOpen(entry, false)),
  }, [
    entry.dir
      ? h('span', { key: 'chev', className: 'cv-chevron' + (open ? ' is-open' : '') }, h(IconChevron))
      : h('span', { key: 'chev', className: 'cv-chevron' }),
    h('span', { key: 'icon', className: 'cv-file-icon' }, h(FileIcon, { path: entry.path, open: entry.dir && open })),
    h('span', { key: 'name', className: 'cv-row-name' }, entry.name),
    gitStatus ? h('span', { key: 'git', className: 'cv-git-badge st-' + gitStatus, title: 'Git ' + gitStatus }, gitStatus) : null,
  ])
}

function TreePane({ root, levels, expanded, active, error, loading, width, gitByPath, onToggle, onOpen, onRefresh, onCollapse, onResizeStart, onPick, onMenu, t }) {
  const [filter, setFilter] = React.useState('')
  const [results, setResults] = React.useState([])
  const [searching, setSearching] = React.useState(false)
  React.useEffect(() => {
    const term = filter.trim()
    if (!root || term === '') { setResults([]); setSearching(false); return }
    let cancelled = false
    setSearching(true)
    const timer = setTimeout(async () => {
      try {
        const listing = await api('/quick-open', { query: term, limit: 60 })
        if (!cancelled) setResults(listing.files || [])
      } catch { if (!cancelled) setResults([]) }
      finally { if (!cancelled) setSearching(false) }
    }, 160)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [root && root.path, filter])
  const entries = root ? (levels[root.path] || []) : []
  let content
  if (!root) content = h('div', { className: 'cv-tree-empty' }, [
    h('div', { key: 'hint' }, t('noRoot')),
    h('button', { key: 'pick', className: 'cv-primary-btn', onClick: onPick }, t('openFolder')),
  ])
  else if (error) content = h('div', { className: 'cv-msg cv-err' }, error)
  else if (filter.trim()) content = searching
    ? h('div', { className: 'cv-msg' }, t('loading'))
    : (results.length === 0
        ? h('div', { className: 'cv-msg' }, t('noResult'))
        : results.map(file => h('div', {
            key: file.path,
            className: 'cv-tree-result',
            title: file.path,
            onClick: () => { setFilter(''); onOpen({ path: file.path, name: file.name, dir: false }) },
          }, [
            h('span', { key: 'n', className: 'cv-tree-result-name' }, file.name),
            h('span', { key: 'r', className: 'cv-tree-result-rel' }, file.rel),
          ])))
  else if (entries.length === 0) content = h('div', { className: 'cv-msg' }, loading ? t('loading') : t('emptyHint'))
  else {
    content = []
    const renderLevel = (list, depth) => {
      for (const entry of list) {
        content.push(h(TreeRow, {
          onMenu,
          key: entry.path, entry, depth, open: expanded.has(entry.path), active: active === entry.path,
          gitStatus: !entry.dir ? gitByPath && gitByPath.get(entry.path) : '',
          onToggle, onOpen,
        }))
        if (entry.dir && expanded.has(entry.path)) renderLevel(levels[entry.path] || [], depth + 1)
      }
    }
    renderLevel(entries, 0)
  }
  return h('div', { className: 'cv-tree-pane', style: { width, maxWidth: 560 } }, [
    h('div', { key: 'head', className: 'cv-tree-head' }, [
      h('span', { key: 'label' }, t('project')),
      h('input', {
        key: 'filter',
        className: 'cv-tree-filter',
        value: filter,
        placeholder: '过滤文件',
        onChange: event => setFilter(event.target.value),
      }),
      filter ? h('button', { key: 'clear', className: 'cv-tree-clear', title: '清除过滤', onClick: () => setFilter('') }, '×') : null,
      h('span', { key: 'spacer', className: 'cv-head-spacer' }),
      h('button', { key: 'refresh', className: 'cv-icon-btn', title: t('refresh'), onClick: onRefresh }, h(IconRefresh, { size: 13 })),
      h('button', { key: 'collapse', className: 'cv-icon-btn', title: t('collapse'), onClick: onCollapse }, h(IconChevron, { size: 11 })),
    ]),
    h('div', { key: 'body', className: 'cv-tree-body' }, content),
    h('div', { key: 'resize', className: 'cv-resizer', style: { position: 'absolute', right: -2, top: 0, bottom: 0 }, onMouseDown: onResizeStart }),
  ])
}

async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch { /* fall through */ }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.left = '-9999px'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch { return false }
}

function FileMenu({ menu, onClose, onCopy, onCloseTab, onCloseOthers }) {
  const item = (key, label, run) => h('div', { key, className: 'cv-menu-item', onClick: () => { run(); onClose() } }, label)
  return h('div', {
    className: 'cv-menu-mask',
    onMouseDown: event => { if (event.target === event.currentTarget) onClose() },
    onContextMenu: event => event.preventDefault(),
  }, h('div', { className: 'cv-menu', style: { left: menu.x + 'px', top: menu.y + 'px' } }, [
    item('name', '复制文件名', () => onCopy(menu.path, 'name')),
    item('rel', '复制相对路径', () => onCopy(menu.path, 'rel')),
    item('abs', '复制绝对路径', () => onCopy(menu.path, 'abs')),
    item('content', '复制文件内容', () => onCopy(menu.path, 'content')),
    item('quote', '复制为对话引用', () => onCopy(menu.path, 'quote')),
    menu.open ? h('div', { key: 'sep', className: 'cv-menu-sep' }) : null,
    menu.open ? item('close', '关闭标签', () => onCloseTab(menu.path)) : null,
    menu.open ? item('others', '关闭其他标签', () => onCloseOthers(menu.path)) : null,
  ]))
}

function HeaderMenu({ menu, items, onClose }) {
  return h('div', { className: 'cv-menu-mask', onMouseDown: event => { if (event.target === event.currentTarget) onClose() }, onContextMenu: event => event.preventDefault() },
    h('div', { className: 'cv-menu cv-head-menu', style: { left: menu.x + 'px', top: menu.y + 'px' } }, items.map((item, index) => (
      item.sep ? h('div', { key: 'sep' + index, className: 'cv-menu-sep' })
        : h('div', { key: 'item' + index, className: 'cv-menu-item' + (item.active ? ' is-on' : ''), onClick: () => { onClose(); item.run() } }, [
            h('span', { key: 'n' }, item.label),
            item.hint ? h('span', { key: 'h', className: 'cv-menu-hint' }, item.hint) : null,
          ])
    ))))
}

function TabBar({ tabs, active, onSelect, onClose, onMenu }) {
  const [menuOpen, setMenuOpen] = React.useState(false)
  const item = tab => h('div', {
    key: tab.path,
    className: 'cv-tab' + (tab.path === active ? ' is-active' : ''),
    title: tab.path,
    onClick: () => { onSelect(tab.path); setMenuOpen(false) },
    onContextMenu: event => { event.preventDefault(); onMenu(event, tab.path) },
    onAuxClick: event => { if (event.button === 1) onClose(tab.path) },
  }, [
    h('span', { key: 'icon', className: 'cv-file-icon' }, h(IconFile, { ext: extname(tab.path), size: 13 })),
    h('span', { key: 'name', className: 'cv-tab-name', style: tab.preview ? { fontStyle: 'italic' } : undefined }, tab.name),
    tab.editing ? h('span', { key: 'dirty', className: 'cv-tab-dirty' }, '') : null,
    h('span', { key: 'x', className: 'cv-tab-x', title: 'Close', onClick: event => { event.stopPropagation(); onClose(tab.path) } }, h(IconClose, { size: 11 })),
  ])
  return h('div', { className: 'cv-tabs' }, [
    h('div', { key: 'row', className: 'cv-tab-row' }, tabs.map(item)),
    tabs.length > 1 ? h('button', { key: 'switch', className: 'cv-tab-switcher', title: '所有打开的文件', onClick: () => setMenuOpen(value => !value) }, ['⌄', h('span', { key: 'n' }, String(tabs.length))]) : null,
    menuOpen ? h('div', { key: 'mask', className: 'cv-tab-mask', onMouseDown: event => { if (event.target === event.currentTarget) setMenuOpen(false) } },
      h('div', { className: 'cv-tab-menu' }, tabs.map(tab => h('div', {
        key: tab.path,
        className: 'cv-tab-menu-item' + (tab.path === active ? ' is-active' : ''),
        onClick: () => { onSelect(tab.path); setMenuOpen(false) },
      }, [
        h('span', { key: 'i', className: 'cv-file-icon' }, h(IconFile, { ext: extname(tab.path), size: 13 })),
        h('span', { key: 'n', className: 'cv-tab-name' }, tab.name),
        h('span', { key: 'p', className: 'cv-tab-menu-path' }, tab.path),
        h('span', { key: 'x', className: 'cv-tab-x', onClick: event => { event.stopPropagation(); onClose(tab.path) } }, h(IconClose, { size: 11 })),
      ])))) : null,
  ])
}

function Breadcrumbs({ crumbs, onJump }) {
  const parts = []
  crumbs.forEach((crumb, index) => {
    if (index > 0) parts.push(h('span', { key: 'sep' + index, className: 'cv-crumb-sep' }, '/'))
    parts.push(h('span', { key: 'c' + index, className: 'cv-crumb', onClick: () => onJump(crumb.line) }, crumb.label))
  })
  return h('div', { className: 'cv-bread' }, parts)
}

const CodeLine = React.memo(function CodeLine({ tokens, lineNumber, current, flash, bookmarked, hits, activeCol, foldable, collapsed, onToggleFold, onTokenClick, onTokenHover }) {
  const pieces = []
  const push = (token, text, interactive) => {
    if (!text) return
    pieces.push(h('span', {
      key: pieces.length,
      className: 'cv-t-' + token.cls + (interactive ? ' cv-t-id' : '') + (token.hit ? ' cv-hit' : '') + (token.hitActive ? ' cv-hit-active' : ''),
      onMouseMove: interactive ? event => onTokenHover(lineNumber, token.col, event) : undefined,
      onMouseLeave: interactive ? () => onTokenHover(null, 0, null) : undefined,
      onClick: interactive ? event => onTokenClick(lineNumber, token.col, event) : undefined,
    }, text))
  }
  const ranges = Array.isArray(hits) ? hits : []
  for (const token of tokens) {
    const start = token.col
    const end = token.col + token.v.length
    const overlaps = ranges.filter(range => range.start < end && range.end > start).sort((a, b) => a.start - b.start)
    if (!overlaps.length) {
      push(token, token.v, token.interactive === true || token.cls === 'id' || token.cls === 'typ')
      continue
    }
    let cursor = start
    for (const range of overlaps) {
      const from = Math.max(range.start, start)
      const to = Math.min(range.end, end)
      if (from > cursor) push({ ...token, hit: false }, token.v.slice(cursor - start, from - start), false)
      if (to > from) push({ ...token, hit: true, hitActive: range.start === activeCol }, token.v.slice(from - start, to - start), false)
      cursor = Math.max(cursor, to)
    }
    if (cursor < end) push({ ...token, hit: false }, token.v.slice(cursor - start), false)
  }
  const spans = pieces.length ? pieces : ' '
  return h('div', {
    className: 'cv-line' + (current ? ' is-current' : '') + (flash ? ' is-flash' : '') + (bookmarked ? ' is-bookmarked' : ''),
    'data-line': lineNumber,
  }, [
h('span', { key: 'bm', className: 'cv-bm' }, bookmarked ? '●' : ''),
    h('span', {
      key: 'fold',
      className: 'cv-fold' + (foldable ? (collapsed ? ' is-closed' : ' is-open') : ' is-empty'),
      onClick: foldable ? event => { event.stopPropagation(); onToggleFold() } : undefined,
    }, foldable ? (collapsed ? '▸' : '▾') : ''),
    h('span', { key: 'ln', className: 'cv-ln' }, lineNumber),
    h('span', { key: 'src', className: 'cv-src' }, spans),
  ])
})

function EmptyPane({ t }) {
  return h('div', { className: 'cv-empty' }, [
    h('div', { key: 'icon', className: 'cv-empty-icon' }, h(IconCode, { size: 46 })),
    h('div', { key: 'title', className: 'cv-empty-title' }, t('emptyTitle')),
    h('div', { key: 'hint', className: 'cv-empty-hint' }, t('emptyHint')),
    h('div', { key: 'keys', className: 'cv-keys' }, t('emptyKeys').map(([key, label]) => h('span', { key, className: 'cv-key' },
      h('kbd', { className: 'cv-kbd' }, key), label))),
  ])
}

function StatusBar({ activeTab, cursor, index, toast, sideOpen, onToggleSide, onRefresh, hasRoot, engine, onToggleEngine, t }) {
  const ready = index && index.state === 'ready'
  const building = index && index.state === 'building'
  const percent = index && index.total > 0 ? Math.min(99, Math.round((index.done / index.total) * 100)) : 0
  const phase = index && index.phase === 'xml' ? t('indexPhaseXml') : index && index.phase === 'config' ? t('indexPhaseConfig') : ''
  const elapsed = index && index.elapsedMs ? (index.elapsedMs / 1000).toFixed(1) + 's' : ''
  const indexText = !hasRoot
    ? ''
    : (index
        ? (ready
            ? t('indexReady') + ' \u00b7 ' + (index.stats ? index.stats.types : 0) + ' ' + t('symbols')
              + (index.needsFullReparse ? ' \u00b7 ' + t('indexPendingFull') : '')
            : building
              ? t('indexBuilding') + (index.full ? ' (' + t('indexFull') + ')' : '') + ' ' + index.done + '/' + index.total
                + ' \u00b7 ' + percent + '%' + (phase ? ' \u00b7 ' + phase : '') + (elapsed ? ' \u00b7 ' + elapsed : '')
              : t('indexIdle'))
        : '')
  return h('div', { className: 'cv-status' }, [
    h('span', { key: 'path', className: 'cv-status-item cv-status-path', title: activeTab ? activeTab.path : '' },
      activeTab ? activeTab.name : ''),
    activeTab && activeTab.totalLines ? h('span', { key: 'lines', className: 'cv-status-item' }, activeTab.totalLines + ' ' + t('lines')) : null,
    activeTab && activeTab.encoding ? h('span', { key: 'enc', className: 'cv-status-item' }, activeTab.encoding) : null,
    h('span', { key: 'spacer', className: 'cv-head-spacer' }),
    h('span', { key: 'pos', className: 'cv-status-item' }, 'Ln ' + cursor.line + ', Col ' + cursor.col),
    h('span', { key: 'toast', className: 'cv-status-item' }, toast || ''),
    h('button', {
      key: 'engine',
      className: 'cv-icon-btn' + (engine === 'javac' ? ' is-on' : ''),
      title: engine === 'javac' ? '精确引擎（javac）：重载/泛型/精确引用' : '名称级索引：快，但重载与泛型为近似',
      onClick: onToggleEngine,
    }, engine === 'javac' ? '精确' : '名称'),
    h('span', { key: 'index', className: 'cv-status-item', title: indexText }, [
      h('span', { key: 'dot', className: 'cv-dot ' + (ready ? 'is-ready' : 'is-building') }),
      h('span', { key: 'text' }, indexText),
    ]),
  ])
}

function SidePane({ tab, outline, references, calls, git, history, endpoints, currentFile, onJump, onJumpRef, onSelectTab, onOpenGitFile, onRefreshGit, onOpenEndpoint, onRefreshEndpoints, onCopyCurl, onOpenDiff, onOpenCommit, t }) {
  const [apiFilter, setApiFilter] = React.useState('')
  const [refFilter, setRefFilter] = React.useState('all')
  const [outlineFilter, setOutlineFilter] = React.useState('')
  const [callTree, setCallTree] = React.useState({})

  const callKey = (item, direction) => direction + ':' + item.path + ':' + item.line + ':' + (item.col || 1)

  const toggleCall = React.useCallback(async (item, direction) => {
    const key = callKey(item, direction)
    const current = callTree[key]
    if (current && current.expanded) {
      setCallTree(previous => ({ ...previous, [key]: { ...current, expanded: false } }))
      return
    }
    if (current && current.items) {
      setCallTree(previous => ({ ...previous, [key]: { ...current, expanded: true } }))
      return
    }
    setCallTree(previous => ({ ...previous, [key]: { expanded: true, loading: true, items: [] } }))
    try {
      const result = await api(direction === 'callers' ? '/callers' : '/callees', { path: item.path, line: item.line, column: item.col || 1 })
      setCallTree(previous => ({ ...previous, [key]: { expanded: true, loading: false, items: result.locations || [] } }))
    } catch {
      setCallTree(previous => ({ ...previous, [key]: { expanded: true, loading: false, items: [], error: true } }))
    }
  }, [callTree])
  const refGroups = references ? references.groups.map(group => ({ ...group, matches: group.matches.filter(match => refFilter === 'all' || match.access === refFilter) })).filter(group => group.matches.length > 0) : []
  let body
  if (tab === 'api') {
    const allItems = (endpoints && endpoints.items) || []
    const apiNeedle = apiFilter.trim().toLowerCase()
    const items = apiNeedle
      ? allItems.filter(item => (item.path + ' ' + item.controller + ' ' + item.name + ' ' + item.method).toLowerCase().includes(apiNeedle))
      : allItems
    body = endpoints && endpoints.loading
      ? h('div', { className: 'cv-msg' }, t('loading'))
      : endpoints && endpoints.error
        ? h('div', { className: 'cv-msg cv-err' }, endpoints.error)
        : h('div', null, [
            h('div', { key: 'head', className: 'cv-git-head' }, [
              h('span', { key: 'count', className: 'cv-git-count' }, items.length + ' 个 Spring 接口'),
              h('button', { key: 'refresh', className: 'cv-icon-btn', title: t('refresh'), onClick: () => onRefreshEndpoints() }, '↻'),
              h('input', {
                key: 'filter',
                className: 'cv-api-filter',
                value: apiFilter,
                placeholder: '过滤路径 / 控制器 / 参数',
                onChange: event => setApiFilter(event.target.value),
              }),
            ]),
            items.length === 0
              ? h('div', { key: 'none', className: 'cv-msg' }, '未找到 Spring 接口')
              : items.slice(0, 300).map((item, index) => h('div', {
                  key: index,
                  className: 'cv-api-row',
                  title: item.method + ' ' + item.path,
                  onClick: () => onOpenEndpoint(item),
                }, [
                  h('span', { key: 'm', className: 'cv-api-method m-' + item.method.toLowerCase() }, item.method),
                  h('span', { key: 'p', className: 'cv-api-path' }, item.path),
                  h('span', { key: 'c', className: 'cv-api-controller' }, item.controller + '.' + item.name),
                  h('span', { key: 'd', className: 'cv-api-detail' }, (() => {
                    const parts = []
                    if (item.bodyType) parts.push('body ' + String(item.bodyType).split('<')[0])
                    const query = (item.params || []).filter(param => param.in !== 'body').map(param => param.name)
                    if (query.length) parts.push(query.slice(0, 3).join(',') + (query.length > 3 ? '…' : ''))
                    return parts.join(' · ')
                  })()),
                  h('button', {
                    key: 'copy',
                    className: 'cv-api-copy',
                    title: '复制 cURL',
                    onClick: event => { event.stopPropagation(); onCopyCurl(item) },
                  }, '⧉'),
                ])),
          ])
  } else if (tab === 'diff') {
    const allFiles = (git && git.files) || []
    const currentFiles = currentFile && !(git && git.fallback)
      ? allFiles.filter(file => file.path === currentFile)
      : []
    // Keep the change view useful when the current file is clean: show the
    // repository's other changes instead of reducing the panel to history only.
    const files = currentFiles.length > 0 ? currentFiles : allFiles
    const currentClear = currentFiles.length === 0 && allFiles.length > 0 && Boolean(currentFile) && !(git && git.fallback)
    body = git && git.loading
      ? h('div', { className: 'cv-msg' }, t('loading'))
      : git && git.error
        ? h('div', { className: 'cv-msg cv-err' }, git.error)
        : !git || !git.repo
          ? h('div', { className: 'cv-msg' }, '未检测到 Git 仓库')
          : h('div', null, [
              h('div', { key: 'head', className: 'cv-git-head' }, [
                h('span', { key: 'branch', className: 'cv-git-branch' }, git.branch || 'HEAD'),
                h('span', { key: 'repo', className: 'cv-git-branch', title: git.repo }, git.repo),
                h('span', { key: 'at', className: 'cv-git-count' }, git.at ? new Date(git.at).toLocaleTimeString() : ''),
                h('span', { key: 'count', className: 'cv-git-count' }, files.length + ' 个变更'),
                h('button', { key: 'refresh', className: 'cv-icon-btn', title: t('refresh'), onClick: () => onRefreshGit() }, '↻'),
              ]),
              history && history.commits && history.commits[0]
                ? h('div', { key: 'latest', className: 'cv-git-latest' }, [
                    h('span', { key: 'label', className: 'cv-git-latest-label' }, '最近提交'),
                    h('span', { key: 'hash', className: 'cv-git-commit-hash' }, history.commits[0].short),
                    h('span', { key: 'subject', className: 'cv-git-latest-subject', title: history.commits[0].subject }, history.commits[0].subject),
                    h('span', { key: 'date', className: 'cv-git-commit-date' }, formatGitTime(new Date(history.commits[0].date).getTime())),
                  ])
                : null,
              currentClear
                ? h('div', { key: 'current-clear', className: 'cv-msg' }, '当前文件无未提交变更，显示当前仓库其他变更')
                : null,
              files.length === 0
                ? h('div', { key: 'none', className: 'cv-msg' },
                    allFiles.length > 0 ? '当前文件无变更' : '工作区无未提交变更')
                : files.map((file, index) => {
                    const compact = files.length === 1 || (currentFile && file.path === currentFile)
                    return h('div', {
                      key: file.path,
                      className: 'cv-git-row' + (compact ? ' is-compact' : ''),
                      title: file.path,
                      onClick: () => onOpenGitFile(file),
                    }, [
                      h('span', { key: 'st', className: 'cv-git-status st-' + file.status }, file.status),
                      compact
                        ? h('span', { key: 'current', className: 'cv-git-time' }, formatGitTime(file.mtime) || '当前文件')
                        : h('span', { key: 'name', className: 'cv-git-name' }, String(file.rel).split('/').pop()),
                      compact ? null : h('span', { key: 'rel', className: 'cv-git-rel' }, file.rel),
                      file.added || file.removed
                        ? h('span', { key: 'delta', className: 'cv-git-delta' }, [
                            file.added ? h('span', { key: 'a', className: 'cv-git-add' }, '+' + file.added) : null,
                            file.removed ? h('span', { key: 'd', className: 'cv-git-del' }, '-' + file.removed) : null,
                          ])
                        : null,
                      h('button', {
                        key: 'diff',
                        className: 'cv-git-diff-link',
                        title: '查看差异',
                        'aria-label': '查看差异',
                        onClick: event => { event.stopPropagation(); onOpenDiff(file) },
                      }, '差异', h('span', { key: 'arrow', className: 'cv-git-diff-arrow' }, '›')),
                    ])
                  }),
              h('div', { key: 'history', className: 'cv-git-history' }, [
                h('div', { key: 'h', className: 'cv-git-history-head' }, [
                  h('span', { key: 'label' }, '提交历史'),
                  h('span', { key: 'count' }, history && history.commits ? history.commits.length : 0),
                ]),
                history && history.loading
                  ? h('div', { key: 'loading', className: 'cv-msg' }, t('loading'))
                  : history && history.error
                    ? h('div', { key: 'error', className: 'cv-msg cv-err' }, history.error)
                    : !history || !history.commits || history.commits.length === 0
                      ? h('div', { key: 'empty', className: 'cv-msg' }, '暂无提交历史')
                      : history.commits.map(commit => h('div', {
                          key: commit.hash,
                          className: 'cv-git-commit',
                          title: commit.hash + '\n' + commit.author + '\n' + commit.subject,
                          onClick: () => onOpenCommit(commit),
                        }, [
                          h('span', { key: 'hash', className: 'cv-git-commit-hash' }, commit.short),
                          h('span', { key: 'subject', className: 'cv-git-commit-subject' }, commit.subject),
                          h('span', { key: 'date', className: 'cv-git-commit-date' }, formatGitTime(new Date(commit.date).getTime())),
                        ])),
              ]),
            ])
  } else if (tab === 'calls') {
    const renderCalls = (list, direction, depth = 0) => list.map((item, index) => {
      const key = callKey(item, direction)
      const entry = callTree[key]
      const expandable = Boolean(item.path && item.line) && depth < 4
      return h('div', { key: key + ':' + index }, [
        h('div', {
          className: 'cv-out-row',
          style: { paddingLeft: 8 + depth * 14 },
          title: item.path + ':' + item.line,
          onClick: () => onJumpRef(item.path, item.line),
        }, [
          h('span', {
            key: 'tg',
            className: 'cv-call-toggle' + (expandable ? '' : ' is-empty'),
            onClick: expandable ? event => { event.stopPropagation(); void toggleCall(item, direction) } : undefined,
          }, expandable ? (entry && entry.expanded ? '▾' : '▸') : ''),
          h('span', { key: 'k', className: 'cv-kind k-' + item.kind }, String(item.kind || 'method').slice(0, 4)),
          h('span', { key: 'n' }, item.name),
          h('span', { key: 'p', className: 'cv-call-path' }, item.path ? String(item.path).split(/[\\/]/).pop() : ''),
        ]),
        entry && entry.expanded
          ? (entry.loading
              ? h('div', { key: 'l', className: 'cv-msg' }, t('loading'))
              : (entry.items || []).length === 0
                ? h('div', { key: 'n', className: 'cv-msg' }, '—')
                : renderCalls(entry.items, direction, depth + 1))
          : null,
      ])
    })
    const section = (title, list, keyPrefix, direction) => h('div', { key: keyPrefix }, [
      h('div', { key: 'title', className: 'cv-side-section' }, title),
      list.length === 0 ? h('div', { key: 'none', className: 'cv-msg' }, '—') : renderCalls(list, direction),
    ])
    body = calls
      ? h('div', null, [section('调用者', calls.callers || [], 'callers', 'callers'), section('被调用', calls.callees || [], 'callees', 'callees')])
      : h('div', { className: 'cv-msg' }, t('loading'))
  } else if (tab === 'outline') {
    const needle = outlineFilter.trim().toLowerCase()
    const matches = text => !needle || String(text || '').toLowerCase().includes(needle)
    body = outline && outline.error
      ? h('div', { className: 'cv-msg cv-err' }, t('failed'))
      : outline
        ? h('div', null, [
            h('input', {
              key: 'filter',
              className: 'cv-side-filter',
              value: outlineFilter,
              placeholder: '过滤大纲…',
              onChange: event => setOutlineFilter(event.target.value),
            }),
            ...(outline.types || []).map(type => {
              const children = (type.children || []).filter(member => matches(member.name) || matches(type.name))
              if (!matches(type.name) && !matches(type.fqn) && children.length === 0) return null
              return h('div', { key: type.fqn }, [
                h('div', { key: 't', className: 'cv-out-row', onClick: () => onJump(type.line) }, [
                  h('span', { key: 'k', className: 'cv-kind k-' + type.kind }, type.kind.slice(0, 4)),
                  h('span', { key: 'n' }, type.name),
                ]),
                ...children.map(member => h('div', {
                  key: member.name + ':' + member.line,
                  className: 'cv-out-row',
                  style: { paddingLeft: 26 },
                  onClick: () => onJump(member.line),
                }, [
                  h('span', { key: 'k', className: 'cv-kind k-' + member.kind }, member.kind.slice(0, 4)),
                  h('span', { key: 'n' }, member.name),
                ])),
              ])
            }),
          ])
        : h('div', { className: 'cv-msg' }, t('loading'))
  } else {
    body = references
      ? (refGroups.length === 0
          ? h('div', { className: 'cv-msg' }, t('noReferences'))
          : h('div', null, [
              references.counts ? h('div', { key: 'summary', className: 'cv-ref-summary' }, [
                h('span', { key: 'all', className: 'cv-ref-filter' + (refFilter === 'all' ? ' is-on' : ''), onClick: () => setRefFilter('all') }, '全部'),
                h('span', { key: 'r', className: 'cv-ref-filter' + (refFilter === 'read' ? ' is-on' : ''), onClick: () => setRefFilter('read') }, 'R ' + (references.counts.read || 0)),
                h('span', { key: 'w', className: 'cv-ref-filter' + (refFilter === 'write' ? ' is-on' : ''), onClick: () => setRefFilter('write') }, 'W ' + (references.counts.write || 0)),
                h('span', { key: 'd', className: 'cv-ref-filter' + (refFilter === 'declaration' ? ' is-on' : ''), onClick: () => setRefFilter('declaration') }, 'D ' + (references.counts.declaration || 0)),
              ] ) : null,
              ...refGroups.map(group => h('div', { key: group.path, className: 'cv-ref-group' }, [
              h('div', { key: 'f', className: 'cv-ref-file', title: group.path }, [
                h('span', { key: 'icon', className: 'cv-file-icon' }, h(IconFile, { ext: extname(group.path), size: 13 })),
                h('span', { key: 'name', className: 'cv-ref-file-name' }, group.name),
                h('span', { key: 'count', className: 'cv-ref-count' }, group.matches.length),
              ]),
              group.matches.map((match, index) => h('div', {
                key: index,
                className: 'cv-ref-row' + (match.inComment ? ' is-comment' : ''),
                title: match.preview,
                onClick: () => onJumpRef(group.path, match.line),
              }, [
                h('span', { key: 'line', className: 'cv-ref-line' }, 'L' + match.line),
                match.access && match.access !== 'comment' ? h('span', { key: 'a', className: 'cv-ref-access a-' + match.access }, match.access === 'write' ? 'W' : match.access === 'declaration' ? 'D' : match.access === 'call' ? 'C' : 'R') : null,
                h('span', { key: 'p', className: 'cv-ref-preview' }, match.preview),
              ])),
            ]))]))
      : h('div', { className: 'cv-msg' }, t('noReferences'))
  }
  return h('div', { className: 'cv-side' }, [
    h('div', { key: 'head', className: 'cv-side-head' }, [
      h('span', { key: 'o', className: 'cv-side-tab' + (tab === 'outline' ? ' is-active' : ''), onClick: () => onSelectTab('outline') }, t('outline')),
      h('span', { key: 'r', className: 'cv-side-tab' + (tab === 'refs' ? ' is-active' : ''), onClick: () => onSelectTab('refs') }, t('references')),
      h('span', { key: 'c', className: 'cv-side-tab' + (tab === 'calls' ? ' is-active' : ''), onClick: () => onSelectTab('calls') }, '调用'),
      h('span', { key: 'd', className: 'cv-side-tab' + (tab === 'diff' ? ' is-active' : ''), onClick: () => onSelectTab('diff') }, '变更'),
      h('span', { key: 'a', className: 'cv-side-tab' + (tab === 'api' ? ' is-active' : ''), onClick: () => onSelectTab('api') }, '接口'),
    ]),
    h('div', { key: 'body', className: 'cv-side-body' }, body),
  ])
}

/* ── page ───────────────────────────────────────────────────────────────── */

function useTheme() {
  const [theme, setTheme] = React.useState('dark')
  React.useEffect(() => {
    const read = () => {
      try {
        const body = getComputedStyle(document.body).backgroundColor
        const html = getComputedStyle(document.documentElement).backgroundColor
        const color = body && !/rgba?\(0, 0, 0, 0\)/.test(body) ? body : html
        const parts = String(color).match(/\d+/g)
        if (!parts || parts.length < 3) return
        const [r, g, b] = parts.map(Number)
        const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
        setTheme(luminance > 0.55 ? 'light' : 'dark')
      } catch {
        // Keep the dark default.
      }
    }
    read()
    const observer = new MutationObserver(read)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] })
    return () => observer.disconnect()
  }, [])
  return theme
}


function renderInline(value, prefix) {
  const nodes = []
  const pattern = /(\*\*[^*]+\*\*|`[^`]*`|\[[^\]]*\]\([^)]*\)|\*[^*]+\*)/g
  let last = 0
  let match
  let index = 0
  while ((match = pattern.exec(value))) {
    if (match.index > last) nodes.push(value.slice(last, match.index))
    const token = match[0]
    if (token.startsWith('**')) nodes.push(h('strong', { key: prefix + 'b' + index++ }, token.slice(2, -2)))
    else if (token.startsWith('`')) nodes.push(h('code', { key: prefix + 'c' + index++ }, token.slice(1, -1)))
    else if (token.startsWith('[')) {
      const link = /^\[([^\]]*)\]\(([^)]*)\)$/.exec(token)
      nodes.push(h('a', { key: prefix + 'a' + index++, href: link ? link[2] : '#', target: '_blank', rel: 'noreferrer' }, link ? link[1] : token))
    }
    else nodes.push(h('em', { key: prefix + 'i' + index++ }, token.slice(1, -1)))
    last = match.index + token.length
  }
  if (last < value.length) nodes.push(value.slice(last))
  return nodes
}

function MarkdownView({ text }) {
  const lines = String(text || '').split(/\r?\n/)
  const blocks = []
  let i = 0
  let key = 0
  while (i < lines.length) {
    const raw = lines[i]
    if (/^\s*```/.test(raw)) {
      const code = []
      i += 1
      while (i < lines.length && !/^\s*```/.test(lines[i])) { code.push(lines[i]); i += 1 }
      i += 1
      blocks.push(h('pre', { key: 'p' + key++ }, h('code', null, code.join('\n'))))
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(raw)
    if (heading) {
      blocks.push(h('h' + heading[1].length, { key: 'h' + key++ }, renderInline(heading[2], 'h' + key)))
      i += 1
      continue
    }
    if (/^\s*([-*+])\s+/.test(raw)) {
      const items = []
      while (i < lines.length && /^\s*([-*+])\s+/.test(lines[i])) {
        items.push(h('li', { key: 'li' + key++ }, renderInline(lines[i].replace(/^\s*[-*+]\s+/, ''), 'li' + key)))
        i += 1
      }
      blocks.push(h('ul', { key: 'u' + key++ }, items))
      continue
    }
    if (/^\s*\d+\.\s+/.test(raw)) {
      const items = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(h('li', { key: 'li' + key++ }, renderInline(lines[i].replace(/^\s*\d+\.\s+/, ''), 'li' + key)))
        i += 1
      }
      blocks.push(h('ol', { key: 'o' + key++ }, items))
      continue
    }
    if (/^\s*>/.test(raw)) {
      const quote = []
      while (i < lines.length && /^\s*>/.test(lines[i])) { quote.push(lines[i].replace(/^\s*>\s?/, '')); i += 1 }
      blocks.push(h('blockquote', { key: 'q' + key++ }, renderInline(quote.join(' '), 'q' + key)))
      continue
    }
    if (/^\s*(---+|\*\*\*+)\s*$/.test(raw)) {
      blocks.push(h('hr', { key: 'r' + key++ }))
      i += 1
      continue
    }
    if (raw.trim() === '') { i += 1; continue }
    const paragraph = [raw]
    i += 1
    while (i < lines.length && lines[i].trim() !== '' && !/^(#{1,6}\s|\s*[-*+]\s|\s*\d+\.\s|>|\s*```)/.test(lines[i])) {
      paragraph.push(lines[i])
      i += 1
    }
    blocks.push(h('p', { key: 'p' + key++ }, renderInline(paragraph.join(' '), 'p' + key)))
  }
  return h('div', { className: 'cv-md-body' }, blocks)
}
const settleQuickly = (promise, ms) => Promise.race([promise, new Promise(resolve => setTimeout(() => resolve(null), ms))])

function ProjectSearchModal({ state, onQuery, onOptions, onClose, onOpen, onMore, history }) {
  useEscape(onClose)
  const [filter, setFilter] = React.useState('')
  const needle = filter.trim().toLowerCase()
  const groups = state.groups
    .map(group => (needle
      ? { ...group, matches: group.matches.filter(match => match.preview.toLowerCase().includes(needle) || String(match.line) === needle) }
      : group))
    .filter(group => group.matches.length > 0)
    .slice(0, 40)
  const total = groups.reduce((sum, group) => sum + group.matches.length, 0)
  const mode = state.loading ? '' : (state.indexed ? ' · 已索引' : ' · 扫描')
  const status = state.error || (state.loading ? '搜索中…' : (total ? total + ' 处匹配' + mode + (state.truncated ? '（已截断）' : '') : (state.query.trim().length >= 2 ? '没有匹配' : '输入至少 2 个字符')))
  return h('div', { className: 'cv-mask', onMouseDown: event => { if (event.target === event.currentTarget) onClose() } },
    h('div', { className: 'cv-palette cv-search' }, [
      h('div', { key: 'head', className: 'cv-palette-head' }, [
        h('span', { key: 'hint', className: 'cv-palette-name' }, '⌕'),
        h('input', {
          key: 'input',
          autoFocus: true,
          className: 'cv-palette-input',
          value: state.query,
          placeholder: '全项目搜索 Java / XML 内容（至少 2 个字符）',
          onChange: event => onQuery(event.target.value),
          onKeyDown: event => {
            if (event.key === 'Escape') { event.preventDefault(); onClose() }
            else if (event.key === 'Enter') {
              event.preventDefault()
              const group = state.groups.find(item => item.matches.length > 0)
              if (group) onOpen(group.path, group.matches[0].line)
            }
          },
        }),
      ]),
      h('div', { key: 'opts', className: 'cv-search-opts' }, [
        h('button', { key: 'case', className: 'cv-find-btn' + (state.caseSensitive ? ' is-on' : ''), title: '区分大小写', onClick: () => onOptions({ caseSensitive: !state.caseSensitive }) }, 'Aa'),
        h('button', { key: 'word', className: 'cv-find-btn' + (state.wholeWord ? ' is-on' : ''), title: '整词匹配', onClick: () => onOptions({ wholeWord: !state.wholeWord }) }, '词'),
        h('button', { key: 're', className: 'cv-find-btn' + (state.regex ? ' is-on' : ''), title: '正则（回退全量扫描）', onClick: () => onOptions({ regex: !state.regex }) }, '.*'),
        h('input', {
          key: 'glob',
          className: 'cv-search-glob',
          value: state.glob,
          placeholder: '文件名过滤，如 *Service.java',
          onChange: event => onOptions({ glob: event.target.value }),
        }),
        h('input', {
          key: 'scope',
          className: 'cv-search-glob',
          value: state.scope || '',
          placeholder: '范围，如 backend-api/',
          onChange: event => onOptions({ scope: event.target.value }),
        }),
      ]),
      history && state.query.trim().length < 2 && history.length
        ? h('div', { key: 'history', className: 'cv-search-history' }, history.map(term => h('button', {
          key: term,
          className: 'cv-search-chip',
          onClick: () => onQuery(term),
        }, term)))
        : null,
      h('input', {
        key: 'filter',
        className: 'cv-search-filter',
        value: filter,
        placeholder: '在结果中过滤',
        onChange: event => setFilter(event.target.value),
      }),
      h('div', { key: 'status', className: 'cv-search-status' }, status),
      h('div', { key: 'list', className: 'cv-palette-list cv-search-list' }, groups.map(group => h('div', {
        key: group.path,
        className: 'cv-search-group',
      }, [
        h('div', { key: 'file', className: 'cv-search-file', title: group.path }, group.name + '  ' + group.path),
        ...group.matches.slice(0, 30).map((match, index) => h('div', {
          key: index,
          className: 'cv-search-row',
          onClick: () => onOpen(group.path, match.line),
        }, [
          h('span', { key: 'line', className: 'cv-search-line' }, 'L' + match.line),
          h('span', { key: 'preview', className: 'cv-search-preview' }, match.preview),
        ])),
      ]))),
      h('div', { key: 'more', className: 'cv-search-more' },
        state.next ? h('button', { className: 'cv-search-more-btn', onClick: onMore }, '加载更多') : null),
    ]))
}

function PeekModal({ state, t, onClose, onOpen }) {
  useEscape(onClose)
  const closeRef = React.useRef(null)
  React.useEffect(() => { if (state && closeRef.current) closeRef.current.focus() }, [state])
  if (!state) return null
  const lines = String(state.preview || '').split('\n')
  return h('div', { className: 'cv-mask', role: 'dialog', 'aria-modal': 'true', onMouseDown: event => { if (event.target === event.currentTarget) onClose() } },
    h('div', { className: 'cv-peek' }, [
      h('div', { key: 'head', className: 'cv-peek-head' }, [
        h('span', { key: 'title', className: 'cv-peek-title' }, state.target ? basename(state.target.path) + ':' + state.target.line : basename(state.path)),
        h('button', { key: 'open', className: 'cv-peek-btn', disabled: !state.target, onClick: () => state.target && onOpen(state.target) }, t('peekOpen')),
        h('button', { key: 'close', ref: closeRef, className: 'cv-peek-btn', 'aria-label': t('close'), onClick: onClose }, h(IconClose, { size: 12 })),
      ]),
      state.loading
        ? h('div', { key: 'load', className: 'cv-peek-empty' }, t('loading'))
        : (state.error
            ? h('div', { key: 'err', className: 'cv-peek-empty' }, state.error)
            : h('pre', { key: 'body', className: 'cv-peek-code' }, lines.map((line, index) => {
              const number = state.start + index
              return h('div', { key: index, className: 'cv-peek-line' + (state.target && state.target.line === number ? ' is-hit' : '') }, [
                h('span', { key: 'n', className: 'cv-peek-num' }, String(number)),
                h('span', { key: 't', className: 'cv-peek-text' }, line || ' '),
              ])
            }))),
    ]))
}

function EverywhereModal({ state, actions, onQuery, onClose, onOpen }) {
  const raw = String(state.query || '').trim()
  const prefix = raw[0] === '>' ? 'action' : raw[0] === '/' ? 'file' : raw[0] === '#' ? 'symbol' : 'all'
  const term = (prefix === 'all' ? raw : raw.slice(1)).trim().toLowerCase()
  let items = (state.items || [])
  if (prefix === 'action') {
    items = (actions || []).filter(action => !term || action.name.toLowerCase().includes(term) || action.detail.toLowerCase().includes(term))
  } else if (prefix === 'file') {
    items = items.filter(item => item.kind === 'file')
  } else if (prefix === 'symbol') {
    items = items.filter(item => item.kind === 'type' || item.kind === 'method' || item.kind === 'field' || item.kind === 'mapper')
  }
  const current = items[Math.min(state.index, Math.max(0, items.length - 1))]
  const move = delta => {
    if (!items.length) return
    onQuery({ index: (state.index + delta + items.length) % items.length })
  }
  return h('div', { className: 'cv-mask', onMouseDown: event => { if (event.target === event.currentTarget) onClose() } },
    h('div', { className: 'cv-palette cv-everywhere' }, [
      h('div', { key: 'head', className: 'cv-palette-head' }, [
        h('span', { key: 'hint', className: 'cv-palette-name' }, '⌕'),
        h('input', {
          key: 'input',
          autoFocus: true,
          className: 'cv-palette-input',
          value: state.query,
          placeholder: 'Search Everywhere：文件 / 类 / 方法 / Mapper XML',
          onChange: event => onQuery({ query: event.target.value, index: 0 }),
          onKeyDown: event => {
            if (event.key === 'Escape') { event.preventDefault(); onClose() }
            else if (event.key === 'ArrowDown') { event.preventDefault(); move(1) }
            else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1) }
            else if (event.key === 'Enter') { event.preventDefault(); onOpen(current) }
          },
        }),
      ]),
      h('div', { key: 'status', className: 'cv-search-status' }, state.loading ? '搜索中…' : (items.length ? items.length + ' 个结果' : (state.query.trim() ? '没有匹配' : '输入类名、方法名、文件名或 Mapper id'))),
      h('div', { key: 'list', className: 'cv-palette-list cv-search-list' }, items.map((item, index) => h('div', {
        key: index,
        className: 'cv-palette-item' + (index === state.index ? ' is-active' : ''),
        onMouseEnter: () => onQuery({ index }),
        onClick: () => onOpen(item),
      }, [
        h('span', { key: 'k', className: 'cv-cand-kind' }, item.kind),
        h('span', { key: 'n', className: 'cv-palette-name' }, item.name),
        h('span', { key: 'd', className: 'cv-palette-path' }, item.detail || item.path),
      ]))),
    ]))
}

function GoToLineModal({ state, total, onChange, onClose, onGo }) {
  return h('div', { className: 'cv-mask', onMouseDown: event => { if (event.target === event.currentTarget) onClose() } },
    h('div', { className: 'cv-palette cv-goto' },[
      h('div', { key: 'head', className: 'cv-palette-head' },[
        h('span', { key: 'name', className: 'cv-palette-name' }, '行'),
        h('input', {
          key: 'input',
          autoFocus: true,
          className: 'cv-palette-input',
          value: state.value,
          placeholder: '行号（1-' + Math.max(1, total) + '）',
          onChange: event => onChange(event.target.value),
          onKeyDown: event => {
            if (event.key === 'Enter') { event.preventDefault(); onGo(state.value) }
            else if (event.key === 'Escape') { event.preventDefault(); onClose() }
          },
        }),
      ]),
    ]))
}

function StructureModal({ state, items, onQuery, onClose, onOpen }) {
  const term = state.query.trim().toLowerCase()
  const filtered = (term
    ? items.filter(item => item.name.toLowerCase().includes(term) || String(item.container || '').toLowerCase().includes(term))
    : items).slice(0, 300)
  const current = filtered[Math.min(state.index, Math.max(0, filtered.length - 1))]
  const move = delta => {
    if (!filtered.length) return
    onQuery({ index: (state.index + delta + filtered.length) % filtered.length })
  }
  return h('div', { className: 'cv-mask', onMouseDown: event => { if (event.target === event.currentTarget) onClose() } },
    h('div', { className: 'cv-palette cv-structure' },[
      h('div', { key: 'head', className: 'cv-palette-head' },[
        h('span', { key: 'name', className: 'cv-palette-name' }, '结构'),
        h('input', {
          key: 'input',
          autoFocus: true,
          className: 'cv-palette-input',
          value: state.query,
          placeholder: '过滤类型 / 方法 / 字段',
          onChange: event => onQuery({ query: event.target.value, index: 0 }),
          onKeyDown: event => {
            if (event.key === 'Escape') { event.preventDefault(); onClose() }
            else if (event.key === 'ArrowDown') { event.preventDefault(); move(1) }
            else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1) }
            else if (event.key === 'Enter') { event.preventDefault(); onOpen(current) }
          },
        }),
      ]),
      h('div', { key: 'list', className: 'cv-palette-list cv-search-list' }, filtered.map((item, index) => h('div', {
        key: index,
        className: 'cv-palette-item' + (index === state.index ? ' is-active' : ''),
        onMouseEnter: () => onQuery({ index }),
        onClick: () => onOpen(item),
      }, [
        h('span', { key: 'k', className: 'cv-kind k-' + item.kind }, String(item.kind).slice(0, 4)),
        h('span', { key: 'n', className: 'cv-palette-name' }, item.name),
        h('span', { key: 'c', className: 'cv-palette-path' }, (item.container || '') + ':' + item.line),
      ]))),
    ]))
}

function RecentModal({ state, items, onQuery, onClose, onOpen }) {
  const term = state.query.trim().toLowerCase()
  const filtered = (term ? items.filter(item => (item.name + ' ' + item.path).toLowerCase().includes(term)) : items).slice(0, 200)
  const current = filtered[Math.min(state.index, Math.max(0, filtered.length - 1))]
  const move = delta => {
    if (!filtered.length) return
    onQuery({ index: (state.index + delta + filtered.length) % filtered.length })
  }
  return h('div', { className: 'cv-mask', onMouseDown: event => { if (event.target === event.currentTarget) onClose() } },
    h('div', { className: 'cv-palette cv-structure' },[
      h('div', { key: 'head', className: 'cv-palette-head' },[
        h('span', { key: 'name', className: 'cv-palette-name' }, '最近'),
        h('input', {
          key: 'input',
          autoFocus: true,
          className: 'cv-palette-input',
          value: state.query,
          placeholder: '最近打开的文件',
          onChange: event => onQuery({ query: event.target.value, index: 0 }),
          onKeyDown: event => {
            if (event.key === 'Escape') { event.preventDefault(); onClose() }
            else if (event.key === 'ArrowDown') { event.preventDefault(); move(1) }
            else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1) }
            else if (event.key === 'Enter') { event.preventDefault(); onOpen(current) }
          },
        }),
      ]),
      h('div', { key: 'list', className: 'cv-palette-list cv-search-list' }, filtered.map((item, index) => h('div', {
        key: index,
        className: 'cv-palette-item' + (index === state.index ? ' is-active' : ''),
        onMouseEnter: () => onQuery({ index }),
        onClick: () => onOpen(item),
      }, [
        h('span', { key: 'n', className: 'cv-palette-name' }, item.name),
        h('span', { key: 'd', className: 'cv-palette-path' }, item.path),
      ]))),
    ]))
}

function WorkingSetModal({ state, items, follow, onToggleFollow, onQuery, onClose, onOpen }) {
  const term = state.query.trim().toLowerCase()
  const filtered = (term ? items.filter(item => (item.name + ' ' + item.rel).toLowerCase().includes(term)) : items).slice(0, 200)
  const current = filtered[Math.min(state.index, Math.max(0, filtered.length - 1))]
  const move = delta => {
    if (!filtered.length) return
    onQuery({ index: (state.index + delta + filtered.length) % filtered.length })
  }
  const ago = at => {
    const seconds = Math.max(0, Math.round((Date.now() - Number(at || 0)) / 1000))
    if (seconds < 60) return seconds + ' 秒前'
    const minutes = Math.round(seconds / 60)
    return minutes < 60 ? minutes + ' 分钟前' : Math.round(minutes / 60) + ' 小时前'
  }
  return h('div', { className: 'cv-mask', onMouseDown: event => { if (event.target === event.currentTarget) onClose() } },
    h('div', { className: 'cv-palette cv-structure' },[
      h('div', { key: 'head', className: 'cv-palette-head' },[
        h('span', { key: 'name', className: 'cv-palette-name' }, '工作集'),
        h('input', {
          key: 'input',
          autoFocus: true,
          className: 'cv-palette-input',
          value: state.query,
          placeholder: 'Agent 本次读过 / 改过的文件',
          onChange: event => onQuery({ query: event.target.value, index: 0 }),
          onKeyDown: event => {
            if (event.key === 'Escape') { event.preventDefault(); onClose() }
            else if (event.key === 'ArrowDown') { event.preventDefault(); move(1) }
            else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1) }
            else if (event.key === 'Enter') { event.preventDefault(); onOpen(current) }
          },
        }),
        h('button', {
          key: 'follow',
          title: '自动打开 Agent 最新读取的文件',
          onClick: onToggleFollow,
          style: {
            marginLeft: '8px', fontSize: '11px', padding: '2px 9px', borderRadius: '999px', cursor: 'pointer',
            border: '1px solid var(--cv-border)',
            background: follow ? 'var(--cv-accent, #2f81f7)' : 'transparent',
            color: follow ? '#fff' : 'var(--cv-muted)',
          },
        }, follow ? '跟随中' : '跟随'),
      ]),
      h('div', { key: 'list', className: 'cv-palette-list cv-search-list' }, filtered.length === 0
        ? h('div', { key: 'empty', className: 'cv-search-status' }, '还没有文件：Agent 读取 Java 代码后会出现在这里')
        : filtered.map((item, index) => h('div', {
          key: index,
          className: 'cv-palette-item' + (index === state.index ? ' is-active' : ''),
          onMouseEnter: () => onQuery({ index }),
          onClick: () => onOpen(item),
        }, [
          h('span', { key: 'n', className: 'cv-palette-name' }, item.name),
          h('span', { key: 't', className: 'cv-palette-path', style: { flex: '0 0 auto', opacity: 0.75 } }, item.tool.replace(/^code_/, '')),
          h('span', { key: 'd', className: 'cv-palette-path' }, item.rel + (item.line ? ':' + item.line : '') + '  ·  ' + ago(item.at)),
        ]))),
    ]))
}

function BookmarksModal({ state, items, onQuery, onClose, onOpen }) {
  const term = state.query.trim().toLowerCase()
  const filtered = (term ? items.filter(item => (item.name + ' ' + item.path).toLowerCase().includes(term)) : items).slice(0, 300)
  const current = filtered[Math.min(state.index, Math.max(0, filtered.length - 1))]
  const move = delta => {
    if (!filtered.length) return
    onQuery({ index: (state.index + delta + filtered.length) % filtered.length })
  }
  return h('div', { className: 'cv-mask', onMouseDown: event => { if (event.target === event.currentTarget) onClose() } },
    h('div', { className: 'cv-palette cv-structure' },[
      h('div', { key: 'head', className: 'cv-palette-head' },[
        h('span', { key: 'name', className: 'cv-palette-name' }, '书签'),
        h('input', {
          key: 'input',
          autoFocus: true,
          className: 'cv-palette-input',
          value: state.query,
          placeholder: '过滤文件 / 行号',
          onChange: event => onQuery({ query: event.target.value, index: 0 }),
          onKeyDown: event => {
            if (event.key === 'Escape') { event.preventDefault(); onClose() }
            else if (event.key === 'ArrowDown') { event.preventDefault(); move(1) }
            else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1) }
            else if (event.key === 'Enter') { event.preventDefault(); onOpen(current) }
          },
        }),
      ]),
      h('div', { key: 'list', className: 'cv-palette-list cv-search-list' }, filtered.map((item, index) => h('div', {
        key: index,
        className: 'cv-palette-item' + (index === state.index ? ' is-active' : ''),
        onMouseEnter: () => onQuery({ index }),
        onClick: () => onOpen(item),
      }, [
        h('span', { key: 'n', className: 'cv-palette-name' }, item.name),
        h('span', { key: 'd', className: 'cv-palette-path' }, 'L' + item.line + ' · ' + item.path),
      ]))),
    ]))
}

function DiffModal({ state, onClose }) {
  const rows = String(state.text || '').split(/\r?\n/)
  return h('div', { className: 'cv-mask', onMouseDown: event => { if (event.target === event.currentTarget) onClose() } },
    h('div', { className: 'cv-palette cv-diff' }, [
      h('div', { key: 'head', className: 'cv-palette-head' }, [
        h('span', { key: 'name', className: 'cv-palette-name' }, state.commit ? '提交 ' + state.commit.short : 'Diff'),
        h('span', { key: 'file', className: 'cv-palette-path' }, state.commit ? state.commit.subject : (state.file ? state.file.rel : '')),
        h('button', { key: 'x', className: 'cv-icon-btn', onClick: onClose }, '×'),
      ]),
      state.loading ? h('div', { key: 'l', className: 'cv-msg' }, '加载中…')
        : state.error ? h('div', { key: 'e', className: 'cv-msg cv-err' }, state.error)
          : h('div', { key: 'body', className: 'cv-diff-body' }, rows.map((line, index) => h('div', {
              key: index,
              className: 'cv-diff-line' + (line.startsWith('+') ? ' add' : line.startsWith('-') ? ' del' : line.startsWith('@@') ? ' hunk' : ''),
            }, line || ' '))),
    ]))
}

function linkifiedText(text, onOpen) {
  const nodes = []
  const pattern = /((?:[A-Za-z]:)?[^\s()<>]+?\.(?:java|xml|ya?ml|properties)):(\d+)/g
  let last = 0
  let match
  let index = 0
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index))
    const target = match[1]
    const line = Number(match[2]) || 1
    nodes.push(h('a', {
      key: 'link' + (index += 1),
      title: '打开 ' + target + ':' + line,
      style: { color: 'var(--cv-accent, #2f81f7)', cursor: 'pointer', textDecoration: 'underline dotted' },
      onClick: event => { event.preventDefault(); onOpen(target, line) },
    }, match[0]))
    last = pattern.lastIndex
  }
  if (last < text.length) nodes.push(text.slice(last))
  return nodes
}

function toolRowLocation(item, onOpen) {
  if (!item || !item.path) return null
  const line = item.line || 1
  return h('a', {
    key: 'loc',
    className: 'cv-flow-link',
    title: item.path,
    onClick: event => { if (event) event.stopPropagation(); if (onOpen) onOpen(item.path, line) },
  }, basename(item.path) + ':' + line)
}

function FlowTreeView({ node, onOpen }) {
  const rows = []
  const walk = (current, depth) => {
    if (!current) return
    const label = ((current.type || '').split('.').pop() || '?') + (current.member ? '.' + current.member + (current.arity != null ? '/' + current.arity : '') : '')
    rows.push(h('div', {
      key: 'r' + rows.length,
      className: 'cv-flow-row',
      style: { paddingLeft: 8 + depth * 18 },
      title: current.type || '',
    }, [
      depth > 0 ? h('span', { key: 'b', className: 'cv-flow-branch' }, '└') : null,
      h('span', { key: 'n', className: 'cv-flow-name' }, label),
      current.tables && current.tables.length ? h('span', { key: 't', className: 'cv-chip cv-chip-table' }, '⌗ ' + current.tables.join(', ')) : null,
      current.mapper ? h('span', { key: 'm', className: 'cv-chip' }, 'mapper') : null,
      current.impl ? h('span', { key: 'i', className: 'cv-chip' }, 'impl') : null,
      current.lombok ? h('span', { key: 'l', className: 'cv-chip' }, 'lombok') : null,
      current.dup ? h('span', { key: 'd', className: 'cv-flow-dup' }, '↺') : null,
      toolRowLocation(current, onOpen),
    ]))
    for (const child of current.children || []) walk(child, depth + 1)
  }
  walk(node, 0)
  return h('div', { className: 'cv-tool-view' }, rows)
}

function AuditTableView({ data, onOpen }) {
  const rows = []
  for (const rule of data.rules || []) {
    if (!rule.count) continue
    rows.push(h('div', { key: 'h' + rule.key, className: 'cv-audit-head' }, [
      h('span', { key: 't', className: 'cv-audit-title' }, rule.title || rule.key),
      rule.severity ? h('span', { key: 's', className: 'cv-chip' }, rule.severity) : null,
      h('span', { key: 'c', className: 'cv-audit-count' }, String(rule.count)),
    ]))
    for (const item of (rule.items || []).slice(0, 8)) {
      const label = item.type
        ? ((item.type.split('.').pop() || '') + (item.member ? '.' + item.member : ''))
        : item.namespace
          ? ((item.namespace.split('.').pop() || '') + '.' + (item.statement || ''))
          : (item.key || '')
      const detail = Array.isArray(item.items) ? item.items.slice(0, 3).join(', ') : ''
      rows.push(h('div', { key: 'i' + rows.length, className: 'cv-audit-row' }, [
        h('span', { key: 'l', className: 'cv-audit-item', title: label }, label),
        detail ? h('span', { key: 'd', className: 'cv-audit-detail' }, detail) : null,
        item.count && item.namespace ? h('span', { key: 'c', className: 'cv-chip' }, item.count + ' defs') : null,
        toolRowLocation(item, onOpen),
      ]))
    }
    const shown = (rule.items || []).length
    if (rule.count > shown) rows.push(h('div', { key: 'm' + rule.key, className: 'cv-audit-more' }, '… ' + (rule.count - shown) + ' more'))
  }
  return h('div', { className: 'cv-tool-view' }, rows.length > 0 ? rows : [h('div', { key: 'empty', className: 'cv-msg' }, 'No findings.')])
}

function ImpactTableView({ data, onOpen }) {
  const rows = []
  ;(data.levels || []).forEach((level, index) => {
    rows.push(h('div', { key: 'lh' + index, className: 'cv-audit-head' }, [
      h('span', { key: 't', className: 'cv-audit-title' }, 'Level ' + (index + 1)),
      h('span', { key: 'c', className: 'cv-audit-count' }, String(level.length)),
    ]))
    for (const node of level.slice(0, 40)) {
      rows.push(h('div', { key: 'lv' + rows.length, className: 'cv-audit-row' }, [
        h('span', { key: 'n', className: 'cv-audit-item', title: node.type || '' }, ((node.type || '').split('.').pop() || '') + (node.member ? '.' + node.member + (node.arity != null ? '/' + node.arity : '') : '')),
        node.viaInterface ? h('span', { key: 'v', className: 'cv-chip' }, 'via ' + node.viaInterface.split('.').pop()) : null,
        node.viaAccessor ? h('span', { key: 'a', className: 'cv-chip' }, node.viaAccessor) : null,
        toolRowLocation(node, onOpen),
      ]))
    }
    if (level.length > 40) rows.push(h('div', { key: 'lm' + index, className: 'cv-audit-more' }, '… ' + (level.length - 40) + ' more'))
  })
  return h('div', { className: 'cv-tool-view' }, rows.length > 0 ? rows : [h('div', { key: 'empty', className: 'cv-msg' }, 'No callers.')])
}

function useEscape(onClose) {
  React.useEffect(() => {
    const handler = event => { if (event.key === 'Escape') { event.stopPropagation(); if (typeof onClose === 'function') onClose() } }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])
}

function VerifyTableView({ data, onOpen }) {
  const items = Array.isArray(data.items) ? data.items : []
  const errors = Number(data.errors) || 0
  const warnings = Number(data.warnings) || 0
  return h('div', { className: 'cv-tool-view' }, [
    h('div', { key: 'sum', className: 'cv-tool-summary' },
      errors + ' error(s) · ' + warnings + ' warning(s) · ' + (data.checked || 0) + ' file(s) checked'),
    items.length === 0
      ? h('div', { key: 'empty', className: 'cv-msg' }, 'No diagnostics — the checked files compile cleanly.')
      : h('div', { key: 'list', className: 'cv-diag-list' }, items.map((item, index) => h('div', {
          key: index,
          className: 'cv-diag-row ' + (item.severity === 'error' ? 'is-err' : 'is-warn'),
          role: 'button',
          tabIndex: 0,
          title: item.rel + ':' + item.line,
          onClick: () => onOpen(item.rel, item.line),
          onKeyDown: event => { if (event.key === 'Enter') onOpen(item.rel, item.line) },
        }, [
          h('span', { key: 'sev', className: 'cv-diag-sev' }, item.severity),
          h('span', { key: 'loc', className: 'cv-diag-loc' }, item.rel + ':' + item.line),
          h('span', { key: 'msg', className: 'cv-diag-msg' }, item.message),
          item.target === false ? h('span', { key: 'other', className: 'cv-diag-other' }, 'related file') : null,
        ]))),
  ])
}

function TestSummaryView({ data }) {
  const summary = data.summary || {}
  const stats = [['tests', summary.tests || 0], ['failures', summary.failures || 0], ['errors', summary.errors || 0], ['skipped', summary.skipped || 0]]
  return h('div', { className: 'cv-tool-view' }, [
    h('div', { key: 'sum', className: 'cv-tool-summary' + (data.ok ? '' : ' is-bad') }, data.ok ? 'Tests passed' : 'Tests failed'),
    h('div', { key: 'grid', className: 'cv-stat-grid' }, stats.map(([key, value]) => h('div', { key, className: 'cv-stat' }, [
      h('span', { key: 'v', className: 'cv-stat-value' }, value),
      h('span', { key: 'k', className: 'cv-stat-label' }, key),
    ]))),
    (data.classes || []).length > 0
      ? h('div', { key: 'classes', className: 'cv-chip-row' }, data.classes.slice(0, 20).map(name => h('span', { key: name, className: 'cv-chip' }, name)))
      : null,
    (summary.failed || []).length > 0
      ? h('div', { key: 'failed', className: 'cv-diag-list' }, summary.failed.slice(0, 10).map((failure, index) => h('div', { key: index, className: 'cv-diag-row is-err' }, [
          h('span', { key: 'sev', className: 'cv-diag-sev' }, 'FAIL'),
          h('span', { key: 'msg', className: 'cv-diag-msg' }, String(failure && (failure.name || failure.test) || failure || '')),
        ])))
      : null,
    h('div', { key: 'meta', className: 'cv-tool-meta' }, data.timedOut ? 'timed out' : 'exit ' + (data.exitCode === null || data.exitCode === undefined ? '?' : data.exitCode)),
  ])
}

function ReviewTableView({ data, onOpen }) {
  const files = Array.isArray(data.files) ? data.files : []
  const relOf = file => (typeof file === 'string' ? file : (file && (file.rel || file.path)) || '')
  return h('div', { className: 'cv-tool-view' }, [
    h('div', { key: 'sum', className: 'cv-tool-summary' },
      files.length + ' file(s) · ' + (Array.isArray(data.symbols) ? data.symbols.length : 0) + ' symbol(s) · ' + (Array.isArray(data.risks) ? data.risks.length : 0) + ' risk(s)'),
    files.length > 0
      ? h('div', { key: 'files', className: 'cv-chip-row' }, files.slice(0, 30).map(file => h('span', {
          key: relOf(file),
          className: 'cv-chip',
          role: 'button',
          tabIndex: 0,
          onClick: () => onOpen(relOf(file), 1),
        }, relOf(file))))
      : null,
    (Array.isArray(data.risks) ? data.risks : []).map((risk, index) => h('div', { key: 'r' + index, className: 'cv-review-risk' }, [
      h('span', { key: 'k', className: 'cv-risk-kind' }, String(risk.kind || risk.level || 'risk')),
      h('span', { key: 'd', className: 'cv-risk-detail' }, String(risk.detail || risk.message || '')),
    ])),
    (Array.isArray(data.audits) ? data.audits : []).map((audit, index) => h('div', { key: 'a' + index, className: 'cv-review-risk' }, [
      h('span', { key: 'k', className: 'cv-risk-kind' }, String(audit.rule || audit.id || 'audit')),
      h('span', { key: 'd', className: 'cv-risk-detail' }, String(audit.count || '') + (audit.count ? ' hit(s)' : '')),
    ])),
  ])
}

function ToolOutputModal({ state, onClose, onOpen }) {
  const [raw, setRaw] = React.useState(false)
  const data = state.data || null
  useEscape(onClose)
  const verifyShape = data && Array.isArray(data.items) && data.items.some(item => item && item.severity)
  const testShape = data && data.summary && typeof data.summary === 'object'
  const reviewShape = data && Array.isArray(data.files) && (Array.isArray(data.risks) || Array.isArray(data.audits) || Array.isArray(data.symbols))
  const structured = data && (data.tree || Array.isArray(data.rules) || Array.isArray(data.levels) || verifyShape || testShape || reviewShape)
  const body = raw || !structured
    ? h('pre', {
        key: 'text',
        className: 'cv-diff-body',
        style: { whiteSpace: 'pre-wrap', margin: 0, padding: '10px 14px', overflow: 'auto', maxHeight: '70vh', fontFamily: 'var(--cv-mono, monospace)', fontSize: '11.5px', lineHeight: '1.55' },
      }, onOpen ? linkifiedText(state.text || '', onOpen) : (state.text || '（空）'))
    : data.tree
      ? h(FlowTreeView, { key: 'flow', node: data.tree, onOpen })
      : verifyShape
        ? h(VerifyTableView, { key: 'verify', data, onOpen })
        : reviewShape
          ? h(ReviewTableView, { key: 'review', data, onOpen })
          : testShape
            ? h(TestSummaryView, { key: 'test', data })
            : Array.isArray(data.rules)
              ? h(AuditTableView, { key: 'audit', data, onOpen })
              : h(ImpactTableView, { key: 'impact', data, onOpen })
  return h('div', { className: 'cv-mask', role: 'dialog', 'aria-modal': 'true', onMouseDown: event => { if (event.target === event.currentTarget) onClose() } },
    h('div', { className: 'cv-palette cv-diff' }, [
      h('div', { key: 'head', className: 'cv-palette-head' }, [
        h('span', { key: 'name', className: 'cv-palette-name' }, state.title || '结果'),
        structured ? h('button', {
          key: 'raw',
          className: 'cv-icon-btn' + (raw ? ' is-on' : ''),
          title: raw ? '结构化视图' : '原始文本',
          onClick: () => setRaw(value => !value),
        }, raw ? '结构化' : '文本') : null,
        h('button', { key: 'x', className: 'cv-icon-btn', onClick: onClose }, '×'),
      ]),
      state.loading ? h('div', { key: 'l', className: 'cv-msg' }, '加载中…')
        : state.error ? h('div', { key: 'e', className: 'cv-msg cv-err' }, state.error)
          : body,
    ]))
}

function TypeModal({ state, onClose, onOpen }) {
  const data = state.data || {}
  const [expanded, setExpanded] = React.useState({})
  const keyOf = item => (item.fqn || item.name || '') + ':' + (item.path || '')
  const toggle = async item => {
    if (!item.path || !item.line) return
    const key = keyOf(item)
    const current = expanded[key]
    if (current && current.open) { setExpanded(previous => ({ ...previous, [key]: { ...current, open: false } })); return }
    if (current && current.items) { setExpanded(previous => ({ ...previous, [key]: { ...current, open: true } })); return }
    setExpanded(previous => ({ ...previous, [key]: { open: true, loading: true, items: null } }))
    try {
      const result = await api('/type-hierarchy', { path: item.path, line: item.line, column: item.column || 1 })
      setExpanded(previous => ({ ...previous, [key]: { open: true, loading: false, items: { parents: result.parents || [], children: result.children || [] } } }))
    } catch {
      setExpanded(previous => ({ ...previous, [key]: { open: true, loading: false, items: { parents: [], children: [] } } }))
    }
  }
  const row = (item, label, depth) => {
    const key = keyOf(item)
    const entry = expanded[key]
    const expandable = Boolean(item.path && item.line) && depth < 4
    return h('div', { key: key + ':' + depth }, [
      h('div', {
        className: 'cv-type-row',
        style: { paddingLeft: 10 + depth * 16 },
        title: item.fqn || item.name,
        onClick: () => onOpen(item),
      }, [
        h('span', {
          key: 'tg',
          className: 'cv-call-toggle' + (expandable ? '' : ' is-empty'),
          onClick: expandable ? event => { event.stopPropagation(); void toggle(item) } : undefined,
        }, expandable ? (entry && entry.open ? '▾' : '▸') : ''),
        h('span', { key: 'k', className: 'cv-kind k-' + (item.kind || 'class') }, label),
        h('span', { key: 'n', className: 'cv-palette-name' }, item.name),
        h('span', { key: 'x', className: 'cv-palette-path' }, item.external ? '外部' : item.path),
      ]),
      entry && entry.open
        ? (entry.loading
            ? h('div', { key: 'l', className: 'cv-msg' }, '加载中…')
            : [
                ...((entry.items && entry.items.parents) || []).map(parent => row(parent, '父', depth + 1)),
                ...((entry.items && entry.items.children) || []).map(child => row(child, '子', depth + 1)),
              ])
        : null,
    ])
  }
  return h('div', { className: 'cv-mask', onMouseDown: event => { if (event.target === event.currentTarget) onClose() } },
    h('div', { className: 'cv-palette cv-structure cv-type' }, [
      h('div', { key: 'head', className: 'cv-palette-head' }, [
        h('span', { key: 'name', className: 'cv-palette-name' }, data.root ? data.root.name : '类型层次'),
        h('button', { key: 'x', className: 'cv-icon-btn', onClick: onClose }, '×'),
      ]),
      state.loading ? h('div', { key: 'l', className: 'cv-msg' }, '加载中…')
        : state.error ? h('div', { key: 'e', className: 'cv-msg cv-err' }, state.error)
          : h('div', { key: 'body' }, [
              h('div', { key: 'pt', className: 'cv-side-section' }, '父类型'),
              ...(data.parents || []).map(item => row(item, '父', 0)),
              h('div', { key: 'ct', className: 'cv-side-section' }, '子类型'),
              ...(data.children || []).map(item => row(item, '子', 0)),
              (data.parents || []).length === 0 && (data.children || []).length === 0 ? h('div', { key: 'none', className: 'cv-msg' }, '没有可展示的层次') : null,
            ]),
    ]))
}

function SettingsModal({ form, saving, onChange, onSave, onClose, t }) {
  useEscape(onClose)
  const row = (label, control) => h('div', { className: 'cv-settings-row' }, [
    h('span', { key: 'l', className: 'cv-settings-label' }, label),
    control,
  ])
  const text = (key, value, placeholder) => h('input', {
    key,
    className: 'cv-settings-input',
    value,
    placeholder,
    onChange: event => onChange(key, event.target.value),
  })
  const check = (key, checked, label) => h('label', { key, className: 'cv-settings-check' }, [
    h('input', { type: 'checkbox', checked: checked === true, onChange: event => onChange(key, event.target.checked) }),
    h('span', null, label),
  ])
  return h('div', { className: 'cv-mask', onMouseDown: event => { if (event.target === event.currentTarget) onClose() } },
    h('div', { className: 'cv-modal cv-settings' }, [
      h('div', { key: 'title', className: 'cv-modal-title' }, t('settingsTitle')),
      form ? h('div', { key: 'form', className: 'cv-settings-form' }, [
        row(t('excludeLabel'), text('excludeText', form.excludeText, 'target, node_modules, .git')),
        row(t('refreshLabel'), text('indexRefreshMinutes', String(form.indexRefreshMinutes ?? 5), '5')),
        check('exportDocs', form.exportDocs, t('exportLabel')),
        check('agentInstructions', form.agentInstructions, t('instrLabel')),
        check('agentNudges', form.agentNudges, t('nudgeLabel')),
        check('enforceCodeFirst', form.enforceCodeFirst, t('enforceLabel')),
        h('div', { key: 'hint', className: 'cv-settings-hint' }, t('settingsHint')),
      ]) : h('div', { key: 'load', className: 'cv-msg' }, t('loading')),
      h('div', { key: 'actions', className: 'cv-settings-actions' }, [
        h('button', { key: 'cancel', className: 'cv-find-btn', onClick: onClose }, t('cancel')),
        h('button', { key: 'save', className: 'cv-find-btn is-on', disabled: saving || !form, onClick: onSave }, saving ? t('loading') : t('save')),
      ]),
    ]))
}

function Page(props) {
  const sessionId = props.sessionId
  const openPreview = props.openPreview
  const ctx = props.ctx
  const t = props && typeof props.t === 'function' ? props.t : localT()
  const theme = useTheme()
  const [eye, setEye] = React.useState(() => {
    try { return localStorage.getItem('dsh.code-view.eye') !== '0' } catch { return true }
  })
  React.useEffect(() => { try { localStorage.setItem('dsh.code-view.eye', eye ? '1' : '0') } catch { /* ignore */ } }, [eye])
  const [root, setRoot] = React.useState(null)
  const [levels, setLevels] = React.useState({})
  const [expanded, setExpanded] = React.useState(() => new Set())
  const [tabs, setTabs] = React.useState([])
  const [selectionPop, setSelectionPop] = React.useState(null)
  const [active, setActive] = React.useState(null)
  const [error, setError] = React.useState('')
  const [loading, setLoading] = React.useState(true)
  const [index, setIndex] = React.useState(null)
  const [pluginDir, setPluginDir] = React.useState('')
  const [engine, setEngine] = React.useState(() => {
    try { return localStorage.getItem('dsh.code-view.engine') === 'javac' ? 'javac' : 'index' } catch { return 'index' }
  })

  const toggleEngine = React.useCallback(() => {
    setEngine(current => {
      const next = current === 'javac' ? 'index' : 'javac'
      try { localStorage.setItem('dsh.code-view.engine', next) } catch { /* quota */ }
      return next
    })
  }, [])
  const [cursor, setCursor] = React.useState({ line: 1, col: 1 })
  const [flashLine, setFlashLine] = React.useState(0)
  const [sideOpen, setSideOpen] = React.useState(true)
  const [sideTab, setSideTab] = React.useState('outline')
  const [references, setReferences] = React.useState(null)
  const [calls, setCalls] = React.useState(null)
  const [candidates, setCandidates] = React.useState(null)
  const [peek, setPeek] = React.useState(null)
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [aboutOpen, setAboutOpen] = React.useState(false)
  const [reportOpen, setReportOpen] = React.useState(false)
  const [settingsForm, setSettingsForm] = React.useState(null)
  const [settingsSaving, setSettingsSaving] = React.useState(false)
  const [quick, setQuick] = React.useState(null)
  const [toast, setToast] = React.useState('')
  const [treeWidth, setTreeWidth] = React.useState(() => {
    try { return Number(localStorage.getItem('dsh.code-view.treeWidth')) || 300 } catch { return 272 }
  })
  const [tip, setTip] = React.useState(null)
  const [mdPreview, setMdPreview] = React.useState(false)
  const [fileMenu, setFileMenu] = React.useState(null)
  const [headMenu, setHeadMenu] = React.useState(null)
  const [everywhere, setEverywhere] = React.useState({ open: false, query: '', items: [], index: 0, loading: false })
  const [apiEndpoints, setApiEndpoints] = React.useState({ loading: false, error: '', items: [], cached: false })
  const [gotoLine, setGotoLine] = React.useState({ open: false, value: '' })
  const [structure, setStructure] = React.useState({ open: false, query: '', index: 0 })
  const [recent, setRecent] = React.useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('dsh.code-view.recent') || '[]')
      return Array.isArray(saved) ? saved.filter(item => item && item.path).slice(0, 40) : []
    } catch { return [] }
  })
  const [recentOpen, setRecentOpen] = React.useState({ open: false, query: '', index: 0 })
  const [workingSet, setWorkingSet] = React.useState([])
  const [workOpen, setWorkOpen] = React.useState({ open: false, query: '', index: 0 })
  const [toolView, setToolView] = React.useState({ open: false, title: '', text: '', loading: false, error: '' })
  const [followAgent, setFollowAgent] = React.useState(() => {
    try { return localStorage.getItem('dsh.code-view.follow') === '1' } catch { return false }
  })
  const followRef = React.useRef({ path: '', at: 0 })
  const [bookmarks, setBookmarks] = React.useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('dsh.code-view.bookmarks') || '{}')
      return saved && typeof saved === 'object' ? saved : {}
    } catch { return {} }
  })
  const [bookmarkOpen, setBookmarkOpen] = React.useState({ open: false, query: '', index: 0 })
  const [diffView, setDiffView] = React.useState({ open: false, loading: false, error: '', file: null, text: '' })
  const [typeView, setTypeView] = React.useState({ open: false, loading: false, error: '', data: null })
  const levelsRef = React.useRef({})
  const [find, setFind] = React.useState({ open: false, query: '', caseSensitive: false, wholeWord: false, regex: false, index: 0 })
  const findInputRef = React.useRef(null)
  const [projectSearch, setProjectSearch] = React.useState({ open: false, query: '', loading: false, groups: [], truncated: false, error: '', caseSensitive: false, wholeWord: false, regex: false, glob: '', scope: '', indexed: false, next: null })
  const [searchHistory, setSearchHistory] = React.useState(() => {
    try { const raw = window.localStorage.getItem('dsh.code-view.searchHistory'); return raw ? JSON.parse(raw).slice(0, 12) : [] } catch { return [] }
  })
  const rememberSearch = React.useCallback(term => {
    const value = String(term || '').trim()
    if (!value) return
    setSearchHistory(current => {
      const next = [value, ...current.filter(item => item !== value)].slice(0, 12)
      try { window.localStorage.setItem('dsh.code-view.searchHistory', JSON.stringify(next)) } catch { /* optional */ }
      return next
    })
  }, [])
  const [git, setGit] = React.useState({ loading: false, error: '', repo: '', branch: '', files: [], at: 0, fallback: false })
  const [gitHistory, setGitHistory] = React.useState({ loading: false, error: '', repo: '', commits: [] })
  const [rootGit, setRootGit] = React.useState({ loading: false, error: '', repo: '', branch: '', files: [], at: 0 })
  const gitByPath = React.useMemo(() => {
    const map = new Map()
    for (const file of rootGit.files || []) map.set(String(file.path), file.status)
    return map
  }, [rootGit.files])
  const editorRef = React.useRef(null)
  const gutterRef = React.useRef(null)
  const rootRef = React.useRef(null)
  const [viewHeight, setViewHeight] = React.useState(0)
  const [picker, setPicker] = React.useState(null)
  const codeRef = React.useRef(null)
  const lineCountRef = React.useRef(0)
  const [lineWindow, setLineWindow] = React.useState({ start: 0, end: 160 })
  const [scrollState, setScrollState] = React.useState({ top: 0, height: 0 })
  const updateLineWindow = React.useCallback(() => {
    const container = codeRef.current
    const total = lineCountRef.current
    if (!container || total === 0) return
    const visible = Math.ceil((container.clientHeight || 600) / 20) + 80
    const start = Math.max(0, Math.floor(container.scrollTop / 20) - 40)
    const nextStart = Math.max(0, Math.min(start, Math.max(0, total - visible)))
    const nextEnd = Math.min(total, nextStart + visible)
    setLineWindow(current => (current.start === nextStart && current.end === nextEnd ? current : { start: nextStart, end: nextEnd }))
    setScrollState(current => (current.top === container.scrollTop && current.height === container.clientHeight
      ? current
      : { top: container.scrollTop, height: container.clientHeight }))
  }, [])

  const hoverRef = React.useRef({ line: 0, col: 0 })
  const jumpCache = React.useRef(new Map())
  const prefetchRef = React.useRef({ key: '', at: 0 })
  const tipTimer = React.useRef(null)
  const tipSeq = React.useRef(0)
  const historyRef = React.useRef({ list: [], index: -1 })
  const quickTimer = React.useRef(0)
  const tabsRef = React.useRef(tabs)
  const activeRef = React.useRef(active)
  tabsRef.current = tabs
  activeRef.current = active

  const activeTab = tabs.find(tab => tab.path === active) || null


  // The conversation view host gives plugins an auto-height wrapper, so 100%
  // does not constrain us: measure the visible area and fix the height, which
  // keeps the tree and tabs in place and scrolls only the code area.
  React.useEffect(() => {
    let frame = 0
    const measure = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        const element = rootRef.current
        if (!element) return
        const rect = element.getBoundingClientRect()
        let bottom = window.innerHeight
        let parent = element.parentElement
        while (parent) {
          const style = getComputedStyle(parent)
          if (/(auto|scroll|hidden)/.test(style.overflowY) && parent.clientHeight > 0) {
            const parentRect = parent.getBoundingClientRect()
            bottom = Math.min(bottom, parentRect.bottom)
            break
          }
          parent = parent.parentElement
        }
        const next = Math.max(240, Math.round(bottom - rect.top - 2))
        setViewHeight(current => (Math.abs(current - next) > 2 ? next : current))
      })
    }
    measure()
    const timer = setTimeout(measure, 350)
    window.addEventListener('resize', measure)
    const timer2 = setTimeout(measure, 900)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('resize', measure)
      clearTimeout(timer2)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])
  const flash = React.useCallback(line => {
    setFlashLine(line)
    setTimeout(() => setFlashLine(current => (current === line ? 0 : current)), 1500)
  }, [])

  const scrollToLine = React.useCallback(line => {
    const container = codeRef.current
    if (container) {
      if (!activeTab || !activeTab.editing) {
        const fold = foldStateRef.current
        let position = line - 1
        if (fold && fold.folded && fold.folded.size > 0) {
          let hidden = 0
          let covered = false
          for (const [start, end] of fold.folded) {
            if (start < line && line <= end) covered = true
            else if (end < line) hidden += end - start
          }
          // A jump into a folded block expands it instead of scrolling to a
          // line that is not rendered.
          if (covered) {
            setFolded(new Set())
            position = line - 1 - hidden
          } else {
            position = line - 1 - hidden
          }
        }
        container.scrollTop = Math.max(0, position * 20 + 10 - container.clientHeight / 2)
        updateLineWindow()
      } else {
        const target = container.querySelector('[data-line="' + line + '"]')
        if (target && typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'center' })
      }
    }
    flash(line)
  }, [flash, activeTab, updateLineWindow])

  const loadRoot = React.useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const listing = await api('/tree', {})
      if (!listing.roots || listing.roots.length === 0) {
        setRoot(null)
        setLevels({}); levelsRef.current = {}
        setLoading(false)
        return
      }
      setRoot(listing)
      setLevels({ [listing.path]: listing.entries })
      setLoading(false)
      // restore this root's tabs
      try {
        const saved = JSON.parse(localStorage.getItem('dsh.code-view.tabs:' + listing.path) || 'null')
        if (saved && Array.isArray(saved.tabs) && saved.tabs.length > 0) {
          setTabs(saved.tabs.filter(path => !DELEGATED_EXTENSIONS.has(extname(path).toLowerCase().replace(/^\./, '')) && !String(path).startsWith('external:') && String(path).toLowerCase().startsWith(listing.path.toLowerCase())).slice(0, 12).map(path => ({ path, name: basename(path), loading: true, lines: null })))
          const first = saved.active && saved.tabs.includes(saved.active) ? saved.active : saved.tabs[0]
          setActive(first)
        }
      } catch {
        // Ignore a corrupted saved session.
      }
    } catch (failure) {
      setError(String(failure.message || failure))
      setLoading(false)
    }
  }, [])

  const openPicker = React.useCallback(async path => {
    setPicker({ path: path || '', entries: [], parent: null, loading: true, error: '' })
    try {
      const listing = await api('/browse', { path: path || '' })
      setPicker({ path: listing.path, parent: listing.parent, entries: listing.entries, loading: false, error: '' })
    } catch (failure) {
      setPicker(current => (current ? { ...current, loading: false, error: String(failure.message || failure) } : current))
    }
  }, [])

  const chooseRoot = React.useCallback(async path => {
    if (!path) return
    try {
      await api('/roots', { roots: [path] })
      setPicker(null)
      setRoot(null)
      setLevels({}); levelsRef.current = {}
      setTabs([])
      setActive(null)
      setIndex(null)
      await loadRoot()
    } catch (failure) {
      setToast(String(failure.message || failure))
    }
  }, [loadRoot])

  React.useEffect(() => { void loadRoot() }, [loadRoot])

  React.useEffect(() => {
    let stopped = false
    const tick = async () => {
      try {
        const value = await api('/status')
        if (stopped) return
        setIndex(value.index)
        setPluginDir(value.pluginDir || '')
        if (Array.isArray(value.workingSet)) {
          setWorkingSet(value.workingSet.map(item => ({ ...item, name: basename(item.path) })))
        }
      } catch {
        // The host may be reloading.
      }
    }
    void tick()
    const timer = setInterval(tick, 8000)
    return () => { stopped = true; clearInterval(timer) }
  }, [])

  const toggleFollow = React.useCallback(() => {
    setFollowAgent(current => {
      const next = !current
      try { localStorage.setItem('dsh.code-view.follow', next ? '1' : '0') } catch { /* quota */ }
      return next
    })
  }, [])

  const refreshWorkingSet = React.useCallback(async () => {
    try {
      const value = await api('/working-set')
      if (Array.isArray(value.items)) setWorkingSet(value.items)
    } catch {
      // The host may be reloading.
    }
  }, [])

  // Run one of the agent tools (code_flow / code_impact / code_review) and show
  // its text output in a modal.
  const runTool = React.useCallback(async (title, name, args) => {
    setToolView({ open: true, title, text: '', loading: true, error: '' })
    try {
      const value = await api('/tool', { name, args })
      const result = value && value.value ? value.value : null
      const text = result && typeof result.text === 'string' ? result.text : JSON.stringify(result, null, 2)
      setToolView({ open: true, title, text, data: result, loading: false, error: '' })
    } catch (error) {
      setToolView({ open: true, title, text: '', loading: false, error: String(error && error.message ? error.message : error) })
    }
  }, [])

  React.useEffect(() => {
    let stopped = false
    let info = null
    api('/version').then(value => { if (!stopped) info = value }).catch(() => {})
    const timer = setInterval(async () => {
      try {
        const value = await api('/version')
        if (stopped) return
        if (!info) info = value
        if (info.build !== BUILD && value.build !== BUILD && value.build !== 'unknown') {
          stopped = true
          window.location.reload()
        }
      } catch {
        // Retry next tick.
      }
    }, 4000)
    return () => { stopped = true; clearInterval(timer) }
  }, [])

  // Persist the open tabs per root.
  React.useEffect(() => {
    if (!root) return
    const payload = { tabs: tabs.map(tab => tab.path).slice(0, 12), active }
    try { localStorage.setItem('dsh.code-view.tabs:' + root.path, JSON.stringify(payload)) } catch { /* quota */ }
  }, [root, tabs, active])

  React.useEffect(() => {
    try { localStorage.setItem('dsh.code-view.treeWidth', String(treeWidth)) } catch { /* quota */ }
  }, [treeWidth])

  // Load the active tab's content when it was restored lazily.
  React.useEffect(() => {
    const tab = tabs.find(item => item.path === active)
    if (!tab || !tab.loading || tab.lines !== null || tab.external) return
    void loadTabContent(tab.path)
  }, [active, tabs])

  const loadTabContent = React.useCallback(async path => {
    try {
      const imageExt = extname(path).toLowerCase().replace(/^\./, '')
      if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico'].includes(imageExt)) {
        const response = await fetch(API + '/raw', { method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-code-view': '1' }, body: JSON.stringify({ path }) })
        if (!response.ok) throw new Error('读取图片失败 HTTP ' + response.status)
        const blob = await response.blob()
        const imageUrl = URL.createObjectURL(blob)
        setTabs(previous => previous.map(tab => (tab.path === path
          ? { ...tab, loading: false, lines: [], imageUrl, outline: { types: [] } }
          : tab)))
        return
      }
      const page = await api('/read', { path, offset: 1, limit: 8000 })
      let outline = null
      try { outline = await api('/outline', { path }) } catch { outline = { types: [], error: true } }
      setTabs(previous => previous.map(tab => (tab.path === path
        ? { ...tab, loading: false, lines: page.lines, encoding: page.encoding, totalLines: page.totalLines, bytes: page.bytes, mtime: page.mtime, binary: page.binary === true, outline }
        : tab)))
    } catch (failure) {
      const message = String(failure.message || failure)
      setTabs(previous => previous.map(tab => (tab.path === path
        ? { ...tab, loading: false, lines: [], error: message }
        : tab)))
      if (message.includes('outside configured roots')) {
        setToast('该文件不在当前项目根目录下，请重新选择目录')
        setTabs(previous => previous.filter(tab => tab.path !== path))
      }
    }
  }, [])

  const pushHistory = React.useCallback(entry => {
    const history = historyRef.current
    history.list = history.list.slice(0, history.index + 1)
    history.list.push(entry)
    history.index = history.list.length - 1
  }, [])

  const openFile = React.useCallback(async (path, line, options = {}) => {
    if (openPreview && sessionId) {
      const delegatedExt = extname(path).toLowerCase().replace(/^\./, '')
      if (DELEGATED_EXTENSIONS.has(delegatedExt)) {
        const opened = openPreview(sessionId, path, line)
        if (opened) {
          setToast(t('openedPreview') + ' ' + basename(path))
          return
        }
      }
    }
    const preview = options.preview === true
    setActive(path)
    setTabs(previous => {
      const existing = previous.find(tab => tab.path === path)
      if (existing) {
        return previous.map(tab => (tab.path === path && !preview && tab.preview ? { ...tab, preview: false } : tab))
      }
      // A preview tab replaces the current one instead of growing the strip;
      // double-click (or opening from search/definition) pins it.
      const base = preview
        ? previous.map(tab => (tab.preview && (tab.editing || tab.dirty) ? { ...tab, preview: false } : tab)).filter(tab => !tab.preview)
        : previous
      return [...base, { path, name: basename(path), loading: true, lines: null, preview }]
    })
    const existing = tabsRef.current.find(tab => tab.path === path)
    if (!existing || existing.lines === null) await loadTabContent(path)
    if (line) setTimeout(() => scrollToLine(line), 40)
  }, [loadTabContent, openPreview, scrollToLine, sessionId, t])

  const openLocation = React.useCallback((location, remember = true) => {
    if (!location || !location.path) return
    const target = { path: location.path, line: location.line || 1, col: location.col || 1 }
    if (remember) pushHistory(target)
    setCursor({ line: target.line, col: target.col })
    if (target.path === activeRef.current) {
      scrollToLine(target.line)
      return
    }
    void openFile(target.path, target.line)
  }, [openFile, pushHistory, scrollToLine])

  React.useEffect(() => {
    if (!props.initialPath) return
    openLocation({ path: props.initialPath, line: props.initialLine || 1, col: 1 }, false)
  }, [props.initialPath, props.initialLine, openLocation])

  const captureSelection = React.useCallback(() => {
    if (!activeTab || activeTab.editing) return
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      setSelectionPop(null)
      return
    }
    const text = selection.toString()
    if (!text || !text.trim()) { setSelectionPop(null); return }
    const range = selection.getRangeAt(0)
    const startLine = range.startContainer.parentElement?.closest('.cv-line')?.getAttribute('data-line')
    const endLine = range.endContainer.parentElement?.closest('.cv-line')?.getAttribute('data-line')
    if (!startLine) { setSelectionPop(null); return }
    const rect = range.getBoundingClientRect()
    setSelectionPop({
      text,
      start: Number(startLine) || 1,
      end: Number(endLine) || Number(startLine) || 1,
      path: activeTab.path,
      x: Math.max(8, Math.min(window.innerWidth - 132, rect.right - 64)),
      y: Math.max(8, Math.min(window.innerHeight - 52, rect.bottom + 8)),
    })
  }, [activeTab])

  const chooseConversation = React.useCallback(async () => {
    const current = selectionPop
    if (!current) return
    const relativePath = root && String(current.path).toLowerCase().startsWith(String(root.path).toLowerCase())
      ? String(current.path).slice(root.path.length).replace(/^[\\/]/, '')
      : current.path
    const lang = languageOf(current.path)
    const header = relativePath + ':' + current.start + (current.end > current.start ? '-' + current.end : '')
    const body = current.text.length <= 500 ? '\n```' + (lang === 'text' ? '' : lang) + '\n' + current.text + '\n```' : ''
    const payload = header + body
    const sessions = ctx && (ctx.sessions || (typeof ctx.get === 'function' ? ctx.get('sessions') : null))
    let snapshot = null
    try { snapshot = sessions && sessions.list && sessions.list.getSnapshot() } catch { snapshot = null }
    const ids = snapshot && Array.isArray(snapshot.ids) ? snapshot.ids : []
    const showFallbackChooser = message => {
      const overlay = document.createElement('div')
      overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(8,10,14,.55);display:flex;align-items:center;justify-content:center;'
      const panel = document.createElement('div')
      panel.style.cssText = 'width:min(480px,90vw);padding:16px;border-radius:10px;background:#1b1e23;color:#f0f3f8;border:1px solid #3a4150;box-shadow:0 18px 48px rgba(0,0,0,.45);font:13px/1.45 system-ui,sans-serif;'
      const title = document.createElement('div')
      title.textContent = '加入对话'
      title.style.cssText = 'font-size:14px;font-weight:600;margin-bottom:8px;'
      const hint = document.createElement('div')
      hint.textContent = message
      hint.style.cssText = 'font-size:11px;color:#9aa4b2;margin-bottom:10px;'
      const preview = document.createElement('pre')
      preview.textContent = payload
      preview.style.cssText = 'max-height:180px;overflow:auto;margin:0 0 12px;padding:8px;border-radius:6px;background:#10141c;color:#dce6f5;white-space:pre-wrap;word-break:break-word;font:11px/1.5 ui-monospace,Consolas,monospace;'
      const actions = document.createElement('div')
      actions.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;'
      const copy = document.createElement('button')
      copy.type = 'button'
      copy.textContent = '复制引用'
      copy.style.cssText = 'height:28px;padding:0 12px;border:0;border-radius:6px;background:#1f6feb;color:#fff;font-weight:600;cursor:pointer;'
      const close = document.createElement('button')
      close.type = 'button'
      close.textContent = '关闭'
      close.style.cssText = 'height:28px;padding:0 10px;border-radius:6px;border:1px solid #3a4150;background:#242a35;color:#f0f3f8;cursor:pointer;'
      const remove = () => overlay.remove()
      close.addEventListener('click', remove)
      overlay.addEventListener('mousedown', event => { if (event.target === overlay) remove() })
      copy.addEventListener('click', async () => {
        const ok = await copyText(payload)
        copy.textContent = ok ? '已复制' : '复制失败'
        setTimeout(remove, 500)
      })
      actions.append(close, copy)
      panel.append(title, hint, preview, actions)
      overlay.appendChild(panel)
      document.body.appendChild(overlay)
    }
    if (!sessions || ids.length === 0) {
      showFallbackChooser('当前宿主没有可选的对话列表。可以先复制引用，再粘贴到输入框。')
      setSelectionPop(null)
      return
    }

    const overlay = document.createElement('div')
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(8,10,14,.55);display:flex;align-items:center;justify-content:center;'
    const panel = document.createElement('div')
    panel.style.cssText = 'width:min(420px,88vw);padding:16px;border-radius:10px;background:#1b1e23;color:#f0f3f8;border:1px solid #3a4150;box-shadow:0 18px 48px rgba(0,0,0,.45);font:13px/1.45 system-ui,sans-serif;'
    const title = document.createElement('div')
    title.textContent = '选择对话'
    title.style.cssText = 'font-size:14px;font-weight:600;margin-bottom:10px;'
    const hint = document.createElement('div')
    hint.textContent = '选择要放入引用的对话；会复制引用并切换到该对话。'
    hint.style.cssText = 'font-size:11px;color:#9aa4b2;margin-bottom:10px;'
    const select = document.createElement('select')
    select.style.cssText = 'width:100%;height:32px;margin-bottom:12px;border-radius:6px;border:1px solid #3a4150;background:#10141c;color:#f0f3f8;padding:0 8px;'
    for (const id of ids) {
      const summary = snapshot.byId && snapshot.byId[id] || {}
      const option = document.createElement('option')
      option.value = id
      option.textContent = String(summary.title || summary.name || id)
      if (String(id) === String(sessionId)) option.selected = true
      select.appendChild(option)
    }
    const actions = document.createElement('div')
    actions.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;'
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.textContent = '取消'
    cancel.style.cssText = 'height:28px;padding:0 10px;border-radius:6px;border:1px solid #3a4150;background:#242a35;color:#f0f3f8;cursor:pointer;'
    const confirm = document.createElement('button')
    confirm.type = 'button'
    confirm.textContent = '复制并切换'
    confirm.style.cssText = 'height:28px;padding:0 12px;border:0;border-radius:6px;background:#1f6feb;color:#fff;font-weight:600;cursor:pointer;'
    const close = () => { overlay.remove() }
    cancel.addEventListener('click', close)
    overlay.addEventListener('mousedown', event => { if (event.target === overlay) close() })
    confirm.addEventListener('click', async () => {
      const target = select.value || sessionId
      await copyText(payload)
      close()
      try {
        const ui = ctx && (ctx.uiWorkspace || (typeof ctx.get === 'function' ? ctx.get('uiWorkspace') : null))
        if (ui && typeof ui.openSession === 'function') ui.openSession(target)
      } catch { /* copied anyway */ }
      setToast('引用已复制；已切换到所选对话，粘贴到输入框即可')
    })
    actions.append(cancel, confirm)
    panel.append(title, hint, select, actions)
    overlay.appendChild(panel)
    document.body.appendChild(overlay)
    setSelectionPop(null)
  }, [ctx, root, selectionPop, sessionId])

  React.useEffect(() => {
    if (!selectionPop) return
    const close = event => {
      if (event && event.target && event.target.closest && event.target.closest('.cv-selection-pop')) return
      setSelectionPop(null)
    }
    const escape = event => { if (event.key === 'Escape') setSelectionPop(null) }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', escape)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', escape)
      window.removeEventListener('scroll', close, true)
    }
  }, [selectionPop])

  // A fixed menu inside .cv-root is still clipped by the code page's stacking
  // context on some hosts. Render the tiny action on document.body so it is
  // always above the host chrome.
  React.useEffect(() => {
    if (!selectionPop) return
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'cv-selection-pop cv-selection-pop-body'
    button.textContent = '加入对话'
    button.style.left = selectionPop.x + 'px'
    button.style.top = selectionPop.y + 'px'
    // The button lives on document.body, outside the cv-root token scope. Host
    // button themes can otherwise paint it dark-on-dark; pin an explicit,
    // high-contrast palette for both themes.
    button.style.setProperty('background-color', '#1f6feb', 'important')
    button.style.setProperty('color', '#ffffff', 'important')
    button.style.setProperty('border', '0', 'important')
    button.style.setProperty('opacity', '1', 'important')
    button.style.fontWeight = '600'
    button.style.textShadow = '0 1px 2px rgba(0,0,0,.35)'
    button.addEventListener('mousedown', event => event.stopPropagation())
    button.addEventListener('click', event => { event.stopPropagation(); void chooseConversation() })
    document.body.appendChild(button)
    return () => { button.remove() }
  }, [selectionPop, chooseConversation])

  /** Ctrl+Alt+T: toggle between a Java class and its Test counterpart. */
  const openCounterpart = React.useCallback(async () => {
    if (!activeTab || !/\.java$/i.test(activeTab.path)) { setToast(t('noTestPair')); return }
    const path = activeTab.path
    const isTest = /Test\.java$/i.test(path)
    const withoutTest = path.replace(/Test\.java$/i, '.java')
    const candidates = []
    if (isTest) {
      candidates.push(withoutTest)
      candidates.push(withoutTest.replace(/[\\/]test[\\/]/i, match => match.replace(/test/i, 'main')))
    } else {
      candidates.push(path.replace(/\.java$/i, 'Test.java'))
      candidates.push(path.replace(/[\\/]main[\\/]/i, match => match.replace(/main/i, 'test')).replace(/\.java$/i, 'Test.java'))
    }
    for (const candidate of [...new Set(candidates)]) {
      if (candidate === path) continue
      try {
        await api('/read', { path: candidate, offset: 1, limit: 1 })
        openLocation({ path: candidate, line: 1 }, true)
        return
      } catch { /* try the next spelling */ }
    }
    try {
      const term = (isTest ? basename(withoutTest, '.java') : basename(path, '.java') + 'Test')
      const listing = await api('/quick-open', { query: term, limit: 20 })
      const match = (listing.files || []).find(file => file.name === term + '.java' && file.path !== path)
      if (match) { openLocation({ path: match.path, line: 1 }, true); return }
    } catch { /* quick open is best effort */ }
    setToast(t('noTestPair'))
  }, [activeTab, openLocation, t])

  const openSettings = React.useCallback(async () => {
    setSettingsOpen(true)
    setSettingsForm(null)
    try {
      const result = await api('/settings')
      const stored = result.settings || {}
      setSettingsForm({
        excludeText: (stored.exclude || []).join(', '),
        indexRefreshMinutes: stored.indexRefreshMinutes === undefined ? 5 : stored.indexRefreshMinutes,
        exportDocs: stored.exportDocs === true,
        agentInstructions: stored.agentInstructions !== false,
        agentNudges: stored.agentNudges !== false,
        enforceCodeFirst: stored.enforceCodeFirst !== false,
      })
    } catch (failure) {
      setSettingsOpen(false)
      setToast(String(failure.message || failure))
    }
  }, [])

  const saveSettings = React.useCallback(async () => {
    if (!settingsForm) return
    setSettingsSaving(true)
    try {
      await api('/settings', {
        exclude: String(settingsForm.excludeText || '').split(',').map(value => value.trim()).filter(Boolean),
        indexRefreshMinutes: Number(settingsForm.indexRefreshMinutes) || 0,
        exportDocs: settingsForm.exportDocs === true,
        agentInstructions: settingsForm.agentInstructions === true,
        agentNudges: settingsForm.agentNudges === true,
        enforceCodeFirst: settingsForm.enforceCodeFirst === true,
      })
      setSettingsOpen(false)
      setSettingsForm(null)
      setToast(t('savedToast'))
    } catch (failure) {
      setToast(String(failure.message || failure))
    } finally {
      setSettingsSaving(false)
    }
  }, [settingsForm, t])

  const openFromText = React.useCallback((target, line) => {
    if (!target) return
    const base = root ? String(root.path).replace(/[\\/]+$/, '') : ''
    const absolute = /^[A-Za-z]:[\\/]/.test(target) || target.startsWith('/')
      ? target
      : (base ? base + '/' + String(target).replace(/^[\\/]+/, '') : target)
    setToolView(current => ({ ...current, open: false }))
    openLocation({ path: absolute, line: line || 1, col: 1 }, true)
  }, [openLocation, root])

  // Follow mode: open whatever the agent is reading, newest first. The ref
  // keeps a repeated poll of the same entry from re-opening the tab.
  React.useEffect(() => {
    if (!followAgent) return
    const top = workingSet[0]
    if (!top) return
    if (followRef.current.path === top.path && followRef.current.at === top.at) return
    followRef.current = { path: top.path, at: top.at }
    void openFile(top.path, top.line || 0)
  }, [followAgent, workingSet, openFile])

  const openExternal = React.useCallback(async (external, fromPath) => {
    const key = 'external:' + external.fqn
    setTabs(previous => previous.some(tab => tab.path === key)
      ? previous
      : [...previous, { path: key, name: external.fqn.split('.').pop(), loading: true, lines: null, outline: { types: [] }, external: true }])
    setActive(key)
    try {
      const data = await api('/external-class', { fqn: external.fqn, file: fromPath })
      const text = String(data.text || '')
      setTabs(previous => previous.map(tab => tab.path === key
        ? { ...tab, name: data.title || external.fqn.split('.').pop(), loading: false, lines: text.split(/\r?\n/), encoding: 'utf-8', totalLines: 0, outline: { types: [] }, external: true }
        : tab))
      if (external.member) setToast('已打开外部类 ' + external.fqn)
    } catch (failure) {
      setTabs(previous => previous.filter(tab => tab.path !== key))
      setToast(String(failure.message || failure))
    }
  }, [t])

  const jumpFrom = React.useCallback(async (line, col) => {
    if (!activeTab) return
    setToast('')
    const cacheKey = activeTab.path + ':' + line + ':' + col + ':' + engine
    const cached = jumpCache.current.get(cacheKey)
    if (cached && Date.now() - cached.at < 30_000) {
      if (cached.target) { openLocation(cached.target); return }
      if (cached.candidates) { setCandidates(cached.candidates); return }
    }
    const remember = value => {
      jumpCache.current.set(cacheKey, { at: Date.now(), ...value })
      if (jumpCache.current.size > 60) jumpCache.current.delete(jumpCache.current.keys().next().value)
    }
    try {
      const ext = extname(activeTab.path).toLowerCase().replace(/^\./,'')
      const isJs = ['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx'].includes(ext)
      if (isJs) {
        const js = await api('/js-define', { path: activeTab.path, line, column: col }).catch(() => null)
        const jsLocations = js && Array.isArray(js.locations) ? js.locations : []
        if (jsLocations.length === 1) { remember({ target: jsLocations[0] }); openLocation(jsLocations[0]); return }
        if (jsLocations.length > 1) {
          const candidates = { items: jsLocations }
          remember({ candidates })
          setCandidates(candidates)
          return
        }
      }
      const isMarkup = ext === 'xml' || ext === 'html' || ext === 'htm'
      // The index answers in milliseconds; implementations/mapper only refine
      // the target, so a cold engine must not hold the jump hostage.
      const [result, impl, mapper] = await Promise.all([
        isMarkup ? Promise.resolve({ locations: [] }) : api('/define', { path: activeTab.path, line, column: col, engine }),
        isMarkup ? Promise.resolve(null) : settleQuickly(api('/implementations-at', { path: activeTab.path, line, column: col }).catch(() => null), 350),
        settleQuickly(api('/mapper-at', { path: activeTab.path, line, column: col }).catch(() => null), 350),
      ])
      const mapperHits = mapper && Array.isArray(mapper.locations) ? mapper.locations : []
      if (mapperHits.length === 1) { remember({ target: mapperHits[0] }); openLocation(mapperHits[0]); return }
      if (mapperHits.length > 1) { const candidates = { items: mapperHits }; remember({ candidates }); setCandidates(candidates); return }
      if (result.external && result.external.fqn) {
        await openExternal(result.external, activeTab.path)
        return
      }
      const preferred = impl && impl.prefer && Array.isArray(impl.locations) ? impl.locations : []
      if (result.confidence !== 'override' && preferred.length === 1) { remember({ target: preferred[0] }); openLocation(preferred[0]); return }
      if (result.confidence !== 'override' && preferred.length > 1) { const candidates = { items: preferred }; remember({ candidates }); setCandidates(candidates); return }
      if (result.locations && result.locations.length === 1) { remember({ target: result.locations[0] }); openLocation(result.locations[0]); return }
      if (result.candidates && result.candidates.length > 0) { const candidates = { items: result.candidates }; remember({ candidates }); setCandidates(candidates); return }
      if (result.note) { setToast(String(result.note)); return }
      setToast(t('noDefinition'))
    } catch (failure) {
      setToast(String(failure.message || failure))
    }
  }, [activeTab, engine, openLocation, t])

  /** Alt+Click: show the definition inline instead of replacing the current tab. */
  const peekFrom = React.useCallback(async (line, col) => {
    if (!activeTab) return
    setPeek({ loading: true, path: activeTab.path, line, col, target: null, start: 1, preview: '', error: '' })
    try {
      const result = await api('/define', { path: activeTab.path, line, column: col, engine })
      const target = (result.locations && result.locations[0]) || (result.candidates && result.candidates[0]) || null
      if (!target) {
        setPeek(current => (current ? { ...current, loading: false, error: String(result.note || t('noDefinition')) } : current))
        return
      }
      const start = Math.max(1, (target.line || 1) - 10)
      const page = await api('/read', { path: target.path, offset: start, limit: 24 })
      setPeek(current => (current ? { ...current, loading: false, target, start, preview: (page.lines || []).join('\n') } : current))
    } catch (failure) {
      setPeek(current => (current ? { ...current, loading: false, error: String(failure.message || failure) } : current))
    }
  }, [activeTab, engine, t])

  const runReferences = React.useCallback(async () => {
    if (!activeTab) return
    const position = hoverRef.current
    if (!position.line) { setToast(t('noCursor')); return }
    setSideOpen(true)
    setSideTab('refs')
    try {
      const result = await api('/references', { path: activeTab.path, line: position.line, column: position.col, limit: 400, engine })
      setReferences(result)
    } catch (failure) {
      setToast(String(failure.message || failure))
    }
  }, [activeTab, engine])

  const runImplementations = React.useCallback(async () => {
    if (!activeTab) return
    const position = hoverRef.current
    if (!position.line) { setToast(t('noCursor')); return }
    try {
      const result = await api('/implementations-at', { path: activeTab.path, line: position.line, column: position.col })
      const locations = result.locations || []
      if (locations.length === 1) openLocation(locations[0])
      else if (locations.length > 1) setCandidates({ items: locations })
      else setToast(t('noDefinition'))
    } catch (failure) {
      setToast(String(failure.message || failure))
    }
  }, [activeTab, openLocation, t])

  const runCalls = React.useCallback(async () => {
    if (!activeTab) return
    const position = hoverRef.current
    if (!position.line) return
    setSideOpen(true)
    setSideTab('calls')
    setCalls(null)
    try {
      const [callers, callees] = await Promise.all([
        api('/callers', { path: activeTab.path, line: position.line, column: position.col }),
        api('/callees', { path: activeTab.path, line: position.line, column: position.col }),
      ])
      setCalls({ callers: callers.locations || [], callees: callees.locations || [] })
    } catch (failure) {
      setToast(String(failure.message || failure))
    }
  }, [activeTab])

  const toggle = React.useCallback(async entry => {
    setExpanded(previous => {
      const next = new Set(previous)
      if (next.has(entry.path)) next.delete(entry.path)
      else next.add(entry.path)
      return next
    })
    if (!(entry.path in levels)) {
      try {
        const listing = await api('/tree', { path: entry.path })
        setLevels(previous => ({ ...previous, [listing.path]: listing.entries }))
      } catch (failure) {
        setError(String(failure.message || failure))
      }
    }
  }, [levels])

  const openEntry = React.useCallback((entry, preview = true) => {
    pushHistory({ path: entry.path, line: 1, col: 1 })
    void openFile(entry.path, 1, { preview })
  }, [openFile, pushHistory])

  const closeTab = React.useCallback(path => {
    setTabs(previous => {
      const next = previous.filter(tab => tab.path !== path)
      if (activeRef.current === path) setActive(next.length > 0 ? next[next.length - 1].path : null)
      return next
    })
  }, [])

  const quickOpen = React.useCallback(query => {
    clearTimeout(quickTimer.current)
    setQuick(current => (current ? { ...current, query, loading: true } : current))
    const requested = query
    quickTimer.current = setTimeout(async () => {
      try {
        const result = await api('/quick-open', { query: requested, limit: 80 })
        setQuick(current => (current && current.query === requested ? { ...current, items: result.files || [], index: 0, loading: false } : current))
      } catch {
        setQuick(current => (current && current.query === requested ? { ...current, items: [], loading: false } : current))
      }
    }, 90)
  }, [])

  const openQuick = React.useCallback(async () => {
    setQuick({ query: '', items: [], index: 0, loading: true })
    try {
      const result = await api('/quick-open', { query: '', limit: 80 })
      setQuick(current => (current ? { ...current, items: result.files || [], loading: false } : current))
    } catch {
      setQuick(current => (current ? { ...current, items: [], loading: false } : current))
    }
  }, [])

  const openPicked = React.useCallback(file => {
    setQuick(null)
    if (!file) return
    pushHistory({ path: file.path, line: 1, col: 1 })
    void openFile(file.path, 1)
  }, [openFile, pushHistory])


  const tokenLines = React.useMemo(() => {
    if (!activeTab || !activeTab.lines) return []
    const text = activeTab.lines.join('\n')
    const ext = extname(activeTab.path).toLowerCase().replace(/^\./,'')
    return tokenizeByLanguage(text, languageOf(activeTab.path))
  }, [activeTab && activeTab.lines, activeTab && activeTab.path])

  // Brace-based folding: comments and strings do not count.
  const foldRanges = React.useMemo(() => {
    const ranges = new Map()
    const stack = []
    for (let i = 0; i < tokenLines.length; i += 1) {
      for (const token of tokenLines[i]) {
        if (token.cls === 'com' || token.cls === 'str' || token.cls === 'chr') continue
        for (const ch of token.v) {
          if (ch === '{') stack.push(i + 1)
          else if (ch === '}') {
            const start = stack.pop()
            if (start && i + 1 > start + 1) ranges.set(start, i + 1)
          }
        }
      }
    }
    return ranges
  }, [tokenLines])

  const [folded, setFolded] = React.useState(() => new Set())
  React.useEffect(() => { setFolded(new Set()) }, [activeTab && activeTab.path])
  const foldedRanges = React.useMemo(() => {
    const map = new Map()
    for (const start of folded) {
      const end = foldRanges.get(start)
      if (end) map.set(start, end)
    }
    return map
  }, [folded, foldRanges])
  const visibleIndex = React.useMemo(() => {
    const out = []
    let skipUntil = 0
    for (let i = 0; i < tokenLines.length; i += 1) {
      const line = i + 1
      if (line < skipUntil) continue
      out.push(i)
      const end = foldedRanges.get(line)
      if (end && end > line) skipUntil = end + 1
    }
    return out
  }, [tokenLines, foldedRanges])
  const foldStateRef = React.useRef({ ranges: new Map(), folded: new Set() })
  React.useEffect(() => { foldStateRef.current = { ranges: foldRanges, folded: foldedRanges } }, [foldRanges, foldedRanges])
  const toggleFold = React.useCallback(start => {
    setFolded(current => {
      const next = new Set(current)
      if (next.has(start)) next.delete(start)
      else next.add(start)
      return next
    })
  }, [])

  React.useEffect(() => {
    lineCountRef.current = visibleIndex.length
    updateLineWindow()
  }, [visibleIndex, updateLineWindow])

  React.useEffect(() => {
    lineCountRef.current = tokenLines.length
    setLineWindow({ start: 0, end: Math.min(tokenLines.length, 160) })
    const container = codeRef.current
    if (container) container.scrollTop = 0
    // Capture the viewport height once the pane is laid out, so find markers
    // can render before the first scroll event.
    const timer = setTimeout(updateLineWindow, 0)
    return () => clearTimeout(timer)
  }, [activeTab && activeTab.path, tokenLines.length, updateLineWindow])

  React.useEffect(() => {
    if (!activeTab || !activeTab.path) return
    setRecent(current => {
      const next = [{ path: activeTab.path, name: activeTab.name || activeTab.path }, ...current.filter(item => item.path !== activeTab.path)].slice(0, 40)
      try { localStorage.setItem('dsh.code-view.recent', JSON.stringify(next)) } catch { /* storage may be full */ }
      return next
    })
  }, [activeTab && activeTab.path])

  const findHits = React.useMemo(() => {
    if (!find.open || !find.query || !activeTab || !activeTab.lines) return []
    const hits = []
    const WORD = /[A-Za-z0-9_$]/
    if (find.regex) {
      let re = null
      try { re = new RegExp(find.query, find.caseSensitive ? 'g' : 'gi') } catch { return [] }
      for (let i = 0; i < activeTab.lines.length && hits.length < 5000; i += 1) {
        re.lastIndex = 0
        let match
        while (hits.length < 5000) {
          match = re.exec(activeTab.lines[i])
          if (!match) break
          if (match[0] === '') { re.lastIndex += 1; continue }
          hits.push({ line: i + 1, col: match.index + 1, length: match[0].length })
        }
      }
      return hits
    }
    const needle = find.caseSensitive ? find.query : find.query.toLowerCase()
    for (let i = 0; i < activeTab.lines.length && hits.length < 5000; i += 1) {
      const line = activeTab.lines[i]
      const hay = find.caseSensitive ? line : line.toLowerCase()
      let from = 0
      while (hits.length < 5000) {
        const at = hay.indexOf(needle, from)
        if (at < 0) break
        const whole = !find.wholeWord
          || (!WORD.test(line[at - 1] || '') && !WORD.test(line[at + needle.length] || ''))
        if (whole) hits.push({ line: i + 1, col: at + 1, length: needle.length })
        from = at + Math.max(1, needle.length)
      }
    }
    return hits
  }, [find.open, find.query, find.caseSensitive, find.wholeWord, find.regex, activeTab && activeTab.lines])

  const findRanges = React.useMemo(() => {
    const map = new Map()
    if (!find.open || !find.query) return map
    for (const hit of findHits) {
      const list = map.get(hit.line) || []
      list.push({ start: hit.col, end: hit.col + (hit.length || find.query.length) })
      map.set(hit.line, list)
    }
    return map
  }, [findHits, find.open, find.query])

  const currentHit = findHits.length ? findHits[Math.min(find.index, findHits.length - 1)] : null

  const stepHit = React.useCallback(delta => {
    if (!findHits.length) return
    setFind(current => ({ ...current, index: (current.index + delta + findHits.length) % findHits.length }))
  }, [findHits.length])

  const openFind = React.useCallback(() => setFind(current => ({ ...current, open: true })), [])
  const closeFind = React.useCallback(() => setFind(current => ({ ...current, open: false, index: 0 })), [])
  // A project-search result opens the file *and* highlights every occurrence,
  // then positions the cursor on the clicked hit.
  const findFocusLine = React.useRef(0)
  React.useEffect(() => {
    if (!find.open || !findHits.length || !findFocusLine.current) return
    const line = findFocusLine.current
    const index = findHits.findIndex(hit => hit.line === line)
    findFocusLine.current = 0
    if (index >= 0 && index !== find.index) setFind(current => ({ ...current, index }))
  }, [findHits, find.open, find.index])

  React.useEffect(() => {
    if (!root || !active || !String(active).toLowerCase().startsWith(String(root.path).toLowerCase())) return
    let cancelled = false
    const run = async () => {
      const sepChar = root.path.includes('\\') ? '\\' : '/'
      const rel = String(active).slice(root.path.length).replace(/^[\\/]/, '')
      const parts = rel.split(/[\\/]/).filter(Boolean)
      const loaded = {}
      let dir = root.path
      const nextExpanded = new Set()
      for (let i = 0; i < parts.length - 1; i += 1) {
        dir = dir + sepChar + parts[i]
        nextExpanded.add(dir)
        try {
          const listing = await api('/tree', { path: dir })
          loaded[dir] = listing.entries || []
        } catch { /* keep going */ }
      }
      if (cancelled) return
      setLevels(previous => ({ ...previous, ...loaded }))
      setExpanded(previous => {
        const next = new Set(previous)
        nextExpanded.forEach(item => next.add(item))
        return next
      })
      requestAnimationFrame(() => {
        try {
          const row = document.querySelector('.cv-tree-body [data-path]')
          if (!row) return
          const nodes = document.querySelectorAll('.cv-tree-body [data-path]')
          for (const node of nodes) {
            if (node.getAttribute('data-path') === active) { node.scrollIntoView({ block: 'nearest' }); break }
          }
        } catch { /* ignore */ }
      })
    }
    void run()
    return () => { cancelled = true }
  }, [active, root && root.path])

  React.useEffect(() => {
    if (!find.open || !currentHit) return
    scrollToLine(currentHit.line)
  }, [find.open, currentHit, scrollToLine])

  React.useEffect(() => {
    if (!find.open || !findInputRef.current) return
    findInputRef.current.focus()
    findInputRef.current.select()
  }, [find.open])

  React.useEffect(() => {
    if (!projectSearch.open) return
    const term = projectSearch.query.trim()
    if (term.length < 2) {
      setProjectSearch(current => (current.groups.length ? { ...current, groups: [], truncated: false, error: '' } : current))
      return
    }
    let cancelled = false
    const timer = setTimeout(async () => {
      setProjectSearch(current => ({ ...current, loading: true, error: '' }))
      try {
        const result = await api('/search', {
          query: term,
          limit: 300,
          caseSensitive: projectSearch.caseSensitive === true,
          wholeWord: projectSearch.wholeWord === true,
          regex: projectSearch.regex === true,
          glob: projectSearch.glob || '',
          scope: projectSearch.scope || '',
        })
        if (!cancelled) setProjectSearch(current => ({ ...current, loading: false, groups: result.groups || [], truncated: result.truncated === true, indexed: result.indexed === true, next: result.next === undefined ? null : result.next }))
      } catch (failure) {
        if (!cancelled) setProjectSearch(current => ({ ...current, loading: false, error: String(failure.message || failure) }))
      }
    }, 350)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [projectSearch.open, projectSearch.query, projectSearch.caseSensitive, projectSearch.wholeWord, projectSearch.regex, projectSearch.glob, projectSearch.scope])

  const crumbs = React.useMemo(() => {
    if (!activeTab || !activeTab.outline) return []
    const outline = activeTab.outline
    const line = cursor.line
    let type = null
    for (const candidate of outline.types) if (candidate.line <= line) type = candidate
    const items = []
    if (outline.package) items.push({ label: outline.package, line: 1 })
    if (type) {
      items.push({ label: type.name, line: type.line })
      let member = null
      for (const candidate of type.children || []) if (candidate.line <= line) member = candidate
      if (member && member.kind !== 'enumconst') items.push({ label: member.name, line: member.line })
    }
    return items
  }, [activeTab, cursor.line])

  const showTip = React.useCallback(async (line, col, event) => {
    if (line === null || !event) {
      clearTimeout(tipTimer.current)
      setTip(null)
      return
    }
    hoverRef.current = { line, col }
    clearTimeout(tipTimer.current)
    const seq = ++tipSeq.current
    const x = event.clientX
    const y = event.clientY
    tipTimer.current = setTimeout(async () => {
      if (seq !== tipSeq.current || !activeTab) return
      try {
        // Hover is always answered from the index: in precise mode an engine
        // request per mouse move would queue ahead of the click and make it
        // feel slow. The precise engine is warmed for the click instead.
        const info = await api('/hover', { path: activeTab.path, line, column: col, engine: 'index' })
        if (seq !== tipSeq.current) return
        if (!info.signature && !info.doc) return
        setTip({ x, y, signature: info.signature || '', doc: info.doc || '', kind: info.kind || '' })
        if (engine === 'javac') {
          const key = activeTab.path + ':' + line + ':' + col
          if (prefetchRef.current.key !== key) {
            prefetchRef.current = { key, at: Date.now() }
            void api('/define', { path: activeTab.path, line, column: col, engine: 'javac' }).catch(() => {})
          }
        }
      } catch {
        // Hover is best effort.
      }
    }, 380)
  }, [activeTab, engine])

  const startResize = React.useCallback(event => {
    event.preventDefault()
    const startX = event.clientX
    const startWidth = treeWidth
    const move = moveEvent => {
      const next = Math.max(220, Math.min(560, startWidth + moveEvent.clientX - startX))
      setTreeWidth(next)
    }
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }, [treeWidth])

  const sideVisible = sideOpen && Boolean(activeTab)


  const toggleEdit = React.useCallback(() => {
    const active = activeRef.current
    setTabs(previous => previous.map(tab => {
      if (tab.path !== active) return tab
      if (tab.editing) return { ...tab, editing: false, draft: null }
      return { ...tab, editing: true, draft: (tab.lines || []).join('\n') }
    }))
  }, [])

  const saveDraft = React.useCallback(async () => {
    const active = activeRef.current
    const tab = tabsRef.current.find(item => item.path === active && item.editing)
    if (!tab) return
    try {
      const result = await api('/write', { path: tab.path, text: tab.draft || '', baseMtime: tab.mtime })
      setTabs(previous => previous.map(item => item.path === tab.path
        ? { ...item, editing: false, draft: null, dirty: false, mtime: result.mtime, lines: String(tab.draft || '').split(/\r?\n/) }
        : item))
      setToast('已保存')
      void loadGit()
    } catch (failure) {
      const message = String(failure.message || failure)
      setToast(message.includes('changed on disk') ? '文件已在磁盘上被修改，保存已取消，请重新打开后再编辑' : message)
    }
  }, [])

  const loadGit = React.useCallback(async () => {
    setGit(current => ({ ...current, loading: true, error: '' }))
    try {
      const file = activeTab && activeTab.path && !activeTab.path.startsWith('external:')
        ? activeTab.path
        : ''
      const target = file ? file.replace(/[\\/][^\\/]*$/, '') : (root ? root.path : '')
      let result = await api('/git', { path: target })
      let fallback = false
      // In a development checkout the project root is often a subdirectory of
      // another repository while the plugin source itself is a separate repo.
      // If the current file/root has no changes, surface the plugin checkout's
      // changes rather than an empty Git panel. Installed npm copies have no
      // .git here, so /git returns repo=null and this fallback is skipped.
      if ((!result.repo || (result.files || []).length === 0)
        && pluginDir
        && pluginDir !== target
        && !String(target).toLowerCase().startsWith(String(pluginDir).toLowerCase())) {
        try {
          const pluginGit = await api('/git', { path: pluginDir })
          if (pluginGit && pluginGit.repo && (pluginGit.files || []).length > 0) {
            result = pluginGit
            fallback = true
          }
        } catch { /* keep the current target */ }
      }
      setGit({ loading: false, error: '', repo: result.repo || '', branch: result.branch || '', files: result.files || [], at: Date.now(), fallback })
    } catch (failure) {
      setGit({ loading: false, error: String(failure.message || failure), repo: '', branch: '', files: [], fallback: false })
    }
  }, [activeTab && activeTab.path, pluginDir, root && root.path])

  React.useEffect(() => {
    if (sideOpen && sideTab === 'diff') void loadGit()
    // Do not depend on the callback identity here: switching the active file
    // must issue a fresh git read even when the callback is re-created.
  }, [sideOpen, sideTab, activeTab && activeTab.path, root && root.path, pluginDir])

  const loadHistory = React.useCallback(async () => {
    const target = activeTab && activeTab.path && !activeTab.path.startsWith('external:')
      ? activeTab.path
      : (root ? root.path : '')
    setGitHistory(current => ({ ...current, loading: true, error: '' }))
    try {
      const result = await api('/git-log', { path: target })
      setGitHistory({ loading: false, error: '', repo: result.repo || '', commits: result.commits || [] })
    } catch (failure) {
      setGitHistory({ loading: false, error: String(failure.message || failure), repo: '', commits: [] })
    }
  }, [activeTab && activeTab.path, root && root.path])

  React.useEffect(() => {
    if (sideOpen && sideTab === 'diff') void loadHistory()
  }, [sideOpen, sideTab, activeTab && activeTab.path, root && root.path])

  const loadRootGit = React.useCallback(async () => {
    if (!root || !root.path) return
    try {
      const result = await api('/git', { path: root.path })
      setRootGit({ loading: false, error: '', repo: result.repo || '', branch: result.branch || '', files: result.files || [], at: Date.now() })
    } catch (failure) {
      setRootGit({ loading: false, error: String(failure.message || failure), repo: '', branch: '', files: [] })
    }
  }, [root && root.path])

  React.useEffect(() => {
    if (root && root.path) void loadRootGit()
  }, [root && root.path, loadRootGit])

  const editorView = activeTab && activeTab.editing
    ? h('div', { className: 'cv-edit' }, [
        h('div', { key: 'gutter', className: 'cv-edit-gutter', ref: gutterRef },
          String(activeTab.draft || '').split(/\r?\n/).map((_, index) => h('div', { key: index, className: 'cv-edit-ln' }, index + 1))),
        h('textarea', {
          key: 'area',
          ref: editorRef,
          className: 'cv-edit-area',
          spellCheck: false,
          wrap: 'off',
          value: activeTab.draft || '',
          onChange: event => setTabs(previous => previous.map(tab => tab.path === activeTab.path ? { ...tab, draft: event.target.value } : tab)),
          onScroll: event => { if (gutterRef.current) gutterRef.current.scrollTop = event.target.scrollTop },
          onKeyDown: event => {
            if ((event.ctrlKey || event.metaKey) && (event.key === 's' || event.key === 'S')) {
              event.preventDefault()
              event.stopPropagation()
              void saveDraft()
            }
          },
        }),
      ])
    : null

  React.useEffect(() => {
    const onKey = event => {
      const meta = event.ctrlKey || event.metaKey
      if (event.key === 'Escape' && typeView.open) { event.preventDefault(); setTypeView(current => ({ ...current, open: false })); return }
      if (event.key === 'Escape' && diffView.open) { event.preventDefault(); setDiffView(current => ({ ...current, open: false })); return }
      if (event.key === 'Escape' && bookmarkOpen.open) { event.preventDefault(); setBookmarkOpen(current => ({ ...current, open: false })); return }
      if (event.key === 'Escape' && recentOpen.open) { event.preventDefault(); setRecentOpen(current => ({ ...current, open: false })); return }
      if (event.key === 'Escape' && gotoLine.open) { event.preventDefault(); setGotoLine(current => ({ ...current, open: false })); return }
      if (event.key === 'Escape' && structure.open) { event.preventDefault(); setStructure(current => ({ ...current, open: false })); return }
      if (event.key === 'Escape' && everywhere.open) { event.preventDefault(); setEverywhere(current => ({ ...current, open: false })); return }
      if (event.key === 'Escape' && headMenu) { event.preventDefault(); setHeadMenu(null); return }
      if (event.key === 'Escape' && fileMenu) { event.preventDefault(); setFileMenu(null); return }
      if (meta && event.shiftKey && (event.key === 's' || event.key === 'S')) {
        event.preventDefault()
        setEverywhere(current => ({ ...current, open: true }))
        return
      }
      if (meta && event.shiftKey && event.key === 'F11') {
        event.preventDefault()
        setBookmarkOpen({ open: true, query: '', index: 0 })
        return
      }
      if (meta && !event.shiftKey && event.key === 'F11') {
        event.preventDefault()
        toggleBookmark()
        return
      }
      if (meta && !event.shiftKey && (event.key === 'e' || event.key === 'E')) {
        event.preventDefault()
        setRecentOpen({ open: true, query: '', index: 0 })
        return
      }
      if (meta && !event.shiftKey && (event.key === 'h' || event.key === 'H')) {
        event.preventDefault()
        void openTypeHierarchy()
        return
      }
      if (meta && !event.shiftKey && (event.key === 'g' || event.key === 'G')) {
        event.preventDefault()
        setGotoLine({ open: true, value: '' })
        return
      }
      if (meta && event.key === 'F12') {
        event.preventDefault()
        setStructure({ open: true, query: '', index: 0 })
        return
      }
      if (meta && !event.shiftKey && (event.key === 's' || event.key === 'S')) {
        if (activeTab && activeTab.editing) { event.preventDefault(); event.stopPropagation(); void saveDraft() }
        return
      }
      if (meta && (event.key === 'f' || event.key === 'F')) {
        event.preventDefault()
        if (event.shiftKey) setProjectSearch(current => ({ ...current, open: true }))
        else openFind()
        return
      }
      if (event.key === 'F3') { event.preventDefault(); stepHit(event.shiftKey ? -1 : 1); return }
      if (event.key === 'Escape' && find.open) { event.preventDefault(); closeFind(); return }
      if (meta && event.altKey && !event.shiftKey && (event.key === 't' || event.key === 'T')) {
        event.preventDefault()
        void openCounterpart()
        return
      }
      if (meta && !event.shiftKey && !event.altKey && (event.key === 'p' || event.key === 'P')) {
        event.preventDefault()
        void openQuick()
        return
      }
      if (meta && !event.shiftKey && (event.key === 'w' || event.key === 'W')) {
        if (activeRef.current) { event.preventDefault(); closeTab(activeRef.current) }
        return
      }
      if (event.key === 'F12' && !event.shiftKey) {
        if (activeTab) {
          event.preventDefault()
          const position = hoverRef.current
          if (position.line) void jumpFrom(position.line, position.col)
          else setToast(t('noCursor'))
        }
        return
      }
      if (event.shiftKey && event.key === 'F12') {
        event.preventDefault()
        void runReferences()
        return
      }
      if (meta && event.altKey && (event.key === 'h' || event.key === 'H' || event.code === 'KeyH')) {
        event.preventDefault()
        void runCalls()
        return
      }
      if (meta && event.altKey && (event.key === 'b' || event.key === 'B' || event.code === 'KeyB')) {
        event.preventDefault()
        void runImplementations()
        return
      }
      if (event.altKey && event.key === 'ArrowLeft') {
        const history = historyRef.current
        if (history.index > 0) {
          history.index -= 1
          openLocation(history.list[history.index], false)
        }
        return
      }
      if (event.altKey && event.key === 'ArrowRight') {
        const history = historyRef.current
        if (history.index < history.list.length - 1) {
          history.index += 1
          openLocation(history.list[history.index], false)
        }
        return
      }
      if (event.key === 'Escape') {
        setCandidates(null)
        setQuick(null)
        setTip(null)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [activeTab, closeFind, closeTab, find.open, jumpFrom, openFind, openLocation, openQuick, runCalls, runImplementations, runReferences, stepHit, activeTab, saveDraft, fileMenu])

  const openFileMenu = React.useCallback((event, path) => {
    if (!path) return
    event.preventDefault()
    event.stopPropagation()
    const x = Math.min(event.clientX, Math.max(8, window.innerWidth - 236))
    const y = Math.min(event.clientY, Math.max(8, window.innerHeight - 232))
    setFileMenu({ x, y, path, open: tabsRef.current.some(tab => tab.path === path) })
  }, [])

  const copyFile = React.useCallback(async (path, kind) => {
    const name = basename(path)
    const relative = root && path.toLowerCase().startsWith(String(root.path).toLowerCase())
      ? path.slice(root.path.length).replace(/^[\\/]/, '')
      : path
    const tab = tabsRef.current.find(item => item.path === path)
    let text = ''
    if (kind === 'name') text = name
    else if (kind === 'rel') text = relative
    else if (kind === 'abs') text = path
    else if (kind === 'quote') text = '@' + relative

    else if (kind === 'content') {
      if (!tab || !Array.isArray(tab.lines)) { setToast('文件未打开，无法复制内容'); return }
      text = tab.lines.join('\n')
    }
    const ok = await copyText(text)
    setToast(ok ? '已复制' + ({ name: '文件名', rel: '相对路径', abs: '绝对路径', content: '文件内容', quote: '对话引用' }[kind] || '') : '复制失败')
  }, [root && root.path])

  const closeOtherTabs = React.useCallback(path => {
    setTabs(previous => previous.filter(tab => tab.path === path || tab.external === true))
    setActive(path)
  }, [])

  const handleTokenClick = React.useCallback((line, col, event) => {
    const currentTab = tabsRef.current.find(tab => tab.path === activeRef.current)
    const jsTab = currentTab && ['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx'].includes(extname(currentTab.path).toLowerCase().replace(/^\./,''))
    if (currentTab && currentTab.external && !jsTab) return
    hoverRef.current = { line, col }
    setCursor({ line, col })
    if (event.altKey) {
      event.preventDefault()
      void peekFrom(line, col)
      return
    }
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault()
      void jumpFrom(line, col)
    }
  }, [jumpFrom])

  const loadEndpoints = React.useCallback(async (refresh = false) => {
    setApiEndpoints(current => ({ ...current, loading: true, error: '' }))
    try {
      const result = await api('/endpoints', { refresh })
      setApiEndpoints({ loading: false, error: '', items: result.items || [], cached: result.cached === true })
    } catch (failure) {
      setApiEndpoints({ loading: false, error: String(failure.message || failure), items: [], cached: false })
    }
  }, [])

  React.useEffect(() => {
    if (sideOpen && sideTab === 'api') void loadEndpoints()
  }, [sideOpen, sideTab, loadEndpoints])

  React.useEffect(() => {
    if (!everywhere.open) return
    const raw = everywhere.query.trim()
    if (raw === '' || raw.startsWith('>')) {
      setEverywhere(current => (current.items.length ? { ...current, items: [], loading: false } : current))
      return
    }
    const prefix = raw[0]
    const term = (prefix === '/' || prefix === '#') ? raw.slice(1).trim() : raw
    if (term === '') {
      setEverywhere(current => (current.items.length ? { ...current, items: [], loading: false } : current))
      return
    }
    let cancelled = false
    const timer = setTimeout(async () => {
      setEverywhere(current => ({ ...current, loading: true }))
      try {
        const result = await api('/everywhere', { query: term, limit: 80 })
        if (!cancelled) setEverywhere(current => ({ ...current, loading: false, items: result.items || [], index: 0 }))
      } catch {
        if (!cancelled) setEverywhere(current => ({ ...current, loading: false, items: [] }))
      }
    }, 120)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [everywhere.open, everywhere.query])

  const openEverywhereItem = React.useCallback(item => {
    if (!item) return
    setEverywhere(current => ({ ...current, open: false }))
    openLocation({ path: item.path, line: item.line || 1, col: item.col || 1 }, true)
  }, [openLocation])

  const structureItems = React.useMemo(() => {
    const outline = activeTab && activeTab.outline
    if (!outline || !Array.isArray(outline.types)) return []
    const items = []
    for (const type of outline.types) {
      items.push({ kind: type.kind, name: type.name, container: type.fqn, line: type.line })
      for (const child of type.children || []) items.push({ kind: child.kind, name: child.name, container: type.name, line: child.line })
    }
    return items
  }, [activeTab && activeTab.outline])

  const jumpToLine = React.useCallback(value => {
    const total = activeTab ? (activeTab.totalLines || (activeTab.lines ? activeTab.lines.length : 0)) : 0
    const parsed = Number.parseInt(String(value).trim(), 10)
    const target = Math.max(1, Math.min(total || 1, Number.isFinite(parsed) ? parsed : 1))
    setGotoLine(current => ({ ...current, open: false }))
    setCursor({ line: target, col: 1 })
    scrollToLine(target)
  }, [activeTab, scrollToLine])

  const copyCurl = React.useCallback(item => {
    const curl = 'curl -X ' + item.method + " 'http://localhost:8080" + item.path + "'"
    try {
      void navigator.clipboard.writeText(curl)
      setToast('已复制 cURL')
    } catch {
      setToast('复制失败')
    }
  }, [])

  const openTypeHierarchy = React.useCallback(async () => {
    if (!activeTab || !activeTab.path) return
    setTypeView({ open: true, loading: true, error: '', data: null })
    try {
      const result = await api('/type-hierarchy', { path: activeTab.path, line: cursor.line, column: cursor.col })
      setTypeView({ open: true, loading: false, error: result.ok === false ? '无法解析类型' : '', data: result })
    } catch (failure) {
      setTypeView({ open: true, loading: false, error: String(failure.message || failure), data: null })
    }
  }, [activeTab, cursor.line, cursor.col])

  const openDiff = React.useCallback(async file => {
    if (!file) return
    setDiffView({ open: true, loading: true, error: '', file, text: '' })
    try {
      const result = await api('/git-diff', { path: file.path, rel: file.rel })
      setDiffView({ open: true, loading: false, error: result.ok === false ? (result.error || '无法读取 diff') : '', file, text: result.diff || '' })
    } catch (failure) {
      setDiffView({ open: true, loading: false, error: String(failure.message || failure), file, text: '' })
    }
  }, [])

  const openCommitDiff = React.useCallback(async commit => {
    if (!commit || !activeTab) return
    const file = { path: activeTab.path, rel: basename(activeTab.path) }
    setDiffView({ open: true, loading: true, error: '', file, commit, text: '' })
    try {
      const result = await api('/git-commit-diff', { path: activeTab.path, hash: commit.hash })
      setDiffView({
        open: true, loading: false, file, commit,
        error: result.ok === false ? (result.error || '无法读取提交差异') : '',
        text: result.diff || '',
      })
    } catch (failure) {
      setDiffView({ open: true, loading: false, file, commit, text: '', error: String(failure.message || failure) })
    }
  }, [activeTab])

  const toggleBookmark = React.useCallback(() => {
    if (!activeTab || !activeTab.path) return
    const line = cursor.line
    setBookmarks(current => {
      const list = Array.isArray(current[activeTab.path]) ? [...current[activeTab.path]] : []
      const at = list.indexOf(line)
      if (at >= 0) list.splice(at, 1)
      else list.push(line)
      list.sort((a, b) => a - b)
      const next = { ...current }
      if (list.length) next[activeTab.path] = list
      else delete next[activeTab.path]
      try { localStorage.setItem('dsh.code-view.bookmarks', JSON.stringify(next)) } catch { /* storage may be full */ }
      return next
    })
    setToast('已切换书签 L' + line)
  }, [activeTab, cursor.line])

  const bookmarkEntries = React.useMemo(() => {
    const entries = []
    for (const [path, list] of Object.entries(bookmarks)) {
      for (const line of list) entries.push({ path, name: basename(path), line })
    }
    return entries.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line)
  }, [bookmarks])

  const bookmarkSet = React.useMemo(() => {
    const set = new Set()
    if (activeTab && activeTab.path) for (const line of bookmarks[activeTab.path] || []) set.add(line)
    return set
  }, [bookmarks, activeTab && activeTab.path])

  const everywhereActions = React.useMemo(() => [
    { kind: 'action', name: '转到行', detail: 'Ctrl+G', run: () => setGotoLine({ open: true, value: '' }) },
    { kind: 'action', name: '文件结构', detail: 'Ctrl+F12', run: () => setStructure({ open: true, query: '', index: 0 }) },
    { kind: 'action', name: '最近文件', detail: 'Ctrl+E', run: () => setRecentOpen({ open: true, query: '', index: 0 }) },
    { kind: 'action', name: 'Agent 工作集', detail: workingSet.length ? workingSet.length + ' 个文件' : '暂无', run: () => { void refreshWorkingSet(); setWorkOpen({ open: true, query: '', index: 0 }) } },
    { kind: 'action', name: followAgent ? '取消跟随 Agent' : '跟随 Agent 阅读', detail: followAgent ? '已开启' : '自动打开最新文件', run: () => toggleFollow() },
    { kind: 'action', name: '书签', detail: 'Shift+F11', run: () => setBookmarkOpen({ open: true, query: '', index: 0 }) },
    { kind: 'action', name: '类型层次', detail: 'Ctrl+H', run: () => void openTypeHierarchy() },
    { kind: 'action', name: '关于 dsh-code-view', detail: '版本与链接', run: () => setAboutOpen(true) },
    { kind: 'action', name: '设置', detail: '索引与 Agent 选项', run: () => void openSettings() },
    { kind: 'action', name: '打开测试/源码', detail: 'Ctrl+Alt+T', run: () => void openCounterpart() },
    { kind: 'action', name: '全项目搜索', detail: 'Ctrl+Shift+F', run: () => setProjectSearch(current => ({ ...current, open: true })) },
    { kind: 'action', name: 'Spring 接口', detail: '打开接口面板', run: () => { setSideOpen(true); setSideTab('api') } },
    { kind: 'action', name: 'Git 变更', detail: '打开变更面板', run: () => { setSideOpen(true); setSideTab('diff'); void loadGit() } },
    { kind: 'action', name: '刷新索引', detail: '重建名称级索引', run: () => { void api('/reindex', {}).catch(() => {}) } },
    { kind: 'action', name: '切换引擎', detail: '名称级 / javac 精确', run: () => toggleEngine() },
    { kind: 'action', name: '折叠项目树', detail: '收起所有目录', run: () => setExpanded(new Set()) },
    { kind: 'action', name: '重载项目根', detail: '重新读取目录', run: () => { void loadRoot() } },
  ], [toggleEngine, loadGit, loadRoot, workingSet.length, followAgent, refreshWorkingSet, toggleFollow, openCounterpart, openSettings])

  const runEverywhereAction = React.useCallback(action => {
    setEverywhere(current => ({ ...current, open: false }))
    if (action && typeof action.run === 'function') action.run()
  }, [])


  const windowStart = Math.max(0, Math.min(lineWindow.start, visibleIndex.length))
  const windowEnd = Math.max(windowStart, Math.min(lineWindow.end, visibleIndex.length))
  const codePane = activeTab
    ? (activeTab.error || activeTab.binary || activeTab.imageUrl
        ? (activeTab.imageUrl
            ? h('div', { className: 'cv-image-wrap' }, h('img', { className: 'cv-image', src: activeTab.imageUrl, alt: activeTab.name || 'image' }))
            : h('div', { className: 'cv-empty' }, h('div', { className: 'cv-err' }, activeTab.binary ? '二进制文件 · ' + Math.max(1, Math.round(Number(activeTab.bytes || 0) / 1024)) + ' KB · 暂不支持预览' : t('failed') + ': ' + activeTab.error)))
        : (activeTab.loading && activeTab.lines === null
            ? h('div', { className: 'cv-empty' }, t('loading'))
            : h('div', { className: 'cv-code-col' }, [
                find.open ? h('div', { key: 'find', className: 'cv-find' }, [
                  h('input', {
                    key: 'input',
                    ref: findInputRef,
                    className: 'cv-find-input',
                    value: find.query,
                    placeholder: t('findPlaceholder'),
                    onChange: event => setFind(current => ({ ...current, query: event.target.value, index: 0 })),
                    onKeyDown: event => {
                      if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); stepHit(event.shiftKey ? -1 : 1) }
                      else if (event.key === 'Escape') { event.preventDefault(); closeFind() }
                    },
                  }),
                  h('span', { key: 'count', className: 'cv-find-count' }, findHits.length ? ((find.index % findHits.length) + 1) + '/' + findHits.length : '0/0'),
                  h('button', { key: 'prev', className: 'cv-find-btn', title: t('findPrev'), onClick: () => stepHit(-1) }, '↑'),
                  h('button', { key: 'next', className: 'cv-find-btn', title: t('findNext'), onClick: () => stepHit(1) }, '↓'),
                  h('button', { key: 'case', className: 'cv-find-btn' + (find.caseSensitive ? ' is-on' : ''), title: t('caseSensitive'), onClick: () => setFind(current => ({ ...current, caseSensitive: !current.caseSensitive, index: 0 })) }, 'Aa'),
                  h('button', { key: 'word', className: 'cv-find-btn' + (find.wholeWord ? ' is-on' : ''), title: t('findWholeWord'), onClick: () => setFind(current => ({ ...current, wholeWord: !current.wholeWord, index: 0 })) }, '词'),
                  h('button', { key: 'regex', className: 'cv-find-btn' + (find.regex ? ' is-on' : ''), title: t('findRegex'), onClick: () => setFind(current => ({ ...current, regex: !current.regex, index: 0 })) }, '.*'),
                  h('button', { key: 'close', className: 'cv-find-btn', title: t('close'), onClick: closeFind }, '×'),
                ]) : null,
                h('div', { key: 'code', className: 'cv-code-area' }, [
                  h('div', { key: 'scroll', className: 'cv-code-wrap', ref: codeRef, onScroll: updateLineWindow, onMouseUp: captureSelection, onContextMenu: event => openFileMenu(event, activeTab.path) },
                    h('div', { className: 'cv-code' }, [
                      windowStart > 0 ? h('div', { key: 'pad-top', style: { height: windowStart * 20 + 'px' } }) : null,
                      visibleIndex.slice(windowStart, windowEnd).map((lineIndex, offset) => {
                        const index = lineIndex
                        const tokens = tokenLines[index] || []
                        return h(CodeLine, {
                          key: index,
                          tokens,
                          lineNumber: index + 1,
                          current: cursor.line === index + 1,
                          flash: flashLine === index + 1,
                          bookmarked: bookmarkSet.has(index + 1),
                          hits: findRanges.get(index + 1),
                          activeCol: currentHit && currentHit.line === index + 1 ? currentHit.col : 0,
                          foldable: foldRanges.has(index + 1),
                          collapsed: folded.has(index + 1),
                          onToggleFold: () => toggleFold(index + 1),
                          onTokenClick: handleTokenClick,
                          onTokenHover: showTip,
                        })
                      }),
                      windowEnd < visibleIndex.length ? h('div', { key: 'pad-bottom', style: { height: (visibleIndex.length - windowEnd) * 20 + 'px' } }) : null,
                    ])
                  ),
                  // Match markers live outside the scroll container so a long line
                  // (horizontal scroll) does not push them off screen.
                  findHits.length > 0 && scrollState.height > 0 ? h('div', { key: 'marks', className: 'cv-find-marks' },
                    findHits.slice(0, 800).map((hit, index) => {
                      const top = 10 + (hit.line - 1) * 20 - scrollState.top
                      if (top < 0 || top > scrollState.height - 3) return null
                      return h('div', {
                        key: 'm' + index,
                        className: 'cv-find-mark' + (currentHit && currentHit.line === hit.line ? ' is-current' : ''),
                        style: { top: top + 'px' },
                      })
                    })) : null,
                ])
              ])))
    : h(EmptyPane, { t })

  return h('div', {
    className: 'cv-root cv-' + theme + (eye ? ' cv-eye' : ''),
    ref: rootRef,
    style: viewHeight ? { height: viewHeight + 'px', maxHeight: viewHeight + 'px' } : undefined,
  }, [
    h('style', { key: 'style' }, STYLES),
    h('div', { key: 'head', className: 'cv-head' }, [
      h('button', { key: 'project', className: 'cv-project', title: root ? root.path : t('openFolder'), onClick: () => void openPicker(root ? root.path : '') }, [
        h(IconFolder, { key: 'icon', size: 14 }),
        h('span', { key: 'name', className: 'cv-project-name' }, root ? root.name : t('openFolder')),
        h('span', { key: 'chev', className: 'cv-project-chev' }, '⌄'),
      ]),
      h('button', { key: 'search', className: 'cv-search-trigger', title: 'Search Everywhere (Ctrl+Shift+S)', onClick: () => setEverywhere(current => ({ ...current, open: true })) }, [
        h('span', { key: 'icon', className: 'cv-search-icon' }, h(IconSearch, { size: 14 })),
        h('span', { key: 'text', className: 'cv-search-label' }, '搜索文件、类、方法、接口…'),
        h('kbd', { key: 'key', className: 'cv-search-kbd' }, 'Ctrl+Shift+S'),
      ]),
      h('span', { key: 'spacer', className: 'cv-head-spacer' }),
      activeTab && activeTab.editing
        ? [h('button', { key: 'save', className: 'cv-action-btn primary', onClick: () => void saveDraft() }, '保存'), h('button', { key: 'cancel', className: 'cv-action-btn', onClick: toggleEdit }, '取消')]
        : (activeTab && !activeTab.external && !activeTab.binary && !activeTab.imageUrl && Array.isArray(activeTab.lines) && (!activeTab.totalLines || activeTab.totalLines <= activeTab.lines.length)
            ? h('button', { key: 'edit', className: 'cv-action-btn', title: '编辑（Ctrl+S 保存）', onClick: toggleEdit }, '编辑')
            : null),
      h('button', { key: 'report', className: 'cv-icon-btn', title: 'Agent 报表', onClick: () => setReportOpen(true) }, h(IconChart, { size: 15 })),
      h('button', { key: 'settings', className: 'cv-icon-btn', title: t('settingsTitle'), onClick: () => void openSettings() }, h(IconSettings, { size: 15 })),
      h('button', { key: 'side', className: 'cv-icon-btn' + (sideVisible ? ' is-on' : ''), title: '侧栏', onClick: () => setSideOpen(open => !open) }, h(IconOutline, { size: 15 })),
      h('button', { key: 'more', className: 'cv-icon-btn', title: '更多操作', onClick: event => { event.stopPropagation(); const rect = event.currentTarget.getBoundingClientRect(); setHeadMenu(current => current ? null : { x: Math.max(8, rect.right - 250), y: rect.bottom + 6 }) } }, '⋯'),
    ]),
    headMenu ? h(HeaderMenu, {
      key: 'headmenu',
      menu: headMenu,
      onClose: () => setHeadMenu(null),
      items: [
        { label: '文件结构', hint: 'Ctrl+F12', run: () => setStructure({ open: true, query: '', index: 0 }) },
        { label: '类型层次', hint: 'Ctrl+H', run: () => void openTypeHierarchy() },
        { label: '转到行', hint: 'Ctrl+G', run: () => setGotoLine({ open: true, value: '' }) },
        { sep: true },
        { label: '查找引用', hint: 'Shift+F12', run: () => void runReferences() },
        { label: '转到实现', hint: 'Ctrl+Alt+B', run: () => void runImplementations() },
        { label: '调用层次', hint: 'Ctrl+Alt+H', run: () => void runCalls() },
        { sep: true },
        { label: 'Agent 调用链', hint: 'flow', run: () => { if (activeTab) void runTool('调用链 · ' + activeTab.name, 'code_flow', { entry: activeTab.path + ':' + cursor.line }) } },
        { label: 'Agent 影响面', hint: 'impact', run: () => { if (activeTab) void runTool('影响面 · ' + activeTab.name, 'code_impact', { subject: activeTab.path + ':' + cursor.line }) } },
        { label: 'Agent 改动审阅', hint: 'review', run: () => void runTool('改动审阅', 'code_review', {}) },
        { label: '代码检查', hint: 'audit', run: () => void runTool('代码检查', 'code_audit', { limit: 3 }) },
        { label: '项目约定', hint: 'conventions', run: () => void runTool('项目约定', 'code_conventions', {}) },
        { sep: true },
        { label: 'Git 变更', run: () => { setSideOpen(true); setSideTab('diff'); void loadGit() } },
        { label: 'Spring 接口', run: () => { setSideOpen(true); setSideTab('api') } },
        { label: '全项目搜索', hint: 'Ctrl+Shift+F', run: () => setProjectSearch(current => ({ ...current, open: true })) },
        { label: '书签', hint: 'Shift+F11', run: () => setBookmarkOpen({ open: true, query: '', index: 0 }) },
        { sep: true },
        { label: '折叠项目树', run: () => setExpanded(new Set()) },
        { label: '刷新索引', hint: '增量重建', run: () => { void api('/reindex', {}).catch(() => {}) } },
        { label: '压缩索引', hint: 'FTS 优化 + VACUUM', run: async () => {
          setToast('压缩索引中…')
          try {
            const result = await api('/index/compact', {})
            setToast(result && result.ok ? '索引已压缩' : '压缩失败')
          } catch (failure) {
            setToast('压缩失败: ' + String(failure.message || failure))
          }
        } },
        { label: '重载项目根', run: () => { void loadRoot() } },
        { label: '导出索引文档', run: async () => { try { const result = await api('/export-docs', {}); setToast('已导出 ' + ((result.modules || []).length) + ' 个模块') } catch (failure) { setToast('导出失败: ' + String(failure.message || failure)) } } },
        { sep: true },
        { label: 'Agent 报表', hint: '调用与节省', run: () => setReportOpen(true) },
        { label: '设置', hint: '索引与 Agent', run: () => void openSettings() },
        { label: '关于 dsh-code-view', hint: '版本与链接', run: () => setAboutOpen(true) },
        { label: '护眼模式', hint: eye ? '开' : '关', active: eye, run: () => setEye(value => !value) },
        { label: '精确引擎', hint: engine === 'javac' ? '开' : '关', active: engine === 'javac', run: () => toggleEngine() },
      ],
    }) : null,
    h('div', { key: 'body', className: 'cv-body' }, [
      h(TreePane, {
        onMenu: openFileMenu,
        key: 'tree', root, levels, expanded, active, error, loading, width: treeWidth, gitByPath, t,
        onToggle: toggle, onOpen: openEntry, onResizeStart: startResize,
        onRefresh: () => { setExpanded(new Set()); setLevels({}); levelsRef.current = {}; void loadRoot() },
        onCollapse: () => setExpanded(new Set()),
        onPick: () => void openPicker(root ? root.path : ''),
      }),
      h('div', { key: 'editor', className: 'cv-editor' }, [
        h(TabBar, { key: 'tabs', tabs, active, onSelect: path => { setActive(path); const tab = tabsRef.current.find(item => item.path === path); if (tab && tab.lines === null) void loadTabContent(path) }, onClose: closeTab, onMenu: openFileMenu }),
        activeTab ? h(Breadcrumbs, { key: 'bread', crumbs, onJump: line => { setCursor({ line, col: 1 }); scrollToLine(line) } }) : null,
        codePane,
        h(StatusBar, {
          key: 'status', activeTab, cursor, index, toast, sideOpen: sideVisible, hasRoot: Boolean(root), engine, onToggleEngine: toggleEngine, t,
          onToggleSide: () => setSideOpen(open => !open), onRefresh: () => { setExpanded(new Set()); setLevels({}); levelsRef.current = {}; void loadRoot() },
        }),
      ]),
      sideVisible ? h(SidePane, {
        key: 'side', tab: sideTab, outline: activeTab.outline, references, calls, git, history: gitHistory, endpoints: apiEndpoints,
        currentFile: activeTab.path, t,
        onOpenDiff: openDiff,
        onOpenCommit: openCommitDiff,
        onCopyCurl: copyCurl,
        onOpenEndpoint: item => openLocation({ path: item.file, line: item.line || 1, col: 1 }, true),
        onRefreshEndpoints: () => void loadEndpoints(true),
        onOpenGitFile: file => openLocation({ path: file.path, line: (file.hunks && file.hunks[0] && file.hunks[0].line) || 1 }, true),
        onRefreshGit: () => { void loadGit(); void loadHistory() },
        onSelectTab: setSideTab,
        onJump: line => { setCursor({ line, col: 1 }); scrollToLine(line) },
        onJumpRef: (path, line) => openLocation({ path, line, col: 1 }),
      }) : null,
    ]),
    fileMenu ? h(FileMenu, {
      key: 'filemenu', menu: fileMenu,
      onClose: () => setFileMenu(null),
      onCopy: (path, kind) => void copyFile(path, kind),
      onCloseTab: path => closeTab(path),
      onCloseOthers: path => closeOtherTabs(path),
    }) : null,
    everywhere.open ? h(EverywhereModal, {
      key: 'everywhere',
      actions: everywhereActions,
      state: everywhere,
      onQuery: patch => setEverywhere(current => ({ ...current, ...patch })),
      onClose: () => setEverywhere(current => ({ ...current, open: false })),
      onOpen: item => (item && item.kind === 'action' ? runEverywhereAction(item) : openEverywhereItem(item)),
    }) : null,
    typeView.open ? h(TypeModal, {
      key: 'type',
      state: typeView,
      onClose: () => setTypeView(current => ({ ...current, open: false })),
      onOpen: item => {
        if (!item || !item.path) return
        setTypeView(current => ({ ...current, open: false }))
        openLocation({ path: item.path, line: item.line || 1, col: 1 }, true)
      },
    }) : null,
    diffView.open ? h(DiffModal, {
      key: 'diff',
      state: diffView,
      onClose: () => setDiffView(current => ({ ...current, open: false })),
    }) : null,
    toolView.open ? h(ToolOutputModal, {
      key: 'toolout',
      state: toolView,
      onClose: () => setToolView(current => ({ ...current, open: false })),
      onOpen: openFromText,
    }) : null,
    bookmarkOpen.open ? h(BookmarksModal, {
      key: 'bookmarks',
      state: bookmarkOpen,
      items: bookmarkEntries,
      onQuery: patch => setBookmarkOpen(current => ({ ...current, ...patch })),
      onClose: () => setBookmarkOpen(current => ({ ...current, open: false })),
      onOpen: item => {
        if (!item) return
        setBookmarkOpen(current => ({ ...current, open: false }))
        openLocation({ path: item.path, line: item.line || 1, col: 1 }, true)
      },
    }) : null,
    recentOpen.open ? h(RecentModal, {
      key: 'recent',
      state: recentOpen,
      items: recent,
      onQuery: patch => setRecentOpen(current => ({ ...current, ...patch })),
      onClose: () => setRecentOpen(current => ({ ...current, open: false })),
      onOpen: item => {
        if (!item) return
        setRecentOpen(current => ({ ...current, open: false }))
        openLocation({ path: item.path, line: 1, col: 1 }, true)
      },
    }) : null,
    workOpen.open ? h(WorkingSetModal, {
      key: 'working',
      state: workOpen,
      items: workingSet,
      follow: followAgent,
      onToggleFollow: toggleFollow,
      onQuery: patch => setWorkOpen(current => ({ ...current, ...patch })),
      onClose: () => setWorkOpen(current => ({ ...current, open: false })),
      onOpen: item => {
        if (!item) return
        setWorkOpen(current => ({ ...current, open: false }))
        openLocation({ path: item.path, line: item.line || 1, col: 1 }, true)
      },
    }) : null,
    gotoLine.open ? h(GoToLineModal, {
      key: 'goto',
      state: gotoLine,
      total: activeTab ? (activeTab.totalLines || (activeTab.lines ? activeTab.lines.length : 0)) : 0,
      onChange: value => setGotoLine(current => ({ ...current, value })),
      onClose: () => setGotoLine(current => ({ ...current, open: false })),
      onGo: value => jumpToLine(value),
    }) : null,
    structure.open ? h(StructureModal, {
      key: 'structure',
      state: structure,
      items: structureItems,
      onQuery: patch => setStructure(current => ({ ...current, ...patch })),
      onClose: () => setStructure(current => ({ ...current, open: false })),
      onOpen: item => {
        if (!item) return
        setStructure(current => ({ ...current, open: false }))
        setCursor({ line: item.line || 1, col: 1 })
        scrollToLine(item.line || 1)
      },
    }) : null,
    quick ? h('div', { key: 'quick', className: 'cv-mask', onMouseDown: event => { if (event.target === event.currentTarget) setQuick(null) } },
      h('div', { className: 'cv-palette' }, [
        h('div', { key: 'head', className: 'cv-palette-head' }, [
          h(IconSearch, { key: 'icon', size: 15 }),
          h('input', {
            key: 'input',
            className: 'cv-palette-input',
            autoFocus: true,
            placeholder: t('searchPlaceholder'),
            value: quick.query,
            onChange: event => quickOpen(event.target.value),
            onKeyDown: event => {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setQuick(current => current ? { ...current, index: Math.min(current.items.length - 1, current.index + 1) } : current)
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                setQuick(current => current ? { ...current, index: Math.max(0, current.index - 1) } : current)
              } else if (event.key === 'Enter') {
                event.preventDefault()
                const item = quick.items[quick.index] || quick.items[0]
                openPicked(item)
              }
            },
          }),
        ]),
        h('div', { key: 'list', className: 'cv-palette-list' },
          quick.loading
            ? h('div', { className: 'cv-palette-empty' }, t('loading'))
            : (quick.items.length === 0
                ? h('div', { className: 'cv-palette-empty' }, t('noResult'))
                : quick.items.map((file, index2) => h('div', {
                    key: file.path,
                    className: 'cv-palette-item' + (index2 === quick.index ? ' is-active' : ''),
                    onMouseEnter: () => setQuick(current => current ? { ...current, index: index2 } : current),
                    onClick: () => openPicked(file),
                  }, [
                    h('span', { key: 'icon', className: 'cv-file-icon' }, h(IconFile, { ext: extname(file.path), size: 14 })),
                    h('span', { key: 'name', className: 'cv-palette-name' }, file.name),
                    h('span', { key: 'path', className: 'cv-palette-path' }, file.rel),
                  ])))),
      ])) : null,
    projectSearch.open ? h(ProjectSearchModal, {
      key: 'psearch',
      state: projectSearch,
      onQuery: value => setProjectSearch(current => ({ ...current, query: value })),
      onOptions: patch => setProjectSearch(current => ({ ...current, ...patch })),
      history: searchHistory,
      onMore: () => {
        if (!projectSearch.next) return
        const term = projectSearch.query.trim()
        void (async () => {
          try {
            const result = await api('/search', {
              query: term,
              limit: 300,
              offset: projectSearch.next,
              caseSensitive: projectSearch.caseSensitive === true,
              wholeWord: projectSearch.wholeWord === true,
              regex: projectSearch.regex === true,
              glob: projectSearch.glob || '',
              scope: projectSearch.scope || '',
            })
            setProjectSearch(current => {
              if (!current) return current
              const merged = new Map((current.groups || []).map(group => [group.path, { ...group, matches: [...group.matches] }]))
              for (const group of result.groups || []) {
                const existing = merged.get(group.path)
                if (existing) existing.matches.push(...group.matches)
                else merged.set(group.path, group)
              }
              return {
                ...current,
                groups: [...merged.values()],
                next: result.next === undefined ? null : result.next,
                truncated: result.truncated === true,
              }
            })
          } catch (failure) {
            setToast(String(failure.message || failure))
          }
        })()
      },
      onClose: () => setProjectSearch(current => ({ ...current, open: false })),
      onOpen: (path, line) => {
        const term = projectSearch.query.trim()
        rememberSearch(term)
        if (term) {
          findFocusLine.current = line
          setFind(current => ({
            ...current,
            open: true,
            query: term,
            caseSensitive: projectSearch.caseSensitive === true,
            wholeWord: projectSearch.wholeWord === true,
            regex: projectSearch.regex === true,
            index: 0,
          }))
        }
        setProjectSearch(current => ({ ...current, open: false }))
        openLocation({ path, line }, true)
      },
    }) : null,
    peek ? h(PeekModal, {
      key: 'peek',
      state: peek,
      t,
      onClose: () => setPeek(null),
      onOpen: target => { setPeek(null); openLocation(target) },
    }) : null,
    settingsOpen ? h(SettingsModal, {
      key: 'settings',
      form: settingsForm,
      saving: settingsSaving,
      onChange: (key, value) => setSettingsForm(current => (current ? { ...current, [key]: value } : current)),
      onSave: () => void saveSettings(),
      onClose: () => { setSettingsOpen(false); setSettingsForm(null) },
      t,
    }) : null,
    aboutOpen ? h(AboutModal, {
      key: 'about',
      t,
      onClose: () => setAboutOpen(false),
    }) : null,
    reportOpen ? h(ReportModal, {
      key: 'report',
      rootPath: root && root.path ? root.path : '',
      t,
      onClose: () => setReportOpen(false),
    }) : null,
    candidates ? h('div', { key: 'cand', className: 'cv-mask', onMouseDown: event => { if (event.target === event.currentTarget) setCandidates(null) } },
      h('div', { className: 'cv-modal' }, [
        h('div', { key: 'title', className: 'cv-modal-title' }, t('candidates')),
        h('div', { key: 'list', className: 'cv-modal-list' },
          candidates.items.map((item, index2) => h('div', {
            key: index2,
            className: 'cv-cand',
            onClick: () => { setCandidates(null); openLocation(item) },
          }, [
            h('div', { key: 'top', className: 'cv-cand-top' }, [
              h('span', { key: 'name', className: 'cv-cand-name' }, item.name),
              h('span', { key: 'kind', className: 'cv-cand-kind' }, item.kind),
            ]),
            h('div', { key: 'path', className: 'cv-cand-path', title: item.path },
              (item.container ? item.container + ' · ' : '') + item.path + ':' + item.line),
          ]))),
      ])) : null,
    picker ? h('div', { key: 'picker', className: 'cv-mask', onMouseDown: event => { if (event.target === event.currentTarget) setPicker(null) } },
      h('div', { className: 'cv-picker' }, [
        h('div', { key: 'head', className: 'cv-picker-head' }, [
          h(IconFolder, { key: 'icon', size: 15 }),
          h('span', { key: 'title', className: 'cv-picker-title' }, t('pickerTitle')),
          h('span', { key: 'path', className: 'cv-picker-path', title: picker.path || '' }, picker.path || '…'),
        ]),
        h('div', { key: 'list', className: 'cv-picker-list' },
          picker.loading
            ? h('div', { className: 'cv-palette-empty' }, t('loading'))
            : (picker.error
                ? h('div', { className: 'cv-palette-empty cv-err' }, picker.error)
                : (picker.entries.length === 0
                    ? h('div', { className: 'cv-palette-empty' }, t('noResult'))
                    : picker.entries.map(entry => h('div', {
                        key: entry.path,
                        className: 'cv-picker-row',
                        onClick: () => void openPicker(entry.path),
                      }, [
                        h('span', { key: 'icon', className: 'cv-file-icon' }, h(IconFolder, { open: true, size: 15 })),
                        h('span', { key: 'name' }, entry.name),
                      ]))))),
        h('div', { key: 'foot', className: 'cv-picker-foot' }, [
          h('button', { key: 'up', className: 'cv-icon-btn', disabled: !picker.parent, onClick: () => void openPicker(picker.parent || '') }, t('up')),
          h('span', { key: 'spacer', className: 'cv-head-spacer' }),
          h('button', { key: 'cancel', className: 'cv-icon-btn', onClick: () => setPicker(null) }, t('cancel')),
          h('button', { key: 'open', className: 'cv-primary-btn', disabled: !picker.path, onClick: () => void chooseRoot(picker.path) }, t('choose')),
        ]),
      ])) : null,
    tip ? h('div', { key: 'tip', className: 'cv-tip', style: { left: Math.min(tip.x + 14, window.innerWidth - 380), top: tip.y + 16 } }, [
      tip.signature ? h('div', { key: 'sig', className: 'cv-tip-sig' }, tip.signature) : null,
      tip.doc ? h('div', { key: 'doc', className: 'cv-tip-doc' }, tip.doc) : null,
    ]) : null,
  ])
}

function createT(ctx) {
  try {
    if (ctx && ctx.locale && typeof ctx.locale.bind === 'function') return ctx.locale.bind(NS)
  } catch {
    // Fall back to the local dictionary.
  }
  return localT()
}


class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null } }
  static getDerivedStateFromError(error) { return { error } }
  componentDidCatch(error) {
    try {
      void fetch(API + '/client-log', { method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-code-view': '1' }, body: JSON.stringify({ message: String(error && error.message || error), stack: String(error && error.stack || ''), url: location.href }) })
    } catch { /* diagnostics only */ }
  }
  render() {
    if (this.state.error) {
      return h('div', { style: { padding: 16, color: '#f85149', fontFamily: 'monospace', fontSize: 12, whiteSpace: 'pre-wrap' } }, '代码插件出错：' + String(this.state.error && this.state.error.message || this.state.error))
    }
    return this.props.children
  }
}

function PageBoundary(props) {
  return h(ErrorBoundary, null, h(Page, props))
}

function formatNumber(value) {
  const number = Number(value) || 0
  if (number >= 1000000) return (number / 1000000).toFixed(1) + 'M'
  if (number >= 1000) return (number / 1000).toFixed(1) + 'k'
  return String(Math.round(number))
}

function formatGitTime(value) {
  const time = Number(value)
  if (!Number.isFinite(time) || time <= 0) return ''
  const date = new Date(time)
  const pad = number => String(number).padStart(2, '0')
  return pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
}

function ReportModal({ rootPath, t, onClose }) {
  useEscape(onClose)
  const [days, setDays] = React.useState(30)
  const [data, setData] = React.useState(null)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState('')
  const [message, setMessage] = React.useState('')
  const load = React.useCallback(async nextDays => {
    setLoading(true)
    setError('')
    try {
      const value = await api('/report', { days: nextDays, root: '' })
      setData(value || null)
    } catch (failure) {
      setError(String(failure.message || failure))
    } finally {
      setLoading(false)
    }
  }, [rootPath])
  React.useEffect(() => { void load(30) }, [load])
  const changeDays = value => { setDays(value); void load(value) }
  const exportCsv = async () => {
    try {
      const result = await api('/report/export', { days, root: '' })
      const blob = new Blob([result.csv || ''], { type: 'text/csv;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = result.filename || 'dsh-code-view-report.csv'
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    } catch (failure) {
      setMessage(String(failure.message || failure))
    }
  }
  const clear = async () => {
    if (!window.confirm('清空本机的 Agent 报表数据？此操作不可撤销。')) return
    try {
      await api('/report/clear', {})
      setMessage('报表数据已清空')
      void load(days)
    } catch (failure) {
      setMessage(String(failure.message || failure))
    }
  }
  const summary = data?.summary || {}
  const profile = data?.profile || null
  const tools = (data?.tools || []).slice(0, 8)
  const daily = data?.daily || []
  const recent = (data?.recent || []).slice(0, 30)
  const maxSaved = Math.max(1, ...daily.map(row => Number(row.savedTokens) || 0))
  const chartWidth = 640
  const chartHeight = 120
  const barStep = daily.length > 0 ? chartWidth / daily.length : chartWidth
  const maxCalls = Math.max(1, ...tools.map(row => Number(row.calls) || 0))
  const kpis = [
    ['Agent 调用', formatNumber(summary.calls)],
    ['code_* 占比（可比）', ((Number(summary.codeTaskShare) || 0) * 100).toFixed(1) + '%'],
    ['读/搜工具', ((Number(summary.readSearchShare) || 0) * 100).toFixed(1) + '%'],
    ['写工具', ((Number(summary.editShare) || 0) * 100).toFixed(1) + '%'],
    ['成功率', ((Number(summary.successRate) || 0) * 100).toFixed(1) + '%'],
    ['平均耗时', Math.round(Number(summary.avgMs) || 0) + ' ms'],
    ['输出 tokens', formatNumber(summary.outputTokens)],
    ['估算节省', formatNumber(summary.savedTokens)],
    ['节省比例', ((Number(summary.savedRatio) || 0) * 100).toFixed(1) + '%'],
  ]
  const body = loading
    ? h('div', { key: 'loading', className: 'cv-report-empty' }, '正在汇总本机记录…')
    : error
      ? h('div', { key: 'error', className: 'cv-report-empty cv-err' }, error)
      : !data
        ? h('div', { key: 'none', className: 'cv-report-empty' }, '还没有报表数据。')
        : h('div', { key: 'body', className: 'cv-report-body' }, [
            h('div', { key: 'kpis', className: 'cv-report-kpis' }, kpis.map(([label, value]) => h('div', { key: label, className: 'cv-report-kpi' }, [
              h('span', { key: 'v', className: 'cv-report-kpi-value' }, value),
              h('span', { key: 'l', className: 'cv-report-kpi-label' }, label),
            ]))),
            h('div', { key: 'meta', className: 'cv-report-meta' },
              (summary.sessions || 0) + ' 个会话 · ' + (summary.activeDays || 0) + ' 个活跃日 · 可比 code_* ' + formatNumber(summary.codeCalls) + ' / 原生 ' + formatNumber(summary.nativeCodeCalls)
              + ' · 排除非代码调用 ' + formatNumber(summary.excludedCalls) + ' · 全量占比 ' + ((Number(summary.codeShare) || 0) * 100).toFixed(1) + '%'
              + ' · 读/搜 ' + formatNumber(summary.codeReadSearchCalls) + ' / ' + formatNumber(summary.nativeReadSearchCalls)
              + ' · 写 ' + formatNumber(summary.codeEditCalls) + ' / ' + formatNumber(summary.nativeEditCalls)),
            h('div', { key: 'charts', className: 'cv-report-columns' }, [
              h('div', { key: 'chart', className: 'cv-report-card' }, [
                h('div', { key: 't', className: 'cv-report-section-title' }, '每日估算节省 tokens'),
                daily.length === 0
                  ? h('div', { key: 'empty', className: 'cv-report-empty' }, '本时间段还没有调用')
                  : h('svg', { key: 'svg', className: 'cv-report-chart', viewBox: '0 0 ' + chartWidth + ' ' + (chartHeight + 20) }, [
                      ...daily.map((row, index) => {
                        const height = Math.max(1, Math.round((Number(row.savedTokens) || 0) / maxSaved * chartHeight))
                        return h('rect', {
                          key: row.day + index,
                          x: index * barStep + 2,
                          y: chartHeight - height,
                          width: Math.max(2, barStep - 4),
                          height,
                          rx: 2,
                          fill: 'var(--cv-accent)',
                          opacity: .72,
                        })
                      }),
                      h('line', { key: 'axis', x1: 0, y1: chartHeight, x2: chartWidth, y2: chartHeight, stroke: 'var(--cv-border)', strokeWidth: 1 }),
                    ]),
                h('div', { key: 'legend', className: 'cv-report-legend' }, '柱高 = 估算节省；悬停时间范围由上方筛选控制'),
              ]),
              h('div', { key: 'tools', className: 'cv-report-card' }, [
                h('div', { key: 't', className: 'cv-report-section-title' }, '工具分布'),
                tools.length === 0
                  ? h('div', { key: 'empty', className: 'cv-report-empty' }, '暂无')
                  : tools.map(row => h('div', { key: row.tool, className: 'cv-report-tool' }, [
                      h('span', { key: 'n', className: 'cv-report-tool-name' }, row.tool),
                      h('span', { key: 'bar', className: 'cv-report-tool-bar' },
                        h('span', { style: { width: Math.max(2, Math.round(row.calls / maxCalls * 100)) + '%' } })),
                      h('span', { key: 'c', className: 'cv-report-tool-count' }, formatNumber(row.calls)),
                    ])),
              ]),
            ]),
            profile ? h('div', { key: 'profile', className: 'cv-report-profile' }, [
              ['文件', profile.files], ['类型', profile.types], ['方法', profile.members], ['调用点', profile.calls],
              ['表引用', profile.tableRefs], ['配置读取', profile.configRefs],
              ['索引', (Number(profile.indexBytes) / 1048576).toFixed(1) + ' MB'], ['构建', profile.buildMs ? Math.round(profile.buildMs / 1000) + ' s' : '—'],
            ].map(([label, value]) => h('div', { key: label, className: 'cv-report-profile-item' }, [
              h('span', { key: 'v' }, typeof value === 'number' ? formatNumber(value) : value),
              h('span', { key: 'l' }, label),
            ]))) : null,
            h('div', { key: 'recent', className: 'cv-report-card' }, [
              h('div', { key: 't', className: 'cv-report-section-title' }, '最近调用'),
              recent.length === 0
                ? h('div', { key: 'empty', className: 'cv-report-empty' }, '暂无')
                : h('table', { key: 'table', className: 'cv-report-table' }, [
                    h('thead', { key: 'head' }, h('tr', null, ['时间', '工具', '耗时', '节省', '目标'].map(label => h('th', { key: label }, label)))),
                    h('tbody', { key: 'rows' }, recent.map((row, index) => h('tr', { key: index }, [
                      h('td', { key: 'time' }, new Date(row.at).toLocaleString()),
                      h('td', { key: 'tool' }, row.tool),
                      h('td', { key: 'ms' }, Math.round(row.ms) + ' ms'),
                      h('td', { key: 'saved' }, formatNumber(row.savedTokens)),
                      h('td', { key: 'subject', className: 'cv-report-subject', title: row.subject }, row.subject || '—'),
                    ]))),
                  ]),
            ]),
            h('div', { key: 'method', className: 'cv-report-method' },
              '估算口径：统计全部 Agent 工具调用；code_* 占比同时给全量和可比口径——可比口径只和原生 read/grep/edit/write/apply_patch 比，排除 pwsh/Office/网络/MCP/glob 等非代码调用。节省只对 code_* 估算（原生工具无基线）。输出 token = ASCII/4 + 非 ASCII/1.5；基线 = 相关文件字节/4（最多 20 个文件）。节省量是“避免读取”的估算，不是账单数据。'),
          ])
  return h('div', { className: 'cv-mask', role: 'dialog', 'aria-modal': 'true', onMouseDown: event => { if (event.target === event.currentTarget) onClose() } },
    h('div', { className: 'cv-modal cv-report' }, [
      h('div', { key: 'head', className: 'cv-report-head' }, [
        h('span', { key: 'title', className: 'cv-report-title' }, 'Agent 报表'),
        h('span', { key: 'root', className: 'cv-report-root', title: rootPath || '' }, rootPath ? '全部项目 · 画像 ' + basename(rootPath) : '全部项目'),
        h('span', { key: 'spacer', className: 'cv-head-spacer' }),
        ...[7, 30, 90, 0].map(value => h('button', {
          key: 'd' + value,
          className: 'cv-find-btn' + (days === value ? ' is-on' : ''),
          onClick: () => changeDays(value),
        }, value === 0 ? '全部' : value + ' 天')),
        h('button', { key: 'reload', className: 'cv-icon-btn', title: '刷新', onClick: () => void load(days) }, h(IconRefresh, { size: 14 })),
        h('button', { key: 'export', className: 'cv-find-btn', onClick: () => void exportCsv() }, '导出 CSV'),
        h('button', { key: 'clear', className: 'cv-find-btn', onClick: () => void clear() }, '清空'),
        h('button', { key: 'close', className: 'cv-icon-btn', 'aria-label': t('close'), onClick: onClose }, h(IconClose, { size: 13 })),
      ]),
      message ? h('div', { key: 'msg', className: 'cv-report-message' }, message) : null,
      body,
    ]))
}

function AboutModal({ t, onClose }) {
  useEscape(onClose)
  const [info, setInfo] = React.useState(null)
  React.useEffect(() => {
    let alive = true
    api('/version').then(value => { if (alive) setInfo(value) }).catch(() => {})
    return () => { alive = false }
  }, [])
  const link = (label, href) => h('a', { key: label, className: 'cv-about-link', href, target: '_blank', rel: 'noreferrer' }, label)
  return h('div', { className: 'cv-mask', role: 'dialog', 'aria-modal': 'true', onMouseDown: event => { if (event.target === event.currentTarget) onClose() } },
    h('div', { className: 'cv-modal cv-about' }, [
      h('div', { key: 'title', className: 'cv-modal-title' }, 'dsh-code-view'),
      h('div', { key: 'version', className: 'cv-about-version' },
        info && info.version ? 'v' + info.version : '…',
        info && info.build ? h('span', { key: 'build', className: 'cv-about-build' }, ' · build ' + info.build) : null),
      h('div', { key: 'desc', className: 'cv-about-desc' }, 'Java code reading, search and navigation for DeepSeek Harness; an index-backed code intelligence layer for agents.'),
      h('div', { key: 'links', className: 'cv-about-links' }, [
        link('npm', 'https://www.npmjs.com/package/@zhanyao666/dsh-code-view'),
        link('GitHub', 'https://github.com/zhanyao/dsh-code-view'),
        link('Security', 'https://github.com/zhanyao/dsh-code-view/blob/main/docs/SECURITY.md'),
        link('Roadmap', 'https://github.com/zhanyao/dsh-code-view/blob/main/docs/ROADMAP.md'),
      ]),
      h('div', { key: 'meta', className: 'cv-about-meta' }, 'MIT · local-first · no telemetry'),
      h('div', { key: 'actions', className: 'cv-settings-actions' }, [
        h('button', { key: 'close', className: 'cv-find-btn', onClick: onClose }, t('close')),
      ]),
    ]))
}

function SettingsSection({ t }) {
  const theme = useTheme()
  const [form, setForm] = React.useState(null)
  const [status, setStatus] = React.useState(null)
  const [saving, setSaving] = React.useState(false)
  const [busy, setBusy] = React.useState('')
  const [message, setMessage] = React.useState('')
  React.useEffect(() => {
    let alive = true
    Promise.all([api('/settings'), api('/status').catch(() => null)]).then(([result, current]) => {
      if (!alive) return
      const stored = result.settings || {}
      setForm({
        excludeText: (stored.exclude || []).join(', '),
        indexRefreshMinutes: stored.indexRefreshMinutes === undefined ? 5 : stored.indexRefreshMinutes,
        exportDocs: stored.exportDocs === true,
        agentInstructions: stored.agentInstructions !== false,
        agentNudges: stored.agentNudges !== false,
        enforceCodeFirst: stored.enforceCodeFirst !== false,
      })
      setStatus(current)
    }).catch(failure => { if (alive) setMessage(String(failure.message || failure)) })
    return () => { alive = false }
  }, [])
  // The host opens the index in the background. Keep the status card live so a
  // settings page opened during that window fills in instead of staying "—".
  React.useEffect(() => {
    let alive = true
    const poll = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      api('/status').then(next => { if (alive) setStatus(next) }).catch(() => {})
    }
    const timer = setInterval(poll, 3000)
    return () => { alive = false; clearInterval(timer) }
  }, [])
  const update = (key, value) => setForm(current => (current ? { ...current, [key]: value } : current))
  const refreshStatus = () => api('/status').then(setStatus).catch(() => {})
  const save = async () => {
    if (!form) return
    setSaving(true)
    setMessage('')
    try {
      await api('/settings', {
        exclude: String(form.excludeText || '').split(',').map(value => value.trim()).filter(Boolean),
        indexRefreshMinutes: Number(form.indexRefreshMinutes) || 0,
        exportDocs: form.exportDocs === true,
        agentInstructions: form.agentInstructions === true,
        agentNudges: form.agentNudges === true,
        enforceCodeFirst: form.enforceCodeFirst === true,
      })
      setMessage(t('savedToast'))
      await refreshStatus()
    } catch (failure) {
      setMessage(String(failure.message || failure))
    } finally {
      setSaving(false)
    }
  }
  const refreshIndex = async () => {
    if (!hasProject) return
    setBusy('refresh')
    setMessage('')
    try {
      await api('/reindex', {})
      setMessage(t('settingsRefreshStarted'))
      await refreshStatus()
    } catch (failure) {
      setMessage(String(failure.message || failure))
    } finally {
      setBusy('')
    }
  }
  const compactIndex = async () => {
    if (!hasProject) return
    setBusy('compact')
    setMessage('')
    try {
      const result = await api('/index/compact', {})
      setMessage(result && result.ok ? t('settingsCompacted') : t('failed'))
      await refreshStatus()
    } catch (failure) {
      setMessage(String(failure.message || failure))
    } finally {
      setBusy('')
    }
  }
  const row = (label, control, hint) => h('div', { key: label, className: 'cv-settings-row' }, [
    h('span', { key: 'l', className: 'cv-settings-label' }, label),
    control,
    hint ? h('span', { key: 'h', className: 'cv-settings-hint' }, hint) : null,
  ])
  const text = (key, value, placeholder) => h('input', {
    key,
    className: 'cv-settings-input',
    value,
    placeholder,
    onChange: event => update(key, event.target.value),
  })
  const check = (key, checked, label) => h('label', { key, className: 'cv-settings-check' }, [
    h('input', { type: 'checkbox', checked: checked === true, onChange: event => update(key, event.target.checked) }),
    h('span', null, label),
  ])
  const card = (title, description, children) => h('section', { key: title, className: 'cv-settings-card' }, [
    h('div', { key: 'head', className: 'cv-settings-card-head' }, [
      h('div', null, [
        h('h3', { key: 'title', className: 'cv-settings-card-title' }, title),
        description ? h('p', { key: 'desc', className: 'cv-settings-card-desc' }, description) : null,
      ]),
    ]),
    ...(Array.isArray(children) ? children : [children]),
  ])
  const index = status && status.index ? status.index : {}
  const stats = index.stats || {}
  const hasProject = Boolean(status && Array.isArray(status.roots) && status.roots[0])
  const checking = status === null
  const noProject = !checking && !hasProject
  const unavailable = checking || noProject
  const indexState = index.state || ''
  const badgeClass = checking ? 'is-checking' : noProject ? 'is-empty' : indexState === 'ready' ? 'is-ready' : indexState === 'building' ? 'is-building' : indexState === 'error' ? 'is-error' : ''
  const stateText = checking
    ? t('settingsChecking')
    : noProject
      ? t('settingsNoProject')
      : indexState === 'ready'
        ? t('indexReady')
        : indexState === 'building'
          ? t('indexBuilding') + ' ' + String(index.done || 0) + '/' + String(index.total || 0)
          : indexState === 'error' ? t('settingsStatusError') : t('indexIdle')
  const stat = (label, value) => h('div', { key: label, className: 'cv-settings-stat' }, [
    h('b', null, unavailable ? '—' : formatNumber(value || 0)),
    h('span', null, label),
  ])
  return h('div', { className: 'cv-root cv-settings-section cv-' + theme }, [
    h('style', { key: 'style' }, STYLES),
    h('div', { className: 'cv-settings-wrap' }, [
      h('header', { key: 'header', className: 'cv-settings-header' }, [
        h('div', null, [
          h('h2', { key: 'title', className: 'cv-settings-heading' }, t('settingsTitle')),
          h('p', { key: 'subtitle', className: 'cv-settings-subheading' }, t('settingsSubtitle')),
        ]),
        h('span', { key: 'state', className: 'cv-settings-badge ' + badgeClass }, stateText),
      ]),
      card(t('settingsStatus'), null, [
        h('div', { key: 'stats', className: 'cv-settings-stats' }, [
          stat(t('settingsFiles'), stats.files),
          stat(t('settingsTypes'), stats.types),
          stat(t('settingsMembers'), stats.members),
          stat(t('settingsCalls'), stats.calls),
        ]),
        h('div', { key: 'actions', className: 'cv-settings-actions-row' }, [
          h('button', { key: 'refresh', className: 'cv-find-btn', disabled: busy !== '' || !hasProject, onClick: () => void refreshIndex() }, busy === 'refresh' ? t('loading') : t('settingsRefreshIndex')),
          h('button', { key: 'compact', className: 'cv-find-btn', disabled: busy !== '' || !hasProject, onClick: () => void compactIndex() }, busy === 'compact' ? t('loading') : t('settingsCompactIndex')),
        ]),
        noProject ? h('div', { key: 'no-project', className: 'cv-settings-hint' }, t('settingsNoProjectHint')) : null,
      ]),
      form
        ? h('div', { key: 'form', className: 'cv-settings-form' }, [
            card(t('settingsScope'), t('settingsScopeHint'), [
              row(t('excludeLabel'), text('excludeText', form.excludeText, 'target, node_modules, .git')),
            ]),
            card(t('settingsMaintenance'), t('settingsRefreshHint'), [
              row(t('refreshLabel'), text('indexRefreshMinutes', String(form.indexRefreshMinutes ?? 5), '5')),
              check('exportDocs', form.exportDocs, t('exportLabel')),
            ]),
            card(t('settingsAgent'), t('settingsAgentHint'), [
              check('agentInstructions', form.agentInstructions, t('instrLabel')),
              check('agentNudges', form.agentNudges, t('nudgeLabel')),
              check('enforceCodeFirst', form.enforceCodeFirst, t('enforceLabel')),
            ]),
            message ? h('div', { key: 'msg', className: 'cv-settings-message' }, message) : null,
            h('div', { key: 'hint', className: 'cv-settings-footer-note' }, t('settingsHint')),
            h('div', { key: 'footer', className: 'cv-settings-footer' }, [
              h('button', { key: 'save', className: 'cv-find-btn is-on', disabled: saving || busy !== '', onClick: () => void save() }, saving ? t('loading') : t('save')),
            ]),
          ])
        : h('div', { key: 'load', className: 'cv-settings-message' }, message || t('loading')),
    ]),
  ])
}

function apply(ctx) {
  const t = createT(ctx)
  try {
    const report = payload => { try { void fetch(API + '/client-log', { method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-code-view': '1' }, body: JSON.stringify(payload) }) } catch { /* ignore */ } }
    window.addEventListener('error', event => report({ message: String(event.message || ''), stack: String(event.error && event.error.stack || ''), url: location.href }))
    window.addEventListener('unhandledrejection', event => report({ message: String(event.reason && event.reason.message || event.reason || ''), stack: String(event.reason && event.reason.stack || ''), url: location.href }))
  } catch { /* diagnostics only */ }
  const previewAddress = (sessionId, filePath) => {
    const encode = value => encodeURIComponent(String(value)).replace(/%3A/gi, ':')
    const normalized = String(filePath).replace(/\\/g, '/')
    return 'dsh-resource://file/session/' + encode(sessionId) + '/' + normalized.split('/').map(encode).join('/')
  }

  const openPreview = (sessionId, filePath, line) => {
    const service = ctx.sidebarRight
    if (!service || typeof service.openResource !== 'function' || !sessionId) return false
    try {
      service.openResource(previewAddress(sessionId, filePath), line ? { params: { line } } : undefined)
      return true
    } catch (error) {
      try { void fetch(API + '/client-log', { method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-code-view': '1' }, body: JSON.stringify({ message: 'openPreview failed: ' + String(error && error.message || error) }) }) } catch { /* ignore */ }
      return false
    }
  }

  const ViewRoot = props => h(PageBoundary, Object.assign({}, props, { ctx, openPreview }))

  ctx.effect(() => ctx.locale.register(NS, DICT), 'dsh-code-view: dictionaries')
  ctx.effect(() => ctx.slots.inject('conversation.view', () => ctx.slots.register({
    name: 'conversation.view',
    id: PANEL_ID,
    order: 5,
    label: () => t('panel'),
    locale: NS,
    inject: () => ({}),
  }, ViewRoot)), 'dsh-code-view: conversation view')
  const SettingsRoot = props => h(SettingsSection, Object.assign({}, props, { t }))
  ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'code-view',
    order: 60,
    label: () => t('settingsTitle'),
    locale: NS,
    inject: () => ({}),
  }, SettingsRoot)), 'dsh-code-view: settings section')

}

return {
  inject: ['slots', 'locale', 'sidebarRight'],
  apply,
}
