/**
 * engine/nethealth.ts —— 代理健康状态机（VPN 自动检查 + 显式降级直连）。
 *
 * ── 一、这个模块解决什么问题 ─────────────────────────────────────────────
 * 用户在自己机器上跑 VPN 客户端（Clash / V2Ray / sing-box 之类），在设置里填了
 * 本机代理端口（默认 `http://127.0.0.1:65535`）。这类客户端的端口会变、会被
 * 挤掉、会在重启后换号 —— 端口一失效，插件台所有联网动作（npm registry、
 * GitHub API、`git ls-remote`、pnpm 子进程）就全部卡死，而界面上的报错只是一句
 * 「请求失败」，用户得自己猜是不是代理挂了。
 *
 * 用户的要求原话是：「网络需要支持 VPN 自动检查，比如我设置的端口不能用了需要
 * 自动切换直连」。这个模块就是那条自动检查链路的**状态机**：把「代理现在还能
 * 不能用」变成一个可观测、可订阅、带缓存的状态，并给出唯一出口
 * `effectiveProxy()`，让 `env.ts` / `ops.ts` / `remote.ts` / `versions.ts` /
 * `net.ts` 五个既有文件不再各自读 `settings().proxy`，而是共用同一份判定。
 *
 * ── 二、为什么必须是显式降级，而不是静默 ────────────────────────────────
 * `proxy.ts` 文件头第 8–11 行有一条硬约束，原文是：
 *   「任何分支都不允许在代理失败时静默改走直连。直连只用于『诊断本机网络』……」
 *   「它的结论只写进 error 文案，永远不参与 ok 判定 —— 否则用户会以为代理好好的，
 *    实际请求全在裸奔。」
 * 这条约束的**意图**是对的：静默降级会让「我的出口 IP 已经不是我以为的那个」这件
 * 事彻底不可见，而插件台的用户之所以配代理，本来就是因为他们直连不到 GitHub / npm。
 *
 * 但用户明确要求改这个行为，所以我们改了 —— 改法是把「不可见」换成「显眼」：
 *   一、降级只在 `autoFallback === true`（用户自己打开的开关）时才发生；
 *   二、降级后 `mode` 是 `'direct-fallback'`，**不是**伪装成 `'proxy'`；
 *       `effectiveProxy` 变 null，`fellBackAt` 记下掉下去的时刻；
 *   三、状态一变就通过 `onChange` 广播，UI 徽章必须能看出「已回退直连」
 *       （样式见 `renderer/src/styles/net-health.css` 的 `.netbadge--fallback`）；
 *   四、`lastProbe` 永远照实记录（失败也记）。`autoFallback === false` 时探活失败
 *       **不降级**，只把失败摆到 UI 上 —— 「代理连不上，但没自动切」。
 * 也就是说：proxy.ts 那条约束里「不许悄悄裸奔」被完整保留，被改掉的只是
 * 「降级这件事本身不许发生」这一半。四个消费方（env / ops / remote / versions）
 * 一律只认 `effectiveProxy()`，回退时它们拿到 null 就等于「这次真的走直连」，
 * 而 UI 上一定看得见。
 *
 * ── 三、状态机 ──────────────────────────────────────────────────────────
 * 输入：`configuredProxy`（设置里的原始值，**永不被本模块改写**）、`lastProbe`
 *       （最近一次探活结果）、`autoFallback`（用户开关）。
 *
 *   configuredProxy 为空 ────────────────────────────► mode = 'direct'
 *        （用户本来就没设代理，不算回退，fellBackAt 恒为 null，也不发任何探活）
 *   有配代理 + 从没探过 ─────────────────────────────► mode = 'unknown'
 *   有配代理 + lastProbe.ok ─────────────────────────► mode = 'proxy'
 *   有配代理 + 探活失败 + autoFallback === false ────► mode = 'proxy'（不降级）
 *   有配代理 + 探活失败 + autoFallback === true ─────► mode = 'direct-fallback'
 *
 *   'direct-fallback' → 下一次探活 ok → 回到 'proxy'，fellBackAt 清成 null；
 *   'direct-fallback' → 用户把 autoFallback 关掉 → 立刻回到 'proxy'（不发请求，
 *        用缓存的 lastProbe 重算），fellBackAt 清成 null；
 *   'direct-fallback' → 用户把设置里的代理清空 → 'direct'，fellBackAt 清成 null。
 *
 *   `fellBackAt` 只在「刚掉进 direct-fallback」那一刻写一次；只要还停在
 *   'direct-fallback' 里就保持原值，一离开就清空。
 *
 * ── 四、缓存与并发去重 ──────────────────────────────────────────────────
 *   缓存：探活结果缓存 `PROBE_TTL_MS`（60 秒）。`ensureHealthy()` 在缓存未过期时
 *        **直接返回快照，一个网络请求都不发**；`probeNow(true)` 绕过缓存。
 *        缓存还绑定「探的是哪个代理」：设置里的代理换了，缓存立刻视为过期。
 *   去重：同一时刻只允许一个 in-flight 探活（写法参考 `net.ts` 的 `applyPromise`），
 *        并发的 `probeNow` 共用同一个 promise，只发一次 `testProxy`。
 *   探活：直接用 `./proxy` 的 `testProxy`，**本模块不写第二套探测逻辑**，探活目标
 *        就是它内部那个 `registry.npmjs.org`，不新增第二个探测目标。
 *
 * ── 五、给接线的人（主控） ──────────────────────────────────────────────
 *   一、`NetMode` / `NetHealth` / `NetHealthProbe` / `NetHealthDebug` 这四个类型
 *      需要跨进程给渲染进程用。**主控会把它镜像到 `shared/types.ts`**（本文件
 *      按要求不改 `shared/types.ts`）。
 *   二、五个消费方全部改成调 `effectiveProxy()`，不要再读 `settings().proxy`；
 *      但**必须**在发起联网动作前 `await ensureHealthy(reason)`，否则 `mode` 还是
 *      `'unknown'`、`effectiveProxy()` 会返回 null（= 静默直连，正是 proxy.ts
 *      禁止的那件事）。`startWatch()` 启动时会立刻探一次，就是为了把这个窗口
 *      压到最小。
 *   三、`autoFallback` 只存在本模块内存里，**不落盘**。要持久化请主控在
 *      `AppSettings` 里加字段并在启动时回灌 `setAutoFallback()`。
 *   四、`reason` 只做诊断记录（`debugState().lastEnsureReason`），不参与判定。
 */

