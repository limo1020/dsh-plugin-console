import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDshAction } from '../src/renderer/src/lib/dsh-action.ts'
import { describeSource } from '../src/renderer/src/lib/format.ts'

const confirm = { title: 'Start?', message: 'Start DSH.', confirmLabel: 'Start' }
const result = (ok) => ({ ok, message: ok ? 'started' : 'not running' })

test('DSH process actions do not invoke IPC or report success before confirmation', async () => {
  const calls = []
  const run = createDshAction(async (request) => { calls.push(request); return false },
    (...args) => calls.push(args), String)
  assert.equal(await run({ confirm, execute: async () => { throw Error('unexpected') }, success: 'OK', failure: 'Failed' }), null)
  assert.deepEqual(calls, [confirm])
})

test('DSH process actions return the original result and report each outcome', async () => {
  const toasts = []
  const run = createDshAction(async () => true, (...args) => toasts.push(args), String)
  const options = { confirm, success: 'OK', failure: 'Failed', exception: 'Request failed' }
  const started = result(true)
  const refused = result(false)
  assert.equal(await run({ ...options, execute: async () => started }), started)
  assert.equal(await run({ ...options, execute: async () => refused }), refused)
  assert.equal(await run({ ...options, execute: () => { throw Error('IPC unavailable') } }), null)
  assert.deepEqual(toasts, [
    ['success', 'OK', 'started'], ['error', 'Failed', 'not running'], ['error', 'Request failed', 'Error: IPC unavailable']
  ])
})

test('source labels follow known keys and unknown sources use neutral fallback', () => {
  for (const [kind, tone] of Object.entries({
    npm: 'accent', link: 'ok', file: 'warn', git: 'accent', tarball: 'warn', workspace: 'ok', unknown: 'neutral'
  })) assert.deepEqual(describeSource(kind), { label: kind, tone })
  assert.deepEqual(describeSource('unexpected'), { label: 'unknown', tone: 'neutral' })
})
