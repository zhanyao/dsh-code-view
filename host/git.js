import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { dirname, join, relative } from 'node:path'

const MAX_BUFFER = 8 * 1024 * 1024
const TIMEOUT_MS = 12_000
const MAX_FILES = 400

function run(cwd, args) {
  return new Promise(resolve => {
    execFile('git', args, { cwd, windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, encoding: 'utf8' }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: stdout || '', stderr: stderr || '', missing: Boolean(error && error.code === 'ENOENT') })
    })
  })
}

async function lineCount(file) {
  try {
    const text = await fs.readFile(file, 'utf8')
    return text.split(/\r\n|\r|\n/).length
  } catch {
    return 0
  }
}

function parseHunks(diff) {
  const hunks = []
  let added = 0
  let removed = 0
  for (const line of diff.split(/\r?\n/)) {
    const match = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (!match) continue
    const start = Number(match[2]) || 1
    const count = match[3] === undefined ? 1 : Number(match[3])
    hunks.push({ line: start, count: Math.max(1, count) })
    removed += match[1] === undefined ? 1 : Number(match[1])
    added += match[3] === undefined ? 1 : Number(match[3])
  }
  return { hunks, added, removed }
}

/**
 * Read-only git status for the viewer root: changed files with per-file hunk
 * ranges so the UI can jump from a change to its source line.
 */
export async function gitStatus(root) {
  const top = await run(root, ['rev-parse', '--show-toplevel'])
  if (top.missing) return { available: false, repo: null, files: [] }
  const repo = top.stdout.trim()
  if (top.code !== 0 || !repo) return { available: true, repo: null, files: [] }

  const canonical = async value => { try { return await fs.realpath(value) } catch { return value } }
  // Windows CI temp directories can be requested as 8.3 short names while git
  // reports the long form. When they point at the same directory, keep the
  // caller's spelling so paths stay inside the root the index was built with.
  const basePath = (await canonical(repo)).toLowerCase() === (await canonical(root)).toLowerCase() ? root : repo

  const branchResult = await run(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])
  const branch = branchResult.code === 0 ? branchResult.stdout.trim() : ''

  const status = await run(repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  if (status.code !== 0) return { available: true, repo, branch, files: [], error: status.stderr.trim().slice(0, 300) }

  const chunks = status.stdout.split('\u0000')
  const entries = []
  for (let i = 0; i < chunks.length; i += 1) {
    const record = chunks[i]
    if (!record || record.length < 4) continue
    const code = record.slice(0, 2)
    const rel = record.slice(3)
    if (code[0] === 'R' || code[0] === 'C') i += 1
    entries.push({ code, rel })
    if (entries.length >= MAX_FILES) break
  }

  const files = new Array(entries.length)
  let cursor = 0
  const enrich = async entry => {
    const absolute = join(basePath, entry.rel)
    const untracked = entry.code === '??'
    const deleted = entry.code.includes('D')
    let hunks = []
    let added = 0
    let removed = 0
    if (!untracked && !deleted) {
      const diff = await run(repo, ['diff', 'HEAD', '--unified=0', '--no-color', '--', entry.rel])
      if (diff.code === 0) {
        const parsed = parseHunks(diff.stdout)
        hunks = parsed.hunks
        added = parsed.added
        removed = parsed.removed
      }
    }
    if (untracked) {
      const count = await lineCount(absolute)
      added = count
      hunks = count > 0 ? [{ line: 1, count }] : []
    }
    if (deleted) removed = await lineCount(absolute)
    let mtime = 0
    try { mtime = Math.floor((await fs.stat(absolute)).mtimeMs) } catch { /* deleted or unreadable */ }
    return { path: absolute, rel: entry.rel, status: untracked ? 'U' : (entry.code.trim() || 'M'), code: entry.code, added, removed, hunks, mtime }
  }
  const workers = Array.from({ length: Math.min(4, entries.length) }, () => (async () => {
    while (cursor < entries.length) {
      const index = cursor
      cursor += 1
      files[index] = await enrich(entries[index])
    }
  })())
  await Promise.all(workers)
  return { available: true, repo, branch, files }
}

