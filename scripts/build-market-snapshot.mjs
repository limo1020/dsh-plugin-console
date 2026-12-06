import { readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

const [, , input, version] = process.argv
if (!input || !version) throw new Error('Usage: node scripts/build-market-snapshot.mjs <plugins.json> <catalog-package-version>')

const source = JSON.parse(readFileSync(input, 'utf8'))
const fields = [
  'name', 'owner', 'url', 'category', 'description', 'npm', 'stars', 'downloads', 'version',
  'icon', 'install', 'added', 'deprecated', 'replacement', 'capabilities', 'capabilityCheckedAt'
]
const plugins = source.plugins.filter(({ name }) => typeof name === 'string' && name.trim())
  .map((entry) => Object.fromEntries(fields.filter((key) => Object.hasOwn(entry, key)).map((key) => [key, entry[key]])))
if (!plugins.length) throw new Error('Catalog has no valid entries')

const counts = new Map()
const strings = (value) => [...new Set((Array.isArray(value) ? value : [value]).filter((item) => typeof item === 'string')
  .map((item) => item.trim()).filter(Boolean))]
const number = (value) => value === null || value === undefined || value === '' || !Number.isFinite(Number(value))
  ? null
  : Number(value)
const entries = plugins.map((entry) => {
  const categories = strings(entry.category)
  for (const id of categories) counts.set(id, (counts.get(id) ?? 0) + 1)
  return {
    name: entry.name.trim(), owner: entry.owner ?? '', url: entry.url ?? '',
    categories, description: entry.description ?? {},
    npm: entry.npm ?? null, icon: entry.icon ?? null, version: entry.version ?? null,
    stars: number(entry.stars), downloads: number(entry.downloads),
    install: entry.install ?? '', added: entry.added ?? '', deprecated: entry.deprecated === true,
    replacement: entry.replacement ?? null, capabilities: strings(entry.capabilities),
    capabilityCheckedAt: entry.capabilityCheckedAt ?? null, installed: false
  }
})
const categories = [...counts].map(([id, count]) => ({ id, count, labels: source.categories?.[id] ?? {} }))
  .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
const fetchedAt = source.fetchedAt ?? (Date.parse(source.updated) || Date.now())
const seed = {
  ok: true, updated: source.updated ?? null, fetchedAt, categories,
  total: entries.length, source: 'bundled', cached: true, needsRefresh: true, warnings: [], error: null,
  plugins: entries.sort((a, b) => b.added.localeCompare(a.added))
    .sort((a, b) => (b.stars ?? -1) - (a.stars ?? -1)).slice(0, 48)
}
const archive = {
  updated: seed.updated, fetchedAt, packageVersion: version, license: 'CC0-1.0',
  repository: 'https://github.com/awesome-dsh-plugin/awesome-dsh-plugin',
  categories: source.categories, plugins
}
writeFileSync('resources/plugin-catalog.json.gz', gzipSync(JSON.stringify(archive), { level: 9 }))
writeFileSync('src/renderer/src/assets/market-seed.json', JSON.stringify(seed) + '\n')
console.log(`${plugins.length} entries, ${categories.length} categories, ${seed.plugins.length} preview entries`)
