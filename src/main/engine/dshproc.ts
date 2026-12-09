/**
 * engine/dshproc.ts —— DSH 桌面端的进程状态探测与启停。
 *
 * 为什么不用 Electron 的 app.relaunch：插件装完要重启的是**被管理的那个 DSH**，
 * 也就是装在 `env.getInstallRoot()`（用户机器上 D:\Dowloads\DeepSeekHarness）里的
 * 那个桌面端。进程名只能用于筛候选，结束进程前必须校验完整可执行文件路径。
 *
 * 三个坑：
 *   1. exe 名带空格（`DeepSeek Harness.exe`），比路径字符串更稳；
 *   2. 环境里可能残留 `ELECTRON_RUN_AS_NODE`，会让 Electron 退化成纯 Node 启动，
 *      必须从子进程 env 里显式删掉；
 *   3. 所有对外函数都不许抛 —— 界面层拿不到结果比拿到「失败」更糟。
 */

import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'

import * as env from './env'
import { diag } from '../diagnostics'

import type { DshActionResult, DshStatus } from '../../shared/types'

/* ------------------------------------------------------------------ *
 * 常量
 * ------------------------------------------------------------------ */

const TASKLIST = 'tasklist.exe'
const POWERSHELL = 'powershell.exe'

/** 启动后确认进程真的起来的轮询参数 */
const START_POLL_INTERVAL_MS = 500
const START_POLL_TIMEOUT_MS = 15000
/** 强杀后等待进程消失 */
const FORCE_WAIT_MS = 1500
/** 子进程输出上限，防止 tasklist 输出撑爆内存 */
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024
/** exe 探测结果缓存：同一个 installRoot 只扫一次目录 */
const exeCache = new Map<string, string>()

/* ------------------------------------------------------------------ *
 * 小工具
 * ------------------------------------------------------------------ */

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function textOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/* ------------------------------------------------------------------ *
 * exe 定位
 * ------------------------------------------------------------------ */

/** 明显不是主程序的：卸载器 / 辅助工具 / 非 exe */
function isUninstallerLike(name: string): boolean {
  const lower = name.toLowerCase()
  return (
    lower.startsWith('unins') ||
    lower.includes('uninstall') ||
    lower.includes('卸载') ||
    lower.includes('setup') ||
    lower.includes('installer')
  )
}

/**
 * 在 installRoot 根目录里挑主可执行文件。
 * 规则：只看根目录（不递归进 resources\，那里是 electron.exe 之类），
 * 先比对已知名称，再查同一安装目录内名字带 Harness / DeepSeek / DSH 的程序。
 */
function pickExeFile(files: string[]): string | null {
  const exes = files.filter(
    (f) => f.toLowerCase().endsWith('.exe') && !isUninstallerLike(f)
  )
  if (exes.length === 0) return null

  for (const name of env.DSH_EXE_NAMES) {
    const exact = exes.find((file) => file.toLowerCase() === name.toLowerCase())
    if (exact) return exact
  }
  return exes.filter((file) => /harness|deepseek|dsh/i.test(file)).sort((a, b) => a.length - b.length)[0] ?? null
}

/** 拿 exe 绝对路径；找不到返回 null。永不抛。 */
function locateExePath(): string | null {
  let installRoot: string | null = null
  try {
    installRoot = env.getInstallRoot()
  } catch {
    installRoot = null
  }
  if (!installRoot) return null

  const cached = exeCache.get(installRoot)
  if (cached !== undefined) {
    if (existsSync(cached)) return cached
    // 文件被删了，丢缓存重扫
    exeCache.delete(installRoot)
  }

  let picked: string | null = null
  try {
    if (existsSync(installRoot)) {
      const entries = readdirSync(installRoot, { withFileTypes: true })
      const files = entries.filter((e) => e.isFile() || e.isSymbolicLink()).map((e) => e.name)
      picked = pickExeFile(files)

      // 目录里没有？那就认「和安装目录同名」的那个 exe 兜底
      if (!picked) {
        const dirBase = basename(installRoot).toLowerCase()
        const same = files.find(
          (f) => f.toLowerCase() === `${dirBase}.exe` && !isUninstallerLike(f)
        )
        picked = same ?? null
      }
    }
  } catch {
    picked = null
  }

  const full = picked ? join(installRoot, picked) : null
  if (full) exeCache.set(installRoot, full)
  return full
}

