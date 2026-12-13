/**
 * InstallPanel —— 五个 tab：智能输入（预检）/ 搜索 npm / 手动 spec / 导入清单 / 插件市场。
 *
 * 数据：installPreview(profile, input)（400ms 防抖）、registrySearch(query, 25)、
 *       importManifest(profile, text)（只解析不安装，500ms 防抖）
 * 动作：runOp({kind:'install', profile, spec})、runOp({kind:'install-manifest', profile, spec})（日志进 LogDrawer）
 */

import { lazy, Suspense, useEffect, useId, useRef, useState, type Dispatch, type SetStateAction, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { FileInput, FolderOpen, GitBranch, Link2, Package, Search, ShoppingBag, Terminal, type LucideIcon } from 'lucide-react'
import type { InstallPreview, ManifestPreview, SearchHit, VersionOption } from '../../../shared/types'
import { matchesInstallPreview } from '../lib/install-preview'
import { queueCandidate } from '../lib/local-install-queue'
import { api, isDemo, toMessage, useDebouncedValue } from '../api'
import { useConsole, type InstallConfirmHint } from '../lib/store'
import { hitDesc } from '../lib/desc'
import { EmptyState } from './EmptyState'
import { envRedetectFn, pickDirectoryFn, pickedIsValid, wrongPickMessage } from './EnvDiagnostics'
import { InstallQueue } from './InstallQueue'
import { RuntimeProvision } from './RuntimeProvision'
import VersionPicker from './VersionPicker'

const MarketTab = lazy(() => import('./MarketTab').then(({ MarketTab }) => ({ default: MarketTab })))

type Tab = 'auto' | 'search' | 'manual' | 'manifest' | 'market'

/**
 * 找这个包在 profile 里**真实已装**的版本。
 *
 * 为什么要它：installPreview 的 resolvedVersion 是远端最新版（对 dsh-context 是 0.79.0），
 * 拿它当「当前」会让版本面板把 0.79.0 标成「当前」并把真正已装的 0.78.1 标成「降级」——方向全反。
 * 找不到就返回 undefined，让 VersionPicker 自己去 listPlugins 兜底（传 null 会被当成「确实没有」）。
 */
function installedVersionOf(
  plugins: { profile: string; name: string; version: string | null; installed: boolean }[],
  profile: string,
  name: string | null | undefined
): string | undefined {
  if (!name) return undefined
  return plugins.find((p) => p.profile === profile && p.name === name && p.installed)?.version ?? undefined
}

const TABS: { icon: LucideIcon; key: Tab; label: string; hint: string }[] = [
  { key: 'auto', icon: Link2, label: '智能输入', hint: 'GitHub URL / owner/repo / npm 包名，装之前先预检' },
  { key: 'search', icon: Search, label: '搜索 npm', hint: '按关键词搜 registry，命中直接装' },
  { key: 'manual', icon: Terminal, label: '手动 spec', hint: '任意 pnpm spec，跳过预检' },
  { key: 'manifest', icon: FileInput, label: '导入清单', hint: '选一份导出的清单 JSON，批量装回来（装之前给预览和确认）' },
  { key: 'market', icon: ShoppingBag, label: '插件市场', hint: '浏览社区插件目录' }
]

type InstallTabProps = { profile: string; busy: boolean; draft: [string, Dispatch<SetStateAction<string>>] }

export function InstallPanel() {
  // Keep only the inputs when switching tabs. Remounting refreshes each preview.
  const source = useState(isDemo ? 'dsh-demo-plugin' : '')
  const search = useState('')
  const manual = useState('')
  const manifest = useState('')
  const { state, actions } = useConsole()
  const [tab, setTab] = useState<Tab>('auto')
  const tabsId = useId()
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])

  const profile = state.activeProfile
  const busy = state.op !== null

  /** 左右方向键在 tab 之间挪焦点并激活（WAI-ARIA tabs 的常规键盘行为） */
  const onTabKey = (e: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : e.key === 'Home' ? -99 : e.key === 'End' ? 99 : 0
    if (dir === 0) return
    e.preventDefault()
    const n = TABS.length
    const next = dir === -99 ? 0 : dir === 99 ? n - 1 : (index + dir + n) % n
    setTab(TABS[next].key)
    tabRefs.current[next]?.focus()
  }

  if (!profile) {
    /*
     * 新电脑上最容易撞到的一屏。
     *
     * 原来的空态只有一个「打开设置」—— 用户点进去，设置里两个路径框是空的，
     * 他还得自己猜该填什么。等于把「找不到环境」这道题从主界面挪到了设置里，
     * 一道题没解决，只是换了个地方卡住。
     *
     * 现在三条路都摆在脸上，优先级从「最省事」到「最兜底」：
     *   1) 自动检测一遍：清缓存重跑完整探测，成了直接把界面救回来；
     *   2) 手动指定 .dsh 目录：系统原生选择框，选完直接落盘 + 重探；
     *   3) 打开设置：前面两条都不成，或者用户想改别的东西时才走这条。
     *
     * ★ 判据是 node/pnpm（.dsh 里那套运行时），不是「DSH 装在哪」。
     *   插件装进 `<DSH_HOME>/profiles/<名>`，跑的是 `<DSH_HOME>/dsh-runtimes` 里的
     *   node 与 pnpm —— 跟 DSH 桌面端安装在哪个盘毫无关系。安装目录只影响
     *   「启动 / 退出 DSH」两个按钮，不该在这里拦人。
     *
     * 「新建 profile」不在这里做 —— profile 是 DSH 自己的概念（~/.dsh/profiles/<名>），
     * 插件台凭空造一个只会造出一个 DSH 不认识、也加载不了的空目录。
     * 真正缺 profile 时该由 DSH 自己首次启动去建，这里只负责把 DSH 找回来。
     */
    const autoFn = envRedetectFn()
    const pickFn = pickDirectoryFn()

    const doAuto = async () => {
      if (!autoFn) return
      try {
        const info = await autoFn()
        actions.applyRuntime(info)
        await actions.reloadAll({ silent: true })
        if (info.nodePath && info.pnpmPath) {
          actions.toast('success', '找到运行时了', info.dshHome ?? '')
        } else {
          actions.toast('warn', '还是没找到', '可以点「手动指定 .dsh 目录…」直接指给它。')
        }
      } catch (e: unknown) {
        actions.toast('error', '检测失败', toMessage(e))
      }
    }

    const doPick = async () => {
      if (!pickFn) return
      try {
        const picked = await pickFn(
          '选择 .dsh 目录（里面应该有 profiles 和 dsh-runtimes；默认在 C:\\Users\\<你的用户名>\\.dsh）'
        )
        if (!picked) return
        await api().settingsSet({ dshHome: picked })
        /* 与首屏引导卡同一条规矩：选完必须让探测复核一遍再报结果。
         * 原来这里只 toast 一句「已记下安装目录」就完事 —— 选错了也是这句，
         * 用户以为好了，回头一看还是装不了。 */
        const info = autoFn ? await autoFn() : null
        await actions.reloadAll({ silent: true })
        if (pickedIsValid(picked, info)) {
          actions.toast('success', '找到 DSH 了', info?.dshHome ?? picked)
        } else {
          actions.toast('error', '这个目录不对', wrongPickMessage(picked, info))
        }
      } catch (e: unknown) {
        actions.toast('error', '选择失败', toMessage(e))
      }
    }

    return (
      <section className="install" aria-label="安装插件">
        <EmptyState
          icon="◍"
          title="还没准备好，装不了"
          hint={
            <>
              安装需要一个目标 profile，而 profile 在 .dsh 目录里。现在还没找到能用的
              Node / pnpm 运行时（或者 .dsh 下还没有 profile）。
              <br />
              先自动检测，找不到再手动选择。
            </>
          }
          action={{
            label: '自动检测一遍',
            onClick: () => void doAuto(),
            primary: true,
            disabled: !autoFn
          }}
          secondaryAction={
            pickFn
              ? { label: '手动指定 .dsh 目录…', onClick: () => void doPick() }
              : { label: '打开设置', onClick: actions.openSettings }
          }
          footnote={
            pickFn
              ? undefined
              : '主进程还没接上「选择文件夹」通道，只能先去设置里填。'
          }
        />
        {pickFn ? (
          <p className="install__fallback">
            两个都不成，就去
            <button type="button" className="linkbtn" onClick={actions.openSettings}>
              设置
            </button>
            里手动填路径。
          </p>
        ) : null}

        {/* 一键补全：装了 DSH 桌面端、只是 dsh-runtimes 还没展开时，上面两颗按钮
            都救不了（探测再全也变不出 node.exe）。这一块能直接把随包载荷拷进 .dsh。
            源不可用时它自己只留一句原因，不占位、不留死按钮。 */}
        <RuntimeProvision className="install__provision" onDone={() => void actions.reloadAll({ silent: true })} />
        <InstallQueue />
      </section>
    )
  }

  return (
    <section className="install" aria-label="安装插件">
      <div className="install__tabs" role="tablist" aria-label="安装方式">
        {TABS.map((t, i) => (
          <button
            key={t.key}
            ref={(el) => {
              tabRefs.current[i] = el
            }}
            type="button"
            role="tab"
            id={`${tabsId}-tab-${t.key}`}
            aria-controls={`${tabsId}-panel-${t.key}`}
            aria-selected={tab === t.key}
            tabIndex={tab === t.key ? 0 : -1}
            className={`install__tab${tab === t.key ? ' is-active' : ''}`}
            onClick={() => setTab(t.key)}
            onKeyDown={(e) => onTabKey(e, i)}
            title={t.hint}
          >
            <t.icon aria-hidden="true" size={17} strokeWidth={1.8} /> {t.label}
          </button>
        ))}
      </div>

      <div className="install__body">
        {TABS.map(({ key }) => (
          <section
            key={key}
            className="install__content"
            id={`${tabsId}-panel-${key}`}
            role="tabpanel"
            aria-labelledby={`${tabsId}-tab-${key}`}
            hidden={tab !== key}
            tabIndex={tab === key ? 0 : -1}
          >
            {tab === key && (
              key === 'auto' ? <AutoTab profile={profile} busy={busy} draft={source} /> :
                key === 'search' ? <SearchTab profile={profile} busy={busy} draft={search} /> :
                key === 'manual' ? <ManualTab profile={profile} busy={busy} draft={manual} /> :
                key === 'manifest' ? <ImportTab profile={profile} busy={busy} draft={manifest} /> :
                <Suspense fallback={<span className="muted" role="status">正在打开市场…</span>}>
                  <MarketTab profile={profile} embedded />
                </Suspense>
            )}
          </section>
        ))}
        <InstallQueue />
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- 智能输入 */

function AutoTab({ profile, busy, draft }: InstallTabProps) {
  const { state, actions } = useConsole()
  const [input, setInput] = draft
  const debounced = useDebouncedValue(input.trim(), 400)

  const [checked, setChecked] = useState<{ input: string; profile: string; preview?: InstallPreview; error?: string } | null>(null)
  const [pickOpen, setPickOpen] = useState(false)

  useEffect(() => {
    if (!debounced) return
    let alive = true
    api().installPreview(profile, debounced).then((preview) => {
      if (alive) setChecked({ input: debounced, profile, preview })
    }).catch((error: unknown) => {
      if (alive) setChecked({ input: debounced, profile, error: toMessage(error) })
    })
    return () => { alive = false }
  }, [debounced, profile])

  const current = checked?.input === input.trim() && checked.profile === profile ? checked : null
  const preview = current?.preview ?? null
  const err = current?.error
  const loading = Boolean(input.trim() && !current)
  const parsedOk = preview?.parsed.ok ?? true
  const canInstall = !busy && matchesInstallPreview(preview, profile, input)
  const enqueueable = canInstall && queueCandidate(preview, input, state.profiles.find(item => item.name === profile))
  const onQueue = async () => {
    if (!enqueueable || !preview) return
    if (await actions.enqueueInstall(input, profile, preview)) {
      setInput(current => current.trim() === preview.parsed.raw ? '' : current)
    }
  }


  const onInstall = async () => {
    const spec = input.trim()
    if (!canInstall || !spec) return
    // 把预检结果一起交给确认弹窗，用户在弹窗里就能看到「来源 / 装到 / 会改什么」
    const hint: InstallConfirmHint | undefined = preview
      ? {
          normalized: preview.parsed.normalized,
          name: preview.resolvedName,
          version: preview.resolvedVersion,
          isDshPlugin: preview.isDshPlugin,
          alreadyInstalled: preview.alreadyInstalled
        }
      : undefined
    const res = await actions.installSpec(spec, profile, hint)
    if (res?.ok) {
      setInput(value => value.trim() === spec ? '' : value)
      setChecked(null)
      setPickOpen(false)
    }
  }

  /** 从版本面板选中一条：直接拿 option.spec 去装（installSpec 里还会过一次确认弹窗） */
  const onPickVersion = (option: VersionOption) => {
    setPickOpen(false)
    void actions.installSpec(option.spec, profile, {
      normalized: option.spec,
      name: preview?.resolvedName ?? null,
      version: option.value,
      isDshPlugin: preview?.resolvedVersion === option.value ? preview.isDshPlugin : null,
      alreadyInstalled: preview?.alreadyInstalled ?? null
    })
  }

  return (
    <div className="install__pane">
      <div className="field">
        <span className="field__label">添加插件到 <strong>{profile}</strong></span>
        <div className="field__row">
          <input
            className="input input--mono input--lg"
            placeholder="粘贴 GitHub 地址或输入 npm 包名"
            value={input}
            onChange={(e) => { setInput(e.target.value); setPickOpen(false) }}
            spellCheck={false}
            autoComplete="off"
            aria-label="插件来源"
          />
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => setPickOpen((v) => !v)}
            disabled={!input.trim() || busy}
            aria-expanded={pickOpen}
            title="列出这个包的所有版本 / 标签 / 分支，选一个装"
          >
            选版本
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => void onInstall()}
            disabled={!canInstall}
            title={parsedOk ? '调用 pnpm add 安装' : '预检没通过，先修输入'}
          >
            {busy ? <span className="spinner spinner--sm" /> : null}
            {isDemo ? '演示安装' : '安装'}
          </button>
          <button type="button" className="btn btn--ghost" disabled={!enqueueable}
            title="只支持版本已确认且尚未安装的 npm 包"
            onClick={() => void onQueue()}>
            加入队列
          </button>
        </div>
        <span className="field__hint">
          {isDemo ? '确认后播放安装演示，不会下载插件或修改本机文件。' : '先检查来源和版本。确认安装后，pnpm 才会修改此配置的 package.json。'}
        </span>
      </div>

      {pickOpen && input.trim() ? (
        <div className="install__picker">
          <VersionPicker
            key={`${profile}:${input.trim()}`}
            profile={profile}
            input={input.trim()}
            current={installedVersionOf(state.plugins, profile, preview?.resolvedName)}
            onPick={onPickVersion}
            onCancel={() => setPickOpen(false)}
          />
        </div>
      ) : null}

      {loading ? (
        <div className="install__preview" role="status">
          <div className="install__row">
            <span className="spinner spinner--sm" />
            <span className="muted">正在预检…</span>
          </div>
        </div>
      ) : null}

      {err ? (
        <div className="install__preview install__preview--err" role="alert">
          <div className="install__line install__err">预检失败：{err}</div>
        </div>
      ) : null}

      {preview && !loading ? (
        <div className="install__preview">
          <div className={`install__line${preview.parsed.ok ? '' : ' install__err'}`}>
            {preview.parsed.ok ? preview.parsed.reason : `识别失败：${preview.parsed.error ?? '未知原因'}`}
          </div>

          {preview.parsed.ok ? (
            <div className="kv">
              <span className="kv__k">normalized</span>
              <span className="kv__v mono selectable">{preview.parsed.normalized}</span>

              <span className="kv__k">包名</span>
              <span className="kv__v mono">{preview.resolvedName ?? '—'}</span>

              <span className="kv__k">版本</span>
              <span className="kv__v mono">{preview.resolvedVersion ?? '—'}</span>

              {preview.resolvedDescription ? (
                <>
                  <span className="kv__k">描述</span>
                  <span className="kv__v">{preview.resolvedDescription}</span>
                </>
              ) : null}
            </div>
          ) : null}

          {preview.isDshPlugin === false && preview.resolvedVersion ? (
            <div className="banner banner--warn install__warn" role="status">
              <span aria-hidden="true">▲</span>
              <span>这个版本的 package.json 里没有 dsh.bundle.patch —— 装了不会进加载列表。</span>
            </div>
          ) : null}

          {preview.alreadyInstalled ? (
            <div className="banner banner--info install__warn" role="status">
              <span aria-hidden="true">ⓘ</span>
              <span>已安装 {preview.alreadyInstalled}，继续安装会覆盖。</span>
            </div>
          ) : null}

          {preview.warnings.length > 0 ? (
            <ul className="install__warns">
              {preview.warnings.map((w, i) => (
                <li key={i} className="install__warnline">
                  {w}
                </li>
              ))}
            </ul>
          ) : null}

          {preview.error ? <div className="install__line install__err">{preview.error}</div> : null}
        </div>
      ) : null}

      {!input.trim() ? (
        <section className="install__guide" aria-label="支持的来源示例">
          <h2>支持的输入格式</h2>
          <dl>
            <div><dt><GitBranch aria-hidden="true" size={19} /> GitHub</dt><dd>owner/repo</dd><dd>github:owner/repo#branch</dd></div>
            <div><dt><Package aria-hidden="true" size={19} /> npm</dt><dd>@scope/package</dd><dd>package@1.2.0</dd></div>
            <div><dt><FolderOpen aria-hidden="true" size={19} /> 文件</dt><dd>link:./my-plugin</dd><dd>https://…/plugin.tgz</dd></div>
          </dl>
        </section>
      ) : null}
    </div>
  )
}

