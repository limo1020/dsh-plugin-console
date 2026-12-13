import { transitionView } from '../lib/motion'
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownToLine, ChevronRight, CircleCheck, CircleX, Copy, FolderOpen, Info, Search, TriangleAlert } from 'lucide-react'
import type { ActivityEntry, ActivitySource } from '../../../shared/types'
import { api, isDemo, toMessage } from '../api'
import { displayLogLevel, LOG_LEVEL_LABELS, type LogLevel } from '../lib/log-level'
import { useConsole } from '../lib/store'
import { HISTORY_STATUS, operationHistoryMatches, readOperationHistory, type OperationHistoryState } from '../lib/operation-history'
import { OperationHistoryRow } from './OperationHistory'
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

const PAGE_SIZE = 40

const LogRow = memo(function LogRow({ entry, displayLevel }: {
  entry: ActivityEntry
  displayLevel: LogLevel
}) {
  const [expanded, setExpanded] = useState(false)
  const LevelIcon = LEVEL_ICONS[displayLevel]
  const day = date.format(entry.at)
  const time = clock.format(entry.at)
  return (
    <details className={`activity-event activity-event--${displayLevel}`}
      onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary className="activity-grid">
        <time className="mono" dateTime={new Date(entry.at).toISOString()} title={day}>{time}</time>
        <span className="activity-source">{SOURCES[entry.source]}</span>
        <span className="activity-level">
          <LevelIcon size={14} strokeWidth={1.75} aria-hidden="true" />
          {LOG_LEVEL_LABELS[displayLevel]}
        </span>
        <span className="activity-message"><span>{entry.message}</span><ChevronRight size={14} aria-hidden="true" /></span>
      </summary>
      {expanded && <div className="activity-detail selectable">
        <div className="activity-detail__meta mono">{day} {time}
          {entry.runId ? ` · 任务 ${entry.runId}` : ''}</div>
        {entry.detail ? <pre>{entry.detail}</pre> : null}
      </div>}
    </details>
  )
})

