import { dialog } from 'electron'
import type { BrowserWindow, OpenDialogOptions, SaveDialogOptions } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { AppSettings, ThemeExportFile, ThemeFileResult, ThemeSpec } from '../../shared/types'
import * as settings from './settings'

export const THEME_FILE_FORMAT = 'dsh-plugin-console-theme'

/* ------------------------------------------------------------------ *
 * 内置主题
 * ------------------------------------------------------------------ */

function spec(part: Omit<ThemeSpec, 'builtin' | 'createdAt' | 'updatedAt'>): ThemeSpec {
  // 内置主题不落盘，时间戳只为了让类型完整；用 0 表明「不是用户创建的」
  return { ...part, builtin: true, createdAt: 0, updatedAt: 0 }
}

const legacyIds = new Set(['aurora-purple', 'crimson-night', 'mono-graphite'])

const BUILTIN: ThemeSpec[] = (['dark', 'light'] as const).map((mode) => spec({
  id: mode === 'dark' ? 'deep-sea-blue' : 'morning-mist',
  name: mode === 'dark' ? '深色' : '浅色',
  description: '',
  mode,
  accent: mode === 'dark' ? '#9fbfff' : '#284abf',
  accent2: '',
  ambient: '',
  sidebarOpacity: 1,
  sidebarBlur: 0,
  sidebarRadius: 0,
  maskDark: 0,
  maskLight: 0,
  borderBrightness: 0,
  shadowStrength: 0,
  motionLevel: 'full',
  sidebarWidth: 212,
  sidebarExpanded: true
}))

/** 没有激活主题 / 主题被删掉时的兜底 */
const FALLBACK_ID = 'deep-sea-blue'

/* ------------------------------------------------------------------ *
 * 查询
 * ------------------------------------------------------------------ */

export function builtins(): ThemeSpec[] {
  return BUILTIN.map((t) => ({ ...t }))
}

/** 内置 + 自定义，内置在前 */
export function list(): ThemeSpec[] {
  const custom = settings.get().customThemes ?? []
  return [...builtins(), ...custom.map((t) => ({ ...t, builtin: false }))]
}

export function find(id: string): ThemeSpec | null {
  const hit = BUILTIN.find((t) => t.id === id)
  if (hit) return { ...hit }
  const c = (settings.get().customThemes ?? []).find((t) => t.id === id)
  return c ? { ...c, builtin: false } : null
}

/* ------------------------------------------------------------------ *
 * 应用
 * ------------------------------------------------------------------ */

/**
 * 把主题写回 AppSettings。
 * 只覆盖外观字段 —— 主题不是「设置快照」，不能顺手把 registry / 代理那些也改了。
 */
export function apply(id: string): AppSettings {
  const t = find(id)
  if (!t) {
    console.warn(`[主题] 找不到主题 ${id}，保持当前设置不变`)
    return settings.get()
  }
  return settings.set({
    activeThemeId: t.id,
    appearanceMode: t.mode,
    accent: t.accent,
    ambient: t.ambient,
    sidebarOpacity: t.sidebarOpacity,
    sidebarBlur: t.sidebarBlur,
    sidebarRadius: t.sidebarRadius,
    sidebarWidth: t.sidebarWidth,
    sidebarExpanded: t.sidebarExpanded,
    motionLevel: t.motionLevel
  })
}

export function syncActiveTheme(): AppSettings {
  const cur = settings.get()
  if (!legacyIds.has(cur.activeThemeId)) return cur
  return settings.set({ activeThemeId: cur.appearanceMode === 'light' ? 'morning-mist' : FALLBACK_ID })
}

/* ------------------------------------------------------------------ *
 * 自定义主题的增删
 * ------------------------------------------------------------------ */

function newThemeId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
  const rand = Math.floor(Math.random() * 36 ** 3).toString(36).padStart(3, '0')
  return `custom-${slug || 'theme'}-${rand}`
}

/**
 * 保存自定义主题。
 * - 带 id 且存在 → 更新（内置主题拒绝更新，返回 BuiltinProtectedError 语义的结果由调用方处理）
 * - 不带 id → 以当前设置为底新建一套
 */
