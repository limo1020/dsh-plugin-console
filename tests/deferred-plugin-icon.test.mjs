import assert from 'node:assert/strict'
import test from 'node:test'
import { enqueueIconRequest, whenIconVisible } from '../src/renderer/src/lib/deferred-plugin-icon.ts'

const turn = () => new Promise((resolve) => setImmediate(resolve))

test('one observer keeps offscreen icon work idle; visible and focused rows start once', (t) => {
  const instances = []
  class Observer {
    targets = new Set()
    constructor(callback) { this.callback = callback; instances.push(this) }
    observe(node) { this.targets.add(node) }
    unobserve(node) { this.targets.delete(node) }
    disconnect() { this.targets.clear(); this.disconnected = true }
    show(entries) { this.callback(entries) }
  }
  globalThis.IntersectionObserver = Observer
  t.after(() => delete globalThis.IntersectionObserver)
  const activated = []
  const nodes = Array.from({ length: 400 }, (_, i) => {
    const row = new EventTarget()
    row.contains = (node) => node === row
    const node = { closest: () => row, ownerDocument: { activeElement: null } }
    return { node, row, stop: whenIconVisible(node, (focused) => activated.push([i, focused])) }
  })

  assert.equal(instances.length, 1)
  assert.equal(instances[0].targets.size, 400)
  assert.equal(activated.length, 0)

  const visible = nodes.slice(0, 4).map(({ node }) => ({ isIntersecting: true, target: node }))
  instances[0].show([...visible, { isIntersecting: false, target: nodes[4].node }])
  nodes[150].row.dispatchEvent(new Event('focusin'))
  instances[0].show(visible)
  assert.deepEqual(activated, [[0, false], [1, false], [2, false], [3, false], [150, true]])

  nodes.forEach(({ stop }) => stop())
  assert.equal(instances[0].disconnected, true)
  nodes[30].row.dispatchEvent(new Event('focusin'))
  assert.equal(activated.length, 5)
})

test('icons remain eager when IntersectionObserver is unavailable', () => {
  const node = { closest: () => null, contains: () => false, ownerDocument: { activeElement: null } }
  let called = 0
  whenIconVisible(node, () => called++)()
  assert.equal(called, 1)
})

test('list icon work has six active slots and removes canceled queued items', async () => {
  const started = []
  const complete = []
  const jobs = Array.from({ length: 15 }, (_, i) => enqueueIconRequest(async () => {
    started.push(i)
    await new Promise((resolve) => { complete[i] = resolve })
  }))
  await turn()
  assert.deepEqual(started, [0, 1, 2, 3, 4, 5])
  jobs[6]()
  complete[0]()
  await turn()
  assert.deepEqual(started, [0, 1, 2, 3, 4, 5, 7])
  jobs.forEach((cancel) => cancel())
  complete.forEach((finish) => finish())
  await turn()
  assert.equal(started.length, 7)
})
