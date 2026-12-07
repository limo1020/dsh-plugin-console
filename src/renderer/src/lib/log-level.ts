import type { ActivityEntry, ActivityLevel } from '../../../shared/types'

export type LogLevel = ActivityLevel | 'success'

export const LOG_LEVEL_LABELS: Record<LogLevel, string> = {
  error: '错误',
  warn: '警告',
  success: '成功',
  info: '信息'
}

/** The stored levels are unchanged. Only recognized, clean app summaries
 * receive a success badge, never a raw subprocess line containing “完成”. */
export function displayLogLevel({ level, source, message, runId, detail }: ActivityEntry): LogLevel {
  if (level !== 'info' || !runId || !detail) return level
  if (source === 'operations' && !message.includes('安装命令有警告') && /^(?:安装插件|卸载插件|更新插件|批量更新|启用插件|停用插件|修复依赖|导入清单|回退插件)完成 · /.test(message) &&
      /^耗时 \d+ ms · 退出码 0(?:\r?\n|$)/.test(detail)) return 'success'
  if (source === 'updates' && message.startsWith('更新检查完成 · ') &&
      /^可更新 \d+ · 失败 0 · 跳过 \d+ · /.test(detail)) return 'success'
  return 'info'
}
