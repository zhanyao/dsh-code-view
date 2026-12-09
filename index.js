/**
 * Host half entry — deliberately thin.
 *
 * The real implementation lives under `host/`, imported with a per-generation
 * cache-busting query. A module resolve hook appends the same generation to
 * every import below `host/`, so editing *any* host module (including
 * transitively imported ones) hot-reloads without restarting DSH.
 *
 *   watch host/ -> bump generation -> dispose old routes -> import app.js?gen=N
 */

import { watch } from 'node:fs'
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const name = 'dsh-code-view'

/** The routes need the host web server; without it the plugin stays inactive. */
export const inject = ['webServer', 'connection', 'tools', 'systemPrompt']

const here = dirname(fileURLToPath(import.meta.url))
const hostBase = pathToFileURL(join(here, 'host') + sep).href

/**
 * Hot reload cannot be debugged from the page: a failed load means every route
 * is gone, including the one that would report the error. Keep a small file log
 * so a broken generation is diagnosable (and so "routes down" is visible).
 */
function logLine(message) {
  try {
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    const dir = join(home, 'code-view')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'host.log')
    try { if (statSync(file).size > 256 * 1024) renameSync(file, file + '.1') } catch { /* no file yet */ }
    appendFileSync(file, JSON.stringify({ time: new Date().toISOString(), message: String(message) }) + '\n')
  } catch {
    // Logging must never break activation.
  }
}

let generation = 0
let generationTag = 0
// Cache-bust every host module per plugin load: a plain generation counter
// restarts at 0 after disable/enable, so reused URLs could hit stale ESM cache.
const instanceTag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)

// One hook per process: several HMR loads of this module must not stack hooks.
const HOOK_FLAG = Symbol.for('dsh-code-view.host-hook')
if (!globalThis[HOOK_FLAG] && typeof registerHooks === 'function') {
  globalThis[HOOK_FLAG] = true
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context)
      if (result.url.startsWith(hostBase) && !result.url.includes('?gen=')) {
        return { ...result, url: result.url + '?gen=' + generationTag + '&t=' + instanceTag, shortCircuit: true }
      }
      return result
    },
  })
}

export function apply(ctx, config) {
  const log = (...args) => {
    try {
      ctx.logger?.info?.(...args)
    } catch {
      // Logging must never break activation.
    }
  }

  let current = null
  let timer = null
  let disposed = false
  let loading = false
  let pendingReason = null

  async function load(reason, attempt = 1) {
    if (disposed) return
    // Overlapping reloads would import twice, register the same exact paths and
    // fail the second one; queue instead of running in parallel.
    if (loading) {
      pendingReason = reason
      return
    }
    loading = true
    try {
      generation += 1
      generationTag = generation
      // Dispose first: the new generation registers the same exact paths, and a
      // duplicate registration would be refused.
      if (current) {
        try {
          await current.dispose()
        } catch (error) {
          log('previous generation dispose failed', error)
          logLine('dispose failed: ' + (error?.stack || error))
        }
        current = null
      }
      try {
        const url = new URL(`./host/app.js?gen=${generation}&t=${Date.now()}`, import.meta.url).href
        const module = await import(url)
        const app = await module.createApp({ ctx, config: config ?? {}, version: `${generation}`, dir: here })
        current = app
        log(`host active (generation ${generation}, ${reason})`)
        logLine(`active generation=${generation} reason=${reason}`)
      } catch (error) {
        // A half-saved file during an edit burst can fail one generation; retry
        // a few times instead of leaving every route down until the next edit.
        log('host load failed — routes stay down until the next edit', error)
        logLine(`load failed generation=${generation} reason=${reason} attempt=${attempt}: ${error?.stack || error}`)
        if (attempt < 3 && !disposed) {
          const retry = attempt + 1
          setTimeout(() => { void load('retry-' + retry, retry) }, 1000)
        }
      }
    } finally {
      loading = false
      if (pendingReason && !disposed) {
        const next = pendingReason
        pendingReason = null
        void load(next)
      }
    }
  }

  ctx.effect(() => {
    void load('initial')

    let watcher = null
    try {
      watcher = watch(join(here, 'host'), { recursive: true }, () => {
        clearTimeout(timer)
        timer = setTimeout(() => {
          void load('host-change')
        }, 400)
      })
    } catch (error) {
      log('host watcher unavailable; restart the plugin after editing host code', error)
    }

    return () => {
      disposed = true
      clearTimeout(timer)
      try {
        watcher?.close()
      } catch {
        // Already closed.
      }
      if (current) {
        try {
          void current.dispose()
        } catch {
          // Best effort on unload.
        }
        current = null
      }
    }
  }, 'dsh-code-view: host routes')
}
