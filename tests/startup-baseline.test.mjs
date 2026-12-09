import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  captureStartupSnapshot, compareStartupSnapshots, getStartupBaseline, saveSuccessfulStartupBaseline, startupConfigurationChanged
} from '../src/main/engine/startup-baseline.ts'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-baseline-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'root-a')
  const profile = join(home, 'profiles', 'desktop')
  const otherProfile = join(root, 'root-b', 'profiles', 'desktop')
  for (const dir of [profile, otherProfile]) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), '{}')
  }
  return { root, home, profile, otherProfile, data: join(root, 'app-user-data') }
}

function plugin(name, patch = {}) {
  return { name, version: '1.0.0', installed: true, inBundles: true, disabled: false, disabledInPatch: false, ...patch }
}
const manual = (snapshot, observedAt = Date.now()) => ({ kind: 'manual', observedAt, snapshotFingerprint: snapshot.fingerprint })

test('manual baseline is atomic, tied to the real profile, and does not change DSH files', async t => {
  const { root, home, profile, otherProfile, data } = fixture(t)
  const alias = join(root, 'alias')
  symlinkSync(profile, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const captured = await captureStartupSnapshot(alias, home, async real => {
    assert.equal(real, profile)
    return [plugin('demo')]
  })
  const saved = saveSuccessfulStartupBaseline(data, profile, home, captured, manual(captured))
  assert.equal(saved.evidence.kind, 'manual')
  assert.deepEqual(getStartupBaseline(data, alias), saved)
  assert.equal(getStartupBaseline(data, otherProfile), null)
  assert.equal(readFileSync(join(profile, 'package.json'), 'utf8'), '{}')
  assert.equal(existsSync(join(profile, '.dsh-console')), false)
  assert.match(readdirSync(join(data, 'startup-baselines'))[0], /^[a-f0-9]{64}\.json$/)
  assert.equal(readdirSync(join(data, 'startup-baselines')).length, 1)
})

test('incomplete evidence, stale displayed snapshot and profile mismatch cannot create a baseline', async t => {
  const { home, profile, otherProfile, data } = fixture(t)
  const snapshot = await captureStartupSnapshot(profile, home, async () => [plugin('demo')])
  assert.throws(() => saveSuccessfulStartupBaseline(data, profile, home, snapshot, undefined), /缺少.*证据/)
  assert.throws(() => saveSuccessfulStartupBaseline(data, profile, home, snapshot,
    { ...manual(snapshot), snapshotFingerprint: 'previous' }), /并|不匹配/)
  assert.throws(() => saveSuccessfulStartupBaseline(data, otherProfile, home, snapshot, manual(snapshot)), /目录或内容/)
  writeFileSync(join(profile, 'cordis.patch.yml'), '# differs after preview')
  assert.throws(() => saveSuccessfulStartupBaseline(data, profile, home, snapshot, manual(snapshot)), /目录或内容/)
  assert.equal(existsSync(data), false)
})

test('captures fail closed if the configuration changes around strict inventory read', async t => {
  const { home, profile } = fixture(t)
  await assert.rejects(captureStartupSnapshot(profile, home, async () => {
    writeFileSync(join(profile, 'package.json'), '{"changed":true}')
    return [plugin('demo')]
  }), /读取启动快照期间/)
  await assert.rejects(captureStartupSnapshot(profile, home, async () => [plugin('a'), plugin('a')]), /重复/)
})

test('comparison returns only added, removed, version and effective loading changes', async t => {
  const { home, profile, data } = fixture(t)
  const original = await captureStartupSnapshot(profile, home, async () => [
    plugin('stable'), plugin('version'), plugin('enabled'), plugin('removed'), plugin('declared-only', { installed: false })
  ])
  const baseline = saveSuccessfulStartupBaseline(data, profile, home, original, manual(original))
  const current = await captureStartupSnapshot(profile, home, async () => [
    plugin('added'), plugin('stable'), plugin('version', { version: '2.0.0' }), plugin('enabled', { disabledInPatch: true })
  ])
  const changes = compareStartupSnapshots(baseline, current)
  assert.deepEqual(changes.map(x => [x.name, x.kind, x.versionChanged, x.enabledChanged]), [
    ['added', 'added', false, false], ['enabled', 'changed', false, true],
    ['removed', 'removed', false, false], ['version', 'changed', true, false]
  ])
  assert.equal(changes.find(x => x.name === 'enabled').after.enabled, false)
  assert.deepEqual(getStartupBaseline(data, profile), baseline)
})

test('an old claim cannot replace a newer baseline', async t => {
  const { home, profile, data } = fixture(t)
  const snapshot = await captureStartupSnapshot(profile, home, async () => [plugin('demo')])
  const time = Date.now()
  saveSuccessfulStartupBaseline(data, profile, home, snapshot, manual(snapshot, time))
  assert.throws(() => saveSuccessfulStartupBaseline(data, profile, home, snapshot, manual(snapshot, time - 1)), /已有更新/)
  assert.equal(getStartupBaseline(data, profile)?.evidence.observedAt, time)
})

test('global patch is tied to the explicit home even when the canonical profile lives elsewhere', async t => {
  const { profile, home, otherProfile, data } = fixture(t)
  const rows = async () => [plugin('demo')]
  const initial = await captureStartupSnapshot(otherProfile, home, rows)
  const baseline = saveSuccessfulStartupBaseline(data, otherProfile, home, initial, manual(initial))
  assert.equal(startupConfigurationChanged(baseline, initial), false)
  const globalPatch = join(home, 'cordis.patch.yml')
  writeFileSync(globalPatch, '# only global file changed')
  assert.throws(() => saveSuccessfulStartupBaseline(data, otherProfile, home, initial, manual(initial)), /目录或内容/)
  const current = await captureStartupSnapshot(otherProfile, home, rows)
  assert.deepEqual(compareStartupSnapshots(baseline, current), [])
  assert.equal(startupConfigurationChanged(baseline, current), true)
  await assert.rejects(captureStartupSnapshot(profile, home, async () => {
    writeFileSync(globalPatch, '# changed during inventory')
    return rows()
  }), /读取启动快照期间/)
})

test('legacy baseline remains readable but its configuration coverage is unverifiable', async t => {
  const { home, profile, data } = fixture(t)
  const current = await captureStartupSnapshot(profile, home, async () => [plugin('demo')])
  saveSuccessfulStartupBaseline(data, profile, home, current, manual(current))
  const path = join(data, 'startup-baselines', current.profileKey + '.json')
  const digest = value => createHash('sha256').update(value).digest('hex')
  const configurationFingerprint = digest(JSON.stringify([
    ['package.json', digest('{}')], ['cordis.patch.yml', null], ['.dsh-console/state.json', null]
  ]))
  const fingerprint = digest(JSON.stringify([current.profileKey, configurationFingerprint, current.plugins]))
  const legacy = { schema: 1, profileKey: current.profileKey, configurationFingerprint, fingerprint, plugins: current.plugins,
    evidence: { kind: 'manual', observedAt: Date.now() - 1, snapshotFingerprint: fingerprint } }
  writeFileSync(path, JSON.stringify(legacy))
  const baseline = getStartupBaseline(data, profile)
  assert.equal(baseline.configurationScope, 1)
  assert.equal(startupConfigurationChanged(baseline, current), null)
  assert.deepEqual(compareStartupSnapshots(baseline, current), [])
  assert.equal(readFileSync(path, 'utf8'), JSON.stringify(legacy))
  assert.equal(saveSuccessfulStartupBaseline(data, profile, home, current, manual(current)).configurationScope, 2)
})
