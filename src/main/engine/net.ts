/**
 * net.ts —— 网络层：npm registry + GitHub API。
 *
 * 用独立的 Electron session 发送代理及直连请求，避免并发切换全局代理。
 */

import { net, session } from 'electron'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { URL } from 'node:url'

import { DEFAULT_SETTINGS } from '../../shared/ipc'
import type { AppSettings, RegistryPackument, SearchHit } from '../../shared/types'
import { get as getSettings } from './settings'
import { safeLogText } from '../activity'
import { RouteFailure, withNetworkRoute } from './nethealth'

/* ------------------------------------------------------------------ *
 * 常量 / 缓存
 * ------------------------------------------------------------------ */

const DEFAULT_UA = 'DSH-Plugin-Console/0.1'
const DEFAULT_TIMEOUT = 12000
const CACHE_TTL = 5 * 60 * 1000
const DEFAULT_REGISTRY = 'https://registry.npmjs.org'
const GITHUB_API = 'https://api.github.com'

export interface HttpOptions {
  timeoutMs?: number
  headers?: Record<string, string>
}

interface CacheEntry<T> {
  at: number
  value: T
}

const cache = new Map<string, CacheEntry<unknown>>()
const packumentRequests = new Map<string, Promise<RegistryPackument>>()

function readCache<T>(key: string): T | null {
  const hit = cache.get(key)
  if (!hit) return null
  if (Date.now() - hit.at > CACHE_TTL) {
    cache.delete(key)
    return null
  }
  return hit.value as T
}

function writeCache<T>(key: string, value: T): void {
  cache.set(key, { at: Date.now(), value })
}

/** 清空全部内存缓存（设置里换 registry / 换代理后调） */
export function clearCache(): void {
  cache.clear()
  packumentRequests.clear()
  bundleFlags.clear()
}

/* ------------------------------------------------------------------ *
 * 设置 + 代理
 * ------------------------------------------------------------------ */

/** 设置模块还没就绪时给个安全兜底，别让网络层跟着炸 */
function settings(): AppSettings {
  try {
    const s = getSettings() as Partial<AppSettings> | undefined
    if (s && typeof s === 'object') return { ...DEFAULT_SETTINGS, ...s }
  } catch {
    /* 设置还没初始化，用默认值 */
  }
  return { ...DEFAULT_SETTINGS }
}

function registryBase(): string {
  const r = settings().registry
  const clean = typeof r === 'string' && r.trim() ? r.trim() : DEFAULT_REGISTRY
  return clean.replace(/\/+$/, '')
}

const routeSessions = new Map<string | null, Promise<Electron.Session>>()

function sessionFor(proxy: string | null): Promise<Electron.Session> {
  const cached = routeSessions.get(proxy)
  if (cached) return cached
  const ready = (async () => {
    if (!proxy) {
      const direct = session.fromPartition('dsh-network-direct', { cache: false })
      await direct.setProxy({ mode: 'direct' })
      return direct
    }
    const address = new URL(proxy)
    const key = createHash('sha256').update(proxy).digest('hex').slice(0, 24)
    const routed = session.fromPartition(`dsh-network-${key}`, { cache: false })
    const scheme = /^socks(?:5h)?:$/.test(address.protocol) ? 'socks5:' : address.protocol
    const port = address.port || (scheme.startsWith('socks') ? '1080' : '')
    await routed.setProxy({ mode: 'fixed_servers', proxyRules: `${scheme}//${address.hostname}${port ? `:${port}` : ''}` })
    return routed
  })()
  routeSessions.set(proxy, ready)
  void ready.catch(() => routeSessions.delete(proxy))
  return ready
}

