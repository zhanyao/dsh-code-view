/**
 * Semantic merge check: index another branch, then compare the two symbol
 * tables. What makes this different from a text diff is the call graph — a
 * removed or re-typed method is reported together with the call sites on the
 * other side that still call it, which is exactly what breaks at merge time.
 *
 * The branch is indexed in a throwaway git worktree, so the working tree is
 * never touched.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { createBuilder } from './index/builder.js'
import { openStore } from './index/store.js'

const EXCLUDE = new Set(['target', 'logs', 'archives', 'node_modules', '.git', '.idea', '.dsh-code-view'])

function git(cwd, args) {
  return new Promise(resolve => {
    execFile('git', args, { cwd, windowsHide: true, timeout: 120_000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: stdout || '', stderr: stderr || '' })
    })
  })
}

async function resolveRef(repo, branch) {
  const candidates = [branch, 'origin/' + branch, 'refs/heads/' + branch, branch === 'main' ? 'master' : 'main']
  for (const candidate of candidates) {
    const result = await git(repo, ['rev-parse', '--verify', '--quiet', candidate + '^{commit}'])
    if (result.code === 0 && result.stdout.trim()) return { ref: candidate, commit: result.stdout.trim() }
  }
  return null
}

function memberMap(db) {
  const rows = db.prepare(`SELECT t.fqn AS fqn, m.name AS name, m.arity AS arity, m.signature AS signature,
    m.modifiers AS modifiers, f.path AS path, m.line AS line
    FROM members m JOIN types t ON t.id = m.type_id JOIN files f ON f.id = m.file_id
    WHERE m.kind = 'method'`).all()
  const map = new Map()
  for (const row of rows) {
    map.set(`${row.fqn}#${row.name}/${row.arity ?? ''}`, {
      fqn: row.fqn, name: row.name, arity: row.arity, signature: row.signature || '',
      modifiers: row.modifiers || '', path: row.path, line: row.line,
    })
  }
  return map
}

function callersOf(db, member, limit) {
  const owner = db.prepare('SELECT id FROM owners WHERE fqn = ?').get(member.fqn)
  if (!owner) return []
  const rows = db.prepare(`SELECT fo.fqn AS from_type, fm.value AS member, f.path AS path, c.line AS line, c.arity AS arity
    FROM calls c JOIN call_strings fm ON fm.id = c.from_member_id JOIN call_strings n ON n.id = c.name_id
    JOIN owners fo ON fo.id = c.from_owner JOIN files f ON f.id = c.file_id
    WHERE c.to_owner = ? AND n.value = ? LIMIT ?`).all(owner.id, member.name, Math.max(1, limit))
  return rows
    .filter(row => member.arity === null || member.arity === undefined || row.arity === null || Number(row.arity) === Number(member.arity))
    .map(row => ({ type: row.from_type, member: row.member, path: row.path, line: row.line }))
}

/**
 * @param {{ repo: string, currentStore: object, branch?: string, subdir?: string, log?: Function, limit?: number }} options
 */
