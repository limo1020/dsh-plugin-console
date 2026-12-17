import type { PluginRecord } from './types'

export const upgradeTargets = ['0.3.0', '0.3.0-rc.2'] as const
export type UpgradeTarget = typeof upgradeTargets[number]

export interface UpgradeVerdict {
  status: 'compatible' | 'risk' | 'unknown'
  reasons: string[]
}

export interface UpgradeReport {
  byId: Record<string, UpgradeVerdict>
  configNotes: string[]
}

// 与加载顺序、已启用计数共用。仅表示下次启动的配置，不保证插件激活成功。
export function loadsAfterRestart(plugin: Pick<PluginRecord, 'installed' | 'inBundles' | 'disabled' | 'disabledInPatch'>): boolean {
  return plugin.installed && plugin.inBundles && !plugin.disabled && !plugin.disabledInPatch
}
