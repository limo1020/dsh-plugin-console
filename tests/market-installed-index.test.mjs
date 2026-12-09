import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createInstalledMarketLookup, installedMarketView } from '../src/renderer/src/lib/marketSpec.ts'

function seeded(seed) {
  return n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor(seed / 2 ** 32 * n)
  }
}

test('cached market scope equals the full filter, retaining original order and repeated entry references', () => {
  const draw = seeded(0x4d4b54)
  for (let i = 0; i < 160; i++) {
    const titles = Array.from({ length: 1 + draw(32) }, (_, j) => ({
      name: `plugin-${j}`, npm: `plugin-${j}`, owner: 'example', install: null, url: null
    }))
    if (draw(2)) titles.splice(draw(titles.length), 0, titles[draw(titles.length)])
    const inventory = titles.map(({ name }) => ({
      name, installedPackageName: name, spec: '*', sourceKind: 'npm',
      version: '1.0.0', installed: draw(3) !== 0, profile: draw(2) ? 'web' : 'desktop'
    }))
    const order = titles.toReversed()
    for (const profile of ['web', 'desktop', null]) {
      const oldLookup = createInstalledMarketLookup(inventory, profile)
      const expected = order.filter(oldLookup)
      const fresh = installedMarketView(inventory, profile, titles)
      assert.equal(fresh.count, expected.length)
      assert.deepEqual(fresh.ordered(order), expected)
      assert.deepEqual(fresh.ordered(titles), titles.filter(oldLookup))
      assert.equal(fresh.ordered(order), fresh.ordered(order))
      assert.equal(fresh, installedMarketView(inventory, profile, titles))
      assert.deepEqual(installedMarketView([], profile, titles).ordered(order), [])
      assert.equal(installedMarketView(inventory, profile, []).count, 0)
    }
  }
})
