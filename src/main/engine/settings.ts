/**
 * engine/settings.ts —— 插件台自身的设置存储。
 *
 * 落盘位置：<userData>/settings.json（Windows 下一般是
 *   C:\Users\<user>\AppData\Roaming\DSH 插件台\settings.json）
 *
 * 设计要点：
 * - 全程同步 + 内存缓存；读取失败 / 文件不存在一律退回 DEFAULT_SETTINGS。
 * - 原子落盘成功后才更新缓存；带凭据的代理只用系统密钥存储加密后保存。
 * - 本模块不 import env.ts，避免与 env → settings 形成循环依赖。
 */

import { app, safeStorage } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

import type { AppSettings, ThemeSpec } from '../../shared/types'
import { DEFAULT_SETTINGS } from '../../shared/ipc'
import { activity } from '../activity'

/* ------------------------------------------------------------------ *
 * 路径
 * ------------------------------------------------------------------ */

let pathCache: string | null = null

/** settings.json 的绝对路径（带缓存） */
export function getSettingsPath(): string {
  if (pathCache) return pathCache
  let base = ''
  try {
    base = app.getPath('userData')
  } catch {
    base = ''
  }
  if (!base || typeof base !== 'string') base = join(homedir(), '.dsh-plugin-console')
  pathCache = join(base, 'settings.json')
  return pathCache
}

/* ------------------------------------------------------------------ *
 * 归一化（= 与 DEFAULT_SETTINGS 的深合并 + 类型校验）
 * ------------------------------------------------------------------ */

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function asString(v: unknown, dflt: string): string {
  return typeof v === 'string' ? v : dflt
}

/** 可空的路径 / URL 类字段：空串视作未设置 */
function asNullableString(v: unknown, dflt: string | null): string | null {
  if (typeof v === 'string') return v.trim() === '' ? null : v
  if (v === null) return null
  return dflt
}

function asBool(v: unknown, dflt: boolean): boolean {
  return typeof v === 'boolean' ? v : dflt
}

function asInt(v: unknown, dflt: number, min: number, max: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  if (!Number.isFinite(n)) return dflt
  const i = Math.round(n)
  return Math.min(max, Math.max(min, i))
}

/* ---- 外观字段用到的取值器 ---------------------------------------- */

function asEnum<T extends string>(v: unknown, allowed: readonly T[], dflt: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : dflt
}

/** 连续数值：不取整（透明度、模糊半径这些要小数） */
function asNum(v: unknown, dflt: number, min: number, max: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  if (!Number.isFinite(n)) return dflt
  return Math.min(max, Math.max(min, n))
}

/**
 * hex 颜色。空串是**合法值**（含义是「不指定，跟随主题 / 壁纸」），所以不能当无效丢掉；
 * 只有「非空但格式不对」才退回默认值。
 */
function asHex(v: unknown, dflt: string): string {
  if (typeof v !== 'string') return dflt
  const s = v.trim()
  if (s === '') return ''
  return /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(s) ? s : dflt
}

function normalizeTheme(raw: unknown): ThemeSpec | null {
  if (!isPlainObject(raw)) return null
  const o = raw
  const name = asString(o.name, '').trim()
  const id = asString(o.id, '').trim()
  if (!name || !id) return null
  const now = Date.now()
  return {
    id,
    name,
    // 内置主题从不落进 customThemes；从外部导入的包一律按自定义处理
    builtin: false,
    description: asString(o.description, ''),
    mode: asEnum(o.mode, ['dark', 'light'] as const, 'dark'),
    accent: asHex(o.accent, '#6ea8ff'),
    accent2: asHex(o.accent2, '#59e2d0'),
    ambient: asHex(o.ambient, '#2a3a5c'),
    sidebarOpacity: asNum(o.sidebarOpacity, 0.62, 0.2, 1),
    sidebarBlur: asNum(o.sidebarBlur, 28, 0, 64),
    sidebarRadius: asNum(o.sidebarRadius, 16, 0, 32),
    maskDark: asNum(o.maskDark, 0.35, 0, 1),
    maskLight: asNum(o.maskLight, 0.22, 0, 1),
    borderBrightness: asNum(o.borderBrightness, 0.16, 0, 1),
    shadowStrength: asNum(o.shadowStrength, 0.5, 0, 1),
    motionLevel: asEnum(o.motionLevel, ['full', 'reduced', 'off'] as const, 'full'),
    sidebarWidth: asInt(o.sidebarWidth, 248, 180, 420),
    sidebarExpanded: asBool(o.sidebarExpanded, true),
    createdAt: asNum(o.createdAt, now, 0, Number.MAX_SAFE_INTEGER),
    updatedAt: asNum(o.updatedAt, now, 0, Number.MAX_SAFE_INTEGER)
  }
}

