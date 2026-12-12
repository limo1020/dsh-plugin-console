/** Profile 清单：先备份，再通过同目录临时文件原子替换。 */
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface WriteResult {
  ok: boolean
  error: string | null
  changed?: boolean
}

const PKG = 'package.json'

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function readProfilePkg(profileDir: string): any | null {
  try {
    const pkg = JSON.parse(readFileSync(join(profileDir, PKG), 'utf8').replace(/^\uFEFF/, ''))
    return isObject(pkg) ? pkg : null
  } catch {
    return null
  }
}

export function getBundles(profileDir: string): string[] {
  const names = readProfilePkg(profileDir)?.dsh?.profile?.bundles
  return Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string') : []
}

export function hasDependency(profileDir: string, name: string): boolean {
  const deps = readProfilePkg(profileDir)?.dependencies
  return isObject(deps) && Object.hasOwn(deps, name)
}

export function backupProfilePkg(profileDir: string): string | null {
  try {
    const dir = join(profileDir, '.dsh-console', 'backup')
    const file = join(profileDir, PKG)
    if (!existsSync(file)) return null
    mkdirSync(dir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace(/Z$/, '')
    const target = join(dir, `${PKG}.${stamp}.${randomUUID()}.json`)
    copyFileSync(file, target)
    return target
  } catch {
    return null
  }
}

export function writeProfilePkg(profileDir: string, json: unknown): WriteResult {
  const file = join(profileDir, PKG)
  const tmp = `${file}.tmp`
  if (!backupProfilePkg(profileDir)) return { ok: false, error: '无法备份 package.json，未修改配置' }
  try {
    writeFileSync(tmp, JSON.stringify(json, null, 2) + '\n', 'utf8')
    renameSync(tmp, file)
    return { ok: true, error: null, changed: true }
  } catch (err) {
    try { unlinkSync(tmp) } catch { /* 保留原错误 */ }
    return { ok: false, error: `写入失败：${err instanceof Error ? err.message : String(err)}` }
  }
}

/** JSON.parse 已经给了独立快照；一次编辑只解析、备份、写入各一次。 */
export function editBundles(
  profileDir: string, edit: (current: readonly string[], deps: Readonly<Record<string, unknown>>) => string[]
): WriteResult {
  const pkg = readProfilePkg(profileDir)
  if (!pkg) return { ok: false, error: `读不到 profile 的 package.json：${join(profileDir, PKG)}` }
  const profile = pkg.dsh?.profile
  const current = profile?.bundles ?? []
  if ((pkg.dsh != null && !isObject(pkg.dsh)) || (profile != null && !isObject(profile)) ||
      !Array.isArray(current) || current.some((n) => typeof n !== 'string')) {
    return { ok: false, error: '加载列表格式异常，未修改配置' }
  }
  const next = edit(current, isObject(pkg.dependencies) ? pkg.dependencies : {})
  if (current.length === next.length && next.every((n, i) => n === current[i])) {
    return { ok: true, error: null, changed: false }
  }
  pkg.dsh ??= {}
  pkg.dsh.profile ??= {}
  pkg.dsh.profile.bundles = next
  return writeProfilePkg(profileDir, pkg)
}

export function setBundles(profileDir: string, list: string[]): WriteResult {
  return editBundles(profileDir, () => list)
}

/** 用含停用项的完整顺序计算位置。若按每次移除后的下标记账，连续移出 A、B 会都记成 0。 */
export function planToggle(
  bundles: readonly string[], deps: Readonly<Record<string, unknown>>,
  disabled: Record<string, number | null>, names: ReadonlySet<string>, enable: boolean
) {
  const visible = new Set(bundles)
  const dormant = Object.keys(disabled)
    .filter((name) => !visible.has(name) && (disabled[name] ?? -1) >= 0)
    .sort((a, b) => disabled[a]! - disabled[b]!)
  const order: string[] = []
  let i = 0
  for (const name of dormant) {
    while (i < bundles.length && order.length < disabled[name]!) order.push(bundles[i++]!)
    order.push(name)
  }
  while (i < bundles.length) order.push(bundles[i++]!)

  const slots = new Map<string, number>()
  for (const [index, name] of order.entries()) {
    if (names.has(name) && slots.has(name)) throw Error(`加载列表中 ${name} 重复，未修改配置`)
    slots.set(name, index)
  }
  const changes: string[] = []
  let stateChanged = false
  for (const name of names) {
    if (!visible.has(name) && !Object.hasOwn(deps, name) && !Object.hasOwn(disabled, name)) {
      throw Error(`${name} 已不在配置中，请刷新后再试`)
    }
    if (visible.has(name) !== enable) changes.push(name)
    if (enable) {
      if (!slots.has(name)) order.push(name)
      visible.add(name)
      if (!Object.hasOwn(disabled, name)) continue
      delete disabled[name]
    } else {
      if (!visible.delete(name) && Object.hasOwn(disabled, name)) continue
      disabled[name] = slots.get(name) ?? null
    }
    stateChanged = true
  }
  return { bundles: order.filter((name) => visible.has(name)), changes, stateChanged }
}
