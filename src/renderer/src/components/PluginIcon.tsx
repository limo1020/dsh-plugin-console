/**
 * PluginIcon —— 插件图标（列表行 20px / 详情头部 56px 共用）。
 *
 * 三种状态：
 *   loading —— 显示首字母，图标就绪时替换
 *   ready   —— <img src={dataUrl}>，object-fit: contain，onError 降级到 monogram
 *   none    —— monogram 首字母占位（本机大多数插件没有图标，列表绝不能出现空洞）
 *
 * 缓存：模块级 Map + 在飞 Promise 去重，和主进程 engine/icon.ts 同思路。
 * 绝不抛异常：拿不到图标就走 monogram。
 */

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
    iconCache.set(key, null)
    return Promise.resolve(null)
  }

  const p = Promise.resolve().then(async (): Promise<string | null> => {
    try {
      const res = await dsh.pluginIcon(profile, name, localOnly)
      const url = res && res.ok && typeof res.dataUrl === 'string' && res.dataUrl ? res.dataUrl : null
      iconCache.set(key, url)
      return url
    } catch {
      iconCache.set(key, null)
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
  iconCache.set(keyOf(profile, name, localOnly), null)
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

/* ------------------------------------------------------------------ *
 * 组件
 * ------------------------------------------------------------------ */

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

  return (
    <span
      className={`picon-ph${cls}`}
      style={{ ...box, fontSize: Math.max(9, Math.round(size * 0.46)) }}
      aria-hidden="true"
      ref={placeholder}
      data-icon-state={dataUrl === undefined ? 'loading' : 'mono'}
      title={name}
    >
      {monogramOf(name)}
    </span>
  )
}
