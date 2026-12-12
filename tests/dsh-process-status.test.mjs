import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const entry = readFileSync(new URL('../src/main/engine/dshproc.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(entry, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
})
const flush = () => new Promise((resolve) => setImmediate(resolve))

function fixture(processEnv = {}) {
  const steps = []
  const captured = []
  const tickers = new Set()
  let installRoot = '/dsh'
  const env = { getInstallRoot: () => installRoot, DSH_EXE_NAMES: ['Harness.exe'] }
  const spawn = (file, args) => {
    captured.push({ file, args })
    const child = new EventEmitter()
    child.kill = () => {}
    child.stdout = new EventEmitter()
    child.stdout.setEncoding = () => {}
    const { code, out, blocked } = steps.shift() ?? { code: 0, out: '' }
    const complete = () => {
      child.stdout.emit('data', out)
      child.emit('close', code)
    }
    if (blocked) blocked.resolve = complete
    else queueMicrotask(complete)
    return child
  }
  const imports = (id) => ({
    './env': env,
    '../diagnostics': { diag() {} },
    'node:child_process': { spawn },
    'node:fs': { existsSync: () => true, readdirSync: () => [{ name: 'Harness.exe', isFile: () => true }] }
  })[id] ?? require(id)
  const loaded = { exports: {} }
  new Function('require', 'module', 'exports', 'setInterval', 'clearInterval', 'process', outputText)(
    imports, loaded, loaded.exports, (cb, delay) => {
      assert.equal(delay, 6000)
      const timer = { cb, unref() {} }
      tickers.add(timer)
      return timer
    }, (timer) => tickers.delete(timer), { pid: 101, ppid: 102, env: processEnv }
  )
  return { ...loaded.exports, captured, steps, setInstallRoot: (root) => { installRoot = root }, tick: () => tickers.forEach(({ cb }) => cb()), tickers }
}

test('read-only status recognizes process exits and starts without alternate commands on a clean scan', async () => {
  const f = fixture()
  f.steps.push({ code: 0, out: '"Harness.exe","44","Console","1","32 K"\r\n' }, { code: 0, out: 'INFO: no matching tasks' })
  const running = await f.status()
  assert.equal(running.running, true)
  assert.deepEqual(running.pids, [44])
  const stopped = await f.status()
  assert.equal(stopped.running, false)
  assert.equal(stopped.probeError, undefined)
  assert.equal(f.captured.length, 2)
  assert.deepEqual(f.captured[0].args.slice(0, 2), ['/FI', 'IMAGENAME eq Harness.exe'])
})

test('failed probes do not report a verified stop or let start/stop proceed', async () => {
  const f = fixture()
  for (let i = 0; i < 4; i++) f.steps.push({ code: 1, out: '' })
  const start = await f.start()
  const stop = await f.stop()
  assert.equal(start.ok, false)
  assert.equal(stop.ok, false)
  assert.equal(start.status.probeError, '无法读取 DSH 进程状态')
  assert.deepEqual(f.captured.map(({ file }) => file), ['tasklist.exe', 'powershell.exe', 'tasklist.exe', 'powershell.exe'])
})

test('watch skips background, shares a manual scan, and resumes without overlapping reads', async () => {
  const f = fixture()
  const seen = []
  const tray = []
  const offTray = f.subscribeStatus((status) => tray.push(status.running))
  let foreground = false
  const stop = f.watch((status) => seen.push(status.running), () => foreground)
  f.tick()
  assert.equal(f.captured.length, 0)
  foreground = true
  const blocked = {}
  f.steps.push({ code: 0, out: '"Harness.exe","44","Console","1","32 K"\r\n', blocked })
  f.tick()
  f.tick()
  const manual = f.status()
  assert.equal(f.captured.length, 1)
  blocked.resolve()
  assert.equal((await manual).running, true)
  await flush()
  assert.deepEqual(seen, [true])
  foreground = false
  f.tick()
  assert.equal(f.captured.length, 1)
  foreground = true
  f.tick()
  await flush()
  assert.deepEqual(seen, [true, false])
  f.tick()
  await flush()
  assert.deepEqual(seen, [true, false, false])
  assert.deepEqual(tray, [true, false])
  offTray()
  stop()
  assert.equal(f.tickers.size, 0)
})

const restartSource = readFileSync(new URL('../src/main/engine/dsh.ts', import.meta.url), 'utf8')
const restartJs = ts.transpileModule(restartSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
}).outputText
function restartFixture({ stopped = true, started = true, changedPath = false } = {}) {
  const calls = []
  const exports = {}
  const proc = {
    exePath: () => changedPath && calls.length ? '/changed/Harness.exe' : '/dsh/Harness.exe',
    stop: async () => { calls.push('stop'); return { ok: stopped, message: 'stop result' } },
    start: async () => { calls.push('start'); return { ok: started, message: 'start result' } }
  }
  new Function('require', 'exports', restartJs)(
    (id) => id === './env' ? { getInstallRoot: () => '/dsh' } : proc, exports
  )
  return { restart: exports.restartDsh, calls }
}

test('restart waits for a verified exit before starting and never promises plugin readiness', async () => {
  const good = restartFixture()
  assert.deepEqual(await good.restart(), { ok: true, message: '已检测到 DSH 进程；插件加载尚未验证' })
  assert.deepEqual(good.calls, ['stop', 'start'])
  const blocked = restartFixture({ stopped: false })
  assert.deepEqual(await blocked.restart(), { ok: false, message: 'stop result' })
  assert.deepEqual(blocked.calls, ['stop'])
  const changed = restartFixture({ changedPath: true })
  assert.equal((await changed.restart()).ok, false)
  assert.deepEqual(changed.calls, ['stop'])
  const failed = restartFixture({ started: false })
  assert.deepEqual(await failed.restart(), { ok: false, message: 'start result' })
})

