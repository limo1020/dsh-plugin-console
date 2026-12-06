import type { PluginRecord } from '../../../shared/types'

export function loadsAfterRestart(plugin: PluginRecord): boolean {
  return plugin.inBundles && !plugin.disabled && !plugin.disabledInPatch
}

export function GapStrip({ plugins, onPick }: {
  plugins: PluginRecord[]
  onPick: (plugin: PluginRecord) => void
}) {
  const ordered = plugins.toSorted((a, b) =>
    (a.bundleIndex ?? Infinity) - (b.bundleIndex ?? Infinity) || a.name.localeCompare(b.name))

  return (
    <div className={`gap-strip${ordered.length > 56 ? ' gap-strip--dense' : ''}`} role="group" aria-label="重启后各插件的加载状态">
      {ordered.map((plugin) => {
        const loads = loadsAfterRestart(plugin)
        const status = loads ? '重启后加载' : plugin.disabled || plugin.disabledInPatch ? '已停用' : '未加入加载配置'
        const label = `${plugin.name} · ${status}`
        return <button key={plugin.id} type="button" className={`gap-strip__tick${loads ? '' : ' gap-strip__tick--gap'}`}
          title={label} aria-label={label} onClick={() => onPick(plugin)} />
      })}
    </div>
  )
}
