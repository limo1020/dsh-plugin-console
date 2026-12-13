import type { OpProgress, UpdateCheckProgress } from '../../../shared/types'

type Outcome = 'success' | 'warning' | 'error'
type Task = (
  | { type: 'check'; profile: string; done: number; total: number; name: string }
  | { type: 'op'; label: string; step?: OpProgress }
) & { outcome?: Outcome }

// IPC may deliver hundreds of counters in a burst. Publish only the latest sample
// to the title bar. Starts, phase changes and completion always bypass the queue.
export function createTaskProgress() {
  const listeners = new Set<() => void>()
  let current: Task | null = null
  let visible: Task | null = null
  let timer: ReturnType<typeof setTimeout> | undefined

  function publish() {
    clearTimeout(timer)
    timer = undefined
    visible = current
    listeners.forEach(notify => notify())
  }
  function schedule() {
    timer ??= setTimeout(publish, 64)
  }
  function reset() {
    current = null
    publish()
  }
  return {
    subscribe(notify: () => void) {
      listeners.add(notify)
      return () => { listeners.delete(notify) }
    },
    getSnapshot: () => visible,
    startCheck(profile: string, total: number, automatic: boolean) {
      current = { type: 'check', profile, done: 0, total, name: '' }
      // A fast background check should not flash over the profile picker.
      if (automatic && !visible) timer ??= setTimeout(publish, 600)
      else publish()
    },
    check(p: UpdateCheckProgress) {
      if (current?.type !== 'check' || current.outcome || current.profile !== p.profile ||
        !Number.isSafeInteger(p.total) || !Number.isSafeInteger(p.done) ||
        p.done <= current.done || p.done > p.total) return
      current = { ...current, done: p.done, total: p.total, name: p.name }
      schedule()
    },
    startOp(label: string) {
      current = { type: 'op', label }
      publish()
    },
    operation(step: OpProgress) {
      if (current?.type !== 'op' || current.outcome) return false
      const prev = current.step
      if (prev && prev.opId !== step.opId) return false
      current = { ...current, step }
      if (prev?.phase !== step.phase) publish()
      else schedule()
      return !prev
    },
    finish(type: Task['type'], outcome?: Outcome) {
      if (current?.type !== type || current.outcome) return
      if (!outcome || !visible) return reset()
      current = { ...current, outcome }
      publish()
      timer = setTimeout(reset, 1050)
    },
    reset
  }
}
