/**
 * ops.ts —— 操作编排层（安装 / 卸载 / 更新 / 停用 / 启用 / 修复）。
 *
 * 设计原则：
 *   一、`runOp` 是唯一出口，任何异常都被吃成 `ok:false` + 中文 message，绝不外抛；
 *   二、「装了什么」(dependencies) 与「加载什么」(dsh.profile.bundles) 分开维护：
 *       pnpm 负责写 dependencies，我们负责把声明了 dsh 字段的包补进 bundles；
 *   三、停用 = 只从 bundles 移出并把原下标记进 console state（不动 cordis.patch.yml）；
 *   四、每个分支都必须给出 changes[]，UI 靠它渲染 diff。
 */

import { existsSync, lstatSync, readlinkSync, realpathSync, unlinkSync } from 'node:fs'
import path from 'node:path'

import type {
  InstallPreview,
  ManifestEntry,
  OpChange,
  OpKind,
  OpLogLine,
  OpProgress,
  OpRequest,
  OpResult,
  ParsedSpec,
  PluginRecord,
  PluginUpdateOutcome,
  RegistryPackument
} from '../../shared/types'

import * as env from './env'
import * as settings from './settings'
import * as spec from './spec'
import * as net from './net'
import * as inventory from './inventory'
import * as state from './state'
import * as pnpm from './pnpm'
import * as dshpm from './dshpm'
import * as profileYaml from './profileYaml'
import * as updates from './updates'
import * as manifest from './manifest'
import { planManifestLoadSync } from './manifest-sync'
import { exactVersion, isBuildWarning, npmPreviewVersion, targetSatisfied, toSnapshot } from './operation-result'
import { runPluginUpdate } from './plugin-update'
import { hasQueuedDependency, matchesQueueDirectory } from './queued-install-guard'
import { readUpdateHolds, setUpdateHold } from './update-holds'
import { executeRollback, readRollbackPoints, rollbackBatch, saveRollbackPoints } from './plugin-rollback'
import { uninstallOrder } from './uninstall-order'
import { latestGitTag } from './remote'
import { ensureHealthy } from './nethealth'
import { safeLogText } from '../activity'
import { addBundle, backupProfilePkg, bundleIndexOf, getBundles, hasDependency, readProfilePkg, removeBundle, setBundles } from './bundles'

/* ------------------------------------------------------------------ *
 * 类型 / 常量
 * ------------------------------------------------------------------ */

export interface OpHooks {
  opId?: string
  onLog?: (line: OpLogLine) => void
  onProgress?: (progress: OpProgress) => void
}

interface Ctx {
  opId: string
  kind: OpKind
  profileDir: string
  installRoot: string | null
  profile: string
  startedAt: number
  changes: OpChange[]
  lines: string[]
  failed: boolean
  cached: PluginRecord[] | null
  progress?: OpProgress
  lastProgressAt: number
}

/** 官方内置包前缀：随 runtime 发布，不允许卸载 */
const OFFICIAL_PREFIX = '@deepseek-ai/'

/** 正在跑的操作（供 cancelOp） */
const active = new Map<string, AbortController>()
const writingProfiles = new Set<string>()
const cancelled = new Set<string>()

let opSeq = 0


/** Latch cancellation immediately, including before a subprocess exists. */
export function cancelOp(opId: string): boolean {
  const controller = active.get(opId)
  if (!controller) return false
  cancelled.add(opId)
  controller.abort(new Error('操作已取消'))
  pnpm.killOp(opId)
  dshpm.abortOfficial(opId)
  return true
}

/* ------------------------------------------------------------------ *
 * 工具：日志 / 结果
 * ------------------------------------------------------------------ */

function newOpId(hooks?: OpHooks): string {
  if (hooks?.opId && typeof hooks.opId === 'string' && hooks.opId.trim() !== '') return hooks.opId
  opSeq += 1
  return `op-${Date.now()}-${opSeq.toString(36)}${Math.random().toString(36).slice(2, 7)}`
}

function emit(ctx: Ctx, hooks: OpHooks | undefined, channel: OpLogLine['channel'], text: string): void {
  const clean = safeLogText(text == null ? '' : String(text)).slice(0, 2000)
  if (ctx.lines.length >= 1000) ctx.lines.splice(0, 100)
  ctx.lines.push(clean)
  try {
    hooks?.onLog?.({ opId: ctx.opId, at: Date.now(), channel, text: clean })
  } catch {
    /* 回调异常不影响操作 */
  }
}

function logSystem(ctx: Ctx, hooks: OpHooks | undefined, text: string): void {
  emit(ctx, hooks, 'system', text)
}

function logStd(ctx: Ctx, hooks: OpHooks | undefined, text: string, channel: 'stdout' | 'stderr'): void {
  emit(ctx, hooks, channel, text)
  if (ctx.progress?.phase !== 'installing' || Date.now() - ctx.lastProgressAt < 150) return
  const counts: NonNullable<OpProgress['counts']> = {}
  for (const [, key, value] of text.matchAll(/\b(resolved|reused|downloaded|added)\s+(\d+)/g)) {
    counts[key as keyof typeof counts] = Number(value)
  }
  if (Object.keys(counts).length) sendProgress(ctx, hooks, { ...ctx.progress, counts: { ...ctx.progress.counts, ...counts } })
}

function sendProgress(ctx: Ctx, hooks: OpHooks | undefined, progress: OpProgress): void {
  ctx.progress = progress
  ctx.lastProgressAt = Date.now()
  hooks?.onProgress?.(progress)
}

function progressPhase(ctx: Ctx, hooks: OpHooks | undefined, phase: OpProgress['phase'], packages = ctx.progress?.packages): void {
  sendProgress(ctx, hooks, { opId: ctx.opId, phase, packages })
}

function addChange(ctx: Ctx, change: OpChange): void {
  /* 同一个包同名同动作只留最后一次，避免 UI 重复 */
  const key = `${change.name}::${change.action}`
  const idx = ctx.changes.findIndex((c) => `${c.name}::${c.action}` === key)
  if (idx >= 0) {
    ctx.changes[idx] = change
    return
  }
  ctx.changes.push(change)
}

function fail(ctx: Ctx, hooks: OpHooks | undefined, message: string, code: number | null = null): OpResult {
  ctx.failed = true
  logSystem(ctx, hooks, message)
  return finish(ctx, hooks, { ok: false, code, message, restartRequired: false })
}

interface FinishOpts {
  ok: boolean
  message: string
  code?: number | null
  restartRequired?: boolean
  /** 部分成功（见 OpResult.partial）：界面按「部分完成」报，不当整片红 */
  partial?: boolean
  updateOutcomes?: PluginUpdateOutcome[]
}

function finish(ctx: Ctx, _hooks: OpHooks | undefined, opts: FinishOpts): OpResult {
  return {
    opId: ctx.opId,
    kind: ctx.kind,
    profile: ctx.profile,
    ok: opts.ok,
    code: typeof opts.code === 'number' || opts.code === null ? opts.code : null,
    startedAt: ctx.startedAt,
    endedAt: Date.now(),
    changes: ctx.changes.slice(),
    message: opts.message,
    restartRequired: opts.restartRequired === true,
    ...(opts.partial === true ? { partial: true } : {}),
    ...(opts.updateOutcomes ? { updateOutcomes: opts.updateOutcomes } : {}),
    log: ctx.lines.join('\n')
  }
}

/* ------------------------------------------------------------------ *
 * 工具：settings / pnpm 参数
 * ------------------------------------------------------------------ */

function safeSettings(): { forceBundle: boolean; extraPnpmArgs: string } {
  let forceBundle = false
  let extraPnpmArgs = ''
  try {
    const s = settings.get()
    forceBundle = s?.forceBundle === true
    extraPnpmArgs = typeof s?.extraPnpmArgs === 'string' ? s.extraPnpmArgs : ''
  } catch {
    /* settings 还没就绪也不该让操作挂掉 */
  }
  return { forceBundle, extraPnpmArgs }
}

/** settings.extraPnpmArgs（空格分隔）→ 数组，带简单引号处理 */
function splitArgs(raw: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(raw)) !== null) {
    const v = m[1] ?? m[2] ?? m[3]
    if (v) out.push(v)
  }
  return out
}

/** pnpm 子命令 + 用户附加参数（settings.extraPnpmArgs） */
function pnpmArgv(args: string[]): string[] {
  const extra = splitArgs(safeSettings().extraPnpmArgs)
  return extra.length > 0 ? [...args, ...extra] : args
}

interface RunOutcome {
  code: number | null
  log: string
  timedOut: boolean
  /**
   * 是否走了官方通道。官方通道自己会 `reconcile()` 调和
   * `dsh.profile.bundles`，调用方**不要再手写** bundles，否则会和宿主打架。
   */
  official: boolean
  /** 官方通道的 pnpm.log 路径，出问题时让用户能直接翻。 */
  logPath: string | null
  /** 官方兼容性门禁拦下的版本。 */
  incompatible: dshpm.OfficialIncompatible[]
}

/** 官方通道给的输出是 chunk，这里聚成行再往上抛。 */
function chunkToLines(onLine: (line: string, channel: 'stdout' | 'stderr') => void): (text: string, channel: 'stdout' | 'stderr') => void {
  const tails: Record<'stdout' | 'stderr', string> = { stdout: '', stderr: '' }
  return (text, channel) => {
    const buf = (tails[channel] ?? '') + text
    const parts = buf.split(/\r\n|\r|\n/)
    tails[channel] = parts.pop() ?? ''
    for (const line of parts) onLine(line, channel)
  }
}

/**
 * 跑一次 profile 改动。
 *
 * 优先走 DSH 官方通道（`@deepseek-ai/dsh-plugin-manager/operations`）——它一次
 * 性给了 bundles 调和、兼容性门禁、快照回滚、诊断日志和跨进程写锁。官方模块
 * 不在（换了安装路径 / 版本对不上）时退化到自建 pnpm，行为等价但少了那四样。
 */
