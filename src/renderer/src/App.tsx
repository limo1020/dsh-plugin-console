import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CircleAlert, X } from 'lucide-react'
import { ConsoleProvider, useConsole } from './lib/store'
import { api, toMessage } from './api'
import './styles/workbench-motion.css'
import './styles/logdrawer.css'
import { EnvDiagnostics, missingEnvParts, wrongPickMessage } from './components/EnvDiagnostics'
import { OperationBar } from './components/OperationBar'
import { ViewErrorBoundary } from './components/ViewErrorBoundary'
import { PluginList } from './components/PluginList'
import { RuntimeProvision } from './components/RuntimeProvision'
import { SettingsDialog } from './components/SettingsDialog'
import type { ProfilePickerHandle } from './components/ProfilePicker'
import { StatusBar } from './components/StatusBar'
import { SidebarShell } from './components/SidebarShell'
import { TitleBar } from './components/TitleBar'
import { Toasts } from './components/Toasts'
import { fontStack } from './lib/fonts'
import { markStartup } from './lib/startup-timings'
import { workbenchShortcut } from './lib/workbench-shortcuts'
import { FontPanel, InstallPanel, LogDrawer, MarketPage, PluginDetail, ProfileCompare, warmWorkbenchOnIdle } from './lib/workbench-routes'

const ConfirmDialog = lazy(() => import('./components/ConfirmDialog').then(({ ConfirmDialog }) => ({ default: ConfirmDialog })))
export function App() {
  return <ConsoleProvider><Shell /></ConsoleProvider>
}