/** 带缓存地对外暴露（供下方 status 使用） */
export function exePath(): string | null {
  return locateExePath()
}

/** env.getInstallRoot() 的永不抛版本 —— 探测代码出错不该把进程控制一起带崩 */
function safeInstallRoot(): string | null {
  try {
    return env.getInstallRoot()
  } catch {
    return null
  }
}

/* 这里原来有个 safeCheckRuntime()：env.checkRuntime() 的永不抛包装。
 * 「启动 DSH」这条路上唯一的失败原因其实是「找不到桌面端 exe」，
 * 它由 start() 里直接读 before.installRoot / before.exePath 说清，
 * 不需要再借运行时的口径 —— 借过来反而会说成「缺 Node 运行时」。
 * 留着这个没人调的函数只会让下一个人以为启动还要过运行时预检，所以删掉。 */

/* ------------------------------------------------------------------ *
 * 进程枚举
 * ------------------------------------------------------------------ */

/** 跑一个命令并把 stdout 收全；失败/超时返回 null，永不抛 */
function runCapture(
  file: string,
  args: string[],
  timeoutMs: number
): Promise<{ code: number | null; stdout: string } | null> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn> | null = null
    let settled = false
    let timer: NodeJS.Timeout | null = null

    const finish = (value: { code: number | null; stdout: string } | null): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      timer = null
      resolve(value)
    }

    try {
      child = spawn(file, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore']
      })
    } catch {
      finish(null)
      return
    }

    let out = ''
    let oversized = false

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      if (oversized) return
      out += chunk
      if (out.length > MAX_OUTPUT_BYTES) {
        oversized = true
        out = ''
      }
    })

    timer = setTimeout(() => {
      try {
        child?.kill()
      } catch {
        /* 忽略 */
      }
      finish(null)
    }, timeoutMs)

    child.once('error', () => finish(null))
    child.once('close', (code) => finish(oversized ? null : { code, stdout: out }))
  })
}

