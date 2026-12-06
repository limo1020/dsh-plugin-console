#!/usr/bin/env node
/* =============================================================================
 * scripts/_test-nethealth.cjs —— engine/nethealth.ts 的离线自测（不联网）
 *
 * 跑法（在工程根）：
 *   node scripts/_test-nethealth.cjs
 *
 * 做什么：
 *   1. 用 tsc 把 src/main/engine/nethealth.ts 单独编到 .tmp-nethealth（commonjs）；
 *   2. 用 Module._load 钩子把 './settings' 与 './proxy' 换成内存 mock，
 *      所以 **testProxy 永远是本地函数，一个网络请求都不会发**；
 *   3. 跑断言；结束删掉 .tmp-nethealth（设 NETHEALTH_KEEP_TMP=1 可保留）。
 *
 * 注意：node v22 的 .cjs 里没有 top-level await，全部包在 async IIFE 里。
 * ========================================================================== */

'use strict'

const Module = require('node:module')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const TMP = path.join(ROOT, '.tmp-nethealth')
const TARGET = path.join(TMP, 'main', 'engine', 'nethealth.js')
const SRC = path.join(ROOT, 'src', 'main', 'engine', 'nethealth.ts')
const TSC = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
const KEEP = process.env.NETHEALTH_KEEP_TMP === '1'

/* ------------------------------------------------------------------ *
 * 断言与输出
 * ------------------------------------------------------------------ */

let passed = 0
const failures = []

function ok(cond, msg) {
  if (cond) {
    passed++
    console.log('  PASS  ' + msg)
  } else {
    failures.push(msg)
    console.log('  FAIL  ' + msg)
  }
}

function eq(actual, expected, msg) {
  ok(actual === expected, msg + '  (期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(actual) + ')')
}

function section(name) {
  console.log('')
  console.log('── ' + name + ' ──')
}

/* ------------------------------------------------------------------ *
 * mock：settings 与 proxy（都在内存里，proxy.testProxy 绝不联网）
 * ------------------------------------------------------------------ */

const settingsState = {
  proxy: null,
  cbs: new Set()
}

const settingsMock = {
  get() {
    return { proxy: settingsState.proxy }
  },
  onChange(cb) {
    settingsState.cbs.add(cb)
    return () => settingsState.cbs.delete(cb)
  }
}

/** 模拟「用户在设置里改了代理」：改值 + 触发 nethealth 订阅的设置回调 */
function setConfiguredProxy(p) {
  settingsState.proxy = p
  for (const cb of Array.from(settingsState.cbs)) {
    try {
      cb({ proxy: p })
    } catch {
      /* 忽略 */
    }
  }
}

const proxyState = {
  calls: 0,
  lastTarget: null,
  impl: async () => ({ ok: true, target: 'registry.npmjs.org', latencyMs: 12, totalMs: 20, status: 404, error: null })
}

const proxyMock = {
  normalizeProxy(s) {
    return typeof s === 'string' ? s.trim() : ''
  },
  testProxy(input) {
    proxyState.calls++
    proxyState.lastTarget = input
    return proxyState.impl(input)
  }
}

const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  const from = parent && parent.filename ? parent.filename.replace(/\\/g, '/') : ''
  if (from.endsWith('/main/engine/nethealth.js')) {
    if (request === './settings') return settingsMock
    if (request === './proxy') return proxyMock
  }
  return origLoad.apply(this, arguments)
}

/* ------------------------------------------------------------------ *
 * 编译
 * ------------------------------------------------------------------ */

console.log('== nethealth 离线自测（不联网） ==')
console.log('工程根：' + ROOT)

if (!fs.existsSync(TSC)) {
  console.log('找不到 typescript：' + TSC)
  process.exit(1)
}

