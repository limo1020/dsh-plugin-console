import { History, X } from 'lucide-react'
import { useId, useMemo, useRef, useState } from 'react'
import type { PluginRecord } from '../../../shared/types'
import { useConsole } from '../lib/store'

type Recoverable = PluginRecord & { rollback: NonNullable<PluginRecord['rollback']> }

export function RecoveryOverview() {
  const { state, actions } = useConsole()
  const panelId = useId()
  const panel = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const groups = useMemo(() => {
    const batches = new Map<string, Recoverable[]>()
    for (const row of state.plugins) {
      if (row.profile !== state.activeProfile || !row.rollback) continue
      const key = row.rollback.batchId ?? 'legacy'
      const rows = batches.get(key)
      const entry = { ...row, rollback: row.rollback }
      if (rows) rows.push(entry)
      else batches.set(key, [entry])
    }
    return [...batches.entries()].sort(([, a], [, b]) =>
      (b[0]?.rollback.savedAt ?? 0) - (a[0]?.rollback.savedAt ?? 0))
  }, [state.activeProfile, state.plugins])
  if (groups.length === 0) return null
  const count = groups.reduce((total, [, rows]) => total + rows.length, 0)

  return (
    <>
      <button type="button" className="recovery-overview" popoverTarget={panelId}
        title="版本恢复点" aria-label={`版本恢复点，${count} 项`}>
        <History size={16} aria-hidden="true" />
        <span>版本恢复点</span>
        <b>{count}</b>
      </button>
      <div className="recovery-overview__body" ref={panel} id={panelId} popover="auto"
        role="dialog" aria-label="版本恢复点" onBeforeToggle={event => setExpanded(event.newState === 'open')}>
        <header>
          <h2>版本恢复点</h2>
          <button type="button" className="icon-btn" aria-label="关闭版本恢复点"
            popoverTarget={panelId} popoverTargetAction="hide"><X size={16} /></button>
        </header>
        {expanded && <div className="recovery-overview__scroll">
          <p>这里只列出与当前安装状态匹配的 npm 恢复点。回退只影响所选插件，旧版本仍需能从 npm 下载。</p>
          {groups.map(([key, rows]) => <section key={key} aria-label="更新批次">
            <h3>{rows[0]?.rollback.savedAt
              ? new Date(rows[0].rollback.savedAt).toLocaleString('zh-CN')
              : '早期回退记录'}</h3>
            <ul>
              {rows.map(row => <li key={row.id}>
                <div>
                  <strong title={row.name}>{row.name}</strong>
                  <span className="mono">{row.version ?? '未知'} → {row.rollback.version}</span>
                </div>
                <button type="button" className="btn btn--sm" disabled={Boolean(state.op || state.checking || state.pluginsLoading)}
                  onClick={() => {
                    panel.current?.hidePopover()
                    actions.rollbackOne(row)
                  }} aria-label={`查看 ${row.name} 的回退确认`}>查看回退</button>
              </li>)}
            </ul>
          </section>)}
        </div>}
      </div>
    </>
  )
}
