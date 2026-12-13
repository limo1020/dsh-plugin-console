import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

type LibraryScrollScope = {
  profile: string | null
  filter: string
  ready: boolean
  searching: boolean
  query: string
  tiles: boolean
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

export function useLibraryScroll({ profile, filter, ready, searching, query, tiles }: LibraryScrollScope) {
  const scroller = useRef<HTMLDivElement>(null)
  const entrance = useRef<{ key: string | null; pending: boolean } | null>(null)
  const exitKey = useRef<string | null>(null)
  const key = !searching && profile ? JSON.stringify([profile, filter, tiles]) : null

  useLayoutEffect(() => {
    const element = scroller.current
    return () => {
      if (element && exitKey.current !== null) savedScroll.save(exitKey.current, element.scrollTop)
      entrance.current = null
      exitKey.current = null
    }
  }, [])

  const lastQuery = useRef(query)
  useLayoutEffect(() => {
    const previous = exitKey.current
    const element = scroller.current
    if (element && entrance.current && (entrance.current.key !== key || query !== lastQuery.current)) {
      if (previous !== null) savedScroll.save(previous, element.scrollTop)
      element.scrollTop = 0
      entrance.current = null
    }
    lastQuery.current = query
    entrance.current ??= { key, pending: key !== null }
    const visit = entrance.current
    exitKey.current = ready ? key : null
    if (!visit.pending || !ready || key === null) return

    if (!element) return
    visit.pending = false
    const saved = savedScroll.read(key)
    // An existing nonzero position belongs to the user; do not replace it.
    if (saved !== undefined && element.scrollTop === 0) {
      element.scrollTo({ top: clampLibraryScroll(saved, element.scrollHeight, element.clientHeight), behavior: 'instant' })
    }
  }, [key, ready, query])

  return scroller
}

// Measure once per resize. A scroll only needs the current row, not a layout
// read for every plugin. Top and bottom padding preserve native scroll range.
export function libraryRange(length: number, columns: number, step: number, height: number, top: number) {
  const total = Math.ceil(length / columns)
  const span = Math.ceil(height / step) + 5
  const first = Math.max(0, Math.min(total - span, Math.floor(top / step) - 2))
  const last = Math.min(total, first + span)
  return {
    start: first * columns, end: Math.min(length, last * columns),
    before: first * step, after: (total - last) * step
  }
}

export function useLibraryWindow(scroller: RefObject<HTMLDivElement | null>, length: number, tiles: boolean) {
  const [range, setRange] = useState(() => libraryRange(length, 1, 80, 800, 0))
  useLayoutEffect(() => {
    const element = scroller.current
    const grid = element?.querySelector<HTMLElement>('.library-window')
    if (!length || !element || !grid) return
    let columns = 1
    let step = 1
    let height = 0
    const update = () => {
      const next = libraryRange(length, columns, step, height, element.scrollTop)
      setRange(old => old.start === next.start && old.end === next.end &&
        old.before === next.before && old.after === next.after ? old : next)
    }
    const measure = () => {
      const css = getComputedStyle(grid)
      columns = tiles ? css.gridTemplateColumns.split(' ').length : 1
      const item = grid.querySelector<HTMLElement>('.prow')
      if (!item) return
      step = Math.max(1, parseFloat(getComputedStyle(item).height) + (parseFloat(css.rowGap) || 0))
      height = element.clientHeight
      update()
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    element.addEventListener('scroll', update, { passive: true })
    return () => {
      observer.disconnect()
      element.removeEventListener('scroll', update)
    }
  }, [length, tiles, scroller])
  return range.start < length && range.end > range.start
    ? range : libraryRange(length, 1, 80, 800, 0)
}
