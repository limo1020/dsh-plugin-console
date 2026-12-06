import type { MarketEntry, MarketList } from '../../../shared/types'
import { api } from '../api'
import seed from '../assets/market-seed.json'

export const bundledPreview = seed as MarketList

let catalog: MarketList | null = null
let reading: Promise<MarketList> | undefined
let refreshing: Promise<MarketList> | undefined
let lastAttempt = 0

export function cachedMarket(): MarketList | null {
  return catalog
}

export function preloadMarket(): Promise<MarketList> {
  if (catalog) return Promise.resolve(catalog)
  return reading ??= api().marketList({ catalogOnly: true }).then((value) => {
    if (value.ok) catalog ??= value
    return catalog ?? value
  }).finally(() => { reading = undefined })
}

export function marketNeedsRefresh(value: MarketList): boolean {
  return !!refreshing || ((value.needsRefresh || Date.now() - value.fetchedAt > 6 * 60 * 60 * 1000) &&
    Date.now() - lastAttempt > 5 * 60 * 1000)
}

export function refreshMarket(): Promise<MarketList> {
  if (refreshing) return refreshing
  lastAttempt = Date.now()
  return refreshing = api().marketList({ catalogOnly: true, force: true }).then((value) => {
    if (value.ok && !value.error) catalog = value
    return value
  }).finally(() => { refreshing = undefined })
}

export type MarketSort = 'stars' | 'downloads' | 'added'

const sorted = new WeakMap<MarketEntry[], Partial<Record<MarketSort, MarketEntry[]>>>()
const searchKeys = new WeakMap<MarketEntry, string>()

export function sortMarket(plugins: MarketEntry[], key: MarketSort): MarketEntry[] {
  if (key === 'added' && plugins !== bundledPreview.plugins) return plugins
  let orders = sorted.get(plugins)
  if (!orders) sorted.set(plugins, orders = {})
  return orders[key] ??= key === 'added'
    ? plugins.toSorted((a, b) => b.added.localeCompare(a.added))
    : plugins.toSorted((a, b) => (b[key] ?? -1) - (a[key] ?? -1))
}

export function marketMatches(entry: MarketEntry, query: string): boolean {
  if (!query) return true
  let keys = searchKeys.get(entry)
  if (keys === undefined) {
    keys = [entry.name, entry.npm ?? '', entry.owner, ...Object.values(entry.description)].join('\0').toLowerCase()
    searchKeys.set(entry, keys)
  }
  return keys.includes(query)
}