/* ---------------------------------------------------------------- 搜索 npm */

function SearchTab({ profile, busy, draft }: InstallTabProps) {
  const { state, actions } = useConsole()
  const [query, setQuery] = draft
  const debounced = useDebouncedValue(query.trim(), 400)

  const [hits, setHits] = useState<SearchHit[] | null>(null)
  const [pending, setLoading] = useState(false)
  const loading = pending || debounced !== query.trim()
  const [err, setErr] = useState<string | null>(null)
  /** 正在给它挑版本的那条搜索结果（包名）；null = 面板收着 */
  const [pickFor, setPickFor] = useState<string | null>(null)

  useEffect(() => {
    if (!debounced) {
      setHits(null)
      setErr(null)
      setLoading(false)
      return
    }
    let alive = true
    setLoading(true)
    api()
      .registrySearch(debounced, 25)
      .then((r) => {
        if (!alive) return
        setHits(r)
        setErr(null)
      })
      .catch((e: unknown) => {
        if (!alive) return
        setHits(null)
        setErr(toMessage(e))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [debounced])

  return (
    <div className="install__pane">
      <div className="field">
        <span className="field__label">npm 关键词</span>
        <div className="field__row">
          <input
            className="input input--lg"
            placeholder="例如 dsh / deepseek / cordis"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setPickFor(null) }}
            spellCheck={false}
            aria-label="搜索 npm"
          />
        </div>
        <span className="field__hint">从 npm 注册表中查找，最多返回 25 个匹配项。</span>
      </div>

      {!loading && err ? <div className="banner banner--danger" role="alert">搜索失败：{err}</div> : null}

      {loading ? (
        <div className="install__hits" aria-hidden="true">
          {Array.from({ length: 5 }).map((_, i) => (
            <div className="hit" key={i}>
              <div className="hit__main">
                <span className="skeleton skeleton--line" style={{ width: `${30 + i * 6}%` }} />
                <span className="skeleton skeleton--line skeleton--sm" style={{ width: '60%' }} />
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {!loading && hits && hits.length === 0 ? (
        <EmptyState
          compact
          icon="⌕"
          title={`没有搜到「${debounced}」`}
          hint="换个关键词，或直接用「智能输入」贴 GitHub 仓库地址。"
        />
      ) : null}

      {!loading && hits && hits.length > 0 ? (
        <ul className="install__hits">
          {hits.map((hit) => (
            <li className="hit" key={hit.name}>
              <div className="hit__main">
                <div className="hit__name">
                  <span className="mono truncate">{hit.name}</span>
                  <span className="badge badge--muted mono">{hit.version}</span>
                  {hit.links.repository ? <span className="badge badge--muted">repo</span> : null}
                </div>
                <div className="hit__desc clamp-2">{hitDesc(hit) || '—'}</div>
                <div className="hit__meta mono">
                  {hit.publisher ? <span>by {hit.publisher}</span> : null}
                  {hit.updatedAt ? <span>更新于 {hit.updatedAt}</span> : null}
                  {typeof hit.score === 'number' ? <span>score {hit.score.toFixed(3)}</span> : null}
                </div>
              </div>
              <div className="hit__act">
                <button
                  type="button"
                  className="btn btn--sm btn--ghost"
                  disabled={busy}
                  onClick={() => setPickFor((cur) => (cur === hit.name ? null : hit.name))}
                  aria-expanded={pickFor === hit.name}
                  title={`挑 ${hit.name} 的版本 / 标签`}
                >
                  选版本
                </button>
                <button
                  type="button"
                  className="btn btn--sm btn--primary"
                  disabled={busy}
                  onClick={() =>
                    void actions.installSpec(hit.name, profile, {
                      normalized: hit.name,
                      name: hit.name,
                      version: hit.version
                    })
                  }
                  title={`pnpm add ${hit.name}`}
                >
                  安装
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {pickFor ? (
        <div className="install__picker">
          <VersionPicker
            profile={profile}
            input={pickFor}
            current={installedVersionOf(state.plugins, profile, pickFor)}
            onPick={(option: VersionOption) => {
              const name = pickFor
              setPickFor(null)
              void actions.installSpec(option.spec, profile, {
                normalized: option.spec,
                name,
                version: option.value
              })
            }}
            onCancel={() => setPickFor(null)}
          />
        </div>
      ) : null}

      {!query.trim() ? (
        <EmptyState
          compact
          icon="⌕"
          title="输入关键词开始搜索"
          hint="只搜 npm registry。GitHub 上的仓库用「智能输入」贴 URL。"
        />
      ) : null}
    </div>
  )
}

/* ---------------------------------------------------------------- 手动 spec */

function ManualTab({ profile, busy, draft }: InstallTabProps) {
  const { state, actions } = useConsole()
  const [spec, setSpec] = draft
  const [pickOpen, setPickOpen] = useState(false)

  const onInstall = async () => {
    const s = spec.trim()
    if (!s) return
    const res = await actions.installSpec(s, profile)
    if (res?.ok) {
      setSpec(value => value.trim() === s ? '' : value)
      setPickOpen(false)
    }
  }

  return (
    <div className="install__pane">
      <div className="field">
        <span className="field__label">pnpm spec（不预检）</span>
        <div className="field__row">
          <input
            className="input input--mono input--lg"
            placeholder="link:../my-plugin  ·  file:D:/work/plugin  ·  https://…/pkg.tgz  ·  github:owner/repo#v1"
            value={spec}
            onChange={(e) => setSpec(e.target.value)}
            spellCheck={false}
            autoComplete="off"
            aria-label="pnpm spec"
          />
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => setPickOpen((v) => !v)}
            disabled={!spec.trim() || busy}
            aria-expanded={pickOpen}
            title="列出这个包的所有版本 / 标签 / 分支，选一个装"
          >
            选版本
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => void onInstall()}
            disabled={!spec.trim() || busy}
          >
            {busy ? <span className="spinner spinner--sm" /> : null}
            安装
          </button>
        </div>
        <span className="field__hint">
          跳过 installPreview，直接把字符串交给 pnpm add。左边包名认不出来就用这里。
        </span>
      </div>

      {pickOpen && spec.trim() ? (
        <div className="install__picker">
          <VersionPicker
            profile={profile}
            input={spec.trim()}
            current={null}
            onPick={(option: VersionOption) => {
              setPickOpen(false)
              void actions.installSpec(option.spec, profile, { normalized: option.spec, version: option.value })
            }}
            onCancel={() => setPickOpen(false)}
          />
        </div>
      ) : null}

      <div className="banner banner--info install__warn">
        <span aria-hidden="true">ⓘ</span>
        <span>
          当前目标 profile：<span className="mono">{profile}</span>
          {state.profiles.find((p) => p.name === profile)?.hasNodeModules === false
            ? '（未初始化，pnpm 会自动建 node_modules）'
            : ''}
        </span>
      </div>
    </div>
  )
}

/* ---------------------------------------------------------------- 导入清单 */

/** 预览里列几个包名，多的折成「…等 N 个」 */
const PRESENT_PREVIEW_MAX = 6
const MISSING_PREVIEW_MAX = 12
// 主进程也会验证粘贴或导入的 UTF-8 内容。
const MAX_MANIFEST_FILE_BYTES = 1024 * 1024

function ImportTab({ profile, busy, draft }: InstallTabProps) {
  const { actions } = useConsole()
  const [text, setText] = draft
  const [fileName, setFileName] = useState<string | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [checked, setChecked] = useState<{
    profile: string
    text: string
    result: ManifestPreview | null
    error: string | null
  } | null>(null)
  const [reading, setReading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [revision, setRevision] = useState(0)
  const [readErr, setReadErr] = useState<string | null>(null)

  const debounced = useDebouncedValue(text, 500)
  const valid = checked?.profile === profile && checked.text === text ? checked : null
  const preview = valid?.result
  const loading = reading || (Boolean(text.trim()) && !valid)
  const locked = busy || submitting || reading

  useEffect(() => {
    setSelected(new Set())
    if (!debounced.trim() || reading) return
    let alive = true
    void (async () => {
      try {
        const result = await api().importManifest(profile, debounced)
        if (alive) setChecked({ profile, text: debounced, result, error: null })
      } catch (error) {
        if (alive) setChecked({ profile, text: debounced, result: null, error: toMessage(error) })
      }
    })()
    return () => {
      alive = false
    }
  }, [debounced, profile, reading, revision])

  const readVersion = useRef(0)
  useEffect(() => () => { readVersion.current++ }, [])
  const onPickFile = async (file: File | null) => {
    if (!file || locked) return
    const version = ++readVersion.current
    setText('')
    setSelected(new Set())
    setChecked(null)
    setFileName(file.name)
    if (file.size > MAX_MANIFEST_FILE_BYTES) {
      setReadErr('清单过大，最多支持 1 MiB，请拆成多份。')
      return
    }
    setReading(true)
    setReadErr(null)
    try {
      const value = await file.text()
      if (version === readVersion.current) setText(value)
    } catch (e: unknown) {
      setReadErr(`读不了这个文件：${toMessage(e)}`)
    } finally {
      setReading(false)
    }
  }

  const onClear = () => {
    setText('')
    setSelected(new Set())
    setFileName(null)
    setChecked(null)
    setReadErr(null)
  }

  const onInstall = async (sync = false) => {
    if (locked || !preview?.ok || !(sync ? selected.size : preview.missing.length)) return
    setSubmitting(true)
    try {
      const result = await actions.installManifest(profile, text, preview, sync ? selected : undefined)
      if (result?.ok && !sync) onClear()
      else if (result) {
        setSelected(new Set())
        setChecked(null)
        setRevision((v) => v + 1)
      }
    } finally {
      setSubmitting(false)
    }
  }

  const toggleSelection = (name: string) => {
    setSelected((previous) => {
      const next = new Set(previous)
      if (next.has(name)) next.delete(name)
      else if (next.size < 500) next.add(name)
      return next
    })
  }

  const display = (plugin: ManifestPreview['differences'][number]['current']) =>
    [
      plugin.spec || '未标注来源',
      plugin.version ?? '未标注版本',
      plugin.inBundles === undefined ? null : plugin.inBundles ? '加载' : '不加载',
      plugin.disabled === undefined ? null : plugin.disabled ? '停用' : '未停用'
    ].filter(Boolean).join(' · ')

  const ok = preview?.ok === true ? preview : null
  const present = ok?.present ?? []
  const missing = ok?.missing ?? []
  const count = missing.length

  return (
    <div className="install__pane">
      <div className="field">
        <span className="field__label">清单文件</span>
        <div className="field__row">
          <label className="mfst__file" title="选择本程序导出的清单 JSON">
            <input
              type="file"
              accept=".json,application/json"
              className="mfst__file-input"
              onChange={(e) => {
                void onPickFile(e.target.files?.[0] ?? null)
                // 清掉 value，不然再选同一个文件不触发 change
                e.target.value = ''
              }}
              disabled={locked}
              aria-label="选择清单 JSON 文件"
            />
            <span className="btn btn--sm mfst__file-btn">选择 JSON 文件</span>
          </label>
          {fileName ? <span className="mfst__fname mono truncate">{fileName}</span> : null}
          {text || fileName ? (
            <button
              type="button"
              className="btn btn--sm btn--ghost"
              onClick={onClear}
              disabled={locked}
              title="清空当前清单，重新选一份"
            >
              清空
            </button>
          ) : null}
        </div>
        <span className="field__hint">
          选择文件或粘贴清单 JSON。
        </span>
      </div>

      <label className="field">
        <span className="field__label">清单内容</span>
        <textarea
          className="textarea input--mono mfst__text"
          rows={6}
          value={text}
          disabled={locked}
          onChange={(e) => {
            setText(e.target.value)
            setSelected(new Set())
            setReadErr(null)
          }}
          spellCheck={false}
          placeholder='{"kind":"dsh-plugin-console/manifest","version":1,…}'
          aria-label="清单 JSON 文本"
        />
      </label>

      {readErr ? (
        <div className="banner banner--danger" role="alert">
          <span aria-hidden="true">✕</span>
          <span>{readErr}</span>
        </div>
      ) : null}

      {loading ? (
        <div className="install__preview" role="status">
          <div className="install__row">
            <span className="spinner spinner--sm" />
            <span className="muted">{reading ? '正在读取清单…' : '正在解析清单…'}</span>
          </div>
        </div>
      ) : null}

      {valid?.error ? (
        <div className="install__preview install__preview--err" role="alert">
          <div className="install__line install__err">解析清单失败：{valid.error}</div>
          <div className="install__line">清单应该是本程序导出的 JSON 文件。</div>
        </div>
      ) : null}

      {preview && !preview.ok ? (
        <div className="install__preview install__preview--err" role="alert">
          <div className="install__line install__err">
            {preview.error ?? '这份清单读不出来。'}
          </div>
          <div className="install__line">清单应该是本程序导出的 JSON 文件。</div>
        </div>
      ) : null}

      {ok ? (
        <div className="install__preview">
          <div className="install__line">
            清单里有 {ok.total} 个插件
          </div>

          <div className="kv">
            <span className="kv__k">已经在当前 profile</span>
            <span className="kv__v">
              {present.length} 个
              {present.length > 0
                ? ` · ${present.slice(0, PRESENT_PREVIEW_MAX).join('、')}${
                    present.length > PRESENT_PREVIEW_MAX ? '…' : ''
                  }`
                : ''}
            </span>

            <span className="kv__k">需要安装</span>
            <span className="kv__v">{count} 个</span>
          </div>

          {count > 0 ? (
            <ul className="mfst__list">
              {missing.slice(0, MISSING_PREVIEW_MAX).map((e, i) => (
                <li className="mfst__item" key={e.name}>
                  <span className="mono truncate mfst__item-name" title={ok.specs[i]}>{ok.specs[i]}</span>
                  {e.disabled ? <span className="badge badge--warn">停用</span>
                    : e.inBundles ? <span className="badge badge--muted">加入加载列表</span> : null}
                </li>
              ))}
              {count > MISSING_PREVIEW_MAX ? (
                <li className="mfst__more muted">…等 {count} 个</li>
              ) : null}
            </ul>
          ) : null}

          {ok.differences.length ? (
            <details open>
              <summary>同名插件有差异 · {ok.differences.length} 个</summary>
              <p className="field__hint">
                默认保留已装插件。仅对来源和版本都相同的插件，可勾选并移出加载列表；
                不会重装、切换版本、加入加载列表或改停用记录。
              </p>
              <ul className="mfst__list">
                {ok.differences.map((item) => (
                  <li className="mfst__item" key={item.name}>
                    <div>
                      <strong>{item.name}</strong> · {item.fields.join('、')}
                      <div className="field__hint">当前：{display(item.current)}</div>
                      <div className="field__hint">清单：{display(item.desired)}</div>
                      {item.removeFromLoadToken ? (
                        <label>
                          <input
                            type="checkbox"
                            checked={selected.has(item.name)}
                            onChange={() => toggleSelection(item.name)}
                            disabled={locked || (selected.size >= 500 && !selected.has(item.name))}
                          /> 同步：从加载列表移出 {item.name}
                        </label>
                      ) : <span className="field__hint">仅供比较，不会覆盖</span>}
                    </div>
                  </li>
                ))}
              </ul>
              {ok.differences.some((item) => item.removeFromLoadToken) ? (
                <button
                  type="button"
                  className="btn btn--sm"
                  disabled={locked || selected.size === 0}
                  onClick={() => void onInstall(true)}
                >
                  同步所选加载项{selected.size ? `（${selected.size}）` : ''}
                </button>
              ) : null}
            </details>
          ) : null}

          {ok.recovery.length ? (
            <details>
              <summary>相关的本地单插件回退点 · {ok.recovery.length} 个</summary>
              <p className="field__hint">仅显示仍与当前状态匹配的版本回退点。请在对应插件详情中逐个回退，不会恢复整个 profile。</p>
              <ul className="mfst__list">
                {ok.recovery.map((item) => (
                  <li className="mfst__item" key={item.name}>
                    <span className="mono">{item.name}: {item.currentVersion} → {item.previousVersion}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          {ok.warnings.map((w, i) => (
            <div className="banner banner--warn install__warn" key={i} role="status">
              <span aria-hidden="true">▲</span>
              <span>{w}</span>
            </div>
          ))}

          {count === 0 ? (
            <EmptyState
              compact
              icon="✓"
              title={ok.total ? '没有缺少的插件' : '清单中没有可安装的插件'}
            />
          ) : (
            <div className="install__row">
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => void onInstall()}
                disabled={locked}
                title={`把缺的 ${count} 个包装进 ${profile}（会先弹确认）`}
              >
                {submitting ? <span className="spinner spinner--sm" /> : null}
                安装 {count} 个
              </button>
              <span className="muted">装完自动重拉插件列表。</span>
            </div>
          )}
        </div>
      ) : null}

      {!text.trim() && !loading ? (
        <EmptyState
          compact
          icon="⇩"
          title="还没有清单"
          hint="选一份本程序导出的清单 JSON，或把清单内容粘到上面的框里；解析完先给你预览，确认后才装。"
        />
      ) : null}
    </div>
  )
}
