import { useId, useImperativeHandle, useRef, type Ref } from 'react'
import { ChevronDown, Globe, Monitor } from 'lucide-react'
import { useConsole } from '../lib/store'

export interface ProfilePickerHandle {
  focus(): void
}

const profiles = [
  { name: 'desktop', label: '桌面端', Icon: Monitor },
  { name: 'web', label: 'Web 端', Icon: Globe }
] as const
const labelOf = (name: string) => profiles.find((profile) => profile.name === name)?.label ?? name
const shortcuts = 'Control+Shift+P Meta+Shift+P'

export function ProfilePicker({ profileRef }: { profileRef: Ref<ProfilePickerHandle> }) {
  const { state, actions } = useConsole()
  const id = useId()
  const selectRef = useRef<HTMLSelectElement>(null)
  const desktop = useRef<HTMLInputElement>(null)
  const web = useRef<HTMLInputElement>(null)
  const { activeProfile } = state
  const canonicalPair = state.profiles.length === 2
    && profiles.every(({ name }) => state.profiles.some((entry) => entry.name === name))
    && (activeProfile === 'desktop' || activeProfile === 'web')
  const disabled = state.profiles.length === 0 || !!(state.op || state.check?.running)

  useImperativeHandle(profileRef, () => ({
    focus() {
      if (disabled) return
      if (canonicalPair) {
        (activeProfile === 'desktop' ? desktop : web).current?.focus()
        return
      }
      const select = selectRef.current
      select?.focus()
      try { select?.showPicker?.() } catch { /* native select remains keyboard-accessible */ }
    }
  }), [activeProfile, canonicalPair, disabled])

  if (!canonicalPair) {
    return (
      <div className="profile-switch profile-switch--select">
        <select ref={selectRef} aria-label="切换 profile" title="切换 profile · Ctrl Shift P"
          aria-keyshortcuts={shortcuts} value={activeProfile ?? ''} disabled={disabled}
          onChange={(event) => void actions.selectProfile(event.target.value)}>
          {!activeProfile ? <option value="">{state.ready ? '无配置' : '正在检测…'}</option> : null}
          {state.profiles.map(({ name }) => <option key={name} value={name}>{labelOf(name)}</option>)}
        </select>
        <ChevronDown size={13} aria-hidden="true" />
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
