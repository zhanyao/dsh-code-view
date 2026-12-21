/**
 * Code-first guard: native read/search/edit/write are denied for indexed files
 * while shell builds/git/logs stay allowed.
 */

import { join } from 'node:path'
import { classifyToolCall, installCodeFirstGuard } from '../host/enforce.js'

const root = process.cwd()
const agent = {}
const decision = (name, args) => classifyToolCall({ agent, name, arguments: args }, { root, ready: true })

const read = decision('read', { path: join(root, 'src', 'Main.java') })
if (!read || !read.deny || !read.reason.includes('code_read')) throw new Error('native read should be redirected to code_read')
if (decision('read', { path: join(root, 'web', 'app.ts') })) throw new Error('non-indexed read should stay allowed')
if (decision('read', { path: join(root, '..', 'outside', 'Other.java') })) throw new Error('read outside the root should stay allowed')

const grep = decision('grep', { path: join(root, 'src'), pattern: 'GoodsService' })
if (!grep || !grep.deny || !grep.reason.includes('code_search')) throw new Error('grep should be redirected to code_search')
const logGrep = decision('grep', { path: join(root, 'logs', 'app.log'), pattern: 'error' })
if (logGrep) throw new Error('log grep should stay allowed')

const shellRead = decision('pwsh', { command: 'Get-ChildItem -Recurse -Filter *.java | Select-String "GoodsService"' })
if (!shellRead || !shellRead.deny || !shellRead.reason.includes('code_search')) throw new Error('shell discovery should be redirected')
if (decision('pwsh', { command: 'mvn -o test -Dtest=GoodsServiceTest' })) throw new Error('mvn should stay allowed')
if (decision('pwsh', { command: 'git status --porcelain' })) throw new Error('git should stay allowed')
if (decision('pwsh', { command: 'Get-Content logs\\app.log' })) throw new Error('log read should stay allowed')

const edit = decision('edit', { path: join(root, 'src', 'Main.java') })
if (!edit || !edit.deny || !edit.reason.includes('code_edit')) throw new Error('native edit should be redirected to code_edit')
const write = decision('write', { path: join(root, 'src', 'Main.java'), content: '' })
if (!write || !write.deny || !write.reason.includes('code_write')) throw new Error('native write should be redirected to code_write')
const markdown = decision('write', { path: join(root, 'README.md'), content: '' })
if (!markdown || !markdown.deny) throw new Error('Markdown write should be redirected too')
if (decision('edit', { path: join(root, 'web', 'app.ts') })) throw new Error('non-indexed edit should stay allowed')

const patch = decision('apply_patch', { input: '*** Begin Patch\n*** Update File: src/Main.java\n@@\n-old\n+new\n*** End Patch' })
if (!patch || !patch.deny || !patch.reason.includes('code_edits')) throw new Error('indexed apply_patch should be redirected to code_edits')
if (decision('apply_patch', { input: '*** Begin Patch\n*** Update File: web/app.ts\n@@\n-old\n+new\n*** End Patch' })) throw new Error('non-indexed apply_patch should stay allowed')

let guard = null
const ctx = { tools: { guard: fn => { guard = fn; return () => {} } } }
const disabled = installCodeFirstGuard({ ctx, getSession: () => ({ builder: { status: () => ({ state: 'ready' }) } }), getRoots: () => [root], enabled: () => false })
if (typeof disabled !== 'function') throw new Error('guard did not install')
if (guard({ agent, name: 'read', arguments: { path: join(root, 'src', 'Main.java') } }) !== undefined) throw new Error('disabled guard should allow everything')

console.log('enforce smoke OK — read/grep/shell/edit/write redirected, build/git/logs/non-indexed allowed')