const controlSource = readFileSync(new URL('../src/renderer/src/components/DshControl.tsx', import.meta.url), 'utf8')
const controlJs = ts.transpileModule(controlSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
}).outputText

test('status-bar restart uses the shared action and refreshes, but stays disabled if state is unknown or busy', async () => {
  const trace = []
  const exports = {}
  const render = (type, props) => ({ type, props })
  let op = null
  new Function('require', 'exports', controlJs)((id) => {
    if (id === 'react/jsx-runtime') return { jsx: render, jsxs: render }
    if (id === 'react') return { useState: () => [null, () => {}] }
    if (id === '../lib/store') return {
      useConsole: () => ({ state: { op }, actions: { restartDsh: async () => { trace.push('restart') } } })
    }
    if (id === 'lucide-react') return {}
    throw Error(id)
  }, exports)
  function button(phase, running) {
    const view = { phase, status: { running, pids: [] }, reload: async () => { trace.push('read') } }
    return exports.DshControl({ view }).props.children[1].props.children[1]
  }
  assert.equal(button('ready', true).props.disabled, false)
  button('ready', true).props.onClick()
  await flush()
  assert.deepEqual(trace, ['restart', 'read'])
  assert.equal(button('error', false).props.disabled, true)
  assert.equal(button('ready', false).props.disabled, true)
  op = { kind: 'update' }
  assert.equal(button('ready', true).props.disabled, true)
})

function encodedScript({ file, args }) {
  assert.equal(file, 'powershell.exe')
  assert.equal(args[2], '-EncodedCommand')
  return Buffer.from(args[3], 'base64').toString('utf16le')
}

test('property: child launch excludes Electron switches regardless of environment key casing', () => {
  const flags = ['ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE', 'ELECTRON_FORCE_IS_PACKAGED', 'ELECTRON_ENABLE_LOGGING']
  for (let mask = 0; mask < 16; mask++) for (const lowercase of [true, false]) {
    const env = { PATH: 'sample', ELECTRON_OTHER: 'keep' }
    flags.forEach((key, i) => { if (mask & (1 << i)) env[lowercase ? key.toLowerCase() : key] = '1' })
    const child = fixture(Object.freeze(env)).childEnvForDsh({ DEMO: 'ok' })
    assert.deepEqual(child, { PATH: 'sample', ELECTRON_OTHER: 'keep', DEMO: 'ok' })
  }
})

test('property: a path with spaces, Unicode or apostrophes stays one quoted installation', async () => {
  for (const segment of ['DSH', 'DSH Tools', '工具', "O'Brien"]) for (const root of ['/local', 'C:/Program Files']) {
    const f = fixture()
    const directory = join(root, segment)
    f.setInstallRoot(directory)
    f.steps.push({ code: 0, out: '"Harness.exe","44","Console","1","32 K"\r\n' }, { code: 0, out: '' })
    assert.equal((await f.stop()).ok, true)
    const expected = join(directory, 'Harness.exe').replaceAll("'", "''")
    assert.ok(encodedScript(f.captured[1]).includes("$expected = [IO.Path]::GetFullPath('" + expected + "')"))
  }
})

test('same-named candidate from another installation is excluded from managed stop', async () => {
  const f = fixture()
  f.steps.push(
    { code: 0, out: '"Harness.exe","44","Console","1","32 K"\r\n' },
    { code: 0, out: '' }
  )
  const result = await f.stop()
  assert.equal(result.ok, true)
  assert.equal(result.status.running, false)
  assert.deepEqual(result.status.pids, [])
  const script = encodedScript(f.captured[1])
  assert.ok(script.includes(`$expected = [IO.Path]::GetFullPath('${join('/dsh', 'Harness.exe')}')`))
  assert.ok(script.indexOf('$item.Handle') < script.indexOf('$item.MainModule.FileName'))
  assert.ok(script.indexOf('OrdinalIgnoreCase') < script.indexOf('$item.Kill()'))
  assert.match(script, /if \(\$terminate -and \$candidate -in @\([\d,]+\)\) \{ exit 1 \}/)
  assert.equal(f.captured.some(({ file }) => /taskkill/i.test(file)), false)
})

test('unreadable path prevents a verified stop and never falls back to killing by name or PID', async () => {
  const f = fixture()
  f.steps.push(
    { code: 0, out: '"Harness.exe","44","Console","1","32 K"\r\n' },
    { code: 1, out: '' }
  )
  const result = await f.stop()
  assert.equal(result.ok, false)
  assert.match(result.status.probeError, /无法核实 DSH 进程路径/)
  assert.equal(f.captured.length, 2)
})

test('path-verified results cannot claim unmatched output PIDs', async () => {
  const f = fixture()
  f.steps.push(
    { code: 0, out: '"Harness.exe","44","Console","1","32 K"\r\n' },
    { code: 0, out: '99\r\n' }
  )
  assert.equal((await f.stop()).ok, false)
  assert.equal(f.captured.length, 2)
})

test('changing the installation during candidate discovery cancels before termination', async () => {
  const f = fixture()
  const blocked = {}
  f.steps.push({ code: 0, out: '"Harness.exe","44","Console","1","32 K"\r\n', blocked })
  const pending = f.stop()
  f.setInstallRoot('/other')
  blocked.resolve()
  const result = await pending
  assert.equal(result.ok, false)
  assert.match(result.status.probeError, /安装位置已变化/)
  assert.equal(f.captured.length, 1)
})
