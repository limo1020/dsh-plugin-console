// Real profile engine on a temporary directory, with no Electron, DSH install or registry access.
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'

const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
  export let dir
  export const configure = value => { dir = value; calls.length = 0 }
  export const calls = []
  export const getProfileDir = () => dir
  export const getInstallRoot = () => null
  export const getDshHome = () => dir
  export const registryPackument = async name => {
    calls.push(['registry', name])
    if (name === 'dsh-absent') return { notFound: true }
    return { name, latest: '1.2.3', distTags: { latest: '1.2.3' } }
  }
  export const packumentBundleFlag = () => true
  export const repoManifest = async (owner, repo, ref) => {
    calls.push(['manifest', owner, repo, ref])
    if (repo === 'no-manifest') return { ok: false, error: 'fixture missing package.json' }
    return { ok: true, name: 'dsh-demo-git', version: '2.0.0', ref: 'main', isBundle: true }
  }
  export const githubRepo = async (owner, repo) => {
    calls.push(['github', owner, repo])
    return { ok: true, fullName: owner + '/' + repo, defaultBranch: 'main', stars: null }
  }
`)

export async function loadProfileEngine(project = new URL('../', import.meta.url)) {
  const ops = new URL('src/main/engine/ops.ts', project)
  const inventory = new URL('src/main/engine/inventory.ts', project)
  const hooks = registerHooks({
    load(url, ctx, next) {
      if (/\/(pnpm|env)\.ts$/.test(url)) {
        // These dependencies use TS parameter properties, unlike the preview code itself.
        const source = stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' })
        return { format: 'module', source, shortCircuit: true }
      }
      return next(url, ctx)
    },
    resolve(specifier, ctx, next) {
      if (specifier === 'original-fs' || specifier === 'node:original-fs') return next('node:fs', ctx)
      if ((ctx.parentURL === ops.href && (specifier === './env' || specifier === './net')) ||
          (ctx.parentURL === inventory.href && specifier === './env')) {
        return { url: fixtureUrl, shortCircuit: true }
      }
      if (ctx.parentURL?.includes('/src/main/') && specifier.startsWith('.') && !/\.\w+$/.test(specifier)) {
        return next(specifier + '.ts', ctx)
      }
      if (specifier === 'electron' && ctx.parentURL?.includes('/src/main/')) {
        return { url: 'data:text/javascript,export const dialog = {}; export const app = {}; export const safeStorage = {}; export const clipboard = {}; export const net = {}; export const session = {}; export const shell = {};', shortCircuit: true }
      }
      return next(specifier, ctx)
    }
  })
  try {
    const { installPreview, runOp, cancelOp } = await import(ops.href)
    const { listPluginsAtDirectory } = await import(inventory.href)
    const { calls, configure } = await import(fixtureUrl)
    return { installPreview, runOp, cancelOp, listPluginsAtDirectory, calls, configure }
  } finally {
    hooks.deregister()
  }
}