function fetchAuthenticated(
  url: string,
  client: Electron.Session,
  proxy: URL,
  init: RequestInit,
  signal: AbortSignal
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = net.request({ url, session: client, method: 'GET', redirect: init.redirect ?? 'follow' })
    new Headers(init.headers).forEach((value, key) => request.setHeader(key, value))
    const abort = () => {
      request.abort()
      reject(new Error('已超过请求时限'))
    }
    signal.addEventListener('abort', abort, { once: true })
    request.once('close', () => signal.removeEventListener('abort', abort))
    let authenticated = false
    request.on('login', (auth, reply) => {
      if (authenticated || !auth.isProxy || auth.host !== proxy.hostname.replace(/^\[|\]$/g, '')) {
        reply()
        return
      }
      authenticated = true
      reply(decodeURIComponent(proxy.username), decodeURIComponent(proxy.password))
    })
    request.once('error', reject)
    request.once('response', (incoming) => {
      const headers = new Headers()
      for (const [key, values] of Object.entries(incoming.headers)) {
        for (const value of Array.isArray(values) ? values : [values]) headers.append(key, value)
      }
      // Electron IncomingMessage implements Readable at runtime.
      const body = incoming as unknown as Readable
      const noBody = [204, 205, 304].includes(incoming.statusCode)
      if (noBody) body.resume()
      resolve(new Response(noBody ? null : Readable.toWeb(body) as ReadableStream<Uint8Array>, {
        status: incoming.statusCode,
        headers
      }))
    })
    request.end()
  })
}

export async function fetchWithRoute<T>(
  url: string,
  init: RequestInit,
  read: (response: Response) => Promise<T>,
  timeoutMs = DEFAULT_TIMEOUT
): Promise<T> {
  const target = new URL(url)
  const label = `GET ${target.host}${target.pathname}`
  const result = await withNetworkRoute(label, async (proxy) => {
    try {
      const client = await sessionFor(proxy)
      const signal = AbortSignal.timeout(timeoutMs)
      const address = proxy ? new URL(proxy) : null
      const res = address && (address.username || address.password)
        ? await fetchAuthenticated(url, client, address, init, signal)
        : await client.fetch(url, { ...init, signal })
      if (proxy && res.status === 407) throw new Error('HTTP 407 代理认证失败')
      const value = await read(res)
      if (!res.bodyUsed) void res.body?.cancel().catch(() => {})
      return { value, status: res.status }
    } catch (error) {
      throw new RouteFailure(shortMsg(error))
    }
  }, (response) => `HTTP ${response.status}`)
  return result.value
}

/* ------------------------------------------------------------------ *
 * 底层请求
 * ------------------------------------------------------------------ */

function shortMsg(e: unknown): string {
  let s: string
  if (e instanceof Error) s = e.name === 'TimeoutError' || e.name === 'AbortError' ? `超时（${e.message || e.name}）` : e.message
  else s = String(e)
  s = s.replace(/\s+/g, ' ').trim()
  return safeLogText(s)
}

function bodySnippet(text: string): string {
  const s = text.replace(/\s+/g, ' ').trim()
  if (!s) return ''
  return s.length > 120 ? `${s.slice(0, 120)}…` : s
}

function requestHeaders(opts?: HttpOptions): Record<string, string> {
  return {
    'User-Agent': DEFAULT_UA,
    Accept: 'application/json',
    ...(opts?.headers ?? {})
  }
}

interface JsonResult<T> {
  ok: boolean
  status: number
  data: T | null
  error: string | null
}

function parseJsonText<T>(text: string, status: number): JsonResult<T> {
  try {
    return { ok: true, status, data: JSON.parse(text) as T, error: null }
  } catch {
    return { ok: false, status, data: null, error: '返回内容不是合法 JSON' }
  }
}

