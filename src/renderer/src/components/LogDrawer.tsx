import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownToLine, ChevronRight, CircleCheck, CircleX, Copy, FolderOpen, Info, Search, TriangleAlert } from 'lucide-react'
import type { ActivityEntry, ActivitySource } from '../../../shared/types'
import { api, toMessage } from '../api'
import { displayLogLevel, LOG_LEVEL_LABELS, type LogLevel } from '../lib/log-level'
import { useConsole } from '../lib/store'
import '../styles/logdrawer.css'

const SOURCES: Record<ActivitySource, string> = {
  app: '应用', environment: '环境', network: '网络', updates: '版本检查', operations: '插件操作'
}
const LEVEL_ICONS = { error: CircleX, warn: TriangleAlert, success: CircleCheck, info: Info }
const levelOrder = ['error', 'warn', 'success', 'info'] as const
const clock = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hour12: false
})
const date = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })

function mergeEntries(current: ActivityEntry[], incoming: ActivityEntry[]) {
  const byId = new Map(current.map((entry) => [entry.id, entry]))
  for (const entry of incoming) byId.set(entry.id, entry)
  return [...byId.values()].sort((a, b) => a.at - b.at).slice(-2000)
}

export function LogDrawer() {
  const { state, actions } = useConsole()
  const [entries, setEntries] = useState<ActivityEntry[]>([])
  const [source, setSource] = useState<ActivitySource | ''>('')
  const [level, setLevel] = useState<LogLevel | ''>('')
  const [query, setQuery] = useState('')
  const [follow, setFollow] = useState(true)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [hiddenThrough, setHiddenThrough] = useState(0)
  const scrollBox = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let alive = true
    const off = api().onActivity((batch) => setEntries((current) => mergeEntries(current, batch)))
    void api().activityList().then((history) => {
      if (alive) setEntries((current) => mergeEntries(history, current))
    }).catch((err) => {
      if (alive) setError(toMessage(err))
    }).finally(() => {
      if (alive) setReady(true)
    })
    return () => { alive = false; off() }
  }, [])

  const visible = useMemo(() => {
    const text = query.trim().toLowerCase()
    const rows: { entry: ActivityEntry; displayLevel: LogLevel }[] = []
    for (const entry of entries) {
      if (entry.at <= hiddenThrough || (source && entry.source !== source) ||
        (text && ![entry.message, entry.detail, entry.runId].some((field) => field?.toLowerCase().includes(text)))) continue
      const displayLevel = displayLogLevel(entry)
      if (!level || level === displayLevel) rows.push({ entry, displayLevel })
    }
    return rows
  }, [entries, source, level, query, hiddenThrough])

  useLayoutEffect(() => {
    const box = scrollBox.current
    if (follow && box) box.scrollTop = box.scrollHeight
  }, [follow, visible])

  const copy = async () => {
    const text = visible.map(({ entry, displayLevel }) => [
      `${date.format(entry.at)} ${clock.format(entry.at)}  [${LOG_LEVEL_LABELS[displayLevel]}] [${SOURCES[entry.source]}] ${entry.message}`,
      entry.runId ? `任务 ${entry.runId}` : undefined,
      entry.detail
    ].filter(Boolean).join('\n')).join('\n\n')
    try {
      await api().activityCopy(text)
      actions.toast('success', `已复制 ${visible.length} 条日志`)
    } catch (err) {
      actions.toast('error', '无法复制日志', toMessage(err))
    }
  }

  return (
    <section className="activity-page" aria-label="运行日志">
      <header className="page-heading">
        <div><h1>运行日志</h1><p>{ready ? `${visible.length} 条记录` : '正在读取日志…'}</p></div>
        <div className="activity-tools">
          {state.op?.opId ? <button type="button" className="btn btn--sm btn--danger"
            onClick={() => void actions.cancelOp()}>取消操作</button> : null}
          {!state.op && state.lastResult?.restartRequired ? <button type="button" className="btn btn--sm btn--primary"
            onClick={() => void actions.restartDsh()}>重启 DSH</button> : null}
          <button type="button" className="btn btn--sm" title="复制当前筛选结果"
            onClick={() => void copy()} disabled={!visible.length}><Copy size={14} /> 复制日志</button>
          <button type="button" className="btn btn--sm" onClick={() => void api().activityOpenFolder()
            .catch((err) => actions.toast('error', '无法打开日志目录', toMessage(err)))}>
            <FolderOpen size={15} /> 日志目录
          </button>
        </div>
      </header>
      <div className="activity-tools activity-filters">
        <label className="activity-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
            aria-label="搜索日志" placeholder="搜索日志" />
        </label>
        <select className="input" aria-label="日志来源" value={source}
          onChange={(event) => setSource(event.target.value as ActivitySource | '')}>
          <option value="">所有来源</option>
          {Object.entries(SOURCES).map(([key, value]) => <option value={key} key={key}>{value}</option>)}
        </select>
        <select className="input" aria-label="日志级别" value={level}
          onChange={(event) => setLevel(event.target.value as LogLevel | '')}>
          <option value="">所有级别</option>
          {levelOrder.map((key) => <option value={key} key={key}>{LOG_LEVEL_LABELS[key]}</option>)}
        </select>
      </div>
      <div className="activity-table" ref={scrollBox} tabIndex={0} aria-label="事件列表" onScroll={() => {
        const box = scrollBox.current
        if (box && box.scrollHeight - box.scrollTop - box.clientHeight > 24) setFollow(false)
      }}>
        <div className="activity-head activity-grid"><span>时间</span><span>来源</span><span>级别</span><span>事件</span></div>
        {visible.map(({ entry, displayLevel }) => {
          const LevelIcon = LEVEL_ICONS[displayLevel]
          return (
            <details key={entry.id} className={`activity-event activity-event--${displayLevel}`}>
              <summary className="activity-grid" onClick={() => setFollow(false)}>
                <time className="mono" dateTime={new Date(entry.at).toISOString()} title={date.format(entry.at)}>{clock.format(entry.at)}</time>
                <span className="activity-source">{SOURCES[entry.source]}</span>
                <span className="activity-level">
                  <LevelIcon size={14} strokeWidth={1.75} aria-hidden="true" />
                  {LOG_LEVEL_LABELS[displayLevel]}
                </span>
                <span className="activity-message"><span>{entry.message}</span><ChevronRight size={14} aria-hidden="true" /></span>
              </summary>
              <div className="activity-detail selectable">
                <div className="activity-detail__meta mono">{date.format(entry.at)} {clock.format(entry.at)}
                  {entry.runId ? ` · 任务 ${entry.runId}` : ''}</div>
                {entry.detail ? <pre>{entry.detail}</pre> : null}
              </div>
            </details>
          )
        })}
        {ready && !visible.length ? <p className="activity-empty">{error || '没有匹配的日志'}</p> : null}
      </div>
      <footer className="activity-foot">
        <button type="button" className="btn btn--sm btn--ghost" onClick={() => setFollow(true)} disabled={follow}>
          <ArrowDownToLine size={14} aria-hidden="true" /> {follow ? '正在跟随' : '跟随最新'}
        </button>
        {hiddenThrough ? <button type="button" className="link-btn" onClick={() => setHiddenThrough(0)}>显示历史</button> :
          <button type="button" className="link-btn" disabled={!entries.length} onClick={() => setHiddenThrough(Date.now())}
            title="隐藏当前视图中的已有日志">清空视图</button>}
      </footer>
    </section>
  )
}
