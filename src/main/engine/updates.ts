/**
 * updates.ts —— 更新检查。
 *
 * 只做「判定」，不做任何写操作：对每个包算出 latestVersion / updateAvailable /
 * updateKind / updateError / checkedAt，覆盖回 PluginRecord 返回给 UI。
 * 真正执行升级由 ops.ts 里的 pnpm 逻辑负责（updateKind 就是给它的提示）。
 *
 * 单包的任何异常都被吃掉，折成 updateError 中文说明；本模块不抛。
 */

import type { PluginRecord, SourceKind, UpdateCheckProgress, UpdateKind } from '../../shared/types'
import { listPlugins } from './inventory'
import { registryPackument } from './net'
import { gitUrlFromSpec, latestGitTag } from './remote'
import { get as getSettings } from './settings'
import { classifySpec } from './spec'
import { activity } from '../activity'

import { compareVersions } from './version-order'

/* ------------------------------------------------------------------ *
 * 小工具
 * ------------------------------------------------------------------ */

/** 40 位 commit sha（前后不接十六进制字符，避免误判普通字符串） */
const SHA40 = /(?:^|[^0-9a-fA-F])([0-9a-fA-F]{40})(?:$|[^0-9a-fA-F])/

const BUILTIN_PREFIX = '@deepseek-ai/'

function errText(e: unknown): string {
  const s = e instanceof Error ? e.message : String(e)
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > 160 ? `${t.slice(0, 160)}…` : t
}

function concurrencyOf(): number {
  let n = 6
  try {
    const raw = getSettings().concurrency
    if (typeof raw === 'number' && Number.isFinite(raw)) n = Math.floor(raw)
  } catch {
    /* 设置没就绪 → 默认 6 */
  }
  if (n < 1) return 1
  if (n > 16) return 16
  return n
}

function sourceKindOf(rec: PluginRecord): SourceKind {
  return rec.sourceKind ?? classifySpec(rec.spec)
}

type Verdict = NonNullable<PluginRecord['updateCheckResult']>
type CheckedPlugin = PluginRecord & { updateCheckResult: Verdict }
type TagRequests = Map<string, ReturnType<typeof latestGitTag>>

/** 每次都构造完整结果。上轮的远端坐标、版本和错误不能泄漏到本轮。 */
function checked(
  rec: PluginRecord, result: Verdict, updateKind: UpdateKind,
  { latestVersion = null, updateError = null, remoteSpec = null }:
    Partial<Pick<PluginRecord, 'latestVersion' | 'updateError' | 'remoteSpec'>> = {}
): CheckedPlugin {
  const updateAvailable = result === 'ok' && !!latestVersion &&
    (!rec.version || compareVersions(latestVersion, rec.version) > 0)
  return {
    ...rec, latestVersion, remoteSpec, updateError, updateKind, updateAvailable,
    checkedAt: Date.now(), updateCheckResult: result
  }
}

async function checkOne(rec: PluginRecord, tags: TagRequests): Promise<CheckedPlugin> {
  if (rec.name.startsWith(BUILTIN_PREFIX) && !rec.installed) return checked(rec, 'skipped', 'none')
  const kind = sourceKindOf(rec)
  switch (kind) {
    case 'npm': {
      const pack = await registryPackument(rec.name)
      if (pack.notFound || pack.error || !pack.latest) {
        const fallback = pack.notFound ? 'npm registry 上没有这个包' : '拿不到 npm registry 上的 latest 版本'
        return checked(rec, 'error', 'npm', { updateError: pack.error ?? fallback })
      }
      if (!rec.version) return checked(rec, 'error', 'npm', {
        latestVersion: pack.latest, updateError: 'node_modules 里没有这个包，需要重新安装'
      })
      return checked(rec, 'ok', 'npm', { latestVersion: pack.latest })
    }
    case 'git':
    case 'file': {
      // 从本地 tarball 追溯仓库只用已安装包的声明，不把本地路径当作远端坐标。
      if (kind === 'file' && (!rec.installed || !rec.remoteGitUrl)) return checked(rec, 'skipped', 'none')
      if (kind === 'git' && SHA40.test(rec.spec ?? '')) {
        return checked(rec, 'skipped', 'git', { updateError: '已锁定 commit，不自动更新' })
      }
      const url = rec.remoteGitUrl ?? gitUrlFromSpec(rec.spec)
      if (!url) return checked(rec, 'skipped', 'git', { updateError: '这个 git 来源看不出仓库地址，没法查远端版本' })

      // 同仓库只查一次标签；仍按各自的已装版本单独判定。下一轮重新查询。
      let request = tags.get(url)
      if (!request) {
        request = latestGitTag(url)
        tags.set(url, request)
      }
      const response = await request
      if (!response.ok) return checked(rec, 'error', 'git', { updateError: response.error })
      return checked(rec, 'ok', 'git', { latestVersion: response.latest.version, remoteSpec: response.latest.spec })
    }
    case 'tarball':
      return checked(rec, 'skipped', 'none', { updateError: '远程 tarball，无法比较版本' })
    case 'link':
      return checked(rec, 'skipped', 'relink')
    default:
      return checked(rec, 'skipped', 'none')
  }
}

