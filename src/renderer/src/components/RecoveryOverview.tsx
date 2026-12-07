import { useMemo, useState } from 'react'
import type { PluginRecord } from '../../../shared/types'
import { useConsole } from '../lib/store'

type Recoverable = PluginRecord & { rollback: NonNullable<PluginRecord['rollback']> }

export function RecoveryOverview() {
  const { state, actions } = useConsole()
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
    <details className="recovery-overview" open={expanded} onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>版本恢复点 <span className="mono">{count}</span></summary>
      {expanded ? <div className="recovery-overview__body">
        <p className="muted">仅显示仍匹配本机状态的 npm 回退点。按更新批次分组，逐项确认；不会覆盖整份配置。旧版本是否仍可下载需在回退时核实。</p>
        {groups.map(([key, rows]) => <section key={key} aria-label="更新批次">
          <h3>{rows[0]?.rollback.savedAt
            ? new Date(rows[0].rollback.savedAt).toLocaleString()
            : '早期回退记录'}</h3>
          <ul>
            {rows.map((row) => <li key={row.id}>
              <span className="truncate" title={row.name}>{row.name}</span>
              <span className="mono">{row.version ?? '未知'} → {row.rollback.version}</span>
              <button type="button" className="btn btn--sm" disabled={Boolean(state.op || state.check?.running || state.pluginsLoading)}
                onClick={() => actions.rollbackOne(row)} aria-label={`查看 ${row.name} 的回退确认`}>查看回退</button>
            </li>)}
          </ul>
        </section>)}
      </div> : null}
    </details>
  )
}
