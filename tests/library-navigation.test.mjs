import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import ts from 'typescript'
import { DEFAULT_PLUGIN_VIEW } from '../src/renderer/src/lib/plugin-view-preferences.ts'

// Exercise the actual store reducer without mounting renderer effects or connecting to Electron.
const require = createRequire(import.meta.url)
const store = readFileSync(new URL('../src/renderer/src/lib/store.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(store, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
})
const loaded = { exports: {} }
const imports = (id) => id === 'react' ? require(id)
  : id === './plugin-view-preferences' ? { DEFAULT_PLUGIN_VIEW }
    : id === '../../../shared/ipc' ? { DEFAULT_SETTINGS: {} } : {}
new Function('require', 'module', 'exports', outputText)(imports, loaded, loaded.exports)
const { reducer } = loaded.exports

const open = (updatesOnly) => ({ type: 'openPluginLibrary', updatesOnly })
const view = (value) => ({ type: 'view', value })
const base = { view: 'plugins', filter: 'all', activeProfile: 'desktop', search: '' }
const profile = (filter) => ({
  type: 'activeProfile', name: 'web',
  preferences: { ...DEFAULT_PLUGIN_VIEW, filter, search: 'retained', showBuiltinLayer: true }
})

test('clicking library after intentional updates and another destination opens the main library', () => {
  for (const page of ['install', 'market', 'logs', 'fonts', 'compare']) {
    const updating = reducer(base, open(true))
    assert.equal(updating.filter, 'updatable')
    const home = reducer(reducer(updating, view(page)), open(false))
    assert.equal(home.view, 'plugins')
    assert.equal(home.filter, 'all')
  }
})

test('main library keeps non-update filters, and opening updates explicitly still works', () => {
  const home = reducer({ ...base, view: 'market', filter: 'local', search: 'name' }, open(false))
  assert.equal(home.filter, 'local')
  assert.equal(home.search, 'name')
  assert.equal(reducer(home, open(true)).filter, 'updatable')
})

test('remembered updates cannot override a main library click regardless of hydration order', () => {
  const otherPage = { ...base, view: 'install' }
  for (const actions of [[open(false), profile('updatable')], [profile('updatable'), open(false)]]) {
    const next = actions.reduce(reducer, otherPage)
    assert.equal(next.view, 'plugins')
    assert.equal(next.filter, 'all')
    assert.equal(next.activeProfile, 'web')
    assert.equal(next.search, 'retained')
    assert.equal(next.showBuiltinLayer, true)
  }
  assert.equal(reducer(reducer(base, open(true)), profile('disabled')).filter, 'updatable')
  assert.equal(reducer(base, profile('local')).filter, 'local')
})
