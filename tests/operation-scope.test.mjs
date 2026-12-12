import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { parse as parseYaml } from 'yaml'
import { rollbackPoint, saveRollbackPoints } from '../src/main/engine/plugin-rollback.ts'

const manifestUrl = new URL('../src/main/engine/manifest.ts', import.meta.url)
const inventoryUrl = new URL('../src/main/engine/inventory.ts', import.meta.url)
const config = new URL('data:text/javascript,' + encodeURIComponent(
  "export let directory = ''; export const setDirectory = value => { directory = value }; " +
  "export const getRuntimeInfo = async () => ({ runtimeVersion: directory }); " +
  "export const getProfileDir = () => directory; export const getDshHome = () => directory;"))
const remoteStub = 'data:text/javascript,export%20const%20normalizeGitUrl%20%3D%20()%20%3D%3E%20null'
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === inventoryUrl.href || context.parentURL === manifestUrl.href) {
      if (specifier === 'electron') return { url: 'data:text/javascript,export%20const%20dialog%20=%20{}', shortCircuit: true }
      if (specifier === './env') return { url: config.href, shortCircuit: true }
      if (specifier === './remote') return { url: remoteStub, shortCircuit: true }
      if (specifier.startsWith('./')) return next(specifier + '.ts', context)
    }
    return next(specifier, context)
  }
})
const { listPlugins, listPluginsAtDirectory } = await import(inventoryUrl.href)
const { build, preview, parse, restoreNpmSpecs } = await import(manifestUrl.href)
const { setDirectory } = await import(config.href)
hook.deregister()

function profile(root, side, version, spec = version) {
  const dir = join(root, side, 'profiles', 'desktop')
  const pkg = join(dir, 'node_modules', 'demo')
  mkdirSync(pkg, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { demo: spec } }))
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'demo', version }))
  return dir
}

test('locked operation verification deliberately stays on original directory after same-name profile switch', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-operation-directory-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const dirA = profile(root, 'first', '1.0.0')
  const dirB = profile(root, 'second', '3.0.0')
  setDirectory(dirA)
  const [before] = await listPluginsAtDirectory('desktop', dirA, { strict: true })
  assert.equal(before.version, '1.0.0')
  profile(root, 'first', '1.1.0')
  setDirectory(dirB)
  const [live] = await listPlugins('desktop', { strict: true })
  const [verified] = await listPluginsAtDirectory('desktop', dirA, { strict: true })
  assert.equal(live.version, '3.0.0')
  assert.equal(verified.version, '1.1.0')
  assert.equal(verified.path, join(dirA, 'node_modules', 'demo'))
})

test('property: export binds versions and constraints to a single inventory snapshot', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-manifest-export-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const specs = ['1.1.0', '^1.0.0', '~1.1.0']
  const dirs = specs.map((spec, i) => profile(root, String(i), '1.1.0', spec))
  for (const [i, source] of dirs.entries()) for (const next of dirs) {
    setDirectory(source)
    const pending = build('desktop')
    setDirectory(next)
    const result = await pending
    assert.equal(result.ok, true, result.error)
    assert.equal(result.file.dshVersion, source)
    assert.deepEqual(result.file.plugins.map(row => [row.name, row.spec, row.version]), [['demo', specs[i], '1.1.0']])
  }
})

test('property: preview uses one directory even for identical plugins with different rollback histories', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-manifest-recovery-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const dirs = ['a', 'b', 'c'].map(side => profile(root, side, '1.1.0'))
  for (const [i, dir] of dirs.entries()) {
    const [installed] = await listPluginsAtDirectory('desktop', dir, { strict: true })
    const point = rollbackPoint({ ...installed, version: '1.0.' + i }, installed, [])
    assert.ok(point)
    saveRollbackPoints(dir, [point])
  }
  const text = JSON.stringify({ plugins: [{ name: 'demo' }, { name: '@scope/new', spec: '@scope/new@^1.0.0' }] })
  for (const [i, source] of dirs.entries()) for (const next of dirs) for (const pinned of [false, true]) {
    setDirectory(pinned ? next : source)
    const pending = preview('desktop', text, pinned ? source : undefined)
    setDirectory(next)
    const result = await pending
    assert.equal(result.ok, true, result.error)
    assert.deepEqual(result.recovery, [{ name: 'demo', currentVersion: '1.1.0', previousVersion: '1.0.' + i }])
    assert.deepEqual(result.present, ['demo'])
    assert.deepEqual(result.specs, ['@scope/new@^1.0.0'])
  }
})

