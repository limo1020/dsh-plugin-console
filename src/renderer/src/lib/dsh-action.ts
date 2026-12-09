import type { DshActionResult } from '../../../shared/types'
import type { ConfirmRequest } from './store'

type DshResult = Pick<DshActionResult, 'ok' | 'message'>

interface DshActionOptions<T extends DshResult> {
  confirm: ConfirmRequest
  execute: () => Promise<T>
  success: string
  failure: string
  exception?: string
}

export function createDshAction(
  ask: (request: ConfirmRequest) => Promise<boolean>,
  toast: (level: 'success' | 'error', title: string, detail?: string) => void,
  errorMessage: (error: unknown) => string
) {
  return async <T extends DshResult>({ confirm, execute, success, failure, exception }: DshActionOptions<T>): Promise<T | null> => {
    if (!(await ask(confirm))) return null
    try {
      const result = await execute()
      toast(result.ok ? 'success' : 'error', result.ok ? success : failure, result.message)
      return result
    } catch (error) {
      toast('error', exception ?? failure, errorMessage(error))
      return null
    }
  }
}