function Shell() {
  const { state, actions, settings } = useConsole()
  const searchRef = useRef<HTMLInputElement>(null)
  const focusOnReturn = useRef(false)
  const profileRef = useRef<ProfilePickerHandle>(null)
  const detailRef = useRef<HTMLDivElement>(null)
  const lastDetail = useRef<HTMLDivElement | null>(null)
  const lastDetailId = useRef<string | null>(null)
  const detailOrigin = useRef<HTMLElement | null>(null)
  const routesCanWarm = state.ready && !state.pluginsLoading
  useEffect(() => routesCanWarm ? warmWorkbenchOnIdle() : undefined, [routesCanWarm])
  const tabs = state.view === 'plugins'
  const searchLibrary = useCallback(() => {
    if (searchRef.current) {
      searchRef.current.focus()
      searchRef.current.select()
      return
    }
    focusOnReturn.current = true
    actions.setFilter('all')
    actions.setView('plugins')
  }, [actions])

  useLayoutEffect(() => {
    if (tabs && focusOnReturn.current) {
      focusOnReturn.current = false
      searchRef.current?.focus()
      searchRef.current?.select()
    }
  }, [tabs])
  const selectedPlugin = tabs && state.selectedId ? state.plugins.find((plugin) => plugin.id === state.selectedId) : undefined
  const selected = Boolean(selectedPlugin)
  const initialTheme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
  const mode = state.settings ? settings.appearanceMode : initialTheme

  useLayoutEffect(() => {
    const root = document.documentElement
    const media = window.matchMedia('(prefers-color-scheme: light)')
    const apply = () => { root.dataset.theme = mode === 'system' ? (media.matches ? 'light' : 'dark') : mode }
    apply()
    media.addEventListener('change', apply)
    root.dataset.contrast = settings.enhanceContrast ? 'high' : 'normal'
    root.dataset.motion = settings.motionLevel
    return () => media.removeEventListener('change', apply)
  }, [mode, settings.enhanceContrast, settings.motionLevel])

  useLayoutEffect(() => {
    const style = document.documentElement.style
    style.setProperty('--console-ui-font', settings.uiFontFamily ? fontStack(settings.uiFontFamily, 'var(--font-ui-default)') : '')
    style.setProperty('--console-mono-font', settings.monoFontFamily ? fontStack(settings.monoFontFamily, 'var(--font-mono-default)') : '')
  }, [settings.uiFontFamily, settings.monoFontFamily])

  useLayoutEffect(() => {
    const drawer = detailRef.current
    if (drawer && lastDetailId.current !== state.selectedId) {
      const focus = document.activeElement
      const opener = focus instanceof HTMLElement && focus !== document.body && !drawer.contains(focus) ? focus : null
      if (opener) detailOrigin.current = opener
      drawer.focus({ preventScroll: true })
    } else if (!drawer && lastDetail.current) {
      const focus = document.activeElement
      if (tabs && (focus === document.body || lastDetail.current.contains(focus))) {
        const origin = detailOrigin.current
        const destination = origin?.isConnected && origin !== document.body ? origin : searchRef.current
        destination?.focus({ preventScroll: true })
      }
      detailOrigin.current = null
    }
    lastDetail.current = drawer
    lastDetailId.current = drawer ? state.selectedId : null
  }, [selected, state.selectedId, tabs])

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
        searchLibrary()
      } else if (shortcut === 'profile') {
        profileRef.current?.focus()
      } else if (shortcut === 'logs') {
        actions.setView('logs')
      } else if (state.activeProfile && !state.op && !state.pluginsLoading) {
        void actions.loadPlugins()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [actions, searchLibrary, state.confirm, state.settingsOpen, state.view, state.selectedId, state.search,
    state.activeProfile, state.op, state.pluginsLoading])

  const envBroken = Boolean(state.fatal || (state.ready && missingEnvParts(state.runtime).length))
  const warnings = state.warningsDismissed ? [] : state.runtime?.warnings.filter((warning) =>
    !warning.includes('自带的运行时') && !warning.startsWith('未找到 DSH 桌面端')
  ) ?? []
  const inspector = selected ? (
    <div className="inspector inspector--selected workbench-sheet" role="region"
      aria-label="插件详情面板" id="plugin-inspector" ref={detailRef} tabIndex={-1}>
      <ViewErrorBoundary key={state.selectedId} fallback={
        <div className="workbench-sheet__loading" role="alert">
          <p>没能打开插件详情。</p>
          <button type="button" className="btn btn--sm" onClick={() => actions.select(null)}>关闭详情</button>
        </div>
      }>
        <Suspense fallback={<div className="workbench-sheet__loading">
          <div className="workbench-sheet__pending-head">
            <h2 className="detail__name">{selectedPlugin?.name}</h2>
            <button type="button" className="icon-btn" aria-label="关闭详情" onClick={() => actions.select(null)}><X size={16} /></button>
          </div>
          <p role="status" className="muted">正在读取详情…</p>
        </div>}>
          <PluginDetail />
        </Suspense>
      </ViewErrorBoundary>
    </div>
  ) : null
  return (
    <div className="app" data-nav={settings.sidebarExpanded === false ? "compact" : "full"}>
      <SidebarShell profileRef={profileRef} />
      <TitleBar searchLibrary={searchLibrary} />
      <div className="app__body">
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
          <div key={state.view} className={`app__view app__view--${state.view}`}>
            <ViewErrorBoundary fallback={<section className="workbench-view-error" role="alert">
              <p>没能打开这个页面，工作区导航仍可使用。</p>
              <button type="button" className="btn" onClick={() => {
                if (tabs) window.location.reload()
                else actions.openPluginLibrary(false)
              }}>{tabs ? '重新加载界面' : '返回插件库'}</button>
            </section>}>
              <Suspense fallback={state.view === 'logs' ? <LogRoutePending /> : (
                <section aria-busy="true">
                  <PageHeading title={state.view === 'market' ? '插件市场' : state.view === 'install' ? '安装插件' : state.view === 'fonts' ? '字体' : '配置对比'} />
                </section>
              )}>
              {state.view === 'compare' ? <ProfileCompare /> : tabs ? <PluginList searchRef={searchRef} /> : state.view === 'logs' ? <LogDrawer /> : state.view === 'market' ? <MarketPage /> : state.view === 'install' ? (
                <>
                  <PageHeading title="安装插件" />
                  <InstallPanel />
                </>
              ) : <FontPanel profile={state.activeProfile} />}
              </Suspense>
            </ViewErrorBoundary>
          </div>
        </main>
        {inspector}
      </div>
      <StatusBar />
      <SettingsDialog />
      {state.confirm ? <Suspense fallback={null}><ConfirmDialog /></Suspense> : null}
      <Toasts />
    </div>
  )
}

/** Keep the log layout legible while its separate renderer chunk is loading. */
function LogRoutePending() {
  return <section className="activity-page" aria-label="运行日志">
    <header className="page-heading"><div><h1>运行日志</h1><p>正在打开日志视图…</p></div></header>
    <div className="activity-tools activity-filters" aria-hidden="true">
      <span className="activity-search" />
    </div>
    <div className="activity-table" role="region" aria-label="实时日志列表" aria-busy="true">
      <div className="activity-head activity-grid"><span>时间</span><span>来源</span><span>级别</span><span>事件</span></div>
      <p className="activity-empty" role="status">正在打开日志视图…</p>
    </div>
    <div className="activity-foot" aria-hidden="true" />
  </section>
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