export async function mergeCheck({ repo, currentStore, branch = 'main', subdir = '', log, limit = 20 }) {
  if (!repo) return { ok: false, reason: 'not-a-repository', text: 'The project is not a Git repository.' }
  const resolved = await resolveRef(repo, branch)
  if (!resolved) {
    return { ok: false, reason: 'unknown-branch', text: `Could not resolve branch "${branch}" (also tried origin/${branch} and the usual defaults).` }
  }
  const prefix = String(subdir || '').replace(/^[/\\]+/, '').replace(/[/\\]+$/, '')
  const mineRoot = prefix ? join(repo, prefix) : repo

  // One cached worktree + index per commit: the first check pays the indexing
  // cost, repeat checks on the same commit are incremental (no pending files).
  const key = resolved.commit.slice(0, 12)
  const worktree = join(tmpdir(), 'dsh-code-view-wt-' + key)
  const indexDir = join(tmpdir(), 'dsh-code-view-bi-' + key)
  let otherStore = null
  try {
    const head = await git(repo, ['rev-parse', 'HEAD'])
    const dirty = await git(repo, ['status', '--porcelain'])
    if (head.code === 0 && head.stdout.trim() === resolved.commit && !dirty.stdout.trim()) {
      return {
        ok: true, branch: resolved.ref, commit: resolved.commit,
        files: { mine: currentStore.stats().files, theirs: currentStore.stats().files },
        breaks: [], breaksTheirs: 0, breaksMine: 0, changed: [], truncated: false,
        identical: true,
      }
    }

    if (!existsSync(join(worktree, '.git'))) {
      await pruneCachedWorktrees(repo, worktree)
      const added = await git(repo, ['worktree', 'add', '--detach', '--quiet', worktree, resolved.commit])
      if (added.code !== 0) {
        return { ok: false, reason: 'worktree-failed', text: 'Could not create a temporary worktree: ' + (added.stderr || added.stdout).slice(0, 300) }
      }
    }
    const theirsRoot = prefix ? join(worktree, prefix) : worktree
    try {
      await fs.access(theirsRoot)
    } catch {
      return { ok: false, reason: 'subdir-missing', text: `The indexed folder "${prefix}" does not exist on ${resolved.ref}.` }
    }

    otherStore = openStore(indexDir, [theirsRoot])
    const builder = createBuilder({ roots: [theirsRoot], exclude: EXCLUDE, store: otherStore, log: log || (() => {}), onIndexFinish: () => {} })
    await builder.run()
    const otherStats = otherStore.stats()

    const mine = memberMap(currentStore.db)
    const theirs = memberMap(otherStore.db)

    const breaksTheirs = []
    const breaksMine = []
    const changed = []
    const seen = new Set()
    const max = Math.max(1, Math.min(100, Number(limit) || 20))

    for (const [key, member] of theirs) {
      const own = mine.get(key)
      if (own) {
        if (own.signature && member.signature && own.signature !== member.signature) {
          changed.push({ type: member.fqn, name: member.name, arity: member.arity, mine: own.signature, theirs: member.signature })
        }
        continue
      }
      // Exists on the target branch, gone here: their callers break when merged.
      if (breaksTheirs.length >= max) continue
      for (const caller of callersOf(otherStore.db, member, 3)) {
        const signature = `${key}|${caller.path}:${caller.line}`
        if (seen.has(signature)) continue
        seen.add(signature)
        breaksTheirs.push({
          direction: 'theirs-calls-deleted-here',
          target: { type: member.fqn, name: member.name, arity: member.arity, rel: relative(theirsRoot, member.path), line: member.line },
          caller: { ...caller, rel: relative(theirsRoot, caller.path) },
        })
        if (breaksTheirs.length >= max) break
      }
    }

    for (const [key, member] of mine) {
      if (theirs.has(key)) continue
      if (breaksMine.length >= max) continue
      for (const caller of callersOf(currentStore.db, member, 3)) {
        const signature = `${key}|${caller.path}:${caller.line}`
        if (seen.has(signature)) continue
        seen.add(signature)
        breaksMine.push({
          direction: 'here-calls-deleted-there',
          target: { type: member.fqn, name: member.name, arity: member.arity, rel: relative(mineRoot, member.path), line: member.line },
          caller: { ...caller, rel: relative(mineRoot, caller.path) },
        })
        if (breaksMine.length >= max) break
      }
    }

    return {
      ok: true,
      branch: resolved.ref,
      commit: resolved.commit,
      files: { mine: currentStore.stats().files, theirs: otherStats.files },
      breaks: [...breaksTheirs, ...breaksMine],
      breaksTheirs: breaksTheirs.length,
      breaksMine: breaksMine.length,
      changed: changed.slice(0, max),
      truncated: breaksTheirs.length >= max || breaksMine.length >= max,
    }
  } finally {
    if (otherStore) {
      try { otherStore.close() } catch { /* already closed */ }
    }
    // The worktree and its index stay in the temp folder as a cache: a repeat
    // check on the same commit is incremental, and pruneCachedWorktrees keeps
    // only the newest commit's worktree.
  }
}

async function pruneCachedWorktrees(repo, keep) {
  const listed = await git(repo, ['worktree', 'list', '--porcelain'])
  if (listed.code !== 0) return
  for (const line of listed.stdout.split(/\r?\n/)) {
    if (!line.startsWith('worktree ')) continue
    const path = line.slice('worktree '.length).trim()
    if (path === keep || !/dsh-code-view-wt-/.test(path)) continue
    await git(repo, ['worktree', 'remove', '--force', path]).catch(() => {})
    await fs.rm(path, { recursive: true, force: true }).catch(() => {})
  }
}

