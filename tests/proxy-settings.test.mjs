import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { proxyPatchFromDraft } from '../src/renderer/src/lib/proxy-settings-form.ts'

const settingsUrl = new URL('../src/main/engine/settings.ts', import.meta.url).href
const healthUrl = new URL('../src/main/engine/nethealth.ts', import.meta.url).href
const proxyUrl = new URL('../src/main/engine/proxy.ts', import.meta.url).href
const fixture = 'data:text/javascript,' + encodeURIComponent(`
  let directory = '';
  export const setDirectory = dir => { directory = dir };
  export let connections = 0;
  export const connect = () => { connections++; throw new Error('Network forbidden in this test'); };
  export let tunnels = 0;
  export const testProxy = () => { tunnels++; throw new Error('Network forbidden in this test'); };
  export { normalizeProxy } from ${JSON.stringify(proxyUrl)};
  export const app = { getPath: () => directory };
  export const safeStorage = { isEncryptionAvailable: () => false };
  export const activity = () => {};
  export const safeLogText = v => v;
`)
const { setDirectory } = await import(fixture)
let sequence = 0

async function loadSettings(t, initial) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-proxy-settings-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'settings.json')
  if (initial !== undefined) writeFileSync(file, JSON.stringify(initial))
  setDirectory(directory)
  const tag = '?test=' + (++sequence)
  const hook = registerHooks({ resolve(name, context, next) {
    if (context.parentURL === settingsUrl + tag || context.parentURL === healthUrl + tag) {
      if (name === 'electron' || name === '../activity' || name === 'node:net') return { url: fixture, shortCircuit: true }
      if (name === './proxy') return { url: fixture, shortCircuit: true }
      if (name === './settings') return { url: settingsUrl + tag, shortCircuit: true }
      if (name.startsWith('.')) return next(name + '.ts', context)
    }
    return next(name, context)
  } })
  try {
    return { settings: await import(settingsUrl + tag), health: await import(healthUrl + tag), file }
  } finally {
    hook.deregister()
  }
}

test('first start uses direct mode without a proxy probe or writing settings', async t => {
  const { settings, health, file } = await loadSettings(t)
  assert.equal(settings.get().proxy, null)
  await health.probeNow(true, true)
  const state = await health.ensureHealthy('test', true)
  assert.equal(state.mode, 'direct')
  assert.equal(state.configuredProxy, null)
  assert.equal(state.lastProbe, null)
  const observer = await import(fixture)
  assert.equal(observer.connections, 0)
  assert.equal(observer.tunnels, 0)
  assert.equal(existsSync(file), false)
})

test('legacy settings without a proxy or with a blank field stay direct', async t => {
  for (const saved of [{}, { proxy: ' \t' }, { proxy: null }]) {
    const { settings, health } = await loadSettings(t, saved)
    assert.equal(settings.get().proxy, null)
    assert.equal(health.snapshot().mode, 'direct')
  }
})

test('previously saved proxies including a legacy port, and their fallback choice, are preserved', async t => {
  for (const saved of ['65535', 'http://127.0.0.1:65535', 'socks5://127.0.0.1:1080']) {
    const { settings, health, file } = await loadSettings(t, { proxy: saved, autoFallback: false })
    const next = settings.set({ concurrency: 4, ...proxyPatchFromDraft(false, saved) })
    assert.equal(next.proxy, saved)
    assert.equal(next.autoFallback, false)
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).proxy, saved)
    assert.equal(health.snapshot().configuredProxy, saved === '65535' ? 'http://127.0.0.1:65535' : saved)
  }
})

test('explicit form edits preserve supported shorthands and can clear an unlocked proxy', async t => {
  const { settings, file } = await loadSettings(t, { proxy: 'http://127.0.0.1:65535' })
  assert.deepEqual(proxyPatchFromDraft(true, '65535'), { proxy: 'http://127.0.0.1:65535' })
  assert.deepEqual(proxyPatchFromDraft(true, 'test.local:12345'), { proxy: 'http://test.local:12345' })
  assert.deepEqual(proxyPatchFromDraft(true, 'socks5://test.local:1080'), { proxy: 'socks5://test.local:1080' })
  assert.equal(settings.set(proxyPatchFromDraft(true, '  ')).proxy, null)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).proxy, null)
})

test('a blank untouched form cannot erase a locked encrypted proxy or turn on fallback', async t => {
  const encryptedProxy = Buffer.from('unavailable in fixture').toString('base64')
  const { settings, file } = await loadSettings(t, { encryptedProxy, proxy: null, autoFallback: false })
  assert.equal(settings.get().proxy, null)
  settings.set({ concurrency: 3, ...proxyPatchFromDraft(false, null) })
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).encryptedProxy, encryptedProxy)
  assert.throws(() => settings.requireUsableProxy(), /无法解锁/)
  assert.throws(() => settings.set(proxyPatchFromDraft(true, null)), /仍被锁定/)
})
