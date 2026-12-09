import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import test from 'node:test'
import { parse } from 'yaml'

const root = new URL('../', import.meta.url)
const builder = parse(readFileSync(new URL('electron-builder.yml', root), 'utf8'))

test('the configured NSIS include preserves its UTF-8 BOM', () => {
  const include = builder.nsis?.include
  assert.ok(include, 'Electron Builder must include the project NSIS customization')
  const script = readFileSync(new URL(include, root))
  assert.deepEqual(script.subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]),
    'makensis requires a UTF-8 BOM on this included file')
  // Decoding the rest also catches accidental conversion to a local code page.
  new TextDecoder('utf-8', { fatal: true }).decode(script)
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
