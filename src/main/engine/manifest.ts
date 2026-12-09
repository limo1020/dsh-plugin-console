/**
 * engine/manifest.ts —— 插件清单（快照）导出 / 校验 / 导入预览。
 *
 * 清单解决的事：一台机器上当前 profile 装了哪些**第三方**插件，
 * 导成一份 JSON，换台机器 / 换个 profile 后一键装回来。
 *
 * 三条原则：
 *   一、只收 `installed && removable` 的包 —— 也就是排除 `@deepseek-ai/*` 官方内置层，
 *       那部分是随 DSH 一起发的，不该进清单，也没法用 pnpm 重装；
 *   二、`spec` **保真** —— 优先用 profile `package.json` dependencies 里的原始值
 *       （`^1.66.5` / `npm:real-package@next` / `github:o/r`），跳过本机路径来源；
 *   三、解析要**宽容** —— 缺 `kind` 的 `{ plugins: [...] }` 也认，只给 warning。
 */

import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { dialog } from 'electron'
import { parseDocument } from 'yaml'

import * as env from './env'
import * as inventory from './inventory'
import { readProfilePkg, writeProfilePkg, type WriteResult } from './bundles'
import { classifySpec } from './spec'
import { describeManifestDifference } from './manifest-sync'
import { matchesRollbackPoint, readRollbackPoints } from './plugin-rollback'

import type {
  ManifestDifference,
  ManifestEntry,
  ManifestExportResult,
  ManifestFile,
  ManifestPreview,
  PluginRecord
} from '../../shared/types'

/* ------------------------------------------------------------------ *
 * 常量
 * ------------------------------------------------------------------ */

/** 清单文件的身份标记 */
const MANIFEST_KIND = 'dsh-plugin-console/manifest'
const MANIFEST_VERSION = 1
const MAX_MANIFEST_BYTES = 1024 * 1024
const MAX_MANIFEST_ENTRIES = 1000

/** `link:` / `file:` 这类本地路径来源 —— 换机器基本装不上，要提前警告 */
const LOCAL_SOURCE_KINDS = new Set(['link', 'file', 'workspace'])

const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i

/* ------------------------------------------------------------------ *
 * 小工具
 * ------------------------------------------------------------------ */

function textOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** 有意义的非空字符串 */
function nonEmpty(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t ? t : null
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

/** dsh-plugins-desktop-20261102-1203.json */
function defaultFileName(profile: string): string {
  const d = new Date()
  const stamp =
    `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}` +
    `-${pad2(d.getHours())}${pad2(d.getMinutes())}`
  const safe = String(profile || 'profile').replace(/[\\/:*?"<>|]/g, '_')
  return `dsh-plugins-${safe}-${stamp}.json`
}

/** 读 <profileDir>/package.json 的 dependencies（拿原始 spec 用） */
function depsOfProfile(profile: string): Record<string, string> {
  try {
    const pkg = inventory.readProfileJson(profile)
    const deps = pkg?.['dependencies']
    if (deps && typeof deps === 'object') return deps as Record<string, string>
  } catch {
    /* 读不到就用空表，spec 从 PluginRecord 兜底 */
  }
  return {}
}

/* ------------------------------------------------------------------ *
 * build
 * ------------------------------------------------------------------ */

/**
 * 判断一个已装插件该不该写进导出清单。
 *
 * 三条都要满足：
 * 1. `installed` —— 真的装在这个 profile 里；
 * 2. `removable` —— 排掉 @deepseek-ai/* 官方内置层（它们随 runtime 发布，不在依赖表里，写进去也装不回来）；
 * 3. 来源不是本机路径 —— `link:` / `file:` / `workspace:` 指向的是这台机器上的目录，
 *    清单拿去另一台机器就断了。**导出清单的用途是「能一键装回来」，所以这些一律不写**，
 *    它们的名字通过 {@link ManifestBuildResult.skipped} 带出去给提示用。
 */
export function isExportable(record: PluginRecord): boolean {
  if (record.installed !== true || record.removable !== true) return false
  return !LOCAL_SOURCE_KINDS.has(record.sourceKind ?? 'unknown')
}

export interface ManifestBuildResult {
  ok: boolean
  file: ManifestFile | null
  json: string
  count: number
  /** 因为来源是本机路径（link: / file:）而没写进清单的包名，按名字排序 */
  skipped: string[]
  error: string | null
}

/**
 * 给某个 profile 生成清单快照。
 * `dshVersion` 取随包 runtime 版本（拿不到就给 null，不阻断导出）。
 */
export async function build(profile: string): Promise<ManifestBuildResult> {
  try {
    const list = await inventory.listPlugins(profile)
    const deps = depsOfProfile(profile)

    const plugins: ManifestEntry[] = []
    /** 本机路径来源的包：不写进清单，但要把名字说出来 */
    const skipped: string[] = []
    for (const rec of Array.isArray(list) ? list : []) {
      if (!rec) continue
      const skippedName = nonEmpty(rec.name)
      if (skippedName && rec.installed === true && rec.removable === true
        && LOCAL_SOURCE_KINDS.has(rec.sourceKind ?? 'unknown')) {
        skipped.push(skippedName)
      }
      if (!isExportable(rec)) continue
      const name = skippedName
      if (!name) continue

      const rawSpec = nonEmpty(deps[name]) ?? nonEmpty(rec.spec) ?? ''
      /* spec 缺失（比如只存在于 bundles 里）：退化成包名，至少保证能装 */
      const spec = rawSpec || name

      plugins.push({
        name,
        spec,
        sourceKind: rec.sourceKind ?? safeClassify(spec),
        version: nonEmpty(rec.version),
        inBundles: rec.inBundles === true,
        disabled: rec.disabled === true || rec.disabledInPatch === true
      })
    }

    /* 名字排序，方便人肉 diff 两份清单 */
    plugins.sort((a, b) => a.name.localeCompare(b.name))
    skipped.sort((a, b) => a.localeCompare(b))

    let dshVersion: string | null = null
    try {
      const info = await env.getRuntimeInfo()
      dshVersion = nonEmpty(info?.runtimeVersion)
    } catch {
      dshVersion = null
    }

    const file: ManifestFile = {
      kind: MANIFEST_KIND,
      version: MANIFEST_VERSION,
      exportedAt: new Date().toISOString(),
      dshVersion,
      profile: String(profile ?? ''),
      plugins
    }

    const json = JSON.stringify(file, null, 2)
    const limit = manifestLimitError(json, plugins.length)
    if (limit) return { ok: false, file: null, json: '', count: 0, skipped, error: limit }

    return {
      ok: true,
      file,
      json,
      count: plugins.length,
      skipped,
      error: null
    }
  } catch (err) {
    return { ok: false, file: null, json: '', count: 0, skipped: [], error: textOf(err) }
  }
}

/** classifySpec 不该抛，但兜一层更省心 */
function safeClassify(spec: string): ManifestEntry['sourceKind'] {
  try {
    return classifySpec(spec)
  } catch {
    return 'unknown'
  }
}

/* ------------------------------------------------------------------ *
 * parse
 * ------------------------------------------------------------------ */

export interface ManifestParseResult {
  ok: boolean
  file: ManifestFile | null
  error: string | null
  warnings: string[]
}

function normalizeEntry(raw: unknown): ManifestEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>

  const name = nonEmpty(o['name'])
  if (!name || name.length > 214 || !PACKAGE_NAME.test(name)) return null

  if (o.spec != null && typeof o.spec !== 'string') return null
  const spec = normalizeSpec(name, nonEmpty(o.spec) ?? name)
  if (!spec || /[\u0000-\u001f\u007f]/.test(spec) || spec.startsWith('-')) return null
  const kind = classifySpec(spec)

  return {
    name,
    spec,
    sourceKind: kind === 'unknown' && /^[~^<>=*\d]/.test(spec) ? 'npm' : kind,
    version: nonEmpty(o.version),
    inBundles: typeof o.inBundles === 'boolean' ? o.inBundles : undefined,
    disabled: typeof o.disabled === 'boolean' ? o.disabled : undefined
  }
}

function normalizeSpec(name: string, spec: string): string {
  return spec.startsWith(`${name}@`) ? spec.slice(name.length + 1).trim() : spec
}

function manifestLimitError(text: string, entries = 0): string | null {
  if (text.length > MAX_MANIFEST_BYTES || Buffer.byteLength(text, 'utf8') > MAX_MANIFEST_BYTES) {
    return '清单过大，最多支持 1 MiB，请拆成多份。'
  }
  if (entries > MAX_MANIFEST_ENTRIES) return `清单最多支持 ${MAX_MANIFEST_ENTRIES} 个插件，请拆成多份。`
  return null
}

/**
 * 解析清单文本。
 * - `kind` 不匹配 → 给 warning 照收（宽容）；`plugins` 不是数组 → 硬拒。
 * - 单条非法 → 丢弃并记 warning；只有整体不可用时才 `ok:false`。
 */
export function parse(text: string): ManifestParseResult {
  const warnings: string[] = []

  const input = typeof text === 'string' ? text : ''
  const sizeError = manifestLimitError(input)
  if (sizeError) return { ok: false, file: null, error: sizeError, warnings }
  const raw = input.trim()
  if (!raw) {
    return { ok: false, file: null, error: '清单内容是空的', warnings }
  }

  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch (err) {
    return { ok: false, file: null, error: `清单不是合法的 JSON：${textOf(err)}`, warnings }
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, file: null, error: '清单格式不对：顶层不是对象', warnings }
  }

  const o = data as Record<string, unknown>

  const version = o['version']
  if (version !== undefined && version !== MANIFEST_VERSION) {
    return { ok: false, file: null, error: `不支持这个清单版本；当前仅支持版本 ${MANIFEST_VERSION}。`, warnings }
  }

  const pluginsRaw = o['plugins']
  if (!Array.isArray(pluginsRaw)) {
    return { ok: false, file: null, error: '清单格式不对：缺少 plugins 数组', warnings }
  }

  if (pluginsRaw.length > MAX_MANIFEST_ENTRIES) {
    return { ok: false, file: null, error: `清单最多支持 ${MAX_MANIFEST_ENTRIES} 个插件，请拆成多份。`, warnings }
  }

  const kind = nonEmpty(o['kind'])
  if (kind && kind !== MANIFEST_KIND) {
    warnings.push(`清单的 kind 是「${kind}」，不是本工具导出的格式，按兼容模式解析`)
  } else if (!kind) {
    warnings.push('清单缺少 kind 字段，按兼容模式解析')
  }

  const plugins: ManifestEntry[] = []
  const seen = new Set<string>()
  let dropped = 0
  let deduped = 0

  for (const item of pluginsRaw) {
    const entry = normalizeEntry(item)
    if (!entry) {
      dropped++
      continue
    }
    if (seen.has(entry.name)) {
      deduped++
      continue
    }
    seen.add(entry.name)
    plugins.push(entry)
  }

  if (dropped > 0) warnings.push(`清单里有 ${dropped} 条插件名或安装来源无效，已跳过`)
  if (deduped > 0) warnings.push(`清单里有 ${deduped} 条重复的包名，已只保留第一条`)
  if (plugins.length === 0) warnings.push('清单里没有可用的插件条目')

  const file: ManifestFile = {
    kind: MANIFEST_KIND,
    version: MANIFEST_VERSION,
    exportedAt: nonEmpty(o['exportedAt']) ?? '',
    dshVersion: nonEmpty(o['dshVersion']),
    profile: nonEmpty(o['profile']) ?? '',
    plugins
  }

  return { ok: true, file, error: null, warnings }
}

/* ------------------------------------------------------------------ *
 * specsOf
 * ------------------------------------------------------------------ */

/** 保留依赖名称与原始版本约束，包括 npm 别名和带名称的远程依赖。 */
function installSpec({ name, spec }: ManifestEntry): string {
  return spec === name ? name : `${name}@${spec}`
}

/** pnpm add 会按实际版本改写 npm 范围，因此同步恢复清单规格和两份锁文件中的 specifier。 */
export function restoreNpmSpecs(profileDir: string, entries: ManifestEntry[]): WriteResult {
  const profile = readProfilePkg(profileDir)
  const dependencies = profile?.dependencies
  if (!dependencies) return { ok: true, error: null }

  const needed = entries.filter(({ name, spec, sourceKind }) =>
    sourceKind === 'npm' && spec !== name && Object.hasOwn(dependencies, name) && dependencies[name] !== spec
  )
  if (!needed.length) return { ok: true, error: null }

  const lockfiles = [join(profileDir, 'pnpm-lock.yaml'), join(profileDir, 'node_modules', '.pnpm', 'lock.yaml')]
  const modified: Array<{ path: string; before: string; after: string }> = []
  const written: typeof modified = []
  const write = (path: string, content: string): void => {
    const temp = `${path}.${process.pid}.tmp`
    try {
      writeFileSync(temp, content, 'utf8')
      renameSync(temp, path)
    } finally {
      rmSync(temp, { force: true })
    }
  }
  try {
    for (const path of lockfiles) {
      if (!existsSync(path)) continue
      const before = readFileSync(path, 'utf8')
      const document = parseDocument(before)
      if (document.errors.length) throw new Error(`解析锁文件失败：${path}`)
      for (const { name, spec } of needed) {
        const key = ['importers', '.', 'dependencies', name, 'specifier']
        if (document.getIn(key) !== dependencies[name]) {
          throw new Error(`${name} 在锁文件中的安装规格与 package.json 不一致：${path}`)
        }
        document.setIn(key, spec)
      }
      modified.push({ path, before, after: document.toString({ lineWidth: 0 }) })
    }

    for (const change of modified) {
      write(change.path, change.after)
      written.push(change)
    }
    for (const { name, spec } of needed) dependencies[name] = spec
    const result = writeProfilePkg(profileDir, profile)
    if (!result.ok) throw new Error(result.error ?? '写入 package.json 失败')
    return result
  } catch (error) {
    let rollbackError: string | null = null
    for (const change of written.reverse()) {
      try { write(change.path, change.before) } catch (err) { rollbackError = textOf(err) }
    }
    return { ok: false, error: [textOf(error), rollbackError && `锁文件恢复失败：${rollbackError}`].filter(Boolean).join('；') }
  }
}

/* ------------------------------------------------------------------ *
 * saveToFile
 * ------------------------------------------------------------------ */

/**
 * 弹另存为对话框并落盘。
 * 取消 / 失败都返回 ok:false + 中文原因，不抛。
 */
export async function saveToFile(
  win: import('electron').BrowserWindow,
  profile: string
): Promise<ManifestExportResult> {
  const built = await build(profile)

  if (!built.ok || !built.file || built.file.plugins.length === 0) {
    return {
      ok: false,
      path: null,
      count: 0,
      /* 一个都没写进文件，但被跳过的本地来源仍要说出来，否则只会看到一个没头没尾的报错 */
      skipped: built.skipped,
      error: built.error ?? (built.skipped.length > 0
        ? `这个 profile 里只有本地路径来源的插件（${built.skipped.join('、')}），换台机器装不上，没有可导出的条目`
        : '当前 profile 没有可导出的第三方插件')
    }
  }

  let filePath: string | null = null
  try {
    const picked = await dialog.showSaveDialog(win, {
      title: '导出插件清单',
      defaultPath: defaultFileName(profile),
      filters: [{ name: 'JSON 清单', extensions: ['json'] }]
    })
    if (picked.canceled || !picked.filePath) {
      return { ok: false, path: null, count: 0, skipped: built.skipped, error: '已取消' }
    }
    filePath = picked.filePath
  } catch (err) {
    return { ok: false, path: null, count: 0, skipped: built.skipped, error: `打开保存对话框失败：${textOf(err)}` }
  }

  try {
    writeFileSync(filePath, built.json, 'utf8')
  } catch (err) {
    return { ok: false, path: null, count: 0, skipped: built.skipped, error: `写清单文件失败：${textOf(err)}` }
  }

  return { ok: true, path: filePath, count: built.count, skipped: built.skipped, error: null }
}

/* ------------------------------------------------------------------ *
 * preview
 * ------------------------------------------------------------------ */

function emptyPreview(profile: string, error: string): ManifestPreview {
  return {
    ok: false,
    profile,
    total: 0,
    present: [],
    missing: [],
    specs: [],
    differences: [],
    recovery: [],
    warnings: [],
    error
  }
}

/**
 * 导入前预览：这份清单里哪些已经装了、哪些缺、以及要给 pnpm 什么 spec。
 * 只读，绝不改 profile。
 */
export async function preview(profile: string, text: string, profileDir?: string): Promise<ManifestPreview> {
  const parsed = parse(text)
  if (!parsed.ok || !parsed.file) {
    return emptyPreview(profile, parsed.error ?? '清单解析失败')
  }

  const target = String(profile ?? '')
  const file = parsed.file
  const warnings = parsed.warnings.slice()

  // 只读。即使同名包有差异，也不自动覆盖用户已安装的版本或加载设置。
  const installed = new Map<string, PluginRecord>()
  try {
    const rows = profileDir === undefined
      ? await inventory.listPlugins(target, { strict: true })
      : await inventory.listPluginsAtDirectory(target, profileDir, { strict: true })
    for (const rec of rows) {
      if (rec.installed && rec.name) installed.set(rec.name, rec)
    }
  } catch (error) {
    return emptyPreview(target, `无法读取当前配置的已装插件：${textOf(error)}`)
  }

  const requiredByLoaded = new Set<string>()
  for (const record of installed.values()) {
    if (!record.inBundles || record.disabled || record.disabledInPatch) continue
    for (const name of record.declaredDependencies ?? []) {
      if (name !== record.name) requiredByLoaded.add(name)
    }
  }

  const present: string[] = []
  const missing: ManifestEntry[] = []
  const differences: ManifestDifference[] = []
  const recovery: ManifestPreview['recovery'] = []
  const points = new Map(readRollbackPoints(env.getProfileDir(target)).map((point) => [point.name, point]))
  for (const e of file.plugins) {
    const current = installed.get(e.name)
    if (!current) {
      missing.push(e)
      continue
    }
    present.push(e.name)
    const difference = describeManifestDifference(e, current)
    if (difference) {
      if (requiredByLoaded.has(e.name)) difference.removeFromLoadToken = null
      differences.push(difference)
    }
    const point = points.get(current.name)
    if (point && current.version && matchesRollbackPoint(point, current)) {
      recovery.push({ name: current.name, currentVersion: current.version, previousVersion: point.version })
    }
  }

  const specs = missing.map(installSpec)

  /* 人话警告 */
  const localCount = missing.filter((e) => LOCAL_SOURCE_KINDS.has(e.sourceKind)).length
  if (localCount > 0) {
    warnings.push(
      `清单里有 ${localCount} 个本地路径来源的包（link: / file:），换台机器装不上，除非那些路径也存在`
    )
  }

  const gitCount = missing.filter((e) => e.sourceKind === 'git').length
  if (gitCount > 0) {
    warnings.push(`清单里有 ${gitCount} 个 git 来源的包，安装时需要能访问 GitHub`)
  }

  if (file.profile && file.profile !== target) {
    warnings.push(`这份清单是从 ${file.profile} 导出的，当前是 ${target}`)
  }

  return {
    ok: true,
    profile: target,
    total: file.plugins.length,
    present,
    missing,
    specs,
    differences,
    recovery,
    warnings,
    error: null
  }
}

