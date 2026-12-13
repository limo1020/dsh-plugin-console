import type { PluginRecord } from '../../../shared/types'

export interface RefreshScope {
  profile: string
  listEpoch: number
  mutationEpoch: number
}

function sameScope(a: RefreshScope, b: RefreshScope | null): boolean {
  return b !== null && a.profile === b.profile && a.listEpoch === b.listEpoch && a.mutationEpoch === b.mutationEpoch
}

/** One read per return to the window, not per focus/visibility event.
 * A second real return during a read queues one follow-up, never a parallel scan. */
export function createForegroundRefresh({ scope, read, publish }: {
  scope: () => RefreshScope | null
  read: (profile: string) => Promise<PluginRecord[]>
  publish: (scope: RefreshScope, rows: PluginRecord[]) => void
}) {
  let disposed = false
  let armed = false
  let busy = false
  let pending = false
  let visit = 0

  async function drain(): Promise<void> {
    if (busy) return
    busy = true
    try {
      while (!disposed && pending) {
        pending = false
        const start = scope()
        if (!start) continue
        const capturedVisit = visit
        try {
          const rows = await read(start.profile)
          if (!disposed && capturedVisit === visit && sameScope(start, scope())) publish(start, rows)
        } catch {
          // The host may be saving. Keep the last coherent list and retry on a
          // later activation (or via the explicit Refresh button).
        }
      }
    } finally {
      busy = false
    }
  }

  return {
    markAway(): void {
      pending = false
      if (!armed) visit++
      armed = true
    },
    async activate(): Promise<void> {
      if (disposed || !armed) return
      armed = false
      pending = true
      await drain()
    },
    dispose(): void { disposed = true }
  }
}

export type PluginInstallation = Pick<PluginRecord,
  'version' | 'spec' | 'installed' | 'sourceKind' | 'path' | 'installedAt' | 'remoteGitUrl' | 'brokenLink'>

export function installationOf(rec: PluginRecord): PluginInstallation {
  return {
    version: rec.version, spec: rec.spec, installed: rec.installed, sourceKind: rec.sourceKind,
    path: rec.path, installedAt: rec.installedAt, remoteGitUrl: rec.remoteGitUrl, brokenLink: rec.brokenLink
  }
}

export function sameInstallation(a: PluginInstallation, b: PluginInstallation): boolean {
  return a.installed === b.installed && a.version === b.version && a.spec === b.spec &&
    a.sourceKind === b.sourceKind && a.path === b.path && a.installedAt === b.installedAt &&
    a.remoteGitUrl === b.remoteGitUrl && a.brokenLink === b.brokenLink
}

function changeLabel(before: PluginRecord | undefined, after: PluginRecord | undefined): string | null {
  if (!before || (!before.installed && after?.installed)) return '新增'
  if (!after || (before.installed && !after.installed)) return '移除'
  if (before.version !== after.version) return `${before.version ?? '版本未知'} → ${after.version ?? '版本未知'}`
  if (before.spec !== after.spec || before.path !== after.path ||
      before.sourceKind !== after.sourceKind || before.remoteGitUrl !== after.remoteGitUrl) return '来源变化'
  if (before.removable !== after.removable || before.builtin !== after.builtin) return '管理权限变化'
  if (before.inBundles !== after.inBundles || before.bundleIndex !== after.bundleIndex ||
      before.disabled !== after.disabled || before.disabledInPatch !== after.disabledInPatch) return '加载状态变化'
  if (Boolean(before.updateHeld) !== Boolean(after.updateHeld)) return '更新锁定变化'
  if (before.rollback?.id !== after.rollback?.id) return '回退点变化'
  return sameInstallation(before, after) ? null : '安装状态变化'
}

export function reconcileForegroundInventory(before: readonly PluginRecord[], after: readonly PluginRecord[], selectedId: string | null, picks: string[]) {
  const old = new Map(before.map((row) => [row.id, row]))
  const changed = new Map<string, string>()
  const plugins = after.map((row) => {
    const previous = old.get(row.id)
    old.delete(row.id)
    const label = changeLabel(previous, row)
    if (label) changed.set(row.name, label)
    // A state-only change does not invalidate an expensive measurement.
    return previous && row.sizeBytes === null && previous.sizeBytes !== null && sameInstallation(previous, row)
      ? { ...row, sizeBytes: previous.sizeBytes } : row
  })
  for (const row of old.values()) changed.set(row.name, '移除')
  const ids = new Set(plugins.map((row) => row.id))
  const remaining = new Set(plugins.filter(row => row.removable !== false).map(row => row.name))
  return {
    plugins,
    changed,
    selectedId: selectedId && ids.has(selectedId) ? selectedId : null,
    picks: picks.filter((name) => remaining.has(name) && !changed.has(name))
  }
}

export function summarizeInventoryChanges(changed: ReadonlyMap<string, string>): string {
  const items = [...changed].slice(0, 3).map(([name, label]) => `${name}（${label}）`)
  if (changed.size > items.length) items.push(`另有 ${changed.size - items.length} 项`)
  return items.join('、')
}
