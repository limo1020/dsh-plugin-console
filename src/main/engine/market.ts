import { app } from 'electron'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import type { MarketCategory, MarketEntry, MarketList, MarketListOptions } from '../../shared/types'
import { activity } from '../activity'
import { listPlugins } from './inventory'
import { fetchWithRoute, httpJson } from './net'
import { get as getSettings, getSettingsPath } from './settings'

const CATALOG_PACKAGE = 'dsh-plugin-catalog'
const CATALOG_ORIGIN = 'https://awesome-dsh-plugin.com/plugins.json'
const NPM_MIRROR = 'https://registry.npmmirror.com'
const CACHE_TTL = 6 * 60 * 60 * 1000
const NETWORK_TIMEOUT = 20_000
const unzip = promisify(gunzip)

type CatalogSource = NonNullable<MarketList['source']>
type Catalog = Pick<MarketList, 'fetchedAt' | 'updated' | 'categories' | 'plugins'> & { source: CatalogSource }

let local: Promise<Catalog | null> | undefined
let refresh: Promise<{ catalog: Catalog | null; warnings: string[]; error: string | null }> | undefined

function cachePath(): string {
  return join(dirname(getSettingsPath()), 'catalog.json')
}

function bundledPath(): string {
  const resources = app.isPackaged ? process.resourcesPath : app.getAppPath()
  return join(resources, 'resources', 'plugin-catalog.json.gz')
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function numberOrNull(value: unknown): number | null {
  if (typeof value !== 'number' && !text(value)) return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function texts(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() ? [value.trim()] : []
  return Array.isArray(value) ? [...new Set(value.map(text).filter(Boolean))] : []
}

function translations(value: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(record(value)).map(([key, val]) => [key, text(val)]).filter(([, val]) => val))
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function parseCatalog(input: unknown, source: CatalogSource, fetchedAt = Date.now()): Catalog {
  const data = record(input)
  if (!Array.isArray(data.plugins)) throw new Error('目录缺少 plugins')
  const plugins: MarketEntry[] = []
  const counts = new Map<string, number>()
  for (const value of data.plugins) {
    const raw = record(value)
    const name = text(raw.name)
    if (!name) continue
    const categories = texts(raw.categories ?? raw.category)
    for (const id of categories) counts.set(id, (counts.get(id) ?? 0) + 1)
    plugins.push({
      name,
      url: text(raw.url),
      owner: text(raw.owner),
      categories,
      description: translations(raw.description),
      npm: text(raw.npm) || null,
      icon: text(raw.icon) || null,
      version: text(raw.version) || null,
      stars: numberOrNull(raw.stars),
      downloads: numberOrNull(raw.downloads),
      install: text(raw.install),
      added: text(raw.added),
      deprecated: raw.deprecated === true,
      replacement: text(raw.replacement) || null,
      capabilities: texts(raw.capabilities),
      capabilityCheckedAt: text(raw.capabilityCheckedAt) || null,
      installed: false
    })
  }
  if (!plugins.length) throw new Error('目录没有有效插件')
  plugins.sort((a, b) => b.added.localeCompare(a.added))
  const declared = record(data.categories)
  const categories: MarketCategory[] = [...counts].map(([id, count]) => ({
    id,
    count,
    labels: translations(declared[id])
  }))
  categories.sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
  return { updated: text(data.updated) || null, fetchedAt, source, categories, plugins }
}

async function readLocal(): Promise<Catalog | null> {
  try {
    const data = record(JSON.parse(await readFile(cachePath(), 'utf8')))
    const source = data.source === 'origin' ? 'origin' : 'npm-package'
    return parseCatalog(data, source, numberOrNull(data.fetchedAt) ?? 0)
  } catch {
    try {
      const data = record(JSON.parse((await unzip(await readFile(bundledPath()))).toString('utf8')))
      return parseCatalog(data, 'bundled', numberOrNull(data.fetchedAt) ?? 0)
    } catch (error) {
      activity('app', 'warn', '内置插件目录读取失败', { detail: errorText(error) })
      return null
    }
  }
}

export function localCatalog(): Promise<Catalog | null> {
  return local ??= readLocal()
}

async function writeCache(catalog: Catalog): Promise<void> {
  const path = cachePath()
  try {
    await mkdir(dirname(path), { recursive: true })
    const categories = Object.fromEntries(catalog.categories.map(({ id, labels }) => [id, labels]))
    const body = JSON.stringify({ ...catalog, categories })
    await writeFile(`${path}.tmp`, body, 'utf8')
    await rename(`${path}.tmp`, path)
  } catch (error) {
    activity('app', 'warn', '插件目录缓存写入失败', { detail: errorText(error) })
  }
}

/** npm archives use 512-byte POSIX tar records. Read only the catalog entry. */
async function jsonFromTarball(compressed: Buffer): Promise<unknown> {
  const tar = await unzip(compressed, { maxOutputLength: 96 * 1024 * 1024 })
  for (let offset = 0; offset + 512 <= tar.length;) {
    const name = tar.toString('utf8', offset, offset + 100).split('\0', 1)[0]
    if (!name) break
    const size = Number.parseInt(tar.toString('ascii', offset + 124, offset + 136), 8)
    const start = offset + 512
    if (!Number.isSafeInteger(size) || size < 0 || size > tar.length - start) break
    const type = tar[offset + 156]
    if ((type === 0 || type === 48) && name === 'package/plugins.json') {
      return JSON.parse(tar.toString('utf8', start, start + size))
    }
    offset = start + Math.ceil(size / 512) * 512
  }
  throw new Error('目录包缺少 package/plugins.json')
}

async function fetchNpm(base: string): Promise<unknown> {
  const meta = await httpJson(`${base}/${CATALOG_PACKAGE}/latest`, { timeoutMs: NETWORK_TIMEOUT })
  if (!meta.ok) throw new Error(meta.error ?? '读取目录包信息失败')
  const url = text(record(record(meta.data).dist).tarball)
  if (!url) throw new Error('目录包缺少下载地址')
  const compressed = await fetchWithRoute(url, {}, async (response) => {
    if (!response.ok) throw new Error(`下载目录包失败（HTTP ${response.status}）`)
    return Buffer.from(await response.arrayBuffer())
  }, NETWORK_TIMEOUT)
  return jsonFromTarball(compressed)
}

async function fetchOrigin(): Promise<unknown> {
  const response = await httpJson(CATALOG_ORIGIN, { timeoutMs: NETWORK_TIMEOUT })
  if (!response.ok) throw new Error(response.error ?? '读取官网目录失败')
  return response.data
}

async function refreshCatalog(): Promise<{ catalog: Catalog | null; warnings: string[]; error: string | null }> {
  const registry = getSettings().registry.trim().replace(/\/+$/, '')
  const endpoints = [...new Set([registry, NPM_MIRROR].filter(Boolean))]
    .map((base) => ({ url: base, source: 'npm-package' as const, fetch: () => fetchNpm(base) }))
  const attempts: { url: string; source: CatalogSource; fetch: () => Promise<unknown> }[] = [
    ...endpoints,
    { url: CATALOG_ORIGIN, source: 'origin', fetch: fetchOrigin }
  ]
  const warnings: string[] = []
  for (const attempt of attempts) {
    try {
      const catalog = parseCatalog(await attempt.fetch(), attempt.source)
      local = Promise.resolve(catalog)
      await writeCache(catalog)
      activity('app', 'info', `插件市场目录已刷新 · ${catalog.plugins.length} 条`, { detail: attempt.url })
      return { catalog, warnings, error: null }
    } catch (error) {
      warnings.push(`${attempt.url} · ${errorText(error)}`)
    }
  }
  activity('app', 'warn', '插件市场目录刷新失败', { detail: warnings.join('\n') })
  return { catalog: null, warnings, error: '联网刷新失败' }
}

async function withInstalled(plugins: MarketEntry[], profile: string): Promise<MarketEntry[]> {
  if (!profile) return plugins
  try {
    const installed = new Set((await listPlugins(profile)).filter((plugin) => plugin.installed)
      .map((plugin) => plugin.name.toLowerCase()))
    return plugins.map((entry) => installed.has((entry.npm ?? entry.name).toLowerCase())
      ? { ...entry, installed: true }
      : entry)
  } catch {
    return plugins
  }
}

export async function marketList(options?: MarketListOptions): Promise<MarketList> {
  const old = await localCatalog()
  const result = options?.force || (!old && !options?.catalogOnly)
    ? await (refresh ??= refreshCatalog().finally(() => { refresh = undefined }))
    : { catalog: null, warnings: [], error: null }
  const catalog = result.catalog ?? old
  const plugins = catalog?.plugins ?? []
  return {
    ok: catalog !== null,
    updated: catalog?.updated ?? null,
    total: plugins.length,
    categories: catalog?.categories ?? [],
    plugins: options?.catalogOnly ? plugins : await withInstalled(plugins, options?.profile ?? getSettings().defaultProfile ?? ''),
    source: catalog?.source ?? null,
    cached: !!catalog && !result.catalog,
    fetchedAt: catalog?.fetchedAt ?? 0,
    needsRefresh: !catalog || catalog.source === 'bundled' || Date.now() - catalog.fetchedAt > CACHE_TTL,
    warnings: result.warnings,
    error: result.error
  }
}
