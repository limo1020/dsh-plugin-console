import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync,
  realpathSync, renameSync, rmSync, statSync, writeFileSync
} from 'node:fs'
import { join } from 'node:path'

const DIRECTORY = 'startup-baselines'
const MAX_PROFILES = 50
const MAX_PLUGINS = 5_000
const MAX_CONFIG_BYTES = 4 * 1024 * 1024
const MAX_BASELINE_BYTES = 2 * 1024 * 1024
const CONFIG_FILES = ['package.json', 'cordis.patch.yml', '.dsh-console/state.json'] as const
const HASH = /^[a-f0-9]{64}$/
const NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i

export interface StartupSourceRow {
  name: string
  version: string | null
  installed: boolean
  inBundles: boolean
  disabled: boolean
  disabledInPatch: boolean
}

export interface StartupPluginState {
  name: string
  version: string | null
  enabled: boolean
}

export interface StartupSnapshot {
  profileKey: string
  configurationScope: 1 | 2
  configurationFingerprint: string
  fingerprint: string
  plugins: StartupPluginState[]
}

export interface StartupEvidence {
  kind: 'manual' | 'verified'
  observedAt: number
  snapshotFingerprint: string
}

export interface StartupBaseline extends StartupSnapshot {
  evidence: StartupEvidence
}

export interface StartupDifference {
  name: string
  before: StartupPluginState | null
  after: StartupPluginState | null
  kind: 'added' | 'removed' | 'changed'
  versionChanged: boolean
  enabledChanged: boolean
}

const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')

function bindDirectory(profileDir: string): { canonicalDir: string; key: string } {
  const canonicalDir = realpathSync(profileDir)
  if (!statSync(canonicalDir).isDirectory()) throw new Error('配置路径不是目录')
  const key = digest(process.platform === 'win32' ? canonicalDir.toLowerCase() : canonicalDir)
  return { canonicalDir, key }
}

/** Do not quietly accept a truncated file or read an unbounded input. */
function readBounded(file: string, max: number): Buffer {
  if (!statSync(file).isFile()) throw new Error('启动基线文件类型不受支持')
  const fd = openSync(file, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NONBLOCK))
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > max) throw new Error('启动基线文件类型或大小不受支持')
    const content = Buffer.alloc(stat.size + 1)
    let used = 0
    while (used < content.length) {
      const length = readSync(fd, content, used, content.length - used, used)
      if (!length) break
      used += length
    }
    if (used !== stat.size) throw new Error('配置在读取期间发生了变化，请重试')
    return content.subarray(0, used)
  } finally {
    closeSync(fd)
  }
}

