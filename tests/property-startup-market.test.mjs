import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { inspect } from 'node:util'
import { captureStartupSnapshot, compareStartupSnapshots, getStartupBaseline, saveSuccessfulStartupBaseline, startupConfigurationChanged } from '../src/main/engine/startup-baseline.ts'
import { MAX_STARTUP_EVIDENCE_BYTES, rankStartupEvidence, STARTUP_EVIDENCE_SCHEMA } from '../src/shared/startup-evidence.ts'
import { MAX_STARTUP_ISOLATION_OBSERVATIONS, planStartupIsolation } from '../src/shared/startup-isolation.ts'
import { marketMatches, rankMarket } from '../src/renderer/src/lib/market-browse.ts'
import { createInstalledMarketLookup } from '../src/renderer/src/lib/marketSpec.ts'

const evidenceUrl = new URL('../src/main/engine/startup-evidence.ts', import.meta.url)
const evidenceHook = registerHooks({
  resolve(specifier, context, next) {
    return next(context.parentURL === evidenceUrl.href && specifier === '../../shared/startup-evidence'
      ? specifier + '.ts' : specifier, context)
  }
})
const { parseStartupEvidence } = await import(evidenceUrl.href).finally(() => evidenceHook.deregister())

function seeded(seed) {
  let state = seed >>> 0
  return (exclusive) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor(state / 0x100000000 * exclusive)
  }
}
const pick = (rng, values) => values[rng(values.length)]
function shuffle(rng, values) {
  const result = [...values]
  for (let i = result.length - 1; i > 0; i--) {
    const j = rng(i + 1)
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}
const TIMESTAMP = '2026-12-09T12:00:01.230Z'

test('seeded external startup reports are profile-bound and project only allowed evidence fields', () => {
  const rng = seeded(0xc41027a)
  for (let run = 0; run < 80; run++) {
    const profile = pick(rng, ['desktop', 'web'])
    const rows = Array.from({ length: 2 + rng(18) }, (_, i) => ({
      name: i % 2 ? `@fixture/plugin-${i}` : `plugin-${i}`,
      status: pick(rng, ['loaded', 'failed', 'unknown']),
      durationMs: pick(rng, [null, 0, 8.75, rng(5000)]),
      diagnostic: 'PRIVATE_FIXTURE_PATH'
    }))
    const op = { schema: STARTUP_EVIDENCE_SCHEMA,
      session: { id: `capture-${run}`, profile, observedAt: TIMESTAMP, complete: rng(2) === 1, extra: true },
      plugins: shuffle(rng, rows) }
    const good = parseStartupEvidence((run % 2 ? '\uFEFF' : '') + JSON.stringify(op), profile)
    assert.equal(good.status, 'available', `case ${run}`)
    assert.equal(good.session.complete, op.session.complete)
    assert.deepEqual(good.plugins.map((row) => [row.name, row.status, row.durationMs]), op.plugins.map((row) =>
      [row.name, row.status, row.status === 'loaded' ? row.durationMs : null]))
    assert.doesNotMatch(JSON.stringify(good), /PRIVATE_FIXTURE_PATH/)
    const measured = rows.filter(({ status, durationMs }) => status === 'loaded' && durationMs !== null)
    const measurements = rankStartupEvidence(good.plugins)
    assert.deepEqual(new Set(measurements.map(({ name }) => name)), new Set(measured.map(({ name }) => name)))
    assert.ok(measurements.every((row, i) => !i || measurements[i - 1].durationMs >= row.durationMs))
    assert.deepEqual(parseStartupEvidence(JSON.stringify(op), profile === 'web' ? 'desktop' : 'web'),
      { status: 'unavailable', reason: 'profile-mismatch' })
    const invalid = structuredClone(op)
    if (rng(2)) invalid.plugins[0].durationMs = pick(rng, [-1, '1', 86_400_001])
    else invalid.plugins.push(invalid.plugins[0])
    assert.deepEqual(parseStartupEvidence(JSON.stringify(invalid), profile), { status: 'unavailable', reason: 'invalid' })
  }

  // Fewer than the allowed number of UTF-16 code units, but one excess UTF-8 byte.
  const oversized = '你'.repeat(Math.floor(MAX_STARTUP_EVIDENCE_BYTES / 3) + 1)
  assert.ok(oversized.length < MAX_STARTUP_EVIDENCE_BYTES)
  assert.deepEqual(parseStartupEvidence(oversized), { status: 'unavailable', reason: 'too-large' })
})

test('seeded native CLI composition only projects observed plugin state, never timing or success', () => {
  const rng = seeded(0xd9a41f2)
  for (let run = 0; run < 60; run++) {
    const rows = Array.from({ length: 1 + rng(24) }, (_, i) => ({
      id: String(i), module: `dsh-plugin-${rng(8)}`,
      version: '1.2.3', state: pick(rng, ['active', 'failed', 'pending', 'loading', 'disposed']),
      source: 'file:///PRIVATE_FIXTURE_PATH', durationMs: 35, missing: []
    }))
    const error = new Error('PRIVATE_FIXTURE_PATH')
    Object.defineProperty(error, 'composition', { value: { plugins: rows, services: [], omittedPlugins: 0, omittedServices: 0 } })
    const document = inspect({ timestamp: TIMESTAMP, dshVersion: '0.2.2-rc.5', nodeVersion: 'v24.0.0',
      platform: 'win32', arch: 'x64', profile: 'desktop', error
    }, { depth: null, maxArrayLength: null, maxStringLength: null, showHidden: true, customInspect: false,
      getters: false, colors: false })
    let text = 'WARNING: Raw diagnostics may contain configuration or credential values from plugin errors.\n\n' + document + '\n'
    if (run % 2) text = text.replaceAll('\n', '\r\n')
    const observed = parseStartupEvidence(text, 'desktop')
    assert.equal(observed.status, 'available', `case ${run}`)
    assert.equal(observed.session.complete, false)
    assert.deepEqual(rankStartupEvidence(observed.plugins), [])
    assert.doesNotMatch(JSON.stringify(observed), /PRIVATE_FIXTURE_PATH/)
    const modules = [...new Set(rows.map(({ module }) => module))].sort()
    assert.deepEqual(observed.plugins.map(({ name }) => name).sort(), modules)
    for (const { name, status, durationMs } of observed.plugins) {
      const all = rows.filter(({ module }) => module === name)
      assert.equal(status, all.every((row) => row.state === 'active') ? 'loaded'
        : all.every((row) => row.state === 'failed') ? 'failed' : 'unknown')
      assert.equal(durationMs, null)
    }
  }
})

const snapshotRow = (name, index = 0, more = {}) => ({
  name, version: '1.0.0', installed: true, inBundles: true, disabled: false,
  disabledInPatch: false, builtin: false, removable: true, bundleIndex: index, ...more
})

test('seeded last-success saves are monotonic and bound to current local/global configuration', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-property-success-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const rng = seeded(0x986201)
  const home = join(root, 'dsh')
  const profile = join(home, 'profiles', 'desktop')
  const localConfig = join(profile, 'package.json')
  const homePatch = join(home, 'cordis.patch.yml')
  const profilePatch = join(profile, 'cordis.patch.yml')
  const data = join(root, 'console')
  mkdirSync(profile, { recursive: true })
  writeFileSync(localConfig, '{}')
  const moment = Date.now() - 120_000
  let expected = null
  for (let run = 0; run < 34; run++) {
    const first = ['a', 'b', 'c', 'd'].map((name, index) => snapshotRow(name, index,
      { installed: rng(4) > 0, version: pick(rng, [null, '1.0.0', '2.0.0']), inBundles: rng(3) > 0,
        disabled: rng(4) === 0, disabledInPatch: rng(4) === 0 }))
    const next = await captureStartupSnapshot(profile, home, async () => shuffle(rng, first))
    const mode = run % 5
    const observedAt = moment + (mode === 1 ? -run : run)
    const report = { kind: 'manual', observedAt, snapshotFingerprint: next.fingerprint }
    let expectedConfig = readFileSync(localConfig, 'utf8')
    if (mode >= 2) {
      const configFile = [localConfig, profilePatch, homePatch][mode - 2]
      const value = JSON.stringify({ changed: run })
      if (configFile === localConfig) expectedConfig = value
      writeFileSync(configFile, value)
      assert.throws(() => saveSuccessfulStartupBaseline(data, profile, home, next, report), /配置目录或内容/)
      const current = await captureStartupSnapshot(profile, home, async () => first)
      assert.equal(startupConfigurationChanged(next, current), true)
      assert.deepEqual(compareStartupSnapshots(next, current), [])
    } else if (expected && expected.evidence.observedAt > observedAt) {
      assert.throws(() => saveSuccessfulStartupBaseline(data, profile, home, next, report), /较早记录/)
    } else {
      expected = saveSuccessfulStartupBaseline(data, profile, home, next, report)
      const pluginNames = first.filter((item) => item.installed).map(({ name }) => name).sort()
      assert.deepEqual(expected.plugins.map(({ name }) => name), pluginNames)
      assert.equal(expected.evidence.observedAt, observedAt)
    }
    assert.deepEqual(getStartupBaseline(data, profile), expected)
    assert.equal(readFileSync(localConfig, 'utf8'), expectedConfig)
  }
})

