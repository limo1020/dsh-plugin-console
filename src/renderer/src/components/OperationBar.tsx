import { Activity } from 'lucide-react'
import { useConsole } from '../lib/store'

const PHASES = ['preparing', 'installing', 'verifying'] as const
const LABELS = ['正在准备', '正在处理依赖', '正在核对版本']

export function OperationBar() {
  const { state, actions } = useConsole()
  const op = state.op
  if (!op) return null
  const updating = op.kind === 'update' || op.kind === 'update-all'
  const stage = PHASES.indexOf(op.progress?.phase ?? 'preparing')
  const counts = op.progress?.counts
  const dependencies = [
    counts?.resolved === undefined ? '' : `解析 ${counts.resolved}`,
    counts?.reused === undefined ? '' : `复用 ${counts.reused}`,
    counts?.downloaded === undefined ? '' : `下载 ${counts.downloaded}`,
    counts?.added === undefined ? '' : `写入 ${counts.added}`
  ].filter(Boolean).join(' · ')
  return (
    <div className="operation-bar" aria-label="操作进度">
      <span className="spinner spinner--sm" aria-hidden="true" />
      <div className="operation-bar__status" role="status">
        <strong className="truncate" title={op.label}>{op.label}</strong>
        <span className="truncate" title={dependencies}>{LABELS[stage]}{dependencies ? ` · ${dependencies}` : ''}</span>
      </div>
      {updating ? <progress max={PHASES.length} value={stage + 1} aria-label={`${LABELS[stage]}，阶段 ${stage + 1} / ${PHASES.length}`} /> : null}
      {state.view !== 'logs' ? <button type="button" className="btn btn--sm btn--ghost" onClick={() => actions.setView('logs')}>
        <Activity size={14} /> 查看日志
      </button> : null}
    </div>
  )
}
