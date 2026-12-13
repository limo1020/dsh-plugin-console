import { createPortal } from 'react-dom'
import { transitionView } from '../lib/motion'
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useId, useMemo, useRef, useState } from 'react'
import { ArrowRight, Bookmark, Check, RefreshCw, Search, X } from 'lucide-react'
import type { MarketEntry, VersionOption } from '../../../shared/types'
import { isDemo, toMessage } from '../api'
import { bundledPreview, cachedMarket, marketNeedsRefresh, preloadMarket, refreshMarket } from '../lib/marketCatalog'
import { featuredMarketEntry, marketMatches, rankMarket, type MarketSort } from '../lib/market-browse'
import { createMarketProbePool } from '../lib/market-icon-probes'
import { whenIconVisible } from '../lib/deferred-plugin-icon'
import { useConsole } from '../lib/store'
import { installedMarketView, marketSpecOf } from '../lib/marketSpec'
import { favoriteKey, localPreferencesStorage, readFavorites, saveFavorites } from '../lib/plugin-view-preferences'
import { EmptyState } from './EmptyState'
import { PluginIcon, IconPlaceholder } from './PluginIcon'
import PluginGallery from './PluginGallery'
import VersionPicker from './VersionPicker'
import '../styles/market.css'

/** 首屏先按这么多张摆（挂载后马上按视口高度重算） */
const PAGE = 12
/** 以固定列宽下限计算三列窗口；CSS 使用测得的列数。 */
const MIN_COL_W = 250
/** 量不到实际行高时的兜底（卡片 162 + 行间距 12） */
const FALLBACK_ROW_H = 174

const SORTS: { key: MarketSort; label: string; hint: string }[] = [
  { key: 'stars', label: '星标', hint: '按 GitHub 星标从多到少' },
  { key: 'downloads', label: '下载量', hint: '按 npm 下载量从多到少' },
  { key: 'added', label: '最近加入', hint: '按目录收录时间从新到旧' }
]

/** 能力标签的中文名（目录里的 id 是英文，这里只做显示层翻译） */
const CAP_LABELS: Record<string, string> = {
  shell: '执行命令',
  network: '联网',
  credentials: '读凭据',
  'fs-read': '读文件',
  'fs-write': '写文件',
  env: '读环境变量',
  llm: '调模型',
  'dynamic-code': '动态代码'
}

/** 多语言里挑一句给用户看的描述：中文优先 */
function descOf(entry: MarketEntry): string {
  const d = entry.description
  return (d['zh-CN'] ?? d['zh'] ?? d['en'] ?? Object.values(d)[0] ?? '').trim()
}

/** 目录里其它语言的描述（详情里补一句，方便对照） */
function descAlt(entry: MarketEntry): string {
  const d = entry.description
  const en = (d['en'] ?? '').trim()
  return en && en !== descOf(entry) ? en : ''
}

/** 分类显示名：中文优先，没有就退回 id */
function labelOf(id: string, labels: Record<string, string>): string {
  return (labels['zh-CN'] ?? labels['zh'] ?? labels['en'] ?? Object.values(labels)[0] ?? '').trim() || id
}

/** 89901 → 8.99 万；卡片位置小，用中文数量级更好读 */
function fmtNum(n: number | null): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—'
  if (n >= 100000000) return `${(n / 100000000).toFixed(2)} 亿`
  if (n >= 10000) return `${(n / 10000).toFixed(2)} 万`
  return String(n)
}

/** 「3 分钟前」这种相对时间 */
function agoText(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '未知时间'
  const diff = Date.now() - ts
  const min = Math.floor(diff / 60000)
  if (min < 1) return '刚刚'
  if (min < 60) return `${min} 分钟前`
  const hours = Math.floor(min / 60)
  if (hours < 24) return `${hours} 小时前`
  return `${Math.floor(hours / 24)} 天前`
}

/** 只认 http(s) 的图标地址（目录里偶尔会有空串或相对路径） */
function httpUrl(v: string | null | undefined): string | null {
  return typeof v === 'string' && /^https?:\/\//i.test(v.trim()) ? v.trim() : null
}

/* ------------------------------------------------------------------ *
 * 卡片图标
 * ------------------------------------------------------------------ */

/**
 * 详情面板里的图标：走跟卡片同一条地址链（目录声明的 → 排队去仓库里猜），
 * 都没图、而本机真装过这个包，才交给 PluginIcon 去本地包目录里找。
 * 详情一次只开一张，所以不用 lazy。
 */
function MktIcon({
  entry,
  profile,
  size,
  installedName
}: {
  entry: MarketEntry
  profile: string | null
  size: number
  installedName: string | undefined
}) {
  const pkg = entry.npm ?? entry.name
  const { src, kind, onFailed } = useEntryIcon(entry)

  // 本机真装过这个包时，本地包里的图标才是正主。头像只是「插件自己仓库里没图」时的
  // 兜底，不该让它盖掉本机包自带的图标（声明地址和猜出来的地址仍然优先）。
  if (profile && installedName && kind === 'avatar') {
    return <PluginIcon profile={profile} name={installedName} size={size} radius={Math.round(size / 4)} className="mkt__icon" />
  }

  if (src) {
    return (
      <img
        key={src}
        className="mkt__icon mkt__icon--img"
        src={src}
        width={size}
        height={size}
        alt=""
        aria-hidden="true"
        draggable={false}
        decoding="async"
        referrerPolicy="no-referrer"
        onError={onFailed}
      />
    )
  }

  if (profile && installedName) {
    return <PluginIcon profile={profile} name={installedName} size={size} radius={Math.round(size / 4)} className="mkt__icon" />
  }

  return <IconPlaceholder className="mkt__icon" name={pkg} size={size} />
}

