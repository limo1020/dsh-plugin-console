import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { directorySize } from '../src/main/engine/directory-size.ts'
import { exactVersion, isBuildWarning, targetSatisfied, verifiedNpmBatchWrite } from '../src/main/engine/operation-result.ts'
import { getStatePath, readConsoleState, writeConsoleState } from '../src/main/engine/state.ts'
import { ensurePnpmBaseline } from '../src/main/engine/profileYaml.ts'
import { withOfficialLock } from '../src/main/engine/dshpm.ts'
import { fontStack } from '../src/renderer/src/lib/fonts.ts'
import { compareVersions, pickLatestTag } from '../src/main/engine/version-order.ts'
import { marketSpecOf } from '../src/renderer/src/lib/marketSpec.ts'
import { formatRelativeTime } from '../src/renderer/src/lib/format.ts'
import { previewUpdateRows, retryableUpdateNames, updateResultRows } from '../src/renderer/src/lib/update-feedback.ts'
import { uninstallOrder } from '../src/main/engine/uninstall-order.ts'

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('old version left on disk is not a successful update', () => {
  assert.equal(exactVersion('v1.3.0-rc.1'), '1.3.0-rc.1')
  assert.equal(exactVersion('^1.3.0'), null)
  const old = { present: true, before: '1.0.0', after: '1.0.0', wanted: '1.1.0' }
  assert.equal(targetSatisfied({ ...old, commandSucceeded: false, buildWarning: false }), false)
  assert.equal(targetSatisfied({ ...old, commandSucceeded: true, buildWarning: false }), false)
  assert.equal(targetSatisfied({ ...old, after: '1.1.0', commandSucceeded: true, buildWarning: false }), true)
})

test('batch results are verified per package and a build warning is distinct', () => {
  const run = { code: 1, log: 'ERR_PNPM_IGNORED_BUILDS', timedOut: false, incompatible: [] }
  assert.equal(isBuildWarning(run), true)
  assert.equal(isBuildWarning({ ...run, timedOut: true }), false)
  assert.equal(isBuildWarning({ ...run, log: 'network failure' }), false)
  const result = ['1.1.0', '1.0.0', null].map(after => targetSatisfied({
    present: Boolean(after), before: '1.0.0', after, wanted: '1.1.0',
    commandSucceeded: false, buildWarning: isBuildWarning(run)
  }))
  assert.deepEqual(result, [true, false, false])
})

test('failed state writes surface instead of pretending to save', t => {
  const dir = scratch(t)
  writeConsoleState(dir, { disabled: { demo: 0 }, updatedAt: 1 })
  assert.deepEqual(readConsoleState(dir), { disabled: { demo: 0 }, updatedAt: 1 })
  assert.ok(readFileSync(getStatePath(dir), 'utf8').includes('demo'))
  rmSync(join(dir, '.dsh-console'), { recursive: true })
  writeFileSync(join(dir, '.dsh-console'), 'not a directory')
  assert.throws(() => writeConsoleState(dir, { disabled: { demo: 0 }, updatedAt: 2 }))
})

test('DSH baseline appends missing settings without replacing existing values or policy', t => {
  const dir = scratch(t)
  const file = join(dir, 'pnpm-workspace.yaml')
  writeFileSync(file, 'nodeLinker: isolated\r\nstrictDepBuilds: true\r\n# keep\r\n')
  assert.deepEqual(ensurePnpmBaseline(dir), ['autoInstallPeers: false'])
  assert.equal(readFileSync(file, 'utf8'), 'nodeLinker: isolated\r\nstrictDepBuilds: true\r\n# keep\r\nautoInstallPeers: false\r\n')
  assert.deepEqual(ensurePnpmBaseline(dir), [])
  writeFileSync(file, '[broken')
  assert.throws(() => ensurePnpmBaseline(dir))
  assert.equal(readFileSync(file, 'utf8'), '[broken')
})