function configurationFingerprint(canonicalDir: string, canonicalHome: string): string {
  const readEntry = (file: string, optional: boolean) => {
    try {
      return digest(readBounded(file, MAX_CONFIG_BYTES))
    } catch (error) {
      if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }
  const entries = CONFIG_FILES.map((name, index) => [name, readEntry(join(canonicalDir, name), index > 0)])
  const homeKey = digest(process.platform === 'win32' ? canonicalHome.toLowerCase() : canonicalHome)
  return digest(JSON.stringify([entries, homeKey, readEntry(join(canonicalHome, 'cordis.patch.yml'), true)]))
}

function validatePlugin(value: unknown): StartupPluginState {
  if (!value || typeof value !== 'object') throw new Error('启动插件条目格式无效')
  const item = value as Partial<StartupPluginState>
  if (typeof item.name !== 'string' || item.name.length > 214 || !NAME.test(item.name) ||
      typeof item.enabled !== 'boolean' ||
      (item.version !== null && (typeof item.version !== 'string' || item.version.length > 128 || /[\u0000-\u001f\u007f]/.test(item.version)))) {
    throw new Error('启动插件条目的名称、版本或加载状态无效')
  }
  return { name: item.name, version: item.version, enabled: item.enabled }
}

function validatePlugins(value: unknown): StartupPluginState[] {
  if (!Array.isArray(value) || value.length > MAX_PLUGINS) throw new Error('启动快照中的插件范围超限或无效')
  const items = value.map(validatePlugin).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  for (let i = 1; i < items.length; i++) {
    if (items[i]?.name === items[i - 1]?.name) throw new Error('启动快照中有重复的插件名')
  }
  return items
}

function fingerprint(profileKey: string, config: string, plugins: StartupPluginState[]): string {
  return digest(JSON.stringify([profileKey, config, plugins]))
}

export async function captureStartupSnapshot(
  profileDir: string,
  dshHome: string,
  readRows: (canonicalDir: string) => Promise<readonly StartupSourceRow[]>
): Promise<StartupSnapshot> {
  const { canonicalDir, key: profileKey } = bindDirectory(profileDir)
  const { canonicalDir: canonicalHome } = bindDirectory(dshHome)
  const config = configurationFingerprint(canonicalDir, canonicalHome)
  const rows = await readRows(canonicalDir)
  const plugins = validatePlugins(rows.filter((row) => row.installed).map((row) => ({
    name: row.name,
    version: row.version,
    enabled: row.inBundles && !row.disabled && !row.disabledInPatch
  })))
  if (bindDirectory(profileDir).key !== profileKey || bindDirectory(dshHome).canonicalDir !== canonicalHome ||
      config !== configurationFingerprint(canonicalDir, canonicalHome)) {
    throw new Error('读取启动快照期间配置已经变化，请刷新后重试')
  }
  return { profileKey, configurationScope: 2, configurationFingerprint: config, plugins, fingerprint: fingerprint(profileKey, config, plugins) }
}

function validateEvidence(value: unknown, expected: string): StartupEvidence {
  if (!value || typeof value !== 'object') throw new Error('缺少与此快照对应的启动成功证据')
  const item = value as Partial<StartupEvidence>
  if ((item.kind !== 'manual' && item.kind !== 'verified') ||
      typeof item.observedAt !== 'number' || !Number.isSafeInteger(item.observedAt) ||
      item.observedAt <= 0 || item.observedAt > Date.now() + 5 * 60_000 ||
      item.snapshotFingerprint !== expected) {
    throw new Error('启动成功证据和当前快照不匹配')
  }
  return { kind: item.kind, observedAt: item.observedAt, snapshotFingerprint: expected }
}

function readBaseline(file: string, profileKey: string): StartupBaseline | null {
  let raw: string
  try {
    if (!lstatSync(file).isFile()) throw new Error('启动基线文件不是普通文件')
    raw = readBounded(file, MAX_BASELINE_BYTES).toString('utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  const stored = JSON.parse(raw) as (Partial<StartupBaseline> & { schema?: number }) | null
  if (!stored || (stored.schema !== 1 && stored.schema !== 2) || stored.profileKey !== profileKey ||
      typeof stored.configurationFingerprint !== 'string' || !HASH.test(stored.configurationFingerprint)) {
    throw new Error('启动基线格式无效或不属于当前实际配置目录')
  }
  const plugins = validatePlugins(stored.plugins)
  const config = stored.configurationFingerprint
  const stamped = fingerprint(profileKey, config, plugins)
  if (stored.fingerprint !== stamped) throw new Error('启动基线完整性无法确认')
  return { profileKey, plugins, configurationScope: stored.schema, configurationFingerprint: config, fingerprint: stamped,
    evidence: validateEvidence(stored.evidence, stamped) }
}

export function getStartupBaseline(userData: string, profileDir: string): StartupBaseline | null {
  const { key } = bindDirectory(profileDir)
  return readBaseline(join(userData, DIRECTORY, `${key}.json`), key)
}

function pruneBaselines(dir: string, keepName: string): void {
  try {
    const entries = readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      if (!entry.isFile() || entry.name === keepName || !/^[a-f0-9]{64}\.json$/.test(entry.name)) return []
      const file = join(dir, entry.name)
      try { return [{ file, time: lstatSync(file).mtimeMs }] } catch { return [] }
    }).sort((a, b) => b.time - a.time)
    for (const entry of entries.slice(MAX_PROFILES - 1)) {
      try { rmSync(entry.file, { force: true }) } catch { /* retain on cleanup failure */ }
    }
  } catch { /* a saved baseline does not fail because optional cleanup fails */ }
}

/** Call only for a separately confirmed startup; never treat process presence as success. */
export function saveSuccessfulStartupBaseline(
  userData: string, profileDir: string, dshHome: string, snapshot: StartupSnapshot, evidence: StartupEvidence
): StartupBaseline {
  const { canonicalDir, key: profileKey } = bindDirectory(profileDir)
  const plugins = validatePlugins(snapshot.plugins)
  const { canonicalDir: canonicalHome } = bindDirectory(dshHome)
  const config = configurationFingerprint(canonicalDir, canonicalHome)
  const stamped = fingerprint(profileKey, config, plugins)
  if (snapshot.configurationScope !== 2 || snapshot.profileKey !== profileKey || snapshot.configurationFingerprint !== config || snapshot.fingerprint !== stamped) {
    throw new Error('配置目录或内容已经变化，未保存启动基线')
  }
  const checkedEvidence = validateEvidence(evidence, stamped)
  const dir = join(userData, DIRECTORY)
  const name = `${profileKey}.json`
  const file = join(dir, name)
  const previous = readBaseline(file, profileKey)
  if (previous && previous.evidence.observedAt > checkedEvidence.observedAt) {
    throw new Error('已有更新的成功启动基线，未保存较早记录')
  }
  const baseline: StartupBaseline = {
    profileKey, configurationScope: 2, configurationFingerprint: config, fingerprint: stamped, plugins, evidence: checkedEvidence
  }
  const json = JSON.stringify({ schema: 2, ...baseline })
  if (Buffer.byteLength(json) > MAX_BASELINE_BYTES) throw new Error('启动快照文件超限')
  mkdirSync(dir, { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, json, { encoding: 'utf8', flag: 'wx', mode: 0o600, flush: true })
    renameSync(temporary, file)
  } finally {
    try { rmSync(temporary, { force: true }) } catch { /* keep the original save result */ }
  }
  pruneBaselines(dir, name)
  return baseline
}

/** Null is distinct from unchanged: older records did not cover the DSH home patch. */
export function startupConfigurationChanged(baseline: StartupBaseline, current: StartupSnapshot): boolean | null {
  return baseline.configurationScope === current.configurationScope ?
    baseline.configurationFingerprint !== current.configurationFingerprint : null
}

export function compareStartupSnapshots(
  baseline: Pick<StartupBaseline, 'plugins'>, current: Pick<StartupSnapshot, 'plugins'>
): StartupDifference[] {
  const old = new Map(baseline.plugins.map((item) => [item.name, item]))
  const now = new Map(current.plugins.map((item) => [item.name, item]))
  const names = [...new Set([...old.keys(), ...now.keys()])].sort()
  return names.flatMap((name): StartupDifference[] => {
    const before = old.get(name) ?? null
    const after = now.get(name) ?? null
    const versionChanged = Boolean(before && after && before.version !== after.version)
    const enabledChanged = Boolean(before && after && before.enabled !== after.enabled)
    if (before && after && !versionChanged && !enabledChanged) return []
    return [{ name, before, after, kind: before ? after ? 'changed' : 'removed' : 'added', versionChanged, enabledChanged }]
  })
}
