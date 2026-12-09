import { Activity } from 'lucide-react'
import { useConsole } from '../lib/store'
import '../styles/operation-bar.css'

const PHASE_LABELS = {
  preparing: '正在准备',
  installing: '正在处理依赖',
  verifying: '正在核对版本'
}

const DEPENDENCY_COUNTS = [
  ['resolved', '解析'],
  ['reused', '复用'],
  ['downloaded', '下载'],
  ['added', '写入']
] as const

export function OperationBar() {
  const { state, actions } = useConsole()
  const op = state.op
  const phase = PHASE_LABELS[op?.progress?.phase ?? 'preparing']
  const counts = DEPENDENCY_COUNTS.flatMap(([key, label]) => {
    const value = op?.progress?.counts?.[key]
    return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? [{ key, label, value }] : []
  })

  return <>
    <p className="sr-only" role="status" aria-atomic="true">{op ? `${op.label}：${phase}` : ''}</p>
    {op ? <div className="operation-bar operation-bar--native" role="group" aria-label="操作进度">
      {/* pnpm's dependency counters have no matching total. Never present them or the phase as a percentage. */}
      <span className="operation-bar__indicator" role="progressbar" aria-label="操作正在进行" />
      <div className="operation-bar__status">
        <strong className="truncate" title={op.label}>{op.label}</strong>
        <span>{phase}</span>
        {counts.length ? <div className="operation-bar__counts" role="group" aria-label="当前依赖处理计数">
          {counts.map(({ key, label, value }) => <span key={key}>{label} <bdi>{value}</bdi></span>)}
        </div> : null}
      </div>
      {state.view !== 'logs' ? <button type="button" className="btn btn--sm btn--ghost" onClick={() => actions.setView('logs')}>
        <Activity size={14} aria-hidden="true" /> 查看日志
      </button> : null}
    </div> : null}
  </>
}
