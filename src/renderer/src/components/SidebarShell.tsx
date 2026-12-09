import type { CSSProperties } from 'react'
import { Activity, ArrowUpCircle, Columns2, Layers3, PackagePlus, PanelLeftClose, PanelLeftOpen, Settings2, ShoppingBag, Type, type LucideIcon } from 'lucide-react'
import { api } from '../api'
import { useConsole, type ViewKey } from '../lib/store'
import { warmWorkbenchRoute } from '../lib/workbench-routes'
import '../styles/design-chrome.css'

const PRIMARY_DESTINATIONS = 4

export function SidebarShell() {
  const { state, actions, counts, settings } = useConsole()
  const collapsed = settings.sidebarExpanded === false
  const active = state.view === 'plugins' ? state.filter === 'updatable' ? 'updates' : 'plugins' : state.view
  const items: { key: ViewKey | 'updates'; label: string; icon: LucideIcon; count?: number; go: () => void }[] = [
    { key: 'plugins', label: '插件库', icon: Layers3, go: () => actions.openPluginLibrary(false) },
    { key: 'market', label: '插件市场', icon: ShoppingBag, go: () => actions.setView('market') },
    { key: 'updates', label: '可更新', icon: ArrowUpCircle, count: counts.updatable, go: () => actions.openPluginLibrary(true) },
    { key: 'install', label: '安装插件', icon: PackagePlus, go: () => actions.setView('install') },
    { key: 'compare', label: '配置对比', icon: Columns2, go: () => actions.setView('compare') },
    { key: 'logs', label: '运行日志', icon: Activity, go: () => actions.setView('logs') },
    { key: 'fonts', label: '字体', icon: Type, go: () => actions.setView('fonts') }
  ]

  const toggleSidebar = async () => {
    try {
      actions.applySettings(await api().settingsSet({ sidebarExpanded: collapsed }))
    } catch {
      actions.toast('error', '无法保存导航栏状态')
    }
  }

  const renderDestination = ({ key, label, icon: Icon, count, go }: typeof items[number]) => (
    <button
      type="button"
      key={key}
      className="native-nav__item"
      aria-current={active === key ? 'page' : undefined}
      aria-label={label}
      aria-description={count ? `${count} 项` : undefined}
      title={key === 'logs' ? '运行日志 · Ctrl Shift L' : label}
      aria-keyshortcuts={key === 'logs' ? 'Control+Shift+L Meta+Shift+L' : undefined}
      onFocus={() => warmWorkbenchRoute(key)}
      onPointerEnter={(event) => { if (event.pointerType === 'mouse') warmWorkbenchRoute(key) }}
      onClick={go}
    >
      <Icon size={17} strokeWidth={1.65} aria-hidden="true" />
      <span className="native-nav__label">{label}</span>
      {count ? <span className="native-nav__count mono" aria-hidden="true">{count}</span> : null}
    </button>
  )

  const activeIndex = items.findIndex(({ key }) => key === active)
  const toggleLabel = collapsed ? '展开导航栏' : '收起导航栏'

  return (
    <aside className={`native-nav${collapsed ? ' native-nav--compact' : ''}`} aria-label="侧边栏">
      <nav className="native-nav__destinations" aria-label="工作区导航">
        {activeIndex >= 0 ? (
          <span className="native-nav__indicator" aria-hidden="true"
            data-secondary={activeIndex >= PRIMARY_DESTINATIONS || undefined}
            style={{ '--nav-index': activeIndex } as CSSProperties} />
        ) : null}
        <div className="native-nav__group" role="group" aria-label="插件">
          {items.slice(0, PRIMARY_DESTINATIONS).map(renderDestination)}
        </div>
        <div className="native-nav__group" role="group" aria-label="工具">
          {items.slice(PRIMARY_DESTINATIONS).map(renderDestination)}
        </div>
      </nav>
      <div className="native-nav__settings">
        <button type="button" className="native-nav__item native-nav__preferences" onClick={actions.openSettings}
          title="环境与设置" aria-label="环境与设置">
          <Settings2 size={17} strokeWidth={1.65} aria-hidden="true" />
          <span className="native-nav__label">设置</span>
        </button>
        <button type="button" className="native-nav__item native-nav__compact" onClick={() => void toggleSidebar()}
          title={toggleLabel} aria-label={toggleLabel}>
          {collapsed ? <PanelLeftOpen size={17} aria-hidden="true" /> : <PanelLeftClose size={17} aria-hidden="true" />}
          <span className="native-nav__label">{toggleLabel}</span>
        </button>
      </div>
    </aside>
  )
}
