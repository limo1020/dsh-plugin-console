import { useEffect, useState, type Ref } from 'react'
import { Copy, Minus, Moon, Search, Square, Sun, X } from 'lucide-react'
import type { WindowState } from '../../../shared/types'
import { ProfilePicker, type ProfilePickerHandle } from './ProfilePicker'
import { RuntimeMenu } from './RuntimeMenu'
import { OperationBar } from './OperationBar'
import { BrandMark } from './BrandMark'
import '../styles/chrome.css'
import { api } from '../api'
import { useConsole } from '../lib/store'

export function TitleBar({ searchLibrary, profileRef }: { searchLibrary: () => void; profileRef: Ref<ProfilePickerHandle> }) {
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
    <header className="titlebar" data-focused={win.focused}>
      <div className="titlebar__brand">
        <BrandMark />
        <span className="titlebar__name">DSH 插件台</span>
        <RuntimeMenu />
      </div>
      <div className="titlebar__profiles"><OperationBar><ProfilePicker profileRef={profileRef} /></OperationBar></div>
      <div className="titlebar__right">
        {!library && <button type="button" className="icon-btn" onClick={searchLibrary}
          aria-keyshortcuts="Control+K Meta+K" aria-label="搜索插件库" title="搜索插件库 · Ctrl K">
          <Search size={17} aria-hidden="true" />
        </button>}
        <div className="titlebar__quick">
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
