// node scripts/bench-profile-actions.mjs [baseline-checkout]
// For a local reference: mkdir -p out/baseline && git archive fb20228 src | tar -x -C out/baseline
// Synthetic profiles; real fs + runOp + installPreview, fixture registry response, no IPC, rendering or DSH.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadProfileEngine } from './profile-fixture.mjs'

const current = await loadProfileEngine()
const old = process.argv[2] && await loadProfileEngine(pathToFileURL(resolve(process.argv[2]) + sep))
const engines = old ? [old, current] : [current]
const samples = 11
const median = (values) => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)]
const read = (path) => JSON.parse(readFileSync(path, 'utf8'))

async function measure(count) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bench-'))
  try {
    const names = Array.from({ length: count }, (_, i) => `dsh-tool-${i}`)
    const dependencies = Object.fromEntries(names.map((name) => [name, '1.0.0']))
    const manifest = join(dir, 'package.json')
    const pkg = { dependencies, dsh: { profile: { bundles: names } } }
    const text = JSON.stringify(pkg, null, 2) + '\n'
    const ledger = join(dir, '.dsh-console')
    for (const name of names) {
      const folder = join(dir, 'node_modules', name)
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, 'package.json'), JSON.stringify({
        name, version: '1.0.0', dsh: { bundle: { patch: true } },
        repository: `https://github.com/example/${name}`, dependencies: { common: '^1.0.0' }
      }))
    }
    // Descending removals give the old engine the correct rank too. Assert both disk results.
    const targets = names.filter((_, i) => i % 2 === 1).reverse()
    const disabled = Object.fromEntries(names.flatMap((name, i) => i % 2 ? [[name, i]] : []))
    const remaining = names.filter((_, i) => i % 2 === 0)
    const probe = names.at(-1)
    const results = engines.map(() => ({ preview: [], disable: [] }))
    for (let i = -2; i < samples; i++) {
      for (let j = 0; j < engines.length; j++) {
        const index = i % 2 ? engines.length - j - 1 : j
        const engine = engines[index]
        engine.configure(dir)
        rmSync(ledger, { recursive: true, force: true })
        writeFileSync(manifest, text)
        const start = performance.now()
        const preview = await engine.installPreview('desktop', probe)
        const middle = performance.now()
        const result = await engine.runOp({ profile: 'desktop', kind: 'disable', targets })
        const end = performance.now()
        assert.equal(preview.alreadyInstalled, probe + '@1.0.0')
        assert.equal(result.ok, true, result.message)
        assert.deepEqual(result.changes.map((c) => c.name), targets)
        assert.deepEqual(read(manifest), { dependencies, dsh: { profile: { bundles: remaining } } })
        assert.deepEqual(read(join(ledger, 'state.json')).disabled, disabled)
        if (i >= 0) {
          results[index].preview.push(middle - start)
          results[index].disable.push(end - middle)
        }
      }
    }
    for (const name of ['preview', 'disable']) {
      const ms = results.map((r) => median(r[name]))
      console.log(`${name} (${count} installed, ${name === 'preview' ? 1 : targets.length} selected): ` +
        ms.map((n) => n.toFixed(3) + ' ms').join(' -> ') + (old ? ` (${(ms[0] / ms[1]).toFixed(1)}x)` : ''))
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log(`${process.platform}/${process.arch} ${process.version}; 2 warmups, median of ${samples} per condition, alternating order.`)
for (const count of [40, 240, 500]) await measure(count)
