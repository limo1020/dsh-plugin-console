import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { hasQueuedDependency, matchesQueueDirectory } from '../src/main/engine/queued-install-guard.ts'
import { createLocalInstallQueue, queueCandidate, sameQueueProfile } from '../src/renderer/src/lib/local-install-queue.ts'

const profile = { name: 'dev', dir: '/dsh/dev' }
const target = { dir: profile.dir, realDir: '/dsh/dev' }
const preview = {
  profile: profile.name, queueTarget: target, resolvedName: '@demo/tool', resolvedVersion: '1.2.3',
  parsed: { ok: true, raw: '@demo/tool', kind: 'npm', packageName: '@demo/tool' },
  alreadyInstalled: null, error: null
}
const candidate = (name) => ({ name, version: '1.2.3', spec: name + '@1.2.3', profile: profile.name, target })
const success = { ok: true, message: '已安装' }

test('queue admission uses a current verified npm preview and binds the physical target', () => {
  const queued = queueCandidate(preview, ' @demo/tool ', profile)
  assert.equal(queued.spec, '@demo/tool@1.2.3')
  assert.deepEqual(queued.target, target)
  assert.equal(queueCandidate(preview, '@demo/other', profile), null)
  assert.equal(queueCandidate(preview, '@demo/tool', { ...profile, dir: '/alternate/dev' }), null)
  assert.equal(queueCandidate({ ...preview, parsed: { ...preview.parsed, kind: 'git' } }, '@demo/tool', profile), null)
  assert.equal(queueCandidate({ ...preview, alreadyInstalled: '1.0.0' }, '@demo/tool', profile), null)
  assert.equal(queueCandidate({ ...preview, queueTarget: undefined }, '@demo/tool', profile), null)
})

test('execution requires explicit start, serializes, and does not dispatch cancelled pending entries', async () => {
  const queue = createLocalInstallQueue()
  const calls = []
  for (const name of ['a', 'b', 'c']) assert.equal(queue.enqueue(candidate(name)), true)
  assert.equal(queue.enqueue(candidate('a')), false)
  assert.deepEqual(queue.getSnapshot().entries.map(e => e.status), ['pending', 'pending', 'pending'])

  let finish
  const run = queue.start(profile, () => true, async ({ name }) => {
    calls.push(name)
    if (name === 'a') return new Promise(resolve => { finish = resolve })
    return success
  })
  await queue.start(profile, () => true, async ({ name }) => { calls.push(name); return success })
  assert.deepEqual(calls, ['a'])
  queue.cancel(queue.getSnapshot().entries[1].id)
  finish(success)
  await run
  assert.deepEqual(calls, ['a', 'c'])
  assert.deepEqual(queue.getSnapshot().entries.map(e => e.status), ['succeeded', 'cancelled', 'succeeded'])
})

test('failure or partial write pauses remaining work and never retries finished items', async () => {
  const queue = createLocalInstallQueue()
  for (const name of ['a', 'b', 'c']) queue.enqueue(candidate(name))
  const calls = []
  const execute = async ({ name }) => {
    calls.push(name)
    return name === 'a' ? { ok: false, partial: true, message: '配置未完整写入' }
      : name === 'b' ? { ok: false, message: '安装已取消' } : success
  }
  await queue.start(profile, () => true, execute)
  assert.deepEqual(calls, ['a'])
  assert.deepEqual(queue.getSnapshot().entries.map(e => e.status), ['partial', 'pending', 'pending'])
  await queue.start(profile, () => true, execute)
  assert.deepEqual(calls, ['a', 'b'])
  assert.deepEqual(queue.getSnapshot().entries.map(e => e.status), ['partial', 'cancelled', 'pending'])
  await queue.start(profile, () => true, execute)
  assert.deepEqual(calls, ['a', 'b', 'c'])
})

test('active profile change pauses execution before dispatching the next entry', async () => {
  const queue = createLocalInstallQueue()
  for (const name of ['a', 'b']) queue.enqueue(candidate(name))
  let current = profile
  const execute = async () => {
    current = { ...profile, dir: '/other-location/dev' }
    return success
  }
  await queue.start(current, item => sameQueueProfile(item, current), execute)
  assert.deepEqual(queue.getSnapshot().entries.map(e => e.status), ['succeeded', 'pending'])
  await queue.start(current, () => true, () => assert.fail('same-name profile is not the confirmed path'))
})


test('main guard rejects moved or retargeted directories and existing dependency entries', t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-queue-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const original = join(root, 'original')
  const changed = join(root, 'changed')
  const pointer = join(root, 'profile')
  mkdirSync(original)
  mkdirSync(changed)
  symlinkSync(original, pointer, 'junction')
  const target = { dir: pointer, realDir: realpathSync(pointer) }
  assert.equal(matchesQueueDirectory(target, pointer), true)
  assert.equal(matchesQueueDirectory(target, original), false)
  rmSync(pointer, { force: true })
  assert.equal(matchesQueueDirectory(target, pointer), false)
  symlinkSync(changed, pointer, 'junction')
  assert.equal(matchesQueueDirectory(target, pointer), false)
  assert.equal(hasQueuedDependency({ dependencies: {}, optionalDependencies: { 'a': '1.0.0' } }, 'a'), true)
  assert.equal(hasQueuedDependency({ dependencies: {} }, 'constructor'), false)
})