async function runPnpmOp(ctx: Ctx, hooks: OpHooks | undefined, args: string[], timeoutMs?: number, requireOfficial = false): Promise<RunOutcome> {
  progressPhase(ctx, hooks, 'installing')
  // Rollback and queued installs use exact commands without extra pnpm flags.
  const argv = requireOfficial ? args : pnpmArgv(args)
  const health = await ensureHealthy(`pnpm ${args[0]}`, args[0] !== 'remove')
  const proxy = health.mode === 'direct-fallback' ? null : health.configuredProxy
  if (cancelled.has(ctx.opId)) {
    return { code: null, log: '操作已取消', timedOut: false, official: false, logPath: null, incompatible: [] }
  }
  logSystem(ctx, hooks, `网络路由：${proxy ? '代理' : health.mode === 'direct-fallback' ? '回退直连' : '直连'}`)
  // Keep earlier completed targets reportable if a later batch subprocess is
  // declined because the selected root moved while checking the network.
  const blockedScope = (): RunOutcome | null => {
    try { assertOperationScope(ctx); return null } catch (error) {
      const log = error instanceof Error ? error.message : String(error)
      logStd(ctx, hooks, log, 'stderr')
      return { code: -1, log, timedOut: false, official: false, logPath: null, incompatible: [] }
    }
  }
  const beforeOfficial = blockedScope()
  if (beforeOfficial) return beforeOfficial
  const installRoot = ctx.installRoot

  if (dshpm.officialAvailable(installRoot)) {
    try {
      return await runViaOfficial(ctx, hooks, argv, installRoot, proxy, timeoutMs)
    } catch (error) {
      if (requireOfficial || !(error instanceof dshpm.OfficialUnavailableError)) throw error
      logSystem(ctx, hooks, `官方通道不可用（${error.message}），改用自带 pnpm`)
    }
  }

  if (cancelled.has(ctx.opId)) {
    return { code: null, log: '操作已取消', timedOut: false, official: false, logPath: null, incompatible: [] }
  }
  if (requireOfficial) throw new Error('此操作需要 DSH 官方安装通道，未修改配置。')

  const beforeFallback = blockedScope()
  if (beforeFallback) return beforeFallback
  const handle = pnpm.runPnpm(argv, {
    cwd: ctx.profileDir,
    opId: ctx.opId,
    env: env.buildChildEnv({ PROFILE_DIR: ctx.profileDir }, proxy),
    ...(timeoutMs ? { timeoutMs } : {}),
    onSpawn: (cmdline) => logSystem(ctx, hooks, `$ ${cmdline}`),
    onLine: (line, channel) => logStd(ctx, hooks, line, channel)
  })
  const res = await handle.done
  const timedOut = /\[超时，已终止\]/.test(res.log)
  return { code: res.code, log: res.log, timedOut, official: false, logPath: null, incompatible: [] }
}

async function runViaOfficial(
  ctx: Ctx,
  hooks: OpHooks | undefined,
  argv: string[],
  installRoot: string | null,
  proxy: string | null,
  timeoutMs?: number
): Promise<RunOutcome> {
  const nodePath = env.getNodePath()
  const pnpmPath = env.getPnpmPath()
  if (!nodePath || !pnpmPath) {
    throw new dshpm.OfficialUnavailableError('没探测到自带的 node / pnpm')
  }

  const settingsSnapshot = (() => {
    try {
      return settings.get()
    } catch {
      return null
    }
  })()

  logSystem(ctx, hooks, `$ pnpm --profile ${ctx.profile} ${argv.join(' ')}  （官方通道）`)

  const push = chunkToLines((line, channel) => logStd(ctx, hooks, line, channel))
  const work = async (): Promise<dshpm.OfficialRunResult> =>
    dshpm.runOfficialChange(
      {
        profile: ctx.profile,
        profileDir: ctx.profileDir,
        args: argv,
        nodePath,
        pnpmPath,
        opId: ctx.opId,
        env: childEnvFor(settingsSnapshot, proxy),
        onOutput: push,
        ...(timeoutMs ? { timeoutMs } : {}),
        ...(settingsSnapshot?.registry ? { registry: settingsSnapshot.registry } : {})
      },
      installRoot
    )

  let result: dshpm.OfficialRunResult
  try {
    result = await work()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!/abort|cancel|取消/i.test(message)) throw error
    logStd(ctx, hooks, message, 'stderr')
    return { code: null, log: message, timedOut: false, official: true, logPath: null, incompatible: [] }
  }

  if (result.incompatible.length > 0) {
    for (const item of result.incompatible) {
      logStd(
        ctx,
        hooks,
        `与当前 dsh 运行时不兼容：${item.name}@${item.version}（需要 ${item.runtimeVersion}）—— 官方已拒绝安装，profile 未被改动`,
        'stderr'
      )
    }
  }
  if (result.logPath) logSystem(ctx, hooks, `诊断日志：${result.logPath}`)
  if (result.truncated) logSystem(ctx, hooks, '输出过长已截断，完整内容见上面的诊断日志')

  const idleStalled = /printed nothing for \d+ms and was terminated/.test(result.output)
  const timedOut = idleStalled || /操作超过 \d+ 秒未结束/.test(result.output)
  return {
    code: result.code,
    log: result.output,
    timedOut,
    official: true,
    logPath: result.logPath,
    incompatible: result.incompatible
  }
}

/**
 * 官方通道跑在 `execution:'service'` 下，官方会先 `scrubbedParentEnv()` 再合
 * 我们的 env —— 所以 PATH 这类必须由我们显式给，否则 git 依赖和生命周期脚本
 * 找不到可执行文件。
 */
function childEnvFor(snapshot: ReturnType<typeof settings.get> | null, proxy: string | null): Record<string, string> {
  const out: Record<string, string> = {}
  try {
    const child = env.buildChildEnv(undefined, proxy)
    for (const [key, value] of Object.entries(child)) {
      if (typeof value === 'string') out[key] = value
    }
  } catch {
    /* 探测失败就只给代理 */
  }
  if (snapshot?.registry) out.npm_config_registry = snapshot.registry
  out.CI = '1'
  out.NO_COLOR = '1'
  return out
}

/** 读一份 bundles 快照；读不到就当空数组。 */
function bundlesSnapshot(profileDir: string): string[] {
  try {
    return getBundles(profileDir)
  } catch {
    return []
  }
}

/** 官方调和完 bundles 之后，把差异讲清楚（UI 靠 changes[] 渲染）。 */
function reportBundleDiff(
  ctx: Ctx,
  hooks: OpHooks | undefined,
  beforeList: string[],
  afterList: string[]
): { added: string[]; removed: string[] } {
  const beforeSet = new Set(beforeList)
  const afterSet = new Set(afterList)
  const added = afterList.filter((n) => !beforeSet.has(n))
  const removed = beforeList.filter((n) => !afterSet.has(n))

  for (const name of added) {
    addChange(ctx, { name, from: null, to: null, action: 'bundled' })
    logSystem(ctx, hooks, `${name} 已加入加载列表（重启后加载）`)
  }
  for (const name of removed) {
    addChange(ctx, { name, from: null, to: null, action: 'unbundled' })
    logSystem(ctx, hooks, `${name} 已从加载列表移除`)
  }
  if (added.length === 0 && removed.length === 0) {
    logSystem(ctx, hooks, '加载列表（bundles）没有变化')
  }
  return { added, removed }
}


function isErrorLine(line: string): boolean {
  return (
    /ERR_|ERR\b|ELIFECYCLE|ENOENT|EACCES|EPERM|EEXIST|404 Not Found|ETARGET/.test(line) ||
    /\berror\b/i.test(line) ||
    /版本不存在|不存在该|无效的包名/.test(line)
  )
}

/**
 * 把 pnpm 的常见错误码翻译成一句人话。
 *
 * 为什么需要：pnpm 的报错是给会用命令行的人看的，它会把同一段错误印两遍
 * （发生时报一次、退出时汇总再报一次），再带上 `This error happened while
 * installing a direct dependency of C:\Users\...\profiles\desktop` 这种路径。
 * 用户在界面上看到的就是一整屏英文里夹着一个 404，唯一能读出来的信息是
 * 「好像失败了」。这里把「到底哪儿不对」提到最前面，原文仍留在日志里。
 */
function explainPnpmError(log: string): string | null {
  const s = String(log ?? '')
  if (/ERR_PNPM_FETCH_404/.test(s)) {
    const m = s.match(/GET\s+(\S+?):\s*Not Found/)
    const url = m ? m[1] : null
    const pkg = url ? url.split('/').pop() : null
    return pkg
      ? `registry 上没有「${pkg}」这个包（或这个版本）—— 检查一下名字有没有打错；如果它是 GitHub 上的项目，用仓库地址装，不要用包名。`
      : 'registry 上找不到这个包（或这个版本）—— 检查一下名字有没有打错。'
  }
  if (/ERR_PNPM_NO_MATCHING_VERSION|No matching version found/.test(s)) {
    /*
     * 实测原文（pnpm 11.28.5，2026-11-07）：
     *   ERR_PNPM_NO_MATCHING_VERSION  No matching version found for
     *   @deepseek-ai/dsh-session@>=0.2.2 <0.3.0-0 while fetching it from
     *   https://registry.npmmirror.com/
     *
     * 两个 registry 上 @deepseek-ai/* 都**只有预发布版**（0.2.x 全是 rc / alpha），
     * 而插件把要求写成正式版区间 → semver 的区间匹配不含预发布版 → 无解。
     * 这是「插件要求的 DSH 运行时还没出正式版」，跟用户打错字完全不是一回事，
     * 所以不能只说「这个版本不存在」。
     */
    const spec = /No matching version found for\s+(\S+?@[^\s]+)/i.exec(s)?.[1] ?? null
    if (spec && /^@deepseek-ai\//.test(spec)) {
      return (
        `这个插件依赖 DSH 运行时的「${spec}」，而 registry 上没有满足这个范围的版本 —— ` +
        'DSH 自己目前只有预发布版（0.2.x 全是 rc / alpha，semver 的区间匹配不含预发布版）。' +
        '要等 DSH 出正式版，或者插件作者把版本范围放宽之后才能装。这不是你这边写错了什么。'
      )
    }
    if (spec) {
      return `找不到满足「${spec}」的版本 —— 可能是版本号写错了，或者这个版本已经被作者撤下（unpublish）。`
    }
    return '这个版本不存在（可能已被撤销，或者名字对但版本号写错了）。'
  }
  if (/ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED|ERR_PNPM_GIT_DEP_PREPARE/.test(s)) {
    return '依赖的构建脚本未获批准。插件台保留原有防护，请核对来源后使用宿主支持的审批流程。'
  }
  if (/ERR_PNPM_MINIMUM_RELEASE_AGE/.test(s)) {
    return 'pnpm 的供应链冷却策略拦下了这个刚发布的版本，稍后再试或改用稍旧的版本。'
  }
  if (/ERR_PNPM_PEER_DEP_ISSUES/.test(s)) {
    return '依赖版本冲突（peer dependency 不匹配），这个插件要求的版本和当前 profile 里的其它包打架。'
  }
  if (/ERR_PNPM_FETCH_401|ERR_PNPM_FETCH_403|ENEEDAUTH/.test(s)) {
    return 'registry 拒绝了这次请求（401/403）—— 私有包需要配 token，或者代理把请求拦了。'
  }
  if (/ERR_PNPM_FETCH_5\d\d/.test(s)) {
    return 'registry 那边出错了（5xx），不是你这边的问题，过一会儿再试。'
  }
  // 「仓库根本没有」必须排在网络分支前面：目录里的地址有不少指向已改名/已删除的仓库，
  // 一旦被归到「连不上 registry —— 网络或代理的问题」，人就会一直去折腾代理，方向全错。
  if (/Repository not found|ERROR: Repository not found|repository .{0,160}not found/i.test(s)) {
    return '这个 GitHub 仓库不存在（可能已改名或删除）—— 目录里的地址会过期，点条目里的「打开仓库」确认一下。'
  }
  if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ERR_SOCKET_TIMEOUT/.test(s)) {
    return '连不上 registry —— 网络或代理的问题。到设置里测一下代理延迟。'
  }
  if (/ERR_PNPM_GIT|fatal: (repository|could not read)/i.test(s)) {
    return '拉 GitHub 仓库失败 —— 仓库地址不对、分支/tag 不存在，或者代理没通。'
  }
  if (/ERR_PNPM_UNSUPPORTED_ENGINE/.test(s)) {
    return '这个包要求的 Node 版本和 DSH 自带的对不上。'
  }
  if (/ERR_PNPM_UNKNOWN/.test(s) || /UNKNOWN: unknown error, open/i.test(s)) {
    return '写文件时遇到未知错误。先查看 Windows 安全中心的保护历史记录和目录权限，不要关闭防护。'
  }
  if (/ENOSPC/.test(s)) {
    return '磁盘满了。'
  }
  if (/EACCES|EPERM/.test(s)) {
    return '没有权限写 profile 目录 —— 检查一下 .dsh 是不是被别的程序占用或者设了只读。'
  }
  return null
}