export function LogDrawer() {
  const { state, actions } = useConsole()
  const [entries, setEntries] = useState<ActivityEntry[]>([])
  const [mode, setMode] = useState<'log' | 'history'>('log')
  const [operationStatus, setOperationStatus] = useState<OperationHistoryState | ''>('')
  const [source, setSource] = useState<ActivitySource | ''>('')
  const [level, setLevel] = useState<LogLevel | ''>('')
  const [query, setQuery] = useState('')
  const [anchor, setAnchor] = useState<string | null>(null)
  const [clearing, setClearing] = useState(false)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [hiddenThrough, setHiddenThrough] = useState(0)
  const copyHintId = useId()
  const focusLogOnOpen = useRef(false)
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

  const { visible, levels } = useMemo(() => {
    const text = query.trim().toLowerCase()
    const levels: Record<LogLevel, number> = { info: 0, success: 0, warn: 0, error: 0 }
    const rows: { entry: ActivityEntry; displayLevel: LogLevel }[] = []
    for (const entry of entries) {
      if (entry.at <= hiddenThrough || (source && entry.source !== source) ||
        (text && ![entry.message, entry.detail, entry.runId].some((field) => field?.toLowerCase().includes(text)))) continue
      const displayLevel = displayLogLevel(entry)
      levels[displayLevel]++
      if (!level || level === displayLevel) rows.push({ entry, displayLevel })
    }
    return { visible: rows, levels }
  }, [entries, source, level, query, hiddenThrough])

  const activeRunId = state.op?.opId
  const operations = useMemo(() =>
    mode === 'history' ? readOperationHistory(entries, activeRunId) : [],
  [mode, entries, activeRunId])
  const visibleOperations = useMemo(() => operations.filter((item) =>
    item.at > hiddenThrough && (!operationStatus || item.status === operationStatus) && operationHistoryMatches(item, query)
  ), [operations, hiddenThrough, operationStatus, query])

  // Address the page by its newest entry so live batches don't move a paused reader.
  const log = mode === 'log'
  const total = log ? visible.length : visibleOperations.length
  const index = anchor === null ? -1 : log
    ? visible.findIndex(row => row.entry.id === anchor)
    : visibleOperations.findIndex(item => item.id === anchor)
  const offset = anchor === null ? 0 : index < 0
    ? Math.max(0, total - PAGE_SIZE) : log ? total - index - 1 : index
  const start = log ? Math.max(0, total - offset - PAGE_SIZE) : offset
  const end = log ? total - offset : Math.min(total, offset + PAGE_SIZE)
  const follow = anchor === null
  const page = (skip: number) => {
    const target = Math.max(0, skip)
    setAnchor((log ? visible[total - target - 1]?.entry.id : visibleOperations[target]?.id) ?? null)
    scrollBox.current?.scrollTo({ top: 0, behavior: 'instant' })
  }
  const newestId = visible[end - 1]?.entry.id
  const pause = () => {
    if (follow && newestId) setAnchor(newestId)
  }

  const clear = async () => {
    if (!await actions.askConfirm({
      title: isDemo ? '清除演示日志？' : '清除本机日志？',
      message: isDemo ? '仅清除当前预览里的日志和操作历史，刷新页面即可恢复。' :
        '将永久删除插件台保存在本机的运行日志和操作历史。已安装的插件和配置不受影响。',
      danger: true, confirmLabel: '确认清除'
    })) return
    setClearing(true)
    try {
      await api().activityClear()
      setEntries([])
      setHiddenThrough(0)
      setAnchor(null)
      setError('')
      actions.toast('success', isDemo ? '已清除演示日志' : '本机日志已清除')
    } catch (err) {
      actions.toast('error', '未能清除日志', toMessage(err))
    } finally {
      setClearing(false)
    }
  }

  const viewLogs = (id: string) => {
    focusLogOnOpen.current = true
    setMode('log')
    setSource('operations')
    setLevel('')
    setQuery(id)
    setAnchor(null)
  }

  useLayoutEffect(() => {
    const box = scrollBox.current
    if (!box) return
    if (focusLogOnOpen.current) {
      box.focus({ preventScroll: true })
      focusLogOnOpen.current = false
    }
    if (log && follow) box.scrollTop = box.scrollHeight
  }, [follow, visible, log])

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

  const switchMode = (next: typeof mode) => {
    if (mode === next) return
    transitionView('logs', () => {
      setAnchor(null)
      setMode(next)
    })
  }

  const visibleCount = mode === 'log' ? `${visible.length} 条记录` : `${visibleOperations.length} 次操作`

  return (
    <section className="activity-page" aria-label="运行日志">
      <header className="page-heading">
        <div><h1>运行日志</h1><p>{ready ? visibleCount : '正在读取日志…'}</p></div>
        <div className="activity-tools">
          <button type="button" className="btn btn--sm" disabled={!ready || clearing || !entries.length || !!state.op || state.checking}
            onClick={() => void clear()}>{isDemo ? '清除演示日志' : '清除本机日志'}</button>
          {state.op?.opId ? <button type="button" className="btn btn--sm btn--danger"
            onClick={() => void actions.cancelOp()}>取消操作</button> : null}
          {!state.op && state.lastResult?.restartRequired ? <button type="button" className="btn btn--sm btn--primary"
            onClick={() => void actions.restartDsh()}>重启 DSH</button> : null}
          {mode === 'log' ? <>
            <span id={copyHintId} className="sr-only">复制当前筛选结果，可能包含本地信息。</span>
            <button type="button" className="btn btn--sm" aria-describedby={copyHintId}
              title="复制当前筛选结果（可能包含本地信息）" onClick={() => void copy()} disabled={!visible.length}>
              <Copy size={14} aria-hidden="true" /> 复制原始日志
            </button>
          </> : null}
          <button type="button" className="btn btn--sm" onClick={() => void api().activityOpenFolder()
            .catch((err) => actions.toast('error', '无法打开日志目录', toMessage(err)))}>
            <FolderOpen size={15} aria-hidden="true" /> 日志目录
          </button>
        </div>
      </header>
      <div className="activity-tools activity-filters">
        <div className="activity-view-switch" role="group" aria-label="运行日志视图">
          <button type="button" className="btn btn--sm" aria-pressed={mode === 'log'} onClick={() => switchMode('log')}>实时日志</button>
          <button type="button" className="btn btn--sm" aria-pressed={mode === 'history'} onClick={() => switchMode('history')}>操作历史</button>
        </div>
        <label className="activity-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" value={query} onChange={(event) => { setAnchor(null); setQuery(event.target.value) }}
            aria-label={mode === 'log' ? '搜索日志' : '搜索操作历史'}
            placeholder={mode === 'log' ? '搜索日志' : '搜索插件、配置或报错'} />
        </label>
        {mode === 'log' ? <>
          <select className="input" aria-label="日志来源" value={source}
            onChange={(event) => { setAnchor(null); setSource(event.target.value as ActivitySource | '') }}>
            <option value="">所有来源</option>
            {Object.entries(SOURCES).map(([key, value]) => <option value={key} key={key}>{value}</option>)}
          </select>
          <div className="activity-levels" role="group" aria-label="日志级别">
            <button type="button" aria-pressed={!level} onClick={() => transitionView('logs', () => { setAnchor(null); setLevel('') })}>全部</button>
            {levelOrder.map((key) => {
              const Icon = LEVEL_ICONS[key]
              return <button key={key} type="button" className={`activity-event--${key}`}
                aria-pressed={level === key} onClick={() => transitionView('logs', () => { setAnchor(null); setLevel(previous => previous === key ? '' : key) })}>
                <Icon size={15} aria-hidden="true" /> {LOG_LEVEL_LABELS[key]} <span>{levels[key]}</span>
              </button>
            })}
          </div>
        </> : <select className="input" aria-label="操作结果" value={operationStatus}
          onChange={(event) => { setAnchor(null); setOperationStatus(event.target.value as OperationHistoryState | '') }}>
          <option value="">所有结果</option>
          {Object.entries(HISTORY_STATUS).map(([key, value]) => <option value={key} key={key}>{value}</option>)}
        </select>}
      </div>
      {mode === 'history' ? <div className="activity-table" role="region" ref={scrollBox} tabIndex={0} key="history" aria-label="操作历史列表" aria-busy={!ready}>
        <div className="activity-head activity-grid history-grid"><span>时间</span><span>配置</span><span>结果</span><span>操作</span></div>
        {visibleOperations.slice(start, end).map((item) => <OperationHistoryRow key={item.id} item={item} viewLogs={viewLogs} notify={actions.toast} />)}
        {!ready && !visibleOperations.length ? <p className="activity-empty" role="status">正在读取日志…</p> :
          ready && !visibleOperations.length ? <p className="activity-empty" role={error ? 'alert' : undefined}>
          {error || '没有匹配的操作'}
        </p> : null}
      </div> : <div className="activity-table" role="region" ref={scrollBox} tabIndex={0} aria-label="实时日志列表" aria-busy={!ready}
        onClick={event => { if (event.target instanceof Element && event.target.closest('summary')) pause() }}
        onScroll={({ currentTarget: box }) => {
          if (follow && box.scrollHeight - box.scrollTop - box.clientHeight > 24) pause()
        }}>
        <div className="activity-head activity-grid"><span>时间</span><span>来源</span><span>级别</span><span>事件</span></div>
        {visible.slice(start, end).map(({ entry, displayLevel }) => (
          <LogRow key={entry.id} entry={entry} displayLevel={displayLevel} />
        ))}
        {!ready && !visible.length ? <p className="activity-empty" role="status">正在读取日志…</p> :
          ready && !visible.length ? <p className="activity-empty" role={error ? 'alert' : undefined}>
          {error || '没有匹配的日志'}
        </p> : null}
      </div>}
      <footer className="activity-foot">
        {mode === 'log' ? <button type="button" className="btn btn--sm btn--ghost" onClick={() => setAnchor(null)} disabled={follow}>
          <ArrowDownToLine size={14} aria-hidden="true" /> {follow ? '正在跟随' : '跟随最新'}
        </button> : <span className="activity-history-note">仅显示仍保留在本机日志中的操作</span>}
        {(total > PAGE_SIZE || offset > 0) && (
          <nav className="activity-pages" aria-label="日志分页">
            <button type="button" className="link-btn" disabled={offset + PAGE_SIZE >= total}
              onClick={() => page(offset + PAGE_SIZE)}>较早</button>
            <span>{start + 1}–{end} / {total}</span>
            <button type="button" className="link-btn" disabled={!offset}
              onClick={() => page(offset - PAGE_SIZE)}>较新</button>
          </nav>
        )}
        {hiddenThrough ? <button type="button" className="link-btn" onClick={() => { setAnchor(null); setHiddenThrough(0) }}>显示历史</button> :
          <button type="button" className="link-btn" disabled={!entries.length} onClick={() => { setAnchor(null); setHiddenThrough(Date.now()) }}
            title="隐藏当前视图中的已有日志">清空视图</button>}
      </footer>
    </section>
  )
}
