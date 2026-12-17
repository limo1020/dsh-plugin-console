import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadProfileEngine } from '../scripts/profile-fixture.mjs'
import { loadsAfterRestart } from '../src/shared/upgrade-check.ts'

const engine = await loadProfileEngine()
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.includes('/src/main/engine/') && specifier.startsWith('.') && !specifier.endsWith('.ts')) {
      return next(specifier + '.ts', context)
    }
    return next(specifier, context)
  }
})
const { assessUpgrade } = await import('../src/main/engine/upgrade-check.ts')
const { scanUpgrade } = await import('../src/main/engine/upgrade-scan.ts')
hook.deregister()

const modern = { engines: { dsh: '^0.3.0' } }
const source = 'ctx.agentLoop.create(id); ctx.agents.create({}); ctx.sessionData.create(id); ctx.sessions.prepare(data)'
const code = text => ({ path: 'lib/index.js', kind: 'code', text })
const config = text => ({ path: 'cordis.patch.yml', kind: 'config', text })
function assess(manifest, files = [code(source)], target = '0.3.0') {
  return assessUpgrade({ manifest: { name: 'demo', version: '1.0.0', ...manifest }, files, gaps: [] }, target).verdict
}

test('0.3 uses engines.dsh before every DSH peer and distinguishes stable from RC2', () => {
  const peerDependencies = { '@deepseek-ai/dsh': '^0.2.0', '@deepseek-ai/dsh-agent-loop': '^0.3.0' }
  assert.equal(assess({ ...modern, peerDependencies }).status, 'compatible')
  assert.equal(assess({ peerDependencies }).status, 'risk')
  assert.equal(assess({ peerDependencies: { '@deepseek-ai/dsh-agent': '0.2.x || 0.3.x' } }).status, 'compatible')
  assert.equal(assess({ engines: { dsh: '>=0.2.1 <0.3.0' } }).status, 'risk')
  assert.equal(assess(modern, undefined, '0.3.0-rc.2').status, 'risk')
  assert.equal(assess({ engines: { dsh: '^0.3.0-rc.1' } }, undefined, '0.3.0-rc.2').status, 'compatible')
})

test('0.3 unknown when declarations or readable files are missing, invalid, truncated or unrestricted', () => {
  for (const dsh of [false, null, '*', '^0.3.0' + ' '.repeat(512) + 'bad']) {
    assert.equal(assess({ engines: { dsh }, peerDependencies: { '@deepseek-ai/dsh': '^0.3.0' } }).status, 'unknown')
  }
  for (const dsh of ['', 'workspace:^', 'bad']) {
    assert.equal(assess({ engines: { dsh } }).status, 'risk')
  }
  assert.equal(assess({ peerDependencies: { '@deepseek-ai/dsh': 'workspace:^' } }).status, 'unknown')
  assert.equal(assess({ peerDependencies: { '@deepseek-ai/dsh': 'workspace:^', '@deepseek-ai/dsh-agent': '0.3.x' } }).status, 'compatible')
  assert.match(assess({}).reasons[0], /缺少 engines.dsh/)
  assert.equal(assess({}, [code(source)]).status, 'unknown')
  assert.equal(assess(modern, []).status, 'unknown')
  assert.equal(assess(modern, [code('export const ='), config('bad: [')]).status, 'unknown')
  assert.equal(assess(modern, [code('ctx.sessions.prepare(resolve())')]).status, 'unknown')
  assert.equal(assess(modern, [code('ctx.agentLoop[method]()')]).status, 'unknown')
  assert.equal(assess(modern, [config('# no configuration')]).status, 'unknown')
})

test('0.3 reports removed Agent, Session and tool APIs, even with an accepting range or missing metadata', () => {
  for (const expression of [
    'ctx.agentLoop.createAgent({})', 'ctx.agentLoop?.resume(id)', "ctx.agentLoop['createFromData']()",
    'const loop = ctx.agentLoop; loop.resume()', "ctx.on('agent-loop/config-start-failed', fn)",
    'ctx.configuredAgentIdentities', 'Session.create(id)', 'Session.fromRestore(history)',
    'ctx.plugin(AgentLoop, { agents: [] })', 'const handle = await ctx.agentLoop.create(id); handle.dispose()',
    'const {createAgent} = ctx.agentLoop', 'const {agentLoop: loop} = ctx; loop.resume()',
    "import {Session as S} from '@deepseek-ai/dsh-session'; S.create(id)",
    'ctx.sessions.create(id)', 'SessionStore.fork(src)', "ctx.sessions.prepare('old-id', opts)",
    'createRunCodeTool(ctx)', 'ctx.tools.setExecutor(root)', 'ctx.tools.register(tool, {when})',
    'ctx.tools.get(exec.name, exec.agent)', 'ctx.tools.schemas()',
    "import '@deepseek-ai/dsh-tool-executor-ptc/run-code'"
  ]) {
    const result = assess(modern, [code(expression)])
    assert.equal(result.status, 'risk', expression)
    assert.match(result.reasons[0], /lib\/index.js:1/)
  }
  assert.equal(assess({}, [code('Session.create()'), config('bad: [')]).status, 'risk')
  assert.equal(assess({ ...modern, dependencies: { '@deepseek-ai/dsh-tool-executor-native': '*' } }).status, 'risk')
  assert.equal(assess({ ...modern, dependencies: { '@deepseek-ai/dsh-web-fetch': '*' } }).status, 'unknown')
  assert.equal(assess({ ...modern, dependencies: { '@deepseek-ai/dsh-llm-deepseek-api-key': '*' } }).status, 'unknown')
})

