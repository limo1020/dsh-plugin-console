import { transitionView } from '../lib/motion'
import type { CSSProperties } from 'react'
import { Activity, ArrowUpCircle, Columns2, Layers3, PackagePlus, Settings2, ShoppingBag, Type, ChevronsDownUp, ChevronsUpDown } from 'lucide-react'
import { api } from '../api'
import { useConsole } from '../lib/store'
import { warmWorkbenchRoute } from '../lib/workbench-routes'

const pages = [
  ['plugins', '插件库', Layers3],
  ['market', '插件市场', ShoppingBag],
  ['updates', '可更新', ArrowUpCircle],
  ['install', '安装插件', PackagePlus],
  ['compare', '配置对比', Columns2],
  ['logs', '运行日志', Activity],
  ['fonts', '字体', Type]
] as const

export function Dock() {
  const { state, actions, counts, settings } = useConsole()
  const compact = !settings.sidebarExpanded
  const active = state.view === 'plugins' && state.filter === 'updatable' ? 'updates' : state.view
  const toggle = async () => {
    try {
      const next = await api().settingsSet({ sidebarExpanded: compact })
      transitionView('dock', () => actions.applySettings(next))
    } catch { actions.toast('error', '无法保存导航偏好') }
  }
  const toggleLabel = compact ? '显示导航文字' : '隐藏导航文字'
  return (
    <nav className="dock" aria-label="工作区导航" data-compact={compact}>
      <div className="dock__pages" style={{ '--active': pages.findIndex(([id]) => id === active) } as CSSProperties}>
        {pages.map(([key, label, Icon]) => {
          const count = key === 'updates' ? counts.updatable : 0
          return <button key={key} type="button" className="dock__item" aria-label={label}
            aria-current={key === active ? 'page' : undefined} aria-description={count ? `${count} 项` : undefined}
            aria-keyshortcuts={key === 'logs' ? 'Control+Shift+L Meta+Shift+L' : undefined}
            title={key === 'logs' ? '运行日志 · Ctrl Shift L' : label}
            onFocus={() => warmWorkbenchRoute(key)}
            onPointerDown={() => warmWorkbenchRoute(key)}
            onPointerEnter={e => { if (e.pointerType === 'mouse') warmWorkbenchRoute(key) }}
            onClick={() => {
              if (key !== 'plugins' && key !== 'updates') return actions.setView(key)
              const open = () => actions.openPluginLibrary(key === 'updates')
              if (state.view === 'plugins') transitionView('filter', open)
              else open()
            }}>
            <Icon size={21} aria-hidden="true" />
            <span>{label}</span>
            {count > 0 && <b aria-hidden="true">{count}</b>}
          </button>
        })}
      </div>
      <button type="button" className="dock__item" onClick={actions.openSettings} title="环境与设置" aria-label="环境与设置">
        <Settings2 size={21} aria-hidden="true" /><span>设置</span>
      </button>
      <button type="button" className="dock__toggle" aria-label={toggleLabel} title={toggleLabel} onClick={toggle}>
        {compact ? <ChevronsUpDown size={14} /> : <ChevronsDownUp size={14} />}
      </button>
    </nav>
  )
}
