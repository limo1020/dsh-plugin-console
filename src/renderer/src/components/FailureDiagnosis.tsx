import type { Ref } from 'react'
import { Copy, TriangleAlert } from 'lucide-react'
import type { FailureDiagnosis as Diagnosis } from '../lib/failure-diagnosis'
import '../styles/failure-diagnosis.css'

export function FailureDiagnosis({ diagnosis, onCopy, buttonRef, disabled }: {
  diagnosis: Diagnosis
  onCopy: () => void
  buttonRef?: Ref<HTMLButtonElement>
  disabled?: boolean
}) {
  return (
    <div className="failure-diagnosis">
      <div className="failure-diagnosis__content">
        <p className="failure-diagnosis__title">
          <TriangleAlert size={15} aria-hidden="true" /><strong>{diagnosis.title}</strong>
        </p>
        <p>{diagnosis.suggestion}</p>
        {diagnosis.codes.length ? <p className="mono failure-diagnosis__codes">{diagnosis.codes.join(' · ')}</p> : null}
      </div>
      <button type="button" className="btn btn--sm" ref={buttonRef} disabled={disabled} onClick={onCopy}
        title="只复制诊断结论和错误码，不含原始日志、包名或路径">
        <Copy size={13} aria-hidden="true" /> 复制脱敏诊断
      </button>
    </div>
  )
}
