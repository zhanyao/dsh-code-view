/**
 * Node side of the precise (javac Tree API) engine.
 *
 * One JVM per Maven module, started lazily on the first query. The JVM parses
 * and attributes the module's sources, then answers line-delimited JSON
 * requests. Analysis is slow but cached: later queries are milliseconds.
 *
 * The engine is best effort: a missing JDK, a failed javac build, a missing
 * Maven or a module without pom.xml never breaks the caller — the route falls
 * back to the name-level index.
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, statSync, promises as fs } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const READY_TIMEOUT_MS = 240_000
const QUERY_TIMEOUT_MS = 150_000
const CLASSPATH_TIMEOUT_MS = 120_000

/** `path:line: error: message` lines, plus their indented continuation lines. */
function parseDiagnostics(text) {
  const items = []
  const severityOf = (word) => {
    const lower = word.toLowerCase()
    if (lower === 'error' || word === '错误') return 'error'
    if (lower === 'warning' || word === '警告') return 'warning'
    return 'note'
  }
  for (const raw of String(text || '').split(/\r\n|\r|\n/)) {
    const match = /^(.*\.java):(\d+):\s*([^:]+):\s*(.*)$/.exec(raw.trim())
    if (match) {
      items.push({ path: match[1], line: Number(match[2]), severity: severityOf(match[3].trim()), message: match[4].trim() })
      continue
    }
    if (items.length > 0 && /^\s{2,}\S/.test(raw)) {
      const last = items[items.length - 1]
      if (last.message.length < 400) last.message += ' ' + raw.trim()
    }
  }
  return items
}

function pickJdkBin() {
  const candidates = []
  if (process.env.DSH_CODE_VIEW_JAVA_HOME) candidates.push(join(process.env.DSH_CODE_VIEW_JAVA_HOME, 'bin'))
  if (process.env.JAVA_HOME) candidates.push(join(process.env.JAVA_HOME, 'bin'))
  if (process.platform === 'win32') {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)
    for (const root of roots) {
      for (const vendor of ['Java', 'Eclipse Adoptium', join('Microsoft', 'jdk'), 'Amazon Corretto', 'Zulu']) {
        try {
          for (const name of readdirSync(join(root, vendor))) candidates.push(join(root, vendor, name, 'bin'))
        } catch { /* absent */ }
      }
    }
  } else {
    for (const base of ['/usr/lib/jvm', '/opt/java', '/opt/jdk']) {
      try {
        for (const name of readdirSync(base)) candidates.push(join(base, name, 'bin'))
      } catch { /* absent */ }
    }
  }
  const javaName = process.platform === 'win32' ? 'java.exe' : 'java'
  const javacName = process.platform === 'win32' ? 'javac.exe' : 'javac'
  for (const bin of candidates) {
    if (existsSync(join(bin, javacName))) return { java: join(bin, javaName), javac: join(bin, javacName) }
  }
  return null
}

function isFile(path) {
  try { return statSync(path).isFile() } catch { return false }
}

export function pickMvn() {
  const configured = [process.env.DSH_CODE_VIEW_MVN, process.env.MAVEN_HOME, process.env.M2_HOME]
  for (const value of configured) {
    if (!value) continue
    // MAVEN_HOME is a directory; only accept executables here.
    const candidates = [value, join(value, 'bin', 'mvn.cmd'), join(value, 'bin', 'mvn')]
    for (const candidate of candidates) {
      if (isFile(candidate)) return candidate
    }
  }
  if (process.platform === 'win32') {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)
    for (const base of roots) {
      try {
        for (const name of readdirSync(base)) {
          if (!/^apache-maven/i.test(name)) continue
          const candidate = join(base, name, 'bin', 'mvn.cmd')
          if (existsSync(candidate)) return candidate
        }
      } catch { /* absent */ }
    }
    return 'mvn.cmd'
  }
  return 'mvn'
}

async function run(command, args, options = {}) {
  return new Promise(resolvePromise => {
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = result => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise(result)
    }
    let child
    try {
      child = spawn(command, args, { windowsHide: true, ...options })
    } catch (error) {
      resolvePromise({ code: -1, stdout: '', stderr: String(error?.message || error) })
      return
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* already gone */ }
      finish({ code: -1, stdout, stderr: stderr + '\n[timeout]' })
    }, options.timeoutMs || 60_000)
    child.stdout?.on('data', chunk => { stdout += chunk.toString() })
    child.stderr?.on('data', chunk => { stderr += chunk.toString() })
    child.on('error', error => finish({ code: -1, stdout, stderr: stderr + '\n' + error.message }))
    child.on('exit', code => finish({ code: code ?? -1, stdout, stderr }))
  })
}

