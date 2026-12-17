import { evaluatePluginCompatibility } from '@deepseek-ai/dsh-app-boot'
import type { UpgradeTarget, UpgradeVerdict } from '../../shared/upgrade-check'
import { asObject } from './asset-metadata'
import { dshDeclarations } from './inventory-metadata'
import { authService, inspectCode, inspectCordis, legacyExecutor } from './upgrade-evidence'

export interface UpgradeInput {
  manifest: Record<string, unknown> | null
  files: { path: string; text: string; kind: 'code' | 'config' }[]
  gaps: string[]
}

function checkRanges(pkg: UpgradeInput['manifest'], target: UpgradeTarget, risks: string[], gaps: string[]) {
  const { hasEngine, engine, peers } = dshDeclarations(pkg)
  const requirements: [string, unknown][] = hasEngine ? [['engines.dsh', engine]] : peers
  if (!pkg || !requirements.length) {
    gaps.push('缺少 engines.dsh 和 DSH peer 版本声明')
    return []
  }
  if (requirements.some(([, value]) => typeof value === 'string' && value.length > 512)) {
    gaps.push('版本范围过长，无法完整核对')
    return []
  }
  try {
    // The same evaluator as runProfilePnpm, with an explicit future runtime and no exemptions.
    const issue = evaluatePluginCompatibility(pkg, {}, target)
    if (issue) {
      for (const [key, range] of Object.entries(issue.requirements)) {
        risks.push(key + ' ' + (range.trim() || '（空范围）') + ' 未通过 DSH ' + target + ' 的版本检查')
      }
      return []
    }
  } catch {
    gaps.push('无法核对版本，请检查 package.json 的包名、版本和 DSH 声明格式')
    return []
  }
  // An unrestricted manifest can pass the gate without declaring support for 0.3.
  const explicit = requirements.filter(([, value]) => typeof value === 'string' &&
    !/^(?:[*xX]|workspace:[*^~])$/.test(value.trim()))
  if (!explicit.length) gaps.push('只有通配或工作区声明，缺少明确的 0.3 支持范围')
  return explicit.map(([key, range]) => key + ' ' + range + ' 覆盖 ' + target)
}

export function bundlePatch(pkg: UpgradeInput['manifest']) {
  return asObject(asObject(pkg?.dsh)?.bundle)?.patch
}

// A failed or partial read never wipes out positive evidence of a breaking change.
// https://dshx.dev/en/docs/upgrade/plugin-0-3/
export function assessUpgrade(input: UpgradeInput, target: UpgradeTarget) {
  const { manifest: pkg, files } = input
  const risks: string[] = []
  const gaps = [...input.gaps]
  const matched = checkRanges(pkg, target, risks, gaps)
  const ownedRows = new Set<string>()
  const deps = { ...asObject(pkg?.dependencies), ...asObject(pkg?.optionalDependencies) }
  let needsAuth = false
  for (const name of new Set([...Object.keys(deps), ...Object.keys(asObject(pkg?.peerDependencies) ?? {})])) {
    if (legacyExecutor.test(name)) risks.push('package.json · 旧工具执行器 ' + name)
    if (authService.test(name)) needsAuth = true
  }
  let inspected = 0
  function config(path: string, value: unknown, count = true) {
    const result = inspectCordis(path, value)
    risks.push(...result.risks)
    for (const name of result.inserted) if (Object.hasOwn(deps, name)) ownedRows.add(name)
    if (result.needsAuth) needsAuth = true
    if (count) inspected++
  }
  try {
    const patch = bundlePatch(pkg)
    const inline = Array.isArray(patch) ? patch.some(item => !!asObject(item)) : !!asObject(patch)
    if (asObject(pkg?.dsh)) config('package.json · dsh', pkg?.dsh, inline)
  } catch { gaps.push('无法解析 package.json 中的 DSH 配置') }
  for (const file of files) {
    const { path, kind, text } = file
    if (!text.trim()) { gaps.push(path + ' 内容为空'); continue }
    try {
      if (kind === 'config') config(path, text)
      else {
        const result = inspectCode(path, text)
        risks.push(...result.risks)
        if (result.needsAuth) needsAuth = true
        if (result.ambiguousPrepare) gaps.push(path + ' · 无法确认 sessions.prepare 的参数是否为 SessionData')
        if (result.dynamicAccess) gaps.push(path + ' · 动态读取 DSH 接口，无法确定实际调用的方法')
        if (result.hasCode) inspected++
      }
    } catch { gaps.push(path + ' 无法解析') }
  }
  if (!inspected) gaps.push('没有可检查的插件代码或 Cordis 配置')
  if (needsAuth) gaps.push('模型、搜索或网页抓取依赖 ctx.deepseekAuth，需在运行时确认服务注入和授权')
  const status: UpgradeVerdict['status'] = risks.length ? 'risk' : gaps.length ? 'unknown' : 'compatible'
  const reasons = [...new Set([...risks, ...gaps, ...matched])]
  if (status === 'compatible') reasons.push('检查了 ' + inspected + ' 项代码或配置，未发现已知迁移问题')
  return { verdict: { status, reasons }, ownedRows }
}