/** A successful tasklist with no matching rows is a real stopped state. */
async function pidsViaTasklist(target: string): Promise<number[] | null> {
  const res = await runCapture(TASKLIST, ['/FI', `IMAGENAME eq ${target}`, '/FO', 'CSV', '/NH'], 4000)
  if (!res || res.code !== 0) return null
  const want = target.toLowerCase()
  const pids = new Set<number>()
  for (const line of res.stdout.split(/\r?\n/)) {
    const cols = line.trim().split('","')
    const name = cols[0]?.replace(/^"|"$/g, '').toLowerCase()
    if (name !== want) continue
    const pid = Number(cols[1]?.replace(/"/g, '').replace(/,/g, '').trim())
    if (!Number.isSafeInteger(pid) || pid <= 0) return null
    pids.add(pid)
  }
  return [...pids]
}

/** Fallback only when tasklist fails; an empty successful command means no match. */
async function pidsViaPowerShell(target: string): Promise<number[] | null> {
  const procName = target.replace(/\.exe$/i, '').replace(/'/g, "''")
  const script = `$ErrorActionPreference = 'Stop'; Get-Process | Where-Object { $_.ProcessName -eq '${procName}' } | Select-Object -ExpandProperty Id`
  const res = await runCapture(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], 4000)
  if (!res || res.code !== 0) return null
  const pids = new Set<number>()
  for (const line of res.stdout.trim().split(/\s+/)) {
    if (!line) continue
    const pid = Number(line)
    if (!Number.isSafeInteger(pid) || pid <= 0) return null
    pids.add(pid)
  }
  return [...pids]
}

/**
 * Pin each process handle before inspecting its image. Kill through that same Process
 * object (never launch a second command by PID), so an exit/recycled PID cannot turn
 * a verified candidate into a different process. If any candidate cannot be inspected,
 * the PowerShell command exits without terminating any candidate.
 */
async function inspectCandidates(target: string, pids: number[], terminate: boolean): Promise<number[] | null> {
  if (pids.length === 0) return []
  if (pids.some((pid) => !Number.isSafeInteger(pid) || pid < 1 || pid > 0x7fffffff)) return null
  const quote = (value: string) => `'${value.replace(/'/g, "''")}'`
  const protectedPids = [process.pid, process.ppid].join(',')
  const script = `
$ErrorActionPreference = 'Stop'
$expected = [IO.Path]::GetFullPath(${quote(target)})
$terminate = ${terminate ? '$true' : '$false'}
$matchedProcesses = @()
$opened = @()
try {
  foreach ($candidate in @(${pids.slice().sort((a, b) => b - a).join(',')})) {
    try { $item = [Diagnostics.Process]::GetProcessById($candidate) }
    catch [ArgumentException] { continue }
    catch { exit 1 }
    $opened += $item
    try {
      $null = $item.Handle
      if ($item.HasExited) { continue }
      $path = $item.MainModule.FileName
      if (!$path) { exit 1 }
      if (![string]::Equals([IO.Path]::GetFullPath($path), $expected, [StringComparison]::OrdinalIgnoreCase)) { continue }
      if ($terminate -and $candidate -in @(${protectedPids})) { exit 1 }
      $matchedProcesses += $item
    } catch { try { if ($item.HasExited) { continue } } catch {}; exit 1 }
  }
  foreach ($item in $matchedProcesses) {
    if ($terminate -and !$item.HasExited) {
      try { $item.Kill() } catch { if (!$item.HasExited) { exit 1 } }
    }
    [Console]::WriteLine($item.Id)
  }
} finally {
  foreach ($item in $opened) { $item.Dispose() }
}
`
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const res = await runCapture(POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], 6000)
  if (!res || res.code !== 0) return null
  const candidates = new Set(pids)
  const matched = new Set<number>()
  for (const entry of res.stdout.trim().split(/\s+/)) {
    if (!entry) continue
    if (!/^\d+$/.test(entry) || !candidates.has(Number(entry))) return null
    matched.add(Number(entry))
  }
  return [...matched].sort((a, b) => a - b)
}

let pendingStatus: { path: string; result: Promise<DshStatus> } | null = null

/** Cheap advisory scan; mutation paths use inspect() to verify the installation. */
export function status(): Promise<DshStatus> {
  return candidateStatus(locateExePath(), safeInstallRoot())
}

async function candidateStatus(target: string | null, installRoot = safeInstallRoot()): Promise<DshStatus> {
  const base: DshStatus = { running: false, pids: [], exePath: target, installRoot, checkedAt: Date.now() }
  if (!target) return base
  if (pendingStatus?.path === target) return pendingStatus.result

  const result = (async () => {
    const imageName = basename(target)
    const pids = (await pidsViaTasklist(imageName)) ?? (await pidsViaPowerShell(imageName))
    if (pids === null) return { ...base, probeError: '无法读取 DSH 进程状态' }
    return { ...base, running: pids.length > 0, pids: pids.sort((a, b) => a - b) }
  })()
  pendingStatus = { path: target, result }
  try { return await result }
  finally { if (pendingStatus?.result === result) pendingStatus = null }
}

async function inspect(target: string, terminate = false): Promise<DshStatus> {
  const candidates = await candidateStatus(target)
  if (candidates.probeError) return candidates
  if (terminate && locateExePath() !== target) {
    return { ...candidates, running: false, pids: [], probeError: 'DSH 安装位置已变化，未请求结束进程' }
  }
  const pids = await inspectCandidates(target, candidates.pids, terminate)
  if (pids === null) return { ...candidates, running: false, pids: [], probeError: '无法核实 DSH 进程路径，未确认退出状态' }
  return { ...candidates, running: pids.length > 0, pids }
}

/* ------------------------------------------------------------------ *
 * 子进程 env
 * ------------------------------------------------------------------ */

/**
 * 构造给 DSH 用的环境变量副本。
 * 关键：删掉 ELECTRON_RUN_AS_NODE —— 有它在，Electron 会被当成纯 Node 跑，
 * 界面永远出不来（我们踩过这个坑）。再顺手清掉几个会干扰的 Electron 变量。
 */
export function childEnvForDsh(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...process.env }
  delete out['ELECTRON_RUN_AS_NODE']
  delete out['ELECTRON_NO_ATTACH_CONSOLE']
  delete out['ELECTRON_FORCE_IS_PACKAGED']
  delete out['ELECTRON_ENABLE_LOGGING']
  if (extra) {
    for (const [k, v] of Object.entries(extra)) out[k] = v
  }
  return out
}

