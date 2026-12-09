import { useCallback, useEffect, useRef, useState } from 'react'
import type { DshStatus } from '../../../shared/types'
import { api, toMessage } from '../api'

export type DshPhase = 'loading' | 'ready' | 'error'

type StatusSnapshot = { status: DshStatus | null; phase: DshPhase; error: string | null }

export interface DshStatusView extends StatusSnapshot {
  reload: () => Promise<void>
  /** 启停操作拿到新状态后直接推进来，不用等轮询。 */
  push: (status: DshStatus) => void
}

function unchanged(previous: DshStatus | null, next: DshStatus): boolean {
  return !!previous && previous.running === next.running && previous.installRoot === next.installRoot &&
    previous.exePath === next.exePath && previous.probeError === next.probeError &&
    previous.pids.length === next.pids.length && previous.pids.every((pid, index) => pid === next.pids[index])
}

export function useDshStatus(): DshStatusView {
  const [snapshot, setSnapshot] = useState<StatusSnapshot>({ status: null, phase: 'loading', error: null })
  const active = useRef(false)
  const flight = useRef<Promise<void> | null>(null)
  const latest = useRef({ revision: 0, checkedAt: -1 })

  const push = useCallback((status: DshStatus) => {
    if (!active.current || status.checkedAt < latest.current.checkedAt) return
    latest.current = { revision: latest.current.revision + 1, checkedAt: status.checkedAt }
    const error = status.probeError ?? null
    const phase = error ? 'error' : 'ready'
    setSnapshot((previous) => previous.phase === phase && unchanged(previous.status, status)
      ? previous : { status, phase, error })
  }, [])

  const reload = useCallback((): Promise<void> => {
    if (flight.current) return flight.current
    const revision = latest.current.revision
    const result = Promise.resolve().then(() => api().dshStatus()).then((status) => {
      if (revision === latest.current.revision || status.checkedAt > latest.current.checkedAt) push(status)
    }, (error: unknown) => {
      if (!active.current || revision !== latest.current.revision) return
      setSnapshot({ status: null, phase: 'error', error: toMessage(error) })
    }).finally(() => { if (flight.current === result) flight.current = null })
    flight.current = result
    return result
  }, [push])

  useEffect(() => {
    active.current = true
    const off = window.dsh ? api().onDshStatus(push) : undefined
    const focus = () => { if (!document.hidden && document.hasFocus()) void reload() }
    window.addEventListener('focus', focus)
    document.addEventListener('visibilitychange', focus)
    void reload()
    return () => {
      active.current = false
      latest.current.revision++
      off?.()
      window.removeEventListener('focus', focus)
      document.removeEventListener('visibilitychange', focus)
    }
  }, [push, reload])

  return { ...snapshot, reload, push }
}