/**
 * 从条目带的仓库地址里抠出 owner/repo。
 * url 常常是子目录形态（…/tree/main/packages/xxx），所以只取前两段；
 * 不是 GitHub 的地址直接返回 null（那种情况不猜图标）。
 */
function repoOf(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const value = new URL(url)
    if (!/^https?:$/.test(value.protocol) || value.hostname !== 'github.com' || value.username || value.password) return null
    const [, owner, name] = value.pathname.split('/')
    const repo = name?.replace(/\.git$/, '')
    return /^[\w-]+$/.test(owner ?? '') && /^[\w.-]+$/.test(repo ?? '') ? `${owner}/${repo}` : null
  } catch {
    return null
  }
}

/**
 * 条目属于哪个 GitHub 账号 —— 插件自己仓库里没图时，拿它的头像当兜底。
 * 优先信仓库地址里的第一段（那一定是账号名），退回目录给的 owner 字段，
 * 但只认像 GitHub 登录名的写法（字母数字加连字符），别的（邮箱、显示名）宁可不猜。
 */
function ownerOf(repo: string | null, owner: string | null | undefined): string | null {
  if (repo) {
    const first = repo.split('/')[0]
    if (first) return first
  }
  const o = typeof owner === 'string' ? owner.trim() : ''
  return /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(o) ? o : null
}

/**
 * 条目名里 # 后面那段，就是它在这台仓库里的子目录（如 archify#integrations/deepseek-harness）。
 * 这类条目（默认星标榜前列一大半都是）图标基本都在自己那个子目录里，不在仓库根，
 * 所以要先按子目录拼地址试一遍。返回的路径里含 .. 的一律不要。
 */
function subdirOf(entry: MarketEntry): string | null {
  const hash = entry.name.indexOf('#')
  const fromName = hash >= 0 ? entry.name.slice(hash + 1) : ''
  if (fromName && !fromName.includes('..')) return fromName.replace(/^\/+|\/+$/g, '')
  const m = /github\.com\/[^/]+\/[^/]+\/(?:tree|blob)\/[^/]+\/(.+)$/.exec(entry.url ?? '')
  if (m && m[1] && !m[1].includes('..')) return m[1].replace(/^\/+|\/+$/g, '')
  return null
}

/** 目录只给 6% 的条目声明了 icon，其余按仓库地址猜这个顺序的常见位置；用 HEAD，不假定默认分支叫 main */
const ICON_CANDIDATES = [
  'assets/icon-180.png',
  'assets/icon.png',
  'icon-180.png',
  'icon.png',
  'assets/logo.png',
  'logo.png',
  'public/icon.png',
  'public/logo.png',
  'assets/icon.svg',
  'icon.svg'
]

/** 子目录形态的条目：图标在它自己的子目录下，实测命中的基本是子目录根上的 icon.svg / assets/icon-* */
const ICON_CANDIDATES_SUB = [
  'icon.svg',
  'assets/icon-180.png',
  'assets/icon.png',
  'icon.png',
  'assets/icon.svg',
  'icon-180.png',
  'assets/logo.png'
]

/** 子目录里都没命中时，只在仓库根再试这么几个，别把队列占太久 */
const ICON_SUB_ROOT_FALLBACK = 4

// Avatars have a separate quota so slower repository guesses cannot starve them.
// Share results per repository. Queue each candidate separately so a slow
// repository yields to the other visible cards after every failed URL.
const iconPool = createMarketProbePool(24, 24)
const pathPool = createMarketProbePool(4, 48, 0)
const avatarPool = createMarketProbePool(6, 96)
const ICON_CANDIDATE_TIMEOUT_MS = 2500

function tryIconUrl(url: string, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const img = new Image()
    img.referrerPolicy = 'no-referrer'
    let done = false
    const stop = () => finish(false)
    const finish = (ok: boolean) => {
      if (done) return
      done = true
      signal.removeEventListener('abort', stop)
      img.onload = null
      img.onerror = null
      window.clearTimeout(timer)
      if (!ok) img.removeAttribute('src')
      resolve(ok)
    }
    const timer = window.setTimeout(stop, ICON_CANDIDATE_TIMEOUT_MS)
    signal.addEventListener('abort', stop, { once: true })
    img.onload = () => finish(true)
    img.onerror = stop
    img.src = url
  })
}

function repoKey(repo: string, sub: string | null) {
  return sub ? `${repo}#${sub}` : repo
}

function probeIcon(repo: string, sub: string | null, signal: AbortSignal, urgent: boolean) {
  return iconPool(repoKey(repo, sub), async (probeSignal) => {
    const paths = sub ? [
      ...ICON_CANDIDATES_SUB.map((candidate) => `${sub}/${candidate}`),
      ...ICON_CANDIDATES.slice(0, ICON_SUB_ROOT_FALLBACK)
    ] : ICON_CANDIDATES
    for (const candidate of paths) {
      if (probeSignal.aborted) break
      const url = `https://raw.githubusercontent.com/${repo}/HEAD/${candidate}`
      const hit = await pathPool(url, async request => await tryIconUrl(url, request) ? url : null,
        probeSignal, urgent && candidate === paths[0])
      if (hit) return hit
    }
    return null
  }, signal, urgent)
}

function probeAvatar(login: string, signal: AbortSignal, urgent: boolean) {
  return avatarPool(login, async (probeSignal) => {
    for (const url of [`https://avatars.githubusercontent.com/${login}?s=96`, `https://github.com/${login}.png?size=96`]) {
      if (probeSignal.aborted) break
      if (await tryIconUrl(url, probeSignal)) return url
    }
    return null
  }, signal, urgent)
}

