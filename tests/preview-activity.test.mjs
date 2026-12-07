import assert from 'node:assert/strict'
import test from 'node:test'
import { isStoredActivityEntry } from '../src/main/activity-entry.ts'
import { npmPreviewVersion } from '../src/main/engine/operation-result.ts'
import { matchesInstallPreview } from '../src/renderer/src/lib/install-preview.ts'

test('debounced install confirmation only accepts a matching successful preview', () => {
  const preview = { profile: 'desktop', parsed: { raw: 'alpha@1.1.0', ok: true }, error: null }
  assert.equal(matchesInstallPreview(preview, 'desktop', ' alpha@1.1.0 '), true)
  assert.equal(matchesInstallPreview(preview, 'desktop', 'beta'), false)
  assert.equal(matchesInstallPreview(preview, 'web', 'alpha@1.1.0'), false)
  assert.equal(matchesInstallPreview({ ...preview, error: 'invalid profile' }, 'desktop', 'alpha@1.1.0'), false)
  assert.equal(matchesInstallPreview(null, 'desktop', 'alpha@1.1.0'), false)
})

test('npm preview preserves explicit versions and tags without substituting latest for ranges', () => {
  const tags = { latest: '2.0.0', beta: '3.0.0-beta.1' }
  assert.equal(npmPreviewVersion('1.1.0', '2.0.0', tags), '1.1.0')
  assert.equal(npmPreviewVersion('beta', '2.0.0', tags), '3.0.0-beta.1')
  assert.equal(npmPreviewVersion('latest', '2.0.0', tags), '2.0.0')
  assert.equal(npmPreviewVersion('^1.1.0', '2.0.0', tags), null)
  assert.equal(npmPreviewVersion('constructor', '2.0.0', tags), null)
})

test('malformed stored logs cannot crash the date display or log filters', () => {
  const row = { id: 'test', at: 42, source: 'operations', level: 'info', message: 'Hello' }
  assert.equal(isStoredActivityEntry(row), true)
  for (const invalid of [{ at: undefined }, { at: 1e20 }, { at: '42' }, { source: 'unknown' },
    { level: 'other' }, { detail: [] }, { runId: 7 }]) {
    assert.equal(isStoredActivityEntry({ ...row, ...invalid }), false)
  }
})
