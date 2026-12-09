import { ChevronRight, Download } from 'lucide-react'

export function LibraryOverview({ count, names, ready, hasProfile, updateBlocked, onUpdateAll, onUpdates }: {
  count: number
  names: readonly string[]
  ready: boolean
  hasProfile: boolean
  updateBlocked: string | null
  onUpdateAll: () => void
  onUpdates: () => void
}) {
  return (
    <section className="library-overview" aria-label="更新概览">
      <div className="library-overview__copy">
        <h2>{!ready ? '正在读取插件' : !hasProfile ? '尚未选择配置' : count ? `${count} 项可更新` : '暂无已知更新'}</h2>
        {count > 0 && ready && hasProfile
          ? <p title={names.join('、')}>{names.join('、')}{count > names.length ? ' 等' : ''}</p>
          : <p>{ready && hasProfile ? '可手动检查插件的新版本' : '从当前配置读取插件和版本'}</p>}
        <div className="library-overview__actions">
          <button type="button" className="btn library-overview__update-all" disabled={updateBlocked !== null}
            title={updateBlocked ?? '预览当前配置的全部可批量更新项'} onClick={onUpdateAll}>
            <Download size={15} aria-hidden="true" /> 更新全部
          </button>
          {count > 0 && ready && hasProfile ? (
            <button type="button" className="btn" onClick={onUpdates}>
              查看更新 <ChevronRight size={15} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>
      <svg className="library-overview__art" viewBox="0 0 530 220" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
        <defs>
          <linearGradient id="library-glass" x2="0" y2="1">
            <stop stopColor="#dce1f6" stopOpacity=".47" /><stop offset="1" stopColor="#8c96b5" stopOpacity=".11" />
          </linearGradient>
          <linearGradient id="library-glass-edge" x2="1" y2="1">
            <stop stopColor="#fff" stopOpacity=".66" /><stop offset="1" stopColor="#a9b2d1" stopOpacity=".25" />
          </linearGradient>
          <pattern id="library-dot-grid" width="15" height="15" patternUnits="userSpaceOnUse">
            <circle cx="1" cy="1" r="1" fill="#dfe7ff" opacity=".12" />
          </pattern>
          <path id="library-overview-plate" d="m284 99 75-41q9-5 18 0l77 35q10 5 1 11l-75 43q-8 5-17 1l-79-38q-8-5 0-11Z" />
        </defs>
        <rect width="530" height="220" fill="url(#library-dot-grid)" />
        <g fill="none" stroke="#c7d0ee" strokeOpacity=".19" transform="translate(361 111) rotate(-22)">
          <ellipse rx="153" ry="64" /><ellipse rx="178" ry="76" /><ellipse rx="203" ry="88" />
        </g>
        <g className="library-overview__tiles">
          <use href="#library-overview-plate" x="4" y="44" opacity=".4" fill="#10121e" />
          <g fill="url(#library-glass)" stroke="url(#library-glass-edge)">
            <use href="#library-overview-plate" y="25" /><use href="#library-overview-plate" y="6" /><use href="#library-overview-plate" y="-13" />
          </g>
          <path d="m348 88 18-10 18 9-18 10-18-9Zm0 7 18 9 18-10m-36 8 18 9 18-10" fill="none" stroke="#f2f3ff" strokeOpacity=".75" strokeLinejoin="round" />
        </g>
      </svg>
    </section>
  )
}
