import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PluginRecord } from '../../shared/types'

const MAX_POINTS = 500
const MAX_BYTES = 512 * 1024
const NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const VERSION_SPEC = /^[~^]?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
export const ROLLBACK_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/

export interface RollbackPoint {
  id: string
  name: string
  version: string
  installedVersion: string
  installedSpec: string
  disabled: boolean
  bundlePosition: number
  installedInBundles?: boolean
  batchId?: string
  savedAt?: number
  previous: string | null
  next: string | null
}

function validString(value: unknown, pattern: RegExp, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && pattern.test(value)
}

function isPoint(value: unknown): value is RollbackPoint {
  if (typeof value !== 'object' || value === null) return false
  const p = value as Record<string, unknown>
  return validString(p.id, ROLLBACK_ID, 36) && validString(p.name, NAME, 214) &&
    validString(p.version, EXACT, 128) && validString(p.installedVersion, EXACT, 128) &&
    p.version !== p.installedVersion && validString(p.installedSpec, VERSION_SPEC, 129) &&
    typeof p.disabled === 'boolean' && typeof p.bundlePosition === 'number' &&
    Number.isSafeInteger(p.bundlePosition) && p.bundlePosition >= -1 &&
    (p.installedInBundles === undefined || typeof p.installedInBundles === 'boolean') &&
    ((p.batchId === undefined && p.savedAt === undefined) ||
      (validString(p.batchId, ROLLBACK_ID, 36) && typeof p.savedAt === 'number' &&
        Number.isSafeInteger(p.savedAt) && p.savedAt > 0 && p.savedAt <= 8_640_000_000_000_000)) &&
    (p.previous === null || validString(p.previous, NAME, 214)) &&
    (p.next === null || validString(p.next, NAME, 214))
}

function rollbackDirectory(profileDir: string): string {
  const dir = join(profileDir, '.dsh-console')
  try {
    if (!lstatSync(dir).isDirectory()) throw Error('回退记录目录不是普通目录')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  return dir
}

export function readRollbackPoints(profileDir: string): RollbackPoint[] {
  try {
    const file = join(rollbackDirectory(profileDir), 'rollback.json')
    const entry = lstatSync(file)
    if (!entry.isFile() || entry.size > MAX_BYTES) return []
    const doc: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof doc !== 'object' || !doc || !('version' in doc) || doc.version !== 1 ||
        !('points' in doc) || !Array.isArray(doc.points)) return []
    return doc.points.slice(0, MAX_POINTS).filter(isPoint)
  } catch {
    return []
  }
}

export function saveRollbackPoints(profileDir: string, entries: readonly RollbackPoint[]): void {
  const dir = rollbackDirectory(profileDir)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'rollback.json')
  const temp = join(dir, `rollback-${randomUUID()}.tmp`)
  const prefix = '{"version":1,"points":['
  const suffix = ']}'
  const rows: string[] = []
  let bytes = Buffer.byteLength(prefix + suffix)
  for (const point of entries.slice(0, MAX_POINTS)) {
    const row = JSON.stringify(point)
    bytes += Buffer.byteLength(row) + (rows.length ? 1 : 0)
    if (bytes > MAX_BYTES) break
    rows.push(row)
  }
  try {
    writeFileSync(temp, prefix + rows.join(',') + suffix, { flag: 'wx' })
    renameSync(temp, file)
  } finally {
    rmSync(temp, { force: true })
  }
}

type Candidate = Pick<PluginRecord, 'name' | 'version' | 'spec' | 'installed' | 'builtin' | 'sourceKind' | 'disabled' | 'disabledInPatch' | 'inBundles'>

function isDirectNpm(record: Candidate): boolean {
  return record.installed && !record.builtin && !record.disabledInPatch && record.sourceKind === 'npm' &&
    validString(record.name, NAME, 214) && validString(record.version, EXACT, 128) &&
    validString(record.spec, VERSION_SPEC, 129)
}

export function rollbackPoint(before: Candidate, after: Candidate, bundles: readonly string[]): RollbackPoint | null {
  if (!isDirectNpm(before) || !isDirectNpm(after) || before.name !== after.name ||
      !before.version || !after.version || before.version === after.version) return null
  const bundlePosition = bundles.indexOf(before.name)
  if (bundlePosition !== bundles.lastIndexOf(before.name)) return null
  const neighbor = (index: number) => validString(bundles[index], NAME, 214) ? bundles[index] : null
  return {
    id: randomUUID(), name: before.name, version: before.version, installedVersion: after.version,
    installedSpec: after.spec, disabled: after.disabled, bundlePosition, installedInBundles: after.inBundles,
    previous: bundlePosition > 0 ? neighbor(bundlePosition - 1) : null,
    next: bundlePosition >= 0 ? neighbor(bundlePosition + 1) : null
  }
}

