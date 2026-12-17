import { useId, useRef, useState } from 'react'
import { ShieldCheck, X } from 'lucide-react'
import type { PluginRecord } from '../../../shared/types'
import { loadsAfterRestart, upgradeTargets, type UpgradeReport, type UpgradeVerdict } from '../../../shared/upgrade-check'
import { useConsole } from '../lib/store'

const labels = {
  compatible: { text: '兼容 0.3', tone: 'ok' },
  risk: { text: '可能失效', tone: 'warn' },
  unknown: { text: '无法判断', tone: 'muted' }
}
const missing: UpgradeVerdict = { status: 'unknown', reasons: ['缺少本次扫描结果，请刷新插件列表重试'] }

export function upgradeVerdict(report: UpgradeReport | null, plugin: PluginRecord) {
  return report && (report.byId[plugin.id] ?? missing)
}

export function UpgradeBadge({ verdict }: { verdict: UpgradeVerdict | null }) {
  const label = verdict ? labels[verdict.status] : { text: '检测中…', tone: 'muted' }
  return <span className={'row-status upgrade-badge row-status--' + label.tone}
    title={verdict ? ['0.3 升级检查', ...verdict.reasons].join('\n') : '正在检查 0.3 兼容性'}>{label.text}</span>
}

function UpgradeSummary({ onClose }: { onClose: () => void }) {
  const { state, actions } = useConsole()
  const report = state.upgrade
  const installed = state.plugins.filter(row => row.installed)
  const groups: Record<UpgradeVerdict['status'], PluginRecord[]> = { risk: [], unknown: [], compatible: [] }
  if (report) {
    for (const row of installed) groups[upgradeVerdict(report, row)!.status].push(row)
  }

  return <div className="recovery-overview__scroll">
    <label className="upgrade-target">目标版本
      <select value={state.upgradeTarget} onChange={event => {
        const target = upgradeTargets.find(value => value === event.target.value)
        if (target) actions.checkUpgrade(target)
      }}>
        {upgradeTargets.map(target => <option key={target}>{target}</option>)}
      </select>
    </label>
    <p>{state.activeProfile} · 磁盘已装 {installed.length} 项（含内置），下次启动将加载 {installed.filter(loadsAfterRestart).length} 项。</p>
    <p>静态检查无法验证运行时服务和权限。RC2 能启动也不代表旧插件能运行。</p>
    {!report ? <p role="status">正在检查本地插件…</p> : <>
      {report.configNotes.length > 0 && <section>
        <h3>配置提醒 · 不计入插件数</h3>
        {report.configNotes.map(note => <p key={note}>{note}</p>)}
      </section>}
      {(['risk', 'unknown', 'compatible'] as const).map(status => <section key={status}>
        <h3 className={'row-status--' + labels[status].tone}>{labels[status].text} · {groups[status].length} 项</h3>
        {status !== 'compatible' && <ul>
          {groups[status].map(row => <li key={row.id}>
            <div>
              <strong>{row.name}</strong>
              <span className="mono">{row.version ?? '版本未知'} · {loadsAfterRestart(row) ? '下次启动加载' : '下次启动不加载'}{row.builtin ? ' · 内置' : ''}</span>
              <p>{upgradeVerdict(report, row)!.reasons[0]}</p>
            </div>
            <button className="btn btn--sm" type="button" aria-label={'查看 ' + row.name + ' 的检测依据'}
              onClick={() => { onClose(); actions.select(row.id) }}>查看详情</button>
          </li>)}
        </ul>}
      </section>)}
    </>}
  </div>
}

export function UpgradeCheck() {
  const { state } = useConsole()
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="recovery-overview upgrade-trigger" popoverTarget={id}
      aria-label="升级到 0.3 前检查" title="升级到 0.3 前检查">
      <ShieldCheck size={16} aria-hidden="true" />0.3{state.upgradeTarget === '0.3.0-rc.2' ? ' RC2' : ''} 升级检查
    </button>
    <div ref={panel} id={id} role="dialog" aria-label="升级到 0.3 前检查" popover="auto"
      className="recovery-overview__body upgrade-panel" onBeforeToggle={event => setOpen(event.newState === 'open')}>
      <header>
        <h2>升级到 0.3 前检查</h2>
        <button type="button" className="icon-btn" aria-label="关闭升级检查"
          popoverTarget={id} popoverTargetAction="hide"><X size={16} /></button>
      </header>
      {open && <UpgradeSummary onClose={() => panel.current?.hidePopover()} />}
    </div>
  </>
}
