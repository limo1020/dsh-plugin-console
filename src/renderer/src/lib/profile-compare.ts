import type { PluginRecord } from '../../../shared/types'

type ProfilePlugin = Pick<PluginRecord, 'name' | 'version' | 'installed' | 'inBundles' | 'disabled' | 'disabledInPatch'>

export function comparisonLoadStatus(plugin: ProfilePlugin): string {
  if (!plugin.installed) return '未安装'
  if (plugin.disabledInPatch) return '补丁已停用'
  if (plugin.disabled) return '已停用'
  return plugin.inBundles ? '重启后加载' : '未加入加载配置'
}

export function compareProfiles(left: readonly ProfilePlugin[], right: readonly ProfilePlugin[]) {
  const a = new Map(left.map((plugin) => [plugin.name, plugin]))
  const b = new Map(right.map((plugin) => [plugin.name, plugin]))
  return Array.from(new Set([...a.keys(), ...b.keys()])).sort((x, y) => x.localeCompare(y)).flatMap(name => {
    const first = a.get(name)
    const second = b.get(name)
    let labels: string[]
    if (!first) labels = ['仅在右侧']
    else if (!second) labels = ['仅在左侧']
    else {
      labels = []
      if (first.installed && second.installed && first.version !== second.version) labels.push('版本记录不同')
      if (comparisonLoadStatus(first) !== comparisonLoadStatus(second)) labels.push('状态不同')
    }
    return labels.length ? [{ name, first, second, labels }] : []
  })
}
