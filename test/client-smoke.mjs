/**
 * Offline smoke test for the built client bundle: run it in a VM with a fake
 * module loader and React, then execute apply() against a fake client context.
 * This catches syntax/registration errors without a browser.
 */
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const code = await readFile(join(root, 'client.js'), 'utf8')

let captured
const sandbox = {
  window: { __ModuleLoader__: { load: options => { captured = options } }, location: { reload() {} } },
  console,
  setTimeout, clearTimeout, setInterval, clearInterval,
  fetch: async () => { throw new Error('fetch not available in the smoke test') },
  navigator: { language: 'zh' },
  document: { documentElement: {} },
}
vm.runInNewContext(code, sandbox)

if (!captured || captured.id !== 'dsh-code-view') throw new Error('bundle did not register the plugin id')

class FakeComponent { constructor(props) { this.props = props; this.state = {} } }

const React = {
  Component: FakeComponent,
  memo: component => component,
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useCallback: fn => fn,
  useRef: value => ({ current: value }),
}

const factories = []
const exports = captured.factory(specifier => {
  if (specifier === 'react') return React
  throw new Error('unexpected require: ' + specifier)
})
if (typeof exports.apply !== 'function') throw new Error('missing apply')
if (!Array.isArray(exports.inject)) throw new Error('missing inject')

const registrations = []
const ctx = {
  effect(fn) { const dispose = fn(); factories.push(dispose) },
  locale: { register() {}, bind: () => key => key },
  slots: {
    inject(name, callback) { callback() },
    register(options, component) {
      registrations.push({ name: options.name, key: options.key ?? options.id, locale: options.locale })
      return () => {}
    },
  },
}

exports.apply(ctx)
const names = registrations.map(entry => entry.name + ':' + String(entry.key))
if (!names.includes('conversation.view:code-view')) throw new Error('conversation view not registered: ' + names.join(', '))

console.log('client smoke OK —', names.join(' | '))
