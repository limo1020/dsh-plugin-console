import type { Ref } from 'react'
import { ChevronDown } from 'lucide-react'
import { useConsole } from '../lib/store'

export function ProfilePicker({ selectRef, className }: {
  selectRef: Ref<HTMLSelectElement>
  className?: string
}) {
  const { state, actions } = useConsole()
  return (
    <label className={`titlebar__profile${className ? ' ' + className : ''}`}>
      <select ref={selectRef} aria-label="切换 profile" title="切换 profile · Ctrl Shift P"
        aria-keyshortcuts="Control+Shift+P Meta+Shift+P" value={state.activeProfile ?? ''}
        disabled={state.profiles.length === 0 || Boolean(state.op || state.check?.running)}
        onChange={(event) => void actions.selectProfile(event.target.value)}>
        {!state.activeProfile ? <option value="">{state.ready ? '无 profile' : '正在检测…'}</option> : null}
        {state.profiles.map(({ name }) => <option key={name} value={name}>{name}</option>)}
      </select>
      <ChevronDown size={13} aria-hidden="true" />
    </label>
  )
}