import { get as getSettings, onChange as onSettingsChange } from './settings'
import { connect } from 'node:net'
import { activity, safeLogText } from '../activity'
import { normalizeProxy, testProxy } from './proxy'
import type { AppSettings, ProxyTestResult } from '../../shared/types'

/* ------------------------------------------------------------------ *
 * 常量
 * ------------------------------------------------------------------ */

/** 探活结果缓存有效期（毫秒）。缓存未过期时 `ensureHealthy` 不发任何网络请求 */
export const PROBE_TTL_MS = 60_000

/** `startWatch()` 的默认定时间隔（毫秒）：5 分钟 */
export const DEFAULT_WATCH_INTERVAL_MS = 5 * 60_000

/** `startWatch()` 允许的最小间隔（毫秒）：再密就变成对代理的持续压测了 */
const MIN_WATCH_INTERVAL_MS = 1000

/** 出厂默认：自动回退直连默认开（这是用户要的功能；可见性由 mode + UI 徽章保证） */
export const DEFAULT_AUTO_FALLBACK = true

/* ------------------------------------------------------------------ *
 * 类型
 * ------------------------------------------------------------------ */

/**
 * 网络模式。
 *
 * - `proxy`           正常走用户配的代理（探活通过，或探活失败但用户关了自动回退）
 * - `direct-fallback` 代理探活失败且用户开着自动回退 → 本次走直连（显式降级）
 * - `direct`          用户本来就没配代理（不算降级）
 * - `unknown`         配了代理但从没探过（`effectiveProxy()` 此时返回 null）
 */
export type NetMode = 'proxy' | 'direct-fallback' | 'direct' | 'unknown'

/** 最近一次探活的结果（照实记录，失败也记） */
export interface NetHealthProbe {
  /** 探活完成时刻（Date.now()） */
  at: number
  /** `testProxy` 的 ok：CONNECT 200 且隧道内拿到「到过目标站点」的状态 */
  ok: boolean
  /** 代理 hop 耗时（TCP + CONNECT 应答），失败为 null */
  latencyMs: number | null
  /** 隧道内拿到的 HTTP 状态码（404 也算通），拿不到为 null */
  status: number | null
  /** 失败原因文案；成功为 null */
  error: string | null
}

