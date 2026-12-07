// Synthetic benchmark: only load-position computation; deliberately no filesystem, IPC or React.
import assert from 'node:assert/strict'
import { indexBundlePositions } from '../src/main/engine/inventory-metadata.ts'

const names = Array.from({ length: 5000 }, (_, i) => `@example/package-${i}`)
const bundles = [...names, names[0], names[2300]]
const targets = [...names, ...Array.from({ length: 1000 }, (_, i) => `missing-${i}`)]
const linear = () => targets.map((name) => bundles.indexOf(name))
const indexed = () => {
  const positions = indexBundlePositions(bundles)
  return targets.map((name) => positions.get(name) ?? -1)
}
assert.deepEqual(indexed(), linear())
for (let warmup = 0; warmup < 3; warmup++) { linear(); indexed() }
const timings = { linear: [], indexed: [] }
for (let i = 0; i < 11; i++) {
  const order = i % 2 === 0 ? [['linear', linear], ['indexed', indexed]] : [['indexed', indexed], ['linear', linear]]
  for (const [name, run] of order) {
    const start = performance.now()
    run()
    timings[name].push(performance.now() - start)
  }
}
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(2)
console.log(`${bundles.length} bundle rows; ${targets.length} lookups; median of 11 runs`)
console.log(`Repeated indexOf: ${median(timings.linear)} ms; build Map + lookup: ${median(timings.indexed)} ms`)
