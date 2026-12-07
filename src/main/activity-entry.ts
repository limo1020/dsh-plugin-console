import type { ActivityEntry } from '../shared/types'

const SOURCES = new Set(['app', 'environment', 'network', 'updates', 'operations'])
const LEVELS = new Set(['info', 'warn', 'error'])

export function isStoredActivityEntry(value: unknown): value is ActivityEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Record<string, unknown>
  return typeof entry.id === 'string' && Boolean(entry.id) && typeof entry.message === 'string' &&
    typeof entry.at === 'number' && Number.isFinite(entry.at) && Math.abs(entry.at) <= 8.64e15 &&
    typeof entry.source === 'string' && SOURCES.has(entry.source) && typeof entry.level === 'string' &&
    LEVELS.has(entry.level) && (entry.detail === undefined || typeof entry.detail === 'string') &&
    (entry.runId === undefined || typeof entry.runId === 'string')
}
