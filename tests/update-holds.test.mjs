import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readUpdateHolds, setUpdateHold } from '../src/main/engine/update-holds.ts'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-holds-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('lock persists per profile and does not edit dependency manifest', (t) => {
  const a = fixture(t)
  const b = fixture(t)
  const manifest = join(a, 'package.json')
  writeFileSync(manifest, '{"dependencies":{"example":"^1.0.0"}}')
  setUpdateHold(a, 'example', true)
  setUpdateHold(a, '@dsh/my-plugin', true)
  assert.deepEqual([...readUpdateHolds(a)], ['@dsh/my-plugin', 'example'])
  assert.deepEqual([...readUpdateHolds(b)], [])
  assert.equal(readFileSync(manifest, 'utf8'), '{"dependencies":{"example":"^1.0.0"}}')
  setUpdateHold(a, 'example', false)
  assert.deepEqual([...readUpdateHolds(a)], ['@dsh/my-plugin'])
  assert.throws(() => setUpdateHold(a, 'not a name', true), /无效/)
})

test('unreadable or unsupported hold records are not treated as no locks', (t) => {
  const dir = fixture(t)
  setUpdateHold(dir, 'example', true)
  const sidecar = join(dir, '.dsh-console', 'update-holds.json')
  writeFileSync(sidecar, '{"version":4,"names":[]}')
  assert.throws(() => readUpdateHolds(dir), /无法读取/)
  assert.throws(() => setUpdateHold(dir, 'example', false), /无法读取/)
  assert.equal(readFileSync(sidecar, 'utf8'), '{"version":4,"names":[]}')
})
