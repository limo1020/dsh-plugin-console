/**
 * Only include the proxy key for an explicit edit. Older settings do not
 * identify whether a stored proxy (including port 65535) was ever a default.
 * An untouched or locked setting must not be replaced by a blank form.
 */
export function proxyPatchFromDraft(edited: boolean, raw: string | null): { proxy?: string | null } {
  if (!edited) return {}
  const value = (raw ?? '').trim()
  if (!value) return { proxy: null }
  if (/^\d{1,5}$/.test(value)) return { proxy: `http://127.0.0.1:${value}` }
  if (/^[a-z0-9.-]+:\d{1,5}$/i.test(value)) return { proxy: `http://${value}` }
  return { proxy: value }
}
