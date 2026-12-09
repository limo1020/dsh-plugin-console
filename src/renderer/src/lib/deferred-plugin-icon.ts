const waiting = new Map<Element, () => void>()
let observer: IntersectionObserver | undefined

/** One viewport observer for all list icons; focus inside a row also reveals its icon. */
export function whenIconVisible(node: HTMLElement, activate: (focused: boolean) => void): () => void {
  const row = node.closest('[data-plugin-name]') ?? node
  const focused = row.contains(node.ownerDocument.activeElement)
  if (focused || typeof IntersectionObserver !== 'function') {
    activate(focused)
    return () => {}
  }

  const stop = () => {
    if (waiting.get(node) !== reveal) return
    waiting.delete(node)
    row.removeEventListener('focusin', onFocus)
    observer?.unobserve(node)
    if (!waiting.size) {
      observer?.disconnect()
      observer = undefined
    }
  }
  const reveal = (focused = false) => {
    stop()
    activate(focused)
  }
  const onFocus = () => reveal(true)
  try {
    observer ??= new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) waiting.get(entry.target)?.()
      }
    })
    waiting.set(node, reveal)
    observer.observe(node)
    row.addEventListener('focusin', onFocus)
  } catch {
    reveal()
  }
  return stop
}

const MAX_ACTIVE_REQUESTS = 6
let active = 0
const queued = new Set<() => Promise<void>>()

function drain(): void {
  while (active < MAX_ACTIVE_REQUESTS && queued.size) {
    const job = queued.values().next().value!
    queued.delete(job)
    active++
    void Promise.resolve().then(job).catch(() => {}).finally(() => {
      active--
      drain()
    })
  }
}

/** Eager detail lookups bypass this list-only limit. */
export function enqueueIconRequest(job: () => Promise<void>): () => void {
  queued.add(job)
  drain()
  return () => { queued.delete(job) }
}
