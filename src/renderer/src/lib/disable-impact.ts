import type { PluginRecord } from '../../../shared/types'

type ImpactPlugin = Pick<PluginRecord, 'profile' | 'name' | 'installedPackageName' | 'declaredDependencies' |
  'installed' | 'inBundles' | 'disabled' | 'disabledInPatch'>

/** Declared name matches only; this is not a graph of runtime service connections. */
export function declaredDisableImpact(records: readonly ImpactPlugin[], targets: readonly ImpactPlugin[]): string[] {
  const profile = targets[0]?.profile
  if (!profile) return []
  const selected = targets.filter(target => target.profile === profile && target.installed &&
    target.inBundles && !target.disabled && !target.disabledInPatch)
  if (!selected.length) return []
  const excluded = new Set(selected.map(target => target.name))
  const identities = new Set(selected.flatMap(target =>
    target.installedPackageName ? [target.name, target.installedPackageName] : [target.name]))
  return records.filter(record => record.profile === profile && !excluded.has(record.name) &&
    record.installed && record.inBundles && !record.disabled && !record.disabledInPatch &&
    record.declaredDependencies?.some(name => identities.has(name)))
    .map(record => record.name).sort((a, b) => a.localeCompare(b))
}

export function disableImpactNotice(names: readonly string[]): string | undefined {
  if (!names.length) return undefined
  const shown = names.slice(0, 8).join('、') + (names.length > 8 ? `等 ${names.length} 个` : '')
  return `以下仍在加载的插件声明了对应包名，可能受影响：${shown}。这不代表已验证实际的服务依赖；停用不会删除安装文件。`
}
