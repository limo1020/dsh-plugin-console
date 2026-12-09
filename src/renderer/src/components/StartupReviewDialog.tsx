import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { rankStartupEvidence, type StartupEvidence } from '../../../shared/startup-evidence'
import type { PluginRecord } from '../../../shared/types'
import type { StartupReview, StartupReviewRow } from '../../../shared/startup-review'
import { planStartupIsolation, type StartupIsolationObservation, type StartupIsolationPlugin } from '../../../shared/startup-isolation'
import { api, toMessage } from '../api'
import '../styles/startup-review.css'

type Section = 'evidence' | 'baseline' | 'isolation'
const sections: { key: Section; label: string }[] = [
  { key: 'evidence', label: '加载验收与耗时' },
  { key: 'baseline', label: '上次成功启动' },
  { key: 'isolation', label: '故障隔离' }
]
const fmt = (ms: number) => ms >= 1_000 ? `${(ms / 1_000).toFixed(2)} s` : `${Number(ms.toFixed(2))} ms`

export default function StartupReviewDialog({ profile, installed, onClose }: { profile: string; installed: readonly PluginRecord[]; onClose: () => void }) {
  const heading = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [section, setSection] = useState<Section>('evidence')

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.showModal()
    return () => { if (dialog.open) dialog.close() }
  }, [])

  return (
    <dialog className="dialog dsh-startup" ref={dialogRef} aria-labelledby={heading}
      onKeyDown={(event) => { if (event.key === 'Escape') event.stopPropagation() }}
      onCancel={(event) => { event.preventDefault(); onClose() }}>
      <header className="dialog__head">
        <div><h2 id={heading} className="dialog__title">启动诊断</h2><small className="muted">当前配置：{profile}</small></div>
        <button type="button" className="icon-btn" aria-label="关闭启动诊断" onClick={onClose}><X size={17} /></button>
      </header>
      <nav className="dsh-startup__nav" aria-label="启动诊断功能">
        {sections.map(({ key, label }) => <button key={key} type="button" aria-pressed={section === key}
          className={`btn btn--sm ${section === key ? 'btn--primary' : 'btn--ghost'}`} onClick={() => setSection(key)}>{label}</button>)}
      </nav>
      <div className="dialog__body dsh-startup__body">
        <section hidden={section !== 'evidence'}><EvidencePanel profile={profile} installed={installed} /></section>
        {section === 'baseline' ? <BaselinePanel profile={profile} /> : null}
        <section hidden={section !== 'isolation'}><IsolationPanel profile={profile} /></section>
      </div>
    </dialog>
  )
}