type IconKind = 'declared' | 'probed' | 'avatar'
function useEntryIcon(entry: MarketEntry, enabled = true, urgent = true): {
  src: string | null; kind: IconKind | null; onFailed: () => void
} {
  const active = enabled && !isDemo
  const declared = active ? httpUrl(entry.icon) : null
  const repo = active ? repoOf(entry.url) : null
  const sub = repo ? subdirOf(entry) : null
  const login = active ? ownerOf(repo, entry.owner) : null
  const key = repo && repoKey(repo, sub)
  const [failed, setFailed] = useState<string | null>(null)
  const [hit, setHit] = useState<{ key: string; url: string | null }>()
  const [face, setFace] = useState<{ login: string; url: string | null }>()
  const direct = declared && failed !== declared
  const probed = key && (hit?.key === key ? hit.url : iconPool.peek(key))
  const avatar = login && (face?.login === login ? face.url : avatarPool.peek(login))

  useEffect(() => {
    if (direct || !repo || !key || probed !== undefined) return
    const request = new AbortController()
    void probeIcon(repo, sub, request.signal, urgent).then(url => {
      if (url && !request.signal.aborted) setHit({ key, url })
    })
    return () => request.abort()
  }, [direct, probed, repo, key, sub, urgent])

  useEffect(() => {
    if (direct || probed || !login || avatar !== undefined) return
    const request = new AbortController()
    void probeAvatar(login, request.signal, urgent).then(url => {
      if (url && !request.signal.aborted) setFace({ login, url })
    })
    return () => request.abort()
  }, [direct, probed, login, avatar, urgent])

  if (!active) return { src: null, kind: null, onFailed: () => {} }
  if (direct) return { src: declared, kind: 'declared', onFailed: () => setFailed(declared) }
  if (key && probed) return { src: probed, kind: 'probed', onFailed: () => {
    iconPool.forget(key)
    setHit({ key, url: null })
  } }
  return { src: avatar || null, kind: avatar ? 'avatar' : null, onFailed: () => {
    if (!login) return
    avatarPool.forget(login)
    setFace({ login, url: null })
  } }
}

function CardIcon({ entry, size, eager }: { entry: MarketEntry; size: number; eager: boolean }) {
  const pkg = entry.npm ?? entry.name
  const ref = useRef<HTMLSpanElement>(null)
  const [priority, setPriority] = useState<0 | 1 | 2>(0)
  const { src, onFailed } = useEntryIcon(entry, eager || priority > 0, eager || priority === 2)
  useEffect(() => {
    const node = ref.current
    if (!node || isDemo || eager || priority) return
    return whenIconVisible(node, (focused) => setPriority(focused ? 2 : 1))
  }, [eager, priority])

  return (
    <span ref={ref} className="mkt__icon-slot">
      <IconPlaceholder className="mkt__icon" name={pkg} size={size} />
      {src ? <img key={src} className="mkt__icon mkt__icon--img" src={src} width={size} height={size}
        alt="" draggable={false} fetchPriority={eager ? 'high' : 'auto'} decoding="async" referrerPolicy="no-referrer"
        onLoad={(event) => { event.currentTarget.dataset.loaded = 'true' }} onError={onFailed} /> : null}
    </span>
  )
}

export interface MarketTabProps {
  /** 装到哪个 profile（安装 / 已装判定都用它） */
  profile: string | null
  embedded?: boolean
}

