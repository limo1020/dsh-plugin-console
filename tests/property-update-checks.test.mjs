import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

// Exercise checkUpdates itself, never a user's inventory, a registry or a remote Git host.
const engine = new URL('../src/main/engine/updates.ts', import.meta.url).href
const fixture = 'data:text/javascript,' + encodeURIComponent(`
  export const calls = []
  export const activity = () => {}
  export const get = () => ({ concurrency: 2 })
  export const listPlugins = () => { throw Error('expected the captured inventory') }
  export const gitUrlFromSpec = () => null
  export const latestGitTag = async url => {
    calls.push(url)
    if (url.endsWith('/error')) return { ok: false, error: 'unavailable' }
    return { ok: true, latest: { version: '1.1.0', spec: 'github:team/demo#v1.1.0' } }
  }
  export const registryPackument = async name => {
    calls.push(name)
    if (name === 'missing') return { notFound: true }
    return { latest: '1.1.0' }
  }
`)
const hook = registerHooks({
  resolve(name, context, next) {
    if (context.parentURL !== engine) return next(name, context)
    if (['./inventory', './net', './remote', './settings', '../activity'].includes(name)) {
      return { url: fixture, shortCircuit: true }
    }
    return next(name.startsWith('.') ? name + '.ts' : name, context)
  }
})
const { checkUpdates } = await import(engine)
const { calls } = await import(fixture)
hook.deregister()

test('property: only selected, eligible sources compare with their upstream, without replacing installed versions', async () => {
  const url = 'https://github.com/team/demo'
  const sources = [
    { sourceKind: 'npm', spec: '^1.0.0', lookup: 'demo' },
    { sourceKind: 'git', spec: 'github:team/demo#v1.0.0', lookup: url },
    { sourceKind: 'git', spec: 'github:team/demo#' + 'a'.repeat(40) },
    { sourceKind: 'file', spec: 'file:demo.tgz', lookup: url },
    { sourceKind: 'file', spec: 'file:demo.tgz', remoteGitUrl: null },
    { sourceKind: 'link', spec: 'link:demo' },
    { sourceKind: 'workspace', spec: 'workspace:demo' },
    { sourceKind: 'tarball', spec: 'https://example.invalid/demo.tgz' }
  ]
  for (const { lookup, ...source } of sources) for (const version of ['1.0.0', '1.1.0', '1.2.0']) {
    for (const names of [undefined, ['demo', 'demo'], ['not-installed']]) {
      const row = Object.freeze({ profile: 'desktop', name: 'demo', installed: true, version, remoteGitUrl: url, ...source })
      const progress = []
      calls.length = 0
      const results = await checkUpdates('desktop', names, p => progress.push(p), 'test', [row])
      const selected = !names || names.includes('demo')
      assert.deepEqual(calls, selected && lookup ? [lookup] : [])
      assert.deepEqual(Object.keys(results), selected ? ['demo'] : [])
      assert.deepEqual(progress.map(p => [p.name, p.done, p.total]), selected ? [['demo', 1, 1]] : [])
      if (!selected) continue
      const actual = results.demo
      assert.equal(actual.version, version)
      assert.equal(actual.updateCheckResult, lookup ? 'ok' : 'skipped')
      assert.equal(actual.latestVersion, lookup ? '1.1.0' : null)
      assert.equal(actual.updateAvailable, Boolean(lookup) && version === '1.0.0')
      if (lookup === url) assert.equal(actual.remoteSpec, 'github:team/demo#v1.1.0')
    }
  }
})

test('a shared tag lookup is scoped to one check, not one version or a global cache', async () => {
  const url = 'https://github.com/team/demo'
  const rows = ['1.0.0', '1.1.0', '1.2.0'].map((version, i) => Object.freeze({
    name: 'pkg-' + i, remoteGitUrl: url, sourceKind: i ? 'file' : 'git', version, installed: true
  }))
  calls.length = 0
  for (let pass = 1; pass <= 2; pass++) {
    const result = await checkUpdates('desktop', undefined, undefined, 'test', rows)
    assert.deepEqual(calls, Array(pass).fill(url))
    assert.deepEqual(rows.map(({ name }) => result[name].updateAvailable), [true, false, false])
  }
})

test('failed or skipped checks must discard stale remote targets without mutating the inventory', async () => {
  const base = { installed: true, version: '1.0.0', remoteSpec: 'github:team/demo#old', updateAvailable: true }
  const rows = [
    { name: 'missing', sourceKind: 'npm' },
    { name: 'git-error', sourceKind: 'git', remoteGitUrl: 'https://github.com/team/error' },
    { name: 'pinned', sourceKind: 'git', spec: 'github:team/demo#' + 'a'.repeat(40) },
    { name: 'local', sourceKind: 'link' }
  ].map((row) => Object.freeze({ ...base, ...row }))
  const result = await checkUpdates('desktop', undefined, undefined, 'test', rows)
  for (const { name } of rows) {
    assert.equal(result[name].updateAvailable, false)
    assert.equal(result[name].remoteSpec, null)
    assert.equal(result[name].latestVersion, null)
    assert.equal(result[name].updateCheckResult, ['local', 'pinned'].includes(name) ? 'skipped' : 'error')
  }
})
