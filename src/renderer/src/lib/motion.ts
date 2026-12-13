import { flushSync } from 'react-dom'

type Change = 'theme' | 'layout' | 'dock' | 'inspect' | 'dismiss' | 'filter' |
  'sort' | 'logs' | 'swap' | 'type' | 'preferences'

let themeSequence = 0

function switchTheme(commit: () => void) {
  const root = document.documentElement
  const sequence = ++themeSequence
  const finish = () => {
    if (themeSequence !== sequence) return
    delete root.dataset.themeSwitch
    root.style.removeProperty('--switch-origin')
    root.style.removeProperty('--switch-radius')
  }
  if (!document.startViewTransition) {
    root.dataset.themeSwitch = 'blend'
    flushSync(commit)
    window.setTimeout(finish, 460)
    return
  }

  // The callback form also works in engines that don't support transition types.
  const button = document.querySelector('.appearance__mode:focus, .titlebar__quick button:focus') ??
    document.querySelector('.titlebar__quick button')
  const rect = button?.getBoundingClientRect()
  const x = rect?.width ? rect.left + rect.width / 2 : innerWidth / 2
  const y = rect?.height ? rect.top + rect.height / 2 : innerHeight / 2
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))
  root.style.setProperty('--switch-origin', x + 'px ' + y + 'px')
  root.style.setProperty('--switch-radius', Math.ceil(radius) + 'px')
  root.dataset.themeSwitch = 'reveal'
  const transition = document.startViewTransition(() => flushSync(commit))
  void transition.ready.catch(() => { /* a second action can interrupt the reveal */ })
  void transition.finished.then(finish, finish)
}

function visibleRows(panel: Element) {
  const bounds = panel.getBoundingClientRect()
  const visible = new Map<Element, DOMRect>()
  for (const row of panel.querySelectorAll('.prow')) {
    const rect = row.getBoundingClientRect()
    if (rect.bottom > bounds.top && rect.top < bounds.bottom) visible.set(row, rect)
  }
  return visible
}

// Measure the same keyed rows on each side of the layout change. A row always
// moves as one unit inside the scroller, even when virtualization swaps items.
function reflowLibrary(commit: () => void) {
  const panel = document.querySelector('.plist__body')
  if (!panel) return commit()
  const before = visibleRows(panel)
  let interrupted = false
  for (const animation of panel.getAnimations({ subtree: true })) {
    if (animation.id !== 'reflow') continue
    interrupted = true
    animation.cancel()
  }
  flushSync(commit)
  const tiles = !!panel.closest('[data-layout="tiles"]')
  const bounds = panel.getBoundingClientRect()
  const scale = interrupted ? .95 : tiles ? .83 : .89
  let index = 0
  for (const [row, rect] of visibleRows(panel)) {
    // Interpolate a fraction of the distance between centres. Scaling by the
    // complementary fraction keeps adjacent cards apart as columns spread.
    const source = before.get(row) ?? bounds
    const dx = source.left - rect.left + (source.width - rect.width) / 2
    const dy = source.top - rect.top + (source.height - rect.height) / 2
    const x = dx * (1 - scale)
    const y = Math.max(-16, Math.min(36, 18 + dy * (1 - scale)))
    const delay = interrupted ? 0 : Math.min(index * 19, 114)
    row.animate([
      { transform: `translate(${x}px, ${y}px) scale(${scale})`, opacity: interrupted ? .75 : .44 },
      { transform: 'none', opacity: 1 }
    ], { id: 'reflow', duration: 465, delay, fill: 'backwards', easing: 'cubic-bezier(.19,.8,.28,1.08)' })
    index++
  }
}

// Only discrete user actions take snapshots. An interrupted transition still commits its update.
export function transitionView(kind: Change, commit: () => void) {
  if (document.hidden || document.documentElement.dataset.motion !== 'full' ||
    matchMedia('(prefers-reduced-motion: reduce)').matches) return commit()
  if (kind === 'theme') return switchTheme(commit)

  if (kind === 'layout') return reflowLibrary(commit)

  // Avoid retaining two full-size textures for local changes on touch screens.
  if (matchMedia('(pointer: coarse), (max-width: 760px)').matches) {
    const panels = {
      filter: '.plist__body', logs: '.activity-table',
      preferences: '.settings__pane', type: '.specimen', sort: '.mkt__vwrap'
    }
    if (kind in panels) {
      flushSync(commit)
      const panel = document.querySelector(panels[kind as keyof typeof panels])
      if (!panel) return
      for (const animation of panel.getAnimations()) {
        if (animation.id === 'panel-change') animation.cancel()
      }
      panel.animate([{ opacity: .48, transform: 'translateY(9px)' }, { opacity: 1, transform: 'none' }],
        { id: 'panel-change', duration: 260, easing: 'cubic-bezier(.18,.8,.23,1)' })
      return
    }
  }
  if (!document.startViewTransition || !CSS.supports('selector(:active-view-transition-type(route))')) return commit()
  const transition = document.startViewTransition({ types: [kind], update: () => flushSync(commit) })
  void transition.ready.catch((error: unknown) => {
    if (!(error instanceof DOMException && error.name === 'AbortError')) throw error
  })
}
