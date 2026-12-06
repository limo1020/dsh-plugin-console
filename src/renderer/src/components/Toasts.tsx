import { memo, useEffect } from 'react'
import { Check, CircleAlert, Info, TriangleAlert, X } from 'lucide-react'
import type { ToastItem } from '../lib/store'
import { useConsole } from '../lib/store'

const AUTO_DISMISS_MS = 3500
const ICONS = { success: Check, error: CircleAlert, warn: TriangleAlert, info: Info }

const ToastRow = memo(function ToastRow({ item, dismiss }: { item: ToastItem; dismiss: (id: number) => void }) {
  const Icon = ICONS[item.level]

  useEffect(() => {
    if (item.level === 'error') return
    const t = window.setTimeout(() => dismiss(item.id), AUTO_DISMISS_MS)
    return () => window.clearTimeout(t)
  }, [dismiss, item.id, item.level])

  return (
    <div className={`toast toast--${item.level}`} role="status" aria-live="polite">
      <Icon className="toast__mark" size={16} strokeWidth={1.8} aria-hidden="true" />
      <div className="toast__body">
        <div className="toast__title">{item.title}</div>
        {item.detail ? <div className="toast__detail">{item.detail}</div> : null}
      </div>
      <button
        type="button"
        className="icon-btn toast__close"
        onClick={() => dismiss(item.id)}
        aria-label="关闭通知"
        title="关闭"
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  )
})

export function Toasts() {
  const { state, actions } = useConsole()
  if (state.toasts.length === 0) return null

  return (
    <div className="toasts" aria-label="通知">
      {state.toasts.map((t) => (
        <ToastRow item={t} dismiss={actions.dismissToast} key={t.id} />
      ))}
    </div>
  )
}