export function MarketTab({ profile, embedded = false }: MarketTabProps) {
  const Heading = embedded ? 'h2' : 'h1'
  const SectionHeading = embedded ? 'h3' : 'h2'
  const { state, actions } = useConsole()

  const [list, setList] = useState(() => cachedMarket() ?? bundledPreview)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const [query, setQuery] = useState('')
  const search = useDeferredValue(query.trim())
  const [category, setCategory] = useState('all')
  const [favorites, setFavorites] = useState(() => readFavorites(localPreferencesStorage()))
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [scope, setScope] = useState<'all' | 'installed'>('all')
  const favoritesToggle = useRef<HTMLButtonElement>(null)
  const [sort, setSort] = useState<MarketSort>('stars')

  /**
   * 虚拟滚动（windowing）：8000+ 条不可能全进 DOM。
   *   - metrics：每行几张卡（按容器宽度算）+ 一行多高（卡片固定高 + 行间距），ResizeObserver 跟着容器变
   *   - range：当前要挂进 DOM 的那一段（视口 ±1 屏），滚动时只改这个区间
   *   - offset：这一段第一行距离列表顶部的像素数，用 translateY 摆到正确位置
   */
  const [metrics, setMetrics] = useState({ cols: 3, rowH: FALLBACK_ROW_H, gap: 12 })
  const [range, setRange] = useState({ start: 0, end: PAGE, offset: 0 })
  const gridWrapRef = useRef<HTMLDivElement | null>(null)
  const scrollerRef = useRef<HTMLElement | null>(null)
  const lastCriteria = useRef<string | undefined>(undefined)

  /** 正在装的那一条（按钮转圈用） */
  const [installing, setInstalling] = useState<string | null>(null)

  /** 右侧详情与版本选择器。 */
  const [open, setOpen] = useState<MarketEntry | null>(null)
  const [picker, setPicker] = useState(false)
  const sheetRef = useRef<HTMLDivElement | null>(null)
  /** 关闭详情后把焦点还给刚才那张卡 */
  const lastTriggerRef = useRef<HTMLElement | null>(null)
  const titleId = useId()

  const busy = state.op !== null

  const load = useCallback(async () => {
    setLoading(true)
    setErr(null)
    try {
      const res = await refreshMarket()
      if (res.ok && !res.error) setList(res)
      setErr(res.error)
    } catch (e) {
      setErr(toMessage(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    void preloadMarket().then((local) => {
      if (!active) return
      if (local.ok) setList(local)
      if (!local.ok || marketNeedsRefresh(local)) void load()
    }).catch(() => { if (active) void load() })
    return () => { active = false }
  }, [load])

  const pkgOf = useCallback((entry: MarketEntry) => entry.npm ?? entry.name, [])
  const installedOnly = scope === 'installed'
  const inventoryIssue = profile && state.activeProfile === profile ? state.pluginsError : null
  const inventoryPending = Boolean(profile && !inventoryIssue && (!state.ready || state.activeProfile !== profile || state.pluginsLoading ||
    (state.plugins.length > 0 && state.plugins[0]?.profile !== profile)))
  const inventoryUnavailable = inventoryPending || Boolean(inventoryIssue)

  const all = list.plugins
  const partial = list === bundledPreview
  const favoritesFilter = favoritesOnly ? favorites : null
  const ranked = useMemo(() => rankMarket(all, sort, !partial), [all, sort, partial])
  const installed = useMemo(() => installedMarketView(state.plugins, profile, all), [state.plugins, profile, all])
  const installedOf = installed.lookup
  const installedCount = installed.count
  const candidates = useMemo(() => installedOnly ? installed.ordered(ranked) : ranked, [installed, installedOnly, ranked])
  const filtered = useMemo(() => {
    const q = search.toLowerCase()
    if (category === 'all' && !q && !favoritesFilter) return candidates
    return candidates.filter((entry) => (!favoritesFilter || favoritesFilter.has(favoriteKey(entry))) &&
      (category === 'all' || entry.categories.includes(category)) && marketMatches(entry, q))
  }, [candidates, search, category, favoritesFilter])
  const featured = useMemo(() => featuredMarketEntry(all), [all])

  /** 过滤 + 排序后剩下多少条（下面虚拟滚动就按这个数撑高度） */
  const count = filtered.length
  const hasGrid = count > 0

  /**
   * 量「一行几张卡」和「一行多高」：都从实时布局读，不写死列数 —— 窗口拉宽缩窄、换字号都会重算。
   * 行高 = 卡片高 + 行间距；卡片是固定高度（描述固定 2 行截断），所以行高稳定、滚动位置不会漂。
   */
  useEffect(() => {
    if (!hasGrid) return
    const wrap = gridWrapRef.current
    const grid = wrap?.firstElementChild as HTMLElement | null
    if (!wrap || !grid) return

    const measure = () => {
      const cs = getComputedStyle(grid)
      const colGap = Number.parseFloat(cs.columnGap) || 12
      const rowGap = Number.parseFloat(cs.rowGap) || colGap
      const width = wrap.clientWidth
      const cols = Math.max(1, Math.min(3, Math.floor((width + colGap) / (MIN_COL_W + colGap))))
      const card = grid.firstElementChild as HTMLElement | null
      const cardH =
        card?.offsetHeight || Number.parseFloat(cs.getPropertyValue('--mkt-card-h')) || FALLBACK_ROW_H - rowGap
      const rowH = cardH + rowGap
      setMetrics((prev) =>
        prev.cols === cols && prev.rowH === rowH && prev.gap === rowGap ? prev : { cols, rowH, gap: rowGap }
      )
    }

    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(wrap)
    return () => ro.disconnect()
  }, [hasGrid])

  const rows = Math.max(1, Math.ceil(count / metrics.cols))
  /** 撑开滚动条用的总高度：真实条目数 × 行高，DOM 里并没有那么多卡 */
  const gridHeight = count > 0 ? rows * metrics.rowH - metrics.gap : 0

  /**
   * 按当前滚动位置算出该挂哪一段：视口 + 上下各留一屏，滚动时看不到空白。
   * 过滤/排序/搜索都在前面算完了，这里只决定「渲染哪几十张」——不是先渲染全部再隐藏。
   */
  const computeRange = useCallback(() => {
    const wrap = gridWrapRef.current
    if (!wrap) return
    const { cols, rowH } = metrics
    const rowCount = Math.max(1, Math.ceil(count / cols))
    const scroller = scrollerRef.current
    const wrapTop = wrap.getBoundingClientRect().top
    const viewTopRaw = scroller ? scroller.getBoundingClientRect().top : 0
    const viewBottomRaw = scroller ? scroller.getBoundingClientRect().bottom : window.innerHeight
    const viewTop = Math.max(0, viewTopRaw - wrapTop)
    const viewBottom = Math.min(wrap.offsetHeight, Math.max(0, viewBottomRaw - wrapTop))
    const firstRow = Math.max(0, Math.min(rowCount - 1, Math.floor(viewTop / rowH) - 1))
    const lastRow = Math.max(firstRow, Math.min(rowCount - 1, Math.ceil(viewBottom / rowH) + 1))
    const start = firstRow * cols
    const end = Math.min(count, (lastRow + 1) * cols)
    const offset = firstRow * rowH
    setRange((prev) =>
      prev.start === start && prev.end === end && prev.offset === offset ? prev : { start, end, offset }
    )
  }, [metrics, count])

  /**
   * 挂滚动监听。滚动容器就是替整个「安装插件」页滚动的那一层（向上找第一个能滚的祖先，
   * 找不到就用根滚动元素）。
   *
   * 这里直接在 scroll 回调里同步算区间，不套 rAF：算一次只是读两个 rect 再比几个数（不做布局写入），
   * 而窗口被遮挡/最小化时 rAF 根本不回调 —— 实测过，套 rAF 会让窗口慢一拍甚至一两秒才跟上，
   * 快速滚动时就会看到空白。
   */
  useEffect(() => {
    if (!hasGrid) return
    const wrap = gridWrapRef.current
    if (!wrap) return

    let el: HTMLElement | null = wrap.parentElement
    while (el) {
      const oy = getComputedStyle(el).overflowY
      if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight) break
      el = el.parentElement
    }
    scrollerRef.current = el ?? (document.scrollingElement as HTMLElement | null)

    const target: EventTarget = scrollerRef.current ?? window
    const onScroll = () => computeRange()

    computeRange()
    target.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      target.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
    }
  }, [hasGrid, computeRange])

  // Reset only when the user changes the filters, not during resize or background refresh.
  useEffect(() => {
    const criteria = JSON.stringify([search, category, sort, favoritesOnly, scope, installedOnly ? profile : null])
    if (lastCriteria.current === criteria) return
    lastCriteria.current = criteria
    const wrap = gridWrapRef.current
    const scroller = scrollerRef.current
    if (wrap && scroller && scroller !== document.scrollingElement) {
      const delta = wrap.getBoundingClientRect().top - scroller.getBoundingClientRect().top
      if (delta < -4) scroller.scrollTop = Math.max(0, scroller.scrollTop + delta - 8)
    }
    computeRange()
  }, [search, category, sort, favoritesOnly, scope, installedOnly, profile, computeRange])

  /** 真正挂进 DOM 的只有这一段 */
  const visible = filtered.slice(range.start, range.end)

  useLayoutEffect(() => {
    if (open) {
      sheetRef.current?.focus({ preventScroll: true })
    } else if (lastTriggerRef.current && document.activeElement === document.body) {
      const trigger = lastTriggerRef.current
      const back = trigger.isConnected ? trigger : favoritesToggle.current
      back?.focus({ preventScroll: true })
    }
  }, [open])

  const closeDetail = useCallback(() => {
    transitionView('dismiss', () => {
      setOpen(null)
      setPicker(false)
    })
  }, [])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && !state.confirm && !state.settingsOpen) {
        e.preventDefault()
        e.stopPropagation()
        closeDetail()
      }
    }
    const outside = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('.app__main') &&
        !event.target.closest('.mkt__card-face, .mkt__feature-link')) closeDetail()
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('click', outside)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('click', outside)
    }
  }, [open, closeDetail, state.confirm, state.settingsOpen])

  const onInstall = async (entry: MarketEntry) => {
    if (!profile || busy || installing || inventoryUnavailable) return
    // 目录给的 `install` 是整条命令行（`dsh plugin --profile web add x`），
    // 交给 marketSpecOf 洗成真 spec；洗不出来就别往下走，免得又报「输入里有空格」
    const spec = marketSpecOf(entry)
    if (!spec) {
      actions.toast('error', `目录这条没给能用的安装地址（${entry.name}），点「打开仓库」自己看一眼`)
      return
    }
    const installedNow = installedOf(entry)
    setInstalling(entry.name)
    try {
      await actions.installSpec(spec, profile, {
        normalized: spec,
        name: pkgOf(entry),
        // 目录里的 version 是它收录时的快照，不是这次真要装的版本（实际拿的是 registry / 仓库上的最新），
        // 直接写进去会变成「说要装 11.3.0，装出来是 11.4.1」。spec 本身钉死了版本/引用时就不用这句。
        version: /@\d+\.\d+\.\d+|#.+$/.test(spec) ? null : '最新版',
        isDshPlugin: null,
        alreadyInstalled: installedNow ? (installedNow.version ?? '已装') : null
      })
    } finally {
      setInstalling(null)
    }
  }

  /** 详情里选中一个版本 → 直接交给 store 的安装链路（确认框它自己弹） */
  const onPickVersion = async (entry: MarketEntry, option: VersionOption) => {
    if (!profile || inventoryUnavailable) return
    const pkg = pkgOf(entry)
    const res = await actions.installSpec(option.spec, profile, {
      normalized: option.spec,
      name: pkg,
      version: option.value,
      isDshPlugin: null
    })
    if (res?.ok) setPicker(false)
  }

  const openDetail = (entry: MarketEntry, trigger: HTMLElement) => {
    lastTriggerRef.current = trigger
    setPicker(false)
    transitionView('inspect', () => setOpen(entry))
  }

  const toggleFavorite = (entry: MarketEntry, fromCard = false) => {
    const key = favoriteKey(entry)
    const next = new Set(favorites)
    const removing = next.delete(key)
    if (!removing) next.add(key)
    if (!saveFavorites(localPreferencesStorage(), next)) {
      actions.toast('warn', '收藏未保存', '本地存储不可用或收藏已达上限')
      return
    }
    if (removing && favoritesOnly && fromCard) favoritesToggle.current?.focus()
    setFavorites(next)
  }

  const { categories, total } = list
  const categoryLabels = useMemo(() => new Map(categories.map(({ id, labels }) => [id, labelOf(id, labels)])), [categories])
  const catLabel = (id: string) => categoryLabels.get(id) ?? id

  /* 详情里用得到的两份派生值：包名、本机已装版本（没装过是 undefined，不给 null） */
  const openPkg = open ? pkgOf(open) : ''
  const openInstalled = open ? installedOf(open) : undefined
  const openCurrent = openInstalled?.version ?? undefined

  const spotlight = !query.trim() && category === 'all' && !favoritesOnly && !installedOnly ? featured : null
  return (
    <div className={`install__pane mkt${embedded ? ' mkt--embedded' : ''}`} data-catalog-state={partial ? 'preview' : 'complete'}>
      <header className="mkt__heading">
        <Heading>插件市场</Heading>
        <div className="mkt__search">
          <Search className="mkt__search-icon" aria-hidden="true" size={16} />
          <input
            className="input mkt__input"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索市场中的插件"
            spellCheck={false}
            aria-label="在插件目录里搜索"
          />
          {query ? (
            <button type="button" className="btn btn--ghost btn--sm mkt__clear" onClick={() => setQuery('')} aria-label="清空搜索" title="清空搜索">
              <X size={15} />
            </button>
          ) : null}
        </div>
      </header>
      <section className="mkt__feature" aria-labelledby={`${titleId}-feature`}>
        <div className="mkt__feature-copy">
          <SectionHeading id={`${titleId}-feature`}>
            {spotlight ? '命令面板' : installedOnly ? '当前配置已安装' : favoritesOnly ? '我的收藏' :
              query.trim() || category !== 'all' ? '筛选结果' : '探索社区插件'}
          </SectionHeading>
          {spotlight ? <button type="button" className="btn mkt__feature-link" aria-haspopup="dialog"
            title={`精选插件 · ${spotlight.name}，把常用命令放在一个入口`}
            onClick={(event) => openDetail(spotlight, event.currentTarget)}>
            查看精选插件 <ArrowRight size={14} aria-hidden="true" />
          </button> : <p>{partial ? '本地预览' : '可浏览'} · {filtered.length} 个插件</p>}
        </div>
      </section>

      <div className="mkt__bar">
        <div className="mkt__sorts mkt__scope" role="group" aria-label="安装状态筛选">
          <button type="button" className={`btn btn--sm ${installedOnly ? 'btn--ghost' : 'btn--primary'}`} aria-pressed={!installedOnly} onClick={() => transitionView('sort', () => setScope('all'))}>全部插件</button>
          <button type="button" className={`btn btn--sm ${installedOnly ? 'btn--primary' : 'btn--ghost'}`} aria-pressed={installedOnly} onClick={() => transitionView('sort', () => setScope('installed'))}>
            已安装{profile && !inventoryUnavailable ? <span className="mkt__scope-count mono">{installedCount}</span> : null}
          </button>
        </div>
        <label className="mkt__select">
          <span className="mkt__select-label">分类</span>
          <select className="select" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="按分类筛选">
            <option value="all">全部（{total}）</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {labelOf(c.id, c.labels)}（{c.count}）
              </option>
            ))}
          </select>
        </label>

        <button type="button" className="btn btn--sm btn--ghost" ref={favoritesToggle}
          aria-pressed={favoritesOnly} onClick={() => transitionView('sort', () => setFavoritesOnly(value => !value))} title="仅显示本机收藏">
          <Bookmark size={14} fill={favoritesOnly ? 'currentColor' : 'none'} aria-hidden="true" /> 收藏{favorites.size ? ` ${favorites.size}` : ''}
        </button>

        <div className="mkt__sorts" role="group" aria-label="排序方式">
          {SORTS.map((s) => (
            <button
              key={s.key}
              type="button"
              className={`btn btn--sm${sort === s.key ? ' btn--primary' : ' btn--ghost'}`}
              aria-pressed={sort === s.key}
              onClick={() => transitionView('sort', () => setSort(s.key))}
              title={s.hint}
            >
              {s.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="btn btn--ghost btn--sm mkt__refresh"
          disabled={loading}
          onClick={() => void load()}
          title="联网刷新插件目录"
        >
          {loading ? <span className="spinner spinner--sm" aria-hidden="true" /> : <RefreshCw size={14} />}
          {loading ? '正在刷新' : '刷新目录'}
        </button>
      </div>

      <div className="mkt__context">
        <p className="mkt__status">
          <span>{partial ? `本地预览 ${filtered.length} 条 · 完整目录 ${total} 条` :
            `共 ${total} 条${filtered.length === total ? '' : `，筛出 ${filtered.length} 条`}`}</span>
          <span className="mkt__dot" aria-hidden="true">·</span>
          <span>目录日期 {list.updated || '未知'}</span>
          <span className="mkt__dot" aria-hidden="true">·</span>
          <span>{list.source === 'bundled' ? '内置目录' :
            `${list.source === 'origin' ? '官网' : 'npm'} · ${agoText(list.fetchedAt)}同步`}</span>
        </p>

        {!profile ? <p className="mkt__status mkt__profile-state">当前没有可用的配置。可以浏览市场；安装前请先选择配置。</p> : (
          <p className="mkt__status mkt__profile-state">
            <span>当前配置 <strong className="mono">{profile}</strong></span>
            {inventoryIssue ? (
              <><span role="status">安装状态暂不可验证</span><button type="button" className="btn btn--sm btn--ghost"
                disabled={state.pluginsLoading} onClick={() => void actions.loadPlugins(profile)}>重试</button></>
            ) : inventoryPending ? <span role="status">正在核对安装状态…</span> : installedOnly ? (
              <span>仅显示{partial ? '预览' : '市场目录'}中匹配的已安装插件</span>
            ) : null}
          </p>
        )}

      </div>

      {err ? (
        <div className="banner banner--warn" role="status">
          <span aria-hidden="true">▲</span>
          <span title={list.warnings.join('\n') || err}>目录刷新失败，保留已显示的内容</span>
        </div>
      ) : null}

      {filtered.length === 0 && (!partial || err || installedOnly) && !(installedOnly && inventoryUnavailable) ? (
        <EmptyState
          compact
          icon="⌕"
          title={installedOnly && !profile ? '选择配置后查看已安装插件'
            : search ? `没有匹配「${search}」的插件`
              : favoritesOnly ? '没有匹配的收藏插件'
                : installedOnly ? '没有匹配目录的已安装插件' : '这个分类下没有插件'}
          action={{ label: '清空筛选', onClick: () => { setQuery(''); setCategory('all'); setFavoritesOnly(false); setScope('all') } }}
        />
      ) : null}

      {count > 0 ? (
        <>
          {/*
            撑开滚动条的是这层固定高度的占位容器（高度 = 真实条目数 × 行高）；
            DOM 里只挂视口上下各一屏的那几十张卡，用 translateY 摆到正确位置。
          */}
          <div className="mkt__vwrap" ref={gridWrapRef} style={{ height: gridHeight }}>
            <ul className="mkt__grid mkt__grid--win" style={{ transform: `translateY(${range.offset}px)`, gridTemplateColumns: `repeat(${metrics.cols}, minmax(0, 1fr))` }}>
              {visible.map((entry, index) => {
                const installedNow = installedOf(entry)
                const favorite = favorites.has(favoriteKey(entry))
                const cats = entry.categories.map((c) => catLabel(c))
                return (
                  <li className="mkt__card" key={`${entry.name}@${entry.owner}`} data-plugin-name={entry.name} data-installed={Boolean(installedNow)}>
                    <button
                      type="button"
                      className="mkt__card-face"
                      aria-haspopup="dialog"
                      title={`打开 ${entry.name} 的详情`}
                      onClick={(e) => openDetail(entry, e.currentTarget)}
                    >
                      <span className="mkt__card-top">
                        <CardIcon entry={entry} size={42} eager={range.start === 0 && index < Math.min(6, metrics.cols * 2)} />
                      </span>
                      <span className="mkt__card-name truncate">{entry.name}</span>
                      <span className="mkt__card-version truncate">
                        <span>{entry.npm ? 'npm' : 'Git'}</span>{entry.version ? <span className="mono"> · {entry.version}</span> : null}
                      </span>
                      <span className="mkt__card-desc">{descOf(entry) || '目录里没给这条写描述，点开看仓库。'}</span>
                      <span className="mkt__card-meta">
                        <span title="GitHub 星标">★ {fmtNum(entry.stars)}</span>
                        <span title="npm 下载量">↓ {fmtNum(entry.downloads)}</span>
                        {cats.length > 0 ? (
                          <span className="mkt__card-cat truncate" title={cats.join(' / ')}>
                            {cats[0]}
                          </span>
                        ) : null}
                      </span>
                    </button>

                    <div className="mkt__card-act">
                      <button type="button" className="icon-btn" aria-pressed={favorite}
                        aria-label={`收藏 ${entry.name}`} title={favorite ? '取消收藏' : '收藏插件'}
                        onClick={() => toggleFavorite(entry, true)}>
                        <Bookmark size={15} fill={favorite ? 'currentColor' : 'none'} aria-hidden="true" />
                      </button>
                      {installedNow ? (
                        <span
                          className="badge badge--ok mkt__installed"
                          title={`${profile} · ${installedNow.name}${installedNow.version ? ` ${installedNow.version}` : ''}`}
                        >
                          <Check size={12} aria-hidden="true" /> 已安装
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="btn btn--sm mkt__card-install"
                          disabled={!profile || busy || installing !== null || inventoryUnavailable}
                          onClick={() => void onInstall(entry)}
                          title={profile ? `安装到 ${profile}（会先确认）` : '先选择配置'}
                        >
                          {installing === entry.name ? <span className="spinner spinner--sm" aria-hidden="true" /> : null}
                          安装
                        </button>
                      )}
                    </div>

                    {entry.deprecated ? (
                      <span
                        className="badge badge--warn mkt__card-flag"
                        title={entry.replacement ? `目录标记为已弃用，建议换成 ${entry.replacement}` : '目录标记为已弃用'}
                      >
                        已弃用
                      </span>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          </div>

        </>
      ) : null}

      {open ? createPortal(
        <div className="workbench-sheet mkt__sheet" role="dialog" aria-labelledby={titleId}
          key={favoriteKey(open)} tabIndex={-1} ref={sheetRef}>
          <div className="mkt__sheet-head">
            <MktIcon entry={open} profile={profile} size={48} installedName={openInstalled?.name} />
            <div className="mkt__sheet-titlewrap">
              <h2 className="mkt__sheet-title mono" id={titleId}>
                {open.name}
              </h2>
              <p className="mkt__sheet-sub">
                {open.owner ? <span>作者 {open.owner}</span> : null}
                {open.owner && open.npm ? <span className="mkt__dot" aria-hidden="true"> · </span> : null}
                {open.npm ? <span className="mono">npm {open.npm}</span> : <span>这个只从 GitHub 装</span>}
              </p>
              <div className="mkt__badges">
                <span className={`badge ${open.npm ? 'badge--accent' : 'badge--muted'}`}>{open.npm ? 'NPM' : 'GITHUB'}</span>
                {openInstalled ? (
                  <span className="badge badge--ok mkt__installed">
                    <Check size={12} aria-hidden="true" /> 已安装{openCurrent ? <span className="mkt__installed-version mono">{openCurrent}</span> : null}
                  </span>
                ) : null}
                {open.deprecated ? <span className="badge badge--warn">已弃用</span> : null}
              </div>
            </div>
            <button type="button" className="btn btn--ghost btn--sm mkt__sheet-close" onClick={closeDetail} aria-label="关闭详情（Esc）" title="关闭详情（Esc）">
              ✕
            </button>
          </div>

          <div className="mkt__sheet-actions">
            <button type="button" className="btn btn--ghost" aria-pressed={favorites.has(favoriteKey(open))}
              aria-label={`收藏 ${open.name}`} onClick={() => toggleFavorite(open)}>
              <Bookmark size={14} fill={favorites.has(favoriteKey(open)) ? 'currentColor' : 'none'} aria-hidden="true" />
              {favorites.has(favoriteKey(open)) ? '已收藏' : '收藏'}
            </button>
            {openInstalled ? (
              <span className="mkt__sheet-note">已安装在 {profile}，点「换版本」可选择其他版本。</span>
            ) : (
              <button
                type="button"
                className="btn btn--primary"
                disabled={!profile || busy || installing !== null || inventoryUnavailable}
                onClick={() => void onInstall(open)}
                title={`pnpm 安装 ${marketSpecOf(open)} 到 ${profile}（会先弹确认框）`}
              >
                {installing === open.name ? <span className="spinner spinner--sm" aria-hidden="true" /> : null}
                {profile ? `安装到 ${profile}` : '选择配置后安装'}
              </button>
            )}
            <button
              type="button"
              className="btn btn--ghost"
              aria-expanded={picker && !!profile && !inventoryUnavailable}
              disabled={!profile || inventoryUnavailable}
              onClick={() => setPicker((v) => !v)}
              title={`列出 ${pkgOf(open)} 在 npm 上的所有版本，挑一个装`}
            >
              换版本
            </button>
            {open.url ? (
              <button type="button" className="btn btn--ghost" onClick={() => void actions.openExternal(open.url)} title={`用系统浏览器打开 ${open.url}`}>
                打开仓库
              </button>
            ) : null}
          </div>

          {picker && profile && !inventoryUnavailable ? (
            <div className="mkt__picker">
              <p className="mkt__picker-note">
                下面列出 <span className="mono">{openPkg}</span> 在 npm 上的标签和版本，点一条就装那个版本；这会改{' '}
                <span className="mono">{profile}/package.json</span>。
              </p>
              <VersionPicker
                profile={profile}
                input={openPkg}
                {...(openCurrent ? { current: openCurrent } : {})}
                compact
                onPick={(option) => void onPickVersion(open, option)}
                onCancel={() => setPicker(false)}
              />
            </div>
          ) : null}

          <p className="mkt__sheet-desc">{descOf(open) || '目录里没给这条写描述。'}</p>
          {descAlt(open) ? <p className="mkt__sheet-desc-alt">{descAlt(open)}</p> : null}

          {open.deprecated ? (
            <div className="banner banner--warn" role="status">
              <span aria-hidden="true">▲</span>
              <span>
                目录把这条标成已弃用{open.replacement ? `，建议改用 ${open.replacement}` : ''}。
              </span>
            </div>
          ) : null}

          {/* 图片区：只在详情打开时才挂 PluginGallery，不会在 8000 张卡上预加载 */}
          <section className="mkt__slot" aria-label="插件截图">
            <h3 className="mkt__slot-title">截图</h3>
            <PluginGallery
              profile={profile ?? ''}
              name={openInstalled?.name ?? pkgOf(open)}
              repository={open.url}
              repositoryOnly={!profile || (!open.npm && !openInstalled)}
              compact
            />
          </section>

          <div className="mkt__kv">
            <div className="kv">
              <span className="kv__k">星标</span>
              <span className="kv__v mono">{open.stars ?? '目录没给'}</span>
            </div>
            <div className="kv">
              <span className="kv__k">下载量</span>
              <span className="kv__v mono">{open.downloads ?? '目录没给'}</span>
            </div>
            <div className="kv">
              <span className="kv__k">分类</span>
              <span className="kv__v">{open.categories.map((c) => catLabel(c)).join(' / ') || '未分类'}</span>
            </div>
            <div className="kv">
              <span className="kv__k">目录声明版本</span>
              <span className="kv__v mono">{open.version ?? '没写'}</span>
            </div>
            <div className="kv">
              <span className="kv__k">收录时间</span>
              <span className="kv__v mono">{open.added || '没写'}</span>
            </div>
            <div className="kv">
              <span className="kv__k">安装 spec</span>
              <span className="kv__v mono selectable" title={`目录原始给的是：${open.install || '（空）'}`}>
                {marketSpecOf(open) || '目录没给可用的安装地址'}
              </span>
            </div>
            <div className="kv">
              <span className="kv__k">仓库</span>
              <span className="kv__v">
                {open.url ? (
                  <button type="button" className="mkt__link mono" onClick={() => void actions.openExternal(open.url)} title={`用系统浏览器打开 ${open.url}`}>
                    {open.url}
                  </button>
                ) : (
                  '目录没给'
                )}
              </span>
            </div>
          </div>

          <div className="mkt__caps mkt__caps--detail">
            {open.capabilities.length > 0 ? (
              <>
                {open.capabilities.map((c) => (
                  <span className="mkt__cap" key={c} title={`静态扫描声明会用到的能力：${c}`}>
                    {CAP_LABELS[c] ?? c}
                  </span>
                ))}
                {open.capabilityCheckedAt ? (
                  <span className="mkt__cap-note">扫描于 {open.capabilityCheckedAt.slice(0, 10)}</span>
                ) : null}
              </>
            ) : (
              <span className="mkt__cap-note">
                {open.capabilityCheckedAt
                  ? `扫描过，没检出会碰系统的能力（${open.capabilityCheckedAt.slice(0, 10)}）`
                  : '目录还没扫描过它的能力，装之前可以打开仓库自己看一眼'}
              </span>
            )}
          </div>
        </div>,
        document.querySelector('.app__body')!
      ) : null}
    </div>
  )
}
