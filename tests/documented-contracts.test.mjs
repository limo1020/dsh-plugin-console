import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import test from 'node:test'
import { parse } from 'yaml'

const root = new URL('../', import.meta.url)
const builder = parse(readFileSync(new URL('electron-builder.yml', root), 'utf8'))

test('property: NSIS and non-ASCII PowerShell scripts are valid UTF-8 with a BOM', () => {
  const include = builder.nsis?.include
  assert.ok(include, 'Electron Builder must include the project NSIS customization')
  const scripts = readdirSync(new URL('scripts/', root)).filter(name => /\.ps1$/i.test(name))
  assert.ok(scripts.includes('package.ps1'))
  for (const path of [include, ...scripts.map(name => 'scripts/' + name)]) {
    const bytes = readFileSync(new URL(path, root))
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (path === include || /[^\x00-\x7f]/.test(text)) {
      assert.deepEqual(bytes.subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]), path + ' needs a UTF-8 BOM')
    }
  }
})

test('the tray assets and bundled pnpm ship as external resources', () => {
  assert.ok(builder.extraResources?.some(({ from, to, filter }) =>
    from === 'resources' && to === 'resources' &&
    (filter === undefined || (filter.length === 1 && filter[0] === '**/*'))),
  'keep the full resources tree at <process.resourcesPath>/resources, outside app.asar')
  for (const path of ['icon.ico', 'icon.png', 'pnpm/bin/pnpm.cjs', 'pnpm/package.json']) {
    const file = statSync(new URL(`resources/${path}`, root))
    assert.ok(file.isFile() && file.size > 0, `packaged resource is missing or empty: ${path}`)
  }
})
