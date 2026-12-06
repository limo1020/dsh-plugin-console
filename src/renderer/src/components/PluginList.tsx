import { useState } from 'react'
import { Download, Layers3, Plus, RefreshCw, RotateCw, X } from 'lucide-react'
import { FILTERS, isUpdateTarget, useConsole } from '../lib/store'
import { percentOf } from '../lib/format'
import { EmptyState } from './EmptyState'
import { GapStrip } from './GapStrip'
import { PluginRow } from './PluginRow'

export function PluginList() {
  const { state, actions, visible, counts } = useConsole()
  const [exporting, setExporting] = useState(false)
  const installed = state.plugins.filter((plugin) => plugin.installed && !plugin.builtin)
  const loaded = installed.filter((plugin) => plugin.inBundles && !plugin.disabled).length
  const canExport = installed.some((plugin) => plugin.removable &&
    !['link', 'file', 'workspace'].includes(plugin.sourceKind))
  const busy = state.op !== null
  const checking = state.check?.running ?? false
  const pickable = visible.filter((p) => p.installed && p.removable).map((p) => p.name)
  const picks = new Set(state.picks)
  const selected = state.plugins.filter((p) => picks.has(p.name))
  const visiblePicks = pickable.filter((name) => picks.has(name)).length
  const allPicked = pickable.length > 0 && visiblePicks === pickable.length
  const filter = FILTERS.find((view) => view.key === state.filter)
  const progress = state.check ? percentOf(state.check.done, state.check.total) : 0

  const exportManifest = async () => {
    setExporting(true)
    try { await actions.exportManifest() } finally { setExporting(false) }
  }

  return (
    <section className="plist" aria-label="插件库">
      <header className="page-heading">
        <div>
          <h1>插件库</h1>
          <p>{state.ready ? `${installed.length} 个已安装插件` : '正在检测 DSH 环境…'}</p>
        </div>
        <button type="button" className="btn btn--primary" onClick={() => actions.setView('install')}>
          <Plus size={16} /> 安装插件
        </button>
      </header>

      {installed.length ? (
        <section className="load-overview" aria-label="插件加载配置">
          <div className="load-overview__readout">
            <span className="load-overview__label"><Layers3 size={15} strokeWidth={1.65} /> 加载配置</span>
            <strong className="load-overview__value mono">{loaded}<span> / {installed.length}</span></strong>
          </div>
          <div className="load-overview__graph">
            <GapStrip plugins={installed} error={state.pluginsError} onPick={(rec) => {
              actions.setSearch('')
              actions.setFilter('all')
              actions.select(rec.id)
            }} />
            <div className="load-overview__legend">
              <span>{loaded} 已纳入</span><span>{installed.length - loaded} 未纳入或停用</span>
            </div>
          </div>
        </section>
      ) : null}

      <div className="library-controls">
        <nav className="library-tabs" aria-label="插件筛选">
          {FILTERS.map((item) => (
            <button type="button" key={item.key} className="library-tabs__item"
              aria-pressed={state.filter === item.key} onClick={() => actions.setFilter(item.key)} title={item.hint}>
              {item.label}<span className="library-tabs__count mono">{counts[item.key]}</span>
            </button>
          ))}
        </nav>
        <div className="library-tools">
          <button type="button" className="btn btn--sm" disabled={checking || !state.plugins.length}
            onClick={() => void actions.checkUpdates()}>
            {checking ? <span className="spinner spinner--sm" /> : <RefreshCw size={14} />}
            {checking ? '检查中…' : '检查更新'}
          </button>
          {counts.updatable ? <button type="button" className="btn btn--sm" disabled={busy}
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

      {checking ? (
        <div className="library-progress" role="status">
          <progress max={100} value={progress} aria-label="检查进度" />
          <span className="truncate">{state.progress?.name || '正在查询版本'}</span>
          <span className="mono">{state.check?.done} / {state.check?.total}</span>
        </div>
      ) : null}

      {selected.length ? (
        <div className="library-batch">
          <span>已选 {selected.length} 项</span>
          <button type="button" className="btn btn--sm" disabled={busy || !selected.some(isUpdateTarget)}
            onClick={() => void actions.updateSelected()}>更新</button>
          <button type="button" className="btn btn--sm" disabled={busy || !selected.some((p) => p.disabled)}
            onClick={() => void actions.enableSelected()}>启用</button>
          <button type="button" className="btn btn--sm" disabled={busy || !selected.some((p) => !p.disabled)}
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
              aria-label="全选可批量操作的插件" ref={(node) => { if (node) node.indeterminate = visiblePicks > 0 && !allPicked }}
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
        {state.op ? <button type="button" className="link-btn truncate" onClick={() => actions.setView('logs')}>{state.op.label}</button> : null}
      </footer>
    </section>
  )
}
