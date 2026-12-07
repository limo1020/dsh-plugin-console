import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ActivityEntry, ActivityLevel, ActivitySource } from '../shared/types'
import { isStoredActivityEntry } from './activity-entry'

const MAX_ENTRIES = 2000
const MAX_BYTES = 4 * 1024 * 1024
const sessionId = randomUUID().slice(0, 8)
let sequence = 0
let history: ActivityEntry[] | null = null
let fileBytes = 0
let pending: ActivityEntry[] = []
let flushTimer: NodeJS.Timeout | undefined
let publish: ((entries: ActivityEntry[]) => void) | undefined

function filePath(): string {
  return join(app.getPath('userData'), 'activity.jsonl')
}

export function safeLogText(text: string): string {
  return text
    .replace(/([\w+.-]+:\/\/)[^/\s?#]*@/g, '$1[已隐藏]@')
    .replace(/([?&](?:[^=&\s]*(?:token|key|signature|credential)|sig|auth|password)=)[^&#\s]+/gi, '$1[已隐藏]')
    .replace(/((?:_authToken|_auth|password|proxy-authorization|authorization)\s*[:=]\s*)(?:"[^"]*"|(?:basic |bearer )?[^\s,;]+)/gi, '$1[已隐藏]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|npm_[A-Za-z0-9]{20,})\b/g, '[已隐藏]')
}

function loadHistory(): ActivityEntry[] {
  if (history) return history
  history = []
  try {
    const text = readFileSync(filePath(), 'utf8')
    fileBytes = Buffer.byteLength(text)
    for (const line of text.trim().split('\n').slice(-MAX_ENTRIES)) {
      try {
        const entry: unknown = JSON.parse(line)
        if (isStoredActivityEntry(entry)) history.push(entry)
      } catch {
        // A partial last line can remain after an unexpected exit.
      }
    }
  } catch {
    // First launch or a temporarily unavailable user data directory.
  }
  return history
}

export function activityList(): ActivityEntry[] {
  return loadHistory().slice()
}

export function flushActivity(): void {
  clearTimeout(flushTimer)
  flushTimer = undefined
  const batch = pending
  pending = []
  if (!batch.length) return

  try {
    mkdirSync(app.getPath('userData'), { recursive: true })
    const path = filePath()
    const text = batch.map((entry) => JSON.stringify(entry) + '\n').join('')
    if (fileBytes + Buffer.byteLength(text) <= MAX_BYTES) {
      appendFileSync(path, text, 'utf8')
      fileBytes += Buffer.byteLength(text)
    } else {
      const recent: string[] = []
      let bytes = 0
      for (const entry of loadHistory().slice().reverse()) {
        const row = JSON.stringify(entry) + '\n'
        bytes += Buffer.byteLength(row)
        if (bytes > MAX_BYTES / 2) break
        recent.push(row)
      }
      const compacted = recent.reverse().join('')
      writeFileSync(`${path}.tmp`, compacted, 'utf8')
      renameSync(`${path}.tmp`, path)
      fileBytes = Buffer.byteLength(compacted)
    }
  } catch {
    // Keep the in-memory view usable even when the log cannot be written.
  }
  publish?.(batch)
}

export function onActivity(publisher: (entries: ActivityEntry[]) => void): void {
  publish = publisher
  app.once('before-quit', flushActivity)
}

export function activity(
  source: ActivitySource,
  level: ActivityLevel,
  message: string,
  options: { detail?: string; runId?: string; at?: number } = {}
): void {
  const entry: ActivityEntry = {
    id: `${sessionId}-${++sequence}`,
    at: options.at ?? Date.now(),
    source,
    level,
    message: safeLogText(message).slice(0, 2000),
    detail: options.detail ? safeLogText(options.detail).slice(0, 24000) : undefined,
    runId: options.runId
  }
  const recent = loadHistory()
  recent.push(entry)
  if (recent.length > MAX_ENTRIES) recent.shift()
  pending.push(entry)
  if (!flushTimer) flushTimer = setTimeout(flushActivity, 75)
}
