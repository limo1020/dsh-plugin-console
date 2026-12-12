/**
 * 插件目录（dsh-plugin-catalog）里「这一条到底该装什么」的解析。
 *
 * 目录的 `install` 字段给的是一整条**命令行**，不是 spec：
 *   dsh plugin --profile web add dsh-dream-skin
 *   dsh plugin --profile web add github:0xyxy/dsh-maid-atelier-tod
 *   dsh plugin --profile web add @smalltailqwq/dsh-client-ui-skin-maid-atelier
 * 整条串里全是空格，直接当 spec 交给主进程会被判成「输入里有空格，
 * 无法识别为包名或仓库地址」，于是市场里**一个都装不上**（v0.1.3 的实际症状）。
 *
 * 真正要交给 pnpm 的只是 `add` 后面那一段。这个文件把「目录条目 → 真 spec」
 * 收成唯一一处，安装、卡片 title、详情里的「安装 spec」全都走它 ——
 * 界面上写的和实际传给 pnpm 的永远是同一个东西。
 */

import type { MarketEntry, PluginRecord } from '../../../shared/types'

/** `add` / `install` / `i` 后面那一段（pnpm / npm 都一样）；参数可能被引号包着（`add "pkg"`）；末尾再带别的参数就取第一段 */
const ADD_TAIL = /(?:^|[\s"'`])(?:add|install|i)\s+["'`]?([^\s"'`]+)["'`]?\s*$/i

/**
 * 把目录给的 `install` 洗成能用的 spec。
 *
 * - 带引号先剥掉：`add "pkg"` 也见过
 * - 是命令行就取 `add` 后面那段：`dsh plugin --profile web add x` → `x`
 * - 本来就是干净 spec（没有空格）就原样返回
 * - 任何情况下**不会**返回带空格的串：带空格的一律当解析不出来（返回 null），
 *   让调用方退到下一条来源，而不是把坏串丢给安装链路
 */
export function specFromInstallField(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  let s = raw.trim()
  if (s === '') return null

  // 首尾引号成对出现时剥掉（`add "x"` / 整个串被引号包着）
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim()
  }

  const m = ADD_TAIL.exec(s)
  if (m && m[1]) s = m[1]
  s = s.replace(/^["'`]+|["'`]+$/g, '').trim()

  if (s === '' || /\s/.test(s)) return null
  return s
}

/**
 * GitHub 仓库地址 → `owner/repo`。
 * url 常常指向子目录（`…/tree/main/packages/xxx`），所以只取前两段；
 * 不是 GitHub 的地址返回 null（那种情况不猜 spec）。
 */
function githubPath(raw: string | null | undefined): string | null {
  if (!raw) return null
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' && url.hostname === 'github.com' && !url.username && !url.password
      ? url.pathname : null
  } catch {
    return null
  }
}

function repoOfUrl(url: string | null | undefined): string | null {
  const path = githubPath(url)
  const m = /^\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_.-]+)(?:\/|$)/.exec(path ?? '')
  if (!m) return null
  const repo = m[2]!.replace(/\.git$/i, '')
  if (!repo || repo === 'tree' || repo === '.' || repo === '..') return null
  return `${m[1]}/${repo}`
}

/**
 * 条目名里 `#` 后面那段 = 它在这台仓库里的子目录
 * （`archify#integrations/deepseek-harness`）；
 * 没有 `#` 就从 url 的 `/tree/<ref>/<sub>` 里抠。含 `..` 的一律不要。
 */
function subdirOfEntry(entry: MarketEntry): string | null {
  const hash = entry.name.indexOf('#')
  const fromName = hash >= 0 ? entry.name.slice(hash + 1) : ''
  if (fromName && !fromName.includes('..')) return fromName.replace(/^\/+|\/+$/g, '') || null
  const m = /^\/[^/]+\/[^/]+\/(?:tree|blob)\/[^/]+\/(.+)$/.exec(githubPath(entry.url) ?? '')
  if (m && m[1] && !m[1].includes('..')) return m[1].replace(/^\/+|\/+$/g, '') || null
  return null
}

/**
 * 目录条目 → 真正要装的 spec。四级降级，**保证不会返回带空格的串**：
 *   1. `install` 洗出来的（作者自己声明的安装目标，可能钉了 git 引用）
 *   2. `npm` 包名（发布到 npm 的插件走这条路最稳）
 *   3. 仓库地址推出来的 `github:owner/repo`（有子目录就带 `#sub`）
 *   4. 兜底：名字里 `#` 前那半段
 * 全都没有时返回空串，由调用方提示（不静默拿个坏串去装）。
 */
export function marketSpecOf(entry: MarketEntry): string {
  const fromInstall = specFromInstallField(entry.install)
  if (fromInstall) return fromInstall

  const npm = (entry.npm ?? '').trim()
  if (npm && !/\s/.test(npm)) return npm

  const repo = repoOfUrl(entry.url)
  if (repo) {
    const sub = subdirOfEntry(entry)
    if (sub && /\s/.test(sub)) return '' // 不能悄悄改装仓库根目录。
    return sub ? `github:${repo}#${sub}` : `github:${repo}`
  }

  const bare = entry.name.split('#')[0]?.trim() ?? ''
  return /\s/.test(bare) ? '' : bare
}