/** Fetch JSON with the selected network route. */
export async function httpJson<T = any>(
  url: string,
  opts?: HttpOptions
): Promise<{ ok: boolean; status: number; data: T | null; error: string | null }> {
  if (!url || typeof url !== 'string') {
    return { ok: false, status: 0, data: null, error: 'URL 为空' }
  }
  const timeoutMs = typeof opts?.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT
  const headers = requestHeaders(opts)

  try {
    return await fetchWithRoute(url, { headers }, async (res) => {
      const text = await res.text()
      if (!res.ok) {
        const snip = bodySnippet(text)
        return { ok: false, status: res.status, data: null, error: `HTTP ${res.status}${snip ? `：${snip}` : ''}` }
      }
      return parseJsonText<T>(text, res.status)
    }, timeoutMs)
  } catch (e) {
    return { ok: false, status: 0, data: null, error: `请求失败：${shortMsg(e)}` }
  }
}

/* ------------------------------------------------------------------ *
 * 字段助手
 * ------------------------------------------------------------------ */

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

function repoToString(v: unknown): string | null {
  if (!v) return null
  if (typeof v === 'string') return v.trim() || null
  if (typeof v === 'object' && typeof (v as { url?: unknown }).url === 'string') {
    return (v as { url: string }).url.trim() || null
  }
  return null
}

function keywordsOf(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string')
  return []
}

/* ------------------------------------------------------------------ *
 * npm registry
 * ------------------------------------------------------------------ */

const NOT_FOUND_MSG = 'npm registry 上没有这个包'

/**
 * 「这个包是不是加载层」的答案。
 *
 * packument 的 versions[latest] 就是完整的 package.json，所以读 dsh.bundle.patch
 * 不需要第二个请求。null = 没查到（网络失败 / 没这个包），false 才是「确实没声明」。
 */
const bundleFlags = new Map<string, boolean | null>()

export function packumentBundleFlag(name: string): boolean | null {
  return bundleFlags.get(normName(name)) ?? null
}

export async function registryPackument(name: string): Promise<RegistryPackument> {
  const clean = normName(name)
  if (!clean) return { ...emptyPackument(clean), error: '包名为空' }
  const url = `${registryBase()}/${clean}`
  const cached = readCache<RegistryPackument>(url)
  if (cached) return { ...cached }

  let request = packumentRequests.get(url)
  if (!request) {
    const pending = fetchPackument(clean, url).then(({ info, bundle }) => {
      if (packumentRequests.get(url) === pending && (!info.error || info.notFound)) {
        bundleFlags.set(clean, bundle)
        writeCache(url, info)
      }
      return info
    }).finally(() => {
      if (packumentRequests.get(url) === pending) packumentRequests.delete(url)
    })
    packumentRequests.set(url, pending)
    request = pending
  }
  return { ...await request }
}

function emptyPackument(clean: string): RegistryPackument {
  return {
    name: clean,
    latest: null,
    distTags: {},
    description: null,
    homepage: null,
    repository: null,
    deprecated: null,
    notFound: false,
    error: null
  }
}

async function fetchPackument(clean: string, url: string): Promise<{ info: RegistryPackument; bundle: boolean | null }> {
  const res = await httpJson<Record<string, unknown>>(url, { timeoutMs: 15000 })

  if (res.status === 404) {
    return { info: { ...emptyPackument(clean), notFound: true, error: NOT_FOUND_MSG }, bundle: null }
  }

  if (!res.ok || !res.data) {
    return { info: { ...emptyPackument(clean), error: res.error ?? '请求 npm registry 失败' }, bundle: null }
  }

  const data = res.data
  const rawTags = data['dist-tags']
  const distTags: Record<string, string> = {}
  if (rawTags && typeof rawTags === 'object') {
    for (const [k, v] of Object.entries(rawTags as Record<string, unknown>)) {
      if (typeof v === 'string') distTags[k] = v
    }
  }
  const latest = distTags.latest ?? null

  const versions = data.versions
  let ver: Record<string, unknown> | null = null
  if (latest && versions && typeof versions === 'object') {
    const v = (versions as Record<string, unknown>)[latest]
    if (v && typeof v === 'object') ver = v as Record<string, unknown>
  }

  return {
    info: {
      name: str(data.name) ?? clean,
      latest,
      distTags,
      description: str(ver?.description),
      homepage: str(ver?.homepage),
      repository: repoToString(ver?.repository),
      deprecated: str(ver?.deprecated),
      notFound: false,
      error: null
    },
    bundle: declaresBundlePatch(ver ?? {})
  }
}

