/** 剥掉 `^ ~ >= <= > < =` 这些范围前缀和前后空格 */
function stripRange(v: string): string {
  return (v ?? '').trim().replace(/^[\s^~><=v]+/i, '').trim()
}

/** 整数段可超过 Number 的安全范围。去前导零后先比位数，再按字典序。 */
function compareDigits(a: string, b: string): number {
  if (a === b) return 0
  if (a.startsWith('0')) a = a.replace(/^0+(?=\d)/, '')
  if (b.startsWith('0')) b = b.replace(/^0+(?=\d)/, '')
  if (a.length !== b.length) return a.length > b.length ? 1 : -1
  return a === b ? 0 : a > b ? 1 : -1
}

interface ParsedVersion {
  nums: string[]
  /** prerelease 标识符（`1.2.3-beta.1` → ['beta','1']） */
  pre: string[]
  /** 是否真的解析出了数字段 */
  numeric: boolean
}

function parseVersion(v: string): ParsedVersion {
  let s = stripRange(String(v ?? ''))
  const plus = s.indexOf('+') // build metadata 不参与比较
  if (plus >= 0) s = s.slice(0, plus)
  const dash = s.indexOf('-')
  const core = (dash >= 0 ? s.slice(0, dash) : s).trim()
  const preStr = dash >= 0 ? s.slice(dash + 1).trim() : ''

  const nums: string[] = []
  let numeric = false
  if (core) {
    for (const part of core.split('.')) {
      const m = /^\d+/.exec(part.trim())
      if (m) {
        numeric = true
        nums.push(m[0])
      } else {
        nums.push('0')
      }
    }
  }

  const pre = preStr ? preStr.split('.').filter((x) => x !== '') : []
  return { nums, pre, numeric }
}

/**
 * 版本比较：a > b 返回正数，a < b 返回负数，相等 0。
 * 支持 1.2.3 / 1.2 / 1 / 1.2.3-beta.1，以及 `^1.2.3` 这类带前缀的写法；
 * prerelease 小于同版本号的正式版（semver 规则）。
 */
export function compareVersions(a: string, b: string): number {
  const A = parseVersion(a)
  const B = parseVersion(b)

  // 完全解析不出数字（比如 'latest' vs 'beta'）→ 退回字符串比较，至少稳定
  if (!A.numeric && !B.numeric) {
    const sa = stripRange(String(a ?? ''))
    const sb = stripRange(String(b ?? ''))
    return sa === sb ? 0 : sa > sb ? 1 : -1
  }

  const len = Math.max(A.nums.length, B.nums.length)
  for (let i = 0; i < len; i++) {
    const order = compareDigits(A.nums[i] ?? '0', B.nums[i] ?? '0')
    if (order) return order
  }

  // 数字段相同 → 比 prerelease：有 prerelease 的 < 没有的
  if (A.pre.length === 0 && B.pre.length === 0) return 0
  if (A.pre.length === 0) return 1
  if (B.pre.length === 0) return -1

  const n = Math.max(A.pre.length, B.pre.length)
  for (let i = 0; i < n; i++) {
    const x = A.pre[i]
    const y = B.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xn = /^\d+$/.test(x)
    const yn = /^\d+$/.test(y)
    if (xn && yn) {
      const order = compareDigits(x, y)
      if (order) return order
      continue
    }
    if (xn !== yn) return xn ? -1 : 1 // 数字标识符优先级低于字母
    if (x !== y) return x > y ? 1 : -1
  }
  return 0
}

/** Report a published version only when the tag ends in an actual release identifier. */
export function versionOfTag(tag: string): string | null {
  const match = /(?:^|[-/])v?(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)$/i.exec(tag.trim())
  return match?.[1] ?? null
}

export function pickLatestTag(tags: readonly string[]): { tag: string; version: string } | null {
  let stable: { tag: string; version: string } | null = null
  let pre: { tag: string; version: string } | null = null
  for (const tag of tags) {
    const version = versionOfTag(tag)
    if (!version) continue
    if (version.split('+', 1)[0]!.includes('-')) {
      if (!pre || compareVersions(version, pre.version) > 0) pre = { tag, version }
    } else if (!stable || compareVersions(version, stable.version) > 0) stable = { tag, version }
  }
  return stable ?? pre
}
