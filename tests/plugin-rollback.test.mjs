import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { executeRollback, matchesRollbackPoint, readRollbackPoints, rollbackBatch, rollbackPoint, saveRollbackPoints } from '../src/main/engine/plugin-rollback.ts'

const a = (version, more = {}) => ({
  name: 'a', version, spec: version, sourceKind: 'npm', installed: true,
  disabled: false, builtin: false, disabledInPatch: false, inBundles: true, ...more
})
const pointForA = () => rollbackPoint(a('1.2.0'), a('1.3.0'), ['left', 'a', 'right'])

test('only direct npm updates create checkpoints and stale versions or specs do not match', () => {
  assert.equal(rollbackPoint(a('1.2.0', { sourceKind: 'git' }), a('1.3.0'), []), null)
  assert.equal(rollbackPoint(a('1.2.0', { spec: 'npm:alias@1.2.0' }), a('1.3.0'), []), null)
  assert.equal(rollbackPoint(a('1.2.0'), a('1.2.0'), []), null)
  const point = pointForA()
  assert.equal(matchesRollbackPoint(point, a('1.3.0')), true)
  assert.equal(matchesRollbackPoint(point, a('1.4.0')), false)
  assert.equal(matchesRollbackPoint(point, a('1.3.0', { spec: '^1.3.0' })), false)
  assert.equal(matchesRollbackPoint(point, a('1.3.0', { disabled: true })), false)
})

test('checkpoints persist per profile without mixing records', t => {
  const one = mkdtempSync(join(tmpdir(), 'dsh-rollback-one-'))
  const other = mkdtempSync(join(tmpdir(), 'dsh-rollback-other-'))
  t.after(() => [one, other].forEach(path => rmSync(path, { recursive: true, force: true })))
  const point = pointForA()
  saveRollbackPoints(one, [point])
  assert.deepEqual(readRollbackPoints(one), [point])
  assert.deepEqual(readRollbackPoints(other), [])
  saveRollbackPoints(one, [])
  assert.deepEqual(readRollbackPoints(one), [])
})

function fixture(overrides = {}) {
  const laterList = ['b', 'left', 'right', 'a', 'added-later']
  let state = {
    target: a('1.3.0'), bundles: laterList,
    dependencies: { a: '1.3.0', b: '5.0.0' },
    versions: new Map([['a', '1.3.0'], ['b', '5.0.0']])
  }
  const writes = []
  return { writes, get state() { return state }, runtime: {
    readState: () => state,
    backup: () => true,
    install: async spec => {
      writes.push(spec)
      state = { target: a('1.2.0'), bundles: ['a', 'left', 'b', 'right', 'added-later'],
        dependencies: { a: '1.2.0', b: '5.0.0' },
        versions: new Map([['a', '1.2.0'], ['b', overrides.changeB ? '4.0.0' : '5.0.0']]) }
      return { ok: true }
    },
    writeBundles: bundles => {
      writes.push(bundles)
      if (overrides.failWrite) return false
      state = { ...state, bundles }
      return true
    }
  } }
}

test('rollback restores only A and preserves B from the current configuration', async () => {
  const f = fixture()
  const result = await executeRollback(pointForA(), f.runtime)
  assert.equal(result.ok, true)
  assert.deepEqual(f.writes, ['a@1.2.0', ['b', 'left', 'a', 'right', 'added-later']])
  assert.equal(f.state.versions.get('b'), '5.0.0')
  assert.equal(f.state.dependencies.b, '5.0.0')
})

test('stale checkpoints and failed backup never start installation', async () => {
  const p = pointForA()
  const f = fixture()
  const stale = await executeRollback({ ...p, installedVersion: '9.0.0' }, f.runtime)
  assert.equal(stale.ok, false)
  const withoutBackup = await executeRollback(p, { ...f.runtime, backup: () => false })
  assert.equal(withoutBackup.ok, false)
  assert.deepEqual(f.writes, [])
})

test('rollback refuses to reconcile another exact dependency left out of sync', async () => {
  const f = fixture()
  const result = await executeRollback(pointForA(), {
    ...f.runtime,
    readState: () => ({ ...f.state, dependencies: { ...f.state.dependencies, b: '6.0.0' } }),
    backup: () => assert.fail('must check dependencies before preparing a write')
  })
  assert.equal(result.ok, false)
  assert.match(result.message, /b 的依赖声明与实际安装版本不一致/)
  assert.deepEqual(f.writes, [])
})

test('bundle write failures and unrelated version drift are not successful rollbacks', async () => {
  for (const options of [{ failWrite: true }, { changeB: true }]) {
    const f = fixture(options)
    const result = await executeRollback(pointForA(), f.runtime)
    assert.equal(result.ok, false)
    assert.equal(result.changed, true)
    assert.equal(result.actual, '1.2.0')
  }
})

test('a refused or cancelled npm command cannot be reported as success', async () => {
  const f = fixture()
  const result = await executeRollback(pointForA(), {
    ...f.runtime, install: async () => ({ ok: false, detail: '操作已取消' })
  })
  assert.equal(result.ok, false)
  assert.equal(result.changed, false)
  assert.equal(result.message, '操作已取消')
})

test('verified updates share a batch identifier but can only recover eligible individual packages', () => {
  const entries = ['a', 'b'].map(name => ({
    before: a('1.2.0', { name }), after: a('1.3.0', { name })
  }))
  const points = rollbackBatch(entries, ['a', 'b'])
  assert.equal(points.length, 2)
  assert.equal(points[0].batchId, points[1].batchId)
  assert.notEqual(points[0].id, points[1].id)
  assert.equal(matchesRollbackPoint(points[0], a('1.3.0', { inBundles: false })), false)
  assert.equal(matchesRollbackPoint(points[1], a('1.3.0', { name: 'b' })), true)
  assert.equal(rollbackPoint(entries[0].before, entries[0].after, ['a', 'b', 'a']), null)
})

test('external load-list removal refuses rollback without invoking npm', async () => {
  const f = fixture()
  const result = await executeRollback(pointForA(), {
    ...f.runtime, readState: () => ({
      ...f.state, target: { ...f.state.target, inBundles: false }, bundles: ['b', 'left', 'right']
    })
  })
  assert.equal(result.ok, false)
  assert.deepEqual(f.writes, [])
})

test('property: rollback guards the target dependency before installation, before writing order and on final verification', async () => {
  for (const stage of [1, 2, 3]) for (const drift of [null, '^1.0.0', '1.9.0', 'npm:other@1.2.0']) {
    const f = fixture()
    let reads = 0
    const result = await executeRollback(pointForA(), {
      ...f.runtime,
      readState() {
        if (++reads !== stage) return f.state
        const dependencies = { ...f.state.dependencies }
        if (drift === null) delete dependencies.a
        else dependencies.a = drift
        return { ...f.state, dependencies }
      }
    })
    assert.equal(result.ok, false, 'stage ' + stage + ': ' + drift)
    assert.equal(result.changed, stage !== 1)
    assert.equal(f.writes.length, stage - 1)
  }
})
