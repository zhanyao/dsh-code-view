/**
 * Incremental reindex smoke test: editing a file must update the index without
 * a full rebuild, and deleting it must drop its rows.
 *
 *   node test/incremental-smoke.mjs
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createBuilder } from '../host/index/builder.js'
import { createQuery } from '../host/index/query.js'
import { openStore } from '../host/index/store.js'

const root = mkdtempSync(join(tmpdir(), 'code-view-incremental-'))
const indexDir = mkdtempSync(join(tmpdir(), 'code-view-incremental-index-'))
const file = join(root, 'src', 'main', 'java', 'com', 'example', 'Calc.java')
const failures = []
const check = (reason, ok) => { if (!ok) failures.push(reason) }

try {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, 'package com.example;\n\npublic class Calc {\n\n  public int add(int a, int b) {\n    return a + b;\n  }\n}\n')

  const store = openStore(indexDir, [root])
  const builder = createBuilder({ roots: [root], exclude: new Set(['.git']), store, log: () => {}, onIndexFinish: () => {} })
  await builder.run()
  const query = createQuery({ store, log: () => {} })

  const before = await query.fileSymbols(file)
  check('initial index should contain add, got ' + JSON.stringify(before.types.map(t => t.children.map(c => c.name))), before.types.some(type => type.children.some(child => child.name === 'add')))
  const beforeRow = store.statements.fileByPath.get(file)
  check('the index should store a 32-byte content hash, got ' + (beforeRow && beforeRow.hash && beforeRow.hash.length), Boolean(beforeRow && beforeRow.hash && beforeRow.hash.length === 32))

  const unchanged = await builder.reindexFile(file)
  check('reindexFile should skip an unchanged file, got ' + JSON.stringify(unchanged), unchanged.ok === true && unchanged.skipped === true)

  // Same size and mtime, different bytes: ctime/ino must force a rebuild.
  const sameSizeEdit = readFileSync(file, 'utf8').replace('add', 'sum')
  writeFileSync(file, sameSizeEdit)
  utimesSync(file, new Date(beforeRow.mtime), new Date(beforeRow.mtime))
  const restored = statSync(file)
  check('the same-size edit should restore size/mtime, got ' + JSON.stringify({ size: restored.size, mtime: Math.floor(restored.mtimeMs), before: beforeRow.mtime }), restored.size === beforeRow.size && Math.floor(restored.mtimeMs) === beforeRow.mtime)
  const sameSizeUpdated = await builder.reindexFile(file)
  check('ctime must rebuild a same-size/same-mtime edit, got ' + JSON.stringify(sameSizeUpdated), sameSizeUpdated.ok === true && sameSizeUpdated.parsed === true)

  writeFileSync(file, 'package com.example;\n\npublic class Calc {\n\n  public int sum(int a, int b) {\n    return a + b;\n  }\n}\n')
  const updated = await builder.reindexFile(file)
  check('reindexFile should report success, got ' + JSON.stringify(updated), updated.ok === true)
  const afterRow = store.statements.fileByPath.get(file)
  check('editing the file should change its content hash, got ' + JSON.stringify({ before: beforeRow && beforeRow.hash, after: afterRow && afterRow.hash }), Boolean(afterRow && beforeRow && !Buffer.from(afterRow.hash).equals(Buffer.from(beforeRow.hash))))

  const after = await query.fileSymbols(file)
  const names = after.types.flatMap(type => type.children.map(child => child.name))
  check('the index should contain sum after the edit, got ' + JSON.stringify(names), names.includes('sum'))
  check('the index should no longer contain add, got ' + JSON.stringify(names), !names.includes('add'))

  rmSync(file)
  const removed = await builder.reindexFile(file)
  check('deleting the file should remove it, got ' + JSON.stringify(removed), removed.ok === true && removed.removed === true)
  const gone = await query.fileSymbols(file)
  check('a deleted file should have no symbols, got ' + JSON.stringify(gone.types), gone.types.length === 0)

  // Markdown/SQL/config are content files, not Java symbol files: reindexFile
  // must update content search without creating a Java `files` row.
  const notes = join(root, 'notes.md')
  writeFileSync(notes, 'ContentSearchMarkerA\n')
  const notesAdded = await builder.reindexFile(notes)
  check('reindexFile should accept a content file, got ' + JSON.stringify(notesAdded), notesAdded.ok === true && notesAdded.parsed === true)
  check('a Markdown file must not become a Java file row', store.statements.fileByPath.get(notes) == null)
  const notesHitA = await query.searchContent({ query: 'ContentSearchMarkerA' })
  check('content search should find the new Markdown content, got ' + JSON.stringify(notesHitA.groups.map(g => g.name)), notesHitA.groups.some(group => group.path === notes))

  writeFileSync(notes, 'ContentSearchMarkerB\n')
  await builder.reindexFile(notes)
  const notesHitB = await query.searchContent({ query: 'ContentSearchMarkerB' })
  check('content search should see the updated Markdown content, got ' + JSON.stringify(notesHitB.groups.map(g => g.name)), notesHitB.groups.some(group => group.path === notes))

  rmSync(notes)
  const notesRemoved = await builder.reindexFile(notes)
  check('deleting a content file should remove it, got ' + JSON.stringify(notesRemoved), notesRemoved.ok === true && notesRemoved.removed === true)
  const notesGone = await query.searchContent({ query: 'ContentSearchMarkerB' })
  check('deleted Markdown content must leave the index, got ' + JSON.stringify(notesGone.groups.map(g => g.name)), notesGone.groups.length === 0)

  store.close()
} catch (error) {
  failures.push('threw: ' + (error && error.message ? error.message : error))
} finally {
  try { rmSync(root, { recursive: true, force: true }) } catch { /* windows may hold a handle */ }
  try { rmSync(indexDir, { recursive: true, force: true }) } catch { /* optional */ }
}

if (failures.length > 0) {
  for (const failure of failures) console.error('FAIL:', failure)
  process.exit(1)
}
console.log('incremental smoke OK — edit and delete reflected')
