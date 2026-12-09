import type { PluginRecord } from './types'

export type StartupIsolationObservation = 'reproduced' | 'not-reproduced' | 'unclear'
export type StartupIsolationPlugin = Pick<PluginRecord,
  'name' | 'installed' | 'inBundles' | 'disabled' | 'disabledInPatch' | 'builtin' | 'removable' | 'bundleIndex'>

export interface StartupIsolationPlan {
  status: 'probe' | 'complete' | 'unavailable' | 'invalid'
  phase: 'baseline' | 'protected-only' | 'isolate'
  activeNames: string[]
  excludedNames: string[]
  protectedNames: string[]
  candidateNames: string[]
  message: string
  observationCount: number
  unclearTrialCount: number
  /** Terminal groups remain unresolved; only human-observed reproducibility distinguishes evidence. */
  evidence: 'single' | 'group' | 'inconclusive' | null
}

export const MAX_STARTUP_ISOLATION_OBSERVATIONS = 48
const MAX_ACTIVE = 1000
const VALID_OUTCOMES = new Set<StartupIsolationObservation>(['reproduced', 'not-reproduced', 'unclear'])
const NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i

type Trial = { phase: StartupIsolationPlan['phase']; chosen: readonly string[]; message: string }
type Summary = Trial & { evidence?: NonNullable<StartupIsolationPlan['evidence']> }

function empty(status: StartupIsolationPlan['status'], message: string): StartupIsolationPlan {
  return { status, phase: 'baseline', activeNames: [], excludedNames: [], protectedNames: [], candidateNames: [], message, observationCount: 0, unclearTrialCount: 0, evidence: null }
}

/**
 * Pure guided investigation based only on human observations. No profile is created, started,
 * instrumented or changed here. The caller must freeze one load-order snapshot per session.
 */
