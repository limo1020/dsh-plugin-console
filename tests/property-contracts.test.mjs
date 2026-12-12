import assert from 'node:assert/strict'
import test from 'node:test'
import { uninstallOrder } from '../src/main/engine/uninstall-order.ts'
import { compareVersions, pickLatestTag } from '../src/main/engine/version-order.ts'
import { fontStack } from '../src/renderer/src/lib/fonts.ts'
import { marketSpecOf } from '../src/renderer/src/lib/marketSpec.ts'

test('property: a single uninstall pass can remove exactly the fixed-point set, including cycles and failures', () => {
  const nodes = ['a', 'b', 'c']
  const edges = nodes.flatMap(a => nodes.filter(b => a !== b).map(b => [a, b]))
  function orderedSubsets(pool) {
    return [[], ...pool.flatMap(x => orderedSubsets(pool.filter(y => y !== x)).map(rest => [x, ...rest]))]
  }
  const selections = orderedSubsets(nodes)
  let checked = 0
  for (let mask = 0; mask < 64; mask++) {
    const users = new Map(nodes.map(name => [name, []]))
    edges.forEach(([base, user], bit) => { if (mask & (1 << bit)) users.get(base).push(user) })
    for (const chosen of selections) {
      const order = uninstallOrder([...chosen, ...chosen], users)
      assert.deepEqual(order.toSorted(), chosen.toSorted())
      for (let fail = 0; fail < 8; fail++) {
        const possible = chosen.filter(name => !(fail & (1 << nodes.indexOf(name))))
        // Oracle: repeatedly peel all free nodes in parallel until no more can be removed.
        const fixed = new Set()
        for (let i = 0; i < nodes.length; i++) {
          const free = possible.filter(base => users.get(base).every(name => fixed.has(name)))
          for (const name of free) fixed.add(name)
        }
        // Model the caller's guard, not pnpm: rejected/failed users never count as removed.
        const removed = new Set()
        for (const base of order) {
          if (possible.includes(base) && users.get(base).every(name => removed.has(name))) removed.add(base)
        }
        assert.deepEqual(removed, fixed, JSON.stringify({ mask, chosen, fail }))
        checked++
      }
    }
  }
  assert.equal(checked, 8192)
})

test('property: ordered release identifiers keep precedence under metadata and stable-first tag selection', () => {
  // Independent, explicitly ordered witnesses, including adjacent values beyond Number.MAX_SAFE_INTEGER.
  const ordered = ['0.0.0', '1.2.0-alpha', '1.2.0-alpha.2', '1.2.0-alpha.10',
    '1.2.0-alpha.9007199254740992', '1.2.0-alpha.9007199254740993', '1.2.0-rc.1',
    '1.2.0', '1.10.0', '9007199254740992.0.0', '9007199254740993.0.0']
  for (const [i, x] of ordered.entries()) for (const [j, y] of ordered.entries()) {
    assert.equal(Math.sign(compareVersions('v' + x + '+build.99', y)), Math.sign(i - j), x + ' vs ' + y)
  }
  for (let mask = 0; mask < 2 ** ordered.length; mask++) {
    const subset = ordered.filter((_, i) => mask & (1 << i))
    const expected = subset.findLast(v => !v.includes('-')) ?? subset.at(-1) ?? null
    const tags = ['restore-issue-25', ...subset.map(v => 'release-v' + v)]
    for (const input of [tags, tags.toReversed()]) assert.equal(pickLatestTag(input)?.version ?? null, expected)
  }
})

test('property: catalog extraction yields one spec, never command text or whitespace', () => {
  const entry = { name: 'demo#plugins/example', url: 'https://github.com/team/demo', npm: 'other' }
  for (const spec of ['demo', '@team/demo', 'demo@1.2.3', 'github:team/repo#main', 'https://github.com/team/repo']) {
    for (const prefix of ['', 'dsh plugin --profile web add ', 'npm install ', 'pnpm i ']) {
      for (const quote of ['', '"', "'", '`']) {
        const install = '  ' + prefix + quote + spec + quote + '\t'
        assert.equal(marketSpecOf({ ...entry, install }), spec, install)
      }
    }
  }
  for (const space of [' ', '\t', '\n', '\u3000']) {
    const item = { ...entry, name: 'demo#dir' + space + 'name', install: 'two words' }
    assert.equal(marketSpecOf(item), 'other')
    assert.equal(marketSpecOf({ ...item, npm: null }), '')
  }
})

test('property: two quoted font families survive CSS serialization and repeat application', () => {
  const names = ['宋体', "King\'s Serif", 'Display, Sans', 'Text "Wide"', 'serif', 'Body 400']
  for (const a of names) for (const b of names) {
    const expected = [a, b].map(name => JSON.stringify(name)).join(', ')
    const css = fontStack(expected + ', monospace', 'system-ui')
    assert.equal(css, expected + ', monospace, system-ui')
    assert.equal(fontStack(css, 'sans-serif'), css + ', sans-serif')
  }
})