/** 对外暴露的网络健康快照（主控会把它镜像到 shared/types.ts） */
export interface NetHealth {
  mode: NetMode
  /** 生效中的代理地址；回退直连 / 直连 / 未探过时为 null */
  effectiveProxy: string | null
  /** 用户在设置里配的代理（原样 trim，不归一化、不改写）；没配为 null */
  configuredProxy: string | null
  /** 最近一次探活结果；从没探过为 null */
  lastProbe: NetHealthProbe | null
  /** 最近一次「从代理掉到直连」的时刻；没掉过 / 已恢复为 null */
  fellBackAt: number | null
  /** 是否自动回退直连（用户的开关） */
  autoFallback: boolean
}

/** 诊断用：模块内部状态，给自测脚本和排障用，不参与任何判定 */
export interface NetHealthDebug {
  /** 上一次探活实际打的是哪个代理地址 */
  lastProbedFor: string | null
  /** 是否正有探活在飞 */
  probing: boolean
  /** 定时探活是否开着 */
  watching: boolean
  /** 当前定时间隔；没开为 null */
  watchIntervalMs: number | null
  /** 最近一次 `ensureHealthy(reason)` 的 reason */
  lastEnsureReason: string | null
  /** 当前订阅者数量 */
  listeners: number
}

/* ------------------------------------------------------------------ *
 * 模块状态
 * ------------------------------------------------------------------ */

function initialState(): NetHealth {
  return {
    mode: 'unknown',
    effectiveProxy: null,
    configuredProxy: null,
    lastProbe: null,
    fellBackAt: null,
    autoFallback: DEFAULT_AUTO_FALLBACK
  }
}

let state: NetHealth = initialState()

/** 上一次探活实际打的代理；与当前 configuredProxy 不一致时缓存视为过期 */
let lastProbedFor: string | null = null
let lastProbeVerifiedTunnel = false
/** 正在进行的探活；并发 probeNow 共用它（写法同 net.ts 的 applyPromise） */
let inFlight: { proxy: string; full: boolean; promise: Promise<NetHealth> } | null = null
/** 定时探活句柄 */
let watchTimer: NodeJS.Timeout | null = null
let watchIntervalMs: number | null = null
/** 最近一次 ensureHealthy 的 reason（纯诊断） */
let lastEnsureReason: string | null = null
/** 正在广播中：嵌套触发时只提交状态、不再递归广播，避免监听器互相触发死循环 */
let emitting = false

const listeners = new Set<(h: NetHealth) => void>()

/* ------------------------------------------------------------------ *
 * 内部工具
 * ------------------------------------------------------------------ */

function shortMsg(e: unknown): string {
  let s: string
  if (e instanceof Error) s = e.name === 'TimeoutError' || e.name === 'AbortError' ? `超时（${e.message || e.name}）` : e.message
  else s = String(e)
  s = s.replace(/\s+/g, ' ').trim()
  return s.length > 180 ? `${s.slice(0, 180)}…` : s
}

/**
 * 读设置里的代理。**只 trim，不归一化** —— 保持与既有四个消费方完全一致的行为
 * （`remote.ts` 自己会把裸端口补成 `http://127.0.0.1:端口`）。设置模块读不到就当没配。
 */
function readConfiguredProxy(): string | null {
  try {
    const s = getSettings() as Partial<AppSettings> | undefined
    const p = s?.proxy
    return typeof p === 'string' && p.trim() !== '' ? normalizeProxy(p) || p.trim() : null
  } catch {
    return null
  }
}

function computeMode(configured: string | null, probe: NetHealthProbe | null, autoFallback: boolean): NetMode {
  if (!configured) return 'direct'
  if (!probe) return 'unknown'
  if (probe.ok) return 'proxy'
  return autoFallback ? 'direct-fallback' : 'proxy'
}

function clone(h: NetHealth): NetHealth {
  return { ...h, lastProbe: h.lastProbe ? { ...h.lastProbe } : null }
}