function EvidencePanel({ profile, installed }: { profile: string; installed: readonly PluginRecord[] }) {
  const [evidence, setEvidence] = useState<StartupEvidence | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pick = async () => {
    setBusy(true)
    setError('')
    try {
      const next = await api().startupPickEvidence(profile)
      if (next) setEvidence(next)
    } catch {
      setEvidence(null)
      setError('打不开所选报告，请检查文件是否仍可读取。')
    } finally { setBusy(false) }
  }
  const observed = evidence?.status === 'available' ? evidence : null
  const measured = useMemo(() => rankStartupEvidence(observed?.plugins ?? []), [observed])
  const acceptanceRows = useMemo(() => {
    if (!observed) return []
    const observedByName = new Map(observed.plugins.map(row => [row.name, row] as const))
    for (const plugin of installed) {
      if (plugin.profile === profile && !observedByName.has(plugin.name)) {
        observedByName.set(plugin.name, { name: plugin.name, status: 'unknown', durationMs: null })
      }
    }
    return [...observedByName.values()]
  }, [observed, installed, profile])
  return (
    <div className="dsh-startup__section">
      <h3>插件加载验收</h3>
      <p className="muted">导入 DSH 的 startup 诊断日志或兼容的测量 JSON。只显示这次报告明确记录的结果；没记录的插件暂无法确认，已启用不代表已加载。</p>
      <div><button type="button" className="btn" disabled={busy} onClick={() => void pick()}>{busy ? '正在读取…' : '打开启动报告'}</button></div>
      {error ? <p role="alert" className="dsh-startup__warning">{error}</p> : null}
      {evidence?.status === 'unavailable' ? <p role="status" className="dsh-startup__warning">
        {evidence.reason === 'profile-mismatch' ? '报告不是当前配置的，未用于验收。' :
          evidence.reason === 'too-large' ? '报告太大，未读取。' : '没有识别出可核对的启动报告。'}
      </p> : null}
      <h3>启动耗时排行</h3>
      {measured.length ? <table className="dsh-startup__table">
        <thead><tr><th>插件</th><th>已测耗时</th></tr></thead>
        <tbody>{measured.map(row => <tr key={row.name}><th scope="row">{row.name}</th><td className="mono">{fmt(row.durationMs!)}</td></tr>)}</tbody>
      </table> : <p className="muted">暂无逐插件实测数据。普通失败日志没有耗时，插件台不会用包体积或总启动时间猜测。</p>}
      {observed ? <>
        <p role="status" className="muted">
          {observed.source === 'dsh-startup-log' ? 'DSH 启动日志' : '外部测量报告'} · {new Date(observed.session.observedAt).toLocaleString()}。只代表所选报告，不代表正在运行的进程。
        </p>
        {acceptanceRows.length ? <table className="dsh-startup__table">
          <thead><tr><th>插件</th><th>加载结果</th></tr></thead>
          <tbody>{acceptanceRows.map(row => <tr key={row.name}><th scope="row">{row.name}</th>
            <td>{row.status === 'loaded' ? '报告显示已加载' : row.status === 'failed' ? '报告显示加载失败' : '暂无法确认'}</td>
          </tr>)}</tbody>
        </table> : <p className="muted">报告没有可对应到包名的插件记录。</p>}
      </> : null}
    </div>
  )
}

function pluginState(row: StartupReviewRow | null) {
  return row ? `${row.version ?? '版本未知'} · ${row.enabled ? '配置启用' : '配置未启用'}` : '未安装'
}

function BaselinePanel({ profile }: { profile: string }) {
  const [review, setReview] = useState<StartupReview | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let alive = true
    void api().startupReview(profile).then((value) => { if (alive) setReview(value) }).catch((err) => {
      if (alive) setError(toMessage(err))
    })
    return () => { alive = false }
  }, [profile, refresh])
  const reload = () => { setReview(null); setConfirmed(false); setError(''); setNotice(''); setRefresh(value => value + 1) }
  const save = async () => {
    if (!review || !confirmed) return
    setSaving(true)
    setError('')
    try {
      setReview(await api().startupSaveBaseline(profile, review.fingerprint))
      setConfirmed(false)
      setNotice('已记录这次由你确认成功的配置。')
    } catch (err) { setError(toMessage(err)); setConfirmed(false) }
    finally { setSaving(false) }
  }
  return (
    <section className="dsh-startup__section">
      <h3>对比上次成功启动的配置</h3>
      <p className="muted">仅保存在插件台本机，不会回滚或改写 DSH 配置。版本和启停是配置差异，不能单独证明故障原因。</p>
      {error ? <p role="alert" className="dsh-startup__warning">{error}</p> : null}
      {notice ? <p role="status">{notice}</p> : null}
      {review ? <>
        {review.baseline ? <>
          <p>{new Date(review.baseline.observedAt).toLocaleString()} · {review.baseline.kind === 'manual' ? '手动确认' : '经确认的启动证据'} · {review.baseline.pluginCount} 个插件</p>
          {review.configurationChanged === true ? <p className="dsh-startup__warning">检测到 DSH 配置文件变化。加载顺序、全局补丁等变化可能不会出现在下方插件差异中。</p> : null}
          {review.configurationChanged === null ? <p className="muted">旧基线没有核对 DSH 全局补丁，无法判断配置文件是否一致。下面仍显示可比较的插件差异。</p> : null}
          {review.differences.length ? <table className="dsh-startup__table">
            <thead><tr><th>插件</th><th>上次成功时</th><th>当前</th></tr></thead>
            <tbody>{review.differences.map(row => <tr key={row.name}><th scope="row">{row.name}</th><td>{pluginState(row.before)}</td><td>{pluginState(row.after)}</td></tr>)}</tbody>
          </table> : <p className="muted">没有检测到插件新增、移除、版本或启停变化。</p>}
        </> : <p className="muted">尚未建立成功基线。请在亲自确认启动正常后记录。</p>}
        <label className="dsh-startup__confirm">
          <input type="checkbox" checked={confirmed} disabled={saving} onChange={event => setConfirmed(event.currentTarget.checked)} />
          我已用当前这份未变更的配置启动 DSH，并亲自确认能正常使用。
        </label>
        <div className="dsh-startup__actions">
          <button type="button" className="btn btn--primary" disabled={!confirmed || saving} onClick={() => void save()}>
            {saving ? '正在记录…' : review.baseline ? '替换成功基线' : '记录成功基线'}
          </button>
          <button type="button" className="btn" disabled={saving} onClick={reload}>重新核对配置</button>
        </div>
      </> : error ? <div><button type="button" className="btn" onClick={reload}>重试</button></div> : <p role="status">正在核对配置…</p>}
    </section>
  )
}

