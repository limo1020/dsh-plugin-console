import type { OpKind, OpResult } from '../../../shared/types'

export const OPERATION_LABELS: Record<OpKind, string> = {
  install: '安装插件',
  'install-manifest': '导入清单',
  update: '更新插件',
  'update-all': '批量更新',
  uninstall: '卸载插件',
  rollback: '回退插件',
  'hold-update': '锁定批量更新',
  'unhold-update': '解除批量更新锁定',
  enable: '启用插件',
  disable: '停用插件',
  repair: '修复依赖'
}

interface FailureRule {
  title: string
  suggestion: string
  codes?: readonly string[]
  wording?: RegExp
}

const RULES = [
  { title: '操作已取消', suggestion: '先确认实际安装状态；如果仍需要，再从原操作重新发起。',
    wording: /操作已取消|更新(?:已)?取消|安装(?:已)?取消|回退(?:已)?取消/i },
  { title: '系统报告安全保护拦截', suggestion: '查看 Windows 安全中心的「保护历史记录」，核对时间和被拦文件；不要关闭防护或添加排除项。',
    codes: ['ERROR_VIRUS_INFECTED', 'ERROR_VIRUS_DELETED', '0x800700E1', '0x800700E2'],
    wording: /(?:the file contains a virus or potentially unwanted software|文件包含病毒或潜在的垃圾软件)/i },
  { title: '运行时未找到', suggestion: '在设置里核对 DSH 数据目录和运行时是否可用，再重新检查环境。',
    wording: /找不到 node|找不到 pnpm|没找到 Node|没找到 pnpm|未找到 DSH|缺少(?:所需)?运行时/i },
  { title: '供应链安全策略阻止安装', suggestion: '核对包来源，按现有审批规则处理或等待版本过冷却期，不要用开关绕过。',
    codes: ['ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED', 'ERR_PNPM_IGNORED_BUILDS', 'ERR_PNPM_MINIMUM_RELEASE_AGE'],
    wording: /构建脚本未获批准|供应链冷却策略拦下/ },
  { title: '版本或运行时不兼容', suggestion: '核对插件要求的 DSH、Node 和依赖版本；必要时选一个已知兼容的插件版本。',
    codes: ['ERR_PNPM_PEER_DEP_ISSUES', 'ERR_PNPM_UNSUPPORTED_ENGINE'],
    wording: /与当前 DSH 不兼容|不兼容当前 DSH|依赖版本冲突/i },
  { title: '远端找不到包、版本或仓库', suggestion: '核对包名、版本和来源；私有仓库还需确认当前账号有访问权。',
    codes: ['ERR_PNPM_FETCH_404', 'ERR_PNPM_NO_MATCHING_VERSION', 'ETARGET'],
    wording: /repository not found|no matching version found/i },
  { title: '远端拒绝访问', suggestion: '确认包或仓库的访问权限以及当前 registry/代理设置，不要把令牌贴到日志或聊天里。',
    codes: ['ERR_PNPM_FETCH_401', 'ERR_PNPM_FETCH_403', 'ENEEDAUTH', 'E401', 'E403'] },
  { title: '网络连接或证书校验失败', suggestion: '到设置测试 registry 和代理；检查网络、系统时间与证书，不要关闭证书校验。',
    codes: ['ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'ERR_SOCKET_TIMEOUT',
      'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'CERT_HAS_EXPIRED',
      'ERR_PNPM_FETCH_500', 'ERR_PNPM_FETCH_502', 'ERR_PNPM_FETCH_503', 'ERR_PNPM_FETCH_504'] },
  { title: '本地文件访问失败', suggestion: '检查配置目录的写权限或是否被其他程序占用。权限错误本身不能确认是安全软件拦截。',
    codes: ['EACCES', 'EPERM', 'EBUSY', 'EROFS', 'ENOSPC'] },
  { title: '操作超时', suggestion: '核对实际版本是否发生变化，再检查网络与运行日志，不要直接重复执行。',
    wording: /更新超时|安装超时|回退超时|对齐超时|操作超时/ }
] satisfies readonly FailureRule[]

export interface FailureDiagnosis {
  title: string
  suggestion: string
  codes: string[]
}

const codeMatches = new Map(RULES.flatMap(({ codes }) => (codes ?? [])
  .map((code) => [code, new RegExp(`(^|[^\\w])${code}(?=$|[^\\w])`, 'i')] as const)))

/** Reads bounded evidence, not arbitrary successful output or a substring of an error code. */
export function diagnoseFailure(evidence: readonly string[]): FailureDiagnosis {
  const text = evidence.map((item) => item.length > 24_000
    ? `${item.slice(0, 12_000)}\n${item.slice(-12_000)}`
    : item).join('\n')
  for (const { title, suggestion, codes, wording } of RULES) {
    const matched = (codes ?? []).filter((code) => codeMatches.get(code)?.test(text))
    if (matched.length || wording?.test(text)) return { title, suggestion, codes: matched }
  }
  return { title: '还不能确定失败原因',
    suggestion: '先对照运行日志里的报错和实际版本。没有明确拦截证据时，不要把失败判定为 Defender 拦截。', codes: [] }
}

export function supportsFailureDiagnosis(kind: OpKind): boolean {
  return kind === 'install' || kind === 'install-manifest' || kind === 'update' || kind === 'update-all'
}

type DiagnosticSummary = { kind: OpKind | null; at: number; exitCode: number | null; partial: boolean; cancelled?: boolean }

/** Allowlisted export: no free-form text, user paths, URLs, package names, or IDs. */
export function formatDiagnosticCopy(summary: DiagnosticSummary, evidence: readonly string[]): string {
  const diagnosis = diagnoseFailure(evidence)
  const timestamp = new Date(summary.at)
  return [
    'DSH 插件台 · 脱敏诊断',
    `操作：${summary.kind ? OPERATION_LABELS[summary.kind] : '插件操作'}`,
    `结果：${summary.cancelled ? '已取消' : summary.partial ? '部分完成' : '未完成'}`,
    `时间：${Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : '未知'}`,
    `退出码：${Number.isSafeInteger(summary.exitCode) ? summary.exitCode : '未知'}`,
    `诊断：${diagnosis.title}`,
    ...(diagnosis.codes.length ? [`错误码：${diagnosis.codes.join('、')}`] : []),
    `建议：${diagnosis.suggestion}`
  ].join('\n')
}

export function opResultEvidence(result: OpResult): string[] {
  return [result.message, result.log, ...(result.updateOutcomes ?? []).flatMap(({ detail }) => detail ? [detail] : [])]
}
