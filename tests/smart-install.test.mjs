import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { loadProfileEngine } from '../scripts/profile-fixture.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const { calls, configure, installPreview } = await loadProfileEngine()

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
