import { lazy, Suspense, useMemo, useRef, useState, type Ref } from 'react'
import { Activity, ArrowDownWideNarrow, ChevronDown, LayoutGrid, Layers3, List, X } from 'lucide-react'
import { FILTERS, isLayerHidden, useConsole } from '../lib/store'
import { isUpdateTarget } from '../lib/plugin-update-actions'
import { EmptyState } from './EmptyState'
import { LibraryOverview } from './LibraryOverview'
import { LibraryToolbar, LibraryTools } from './LibraryToolbar'
import { PluginRow } from './PluginRow'
import { RecoveryOverview } from './RecoveryOverview'
import { localPreferencesStorage } from '../lib/plugin-view-preferences'
import { useLibraryScroll } from '../lib/library-scroll'

const StartupReviewDialog = lazy(() => import('./StartupReviewDialog'))
const GapStrip = lazy(() => import('./GapStrip').then(({ GapStrip }) => ({ default: GapStrip })))

export function PluginList({ searchRef }: { searchRef: Ref<HTMLInputElement> }) {
  const { state, actions, visible, counts } = useConsole()
  const [tiles, setTiles] = useState(() => {
    try { return localPreferencesStorage()?.getItem('dsh-console:layout') === 'tiles' } catch { return false }
  })
  const switchLayout = () => {
    setTiles(!tiles)
    try { localPreferencesStorage()?.setItem('dsh-console:layout', tiles ? 'list' : 'tiles') } catch { /* optional preference */ }
  }
  const scrollerRef = useLibraryScroll({
    profile: state.activeProfile, filter: state.filter,
    ready: state.ready && !state.pluginsLoading && !state.pluginsError,
    searching: state.search.trim().length > 0
  })
  const updatesFilter = useRef<HTMLButtonElement>(null)
  const [startupOpen, setStartupOpen] = useState(false)
  const [loadMapOpen, setLoadMapOpen] = useState(false)
  const { installed, enabled, updateNames, hasUpdateTarget } = useMemo(() => {
    const installed = []
    let enabled = 0
    const updateNames: string[] = []
    let hasUpdateTarget = false
    for (const plugin of state.plugins) {
      if (updateNames.length < 2 && plugin.updateAvailable && !isLayerHidden(plugin, state.showBuiltinLayer)) updateNames.push(plugin.name)
      if (!plugin.installed || plugin.builtin) continue
      installed.push(plugin)
      if (!plugin.disabled) enabled++
      if (!hasUpdateTarget && plugin.profile === state.activeProfile && isUpdateTarget(plugin)) hasUpdateTarget = true
    }
    return { installed, enabled, updateNames, hasUpdateTarget }
  }, [state.plugins, state.activeProfile, state.showBuiltinLayer])
  const busy = state.op !== null
  const checking = state.check?.running ?? false
  const ready = state.ready && !state.pluginsLoading && !state.pluginsError
  const updateBlocked = !state.activeProfile ? '先选择配置'
    : !ready ? '插件列表尚未就绪'
    : busy || checking ? '等待当前操作完成'
    : !hasUpdateTarget ? '没有可批量更新的插件' : null
  const pickable = useMemo(() => visible.filter((p) => p.removable).map((p) => p.name), [visible])
  const picks = useMemo(() => new Set(state.picks), [state.picks])
  const selected = useMemo(() => picks.size ? state.plugins.filter((p) => picks.has(p.name)) : [], [picks, state.plugins])
  const visiblePicks = useMemo(() => {
    let count = 0
    if (picks.size) for (const name of pickable) if (picks.has(name)) count++
    return count
  }, [pickable, picks])
  const hiddenPicks = selected.length - visiblePicks
  const allPicked = pickable.length > 0 && visiblePicks === pickable.length
  const filter = FILTERS.find((view) => view.key === state.filter)
  const updatesOnly = state.filter === 'updatable'

  return (
    <section className="plist" aria-label="插件库" data-layout={tiles ? 'tiles' : 'list'}>
      <header className="library-command native-library-command">
        <div className="library-heading">
          <h1 key={String(updatesOnly)}>{updatesOnly ? '可更新' : '插件库'}</h1>
        </div>
        <LibraryToolbar searchRef={searchRef} />
      </header>
      <div className="library-dashboard">
        <article className="library-widget library-widget--ink">
          <div className="library-widget__caption"><Layers3 size={17} aria-hidden="true" /> 已安装</div>
          <div className="library-widget__number" aria-live="polite">{ready && state.activeProfile ? installed.length : '—'}</div>
          <span className="library-widget__hint">{ready && state.activeProfile ? `${enabled} 项已启用` : '当前配置'}</span>
        </article>
        <LibraryOverview count={counts.updatable} names={updateNames} ready={ready}
          updateBlocked={updateBlocked} onUpdates={() => {
            actions.setSearch('')
            actions.setFilter('updatable')
            updatesFilter.current?.focus({ preventScroll: true })
          }} />
        <article className="library-widget library-widget--tools">
          <h2 className="library-widget__caption">清单管理</h2>
          <LibraryTools />
        </article>
      </div>
      <div className="library-collection">
        <div className="library-controls">
          <nav className="library-tabs" aria-label="插件筛选">
            {FILTERS.map((item) => (
              <button type="button" key={item.key} ref={item.key === 'updatable' ? updatesFilter : undefined} className="library-tabs__item"
                aria-pressed={state.filter === item.key} onClick={() => actions.setFilter(item.key)} title={item.hint}>
                {item.label}{item.key === 'updatable' && counts.updatable > 0 ? <span className="library-tabs__count mono">{counts.updatable}</span> : null}
              </button>
            ))}
          </nav>
          <div className="library-utilities">
            <details className="library-loadmap" open={loadMapOpen}
              onToggle={(event) => setLoadMapOpen(event.currentTarget.open)}>
              <summary><ArrowDownWideNarrow size={15} aria-hidden="true" /> 加载顺序 <ChevronDown size={13} aria-hidden="true" /></summary>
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
            <button type="button" className="btn btn--sm btn--ghost" disabled={!state.activeProfile}
              onClick={() => setStartupOpen(true)}><Activity size={15} aria-hidden="true" /> 启动诊断</button>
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

        <div className="library-table" role="table" aria-label="插件列表">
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
          <div ref={scrollerRef} className="plist__body" role="rowgroup">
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
              <EmptyState title="此 profile 暂无插件"
                action={{ label: '安装插件', onClick: () => actions.setView('install'), primary: true }} />
            ) : !visible.length ? (
              <EmptyState title={state.search ? '没有匹配的插件' : `暂无${filter?.label === '全部' ? '' : filter?.label ?? ''}插件`}
                action={state.search ? { label: '清空搜索', onClick: () => actions.setSearch('') } : undefined} />
            ) : visible.map((rec) => (
              <PluginRow key={rec.id} rec={rec} selected={state.selectedId === rec.id}
                picked={picks.has(rec.name)} localOnly={state.localInventoryIcons}
                onSelect={actions.select} onTogglePick={actions.togglePick} />
            ))}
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
