import { Fragment, useId, useLayoutEffect, useMemo, useRef, type KeyboardEvent } from 'react'
import { api, toMessage } from '../api'
import { diagnoseFailure, formatDiagnosticCopy, opResultEvidence } from '../lib/failure-diagnosis'
import { FailureDiagnosis } from './FailureDiagnosis'
import { useConsole } from '../lib/store'
import { UPDATE_STATUS_TEXT } from '../lib/update-feedback'
import { UpdateReleaseNotes, useUpdateReleaseNotes } from './UpdateReleaseNotes'

export function ConfirmDialog() {
  const { state, actions } = useConsole()
  const req = state.confirm
  const releaseNotes = useUpdateReleaseNotes(req?.updateRows)
  const busy = state.confirmBusy
  const open = Boolean(req)
  const messageId = useId()
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const cancelRef = useRef<HTMLButtonElement | null>(null)
  const confirmRef = useRef<HTMLButtonElement | null>(null)
  const diagnosisButtonRef = useRef<HTMLButtonElement | null>(null)
  const operationFailure = req?.operationFailure
  const failureEvidence = useMemo(() => operationFailure ? opResultEvidence(operationFailure) : [], [operationFailure])
  const diagnosis = useMemo(() => operationFailure ? diagnoseFailure(failureEvidence) : null, [operationFailure, failureEvidence])

  const copyFailure = async () => {
    if (!operationFailure || !diagnosis) return
    try {
      await api().activityCopy(formatDiagnosticCopy({
        kind: operationFailure.kind,
        at: operationFailure.endedAt,
        exitCode: operationFailure.code,
        partial: Boolean(operationFailure.partial),
        cancelled: diagnosis.title === '操作已取消'
      }, failureEvidence))
      actions.toast('success', '已复制脱敏诊断')
    } catch (error) {
      actions.toast('error', '无法复制诊断', toMessage(error))
    }
  }

  useLayoutEffect(() => {
    if (!open) return
    const previous = document.activeElement
    const keepFocus = (event: FocusEvent) => {
      const dialog = dialogRef.current
      if (!dialog || dialog.contains(event.target as Node)) return
      const cancel = cancelRef.current
      const next = cancel && !cancel.disabled ? cancel : confirmRef.current && !confirmRef.current.disabled ? confirmRef.current : dialog
      next.focus({ preventScroll: true })
    }
    document.addEventListener('focusin', keepFocus)
    return () => {
      document.removeEventListener('focusin', keepFocus)
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true })
      }
    }
  }, [open])

  useLayoutEffect(() => {
    if (!req) return
    // Busy buttons are disabled. Focus the dialog itself rather than the page.
    const next = busy ? dialogRef.current : cancelRef.current ?? confirmRef.current
    next?.focus({ preventScroll: true })
  }, [req, busy])

  const keepTabInside = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return
    const items: HTMLElement[] = []
    if ((req?.updateRows?.length || diagnosis) && bodyRef.current) items.push(bodyRef.current)
    if (diagnosisButtonRef.current && !diagnosisButtonRef.current.disabled) items.push(diagnosisButtonRef.current)
    items.push(...Array.from(bodyRef.current?.querySelectorAll<HTMLElement>('.update-release-notes > summary') ?? []))
    if (cancelRef.current && !cancelRef.current.disabled) items.push(cancelRef.current)
    if (confirmRef.current && !confirmRef.current.disabled) items.push(confirmRef.current)
    const active = document.activeElement
    const first = items[0]
    const last = items[items.length - 1]
    if (!first || !last) {
      event.preventDefault()
      dialogRef.current?.focus({ preventScroll: true })
    } else if ((event.shiftKey && active === first) || (!event.shiftKey && active === last) ||
        !items.some((item) => item === active)) {
      event.preventDefault()
      const next = event.shiftKey ? last : first
      next.focus({ preventScroll: true })
    }
  }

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
        ref={dialogRef}
        tabIndex={-1}
        onKeyDown={keepTabInside}
        role="alertdialog"
        aria-modal="true"
        aria-label={req.title}
        aria-describedby={messageId}
        aria-busy={busy}
      >
        <div className="dialog__head">
          <span className="dialog__title">{req.title}</span>
        </div>

        <div className="dialog__body" ref={bodyRef} tabIndex={req.updateRows?.length || diagnosis ? 0 : undefined}>
          <p id={messageId} className="dialog__message selectable">{req.message}</p>
          {diagnosis ? <FailureDiagnosis diagnosis={diagnosis} onCopy={() => void copyFailure()}
            buttonRef={diagnosisButtonRef} disabled={busy} /> : null}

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

          {req.updateRows?.length ? (
            <ul className="update-review" aria-label={req.updateRows.some((row) => 'status' in row) ? '逐项更新结果' : '计划更新的插件'}>
              {req.updateRows.map((row) => (
                <li key={row.name} className="update-review__item">
                  <div className="update-review__heading">
                    <strong>{row.name}</strong>
                    {'status' in row ? (
                      <span className="update-review__status" data-status={row.status}>{UPDATE_STATUS_TEXT[row.status]}</span>
                    ) : null}
                  </div>
                  <div className="update-review__versions">
                    <span>原版 <code>{row.before ?? '未知'}</code></span>
                    <span aria-hidden="true">→</span>
                    <span>目标 <code>{row.target ?? '未知'}</code></span>
                    {'actual' in row ? <span>实际 <code>{row.actual ?? '未核实'}</code></span> : null}
                  </div>
                  {row.detail ? <p className="update-review__detail selectable">{row.detail}</p> : null}
                  {'releaseProfile' in row && row.releaseProfile ? <UpdateReleaseNotes {...releaseNotes(row.name)} /> : null}
                </li>
              ))}
            </ul>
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
          <span className="dialog__foot-note muted" role="status">
            {busy ? '正在执行…' : ''}
          </span>
          <div className="dialog__foot-actions">
            {req.closeOnly ? null : <button
              ref={cancelRef}
              type="button"
              className="btn btn--ghost"
              onClick={actions.cancelConfirm}
              disabled={busy}
            >
              {req.cancelLabel ?? '取消'}
            </button>}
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