/** 去重 + 掐掉 pnpm 的「This error happened while…」这种纯上下文行 */
function cleanErrorLines(log: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of String(log ?? '').split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '') continue
    if (/^This error happened while installing/i.test(line)) continue
    if (/^Progress: resolved/i.test(line)) continue
    if (/^at\s/.test(line)) continue
    if (seen.has(line)) continue
    seen.add(line)
    out.push(line)
  }
  return out
}

function errorSummary(log: string): string {
  const explained = explainPnpmError(log)
  const lines = cleanErrorLines(log)
  const hits = lines.filter(isErrorLine)
  const detail = hits.length > 0 ? hits.slice(0, 3).join('\n') : lines.slice(-4).join('\n')
  /* 有中文解释时，解释放前面、原文压缩成最多 3 行附在后面 ——
   * 用户先看懂发生了什么，需要细究时再往下看原文。 */
  if (explained) return safeLogText(detail ? `${explained}\n\n原始报错：${detail}` : explained)
  return safeLogText(detail)
}

function assertOperationScope(ctx: Ctx): void {
  let current: string | undefined
  try { current = realpathSync(env.getProfileDir(ctx.profile)) } catch { /* missing/moved profile */ }
  const samePath = process.platform === 'win32'
    ? current?.toLowerCase() === ctx.profileDir.toLowerCase()
    : current === ctx.profileDir
  if (!samePath || env.getInstallRoot() !== ctx.installRoot) {
    throw new Error('操作期间 DSH 配置或安装根目录已变更，已停止后续写入。请刷新后重新预检。')
  }
}

async function safeList(ctx: Ctx, hooks?: OpHooks): Promise<PluginRecord[]> {
  if (ctx.cached) return ctx.cached
  try {
    const list = await inventory.listPluginsAtDirectory(ctx.profile, ctx.profileDir)
    ctx.cached = Array.isArray(list) ? list : []
  } catch (err) {
    ctx.cached = []
    logSystem(ctx, hooks, `读取插件清单失败：${err instanceof Error ? err.message : String(err)}`)
  }
  return ctx.cached
}

function findRecord(list: PluginRecord[], name: string): PluginRecord | null {
  return list.find((r) => r.name === name) ?? null
}

/* ------------------------------------------------------------------ *
 * 安装预检
 * ------------------------------------------------------------------ */

function emptyPreview(profile: string, parsed: ParsedSpec, error: string | null): InstallPreview {
  return {
    parsed,
    resolvedName: null,
    resolvedVersion: null,
    resolvedDescription: null,
    isDshPlugin: false,
    alreadyInstalled: null,
    warnings: [],
    profile,
    error
  }
}

