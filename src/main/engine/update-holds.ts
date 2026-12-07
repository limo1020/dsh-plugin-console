import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const LIMIT = 1000
const MAX_BYTES = 256 * 1024
const NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i
const valid = (value: unknown): value is string => typeof value === 'string' && value.length <= 214 && NAME.test(value)
const missing = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'

function holdDirectory(profileDir: string): string {
  const dir = join(profileDir, '.dsh-console')
  try {
    if (!lstatSync(dir).isDirectory()) throw Error('批量更新锁定目录不是普通目录')
  } catch (error) {
    if (!missing(error)) throw error
  }
  return dir
}

/** An unreadable or invalid file must block batch updating rather than silently dropping holds. */
export function readUpdateHolds(profileDir: string): ReadonlySet<string> {
  try {
    const file = join(holdDirectory(profileDir), 'update-holds.json')
    const entry = lstatSync(file)
    if (!entry.isFile() || entry.size > MAX_BYTES) throw Error('不支持的批量更新锁定文件')
    const doc: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (!doc || typeof doc !== 'object' || !('version' in doc) || doc.version !== 1 ||
        !('names' in doc) || !Array.isArray(doc.names) || doc.names.length > LIMIT || !doc.names.every(valid)) {
      throw Error('无效的批量更新锁定文件')
    }
    return new Set<string>(doc.names)
  } catch (error) {
    if (missing(error)) return new Set()
    throw new Error('无法读取此配置的批量更新锁定记录，未执行批量更新。', { cause: error })
  }
}

/** Caller holds the profile operation lock. This sidecar never modifies package.json. */
export function setUpdateHold(profileDir: string, name: string, held: boolean): void {
  if (!valid(name)) throw Error('无效的插件名')
  const names = new Set(readUpdateHolds(profileDir))
  if (names.has(name) === held) return
  if (held) names.add(name)
  else names.delete(name)
  if (names.size > LIMIT) throw Error('锁定记录已达上限，请先解除其他插件的锁定')
  const dir = holdDirectory(profileDir)
  mkdirSync(dir, { recursive: true })
  const tmp = join(dir, `update-holds-${randomUUID()}.tmp`)
  try {
    writeFileSync(tmp, JSON.stringify({ version: 1, names: [...names].sort() }), { flag: 'wx' })
    renameSync(tmp, join(dir, 'update-holds.json'))
  } finally {
    rmSync(tmp, { force: true })
  }
}