/** Nearest directory above the file that contains a pom.xml. */
export async function findModuleRoot(file) {
  let dir = resolve(dirname(file))
  for (let depth = 0; depth < 8; depth += 1) {
    try {
      await fs.access(join(dir, 'pom.xml'))
      return dir
    } catch {
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  }
  return null
}

export function createJavacService({ dir, indexDir, log }) {
  const sourceFile = join(dir, 'engine', 'CodeEngine.java')
  const locatorFile = join(dir, 'engine', 'ClassLocator.java')
  const classesDir = join(indexDir, 'engine-classes')
  const classFile = join(classesDir, 'CodeEngine.class')
  const locatorClassFile = join(classesDir, 'ClassLocator.class')
  const classpathDir = join(indexDir, 'classpath')
  const engines = new Map()
  const status = { available: false, lastError: '', compiledAt: 0, modules: [] }
  let compiling = null

  function report(message) {
    status.lastError = String(message || '')
    log('javac engine: ' + status.lastError)
  }

  async function ensureCompiled() {
    if (compiling) return compiling
    const jdk = pickJdkBin()
    if (!jdk) throw new Error('no JDK (java/javac) found; set JAVA_HOME or DSH_CODE_VIEW_JAVA_HOME')
    status.java = jdk.java
    compiling = (async () => {
      const [sourceStat, classStat, locatorSource, locatorClass] = await Promise.all([
        fs.stat(sourceFile).catch(() => null),
        fs.stat(classFile).catch(() => null),
        fs.stat(locatorFile).catch(() => null),
        fs.stat(locatorClassFile).catch(() => null),
      ])
      if (!sourceStat) throw new Error('engine source missing: ' + sourceFile)
      if (!locatorSource) throw new Error('locator source missing: ' + locatorFile)
      const fresh = classStat && locatorClass && classStat.mtimeMs >= sourceStat.mtimeMs && locatorClass.mtimeMs >= locatorSource.mtimeMs
      if (fresh) return
      await fs.mkdir(classesDir, { recursive: true })
      const result = await run(jdk.javac, ['-d', classesDir, sourceFile, locatorFile], { timeoutMs: 120_000 })
      if (result.code !== 0) throw new Error('engine compile failed: ' + (result.stderr || result.stdout).slice(0, 400))
      status.compiledAt = Date.now()
    })()
    try {
      await compiling
      status.available = true
    } catch (error) {
      status.available = false
      report(error?.message || error)
      throw error
    } finally {
      compiling = null
    }
  }

  /** Sibling modules' source roots let javac resolve project types without compiled classes. */
  async function sourcePathFor(moduleRoot) {
    const parent = dirname(moduleRoot)
    const roots = []
    try {
      for (const name of await fs.readdir(parent)) {
        const candidate = join(parent, name, 'src', 'main', 'java')
        try { await fs.access(candidate); roots.push(candidate) } catch { /* not a source module */ }
      }
    } catch { /* parent unavailable */ }
    const own = join(moduleRoot, 'src', 'main', 'java')
    if (!roots.includes(own)) roots.push(own)
    return roots.join(process.platform === 'win32' ? ';' : ':')
  }

  async function classpathFor(moduleRoot) {
    const key = createHash('sha1').update(moduleRoot).digest('hex').slice(0, 12)
    const output = join(classpathDir, key + '.txt')
    try {
      const [pom, existing] = await Promise.all([
        fs.stat(join(moduleRoot, 'pom.xml')),
        fs.stat(output).catch(() => null),
      ])
      if (existing && existing.size > 0 && existing.mtimeMs >= pom.mtimeMs) return await fs.readFile(output, 'utf8')
    } catch {
      // Regenerate.
    }
    await fs.mkdir(classpathDir, { recursive: true })
    const mvn = pickMvn()
    const result = await run(mvn, ['-o', '-q', '-f', join(moduleRoot, 'pom.xml'), 'dependency:build-classpath', `-Dmdep.outputFile=${output}`], { timeoutMs: CLASSPATH_TIMEOUT_MS, shell: process.platform === 'win32' })
    if (result.code !== 0) {
      report('classpath generation failed: ' + (result.stderr || result.stdout).slice(0, 200))
      return ''
    }
    try {
      return await fs.readFile(output, 'utf8')
    } catch {
      return ''
    }
  }

  function spawnEngine(moduleRoot) {
    const engine = {
      moduleRoot,
      child: null,
      ready: null,
      pending: [],
      buffer: '',
      stderr: '',
      dead: false,
    }
    engine.ready = (async () => {
      await ensureCompiled()
      const classpath = await classpathFor(moduleRoot)
      const sourcePath = await sourcePathFor(moduleRoot)
      const classpathFile = join(classpathDir, createHash('sha1').update(moduleRoot + ':cp').digest('hex').slice(0, 12) + '.txt')
      await fs.writeFile(classpathFile, classpath, 'utf8')
      const child = spawn(status.java || 'java', [
        '-Xmx3g',
        '-cp', classesDir,
        'CodeEngine',
        '--classpathFile', classpathFile,
        '--root', moduleRoot,
        '--sources', join(moduleRoot, 'src', 'main', 'java'),
        '--sourcepath', sourcePath,
      ], { windowsHide: true })
      engine.child = child
      let readyResolve
      const readySignal = new Promise(resolvePromise => { readyResolve = resolvePromise })
      child.stdout.on('data', chunk => {
        engine.buffer += chunk.toString()
        let index
        while ((index = engine.buffer.indexOf('\n')) >= 0) {
          const line = engine.buffer.slice(0, index).trim()
          engine.buffer = engine.buffer.slice(index + 1)
          if (line === '') continue
          const entry = engine.pending.shift()
          if (!entry) continue
          clearTimeout(entry.timer)
          try {
            entry.resolve(JSON.parse(line))
          } catch {
            entry.resolve({ ok: false, error: 'invalid engine response' })
          }
        }
      })
      child.stderr.on('data', chunk => {
        engine.stderr += chunk.toString()
        if (engine.stderr.includes('READY')) readyResolve()
      })
      const timeout = setTimeout(() => readyResolve(), READY_TIMEOUT_MS)
      child.on('exit', () => {
        clearTimeout(timeout)
        readyResolve()
        engine.dead = true
        while (engine.pending.length > 0) {
          const entry = engine.pending.shift()
          clearTimeout(entry.timer)
          entry.resolve({ ok: false, error: 'engine exited' })
        }
      })
      await readySignal
      clearTimeout(timeout)
      if (!engine.stderr.includes('READY')) {
        report('engine did not become ready: ' + engine.stderr.slice(-300))
      } else {
        status.modules = [...new Set([...status.modules, moduleRoot])]
      }
    })()
    return engine
  }

  async function query(moduleRoot, request) {
    let engine = engines.get(moduleRoot)
    if (!engine || engine.dead) {
      engine = spawnEngine(moduleRoot)
      engines.set(moduleRoot, engine)
    }
    await engine.ready
    if (engine.dead) throw new Error('precise engine exited')
    return new Promise((resolvePromise, rejectPromise) => {
      const entry = {
        resolve: resolvePromise,
        timer: setTimeout(() => {
          const index = engine.pending.indexOf(entry)
          if (index >= 0) engine.pending.splice(index, 1)
          rejectPromise(new Error('precise engine timeout'))
        }, QUERY_TIMEOUT_MS),
      }
      engine.pending.push(entry)
      try {
        engine.child.stdin.write(JSON.stringify(request) + '\n')
      } catch (error) {
        clearTimeout(entry.timer)
        rejectPromise(error)
      }
    })
  }


  async function classpathFileFor(moduleRoot) {
    const classpath = await classpathFor(moduleRoot)
    const file = join(classpathDir, createHash('sha1').update(moduleRoot + ':cp').digest('hex').slice(0, 12) + '.txt')
    await fs.mkdir(classpathDir, { recursive: true })
    await fs.writeFile(file, classpath, 'utf8')
    return file
  }

  function tarCommand() {
    if (process.platform === 'win32' && process.env.SystemRoot) {
      const candidate = join(process.env.SystemRoot, 'System32', 'tar.exe')
      if (existsSync(candidate)) return candidate
    }
    return 'tar'
  }

  /** Resolve an external class to its sources jar entry, or javap output as fallback. */
  async function readExternal(moduleRoot, fqn) {
    await ensureCompiled()
    const cpFile = await classpathFileFor(moduleRoot)
    const located = await run(status.java || 'java', ['-cp', classesDir, 'ClassLocator', cpFile, fqn], { timeoutMs: 120_000 })
    const jar = (located.stdout || '').trim().split(/\r?\n/).pop() || ''
    if (located.code !== 0 || !jar) throw new Error('无法定位类 ' + fqn + '：' + (located.stderr || located.stdout || '').slice(0, 200))
    if (/-sources\.jar$/i.test(jar)) {
      const entry = fqn.replace(/\./g, '/') + '.java'
      const extracted = await run(tarCommand(), ['-xOf', jar, entry], { timeoutMs: 60_000 })
      if (extracted.code === 0 && extracted.stdout.trim() !== '') {
        return { kind: 'source', jar, title: fqn.split('.').pop() + '.java', text: extracted.stdout }
      }
    }
    const javap = (status.java || 'java').replace(/java(\.exe)?$/i, process.platform === 'win32' ? 'javap.exe' : 'javap')
    const listed = await run(javap, ['-p', '-classpath', jar, fqn], { timeoutMs: 60_000 })
    if (listed.code !== 0) throw new Error('javap 失败：' + (listed.stderr || listed.stdout).slice(0, 300))
    return { kind: 'javap', jar, title: fqn.split('.').pop() + ' (bytecode)', text: listed.stdout }
  }
  /**
   * Compile a handful of files with javac against the module's own classpath.
   * Always fresh (unlike the long-lived analysis engine, which caches its
   * attribution), and scoped to the module so sibling sources resolve through
   * `-sourcepath`.
   */
  async function verify(moduleRoot, files, { timeoutMs = 240_000, classpath: explicitClasspath } = {}) {
    const jdk = pickJdkBin()
    if (!jdk) throw new Error('no JDK (java/javac) found; set JAVA_HOME or DSH_CODE_VIEW_JAVA_HOME')
    status.java = jdk.java
    if (!Array.isArray(files) || files.length === 0) return { code: 0, items: [], raw: '' }
    const classpath = explicitClasspath === undefined ? await classpathFor(moduleRoot) : explicitClasspath
    const sourcePath = await sourcePathFor(moduleRoot)
    if (!classpath && explicitClasspath === undefined) {
      // Without dependencies javac reports every third-party import as missing,
      // which is worse than no answer at all.
      throw new Error('module classpath is unavailable; run `mvn -o dependency:build-classpath` once for ' + moduleRoot + ' or set DSH_CODE_VIEW_MVN')
    }
    await fs.mkdir(indexDir, { recursive: true })
    const outDir = await fs.mkdtemp(join(indexDir, 'verify-'))
    try {
      // A Windows command line tops out near 32k characters and a backend
      // classpath easily passes that, so everything goes through an @argfile.
      const quote = value => '"' + String(value).replace(/\\/g, '/').replace(/"/g, '') + '"'
      const argFile = join(outDir, 'javac.args')
      const argLines = [
        // Annotation processing stays on: Lombok (and friends) generate members
        // that the sources reference, and disabling it reports them as missing.
        '-nowarn', '-encoding', 'UTF-8', '-implicit:class', '-Xmaxerrs', '200',
        '-d', quote(outDir),
      ]
      if (classpath) argLines.push('-classpath', quote(classpath))
      if (sourcePath) argLines.push('-sourcepath', quote(sourcePath))
      for (const file of files) argLines.push(quote(file))
      await fs.writeFile(argFile, argLines.join('\n') + '\n', 'utf8')
      const args = [
        // English, UTF-8 diagnostics: the launcher localizes messages otherwise,
        // and a Chinese console code page turns them into mojibake.
        '-J-Duser.language=en', '-J-Duser.country=US',
        '-J-Dstdout.encoding=UTF-8', '-J-Dstderr.encoding=UTF-8',
        '@' + argFile.replace(/\\/g, '/'),
      ]
      const result = await run(jdk.javac, args, { timeoutMs, windowsHide: true })
      const raw = (result.stderr || '') + '\n' + (result.stdout || '')
      return { code: result.code, items: parseDiagnostics(raw), raw: raw.slice(0, 6000), moduleRoot }
    } finally {
      await fs.rm(outDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  function dispose() {
    for (const engine of engines.values()) {
      try { engine.child?.kill() } catch { /* already gone */ }
    }
    engines.clear()
  }

  function statusSnapshot() {
    return { ...status, engines: engines.size }
  }

  return { query, dispose, ensureCompiled, readExternal, verify, status: statusSnapshot }
}
