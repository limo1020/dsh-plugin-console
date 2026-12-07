type ShortcutEvent = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'defaultPrevented' | 'isComposing' | 'repeat'>

export function workbenchShortcut(event: ShortcutEvent) {
  if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || !(event.ctrlKey || event.metaKey)) return null
  const key = event.key.toLowerCase()
  if (!event.shiftKey) return key === 'k' ? 'search' : null
  if (key === 'p') return 'profile'
  if (key === 'l') return 'logs'
  if (key === 'r') return 'refresh'
  return null
}