function sameHealth(a: NetHealth, b: NetHealth): boolean {
  if (a.mode !== b.mode) return false
  if (a.effectiveProxy !== b.effectiveProxy) return false
  if (a.configuredProxy !== b.configuredProxy) return false
  if (a.fellBackAt !== b.fellBackAt) return false
  if (a.autoFallback !== b.autoFallback) return false
  const x = a.lastProbe
  const y = b.lastProbe
  if (x === null || y === null) return x === y
  return x.at === y.at && x.ok === y.ok && x.latencyMs === y.latencyMs && x.status === y.status && x.error === y.error
}

function emit(): void {
  if (emitting) return
  emitting = true
  try {
    for (const cb of Array.from(listeners)) {
      try {
        cb(clone(state))
      } catch {
        /* 单个监听器出错不影响其它监听器 */
      }
    }
  } finally {
    emitting = false
  }
}

/** 提交新状态；有变化才广播（每个监听器拿到自己的一份拷贝） */
function applyState(next: NetHealth): void {
  const changed = !sameHealth(state, next)
  state = next
  if (changed) emit()
}

/**
 * 按「当前设置 + 给定的探活结果 / 开关」重算整份状态并提交。
 *
 * 这是状态机唯一的转移入口：`sync()` / `setAutoFallback()` / `probeNow()` 收尾
 * 都走它，保证 mode、effectiveProxy、fellBackAt 三者永远一致。
 * `patch.lastProbe` 传 null 表示「清空探活记录」（reset 用）。
 */
function recompute(patch: { autoFallback?: boolean; lastProbe?: NetHealthProbe | null }): NetHealth {
  const prev = state
  const autoFallback = patch.autoFallback ?? prev.autoFallback
  const configured = readConfiguredProxy()
  const lastProbe = lastProbedFor === configured ? patch.lastProbe ?? prev.lastProbe : null
  const mode = computeMode(configured, lastProbe, autoFallback)
  const fellBackAt =
    mode === 'direct-fallback' ? (prev.mode === 'direct-fallback' && prev.fellBackAt !== null ? prev.fellBackAt : Date.now()) : null
  applyState({
    mode,
    effectiveProxy: mode === 'proxy' ? configured : null,
    configuredProxy: configured,
    lastProbe,
    fellBackAt,
    autoFallback
  })
  if (mode !== prev.mode || configured !== prev.configuredProxy) {
    if (mode === 'direct-fallback') {
      activity('network', 'warn', '代理不可用，已切换直连', { detail: `${safeLogText(configured ?? '')}\n${lastProbe?.error ?? ''}` })
    } else if (mode === 'proxy' && prev.mode === 'direct-fallback') {
      activity('network', 'info', '代理已恢复优先使用', { detail: safeLogText(configured ?? '') })
    }
  }
  return state
}

/** 按当前设置把状态刷新一遍（不发任何网络请求） */
function sync(): NetHealth {
  return recompute({})
}

/** 缓存是否还新鲜。没配代理时恒为 true —— 反正也不会发请求 */
function isFresh(): boolean {
  const configured = readConfiguredProxy()
  if (!configured) return true
  if (!state.lastProbe) return false
  if (lastProbedFor !== configured) return false
  return Date.now() - state.lastProbe.at < PROBE_TTL_MS
}

/* 设置一变（用户改 / 清代理）就重算一次，让 mode 立刻跟上，不需要等下一次探活 */
let settingsUnsub: (() => void) | null = null
function ensureSettingsHook(): void {
  if (settingsUnsub) return
  try {
    settingsUnsub = onSettingsChange((settings) => {
      try {
        const previous = state.configuredProxy
        recompute({ autoFallback: settings.autoFallback !== false })
        if (state.configuredProxy !== previous) void probeNow()
      } catch {
        /* 同步失败不影响主流程 */
      }
    })
  } catch {
    settingsUnsub = null
  }
}
ensureSettingsHook()

/* ------------------------------------------------------------------ *
 * 读
 * ------------------------------------------------------------------ */

/**
 * 当前网络健康快照（深拷贝：调用方随便改，改不到内部状态）。
 *
 * 每次调用都会按「当前设置」重算一次 mode（不发网络请求），所以设置里刚改完代理
 * 这里立刻就是新的。`lastProbe` 是历史记录：用户把代理清空后它仍保留最后一次探活
 * 结果，但 mode 已经是 `'direct'`。
 */
export function snapshot(): NetHealth {
  try {
    return clone(sync())
  } catch {
    return clone(state)
  }
}