export function planStartupIsolation(
  records: readonly StartupIsolationPlugin[],
  observations: readonly StartupIsolationObservation[] = []
): StartupIsolationPlan {
  if (observations.length > MAX_STARTUP_ISOLATION_OBSERVATIONS ||
      !observations.every((value) => VALID_OUTCOMES.has(value))) {
    return empty('invalid', '试验记录无效，请重新开始。')
  }

  const configured = records.filter((plugin) => plugin.inBundles && !plugin.disabled && !plugin.disabledInPatch)
  if (configured.length > MAX_ACTIVE) return empty('unavailable', `加载项超过 ${MAX_ACTIVE} 个，暂不生成实验。`)
  const ordered = configured.toSorted((left, right) => (left.bundleIndex ?? Infinity) - (right.bundleIndex ?? Infinity))
  const positions = new Set<number>()
  const names = new Set<string>()
  for (const { name, bundleIndex } of ordered) {
    if (name.length > 214 || !NAME.test(name) || names.has(name) || bundleIndex === null ||
        !Number.isSafeInteger(bundleIndex) || bundleIndex < 0 || positions.has(bundleIndex)) {
      return empty('unavailable', '无法核对完整的配置加载顺序，请检查插件列表后重试。')
    }
    names.add(name)
    positions.add(bundleIndex)
  }

  const missing = ordered.filter((plugin) => !plugin.installed)
  if (missing.length) {
    const first = missing.slice(0, 4).map(({ name }) => name).join('、')
    const others = missing.length > 4 ? `等 ${missing.length} 个` : ''
    return empty('unavailable', `加载列表中有未落盘的插件：${first}${others}。请先核对这项异常，暂不提供排查组合。`)
  }

  const protectedSet = new Set(ordered.filter((plugin) => plugin.builtin || !plugin.removable).map(({ name }) => name))
  const allNames = ordered.map(({ name }) => name)
  const protectedNames = allNames.filter((name) => protectedSet.has(name))
  let candidateNames = allNames.filter((name) => !protectedSet.has(name))
  let consumed = 0
  let unclearTrialCount = 0

  const result = (status: StartupIsolationPlan['status'], trial: Summary): StartupIsolationPlan => {
    const choice = new Set(trial.chosen)
    return {
      status, phase: trial.phase,
      activeNames: allNames.filter((name) => protectedSet.has(name) || choice.has(name)),
      excludedNames: allNames.filter((name) => !protectedSet.has(name) && !choice.has(name)),
      protectedNames, candidateNames,
      message: trial.message, observationCount: consumed, unclearTrialCount,
      evidence: status === 'complete' ? trial.evidence ?? 'inconclusive' : null
    }
  }
  const done = (summary: Summary): StartupIsolationPlan => consumed === observations.length
    ? result('complete', summary) : empty('invalid', '试验记录与当前计划不一致，请重新开始。')

  if (!candidateNames.length) return result('unavailable', {
    phase: 'baseline', chosen: [], message: '当前没有可用于分组排查的已配置第三方插件。受保护插件不会被移出。'
  })

  type Decision = StartupIsolationObservation | StartupIsolationPlan
  // An unclear control must not authorize narrowing. Retry that identical trial once.
  const ask = (trial: Trial, retryUnclear = false): Decision => {
    let retry = false
    for (;;) {
      if (consumed === observations.length) {
        if (consumed >= MAX_STARTUP_ISOLATION_OBSERVATIONS) return result('complete', {
          phase: trial.phase, chosen: candidateNames, message: '已达到试验次数上限。保留目前范围，未确认具体故障插件。'
        })
        return result('probe', retry ? { ...trial, message: `上次判定不清楚。请保持条件一致，再试一次：${trial.message}` } : trial)
      }
      const answer = observations[consumed++]!
      if (answer === 'unclear') unclearTrialCount++
      if (!retryUnclear || answer !== 'unclear' || retry) return answer
      retry = true
    }
  }

  const baseline = ask({
    phase: 'baseline', chosen: candidateNames,
    message: '先确认原始组合能复现同样的症状。不要把不同报错记为同一故障。'
  }, true)
  if (typeof baseline !== 'string') return baseline
  if (baseline !== 'reproduced') return done({
    phase: 'baseline', chosen: candidateNames,
    message: baseline === 'unclear' ? '原始组合两次无法判定，不能可靠缩小范围。'
      : '原始组合没有复现故障，不能把故障归因于某个插件。'
  })

  const control = ask({
    phase: 'protected-only', chosen: [],
    message: '测试只保留受保护加载项的对照组；其他启动条件应与上一次相同。'
  }, true)
  if (typeof control !== 'string') return control
  if (control !== 'not-reproduced') return done({
    phase: 'protected-only', chosen: [],
    message: control === 'unclear' ? '受保护对照组两次无法判定，不能可靠地把故障缩小到第三方插件。'
      : '不加载这些第三方插件时仍复现了症状。请先排查主程序、受保护加载项或环境；本结果不能指出具体原因。'
  })

  // The complete candidate group has reproduced, protected-only has not.
  // A non-reproduction never clears a group on its own: test other parts and complements.
  const tested = new Map<string, StartupIsolationObservation>()
  const keyOf = (items: readonly string[]) => items.join('\n')
  const remainingLabel = () => candidateNames.length === 1
    ? '只保留这一项和受保护加载项时，症状仍然复现。它是优先排查对象，不是已确认的根因。'
    : '保留下来的组合复现过症状，但没有找到更小的可复现组合；可能涉及插件交互或不稳定复现。' +
      (unclearTrialCount ? ' 至少有一项试验无法判定，未排除其他可能。' : '')
  let granularity = 2

  while (candidateNames.length > 1) {
    const total = candidateNames.length
    let narrowed = false
    for (const complement of granularity === 2 ? [false] : [false, true]) {
      for (let part = 0; part < granularity; part++) {
        const first = Math.floor(part * total / granularity)
        const last = Math.floor((part + 1) * total / granularity)
        const chosen = complement ? [...candidateNames.slice(0, first), ...candidateNames.slice(last)] : candidateNames.slice(first, last)
        const key = keyOf(chosen)
        let answer: Decision | undefined = tested.get(key)
        if (!answer) {
          answer = ask({
            phase: 'isolate', chosen,
            message: '按下列加载顺序测试这一组合。只比较同一症状；无法判定就选「不确定」。'
          })
          if (typeof answer !== 'string') return answer
          tested.set(key, answer)
        }
        if (answer === 'reproduced') {
          candidateNames = chosen
          granularity = 2
          narrowed = true
          break
        }
      }
      if (narrowed) break
    }
    if (narrowed) continue
    if (granularity === total) break
    granularity = Math.min(total, granularity * 2)
  }

  return done({
    phase: 'isolate', chosen: candidateNames, message: remainingLabel(),
    evidence: candidateNames.length === 1 ? 'single' : 'group'
  })
}
