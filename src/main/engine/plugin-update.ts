import type { OpChange, OpProgress, OpRequest, OpResult, PluginRecord, PluginUpdateOutcome } from '../../shared/types'
import type { latestGitTag } from './remote'
import type { checkUpdates } from './updates'
import { isBuildWarning, targetSatisfied, toSnapshot, verifiedNpmBatchWrite, type CommandResult } from './operation-result'

/** This flow runs inside the existing operation lock. Files, commands, and events
 * are supplied by the coordinator so this module never acquires its own lock. */
interface UpdateRuntime {
  list: (fresh?: boolean) => Promise<PluginRecord[]>
  installedOnDisk: (name: string) => { present: boolean; version: string | null }
  prepare: () => void
  bundles: () => string[]
  reportBundleDiff: (before: string[], after: string[]) => { added: string[]; removed: string[] }
  checkUpdates: (names: Parameters<typeof checkUpdates>[1]) => ReturnType<typeof checkUpdates>
  latestGitTag: typeof latestGitTag
  run: (args: string[]) => Promise<CommandResult & { official: boolean }>
  isCancelled: () => boolean
  addChange: (change: OpChange) => void
  log: (text: string) => void
  progress: (phase: OpProgress['phase'], packages?: number) => void
  describeError: (log: string) => string
  held?: ReadonlySet<string>
  remember?: (points: readonly { before: PluginRecord; after: PluginRecord }[], bundles: string[]) => void
  sanitize: (text: string) => string
  fail: (message: string) => OpResult
  finish: (result: Pick<OpResult, 'ok' | 'message' | 'restartRequired'> &
    Partial<Pick<OpResult, 'code' | 'partial' | 'updateOutcomes'>>) => OpResult
}

/**
 * 渲染层传来的「包名 → 版本」，只收看起来像版本号 / dist-tag 的值。
 *
 * 为什么要在主进程再校验一次：这个字符串会被拼成 `name@version` 当参数交给 pnpm，
 * 带空格或其它怪字符的东西进来了只会变成一个装不上的 spec（报一个和真实原因无关的错），
 * 还不如当作没给、退回「用清单里的 latestVersion 或者 @latest」那条路。
 */
function readPinnedVersions(raw: OpRequest['versions']): Map<string, string> {
  const out = new Map<string, string>()
  if (!raw || typeof raw !== 'object') return out
  for (const [name, version] of Object.entries(raw)) {
    if (typeof name !== 'string' || name.trim() === '') continue
    if (typeof version !== 'string') continue
    const value = version.trim()
    if (!/^[A-Za-z0-9][A-Za-z0-9.+_-]*$/.test(value)) continue
    out.set(name, value)
  }
  return out
}

/**
 * 渲染层传来的「包名 → 更新时要用的 spec」。
 *
 * 目前只有一种来源：本地 tarball 的包在检查更新时追到了远程 tag，
 * 渲染层手上握着 `github:owner/repo#v1.6.70` 这个确定的坐标，就把它带下来。
 * 校验只做最基本的形状检查 —— 带换行或空格的东西拼进 pnpm 参数一定是乱的。
 */
function readPinnedSpecs(raw: OpRequest['specs']): Map<string, string> {
  const out = new Map<string, string>()
  if (!raw || typeof raw !== 'object') return out
  for (const [name, spec] of Object.entries(raw)) {
    if (typeof name !== 'string' || name.trim() === '') continue
    if (typeof spec !== 'string') continue
    const value = spec.trim()
    if (value === '' || /[\s\r\n]/.test(value)) continue
    out.set(name, value)
  }
  return out
}

