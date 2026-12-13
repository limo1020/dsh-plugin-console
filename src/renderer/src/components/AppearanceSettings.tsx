import { transitionView } from '../lib/motion'
import { Laptop, Moon, Sun } from 'lucide-react'
import type { Dispatch, SetStateAction } from 'react'
import type { AppSettings, AppearanceMode, MotionLevel } from '../../../shared/types'
import { api, isDemo, toMessage } from '../api'
import { useConsole } from '../lib/store'
import '../styles/appearance-settings.css'

const MODES = [
  { mode: 'light', label: '浅色', icon: Sun },
  { mode: 'dark', label: '深色', icon: Moon },
  { mode: 'system', label: '跟随系统', icon: Laptop }
] as const

const MOTIONS = [
  { value: 'full', label: '完整' },
  { value: 'reduced', label: '精简' },
  { value: 'off', label: '关闭' }
] as const

export function AppearanceSettings({ draft, replaceDraft, sample, measure }: {
  sample: string | null
  measure: () => void
  draft: AppSettings
  replaceDraft: Dispatch<SetStateAction<AppSettings>>
}) {
  const { actions } = useConsole()
  const save = async (patch: Partial<AppSettings>) => {
    try {
      const next = await api().settingsSet(patch)
      if (patch.appearanceMode) transitionView('theme', () => actions.applySettings(next))
      else actions.applySettings(next)
      replaceDraft((previous) => ({ ...previous, ...patch }))
    } catch (error) {
      actions.toast('error', '外观设置保存失败', toMessage(error))
    }
  }
  const setMode = (appearanceMode: AppearanceMode) => void save({
    appearanceMode,
    ...(appearanceMode === 'system' ? {} : { theme: appearanceMode, activeThemeId: appearanceMode === 'light' ? 'morning-mist' : 'deep-sea-blue' }),
    accent: ''
  })

  return (
    <div className="appearance">
      <fieldset className="appearance__group">
        <legend>配色</legend>
        <div className="appearance__modes">
          {MODES.map(({ mode, label, icon: Icon }) => (
            <button key={mode} type="button" className="appearance__mode" aria-pressed={draft.appearanceMode === mode}
              onClick={() => setMode(mode)}>
              <span className={`appearance__sample appearance__sample--${mode}`} aria-hidden="true" />
              <span className="appearance__mode-label"><Icon size={15} />{label}</span>
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset className="appearance__group">
        <legend>界面动效</legend>
        <div className="appearance__segments">
          {MOTIONS.map(({ value, label }) => (
            <button key={value} type="button" className="btn btn--sm" aria-pressed={draft.motionLevel === value}
              onClick={() => void save({ motionLevel: value as MotionLevel })}>{label}</button>
          ))}
        </div>
      </fieldset>
      <label className="appearance__switch">
        <input type="checkbox" checked={draft.sidebarExpanded}
          onChange={(event) => void save({ sidebarExpanded: event.target.checked })} />
        显示导航文字
      </label>
      <label className="appearance__switch">
        <input type="checkbox" checked={draft.enhanceContrast}
          onChange={(event) => void save({ enhanceContrast: event.target.checked })} />
        提高对比度
      </label>
      <div className="appearance__measure">
        <button type="button" className="btn btn--sm" disabled={sample === null} onClick={measure}>
          {sample === null ? '测量中…' : '测量 10 秒'}
        </button>
        <span role="status">{sample === null ? '现在可以关掉设置，试试切页和滚动。' :
          sample || (isDemo ? '测量当前浏览器的帧率' : '测量帧率、CPU 和内存占用')}</span>
      </div>
    </div>
  )
}
