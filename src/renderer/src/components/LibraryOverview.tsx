import { ArrowUp, Download, RefreshCw } from 'lucide-react'
import { percentOf } from '../lib/format'
import { useConsole } from '../lib/store'

export function LibraryOverview({ count, names, ready, updateBlocked, onUpdates }: {
  count: number
  names: readonly string[]
  ready: boolean
  updateBlocked: string | null
  onUpdates: () => void
}) {
  const { state, actions } = useConsole()
  const checking = state.check?.running
  const progress = state.check ? percentOf(state.check.done, state.check.total) : 0
  const canInspect = count > 0 && ready && state.activeProfile && state.filter !== 'updatable'
  const note = state.pluginsError ? '插件列表读取失败' : !ready ? '正在读取插件' : !state.activeProfile ? '尚未选择配置' : !count ? '暂无已知更新' : null
  return (
    <aside className="library-widget library-overview" aria-label="更新概览">
      <h2 className="library-widget__caption">更新</h2>
      <div className="library-overview__state">
        {checking ? (
          <div className="library-progress" role="status" title={state.progress?.name || '正在查询版本'}>
            <svg width="32" height="32" viewBox="0 0 32 32" className="native-check-meter"
              role="progressbar" aria-label="检查版本进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
              <circle cx="16" cy="16" r="13" />
              <circle cx="16" cy="16" r="13" pathLength={100} strokeDasharray="100"
                strokeDashoffset={100 - progress} transform="rotate(-90 16 16)" />
            </svg>
            <span className="mono">{state.check?.done} / {state.check?.total}</span>
          </div>
        ) : canInspect ? (
          <button type="button" className="library-updates" title={`查看更新 · ${names.join('、')}`} onClick={onUpdates}>
            <ArrowUp size={18} aria-hidden="true" /> {count} 项可更新
          </button>
        ) : <span className="library-notice">{note ?? `${count} 项可更新`}</span>}
      </div>
      <div className="library-overview__actions">
        <button type="button" className="btn" disabled={Boolean(!ready || !state.activeProfile || state.op || checking || !state.plugins.length)}
          onClick={() => void actions.checkUpdates()}>
          <RefreshCw size={15} aria-hidden="true" /> {checking ? '检查中…' : '检查更新'}
        </button>
        <button type="button" className="btn btn--primary library-overview__update-all" disabled={updateBlocked !== null}
          title={updateBlocked ?? '预览当前配置的全部可批量更新项'} onClick={() => void actions.updateAll()}>
          <Download size={15} aria-hidden="true" /> 全部更新
        </button>
      </div>
    </aside>
  )
}
