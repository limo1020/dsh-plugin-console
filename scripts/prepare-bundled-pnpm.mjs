import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = fileURLToPath(new URL('../', import.meta.url))
const bundled = join(root, 'resources', 'pnpm')
const launcher = join(bundled, 'bin', 'pnpm.cjs')
const packageVersion = (file) => JSON.parse(readFileSync(file, 'utf8')).version

export function prepareBundledPnpm(destination = bundled) {
  const sourceManifest = require.resolve('pnpm-bundled')
  const source = dirname(sourceManifest)
  const version = packageVersion(sourceManifest)
  const expected = packageVersion(join(bundled, 'package.json'))
  if (version !== expected) {
    throw new Error(`Locked pnpm package (${version}) does not match the bundled version (${expected}).`)
  }

  // Stage outside the project, so pnpm --version cannot pick up its different development packageManager.
  const stage = mkdtempSync(join(tmpdir(), 'dsh-bundled-pnpm-'))
  try {
    cpSync(join(source, 'bin'), join(stage, 'bin'), { recursive: true, dereference: true })
    copyFileSync(launcher, join(stage, 'bin', 'pnpm.cjs'))
    copyFileSync(join(bundled, 'bin', 'pnpm.mjs'), join(stage, 'bin', 'pnpm.mjs'))
    cpSync(join(source, 'dist'), join(stage, 'dist'), { recursive: true, dereference: true })
    copyFileSync(sourceManifest, join(stage, 'package.json'))
    copyFileSync(join(source, 'LICENSE'), join(stage, 'LICENSE'))
    const check = spawnSync(process.execPath, [join(stage, 'bin', 'pnpm.cjs'), '--version'], {
      cwd: stage, encoding: 'utf8', timeout: 15_000, windowsHide: true
    })
    if (check.error) throw check.error
    if (check.status !== 0 || check.stdout.trim() !== expected) {
      throw new Error(`Bundled pnpm did not report ${expected}: ${check.stderr.trim() || check.stdout.trim()}`)
    }

    mkdirSync(join(destination, 'bin'), { recursive: true })
    rmSync(join(destination, 'dist'), { recursive: true, force: true })
    cpSync(join(stage, 'dist'), join(destination, 'dist'), { recursive: true })
    copyFileSync(join(stage, 'bin', 'pnpx.mjs'), join(destination, 'bin', 'pnpx.mjs'))
    copyFileSync(join(stage, 'LICENSE'), join(destination, 'LICENSE'))
    // The checked-in launchers stay unchanged when preparing the checkout.
    if (resolve(destination) !== resolve(bundled)) {
      copyFileSync(join(stage, 'bin', 'pnpm.cjs'), join(destination, 'bin', 'pnpm.cjs'))
      copyFileSync(join(stage, 'bin', 'pnpm.mjs'), join(destination, 'bin', 'pnpm.mjs'))
      copyFileSync(join(stage, 'package.json'), join(destination, 'package.json'))
    }
    return version
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`Prepared bundled pnpm ${prepareBundledPnpm()}.`)
}
