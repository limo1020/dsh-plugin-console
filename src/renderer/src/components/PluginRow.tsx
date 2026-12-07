import { Lock } from 'lucide-react'
import type { PluginRecord } from '../../../shared/types'
import { pluginDesc } from '../lib/desc'
import { describeSource, orDash } from '../lib/format'
import { hasUpdateError, useConsole } from '../lib/store'
import { PluginIcon } from './PluginIcon'

export function pluginStatus(rec: PluginRecord): { label: string; tone: string } {
  if (rec.brokenLink) return { label: '链接失效', tone: 'warn' }
  if (!rec.installed) return { label: '未安装', tone: 'warn' }
  if (rec.updateAvailable) return { label: '可更新', tone: 'accent' }
  if (hasUpdateError(rec)) return { label: '检查失败', tone: 'danger' }
  if (rec.disabledInPatch) return { label: '补丁已停用', tone: 'muted' }
  if (rec.disabled) return { label: '已停用', tone: 'muted' }
  if (rec.inBundles) return { label: '已纳入', tone: 'ok' }
  return { label: '未纳入', tone: 'muted' }
}

export function PluginRow({ rec, selected, picked, onTogglePick }: {
  rec: PluginRecord
  selected: boolean
  picked: boolean
  onTogglePick: (name: string) => void
}) {
  const { actions, state } = useConsole()
  const pickable = rec.removable
  const description = pluginDesc(rec)
  const source = describeSource(rec.sourceKind)
  const status = pluginStatus(rec)
  const select = () => actions.select(rec.id)

  return (
    <div role="row" className={`prow${selected ? ' is-selected' : ''}${picked ? ' is-picked' : ''}`}
      data-plugin-name={rec.name} onClick={select}>
      <span className="prow__pick" role="cell" onClick={(event) => event.stopPropagation()}>
        <input type="checkbox" checked={picked} disabled={!pickable} onChange={() => onTogglePick(rec.name)}
          aria-label={`选择 ${rec.name}`} title={pickable ? undefined : '此插件不可批量操作'} />
      </span>
      <div className="prow__main" role="cell">
        <PluginIcon profile={rec.profile} name={rec.name} size={30} radius={4} localOnly={state.localInventoryIcons} />
        <div className="prow__identity">
          <button type="button" className="prow__name truncate" onClick={(event) => { event.stopPropagation(); select() }}
            title={rec.name} aria-expanded={selected}>{rec.name}</button>
          <div className="prow__meta">
            <span className="prow__source">{source.label}</span>
          {rec.updateHeld ? <span role="img" aria-label="已锁定批量更新" title="已锁定批量更新"><Lock size={12} /></span> : null}
            {description ? <span className="prow__desc truncate" title={description}>{description}</span> : null}
          </div>
        </div>
      </div>
      <div role="cell" className="prow__versions mono">
        <span className="truncate" title={rec.version ?? rec.specVersion ?? ''}>{orDash(rec.version ?? rec.specVersion)}</span>
        {rec.updateAvailable ? <span className="prow__latest truncate" title={rec.latestVersion ?? undefined}>→ {rec.latestVersion}</span> : null}
      </div>
      <div role="cell" className="prow__status">
        <span className={`row-status row-status--${status.tone}`} title={rec.brokenLink ?? rec.updateError ?? status.label}>{status.label}</span>
      </div>
    </div>
  )
}
