import { createHash } from 'node:crypto'
import { MAX_STARTUP_EVIDENCE_BYTES, STARTUP_EVIDENCE_SCHEMA } from '../../shared/startup-evidence'
import type { StartupEvidence, StartupEvidencePlugin } from '../../shared/startup-evidence'

const PACKAGE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const PROFILE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/
const SESSION = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const MAX_ROWS = 1000
const MAX_DURATION_MS = 86_400_000

const invalid = (): StartupEvidence => ({ status: 'unavailable', reason: 'invalid' })
const record = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value))
const packageName = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 214 && PACKAGE.test(value)

function observedTime(value: unknown): number | null {
  if (typeof value !== 'string' || !ISO_TIME.test(value)) return null
  const stamp = Date.parse(value)
  return Number.isFinite(stamp) && new Date(stamp).toISOString() === value ? stamp : null
}

function externalEvidence(text: string): StartupEvidence {
  let input: unknown
  try { input = JSON.parse(text) } catch { return invalid() }
  if (!record(input) || input.schema !== STARTUP_EVIDENCE_SCHEMA || !record(input.session) ||
      !Array.isArray(input.plugins) || input.plugins.length > MAX_ROWS) return invalid()
  const { id, profile, observedAt, complete } = input.session
  const stamp = observedTime(observedAt)
  if (typeof id !== 'string' || !SESSION.test(id) || typeof profile !== 'string' || !PROFILE.test(profile) ||
      stamp === null || typeof complete !== 'boolean') return invalid()

  const plugins: StartupEvidencePlugin[] = []
  const seen = new Set<string>()
  for (const row of input.plugins) {
    if (!record(row) || !packageName(row.name) || seen.has(row.name) ||
        (row.status !== 'loaded' && row.status !== 'failed' && row.status !== 'unknown')) return invalid()
    const duration = row.durationMs
    if (duration != null && (typeof duration !== 'number' || !Number.isFinite(duration) ||
        duration < 0 || duration > MAX_DURATION_MS)) return invalid()
    seen.add(row.name)
    plugins.push({ name: row.name, status: row.status, durationMs: row.status === 'loaded' ? duration ?? null : null })
  }
  return { status: 'available', source: 'external-report',
    session: { id, profile, observedAt: stamp, complete }, plugins }
}