test('seeded isolation trials preserve protected order and never narrow without observed reproduction', () => {
  const rng = seeded(0xec0a855)
  for (let run = 0; run < 70; run++) {
    const quantity = 3 + rng(5)
    const all = Array.from({ length: quantity }, (_, i) => snapshotRow(`p-${i}`, 2 * (i + 1)))
    const rows = shuffle(rng, [snapshotRow('@dsh/core', 3, { builtin: true }),
      snapshotRow('inactive', 0, { disabledInPatch: true }), ...all])
    const interaction = shuffle(rng, all).slice(0, 1 + rng(3)).map(({ name }) => name)
    const triggers = (enabled) => interaction.every((name) => enabled.includes(name))
    const reports = []
    const positives = new Set()
    const available = new Set(['@dsh/core', ...all.map(({ name }) => name)])
    const ambiguous = Boolean(run % 2)
    for (;;) {
      const next = planStartupIsolation(rows, reports)
      assert.equal(next.observationCount, reports.length)
      assert.ok(next.activeNames.includes('@dsh/core') && !next.excludedNames.includes('@dsh/core'))
      assert.ok(!next.activeNames.includes('inactive') && !next.excludedNames.includes('inactive'))
      assert.deepEqual(new Set([...next.activeNames, ...next.excludedNames]), available)
      assert.equal(next.activeNames.length + next.excludedNames.length, quantity + 1)
      const ranks = next.activeNames.map((name) => rows.find((x) => x.name === name).bundleIndex)
      assert.deepEqual(ranks, [...ranks].sort((a,b) => a - b))
      if (next.phase === 'isolate') assert.ok(positives.has(next.candidateNames.join('|')), 'narrowing needs an observed witness')
      if (next.status !== 'probe') {
        assert.equal(next.status, 'complete')
        assert.ok(positives.has(next.candidateNames.join('|')))
        assert.ok(interaction.every((name) => next.candidateNames.includes(name)))
        if (!ambiguous && (next.evidence === 'single' || next.evidence === 'group')) {
          assert.deepEqual(new Set(next.candidateNames), new Set(interaction))
        }
        if (ambiguous) assert.equal(next.unclearTrialCount, 1)
        break
      }
      assert.ok(reports.length < MAX_STARTUP_ISOLATION_OBSERVATIONS)
      const answer = ambiguous && reports.length === 2 ? 'unclear'
        : triggers(next.activeNames) ? 'reproduced' : 'not-reproduced'
      if (answer === 'reproduced') positives.add(next.candidateNames.filter((name) => next.activeNames.includes(name)).join('|'))
      reports.push(answer)
    }
  }
})

