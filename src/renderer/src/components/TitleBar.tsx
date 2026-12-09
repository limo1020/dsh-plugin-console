import { useEffect, useState, type Ref } from 'react'
import { Copy, Minus, Moon, Search, Square, Sun, X } from 'lucide-react'
import type { WindowState } from '../../../shared/types'
import { api } from '../api'
import { useConsole } from '../lib/store'
import logoUrl from '../assets/logo-64.png'
import { ProfilePicker, type ProfilePickerHandle } from './ProfilePicker'
import '../styles/design-chrome.css'

export function TitleBar({ searchRef, profileRef, onSearchFromOtherView }: {
  searchRef: Ref<HTMLInputElement>
  profileRef: Ref<ProfilePickerHandle>
  onSearchFromOtherView: () => void
}) {
  const { state, actions, settings } = useConsole()
  const [win, setWin] = useState<WindowState>({ maximized: false, fullscreen: false, focused: true })
  useEffect(() => {
    if (!window.dsh) return
    let alive = true
    void api().windowState().then((value) => { if (alive) setWin(value) }).catch(() => {})
    const off = api().onWindowState(setWin)
    return () => { alive = false; off() }
  }, [])
  const maximized = win.maximized || win.fullscreen
  const library = state.view === 'plugins'
  const [systemLight, setSystemLight] = useState(() => window.matchMedia('(prefers-color-scheme: light)').matches)
  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: light)')
    const changed = ({ matches }: MediaQueryListEvent) => setSystemLight(matches)
    query.addEventListener('change', changed)
    return () => query.removeEventListener('change', changed)
  }, [])
  const light = settings.appearanceMode === 'system' ? systemLight : settings.appearanceMode === 'light'
  const toggleLabel = light ? '切换为深色' : '切换为浅色'

  return (
    <header className="titlebar workbench-titlebar" data-focused={win.focused}>
      <div className="titlebar__brand">
        <img className="titlebar__logo-img" src={logoUrl} width={27} height={27} alt="" draggable={false} />
        <span className="titlebar__app">DSH 插件台</span>
      </div>
      <div className="workbench-titlebar__switch"><ProfilePicker profileRef={profileRef} /></div>
      <div className="titlebar__right">
        {!library ? <div className="titlebar__search">
          <Search size={15} aria-hidden="true" />
          <input ref={searchRef} type="search" value={state.search} placeholder="搜索插件"
            aria-label="搜索插件" data-search-input="true"
            onChange={(event) => {
              actions.setSearch(event.target.value)
              if (!('isComposing' in event.nativeEvent) || !event.nativeEvent.isComposing) onSearchFromOtherView()
            }}
            onCompositionEnd={(event) => {
              actions.setSearch(event.currentTarget.value)
              onSearchFromOtherView()
            }} />
          {state.search ? (
            <button type="button" className="icon-btn" title="清空搜索" aria-label="清空搜索"
              onClick={() => actions.setSearch('')}><X size={14} /></button>
          ) : <kbd className="kbd" aria-hidden="true">Ctrl K</kbd>}
        </div> : null}
        <div className="workbench-titlebar__quick">
          <button type="button" className="icon-btn" title={toggleLabel} aria-label={toggleLabel}
            onClick={() => void actions.saveSettings({ appearanceMode: light ? 'dark' : 'light' })}>
            {light ? <Moon size={16} aria-hidden="true" /> : <Sun size={16} aria-hidden="true" />}
          </button>
        </div>
        <div className="titlebar__controls">
          <button type="button" className="icon-btn titlebar__btn" title="最小化" aria-label="最小化"
            onClick={() => void api().windowMinimize().catch(() => {})}><Minus size={16} /></button>
          <button type="button" className="icon-btn titlebar__btn" title={maximized ? '还原' : '最大化'}
            aria-label={maximized ? '还原窗口' : '最大化窗口'}
            onClick={() => void api().windowToggleMaximize().then((value) =>
              setWin((previous) => ({ ...previous, maximized: value }))).catch(() => {})}>
            {maximized ? <Copy size={14} /> : <Square size={14} />}
          </button>
          <button type="button" className="icon-btn titlebar__btn titlebar__btn--close"
            title="关闭" aria-label="关闭窗口" onClick={() => void api().windowClose().catch(() => {})}><X size={17} /></button>
        </div>
      </div>
    </header>
  )
}
