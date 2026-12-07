import { createHash } from 'node:crypto'
import type { ManifestDifference, ManifestEntry, PluginRecord } from '../../shared/types'

const DIRECT_SPEC = /^[~^]?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

export function describeManifestDifference(entry: ManifestEntry, current: PluginRecord): ManifestDifference | null {
  const currentSpec = current.spec.trim()
  const fields: string[] = []
  const sameSpec = entry.spec === currentSpec
  const currentDisabled = current.disabled || current.disabledInPatch
  if (entry.spec !== entry.name && (!sameSpec || entry.sourceKind !== current.sourceKind)) fields.push('来源或版本约束')
  if (entry.version && entry.version !== current.version) fields.push('已装版本')
  if (entry.inBundles !== undefined && entry.inBundles !== current.inBundles) fields.push('加载配置')
  if (entry.disabled !== undefined && entry.disabled !== currentDisabled) fields.push('停用状态')
  if (!fields.length) return null

  // The feature never enables code or installs a different package. When matching packages are
  // loaded here but absent from the manifest's loading list, offer to remove that membership only.
  const canRemove = current.installed && current.removable && !current.builtin && !currentDisabled &&
    current.inBundles && entry.inBundles === false && entry.disabled !== false &&
    entry.sourceKind === 'npm' && current.sourceKind === 'npm' &&
    sameSpec && currentSpec.length <= 129 && DIRECT_SPEC.test(currentSpec) &&
    current.version !== null && current.version.length <= 128 && EXACT_VERSION.test(current.version) &&
    entry.version === current.version

  return {
    name: entry.name,
    fields,
    current: { spec: currentSpec, version: current.version, inBundles: current.inBundles, disabled: currentDisabled },
    desired: { spec: entry.spec, version: entry.version, inBundles: entry.inBundles, disabled: entry.disabled },
    removeFromLoadToken: canRemove ? createHash('sha256').update(JSON.stringify([
      current.profile, current.name, currentSpec, current.version, current.path, current.installedAt,
      current.inBundles, currentDisabled, entry.inBundles, entry.disabled
    ])).digest('hex') : null
  }
}

export function planManifestLoadSync(
  differences: readonly ManifestDifference[],
  selected: Readonly<Record<string, string>>,
  currentBundles: readonly string[]
): { ok: true; names: string[]; bundles: string[] } | { ok: false; error: string } {
  const choices = Object.entries(selected)
  if (!choices.length || choices.length > 500) return { ok: false, error: '请选择 1 到 500 个要同步的插件' }
  const tokens = new Map(differences.map((item) => [item.name, item.removeFromLoadToken]))
  const counts = new Map<string, number>()
  for (const name of currentBundles) counts.set(name, (counts.get(name) ?? 0) + 1)
  const names: string[] = []
  for (const [name, token] of choices) {
    if (!token || tokens.get(name) !== token || counts.get(name) !== 1) {
      return { ok: false, error: `${name} 已变化或不支持安全同步。没有修改任何插件，请重新预览。` }
    }
    names.push(name)
  }
  const removed = new Set(names)
  return { ok: true, names, bundles: currentBundles.filter((name) => !removed.has(name)) }
}