export function rollbackBatch(
  updates: readonly { before: Candidate; after: Candidate }[], bundles: readonly string[]
): RollbackPoint[] {
  const batchId = randomUUID()
  const savedAt = Date.now()
  return updates.flatMap(({ before, after }) => {
    const point = rollbackPoint(before, after, bundles)
    return point ? [{ ...point, batchId, savedAt }] : []
  })
}

export function matchesRollbackPoint(point: RollbackPoint, current: Candidate): boolean {
  return isDirectNpm(current) && current.name === point.name && current.version === point.installedVersion &&
    current.spec === point.installedSpec && current.disabled === point.disabled &&
    current.inBundles === (point.installedInBundles ?? (point.bundlePosition >= 0))
}

export function restoreBundlePosition(current: readonly string[], point: RollbackPoint): string[] {
  const result = current.filter((name) => name !== point.name)
  if (point.bundlePosition < 0) return result
  const after = point.next === null ? -1 : result.indexOf(point.next)
  const before = point.previous === null ? -1 : result.indexOf(point.previous)
  const at = after >= 0 ? after : before >= 0 ? before + 1 : Math.min(point.bundlePosition, result.length)
  result.splice(at, 0, point.name)
  return result
}

interface RestoreRuntime {
  readState: () => { target: Candidate | undefined; bundles: string[]; dependencies: Record<string, unknown>; versions: ReadonlyMap<string, string | null> }
  backup: () => boolean
  install: (spec: string) => Promise<{ ok: boolean; detail?: string }>
  writeBundles: (next: string[]) => boolean
}

export async function executeRollback(point: RollbackPoint, runtime: RestoreRuntime): Promise<{
  ok: boolean; changed: boolean; actual: string | null; bundlesChanged: boolean; message: string
}> {
  const before = runtime.readState()
  const fail = (message: string, actual = before.target?.version ?? null, changed = false, bundlesChanged = false) =>
    ({ ok: false, changed, actual, bundlesChanged, message })
  if (!before.target || !matchesRollbackPoint(point, before.target) ||
      before.dependencies[point.name] !== point.installedSpec ||
      before.bundles.indexOf(point.name) !== before.bundles.lastIndexOf(point.name) ||
      before.bundles.includes(point.name) !== before.target.inBundles) {
    return fail('此回退点已过期或插件状态已改变，未执行回退')
  }
  // pnpm add can also reconcile an unrelated exact dependency after a partial update.
  const drifted = Object.entries(before.dependencies).find(([name, spec]) =>
    name !== point.name && typeof spec === 'string' && EXACT.test(spec) && before.versions.get(name) !== spec)
  if (drifted) {
    return fail(`${drifted[0]} 的依赖声明与实际安装版本不一致。请先处理该依赖，再回退`)
  }
  if (!runtime.backup()) return fail('未能备份当前配置，未执行回退')

  const run = await runtime.install(`${point.name}@${point.version}`)
  const after = runtime.readState()
  const actual = after.target?.version ?? null
  const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((name, i) => name === b[i])
  const manifestChanged = after.target?.spec !== before.target.spec
  const versionChanged = actual !== before.target.version
  const bundlesChanged = !sameList(after.bundles, before.bundles)
  if (!run.ok || actual !== point.version || after.target?.spec !== point.version ||
      after.dependencies[point.name] !== point.version || !after.target.installed || after.target.disabledInPatch) {
    return fail(run.detail || '未能核实目标版本和安装状态，请查看运行日志', actual, manifestChanged || versionChanged, bundlesChanged)
  }

  // Keep every other entry in its pre-rollback order; only A uses the older checkpoint.
  const restored = restoreBundlePosition(before.bundles, point)
  if (!sameList(after.bundles, restored) && !runtime.writeBundles(restored)) {
    return fail('旧版本已安装，但未能恢复加载列表，请查看运行日志', actual, true, bundlesChanged)
  }
  const verified = runtime.readState()
  const moved = !sameList(before.bundles, verified.bundles)
  if (verified.dependencies[point.name] !== point.version) {
    return fail('回退后的依赖声明未通过核对，请检查当前配置', actual, true, moved)
  }
  if (!sameList(verified.bundles, restored)) {
    return fail('旧版本已安装，但加载顺序未通过核对，请查看运行日志', actual, true, moved)
  }
  const others = new Set([...Object.keys(before.dependencies), ...Object.keys(verified.dependencies)])
  others.delete(point.name)
  for (const name of others) {
    if (before.dependencies[name] !== verified.dependencies[name] || before.versions.get(name) !== verified.versions.get(name)) {
      return fail('旧版本已安装，但检测到其他直接依赖的配置或版本有变化，请检查运行日志', actual, true, moved)
    }
  }
  return {
    ok: true, changed: true, bundlesChanged: moved, actual,
    message: `已将 ${point.name} 回退到 ${point.version}；重启 DSH 后加载`
  }
}
