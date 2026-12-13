import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('clearing logs removes the saved file and pending writes without disabling future logging', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-activity-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'activity.jsonl')
  const url = new URL('../src/main/activity.ts', import.meta.url).href
  const fixture = 'data:text/javascript,' + encodeURIComponent(
    'export const app = { getPath: () => ' + JSON.stringify(directory) + ', once: () => {} }')
  const hook = registerHooks({ resolve(name, context, next) {
    if (context.parentURL === url) {
      if (name === 'electron') return { url: fixture, shortCircuit: true }
      if (name.startsWith('.')) return next(name + '.ts', context)
    }
    return next(name, context)
  } })
  const { activity, activityList, clearActivity, flushActivity, onActivity } = await import(url).finally(() => hook.deregister())
  const published = []
  onActivity(rows => published.push(...rows.map(row => row.message)))
  activity('app', 'info', 'old')
  flushActivity()
  activity('operations', 'info', 'queued')
  writeFileSync(path + '.tmp', 'old')
  clearActivity()
  flushActivity()
  assert.equal(existsSync(path), false)
  assert.equal(existsSync(path + '.tmp'), false)
  assert.deepEqual(activityList(), [])
  clearActivity()
  // A failed deletion must leave both the in-memory list and pending batch intact.
  mkdirSync(path)
  activity('app', 'info', 'new')
  assert.throws(clearActivity)
  assert.equal(activityList()[0].message, 'new')
  rmSync(path, { recursive: true })
  flushActivity()
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).message, 'new')
  assert.deepEqual(published, ['old', 'new'])
})
