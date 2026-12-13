import assert from 'node:assert/strict'
import test from 'node:test'
import { featuredMarketEntry, marketMatches, rankMarket } from '../src/renderer/src/lib/market-browse.ts'
import { createMarketProbePool } from '../src/renderer/src/lib/market-icon-probes.ts'

const make = (name, stars, date = '2026-01-01', owner = 'fixture') =>
  ({ name, owner, stars, downloads: null, added: date, description: { zh: '本地工具' }, npm: null, deprecated: false })

test('market ranking is reused across filters and preserves stable ties', () => {
  const entries = [
    make('plugin-a', 2), make('other', null), make('plugin-b', 2), make('plugin-c', 3, '2026-08-01')
  ]
  const ranked = rankMarket(entries, 'stars', false)
  assert.equal(ranked, rankMarket(entries, 'stars', false))
  assert.deepEqual(ranked.filter((entry) => marketMatches(entry, 'plugin')).map(({ name }) => name),
    ['plugin-c', 'plugin-a', 'plugin-b'])
  assert.equal(entries[0].name, 'plugin-a')
  assert.equal(rankMarket(entries, 'added', true), entries)
  assert.equal(rankMarket(entries, 'added', false)[0].name, 'plugin-c')
})

test('feature only shows the intended live catalog record, not a similarly named or deprecated item', () => {
  const genuine = make('dsh-spotlight', 17, '', '0xsline')
  const clone = make('dsh-spotlight', 99)
  assert.equal(featuredMarketEntry([clone, genuine]), genuine)
  assert.equal(featuredMarketEntry([clone, { ...genuine, deprecated: true }]), undefined)
})

test('visible probe queue cancels stale cards and prefers explicit detail work', async () => {
  const probe = createMarketProbePool(1, 3)
  const current = new AbortController()
  const stale = new AbortController()
  const urgent = new AbortController()
  const started = []
  let complete
  const first = probe('first', async () => {
    started.push('first')
    return await new Promise((resolve) => { complete = resolve })
  }, current.signal, false)
  const dropped = probe('stale', async () => { started.push('stale'); return 'stale' }, stale.signal, false)
  const normal = probe('normal', async () => { started.push('normal'); return 'normal' }, current.signal, false)
  const high = probe('detail', async () => { started.push('detail'); return 'detail' }, urgent.signal, true)
  stale.abort()
  assert.equal(await dropped, null)
  complete('first')
  assert.deepEqual(await Promise.all([first, normal, high]), ['first', 'normal', 'detail'])
  assert.deepEqual(started, ['first', 'detail', 'normal'])
})

test('visible cards share a probe and a detached subscriber does not cancel another consumer', async () => {
  const pool = createMarketProbePool(1, 2)
  const one = new AbortController()
  const two = new AbortController()
  let requestSignal
  let finish
  let calls = 0
  const load = async (signal) => { calls++; requestSignal = signal; return await new Promise((resolve) => { finish = resolve }) }
  const a = pool('shared', load, one.signal, false)
  const b = pool('shared', load, two.signal, false)
  one.abort()
  assert.equal(requestSignal.aborted, false)
  finish('loaded')
  assert.deepEqual(await Promise.all([a, b]), ['loaded', 'loaded'])
  assert.equal(await pool('shared', load, two.signal, true), 'loaded')
  assert.equal(calls, 1)
})

test('unmounting the last active consumer aborts work and leaves it eligible to retry', async () => {
  const pool = createMarketProbePool(1, 1)
  const one = new AbortController()
  const two = new AbortController()
  const first = pool('shared', async (signal) => new Promise((resolve) =>
    signal.addEventListener('abort', () => resolve(null), { once: true })), one.signal, false)
  one.abort()
  assert.equal(await first, null)
  assert.equal(await pool('shared', async () => 'new icon', two.signal, true), 'new icon')
})

test('market icons reuse a successful URL synchronously and expire temporary failures', async t => {
  t.mock.timers.enable({apis: ['Date'], now: 1})
  const pool = createMarketProbePool(1, 4)
  const signal = new AbortController().signal
  await pool('entry', async () => null, signal, false)
  assert.equal(pool.peek('entry'), null)
  t.mock.timers.tick(60_001)
  assert.equal(pool.peek('entry'), undefined)
  await pool('entry', async () => 'icon', signal, false)
  assert.equal(pool.peek('entry'), 'icon')
  pool.forget('entry')
  assert.equal(pool.peek('entry'), undefined)
})
