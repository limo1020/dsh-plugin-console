import { transitionView } from '../lib/motion'
import { ChevronDown, Columns2, RotateCcw } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import type { FontFamilyValues, FontRole, FontsReadResult, FontsWriteInput, SystemFontsResult } from '../../../shared/types'
import { api, safeCall, toMessage } from '../api'
import { fontStack } from '../lib/fonts'
import { useConsole } from '../lib/store'
import '../styles/font-panel.css'

interface Role {
  key: FontRole
  label: string
  hint: string
  fallback: string
  field?: string
}

const DEFAULT_VALUES: FontFamilyValues = { text: '', code: '', terminal: '' }
const DSH_MONO = '"SF Mono", "JetBrains Mono", "Fira Code", Consolas, "Microsoft YaHei", monospace'
const DSH_ROLES: Role[] = [
  { key: 'text', label: '正文字体', hint: '界面与会话正文', field: 'textFontFamily',
    fallback: '"Segoe UI", "PingFang SC", "Microsoft YaHei", Helvetica, Arial, sans-serif' },
  { key: 'code', label: '代码字体', hint: '代码块与行内代码', field: 'codeFontFamily', fallback: DSH_MONO },
  { key: 'terminal', label: '终端字体', hint: '终端面板', field: 'terminalFontFamily', fallback: DSH_MONO }
]
const CONSOLE_ROLES: Role[] = [
  { key: 'text', label: '界面字体', hint: '导航、标题与正文', fallback: 'var(--font-ui-default)' },
  { key: 'code', label: '等宽字体', hint: '日志、版本号与路径', fallback: 'var(--font-mono-default)' }
]
const LIST_LIMIT = 600

export default function FontPanel({ profile }: { profile: string | null }) {
  const [tab, setTab] = useState<'dsh' | 'console'>(profile ? 'dsh' : 'console')
  const [fonts, setFonts] = useState<SystemFontsResult | null>(null)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    let alive = true
    void safeCall(() => api().listSystemFonts()).then(({ data }) => {
      if (!alive) return
      setFonts(data)
      setLoaded(true)
    })
    return () => { alive = false }
  }, [])

  return (
    <div className="fp">
      <header className="page-heading">
        <h1>字体</h1>
        <span className="fp__meta muted">
          {fonts?.count ? `本机 ${fonts.count} 个字体家族` : loaded ? '可输入字体名称' : '正在读取系统字体…'}
        </span>
      </header>
      <nav className="library-tabs fp__tabs" aria-label="字体设置">
        <button type="button" className="library-tabs__item" aria-pressed={tab === 'dsh'}
          onClick={() => setTab('dsh')}>DSH 字体</button>
        <button type="button" className="library-tabs__item" aria-pressed={tab === 'console'}
          onClick={() => setTab('console')}>插件台字体</button>
      </nav>
      <div hidden={tab !== 'dsh'}>
        {profile ? <DshFonts key={profile} profile={profile} fonts={fonts} /> : <p className="muted">暂无可用的 DSH 配置。</p>}
      </div>
      <div hidden={tab !== 'console'}>
        <ConsoleFonts fonts={fonts} />
      </div>
    </div>
  )
}

