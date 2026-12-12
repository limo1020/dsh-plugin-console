import { registerHooks } from 'node:module'
import test from 'node:test'
import assert from 'node:assert/strict'
import { retryableUpdateNames } from '../src/renderer/src/lib/update-feedback.ts'

// Node runs these source files directly; Electron/Vite resolves extensionless imports.
const engine = new URL('../src/main/engine/plugin-update.ts', import.meta.url)
const actionsFile = new URL('../src/renderer/src/lib/plugin-update-actions.ts', import.meta.url)
const hook = registerHooks({
  resolve(specifier, context, next) {
    const sourceImport = (context.parentURL === engine.href && specifier === './operation-result') ||
      (context.parentURL === actionsFile.href && specifier === './update-feedback')
    return next(sourceImport ? specifier + '.ts' : specifier, context)
  }
})
const { runPluginUpdate } = await import(engine.href)
const { createPluginUpdateActions } = await import(actionsFile.href)
hook.deregister()

function plugin(name, version = '1.0.0', profile = 'desktop') {
  return { name, profile, version, latestVersion: '1.1.0', sourceKind: 'npm', spec: '^' + version,
    installed: true, updateAvailable: true, builtin: false }
}

function engineFixture({ code = 0, cancel = false, after = [] } = {}) {
  const before = ['a', 'b', 'c'].map(name => plugin(name))
  const commands = []
  const phases = []
  const changes = []
  const logs = []
  let stopped = false
  let prepared = 0
  const finish = options => ({ ...options, changes })
  const rt = {
    list: async fresh => fresh ? after : before,
    installedOnDisk: () => { throw Error('unexpected local link operation') },
    prepare: () => { prepared++ },
    bundles: () => [],
    reportBundleDiff: () => ({ added: [], removed: [] }),
    checkUpdates: async () => { throw Error('targets must come from the confirmation') },
    latestGitTag: async () => { throw Error('unexpected Git network lookup') },
    run: async args => {
      commands.push(args)
      stopped = cancel
      return { code, log: code ? 'fixture command failure' : '', timedOut: false, incompatible: [], official: false }
    },
    isCancelled: () => stopped,
    addChange: row => changes.push(row),
    log: message => logs.push(message),
    progress: (...args) => phases.push(args),
    describeError: x => x,
    sanitize: x => x,
    fail: message => finish({ ok: false, message, restartRequired: false }),
    finish
  }
  return { rt, commands, phases, logs, get prepared() { return prepared } }
}

test('main update flow uses only confirmed targets and reports the observed new version', async () => {
  const f = engineFixture({ after: [plugin('a', '1.1.0'), plugin('b')] })
  const result = await runPluginUpdate({ targets: ['a'], versions: { a: '1.1.0' } }, false, f.rt)
  assert.deepEqual(f.commands, [['add', 'a@1.1.0']])
  assert.deepEqual(f.phases, [['preparing', 1], ['verifying']])
  assert.equal(f.prepared, 1)
  assert.equal(result.ok, true)
  assert.equal(result.restartRequired, true)
  assert.deepEqual(result.updateOutcomes, [{ name: 'a', status: 'updated', before: '1.0.0', actual: '1.1.0', target: '1.1.0' }])
})

test('main batch reports landed, failed and unverified packages separately', async () => {
  const f = engineFixture({ code: 1, after: [plugin('a', '1.1.0'), plugin('b')] })
  const result = await runPluginUpdate({
    targets: ['a', 'b', 'c'], versions: { a: '1.1.0', b: '1.1.0', c: '1.1.0' }
  }, true, f.rt)
  assert.deepEqual(f.commands, [['add', 'a@1.1.0', 'b@1.1.0', 'c@1.1.0']])
  assert.equal(result.ok, false)
  assert.equal(result.partial, true)
  assert.deepEqual(result.updateOutcomes.map(x => [x.name, x.status, x.actual]), [
    ['a', 'updated', '1.1.0'], ['b', 'failed', '1.0.0'], ['c', 'unverified', null]
  ])
  assert.match(result.updateOutcomes[1].detail, /fixture command failure/)
})

test('cancelled batch keeps actual disk state and does not report success', async () => {
  const f = engineFixture({ code: 1, cancel: true, after: [plugin('a', '1.1.0'), plugin('b')] })
  const result = await runPluginUpdate({ targets: ['a', 'b'], versions: { a: '1.1.0', b: '1.1.0' } }, true, f.rt)
  assert.equal(result.ok, false)
  assert.equal(result.partial, true)
  assert.deepEqual(result.updateOutcomes.map(x => [x.status, x.actual]), [['cancelled', '1.1.0'], ['cancelled', '1.0.0']])
})