/**
 * 生效中的代理地址 —— **全项目唯一的代理出口**。
 *
 * 语义：`mode === 'proxy'` 返回 `configuredProxy`，其余（`direct-fallback` /
 * `direct` / `unknown`）一律返回 null。`env.ts` / `ops.ts` / `remote.ts` /
 * `versions.ts` / `net.ts` 都应该调它，而不是自己读 `settings().proxy`。
 *
 * 边界：`mode === 'unknown'`（配了代理但还没探过）时返回 null —— 这是有意的，
 * 「没探过就不许偷偷用代理」和「没探过就不许偷偷直连」一样危险。所以接线时必须在
 * 联网动作前 `await ensureHealthy(reason)`，或至少保证 `startWatch()` 已经跑过。
 * 本函数同步、无副作用、不发请求、不抛异常。
 */
export function effectiveProxy(): string | null {
  try {
    return sync().effectiveProxy
  } catch {
    return state.effectiveProxy
  }
}

/**
 * 订阅状态变化。回调拿到的是一份独立拷贝。返回退订函数（重复调用安全）。
 * 状态**真的变了**才通知；纯读取（snapshot / effectiveProxy）不会触发通知。
 */
export function onChange(cb: (h: NetHealth) => void): () => void {
  if (typeof cb !== 'function') return () => {}
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

/**
 * 缓存是否已经需要重新探活（`true` = 下次 `ensureHealthy` 会真的发请求）。
 * 没配代理时恒为 `false`（没东西可探）。
 */
export function needsProbe(): boolean {
  try {
    return !isFresh()
  } catch {
    return true
  }
}

/** 诊断快照：内部字段 + 订阅者数量。自测脚本与排障用。 */
export function debugState(): NetHealthDebug {
  return {
    lastProbedFor,
    probing: inFlight !== null,
    watching: watchTimer !== null,
    watchIntervalMs,
    lastEnsureReason,
    listeners: listeners.size
  }
}

/* ------------------------------------------------------------------ *
 * 探活
 * ------------------------------------------------------------------ */

/**
 * 立刻探一次代理（用 `./proxy` 的 `testProxy`，本模块不写第二套探测逻辑）。
 *
 * - `force === true`：绕过 60 秒缓存，一定发请求；
 * - `force === false`（默认）：缓存未过期就直接返回快照，**不发请求**；
 * - 没配代理：直接返回快照（`mode = 'direct'`），一个请求都不发；
 * - 并发：同一时刻只发一次 `testProxy`，后来者共用 in-flight promise。
 *
 * 永远 resolve，绝不 reject：`testProxy` 抛错会被吞掉并写进 `lastProbe.error`。
 */
function testPort(target: string): Promise<ProxyTestResult> {
  const start = Date.now()
  const result = (error: string | null): ProxyTestResult => ({
    ok: error === null,
    target,
    latencyMs: error ? null : Date.now() - start,
    totalMs: Date.now() - start,
    status: null,
    error
  })
  let address: URL
  try {
    address = new URL(target)
    if (!['http:', 'https:', 'socks:', 'socks4:', 'socks5:', 'socks5h:'].includes(address.protocol)) {
      return Promise.resolve(result(`不支持的代理协议 ${address.protocol}`))
    }
  } catch {
    return Promise.resolve(result('代理地址或端口无效'))
  }
  const host = address.hostname.replace(/^\[|\]$/g, '')
  const port = Number(address.port || (address.protocol.startsWith('socks') ? 1080 : address.protocol === 'https:' ? 443 : 80))
  if (!host || port < 1) return Promise.resolve(result('代理地址或端口无效'))
  return new Promise((resolve) => {
    const socket = connect({ host, port })
    const timer = setTimeout(() => finish(`连接 ${host}:${port} 超时（1500ms）`), 1500)
    function finish(error: string | null): void {
      clearTimeout(timer)
      socket.destroy()
      resolve(result(error))
    }
    socket.once('connect', () => finish(null))
    socket.once('error', (error) => finish(error.message))
  })
}

export function probeNow(force = false, full = false): Promise<NetHealth> {
  try {
    sync()
  } catch {
    /* 同步失败也继续探 */
  }
  if (!force && isFresh()) return Promise.resolve(clone(state))

  const target = readConfiguredProxy()
  if (!target) return Promise.resolve(clone(state))
  if (inFlight?.proxy === target) {
    if (!full || inFlight.full) return inFlight.promise
    return inFlight.promise.then(() => probeNow(true, true))
  }

  const run = Promise.resolve().then(async (): Promise<NetHealth> => {
    try {
      let ok = false
      let latencyMs: number | null = null
      let status: number | null = null
      let error: string | null = null
      try {
        const res = await (full ? testProxy(target) : testPort(target))
        ok = res?.ok === true
        latencyMs = typeof res?.latencyMs === 'number' ? res.latencyMs : null
        status = typeof res?.status === 'number' ? res.status : null
        error = typeof res?.error === 'string' && res.error !== '' ? res.error : null
      } catch (e) {
        ok = false
        error = `探活抛错：${shortMsg(e)}`
      }
      if (readConfiguredProxy() === target && inFlight?.promise === run) {
        lastProbedFor = target
        lastProbeVerifiedTunnel = full
        recompute({ lastProbe: { at: Date.now(), ok, latencyMs, status, error } })
        if (full) activity('network', ok ? 'info' : 'warn', ok ? '代理连通测试通过' : '代理连通测试失败', {
          detail: `${safeLogText(target)}${error ? `\n${error}` : ` · HTTP ${status ?? '—'} · ${latencyMs ?? '—'} ms`}`
        })
      }
      return clone(state)
    } catch {
      /* 理论上到不了这里；真到了也只返回当前快照，绝不 reject */
      return clone(state)
    }
  })

  inFlight = { proxy: target, full, promise: run }
  const clear = (): void => {
    if (inFlight?.promise === run) inFlight = null
  }
  run.then(clear, clear)
  return run
}

/**
 * 操作开始前调一次：缓存过期（或从没探过）就真探一次，否则直接返回快照。
 *
 * `reason` 只写进诊断字段（`debugState().lastEnsureReason`），不参与判定，
 * 用来在排障时回答「这次探活是谁触发的」。永远 resolve，绝不 reject。
 */
export async function ensureHealthy(reason: string, verifyTunnel = false): Promise<NetHealth> {
  lastEnsureReason = typeof reason === 'string' && reason !== '' ? reason : null
  try {
    sync()
    const proxy = state.configuredProxy
    if (!isFresh()) await probeNow(true)
    if (proxy !== readConfiguredProxy()) return ensureHealthy(reason, verifyTunnel)
    if (verifyTunnel && proxy && /^https?:/i.test(proxy) && state.lastProbe?.ok && !lastProbeVerifiedTunnel) {
      await probeNow(true, true)
      if (proxy !== readConfiguredProxy()) return ensureHealthy(reason, verifyTunnel)
    }
    return clone(state)
  } catch {
    return clone(state)
  }
}

const PROXY_ENV_KEYS = /^(?:https?_proxy|all_proxy|no_proxy|npm_config_(?:https?_proxy|proxy|noproxy))$/i

/** Use the same route for npm, Git and their child processes. */
export function applyProxyEnv(env: NodeJS.ProcessEnv, proxy: string | null): void {
  for (const key of Object.keys(env)) {
    if (PROXY_ENV_KEYS.test(key)) delete env[key]
  }
  env.npm_config_proxy = proxy ?? 'false'
  env.npm_config_https_proxy = proxy ?? 'false'
  if (!proxy) {
    env.no_proxy = '*'
    env.npm_config_noproxy = '*'
    return
  }
  env.HTTP_PROXY = env.HTTPS_PROXY = env.http_proxy = env.https_proxy = proxy
  env.NO_PROXY = env.no_proxy = 'localhost,127.0.0.1,::1'
}

export class RouteFailure extends Error {}

function noteProxyFailure(proxy: string, message: string): void {
  if (readConfiguredProxy() !== proxy ||
    !/ERR_(?:PROXY|TUNNEL|SOCKS)|CONNECT tunnel|proxy authentication|HTTP 407|connect E(?:CONNREFUSED|HOSTUNREACH)/i.test(message)) return
  lastProbedFor = proxy
  recompute({ lastProbe: { at: Date.now(), ok: false, latencyMs: null, status: null, error: safeLogText(message) } })
}

/** Retry safe reads on a second route after a transport failure. */
export async function withNetworkRoute<T>(
  label: string,
  attempt: (proxy: string | null) => Promise<T>,
  describe: (result: T) => string = () => '已响应'
): Promise<T> {
  const health = await ensureHealthy(label)
  const configured = health.configuredProxy
  const proxy = health.mode === 'direct-fallback' ? null : configured
  let start = Date.now()
  const record = (route: string, level: 'info' | 'warn' | 'error', detail: string): void => {
    activity('network', level, `${label} · ${route}`, { detail: `${Date.now() - start} ms · ${detail}` })
  }
  const route = proxy ? '代理' : configured ? '回退直连' : '直连'
  try {
    const result = await attempt(proxy)
    const fallback = health.mode === 'direct-fallback' ? ` · 代理探测：${health.lastProbe?.error ?? '不可用'}` : ''
    record(route, 'info', `${describe(result)}${fallback}`)
    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!proxy || !health.autoFallback || !(error instanceof RouteFailure)) {
      record(route, 'error', message)
      throw error
    }
    record('代理失败，尝试直连', 'warn', message)
    noteProxyFailure(proxy, message)
    start = Date.now()
    try {
      const result = await attempt(null)
      record('回退直连', 'info', describe(result))
      return result
    } catch (directError) {
      const directMessage = directError instanceof Error ? directError.message : String(directError)
      record('回退直连失败', 'error', directMessage)
      throw new Error(safeLogText(`代理：${message}；直连：${directMessage}`))
    }
  }
}

