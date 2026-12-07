import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CircleAlert, Layers3, X } from 'lucide-react'
import { ConsoleProvider, useConsole } from './lib/store'
import { api, toMessage } from './api'
import { ConfirmDialog } from './components/ConfirmDialog'
import { EnvDiagnostics, missingEnvParts, wrongPickMessage } from './components/EnvDiagnostics'
import { OperationBar } from './components/OperationBar'
import { PluginDetail } from './components/PluginDetail'
import { PluginList } from './components/PluginList'
import { RuntimeProvision } from './components/RuntimeProvision'
import { SettingsDialog } from './components/SettingsDialog'
import { SidebarShell } from './components/SidebarShell'
import { StatusBar } from './components/StatusBar'
import { TitleBar } from './components/TitleBar'
import { Toasts } from './components/Toasts'
import { fontStack } from './lib/fonts'
import { markStartup } from './lib/startup-timings'
import { workbenchShortcut } from './lib/workbench-shortcuts'

const FontPanel = lazy(() => import('./components/FontPanel'))
const ProfileCompare = lazy(() => import('./components/ProfileCompare'))
const InstallPanel = lazy(() => import('./components/InstallPanel').then(({ InstallPanel }) => ({ default: InstallPanel })))
const LogDrawer = lazy(() => import('./components/LogDrawer').then(({ LogDrawer }) => ({ default: LogDrawer })))

export function App() {
  return <ConsoleProvider><Shell /></ConsoleProvider>
}

function Shell() {
  const { state, actions, settings } = useConsole()
  const searchRef = useRef<HTMLInputElement>(null)
  const profileRef = useRef<HTMLSelectElement>(null)
  const keepSearchFocus = useRef(false)
  const initialTheme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
  const mode = state.settings ? settings.appearanceMode : initialTheme

  useLayoutEffect(() => {
    const root = document.documentElement
    const media = window.matchMedia('(prefers-color-scheme: light)')
    const apply = () => { root.dataset.theme = mode === 'system' ? (media.matches ? 'light' : 'dark') : mode }
    apply()
    media.addEventListener('change', apply)
    root.dataset.contrast = settings.enhanceContrast ? 'high' : 'normal'
    root.dataset.motion = settings.motionLevel
    root.style.setProperty('--sidebar-width', `${Math.round(settings.sidebarWidth)}px`)
    return () => media.removeEventListener('change', apply)
  }, [mode, settings.enhanceContrast, settings.motionLevel, settings.sidebarWidth])

  useLayoutEffect(() => {
    const style = document.documentElement.style
    style.setProperty('--console-ui-font', settings.uiFontFamily ? fontStack(settings.uiFontFamily, 'var(--font-ui-default)') : '')
    style.setProperty('--console-mono-font', settings.monoFontFamily ? fontStack(settings.monoFontFamily, 'var(--font-mono-default)') : '')
  }, [settings.uiFontFamily, settings.monoFontFamily])

  useLayoutEffect(() => {
    if (state.view !== 'plugins' || !keepSearchFocus.current) return
    keepSearchFocus.current = false
    const field = searchRef.current
    if (!field) return
    field.focus()
  }, [state.view])

  useLayoutEffect(() => { markStartup('shell') }, [])
  useLayoutEffect(() => {
    if (state.ready && !state.fatal && !state.pluginsLoading && !state.pluginsError && state.activeProfile) {
      markStartup('plugins')
    }
  }, [state.ready, state.fatal, state.pluginsLoading, state.pluginsError, state.activeProfile])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      if (event.key === 'Escape') {
        if (state.confirm) actions.cancelConfirm()
        else if (state.settingsOpen) actions.closeSettings()
        else if (state.view !== 'plugins') actions.setView('plugins')
        else if (state.selectedId) actions.select(null)
        else if (state.search) actions.setSearch('')
        return
      }
      const shortcut = workbenchShortcut(event)
      if (!shortcut || state.confirm || state.settingsOpen) return
      event.preventDefault()
      if (shortcut === 'search') {
        searchRef.current?.focus()
        searchRef.current?.select()
      } else if (shortcut === 'profile') {
        const select = profileRef.current
        if (!select || select.disabled) return
        select.focus()
        try { select.showPicker?.() } catch { /* Native keyboard selection still works. */ }
      } else if (shortcut === 'logs') {
        actions.setView('logs')
      } else if (state.activeProfile && !state.op && !state.pluginsLoading) {
        void actions.loadPlugins()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [actions, state.confirm, state.settingsOpen, state.view, state.selectedId, state.search,
    state.activeProfile, state.op, state.pluginsLoading])

  const envBroken = Boolean(state.fatal || (state.ready && missingEnvParts(state.runtime).length))
  const warnings = state.warningsDismissed ? [] : state.runtime?.warnings.filter((warning) =>
    !warning.includes('自带的运行时') && !warning.startsWith('未找到 DSH 桌面端')
  ) ?? []
  const selected = state.view === 'plugins' && state.plugins.some((plugin) => plugin.id === state.selectedId)
  const tabs = state.view === 'plugins'

  return (
    <div className="app">
      <TitleBar searchRef={searchRef} profileRef={profileRef}
        onSearchFromOtherView={() => {
          keepSearchFocus.current = true
          actions.setFilter('all')
          actions.setView('plugins')
        }} />
      <div className="app__body">
        <SidebarShell />
        <main className="app__main">
          <OperationBar />
          {envBroken ? <EnvSetupCard /> : null}
          {!envBroken && warnings.length ? (
            <div className="banner banner--warn app__warn" role="status">
              <CircleAlert size={16} />
              <span className="app__warn-text">{warnings[0]}</span>
              <button type="button" className="btn btn--sm btn--ghost" onClick={actions.openSettings}>环境设置</button>
              <button type="button" className="icon-btn" aria-label="关闭环境提示" onClick={actions.dismissWarnings}><X size={15} /></button>
            </div>
          ) : null}
          <div className={`app__view app__view--${state.view}`}>
            <Suspense fallback={<span className="muted" role="status">正在打开页面…</span>}>
            {state.view === 'compare' ? <ProfileCompare /> : tabs ? <PluginList searchRef={searchRef} profileRef={profileRef} /> : state.view === 'logs' ? <LogDrawer /> : state.view === 'install' ? (
              <>
                <PageHeading title="安装插件" />
                <InstallPanel />
              </>
            ) : <FontPanel profile={state.activeProfile} />}
            </Suspense>
          </div>
        </main>
        {tabs ? <div className={`inspector${selected ? ' inspector--selected' : ''}`}>
          {selected ? <PluginDetail key={state.selectedId} /> : (
            <aside className="inspector__empty" aria-labelledby="inspector-title">
              <h2 id="inspector-title">插件详情</h2>
              <div className="inspector__placeholder">
                <Layers3 size={26} strokeWidth={1.35} aria-hidden="true" />
                <span>尚未选择插件</span>
              </div>
            </aside>
          )}
        </div> : null}
      </div>
      <StatusBar />
      <SettingsDialog />
      <ConfirmDialog />
      <Toasts />
    </div>
  )
}

