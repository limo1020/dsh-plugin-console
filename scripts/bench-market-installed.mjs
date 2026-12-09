import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { gunzipSync } from 'node:zlib'
import { createInstalledMarketLookup, installedMarketView } from '../src/renderer/src/lib/marketSpec.ts'
import { marketMatches, rankMarket } from '../src/renderer/src/lib/market-browse.ts'

const catalog = JSON.parse(gunzipSync(readFileSync(new URL('../resources/plugin-catalog.json.gz', import.meta.url)))).plugins
const active = 'desktop'
const names = [...new Set(catalog.map((item) => item.npm).filter(Boolean))].filter((_, i) => i % 19 === 0).slice(0, 12)
const inventory = names.map((name) => ({
  name, installedPackageName: name, installed: true, profile: active, version: '1.2.3', spec: '^1.2.3', sourceKind: 'npm'
}))
const queries = names.flatMap((name) => [name.slice(0, 2), name, 'not-named-'+name]).concat(['AI', '', '插件']).map((query) => query.toLowerCase())
const ranked = rankMarket(catalog, 'stars', false)
const lookup = createInstalledMarketLookup(inventory, active)
const oldResults = (query) => ranked.filter((entry) => lookup(entry) && marketMatches(entry, query))
const coldStart = performance.now()
const view = installedMarketView(inventory, active, catalog)
const installed = view.ordered(ranked)
const indexingMs = performance.now() - coldStart
const indexedResults = (query) => query ? installed.filter((entry) => marketMatches(entry, query)) : installed
assert(view.count === installed.length)
for (const query of queries) assert.deepEqual(indexedResults(query), oldResults(query))
// Warm candidate identity and both call paths before sampling; alternate measurement order.
const passes = 8
function sample(fn) {
  const start = performance.now()
  let records = 0
  for (let pass = 0; pass < passes; pass++) for (const query of queries) records += fn(query).length
  return { ms: performance.now() - start, records }
}
sample(oldResults)
sample(indexedResults)
const old = []
const indexed = []
for (let i = 0; i < 7; i++) {
  const [a, b] = i % 2 ? [sample(indexedResults), sample(oldResults)].reverse() : [sample(oldResults), sample(indexedResults)]
  assert.equal(a.records, b.records)
  old.push(a.ms)
  indexed.push(b.ms)
}
const median = (samples) => samples.sort((a, b) => a - b)[3]
const oldMs = median(old)
const newMs = median(indexed)
console.log(JSON.stringify({
  node: process.version, catalogRows: catalog.length, installedMatches: view.count,
  searchesPerSample: queries.length * passes, candidatesPerSearchBefore: ranked.length,
  candidatesPerSearchAfter: installed.length, medianBeforeMs: +oldMs.toFixed(3),
  medianAfterMs: +newMs.toFixed(3), ratio: +(oldMs / newMs).toFixed(2),
  firstIndexMs: +indexingMs.toFixed(3)
}, null, 2))
