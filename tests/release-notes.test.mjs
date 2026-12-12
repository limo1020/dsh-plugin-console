import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

const moduleUrl = new URL('../src/main/engine/release-notes.ts', import.meta.url)
const hook = registerHooks({
  resolve(specifier, context, next) {
    return next(context.parentURL === moduleUrl.href && specifier === './version-order' ? './version-order.ts' : specifier, context)
  }
})
const { loadRangeReleaseNotes, pickReleaseNotes, readReleaseFeed, releaseFeedUrl, releaseRepository } = await import(moduleUrl.href)
hook.deregister()

const release = (tag, body = 'Changes for ' + tag, extra = {}) => ({
  tag_name: tag, name: tag, body, draft: false, published_at: '2026-12-07T14:00:00Z', ...extra
})

test('request URLs use GitHub API only and never package-supplied hosts or routes', () => {
  assert.equal(releaseRepository('git+https://github.com/Sample/Plugin.git'), 'sample/plugin')
  assert.equal(releaseRepository('git@github.com:Sample/Plugin.git'), 'sample/plugin')
  for (const url of [
    'https://github.com.example.test/a/b', 'https://example.test/github.com/a/b', 'https://github.com@localhost/a/b',
    'https://github.com:8080/a/b', 'https://github.com/a/b/releases', 'https://github.com/a/b?redirect=/',
    'https://github.com/a%2fb/repo', 'http://github.com/a/b', 'https://user@github.com/a/b',
    'https://github.com/a/old/../repo'
  ]) assert.equal(releaseRepository(url), null)
  assert.equal(releaseFeedUrl('sample/plugin'), 'https://api.github.com/repos/sample/plugin/releases?per_page=30')
  assert.equal(releaseFeedUrl('sample/plugin?x=y'), null)
})

test('release notes show only the ordered exact version range, never adjacent or latest notes', () => {
  const notes = pickReleaseNotes([
    release('v1.4.0'), release('v1.1.0'), release('v1.2.0'), release('v1.2.5'), release('v1.3.0'),
    release('v1.2.6', 'hidden', { draft: true }), release('plugin-1.2.9'), release('1.3.0+different')
  ], '1.2.0', '1.3.0')
  assert.deepEqual(notes.map((note) => note.tag), ['v1.3.0', 'v1.2.5'])
  assert.equal(pickReleaseNotes([release('v1.4.0'), release('v1.2.5')], '1.2.0', '1.3.0'), null)
  assert.equal(pickReleaseNotes([release('1.3.0+different')], '1.2.0', '1.3.0'), null)
})

test('release note body stays bounded plain text, with no executable content', () => {
  const text = '<b>literal markup</b>\u202E' + 'x'.repeat(1700)
  const notes = pickReleaseNotes([release('v1.3.0', text)], '1.2.0', '1.3.0')
  assert.equal(notes[0].text.length, 1600)
  assert.equal(notes[0].text.includes('\u202E'), false)
  assert.match(notes[0].text, /^<b>/) // Literal text (rendered as React text, not HTML).
  assert.equal(pickReleaseNotes([release('v1.3.0', '')], '1.2.0', '1.3.0'), null)
})

test('release feed rejects oversized, malformed and non-success responses', async () => {
  assert.deepEqual(await readReleaseFeed(new Response('[]')), [])
  assert.equal(await readReleaseFeed(new Response('not JSON')), null)
  assert.equal(await readReleaseFeed(new Response('[]', { status: 429 })), null)
  assert.equal(await readReleaseFeed(new Response('[]', { headers: { 'content-length': '999999' } })), null)
  assert.equal(await readReleaseFeed(new Response(' '.repeat(768 * 1024 + 128))), null)
})

test('repository lookup comes from current inventory; repeated upstreams share one request', async () => {
  const requests = [{ name: 'a', before: '1.2.0', target: '1.3.0' }, { name: 'b', before: '1.2.0', target: '1.3.0' },
    { name: 'stale', before: '1.2.0', target: '1.3.0' }, { name: 'untrusted', before: '1.2.0', target: '1.3.0' },
    { name: 'unknown', before: '1.2.0', target: 'latest' }]
  const installed = requests.map(({ name, before }) => ({
    name, version: name === 'stale' ? '1.4.0' : before, remoteGitUrl: null,
    repository: name === 'untrusted' ? 'http://localhost/a/b' : 'https://github.com/Sample/Plugin'
  }))
  const urls = []
  const results = await loadRangeReleaseNotes(requests, installed, async (url) => {
    urls.push(url)
    return [release('v1.3.0')]
  })
  assert.deepEqual(urls, ['https://api.github.com/repos/sample/plugin/releases?per_page=30'])
  assert.deepEqual(results.map((row) => [row.name, row.releases.length]), [
    ['a', 1], ['b', 1], ['stale', 0], ['untrusted', 0], ['unknown', 0]
  ])
})

test('property: an older release cannot substitute for a missing or empty target, in either feed order', () => {
  const intermediate = Array.from({ length: 6 }, (_, i) => release('v1.0.' + (i + 1)))
  const target = release('v1.0.7')
  const variants = [target, null, release('v1.0.7', ''), release('v1.0.7', '  \u202e\t'),
    { ...target, draft: true }, { ...target, published_at: null }, release('1.0.7+other')]
  for (const end of variants) for (let mask = 0; mask < 64; mask++) {
    const subset = intermediate.filter((_, i) => mask & (1 << i))
    const feed = [release('v1.0.0'), ...subset, end, ...subset, release('v1.0.8')]
    const expected = end === target ? [target, ...subset.reverse()].slice(0, 5).map(r => r.tag_name) : null
    for (const input of [feed, feed.toReversed()]) {
      const notes = pickReleaseNotes(input, '1.0.0', '1.0.7')
      assert.deepEqual(notes?.map(r => r.tag) ?? null, expected)
    }
  }
})
