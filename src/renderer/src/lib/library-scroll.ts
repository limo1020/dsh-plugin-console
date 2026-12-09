import { useLayoutEffect, useRef } from 'react'

type LibraryScrollScope = {
  profile: string | null
  filter: string
  ready: boolean
  searching: boolean
}

export function createLibraryScrollCache(limit = 24) {
  const offsets = new Map<string, number>()
  return {
    read: (key: string) => offsets.get(key),
    save(key: string, offset: number) {
      offsets.delete(key)
      if (!(offset > 0 && Number.isFinite(offset))) return
      offsets.set(key, offset)
      if (offsets.size > limit) {
        const oldest = offsets.keys().next()
        if (!oldest.done) offsets.delete(oldest.value)
      }
    },
  }
}

export function clampLibraryScroll(offset: number, scrollHeight: number, clientHeight: number) {
  return Math.max(0, Math.min(offset, scrollHeight - clientHeight))
}

// Renderer memory only; never records search text or search-result positions.
const savedScroll = createLibraryScrollCache()

export function useLibraryScroll({ profile, filter, ready, searching }: LibraryScrollScope) {
  const scroller = useRef<HTMLDivElement>(null)
  const entrance = useRef<{ key: string | null; pending: boolean } | null>(null)
  const exitKey = useRef<string | null>(null)
  const key = !searching && profile ? JSON.stringify([profile, filter]) : null

  useLayoutEffect(() => {
    const element = scroller.current
    return () => {
      if (element && exitKey.current !== null) savedScroll.save(exitKey.current, element.scrollTop)
      entrance.current = null
      exitKey.current = null
    }
  }, [])

  useLayoutEffect(() => {
    entrance.current ??= { key, pending: key !== null }
    const visit = entrance.current
    if (visit.key !== key) visit.pending = false
    exitKey.current = ready ? key : null
    if (!visit.pending || !ready || key === null) return

    const element = scroller.current
    if (!element) return
    visit.pending = false
    const saved = savedScroll.read(key)
    // An existing nonzero position belongs to the user; do not replace it.
    if (saved !== undefined && element.scrollTop === 0) {
      element.scrollTo({ top: clampLibraryScroll(saved, element.scrollHeight, element.clientHeight), behavior: 'instant' })
    }
  }, [key, ready])

  return scroller
}
