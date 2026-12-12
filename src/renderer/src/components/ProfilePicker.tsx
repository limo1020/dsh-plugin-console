import { useId, useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react'
import { Check, ChevronDown, Globe, Layers3, Monitor } from 'lucide-react'
import { useConsole } from '../lib/store'

export interface ProfilePickerHandle {
  focus(): void
}

const profiles = [
  { name: 'desktop', label: '桌面端', Icon: Monitor },
  { name: 'web', label: 'Web 端', Icon: Globe }
] as const
const visualOf = (name: string) => profiles.find((profile) => profile.name === name) ?? { label: name, Icon: Layers3 }
const shortcuts = 'Control+Shift+P Meta+Shift+P'

export function ProfilePicker({ profileRef }: { profileRef: Ref<ProfilePickerHandle> }) {
  const { state, actions } = useConsole()
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const desktop = useRef<HTMLInputElement>(null)
  const web = useRef<HTMLInputElement>(null)
  const { activeProfile } = state
  const canonicalPair = state.profiles.length === 2
    && profiles.every(({ name }) => state.profiles.some((entry) => entry.name === name))
    && (activeProfile === 'desktop' || activeProfile === 'web')
  const disabled = state.profiles.length === 0 || !!(state.op || state.check?.running)

  const placeMenu = (panel: HTMLDivElement) => {
    const box = trigger.current?.getBoundingClientRect()
    if (!box) return
    const gap = 7
    const viewport = document.documentElement
    const width = Math.min(Math.max(216, box.width), viewport.clientWidth - gap * 2)
    const below = viewport.clientHeight - box.bottom - gap * 2
    const above = box.top - gap * 2
    const opensBelow = below >= 135 || below >= above
    panel.style.width = `${width}px`
    panel.style.left = `${Math.max(gap, Math.min(box.left, viewport.clientWidth - width - gap))}px`
    panel.style.top = opensBelow ? `${box.bottom + gap}px` : 'auto'
    panel.style.bottom = opensBelow ? 'auto' : `${viewport.clientHeight - box.top + gap}px`
    panel.style.maxHeight = `min(300px, ${opensBelow ? below : above}px)`
  }
  const optionButtons = () => Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])
  const focusRow = (row?: HTMLButtonElement) => {
    const list = menu.current
    if (!row || !list) return
    row.focus({ preventScroll: true })
    const item = row.getBoundingClientRect()
    const box = list.getBoundingClientRect()
    if (item.top < box.top) list.scrollTop -= box.top - item.top
    else if (item.bottom > box.bottom) list.scrollTop += item.bottom - box.bottom
  }
  const focusOption = (edge?: 'last') => {
    const buttons = optionButtons()
    const active = buttons.find((button) => button.getAttribute('aria-selected') === 'true')
    const destination = edge === 'last' ? buttons.at(-1) : active ?? buttons[0]
    focusRow(destination)
  }

  useImperativeHandle(profileRef, () => ({
    focus() {
      if (disabled) return
      if (canonicalPair) {
        (activeProfile === 'desktop' ? desktop : web).current?.focus()
        return
      }
      trigger.current?.focus()
      if (menu.current && trigger.current && !menu.current.matches(':popover-open')) {
        trigger.current.click()
      }
      focusOption()
    }
  }), [activeProfile, canonicalPair, disabled])

  useLayoutEffect(() => {
    if (disabled && menu.current?.matches(':popover-open')) menu.current.hidePopover()
  }, [disabled])

  useLayoutEffect(() => {
    if (canonicalPair) return
    const closeMenu = () => {
      if (menu.current?.matches(':popover-open')) menu.current.hidePopover()
    }
    window.addEventListener('resize', closeMenu)
    return () => window.removeEventListener('resize', closeMenu)
  }, [canonicalPair])

  if (!canonicalPair) {
    const { Icon: ActiveIcon, label: activeLabel } = activeProfile
      ? visualOf(activeProfile) : { Icon: Layers3, label: state.ready ? '无配置' : '正在检测…' }
    const menuId = `${id}-profiles`
    return (
      <div className="profile-control">
        <button ref={trigger} type="button" className="profile-switch profile-switch__trigger"
          popoverTarget={menuId} aria-haspopup="listbox" aria-label={`切换配置，当前：${activeLabel}`}
          aria-keyshortcuts={shortcuts} disabled={disabled}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
            if (!menu.current || disabled) return
            event.preventDefault()
            if (!menu.current.matches(':popover-open')) event.currentTarget.click()
            focusOption(event.key === 'ArrowUp' ? 'last' : undefined)
          }}>
          <ActiveIcon size={16} aria-hidden="true" />
          <span className="profile-switch__value">{activeLabel}</span>
          <ChevronDown className="profile-switch__chevron" size={13} aria-hidden="true" />
        </button>
        <div ref={menu} id={menuId} popover="auto" className="profile-menu" role="listbox" aria-label="可用配置"
          onBeforeToggle={(event) => {
            if (event.newState === 'open') placeMenu(event.currentTarget)
          }}
          onToggle={(event) => {
            if (event.newState === 'open') {
              if (!event.currentTarget.contains(document.activeElement)) focusOption()
            } else if (document.activeElement === document.body && document.hasFocus()) {
              trigger.current?.focus({ preventScroll: true })
            }
          }}
          onBlur={(event) => {
            const next = event.relatedTarget
            if (next && next !== trigger.current && !event.currentTarget.contains(next)) event.currentTarget.hidePopover()
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              event.currentTarget.hidePopover()
              trigger.current?.focus({ preventScroll: true })
              return
            }
            const options = optionButtons()
            if (!options.length) return
            const index = options.indexOf(document.activeElement as HTMLButtonElement)
            const target = event.key === 'ArrowDown' ? (index + 1) % options.length
              : event.key === 'ArrowUp' ? (index < 0 ? options.length - 1 : (index - 1 + options.length) % options.length)
              : event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : -1
            if (target === -1) return
            event.preventDefault()
            focusRow(options[target])
          }}>
          {state.profiles.map(({ name }) => {
            const { label, Icon } = visualOf(name)
            return <button type="button" role="option" key={name} tabIndex={-1} aria-selected={name === activeProfile}
              className="profile-menu__option" disabled={disabled}
              onClick={() => {
                menu.current?.hidePopover()
                trigger.current?.focus({ preventScroll: true })
                if (!disabled && name !== activeProfile) void actions.selectProfile(name)
              }}>
              <Icon size={16} strokeWidth={1.65} aria-hidden="true" />
              <span>{label}</span>
              {name === activeProfile ? <Check size={15} aria-hidden="true" /> : null}
            </button>
          })}
        </div>
      </div>
    )
  }

  return (
    <div className="profile-switch profile-switch--segment" role="radiogroup" aria-label="切换 profile"
      aria-keyshortcuts={shortcuts} aria-disabled={disabled || undefined} data-profile={activeProfile}
      onKeyDown={(event) => {
        if (disabled || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        const target = event.key === 'Home' ? 'desktop' : event.key === 'End' ? 'web' : null
        if (!target) return
        event.preventDefault()
        const targetRef = target === 'desktop' ? desktop : web
        targetRef.current?.focus()
        if (target !== activeProfile) void actions.selectProfile(target)
      }}>
      {profiles.map(({ name, label, Icon }) => (
        <label key={name} className="profile-switch__item">
          <input type="radio" name={id} ref={name === 'desktop' ? desktop : web} checked={activeProfile === name}
            disabled={disabled} onChange={() => { if (activeProfile !== name) void actions.selectProfile(name) }} />
          <span className="profile-switch__label"><Icon size={15} strokeWidth={1.7} aria-hidden="true" />{label}</span>
        </label>
      ))}
    </div>
  )
}
