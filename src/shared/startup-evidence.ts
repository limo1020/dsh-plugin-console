/** Bounds and display contract for user-selected historical startup evidence. */
export const MAX_STARTUP_EVIDENCE_BYTES = 2 * 1024 * 1024
export const STARTUP_EVIDENCE_SCHEMA = 'dsh-plugin-startup-evidence/v1'

export interface StartupEvidencePlugin {
  name: string
  status: 'loaded' | 'failed' | 'unknown'
  durationMs: number | null
}

export type StartupEvidence =
  | { status: 'unavailable'; reason: 'invalid' | 'too-large' | 'profile-mismatch' }
  | {
      status: 'available'
      /** Neither format authenticates a live host or the current on-disk profile. */
      source: 'dsh-startup-log' | 'external-report'
      session: { id: string; profile: string; observedAt: number; complete: boolean }
      plugins: StartupEvidencePlugin[]
    }

/** Sort only explicitly measured successful activations; other evidence is not a timing. */
export function rankStartupEvidence(plugins: readonly StartupEvidencePlugin[]): StartupEvidencePlugin[] {
  return plugins.filter(({ status, durationMs }) =>
    status === 'loaded' && durationMs !== null && Number.isFinite(durationMs) && durationMs >= 0
  ).sort((a, b) => b.durationMs! - a.durationMs! || a.name.localeCompare(b.name, 'en'))
}
