import assert from 'node:assert/strict'
import { createLibraryIndex } from '../src/renderer/src/lib/plugin-view-preferences.ts'
import cards from './ui-regression/cards.cjs'

const inventory = Array.from({length: 10000}, (_, i) => {
  const [name, , latest, sourceKind, description] = cards[i % 10]
  return {name:name + '-' + (i*7919 % 10000), description, keywords:['plugin', 'dsh'],
    updateAvailable:!!latest, disabled:i%13===0, builtin:i%8===0, sourceKind}
})
// main@44e950b: default visibility, no built-ins. Sort after filtering each time.
function original(query) {
  const base = inventory.filter(row => !row.builtin)
  const q = query.trim().toLowerCase()
  const found = base.filter(row => !q || row.name.toLowerCase().includes(q) ||
    row.description.toLowerCase().includes(q) || row.keywords.some(k=>k.toLowerCase().includes(q)))
  return [...found].sort((a,b) => {
    if (a.updateAvailable !== b.updateAvailable) return a.updateAvailable ? -1 : 1
    if (a.disabled !== b.disabled) return a.disabled ? 1 : -1
    return a.name.localeCompare(b.name)
  })
}

const build = () => createLibraryIndex(inventory, false)
const queries = ['', 'd', 'ds', 'dsh', 'dsh-', 'dsh-c', 'dsh-co', 'dsh-con', 'dsh-co', 'dsh-', 'ds', '']
const index = build()
const indexed = q => index.search('all', q)
for (const query of queries) assert.deepEqual(indexed(query), original(query))

let checksum = 0
function median(task) {
  const runs = []
  for (let i=0; i<11; i++) {
    const start = performance.now()
    checksum += task()
    runs.push(performance.now() - start)
  }
  return runs.sort((a,b)=>a-b)[5]
}
const run = search => queries.reduce((n,q) => n + search(q).length, 0)
const baseline = median(()=>run(original))
const first = median(()=>{
  const library = build()
  return run(q=>library.search('all',q))
})
const repeat = median(()=>run(indexed))
assert.equal(checksum,run(original) * 33)
console.table({rows:inventory.length, queries:queries.length,
  originalMs:baseline, includingIndexMs:first, repeatMs:repeat,
  includingIndexRatio:baseline/first, cachedRatio:baseline/repeat})
