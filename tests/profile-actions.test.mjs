import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadProfileEngine } from '../scripts/profile-fixture.mjs'
import { planToggle } from '../src/main/engine/bundles.ts'
import { MAX_OP_TARGETS } from '../src/shared/ipc.ts'

const engine = await loadProfileEngine()
const hook = registerHooks({
  resolve(specifier, ctx, next) {
    if (ctx.parentURL?.endsWith('/plugin-selection.ts') && specifier.startsWith('.')) return next(specifier + '.ts', ctx)
    return next(specifier, ctx)
  }
})
const { createSelectionActions } = await import('../src/renderer/src/lib/plugin-selection.ts')
hook.deregister()

function *permutations(names) {
  if (!names.length) yield []
  for (const name of names) {
    for (const rest of permutations(names.filter((n) => n !== name))) yield [name, ...rest]
  }
}

test('model: every activation transition preserves original rank, including reverse and overlapping selections', () => {
  const names = ['a', 'dsh-tool', '@scope/b', 'constructor']
  const deps = Object.fromEntries(names.map((name) => [name, '1.0.0']))
  const subsets = Array.from({ length: 1 << names.length }, (_, mask) =>
    new Set(names.filter((_, i) => mask & (1 << i))))
  for (const order of permutations(names)) {
    const ledger = (hidden) => Object.fromEntries(order.flatMap((name, i) => hidden.has(name) ? [[name, i]] : []))
    const active = (hidden) => order.filter((name) => !hidden.has(name))
    for (const hidden of subsets) for (const targets of subsets) for (const enable of [false, true]) {
      const disabled = ledger(hidden)
      const next = enable ? hidden.difference(targets) : hidden.union(targets)
      const plan = planToggle(active(hidden), deps, disabled, targets, enable)
      assert.deepEqual(plan.bundles, active(next))
      assert.deepEqual(disabled, ledger(next))
      assert.deepEqual(plan.changes, [...targets].filter((name) => hidden.has(name) === enable))
      assert.equal(plan.stateChanged, hidden.size !== next.size)
    }
  }
})

function profile(t, names = ['a', 'b', 'c']) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-batch-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  engine.configure(dir)
  const file = join(dir, 'package.json')
  const ledger = join(dir, '.dsh-console')
  const state = join(ledger, 'state.json')
  const backup = join(ledger, 'backup')
  const pkg = { custom: { sentinel: 1 }, dsh: { profile: { bundles: names, keep: true } } }
  writeFileSync(file, JSON.stringify(pkg))
  const run = (kind, targets, hooks) => engine.runOp({ kind, profile: 'desktop', targets }, hooks)
  return { dir, file, state, ledger, backup, pkg, run }
}

const read = (path) => JSON.parse(readFileSync(path, 'utf8'))

test('runOp: one backup per change; disabling A,B then re-enabling A,B must not swap them', async t => {
  const { file, state, backup, pkg, run } = profile(t)
  const result = await run('disable', ['a', 'b', 'a'])
  assert.equal(result.ok, true, result.message)
  assert.deepEqual(result.changes.map((c) => c.name), ['a', 'b'])
  assert.deepEqual(read(file).dsh.profile.bundles, ['c'])
  assert.deepEqual(read(state).disabled, { a: 0, b: 1 })
  assert.deepEqual(read(join(backup, readdirSync(backup)[0])), pkg)
  const repeated = await run('disable', ['b', 'a'])
  assert.deepEqual(repeated.changes, [])
  assert.equal(repeated.restartRequired, false)
  assert.equal(readdirSync(backup).length, 1)
  assert.equal((await run('enable', ['a', 'b'])).ok, true)
  assert.deepEqual(read(file), pkg)
  assert.deepEqual(read(state).disabled, {})
  assert.equal(readdirSync(backup).length, 2)
})

test('runOp: ambiguous, corrupt, stale or unbacked input never rewrites the profile', async t => {
  for (const names of [['a', 'a'], ['a', 2], ['missing']]) {
    const { file, pkg, run } = profile(t, names)
    assert.equal((await run('disable', ['a'])).ok, false)
    assert.deepEqual(read(file), pkg)
  }
  for (const corrupt of ['{', '{"disabled":{"b":{}}}']) {
    const { file, state, ledger, pkg, run } = profile(t)
    mkdirSync(ledger)
    writeFileSync(state, corrupt)
    assert.equal((await run('disable', ['a'])).ok, false)
    assert.deepEqual(read(file), pkg)
    assert.equal(readFileSync(state, 'utf8'), corrupt)
  }
  const { file, ledger, backup, pkg, run } = profile(t)
  mkdirSync(ledger)
  writeFileSync(backup, 'not a directory')
  assert.equal((await run('disable', ['a'])).ok, false)
  assert.deepEqual(read(file), pkg)
})

