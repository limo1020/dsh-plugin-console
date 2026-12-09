type ProbeJob = {
  controller: AbortController
  consumers: Set<AbortSignal>
  urgent: boolean
  promise: Promise<string | null>
  run: () => Promise<void>
  resolve: (value: string | null) => void
}

/** Bounded, deduplicated probes. Stale cards cancel only their own interest. */
export function createMarketProbePool(concurrency: number, maxQueued: number, maxCached = 2000) {
  let active = 0
  const jobs = new Map<string, ProbeJob>()
  const cache = new Map<string, string | null>()
  const queued = new Set<ProbeJob>()

  function pump() {
    while (active < concurrency && queued.size) {
      const item = [...queued].find((job) => job.urgent) ?? queued.values().next().value
      if (!item) break
      queued.delete(item)
      active++
      void item.run().finally(() => { active--; pump() })
    }
  }

  return (key: string, load: (signal: AbortSignal) => Promise<string | null>, signal: AbortSignal, urgent: boolean) => {
    if (signal.aborted) return Promise.resolve(null)
    const known = cache.get(key)
    if (known !== undefined) return Promise.resolve(known)

    let job = jobs.get(key)
    if (!job) {
      if (queued.size >= maxQueued + (urgent ? 4 : 0)) return Promise.resolve(null)
      let resolve!: ProbeJob['resolve']
      const promise = new Promise<string | null>((done) => { resolve = done })
      const controller = new AbortController()
      const created: ProbeJob = {
        controller, consumers: new Set(), urgent, promise, resolve,
        run: async () => {
          let value: string | null = null
          try {
            value = await load(controller.signal)
            if (!controller.signal.aborted) {
              cache.set(key, value)
              if (cache.size > maxCached) {
                const oldest = cache.keys().next().value
                if (oldest !== undefined) cache.delete(oldest)
              }
            }
          } catch { /* A request error must not consume a queue slot or poison the cache. */ }
          finally {
            if (jobs.get(key) === created) jobs.delete(key)
            resolve(value)
          }
        }
      }
      job = created
      jobs.set(key, created)
      queued.add(created)
    }

    const subscribed = job
    subscribed.urgent ||= urgent
    subscribed.consumers.add(signal)
    const stop = () => {
      subscribed.consumers.delete(signal)
      if (subscribed.consumers.size || jobs.get(key) !== subscribed) return
      jobs.delete(key)
      subscribed.controller.abort()
      if (queued.delete(subscribed)) subscribed.resolve(null)
    }
    signal.addEventListener('abort', stop, { once: true })
    void subscribed.promise.then(() => signal.removeEventListener('abort', stop))
    pump()
    return subscribed.promise
  }
}