/**
 * 把任意来源（磁盘 JSON / IPC patch / 手改文件）归一成一份完整 AppSettings。
 * 以 DEFAULT_SETTINGS 为底 → 新增字段自动带上默认值（这就是「深合并」：
 * AppSettings 是扁平的一层，唯独壁纸调参、壁纸引用、主题数组要单独深挖）。
 */
function normalize(raw: unknown): AppSettings {
  const o = isPlainObject(raw) ? raw : {}
  const d = DEFAULT_SETTINGS
  const modes = ['dark', 'light', 'system'] as const
  const appearanceMode = asEnum(o.appearanceMode, modes, asEnum(o.theme, modes, d.appearanceMode))
  const rawThemes = Array.isArray(o.customThemes) ? o.customThemes : []
  const customThemes: ThemeSpec[] = []
  const seenThemeIds = new Set<string>()
  for (const t of rawThemes) {
    const spec = normalizeTheme(t)
    // 同 id 的主题只留第一条：手改配置文件很容易复制出重复 id，UI 上会变成两张点不动的卡
    if (spec && !seenThemeIds.has(spec.id)) {
      seenThemeIds.add(spec.id)
      customThemes.push(spec)
    }
  }
  return {
    dshHome: asNullableString(o.dshHome, d.dshHome),
    installRoot: asNullableString(o.installRoot, d.installRoot),
    defaultProfile: asNullableString(o.defaultProfile, d.defaultProfile),
    registry: asString(o.registry, d.registry).trim() || d.registry,
    // 首次使用或旧文件缺少字段时直连；存在的代理必须保留，也不通过端口猜测旧默认值。
    proxy: asNullableString(o.proxy, d.proxy),
    // 老配置里没有这个字段 → 走默认 true（代理探活失败自动回退直连）
    autoFallback: asBool(o.autoFallback, d.autoFallback),
    extraPnpmArgs: asString(o.extraPnpmArgs, d.extraPnpmArgs),
    concurrency: asInt(o.concurrency, d.concurrency, 1, 64),
    forceBundle: asBool(o.forceBundle, d.forceBundle),
    // 老配置文件里没有这个字段 → 走默认值 true（收进托盘），行为跟升级前一致：点 ✕ 不直接退出
    minimizeToTray: asBool(o.minimizeToTray, d.minimizeToTray),
    theme: asEnum(o.theme, modes, appearanceMode),

    appearanceMode,
    uiFontFamily: asString(o.uiFontFamily, d.uiFontFamily).trim().slice(0, 512),
    monoFontFamily: asString(o.monoFontFamily, d.monoFontFamily).trim().slice(0, 512),
    material: asEnum(o.material, ['css', 'acrylic', 'mica'] as const, d.material),
    accent: asHex(o.accent, d.accent),
    ambient: asHex(o.ambient, d.ambient),
    motionLevel: asEnum(o.motionLevel, ['full', 'reduced', 'off'] as const, d.motionLevel),
    reduceTransparency: asBool(o.reduceTransparency, d.reduceTransparency),
    enhanceContrast: asBool(o.enhanceContrast, d.enhanceContrast),

    sidebarExpanded: asBool(o.sidebarExpanded, d.sidebarExpanded),
    sidebarWidth: asInt(o.sidebarWidth, d.sidebarWidth, 180, 420),
    sidebarRadius: asInt(o.sidebarRadius, d.sidebarRadius, 0, 32),
    sidebarOpacity: asNum(o.sidebarOpacity, d.sidebarOpacity, 0.2, 1),
    sidebarBlur: asInt(o.sidebarBlur, d.sidebarBlur, 0, 64),
    sidebarShowQuickActions: asBool(o.sidebarShowQuickActions, d.sidebarShowQuickActions),
    sidebarShowStatus: asBool(o.sidebarShowStatus, d.sidebarShowStatus),
    sidebarAutoHide: asBool(o.sidebarAutoHide, d.sidebarAutoHide),

    // 0 = 跟随主题。范围下限给 0.2 而不是 0：0 被哨兵占了，
    // 而 20% 以下的内容面板基本读不出字，本来也不该给到手。
    panelOpacity: asNum(o.panelOpacity, d.panelOpacity, 0, 1),
    panelBlur: asInt(o.panelBlur, d.panelBlur, 0, 60),

    activeThemeId: asString(o.activeThemeId, '') || (appearanceMode === 'dark' ? 'deep-sea-blue' : d.activeThemeId),
    customThemes
  }
}