test('runOp: cancellation before a write, and a partial result after state-write failure', async t => {
  const { file, state, pkg, run } = profile(t)
  const cancelled = await run('disable', ['a'], {
    onProgress: (p) => { if (p.phase === 'preparing') engine.cancelOp(p.opId) }
  })
  assert.equal(cancelled.ok, false)
  assert.deepEqual(read(file), pkg)
  mkdirSync(`${state}.${process.pid}.tmp`, { recursive: true })
  const partial = await run('disable', ['a'])
  assert.equal(partial.ok, false)
  assert.equal(partial.partial, true)
  assert.equal(partial.restartRequired, true)
  assert.deepEqual(read(file).dsh.profile.bundles, ['b', 'c'])
})

test('scoped inventory is the exact filtered list, with bundle-only, alias, patch and unlisted entries', async t => {
  const { file, dir } = profile(t)
  const dependencies = { a: 'npm:original@1', '@scope/one': '^1', missing: '1.0.0' }
  const bundles = ['dsh-test', 'a', 'dsh-test']
  writeFileSync(file, JSON.stringify({ dependencies, dsh: { profile: { bundles } } }))
  writeFileSync(join(dir, 'cordis.patch.yml'), '- id: test\n  disabled: true\n')
  const names = ['a', 'dsh-test', '@scope/one', 'missing', 'unlisted', 'toString']
  for (const name of names.filter((n) => n !== 'missing')) {
    const folder = join(dir, 'node_modules', name)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: name === 'a' ? 'original' : name, version: '1.0.0' }))
  }
  const list = (opts) => engine.listPluginsAtDirectory('desktop', dir, { strict: true, ...opts })
  const all = await list()
  assert.equal(all.length, 4)
  assert.equal(all.find((row) => row.name === 'dsh-test').bundleIndex, 0)
  for (let mask = 0; mask < 1 << names.length; mask++) {
    const onlyNames = new Set(names.filter((_, i) => mask & (1 << i)))
    assert.deepEqual(await list({ onlyNames }), all.filter((row) => onlyNames.has(row.name)))
  }
  const single = await list({ sizeFor: 'a', onlyNames: new Set(['a']) })
  assert.deepEqual(single, (await list({ sizeFor: 'a' })).filter((row) => row.name === 'a'))
  assert.ok(single[0].sizeBytes > 0)
})

test('UI dispatches the confirmed targets together; failed groups and changed profiles stop subsequent writes', async () => {
  const plugins = Array.from({ length: MAX_OP_TARGETS + 1 }, (_, i) =>
    ({ id: 'desktop::p' + i, profile: 'desktop', name: 'p' + i, installed: true, removable: true, disabled: false }))
  const state = { activeProfile: 'desktop', plugins, picks: plugins.map((p) => p.name) }
  const runs = []
  let confirm
  let ok = true
  const actions = createSelectionActions({
    readState: () => state, toast: () => {}, requestConfirm: (request) => { confirm = request },
    runOp: async (req) => { runs.push(req); return { ok } }
  })
  await actions.disableSelected()
  state.picks = ['p1', 'p2']
  await confirm.onConfirm()
  assert.deepEqual(runs.map((r) => r.targets.length), [MAX_OP_TARGETS, 1])
  assert.deepEqual(runs.flatMap((r) => r.targets), plugins.map((p) => p.name))
  runs.length = 0
  await actions.uninstallSelected()
  await confirm.onConfirm()
  assert.deepEqual(runs, [{ kind: 'uninstall', profile: 'desktop', targets: ['p1', 'p2'] }])
  runs.length = 0
  state.picks = plugins.map((p) => p.name)
  await actions.disableSelected()
  ok = false
  await confirm.onConfirm()
  assert.equal(runs.length, 1)
  state.activeProfile = 'web'
  await confirm.onConfirm()
  state.activeProfile = 'desktop'
  state.plugins = plugins.map((p) => ({ ...p, version: 'different' }))
  await confirm.onConfirm()
  assert.equal(runs.length, 1)
})
