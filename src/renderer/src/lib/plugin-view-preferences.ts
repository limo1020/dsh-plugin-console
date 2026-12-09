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
const FAVORITE_KEY_LIMIT = 1024
const PROFILE_RAW_LIMIT = 4096
// A JSON-escaped UTF-16 code unit can occupy six characters.
const FAVORITES_RAW_LIMIT = 2 + FAVORITES_LIMIT * (FAVORITE_KEY_LIMIT * 6 + 3)
type LocalStore = Pick<Storage, 'getItem' | 'setItem'>

export function localPreferencesStorage(): LocalStore | null {
  try { return window.localStorage } catch { return null }
}

const filterKeyFor = (profile: string): string => `dsh-console:plugin-view:v1:${profile}`

export function readPluginView(storage: LocalStore | null, profile: string | null): PluginViewPreferences {
  if (!profile) return DEFAULT_PLUGIN_VIEW
  try {
    const raw = storage?.getItem(filterKeyFor(profile))
    if (!raw || raw.length > PROFILE_RAW_LIMIT) return DEFAULT_PLUGIN_VIEW
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return DEFAULT_PLUGIN_VIEW
    const filter = 'filter' in value ? value.filter : undefined
    const search = 'search' in value ? value.search : undefined
    return {
      filter: FILTER_KEYS.find((key) => key === filter) ?? 'all',
      search: typeof search === 'string' ? search.slice(0, MAX_SEARCH) : '',
      showBuiltinLayer: 'showBuiltinLayer' in value && value.showBuiltinLayer === true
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
    const raw = storage?.getItem(FAVORITES_KEY)
    if (!raw || raw.length > FAVORITES_RAW_LIMIT) return new Set()
    const value: unknown = JSON.parse(raw)
    if (Array.isArray(value)) {
      return new Set(value.slice(0, FAVORITES_LIMIT).filter((item) =>
        typeof item === 'string' && item.length > 0 && item.length <= FAVORITE_KEY_LIMIT))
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
