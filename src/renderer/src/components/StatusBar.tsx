import { useEffect, useState } from 'react'
import { Network } from 'lucide-react'
import type { NetHealth } from '../../../shared/types'
import { api } from '../api'
import { useConsole } from '../lib/store'
import { useDshStatus } from '../lib/useDshStatus'
import { DshControl } from './DshControl'

export function StatusBar() {
  const { state, actions, settings } = useConsole()
  const dsh = useDshStatus()
  const [network, setNetwork] = useState<NetHealth | null>(null)
  useEffect(() => {
    if (!window.dsh) return
    let alive = true
    const off = api().onNetHealthChanged((value) => { if (alive) setNetwork(value) })
    void api().netHealthGet().then((value) => { if (alive) setNetwork(value) }).catch(() => {})
    return () => { alive = false; off() }
  }, [])
  useEffect(() => { if (state.runtime?.installRoot) void dsh.reload() }, [state.runtime?.installRoot, dsh.reload])
  const mode = network?.mode ?? (settings.proxy ? 'unknown' : 'direct')
  const fallback = mode === 'direct-fallback'
  const failed = mode === 'proxy' && network?.lastProbe?.ok === false
  const label = fallback ? '已回退直连' : failed ? '代理不可用' : mode === 'proxy' ? '代理在线' : mode === 'unknown' ? '检测代理…' : '网络直连'

  return (
    <footer className="statusbar">
      <DshControl view={dsh} />
      {state.runtime?.desktopVersion ? <span className="statusbar__version mono" title="DSH 桌面端版本">
        DSH {state.runtime.desktopVersion}
      </span> : null}
      <button type="button" className={`statusbar__network${fallback || failed ? ' is-fallback' : ''}`}
        onClick={() => actions.setView('logs')} title={network?.lastProbe?.error ?? '查看网络日志'}>
        <Network size={14} strokeWidth={1.65} /> {label}
      </button>
    </footer>
  )
}
