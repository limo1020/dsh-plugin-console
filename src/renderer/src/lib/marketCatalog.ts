import type { MarketEntry, MarketList } from '../../../shared/types'
import { api } from '../api'
import seed from '../assets/market-seed.json'
import featured from '../assets/market-featured.json'

const seedList = seed as MarketList
export const bundledPreview = {
  ...seedList,
  plugins: seedList.plugins.some((entry) => entry.name === featured.name && entry.owner === featured.owner)
    ? seedList.plugins : [...seedList.plugins, featured as MarketEntry]
}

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
