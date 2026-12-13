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
    warm() { if (!request) void preload().catch(() => {}) }
  }
}

const inspector = preloadable<object>(() => import('../components/PluginDetail').then(({ PluginDetail }) => ({ default: PluginDetail })))
const routes = {
  install: preloadable<object>(() => import('../components/InstallPanel').then(({ InstallPanel }) => ({ default: InstallPanel }))),
  market: preloadable<object>(() => import('../components/MarketPage')),
  compare: preloadable<object>(() => import('../components/ProfileCompare')),
  fonts: preloadable<{ profile: string | null }>(() => import('../components/FontPanel'))
}

export const InstallPanel = routes.install.Page
export const MarketPage = routes.market.Page
export const ProfileCompare = routes.compare.Page
export const FontPanel = routes.fonts.Page
export const PluginDetail = inspector.Page

// Load a page on the first hint of intent, without importing every route at startup.
export const warmInspector = inspector.warm
export function warmWorkbenchRoute(view: ViewKey | 'updates') {
  if (view !== 'plugins' && view !== 'updates' && view !== 'logs') routes[view].warm()
}
