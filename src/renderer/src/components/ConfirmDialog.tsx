import { Fragment, useEffect, useRef } from 'react'
import { useConsole } from '../lib/store'

export function ConfirmDialog() {
  const { state, actions } = useConsole()
  const req = state.confirm
  const busy = state.confirmBusy
  const cancelRef = useRef<HTMLButtonElement | null>(null)
  const confirmRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!req) return
    cancelRef.current?.focus()
  }, [req])

  // busy 期间弹窗还在原地（onConfirm 起了头才关），焦点不能跑出弹窗
  useEffect(() => {
    if (busy) confirmRef.current?.focus()
  }, [busy])

  if (!req) return null

  const banner = req.banner ?? null
  const kv = req.kv ?? []
  const notes = req.notes ?? []

  return (
    <div
      className="overlay overlay--confirm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) actions.cancelConfirm()
      }}
    >
      <div
        className={`dialog dialog--confirm${req.danger ? ' dialog--danger' : ''}${
          busy ? ' dialog--busy' : ''
        }`}
        role="alertdialog"
        aria-modal="true"
        aria-label={req.title}
        aria-busy={busy}
      >
        <div className="dialog__head">
          <span className="dialog__title">{req.title}</span>
        </div>

        <div className="dialog__body">
          <p className="dialog__message selectable">{req.message}</p>

          {kv.length > 0 ? (
            <div className="kv dialog__kv">
              {kv.map((row, i) => (
                <Fragment key={i}>
                  <span className="kv__k">{row.key}</span>
                  <span className={`kv__v${row.mono ? ' mono' : ''} selectable`}>{row.value}</span>
                </Fragment>
              ))}
            </div>
          ) : null}

          {req.bullets && req.bullets.length > 0 ? (
            <ul className="dialog__bullets">
              {req.bullets.map((b, i) => (
                <li key={i}>{b}</li>
              ))}
            </ul>
          ) : null}

          {banner ? (
            <div
              className={`banner banner--${
                banner.level === 'warn' ? 'warn' : banner.level === 'danger' ? 'danger' : 'info'
              } dialog__banner`}
              role="status"
            >
              <span aria-hidden="true">
                {banner.level === 'warn' ? '▲' : banner.level === 'danger' ? '✕' : 'ⓘ'}
              </span>
              <span>{banner.text}</span>
            </div>
          ) : null}

          {notes.length > 0 ? (
            <ul className="dialog__notes">
              {notes.map((n, i) => (
                <li key={i} className="dialog__note">
                  {n}
                </li>
              ))}
            </ul>
          ) : null}

        </div>

        <div className="dialog__foot">
          <span className="dialog__foot-note muted">
            {busy ? '正在执行…' : ''}
          </span>
          <div className="dialog__foot-actions">
            <button
              ref={cancelRef}
              type="button"
              className="btn btn--ghost"
              onClick={actions.cancelConfirm}
              disabled={busy}
            >
              {req.cancelLabel ?? '取消'}
            </button>
            <button
              ref={confirmRef}
              type="button"
              className={`btn ${req.danger ? 'btn--danger' : 'btn--primary'}${
                busy ? ' is-loading' : ''
              }`}
              onClick={() => actions.resolveConfirm(true)}
              disabled={busy}
              aria-busy={busy}
            >
              {busy ? <span className="spinner spinner--sm" /> : null}
              {req.confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
