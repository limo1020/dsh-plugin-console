import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { directorySize } from '../src/main/engine/directory-size.ts'

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-fs-batch-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  return root
}

function write(file, data) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, data)
}

test('directory size adds each file across stat batches and ignores symlinks', async (t) => {
  const root = temp(t)
  const plugin = join(root, 'plugin')
  for (let i = 0; i < 91; i++) write(join(plugin, String(i % 3), String(i)), Buffer.alloc(i))
  write(join(root, 'outside'), Buffer.alloc(1200))
  if (process.platform !== 'win32') symlinkSync(join(root, 'outside'), join(plugin, 'external'))
  assert.equal(await directorySize(plugin), 4095)
  assert.equal(await directorySize(join(plugin, 'missing')), null)
})

const provisionUrl = new URL('../src/main/engine/provision.ts', import.meta.url)
const inline = source => ({ shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) })
async function provisionFixture(t, id) {
  const root = temp(t)
  const source = join(root, 'resources', 'runtime', 'primary-runtime')
  const target = join(root, 'dsh-runtimes', 'dsh-primary-runtime')
  const url = new URL(provisionUrl)
  url.searchParams.set('fixture', id)
  const hook = registerHooks({ resolve(spec, ctx, next) {
    if (ctx.parentURL === url.href) {
      if (spec === './env') return inline(`
        export const getDshHome = () => ${JSON.stringify(root)};
        export const getInstallRoot = getDshHome;
        export function invalidate() {}
      `)
      if (spec === '../diagnostics') return inline('export function diag() {}')
    }
    return next(spec, ctx)
  }})
  const { provisionRuntime } = await import(url.href).finally(() => hook.deregister())
  const manifest = { desktopVersion: '0.2.2', platform: process.platform, arch: process.arch, python: '3.12.1' }
  write(join(source, 'runtime.json'), JSON.stringify(manifest))
  const folder = 'dependencies'
  write(join(source, folder, 'node', process.platform === 'win32' ? 'bin/node.exe' : 'bin/node'), 'node')
  write(join(source, folder, 'pnpm', 'bin', 'pnpm.cjs'), 'pnpm')
  write(join(source, folder, 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3'), 'python')
  for (let i = 0; i < 41; i++) write(join(source, folder, 'node', 'files', ('000' + i).slice(-3)), Buffer.alloc(i))
  write(join(target, 'keep'), 'previous')
  return { source, target, provisionRuntime }
}

test('staged runtime batches report actual totals and replace target after verification', async (t) => {
  const { target, provisionRuntime } = await provisionFixture(t, 'success')
  const progress = []
  const result = await provisionRuntime({ onProgress: p => progress.push(p) })
  assert.equal(result.ok, true, result.message)
  assert.equal(result.files, 44)
  assert.equal(result.bytes, 834)
  assert.equal(readFileSync(join(target, 'dependencies/node/files/040')).length, 40)
  const counts = progress.filter(p => p.phase === 'copy').map(p => p.copiedFiles)
  assert.equal(counts.at(-1), 44)
  assert.ok(counts.every((value, i) => i === 0 || value > counts[i - 1]))
  assert.deepEqual(readdirSync(dirname(target)), ['dsh-primary-runtime'])
})

test('copy failure leaves the old runtime and no staging leftovers', async (t) => {
  const { source, target, provisionRuntime } = await provisionFixture(t, 'fail')
  let removed = false
  const result = await provisionRuntime({ onProgress: (p) => {
    if (p.phase !== 'copy' || removed) return
    removed = true
    rmSync(join(source, 'dependencies/node/files'), { recursive: true })
  } })
  assert.equal(removed, true)
  assert.equal(result.ok, false)
  assert.equal(readFileSync(join(target, 'keep'), 'utf8'), 'previous')
  assert.deepEqual(readdirSync(dirname(target)), ['dsh-primary-runtime'])
})