function DshFonts({ profile, fonts }: { profile: string; fonts: SystemFontsResult | null }) {
  const [read, setRead] = useState<FontsReadResult | null>(null)
  const [draft, setDraft] = useState(DEFAULT_VALUES)
  const [busy, setBusy] = useState<'read' | 'apply' | 'reset' | null>('read')
  const [note, setNote] = useState<{ text: string; warn: boolean } | null>(null)
  const [armed, setArmed] = useState(false)

  const load = useCallback(async (keepDraft = false) => {
    setBusy('read')
    try {
      const result = await api().readFonts(profile)
      setRead(result)
      if (!keepDraft && result.ok) setDraft(result.values)
      if (!result.ok) setNote({ text: result.error ?? '读取补丁失败', warn: true })
    } catch (error) {
      setNote({ text: toMessage(error), warn: true })
    } finally {
      setBusy(null)
    }
  }, [profile])

  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (!armed) return
    const timer = window.setTimeout(() => setArmed(false), 6000)
    return () => window.clearTimeout(timer)
  }, [armed])

  const edited = DSH_ROLES.filter(({ key }) => draft[key] !== read?.values[key])
  const execute = async (mode: 'apply' | 'reset') => {
    if (!read?.ok || busy) return
    setBusy(mode)
    setNote(null)
    setArmed(false)
    try {
      const input: FontsWriteInput = mode === 'reset'
        ? { text: null, code: null, terminal: null }
        : Object.fromEntries(edited.map(({ key }) => [key, draft[key].trim() || null]))
      const result = await api().writeFonts(profile, input, read.mtimeMs ?? undefined)
      if (result.conflict) {
        setNote({ text: 'DSH 刚刚改过补丁。已重新读取，你的选择还在，可以再次应用。', warn: true })
        await load(true)
      } else if (!result.ok) {
        setNote({ text: result.error ?? '写入补丁失败', warn: true })
      } else {
        const details = [
          result.note || (result.changed.length ? '已写入字体补丁。' : '字体补丁无需改动。'),
          ...result.skipped.map(({ role, reason }) => `${DSH_ROLES.find(({ key }) => key === role)?.label} · ${reason}`),
          result.backup ? `备份 ${result.backup}` : ''
        ]
        setNote({ text: details.filter(Boolean).join('\n'), warn: result.skipped.length > 0 })
        await load()
      }
    } catch (error) {
      setNote({ text: toMessage(error), warn: true })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="fp__section">
      {read?.homePatchSetsFonts ? (
        <div className="banner banner--warn" role="status">
          全局补丁设置了字体，优先级高于此配置。 <span className="mono selectable">{read.homePatchPath}</span>
        </div>
      ) : null}
      <FontEditor roles={DSH_ROLES} draft={draft} saved={read?.values ?? DEFAULT_VALUES} fonts={fonts} disabled={!read?.ok || Boolean(busy)}
        onChange={(key, value) => setDraft({ ...draft, [key]: value })}
        stateOf={(key) => read?.keys[key].present ? `补丁第 ${read.keys[key].line} 行` : undefined}>
        <div className="fp__actions">
          <button type="button" className="btn btn--primary" disabled={!read?.ok || !edited.length || Boolean(busy)}
            onClick={() => void execute('apply')}>{busy === 'apply' ? '写入中…' : '应用'}</button>
          <button type="button" className={armed ? 'btn btn--danger' : 'btn btn--ghost'} disabled={!read?.ok || Boolean(busy)}
            title="备份后清除补丁里的字体设置"
            onClick={() => { if (armed) void execute('reset'); else setArmed(true) }}>
            {busy === 'reset' ? '恢复中…' : armed ? '确认恢复默认' : '恢复默认'}
          </button>
          <button type="button" className="btn btn--ghost" disabled={Boolean(busy)}
            onClick={() => { setNote(null); void load() }}>重新读取</button>
        </div>
      </FontEditor>
      {note ? <p className={`fp__note${note.warn ? ' fp__note--warn' : ''}`} role="status">{note.text}</p> : null}
      {read?.ok ? (
        <details className="fp__patch">
          <summary>补丁文件{edited.length ? ` · ${edited.length} 项待应用` : ''}</summary>
          <code className="selectable">{read.patchPath}</code>
          {!read.patchExists ? <p>应用时将创建补丁文件。</p>
            : !read.entryFound ? <p>应用时将添加 <code>ui-theme</code> 条目。</p> : null}
          {edited.length ? (
            <ul>{edited.map(({ key, field }) => (
              <li key={key}><code>{field}</code> · {read.values[key] || '默认'} → {draft[key] || '默认'}</li>
            ))}</ul>
          ) : null}
        </details>
      ) : busy === 'read' ? <span className="muted" role="status">正在读取字体补丁…</span> : null}
    </div>
  )
}