/* ------------------------------------------------------------------ *
 * start / stop
 * ------------------------------------------------------------------ */

function resultOf(ok: boolean, message: string, st: DshStatus): DshActionResult {
  return { ok, message, status: st }
}

/** 轮询等到进程出现，或超时 */
async function waitUntilRunning(target: string, timeoutMs: number): Promise<DshStatus | null> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const st = await inspect(target)
    if (st.running) return st
    if (Date.now() >= deadline) return null
    await sleep(START_POLL_INTERVAL_MS)
  }
}

/** 轮询等到进程消失，或超时 */
async function waitUntilStopped(target: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const st = await inspect(target)
    if (!st.probeError && !st.running) return true
    if (Date.now() >= deadline) return false
    await sleep(START_POLL_INTERVAL_MS)
  }
}

export async function start(expectedExe?: string): Promise<DshActionResult> {
  /*
   * 先补一刀异步探测。
   *
   * 为什么：同步路由（env.ts 的 installRootCandidates）只能靠命名约定猜 —— 设置、环境变量、
   * 提示文件、几个常见目录名。全新电脑上这些全落空，而**注册表与运行中的进程是当场就有的**
   * （安装器写进去的 DisplayName/InstallLocation/UninstallString）。它们是异步的（要起进程），
   * 所以放在这里：start() 本来就是 async，用户点「启动」也不在乎多花几百毫秒。
   * 只在「自己没拿到根」时才跑 —— 手上有就没必要再拉 PowerShell。
   */
  if (!expectedExe && !safeInstallRoot()) {
    try {
      await env.enrichInstallRoot()
    } catch {
      /* 探测失败不改变行为：下面照样报「找不到」并给出设置入口 */
    }
  }

  const executable = locateExePath()
  if (expectedExe && executable !== expectedExe) return resultOf(false, 'DSH 安装位置已变化，未启动', await status())
  const before = executable ? await inspect(executable) : await status()
  if (before.probeError) return resultOf(false, before.probeError, before)
  if (before.running) {
    return resultOf(true, `DSH 已经在运行（PID ${before.pids.join('、')}）`, before)
  }

  const target = before.exePath
  if (!target || !existsSync(target)) {
    const shown = target ?? (before.installRoot ? join(before.installRoot, '<未找到 .exe>') : '<安装目录未知>')
    /* ★ 这里是**唯一**真正需要安装根的地方，所以文案必须只谈安装根。
     *   以前这里借了 checkRuntime() 的 message/fix —— 那条现在只谈 node/pnpm
     *   （因为装插件只需要 .dsh），借过来就会说成「缺 Node 运行时」，
     *   而用户真正缺的是桌面端装在哪。两件事分开说，别互相借文案。
     * 三种情形三种出路，别用一句话糊弄：
     *   ① 填了目录、目录里没扫到 exe → 「选程序文件」一步到位（防呆极限形态）
     *   ② 连目录都没有 → 同上，直接选程序文件比理解「安装根」快得多
     *   ③ 目录都没有且用户不想指 → 手动打开 DSH 永远是保底 */
    const fix = before.installRoot
      ? '那个目录里没找到 DeepSeek Harness 的程序文件（exe）。最稳的办法：设置里点「选程序文件…」，直接指到 DeepSeek Harness.exe —— 不用管目录结构长什么样。'
      : '到设置里点「选程序文件…」直接指到 DeepSeek Harness.exe（或者把「安装根」指到它的安装目录），也可以先手动打开 DSH。'
    return resultOf(false, `找不到 DSH 可执行文件：${shown}。${fix}`, before)
  }

  if (locateExePath() !== target) return resultOf(false, 'DSH 安装位置已变化，未启动', await status())
  const cwd = before.installRoot ?? undefined

  try {
    const child = spawn(target, [], {
      detached: true,
      stdio: 'ignore',
      cwd,
      windowsHide: false,
      env: childEnvForDsh()
    })
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject)
      child.once('spawn', resolve)
    })
    child.unref()
  } catch (err) {
    const after = await inspect(target)
    return resultOf(false, `启动 DSH 失败：${textOf(err)}`, after)
  }

  const st = await waitUntilRunning(target, START_POLL_TIMEOUT_MS)
  if (st) {
    return resultOf(true, 'DSH 已启动', st)
  }
  const after = await inspect(target)
  return resultOf(false, '进程已拉起，但 15 秒内没检测到它在运行', after)
}

