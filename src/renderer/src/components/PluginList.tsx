import { transitionView } from '../lib/motion'
import { warmInspector } from '../lib/workbench-routes'
import { lazy, Suspense, useMemo, useRef, useState, type Ref } from 'react'
import { Activity, ArrowDownWideNarrow, LayoutGrid, List, X } from 'lucide-react'
import { FILTERS, useConsole } from '../lib/store'
import { isUpdateTarget } from '../lib/plugin-update-actions'
import { EmptyState } from './EmptyState'
import { LibraryHeader } from './LibraryHeader'
import { LibraryToolbar } from './LibraryToolbar'
import { PluginRow } from './PluginRow'
import { upgradeVerdict } from './UpgradeCheck'
import { loadsAfterRestart } from '../../../shared/upgrade-check'
import { RecoveryOverview } from './RecoveryOverview'
import { localPreferencesStorage } from '../lib/plugin-view-preferences'
import { useLibraryScroll, useLibraryWindow } from '../lib/library-scroll'

const StartupReviewDialog = lazy(() => import('./StartupReviewDialog'))
const GapStrip = lazy(() => import('./GapStrip').then(({ GapStrip }) => ({ default: GapStrip })))

export function PluginList({ searchRef }: { searchRef: Ref<HTMLInputElement> }) {
  const { state, actions, visible, counts } = useConsole()
  const [tiles, setTiles] = useState(() => {
    try { return localPreferencesStorage()?.getItem('dsh-console:layout') !== 'list' } catch { return true }
  })
  const switchLayout = () => {
    transitionView('layout', () => setTiles(!tiles))
    try { localPreferencesStorage()?.setItem('dsh-console:layout', tiles ? 'list' : 'tiles') } catch { /* optional preference */ }
  }
  const scrollerRef = useLibraryScroll({
    profile: state.activeProfile, filter: state.filter,
    ready: state.ready && !state.pluginsLoading && !state.pluginsError,
    searching: state.search.trim().length > 0, query: state.search, tiles
  })
  const updatesFilter = useRef<HTMLButtonElement>(null)
  const [startupOpen, setStartupOpen] = useState(false)
  const [loadMapOpen, setLoadMapOpen] = useState(false)
  const { installed, enabled, hasUpdateTarget } = useMemo(() => {
    const installed = []
    let enabled = 0
    let hasUpdateTarget = false
    for (const plugin of state.plugins) {
      if (!plugin.installed || plugin.builtin) continue
      installed.push(plugin)
      if (loadsAfterRestart(plugin)) enabled++
      if (!hasUpdateTarget && plugin.profile === state.activeProfile && isUpdateTarget(plugin)) hasUpdateTarget = true
    }
    return { installed, enabled, hasUpdateTarget }
  }, [state.plugins, state.activeProfile])
  const busy = state.op !== null
  const checking = state.checking
  const ready = state.ready && !state.pluginsLoading && !state.pluginsError
  const updateBlocked = !state.activeProfile ? '先选择配置'
    : !ready ? '插件列表尚未就绪'
    : busy || checking ? '等待当前操作完成'
    : !hasUpdateTarget ? '没有可批量更新的插件' : null
  const pickable = useMemo(() => visible.filter((p) => p.removable).map((p) => p.name), [visible])
  const picks = useMemo(() => new Set(state.picks), [state.picks])
  const windowed = !state.pluginsError && visible.length > 100
  const range = useLibraryWindow(scrollerRef, windowed ? visible.length : 0, tiles)
  const rows = useMemo(() => {
    const start = windowed ? range.start : 0
    return (windowed ? visible.slice(start, range.end) : visible).map((rec, i) => (
      <PluginRow key={rec.id} rec={rec} index={start + i + 2} selected={state.selectedId === rec.id}
        verdict={upgradeVerdict(state.upgrade, rec)}
        picked={picks.has(rec.name)} localOnly={state.localInventoryIcons}
        onSelect={actions.select} onTogglePick={actions.togglePick} />
    ))
  }, [windowed, visible, range.start, range.end, state.selectedId, state.localInventoryIcons, state.upgrade, picks, actions])
  const selected = useMemo(() => picks.size ? state.plugins.filter((p) => picks.has(p.name)) : [], [picks, state.plugins])
  const visiblePicks = useMemo(() => {
    let count = 0
    if (picks.size) for (const name of pickable) if (picks.has(name)) count++
    return count
  }, [pickable, picks])
  const hiddenPicks = selected.length - visiblePicks
  const allPicked = pickable.length > 0 && visiblePicks === pickable.length
  const filter = FILTERS.find((view) => view.key === state.filter)

  return (
    <section className="plist" aria-label="插件库" data-layout={tiles ? 'tiles' : 'list'}>
      <LibraryHeader installed={installed.length} enabled={enabled} ready={ready}
        updateBlocked={updateBlocked} onUpdates={() => transitionView('filter', () => {
          actions.setSearch('')
          actions.setFilter('updatable')
          updatesFilter.current?.focus({ preventScroll: true })
        })} />
      <div className="library-collection">
        <div className="library-controls">
          <nav className="library-tabs" aria-label="插件筛选">
            {FILTERS.map((item) => (
              <button type="button" key={item.key} ref={item.key === 'updatable' ? updatesFilter : undefined} className="library-tabs__item"
                aria-pressed={state.filter === item.key} onClick={() => {
                  transitionView('filter', () => actions.setFilter(item.key))
                }} title={item.hint}>
                {item.label}{item.key === 'updatable' && counts.updatable > 0 ? <span className="library-tabs__count mono">{counts.updatable}</span> : null}
              </button>
            ))}
          </nav>
          <div className="library-utilities">
            <LibraryToolbar searchRef={searchRef} />
            <details className="library-loadmap" open={loadMapOpen}
              onToggle={(event) => setLoadMapOpen(event.currentTarget.open)}>
              <summary title="加载顺序" aria-label="加载顺序"><ArrowDownWideNarrow size={17} aria-hidden="true" /></summary>
              {loadMapOpen ? <div className="library-loadmap__body">
                {installed.length ? <Suspense fallback={<span role="status">正在打开加载顺序…</span>}>
                  <GapStrip plugins={installed} onPick={(rec) => {
                    actions.setSearch('')
                    actions.setFilter('all')
                    actions.select(rec.id)
                    setLoadMapOpen(false)
                  }} />
                </Suspense> : <p>还没有可显示的插件。</p>}
              </div> : null}
            </details>
            <RecoveryOverview key={state.activeProfile ?? ''} />
            <button type="button" className="icon-btn" title="启动诊断" aria-label="启动诊断" disabled={!state.activeProfile}
              onClick={() => setStartupOpen(true)}><Activity size={17} aria-hidden="true" /></button>
            <button type="button" className="icon-btn library-layout" title={tiles ? '切换为列表' : '切换为网格'}
              aria-label={tiles ? '切换为列表' : '切换为网格'} onClick={switchLayout}>
              {tiles ? <List size={17} /> : <LayoutGrid size={17} />}
            </button>
            {startupOpen && state.activeProfile ? <Suspense fallback={<span role="status">正在打开诊断…</span>}>
              <StartupReviewDialog key={state.activeProfile} profile={state.activeProfile} installed={installed} onClose={() => setStartupOpen(false)} />
            </Suspense> : null}
          </div>
        </div>

        {selected.length ? (
          <div className="library-batch">
            <span>已选 {selected.length} 项{hiddenPicks > 0 ? ` · ${hiddenPicks} 项不在当前筛选内` : ''}</span>
            <button type="button" className="btn btn--sm" disabled={busy || checking || !selected.some(isUpdateTarget)}
              onClick={() => void actions.updateSelected()}>更新</button>
            <button type="button" className="btn btn--sm" disabled={busy || !selected.some((p) => p.installed && p.disabled)}
              onClick={() => void actions.enableSelected()}>启用</button>
            <button type="button" className="btn btn--sm" disabled={busy || !selected.some((p) => p.installed && !p.disabled)}
              onClick={() => void actions.disableSelected()}>停用</button>
            <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void actions.uninstallSelected()}>卸载</button>
            <button type="button" className="icon-btn" title="取消全选" aria-label="取消全选" onClick={() => actions.setPicks([])}>
              <X size={15} />
            </button>
          </div>
        ) : null}

        <div className="library-table" role="table" aria-rowcount={visible.length + 1} aria-label="插件列表">
          <div className="plist__head" role="row">
            <span role="columnheader" className="plist__pick">
              <input type="checkbox" checked={allPicked} disabled={!pickable.length}
                aria-label="全选当前筛选结果中可批量操作的插件" ref={(node) => { if (node) node.indeterminate = visiblePicks > 0 && !allPicked }}
                onChange={(event) => {
                  const current = new Set(state.picks)
                  for (const name of pickable) {
                    if (event.target.checked) current.add(name)
                    else current.delete(name)
                  }
                  actions.setPicks([...current])
                }} />
            </span>
            <span role="columnheader" className="library-table__name">{tiles ? '全选' : '插件名称'}</span>
            <span role="columnheader" className="prow__source-cell">来源</span>
            <span role="columnheader">已安装</span>
            <span role="columnheader">可用版本</span>
            <span role="columnheader">状态</span>
          </div>
          <div ref={scrollerRef} className="plist__body" role="rowgroup" onPointerEnter={warmInspector} onFocus={warmInspector}>
            {!state.ready || (state.pluginsLoading && !state.plugins.length) ? (
              <div className="library-loading" role="status"><span className="spinner" />正在读取插件…</div>
            ) : state.pluginsError ? (
              <EmptyState tone="danger" title="读取插件列表失败" footnote={state.pluginsError}
                action={{ label: '重试', onClick: () => void actions.loadPlugins() }} />
            ) : !state.activeProfile ? (
              <EmptyState title="未找到 DSH 配置"
                action={{ label: '环境设置', onClick: actions.openSettings }}
                secondaryAction={{ label: '重新检测', onClick: () => void actions.redetectEnvironment() }} />
            ) : !state.plugins.length ? (
              <EmptyState title="此配置还没有插件"
                action={{ label: '安装插件', onClick: () => actions.setView('install'), primary: true }} />
            ) : !visible.length ? (
              <EmptyState title={state.search ? '没有匹配的插件' : `暂无${filter?.label === '全部' ? '' : filter?.label ?? ''}插件`}
                action={state.search ? { label: '清空搜索', onClick: () => actions.setSearch('') } : undefined} />
            ) : windowed ? (
              <div className="library-window" role="presentation"
                style={{ paddingBlockStart: range.before, paddingBlockEnd: range.after }}>{rows}</div>
            ) : rows}
          </div>
        </div>
        <footer className="plist__foot">
          <span>显示 {visible.length} 项{selected.length ? ` · 已选 ${selected.length} 项` : ''}</span>
          {state.filter === 'all' ? (
            <label className="plist__builtin"><input type="checkbox" checked={state.showBuiltinLayer}
              onChange={(event) => actions.setShowBuiltinLayer(event.target.checked)} /> 包含官方内置</label>
          ) : null}
        </footer>
      </div>
    </section>
  )
}
