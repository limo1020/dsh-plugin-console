import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { inspect } from 'node:util'
import { MAX_STARTUP_EVIDENCE_BYTES, rankStartupEvidence, STARTUP_EVIDENCE_SCHEMA } from '../src/shared/startup-evidence.ts'

const moduleUrl = new URL('../src/main/engine/startup-evidence.ts', import.meta.url)
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === moduleUrl.href && specifier === '../../shared/startup-evidence') {
      return next(specifier + '.ts', context)
    }
    return next(specifier, context)
  }
})
const { parseStartupEvidence } = await import(moduleUrl.href)
hook.deregister()

const iso = '2026-12-09T12:00:01.230Z'
const filename = 'startup-2026-12-09T12-00-01.230Z-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.log'
const report = (plugins, profile = 'desktop') => JSON.stringify({
  schema: STARTUP_EVIDENCE_SCHEMA,
  session: { id: 'capture-1', profile, observedAt: iso, complete: false },
  plugins
})
function official(rows, legacy) {
  const error = new Error('credential_value_never_projected')
  if (rows) Object.defineProperty(error, 'composition', { value: {
    plugins: rows.map(([module, state], index) => ({ id: String(index), module,
      version: '1.0.0', state, source: 'file:///private/profile', missing: [] })),
    services: [], omittedPlugins: 0, omittedServices: 0
  } })
  if (legacy) Object.defineProperty(error, 'entries', { value: [
    { id: 'server', module: 'dsh-server', required: true, fiberState: 3,
      outcome: { kind: 'failed', error: new TypeError('secret_error') } },
    { id: 'waiting', module: '@test/dsh-waiting', required: false, fiberState: 0,
      outcome: { kind: 'pending', missing: ['webServer'] } }
  ] })
  return 'WARNING: Raw diagnostics may contain configuration or credential values from plugin errors. Review before sharing.\n\n' +
    inspect({ timestamp: iso, dshVersion: '0.2.2-rc.5', nodeVersion: 'v24.0.0', platform: 'win32',
      arch: 'x64', profile: 'desktop', error
    }, { depth: null, maxArrayLength: null, maxStringLength: null, showHidden: true,
      customInspect: false, getters: false, colors: false }) + '\n'
}

test('native DSH format projects only observed states with zero claimed time measurements', () => {
  const text = official([
    ['dsh-good', 'active'], ['@test/dsh-failed', 'failed'], ['dsh-pending', 'pending'],
    ['dsh-mixed', 'failed'], ['dsh-mixed', 'active'], ['file:///private/private.mjs', 'failed']
  ]).replaceAll('\n', '\r\n')
  const evidence = parseStartupEvidence(text, 'desktop', filename)
  assert.equal(evidence.status, 'available')
  assert.equal(evidence.source, 'dsh-startup-log')
  assert.deepEqual(evidence.session, { id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', profile: 'desktop',
    observedAt: Date.parse(iso), complete: false })
  assert.deepEqual(evidence.plugins.map(({ name, status }) => [name, status]), [
    ['dsh-good', 'loaded'], ['@test/dsh-failed', 'failed'], ['dsh-pending', 'unknown'], ['dsh-mixed', 'unknown']
  ])
  assert.deepEqual(rankStartupEvidence(evidence.plugins), [])
  assert.doesNotMatch(JSON.stringify(evidence), /credential_value|private/)
  assert.deepEqual(parseStartupEvidence(text, 'web', filename), { status: 'unavailable', reason: 'profile-mismatch' })
  assert.deepEqual(parseStartupEvidence(text, 'desktop', filename.replace('12-00-01', '11-00-01')),
    { status: 'unavailable', reason: 'invalid' })
})

test('older official failure report without verified rows is not mistaken for success', () => {
  const evidence = parseStartupEvidence(official(), 'desktop')
  assert.equal(evidence.status, 'available')
  assert.equal(evidence.session.complete, false)
  assert.deepEqual(evidence.plugins, [])
})

test('older native inactive-entry diagnostics support failure and pending only', () => {
  const evidence = parseStartupEvidence(official(null, true), 'desktop')
  assert.equal(evidence.status, 'available')
  assert.deepEqual(evidence.plugins, [
    { name: 'dsh-server', status: 'failed', durationMs: null },
    { name: '@test/dsh-waiting', status: 'unknown', durationMs: null }
  ])
  assert.doesNotMatch(JSON.stringify(evidence), /secret_error|webServer/)
})

test('explicit external report ranks measured successful activations only', () => {
  const evidence = parseStartupEvidence(report([
    { name: 'dsh-slow', status: 'loaded', durationMs: 47.5 },
    { name: 'dsh-unknown', status: 'loaded' },
    { name: 'dsh-failed', status: 'failed', durationMs: 99 },
    { name: 'dsh-fast', status: 'loaded', durationMs: 0 }
  ]), 'desktop')
  assert.equal(evidence.status, 'available')
  assert.equal(evidence.source, 'external-report')
  assert.deepEqual(rankStartupEvidence(evidence.plugins).map(p => p.name), ['dsh-slow', 'dsh-fast'])
  assert.equal(evidence.plugins[2].durationMs, null)
})

test('malformed, duplicated, wrong-profile, or oversized exports fail closed', () => {
  const row = { name: 'dsh-demo', status: 'loaded', durationMs: 100 }
  for (const text of [report([row, row]), report([{ ...row, durationMs: -1 }]),
    report([{ ...row, name: '../../user' }]), '{}', official([['dsh-demo', 'failed']]).slice(0, -2)]) {
    assert.deepEqual(parseStartupEvidence(text, 'desktop'), { status: 'unavailable', reason: 'invalid' })
  }
  assert.deepEqual(parseStartupEvidence(report([row], 'web'), 'desktop'),
    { status: 'unavailable', reason: 'profile-mismatch' })
  assert.deepEqual(parseStartupEvidence('x'.repeat(MAX_STARTUP_EVIDENCE_BYTES + 1)),
    { status: 'unavailable', reason: 'too-large' })
})
