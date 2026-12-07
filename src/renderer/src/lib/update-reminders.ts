export const UPDATE_REMINDER_KEY = 'dsh-console.update-reminders.v1'
const MAX_IGNORED = 300

interface ReminderCandidate {
  id: string
  name: string
  latestVersion: string | null
  updateAvailable: boolean
  installed: boolean
  builtin: boolean
  updateHeld?: boolean
  updateCheckResult?: 'ok' | 'error' | 'skipped'
  updateError: string | null
}

export interface UpdateReminderPreferences {
  enabled: boolean
  ignored: string[]
}

export function parseUpdateReminders(raw: string | null): UpdateReminderPreferences {
  if (raw && raw.length <= 180_000) {
    try {
      const value = JSON.parse(raw)
      if (value && typeof value === 'object') return {
        enabled: value.enabled === true,
        ignored: Array.isArray(value.ignored)
          ? [...new Set<string>(value.ignored.filter((key: unknown): key is string =>
            typeof key === 'string' && key.length > 0 && key.length <= 512))].slice(-MAX_IGNORED)
          : []
      }
    } catch { /* Corrupt local preferences are disabled by default. */ }
  }
  return { enabled: false, ignored: [] }
}

export function readUpdateReminders(): UpdateReminderPreferences {
  try { return parseUpdateReminders(window.localStorage.getItem(UPDATE_REMINDER_KEY)) }
  catch { return { enabled: false, ignored: [] } }
}

export function writeUpdateReminders(value: UpdateReminderPreferences): void {
  window.localStorage.setItem(UPDATE_REMINDER_KEY, JSON.stringify({
    enabled: value.enabled,
    ignored: value.ignored.slice(-MAX_IGNORED)
  }))
}

export function updateReminderCandidates<T extends ReminderCandidate>(rows: readonly T[]) {
  return rows.flatMap((plugin) => {
    if (!plugin.installed || plugin.builtin || plugin.updateHeld || !plugin.updateAvailable || !plugin.latestVersion ||
        plugin.updateError || (plugin.updateCheckResult && plugin.updateCheckResult !== 'ok')) return []
    const key = JSON.stringify([plugin.id, plugin.latestVersion])
    return key.length <= 512 ? [{ key, plugin }] : []
  })
}

export function reminderRows<T extends ReminderCandidate>(
  rows: readonly T[], preferences: UpdateReminderPreferences, seen: ReadonlySet<string>
) {
  if (!preferences.enabled) return []
  const hidden = new Set(preferences.ignored)
  return updateReminderCandidates(rows).filter(({ key }) => !hidden.has(key) && !seen.has(key))
}