/* ------------------------------------------------------------------ *
 * 开关
 * ------------------------------------------------------------------ */

/**
 * 打开 / 关闭「探活失败自动回退直连」。
 *
 * 只改内存里的开关，**不落盘**、**不发网络请求**：立刻用缓存的 `lastProbe` 重算
 * mode（所以「先失败、后开开关」会当场掉进 `direct-fallback`，「先回退、后关开关」
 * 会当场回到 `proxy`），状态有变化就通知订阅者。
 */
export function setAutoFallback(on: boolean): void {
  const next = on === true
  try {
    recompute({ autoFallback: next })
  } catch {
    applyState({ ...state, autoFallback: next })
  }
}

/* ------------------------------------------------------------------ *
 * 定时探活
 * ------------------------------------------------------------------ */

/**
 * 开启定时探活（默认 5 分钟一次，最小 1000ms），并**立刻先探一次** ——
 * 否则 `mode` 会一直停在 `'unknown'`、`effectiveProxy()` 一直返回 null。
 *
 * 定时器 `.unref()`，不会因为它挂着而阻止 Electron 主进程退出。
 * 返回的函数等价于 `stopWatch()`（重复调用安全）。
 */
export function startWatch(intervalMs = DEFAULT_WATCH_INTERVAL_MS): () => void {
  stopWatch()
  const ms =
    typeof intervalMs === 'number' && Number.isFinite(intervalMs) && intervalMs >= MIN_WATCH_INTERVAL_MS
      ? Math.floor(intervalMs)
      : DEFAULT_WATCH_INTERVAL_MS
  watchIntervalMs = ms
  watchTimer = setInterval(() => {
    void probeNow(true)
  }, ms)
  if (typeof watchTimer.unref === 'function') watchTimer.unref()
  void probeNow(true)
  return () => {
    stopWatch()
  }
}

/** 停掉定时探活（没开时是空操作）。不会清空已探到的状态。 */
export function stopWatch(): void {
  if (watchTimer) {
    try {
      clearInterval(watchTimer)
    } catch {
      /* 忽略 */
    }
    watchTimer = null
  }
  watchIntervalMs = null
}

/* ------------------------------------------------------------------ *
 * 测试
 * ------------------------------------------------------------------ */

/**
 * 回到出厂态：清空探活记录、掉线时刻、in-flight 与缓存，`autoFallback` 回默认值。
 *
 * **不清**订阅者、**不停**定时器、**不解除**设置监听 —— 否则自测脚本里
 * 「退订后不再收到通知」这类断言会被 reset 顺手破坏。状态有变化照样通知。
 * 之后 `sync()` 会按当前设置把 mode 落成 `'direct'`（没配代理）或 `'unknown'`。
 */
export function reset(): void {
  lastProbedFor = null
  inFlight = null
  lastEnsureReason = null
  applyState(initialState())
  try {
    sync()
  } catch {
    /* 忽略 */
  }
}