/**
 * 归一化会造出新的嵌套对象，但 AppSettings 里唯一的嵌套数组是 customThemes ——
 * 谁要是拿 get() 的返回值改一笔，就会污染全局默认值，所以出口处克隆一次。
 * 只在读盘 / set 时调，频率极低，不用心疼这点开销。
 */
function cloneSettings(s: AppSettings): AppSettings {
  return {
    ...s,
    customThemes: s.customThemes.map((t) => ({ ...t }))
  }
}


/* ------------------------------------------------------------------ *
 * 缓存 + 读
 * ------------------------------------------------------------------ */

let cache: AppSettings | null = null
let lockedProxy: string | null = null
let readError = false

function canEncrypt(): boolean {
  return safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()))
}

function hasProxyCredentials(proxy: string | null): proxy is string {
  if (!proxy) return false
  const authority = proxy.trim().replace(/^[a-z][a-z0-9+._-]*:\/\//i, '').split(/[/?#]/, 1)[0] ?? ''
  return authority.lastIndexOf('@') > 0
}

function readFromDisk(): AppSettings {
  const p = getSettingsPath()
  let parsed: unknown
  try {
    const text = readFileSync(p, 'utf8')
    if (!text.trim()) return cloneSettings(DEFAULT_SETTINGS)
    parsed = JSON.parse(text)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      readError = true
      activity('app', 'warn', '无法读取设置文件，原文件没有改动')
    }
    return cloneSettings(DEFAULT_SETTINGS)
  }
  if (!isPlainObject(parsed)) {
    readError = true
    activity('app', 'warn', '设置文件格式无效，原文件没有改动')
    return cloneSettings(DEFAULT_SETTINGS)
  }
  const encrypted = parsed.encryptedProxy
  if (encrypted !== undefined && (typeof encrypted !== 'string' || !encrypted.trim())) {
    readError = true
    activity('app', 'warn', '已保存的代理凭据格式无效，保持原设置文件且暂停网络操作')
    return normalize({ ...parsed, proxy: null })
  }
  if (typeof encrypted === 'string') {
    try {
      if (!canEncrypt()) throw new Error()
      const proxy = safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
      if (!hasProxyCredentials(proxy)) throw new Error()
      return normalize({ ...parsed, proxy })
    } catch {
      lockedProxy = encrypted
      const fallback = normalize({ ...parsed, proxy: null })
      activity('app', 'warn', '无法解锁已保存的代理凭据，原凭据保留；请在原系统账号打开或重新输入', {
        detail: fallback.autoFallback ? '当前允许回退直连' : '未允许回退直连，网络操作已阻止'
      })
      return fallback
    }
  }
  const settings = normalize(parsed)
  if (hasProxyCredentials(settings.proxy)) {
    try {
      // 只在成功替换文件时迁移，失败时保留原文件与会话配置。
      persist(settings)
    } catch {
      activity('app', 'warn', '旧代理凭据未能迁移到系统加密存储，原设置文件保留')
    }
  }
  return settings
}

/** 同步读取设置，只在首次读取磁盘。 */
export function get(): AppSettings {
  if (!cache) cache = readFromDisk()
  return cache
}

/** 无法解锁代理且禁止回退时，需要网络的操作必须停止。 */
export function requireUsableProxy(): void {
  const settings = get()
  if (readError) throw new Error('无法读取现有设置，未尝试直连。请先修复设置文件并重启。')
  if (lockedProxy && !settings.autoFallback) {
    throw new Error('代理凭据无法解锁，且未允许直连回退。请在原系统账号打开或重新输入代理。')
  }
}

