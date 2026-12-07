import type { InstallPreview, InstallQueueTarget, OpResult, ProfileSummary } from '../../../shared/types'

export interface QueueCandidate {
  name: string
  version: string
  spec: string
  profile: string
  target: InstallQueueTarget
}

type QueueStatus = 'pending' | 'running' | 'succeeded' | 'partial' | 'failed' | 'cancelled'

export interface QueueEntry extends QueueCandidate {
  id: number
  status: QueueStatus
  message?: string
}

interface QueueSnapshot {
  entries: readonly QueueEntry[]
  running: boolean
}

const LIMIT = 30

export function queueCandidate(
  preview: InstallPreview | null, input: string, profile: ProfileSummary | undefined
): QueueCandidate | null {
  const name = preview?.parsed.packageName
  const version = preview?.resolvedVersion
  const target = preview?.queueTarget
  if (!preview || !profile || !name || !version || !target || preview.error || !preview.parsed.ok ||
      preview.parsed.kind !== 'npm' || preview.parsed.raw !== input.trim() ||
      preview.profile !== profile.name || target.dir !== profile.dir ||
      name !== preview.resolvedName || preview.alreadyInstalled) return null
  return { name, version, spec: name + '@' + version, profile: profile.name, target: { ...target } }
}

export function sameQueueProfile(item: QueueCandidate, profile: ProfileSummary | undefined): boolean {
  return item.profile === profile?.name && item.target.dir === profile.dir
}

export function createLocalInstallQueue() {
  let nextId = 0
  let state: QueueSnapshot = { entries: [], running: false }
  const listeners = new Set<() => void>()
  const publish = (next: QueueSnapshot) => {
    state = next
    listeners.forEach((listener) => listener())
  }
  const update = (id: number, status: QueueStatus, message?: string) =>
    publish({ ...state, entries: state.entries.map(entry => entry.id === id ? { ...entry, status, message } : entry) })

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    enqueue(candidate: QueueCandidate): boolean {
      if (state.running || state.entries.filter(entry => entry.status === 'pending').length >= LIMIT ||
          state.entries.some(entry => entry.status === 'pending' && entry.name === candidate.name &&
            entry.profile === candidate.profile && entry.target.dir === candidate.target.dir)) return false
      const history = state.entries.filter(entry => entry.status !== 'pending').slice(-(LIMIT - 1))
      const pending = state.entries.filter(entry => entry.status === 'pending')
      publish({ ...state, entries: [...history, ...pending, { ...candidate, id: ++nextId, status: 'pending' }] })
      return true
    },
    cancel(id: number) {
      if (state.entries.some(entry => entry.id === id && entry.status === 'pending')) update(id, 'cancelled', '未开始，未写入')
    },
    async start(
      profile: ProfileSummary,
      canRun: (entry: QueueEntry) => boolean,
      execute: (entry: QueueEntry) => Promise<OpResult | null>
    ) {
      if (state.running) return
      const entries = state.entries.filter(entry => entry.status === 'pending' && sameQueueProfile(entry, profile))
      if (!entries.length) return
      publish({ ...state, running: true })
      try {
        for (const entry of entries) {
          if (!state.entries.some(item => item.id === entry.id && item.status === 'pending')) continue
          if (!canRun(entry)) break
          update(entry.id, 'running')
          try {
            const result = await execute(entry)
            if (!result) {
              update(entry.id, 'failed', '未获得安装结果，请查看日志。队列已暂停。')
              break
            }
            const status = result.ok ? 'succeeded' : result.partial ? 'partial'
              : result.message.includes('取消') ? 'cancelled' : 'failed'
            update(entry.id, status, result.message)
            if (status !== 'succeeded') break
          } catch {
            update(entry.id, 'failed', '安装调用失败，请查看日志。队列已暂停。')
            break
          }
        }
      } finally {
        publish({ ...state, running: false })
      }
    }
  }
}
