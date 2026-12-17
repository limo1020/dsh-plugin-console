import { ArrowDownToLine, ArrowUpRight, Plus, RefreshCw } from 'lucide-react'
import { useConsole } from '../lib/store'
import { LibraryTools } from './LibraryToolbar'
import { UpgradeCheck } from './UpgradeCheck'

type HeaderProps = {
  installed: number
  enabled: number
  ready: boolean
  updateBlocked: string | null
  onUpdates: () => void
}

export function LibraryHeader({ installed, enabled, ready, updateBlocked, onUpdates }: HeaderProps) {
  const { state, actions, counts } = useConsole()
  const checking = state.checking
  const updates = state.filter === 'updatable'
  const available = ready && state.activeProfile
  return (
    <header className="library-header">
      <div className="library-heading">
        <h1 key={String(updates)}>{updates ? '可更新' : '插件库'}</h1>
        {available && <UpgradeCheck key={state.activeProfile} />}
      </div>
      <div className="library-summary" aria-live="polite">
        {!available ? state.pluginsError ? '读取插件失败' : ready ? '尚未选择配置' : '正在读取插件…' :
          <>
            <span>已安装 {installed} 项</span><span>已启用 {enabled} 项</span>
            {checking ? <span>正在检查版本</span> : !counts.updatable ? <span>暂无已知更新</span> :
              updates ? <span>{counts.updatable} 项可更新</span> :
              <button type="button" onClick={onUpdates}>{counts.updatable} 项可更新<ArrowUpRight size={15} /></button>}
          </>}
      </div>
      <div className="library-actions">
        <button type="button" className="btn btn--primary" onClick={() => actions.setView('install')}>
          <Plus size={17} aria-hidden="true" /> 安装插件
        </button>
        <button type="button" className="btn" disabled={!!(!available || state.op || checking || !state.plugins.length)}
          onClick={() => void actions.checkUpdates()}>
          <RefreshCw size={15} aria-hidden="true" /> {checking ? '检查中…' : '检查更新'}
        </button>
        <button type="button" className="btn" disabled={!!updateBlocked} title={updateBlocked ?? '预览全部更新'}
          onClick={() => void actions.updateAll()}>
          <ArrowDownToLine size={16} aria-hidden="true" /> 全部更新
        </button>
        <LibraryTools />
      </div>
    </header>
  )
}
