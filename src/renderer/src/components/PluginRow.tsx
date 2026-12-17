import { memo, useId, useRef } from 'react'
import { ChevronRight, Lock } from 'lucide-react'
import type { PluginRecord } from '../../../shared/types'
import { pluginDesc } from '../lib/desc'
import { describeSource, orDash } from '../lib/format'
import { hasUpdateError } from '../lib/store'
import { PluginIcon } from './PluginIcon'
import { UpgradeBadge } from './UpgradeCheck'
import type { UpgradeVerdict } from '../../../shared/upgrade-check'
import '../styles/plugin-row.css'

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

export const PluginRow = memo(function PluginRow({ rec, verdict, index, selected, picked, localOnly, onSelect, onTogglePick }: {
  rec: PluginRecord
  verdict: UpgradeVerdict | null
  index: number
  selected: boolean
  picked: boolean
  localOnly: boolean
  onSelect: (id: string) => void
  onTogglePick: (name: string) => void
}) {
  const nameButton = useRef<HTMLButtonElement>(null)
  const pickable = rec.removable
  const description = pluginDesc(rec)?.trim() || rec.description?.trim() || '暂无简介'
  const descriptionId = useId()
  const source = describeSource(rec.sourceKind)
  const status = pluginStatus(rec)
  const select = () => onSelect(rec.id)

  return (
    <div role="row" aria-rowindex={index} className={`prow${selected ? ' is-selected' : ''}${picked ? ' is-picked' : ''}`}
      data-plugin-name={rec.name} onClick={() => {
      nameButton.current?.focus({ preventScroll: true })
      select()
    }}>
      <span className="prow__pick" role="cell" onClick={(event) => event.stopPropagation()}>
        <input type="checkbox" checked={picked} disabled={!pickable} onChange={() => onTogglePick(rec.name)}
          aria-label={`选择 ${rec.name}`} title={pickable ? undefined : '此插件不可批量操作'} />
      </span>
      <div className="prow__main" role="cell">
        <PluginIcon profile={rec.profile} name={rec.name} size={42} radius={10} localOnly={localOnly} defer={!selected} />
        <div className="prow__identity">
          <div className="prow__titleline">
            <button ref={nameButton} type="button" className="prow__name truncate"
              onClick={(event) => { event.stopPropagation(); select() }} aria-label={rec.name}
              aria-describedby={descriptionId} title={rec.name}
              aria-expanded={selected} aria-controls={selected ? 'plugin-inspector' : undefined}>{rec.name}</button>
            {rec.updateHeld ? <span className="prow__hold" role="img" aria-label="已锁定批量更新" title="已锁定批量更新"><Lock size={13} /></span> : null}
          </div>
          <span id={descriptionId} className="prow__desc" title={description}>{description}</span>
        </div>
      </div>
      <div role="cell" className="prow__source-cell truncate" title={source.label}>{source.label}</div>
      <div role="cell" className="prow__versions mono">
        <span className="truncate" title={rec.version ?? rec.specVersion ?? ''}>{orDash(rec.version ?? rec.specVersion)}</span>
      </div>
      <div role="cell" className="prow__versions mono">
        <span className={`truncate${rec.updateAvailable ? ' prow__latest' : ''}`} title={rec.latestVersion ?? undefined}>
          {rec.updateAvailable ? orDash(rec.latestVersion) : '—'}
        </span>
      </div>
      <div role="cell" className="prow__status">
        <div className="prow__labels">
          <span className={`row-status row-status--${status.tone}`} title={rec.brokenLink ?? rec.updateError ?? status.label}>{status.label}</span>
          {rec.installed && <UpgradeBadge verdict={verdict} />}
        </div>
        <ChevronRight size={14} aria-hidden="true" className="prow__open-hint" />
      </div>
    </div>
  )
})
