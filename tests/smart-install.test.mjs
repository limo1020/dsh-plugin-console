import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const ops = new URL('../src/main/engine/ops.ts', import.meta.url)
const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
  export let dir
  export const configure = value => { dir = value; calls.length = 0 }
  export const calls = []
  export const getProfileDir = () => dir
  export const isInstalledPkg = () => false
  export const listPlugins = async () => []
  export const registryPackument = async name => {
    calls.push(['registry', name])
    if (name === 'dsh-absent') return { notFound: true }
    return { name, latest: '1.2.3', distTags: { latest: '1.2.3' } }
  }
  export const packumentBundleFlag = () => true
  export const repoManifest = async (owner, repo, ref) => {
    calls.push(['manifest', owner, repo, ref])
    if (repo === 'no-manifest') return { ok: false, error: 'fixture missing package.json' }
    return { ok: true, name: 'dsh-demo-git', version: '2.0.0', ref: 'main', isBundle: true }
  }
  export const githubRepo = async (owner, repo) => {
    calls.push(['github', owner, repo])
    return { ok: true, fullName: owner + '/' + repo, defaultBranch: 'main', stars: null }
  }
`)
const hooks = registerHooks({
  load(url, ctx, next) {
    if (/\/(pnpm|env)\.ts$/.test(url)) {
      // These dependencies use TS parameter properties, unlike the preview code itself.
      const source = stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' })
      return { format: 'module', source, shortCircuit: true }
    }
    return next(url, ctx)
  },
  resolve(specifier, ctx, next) {
    if (specifier === 'original-fs' || specifier === 'node:original-fs') return next('node:fs', ctx)
    if (ctx.parentURL === ops.href) {
      if (['./env', './net', './inventory'].includes(specifier)) return { url: fixtureUrl, shortCircuit: true }
      if (specifier.startsWith('.')) return next(specifier + '.ts', ctx)
    }
    if (ctx.parentURL?.includes('/src/main/') && specifier.startsWith('.') && !/\.\w+$/.test(specifier)) {
      return next(specifier + '.ts', ctx)
    }
    if (specifier === 'electron' && ctx.parentURL?.includes('/src/main/')) {
      return { url: 'data:text/javascript,export const dialog = {}; export const app = {}; export const safeStorage = {}; export const clipboard = {}; export const net = {}; export const session = {}; export const shell = {};', shortCircuit: true }
    }
    return next(specifier, ctx)
  }
})
const { installPreview } = await import(ops.href)
const { calls, configure } = await import(fixtureUrl)
hooks.deregister()

function profile(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-smart-install-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  configure(dir)
  return dir
}

test('full GitHub URL previews exact repository metadata without writing the profile', async t => {
  const dir = profile(t)
  const result = await installPreview('desktop', 'https://github.com/codex-fixtures/demo.git')
  assert.equal(result.error, null)
  assert.equal(result.parsed.normalized, 'github:codex-fixtures/demo')
  assert.equal(result.resolvedName, 'dsh-demo-git')
  assert.equal(result.resolvedVersion, '2.0.0')
  assert.equal(result.isDshPlugin, true)
  assert.deepEqual(calls, [['manifest', 'codex-fixtures', 'demo', null], ['github', 'codex-fixtures', 'demo']])
  assert.deepEqual(readdirSync(dir), [])
})

test('exact scoped npm package name stays npm; missing metadata and invalid input remain distinct', async t => {
  const dir = profile(t)
  const result = await installPreview('desktop', '@codex-fixtures/dsh-demo')
  assert.equal(result.error, null)
  assert.equal(result.parsed.normalized, '@codex-fixtures/dsh-demo')
  assert.equal(result.resolvedName, '@codex-fixtures/dsh-demo')
  assert.equal(result.resolvedVersion, '1.2.3')
  assert.ok(result.queueTarget)
  const missing = await installPreview('desktop', 'dsh-absent')
  assert.equal(missing.error, null)
  assert.equal(missing.resolvedVersion, null)
  assert.equal(missing.queueTarget, undefined)
  assert.ok(missing.warnings.some(warning => warning.includes('找不到')))
  const gitMissing = await installPreview('desktop', 'https://github.com/codex-fixtures/no-manifest')
  assert.equal(gitMissing.error, null)
  assert.equal(gitMissing.resolvedName, null)
  assert.ok(gitMissing.warnings.includes('fixture missing package.json'))
  const invalid = await installPreview('desktop', 'bad package name')
  assert.equal(invalid.parsed.ok, false)
  assert.ok(invalid.error)
  assert.deepEqual(calls, [['registry', '@codex-fixtures/dsh-demo'], ['registry', 'dsh-absent'],
    ['manifest', 'codex-fixtures', 'no-manifest', null], ['github', 'codex-fixtures', 'no-manifest']])
  assert.deepEqual(readdirSync(dir), [])
})
