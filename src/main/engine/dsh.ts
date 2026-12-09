import * as env from './env'
import { exePath, start, stop } from './dshproc'

export interface RestartResult {
  ok: boolean
  message: string
}

/** Restart the managed desktop app, and only report a restart after seeing its process. */
export async function restartDsh(): Promise<RestartResult> {
  if (!env.getInstallRoot()) await env.enrichInstallRoot()
  const executable = exePath()
  if (!executable) return { ok: false, message: '没找到 DSH 桌面端可执行文件，请手动重启 DSH' }
  const stopped = await stop(executable)
  if (!stopped.ok) return { ok: false, message: stopped.message }
  if (exePath() !== executable) return { ok: false, message: 'DSH 安装位置已变化，请手动启动 DSH' }
  const started = await start(executable)
  if (!started.ok) return { ok: false, message: started.message }
  return { ok: true, message: '已检测到 DSH 进程；插件加载尚未验证' }
}
