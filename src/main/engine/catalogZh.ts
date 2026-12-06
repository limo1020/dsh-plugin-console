import type { MarketEntry } from '../../shared/types'
import { localCatalog } from './market'

let memo: { entries: MarketEntry[]; descriptions: Map<string, string> } | undefined

function normalize(name: string): string {
  return name.trim().toLowerCase().replace(/^\/+|\/+$/g, '')
}

function aliases(name: string): string[] {
  const exact = normalize(name)
  const subpath = exact.split('#').at(-1) ?? exact
  return [exact, subpath, subpath.split('/').at(-1) ?? subpath]
}

export async function annotateDescriptions<T extends { name: string; descZh: string | null; brokenLink?: string }>(
  rows: T[]
): Promise<T[]> {
  if (!rows.some(({ descZh, brokenLink }) => descZh === null && !brokenLink)) return rows
  const catalog = await localCatalog()
  if (!catalog) return rows
  const entries = catalog.plugins
  if (memo?.entries !== entries) {
    const descriptions = new Map<string, string>()
    for (const { description, name, npm } of entries) {
      const text = description['zh-CN'] ?? description.zh
      if (!text) continue
      for (const key of [...aliases(name), ...(npm ? aliases(npm) : [])]) {
        if (key && !descriptions.has(key)) descriptions.set(key, text)
      }
    }
    memo = { entries, descriptions }
  }
  const { descriptions } = memo
  for (const row of rows) {
    if (row.descZh !== null || row.brokenLink) continue
    for (const key of aliases(row.name)) {
      const text = descriptions.get(key)
      if (text) {
        row.descZh = text
        break
      }
    }
  }
  return rows
}
