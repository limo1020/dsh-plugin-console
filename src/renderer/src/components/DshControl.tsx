import { useState } from 'react'
import { Play, RefreshCw, Square } from 'lucide-react'
import { useConsole } from '../lib/store'
import type { DshStatusView } from '../lib/useDshStatus'

export function DshControl({ view }: { view: DshStatusView }) {
  const { actions, state } = useConsole()
  const [busy, setBusy] = useState<'toggle' | 'restart' | null>(null)
  const { status, phase } = view
  const running = phase === 'ready' && status?.running === true
  const label = phase === 'loading' ? '读取 DSH 状态…' : phase === 'error' ? 'DSH 状态未知' : running ? 'DSH 运行中' : 'DSH 未运行'
  const command = running ? '退出 DSH' : '启动 DSH'
  const onAction = async (kind: 'toggle' | 'restart') => {
    if (busy || state.op) return
    setBusy(kind)
    try {
      if (kind === 'restart') {
        await actions.restartDsh()
        await view.reload()
      } else {
        const result = await (running ? actions.stopDsh() : actions.startDsh())
        if (result) view.push(result.status)
      }
    } finally {
      setBusy(null)
    }
  }
  return (
    <div className="dshctl" aria-label="DSH 进程">
      <div className="dshctl__head" title={view.error ?? status?.exePath ?? undefined}>
        <span className={`dshctl__dot${running ? ' is-on' : ''}${phase === 'error' ? ' is-unknown' : ''}`} />
        <span role="status">{label}</span>
        {running && status?.pids.length ? <span className="dshctl__pids mono" title={`PID ${status.pids.join(', ')}`}>
          {status.pids.length} 个进程
        </span> : null}
      </div>
      <div className="dshctl__actions">
        <button type="button" className="btn btn--sm btn--ghost" onClick={() => void onAction('toggle')}
          title={command} disabled={!!busy || !!state.op || phase !== 'ready'}>
          {busy === 'toggle' ? <span className="spinner spinner--sm" /> : running ? <Square size={11} /> : <Play size={12} />}
          {command}
        </button>
        <button type="button" className="btn btn--sm btn--ghost" onClick={() => void onAction('restart')}
          title="重启 DSH" disabled={!!busy || !!state.op || !running}>
          {busy === 'restart' ? <span className="spinner spinner--sm" /> : <RefreshCw size={12} aria-hidden="true" />}
          重启 DSH
        </button>
        <button type="button" className="icon-btn dshctl__refresh" onClick={() => void view.reload()}
          disabled={!!busy || phase === 'loading'} title="重新检测 DSH 状态" aria-label="重新检测 DSH 状态">
          <RefreshCw size={12} />
        </button>
      </div>
    </div>
  )
}
