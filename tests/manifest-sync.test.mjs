import assert from 'node:assert/strict'
import test from 'node:test'
import { describeManifestDifference, planManifestLoadSync } from '../src/main/engine/manifest-sync.ts'

const installed = (name, more = {}) => ({
  profile: 'desktop', name, spec: '^1.0.0', version: '1.2.0', sourceKind: 'npm',
  installed: true, removable: true, builtin: false, path: '/profile/node_modules/' + name,
  inBundles: true, disabled: false, disabledInPatch: false, installedAt: 12, ...more
})
const desired = (name, more = {}) => ({
  name, spec: '^1.0.0', version: '1.2.0', sourceKind: 'npm', inBundles: false,
  disabled: true, ...more
})
const difference = name => describeManifestDifference(desired(name), installed(name))

test('preview explains current and desired state and opts in only to load-list removal', () => {
  const item = difference('a')
  assert.deepEqual(item.fields, ['加载配置', '停用状态'])
  assert.equal(item.current.inBundles, true)
  assert.equal(item.desired.inBundles, false)
  assert.match(item.removeFromLoadToken, /^[a-f0-9]{64}$/)
  for (const [input, current] of [
    [{}, { builtin: true }], [{}, { removable: false }], [{}, { disabled: true }],
    [{ disabled: false }, {}], [{}, { disabledInPatch: true }], [{}, { version: '1.3.0' }], [{}, { spec: '=1.0.0' }],
    [{ spec: 'npm:alias@^1.0.0' }, { spec: 'npm:alias@^1.0.0' }],
    [{ inBundles: true, disabled: false }, { inBundles: false, disabled: true }]
  ]) {
    assert.equal(describeManifestDifference(desired('a', input), installed('a', current))?.removeFromLoadToken, null)
  }
  assert.equal(describeManifestDifference(desired('a', { inBundles: true, disabled: false }), installed('a')), null)
})

test('selected load-list sync retains all unselected names and order', () => {
  const a = difference('a')
  const b = difference('b')
  assert.deepEqual(planManifestLoadSync([a, b], { a: a.removeFromLoadToken }, ['x', 'b', 'a', 'y']), {
    ok: true, names: ['a'], bundles: ['x', 'b', 'y']
  })
  assert.equal(planManifestLoadSync([a, b], {}, ['a', 'b']).ok, false)
  assert.equal(planManifestLoadSync([a, b], { a: a.removeFromLoadToken }, ['a', 'a', 'b']).ok, false)
  assert.equal(planManifestLoadSync([a, b], { a: a.removeFromLoadToken, b: a.removeFromLoadToken }, ['a', 'b']).ok, false)
})

test('stale choices reject everything, including otherwise eligible entries', () => {
  const a = difference('a')
  const b = difference('b')
  const reinstalled = describeManifestDifference(desired('b'), installed('b', { installedAt: 20 }))
  assert.equal(planManifestLoadSync([a, reinstalled], {
    a: a.removeFromLoadToken, b: b.removeFromLoadToken
  }, ['a', 'b']).ok, false)
  assert.equal(planManifestLoadSync([a, b], { b: b.removeFromLoadToken }, ['a']).ok, false)
})
