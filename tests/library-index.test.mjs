import test from 'node:test'
import assert from 'node:assert/strict'
import { createLibraryIndex, FILTER_KEYS } from '../src/renderer/src/lib/plugin-view-preferences.ts'
import { reconcileForegroundInventory } from '../src/renderer/src/lib/foreground-refresh.ts'

const rows = Array.from({ length: 160 }, (_, i) => ({
  id: 'desktop::' + i, name:'dsh-' + (160 - i), description:'Note', descZh:i % 3 ? '笔记' : null, keywords:['ABC'],
  sourceKind:i % 2 ? 'npm' : 'file', installed:true, builtin:i % 7 === 0, removable:true,
  disabled:i % 4 === 0, disabledInPatch:i % 9 === 0, updateAvailable:i % 5 === 0
}))

test('library: all filters, embedded Chinese descriptions, partial input, erasure and cache eviction', () => {
  for (const show of [false,true]) {
    const index = createLibraryIndex(rows, show)
    for (const filter of FILTER_KEYS) {
      const candidates = rows.filter(r => filter === 'builtin' ? r.builtin : (!r.builtin || show) && ({
        all:true, updatable:r.updateAvailable, disabled:r.disabled || r.disabledInPatch,
        thirdparty:!r.builtin, local:r.sourceKind === 'file'
      })[filter])
      assert.equal(index.counts[filter], candidates.length)
      for (const term of ['d','dsh-1','dsh-11','dsh-1','', ' ABC ', '记','ot', 'no result','e笔', 'n']) {
        const query = term.toLowerCase().trim()
        const expected = candidates.filter(r =>
          [r.name,r.description,r.descZh,...r.keywords].some(field => field?.toLowerCase().includes(query))
        ).sort((a,b) => a.updateAvailable !== b.updateAvailable ? a.updateAvailable ? -1 : 1 :
          a.disabled !== b.disabled ? a.disabled ? 1 : -1 : a.name.localeCompare(b.name))
        assert.deepEqual(index.search(filter,term), expected)
      }
    }
    assert.deepEqual(index.search('all','e\0笔'), [])
  }
  assert.equal(createLibraryIndex([],true).search('all','d').length,0)
})

test('foreground: protection changes invalidate existing batch selections', () => {
  const row = rows[1]
  const result = reconcileForegroundInventory([row], [{...row,removable:false}], row.id, [row.name])
  assert.equal(result.changed.size, 1)
  assert.deepEqual(result.picks, [])
  assert.equal(result.selectedId, row.id)
})
