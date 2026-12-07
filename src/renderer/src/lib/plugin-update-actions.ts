import type { OpRequest, OpResult, PluginRecord } from '../../../shared/types'
import type { ConfirmRequest, ConsoleState, ToastLevel } from './store'
import { previewUpdateRows, retryableUpdateNames, updateResultRows } from './update-feedback'

/** Shared by the batch selection controls and the update confirmation. */
function canBatchUpdate(rec: PluginRecord): boolean {
  return (
    rec.updateAvailable === true &&
    rec.installed &&
    !rec.builtin &&
    rec.sourceKind !== 'link' &&
    rec.sourceKind !== 'workspace'
  )
}

export function isUpdateTarget(rec: PluginRecord): boolean {
  return canBatchUpdate(rec) && !rec.updateHeld
}

/** Keep the chosen version stable between confirmation and execution. */
function updateVersions(list: PluginRecord[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const p of list) {
    if (typeof p.latestVersion === 'string' && p.latestVersion !== '') out[p.name] = p.latestVersion
  }
  return out
}

/** Preserve the checked Git coordinate rather than reinstalling a stale source. */
function updateSpecs(list: PluginRecord[]): Record<string, string> | undefined {
  const out: Record<string, string> = {}
  for (const p of list) {
    if (typeof p.remoteSpec === 'string' && p.remoteSpec !== '') out[p.name] = p.remoteSpec
  }
  return Object.keys(out).length > 0 ? out : undefined
}

interface UpdateActionsRuntime {
  readState: () => Pick<ConsoleState, 'activeProfile' | 'picks' | 'plugins'>
  isRunning: () => boolean
  isEnvFailure: (result: OpResult) => boolean
  requestConfirm: (request: ConfirmRequest) => void
  runOp: (request: OpRequest, label: string) => Promise<OpResult | null>
  toast: (level: ToastLevel, title: string) => void
}

/** Owns preview, dispatch and retry. The store provides current state and generic operation handling. */
export function createPluginUpdateActions({
  readState, isRunning, isEnvFailure, requestConfirm, runOp, toast
}: UpdateActionsRuntime) {
  function prepare(
    profile: string, list: PluginRecord[], kind: 'update' | 'update-all', label: string, heldCount = 0
  ): void {
    if (isRunning()) return
    const labelWithCount = list.length === 1 ? `更新 ${list[0]?.name}` : `${label}（${list.length} 个）`
    requestConfirm({
      title: `${labelWithCount}？`,
      message: `配置：${profile}。请核对计划安装的版本。`,
      updateRows: previewUpdateRows(list),
      notes: ['更新后需重启 DSH 才能加载新版本。',
        ...(heldCount ? [`已跳过 ${heldCount} 个锁定插件，仍可从详情手动更新。`] : [])],
      confirmLabel: label,
      onConfirm: () => {
        if (profile !== readState().activeProfile) {
          toast('warn', '当前配置已切换，请重新预览更新')
          return
        }
        void (async () => {
          const result = await runOp({
            kind, profile, targets: list.map((p) => p.name), versions: updateVersions(list), specs: updateSpecs(list),
            updateFrom: Object.fromEntries(list.map(({ name, version, spec }) => [name, { version, spec }]))
          }, labelWithCount)
          if (!result || isEnvFailure(result)) return
          const rows = updateResultRows(list, result)
          const wanted = retryableUpdateNames(rows)
          const retry = list.filter((p) => wanted.has(p.name))
          requestConfirm({
            title: '更新结果',
            message: result.message,
            operationFailure: result.ok ? undefined : result,
            updateRows: rows,
            notes: result.restartRequired ? ['检测到写入变更；重启 DSH 后才会加载磁盘上的版本。'] : [],
            confirmLabel: retry.length ? `重试未完成项（${retry.length}）` : '完成',
            cancelLabel: '关闭',
            closeOnly: retry.length === 0,
            onConfirm: retry.length ? () => {
              if (profile !== readState().activeProfile) {
                toast('warn', '请切回原配置后重新检查更新')
                return
              }
              prepare(profile, retry, kind, '重试更新')
            } : undefined
          })
        })()
      }
    })
  }

  async function updateOne(rec: PluginRecord): Promise<void> {
    prepare(rec.profile, [rec], 'update', '更新')
  }

  async function updateBatch(selectedOnly: boolean): Promise<void> {
    if (isRunning()) return
    const { activeProfile: profile, picks, plugins } = readState()
    if (!profile) return
    const selected = new Set(picks)
    const candidates = plugins.filter((p) =>
      p.profile === profile && canBatchUpdate(p) && (!selectedOnly || selected.has(p.name)))
    const list = candidates.filter(isUpdateTarget)
    const heldCount = candidates.length - list.length
    if (!list.length) {
      toast('info', heldCount ? '可更新插件均已锁定批量更新' : selectedOnly ? '勾选项中没有可更新的插件' : '没有可更新的插件')
      return
    }
    prepare(profile, list, 'update-all', selectedOnly ? '更新选中' : '更新全部', heldCount)
  }

  function rollbackOne(rec: PluginRecord): void {
    const checkpoint = rec.rollback
    if (!checkpoint || isRunning()) return
    requestConfirm({
      title: `回退 ${rec.name}？`,
      message: `配置：${rec.profile}。重新安装记录中的 npm 版本并恢复此插件的加载位置。`,
      updateRows: [{ name: rec.name, before: rec.version, target: checkpoint.version,
        detail: '只请求安装这个插件。旧版本需能从 npm 源下载，目标版本会被精确写入。' }],
      notes: ['需要 DSH 官方运行时与文件锁；回退后重启 DSH。不会整份恢复旧配置。'],
      confirmLabel: '回退',
      onConfirm: () => {
        if (rec.profile !== readState().activeProfile) {
          toast('warn', '当前配置已切换，请重新检查回退点')
          return
        }
        void runOp({ kind: 'rollback', profile: rec.profile, targets: [rec.name], rollbackId: checkpoint.id },
          `回退 ${rec.name}`)
      }
    })
  }

  async function toggleUpdateHold(rec: PluginRecord): Promise<void> {
    if (isRunning() || rec.profile !== readState().activeProfile) return
    const kind = rec.updateHeld ? 'unhold-update' : 'hold-update'
    await runOp({ kind, profile: rec.profile, targets: [rec.name] },
      rec.updateHeld ? '解除批量更新锁定' : '锁定批量更新')
  }

  return { updateOne, rollbackOne, toggleUpdateHold, updateAll: () => updateBatch(false), updateSelected: () => updateBatch(true) }
}
