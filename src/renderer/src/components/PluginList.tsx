import { useState, type Ref } from 'react'
import { ChevronDown, Download, Plus, RefreshCw, RotateCw, Search, X } from 'lucide-react'
import { FILTERS, useConsole } from '../lib/store'
import { isUpdateTarget } from '../lib/plugin-update-actions'
import { percentOf } from '../lib/format'
import { EmptyState } from './EmptyState'
import { GapStrip, loadsAfterRestart } from './GapStrip'
import { PluginRow } from './PluginRow'
import { ProfilePicker } from './ProfilePicker'
import { RecoveryOverview } from './RecoveryOverview'
import { isLocalPluginSource } from '../lib/plugin-view-preferences'
import '../styles/plugin-list-filters.css'

export function PluginList({ searchRef, profileRef }: {
  searchRef: Ref<HTMLInputElement>
  profileRef: Ref<HTMLSelectElement>
}) {
  const { state, actions, visible, counts } = useConsole()
  const [exporting, setExporting] = useState(false)
  const [loadMapOpen, setLoadMapOpen] = useState(false)
  const installed = state.plugins.filter((plugin) => plugin.installed && !plugin.builtin)
  const loaded = installed.filter(loadsAfterRestart).length
  const canExport = installed.some((plugin) => plugin.removable &&
    !isLocalPluginSource(plugin.sourceKind))
  const busy = state.op !== null
  const checking = state.check?.running ?? false
  const pickable = visible.filter((p) => p.removable).map((p) => p.name)
  const picks = new Set(state.picks)
  const selected = state.plugins.filter((p) => picks.has(p.name))
  const visiblePicks = pickable.filter((name) => picks.has(name)).length
  const hiddenPicks = selected.length - visiblePicks
  const allPicked = pickable.length > 0 && visiblePicks === pickable.length
  const filter = FILTERS.find((view) => view.key === state.filter)
  const progress = state.check ? percentOf(state.check.done, state.check.total) : 0

  const exportManifest = async () => {
    setExporting(true)
    try { await actions.exportManifest() } finally { setExporting(false) }
  }

  return (
    <section className="plist" aria-label="插件库">
      <header className="library-heading">
        <div className="library-heading__context">
          <span>配置</span>
          <ProfilePicker selectRef={profileRef} className="library-profile" />
        </div>
        <div className="library-heading__main">
          <div>
            <h1>插件库</h1>
            <div className="library-summary">
              {!state.ready ? <span>正在检测 DSH 环境…</span> : <>
                <span><strong>{installed.length}</strong> 个已安装</span>
                <span aria-hidden="true">·</span>
                {installed.length ? (
                  <details className="library-loadmap" open={loadMapOpen}
                    onToggle={(event) => setLoadMapOpen(event.currentTarget.open)}>
                    <summary><strong>{loaded}</strong> 个将在重启后加载 <ChevronDown size={13} aria-hidden="true" /></summary>
                    {loadMapOpen ? <div className="library-loadmap__body">
                      <p>加载顺序 · 点击方块查看插件</p>
                      <GapStrip plugins={installed} onPick={(rec) => {
                        actions.setSearch('')
                        actions.setFilter('all')
                        actions.select(rec.id)
                        setLoadMapOpen(false)
                      }} />
                      <p>{loaded} 个将加载 · {installed.length - loaded} 个不加载</p>
                    </div> : null}
                  </details>
                ) : <span>0 个将在重启后加载</span>}
              </>}
            </div>
          </div>
          <button type="button" className="btn btn--primary library-heading__install" onClick={() => actions.setView('install')}>
            <Plus size={16} /> 安装插件
          </button>
        </div>
      </header>

      <div className="library-command">
        <div className="library-search">
          <Search size={16} aria-hidden="true" />
          <input ref={searchRef} type="search" className="input" value={state.search} maxLength={256}
            aria-label="搜索插件" aria-keyshortcuts="Control+K Meta+K" data-search-input="true"
            placeholder="搜索插件" spellCheck={false}
            onChange={(event) => actions.setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && state.search && !event.nativeEvent.isComposing) {
                event.preventDefault()
                event.stopPropagation()
                actions.setSearch('')
              }
            }} />
          {state.search ? <button type="button" className="icon-btn" title="清空搜索" aria-label="清空搜索"
            onClick={() => actions.setSearch('')}><X size={14} /></button> : <kbd className="kbd" aria-hidden="true">Ctrl K</kbd>}
        </div>
        <div className="library-tools">
          <button type="button" className="btn btn--sm" disabled={busy || checking || !state.plugins.length}
            onClick={() => void actions.checkUpdates()}>
            {checking ? <span className="spinner spinner--sm" /> : <RefreshCw size={14} />}
            {checking ? (state.check?.automatic ? '自动检查中…' : '检查中…') : '检查更新'}
          </button>
          {counts.updatable ? <button type="button" className="btn btn--sm" disabled={busy || checking}
            onClick={() => void actions.updateAll()}>更新全部</button> : null}
          <button type="button" className="icon-btn" onClick={() => void actions.loadPlugins()}
            title="刷新插件列表" aria-label="刷新插件列表" disabled={state.pluginsLoading || !state.activeProfile}>
            <RotateCw size={15} strokeWidth={1.7} />
          </button>
          <button type="button" className="icon-btn" onClick={() => void exportManifest()}
            title="导出清单" aria-label="导出清单" disabled={exporting || !canExport}>
            <Download size={16} strokeWidth={1.7} />
          </button>
        </div>
      </div>

      <div className="library-controls">
        <nav className="library-tabs" aria-label="插件筛选">
          {FILTERS.map((item) => (
            <button type="button" key={item.key} className="library-tabs__item"
              aria-pressed={state.filter === item.key} onClick={() => actions.setFilter(item.key)} title={item.hint}>
              {item.label}<span className="library-tabs__count mono">{counts[item.key]}</span>
            </button>
          ))}
        </nav>
        <RecoveryOverview key={state.activeProfile ?? ''} />
      </div>

      {checking ? (
        <div className="library-progress" role="status">
          <progress max={100} value={progress} aria-label="检查进度" />
          <span className="truncate">{state.progress?.name || '正在查询版本'}</span>
          <span className="mono">{state.check?.done} / {state.check?.total}</span>
        </div>
      ) : null}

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
          <span role="columnheader">插件</span>
          <span role="columnheader">版本</span>
          <span role="columnheader">状态</span>
        </div>
        <div className="plist__body" role="rowgroup">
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
              picked={picks.has(rec.name)} onTogglePick={actions.togglePick} />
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
    </section>
  )
}