function normName(name: unknown): string {
  return typeof name === 'string' ? name.trim() : ''
}

export async function npmSearch(query: string, limit: number): Promise<SearchHit[]> {
  const q = typeof query === 'string' ? query.trim() : ''
  if (!q) return []

  let size = typeof limit === 'number' && Number.isFinite(limit) ? Math.floor(limit) : 25
  if (size < 1) size = 1
  if (size > 250) size = 250

  const url = `${registryBase()}/-/v1/search?text=${encodeURIComponent(q)}&size=${size}`
  const key = `search:${url}`

  const cached = readCache<SearchHit[]>(key)
  if (cached) return cached.slice() // 别把缓存数组本身交给调用方

  const res = await httpJson<Record<string, unknown>>(url, { timeoutMs: 15000 })
  if (!res.ok || !res.data) return []

  const objects = res.data.objects
  if (!Array.isArray(objects)) return []

  const hits: SearchHit[] = []
  for (const raw of objects) {
    if (!raw || typeof raw !== 'object') continue
    const entry = raw as { package?: unknown; score?: unknown }
    const pkg = entry.package
    if (!pkg || typeof pkg !== 'object') continue
    const p = pkg as Record<string, unknown>
    const name = str(p.name)
    if (!name) continue
    const links = (p.links && typeof p.links === 'object' ? p.links : {}) as Record<string, unknown>
    const publisher = p.publisher && typeof p.publisher === 'object' ? (p.publisher as Record<string, unknown>) : null
    const score = entry.score && typeof entry.score === 'object' ? (entry.score as Record<string, unknown>) : null
    const finalScore = score && typeof score.final === 'number' ? score.final : 0
    hits.push({
      name,
      version: str(p.version) ?? '',
      description: str(p.description),
      // 中文由 catalogZh 在 IPC 出口补；这里只搬 npm 给的英文，保持这层只管网络
      descZh: null,
      keywords: keywordsOf(p.keywords),
      publisher: publisher ? str(publisher.username) ?? str(publisher.name) : null,
      updatedAt: str(p.date),
      score: finalScore,
      links: {
        npm: str(links.npm),
        homepage: str(links.homepage),
        repository: str(links.repository)
      }
    })
  }

  writeCache(key, hits)
  return hits
}

/* ------------------------------------------------------------------ *
 * GitHub
 * ------------------------------------------------------------------ */

export interface GithubRepoInfo {
  ok: boolean
  fullName: string | null
  defaultBranch: string | null
  description: string | null
  homepage: string | null
  stars: number | null
  archived: boolean
  error: string | null
}

export async function githubRepo(owner: string, repo: string): Promise<GithubRepoInfo> {
  const o = typeof owner === 'string' ? owner.trim() : ''
  const r = typeof repo === 'string' ? repo.trim().replace(/\.git$/i, '') : ''

  const fail = (error: string): GithubRepoInfo => ({
    ok: false,
    fullName: o && r ? `${o}/${r}` : null,
    defaultBranch: null,
    description: null,
    homepage: null,
    stars: null,
    archived: false,
    error
  })

  if (!o || !r) return fail('仓库 owner/repo 为空')

  const url = `${GITHUB_API}/repos/${encodeURIComponent(o)}/${encodeURIComponent(r)}`
  const key = `github:${url}`

  const cached = readCache<GithubRepoInfo>(key)
  if (cached) return { ...cached }

  const res = await httpJson<Record<string, unknown>>(url, {
    timeoutMs: 15000,
    headers: { Accept: 'application/vnd.github+json' }
  })

  if (res.status === 403 || res.status === 429) return fail('GitHub API 限流，稍后再试或挂代理')
  if (res.status === 404) return fail('GitHub 上找不到这个仓库')
  if (!res.ok || !res.data) return fail(res.error ?? '请求 GitHub API 失败')

  const d = res.data
  const out: GithubRepoInfo = {
    ok: true,
    fullName: str(d.full_name) ?? `${o}/${r}`,
    defaultBranch: str(d.default_branch),
    description: str(d.description),
    homepage: str(d.homepage),
    stars: typeof d.stargazers_count === 'number' ? d.stargazers_count : null,
    archived: d.archived === true,
    error: null
  }
  writeCache(key, out)
  return out
}

