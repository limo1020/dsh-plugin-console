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

test('windowed rows preserve scroll extent, visible records and a partial final line', async () => {
  const { libraryRange } = await import('../src/renderer/src/lib/library-scroll.ts')
  for (const n of [101, 295, 10000]) for (const cols of [1,2,3,4,5]) {
    const step = cols === 1 ? 70 : 192
    const height = 425
    const total = Math.ceil(n / cols) * step
    for (const top of [0, 40, step * 3 + 1, total / 2, total - height, total + step]) {
      const { start, end, before, after } = libraryRange(n, cols, step, height, top)
      assert.equal(start % cols, 0)
      assert.ok(start < end && end <= n)
      assert.ok(before <= top && total - after >= Math.min(total, top + height))
      assert.equal(before + Math.ceil((end-start)/cols)*step + after, total)
      assert.ok(end-start <= (Math.ceil(height/step)+5)*cols)
    }
  }
})