test('0.3 ignores examples, unrelated agents and retained APIs, including TS code', () => {
  const text = source + "; const x: string = 'Session.create()'; ctx.tools.getAll(agent) // ctx.agentLoop.resume()"
  assert.equal(assess(modern, [
    { ...code(text), path: 'main.ts' },
    config('- id: other\n  config: {agents: []}\n- id: agent-loop\n  config: {maxParallelToolCalls: 2}')
  ]).status, 'compatible')
})

test('0.3 detects Cordis agent-loop arrays even empty on RC2, in nested patches and inline bundle declarations', () => {
  const manifest = { engines: { dsh: '^0.3.0-rc.1' } }
  for (const text of ['- id: agent-loop\n  config:\n    agents: []',
    '- insert:\n    - name: "@deepseek-ai/dsh-agent-loop"\n      config: {agents: [{id: demo}]}',
    'agent-loop:\n  agents: []', '- id: tool-executor-native']) {
    assert.equal(assess(manifest, [config(text)], '0.3.0-rc.2').status, 'risk', text)
  }
  const patch = [{ id: 'agent-loop', config: { agents: [] } }]
  assert.equal(assess({ ...modern, dsh: { bundle: { patch } } }).status, 'risk')
})

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-upgrade-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const profileDir = join(home, 'profiles', 'desktop')
  mkdirSync(profileDir, { recursive: true })
  const write = (name, text) => writeFileSync(join(profileDir, name), typeof text === 'string' ? text : JSON.stringify(text))
  function plugin(name, manifest, js = source) {
    const dir = 'node_modules/' + name
    mkdirSync(join(profileDir, dir), { recursive: true })
    write(dir + '/package.json', { name, version: '1.0.0', ...manifest })
    if (js !== null) write(dir + '/index.js', js)
  }
  async function scan(bundles, names = bundles) {
    write('package.json', { dependencies: Object.fromEntries(names.map(n => [n, '*'])), dsh: { profile: { bundles } } })
    const plugins = await engine.listPluginsAtDirectory('desktop', profileDir)
    const report = scanUpgrade({ profileDir, home, plugins, target: '0.3.0' })
    return { plugins, ...report }
  }
  return { write, plugin, scan }
}

test('0.3 installed profile demo covers all verdicts, disabled, builtin, absent and profile-level patches', async t => {
  const { plugin, write, scan } = fixture(t)
  plugin('dsh-modern', modern, source + "; throw Error('plugins must never execute')")
  plugin('dsh-old', modern, 'ctx.agentLoop.createAgent(ctx, options)')
  plugin('dsh-unknown', {})
  plugin('@deepseek-ai/dsh-example', { engines: { dsh: '0.2.x' } })
  write('cordis.patch.yml', '- id: old\n  disabled: true\n- id: agent-loop\n  config: {agents: []}')
  const names = ['dsh-modern', 'dsh-old', '@deepseek-ai/dsh-example', 'dsh-missing']
  const { plugins, byId, configNotes } = await scan(names, [...names, 'dsh-unknown'])
  assert.equal(Object.keys(byId).length, 4)
  assert.deepEqual(plugins.map(p => [p.name, loadsAfterRestart(p), byId[p.id]?.status]), [
    ['dsh-missing', false, undefined], ['dsh-modern', true, 'compatible'], ['dsh-old', false, 'risk'],
    ['dsh-unknown', false, 'unknown'], ['@deepseek-ai/dsh-example', true, 'risk']
  ])
  assert.equal(configNotes.length, 1)
  assert.match(configNotes[0], /agent-loop/)
  for (const row of plugins.filter(p => p.installed)) {
    const result = byId[row.id]
    const label = { risk: '可能失效', unknown: '无法判断', compatible: '兼容 0.3' }[result.status]
    t.diagnostic([row.name, loadsAfterRestart(row) ? '下次加载' : '下次不加载', label, result.reasons[0]].join(' | '))
  }
})

test('0.3 handles first active bundle ownership, custom patch paths, partial reads and oversized files', async t => {
  const { plugin, write, scan } = fixture(t)
  for (const name of ['first', 'second', 'peer']) {
    const key = name === 'peer' ? 'peerDependencies' : 'optionalDependencies'
    plugin(name, { ...modern, [key]: { target: '*' }, dsh: { bundle: { patch: './custom.yml' } } }, null)
    write('node_modules/' + name + '/custom.yml', '- insert: [{name: target}]')
  }
  plugin('target', modern)
  plugin('too-large', modern, ' '.repeat(1024 * 1024 + 1))
  plugin('unsafe', { ...modern, main: '../bad.js' })
  plugin('partial', { ...modern, dsh: { bundle: { patch: 'missing.yaml' } } })
  plugin('broken-entry', { ...modern, exports: { '.': { default: './missing.cjs' } } })
  plugin('bad-json', modern)
  write('node_modules/bad-json/package.json', '{')
  const { byId } = await scan(['peer', 'second', 'first', 'target', 'too-large', 'unsafe', 'partial', 'bad-json', 'broken-entry'])
  assert.equal(byId['desktop::peer'].status, 'compatible')
  assert.match(byId['desktop::target'].reasons[0], /second/)
  for (const name of ['target', 'too-large', 'unsafe', 'partial', 'bad-json', 'broken-entry']) {
    assert.equal(byId['desktop::' + name].status, 'unknown', name)
  }
})
