import type { ReleaseNote, ReleaseNoteRequest, ReleaseNoteResult } from '../../shared/types'
import { compareVersions } from './version-order'

const COMPONENT = /^[A-Za-z0-9_.-]{1,100}$/
const SEMVER = /^v?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)$/
const MAX_PAGE_BYTES = 768 * 1024
export const MAX_RELEASE_NOTE_LOOKUPS = 8
export const RELEASE_PAGE_SIZE = 30
const MAX_NOTES = 5

type ReleaseItem = { tag: string; version: string; title: string; text: string }

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Never fetch package-supplied URLs. Only extract a simple owner/repository ID. */
export function releaseRepository(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string' || raw.length > 240) return null
  const normalized = raw.trim()
    .replace(/^git\+https:\/\//i, 'https://')
    .replace(/^git@github\.com:/i, 'https://github.com/')
    .replace(/^github:/i, 'https://github.com/')
  const pieces = /^https:\/\/github\.com\/([a-z0-9_.-]{1,100})\/([a-z0-9_.-]{1,104})\/?$/i.exec(normalized)
  if (!pieces) return null
  const owner = pieces[1] ?? ''
  const name = (pieces[2] ?? '').replace(/\.git$/i, '')
  if (!COMPONENT.test(owner) || !COMPONENT.test(name) || [owner, name].some((part) => part === '.' || part === '..')) return null
  return `${owner.toLowerCase()}/${name.toLowerCase()}`
}

export function requestedReleaseVersion(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 80 ? SEMVER.exec(value)?.[1] ?? null : null
}

export function releaseFeedUrl(repository: string): string | null {
  const safe = releaseRepository(`https://github.com/${repository}`)
  return safe === repository ? `https://api.github.com/repos/${safe}/releases?per_page=${RELEASE_PAGE_SIZE}` : null
}

export async function readReleaseFeed(response: Response): Promise<unknown> {
  if (!response.ok) return null
  if (!response.body || Number(response.headers.get('content-length')) > MAX_PAGE_BYTES) return null
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let count = 0
  let out = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      count += value.byteLength
      if (count > MAX_PAGE_BYTES) {
        void reader.cancel().catch(() => {})
        return null
      }
      out += decoder.decode(value, { stream: true })
    }
    out += decoder.decode()
    return JSON.parse(out) as unknown
  } catch {
    return null
  } finally {
    reader.releaseLock()
  }
}

function cleanText(raw: unknown, limit: number): string {
  if (typeof raw !== 'string') return ''
  // Keep line breaks and tabs, but not nonprinting direction overrides.
  const text = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\r\n?/g, '\n').trim()
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`
}

/** Only ordinary semantic-version tags are accepted. Do not infer a package's
 * version from unrelated prefixes or from the newest available GitHub release. */
export function pickReleaseNotes(feed: unknown, before: string, target: string): ReleaseNote[] | null {
  const start = requestedReleaseVersion(before)
  const end = requestedReleaseVersion(target)
  if (!Array.isArray(feed) || !start || !end || compareVersions(start, end) >= 0) return null
  const releases = new Map<string, ReleaseItem>()
  let hasTarget = false
  for (const raw of feed.slice(0, RELEASE_PAGE_SIZE)) {
    if (!record(raw) || raw.draft !== false || typeof raw.published_at !== 'string' || !raw.published_at) continue
    const version = requestedReleaseVersion(raw.tag_name)
    if (!version || compareVersions(start, version) >= 0 || compareVersions(version, end) > 0) continue
    // SemVer ignores build metadata for ordering, but the prerequisite target is an exact release tag.
    if (compareVersions(version, end) === 0 && version !== end) continue
    if (version === end) hasTarget = true
    if (releases.has(version)) continue
    const text = cleanText(raw.body, 1600)
    if (!text) continue
    releases.set(version, { tag: String(raw.tag_name), version, title: cleanText(raw.name, 100), text })
  }
  if (!hasTarget) return null
  const notes = [...releases.values()].sort((a, b) => compareVersions(b.version, a.version)).slice(0, MAX_NOTES)
  return notes.length ? notes.map(({ tag, title, text }) => ({ tag, title, text })) : null
}

type InstalledSource = {
  name: string; version: string | null; repository: string | null; remoteGitUrl: string | null
}
type Fetch = (url: string) => Promise<unknown>

/** Join the requests against inventory in the main process. Limit concurrent
 * lookups to two, and coalesce repository feeds used by different rows. */
export async function loadRangeReleaseNotes(
  requested: readonly ReleaseNoteRequest[], installed: readonly InstalledSource[], fetch: Fetch
): Promise<ReleaseNoteResult[]> {
  const sources = new Map(installed.map((row) => [row.name, row]))
  const feeds = new Map<string, Promise<unknown>>()
  const notes = async (row: ReleaseNoteRequest): Promise<ReleaseNoteResult> => {
    const unavailable: ReleaseNoteResult = { name: row.name, repository: null, releases: [] }
    const source = sources.get(row.name)
    if (!source || source.version !== row.before || !requestedReleaseVersion(row.before) ||
        !requestedReleaseVersion(row.target) || compareVersions(row.before, row.target) >= 0) return unavailable
    const repository = releaseRepository(source.remoteGitUrl) ?? releaseRepository(source.repository)
    const url = repository ? releaseFeedUrl(repository) : null
    if (!repository || !url) return unavailable
    let flight = feeds.get(url)
    if (!flight) {
      flight = Promise.resolve().then(() => fetch(url)).catch(() => null)
      feeds.set(url, flight)
    }
    const result = pickReleaseNotes(await flight, row.before, row.target)
    return { name: row.name, repository, releases: result ?? [] }
  }

  const next = requested.slice(0, MAX_RELEASE_NOTE_LOOKUPS)
  const results: ReleaseNoteResult[] = []
  for (let i = 0; i < next.length; i += 2) {
    results.push(...await Promise.all(next.slice(i, i + 2).map(notes)))
  }
  return results
}
