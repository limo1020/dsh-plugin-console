import { useMemo, useState, type Ref } from 'react'
import { FileOutput, RotateCw, Search, X } from 'lucide-react'
import { useConsole } from '../lib/store'
import { isLocalPluginSource } from '../lib/plugin-view-preferences'

export function LibraryToolbar({ searchRef }: { searchRef: Ref<HTMLInputElement> }) {
  const { state, actions } = useConsole()
  return (
    <div className="library-toolbar">
      <div className="titlebar__search">
        <Search size={16} aria-hidden="true" />
        <input ref={searchRef} type="search" value={state.search} placeholder="搜索插件名称或功能"
          maxLength={256} spellCheck={false} aria-label="搜索插件" aria-keyshortcuts="Control+K Meta+K"
          data-search-input="true"
          onChange={(event) => actions.setSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && state.search && !event.nativeEvent.isComposing) {
              event.preventDefault()
              event.stopPropagation()
              actions.setSearch('')
            }
          }} />
        {state.search ? (
          <button type="button" className="icon-btn" title="清空搜索" aria-label="清空搜索"
            onClick={() => actions.setSearch('')}>
            <X size={14} />
          </button>
        ) : <kbd className="kbd" aria-hidden="true">Ctrl K</kbd>}
      </div>
    </div>
  )
}

export function LibraryTools() {
  const { state, actions } = useConsole()
  const [exporting, setExporting] = useState(false)
  const canExport = useMemo(() => state.plugins.some(plugin =>
    plugin.installed && !plugin.builtin && plugin.removable && !isLocalPluginSource(plugin.sourceKind)
  ), [state.plugins])
  const exportManifest = async () => {
    setExporting(true)
    try { await actions.exportManifest() } finally { setExporting(false) }
  }
  const blocked = !!state.op || state.pluginsLoading || !state.activeProfile
  return (
    <div className="library-tools">
      <button type="button" className="icon-btn" title="刷新列表" aria-label="刷新列表" onClick={() => void actions.loadPlugins()}
        disabled={blocked || state.checking}>
        <RotateCw size={15} aria-hidden="true" />
      </button>
      <button type="button" className="btn" onClick={() => void exportManifest()}
        disabled={exporting || blocked || !state.ready || !!state.pluginsError || !canExport}>
        <FileOutput size={15} aria-hidden="true" /> {exporting ? '正在导出…' : '导出清单'}
      </button>
    </div>
  )
}
