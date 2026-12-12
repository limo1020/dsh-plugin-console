/** 图标和截图共用同一套仓库字段及失败摘要规则。 */
export function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

export function asText(value: unknown): string | null {
  return typeof value === 'string' ? value.trim() || null : null
}

export function repoText(value: unknown): string | null {
  const repo = asObject(value)
  return asText(value) ?? asText(repo?.url) ?? asText(repo?.web)
}

export function shortMsg(error: unknown): string {
  const message = error instanceof Error ? error.message || error.name : String(error)
  const text = message.replace(/\s+/g, ' ').trim()
  return text.length > 160 ? text.slice(0, 160) + '…' : text || '未知原因'
}