test('seeded market installation matching stays scoped across npm aliases, repos and profiles', () => {
  const rng = seeded(0x7fbc987)
  for (let run = 0; run < 70; run++) {
    const profile = pick(rng, ['desktop', 'web'])
    const other = profile === 'web' ? 'desktop' : 'web'
    const alternateGit = pick(rng, ['git+https://github.com/Org/', 'git@github.com:ORG/', 'github:org/'])
    const namespace = `unit-${run}`
    const template = { npm: null, url: '', install: '', installed: true }
    const row = (name, extra) => ({ name, installed: true, profile, sourceKind: 'npm', spec: '1.0.0',
      version: '1.0.0', ...extra })
    const direct = row(`@org/${namespace}`, {})
    const alias = row(`alias-${namespace}`, { spec: `npm:@org/${namespace}@2.0.0`, version: '2.0.0',
      installedPackageName: `@org/${namespace}` })
    const git = row(`git-${namespace}`, { sourceKind: 'git', spec: `${alternateGit}${namespace}.git#plugins/plugin-a` })
    const decoy = row('native', { profile: other })
    const unavailable = row('missing-local', { installed: false })
    const lookup = createInstalledMarketLookup(shuffle(rng, [alias, git, direct, decoy, unavailable]), profile)
    assert.equal(lookup({ ...template, npm: `@ORG/${namespace.toUpperCase()}` }), direct)
    assert.equal(lookup({ ...template, name: `alias-${namespace}` }), alias)
    const catalogPath = { ...template, name: 'display-name', url: `https://github.com/org/${namespace}/tree/main/plugins/plugin-a` }
    assert.equal(lookup(catalogPath), git)
    assert.equal(lookup({ ...catalogPath, url: catalogPath.url.replace('/plugin-a', '/plugin-b') }), undefined)
    assert.equal(lookup({ ...catalogPath, url: `https://github.com/org/${namespace}` }), undefined)
    assert.equal(lookup({ ...template, name: 'native' }), undefined)
    assert.equal(lookup({ ...template, name: 'missing-local' }), undefined)
  }
})

