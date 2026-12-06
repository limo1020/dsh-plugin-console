import { app, BrowserWindow, clipboard, ipcMain, shell, dialog } from 'electron'
import { existsSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { CH, EV } from '../shared/ipc'
import type {
  AppSettings,
  DshStatus,
  FontsWriteInput,
  GalleryOptions,
  MarketListOptions,
  OpLogLine,
  OpProgress,
  OpRequest,
  ProvisionProgress,
  RuntimeInfo,
  RuntimePayloadPart,
  UpdateCheckProgress,
  WindowState
} from '../shared/types'

import * as env from './engine/env'
import { annotateDescriptions } from './engine/catalogZh'
import * as inventory from './engine/inventory'
import * as updates from './engine/updates'
import * as spec from './engine/spec'
import * as ops from './engine/ops'
import * as net from './engine/net'
import * as settingsStore from './engine/settings'
import * as dsh from './engine/dsh'
import * as icon from './engine/icon'
import * as versions from './engine/versions'
import * as proxy from './engine/proxy'
import * as nethealth from './engine/nethealth'
import * as dshproc from './engine/dshproc'
import * as manifest from './engine/manifest'
import * as market from './engine/market'
import { diag } from './diagnostics'
import { activity, activityList, onActivity } from './activity'
import * as gallery from './engine/gallery'
import * as themes from './engine/themes'
import * as fonts from './engine/fonts'
import * as dshpm from './engine/dshpm'
import * as provision from './engine/provision'

let opSeq = 0
const OP_LABELS: Record<OpRequest['kind'], string> = {
  install: '安装插件',
  uninstall: '卸载插件',
  update: '更新插件',
  'update-all': '批量更新',
  enable: '启用插件',
  disable: '停用插件',
  repair: '修复依赖',
  'install-manifest': '导入清单'
}

export function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

/**
 * 环境变好了 → 主动告诉界面。
 *
 * 这个函数存在的原因是一整条「静默失败」：新电脑上同步路由一条都不中，界面弹出引导卡；
 * 主进程随后异步跑注册表 / 进程 / 快捷方式 / 磁盘扫描，**命中了**，写进缓存，
 * 然后什么也不发生 —— 界面还停在「找不到 DSH」，用户以为这软件没救。
 * 明明两秒后就已经知道 DSH 在哪了，却要用户自己点「自动检测一遍」才看得到。
 *
 * 只在「这次真的比上次更好」时推（node/pnpm 从无到有，或安装根从无到有），
 * 否则启动时那一串探测会把同一个状态推好几遍，界面白重渲染。
 *
 * ★ 判据不能是「installRoot 非空就推、空就 return」。
 *   装插件只需要 node/pnpm，安装根只喂「启动 / 退出 DSH」—— 一台机器可能
 *   永远探不到安装根（绿色版 / 装在别的用户目录下），但 node/pnpm 是齐的。
 *   按旧判据那种机器一次都不会推，界面永远停在「找不到」。
 *   现在两种「变好」都推，去重交给下面记的上一版快照。
 */
let lastPushedEnv = ''

async function pushEnvChanged(reason: string): Promise<void> {
  try {
    const info: RuntimeInfo = await env.getRuntimeInfo()
    const next = JSON.stringify([info.dshHome, info.installRoot, info.nodePath, info.pnpmPath, env.listProfileNames()])
    if (next === lastPushedEnv) return
    lastPushedEnv = next
    diag('env-push', `${reason} · ${next}`)
    broadcast(EV.envChanged, info)
  } catch (err) {
    diag('env-push', `${reason} 推送失败：${err instanceof Error ? err.message : String(err)}`)
  }
}

async function detectEnvironment(reason: string, refresh = false): Promise<void> {
  const start = Date.now()
  try {
    if (refresh) {
      env.invalidate()
      dshpm.invalidateOfficialPaths()
    }
    await env.enrichInstallRoot()
    const info = await env.getRuntimeInfo()
    activity('environment', info.installRoot ? 'info' : 'warn', `${reason} · ${info.installRoot ?? '未找到桌面端'}`, {
      detail: [
        `耗时 ${Date.now() - start} ms · 来源 ${info.installRootFrom ?? '—'}`,
        `DSH_HOME ${info.dshHome} (${info.dshHomeFrom ?? '—'})`,
        `Node ${info.nodePath ?? '—'} · ${info.nodeVersion ?? '—'}`,
        `pnpm ${info.pnpmPath ?? '—'} · ${info.pnpmVersion ?? '—'}`,
        ...info.discovery.map((step) => `[${step.group}] ${step.ok ? '命中' : '检查'} ${step.path} · ${step.detail}`),
        ...info.warnings
      ].join('\n')
    })
    await pushEnvChanged(reason)
  } catch (error) {
    activity('environment', 'error', `${reason}失败`, { detail: error instanceof Error ? error.message : String(error) })
  }
}

function stateOf(win: BrowserWindow): WindowState {
  return {
    maximized: win.isMaximized(),
    fullscreen: win.isFullScreen(),
    focused: win.isFocused()
  }
}

export function registerIpc(): void {
  onActivity((entries) => broadcast(EV.activity, entries))
  activity('app', 'info', `DSH 插件台 ${app.getVersion()} 已启动`, { detail: `Electron ${process.versions.electron} · ${process.platform} ${process.arch}` })
  ipcMain.handle(CH.activityList, () => activityList())
  ipcMain.handle(CH.activityCopy, (_event, text: string) => clipboard.writeText(text))
  ipcMain.handle(CH.activityOpenFolder, async () => {
    const error = await shell.openPath(app.getPath('userData'))
    if (error) throw new Error(error)
  })
  /* ---------------- 环境 / 清单 ---------------- */

  ipcMain.handle(CH.runtimeInfo, async () => env.getRuntimeInfo())

  /**
   * 重新探测：带 async 深挖（注册表 / 运行中的进程 / WScript）重跑一遍，返回完整 RuntimeInfo。
   * 用户手动指定目录、或者「先开插件台后装 DSH」之后点「重新检测」都走这里。
   */
  ipcMain.handle(CH.envRedetect, async () => {
    await detectEnvironment('手动重新检测', true)
    return env.getRuntimeInfo()
  })

  /** 只读诊断：每条路由试了什么、成没成 —— 探测失败时让用户截一张图就能说清现场 */
  ipcMain.handle(CH.envDiagnose, async () => env.getDiscoverySteps())

  /**
   * 系统原生的「选择文件夹」。
   *
   * 为什么必须有：自动探测再全也覆盖不到「用户把整个目录拷到别的盘、还改了名」这种情况，
   * 而让用户手打路径是这道题里最差的一种交互。取消 → null，渲染层据此不作任何改动。
   */
  ipcMain.handle(CH.pickDirectory, async (e, title: string, defaultPath?: string) => {
    const opts: Electron.OpenDialogOptions = {
      properties: ['openDirectory'],
      title: typeof title === 'string' && title.trim() !== '' ? title : '选择文件夹'
    }
    if (typeof defaultPath === 'string' && defaultPath.trim() !== '') opts.defaultPath = defaultPath
    const win = BrowserWindow.fromWebContents(e.sender)
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || res.filePaths.length === 0) return null
    return res.filePaths[0] ?? null
  })

  /**
   * 「选程序文件」—— 安装根这条路的终极防呆版（只认 .exe）。
   *
   * 为什么光有 pickDirectory 不够：让用户「选一个里面应该有 resources 和 exe 的目录」
   * 是在要求用户理解插件台的内部结构；用户永远知道的是「程序本身在哪」。
   * 选到 exe 的那一刻，dirname 就一定是安装根 —— 没有「选错一层」的可能，
   * 也不依赖目录结构标准（绿色版 / 整目录拷贝都行，exe 在就能启动）。
   */
  ipcMain.handle(CH.pickDshExe, async (e) => {
    const opts: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      title: '选择 DeepSeek Harness 的程序文件（DeepSeek Harness.exe）',
      filters: [{ name: '程序', extensions: ['exe'] }]
    }
    const win = BrowserWindow.fromWebContents(e.sender)
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    const exe = res.canceled ? null : res.filePaths[0] ?? null
    if (!exe) return null
    return { exe, dir: dirname(exe) }
  })

  /**
   * 随包运行时载荷：能不能补、从哪补、要拷多少。
   *
   * 为什么要有这个查询而不直接让界面点「补全」：新电脑上「缺 pnpm」有两种完全不同的处境 ——
   *   ① DSH 桌面端装着，只是 dsh-runtimes 还没展开 → 我们手边有载荷，一键就能补
   *   ② 压根没装桌面端（或装在别的用户下探不到）→ 我们没有任何东西可拷，只能让用户指路
   * 这两种在界面上必须是两句话，所以按钮出现之前先问一次。
   */
  ipcMain.handle(CH.runtimeSource, async () => provision.inspectRuntimeSource({ deep: true }))

  /**
   * 真的把运行时拷进 <DSH_HOME>/dsh-runtimes。
   *
   * 进度走 EV.provisionProgress 广播（拷 111 MB / 六千多个文件，实测十几秒 ——
   * 没有进度的按钮和卡死没有区别）。结束之后再推一次 envChanged，
   * 界面据此自己从「装不了插件」变成可用，不需要用户重启或手点重检测。
   */
  ipcMain.handle(CH.runtimeProvision, async (_e, parts?: RuntimePayloadPart[]) => {
    const result = await provision.provisionRuntime({
      parts,
      onProgress: (p: ProvisionProgress) => broadcast(EV.provisionProgress, p)
    })
    diag('provision', `结束：ok=${result.ok} copied=${result.copied} ${result.ms}ms ${result.message}`)
    if (result.ok) {
      await pushEnvChanged('补全运行时之后')
      broadcast(EV.provisionProgress, {
        phase: 'done',
        copiedBytes: result.bytes,
        totalBytes: result.bytes,
        copiedFiles: result.files,
        totalFiles: result.files,
        current: null,
        message: result.message
      } satisfies ProvisionProgress)
    }
    return result
  })

  ipcMain.handle(CH.profiles, async () => inventory.listProfiles())


  ipcMain.handle(CH.plugins, async (_e, profile: string, opts?: { deep?: boolean }) => {
    void market.localCatalog()
    return annotateDescriptions(await inventory.listPlugins(profile, opts))
  })

  /* ---------------- 更新检查 ---------------- */

  ipcMain.handle(CH.checkUpdates, async (_e, profile: string, names?: string[]) => {
    const runId = `check-${Date.now()}-${++opSeq}`
    return updates.checkUpdates(profile, names, (p: UpdateCheckProgress) => broadcast(EV.updateProgress, p), runId)
  })

  ipcMain.handle(CH.registryLookup, async (_e, _profile: string, name: string) =>
    net.registryPackument(name)
  )

  ipcMain.handle(CH.registrySearch, async (_e, query: string, limit?: number) =>
    annotateDescriptions(await net.npmSearch(query, limit ?? 25))
  )

  /* ---------------- 来源解析 ---------------- */

  ipcMain.handle(CH.parseSpec, async (_e, input: string) => spec.parseSpec(input))

  ipcMain.handle(CH.installPreview, async (_e, profile: string, input: string) =>
    ops.installPreview(profile, input)
  )

  /* ---------------- 操作 ---------------- */

  ipcMain.handle(CH.runOp, async (_e, req: OpRequest) => {
    const opId = `op-${Date.now()}-${++opSeq}`
    activity('operations', 'info', `${OP_LABELS[req.kind]} · ${req.profile}`, {
      runId: opId,
      detail: req.kind === 'install-manifest' ? '导入插件清单' : req.targets?.join('\n') ?? req.spec
    })
    const hooks = {
      opId,
      onLog: (line: OpLogLine) => {
        activity('operations', line.channel === 'stderr' ? 'warn' : 'info', line.text, { runId: opId, at: line.at })
      },
      onProgress: (progress: OpProgress) => broadcast(EV.opProgress, progress)
    }
    const result = await ops.runOp(req, hooks)
    activity('operations', result.ok ? 'info' : result.partial ? 'warn' : 'error',
      `${OP_LABELS[req.kind]}${result.ok ? '完成' : result.partial ? '部分完成' : '失败'} · ${result.message}`, {
        runId: opId,
        at: result.endedAt,
        detail: [
          `耗时 ${result.endedAt - result.startedAt} ms · 退出码 ${result.code ?? '—'}`,
          ...result.changes.map((change) => `${change.action} ${change.name} · ${change.from ?? '—'} → ${change.to ?? '—'}`),
          result.restartRequired ? '需要重启 DSH' : ''
        ].filter(Boolean).join('\n')
      })
    broadcast(EV.opDone, result)
    return result
  })

  ipcMain.handle(CH.cancelOp, async (_e, opId: string) => ops.cancelOp(opId))

  /* ---------------- 杂项 ---------------- */

  ipcMain.handle(CH.revealPath, async (_e, target: string) => {
    if (!target) return false
    try {
      if (existsSync(target) && statSync(target).isFile()) {
        shell.showItemInFolder(target)
      } else if (existsSync(target)) {
        await shell.openPath(target)
      } else {
        return false
      }
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle(CH.openExternal, async (_e, url: string) => {
    if (!/^https?:\/\//i.test(url)) return false
    await shell.openExternal(url)
    return true
  })

  ipcMain.handle(CH.restartDsh, async () => dsh.restartDsh())

  ipcMain.handle(CH.settingsGet, async () => settingsStore.get())

  ipcMain.handle(CH.settingsSet, async (_e, patch: Partial<AppSettings>) => {
    /*
     * 记一笔「谁在什么时候改了哪些键」。
     * 用途不是审计，是排障：用户反馈过「点保存应用就退出了」，而我们当时的现场
     * 什么都没有（没有崩溃转储、没有异常、没有退出轨迹）。写这一行之后，
     * 下次再出现就能立刻分清「保存本身有问题」还是「应用是被别的动作带走的」——
     * 顺序是：最后一次保存的键 → 然后没有任何后续日志 = 被杀在这一步之后。
     */
    diag('settings-set', `keys=${Object.keys(patch ?? {}).join(',') || '(空)'}`)
    const previous = settingsStore.get()
    const next = settingsStore.set(patch)
    /*
     * autoFallback 落在设置里，回灌给 nethealth。
     *
     * nethealth 自己的 onChange 只盯着 proxy 那个键重算，不读 autoFallback ——
     * 所以这条回灌必须我们写。顺序不能反：先 set 再 setAutoFallback，
     * 否则 nethealth 拿到的还是旧设置。
     */
    if (patch.autoFallback !== undefined) {
      nethealth.setAutoFallback(next.autoFallback !== false)
    }
    if (previous.proxy !== next.proxy || previous.registry !== next.registry) net.clearCache()
    /*
     * 官方通道的路径缓存也要一起作废。
     * 原来它只在进程启动时算一次（且连「算不出来」这个结果也一起记死），于是：
     * 新电脑启动时安装根还没探到 → 官方通道判定为不可用并记死 → 用户在引导卡里手动
     * 选对了目录、界面也显示好了 → 但本进程内装插件仍然走退化路径，必须重启才生效。
     * 缓存本身也已经改成按安装根键控，这里再显式清一次，覆盖「安装根没变但官方包被动过」。
     */
    /*
     * ★ 用户手填的安装根如果是对的，还得顺手把 node / pnpm 一起重探出来。
     *
     * 为什么非补这一步不可：node 的查找路径里有一段是「<安装根>/resources/... 下找
     * dsh-runtimes」，而这段只在安装根已知时才可能命中。启动那一刻安装根还是空的，
     * 所以 nodePath 探成 null 并被缓存；用户随后在引导卡里选对目录，invalidate() 只是
     * 把缓存清掉，**没有任何东西会再去探一次** —— 要等到下一次 getRuntimeInfo 被调用。
     * 结果就是：界面从「缺安装目录」变成「缺随包 node」，用户以为还差一步，
     * 再选一次目录也还是同一句。现场表现正是「我都选择了还是这样」。
     *
     * 这里只做「清缓存 + 同步重探」，不落盘、不改 settings —— 写盘是渲染层的决定。
     * 放 setImmediate 里是因为 set 本身要同步返回给 IPC；重探会 stat 几十个路径，
     * 不该挡在返回路径上。
     */
    if (previous.installRoot !== next.installRoot || previous.dshHome !== next.dshHome) {
      env.invalidate()
      dshpm.invalidateOfficialPaths()
      void detectEnvironment('环境路径变更')
    }
    // 回读一次：applyAutoFit 会再写一遍设置，直接返回 next 会漏掉它算出来的值
    return settingsStore.get()
  })

  ipcMain.handle(CH.probeDir, async (_e, dir: string) => {
    try {
      const exists = existsSync(dir)
      const isDir = exists ? statSync(dir).isDirectory() : false
      return { ok: exists && isDir, exists, isDir, note: exists ? (isDir ? '目录存在' : '这是一个文件，不是目录') : '路径不存在' }
    } catch (err) {
      return { ok: false, exists: false, isDir: false, note: String(err) }
    }
  })

  /* ---------------- 版本列表 ---------------- */

  ipcMain.handle(
    CH.versions,
    async (_e, input: string, opts?: { profile?: string; current?: string | null }) =>
      versions.listVersions(input, opts ?? {})
  )

  /* ---------------- 插件图标 ---------------- */

  ipcMain.handle(CH.pluginIcon, async (_e, profile: string, name: string) =>
    icon.pluginIcon(profile, name)
  )

  /* ---------------- 插件市场（dshmarket 目录） ---------------- */

  ipcMain.handle(CH.marketList, async (_e, opts?: MarketListOptions) => market.marketList(opts))

  /* ---------------- 插件图集（README 截图） ---------------- */

  ipcMain.handle(CH.pluginGallery, (e, profile: string, name: string, options?: GalleryOptions) => {
    const requestId = typeof options?.requestId === 'string' ? options.requestId : ''
    const sender = e.sender
    return gallery.pluginGallery(profile, name, options, requestId ? (update) => {
      try {
        if (!sender.isDestroyed()) sender.send(EV.galleryProgress, { ...update, requestId })
      } catch {
        // 详情所在窗口可能在下载期间关闭。
      }
    } : undefined)
  })

  /* ---------------- 代理 ---------------- */

  ipcMain.handle(CH.proxyTest, async (_e, input: string) => proxy.testProxy(input))

  /* ---------------- 网络健康（代理探活 + 自动回退） ----------------
   *
   * 状态机本体在 engine/nethealth.ts。这里只做三件事：
   *   1. 把快照 / 强制探活 / 开关回退 三条通道暴露给界面；
   *   2. 状态一变就推给所有窗口（回退可能发生在任何一次联网动作里，
   *      那一刻用户正盯着别的面板，只靠轮询会漏掉整整一个 TTL）；
   *   3. 启动时把 settings 里的 autoFallback 回灌进去 —— nethealth 自己的
   *      onChange 只盯着 proxy 那个键，不读 autoFallback。
   */
  ipcMain.handle(CH.netHealthGet, async () => nethealth.snapshot())
  ipcMain.handle(CH.netHealthProbe, async (_e, force?: boolean) => nethealth.probeNow(force === true, true))
  ipcMain.handle(CH.netHealthSetAutoFallback, async (_e, on: boolean) => {
    nethealth.setAutoFallback(on === true)
    // 开关本身也是设置的一部分：落盘，这样重启后还是用户选的那个
    settingsStore.set({ autoFallback: on === true })
    return nethealth.snapshot()
  })

  nethealth.onChange((h) => broadcast(EV.netHealthChanged, h))
  nethealth.setAutoFallback(settingsStore.get().autoFallback !== false)
  // startWatch 内部会立刻探一次活，之后每 5 分钟一次；定时器已 unref，不会把进程吊住
  nethealth.startWatch()

  /* ---------------- DSH 进程 ---------------- */

  ipcMain.handle(CH.dshStatus, async () => dshproc.status())
  ipcMain.handle(CH.dshStart, async () => dshproc.start())
  ipcMain.handle(CH.dshStop, async () => dshproc.stop())

  /* 进程状态变了就推给界面：托盘菜单和主界面按钮共用同一份真相 */
  dshproc.watch((s: DshStatus) => broadcast(EV.dshStatus, s), 4000)

  /* ---------------- 清单导出 / 导入 ---------------- */

  ipcMain.handle(CH.exportManifest, async (e, profile: string) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return { ok: false, path: null, count: 0, error: '窗口不存在' }
    return manifest.saveToFile(win, profile)
  })

  ipcMain.handle(CH.importManifest, async (_e, profile: string, text: string) =>
    manifest.preview(profile, text)
  )

  /* ---------------- 主题 ---------------- */

  ipcMain.handle(CH.themesList, async () => themes.list())

  ipcMain.handle(CH.themeApply, async (_e, id: string) => themes.apply(id))

  ipcMain.handle(CH.themeSave, async (_e, spec: Parameters<typeof themes.save>[0]) =>
    themes.save(spec)
  )

  ipcMain.handle(CH.themeDelete, async (_e, id: string) => themes.remove(id))

  ipcMain.handle(CH.themeExport, async (e, id: string) =>
    themes.exportTheme(BrowserWindow.fromWebContents(e.sender), id)
  )

  ipcMain.handle(CH.themeImport, async (_e, text: string) => themes.importTheme(text))

  /**
   * 外观一键还原。
   * 只还原外观字段（见 settings.resetAppearance 的清单），不碰代理 / 并发 / 安装目录 /
   * 托盘这些会改变安装行为或需要重启的东西；壁纸文件保留，只是取消选中。
   */
  ipcMain.handle(CH.appearanceReset, async () => {
    const next = settingsStore.resetAppearance()
    env.invalidate()
    return next
  })

  /* ---------------- DSH 本体字体 ---------------- */

  /*
   * 路径：写 profile 的 cordis.patch.yml 里 `- id: ui-theme` 条目的 config 三个键。
   * 不走「往界面注入 style 标签」那条插件式打法 —— 字体是 DSH 本体自带的配置项，
   * 而且是 volatile 的（hmr 热生效，不用重启 DSH）。
   * 引擎侧只做行级扫描 + 精确替换，别的条目/键/注释不动，写前备份、写时双校验 mtime。
   */

  ipcMain.handle(CH.readFonts, async (_e, profile: string) => fonts.readFonts(profile))

  ipcMain.handle(
    CH.writeFonts,
    async (_e, profile: string, patch: FontsWriteInput, expectedMtimeMs?: number) =>
      fonts.writeFonts(profile, patch, expectedMtimeMs)
  )

  ipcMain.handle(CH.systemFonts, async (_e, force?: boolean) =>
    fonts.listSystemFonts(force === true)
  )

  /* ---------------- 窗口控制 ---------------- */

  const withWin = <T>(e: Electron.IpcMainInvokeEvent, fn: (w: BrowserWindow) => T): T | null => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return null
    return fn(win)
  }

  ipcMain.handle(CH.windowMinimize, async (e) => {
    withWin(e, (w) => w.minimize())
  })

  ipcMain.handle(CH.windowToggleMaximize, async (e) => {
    return withWin(e, (w) => {
      if (w.isMaximized()) w.unmaximize()
      else w.maximize()
      return w.isMaximized()
    })
  })

  ipcMain.handle(CH.windowClose, async (e) => {
    withWin(e, (w) => w.close())
  })

  ipcMain.handle(CH.windowState, async (e) => withWin(e, stateOf) ?? { maximized: false, fullscreen: false, focused: true })

  // DSH can create its profile and unpack its runtime after this app opens.
  const stillMissing = (): boolean => !env.checkRuntime().ok || !env.getInstallRoot() || !env.listProfileNames().length
  void (async () => {
    await detectEnvironment('启动自动检测')
    for (const [i, delay] of [4_000, 10_000, 25_000, 60_000].entries()) {
      if (!stillMissing()) return
      await new Promise<void>((resolve) => setTimeout(resolve, delay).unref())
      await detectEnvironment(`第 ${i + 1} 轮自动补探`, true)
    }
  })()
}

/** 窗口状态变化 → 通知渲染进程（titlebar 用） */
export function wireWindowState(win: BrowserWindow): void {
  const push = (): void => {
    if (!win.isDestroyed()) win.webContents.send(EV.windowState, stateOf(win))
  }
  // Electron 的 on/once 是逐字面量重载，联合类型事件名过不去，这里显式收窄一次。
  const onState = win.on.bind(win) as (event: string, listener: () => void) => BrowserWindow
  for (const evt of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'focus', 'blur']) {
    onState(evt, push)
  }
  win.webContents.on('did-finish-load', push)
}

export { dialog }
