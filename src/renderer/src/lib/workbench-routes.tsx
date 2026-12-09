import { createElement, lazy, useState, type ComponentType } from 'react'
import type { ViewKey } from './store'

function preloadable<Props extends object>(loader: () => Promise<{ default: ComponentType<Props> }>) {
  let loaded: ComponentType<Props> | undefined
  let request: ReturnType<typeof loader> | undefined
  const preload = () => request ??= loader().then(
    (module) => { loaded = module.default; return module },
    (error: unknown) => { request = undefined; throw error }
  )
  const Pending = lazy(preload)
  return {
    Page: (props: Props) => {
      // Keep the chosen component identity for the lifetime of a mounted page.
      const [Component] = useState(() => loaded ?? Pending)
      return createElement(Component, props)
    },
    preload
  }
}

const inspector = preloadable<object>(() => import('../components/PluginDetail').then(({ PluginDetail }) => ({ default: PluginDetail })))
const routes = {
  install: preloadable<object>(() => import('../components/InstallPanel').then(({ InstallPanel }) => ({ default: InstallPanel }))),
  market: preloadable<object>(() => import('../components/MarketPage')),
  logs: preloadable<object>(() => import('../components/LogDrawer').then(({ LogDrawer }) => ({ default: LogDrawer }))),
  compare: preloadable<object>(() => import('../components/ProfileCompare')),
  fonts: preloadable<{ profile: string | null }>(() => import('../components/FontPanel'))
}

export const InstallPanel = routes.install.Page
export const MarketPage = routes.market.Page
export const LogDrawer = routes.logs.Page
export const ProfileCompare = routes.compare.Page
export const FontPanel = routes.fonts.Page
export const PluginDetail = inspector.Page

export function warmWorkbenchRoute(view: ViewKey | 'updates') {
  if (view !== 'plugins' && view !== 'updates') void routes[view].preload().catch(() => {})
}

/** Preload code only, not pages or IPC. Leave the first inventory paint undisturbed. */
export function warmWorkbenchOnIdle() {
  const pending = [inspector, routes.install, routes.logs, routes.market, routes.compare, routes.fonts]
  let cancelled = false
  let timer: number | undefined
  let idle: number | undefined
  const resume = () => {
    if (document.visibilityState !== 'visible') return
    document.removeEventListener('visibilitychange', resume)
    next()
  }
  const next = () => {
    if (cancelled || !pending.length) return
    if (document.visibilityState !== 'visible') {
      document.addEventListener('visibilitychange', resume)
      return
    }
    const run = () => {
      if (cancelled) return
      void pending.shift()?.preload().catch(() => {}).finally(next)
    }
    if (typeof window.requestIdleCallback === 'function') idle = window.requestIdleCallback(run)
    else timer = window.setTimeout(run, 120)
  }
  timer = window.setTimeout(next, 700)
  return () => {
    cancelled = true
    document.removeEventListener('visibilitychange', resume)
    if (timer !== undefined) window.clearTimeout(timer)
    if (idle !== undefined) window.cancelIdleCallback(idle)
  }
}