test('seeded market rankings are stable permutations and filters retain relative order', () => {
  const rng = seeded(0x15bb365)
  const numberedDates = ['2026-01-03','2026-04-01','2026-06-12','2026-12-11']
  for (let run = 0; run < 75; run++) {
    const entries = Array.from({ length: 3 + rng(40) }, (_, i) => ({
      name: `package-${i}`, npm: pick(rng, [null, 'named-target']), owner: pick(rng, ['alpha', 'Beta']),
      description: { zh: pick(rng, ['安装工具', '说明']), en: 'Package text' },
      stars: pick(rng, [null, 0, 1, 2]), downloads: pick(rng, [null, 0, 1, 2]),
      added: pick(rng, numberedDates)
    }))
    const snapshot = entries.slice()
    const query = pick(rng, ['', 'beta', '安装', 'named-target', 'no-match'])
    for (const order of ['stars', 'downloads', 'added']) {
      const levels = order === 'added' ? numberedDates.slice().reverse() : [2, 1, 0, null]
      // Model a stable sort by collecting complete score buckets in known priority order.
      const expected = levels.flatMap((level) => entries.filter((entry) => entry[order] === level))
      const actual = rankMarket(entries, order, false)
      assert.deepEqual(actual, expected)
      assert.equal(rankMarket(entries, order, false), actual)
      assert.deepEqual(actual.filter((entry) => marketMatches(entry, query)), expected.filter((entry) =>
        [entry.name, entry.npm, entry.owner, entry.description.zh, entry.description.en]
          .some((field) => typeof field === 'string' && field.toLowerCase().includes(query))))
      assert.deepEqual(entries, snapshot)
    }
  }
})
