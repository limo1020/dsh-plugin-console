import { useMemo, useState } from 'react'
import { ChevronRight, CircleCheck, CircleX, Info, TriangleAlert } from 'lucide-react'
import { api, toMessage } from '../api'
import { diagnoseFailure, formatDiagnosticCopy, OPERATION_LABELS, supportsFailureDiagnosis } from '../lib/failure-diagnosis'
import { HISTORY_STATUS, operationHistoryEvidence, type OperationHistoryItem, type OperationHistoryState } from '../lib/operation-history'
import { FailureDiagnosis } from './FailureDiagnosis'

const DATE_TIME = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium' })
const MARKS = {
  success: ['success', CircleCheck], warning: ['warn', TriangleAlert], partial: ['warn', TriangleAlert],
  failed: ['error', CircleX], cancelled: ['warn', TriangleAlert], running: ['info', Info], unrecorded: ['info', Info]
} as const satisfies Record<OperationHistoryState, readonly [string, unknown]>

export function OperationHistoryRow({ item, viewLogs, notify }: {
  item: OperationHistoryItem
  viewLogs: (id: string) => void
  notify: (level: 'success' | 'error', title: string, detail?: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [tone, Icon] = MARKS[item.status]
  const canDiagnose = item.kind && supportsFailureDiagnosis(item.kind) &&
    (item.status === 'failed' || item.status === 'partial' || item.status === 'cancelled')
  const evidence = useMemo(() => open && canDiagnose ? operationHistoryEvidence(item) : [], [open, canDiagnose, item])
  const diagnosis = useMemo(() => evidence.length ? diagnoseFailure(evidence) : null, [evidence])

  const copy = async () => {
    try {
      await api().activityCopy(formatDiagnosticCopy({
        kind: item.kind, at: item.at, exitCode: item.exitCode, partial: item.status === 'partial', cancelled: item.status === 'cancelled'
      }, evidence))
      notify('success', '已复制脱敏诊断')
    } catch (error) {
      notify('error', '无法复制诊断', toMessage(error))
    }
  }

  return (
    <details className={`activity-event activity-event--${tone} history-row`}
      onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="activity-grid history-grid">
        <time className="mono" dateTime={new Date(item.at).toISOString()}>{DATE_TIME.format(item.at)}</time>
        <span className="activity-source" title={item.profile}>{item.profile ?? '—'}</span>
        <span className="activity-level"><Icon size={14} aria-hidden="true" />{HISTORY_STATUS[item.status]}</span>
        <span className="activity-message">
          <span className="history-row__message">
            <strong>{item.kind ? OPERATION_LABELS[item.kind] : '插件操作'}</strong>
            <span>{item.message}</span>
          </span>
          <ChevronRight size={14} aria-hidden="true" />
        </span>
      </summary>
      {open ? <div className="activity-detail history-row__detail">
        <p className="activity-detail__meta mono">任务 {item.id} · {item.lines.length} 条日志 · 退出码 {item.exitCode ?? '—'}</p>
        {diagnosis ? <FailureDiagnosis diagnosis={diagnosis} onCopy={() => void copy()} /> : null}
        <button type="button" className="btn btn--sm btn--ghost" onClick={() => viewLogs(item.id)}>查看本次操作日志</button>
      </div> : null}
    </details>
  )
}
