import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const inventoryUrl = new URL('../src/main/engine/inventory.ts', import.meta.url)
const config = new URL('data:text/javascript,' + encodeURIComponent(
  "export let directory = ''; export const setDirectory = value => { directory = value }; " +
  "export const getProfileDir = () => directory; export const getDshHome = () => directory;"))
const remoteStub = 'data:text/javascript,export%20const%20normalizeGitUrl%20%3D%20()%20%3D%3E%20null'
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === inventoryUrl.href) {
      if (specifier === './env') return { url: config.href, shortCircuit: true }
      if (specifier === './remote') return { url: remoteStub, shortCircuit: true }
      if (specifier.startsWith('./')) return next(specifier + '.ts', context)
    }
    return next(specifier, context)
  }
})
const { listPlugins, listPluginsAtDirectory } = await import(inventoryUrl.href)
const { setDirectory } = await import(config.href)
hook.deregister()

function profile(root, side, version) {
  const dir = join(root, side, 'profiles', 'desktop')
  const pkg = join(dir, 'node_modules', 'demo')
  mkdirSync(pkg, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { demo: version } }))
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
