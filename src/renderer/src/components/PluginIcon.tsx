import {
  Archive, BookOpenText, Braces, ClipboardList, CodeXml, FileOutput, FolderTree, GitBranch,
  Globe, Layers, Leaf, Lightbulb, ListChecks, Music, Network, NotebookPen, Palette, PanelLeft,
  Search, ShieldCheck, Store, Terminal
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { enqueueIconRequest, whenIconVisible } from '../lib/deferred-plugin-icon'

import '../styles/plugin-icon.css'

export interface PluginIconProps {
  profile: string
  name: string
  /** 边长（px），默认 22 */
  size?: number
  /** 圆角（px），默认 6 */
  radius?: number
  className?: string
  localOnly?: boolean
  /** List icons wait until visible; detail and standalone icons remain eager. */
  defer?: boolean
}

/* ------------------------------------------------------------------ *
 * 模块级缓存 + 并发去重
 * ------------------------------------------------------------------ */

/** value：dataUrl（有图）或 null（确认没有图 / 请求失败） */
const iconCache = new Map<string, string | null>()
// Limit both missing entries and decoded data URLs. The main process has its own bounded cache.
const ICON_BYTES = 8 * 1024 * 1024
let cacheSize = 0
function cacheIcon(key: string, url: string | null) {
  cacheSize -= iconCache.get(key)?.length ?? 0
  iconCache.set(key, url)
  cacheSize += url?.length ?? 0
  while (iconCache.size > 256 || cacheSize > ICON_BYTES) {
    const oldest = iconCache.keys().next()
    if (oldest.done) break
    cacheSize -= iconCache.get(oldest.value)?.length ?? 0
    iconCache.delete(oldest.value)
  }
}
const inflight = new Map<string, Promise<string | null>>()

function keyOf(profile: string, name: string, localOnly: boolean): string {
  return `${profile}\u0000${name}\u0000${localOnly ? 'local' : 'all'}`
}

function cachedIcon(profile: string, name: string, localOnly: boolean): string | null | undefined {
  const cached = iconCache.get(keyOf(profile, name, localOnly))
  if (cached !== undefined || !localOnly) return cached
  return iconCache.get(keyOf(profile, name, false)) || undefined
}

function requestIcon(profile: string, name: string, localOnly: boolean): Promise<string | null> {
  const known = cachedIcon(profile, name, localOnly)
  if (known !== undefined) return Promise.resolve(known)

  const key = keyOf(profile, name, localOnly)
  const going = inflight.get(key)
  if (going) return going

  const dsh = typeof window !== 'undefined' ? window.dsh : undefined
  if (!dsh || typeof dsh.pluginIcon !== 'function') {
    return Promise.resolve(null)
  }

  const p = Promise.resolve().then(async (): Promise<string | null> => {
    try {
      const res = await dsh.pluginIcon(profile, name, localOnly)
      const url = res && res.ok && typeof res.dataUrl === 'string' && res.dataUrl ? res.dataUrl : null
      cacheIcon(key, url)
      return url
    } catch {
      return null
    } finally {
      inflight.delete(key)
    }
  })

  inflight.set(key, p)
  return p
}

/** 忘了缓存（比如 <img> onError，说明这个 dataUrl 实际不能用） */
function forgetIcon(profile: string, name: string, localOnly: boolean): void {
  cacheIcon(keyOf(profile, name, localOnly), null)
}

/* ------------------------------------------------------------------ *
 * monogram
 * ------------------------------------------------------------------ */

/** 去掉 scope（@scope/）与 dsh- / dsh 前缀，取首字母大写；实在没字母给 '?' */
export function monogramOf(name: string): string {
  const raw = typeof name === 'string' ? name.trim() : ''
  const base = raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw
  let s = base.replace(/^dsh-+/i, '')
  if (/^dsh$/i.test(s)) s = ''
  if (!s) s = base.replace(/^dsh/i, '')
  const m = /[a-z0-9]/i.exec(s) ?? /[a-z0-9]/i.exec(base) ?? /[a-z0-9]/i.exec(raw)
  return m ? m[0].toUpperCase() : '?'
}

// Local glyphs only; always yield to an image supplied by the plugin.
const glyphs = [
  [/command|terminal|shell|cli/i, Terminal, 'ink'],
  [/archive|backup|history|session/i, Archive, 'plum'],
  [/note|memo|diary/i, NotebookPen, 'amber'],
  [/markdown|docs?|readme|book/i, BookOpenText, 'jade'],
  [/export|share|publish/i, FileOutput, 'orange'],
  [/search|finder|grep/i, Search, 'blue'],
  [/workspace|folder|directory/i, FolderTree, 'jade'],
  [/network|request|inspect|proxy|http/i, Globe, 'orange'],
  [/test|check|lint/i, ListChecks, 'jade'],
  [/theme|paint|colou?r/i, Palette, 'plum'],
  [/git|branch|worktree/i, GitBranch, 'amber'],
  [/code|coding|editor/i, CodeXml, 'blue'],
  [/graph|architecture|map/i, Network, 'ink'],
  [/secure|security|privacy|purge/i, ShieldCheck, 'jade'],
  [/context|memory/i, Layers, 'plum'],
  [/music|audio/i, Music, 'orange'],
  [/reasoning|thinking/i, Lightbulb, 'amber'],
  [/sidebar|splitter/i, PanelLeft, 'blue'],
  [/market|store/i, Store, 'ink'],
  [/forest|garden/i, Leaf, 'jade'],
  [/summary|todo|task/i, ClipboardList, 'blue'],
  [/json|api|format/i, Braces, 'amber']
] as const

function placeholderFor(name: string) {
  const pkg = name.slice(name.lastIndexOf('/') + 1)
  return glyphs.find(([pattern]) => pattern.test(pkg))
}

export function IconPlaceholder({ name, size, radius = 8, className = '', loading = false, ref }: {
  name: string; size: number; radius?: number; className?: string; loading?: boolean; ref?: React.Ref<HTMLSpanElement>
}) {
  const match = placeholderFor(name)
  const Icon = match?.[1]
  return (
    <span className={`picon-ph ${className}`} aria-hidden="true" ref={ref} title={name}
      style={{ width: size, height: size, borderRadius: radius, fontSize: Math.max(9, Math.round(size * .46)) }}
      data-icon-state={loading ? 'loading' : 'mono'} data-pigment={match?.[2] ?? 'ink'}>
      {Icon ? <Icon size={Math.round(size * .57)} strokeWidth={1.85} /> : monogramOf(name)}
    </span>
  )
}

export function PluginIcon({
  profile, name, size = 22, radius = 6, className, localOnly = false, defer = false
}: PluginIconProps) {
  const key = keyOf(profile, name, localOnly)
  const placeholder = useRef<HTMLSpanElement>(null)
  const [result, setResult] = useState<{ key: string; dataUrl: string | null }>()
  const dataUrl = result?.key === key ? result.dataUrl : cachedIcon(profile, name, localOnly)

  useEffect(() => {
    const known = cachedIcon(profile, name, localOnly)
    if (known !== undefined) {
      if (dataUrl !== known) setResult({ key, dataUrl: known })
      return
    }

    let alive = true
    const load = async () => {
      if (!alive) return
      const dataUrl = await requestIcon(profile, name, localOnly)
      if (alive) setResult({ key, dataUrl })
    }

    let cancelQueued: (() => void) | undefined
    const node = placeholder.current
    const stopWatching = defer && node
      ? whenIconVisible(node, (focused) => {
        if (focused) void load()
        else cancelQueued = enqueueIconRequest(load)
      })
      : undefined
    if (!stopWatching) void load()
    return () => {
      alive = false
      stopWatching?.()
      cancelQueued?.()
    }
  }, [profile, name, localOnly, defer, key, dataUrl])

  const box = { width: size, height: size, borderRadius: radius } as const
  const cls = className ? ` ${className}` : ''

  if (dataUrl) {
    return (
      <img
        className={`picon-img${cls}`}
        style={box}
        src={dataUrl}
        width={size}
        height={size}
        alt={`${name} 图标`}
        draggable={false}
        data-icon-state="ready"
        onError={() => {
          forgetIcon(profile, name, localOnly)
          setResult({ key, dataUrl: null })
        }}
      />
    )
  }

  return <IconPlaceholder name={name} size={size} radius={radius} className={className}
    loading={dataUrl === undefined} ref={placeholder} />
}