type InstalledMarketPlugin = Pick<PluginRecord, 'name' | 'version' | 'profile' | 'installed' | 'installedPackageName' | 'spec' | 'sourceKind'>

const PACKAGE_SPEC = /^((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)(?:@[^@\s/]+)?$/i
const GITHUB_SPEC = /^(?:github:|(?:git\+)?https:\/\/github\.com\/|(?:git\+)?ssh:\/\/git@github\.com\/|git@github\.com:)?([a-z0-9_-]+)\/([a-z0-9_.-]+)(?:#([^\s]+))?$/i

function packageIdentity(value: string | null | undefined): string | null {
  const raw = value?.trim().replace(/^npm:/i, '') ?? ''
  return PACKAGE_SPEC.exec(raw)?.[1]?.toLowerCase() ?? null
}

function githubIdentity(value: string): string | null {
  const match = GITHUB_SPEC.exec(value.trim())
  if (!match) return null
  const owner = match[1]!.toLowerCase()
  const repo = match[2]!.replace(/\.git$/i, '').toLowerCase()
  if (!repo || repo === '.' || repo === '..') return null
  // Repositories are case-insensitive on GitHub, but refs/subdirectories are not.
  return `${owner}/${repo}#${match[3] ?? ''}`
}

interface MarketIdentity {
  npm: string | null
  git: string | null
}

const marketIdentities = new WeakMap<MarketEntry, MarketIdentity>()
function identityOf(entry: MarketEntry): MarketIdentity {
  const cached = marketIdentities.get(entry)
  if (cached) return cached
  const spec = marketSpecOf(entry)
  const identity = { npm: packageIdentity(entry.npm) ?? packageIdentity(spec), git: githubIdentity(spec) }
  marketIdentities.set(entry, identity)
  return identity
}

/** Match the active profile's on-disk inventory, never the catalog's installed flag. */
export function createInstalledMarketLookup(plugins: readonly InstalledMarketPlugin[], profile: string | null) {
  const names = new Map<string, InstalledMarketPlugin>()
  const aliases = new Map<string, InstalledMarketPlugin>()
  const repos = new Map<string, InstalledMarketPlugin>()
  if (profile) {
    for (const plugin of plugins) {
      if (!plugin.installed || plugin.profile !== profile) continue
      const name = packageIdentity(plugin.name)
      if (name) names.set(name, plugin)
      const canonical = packageIdentity(plugin.installedPackageName)
      if (canonical && !aliases.has(canonical)) aliases.set(canonical, plugin)
      if (plugin.sourceKind === 'npm' && /^npm:/i.test(plugin.spec)) {
        const aliasTarget = packageIdentity(plugin.spec)
        if (aliasTarget && !aliases.has(aliasTarget)) aliases.set(aliasTarget, plugin)
      }
      if (plugin.sourceKind === 'git') {
        const repo = githubIdentity(plugin.spec)
        if (repo && !repos.has(repo)) repos.set(repo, plugin)
      }
    }
  }

  return (entry: MarketEntry): InstalledMarketPlugin | undefined => {
    if (!names.size && !aliases.size && !repos.size) return undefined
    const { npm, git } = identityOf(entry)
    return (npm ? names.get(npm) ?? aliases.get(npm) : undefined) ?? (git ? repos.get(git) : undefined)
  }
}

type Inventory = readonly InstalledMarketPlugin[]
type Catalog = readonly MarketEntry[]

interface InstalledView {
  readonly count: number
  readonly lookup: ReturnType<typeof createInstalledMarketLookup>
  /** Filter an already-ranked catalog once; subsequent filters only examine installed entries. */
  ordered(ranked: Catalog): Catalog
}

interface InventoryIndex {
  lookup: ReturnType<typeof createInstalledMarketLookup>
  catalogs: WeakMap<Catalog, InstalledView>
}

// The two arrays are immutable snapshots. A profile or catalog replacement never
// reuses membership, and removing a snapshot releases its index automatically.
const byInventory = new WeakMap<Inventory, Map<string | null, InventoryIndex>>()

export function installedMarketView(inventory: Inventory, profile: string | null, catalog: Catalog): InstalledView {
  let byProfile = byInventory.get(inventory)
  if (!byProfile) byInventory.set(inventory, byProfile = new Map())
  let index = byProfile.get(profile)
  if (!index) {
    index = { lookup: createInstalledMarketLookup(inventory, profile), catalogs: new WeakMap() }
    byProfile.set(profile, index)
  }
  const cached = index.catalogs.get(catalog)
  if (cached) return cached
  const lookup = index.lookup
  const matches = catalog.filter((entry) => lookup(entry))
  const members = new Set(matches)
  const orderCache = new WeakMap<Catalog, Catalog>()
  const view: InstalledView = {
    count: matches.length,
    lookup,
    ordered(ranked) {
      if (ranked === catalog) return matches
      const previous = orderCache.get(ranked)
      if (previous) return previous
      const result = members.size ? ranked.filter((entry) => members.has(entry)) : []
      orderCache.set(ranked, result)
      return result
    }
  }
  index.catalogs.set(catalog, view)
  return view
}
