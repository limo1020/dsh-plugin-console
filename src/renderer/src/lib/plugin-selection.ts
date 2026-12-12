import { MAX_OP_TARGETS } from '../../../shared/ipc'
import type { OpRequest, OpResult, PluginRecord } from '../../../shared/types'
import { declaredDisableImpact, disableImpactNotice } from './disable-impact'
import { sameInstallation } from './foreground-refresh'
import type { ConfirmRequest, ConsoleState, ToastLevel } from './store'

interface SelectionRuntime {
  readState: () => Pick<ConsoleState, 'activeProfile' | 'picks' | 'plugins'>
  requestConfirm: (request: ConfirmRequest) => void
  runOp: (request: OpRequest, label: string) => Promise<OpResult | null>
  toast: (level: ToastLevel, title: string) => void
}

function describe(p: PluginRecord): string {
  const state = p.brokenLink ? '链接失效' : !p.installed ? '未安装' : p.disabled ? '已停用' : p.inBundles ? '已纳入' : '未纳入'
  return `${p.name}${p.version ? ` ${p.version}` : ''}（${state}${p.builtin ? '，官方内置' : ''}）`
}

/** 一次确认只发送所列名单。主进程在同一把锁里维护顺序和依赖，每批只刷新一次清单。 */
export function createSelectionActions({ readState, requestConfirm, runOp, toast }: SelectionRuntime) {
  async function select(kind: 'disable' | 'enable' | 'uninstall') {
    const { activeProfile: profile, picks, plugins } = readState()
    if (!profile) return
    const selected = new Set(picks)
    const list = plugins.filter((p) => p.profile === profile && selected.has(p.name) &&
      (kind === 'uninstall' ? p.removable : p.installed && p.disabled === (kind === 'enable')))
    const verb = { disable: '停用', enable: '启用', uninstall: '卸载' }[kind]
    if (!list.length) return toast('info', `勾选的插件中没有可以${verb}的项`)
    const impact = kind === 'disable' ? disableImpactNotice(declaredDisableImpact(plugins, list)) : undefined
    requestConfirm({
      title: `${verb}选中的 ${list.length} 个包？`,
      banner: impact ? { level: 'warn', text: impact } : undefined,
      message: `配置「${profile}」：` + {
        disable: '从加载列表中移除，不删除已安装的文件。之后仍可重新启用。',
        enable: '放回加载列表，已记录位置的插件按原顺序恢复。',
        uninstall: '卸载以下插件。本地链接的插件只会解除链接。'
      }[kind],
      bullets: list.map(describe),
      notes: ['重启 DSH 后生效。'],
      confirmLabel: `${verb}选中`,
      danger: kind === 'uninstall',
      onConfirm: async () => {
        for (let i = 0; i < list.length; i += MAX_OP_TARGETS) {
          const state = readState()
          if (state.activeProfile !== profile) return toast('warn', '配置已切换，没有继续操作')
          const current = new Map(state.plugins.map((p) => [p.id, p]))
          const group = list.slice(i, i + MAX_OP_TARGETS)
          for (const rec of group) {
            const now = current.get(rec.id)
            if (!now || !sameInstallation(now, rec) || now.disabled !== rec.disabled || now.removable !== rec.removable) {
              return toast('warn', '插件已变化，请刷新后重新确认')
            }
          }
          const targets = group.map((p) => p.name)
          const result = await runOp({ kind, profile, targets }, `${verb} ${targets.length} 个包`)
          if (!result?.ok) {
            const rest = list.length - i - group.length
            if (rest) toast('warn', `本批未完成，剩余 ${rest} 个包没有执行`)
            break
          }
        }
      }
    })
  }

  return {
    disableSelected: () => select('disable'),
    enableSelected: () => select('enable'),
    uninstallSelected: () => select('uninstall')
  }
}
