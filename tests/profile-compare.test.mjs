import assert from 'node:assert/strict'
import test from 'node:test'
import { compareProfiles, comparisonLoadStatus } from '../src/renderer/src/lib/profile-compare.ts'

const plugin = (name, patch = {}) => ({
  name, version: '1.0.0', installed: true, inBundles: true,
  disabled: false, disabledInPatch: false, ...patch
})

test('only differences are kept and missing configuration entries retain direction', () => {
  const rows = compareProfiles([plugin('z'), plugin('same'), plugin('a')], [plugin('same'), plugin('b')])
  assert.deepEqual(rows.map(p => [p.name, p.labels]), [['a', ['仅在左侧']], ['b', ['仅在右侧']], ['z', ['仅在左侧']]])
  assert.equal(rows[0].second, undefined)
  assert.equal(rows[1].first, undefined)
})

test('version and effective loading differences are independent', () => {
  const rows = compareProfiles([plugin('a')], [plugin('a', { version: '2.0.0', disabledInPatch: true })])
  assert.deepEqual(rows[0].labels, ['版本记录不同', '状态不同'])
  assert.equal(comparisonLoadStatus(rows[0].first), '重启后加载')
  assert.equal(comparisonLoadStatus(rows[0].second), '补丁已停用')
})

test('declared but uninstalled records are not treated as missing', () => {
  const rows = compareProfiles([plugin('a')], [plugin('a', { version: null, installed: false })])
  assert.deepEqual(rows[0].labels, ['状态不同'])
  assert.equal(comparisonLoadStatus(rows[0].second), '未安装')
})

test('unknown installed version is not confused with an uninstalled package', () => {
  const rows = compareProfiles([plugin('a', { version: null })], [plugin('a')])
  assert.deepEqual(rows[0].labels, ['版本记录不同'])
  assert.deepEqual(compareProfiles([plugin('b', { version: null })], [plugin('b', { version: null })]), [])
})
