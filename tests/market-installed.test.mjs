import assert from 'node:assert/strict'
import test from 'node:test'
import { createInstalledMarketLookup } from '../src/renderer/src/lib/marketSpec.ts'

const row = (name, more = {}) => ({
  name, version: '1.2.3', profile: 'desktop', installed: true, spec: '1.2.3', sourceKind: 'npm', ...more
})
const entry = (name, more = {}) => ({ name, npm: null, install: '', url: '', installed: false, ...more })

test('market installed status uses only installed records in the active profile', () => {
  const records = [row('@team/demo'), row('broken', { installed: false }), row('other', { profile: 'web' })]
  const lookup = createInstalledMarketLookup(records, 'desktop')
  assert.equal(lookup(entry('Demo display name', { npm: '@TEAM/Demo' }))?.version, '1.2.3')
  assert.equal(lookup(entry('broken', { installed: true })), undefined)
  assert.equal(lookup(entry('other', { installed: true })), undefined)
  assert.equal(createInstalledMarketLookup(records, 'web')(entry('other'))?.name, 'other')
  assert.equal(createInstalledMarketLookup(records, null)(entry('@team/demo')), undefined)
})

test('aliases and declared install specs resolve; a direct installed npm identity wins', () => {
  const alias = row('alias', { spec: 'npm:@team/fork@next', installedPackageName: '@team/fork', version: null })
  const fallback = row('manifest-missing', { spec: 'npm:real@next' })
  const renamed = row('@team/fork', { version: '3.2.0' })
  const marketEntry = entry('Popular fork', { install: 'dsh plugin --profile desktop add @team/fork@latest' })
  assert.equal(createInstalledMarketLookup([alias], 'desktop')(marketEntry), alias)
  assert.equal(createInstalledMarketLookup([alias, renamed], 'desktop')(marketEntry), renamed)
  assert.equal(createInstalledMarketLookup([fallback], 'desktop')(entry('market-name', { npm: 'real' })), fallback)
})

test('GitHub identities include repository owner and exact subpath/ref', () => {
  const source = row('local-key', { spec: 'git+https://github.com/TEAM/mono.git#plugins/console', sourceKind: 'git' })
  const root = row('local-root', { spec: 'git@github.com:someone/root.git', sourceKind: 'git' })
  const lookup = createInstalledMarketLookup([source, root], 'desktop')
  assert.equal(lookup(entry('mono#plugins/console', { url: 'https://github.com/team/mono/tree/main/plugins/console' })), source)
  assert.equal(lookup(entry('Friendly title', { install: 'dsh plugin --profile desktop add github:team/mono#plugins/console' })), source)
  assert.equal(lookup(entry('mono', { url: 'https://github.com/team/mono' })), undefined)
  assert.equal(lookup(entry('mono#plugins/Console', { url: 'https://github.com/team/mono/tree/main/plugins/Console' })), undefined)
  assert.equal(lookup(entry('mono#plugins/console', { url: 'https://github.com/unrelated/mono' })), undefined)
  assert.equal(lookup(entry('Friendly root title', { url: 'https://github.com/someone/root' })), root)
})
