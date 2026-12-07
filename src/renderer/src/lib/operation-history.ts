import type { ActivityEntry, OpKind } from '../../../shared/types'
import { OPERATION_LABELS } from './failure-diagnosis'

const kindsByLabel = new Map(Object.entries(OPERATION_LABELS).map(([kind, label]) => [label, kind as OpKind]))
const completion = /^(.*?)(部分完成|完成|失败) · (.+)$/s
const resultDetail = /^耗时 \d+ ms · 退出码 (—|-?\d+)(?:\r?\n|$)/

export type OperationHistoryState = 'success' | 'warning' | 'partial' | 'failed' | 'cancelled' | 'running' | 'unrecorded'

export interface OperationHistoryItem {
  id: string
  kind: OpKind | null
  profile?: string
  at: number
  status: OperationHistoryState
  exitCode: number | null
  message: string
  lines: readonly ActivityEntry[]
}

export const HISTORY_STATUS: Record<OperationHistoryState, string> = {
  success: '完成', warning: '完成，有警告', partial: '部分完成', failed: '失败', cancelled: '已取消',
  running: '进行中', unrecorded: '无结果记录'
}

export function readOperationHistory(entries: readonly ActivityEntry[], activeRunId?: string | null): OperationHistoryItem[] {
  const runs = new Map<string, ActivityEntry[]>()
  for (const entry of entries) {
    if (entry.source !== 'operations' || !entry.runId) continue
    const run = runs.get(entry.runId)
    if (run) run.push(entry)
    else runs.set(entry.runId, [entry])
  }

  const result: OperationHistoryItem[] = []
  for (const [id, lines] of runs) {
    lines.sort((a, b) => a.at - b.at)
    let kind: OpKind | null = null
    let profile: string | undefined
    let at = lines.at(-1)?.at ?? 0
    let status: OperationHistoryState = id === activeRunId ? 'running' : 'unrecorded'
    let exitCode: number | null = null
    let message: string = HISTORY_STATUS[status]

    for (const line of lines) {
      const [label, ...tail] = line.message.split(' · ')
      const startedKind = label ? kindsByLabel.get(label) : undefined
      if (startedKind && line.level === 'info' && tail.length && !profile) {
        kind = startedKind
        profile = tail.join(' · ')
      }
      const detail = line.detail?.match(resultDetail)
      const finish = detail && line.message.match(completion)
      const finishedKind = finish?.[1] ? kindsByLabel.get(finish[1]) : undefined
      if (!finish || !finishedKind || !detail) continue
      kind = finishedKind
      at = line.at
      const parsed = Number(detail[1])
      exitCode = Number.isSafeInteger(parsed) ? parsed : null
      const endedAs = finish[2]
      message = finish[3] ?? line.message
      status = endedAs === '完成'
        ? (exitCode !== null && exitCode !== 0) || message.includes('安装命令有警告') ? 'warning' : 'success'
        : /操作已取消|(?:更新|安装|回退)(?:已)?取消/.test(message)
          ? 'cancelled' : endedAs === '部分完成' ? 'partial' : 'failed'
    }
    result.push({ id, kind, profile, status, exitCode, at, message, lines })
  }
  return result.sort((a, b) => b.at - a.at)
}

export function operationHistoryMatches(item: OperationHistoryItem, query: string): boolean {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!tokens.length) return true
  const headings = [item.id, item.kind ? OPERATION_LABELS[item.kind] : '', item.profile ?? '', HISTORY_STATUS[item.status], item.message]
    .map((value) => value.toLowerCase())
  return tokens.every((token) => headings.some((line) => line.includes(token)) ||
    item.lines.some((line) => line.message.toLowerCase().includes(token) || line.detail?.toLowerCase().includes(token)))
}

export function operationHistoryEvidence(item: OperationHistoryItem): string[] {
  return [item.message, ...item.lines.slice(-64).flatMap((line) => line.detail ? [line.message, line.detail] : [line.message])]
}