function IsolationPanel({ profile }: { profile: string }) {
  const [snapshot, setSnapshot] = useState<StartupIsolationPlugin[] | null>(null)
  const [observations, setObservations] = useState<StartupIsolationObservation[]>([])
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const plan = useMemo(() => snapshot ? planStartupIsolation(snapshot, observations) : null, [snapshot, observations])
  const start = async () => {
    setBusy(true)
    setNotice('')
    try {
      const rows = await api().plugins(profile, { strict: true })
      setSnapshot(rows.map(({ name, installed, inBundles, disabled, disabledInPatch, builtin, removable, bundleIndex }) =>
        ({ name, installed, inBundles, disabled, disabledInPatch, builtin, removable, bundleIndex })))
      setObservations([])
    } catch (err) { setNotice(toMessage(err)) }
    finally { setBusy(false) }
  }
  const answer = (value: StartupIsolationObservation) => {
    setNotice('')
    setObservations(items => [...items, value])
  }
  const copy = async () => {
    if (!plan) return
    try {
      await api().activityCopy([`本轮启用（按加载顺序）：`, ...plan.activeNames, '', '本轮排除：', ...plan.excludedNames].join('\n'))
      setNotice('本轮名单已复制。')
    } catch { setNotice('复制失败，可以选中名单手动复制。') }
  }
  return (
    <div className="dsh-startup__section">
      <h3>故障隔离</h3>
      <p className="muted">只给排查组合。请在单独的测试配置里按名单试，再回来记录结果。插件台不会动日常配置、创建或启动测试实例。</p>
      {plan ? <>
        <p role="status">{plan.message}</p>
        {!!plan.candidateNames.length && plan.status === 'complete' ? <p>待核对：<span className="mono">{plan.candidateNames.join('、')}</span></p> : null}
        {plan.status === 'probe' ? <>
          <p className="muted">第 {plan.observationCount + 1} 轮 · 受保护的 {plan.protectedNames.length} 项始终保留</p>
          <div className="dsh-startup__groups">
            <details open><summary>本轮启用（{plan.activeNames.length}）</summary><p className="mono selectable">{plan.activeNames.join('、') || '无'}</p></details>
            <details open><summary>本轮排除（{plan.excludedNames.length}）</summary><p className="mono selectable">{plan.excludedNames.join('、') || '无'}</p></details>
          </div>
          <div className="dsh-startup__actions">
            <button className="btn" type="button" onClick={() => answer('reproduced')}>故障复现</button>
            <button className="btn" type="button" onClick={() => answer('not-reproduced')}>没有复现</button>
            <button className="btn" type="button" onClick={() => answer('unclear')}>不确定</button>
            <button className="btn btn--ghost" type="button" onClick={() => void copy()}>复制名单</button>
          </div>
        </> : null}
      </> : null}
      {notice ? <p role="status">{notice}</p> : null}
      {(!plan || plan.status !== 'probe') ? <div>
        <button type="button" className="btn" disabled={busy} onClick={() => void start()}>
          {busy ? '正在读取…' : plan ? '重新开始' : '生成第一轮名单'}
        </button>
      </div> : null}
    </div>
  )
}
