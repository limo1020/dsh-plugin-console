import { Activity, ArrowUpCircle, Columns2, Layers3, PackagePlus, PanelLeftClose, PanelLeftOpen, Settings2, Type } from 'lucide-react'
import { api } from '../api'
import { useConsole } from '../lib/store'

export function SidebarShell() {
  const { state, actions, counts, settings } = useConsole()
  const collapsed = settings.sidebarExpanded === false
  const active = state.view === 'plugins' ? state.filter === 'updatable' ? 'updates' : 'plugins' : state.view
  const items = [
    { key: 'plugins', label: '插件库', icon: Layers3, go: () => {
      actions.setFilter('all')
      actions.setView('plugins')
    } },
    { key: 'updates', label: '可更新', icon: ArrowUpCircle, count: counts.updatable, go: () => {
      actions.setFilter('updatable')
      actions.setView('plugins')
    } },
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

  return (
    <aside className={`sb${collapsed ? ' sb--collapsed' : ''}`} aria-label="侧边栏">
      <nav className="sb__nav" aria-label="工作区">
        <div className="sb__caption">工作区</div>
        {items.map(({ key, label, icon: Icon, count, go }, index) => (
          <div className="sb__entry" key={key}>
            {index === 3 ? <div className="sb__caption sb__caption--tools">工具</div> : null}
            <button
              type="button"
              className="sb__item"
              aria-current={active === key ? 'page' : undefined}
              aria-label={label}
              title={key === 'logs' ? '运行日志 · Ctrl Shift L' : label}
              aria-keyshortcuts={key === 'logs' ? 'Control+Shift+L Meta+Shift+L' : undefined}
              onClick={go}
            >
              <Icon size={17} strokeWidth={1.65} aria-hidden="true" />
              <span className="sb__label">{label}</span>
              {count ? <span className="sb__count mono">{count}</span> : null}
            </button>
          </div>
        ))}
      </nav>
      <div className="sb__bottom">
        <button type="button" className="sb__item" onClick={actions.openSettings} title="环境与设置" aria-label="环境与设置">
          <Settings2 size={17} strokeWidth={1.65} aria-hidden="true" />
          <span className="sb__label">环境与设置</span>
        </button>
        <button type="button" className="sb__item sb__collapse" onClick={() => void toggleSidebar()}
          title={collapsed ? '展开导航栏' : '收起导航栏'} aria-label={collapsed ? '展开导航栏' : '收起导航栏'}>
          {collapsed ? <PanelLeftOpen size={16} aria-hidden="true" /> : <PanelLeftClose size={16} aria-hidden="true" />}
          <span className="sb__label">收起导航栏</span>
        </button>
      </div>
    </aside>
  )
}