test('property: manifest limits use bytes and raw entries before deduplication, and never coerce future versions', () => {
  for (const version of [undefined, 1, 0, 2, null, '1', true]) for (const count of [999, 1000, 1001]) {
    const plugins = Array(count).fill({ name: 'demo', spec: '1.0.0' })
    plugins[0] = { name: 'demo', spec: 'demo@^1.2.3' }
    const parsed = parse(JSON.stringify({ version, plugins }))
    assert.equal(parsed.ok, (version === undefined || version === 1) && count <= 1000)
    if (parsed.ok) assert.deepEqual(parsed.file.plugins.map(p => p.spec), ['^1.2.3'])
  }
  const body = JSON.stringify({ label: '界'.repeat(100000), plugins: [] })
  for (const delta of [-1, 0, 1]) {
    const text = body + ' '.repeat(1024 * 1024 + delta - Buffer.byteLength(body))
    assert.equal(parse(text).ok, delta <= 0)
  }
})

test('property: restoring npm constraints commits all three files or restores their original bytes on each write failure', t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-manifest-write-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  for (const spec of ['^1.0.0', '~1.1.0', '1.1.0']) for (const fail of ['none', 'lock', 'hidden', 'profile', 'drift']) {
    const dir = join(root, spec, fail)
    mkdirSync(join(dir, 'node_modules', '.pnpm'), { recursive: true })
    const files = [join(dir, 'pnpm-lock.yaml'), join(dir, 'node_modules', '.pnpm', 'lock.yaml'), join(dir, 'package.json')]
    const lock = specifier => JSON.stringify({ importers: { '.': { dependencies: { demo: { specifier, version: '1.1.0' } } } } })
    const old = '^1.1.0'
    const pkg = { dependencies: { demo: old, untouched: '2.0.0' }, dsh: { profile: { bundles: ['demo', 'untouched'] } } }
    const saved = [lock(old), lock(fail === 'drift' ? '1.0.0' : old), JSON.stringify(pkg)]
    files.forEach((file, i) => writeFileSync(file, saved[i]))
    // A directory blocks just this temporary file, independent of user privileges or platform.
    const blocked = ['lock', 'hidden', 'profile'].indexOf(fail)
    if (blocked >= 0) mkdirSync(files[blocked] + (blocked === 2 ? '.tmp' : '.' + process.pid + '.tmp'))
    const apply = () => restoreNpmSpecs(dir, [{ name: 'demo', spec, sourceKind: 'npm' }])
    const read = () => files.map(file => readFileSync(file, 'utf8'))
    assert.equal(apply().ok, fail === 'none', [spec, fail].join(':'))
    const written = read()
    if (fail !== 'none') {
      assert.deepEqual(written, saved)
      continue
    }
    pkg.dependencies.demo = spec
    assert.deepEqual(JSON.parse(written[2]), pkg)
    for (const file of written.slice(0, 2)) assert.deepEqual(parseYaml(file), JSON.parse(lock(spec)))
    assert.equal(apply().ok, true)
    assert.deepEqual(read(), written)
  }
})

test('property: inventory is the union of declared and loaded names; strict exports reject malformed profiles', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-manifest-union-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const dir = profile(root, 'source', '1.2.3')
  setDirectory(dir)
  const names = ['demo', '@scope/addon', '@deepseek-ai/core']
  const select = mask => names.filter((_, i) => mask & (1 << i))
  const write = data => writeFileSync(join(dir, 'package.json'), JSON.stringify(data))
  for (let deps = 0; deps < 8; deps++) for (let loaded = 0; loaded < 8; loaded++) {
    const dependencies = Object.fromEntries(select(deps).map(name => [name, '^1.0.0']))
    const bundles = [...select(loaded).reverse(), ...select(loaded)]
    write({ dependencies, dsh: { profile: { bundles } } })
    const rows = await listPluginsAtDirectory('desktop', dir, { strict: true })
    assert.deepEqual(rows.map(r => r.name).sort(), select(deps | loaded).sort())
    for (const r of rows) {
      assert.equal(r.spec, dependencies[r.name] ?? '')
      assert.equal(r.version, r.name === 'demo' ? '1.2.3' : null)
      assert.equal(r.removable, r.name !== '@deepseek-ai/core')
      assert.equal(r.bundleIndex, bundles.includes(r.name) ? bundles.indexOf(r.name) : null)
    }
  }
  for (const bad of [{ dependencies: [] }, { dependencies: { demo: 1 } }, { dsh: { profile: { bundles: [null] } } }]) {
    write(bad)
    assert.equal((await build('desktop')).ok, false)
  }
})
