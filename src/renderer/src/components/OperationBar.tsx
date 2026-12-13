import { Check, ChevronDown, CircleAlert, Package, Scan } from 'lucide-react'
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useConsole } from '../lib/store'
import '../styles/operation-bar.css'

const phases = { preparing: '准备环境', installing: '处理依赖', verifying: '核对版本' }
const counters = { resolved: '解析', reused: '复用', downloaded: '下载', added: '写入' } as const
const outcomes = { success: '已完成', warning: '部分完成', error: '未完成' }
const stages = Object.keys(phases)

export function OperationBar({ children }: { children: ReactNode }) {
  const { state, actions, task } = useConsole()
  const job = useSyncExternalStore(task.subscribe, task.getSnapshot)
  const panel = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const detailsId = useId()
  const [expanded, setExpanded] = useState(false)
  const open = expanded && !!job && !job.outcome

  useEffect(() => {
    if (!open) {
      if (expanded) setExpanded(false)
      return
    }
    const outside = (event: Event) => {
      if (!panel.current?.contains(event.target as Node)) setExpanded(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      setExpanded(false)
      toggle.current?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open, expanded])
  if (!job) return children

  const scan = job.type === 'check'
  const { outcome } = job
  const step = scan ? undefined : job.step
  const phase = step?.phase ?? 'preparing'
  const active = stages.indexOf(phase)
  const counts = (Object.keys(counters) as (keyof typeof counters)[]).flatMap(key => {
    const n = step?.counts?.[key]
    return n !== undefined && Number.isSafeInteger(n) && n >= 0 ? [{ label: counters[key], value: n }] : []
  })
  // Only checks have a known total. Installation reports real phases and counts.
  const percent = scan && job.total ? Math.floor(job.done * 100 / job.total) : 0
  const title = scan ? '检查更新' : job.label
  const status = scan ? job.done + ' / ' + job.total : phases[phase]
  const last = counts.at(-1)
  const detail = scan ? job.name : last && last.label + ' ' + last.value
  const Icon = scan ? Scan : Package
  const message = outcome === 'success' && scan ? '检查完成' : outcome && outcomes[outcome]
  const showLogs = state.view !== 'logs'
  const viewLogs = () => {
    setExpanded(false)
    actions.setView('logs')
  }

  return (
    <div ref={panel} className="operation-bar" role="group" aria-label="任务进度"
      data-kind={job.type} data-open={open} data-outcome={outcome}>
      {outcome ? <div className="task-result" role="status" title={title}>
        {outcome === 'success' ? <Check size={17} strokeWidth={2.5} /> : <CircleAlert size={18} />}
        {message}
        <span className="sr-only">{title}</span>
      </div> : <>
        <div className="task-head">
          <button ref={toggle} type="button" className="task-toggle"
            aria-label={open ? '收起任务详情' : '展开任务详情'} aria-expanded={open} aria-controls={detailsId}
            onClick={() => setExpanded(value => !value)} title={open ? undefined : [title, detail, status].filter(Boolean).join(' · ')} />
          <span className="task-icon" aria-hidden="true">
            <svg className="task-ring" viewBox="0 0 32 32" fill="none">
              <circle cx="16" cy="16" r="14.5" stroke="currentColor" strokeOpacity=".21" />
              <circle cx="16" cy="16" r="14.5" stroke="currentColor" strokeLinecap="round"
                pathLength="100" strokeDasharray="100" strokeDashoffset={scan ? 100 - percent : 71} />
            </svg>
            <Icon size={16} strokeWidth={1.85} />
          </span>
          <div className="task-content">
            <div className="task-info">
              <strong className="truncate">{open && !scan ? status : title}</strong>
              <span className="task-detail truncate">{!open && detail}</span>
              <span className="task-state truncate" key={phase}>
                {open && !scan ? (active + 1) + ' / ' + stages.length : status}
              </span>
            </div>
            <div className="task-rail" role="progressbar" aria-label={title}
              aria-valuenow={scan ? percent : undefined} aria-valuetext={status}>
              {scan ? <span className="task-track">
                <span className="task-level" style={{ transform: `translateX(${percent - 100}%)` }} />
              </span> : stages.map((key, i) =>
                <span key={key} className="task-track" data-stage={i < active ? 'done' : i === active ? 'busy' : 'next'} />
              )}
            </div>
          </div>
          {scan ? <strong className="task-percent" aria-hidden="true"><span key={percent}>{percent}</span><small>%</small></strong> :
            showLogs ? <button type="button" className="task-wave" aria-label="查看日志" title="查看日志" onClick={viewLogs}>
              <i /><i /><i /><i /><i />
            </button> : <ChevronDown size={18} aria-hidden="true" />}
        </div>
        <span role="status" className="sr-only">{title} {scan ? '正在检查' : phases[phase]}</span>
      </>}
      <div className="task-drawer" id={detailsId} inert={!open}>
        <div className="task-extra">
          <div className="task-full-name selectable">{scan ? job.name || '正在读取插件清单' : title}</div>
          {scan ? <div className="task-metrics">
            <span>已检查 {status}</span>
            {showLogs && <button type="button" onClick={viewLogs}>查看日志</button>}
          </div> : counts.length > 0 && <div className="task-metrics">
            {counts.map(({ label, value }) => <span className="task-count" key={label}>{label}<b>{value}</b></span>)}
          </div>}
        </div>
      </div>
    </div>
  )
}
