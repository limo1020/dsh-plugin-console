import type { OpResult, PluginRecord, PluginUpdateOutcome } from '../../../shared/types'

type UpdateRecord = Pick<PluginRecord, 'name' | 'version' | 'latestVersion' | 'remoteSpec'> & Partial<Pick<PluginRecord, 'profile'>>

export function previewUpdateRows(records: readonly UpdateRecord[]) {
  return records.map((item) => ({
    name: item.name, before: item.version, target: item.latestVersion,
    ...(item.profile ? { releaseProfile: item.profile } : {}),
    detail: item.remoteSpec ? `来源将改为 ${item.remoteSpec}` : undefined
  }))
}

export function updateResultRows(records: readonly UpdateRecord[], result: Pick<OpResult, 'updateOutcomes' | 'message'>): PluginUpdateOutcome[] {
  const byName = new Map(result.updateOutcomes?.map((row) => [row.name, row]))
  return records.map((item) => byName.get(item.name) ?? {
    name: item.name, before: item.version, target: item.latestVersion,
    actual: null, status: 'unverified', detail: result.message
  })
}

export function retryableUpdateNames(rows: readonly PluginUpdateOutcome[]): Set<string> {
  // Skipped, cancelled or uncertain writes aren't plain failures.
  return new Set(rows.filter((row) =>
    row.status === 'failed' && row.target !== null && row.before !== null && row.actual === row.before).map((row) => row.name))
}

export const UPDATE_STATUS_TEXT: Record<PluginUpdateOutcome['status'], string> = {
  updated: '已更新',
  unchanged: '版本未变',
  failed: '未完成',
  cancelled: '已取消',
  skipped: '已跳过',
  unverified: '结果未核实'
}
