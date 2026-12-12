/**
 * engine/state.ts —— 插件台自己的 profile 侧写（停用记录）。
 *
 * 落盘位置：<profileDir>\.dsh-console\state.json
 *
 * 为什么需要它：cordis.patch.yml 是 DSH 自己的补丁层，格式受 DSH 约束；
 * 插件台的「停用」语义是「从 dsh.profile.bundles 里移出」——移出前它排在第几位
 * 得自己记下来，才能原样恢复。所以用一份自己的小账本存 disabled 的下标。
 *
 * 浏览时读取失败返回空账本；启停时读写失败由操作层回报，避免显示已保存。
 */

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface ConsoleProfileState {
  /** 包名 → 被移出 bundles 前所在下标（不知道就 null） */
  disabled: Record<string, number | null>
  updatedAt: number
}

function emptyState(): ConsoleProfileState {
  return { disabled: {}, updatedAt: 0 }
}

/** <profileDir>/.dsh-console/state.json */
export function getStatePath(profileDir: string): string {
  return join(String(profileDir ?? ''), '.dsh-console', 'state.json')
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** 只保留「字符串键 → number | null」的条目 */
function normalizeDisabled(raw: unknown): Record<string, number | null> {
  const out: Record<string, number | null> = {}
  if (!isPlainObject(raw)) return out
  for (const [k, v] of Object.entries(raw)) {
    if (!k) continue
    if (v === null || v === undefined) {
      out[k] = null
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = Math.trunc(v)
    } else if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) {
      out[k] = Math.trunc(Number(v))
    }
    // 其它类型一律丢弃
  }
  return out
}

/** 浏览可降级，但写回前不能把损坏的旧账本当成空账本覆盖。 */
export function readConsoleState(profileDir: string, strict = false): ConsoleProfileState {
  try {
    const parsed = JSON.parse(readFileSync(getStatePath(profileDir), 'utf8'))
    if (!isPlainObject(parsed) || !isPlainObject(parsed.disabled)) throw Error('账本格式无效')
    const disabled = normalizeDisabled(parsed.disabled)
    if (strict && Object.keys(disabled).length !== Object.keys(parsed.disabled).length) throw Error('停用记录无效')
    const updatedAt = typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0
    return { disabled, updatedAt }
  } catch (error) {
    if (strict && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw Error('无法读取停用名单，未修改配置')
    return emptyState()
  }
}

/** 原子替换账本；失败不覆盖旧账本，由调用方反馈。 */
export function writeConsoleState(profileDir: string, s: ConsoleProfileState): void {
  const path = getStatePath(profileDir)
  const tmp = `${path}.${process.pid}.tmp`
  const payload: ConsoleProfileState = {
    disabled: normalizeDisabled(s.disabled),
    updatedAt: Number.isFinite(s.updatedAt) ? s.updatedAt : Date.now()
  }
  mkdirSync(dirname(path), { recursive: true })
  try {
    writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
    renameSync(tmp, path)
  } catch (error) {
    try { rmSync(tmp, { force: true }) } catch { /* preserve original error */ }
    throw error
  }
}