/* ───────────────────────── raw.githubusercontent 兜底 ───────────────────────── */

/**
 * 直接读仓库里的 package.json。
 *
 * 为什么不只靠 api.github.com：未认证的 60 次/小时一撞就打光（实测就是 403），
 * 而 raw 域名基本不限流，还能顺带拿到包名 / 版本 / 有没有 dsh.bundle.patch ——
 * 这三样正是预检卡最需要展示的东西。api 只用来补 description 和默认分支。
 */
export interface RepoManifest {
  ok: boolean
  name: string | null
  version: string | null
  description: string | null
  isBundle: boolean
  ref: string | null
  error: string | null
}

const RAW_HOST = 'https://raw.githubusercontent.com'

/** 分支名里的 / 不能被编码（要保留成路径分隔符），其余段照常编码 */
function rawPath(value: string): string {
  return value
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/')
}

function declaresBundlePatch(pkg: Record<string, unknown>): boolean {
  const dsh = pkg.dsh
  if (!dsh || typeof dsh !== 'object') return false
  const bundle = (dsh as Record<string, unknown>).bundle
  if (!bundle || typeof bundle !== 'object') return false
  const patch = (bundle as Record<string, unknown>).patch
  if (typeof patch === 'string') return patch.trim().length > 0
  if (Array.isArray(patch)) return patch.length > 0
  return patch !== undefined && patch !== null
}

export async function repoManifest(owner: string, repo: string, ref?: string | null): Promise<RepoManifest> {
  const o = typeof owner === 'string' ? owner.trim() : ''
  const r = typeof repo === 'string' ? repo.trim().replace(/\.git$/i, '') : ''

  const fail = (error: string): RepoManifest => ({
    ok: false,
    name: null,
    version: null,
    description: null,
    isBundle: false,
    ref: ref ?? null,
    error
  })

  if (!o || !r) return fail('仓库 owner/repo 为空')

  /* 先试指定 ref，再兜 HEAD / main / master —— HEAD 少数情况不认，多给两条最省事 */
  const candidates: string[] = []
  const seen = new Set<string>()
  for (const candidate of [ref, 'HEAD', 'main', 'master']) {
    const s = typeof candidate === 'string' ? candidate.trim() : ''
    if (s && !seen.has(s)) {
      seen.add(s)
      candidates.push(s)
    }
  }

  let lastError = '远端没读到 package.json'
  for (const candidate of candidates) {
    const url = `${RAW_HOST}/${encodeURIComponent(o)}/${encodeURIComponent(r)}/${rawPath(candidate)}/package.json`
    const key = `raw:${url}`

    const cached = readCache<RepoManifest>(key)
    if (cached) return { ...cached }

    const res = await httpJson<Record<string, unknown>>(url, {
      timeoutMs: 15000,
      headers: { Accept: 'application/json, text/plain' }
    })
    if (res.status === 404) {
      lastError = '这个仓库里没有 package.json'
      continue
    }
    if (!res.ok || !res.data) {
      lastError = `读取 package.json 失败：${res.error ?? '未知原因'}`
      continue
    }

    const pkg = res.data
    const out: RepoManifest = {
      ok: true,
      name: str(pkg.name),
      version: str(pkg.version),
      description: str(pkg.description),
      isBundle: declaresBundlePatch(pkg),
      ref: candidate,
      error: null
    }
    writeCache(key, out)
    return out
  }
  return fail(lastError)
}
