/**
 * dsh.ts —— 桌面端进程控制。
 *
 * 改完 profile 的 package.json / bundles 必须重启 DSH 才生效，这里就是那一刀：
 *   杀掉正在跑的桌面端（taskkill /IM <exe> /F，**不带 /T**）→ 等 1.5 秒 → detached 重新拉起。
 *
 * 为什么不带 /T：/IM 已经能命中全部同镜像名进程，而 /T 会额外把目标的子进程树一起杀 ——
 * 开发期插件台往往就是从 DSH 所在的 shell 里拉起来的，那样等于把自己的进程树一起砍了
 * （详见 dshproc.ts 的 killPids 与 docs/_log.md 第十节）。
 *
 * 失败一律降级成「让用户手动重启」，不抛异常。
 */

import path from 'node:path'
import { spawn } from 'node:child_process'

import * as env from './env'
import { exePath } from './dshproc'

export interface RestartResult {
  ok: boolean
  message: string
}

const RELAUNCH_DELAY_MS = 1500

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function killByName(exeName: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      /*
       * 这里的 `/IM`（按镜像名匹配）已经能一次命中 DSH 的全部进程 ——
       * 主进程、renderer、gpu、utility 跑的都是同一个 `DeepSeek Harness.exe`。
       * 所以**不要**再加 `/T`：`/T` 是「连这些进程的整棵子进程树一起砍」，
       * 而插件台在开发期就是从 DSH 的 shell 里被拉起来的，
       * 加了 `/T` 会把插件台自己也带走（现场：「退出 DSH」之后插件台窗口一起消失）。
       */
      const proc = spawn('taskkill', ['/IM', exeName, '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        shell: false
      })
      proc.on('error', () => resolve())
      proc.on('close', () => resolve())
      /* taskkill 卡住也别把上层吊死 */
      setTimeout(resolve, 5000)
    } catch {
      resolve()
    }
  })
}

function relaunch(exe: string): boolean {
  try {
    const child = spawn(exe, [], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      shell: false,
      cwd: path.dirname(exe)
    })
    child.on('error', () => {})
    child.unref()
    return true
  } catch {
    return false
  }
}

/**
 * 重启 DSH 桌面端。
 * - 找不到 exe → ok:false，让用户手动重启；
 * - 杀掉失败不影响拉起（可能本来就没在跑）。
 */
export async function restartDsh(): Promise<RestartResult> {
  if (!env.getInstallRoot()) await env.enrichInstallRoot()
  const exe = exePath()
  if (!exe) {
    return { ok: false, message: '没找到 DSH 桌面端可执行文件，请手动重启 DSH' }
  }

  const exeName = path.basename(exe)
  await killByName(exeName)
  await sleep(RELAUNCH_DELAY_MS)

  const launched = relaunch(exe)
  if (!launched) {
    return { ok: false, message: `没能拉起 ${exeName}，请手动重启 DSH` }
  }
  return { ok: true, message: '已重启 DSH' }
}

/** 只查不改：桌面端 exe 在哪（UI 的「打开安装目录」用得上） */
export function locateExe(): string | null {
  try {
    return exePath()
  } catch {
    return null
  }
}
