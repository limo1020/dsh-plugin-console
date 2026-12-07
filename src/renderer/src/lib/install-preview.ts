import type { InstallPreview } from '../../../shared/types'

export function matchesInstallPreview(preview: InstallPreview | null, profile: string, input: string): boolean {
  const raw = input.trim()
  return Boolean(raw && preview?.profile === profile && preview.parsed.raw === raw && preview.parsed.ok && !preview.error)
}