test('property: baseline is idempotent and never changes explicit pnpm choices or build policy', t => {
  const dir = scratch(t)
  const file = join(dir, 'pnpm-workspace.yaml')
  for (let mask = 0; mask < 32; mask++) for (const format of ['block', 'flow', 'explicit']) {
    const before = { packages: ['.'] }
    if (mask & 1) before.nodeLinker = 'isolated'
    if (mask & 2) before.autoInstallPeers = true
    if (mask & 4) before.strictDepBuilds = true
    if (mask & 8) before.allowBuilds = { demo: false }
    if (mask & 16) before.minimumReleaseAge = 1440
    const block = stringifyYaml(before)
    const source = format === 'flow' ? JSON.stringify(before) : format === 'explicit' ? block + '...\n' : block
    writeFileSync(file, source)
    ensurePnpmBaseline(dir)
    const once = readFileSync(file, 'utf8')
    assert.deepEqual(parseYaml(once), { nodeLinker: 'hoisted', autoInstallPeers: false, ...before })
    assert.deepEqual(ensurePnpmBaseline(dir), [])
    assert.equal(readFileSync(file, 'utf8'), once)
  }
})

test('property: optional and required locks cannot replay a successful or failed callback', async t => {
  const dir = scratch(t)
  const scope = join(dir, 'resources', 'app', 'dsh', 'node_modules', '@deepseek-ai')
  const fixtures = {
    'dsh/package.json': '{}',
    'dsh-plugin-manager/lib/types/operations.js': '',
    'dsh-atomic-write/lib/index.js':
      'exports.withFileLock = (file, work) => file.endsWith("busy") ? Promise.reject(new Error("lock busy")) : work();'
  }
  for (const [file, content] of Object.entries(fixtures)) {
    const target = join(scope, file)
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, content)
  }
  for (const mode of ['missing', 'busy', 'available']) for (const required of [true, false]) {
    for (const error of [true, false]) {
      let calls = 0
      const operation = async () => {
        calls++
        if (error) throw Error('write failed')
        return 42
      }
      const pending = withOfficialLock(mode === 'missing' ? null : dir, join(dir, mode), operation, { required })
      const blocked = mode === 'busy' || (required && mode === 'missing')
      if (blocked) await assert.rejects(pending, mode === 'busy' ? /lock busy/ : /官方文件锁/)
      else if (error) await assert.rejects(pending, /write failed/)
      else assert.equal(await pending, 42)
      assert.equal(calls, blocked ? 0 : 1)
    }
  }
})

test('size is measured only inside the requested directory', async t => {
  const dir = scratch(t)
  const child = join(dir, 'plugin')
  mkdirSync(child)
  writeFileSync(join(child, 'file'), 'abc')
  writeFileSync(join(dir, 'unrelated'), 'outside')
  assert.equal(await directorySize(child), 3)
  assert.equal(await directorySize(join(dir, 'missing')), null)
})

test('preview retains CJK names, apostrophes and quoted commas', () => {
  assert.equal(fontStack("微软雅黑, King's Serif", 'serif'), '"微软雅黑", "King\'s Serif", serif')
  assert.equal(fontStack('"Family, Display", monospace', 'serif'), '"Family, Display", monospace, serif')
  assert.equal(fontStack('', 'var(--font-ui-default)'), 'var(--font-ui-default)')
})


test('Git tag ordering matches version checks and ignores build metadata', () => {
  assert.equal(compareVersions('1.2.3+ci.3','1.2.3'), 0)
  assert.deepEqual(pickLatestTag(['v1.2.0-beta.2', 'v1.2.0-beta.10', 'restore-issue-25']),
    { tag: 'v1.2.0-beta.10', version: '1.2.0-beta.10' })
  assert.deepEqual(pickLatestTag(['v2.0.0-rc.2', 'release-v1.5.0+build.4']),
    { tag: 'release-v1.5.0+build.4', version: '1.5.0+build.4' })
  assert.equal(pickLatestTag(['snapshot.12.11', '25', 'release-25']), null)
})

