/**
 * Development watcher: rebuild client.js whenever client/ changes.
 *
 * DSH's client-hmr polls each plugin's entry artifact and swaps the rebuilt
 * bundle into open pages, so this script is the whole "hot reload" loop for the
 * browser half. Host code hot-reloads by itself (index.js watches host/).
 *
 * Usage: node tooling/watch.mjs
 */

import { watch } from 'node:fs'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const buildScript = join(root, 'tooling', 'build.mjs')
let timer = null
let building = false
let pending = false

function build() {
  if (building) {
    pending = true
    return
  }
  building = true
  const child = spawn(process.execPath, [buildScript], { stdio: 'inherit', cwd: root })
  child.on('exit', code => {
    building = false
    if (code !== 0) console.error(`[dsh-code-view] build failed with exit code ${code}`)
    if (pending) {
      pending = false
      build()
    }
  })
}

try {
  watch(join(root, 'client'), { recursive: true }, () => {
    clearTimeout(timer)
    timer = setTimeout(build, 120)
  })
} catch (error) {
  console.error('[dsh-code-view] cannot watch client/:', error.message)
  process.exitCode = 1
}

console.log('[dsh-code-view] watching client/ — save a file to rebuild client.js')
build()