export function save(input: Partial<ThemeSpec> & { name: string }): ThemeSpec {
  const cur = settings.get()
  const name = (input.name ?? '').trim() || '未命名主题'
  const now = Date.now()

  const base: ThemeSpec = {
    id: input.id ?? '',
    name,
    builtin: false,
    description: input.description ?? '',
    mode: input.mode ?? (cur.appearanceMode === 'light' ? 'light' : 'dark'),
    accent: input.accent || cur.accent || '#9fbfff',
    accent2: input.accent2 || '',
    ambient: input.ambient || cur.ambient || '',
    sidebarOpacity: input.sidebarOpacity ?? cur.sidebarOpacity,
    sidebarBlur: input.sidebarBlur ?? cur.sidebarBlur,
    sidebarRadius: input.sidebarRadius ?? cur.sidebarRadius,
    maskDark: input.maskDark ?? 0,
    maskLight: input.maskLight ?? 0,
    borderBrightness: input.borderBrightness ?? 0.18,
    shadowStrength: input.shadowStrength ?? 0.5,
    motionLevel: input.motionLevel ?? cur.motionLevel,
    sidebarWidth: input.sidebarWidth ?? cur.sidebarWidth,
    sidebarExpanded: input.sidebarExpanded ?? cur.sidebarExpanded,
    createdAt: input.createdAt ?? now,
    updatedAt: now
  }

  const existing = base.id ? (cur.customThemes ?? []).find((t) => t.id === base.id) : undefined
  if (existing) {
    base.createdAt = existing.createdAt
    base.builtin = false
    const next = (cur.customThemes ?? []).map((t) => (t.id === base.id ? base : t))
    settings.set({ customThemes: next })
    return base
  }

  if (!base.id) base.id = newThemeId(name)
  // id 撞了内置主题 → 换一个，别让自定义主题抢走内置的 id
  if (BUILTIN.some((t) => t.id === base.id)) base.id = newThemeId(name)
  settings.set({ customThemes: [...(cur.customThemes ?? []), base] })
  return base
}

/** 删除自定义主题。内置主题删不掉，返回 false */
export function remove(id: string): boolean {
  if (BUILTIN.some((t) => t.id === id)) return false
  const cur = settings.get()
  const before = cur.customThemes ?? []
  const next = before.filter((t) => t.id !== id)
  if (next.length === before.length) return false
  const patch: Partial<AppSettings> = { customThemes: next }
  // 删掉的正好是当前激活的主题 → 退回内置兜底，否则界面会停在一套不存在的参数上
  if (cur.activeThemeId === id) patch.activeThemeId = FALLBACK_ID
  settings.set(patch)
  return true
}

/* ------------------------------------------------------------------ *
 * 导出 / 导入
 * ------------------------------------------------------------------ */

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || 'theme'
}

export async function exportTheme(win: BrowserWindow | null, id: string): Promise<ThemeFileResult> {
  const t = find(id)
  if (!t) return { ok: false, path: null, error: '找不到这套主题' }
  try {
    const opts: SaveDialogOptions = {
      title: '导出主题',
      defaultPath: `${sanitizeFileName(t.name)}.dsh-theme.json`,
      filters: [{ name: 'DSH 主题包', extensions: ['json'] }]
    }
    const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (res.canceled || !res.filePath) return { ok: false, path: null, error: '已取消' }

    const payload: ThemeExportFile = {
      format: THEME_FILE_FORMAT,
      version: 1,
      exportedAt: Date.now(),
      theme: { ...t, builtin: false }
    }
    writeFileSync(res.filePath, JSON.stringify(payload, null, 2), 'utf8')
    return { ok: true, path: res.filePath, error: null }
  } catch (err) {
    return { ok: false, path: null, error: `导出失败：${err instanceof Error ? err.message : String(err)}` }
  }
}

/** 从主题包文本导入。不弹任何对话框，路径由调用方给（也可以直接粘贴 JSON） */
export function importTheme(text: string): ThemeSpec {
  const raw: unknown = JSON.parse(text)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('这个文件不是主题包')
  const o = raw as Record<string, unknown>
  if (o.format !== THEME_FILE_FORMAT) throw new Error('这个文件不是 DSH 插件台的主题包（format 字段不对）')
  const t = o.theme
  if (!t || typeof t !== 'object' || Array.isArray(t)) throw new Error('主题包里缺少 theme 字段')

  const spec0 = t as Partial<ThemeSpec>
  const name = typeof spec0.name === 'string' && spec0.name.trim() ? spec0.name.trim() : '导入的主题'
  // 导入的主题永远当自定义处理：id 重了就换新的，绝不覆盖内置主题
  const incomingId = typeof spec0.id === 'string' ? spec0.id : ''
  const clash = !incomingId || BUILTIN.some((x) => x.id === incomingId) || (settings.get().customThemes ?? []).some((x) => x.id === incomingId)
  return save({ ...spec0, name, id: clash ? '' : incomingId })
}

/** 从文件导入（走系统对话框） */
export async function importThemeFile(win: BrowserWindow | null): Promise<ThemeSpec> {
  const opts: OpenDialogOptions = {
    title: '导入主题包',
    buttonLabel: '导入',
    properties: ['openFile'],
    filters: [{ name: 'DSH 主题包', extensions: ['json'] }]
  }
  const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (res.canceled || res.filePaths.length === 0) throw new Error('已取消')
  const p = res.filePaths[0]
  if (!existsSync(p)) throw new Error('这个文件不存在')
  return importTheme(readFileSync(p, 'utf8'))
}

/** 主题包默认存到哪（给「打开导出目录」之类的入口用） */
export function suggestPath(name: string): string {
  return join(process.cwd(), `${sanitizeFileName(name)}.dsh-theme.json`)
}
