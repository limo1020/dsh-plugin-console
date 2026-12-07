/** Outcome classification independent of pnpm, Electron and the filesystem. */
export interface CommandResult {
  code: number | null
  log: string
  timedOut: boolean
  incompatible: readonly unknown[]
}

export function exactVersion(value: string | null | undefined): string | null {
  const match = value?.trim().match(/^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/)
  return match?.[1] ?? null
}

export function isBuildWarning(run: CommandResult): boolean {
  return run.code !== 0 && !run.timedOut && run.incompatible.length === 0
    && /\bERR_PNPM_IGNORED_BUILDS\b/.test(run.log)
}

export function targetSatisfied(target: {
  present: boolean
  before: string | null
  after: string | null
  wanted?: string | null
  commandSucceeded: boolean
  buildWarning: boolean
  changedSource?: boolean
}): boolean {
  if (!target.present) return false
  const desired = exactVersion(target.wanted)
  if (desired && exactVersion(target.after) !== desired) return false
  if (target.commandSucceeded) return true
  return target.buildWarning && (Boolean(target.after && target.before !== target.after) || target.changedSource === true)
}

/** A failed batch can land a subset of its exact npm targets. Require a newly
 * observed version and a matching saved dependency, never mere presence. */
export function verifiedNpmBatchWrite(target: {
  present: boolean
  before: string | null
  after: string | null
  wanted: string | null | undefined
  spec: string | undefined
}): boolean {
  const desired = exactVersion(target.wanted)
  return target.present && desired !== null && exactVersion(target.after) === desired &&
    exactVersion(target.before) !== desired && exactVersion(target.spec?.replace(/^[~^]/, '')) === desired
}

export function toSnapshot(records: readonly { installed: boolean; name: string; version: string | null }[]): Map<string, string | null> {
  const map = new Map<string, string | null>()
  for (const r of records) {
    if (r.installed) map.set(r.name, r.version)
  }
  return map
}

/** Do not advertise latest as an exact version or unresolved npm range. */
export function npmPreviewVersion(requested: string, latest: string | null, tags: Record<string, string>): string | null {
  if (requested === '' || requested === 'latest') return latest
  return exactVersion(requested) ?? (Object.hasOwn(tags, requested) ? exactVersion(tags[requested]) : null)
}
