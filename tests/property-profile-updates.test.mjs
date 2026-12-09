import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import ts from 'typescript'
import { readPluginView, savePluginView } from '../src/renderer/src/lib/plugin-view-preferences.ts'
import { describeManifestDifference, planManifestLoadSync } from '../src/main/engine/manifest-sync.ts'
import { verifiedNpmBatchWrite } from '../src/main/engine/operation-result.ts'

function seeded(seed) {
  return limit => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor(seed / 2 ** 32 * limit)
  }
}

function cases(seed, count, exercise) {
  const draw = seeded(seed)
  for (let i = 0; i < count; i++) exercise(draw, `seed=${seed} case=${i}`)
}

const profiles = ['web', 'desktop', '桌面', 'desktop:shadow', '__proto__']
const filters = ['all', 'updatable', 'disabled', 'thirdparty', 'builtin', 'local']
const defaults = { filter: 'all', search: '', showBuiltinLayer: false }
const generatePrefs = draw => ({
  filter: filters[draw(filters.length)],
  search: ['','🔒 插件','"\\\n'.repeat(180), 'alpha'][draw(4)],
  showBuiltinLayer: draw(2) === 1
})

test('model: arbitrary interleaving persists only the latest preferences for each profile', () => {
  const memory = new Map()
  const storage = { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) }
  const model = new Map()
  cases(0x774a90, 150, (draw, context) => {
    const name = profiles[draw(profiles.length)]
    const preferences = generatePrefs(draw)
    savePluginView(storage, name, { ...preferences, picks: ['must-not-leak'], selectedId: 'private' })
    model.set(name, { ...preferences, search: preferences.search.substring(0, 256) })
    for (const profile of [...profiles, 'never-saved']) {
      assert.deepEqual(readPluginView(storage, profile), model.get(profile) ?? defaults, context + ' ' + profile)
    }
  })
})

function loadReducer() {
  const source = readFileSync(new URL('../src/renderer/src/lib/store.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  })
  const module = { exports: {} }
  const require = createRequire(import.meta.url)
  new Function('require', 'module', 'exports', outputText)(id => id === 'react' ? require(id) : {}, module, module.exports)
  return module.exports.reducer
}

test('model: sidebar intent wins over remembered Updates regardless of hydration order', () => {
  const reducer = loadReducer()
  const pages = ['install', 'market', 'logs', 'fonts', 'compare']
  cases(0xefab77, 120, (draw, context) => {
    const page = pages[draw(pages.length)]
    const name = profiles[draw(profiles.length)]
    const preferences = { ...generatePrefs(draw), filter: 'updatable' }
    const base = { view: 'plugins', activeProfile: 'original', selectedId: 'old', picks: ['old'], ...defaults }
    const fromPage = reducer(reducer(base, { type: 'openPluginLibrary', updatesOnly: true }), { type: 'view', value: page })
    const home = { type: 'openPluginLibrary', updatesOnly: false }
    const hydrate = { type: 'activeProfile', name, preferences }
    for (const actions of [[home, hydrate], [hydrate, home]]) {
      const next = actions.reduce(reducer, fromPage)
      assert.equal(next.activeProfile, name, context)
      assert.equal(next.view, 'plugins', context)
      assert.equal(next.filter, 'all', context)
      assert.equal(next.search, preferences.search, context)
      assert.equal(next.showBuiltinLayer, preferences.showBuiltinLayer, context)
      assert.equal(next.selectedId, null, context)
      assert.deepEqual(next.picks, [], context)
    }
    const next = reducer(reducer(fromPage, { ...home, updatesOnly: true }), {
      ...hydrate, preferences: { ...preferences, filter: 'local' }
    })
    assert.equal(next.filter, 'updatable', context)
  })
})

function manifestRow(name, installedAt = 1) {
  const dependency = { name, sourceKind: 'npm', spec: '^1.0.0', version: '1.3.0' }
  return describeManifestDifference({ ...dependency, inBundles: false, disabled: true }, {
    ...dependency, profile: 'desktop', inBundles: true, disabled: false, installedAt,
    path: '/fixture/' + name, installed: true, removable: true, builtin: false, disabledInPatch: false
  })
}

test('model: manifest sync is an ordered complement and rejects any stale or ambiguous selection', () => {
  cases(0x774b2c, 120, (draw, context) => {
    const choices = Array.from({ length: 3 + draw(6) }, (_, i) => 'plugin-' + i)
    const rows = choices.map(name => manifestRow(name))
    const selected = new Set([choices[draw(choices.length)], ...choices.filter(() => draw(2) === 1)])
    const tokens = Object.fromEntries(rows.filter(row => selected.has(row.name)).map(row => [row.name, row.removeFromLoadToken]))
    const bundles = choices.slice()
    for (let i = bundles.length - 1; i > 0; --i) {
      const j = draw(i + 1)
      ;[bundles[i], bundles[j]] = [bundles[j], bundles[i]]
    }
    bundles.splice(draw(bundles.length + 1), 0, 'unrelated')
    const result = planManifestLoadSync(rows, tokens, bundles)
    assert.equal(result.ok, true, context)
    assert.deepEqual(new Set(result.names), selected, context)
    assert.deepEqual(result.bundles, bundles.filter(name => !selected.has(name)), context)
    const chosen = [...selected][draw(selected.size)]
    assert.equal(planManifestLoadSync(rows.map(row => row.name === chosen ? manifestRow(chosen, 2) : row), tokens, bundles).ok, false, context)
    assert.equal(planManifestLoadSync(rows, tokens, [...bundles, chosen]).ok, false, context)
    assert.equal(planManifestLoadSync(rows, tokens, bundles.filter(name => name !== chosen)).ok, false, context)
  })
})

test('model: mixed failed updates credit only packages with newly landed target and matching dependency', () => {
  cases(0xa23304, 120, (draw, context) => {
    // Generate a ground-truth category first, then express that observation in per-package data.
    const count = 3 + draw(10)
    const target = '2.' + draw(10) + '.0'
    const scenarios = [
      () => ({}),
      () => ({ present: false }),
      () => ({ before: 'v' + target }),
      () => ({ after: '1.0.0' }),
      () => ({ spec: '^1.0.0' }),
      () => ({ spec: 'npm:alias@' + target }),
      () => ({ wanted: '^' + target })
    ]
    const oracle = []
    const credited = []
    for (let i = 0; i < count; i++) {
      const category = i === 0 ? 0 : i === 1 ? 3 : draw(scenarios.length)
      const facts = { present: true, before: '1.0.0', after: 'v' + target, wanted: target,
        spec: ['', '^', '~'][draw(3)] + target, ...scenarios[category]() }
      if (category === 0) oracle.push(i)
      if (verifiedNpmBatchWrite(facts)) credited.push(i)
    }
    assert.deepEqual(credited, oracle, context)
  })
})