// Read the finite plugin rows of the CLI's inspected StartupCompositionDiagnostic.
// Ignore error messages, nested stacks, service values, source paths and config entirely.
function cliEvidence(text: string, filename?: string): StartupEvidence {
  const lines = text.split(/\r?\n/)
  if (!lines[0]?.startsWith('WARNING: Raw diagnostics may contain configuration or credential values from plugin errors.') ||
      lines[1] !== '' || lines[2] !== '{' || lines.at(-1) !== '' || lines.at(-2) !== '}') return invalid()
  const timestamp = /^  timestamp: '([^']+)',$/.exec(lines[3] ?? '')?.[1]
  const stamp = observedTime(timestamp)
  const profile = /^  profile: '([^']+)',$/.exec(lines[8] ?? '')?.[1]
  if (stamp === null || !profile || !PROFILE.test(profile) ||
      !/^  dshVersion: '[^']{1,100}',$/.test(lines[4] ?? '') ||
      !/^  nodeVersion: '[^']{1,100}',$/.test(lines[5] ?? '') ||
      !/^  platform: '[a-z0-9]+',$/.test(lines[6] ?? '') ||
      !/^  arch: '[a-z0-9]+',$/.test(lines[7] ?? '') ||
      !/^  error: /.test(lines[9] ?? '')) return invalid()
  const idMatch = /^startup-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z)-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.log$/i.exec(filename ?? '')
  if (idMatch && idMatch[1] !== timestamp?.replaceAll(':', '-')) return invalid()

  const evidence = new Map<string, StartupEvidencePlugin>()
  const observe = (name: string, status: StartupEvidencePlugin['status']) => {
    if (!packageName(name)) return
    const previous = evidence.get(name)
    evidence.set(name, { name, status: previous && previous.status !== status ? 'unknown' : status, durationMs: null })
  }
  const starts = lines.flatMap((line, index) => line === '    [composition]: {' ? [index] : [])
  if (starts.length > 1) return invalid()
  if (starts.length === 1) {
    let cursor = starts[0] + 1
    if (lines[cursor] === '      plugins: [') {
      cursor++
      let count = 0
      while (lines[cursor] === '        {') {
        if (++count > 256) return invalid()
        cursor++
        let name: string | undefined
        let state: string | undefined
        while (cursor < lines.length && lines[cursor].startsWith('          ')) {
          name ??= /^          module: '([^']+)',$/.exec(lines[cursor])?.[1]
          state ??= /^          state: '(disabled|active|pending|failed|disposed|loading|unloading)',$/.exec(lines[cursor])?.[1]
          cursor++
        }
        if (!/^        },?$/.test(lines[cursor] ?? '') || !name || !state) return invalid()
        cursor++
        const status = state === 'active' ? 'loaded' : state === 'failed' ? 'failed' : 'unknown'
        observe(name, status)
      }
      if (lines[cursor] !== `        [length]: ${count}` || lines[cursor + 1] !== '      ],') return invalid()
    } else if (lines[cursor] !== '      plugins: [ [length]: 0 ],') return invalid()
  } else {
    // Earlier CLI failure reports retained only inactive entries. An explicit failed
    // outcome is evidence; pending/absent entries cannot show an active plugin.
    const entries = lines.findIndex(line => line === '    [entries]: [')
    if (entries >= 0) {
      let cursor = entries + 1
      let count = 0
      while (lines[cursor] === '      {') {
        if (++count > MAX_ROWS) return invalid()
        cursor++
        let name: string | undefined
        let outcome: 'failed' | 'pending' | undefined
        let outcomeObject = false
        while (cursor < lines.length && lines[cursor].startsWith('        ')) {
          const line = lines[cursor++]
          name ??= /^        module: '([^']+)',$/.exec(line)?.[1]
          if (line === '        outcome: {') outcomeObject = true
          else if (line.startsWith('        }')) outcomeObject = false
          const kind = /^        outcome: \{ kind: '(failed|pending)'(?:,| })/.exec(line)?.[1] ??
            (outcomeObject ? /^          kind: '(failed|pending)'(?:,|$)/.exec(line)?.[1] : undefined)
          if (kind === 'failed' || kind === 'pending') outcome = kind
        }
        if (!/^      },?$/.test(lines[cursor] ?? '') || !name || !outcome) return invalid()
        cursor++
        observe(name, outcome === 'failed' ? 'failed' : 'unknown')
      }
      if (lines[cursor] !== `      [length]: ${count}` || !/^    \],?$/.test(lines[cursor + 1] ?? '')) return invalid()
    }
  }
  // A failure report describes historical observations before teardown, not startup readiness.
  return { status: 'available', source: 'dsh-startup-log',
    session: { id: idMatch?.[2] ?? createHash('sha256').update(text).digest('hex').slice(0, 24),
      profile, observedAt: stamp, complete: false },
    plugins: [...evidence.values()] }
}

export function parseStartupEvidence(text: string, expectedProfile?: string, filename?: string): StartupEvidence {
  if (Buffer.byteLength(text) > MAX_STARTUP_EVIDENCE_BYTES) return { status: 'unavailable', reason: 'too-large' }
  const normalized = text.replace(/^\uFEFF/, '')
  const result = normalized.trimStart().startsWith('{') ? externalEvidence(normalized) : cliEvidence(normalized, filename)
  if (result.status === 'available' && expectedProfile !== undefined && result.session.profile !== expectedProfile) {
    return { status: 'unavailable', reason: 'profile-mismatch' }
  }
  return result
}
