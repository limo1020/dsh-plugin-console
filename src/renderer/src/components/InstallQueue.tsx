import { useSyncExternalStore } from 'react'
import { useConsole } from '../lib/store'
import { sameQueueProfile, type QueueEntry } from '../lib/local-install-queue'
import '../styles/install-queue.css'

const LABEL: Record<QueueEntry['status'], string> = {
  pending: '等待安装',
  running: '正在安装',
  succeeded: '已安装',
  partial: '部分完成',
  failed: '未完成',
  cancelled: '已取消'
}

export function InstallQueue() {
  const { actions, state } = useConsole()
  const queue = actions.installQueue
  const { entries, running } = useSyncExternalStore(queue.subscribe, queue.getSnapshot)
  if (!entries.length) return null
  const profile = state.profiles.find(item => item.name === state.activeProfile)
  const pending = entries.filter(entry => entry.status === 'pending' && sameQueueProfile(entry, profile)).length
  return (
    <section className="install-queue" aria-label="本地安装队列">
      <header className="install-queue__header">
        <div>
          <h3>本地安装队列</h3>
          <p className="muted" role="status">
            {running ? '正在顺序安装。' : '只在本次会话保留。遇到未完成的安装会暂停。'} 当前配置待安装：{pending}
          </p>
        </div>
        <button className="btn btn--ghost" type="button" onClick={() => void actions.startInstallQueue()}
          disabled={running || !!state.op || !pending}>
          开始队列
        </button>
      </header>
      <ul className="install-queue__list">
        {entries.map(entry => (
          <li key={entry.id} className="install-queue__entry">
            <div>
              <span className="mono">{entry.spec}</span>
              <p className="muted" title={entry.target.dir}>
                {entry.profile}{!sameQueueProfile(entry, profile) ? ' · 非当前配置' : ''}
              </p>
              {entry.message && <p className="muted">{entry.message}</p>}
            </div>
            <span>{LABEL[entry.status]}</span>
            {entry.status === 'pending' && (
              <button className="linkbtn" type="button" onClick={() => queue.cancel(entry.id)}
                aria-label={`取消排队 ${entry.spec}`}>
                取消
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