/** 安装前预检：解析来源 + 尽量联网确认包/仓库存在。网络失败只当告警，不阻断 */
export async function installPreview(profile: string, input: string): Promise<InstallPreview> {
  const warnings: string[] = []

  let parsed: ParsedSpec
  try {
    parsed = spec.parseSpec(input)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return emptyPreview(profile, {
      ok: false,
      raw: input,
      kind: 'invalid',
      normalized: null,
      owner: null,
      repo: null,
      ref: null,
      subdir: null,
      packageName: null,
      reason: '解析失败',
      error: message
    }, message)
  }

  if (!parsed || parsed.ok !== true) {
    return emptyPreview(profile, parsed, parsed?.error ?? '无法解析这个来源')
  }

  let profileDir = ''
  let realProfileDir = ''
  let registryVerifiedVersion = false
  try {
    profileDir = env.getProfileDir(profile)
    realProfileDir = realpathSync(profileDir)
  } catch {
    realProfileDir = ''
  }

  if (profileDir && !existsSync(profileDir)) {
    return emptyPreview(profile, parsed, `profile 目录不存在：${profileDir}`)
  }

  let resolvedName: string | null = parsed.packageName ?? null
  let resolvedVersion: string | null = null
  let resolvedDescription: string | null = null
  let repoFullName: string | null = null
  let isDshPlugin: boolean | null = null

  /* npm：问 registry */
  if (parsed.kind === 'npm' && parsed.packageName) {
    const requested = parsed.normalized?.startsWith(parsed.packageName + '@')
      ? parsed.normalized.slice(parsed.packageName.length + 1) : ''
    resolvedVersion = npmPreviewVersion(requested, null, {})
    try {
      const info = (await net.registryPackument(parsed.packageName)) as RegistryPackument
      if (info && info.notFound) {
        warnings.push(`registry 上找不到这个包：${parsed.packageName}`)
      } else if (info && info.error) {
        warnings.push(`查询 registry 失败：${info.error}`)
      } else if (info) {
        resolvedName = info.name || parsed.packageName
        resolvedVersion = npmPreviewVersion(requested, info.latest, info.distTags)
        resolvedDescription = info.description ?? null
        const isLatest = resolvedVersion !== null && resolvedVersion === info.latest
        registryVerifiedVersion = Boolean(resolvedVersion && resolvedName === parsed.packageName &&
          (isLatest || Object.values(info.distTags).includes(resolvedVersion)))
        if (isLatest && info.deprecated) warnings.push(`这个版本已被标记为废弃：${info.deprecated}`)
        if (!resolvedVersion && requested) warnings.push(`请求的版本范围或标签是 ${requested}，由 pnpm 解析。`)
        if (resolvedName && resolvedName !== parsed.packageName) {
          warnings.push(`注意：包名被 registry 归一化为 ${resolvedName}`)
        }
        if (isLatest) {
          isDshPlugin = net.packumentBundleFlag(parsed.packageName)
          if (isDshPlugin === false) {
            warnings.push('这个版本没有声明 dsh.bundle.patch，安装后不会自动进加载列表。')
          }
        }
      } else {
        warnings.push('registry 没有返回可用元数据，安装时会以 pnpm 的结果为准')
      }
    } catch (err) {
      warnings.push(`查询 registry 失败（不影响安装）：${err instanceof Error ? err.message : String(err)}`)
    }
    resolvedDescription = resolvedDescription ?? null
  }

/* git：先读仓库里的 package.json —— raw 域名基本不限流，而且能直接
     拿到包名 / 版本 / 有没有 dsh.bundle.patch，这三样正好是预检要展示的。
     api.github.com 只用来补仓库元信息，403 限流时不再是致命伤。 */
  if (parsed.kind === 'git') {
    if (parsed.owner && parsed.repo) {
      let manifest: Awaited<ReturnType<typeof net.repoManifest>> | null = null
      try {
        manifest = await net.repoManifest(parsed.owner, parsed.repo, parsed.ref)
      } catch (err) {
        warnings.push(`读取仓库 package.json 失败：${err instanceof Error ? err.message : String(err)}`)
      }

      if (manifest && manifest.ok) {
        if (manifest.name) resolvedName = manifest.name
        if (manifest.version) resolvedVersion = manifest.version
        if (manifest.description) resolvedDescription = manifest.description
        isDshPlugin = manifest.isBundle
        if (!manifest.isBundle) {
          warnings.push('这个仓库的 package.json 里没有 dsh.bundle.patch —— 装完是普通依赖，不会进加载列表')
        }
        if (manifest.ref && parsed.ref === null && manifest.ref !== 'HEAD') {
          warnings.push(`默认分支：${manifest.ref}`)
        }
      } else if (manifest) {
        warnings.push(manifest.error ?? '远端没读到 package.json')
        warnings.push('包名和「会不会进加载列表」要等装完才知道')
      }

      try {
        const info = await net.githubRepo(parsed.owner, parsed.repo)
        if (info && info.ok) {
          resolvedDescription = resolvedDescription ?? info.description ?? null
          if (info.fullName) repoFullName = info.fullName
          if (info.defaultBranch && !(manifest && manifest.ok)) {
            warnings.push(`默认分支：${info.defaultBranch}（安装后以 pnpm 解析到的 commit 为准）`)
          }
          if (info.stars !== null && info.stars >= 0) {
            warnings.push(`GitHub 星标：${info.stars}`)
          }
          if (info.archived) warnings.push('这个仓库已归档，后续不会有新版本')
        }
      } catch {
        /* api 挂了不影响预检 —— raw 那条路已经把关键信息拿到了 */
      }
    } else {
      warnings.push('没解析出 owner/repo，安装时以 pnpm 的结果为准')
    }
    if (parsed.ref && /^[0-9a-f]{7,40}$/i.test(parsed.ref)) {
      warnings.push('已锁定 commit，后续不会自动更新')
    }
    if (parsed.subdir) {
      warnings.push(`monorepo 子目录：${parsed.subdir}`)
    }
    if (!resolvedName) {
      warnings.push('仓库里没读到包名，安装后由系统读取 package.json 识别')
    }
    if (repoFullName) {
      warnings.push(`仓库：${repoFullName}`)
    }
  }

  /* tarball / file：本地或远端压缩包，名字从文件名猜 */
  if (parsed.kind === 'tarball' || parsed.kind === 'file') {
    try {
      const norm = parsed.normalized ?? parsed.raw
      const base = path.basename(norm.replace(/^file:/, '').replace(/[?#].*$/, ''))
      if (base) {
        resolvedName = base.replace(/\.(tgz|tar\.gz)$/i, '')
        warnings.push('预检不联网，压缩包内容（包名 / 版本 / dsh 字段）要等安装后才能确认')
      }
    } catch {
      /* 忽略 */
    }
  }

  /* link：本地开发目录 */
  if (parsed.kind === 'link') {
    const directory = spec.resolveLinkDirectory(profileDir, parsed.normalized ?? parsed.raw)
    const pkg = directory ? inventory.readPackageJson(directory) : null
    if (!pkg || typeof pkg.name !== 'string' || !pkg.name.trim()) {
      return emptyPreview(profile, parsed, `请选择包含有效 package.json 的插件目录（当前 ${directory ?? '空路径'}）`)
    }
    resolvedName = pkg.name
    resolvedVersion = typeof pkg.version === 'string' ? pkg.version : null
    resolvedDescription = typeof pkg.description === 'string' ? pkg.description : null
    isDshPlugin = declaresBundle(pkg)
  }

  /* 已装过？ */
  let alreadyInstalled: string | null = null
  if (profileDir) {
    const probeName = resolvedName ?? parsed.packageName
    try {
      let installed = false
      try {
        installed = inventory.isInstalledPkg(profileDir, probeName ?? '')
      } catch {
        installed = false
      }
      if (!installed) {
        try {
          const list = await inventory.listPlugins(profile)
          const hit = probeName ? list.find((r) => r.name === probeName) : undefined
          if (hit) alreadyInstalled = `${hit.name}@${hit.version ?? '?'}`
        } catch {
          /* 清单读不到就不提示 */
        }
      } else if (probeName) {
        try {
          const list = await inventory.listPlugins(profile)
          const hit = list.find((r) => r.name === probeName)
          alreadyInstalled = hit ? `${hit.name}@${hit.version ?? '?'}` : `${probeName}@已安装`
        } catch {
          alreadyInstalled = `${probeName}@已安装`
        }
        warnings.push('这个包已经装过了，继续安装会按新 spec 覆盖版本')
      }
    } catch {
      /* 忽略 */
    }

    /* 没 node_modules 说明 profile 还没初始化，第一次会很慢 */
    try {
      if (!existsSync(path.join(profileDir, 'node_modules'))) {
        warnings.push('目标 profile 尚未安装依赖（没有 node_modules），首次安装会比较慢')
      }
      if (!existsSync(path.join(profileDir, 'package.json'))) {
        warnings.push('目标 profile 没有 package.json，安装时会新建一个')
      }
    } catch {
      /* 忽略 */
    }
  }

  /* 只有远端明确告诉我们它是不是 DSH 插件时才给 true；判断不了就是 false（不当报错） */
  if (!isDshPlugin && parsed.kind === 'npm') {
    warnings.push('这个仓库/包的元数据里看不到 dsh.bundle.patch，装完读本地 package.json 才能确认是不是加载层')
  }
  if (!isDshPlugin) {
    warnings.push('只有 package.json 里声明了 dsh.bundle.patch 的包才会进加载列表；否则装了也只是普通依赖，不会加载')
  }

  /* 去重，保持顺序 */
  const dedup: string[] = []
  for (const w of warnings) {
    if (!dedup.includes(w)) dedup.push(w)
  }

  return {
    parsed,
    resolvedName,
    resolvedVersion,
    resolvedDescription,
    isDshPlugin,
    alreadyInstalled,
    warnings: dedup,
    profile,
    ...(registryVerifiedVersion && realProfileDir && !alreadyInstalled
      ? { queueTarget: { dir: profileDir, realDir: realProfileDir } } : {}),
    error: null
  }
}

/**
 * 这个包是不是「profile 层」（要不要进 `dsh.profile.bundles`）。
 *
 * 判据必须与官方 `bundleManifest()` 完全一致：包内 `package.json` 有
 * `dsh.bundle.patch` 才算——**不是**有没有 `dsh` 字段、**不是**包名像不像插件。
 * 拿 `dsh` 字段当判据会把纯依赖塞进加载列表，DSH 一装就报 "declares no
 * dsh.bundle"，或者干脆加载一个没有 patch 的包把 profile 弄坏。
 */
function declaresBundle(pkg: any): boolean {
  try {
    const bundle = pkg?.dsh?.bundle
    if (!bundle) return false
    if (typeof bundle === 'string') return bundle.trim() !== ''
    if (typeof bundle === 'object') {
      const patch = (bundle as Record<string, unknown>)['patch']
      if (typeof patch === 'string') return patch.trim() !== ''
      if (Array.isArray(patch)) return patch.length > 0
      return false
    }
    return false
  } catch {
    return false
  }
}

/* ------------------------------------------------------------------ *
 * runOp
 * ------------------------------------------------------------------ */

export async function runOp(req: OpRequest, hooks?: OpHooks): Promise<OpResult> {
  const opId = newOpId(hooks)
  const kind: OpKind = (req?.kind ?? 'repair') as OpKind
  const profile = typeof req?.profile === 'string' ? req.profile : ''
  const startedAt = Date.now()

  const ctx: Ctx = {
    opId,
    kind,
    profileDir: '',
    installRoot: null,
    profile,
    startedAt,
    changes: [],
    lines: [],
    failed: false,
    cached: null,
    lastProgressAt: 0
  }

  const post = (result: OpResult): OpResult => ({ ...result, opId, kind, profile, startedAt })

  const controller = new AbortController()
  active.set(opId, controller)
  let writeKey: string | undefined
  try {
    progressPhase(ctx, hooks, 'preparing', req.targets?.length)
    /* ---------- 公共前置：profile 目录 ---------- */
    let profileDir = ''
    try {
      profileDir = env.getProfileDir(profile)
    } catch (err) {
      return post(fail(ctx, hooks, `无法解析 profile 目录：${err instanceof Error ? err.message : String(err)}`))
    }
    ctx.profileDir = profileDir
    if (!profileDir || !existsSync(profileDir)) {
      return post(fail(ctx, hooks, `profile 目录不存在：${profileDir || profile}`))
    }
    const realProfileDir = realpathSync(profileDir)
    if (req.queueTarget && (kind !== 'install' || req.queueTarget.dir !== profileDir ||
        req.queueTarget.realDir !== realProfileDir)) {
      return post(fail(ctx, hooks, '队列的 profile 目录已变更，请重新预检'))
    }
    const key = process.platform === 'win32' ? realProfileDir.toLowerCase() : realProfileDir
    ctx.profileDir = realProfileDir
    if (writingProfiles.has(key)) return post(fail(ctx, hooks, '此 profile 正在处理另一项操作'))
    writeKey = key
    writingProfiles.add(key)

    logSystem(ctx, hooks, `profile：${profile} → ${profileDir}`)

    /* ---------- 公共前置：运行环境预检 ----------
     *
     * 只对「真的会调 pnpm、真的需要安装根」的操作设门禁：
     *   install / uninstall / update / update-all / repair / install-manifest
     *
     * **enable / disable 故意不在门禁里** —— 它们只动我们自己的 state 与 profile 的
     * bundles，不碰 node/pnpm。环境不完整时用户仍然该能「先把碍事的插件停掉」，
     * 把这条也拦住只会让人彻底没法自救。
     *
     * 为什么要有这道门：以前缺 node/pnpm 时是**每个包各自跑一遍、各自失败一次**，
     * 清单里 12 个包就刷 12 行一模一样的话（真实用户反馈的原图就是这样）。
     * 预检把同一个根因在动手之前拦下来，只报一次，并且带上可操作的建议。
     */
    const NEEDS_RUNTIME: OpKind[] = [
      'install',
      'uninstall',
      'update',
      'update-all',
      'rollback',
      'repair',
      'install-manifest'
    ]
    if (NEEDS_RUNTIME.includes(kind) && !(kind === 'install-manifest' && req.specs !== undefined)) {
      /* ★ 先补探一次，再判。
       *
       * 时序问题：用户在新电脑上打开插件台，界面刚出来就点「安装」—— 那一刻异步路由
       * （注册表 / 进程 / 快捷方式 / 磁盘扫描）还在跑，同步路由又一条都没中，于是
       * checkRuntime() 报「没找到安装目录」，安装直接被打回，而**两秒后环境其实已经齐了**。
       * 用户看到的是「装不了」，重试一次还是同一句 —— 因为他每次都在同一时间窗口里点。
       *
       * 补探有成本（可能起 PowerShell 扫盘），所以只在预检真的不过时才跑，
       * 而且跑完再判一次：还是不过就按原样报错，不会把失败藏起来。
       */
      let check = env.checkRuntime()
      if (!check.ok) {
        logSystem(ctx, hooks, `运行环境预检未通过（缺 ${check.missing ?? '未知'}），先自动补探一次…`)
        try {
          env.invalidate()
          const { root } = await env.enrichInstallRoot()
          if (root) logSystem(ctx, hooks, `补探命中安装根：${root}`)
        } catch (err) {
          logSystem(ctx, hooks, `补探异常：${err instanceof Error ? err.message : String(err)}`)
        }
        check = env.checkRuntime()
      }
      if (!check.ok) {
        logSystem(ctx, hooks, `运行环境预检未通过（缺 ${check.missing ?? '未知'}）：${check.message}`)
        if (check.fix) logSystem(ctx, hooks, check.fix)
        return post(fail(ctx, hooks, `${check.message}。${check.fix}`))
      }
    }

    // 持锁覆盖 pnpm 和之后的配置同步；同一操作不嵌套获取同一把锁。
    ctx.installRoot = env.getInstallRoot()
    return await dshpm.withOfficialLock(ctx.installRoot, path.join(ctx.profileDir, 'package.json'), async () => {
      if (cancelled.has(ctx.opId)) return post(fail(ctx, hooks, '操作已取消，未修改配置'))
      assertOperationScope(ctx)
      if (req.queueTarget) {
        const currentDir = env.getProfileDir(profile)
        if (!matchesQueueDirectory(req.queueTarget, currentDir)) {
          return post(fail(ctx, hooks, '排队时的 profile 已变更，未写入'))
        }
      }
      switch (kind) {
        case 'install':
          return post(await opInstall(ctx, hooks, req))
        case 'uninstall':
          return post(await opUninstall(ctx, hooks, req))
        case 'update':
        case 'update-all':
          return post(await runPluginUpdate(req, kind === 'update-all', {
            list: (fresh) => {
              if (fresh) ctx.cached = null
              return safeList(ctx, hooks)
            },
            installedOnDisk: (name) => installedOnDisk(ctx.profileDir, name),
            prepare: () => {
              const backup = backupProfilePkg(ctx.profileDir)
              logSystem(ctx, hooks, backup ? `已备份 package.json → ${backup}` : 'package.json 不存在，跳过备份')
              ensurePnpmBaseline(ctx, hooks)
            },
            bundles: () => bundlesSnapshot(ctx.profileDir),
            reportBundleDiff: (before, after) => reportBundleDiff(ctx, hooks, before, after),
            checkUpdates: async (names) => updates.checkUpdates(ctx.profile, names, undefined, undefined, await safeList(ctx, hooks)),
            latestGitTag,
            run: (args) => runPnpmOp(ctx, hooks, args),
            isCancelled: () => cancelled.has(ctx.opId),
            addChange: (change) => addChange(ctx, change),
            log: (text) => logSystem(ctx, hooks, text),
            progress: (phase, packages) => progressPhase(ctx, hooks, phase, packages),
            describeError: errorSummary,
            held: kind === 'update-all' ? readUpdateHolds(ctx.profileDir) : undefined,
            remember: (updates, bundles) => {
              const points = rollbackBatch(updates, bundles)
              if (!points.length) return
              try {
                const names = new Set(points.map((p) => p.name))
                const previous = readRollbackPoints(ctx.profileDir).filter((p) => !names.has(p.name))
                saveRollbackPoints(ctx.profileDir, [...points, ...previous])
              } catch (error) {
                logSystem(ctx, hooks, `更新已核实，但未能保存回退点：${error instanceof Error ? error.message : String(error)}`)
              }
            },
            sanitize: safeLogText,
            fail: (message) => fail(ctx, hooks, message),
            finish: (result) => finish(ctx, hooks, result)
          }))
        case 'rollback':
          return post(await opRollback(ctx, hooks, req))
        case 'hold-update':
        case 'unhold-update': {
          const name = req.targets?.[0]
          const held = kind === 'hold-update'
          const item = name ? findRecord(await safeList(ctx, hooks), name) : null
          if (!name || req.targets?.length !== 1 || !item ||
              (held && (!item.installed || item.builtin || item.sourceKind === 'link' || item.sourceKind === 'workspace'))) {
            return post(fail(ctx, hooks, '这个插件不能修改批量更新锁定'))
          }
          setUpdateHold(ctx.profileDir, name, held)
          return post(finish(ctx, hooks, {
            ok: true, code: 0, message: `${held ? '已锁定批量更新' : '已解除批量更新锁定'}：${name}`, restartRequired: false
          }))
        }
        case 'enable':
          return post(await opToggle(ctx, hooks, req, true))
        case 'disable':
          return post(await opToggle(ctx, hooks, req, false))
        case 'repair':
          return post(await opRepair(ctx, hooks))
        case 'install-manifest':
          return post(await opInstallManifest(ctx, hooks, req))
        default:
          return post(fail(ctx, hooks, `不认识的操作类型：${String(kind)}`))
      }
    }, { waitMs: 120_000, signal: controller.signal, required: kind === 'rollback' || (kind === 'install-manifest' && req.specs !== undefined) })
  } catch (err) {
    /* 兜底：任何漏网异常都在这里变成 ok:false */
    const message = safeLogText(err instanceof Error ? err.message : String(err))
    ctx.failed = true
    logSystem(ctx, hooks, `操作异常终止：${message}`)
    return post(finish(ctx, hooks, { ok: false, code: -1, message, restartRequired: false }))
  } finally {
    if (writeKey) writingProfiles.delete(writeKey)
    active.delete(opId)
    cancelled.delete(opId)
  }
}

async function opRollback(ctx: Ctx, hooks: OpHooks | undefined, req: OpRequest): Promise<OpResult> {
  const points = readRollbackPoints(ctx.profileDir)
  const point = req.targets?.length === 1
    ? points.find((p) => p.name === req.targets?.[0] && p.id === req.rollbackId)
    : undefined
  if (!point || point.name.startsWith(OFFICIAL_PREFIX)) return fail(ctx, hooks, '找不到有效的单插件回退点')
  let latest: PluginRecord[] = await safeList(ctx, hooks)
  const after = await executeRollback(point, {
    readState: () => ({
      target: latest.find((p) => p.name === point.name),
      bundles: getBundles(ctx.profileDir),
      dependencies: readProfilePkg(ctx.profileDir)?.dependencies ?? {},
      versions: toSnapshot(latest)
    }),
    backup: () => Boolean(backupProfilePkg(ctx.profileDir)),
    install: async (version) => {
      try {
        const run = await runPnpmOp(ctx, hooks, ['add', version, '--save-exact'], undefined, true)
        const stopped = cancelled.has(ctx.opId)
        return {
          ok: run.code === 0 && !stopped && !run.timedOut && run.incompatible.length === 0,
          detail: stopped ? '操作已取消' : run.timedOut ? '回退超时'
            : run.incompatible.length ? '旧版本与当前 DSH 不兼容' : run.code !== 0 ? errorSummary(run.log) : undefined
        }
      } catch (error) {
        return { ok: false, detail: safeLogText(error instanceof Error ? error.message : String(error)) }
      } finally {
        ctx.cached = null
        progressPhase(ctx, hooks, 'verifying')
        latest = await safeList(ctx, hooks)
      }
    },
    writeBundles: (names) => setBundles(ctx.profileDir, names).ok
  })
  if (after.changed) addChange(ctx, { name: point.name, from: point.installedVersion, to: after.actual, action: 'updated' })
  logSystem(ctx, hooks, after.message)
  if (after.ok) {
    try {
      saveRollbackPoints(ctx.profileDir, points.filter((p) => p.id !== point.id))
    } catch (error) {
      logSystem(ctx, hooks, `未能清理已使用的回退点：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const changed = after.changed || after.bundlesChanged
  return finish(ctx, hooks, {
    ok: after.ok, partial: !after.ok && changed, code: after.ok ? 0 : 1,
    message: after.message, restartRequired: changed
  })
}

/* ------------------------------------------------------------------ *
 * install
 * ------------------------------------------------------------------ */

async function opInstall(ctx: Ctx, hooks: OpHooks | undefined, req: OpRequest): Promise<OpResult> {
  /* 1. 解析 spec */
  let parsed: ParsedSpec
  try {
    parsed = spec.parseSpec(req.spec ?? '')
  } catch (err) {
    return fail(ctx, hooks, `无法解析来源：${err instanceof Error ? err.message : String(err)}`)
  }
  if (!parsed || parsed.ok !== true || !parsed.normalized) {
    return fail(ctx, hooks, parsed?.error ? `无法解析来源：${parsed.error}` : '无法解析来源，检查一下包名 / 仓库地址')
  }

  let expected = parsed.packageName
  if (parsed.kind === 'link') {
    const directory = spec.resolveLinkDirectory(ctx.profileDir, parsed.normalized)
    const pkg = directory ? inventory.readPackageJson(directory) : null
    if (!pkg || typeof pkg.name !== 'string' || !pkg.name.trim()) {
      return fail(ctx, hooks, `请选择包含有效 package.json 的插件目录（当前 ${directory ?? '空路径'}）`)
    }
    expected = pkg.name
  }
  if (req.expectedName && (parsed.kind !== 'link' || expected !== req.expectedName)) {
    return fail(ctx, hooks, `请选择 ${req.expectedName} 的源码目录。当前包名为 ${expected ?? '未知'}。`)
  }

  if (req.queueTarget) {
    const version = expected && parsed.normalized.startsWith(expected + '@')
      ? parsed.normalized.slice(expected.length + 1) : null
    if (parsed.kind !== 'npm' || !expected || !version || exactVersion(version) !== version) {
      return fail(ctx, hooks, '队列只支持已预检的确切 npm 版本')
    }
    const pkg = readProfilePkg(ctx.profileDir)
    if (!pkg) return fail(ctx, hooks, '无法读取队列目标的 package.json，未写入')
    if (hasQueuedDependency(pkg, expected) || inventory.isInstalledPkg(ctx.profileDir, expected)) {
      return fail(ctx, hooks, '这个插件已经存在，队列不会覆盖。请重新预检后手动操作')
    }
  }

  /* 2. 备份 package.json */
  const backup = backupProfilePkg(ctx.profileDir)
  logSystem(ctx, hooks, backup ? `已备份 package.json → ${backup}` : 'package.json 不存在，跳过备份')
  ensurePnpmBaseline(ctx, hooks)

  /* 3. before 快照 */
  const beforeRecords = await safeList(ctx, hooks)
  const before = toSnapshot(beforeRecords)
  const beforeByName = new Map(beforeRecords.map((rec) => [rec.name, rec] as const))
  const bundlesBefore = bundlesSnapshot(ctx.profileDir)

  /* 4. 跑 pnpm add（pnpm 自己会写 package.json） */
  /* 版本是**拼在 spec 里**传下来的，不单独占一个字段。
   * 上游 `installSpec` 收到的是 VersionPicker 的 `option.spec`，
   * 它已经是 `dsh-context@1.2.3` / `github:owner/repo#v1.0.0` 这种完整形态，
   * 所以这里原样交给 pnpm 就对。别再引入一个 version 字段 ——
   * 两处都能表达版本时，迟早出现「界面选 0.3.8、实际装 latest」这种哑火。 */
  logSystem(ctx, hooks, `开始安装：${parsed.normalized}`)
  const run = await runPnpmOp(ctx, hooks, ['add', parsed.normalized, ...(req.queueTarget ? ['--save-exact'] : [])],
    undefined, Boolean(req.queueTarget))
  progressPhase(ctx, hooks, 'verifying')

  // The subprocess was started against the locked directory; verify that
  // directory even if the console's global configuration changed afterwards.
  ctx.cached = null
  const afterRecords = await safeList(ctx, hooks)
  const after = toSnapshot(afterRecords)
  const buildWarning = isBuildWarning(run)
  const npmVersion = parsed.kind === 'npm' && expected && parsed.normalized.startsWith(`${expected}@`)
    ? exactVersion(parsed.normalized.slice(expected.length + 1)) : null
  const candidate = expected
    ? findRecord(afterRecords, expected)
    : afterRecords.find((rec) => rec.installed && rec.spec === parsed.normalized)
      ?? afterRecords.find((rec) => rec.installed && (!before.has(rec.name) || before.get(rec.name) !== rec.version
        || beforeByName.get(rec.name)?.spec !== rec.spec)) ?? null
  const queueSavedExact = !req.queueTarget || Boolean(expected && npmVersion &&
    readProfilePkg(ctx.profileDir)?.dependencies?.[expected] === npmVersion)
  const stateVerified = queueSavedExact && candidate && targetSatisfied({
    present: candidate.installed, before: before.get(candidate.name) ?? null, after: candidate.version,
    wanted: npmVersion, commandSucceeded: run.code === 0, buildWarning,
    changedSource: beforeByName.get(candidate.name)?.spec !== candidate.spec
  })
  if (!stateVerified || cancelled.has(ctx.opId) || run.timedOut || run.incompatible.length) {
    const detail = cancelled.has(ctx.opId) ? '安装已取消'
      : run.timedOut ? '安装超时，已终止'
      : run.incompatible.length ? '与当前 DSH 不兼容'
      : run.code !== 0 ? errorSummary(run.log) || '安装命令未成功'
      : !queueSavedExact ? `未核实依赖记录固定为 ${npmVersion}`
      : npmVersion ? `未核实目标版本 ${npmVersion}` : '未核实指定插件已装入当前配置'
    const previous = candidate ? beforeByName.get(candidate.name) : null
    if (candidate?.installed && (!previous?.installed || previous.version !== candidate.version || previous.spec !== candidate.spec)) {
      addChange(ctx, { name: candidate.name, from: previous?.version ?? null, to: candidate.version,
        action: previous?.installed ? 'updated' : 'added' })
      return finish(ctx, hooks, { ok: false, partial: true, code: run.code || 1,
        message: `${detail}；磁盘已发生部分改动，请查看当前清单`, restartRequired: true })
    }
    return fail(ctx, hooks, detail, run.code)
  }
  if (buildWarning) logSystem(ctx, hooks, '目标包已落盘，但部分构建步骤未运行；安装策略未被修改。')
  const added: string[] = []
  /** 本来就在、但这回换了版本的（降级 / 换版本都落这里）——摘要文案要能说出「换成了什么」 */
  const swapped: { name: string; from: string | null; to: string | null }[] = []
  for (const [name, version] of after) {
    if (!before.has(name)) {
      added.push(name)
      addChange(ctx, { name, from: null, to: version, action: 'added' })
      continue
    }
    const prev = before.get(name) ?? null
    if (prev !== version) {
      addChange(ctx, { name, from: prev, to: version, action: 'updated' })
      swapped.push({ name, from: prev, to: version })
    }
  }

  /* 7. 加载列表（bundles） */
  let bundled = 0
  let postError = false
  if (run.official) {
    /*
     * 官方通道已经在 reconcile() 里按「有没有 dsh.bundle.patch」调和过 bundles，
     * 这里只报差异，不再手写——手写会和宿主的判断打架（判据不同）。
     */
    const diff = reportBundleDiff(ctx, hooks, bundlesBefore, bundlesSnapshot(ctx.profileDir))
    bundled = diff.added.length
  } else {
    const { forceBundle } = safeSettings()
    const records = await safeList(ctx, hooks)
    for (const name of added) {
      const pkg = safeInstalledPkgJson(ctx.profileDir, name)
      const shouldBundle = declaresBundle(pkg) || forceBundle
      if (!shouldBundle) {
        logSystem(
          ctx,
          hooks,
          `${name} 装了但没进加载列表：它的 package.json 没有声明 dsh.bundle.patch，只会作为普通依赖存在`
        )
        continue
      }
      const okAdd = addBundle(ctx.profileDir, name)
      if (okAdd) {
        bundled += 1
        const rec = findRecord(records, name)
        addChange(ctx, {
          name,
          from: null,
          to: rec?.version ?? after.get(name) ?? null,
          action: 'bundled'
        })
        logSystem(ctx, hooks, `${name} 已加入加载列表，重启后加载`)
      } else {
        postError = true
        logSystem(ctx, hooks, `${name} 写入加载列表失败，请检查 profile 权限`)
      }
    }
  }

  /* 8. 之前在停用名单里的 → 重新装上就算启用 */
  try {
    const st = state.readConsoleState(ctx.profileDir)
    const disabled = { ...(st?.disabled ?? {}) }
    let dirty = false
    for (const name of added) {
      if (Object.prototype.hasOwnProperty.call(disabled, name)) {
        delete disabled[name]
        dirty = true
      }
    }
    if (dirty) {
      state.writeConsoleState(ctx.profileDir, { disabled, updatedAt: Date.now() })
      logSystem(ctx, hooks, '已从停用名单移除这些包')
    }
  } catch (err) {
    postError = true
    logSystem(ctx, hooks, `更新停用名单失败：${err instanceof Error ? err.message : String(err)}`)
  }

  const loadedCount = bundled
  const message =
    added.length > 0
      ? loadedCount > 0
        ? `已安装 ${added.join('、')}，其中 ${loadedCount} 个进了加载列表`
        : `已安装 ${added.join('、')}，但没有包进加载列表（未声明 dsh.bundle.patch）`
      : swapped.length > 0
        ? `版本已替换：${swapped.map((s) => `${s.name} ${s.from ?? '?'} → ${s.to ?? '?'}`).join('、')}`
        : '安装命令跑完了，但这个包当前就已经是这个版本，没有变化'

  return finish(ctx, hooks, { ok: !postError, partial: postError, code: postError ? 1 : 0,
    message: postError ? `${message}；加载配置未完全保存，见日志` : message,
    restartRequired: added.length > 0 || swapped.length > 0 || bundled > 0 })
}

function safeInstalledPkgJson(profileDir: string, name: string): any | null {
  try {
    return inventory.readInstalledPkgJson(profileDir, name)
  } catch {
    return null
  }
}

/**
 * 动依赖之前先把 DSH 自己会给 profile 写的 pnpm 基线补齐。
 *
 * 缺了 `autoInstallPeers: false` 的 profile 上，插件里写成 peer 的 `@deepseek-ai/dsh-*`
 * 会被 pnpm 拿去 registry 找「正式版范围」，而 DSH 运行时只有预发布版 → 直接
 * ERR_PNPM_NO_MATCHING_VERSION（实测：补上这两行后同样的三个包一个个装成功）。
 * 只补缺的键，DSH / 用户已经写过的值一律不动。失败不影响后续安装。
 */
function ensurePnpmBaseline(ctx: Ctx, hooks: OpHooks | undefined): void {
  try {
    const added = profileYaml.ensurePnpmBaseline(ctx.profileDir)
    if (added.length > 0) {
      logSystem(ctx, hooks, `profile 缺 DSH 的 pnpm 基线配置，已补上：${added.join('、')}`)
    }
  } catch (err) {
    logSystem(ctx, hooks, `补 pnpm 基线配置失败（不影响后面的安装）：${err instanceof Error ? err.message : String(err)}`)
  }
}

/**
 * 「这个包到底装上了没有？」—— 不信命令行的退出码，直接看磁盘。
 *
 * 为什么必须有这个函数（2026-11-07 真实事故）：pnpm 11 在树里存在「带构建脚本但
 * 没被批准」的依赖时，会把一次**成功**的安装以退出码 1 收场，只打印
 *   [ERR_PNPM_IGNORED_BUILDS] Ignored build scripts: node-pty@…, koffi@…
 * 我们原来只看退出码，于是把已经装好的包全报成「安装失败」，而且这个错误会一直
 * 复现 —— 用户看到的就是「一直显示安装失败，但是还是安装上了」。
 *
 * 判据只有一条：`node_modules/<name>/package.json` 在不在。package.json 的
 * dependencies 里写了但 node_modules 里没有，说明没真正落地，仍算失败。
 */
function installedOnDisk(profileDir: string, name: string): { present: boolean; version: string | null } {
  const pkg = safeInstalledPkgJson(profileDir, name)
  if (!pkg) return { present: false, version: null }
  const version = typeof pkg.version === 'string' && pkg.version !== '' ? pkg.version : null
  return { present: true, version }
}

/* ------------------------------------------------------------------ *
 * uninstall
 * ------------------------------------------------------------------ */

function removeBrokenLink(profileDir: string, name: string, target: string): boolean {
  const packageName = spec.parseSpec(name)
  if (packageName.kind !== 'npm' || packageName.packageName !== name || packageName.normalized !== name) return false
  const entry = inventory.pkgDir(profileDir, name)
  if (!lstatSync(entry, { throwIfNoEntry: false })?.isSymbolicLink()) return false

  const parent = path.dirname(entry)
  const expectedParent = path.join(realpathSync(profileDir), 'node_modules', path.dirname(name))
  if (path.relative(expectedParent, realpathSync(parent))) return false
  if (path.relative(target, path.resolve(parent, readlinkSync(entry)))) return false
  unlinkSync(entry)
  return true
}

async function opUninstall(ctx: Ctx, hooks: OpHooks | undefined, req: OpRequest): Promise<OpResult> {
  const targets = Array.isArray(req.targets) ? req.targets.filter((t) => typeof t === 'string' && t !== '') : []
  if (targets.length === 0) return fail(ctx, hooks, '没有指定要卸载的包')

  const backup = backupProfilePkg(ctx.profileDir)
  logSystem(ctx, hooks, backup ? `已备份 package.json → ${backup}` : 'package.json 不存在，跳过备份')
  ensurePnpmBaseline(ctx, hooks)

  const before = await safeList(ctx, hooks)
  const bundlesBefore = bundlesSnapshot(ctx.profileDir)
  const selected = new Set(targets)
  const neededBy = new Map<string, string[]>()
  for (const rec of before) {
    if (!rec.installed) continue
    const pkg = safeInstalledPkgJson(ctx.profileDir, rec.name)
    if (!pkg) continue
    const deps = new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.optionalDependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}).filter((name) => pkg.peerDependenciesMeta?.[name]?.optional !== true)
    ])
    for (const dep of deps) {
      if (dep === rec.name || !selected.has(dep)) continue
      const users = neededBy.get(dep)
      if (users) users.push(rec.name)
      else neededBy.set(dep, [rec.name])
    }
  }
  const removed = new Set<string>()
  let failedCount = 0
  let removedCount = 0
  let stateError = false
  let sawOfficial = false

  for (const name of uninstallOrder(targets, neededBy)) {
    if (cancelled.has(ctx.opId)) {
      failedCount++
      logSystem(ctx, hooks, `卸载已取消，未处理 ${name}`)
      continue
    }
    const users = (neededBy.get(name) ?? []).filter((dependent) => !removed.has(dependent))
    if (users.length) {
      failedCount++
      logSystem(ctx, hooks, `未卸载 ${name}：仍被 ${users.slice(0, 5).join('、')} 依赖`)
      continue
    }
    if (name.startsWith(OFFICIAL_PREFIX)) {
      logSystem(ctx, hooks, `官方内置包不允许卸载，已跳过：${name}`)
      continue
    }

    logSystem(ctx, hooks, `开始卸载：${name}`)
    const dependency = hasDependency(ctx.profileDir, name)
    let official = false
    if (dependency) {
      const run = await runPnpmOp(ctx, hooks, ['remove', name])
      official = run.official
      if (official) sawOfficial = true
      if (hasDependency(ctx.profileDir, name)) {
        failedCount += 1
        const detail = run.code === 0
          ? '操作结束后依赖声明仍存在'
          : run.timedOut ? '卸载超时，已终止' : errorSummary(run.log)
        logSystem(ctx, hooks, `卸载失败：${name} —— ${detail}`)
        continue
      }
      if (run.code !== 0) logSystem(ctx, hooks, `${name} 的依赖声明已移除（命令退出码 ${String(run.code)}）`)
    } else if (bundleIndexOf(ctx.profileDir, name) < 0) {
      continue
    }

    /* 官方通道的 reconcile() 已经把它从加载列表摘掉了，不要再动一次 */
    if (!official && bundleIndexOf(ctx.profileDir, name) >= 0) {
      if (!removeBundle(ctx.profileDir, name)) {
        failedCount += 1
        logSystem(ctx, hooks, `无法从加载列表移除 ${name}，请检查配置文件权限`)
        continue
      }
      addChange(ctx, { name, from: null, to: null, action: 'unbundled' })
    }
    removedCount += 1
    removed.add(name)
    const record = findRecord(before, name)
    addChange(ctx, { name, from: record?.version ?? null, to: null, action: 'removed' })

    try {
      if (record?.brokenLink && removeBrokenLink(ctx.profileDir, name, record.brokenLink)) {
        logSystem(ctx, hooks, `已清理 ${name} 残留的本地链接`)
      }
    } catch (err) {
      logSystem(ctx, hooks, `已移除 ${name} 的安装记录，但残留链接清理失败：${err instanceof Error ? err.message : String(err)}`)
    }

    try {
      const st = state.readConsoleState(ctx.profileDir)
      const disabled = { ...(st?.disabled ?? {}) }
      if (Object.prototype.hasOwnProperty.call(disabled, name)) {
        delete disabled[name]
        state.writeConsoleState(ctx.profileDir, { disabled, updatedAt: Date.now() })
      }
    } catch (err) {
      stateError = true
      logSystem(ctx, hooks, `清理停用名单失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  if (sawOfficial) reportBundleDiff(ctx, hooks, bundlesBefore, bundlesSnapshot(ctx.profileDir))

  ctx.cached = null

  const ok = failedCount === 0 && !stateError
  const message =
    removedCount === 0 && failedCount === 0
      ? '没有可卸载的包（官方内置包已跳过）'
      : ok
        ? `已卸载 ${removedCount} 个包并同步加载列表`
        : `卸载结束：移除 ${removedCount} 个，未完成 ${failedCount} 个（原因见操作日志）`

  return finish(ctx, hooks, { ok, partial: !ok && removedCount > 0, code: ok ? 0 : 1,
    message: stateError ? `${message}；停用记录未保存，见日志` : message, restartRequired: removedCount > 0 })
}

/* ------------------------------------------------------------------ *
 * enable / disable
 * ------------------------------------------------------------------ */

async function opToggle(
  ctx: Ctx,
  hooks: OpHooks | undefined,
  req: OpRequest,
  enable: boolean
): Promise<OpResult> {
  const targets = Array.isArray(req.targets) ? req.targets.filter((t) => typeof t === 'string' && t !== '') : []
  if (targets.length === 0) return fail(ctx, hooks, enable ? '没有指定要启用的包' : '没有指定要停用的包')

  const backup = backupProfilePkg(ctx.profileDir)
  logSystem(ctx, hooks, backup ? `已备份 package.json → ${backup}` : 'package.json 不存在，跳过备份')

  /* 读一次 state，全程在内存里改，最后一次写盘 */
  let disabledMap: Record<string, number | null> = {}
  try {
    const st = state.readConsoleState(ctx.profileDir)
    disabledMap = st && st.disabled && typeof st.disabled === 'object' ? { ...st.disabled } : {}
  } catch (err) {
    logSystem(ctx, hooks, `读取停用名单失败（按空处理）：${err instanceof Error ? err.message : String(err)}`)
    disabledMap = {}
  }

  let okCount = 0
  let failCount = 0

  for (const name of targets) {
    if (enable) {
      /* 取回移出时的原下标 */
      const rawIdx = Object.prototype.hasOwnProperty.call(disabledMap, name) ? disabledMap[name] : undefined
      const at = typeof rawIdx === 'number' && rawIdx >= 0 ? rawIdx : undefined
      const okAdd = addBundle(ctx.profileDir, name, at)
      if (!okAdd) {
        failCount += 1
        logSystem(ctx, hooks, `启用失败（写 bundles 失败）：${name}`)
        continue
      }
      delete disabledMap[name]
      okCount += 1
      addChange(ctx, { name, from: null, to: null, action: 'bundled' })
      logSystem(
        ctx,
        hooks,
        at === undefined ? `${name} 已加入加载列表（末尾）` : `${name} 已加入加载列表（恢复原位置 ${at}）`
      )
    } else {
      const index = bundleIndexOf(ctx.profileDir, name)
      const okRemove = removeBundle(ctx.profileDir, name)
      if (!okRemove) {
        failCount += 1
        logSystem(ctx, hooks, `停用失败（写 bundles 失败）：${name}`)
        continue
      }
      if (index >= 0 || !Object.hasOwn(disabledMap, name)) disabledMap[name] = index >= 0 ? index : null
      okCount += 1
      addChange(ctx, { name, from: null, to: null, action: 'unbundled' })
      logSystem(ctx, hooks, `${name} 已移出加载列表（原位置 ${index >= 0 ? index : '未知'}）`)
    }
  }

  let stateError = false
  try {
    if (okCount > 0) state.writeConsoleState(ctx.profileDir, { disabled: disabledMap, updatedAt: Date.now() })
  } catch (err) {
    stateError = true
    logSystem(ctx, hooks, `写入停用名单失败：${err instanceof Error ? err.message : String(err)}`)
  }

  const verb = enable ? '启用' : '停用'
  const ok = failCount === 0 && okCount > 0 && !stateError
  const message =
    okCount === 0 ? `${verb}失败：没有生效的包` : failCount === 0 ? `已${verb} ${okCount} 个包` : `${verb}完成：成功 ${okCount} 个，失败 ${failCount} 个`

  return finish(ctx, hooks, { ok, partial: !ok && okCount > 0, code: ok ? 0 : 1,
    message: stateError ? `${message}；停用记录未保存，见日志` : message, restartRequired: okCount > 0 })
}

/* ------------------------------------------------------------------ *
 * repair
 * ------------------------------------------------------------------ */

async function opRepair(ctx: Ctx, hooks: OpHooks | undefined): Promise<OpResult> {
  backupProfilePkg(ctx.profileDir)

  if (!existsSync(path.join(ctx.profileDir, 'package.json'))) {
    return fail(ctx, hooks, 'profile 没有 package.json，无法对齐依赖（先用 pnpm add 装一个插件）')
  }

  logSystem(ctx, hooks, '按 package.json 重新对齐依赖（pnpm install）')
  const run = await runPnpmOp(ctx, hooks, ['install'], 15 * 60 * 1000)
  ctx.cached = null

  if (run.code !== 0) {
    const detail = run.timedOut ? '对齐超时，已终止' : errorSummary(run.log)
    return fail(ctx, hooks, `依赖对齐失败（exit ${String(run.code)}）：${detail}`, run.code)
  }

  return finish(ctx, hooks, {
    ok: true,
    code: run.code,
    message: '依赖已按 package.json 重新对齐',
    restartRequired: true
  })
}

/* ------------------------------------------------------------------ *
 * install-manifest：按插件清单批量安装
 * ------------------------------------------------------------------ */

/**
 * 把一份导出的插件清单装回来。
 *
 * 和单个 install 的差别：
 *   - 一次 `pnpm add` 带上所有缺的包（15 分钟超时，批量装本来就慢），
 *     失败再降级成逐个装，尽量把能装的都装上；
 *   - 装完按清单里缺的那些包逐个记 change，present 的直接跳过不报错。
 */
async function opInstallManifest(
  ctx: Ctx,
  hooks: OpHooks | undefined,
  req: OpRequest
): Promise<OpResult> {
  /* 1. 清单文本 */
  const text = typeof req.spec === 'string' ? req.spec : ''
  if (!text.trim()) {
    return fail(ctx, hooks, '没有提供清单内容')
  }

  /* 2. 预览：算出缺哪些、要交给 pnpm 什么 spec */
  const pv = await manifest.preview(ctx.profile, text, ctx.profileDir)
  if (!pv.ok) {
    return fail(ctx, hooks, pv.error ?? '清单解析失败')
  }

  for (const warning of pv.warnings) logSystem(ctx, hooks, `提醒：${warning}`)

  // Selected sync is always separate from pnpm installation; no implicit writes to existing packages.
  if (req.specs !== undefined) {
    if (cancelled.has(ctx.opId)) return fail(ctx, hooks, '操作已取消')
    assertOperationScope(ctx)
    const before = getBundles(ctx.profileDir)
    const plan = planManifestLoadSync(pv.differences, req.specs, before)
    if (!plan.ok) return fail(ctx, hooks, plan.error)
    if (!backupProfilePkg(ctx.profileDir)) return fail(ctx, hooks, '未能备份当前配置，没有修改任何插件')
    const write = setBundles(ctx.profileDir, plan.bundles)
    if (!write.ok) return fail(ctx, hooks, write.error ?? '未能保存加载列表')
    reportBundleDiff(ctx, hooks, before, plan.bundles)
    ctx.cached = null
    return finish(ctx, hooks, {
      ok: true,
      code: 0,
      message: `已将 ${plan.names.length} 个选定插件移出加载列表；未修改安装版本`,
      restartRequired: true
    })
  }

  if (pv.differences.length) {
    logSystem(ctx, hooks, `保留 ${pv.differences.length} 个有差异的已装插件，未覆盖现有配置`)
  }

  /* 3. 全都装过了 */
  if (pv.missing.length === 0) {
    if (pv.total === 0) {
      logSystem(ctx, hooks, '清单里没有任何插件条目，无需安装')
      return finish(ctx, hooks, {
        ok: true,
        code: 0,
        message: '清单里没有插件，无需安装',
        restartRequired: false
      })
    }
    logSystem(ctx, hooks, `清单里共 ${pv.total} 个包，当前 profile 都已经装了，无需改动`)
    return finish(ctx, hooks, {
      ok: true,
      code: 0,
      message: `清单里的 ${pv.total} 个包都已经装过了，没有需要安装的`,
      restartRequired: false
    })
  }

  logSystem(
    ctx,
    hooks,
    `清单里共 ${pv.total} 个包，跳过 ${pv.present.length} 个已装的，本次安装 ${pv.missing.length} 个`
  )
  for (const s of pv.specs) logSystem(ctx, hooks, `  待安装：${s}`)

  /* 5. 备份 package.json */
  const backup = backupProfilePkg(ctx.profileDir)
  logSystem(ctx, hooks, backup ? `已备份 package.json → ${backup}` : 'package.json 不存在，跳过备份')
  ensurePnpmBaseline(ctx, hooks)

  const bundlesBefore = bundlesSnapshot(ctx.profileDir)
  progressPhase(ctx, hooks, 'preparing', pv.missing.length)
  logSystem(ctx, hooks, `开始批量安装 ${pv.missing.length} 个插件`)
  const run = await runPnpmOp(ctx, hooks, ['add', ...pv.specs], 15 * 60 * 1000)
  const jobs = pv.missing.map((entry, i) => ({ entry, spec: pv.specs[i]!, outcome: run }))
  let deps = readProfilePkg(ctx.profileDir)?.dependencies ?? {}
  const landed = (name: string) => Object.hasOwn(deps, name) && installedOnDisk(ctx.profileDir, name).present
  const remaining = jobs.filter(({ entry }) => !landed(entry.name))
  const blocked = run.timedOut || run.incompatible.length > 0 ||
    /ERR_PNPM_(?:MINIMUM_RELEASE_AGE|GIT_DEP_PREPARE|IGNORED_BUILDS)/.test(run.log)
  if (remaining.length && remaining.length < jobs.length && !blocked && !cancelled.has(ctx.opId)) {
    const retryJobs = remaining.slice(0, 8)
    logSystem(ctx, hooks, `批量安装部分落盘，最多补装 ${retryJobs.length} 个；不会修改安装安全策略`)
    for (const job of retryJobs) {
      if (cancelled.has(ctx.opId)) break
      logSystem(ctx, hooks, `逐个安装：${job.spec}`)
      job.outcome = await runPnpmOp(ctx, hooks, ['add', job.spec], 2 * 60 * 1000)
    }
    deps = readProfilePkg(ctx.profileDir)?.dependencies ?? {}
  }

  progressPhase(ctx, hooks, 'verifying')
  ctx.cached = null
  const failed: Array<{ name: string; detail: string }> = []
  const installedNames: string[] = []
  const installedEntries: ManifestEntry[] = []
  const bundlesAfterInstall = bundlesSnapshot(ctx.profileDir)
  const bundles = new Set(bundlesAfterInstall)
  const { disabled } = state.readConsoleState(ctx.profileDir)
  const { forceBundle } = safeSettings()
  let disabledChanged = false
  for (const { entry, outcome } of jobs) {
    const { name } = entry
    const pkg = Object.hasOwn(deps, name) ? safeInstalledPkgJson(ctx.profileDir, name) : null
    if (!pkg) {
      const detail = cancelled.has(ctx.opId)
        ? '安装已取消'
        : outcome.timedOut
          ? '安装超时，已终止'
          : outcome.code === 0
            ? '安装命令结束后没有找到已写入的依赖'
            : errorSummary(outcome.log)
      failed.push({ name, detail })
      continue
    }

    const actual = typeof pkg.version === 'string' ? pkg.version : null
    const desired = entry.sourceKind === 'npm' ? exactVersion(entry.spec) : null
    if (cancelled.has(ctx.opId) || outcome.timedOut || outcome.incompatible.length
        || (outcome.code !== 0 && !isBuildWarning(outcome)) || (desired && exactVersion(actual) !== desired)) {
      const reason = desired && exactVersion(actual) !== desired
        ? `未装到指定版本 ${desired}（当前 ${actual ?? '未知'}）`
        : cancelled.has(ctx.opId) ? '已取消'
        : outcome.timedOut ? '安装超时' : errorSummary(outcome.log) || '未能验证安装结果'
      failed.push({ name, detail: `文件已落盘，但${reason}` })
      addChange(ctx, { name, from: null, to: actual, action: 'added' })
      continue
    }
    if (outcome.code !== 0) logSystem(ctx, hooks, `${name} 已落盘，存在未运行的构建步骤`)
    installedNames.push(name)
    installedEntries.push(entry)
    addChange(ctx, { name, from: null, to: typeof pkg.version === 'string' ? pkg.version : null, action: 'added' })

    if (entry.disabled || entry.inBundles === false) bundles.delete(name)
    else if (!outcome.official && (declaresBundle(pkg) || forceBundle)) bundles.add(name)

    if (entry.disabled) {
      const index = bundlesAfterInstall.indexOf(name)
      disabled[name] = index >= 0 ? index : null
      disabledChanged = true
      logSystem(ctx, hooks, `${name} 已按清单保留为停用`)
    } else if (Object.hasOwn(disabled, name)) {
      delete disabled[name]
      disabledChanged = true
    }
  }

  const nextBundles = [...bundles]
  const bundleChanged = nextBundles.length !== bundlesAfterInstall.length
    || nextBundles.some((name, i) => name !== bundlesAfterInstall[i])
  const specsRestored = manifest.restoreNpmSpecs(ctx.profileDir, installedEntries)
  const restored = bundleChanged ? setBundles(ctx.profileDir, nextBundles) : { ok: true, error: null }
  let stateError = false
  if (restored.ok && disabledChanged) {
    try {
      state.writeConsoleState(ctx.profileDir, { disabled, updatedAt: Date.now() })
    } catch (error) {
      stateError = true
      logSystem(ctx, hooks, `停用记录未保存：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const afterBundles = restored.ok ? nextBundles : bundlesAfterInstall
  reportBundleDiff(ctx, hooks, bundlesBefore, afterBundles)
  if (!restored.ok) {
    logSystem(ctx, hooks, `加载状态恢复失败：${restored.error}`)
  }
  if (!specsRestored.ok) {
    logSystem(ctx, hooks, `清单原始安装规格恢复失败：${specsRestored.error}`)
  }

  if (failed.length || !restored.ok || !specsRestored.ok || stateError) {
    ctx.failed = true

    /*
     * 失败原因要按「原因」聚合，不能按「包」平铺。
     *
     * 真实事故：一台没探测到 DSH 安装根的电脑上，清单里 12 个包**每一个**都失败在
     * 同一句「找不到 DSH 自带的 node/pnpm」上，弹窗于是刷了 12 行一模一样的话 ——
     * 用户能拿到的信息量等于 1 行，却得读 12 行才能确认「原来它们都一样」。
     *
     * 所以这里做两件事：
     *   ① 界面文案按原因归并，同一个原因只出现一次，后面跟受影响的包名（太多就截断）；
     *   ② 每条明细仍然逐条进操作日志 —— 「界面折叠」和「信息丢失」是两回事。
     */
    const byDetail = new Map<string, string[]>()
    for (const f of failed) {
      const key = f.detail.trim() || '未知原因'
      const list = byDetail.get(key)
      if (list) list.push(f.name)
      else byDetail.set(key, [f.name])
    }

    const MAX_REASONS = 3
    const MAX_NAMES = 6
    const nameList = (names: string[]): string =>
      names.length <= MAX_NAMES
        ? names.join('、')
        : `${names.slice(0, MAX_NAMES).join('、')} 等 ${names.length} 个`

    const reasons = [...byDetail.entries()].map(([detail, names]) => `${detail}（${nameList(names)}）`)
    const shown = reasons.slice(0, MAX_REASONS).join('；')
    const rest =
      reasons.length > MAX_REASONS ? `；另有 ${reasons.length - MAX_REASONS} 类不同原因，见操作日志` : ''

    for (const f of failed) logSystem(ctx, hooks, `✗ ${f.name}：${f.detail}`)

    const message =
      `清单导入：${installedNames.length} 个装好，${failed.length} 个安装失败` +
      (failed.length ? `（${shown}${rest}）` : '') +
      (restored.ok ? '' : '，加载状态恢复失败，详见操作日志') +
      (specsRestored.ok ? '' : '，原始安装规格恢复失败，详见操作日志') +
      (stateError ? '，停用记录未保存，详见操作日志' : '')
    return finish(ctx, hooks, {
      ok: false,
      /* 部分成功：界面按「部分完成」报，别把装好的那批一起打成红色失败 */
      partial: ctx.changes.length > 0,
      code: run.code || 1,
      message,
      restartRequired: ctx.changes.length > 0
    })
  }

  const loaded = installedNames.filter((name) => bundles.has(name)).length
  const message = `已从清单安装 ${installedNames.length} 个插件，其中 ${loaded} 个进入加载列表`
  return finish(ctx, hooks, { ok: true, code: 0, message, restartRequired: true })
}