function persist(s: AppSettings, preservedProxy: string | null = null): void {
  const p = getSettingsPath()
  const body: AppSettings & { encryptedProxy?: string } = { ...s }
  if (preservedProxy) {
    body.encryptedProxy = preservedProxy
    body.proxy = null
  } else if (hasProxyCredentials(s.proxy)) {
    try {
      if (!canEncrypt()) throw new Error()
      body.encryptedProxy = safeStorage.encryptString(s.proxy).toString('base64')
      body.proxy = null
    } catch {
      throw new Error('系统加密存储不可用，未保存带凭据的代理设置')
    }
  }
  const tmp = `${p}.${randomUUID()}.tmp`
  try {
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(tmp, JSON.stringify(body, null, 2), { encoding: 'utf8', flag: 'wx', mode: 0o600, flush: true })
    renameSync(tmp, p)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    throw new Error(`保存设置失败${code ? `（${code}）` : ''}，旧设置未更改`)
  } finally {
    try { rmSync(tmp, { force: true }) } catch { /* 保持原来的保存结果 */ }
  }
}

const listeners = new Set<(s: AppSettings) => void>()

function emit(s: AppSettings): void {
  for (const cb of Array.from(listeners)) {
    try {
      cb(s)
    } catch {
      /* 单个监听器出错不影响其它监听器 */
    }
  }
}

/** 保存失败时保留旧文件和内存状态，由调用方显示错误。 */
export function set(patch: Partial<AppSettings>): AppSettings {
  const base = get()
  if (readError) throw new Error('无法读取现有设置文件，未覆盖原文件；请先修复该文件并重启')
  const merged: Record<string, unknown> = isPlainObject(patch) ? { ...base, ...patch } : { ...base }
  const next = normalize(merged)
  // 从另一台机器复制来的密文不能被“未填写代理”的界面状态悄悄覆盖。
  const preserved = lockedProxy && !next.proxy ? lockedProxy : null
  if (lockedProxy && !next.proxy && Object.hasOwn(patch, 'proxy')) {
    throw new Error('旧代理凭据仍被锁定，未清除或覆盖；请重新输入代理地址')
  }
  persist(next, preserved)
  lockedProxy = preserved
  cache = next
  emit(next)
  return next
}

/** 订阅设置变化；返回取消订阅函数 */
export function onChange(cb: (s: AppSettings) => void): () => void {
  if (typeof cb !== 'function') return () => {}
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

/* ------------------------------------------------------------------ *
 * 外观一键还原
 * ------------------------------------------------------------------ */

/**
 * 哪些字段算「外观」。
 *
 * 判断标准：**改了之后只影响这一台机器上的样子，不影响装插件的行为**。
 * 所以代理、并发数、registry、安装目录、DSH_HOME、托盘、默认 profile 都不在名单里 ——
 * 用户点「还原外观」是因为界面调乱了，不是想把配好的代理也清掉。
 * `customThemes` 也不在名单里：那是用户自己存的资产，「还原」不该删创作物。
 */
const APPEARANCE_KEYS = [
  'theme',
  'appearanceMode',
  'uiFontFamily',
  'monoFontFamily',
  'material',
  'accent',
  'ambient',
  'motionLevel',
  'reduceTransparency',
  'enhanceContrast',
  'sidebarExpanded',
  'sidebarWidth',
  'sidebarRadius',
  'sidebarOpacity',
  'sidebarBlur',
  'sidebarShowQuickActions',
  'sidebarShowStatus',
  'sidebarAutoHide',
  'panelOpacity',
  'panelBlur',
  'activeThemeId'
] as const

/**
 * 把外观字段全部退回出厂默认，返回还原后的整份设置。
 */
export function resetAppearance(): AppSettings {
  const d = DEFAULT_SETTINGS as unknown as Record<string, unknown>
  const patch: Record<string, unknown> = {}
  for (const key of APPEARANCE_KEYS) {
    const value = d[key]
    // 深拷一层：万一以后又有嵌套对象，别让它直接引用 DEFAULT_SETTINGS 的字面量
    patch[key] = value && typeof value === 'object' ? { ...(value as object) } : value
  }
  return set(patch as Partial<AppSettings>)
}