function ConsoleFonts({ fonts }: { fonts: SystemFontsResult | null }) {
  const { actions, settings, state } = useConsole()
  const { uiFontFamily, monoFontFamily } = settings
  const [draft, setDraft] = useState({ ...DEFAULT_VALUES, text: uiFontFamily, code: monoFontFamily })
  const [saving, setSaving] = useState(false)
  const text = draft.text.trim()
  const code = draft.code.trim()
  const dirty = text !== uiFontFamily || code !== monoFontFamily

  useEffect(() => {
    setDraft({ ...DEFAULT_VALUES, text: uiFontFamily, code: monoFontFamily })
  }, [uiFontFamily, monoFontFamily])

  const save = async () => {
    setSaving(true)
    try {
      const next = await api().settingsSet({ uiFontFamily: text, monoFontFamily: code })
      actions.applySettings(next)
      actions.toast('success', '插件台字体已应用')
    } catch (error) {
      actions.toast('error', '字体保存失败', toMessage(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fp__section">
      <FontEditor roles={CONSOLE_ROLES} draft={draft} saved={{ ...DEFAULT_VALUES, text: uiFontFamily, code: monoFontFamily }} fonts={fonts} disabled={!state.ready || saving}
        onChange={(key, value) => setDraft({ ...draft, [key]: value })}>
        <div className="fp__actions">
          <button type="button" className="btn btn--primary" disabled={!state.ready || saving || !dirty}
            onClick={() => void save()}>{saving ? '保存中…' : '应用'}</button>
          <button type="button" className="btn btn--ghost" disabled={saving || (!text && !code)}
            onClick={() => setDraft(DEFAULT_VALUES)}>恢复默认</button>
        </div>
      </FontEditor>
    </div>
  )
}

interface FontEditorProps {
  roles: Role[]
  draft: FontFamilyValues
  saved: FontFamilyValues
  children: ReactNode
  fonts: SystemFontsResult | null
  disabled: boolean
  onChange: (role: FontRole, value: string) => void
  stateOf?: (role: FontRole) => string | undefined
}

const specimen = {
  text: '窗外的光落在书页上。\nDesign is in the details.  0123456789',
  code: 'const theme = { name: "墨色", size: 16 }\nconsole.log(theme.name)  // Il1  O0',
  terminal: 'PS C:\\DSH> dsh --version\nDeepSeek Harness  0.2.0\n✓  已连接到桌面端'
}

function FontEditor({ roles, draft, saved, fonts, disabled, onChange, stateOf, children }: FontEditorProps) {
  const title = useId()
  const [active, setActive] = useState(roles[0])
  const [peek, setPeek] = useState<string | null>(null)
  const [compare, setCompare] = useState(false)
  const [samples, setSamples] = useState(specimen)
  const [sizes, setSizes] = useState({ text: 21, code: 17, terminal: 17 })
  const { key, fallback } = active
  const size = sizes[key]
  const candidate = peek ?? draft[key]
  const choose = (role: Role) => {
    setPeek(null)
    setActive(role)
  }
  return (
    <div className="fp__editor">
      <section className="fp__controls" aria-labelledby={title}>
        <h2 id={title}>字体选择</h2>
        {roles.map(role => (
          <div className="fp__row" key={role.key} data-active={active === role}>
            <button className="fp__row-heading" type="button" aria-pressed={active === role} onClick={() => choose(role)}>
              <span>{role.label}</span>
              <span className="fp__hint">{stateOf?.(role.key) ?? role.hint}</span>
            </button>
            <FontPicker label={role.label} value={draft[role.key]} fonts={fonts} disabled={disabled}
              onOpen={() => choose(role)} onPreview={setPeek} onChange={value => onChange(role.key, value)} />
          </div>
        ))}
        {children}
      </section>
      <section className="fp__samples" aria-label="实时预览">
        <div className="fp__toolbar">
          <div className="library-tabs" role="group" aria-label="预览场景">
            {roles.map(role => <button className="library-tabs__item" type="button" key={role.key}
              aria-pressed={active === role} onClick={() => transitionView('type', () => choose(role))}>{role.label.replace('字体', '')}</button>)}
          </div>
          <button type="button" className="btn btn--sm" aria-pressed={compare} onClick={() => transitionView('type', () => setCompare(!compare))}>
            <Columns2 size={15} /> 对比
          </button>
        </div>
        <div className="specimen" data-role={key} data-compare={compare}>
          {(compare ? [saved[key], candidate] : [candidate]).map((family, index) => {
            const original = compare && index === 0
            const face = fontStack(family, fallback)
            return <div className="specimen__pane" key={original ? 'original' : 'draft'}>
              <div className="specimen__meta">
                <span>{original ? '当前' : peek !== null ? '试读' : '预览'}</span>
                <span className="truncate" title={family || undefined}>{family || '默认字体'}</span>
              </div>
              <div className="specimen__letters" aria-hidden="true">
                <span key={key + face} style={{fontFamily: face}}>
                  {key === 'text' ? 'Aa 字' : key === 'code' ? '{ 01 }' : '>_'}
                </span>
              </div>
              <textarea aria-label={original ? '当前字体示例' : '编辑预览文字'} spellCheck={false} readOnly={original}
                value={samples[key]} maxLength={500} style={{ fontFamily: face, fontSize: size }}
                onChange={event => setSamples({ ...samples, [key]: event.target.value })} />
            </div>
          })}
        </div>
        <div className="fp__toolbar">
          <label className="fp__size">字号
            <input type="range" min="12" max="42" value={size} aria-label="预览字号"
              onChange={event => setSizes({ ...sizes, [key]: event.target.valueAsNumber })} />
            <output>{size} px</output>
          </label>
          <button type="button" className="btn btn--sm btn--ghost" onClick={() => {
            setSizes({ ...sizes, [key]: key === 'text' ? 21 : 17 })
            setSamples({ ...samples, [key]: specimen[key] })
          }}><RotateCcw size={14} /> 重置预览</button>
        </div>
      </section>
    </div>
  )
}

interface FontPickerProps {
  label: string
  value: string
  onOpen: () => void
  onPreview: (font: string | null) => void
  fonts: SystemFontsResult | null
  disabled: boolean
  onChange: (value: string) => void
}

function FontPicker({ label, value, fonts, disabled, onChange, onOpen, onPreview }: FontPickerProps) {
  const [open, setOpen] = useState(false)
  const [above, setAbove] = useState(false)
  const [query, setQuery] = useState('')
  const boxRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const search = query.trim()

  useEffect(() => {
    if (!open) return
    const outside = (event: MouseEvent) => {
      if (!boxRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', outside)
    return () => {
      onPreview(null)
      document.removeEventListener('mousedown', outside)
    }
  }, [open, onPreview])

  const matches = useMemo(() => {
    if (!open || !fonts) return []
    const key = search.toLowerCase()
    return key ? fonts.fonts.filter((font) => font.toLowerCase().includes(key)) : fonts.fonts
  }, [fonts, open, search])

  const exactMatch = matches.find((font) => font.toLowerCase() === search.toLowerCase())

  const close = () => {
    setOpen(false)
    triggerRef.current?.focus()
  }
  const pick = (next: string) => {
    onChange(next)
    close()
  }

  return (
    <div className="fpick" ref={boxRef}>
      <button type="button" className="fpick__trigger" disabled={disabled} ref={triggerRef}
        aria-label={`${label} · ${value || '默认'}`} aria-expanded={open} title={value || '默认字体'}
        onClick={event => {
          onOpen()
          setQuery('')
          setAbove(event.currentTarget.getBoundingClientRect().top > window.innerHeight / 2)
          setOpen(!open)
        }}>
        <span className="fpick__value truncate">{value || '默认字体'}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open ? (
        <div className="fpick__pop" data-above={above} onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            close()
          }
        }}>
          <input className="input fpick__search" autoFocus value={query} maxLength={512}
            placeholder="搜索或输入字体名" aria-label="搜索或输入字体名" spellCheck={false}
            onChange={(event) => { setQuery(event.target.value); onPreview(null) }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing || !search) return
              // pick() returns focus to the trigger. Do not let Enter activate it again.
              event.preventDefault()
              pick(exactMatch ?? search)
            }} />
          <div className="fpick__quick">
            <button type="button" className="btn btn--sm" onClick={() => pick('')}>默认字体</button>
            {search && !exactMatch ? (
              <button type="button" className="btn btn--sm truncate" title={search} onClick={() => pick(search)}>
                使用 {search}
              </button>
            ) : null}
          </div>
          {matches.length ? (
            <div className="fpick__list" onPointerLeave={() => onPreview(null)}>
              {matches.slice(0, LIST_LIMIT).map((font) => (
                <button key={font} type="button" className="fpick__item truncate" title={font}
                  onPointerEnter={() => onPreview(font)} onFocus={() => onPreview(font)}
                  aria-pressed={font === value} onClick={() => pick(font)}>{font}</button>
              ))}
            </div>
          ) : search ? <span className="fp__hint">没找到同名系统字体，可手动使用。</span> : null}
          {matches.length > LIST_LIMIT ? <span className="fp__hint">显示 {LIST_LIMIT} / {matches.length} 个字体</span> : null}
        </div>
      ) : null}
    </div>
  )
}
