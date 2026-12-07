import type { MarketEntry, SourceKind } from '../../../shared/types'

export const FILTER_KEYS = ['all', 'updatable', 'disabled', 'thirdparty', 'builtin', 'local'] as const
export type FilterKey = typeof FILTER_KEYS[number]

export interface PluginViewPreferences {
  filter: FilterKey
  search: string
  showBuiltinLayer: boolean
}

export const DEFAULT_PLUGIN_VIEW: PluginViewPreferences = { filter: 'all', search: '', showBuiltinLayer: false }
const MAX_SEARCH = 256
const FAVORITES_KEY = 'dsh-console:market-favorites:v1'
const FAVORITES_LIMIT = 2000
type LocalStore = Pick<Storage, 'getItem' | 'setItem'>

export function localPreferencesStorage(): LocalStore | null {
  try { return window.localStorage } catch { return null }
}

const filterKeyFor = (profile: string): string => `dsh-console:plugin-view:v1:${profile}`

export function readPluginView(storage: LocalStore | null, profile: string | null): PluginViewPreferences {
  if (!profile) return DEFAULT_PLUGIN_VIEW
  try {
    const value = JSON.parse(storage?.getItem(filterKeyFor(profile)) ?? 'null')
    if (!value || typeof value !== 'object') return DEFAULT_PLUGIN_VIEW
    return {
      filter: FILTER_KEYS.find((key) => key === value.filter) ?? 'all',
      search: typeof value.search === 'string' ? value.search.slice(0, MAX_SEARCH) : '',
      showBuiltinLayer: value.showBuiltinLayer === true
    }
  } catch {
    return DEFAULT_PLUGIN_VIEW
  }
}

export function savePluginView(storage: LocalStore | null, profile: string, prefs: PluginViewPreferences): void {
  try {
    storage?.setItem(filterKeyFor(profile), JSON.stringify({
      filter: prefs.filter,
      search: prefs.search.slice(0, MAX_SEARCH),
      showBuiltinLayer: prefs.showBuiltinLayer
    }))
  } catch { /* optional renderer preference; do not block the view */ }
}

export function isLocalPluginSource(kind: SourceKind): boolean {
  return kind === 'link' || kind === 'file' || kind === 'workspace'
}

export function favoriteKey(entry: Pick<MarketEntry, 'name' | 'owner' | 'npm'>): string {
  return entry.npm ? `npm:${entry.npm.toLowerCase()}` : `catalog:${JSON.stringify([entry.owner, entry.name])}`
}

export function readFavorites(storage: LocalStore | null): Set<string> {
  try {
    const value = JSON.parse(storage?.getItem(FAVORITES_KEY) ?? 'null')
    if (Array.isArray(value)) {
      return new Set(value.slice(0, FAVORITES_LIMIT).filter((item) =>
        typeof item === 'string' && item.length > 0 && item.length <= 1024))
    }
  } catch { /* optional renderer preference */ }
  return new Set()
}

export function saveFavorites(storage: LocalStore | null, favorites: ReadonlySet<string>): boolean {
  try {
    if (!storage || favorites.size > FAVORITES_LIMIT) return false
    storage.setItem(FAVORITES_KEY, JSON.stringify([...favorites]))
    return true
  } catch {
    return false
  }
}
