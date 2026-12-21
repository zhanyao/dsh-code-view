/**
 * Parser worker: reads Java files off the main thread and returns parsed
 * declarations in batches. One worker owns one chunk of the build.
 */

import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import { parentPort } from 'node:worker_threads'
import { parseJava } from '../java/parser.js'

function decode(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    try {
      return new TextDecoder('gbk', { fatal: true }).decode(buffer)
    } catch {
      return buffer.toString('latin1')
    }
  }
}

parentPort.on('message', async message => {
  if (message?.type !== 'start') return
  const { files, batchSize = 120 } = message
  let batch = []
  const flush = () => {
    if (batch.length === 0) return
    parentPort.postMessage({ type: 'batch', results: batch })
    batch = []
  }
  for (const entry of files) {
    try {
      const buffer = await fs.readFile(entry.path)
      const text = decode(buffer)
      const parsed = parseJava(text)
      const hash = createHash('blake2b512').update(buffer).digest().subarray(0, 32)
      batch.push({
        path: entry.path, size: entry.size, mtime: entry.mtime,
        ctime: entry.ctime, ino: entry.ino, hash, parsed, text,
      })
    } catch (error) {
      batch.push({ path: entry.path, size: entry.size, mtime: entry.mtime, error: String(error?.message || error) })
    }
    if (batch.length >= batchSize) flush()
  }
  flush()
  parentPort.postMessage({ type: 'done' })
})