/** Only the selected installation may be terminated; basename matches are candidates. */
export async function stop(expectedExe?: string): Promise<DshActionResult> {
  const target = locateExePath()
  if (!target || (expectedExe && target !== expectedExe)) {
    return resultOf(false, 'DSH 安装位置无法确认，未退出', await status())
  }

  let signaled = 0
  for (let round = 0; round < 3; round += 1) {
    if (locateExePath() !== target) return resultOf(false, 'DSH 安装位置已变化，停止后续退出操作', await status())
    const attempted = await inspect(target, true)
    if (attempted.probeError) return resultOf(false, attempted.probeError, attempted)
    signaled += attempted.pids.length
    if (!attempted.running) {
      return resultOf(true, signaled ? '已结束 DSH 进程；未保存的会话可能丢失' : '当前安装的 DSH 未运行', attempted)
    }
    diag('stop', `已按安装路径核实并请求结束 ${attempted.pids.length} 个 DSH 进程`)
    if (await waitUntilStopped(target, FORCE_WAIT_MS)) {
      const after = await inspect(target)
      if (after.probeError) return resultOf(false, after.probeError, after)
      if (!after.running) return resultOf(true, 'DSH 已退出；未保存的会话可能丢失', after)
    }
  }
  const after = await inspect(target)
  if (after.probeError) return resultOf(false, after.probeError, after)
  return resultOf(!after.running, after.running ? '当前安装的 DSH 仍在运行' : 'DSH 已退出；未保存的会话可能丢失', after)
}

/* ------------------------------------------------------------------ *
 * watch
 * ------------------------------------------------------------------ */

let stopWatch: (() => void) | null = null
const statusListeners = new Set<(value: DshStatus) => void>()

export function subscribeStatus(listener: (value: DshStatus) => void): () => void {
  statusListeners.add(listener)
  return () => { statusListeners.delete(listener) }
}

/** Detect external process changes only while the console is visible and focused. */
export function watch(cb: (s: DshStatus) => void, isActive: () => boolean, intervalMs = 6000): () => void {
  stopWatch?.()
  const period = Number.isFinite(intervalMs) && intervalMs > 0 ? Math.floor(intervalMs) : 6000
  let watching = true
  let reading = false
  let published: string | undefined
  const tick = async (): Promise<void> => {
    if (!watching || reading || !isActive()) return
    reading = true
    try {
      const st = await status()
      if (!watching || !isActive()) return
      cb(st)
      const key = JSON.stringify([st.running, st.pids, st.exePath, st.installRoot, st.probeError])
      if (published === key) return
      published = key
      for (const listener of statusListeners) {
        try { listener(st) } catch { /* one listener must not block others */ }
      }
    } catch {
      // Keep monitoring if the reader or subscriber fails.
    } finally { reading = false }
  }
  const timer = setInterval(() => { void tick() }, period)
  timer.unref()
  void tick()
  const stop = () => {
    watching = false
    clearInterval(timer)
    if (stopWatch === stop) stopWatch = null
  }
  stopWatch = stop
  return stop
}
