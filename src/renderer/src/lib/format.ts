/**
 * format.ts —— 纯展示层格式化：字节 / 相对时间 / 版本比较 / 来源标签。
 * 这里只做「把数据变成能看的字符串」，不碰任何 IO。
 */

import type { SourceKind, UpdateKind } from '../../../shared/types'

export type Tone = 'neutral' | 'accent' | 'ok' | 'warn' | 'danger'

const EMPTY = '—'

/* ------------------------------- 字节 ------------------------------- */

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const

/** 人类可读的占用大小；null/undefined → 「—」 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return EMPTY
  if (bytes < 0) return EMPTY
  if (bytes < 1024) return `${bytes} B`
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit += 1
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2
  return `${value.toFixed(digits)} ${UNITS[unit]}`
}

/* ------------------------------- 时间 ------------------------------- */

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

/** 本地时间 YYYY-MM-DD HH:mm */
export function formatDateTime(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return EMPTY
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`
}


/** 相对时间；超过 7 天回落成绝对时间 */
export function formatRelativeTime(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return EMPTY
  const diff = Date.now() - ts
  if (diff < 0) return '刚刚'
  const sec = Math.floor(diff / 1000)
  if (sec < 60) return '刚刚'
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min} 分钟前`
  const hour = Math.floor(min / 60)
  if (hour < 24) return `${hour} 小时前`
  const day = Math.floor(hour / 24)
  if (day === 1) return '昨天'
  if (day < 7) return `${day} 天前`
  return formatDateTime(ts)
}


/* ------------------------------- 来源 / 更新类型 ------------------------------- */

const SOURCE_LABEL: Record<SourceKind, string> = {
  npm: 'npm',
  link: 'link',
  file: 'file',
  git: 'git',
  tarball: 'tarball',
  workspace: 'workspace',
  unknown: 'unknown'
}

const SOURCE_TONE: Record<SourceKind, Tone> = {
  npm: 'accent',
  link: 'ok',
  file: 'warn',
  git: 'accent',
  tarball: 'warn',
  workspace: 'ok',
  unknown: 'neutral'
}

export function describeSource(kind: SourceKind): { label: string; tone: Tone } {
  return { label: SOURCE_LABEL[kind] ?? 'unknown', tone: SOURCE_TONE[kind] ?? 'neutral' }
}

const UPDATE_KIND_LABEL: Record<UpdateKind, string> = {
  npm: 'registry 新版本',
  git: '远端有新提交',
  relink: '重新链接本地目录',
  none: '无需更新'
}

export function describeUpdateKind(kind: UpdateKind): string {
  return UPDATE_KIND_LABEL[kind] ?? '无需更新'
}


export function percentOf(done: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0
  return Math.min(100, Math.max(0, Math.round((done / total) * 100)))
}

/** 空值统一显示 */
export function orDash(value: string | null | undefined): string {
  if (value === null || value === undefined) return EMPTY
  const s = String(value).trim()
  return s.length ? s : EMPTY
}