test('renderer retries only the unchanged failed item, after a fresh confirmation', async () => {
  const requests = []
  let dialog
  const state = { activeProfile: 'desktop', picks: ['a', 'b'], plugins: [plugin('a'), plugin('b'), plugin('c', '1.0.0', 'web')] }
  const actions = createPluginUpdateActions({
    readState: () => state,
    isRunning: () => false,
    isEnvFailure: () => false,
    requestConfirm: next => { dialog = next },
    runOp: async req => {
      requests.push(req)
      const base = { before: '1.0.0', target: '1.1.0' }
      return { message: '部分完成', restartRequired: true, updateOutcomes: [
        { ...base, name: 'a', status: 'updated', actual: '1.1.0' },
        { ...base, name: 'b', status: 'failed', actual: '1.0.0' }
      ] }
    },
    toast: () => assert.fail('unexpected toast')
  })
  await actions.updateSelected()
  assert.deepEqual(dialog.updateRows.map(row => row.name), ['a', 'b'])
  assert.equal(requests.length, 0)
  dialog.onConfirm()
  await Promise.resolve()
  assert.deepEqual(requests[0].targets, ['a', 'b'])
  assert.equal(dialog.confirmLabel, '重试未完成项（1）')
  dialog.onConfirm()
  assert.deepEqual(dialog.updateRows.map(row => row.name), ['b'])
  assert.equal(requests.length, 1)
  dialog.onConfirm()
  await Promise.resolve()
  assert.deepEqual(requests[1].targets, ['b'])
  assert.deepEqual(requests[1].versions, { b: '1.1.0' })
  assert.deepEqual(requests[1].updateFrom, { b: { version: '1.0.0', spec: '^1.0.0' } })
})

test('an external version or source change after confirmation skips the target without preparing a write', async () => {
  for (const expected of [{ version: '0.9.0', spec: '^1.0.0' }, { version: '1.0.0', spec: '^0.9.0' }]) {
    const f = engineFixture()
    const result = await runPluginUpdate({
      targets: ['a'], versions: { a: '1.1.0' }, updateFrom: { a: expected }
    }, false, f.rt)
    assert.deepEqual(f.commands, [])
    assert.equal(f.prepared, 0)
    assert.equal(result.ok, false)
    assert.equal(result.updateOutcomes[0].status, 'skipped')
    assert.equal(result.updateOutcomes[0].actual, '1.0.0')
  }
})

test('renderer does not start an update if the selected profile changed after preview', async () => {
  let dialog
  let warning
  const item = plugin('a')
  const state = { activeProfile: 'desktop', picks: [], plugins: [item] }
  const actions = createPluginUpdateActions({
    readState: () => state,
    isRunning: () => false,
    isEnvFailure: () => false,
    requestConfirm: next => { dialog = next },
    runOp: () => assert.fail('must not write to the old profile'),
    toast: (_level, text) => { warning = text }
  })
  await actions.updateOne(item)
  state.activeProfile = 'web'
  dialog.onConfirm()
  assert.match(warning, /配置已切换/)
})

test('rollback confirmation sends one opaque checkpoint, not a frontend-selected version', async () => {
  let dialog
  const requests = []
  const item = { ...plugin('a', '1.3.0'), rollback: { id: '180f78a7-543f-45c2-b582-71325afd8531', version: '1.2.0' } }
  const actions = createPluginUpdateActions({
    readState: () => ({ activeProfile: 'desktop', picks: [], plugins: [item] }),
    isRunning: () => false, isEnvFailure: () => false,
    requestConfirm: req => { dialog = req },
    runOp: async req => { requests.push(req); return null },
    toast: () => assert.fail('unexpected toast')
  })
  actions.rollbackOne(item)
  assert.equal(requests.length, 0)
  assert.equal(dialog.updateRows[0].target, '1.2.0')
  dialog.onConfirm()
  assert.deepEqual(requests, [{
    kind: 'rollback', profile: 'desktop', targets: ['a'], rollbackId: item.rollback.id
  }])
})

test('held packages are skipped by bulk execution but a single explicit update can still run', async () => {
  const f = engineFixture({ after: [plugin('a', '1.1.0'), plugin('b', '1.1.0')] })
  f.rt.held = new Set(['b'])
  const req = { targets: ['a', 'b'], versions: { a: '1.1.0', b: '1.1.0' } }
  const result = await runPluginUpdate(req, true, f.rt)
  assert.deepEqual(f.commands, [['add', 'a@1.1.0']])
  assert.equal(result.ok, true)
  assert.deepEqual(result.updateOutcomes.map(r => r.status), ['updated', 'skipped'])
  const g = engineFixture({ after: [plugin('b', '1.1.0')] })
  g.rt.held = new Set(['b'])
  const single = await runPluginUpdate({ ...req, targets: ['b'] }, false, g.rt)
  assert.equal(single.ok, true)
  assert.deepEqual(g.commands, [['add', 'b@1.1.0']])
})