function PageHeading({ title }: { title: string }) {
  return <header className="page-heading page-heading--standalone"><h1>{title}</h1></header>
}

function EnvSetupCard() {
  const { state, actions } = useConsole()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState(false)
  const runtime = state.runtime
  const gaps = missingEnvParts(runtime)

  const detect = async (pickDirectory = false) => {
    setBusy(true)
    setError('')
    try {
      if (pickDirectory) {
        const dir = await api().pickDirectory('选择 DSH 数据目录', runtime?.dshHome ?? undefined)
        if (!dir) return
        actions.applySettings(await api().settingsSet({ dshHome: dir }))
      }
      const info = await api().envRedetect()
      actions.applyRuntime(info)
      if (missingEnvParts(info).length) setError(wrongPickMessage(info.dshHome, info))
      else await actions.reloadAll({ silent: true })
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="banner banner--danger app__fatal envset">
      <div className="envset__head">
        <CircleAlert size={17} />
        <div className="envset__title-wrap">
          <strong className="envset__title">{gaps.length ? `缺少 ${gaps.map((gap) => gap.short).join('、')}` : '环境检测失败'}</strong>
          {state.fatal || error ? <span className="envset__err">{error || state.fatal}</span> : null}
        </div>
      </div>
      <div className="envset__actions">
        <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void detect()}>{busy ? '检测中…' : '重新检测'}</button>
        <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void detect(true)}>选择数据目录</button>
        <button type="button" className="btn btn--sm btn--ghost" aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}>{expanded ? '收起诊断' : '查看诊断'}</button>
      </div>
      <RuntimeProvision className="envset__provision" onDone={() => void actions.reloadAll()} />
      {expanded ? <EnvDiagnostics steps={runtime?.discovery ?? []} warnings={runtime?.warnings} /> : null}
    </div>
  )
}

export default App
