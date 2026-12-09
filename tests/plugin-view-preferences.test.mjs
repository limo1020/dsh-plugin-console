import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_PLUGIN_VIEW, favoriteKey, isLocalPluginSource, readFavorites, readPluginView,
  saveFavorites, savePluginView
} from '../src/renderer/src/lib/plugin-view-preferences.ts'

function storage() {
  const items = new Map()
  return { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) }
}

test('per-profile plugin list preferences round-trip without carrying picks', () => {
  const prefs = storage()
  savePluginView(prefs, 'desktop', { filter: 'local', search: '包名', showBuiltinLayer: true, picks: ['safety'] })
  savePluginView(prefs, 'web', { filter: 'updatable', search: '', showBuiltinLayer: false })
  assert.deepEqual(readPluginView(prefs, 'desktop'), { filter: 'local', search: '包名', showBuiltinLayer: true })
  assert.deepEqual(readPluginView(prefs, 'web'), { filter: 'updatable', search: '', showBuiltinLayer: false })
  assert.deepEqual(readPluginView(prefs, 'other'), DEFAULT_PLUGIN_VIEW)
  assert.deepEqual(readPluginView(null, null), DEFAULT_PLUGIN_VIEW)
})

test('invalid or inaccessible remembered filters never prevent startup', () => {
  const prefs = storage()
  prefs.setItem('dsh-console:plugin-view:v1:test', '{"filter":"alien","search":45,"showBuiltinLayer":"true"}')
  assert.deepEqual(readPluginView(prefs, 'test'), DEFAULT_PLUGIN_VIEW)
  prefs.setItem('dsh-console:plugin-view:v1:test', 'broken')
  assert.deepEqual(readPluginView(prefs, 'test'), DEFAULT_PLUGIN_VIEW)
  const unavailable = { getItem() { throw Error() }, setItem() { throw Error() } }
  assert.deepEqual(readPluginView(unavailable, 'test'), DEFAULT_PLUGIN_VIEW)
  assert.doesNotThrow(() => savePluginView(unavailable, 'test', DEFAULT_PLUGIN_VIEW))
})

test('local filter recognizes links, files and workspaces only', () => {
  for (const kind of ['link', 'file', 'workspace']) assert.equal(isLocalPluginSource(kind), true)
  for (const kind of ['registry', 'git', 'other']) assert.equal(isLocalPluginSource(kind), false)
})

test('market favorites deduplicate npm aliases and persist locally without dropping catalog-only entries', () => {
  const prefs = storage()
  const npm = favoriteKey({ npm: '@scope/ABC', name: 'display-name', owner: 'alice' })
  assert.equal(npm, favoriteKey({ npm: '@scope/abc', name: 'renamed', owner: 'bob' }))
  const catalog = favoriteKey({ npm: null, name: 'example#plugin', owner: 'alice' })
  assert.notEqual(catalog, favoriteKey({ npm: null, name: 'example#plugin', owner: 'bob' }))
  assert.equal(saveFavorites(prefs, new Set([npm, catalog])), true)
  assert.deepEqual(readFavorites(prefs), new Set([npm, catalog]))
  assert.equal(saveFavorites(null, new Set([npm])), false)
  prefs.setItem('dsh-console:market-favorites:v1', '[12,{},null,"","valid","valid"]')
  assert.deepEqual(readFavorites(prefs), new Set(['valid']))
})

test('oversized persisted values are rejected before parsing without impairing another profile', () => {
  const prefs = storage()
  const huge = JSON.stringify({ search: 'x'.repeat(16 * 1024 * 1024) })
  prefs.setItem('dsh-console:plugin-view:v1:oversized', huge)
  prefs.setItem('dsh-console:market-favorites:v1', huge)
  savePluginView(prefs, 'other', { filter: 'all', search: '正常', showBuiltinLayer: true })
  const parse = JSON.parse
  let oversizedParses = 0
  JSON.parse = function (raw, ...args) {
    if (raw === huge) oversizedParses++
    return parse.call(this, raw, ...args)
  }
  try {
    assert.deepEqual(readPluginView(prefs, 'oversized'), DEFAULT_PLUGIN_VIEW)
    assert.equal(readFavorites(prefs).size, 0)
    assert.equal(readPluginView(prefs, 'other').search, '正常')
    assert.equal(oversizedParses, 0)
  } finally {
    JSON.parse = parse
  }
})

test('favorite size guard still accepts a fully escaped maximum-size valid list', () => {
  const prefs = storage()
  const keys = new Set(Array.from({ length: 2000 }, (_, i) => i.toString(3).padStart(7, '0')
    .replace(/\d/g, (digit) => String.fromCharCode(Number(digit))) + '\x01'.repeat(1017)))
  assert.equal(saveFavorites(prefs, keys), true)
  assert.deepEqual(readFavorites(prefs), keys)
})
