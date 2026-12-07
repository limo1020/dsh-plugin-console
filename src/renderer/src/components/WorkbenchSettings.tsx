import { useState } from 'react'
import { api } from '../api'
import { useConsole } from '../lib/store'
import { getStartupTimings } from '../lib/startup-timings'
import { readUpdateReminders, updateReminderCandidates, writeUpdateReminders } from '../lib/update-reminders'

export function UpdateReminderSettings() {
  const { state, actions } = useConsole()
  const [prefs, setPrefs] = useState(readUpdateReminders)
  const ignored = new Set(prefs.ignored)
  const candidates = updateReminderCandidates(state.plugins.filter((row) => row.profile === state.activeProfile))
  const save = (enabled: boolean, keys: string[]) => {
    try {
      writeUpdateReminders({ enabled, ignored: keys })
      setPrefs(readUpdateReminders())
    } catch {
      actions.toast('error', '未能保存本机提醒偏好')
    }
  }

  return (
    <div className="field">
      <label className="switch settings__switch">
        <input type="checkbox" checked={prefs.enabled} onChange={(event) => save(event.target.checked, prefs.ignored)} />
        自动检查后提醒有可更新插件
      </label>
      <span className="field__hint">默认关闭。只显示站内提示，不增加检查频率，也不自动下载或安装。锁定的插件不会提醒。</span>
      {candidates.length ? (
        <details className="workbench-settings__details">
          <summary>管理此配置的版本提醒（{candidates.length}）</summary>
          <ul className="workbench-settings__list">
            {candidates.map(({ key, plugin }) => (
              <li key={key}>
                <label className="switch settings__switch">
                  <input type="checkbox" checked={ignored.has(key)} onChange={(event) =>
                    save(prefs.enabled, event.target.checked ? [...prefs.ignored, key] : prefs.ignored.filter((item) => item !== key))} />
                  <span>忽略 {plugin.name} · {plugin.latestVersion}</span>
                </label>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {prefs.ignored.length ? <div className="field__row">
        <button type="button" className="btn btn--sm btn--ghost" onClick={() => save(prefs.enabled, [])}>
          清空已忽略版本（{prefs.ignored.length}）
        </button>
      </div> : null}
    </div>
  )
}

export function WorkbenchHealth({ profile }: { profile: string | null }) {
  const { state } = useConsole()
  const [report, setReport] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)

  const inspect = async () => {
    setBusy(true)
    setReport(null)
    try {
      const service = api()
      const [runtime, list, network] = await Promise.allSettled([
        service.runtimeInfo(),
        profile ? service.plugins(profile, { strict: true }) : Promise.resolve(null),
        service.netHealthGet()
      ])
      const lines: string[] = []
      if (runtime.status === 'fulfilled') {
        const value = runtime.value
        lines.push(
          value.installRoot ? `DSH 桌面端：已识别（${value.desktopVersion ?? '版本未识别'}）` : 'DSH 桌面端：未识别，可单独使用插件台',
          value.nodePath && value.pnpmPath
            ? `安装运行时：已定位 Node / pnpm（${value.runtimeSource === 'dsh' ? 'DSH 随包' : '插件台随包'}，未试运行）`
            : '安装运行时：Node 或 pnpm 未定位，请检查环境设置'
        )
      } else {
        lines.push('DSH 桌面端 / 安装运行时：无法读取环境信息')
      }
      lines.push(!profile ? '配置：没有选中的 profile'
        : list.status === 'fulfilled' && list.value !== null ? `配置 ${profile}：清单可读，${list.value.length} 条记录`
        : `配置 ${profile}：无法读取完整清单，请检查路径和配置文件`)
      const modes = { proxy: '使用代理', direct: '直连', 'direct-fallback': '代理不可用，已回退直连', unknown: '状态未确定' }
      lines.push(network.status === 'fulfilled' ? `网络：${modes[network.value.mode]}（读取现有状态，未发起探活）`
        : '网络：无法读取现有状态')
      const timing = getStartupTimings()
      const show = (value: number | null) => value === null ? '未记录' : `${value} ms`
      lines.push(`本次渲染：界面提交 ${show(timing.shell)} · 清单可操作 ${show(timing.plugins)} · 自动检查耗时 ${show(timing.remote)}`)
      setReport(lines)
    } catch {
      setReport(['无法连接插件台本地服务，未进行更改。'])
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="field">
      <div className="field__row">
        <button type="button" className="btn btn--sm" disabled={busy || Boolean(state.op)}
          onClick={() => void inspect()}>{busy ? '检查中…' : '运行只读健康检查'}</button>
      </div>
      <span className="field__hint">只读取安装检测结果、选中配置及现有网络状态。不改配置、不联网。界面用时从页面导航计，不是从双击程序计。</span>
      {report ? <ul className="workbench-settings__list" role="status">{report.map((line) => <li key={line}>{line}</li>)}</ul> : null}
    </div>
  )
}
