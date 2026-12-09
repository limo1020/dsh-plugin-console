import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { prepareBundledPnpm } from '../scripts/prepare-bundled-pnpm.mjs'

test('prepares a standalone pinned pnpm runtime including its license', t => {
  const fixture = mkdtempSync(join(tmpdir(), 'dsh-pnpm-contract-'))
  t.after(() => rmSync(fixture, { recursive: true, force: true }))
  const version = prepareBundledPnpm(fixture)
  assert.equal(version, JSON.parse(readFileSync(new URL('../resources/pnpm/package.json', import.meta.url), 'utf8')).version)
  assert.ok(lstatSync(join(fixture, 'dist', 'pnpm.mjs')).isFile())
  assert.ok(lstatSync(join(fixture, 'LICENSE')).size > 0)
  const result = spawnSync(process.execPath, [join(fixture, 'bin', 'pnpm.cjs'), '--version'], {
    cwd: fixture, encoding: 'utf8', timeout: 15_000, windowsHide: true
  })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), version)
})
