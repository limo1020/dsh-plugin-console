import assert from 'node:assert/strict'
import test from 'node:test'
import { createForegroundRefresh, reconcileForegroundInventory, sameInstallation, summarizeInventoryChanges } from '../src/renderer/src/lib/foreground-refresh.ts'

const tick = () => Promise.resolve()
function fixture() {
  let scope = { profile: 'desktop', listEpoch: 1, mutationEpoch: 0 }
  const reads = []
  const published = []
  const refresh = createForegroundRefresh({
    scope: () => scope,
    read: profile => new Promise((resolve, reject) => reads.push({ profile, resolve, reject })),
    publish: (current, rows) => published.push({ current, rows })
  })
  return { refresh, reads, published, setScope: next => { scope = next } }
}

test('duplicate focus/visibility events run one read for each actual return', async () => {
  const f = fixture()
  await f.refresh.activate()
  assert.equal(f.reads.length, 0)
  f.refresh.markAway()
  f.refresh.markAway()
  const job = f.refresh.activate()
  await f.refresh.activate()
  assert.equal(f.reads.length, 1)
  assert.equal(f.reads[0].profile, 'desktop')
  f.reads[0].resolve(['fresh'])
  await job
  assert.deepEqual(f.published.map(x => x.rows), [['fresh']])
  await f.refresh.activate()
  assert.equal(f.reads.length, 1)
})

test('a newer return while one read is active discards the old result and reads once more', async () => {
  const f = fixture()
  f.refresh.markAway()
  const job = f.refresh.activate()
  f.refresh.markAway()
  await f.refresh.activate()
  await f.refresh.activate()
  assert.equal(f.reads.length, 1)
  f.reads[0].resolve(['old'])
  await tick()
  assert.equal(f.published.length, 0)
  assert.equal(f.reads.length, 2)
  f.reads[1].resolve(['new'])
  await job
  assert.deepEqual(f.published.map(x => x.rows), [['new']])
})

test('a pending background read cannot overwrite a new profile, manual load, mutation or unmounted view', async () => {
  for (const next of [
    { profile: 'web', listEpoch: 1, mutationEpoch: 0 },
    { profile: 'desktop', listEpoch: 2, mutationEpoch: 0 },
    { profile: 'desktop', listEpoch: 1, mutationEpoch: 1 },
    null,
    'disposed'
  ]) {
    const f = fixture()
    f.refresh.markAway()
    const job = f.refresh.activate()
    if (next === 'disposed') f.refresh.dispose()
    else f.setScope(next)
    f.reads[0].resolve(['old'])
    await job
    assert.equal(f.published.length, 0)
  }
})

test('a temporary strict-read failure does not wipe the current inventory; next return retries', async () => {
  const f = fixture()
  f.refresh.markAway()
  const first = f.refresh.activate()
  f.reads[0].reject(new Error('external write in progress'))
  await first
  assert.equal(f.published.length, 0)
  f.refresh.markAway()
  const next = f.refresh.activate()
  f.reads[1].resolve([])
  await next
  assert.deepEqual(f.published.map(x => x.rows), [[]])
})

const row = (name, patch = {}) => ({
  id: 'desktop::' + name, name, installed: true, version: '1.0.0', spec: '^1.0.0',
  sourceKind: 'npm', path: 'node_modules/' + name, installedAt: 5, remoteGitUrl: null,
  bundleIndex: 0, inBundles: true, disabled: false, disabledInPatch: false, sizeBytes: null, ...patch
})

test('detected changes preserve existing details and unaffected picks and size measurements', () => {
  const result = reconcileForegroundInventory(
    [row('stable', { sizeBytes: 80 }), row('a', { sizeBytes: 60 }), row('removed'), row('stopped')],
    [row('stable'), row('a', { version: '1.1.0' }), row('stopped', { disabled: true }), row('new')],
    'desktop::a', ['stable', 'a', 'removed', 'stopped']
  )
  assert.deepEqual([...result.changed], [
    ['a', '1.0.0 → 1.1.0'], ['stopped', '加载状态变化'], ['new', '新增'], ['removed', '移除']
  ])
  assert.equal(result.selectedId, 'desktop::a')
  assert.deepEqual(result.picks, ['stable'])
  assert.deepEqual(result.plugins.slice(0, 2).map(x => x.sizeBytes), [80, null])
  assert.match(summarizeInventoryChanges(result.changed), /另有 1 项/)
})

test('identical inventories do not show a change; removed selection clears; same-version source changes invalidate identity', () => {
  const old = row('a')
  assert.equal(reconcileForegroundInventory([old], [row('a')], old.id, []).changed.size, 0)
  const changed = row('a', { spec: 'github:dsh/example#v1.0.0' })
  assert.equal(sameInstallation(old, changed), false)
  assert.equal(reconcileForegroundInventory([old], [changed], old.id, []).changed.get('a'), '来源变化')
  assert.equal(reconcileForegroundInventory([old], [], old.id, ['a']).selectedId, null)
})
