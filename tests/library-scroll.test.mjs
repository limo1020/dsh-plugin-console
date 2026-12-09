import assert from 'node:assert/strict'
import test from 'node:test'
import { clampLibraryScroll, createLibraryScrollCache } from '../src/renderer/src/lib/library-scroll.ts'

test('library scroll offsets are scoped, replaced, and bounded by most recent departure', () => {
  const cache = createLibraryScrollCache(2)
  const a = JSON.stringify(['desktop', 'all'])
  const b = JSON.stringify(['desktop', 'local'])
  const c = JSON.stringify(['web', 'all'])
  cache.save(a, 120)
  cache.save(b, 42)
  cache.save(a, 150)
  cache.save(c, 110)
  assert.equal(cache.read(a), 150)
  assert.equal(cache.read(b), undefined)
  assert.equal(cache.read(c), 110)
  cache.save(a, 0)
  assert.equal(cache.read(a), undefined)
})

test('library return clamps positions against the now-rendered viewport', () => {
  assert.equal(clampLibraryScroll(115, 1_000, 300), 115)
  assert.equal(clampLibraryScroll(115, 350, 300), 50)
  assert.equal(clampLibraryScroll(115, 200, 300), 0)
})