/** HEAD version of one file, used to diff symbols between the index and git. */
export async function gitShow(root, rel) {
  const top = await run(root, ['rev-parse', '--show-toplevel'])
  if (top.code !== 0 || !top.stdout.trim()) return { ok: false, error: 'not a git repository' }
  const repo = top.stdout.trim()
  const safe = String(rel || '').replace(/\\\\/g, '/').replace(/^\/+/, '')
  if (!safe || safe.includes('..')) return { ok: false, error: 'invalid path' }
  const result = await run(repo, ['show', 'HEAD:' + safe])
  if (result.code !== 0) return { ok: false, error: result.stderr.trim() || 'not in HEAD' }
  return { ok: true, repo, text: result.stdout.slice(0, 2 * 1024 * 1024) }
}

/** Read-only unified diff for one changed file (untracked files are shown as all-added). */
export async function gitDiff(root, rel) {
  const top = await run(root, ['rev-parse', '--show-toplevel'])
  if (top.code !== 0 || !top.stdout.trim()) return { ok: false, error: 'not a git repository' }
  const repo = top.stdout.trim()
  const safe = String(rel || '').replace(/\\\\/g, '/').replace(/^\/+/, '')
  if (!safe || safe.includes('..')) return { ok: false, error: 'invalid path' }
  const tracked = await run(repo, ['ls-files', '--error-unmatch', '--', safe])
  if (tracked.code === 0) {
    const diff = await run(repo, ['diff', 'HEAD', '--no-color', '--unified=3', '--', safe])
    return { ok: true, repo, rel: safe, diff: diff.stdout.slice(0, 1024 * 1024) }
  }
  const text = await fs.readFile(join(repo, safe), 'utf8').catch(() => '')
  const diff = text.split(/\r?\n/).map(line => '+' + line).join('\n')
  return { ok: true, repo, rel: safe, diff: diff.slice(0, 1024 * 1024) }
}

/** Recent commits for a file (or the whole repository when no file is given). */
export async function gitLog(root, file = '') {
  let cwd = root
  try {
    const info = await fs.stat(cwd)
    if (info.isFile()) cwd = dirname(cwd)
  } catch { /* keep the supplied path */ }
  const top = await run(cwd, ['rev-parse', '--show-toplevel'])
  if (top.missing) return { ok: false, available: false, repo: null, commits: [], error: 'git unavailable' }
  const repo = top.stdout.trim()
  if (top.code !== 0 || !repo) return { ok: false, available: true, repo: null, commits: [], error: 'not a git repository' }
  const args = ['log', '-n', '30', '--format=%H%x00%h%x00%an%x00%aI%x00%s']
  if (file) {
    const rel = relative(repo, file).replace(/\\/g, '/')
    if (rel && !rel.startsWith('..')) args.push('--', rel)
  }
  const result = await run(repo, args)
  if (result.code !== 0) return { ok: false, available: true, repo, commits: [], error: result.stderr.trim().slice(0, 300) }
  const commits = result.stdout.split(/\r?\n/).filter(Boolean).map(line => {
    const [hash, short, author, date, subject] = line.split('\u0000')
    return { hash, short, author, date, subject }
  })
  return { ok: true, available: true, repo, commits }
}

/** Diff introduced by one commit, restricted to a file when supplied. */
export async function gitCommitDiff(root, file, revision) {
  const hash = String(revision || '').trim()
  if (!/^[0-9a-f]{7,40}$/i.test(hash)) return { ok: false, error: 'invalid revision' }
  let cwd = root
  try {
    const info = await fs.stat(cwd)
    if (info.isFile()) cwd = dirname(cwd)
  } catch { /* keep the supplied path */ }
  const top = await run(cwd, ['rev-parse', '--show-toplevel'])
  const repo = top.stdout.trim()
  if (top.code !== 0 || !repo) return { ok: false, error: 'not a git repository' }
  const args = ['show', hash, '--format=', '--no-color', '--unified=3']
  let rel = ''
  if (file) {
    rel = relative(repo, file).replace(/\\/g, '/')
    if (!rel || rel.startsWith('..')) return { ok: false, error: 'file is outside the repository' }
    args.push('--', rel)
  }
  const result = await run(repo, args)
  if (result.code !== 0) return { ok: false, error: result.stderr.trim().slice(0, 300) || 'commit not found' }
  return { ok: true, repo, rel, revision: hash, diff: result.stdout.slice(0, 1024 * 1024) }
}