/**
 * 检查更新。返回 `{ [包名]: 更新后的完整 PluginRecord }`，只含本次真正检查过的包。
 * names 传了就只查这些；不传则全量。
 */
export async function checkUpdates(
  profile: string,
  names: string[] | undefined,
  onProgress?: (p: UpdateCheckProgress) => void,
  runId?: string,
  inventorySnapshot?: readonly PluginRecord[]
): Promise<Record<string, PluginRecord>> {
  const out: Record<string, PluginRecord> = {}
  const started = Date.now()

  const wanted = names?.length ? new Set(names.filter((name) => typeof name === 'string' && name)) : undefined
  let targets: readonly PluginRecord[]
  try {
    targets = inventorySnapshot
      ? (wanted ? inventorySnapshot.filter((r) => wanted.has(r.name)) : inventorySnapshot)
      : await listPlugins(profile, { onlyNames: wanted })
  } catch (e) {
    console.warn('[updates] listPlugins 失败：', errText(e))
    activity('updates', 'error', `无法读取 ${profile} 的插件清单`, { detail: errText(e), runId })
    return out
  }

  const total = targets.length
  activity('updates', 'info', `检查更新 · ${profile} · ${total} 个插件`, { runId })
  if (total === 0) return out

  const emit = (name: string, result: Verdict, doneCount: number): void => {
    if (!onProgress) return
    try {
      onProgress({ profile, done: doneCount, total, name, result })
    } catch {
      /* UI 回调出错不影响检查 */
    }
  }

  const tags: TagRequests = new Map()
  let cursor = 0
  let done = 0
  let failed = 0
  let skipped = 0
  let available = 0

  const worker = async (): Promise<void> => {
    for (;;) {
      const idx = cursor++
      if (idx >= total) return
      const rec = targets[idx]!
      const startedItem = Date.now()
      let record: CheckedPlugin
      try {
        record = await checkOne(rec, tags)
      } catch (e) {
        record = checked(rec, 'error', 'none', { updateError: `检查失败：${errText(e)}` })
      }
      out[rec.name] = record
      const result = record.updateCheckResult
      failed += Number(result === 'error')
      skipped += Number(result === 'skipped')
      available += Number(record.updateAvailable === true)
      const label = result === 'error' ? '检查失败' :
        result === 'skipped' ? '已跳过' : record.updateAvailable ? '可更新' : '已检查'
      activity('updates', result === 'error' ? 'error' : 'info', `${rec.name} · ${label}`, {
        runId,
        detail: [
          `来源 ${sourceKindOf(rec)} · ${Date.now() - startedItem} ms`,
          `已装 ${rec.version ?? '—'} · 远端 ${record.latestVersion ?? '—'}`,
          record.updateError ?? (result === 'skipped' ? `跳过 ${sourceKindOf(rec)} 来源的版本比较` : ''),
          record.remoteSpec ?? ''
        ].filter(Boolean).join('\n')
      })
      done++
      emit(rec.name, result, done)
    }
  }

  const lanes = Math.min(concurrencyOf(), total)
  await Promise.all(Array.from({ length: lanes }, () => worker()))
  activity('updates', failed ? 'warn' : 'info', `更新检查完成 · ${profile}`, {
    runId,
    detail: `可更新 ${available} · 失败 ${failed} · 跳过 ${skipped} · 共 ${total} 个 · ${(Date.now() - started)} ms`
  })

  return out
}
