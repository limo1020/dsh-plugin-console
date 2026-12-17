// Runs only on the upgrade worker. No plugin is imported, evaluated or started.
import { lstatSync, opendirSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { PluginRecord } from '../../shared/types'
import { loadsAfterRestart, type UpgradeReport, type UpgradeTarget } from '../../shared/upgrade-check'
import { asObject } from './asset-metadata'
import { assessUpgrade, bundlePatch, type UpgradeInput } from './upgrade-check'
import { inspectCordis } from './upgrade-evidence'

export type UpgradeRow = Pick<PluginRecord, 'id' | 'name' | 'installed' | 'path' | 'version' |
  'inBundles' | 'disabled' | 'disabledInPatch' | 'bundleIndex'>
export interface UpgradeJob {
  profileDir: string
  home: string
  plugins: UpgradeRow[]
  target: UpgradeTarget
}

const MAX_FILE = 1024 * 1024
const CODE = /\.[cm]?[jt]sx?$/i
const CORDIS = /^cordis(?:\.patch)?\.ya?ml$/i
const EXCLUDE = /^(?:\.|node_modules$|__tests__$|tests?$|specs?$|docs?$|examples?$|fixtures?$|coverage$|vendor$)/i

function read(root: string, file: string) {
  const name = resolve(root, file)
  const stat = lstatSync(name)
  const rel = relative(root, realpathSync(name))
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep) || !stat.isFile()) throw Error('无效路径')
  if (stat.size > MAX_FILE) throw new RangeError('文件超过 1 MiB')
  return readFileSync(name, 'utf8').replace(/^\uFEFF/, '')
}

function collect(plugin: UpgradeRow): UpgradeInput {
  const input: UpgradeInput = { manifest: null, files: [], gaps: [] }
  if (!plugin.path) return { ...input, gaps: ['缺少安装路径'] }
  const root = realpathSync(plugin.path)
  try {
    input.manifest = asObject(JSON.parse(read(root, 'package.json')))
    if (!input.manifest) throw Error()
    if ((input.manifest.version ?? null) !== plugin.version) input.gaps.push('扫描时安装版本已变化，请刷新列表')
  } catch { input.gaps.push('package.json 缺失、无效或无法读取') }

  const seen = new Set<string>()
  let budget = 4 * MAX_FILE
  let entries = 0
  let limited = false
  function add(file: string, kind: 'code' | 'config') {
    const path = file.replaceAll('\\', '/').replace(/^\.\//, '')
    if (seen.has(path)) return
    if (seen.size >= 100 || budget <= 0) { limited = true; return }
    seen.add(path)
    if (!path || isAbsolute(path) || path.split('/').some(part => part === '..' || part === 'node_modules') || path.includes(':')) {
      input.gaps.push('声明的入口超出插件目录')
      return
    }
    try {
      const text = read(root, path)
      budget -= Buffer.byteLength(text)
      if (budget < 0) { limited = true; return }
      input.files.push({ path, text, kind })
    } catch (error) {
      input.gaps.push(path + (error instanceof RangeError ? ' 超过 1 MiB' : ' 缺失或无法安全读取'))
    }
  }
  const pkg = input.manifest
  const dsh = asObject(pkg?.dsh)
  const patch = bundlePatch(pkg)
  for (const file of Array.isArray(patch) ? patch : [patch]) {
    if (typeof file === 'string') add(file, 'config')
  }
  for (const entry of [pkg?.main, pkg?.module, dsh?.client, dsh?.server, dsh?.plugin]) {
    const file = typeof entry === 'string' ? entry : asObject(entry)?.entry
    if (typeof file === 'string' && CODE.test(file)) add(file, 'code')
  }
  // Check concrete runtime exports before the walk, so a missing entry cannot
  // look compatible just because an unrelated source file was readable.
  function checkExports(value: unknown, depth: number) {
    if (depth > 8) { limited = true; return }
    if (typeof value === 'string') {
      if (!value.includes('*') && CODE.test(value) && !/\.d\.[cm]?ts$/i.test(value)) add(value, 'code')
    } else if (value && typeof value === 'object') {
      for (const [condition, entry] of Object.entries(value)) {
        if (condition !== 'types') checkExports(entry, depth + 1)
      }
    }
  }
  checkExports(pkg?.exports, 0)

  function walk(folder: string, depth: number) {
    if (depth > 6) { limited = true; return }
    const dir = opendirSync(join(root, folder))
    try {
      for (let item; (item = dir.readSync());) {
        if (++entries > 1500 || seen.size >= 100 || budget <= 0) { limited = true; break }
        const name = item.name
        if (EXCLUDE.test(name)) continue
        const path = folder ? folder + '/' + name : name
        if (item.isSymbolicLink()) { input.gaps.push(path + ' 是链接，未跟随'); continue }
        if (item.isDirectory()) walk(path, depth + 1)
        else if (CORDIS.test(name)) add(path, 'config')
        else if (CODE.test(name) && !/\.(?:test|spec|d)\.[cm]?[jt]sx?$/i.test(name)) add(path, 'code')
      }
    } finally { dir.closeSync() }
  }
  try { walk('', 0) } catch { input.gaps.push('无法完整枚举插件目录') }
  if (limited) input.gaps.push('目录层级、条目数或代码量超出扫描上限')
  return input
}

function configurationNotes(home: string, profileDir: string) {
  const notes: string[] = []
  for (const [dir, label, file] of [
    [home, 'DSH_HOME', 'cordis.patch.yml'],
    [profileDir, '当前配置', 'cordis.yml'],
    [profileDir, '当前配置', 'cordis.patch.yml']
  ]) {
    const path = label + '/' + file
    try {
      const config = inspectCordis(path, read(realpathSync(dir), file))
      notes.push(...config.risks)
      if (config.needsAuth) notes.push(path + ' · 请确认已注入 ctx.deepseekAuth')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') notes.push(path + ' 无法读取或解析')
    }
  }
  return notes
}

export function scanUpgrade({ plugins, target, profileDir, home }: UpgradeJob): UpgradeReport {
  const byId: UpgradeReport['byId'] = {}
  const owners = new Map<string, string>()
  const installed = plugins.filter(p => p.installed).sort((a, b) =>
    (a.bundleIndex ?? Infinity) - (b.bundleIndex ?? Infinity))
  for (const plugin of installed) {
    try {
      const { verdict, ownedRows } = assessUpgrade(collect(plugin), target)
      byId[plugin.id] = verdict
      if (loadsAfterRestart(plugin)) {
        for (const name of ownedRows) if (!owners.has(name)) owners.set(name, plugin.name)
      }
    } catch {
      byId[plugin.id] = { status: 'unknown', reasons: ['无法完整读取或分析插件目录，请刷新后重试'] }
    }
  }
  for (const plugin of installed) {
    const owner = owners.get(plugin.name)
    if (!owner || owner === plugin.name) continue
    const verdict = byId[plugin.id]
    if (verdict.status === 'compatible') verdict.status = 'unknown'
    verdict.reasons.unshift('加载项由 ' + owner + ' 插入并声明依赖，0.3 可能使用该包的副本，需核对实际版本')
  }
  return { byId, configNotes: configurationNotes(home, profileDir) }
}
