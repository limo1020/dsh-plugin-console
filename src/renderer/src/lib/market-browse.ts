import type { MarketEntry } from '../../../shared/types'

export type MarketSort = 'stars' | 'downloads' | 'added'

const sorted = new WeakMap<MarketEntry[], Partial<Record<MarketSort, MarketEntry[]>>>()
const searchKeys = new WeakMap<MarketEntry, string>()

/** Rank each catalog once; filtering cannot change the relative order of matches. */
export function rankMarket(plugins: MarketEntry[], key: MarketSort, addedAlreadySorted: boolean): MarketEntry[] {
  if (key === 'added' && addedAlreadySorted) return plugins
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

export function featuredMarketEntry(plugins: readonly MarketEntry[]): MarketEntry | undefined {
  return plugins.find((entry) => !entry.deprecated && entry.name.toLowerCase() === 'dsh-spotlight' && entry.owner.toLowerCase() === '0xsline')
}
