import { useEffect, useState, type Ref } from 'react'
import { Copy, Minus, Search, Square, X } from 'lucide-react'
import type { WindowState } from '../../../shared/types'
import { api } from '../api'
import { useConsole } from '../lib/store'
import { ProfilePicker } from './ProfilePicker'
import logoUrl from '../assets/logo-64.png'

export function TitleBar({ searchRef, profileRef, onSearchFromOtherView }: {
  searchRef: Ref<HTMLInputElement>
  profileRef: Ref<HTMLSelectElement>
  onSearchFromOtherView: () => void
}) {
  const { state, actions } = useConsole()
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

  return (
    <header className={library ? 'titlebar titlebar--library' : 'titlebar'} data-focused={win.focused}>
      <div className="titlebar__brand">
        <img className="titlebar__logo-img" src={logoUrl} width={27} height={27} alt="" draggable={false} />
        <span className="titlebar__app">DSH 插件台</span>
      </div>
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
      <div className="titlebar__right">
        {!library ? <ProfilePicker selectRef={profileRef} /> : null}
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