test('market reads repositories from the GitHub host, not arbitrary URL text', () => {
  const entry = { name: 'example', install: null, npm: null }
  assert.equal(marketSpecOf({ ...entry, url: 'https://github.com/team/demo/tree/main/plugins/console' }),
    'github:team/demo#plugins/console')
  assert.equal(marketSpecOf({ ...entry, url: 'https://example.org/docs/github.com/team/demo' }), 'example')
})

test('relative times under a minute never display zero minutes', () => {
  assert.equal(formatRelativeTime(Date.now() - 50_000), '刚刚')
})


test('batch removal schedules dependent plugins first, without dropping unselected or cyclic checks', () => {
  const graph = new Map([['base', ['top', 'unselected']], ['top', ['view']]])
  assert.deepEqual(uninstallOrder(['base','view','top'], graph), ['view','top','base'])
  assert.deepEqual(uninstallOrder(['base','base'], graph), ['base'])
  assert.equal(uninstallOrder(['a','b'], new Map([['a',['b']],['b',['a']]])).length, 2)
})

test('a nonzero batch can verify only the newly written exact npm target', () => {
  const landed = { present: true, before: '1.0.0', after: '1.1.0', wanted: '1.1.0', spec: '^1.1.0' }
  assert.equal(verifiedNpmBatchWrite(landed), true)
  assert.equal(verifiedNpmBatchWrite({ ...landed, after: '1.0.0' }), false)
  assert.equal(verifiedNpmBatchWrite({ ...landed, before: '1.1.0' }), false)
  assert.equal(verifiedNpmBatchWrite({ ...landed, spec: '^1.0.0' }), false)
  assert.equal(verifiedNpmBatchWrite({ ...landed, spec: 'npm:other@1.1.0' }), false)
  assert.equal(verifiedNpmBatchWrite({ ...landed, present: false }), false)
})

test('update preview discloses source switches and unknown target versions', () => {
  assert.deepEqual(previewUpdateRows([
    { name: 'sample', version: '1.0.0', latestVersion: '1.1.0', remoteSpec: 'github:owner/sample#v1.1.0' },
    { name: 'other', version: null, latestVersion: null, remoteSpec: null }
  ]), [
    { name: 'sample', before: '1.0.0', target: '1.1.0', detail: '来源将改为 github:owner/sample#v1.1.0' },
    { name: 'other', before: null, target: null, detail: undefined }
  ])
})

test('result preserves plan order and retries only unchanged failures with known targets', () => {
  const batch = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(name => ({
    name, version: '1.0.0', latestVersion: '1.1.0', remoteSpec: null
  }))
  const base = { before: '1.0.0', target: '1.1.0', actual: '1.0.0' }
  const rows = updateResultRows(batch, { message: '结果不完整', updateOutcomes: [
    { ...base, name: 'g', status: 'failed', actual: '1.0.1' },
    { ...base, name: 'f', status: 'failed', target: null },
    { ...base, name: 'e', status: 'skipped' },
    { ...base, name: 'c', status: 'cancelled', actual: '1.1.0' },
    { ...base, name: 'b', status: 'failed' },
    { ...base, name: 'a', status: 'updated', actual: '1.1.0' }
  ] })
  assert.deepEqual(rows.map(row => row.status), ['updated', 'failed', 'cancelled', 'unverified', 'skipped', 'failed', 'failed'])
  assert.equal(rows[2].actual, '1.1.0')
  assert.equal(rows[3].actual, null)
  assert.deepEqual([...retryableUpdateNames(rows)], ['b'])
})

test('operations requiring the official lock never fall back to an unlocked callback', async () => {
  let writes = 0
  await assert.rejects(withOfficialLock(null, 'package.json', async () => { writes++ }, { required: true }), /需要 DSH 官方文件锁/)
  assert.equal(writes, 0)
})