test('if every proposed package is held, bulk update does not prepare or write', async () => {
  const f = engineFixture()
  f.rt.held = new Set(['b'])
  const result = await runPluginUpdate({ targets: ['b'], versions: { b: '1.1.0' } }, true, f.rt)
  assert.equal(f.prepared, 0)
  assert.deepEqual(f.commands, [])
  assert.deepEqual(result.updateOutcomes.map(row => row.status), ['skipped'])
})

test('partial update does not offer automatic retry for a package that disappeared', async () => {
  const f = engineFixture({ code: 1, after: [{ ...plugin('a', null), installed: false }] })
  const result = await runPluginUpdate({ targets: ['a'], versions: { a: '1.1.0' } }, true, f.rt)
  assert.deepEqual(result.changes, [{ name: 'a', from: '1.0.0', to: null, action: 'removed' }])
  assert.equal(result.partial, true)
  assert.equal(result.updateOutcomes[0].status, 'unverified')
  assert.equal(result.restartRequired, true)
})

test('property: each nonzero batch item needs independent evidence, including with ignored builds', async () => {
  const targets = ['a', 'b', 'c']
  const versions = Object.fromEntries(targets.map(name => [name, '1.1.0']))
  const states = [
    { state: 'updated', row: name => plugin(name, '1.1.0') },
    { state: 'failed', row: name => plugin(name) },
    { state: 'unverified', row: name => ({ ...plugin(name), version: '1.1.0' }) },
    { state: 'unverified', row: name => ({ ...plugin(name), spec: '^1.1.0' }) },
    { state: 'unverified', row: name => ({ ...plugin(name), installed: false, version: null }) }
  ]
  for (const mode of ['failed', 'warning', 'timeout', 'incompatible', 'cancel']) {
    for (const a of states) for (const b of states) for (const c of states) {
      const cases = [a, b, c]
      const after = cases.map(({ row }, i) => row(targets[i]))
      const f = engineFixture({ code: 1, cancel: mode === 'cancel', after })
      const run = f.rt.run
      f.rt.run = async args => ({ ...await run(args), log: mode === 'warning' ? 'ERR_PNPM_IGNORED_BUILDS' : mode,
        timedOut: mode === 'timeout', incompatible: mode === 'incompatible' ? ['host'] : [] })
      const saved = []
      f.rt.remember = rows => saved.push(...rows.map(row => row.after.name))
      const result = await runPluginUpdate({ targets: [...targets, 'a'], versions }, true, f.rt)
      const expected = cases.map(({ state }) => mode === 'cancel' ? 'cancelled'
        : state === 'updated' && (mode === 'timeout' || mode === 'incompatible') ? 'unverified' : state)
      const changed = cases.some(({ state }) => state !== 'failed')
      const ok = expected.every(state => state === 'updated')
      assert.deepEqual(result.updateOutcomes.map(row => [row.name, row.status, row.actual]),
        targets.map((name, i) => [name, expected[i], after[i].version]), mode)
      assert.deepEqual(saved, targets.filter((_, i) => expected[i] === 'updated'))
      assert.deepEqual([...retryableUpdateNames(result.updateOutcomes)], targets.filter((_, i) => expected[i] === 'failed'))
      assert.deepEqual([result.ok, result.partial, result.restartRequired], [ok, !ok && changed, changed])
    }
  }
})

test('property: link reconnection reads disk once, and never confirms a stopped command', async () => {
  for (let mask = 0; mask < 32; mask++) {
    const f = engineFixture({ code: mask & 1, cancel: !!(mask & 2) })
    f.rt.list = async () => [{ ...plugin('a'), sourceKind: 'link' }]
    const run = f.rt.run
    f.rt.run = async args => ({ ...await run(args), timedOut: !!(mask & 4), incompatible: mask & 8 ? ['host'] : [] })
    let reads = 0
    f.rt.installedOnDisk = () => { reads++; return { present: !(mask & 16), version: mask & 16 ? null : '1.0.0' } }
    const result = await runPluginUpdate({ targets: ['a'] }, false, f.rt)
    assert.equal(result.ok, mask === 0, 'mask: ' + mask)
    assert.equal(result.updateOutcomes[0].status, mask & 2 ? 'cancelled' : mask ? 'unverified' : 'unchanged')
    assert.equal(reads, 1)
  }
})
