import assert from 'node:assert/strict'
import test from 'node:test'
import { parseUpdateReminders, reminderRows, updateReminderCandidates } from '../src/renderer/src/lib/update-reminders.ts'
import { getStartupTimings, markStartup } from '../src/renderer/src/lib/startup-timings.ts'
import { workbenchShortcut } from '../src/renderer/src/lib/workbench-shortcuts.ts'

const candidate = (name, extra = {}) => ({
  name, id: `web::${name}`, installed: true, builtin: false, latestVersion: '2.0.0',
  updateAvailable: true, updateError: null, updateCheckResult: 'ok', ...extra
})

test('reminders are off unless enabled, with corrupt and oversized preferences ignored', () => {
  assert.deepEqual(parseUpdateReminders('false'), { enabled: false, ignored: [] })
  assert.deepEqual(parseUpdateReminders('{'), { enabled: false, ignored: [] })
  assert.deepEqual(parseUpdateReminders(' '.repeat(180_001)), { enabled: false, ignored: [] })
  assert.deepEqual(parseUpdateReminders(JSON.stringify({ enabled: true, ignored: ['release', 1, 'release'] })),
    { enabled: true, ignored: ['release'] })
  assert.deepEqual(reminderRows([candidate('a')], parseUpdateReminders(null), new Set()), [])
})

test('reminders cannot include locked, unavailable, builtin, missing, or unchecked packages', () => {
  assert.deepEqual(updateReminderCandidates([
    candidate('valid'), candidate('held', { updateHeld: true }), candidate('none', { latestVersion: null }),
    candidate('builtin', { builtin: true }), candidate('missing', { installed: false }),
    candidate('error', { updateCheckResult: 'error' }), candidate('skipped', { updateCheckResult: 'skipped' })
  ]).map(({ plugin }) => plugin.name), ['valid'])
})

test('an ignored target skips only that version of that profile; seen keys suppress repeat notices', () => {
  const rows = [candidate('a'), candidate('a', { id: 'desktop::a' }), candidate('a', { latestVersion: '2.0.1' })]
  const keys = updateReminderCandidates(rows).map(({ key }) => key)
  assert.deepEqual(reminderRows(rows, { enabled: true, ignored: [keys[0]] }, new Set([keys[1]])).map(({ key }) => key),
    [keys[2]])
})

test('shortcuts never handle plain, composed, repeated, intercepted, or Alt events', () => {
  const event = (key, fields = {}) => ({
    key, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, defaultPrevented: false,
    isComposing: false, repeat: false, ...fields
  })
  assert.equal(workbenchShortcut(event('K')), 'search')
  assert.equal(workbenchShortcut(event('P', { shiftKey: true })), 'profile')
  assert.equal(workbenchShortcut(event('L', { ctrlKey: false, metaKey: true, shiftKey: true })), 'logs')
  assert.equal(workbenchShortcut(event('R', { shiftKey: true })), 'refresh')
  for (const extra of [{ altKey: true }, { isComposing: true }, { repeat: true }, { defaultPrevented: true }, { ctrlKey: false }]) {
    assert.equal(workbenchShortcut(event('k', extra)), null)
  }
})

test('startup milestones are single-write and remote settling is its own duration', () => {
  assert.deepEqual(getStartupTimings(), { shell: null, plugins: null, remote: null })
  markStartup('shell')
  markStartup('shell')
  assert.equal(performance.getEntriesByName('dsh:shell-committed', 'mark').length, 1)
  markStartup('plugins')
  markStartup('remoteStart')
  assert.equal(getStartupTimings().remote, null)
  markStartup('remoteDone')
  const timing = getStartupTimings()
  assert.ok(timing.shell >= 0 && timing.plugins >= timing.shell && timing.remote >= 0)
})