fs.rmSync(TMP, { recursive: true, force: true })
console.log('')
console.log('── 编译 ──')
try {
  execFileSync(
    process.execPath,
    [TSC, SRC, '--outDir', TMP, '--module', 'commonjs', '--target', 'es2022', '--moduleResolution', 'node', '--skipLibCheck'],
    { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' }
  )
  console.log('  tsc 编译完成 → ' + path.relative(ROOT, TARGET))
} catch (e) {
  console.log('  tsc 编译失败：')
  console.log(typeof e.stdout === 'string' ? e.stdout : String(e))
  if (typeof e.stderr === 'string' && e.stderr) console.log(e.stderr)
  process.exit(1)
}

if (!fs.existsSync(TARGET)) {
  console.log('  找不到编译产物：' + TARGET)
  process.exit(1)
}

/* ------------------------------------------------------------------ *
 * 主流程
 * ------------------------------------------------------------------ */

;(async () => {
  const nh = require(TARGET)

  section('导出面')
  for (const name of [
    'snapshot',
    'effectiveProxy',
    'onChange',
    'probeNow',
    'setAutoFallback',
    'ensureHealthy',
    'startWatch',
    'stopWatch',
    'reset',
    'needsProbe',
    'debugState'
  ]) {
    eq(typeof nh[name], 'function', '导出函数 ' + name + '()')
  }
  eq(nh.PROBE_TTL_MS, 60000, 'PROBE_TTL_MS === 60000')
  eq(nh.DEFAULT_WATCH_INTERVAL_MS, 300000, 'DEFAULT_WATCH_INTERVAL_MS === 300000')
  eq(nh.DEFAULT_AUTO_FALLBACK, true, 'DEFAULT_AUTO_FALLBACK === true')

  /* ---------------- 1. 空代理 → direct ---------------- */
  section('1. 空代理 → mode === direct（不发任何请求）')
  nh.reset()
  setConfiguredProxy(null)
  const callsBefore = proxyState.calls
  let h = nh.snapshot()
  eq(h.mode, 'direct', '没配代理 → mode = direct')
  eq(h.effectiveProxy, null, '没配代理 → effectiveProxy = null')
  eq(h.configuredProxy, null, '没配代理 → configuredProxy = null')
  eq(h.fellBackAt, null, '没配代理 → fellBackAt = null（不算回退）')
  eq(nh.effectiveProxy(), null, 'effectiveProxy() === null')
  await nh.probeNow(true)
  await nh.ensureHealthy('selftest:direct')
  eq(proxyState.calls, callsBefore, '没配代理时 probeNow / ensureHealthy 都不调 testProxy')
  eq(nh.needsProbe(), false, '没配代理 → needsProbe() === false')

  /* ---------------- 2. 配了代理但没探过 → unknown ---------------- */
  section('2. 配了代理、还没探过 → mode === unknown')
  const PROXY = 'http://127.0.0.1:65535'
  setConfiguredProxy(PROXY)
  h = nh.snapshot()
  eq(h.mode, 'unknown', '配了代理没探过 → mode = unknown')
  eq(h.effectiveProxy, null, 'unknown → effectiveProxy = null（不许偷偷用代理，也不许偷偷直连）')
  eq(h.configuredProxy, PROXY, 'configuredProxy 原样保留')
  eq(h.lastProbe, null, 'lastProbe = null')
  eq(nh.needsProbe(), true, 'needsProbe() === true')

  /* ---------------- 3. 探活成功 → proxy ---------------- */
  section('3. 探活成功 → mode === proxy')
  proxyState.impl = async () => ({ ok: true, target: 'registry.npmjs.org', latencyMs: 12, totalMs: 20, status: 404, error: null })
  h = await nh.probeNow(true)
  eq(h.mode, 'proxy', 'ok → mode = proxy')
  eq(h.effectiveProxy, PROXY, 'effectiveProxy = configuredProxy')
  eq(h.lastProbe && h.lastProbe.ok, true, 'lastProbe.ok === true')
  eq(h.lastProbe && h.lastProbe.latencyMs, 12, 'lastProbe.latencyMs === 12')
  eq(h.lastProbe && h.lastProbe.status, 404, 'lastProbe.status === 404（404 算通）')
  eq(h.lastProbe && h.lastProbe.error, null, 'lastProbe.error === null')
  eq(h.fellBackAt, null, 'fellBackAt 仍为 null')
  eq(proxyState.lastTarget, PROXY, 'testProxy 收到的是配置里的代理地址')
  eq(nh.debugState().lastProbedFor, PROXY, 'debugState().lastProbedFor === ' + PROXY)

  /* ---------------- 4. 缓存：TTL 内 ensureHealthy 不发请求 ---------------- */
  section('4. 60 秒缓存：TTL 内 ensureHealthy 不发网络请求')
  const c1 = proxyState.calls
  h = await nh.ensureHealthy('selftest:cache')
  eq(proxyState.calls, c1, '缓存未过期 → ensureHealthy 零请求')
  eq(nh.debugState().lastEnsureReason, 'selftest:cache', 'reason 只写诊断字段')
  eq(h.mode, 'proxy', '缓存命中返回的仍是 proxy')
  await nh.probeNow()
  eq(proxyState.calls, c1, 'probeNow(false) 缓存未过期 → 零请求')

  /* ---------------- 5. 探活失败 + autoFallback=true → direct-fallback ---------------- */
  section('5. 探活失败 + autoFallback=true → direct-fallback（显式降级）')
  proxyState.impl = async () => ({
    ok: false,
    target: PROXY,
    latencyMs: null,
    totalMs: 8000,
    status: null,
    error: '代理拒绝连接（ECONNREFUSED）'
  })
  h = await nh.probeNow(true)
  eq(h.mode, 'direct-fallback', '失败 + 自动回退开 → mode = direct-fallback')
  eq(h.effectiveProxy, null, 'direct-fallback → effectiveProxy = null')
  eq(nh.effectiveProxy(), null, 'effectiveProxy() === null')
  eq(h.configuredProxy, PROXY, 'configuredProxy 不被改写（回退不改用户设置）')
  eq(typeof h.fellBackAt, 'number', 'fellBackAt 记下掉落时刻')
  eq(h.lastProbe && h.lastProbe.ok, false, 'lastProbe 照实记录失败')
  eq(h.lastProbe && h.lastProbe.error, '代理拒绝连接（ECONNREFUSED）', 'lastProbe.error 原样透传')
  const firstFellBackAt = h.fellBackAt
  await new Promise((r) => setTimeout(r, 15))
  h = await nh.probeNow(true)
  eq(h.mode, 'direct-fallback', '再次失败仍停在 direct-fallback')
  eq(h.fellBackAt, firstFellBackAt, '停在 direct-fallback 期间 fellBackAt 不被改写')

  /* ---------------- 6. setAutoFallback 开关 ---------------- */
  section('6. setAutoFallback 开关：当场用缓存的 lastProbe 重算，不发请求')
  const c2 = proxyState.calls
  nh.setAutoFallback(false)
  h = nh.snapshot()
  eq(h.autoFallback, false, 'autoFallback === false')
  eq(h.mode, 'proxy', '关掉自动回退 → 立刻回到 proxy（代理连不上，但没自动切）')
  eq(h.effectiveProxy, PROXY, 'effectiveProxy 恢复为 configuredProxy')
  eq(h.fellBackAt, null, '离开 direct-fallback → fellBackAt 清成 null')
  eq(h.lastProbe && h.lastProbe.ok, false, 'lastProbe 仍照实记录失败（UI 能显示「代理连不上，但没自动切」）')
  eq(proxyState.calls, c2, 'setAutoFallback 不发网络请求')

  nh.setAutoFallback(true)
  h = nh.snapshot()
  eq(h.autoFallback, true, 'autoFallback === true')
  eq(h.mode, 'direct-fallback', '重新打开 → 立刻掉回 direct-fallback')
  eq(h.effectiveProxy, null, 'effectiveProxy === null')
  eq(typeof h.fellBackAt, 'number', 'fellBackAt 重新记时刻')
  eq(proxyState.calls, c2, 'setAutoFallback 依然不发网络请求')

  /* ---------------- 7. 从 direct-fallback 恢复 ---------------- */
  section('7. 从 direct-fallback 恢复：下一次探活 ok → 回 proxy')
  proxyState.impl = async () => ({ ok: true, target: 'registry.npmjs.org', latencyMs: 8, totalMs: 15, status: 404, error: null })
  h = await nh.probeNow(true)
  eq(h.mode, 'proxy', '探活恢复 → mode = proxy')
  eq(h.fellBackAt, null, '恢复后 fellBackAt 清成 null')
  eq(h.effectiveProxy, PROXY, 'effectiveProxy 回到 configuredProxy')

  /* ---------------- 8. 并发去重 ---------------- */
  section('8. 并发去重：多个 probeNow 只发一次 testProxy')
  proxyState.impl = () =>
    new Promise((resolve) =>
      setTimeout(() => resolve({ ok: true, target: 'registry.npmjs.org', latencyMs: 5, totalMs: 9, status: 404, error: null }), 30)
    )
  const c3 = proxyState.calls
  const all = await Promise.all([nh.probeNow(true), nh.probeNow(true), nh.probeNow(true), nh.probeNow(true), nh.probeNow(true)])
  eq(proxyState.calls, c3 + 1, '5 个并发 probeNow → testProxy 只被调 1 次')
  eq(all.length, 5, '5 个调用都 resolve')
  ok(
    all.every((x) => x.mode === 'proxy'),
    '5 个调用拿到的快照一致（mode = proxy）'
  )
  eq(nh.debugState().probing, false, '探活结束后 in-flight 已清空')

  /* ---------------- 9. testProxy 抛错也不 reject ---------------- */
  section('9. testProxy 抛错：吞掉并记进 lastProbe.error，绝不 reject')
  proxyState.impl = async () => {
    throw new Error('boom: 模拟 testProxy 抛错')
  }
  let threw = false
  try {
    h = await nh.probeNow(true)
  } catch {
    threw = true
  }
  eq(threw, false, 'probeNow 没有 reject')
  eq(h.mode, 'direct-fallback', '抛错按失败处理 → direct-fallback')
  ok(
    typeof h.lastProbe.error === 'string' && h.lastProbe.error.indexOf('探活抛错：') === 0 && h.lastProbe.error.indexOf('boom') > 0,
    'lastProbe.error 带上「探活抛错：」前缀与原始消息'
  )

  /* ---------------- 10. 设置里清空代理 ---------------- */
  section('10. 设置里把代理清空 → direct（不是回退）')
  setConfiguredProxy(null)
  h = nh.snapshot()
  eq(h.mode, 'direct', '清空代理 → mode = direct')
  eq(h.fellBackAt, null, '清空代理 → fellBackAt = null')
  eq(h.effectiveProxy, null, 'effectiveProxy = null')

  /* ---------------- 11. onChange 订阅 / 退订 ---------------- */
  section('11. onChange：订阅能收到通知，退订后不再收到')
  nh.reset()
  setConfiguredProxy(PROXY)
  const seen = []
  const off = nh.onChange((x) => seen.push(x))
  eq(nh.debugState().listeners, 1, 'listeners === 1')

  proxyState.impl = async () => ({ ok: true, target: 'registry.npmjs.org', latencyMs: 3, totalMs: 6, status: 404, error: null })
  await nh.probeNow(true)
  ok(seen.length >= 1, '探活造成状态变化 → 回调被调用（收到 ' + seen.length + ' 次）')
  const last = seen[seen.length - 1]
  ok(last && typeof last === 'object' && last.mode === 'proxy', '回调拿到的快照 mode = proxy')
  ok(last && last.lastProbe !== null && typeof last.lastProbe.at === 'number', '回调拿到的是独立拷贝（lastProbe 有 at）')
  last.mode = 'MUTATED'
  eq(nh.snapshot().mode, 'proxy', '回调里改快照不会污染内部状态（深拷贝）')

  const countAtUnsub = seen.length
  off()
  off()
  eq(nh.debugState().listeners, 0, '退订后 listeners === 0（重复调 off 安全）')
  proxyState.impl = async () => ({
    ok: false,
    target: PROXY,
    latencyMs: null,
    totalMs: 8000,
    status: null,
    error: '模拟失败'
  })
  await nh.probeNow(true)
  eq(nh.snapshot().mode, 'direct-fallback', '退订后状态照常转移（direct-fallback）')
  eq(seen.length, countAtUnsub, '退订后回调不再收到任何通知')

  /* ---------------- 12. reset() 清空 ---------------- */
  section('12. reset() 清空探活记录与开关（不清订阅者）')
  const keep = nh.debugState().listeners
  nh.setAutoFallback(false)
  nh.reset()
  h = nh.snapshot()
  eq(h.lastProbe, null, 'reset 后 lastProbe = null')
  eq(h.fellBackAt, null, 'reset 后 fellBackAt = null')
  eq(h.autoFallback, true, 'reset 后 autoFallback 回默认值 true')
  eq(h.mode, 'unknown', 'reset 后（配了代理、未探过）mode = unknown')
  eq(h.effectiveProxy, null, 'reset 后 effectiveProxy = null')
  eq(nh.debugState().lastProbedFor, null, 'reset 后 lastProbedFor = null')
  eq(nh.debugState().lastEnsureReason, null, 'reset 后 lastEnsureReason = null')
  eq(nh.debugState().listeners, keep, 'reset 不清订阅者（listeners 保持 ' + keep + '）')
  setConfiguredProxy(null)
  eq(nh.snapshot().mode, 'direct', 'reset + 清空代理 → mode = direct')

  /* ---------------- 13. startWatch / stopWatch ---------------- */
  section('13. startWatch / stopWatch（定时器 unref，启动立刻探一次）')
  nh.reset()
  setConfiguredProxy(PROXY)
  proxyState.impl = async () => ({ ok: true, target: 'registry.npmjs.org', latencyMs: 4, totalMs: 8, status: 404, error: null })
  const c4 = proxyState.calls
  const stop = nh.startWatch(1000)
  eq(typeof stop, 'function', 'startWatch 返回停止函数')
  eq(nh.debugState().watching, true, 'watching === true')
  eq(nh.debugState().watchIntervalMs, 1000, 'watchIntervalMs === 1000')
  await new Promise((r) => setTimeout(r, 40))
  ok(proxyState.calls > c4, 'startWatch 立刻探了一次（testProxy 被调 ' + (proxyState.calls - c4) + ' 次）')
  eq(nh.snapshot().mode, 'proxy', '启动探活后 mode = proxy（不再是 unknown）')
  stop()
  eq(nh.debugState().watching, false, 'stop() 后 watching === false')
  eq(nh.debugState().watchIntervalMs, null, 'stop() 后 watchIntervalMs = null')
  const c5 = proxyState.calls
  await new Promise((r) => setTimeout(r, 1200))
  eq(proxyState.calls, c5, 'stop() 后不再有定时探活')
  nh.stopWatch()
  eq(nh.debugState().watching, false, '重复 stopWatch 是空操作')

  /* ---------------- 14. 代理地址变更让缓存失效 ---------------- */
  section('14. 设置里换代理端口 → 缓存立刻视为过期')
  proxyState.impl = async () => ({ ok: true, target: 'registry.npmjs.org', latencyMs: 4, totalMs: 8, status: 404, error: null })
  await nh.probeNow(true)
  eq(nh.needsProbe(), false, '刚探过 → needsProbe() === false')
  setConfiguredProxy('http://127.0.0.1:7890')
  eq(nh.needsProbe(), true, '换了代理地址 → needsProbe() === true')
  eq(nh.snapshot().configuredProxy, 'http://127.0.0.1:7890', 'configuredProxy 立刻跟上新值')
  const c6 = proxyState.calls
  await nh.ensureHealthy('selftest:switched')
  eq(proxyState.calls, c6 + 1, 'ensureHealthy 真的重新探了一次')
  eq(proxyState.lastTarget, 'http://127.0.0.1:7890', '探的是新地址')

  /* ---------------- 收尾 ---------------- */
  section('结果')
  console.log('  通过 ' + passed + ' 条，失败 ' + failures.length + ' 条')
  console.log('  testProxy 总调用次数（全部为内存 mock，零网络请求）：' + proxyState.calls)
  if (failures.length) {
    console.log('')
    console.log('失败清单：')
    for (const f of failures) console.log('  - ' + f)
  }
})()
  .catch((e) => {
    failures.push('自测脚本自身抛错：' + (e && e.stack ? e.stack : String(e)))
    console.log('')
    console.log('自测脚本自身抛错：')
    console.log(e && e.stack ? e.stack : String(e))
  })
  .finally(() => {
    Module._load = origLoad
    if (KEEP) {
      console.log('')
      console.log('保留临时目录：' + TMP)
    } else {
      fs.rmSync(TMP, { recursive: true, force: true })
      console.log('已删除临时目录：' + path.relative(ROOT, TMP))
    }
    process.exit(failures.length ? 1 : 0)
  })