export async function runPluginUpdate(req: OpRequest, all: boolean, runtime: UpdateRuntime): Promise<OpResult> {
  const records = await runtime.list()
  const before = toSnapshot(records)

  /** 界面「最新版本」那一列写的是什么，就钉什么 */
  const pinned = readPinnedVersions(req.versions)
  /** 界面握着的远端 spec（本地 tarball 追到 tag 时才有） */
  const specPins = readPinnedSpecs(req.specs)

  const explicit = (Array.isArray(req.targets) ? req.targets : []).filter(
    (t) => typeof t === 'string' && t !== ''
  )

  /*
   * 记录池：磁盘清单打底，现场查到的结论覆盖。
   * 为什么不像以前那样直接拿 records 来判断「谁可更新」：磁盘清单里的 updateAvailable
   * 是 inventory 写死的 false（那要联网才知道），只会在还没检查过更新时恒为空集，
   * 于是「更新全部」永远报「没有可更新的插件」——这就是线上那次投诉。
   */
  const pool = new Map<string, PluginRecord>()
  for (const r of records) {
    if (r && typeof r.name === 'string' && r.name !== '') pool.set(r.name, r)
  }

  let targets: string[] = []
  if (explicit.length > 0) {
    /*
     * 前端给了名单就永远以它为准，哪怕 all 为真。
     * 「用户确认了什么就执行什么」是这里唯一的约定：确认弹窗里列了 6 个包、执行 6 个包，
     * 两个数字必须是同一批名字（以前前端一个目标都不传，主进程自己重算，两边可以完全不同）。
     */
    targets = Array.from(new Set(explicit))
  } else if (all) {
    /* 没有前端名单时的回退路径：现查一次才拿得到真实的可更新集合。
     * 这一步要联网、要几秒，先把话说出来，否则日志里会是一段无声的空白。 */
    runtime.log('界面没有指定要更新哪些包，先联网查一次可更新集合…')
    const checked = await runtime.checkUpdates(undefined)
    for (const rec of Object.values(checked)) {
      if (rec && typeof rec.name === 'string') pool.set(rec.name, rec)
    }
    targets = Array.from(pool.values())
      .filter(
        (r) =>
          r.updateAvailable === true &&
          r.sourceKind !== 'link' &&
          r.sourceKind !== 'workspace' &&
          !r.builtin
      )
      .map((r) => r.name)
      .sort()
  }

  if (targets.length === 0) {
    if (all) {
      /*
       * 这里只有两种可能：确实没有可更新的，或者界面上的结论已经过期了。
       * 以前报 ok:true，用户看到「没有可更新的插件」一句绿字，会以为「更新跑过了」；
       * 那正是这次投诉里最误导人的一点 —— 判不了就别报成功，直接把下一步告进去。
       */
      return runtime.fail(
        '没有可更新的插件 —— 界面上的可更新列表可能已经过期，重新点一次「检查更新」再试'
      )
    }
    return runtime.finish({ ok: true, code: 0, message: '没有指定要更新的包', restartRequired: false })
  }
  runtime.progress('preparing', targets.length)

  const installArgs: string[] = []
  const touched: string[] = []
  /** 界面上写着的「最新版本」，用来钉版本 + 事后核对 */
  const wanted = new Map<string, string>()
  const links: string[] = []
  const outcomes = new Map<string, PluginUpdateOutcome>()
  const reasons = new Set<string>()
  const record = (name: string, status: PluginUpdateOutcome['status'], actual: string | null, detail?: string) => {
    outcomes.set(name, {
      name, status, before: before.get(name) ?? null, target: wanted.get(name) ?? pinned.get(name) ?? null, actual,
      ...(detail ? { detail: runtime.sanitize(detail).slice(0, 340) } : {})
    })
  }

  const held = all ? targets.filter((name) => runtime.held?.has(name)) : []
  const heldSet = new Set(held)
  for (const name of held) {
    record(name, 'skipped', before.get(name) ?? null, '已锁定批量更新，可在插件详情中手动更新')
    runtime.log(`跳过 ${name}：已锁定批量更新`)
  }
  if (held.length === targets.length) {
    return runtime.finish({ ok: true, code: 0, message: `已跳过 ${held.length} 个锁定插件，未修改配置`,
      restartRequired: false, updateOutcomes: [...outcomes.values()] })
  }

  for (const name of targets) {
    if (heldSet.has(name)) continue
    const rec = pool.get(name) ?? null
    if (!rec) {
      record(name, 'skipped', before.get(name) ?? null, '当前配置已找不到这个插件')
      reasons.add('部分插件已从当前配置移除')
      runtime.log(`跳过 ${name}：清单里找不到这个包`)
      continue
    }
    if (rec.builtin) {
      record(name, 'skipped', rec.version, '内置插件随 DSH 发布，不能单独更新')
      reasons.add('内置插件不能单独更新')
      runtime.log(`跳过 ${name}：官方内置包随 DSH 发布，不能单独更新`)
      continue
    }
    const expected = req.updateFrom && Object.hasOwn(req.updateFrom, name) ? req.updateFrom[name] : undefined
    if (expected && (!rec.installed || rec.version !== expected.version || rec.spec !== expected.spec)) {
      const reason = '已安装版本或来源已改变，请重新预览更新'
      record(name, 'skipped', rec.version, reason)
      reasons.add(reason)
      runtime.log(`跳过 ${name}：${reason}`)
      continue
    }
    if (rec.sourceKind === 'link' || rec.sourceKind === 'workspace') {
      links.push(name)
      continue
    }
    // 优先使用用户在确认界面看到的目标版本。
    const pin = pinned.get(name) ?? rec.latestVersion ?? null
    /*
     * file（本地 tarball）如果追到了远程坐标，用远端 spec 而不是原来的 `file:` ——
     * 这一改就是把「一个下载下来的 tgz」换成「GitHub 上某个 tag」，
     * 下次检查更新才查得到东西。
     *
     * 三档：渲染层带下来的确定坐标 > 检查更新时存在记录里的 > 现在自己问一次远端。
     * 最后一档是为「界面没传」准备的兜底 —— 多花几秒，但不会把 file: 原样重装一遍。
     */
    let specFor = specPins.get(name) ?? rec.remoteSpec ?? rec.spec
    if (!specPins.has(name) && !rec.remoteSpec && rec.remoteGitUrl && rec.sourceKind === 'file') {
      runtime.log(`${name} 是本地 tarball，先问一次远端最新标签…`)
      const ask = await runtime.latestGitTag(rec.remoteGitUrl)
      if (ask.ok) {
        specFor = ask.latest.spec
        runtime.log(`  → 改从 ${ask.latest.spec} 更新（原来是本地文件）`)
      } else {
        runtime.log(`  → 读不到远端标签（${ask.error}），仍按原 spec 重装`)
      }
    }
    installArgs.push(rec.sourceKind === 'npm' ? `${name}@${pin ?? 'latest'}` : specFor)
    touched.push(name)
    if (pin) wanted.set(name, pin)
  }

  /*
   * 清单是刚从磁盘读的，latestVersion 一律是 null（那要联网才知道）。
   * 更新要「钉版本」就得先补一次远端查询，否则 pin 永远是空的。
   * 走到这里的只剩「前端没给版本、清单里也没有」的 npm 包 —— 上面两档都插空了才轮到它。
   */
  const unknownLatest = touched.filter((n) => !wanted.has(n) && pool.get(n)?.sourceKind === 'npm')
  if (unknownLatest.length > 0) {
    try {
      const checked = await runtime.checkUpdates(unknownLatest)
      for (const [name, rec] of Object.entries(checked)) {
        if (rec.latestVersion) wanted.set(name, rec.latestVersion)
      }
      for (let i = 0; i < installArgs.length; i += 1) {
        const name = touched[i]
        const pin = name ? wanted.get(name) : undefined
        if (name && pin && installArgs[i] === `${name}@latest`) installArgs[i] = `${name}@${pin}`
      }
    } catch (err) {
      runtime.log(`查远端版本失败（继续按 latest 更新）：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  let failures = targets.length - touched.length - links.length - held.length
  let succeeded = 0
  let updated = 0
  let needsRestart = false
  let commandWarning = false
  if (installArgs.length || links.length) runtime.prepare()
  if (installArgs.length) {
    const bundlesBefore = runtime.bundles()
    runtime.log(`开始更新 ${touched.length} 个包`)
    const run = await runtime.run(['add', ...installArgs])
    runtime.progress('verifying')
    const after = new Map((await runtime.list(true)).map((rec) => [rec.name, rec] as const))
    const buildWarning = isBuildWarning(run)
    const commandError = run.code !== 0 ? runtime.describeError(run.log) : ''
    const checkpoints: { before: PluginRecord; after: PluginRecord }[] = []
    const stopped = runtime.isCancelled() || run.timedOut || run.incompatible.length > 0
    for (const name of touched) {
      const from = before.get(name) ?? null
      const rec = after.get(name)
      const to = rec?.version ?? null
      const changedSource = Boolean(rec && rec.spec !== pool.get(name)?.spec)
      const disappeared = before.has(name) && rec?.installed === false
      const changed = Boolean(rec?.installed && (from !== to || changedSource))
      const verifiedPartialWrite = !stopped && all && run.code !== 0 && pool.get(name)?.sourceKind === 'npm' &&
        verifiedNpmBatchWrite({
          present: rec?.installed === true, before: from, after: to, wanted: wanted.get(name), spec: rec?.spec
        })
      const ok = !stopped && (verifiedPartialWrite || targetSatisfied({
        present: rec?.installed === true, before: from, after: to, wanted: wanted.get(name),
        commandSucceeded: run.code === 0, buildWarning, changedSource
      }))
      if (changed) {
        updated++
        needsRestart = true
        runtime.addChange({ name, from, to, action: 'updated' })
      } else if (disappeared) {
        needsRestart = true
        runtime.addChange({ name, from, to: null, action: 'removed' })
      } else if (ok) {
        runtime.addChange({ name, from, to, action: 'unchanged' })
      }
      if (ok) {
        if (verifiedPartialWrite || buildWarning) commandWarning = true
        succeeded++
        const previous = pool.get(name)
        if (changed && previous && rec) checkpoints.push({ before: previous, after: rec })
        record(name, changed ? 'updated' : 'unchanged', to, buildWarning ? '有构建步骤未运行'
          : verifiedPartialWrite ? '已核对写入的版本；批次命令仍报错，请查看运行日志' : undefined)
        runtime.log(`${name}：${from ?? '未知'} → ${to ?? '未知'}${buildWarning ? '（有构建步骤未运行）' : ''}`)
      } else {
        failures++
        const want = wanted.get(name)
        const isCancelled = runtime.isCancelled()
        const reason = isCancelled ? '操作已取消'
          : run.timedOut ? '更新超时'
          : run.incompatible.length ? '与当前 DSH 不兼容'
          : want && !targetSatisfied({ present: rec?.installed === true, before: from, after: to, wanted: want, commandSucceeded: true, buildWarning: false })
            ? `未达到指定版本 ${want}` : '无法核实更新结果'
        const sourceDrift = changedSource && from === to && rec?.installed ? '依赖声明已变更，磁盘版本仍相同' : ''
        const why = runtime.sanitize([reason, disappeared ? '原版本已不在磁盘上' : sourceDrift, !isCancelled ? commandError : '']
          .filter(Boolean).join('；')).slice(0, 340)
        // A stopped or failed command can still write files. Report the actual version
        // without marking that package as safe to retry automatically.
        record(name, isCancelled ? 'cancelled' : changed || disappeared || !rec ? 'unverified' : 'failed', to, why)
        reasons.add(reason)
        runtime.log(`更新未完成：${name}（当前 ${to ?? '未装'}）· ${why}`)
      }
    }
    if (checkpoints.length) runtime.remember?.(checkpoints, bundlesBefore)
    if (run.official) {
      const diff = runtime.reportBundleDiff(bundlesBefore, runtime.bundles())
      needsRestart ||= diff.added.length > 0 || diff.removed.length > 0
    }
  }

  if (links.length && !runtime.isCancelled()) {
    runtime.log(`重新连接 ${links.length} 个本地插件`)
    const run = await runtime.run(['install'])
    runtime.progress('verifying')
    for (const name of links) {
      if (run.code === 0 && !runtime.isCancelled() && runtime.installedOnDisk(name).present) {
        succeeded++
        needsRestart = true
        const actual = runtime.installedOnDisk(name).version
        record(name, 'unchanged', actual, '本地链接已重新连接')
        runtime.addChange({ name, from: before.get(name) ?? null, to: actual, action: 'unchanged' })
      } else {
        failures++
        const detail = runtime.isCancelled() ? '操作已取消' : runtime.describeError(run.log) || '本地链接未恢复'
        record(name, runtime.isCancelled() ? 'cancelled' : 'unverified', runtime.installedOnDisk(name).version, detail)
        reasons.add('本地链接未核实')
      }
    }
  } else if (links.length) {
    failures += links.length
    for (const name of links) record(name, 'cancelled', before.get(name) ?? null, '尚未重新连接')
    reasons.add('操作已取消')
  }
  const detail = Array.from(reasons).slice(0, 3).join('；')
  const message = failures > 0
    ? `更新：${succeeded} 个已核实，${failures} 个未完成${detail ? `（${detail}）` : ''}`
    : (updated ? `已更新 ${updated} 个包` : '已核实，版本无变化') + (commandWarning ? '；安装命令有警告，见运行日志' : '')
  return runtime.finish({ ok: failures === 0, partial: failures > 0 && (succeeded > 0 || needsRestart),
    code: failures ? 1 : 0, message: message + (held.length ? `；跳过 ${held.length} 个锁定插件` : ''), restartRequired: needsRestart,
    updateOutcomes: targets.flatMap((name) => { const result = outcomes.get(name); return result ? [result] : [] }) })
}
