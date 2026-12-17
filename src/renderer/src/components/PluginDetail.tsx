/**
 * PluginDetail —— 右侧详情面板，展示 PluginRecord 的全部可用字段。
 *
 * 数据：state.plugins 里按 selectedId 取（来源 plugins(profile,{deep:false})）
 * sizeBytes 为 null 时给「计算大小」→ actions.computeSize（再拉 deep:true）
 */

import { useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDownToLine, ArrowRight, ChevronDown, FolderOpen, Lock, RotateCcw, Trash2, X } from 'lucide-react'
import type { PluginRecord, VersionOption } from '../../../shared/types'
import { describeSource, describeUpdateKind, formatBytes, formatDateTime, formatRelativeTime, orDash } from '../lib/format'
import { descFromCatalog, pluginDesc } from '../lib/desc'
import { declaredDisableImpact, disableImpactNotice } from '../lib/disable-impact'
import { hasUpdateError, useConsole } from '../lib/store'
import { PluginIcon } from './PluginIcon'
import { PluginGallery } from './PluginGallery'
import { pluginStatus } from './PluginRow'
import { UpgradeBadge, upgradeVerdict } from './UpgradeCheck'
import { loadsAfterRestart } from '../../../shared/upgrade-check'
import VersionPicker from './VersionPicker'
import '../styles/detail.css'

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="detail__row">
      <span className="detail__k">{k}</span>
      <span className="detail__v">{children}</span>
    </div>
  )
}

function Link({ url, label }: { url: string | null; label?: string }) {
  const { actions } = useConsole()
  if (!url) return <span className="dim">—</span>
  return (
    <button
      type="button"
      className="link-btn truncate"
      onClick={() => void actions.openExternal(url)}
      title={url}
    >
      {label ?? url}
    </button>
  )
}

export function PluginDetail() {
  const { state, actions } = useConsole()
  /** 版本面板是否展开：换版本 / 降级 / 钉回旧版都从这里走 */
  const [pickOpen, setPickOpen] = useState(false)
  const versionTrigger = useRef<HTMLButtonElement>(null)
  const [galleryVisited, setGalleryVisited] = useState(false)
  const rec: PluginRecord | null =
    state.plugins.find((p) => p.id === state.selectedId) ?? null
  const impactNotice = useMemo(() => rec && rec.installed && !rec.disabled && !rec.disabledInPatch
    ? disableImpactNotice(declaredDisableImpact(state.plugins, [rec])) : undefined, [rec, state.plugins])

  if (!rec) return null

  const source = describeSource(rec.sourceKind)
  const status = pluginStatus(rec)
  const verdict = upgradeVerdict(state.upgrade, rec)
  const busy = state.op !== null
  const updatable = rec.updateAvailable && rec.installed

  /*
   * 「换版本」只对能从远端列举版本的来源有意义：
   * - npm：传**包名**。profile 里存的 spec 是 `^0.78.1` 这种纯版本约束，
   *   传给 spec 解析会得到「只有版本号、没有包名」，列不出东西。
   * - git / tarball：传原 spec（github:owner/repo#ref 才有标签可挑）。
   * - link / file / workspace：本地目录，没有版本列表，按钮直接不出现。
   */
  const canPickVersion = rec.sourceKind === 'npm' || rec.sourceKind === 'git' || rec.sourceKind === 'tarball'
  const canHold = rec.updateHeld || (rec.installed && !rec.builtin && rec.sourceKind !== 'link' && rec.sourceKind !== 'workspace')
  const pickerInput = rec.sourceKind === 'npm' ? rec.name : (rec.spec || rec.name)
  const closeVersionPicker = () => {
    // Focus the stable trigger before the picker unmounts or a confirmation records its opener.
    versionTrigger.current?.focus({ preventScroll: true })
    setPickOpen(false)
  }

  return (
    <aside className="detail" aria-label="插件详情">
      <div className="detail__head">
        <div className="detail__topline">
          <span className="detail__eyebrow">插件详情</span>
          <button type="button" className="icon-btn detail__close" onClick={() => actions.select(null)}
            aria-label="关闭详情" title="关闭详情 (Esc)"><X size={16} /></button>
        </div>
        <div className="detail__identity detail-enter">
          <PluginIcon profile={rec.profile} name={rec.name} size={52} radius={10} localOnly={state.localInventoryIcons} />
          <div className="detail__title">
            <h2 className="detail__name" title={rec.name}>{rec.name}</h2>
            <div className="detail__meta">
              <span>{rec.builtin ? '官方内置' : source.label}</span>
              <span className={`row-status row-status--${status.tone}`}>{status.label}</span>
              {rec.installed && <UpgradeBadge verdict={verdict} />}
              {rec.updateHeld ? <span className="row-status">批量已锁定</span> : null}
            </div>
          </div>
        </div>
      </div>

      <div className="detail__body">
        {rec.brokenLink ? (
          <div className="detail__section">
            <h3>本地链接失效</h3>
            <p className="detail__desc">原目录已移动，或缺少有效的 package.json。</p>
            <Row k="原目录"><span className="mono selectable">{rec.brokenLink}</span></Row>
          </div>
        ) : null}
        {pluginDesc(rec) ? <div className="detail__section">
          <h3 className="sr-only">简介</h3>
          <p className="detail__desc selectable">{pluginDesc(rec)}</p>
          {descFromCatalog(rec) && rec.description ? <details className="detail__original">
            <summary>查看原文</summary><p className="detail__desc selectable">{rec.description}</p>
          </details> : null}
        </div> : null}

        <div className="detail__section detail__version-section detail-enter">
          <h3 className="sr-only">版本轨迹</h3>
          <div className="detail__version">
            <div className="detail__version-part">
              <span className="detail__version-label">当前版本</span>
              <strong className="detail__version-number mono">{orDash(rec.version)}</strong>
            </div>
            {rec.latestVersion && rec.latestVersion !== rec.version ? <>
              <ArrowRight size={15} aria-hidden="true" />
              <div className="detail__version-part">
                <span className="detail__version-label">最新版本</span>
                <strong className="detail__version-number mono">{rec.latestVersion}</strong>
              </div>
            </> : null}
          </div>
          <Row k="检查时间">
            {rec.checkedAt ? (
              <span className="mono" title={formatDateTime(rec.checkedAt)}>
                {formatRelativeTime(rec.checkedAt)}
              </span>
            ) : (
              <span className="dim">尚未检查</span>
            )}
          </Row>
          {rec.updateError ? <p className={hasUpdateError(rec) ? 'detail__err' : 'detail__check-note'}>{rec.updateError}</p> : null}
        </div>

        <details className="detail__section">
          <summary><h3>来源和声明</h3><ChevronDown size={15} /></summary>
          <Row k="安装来源"><span>{rec.builtin ? '官方内置' : source.label}</span></Row>
          <Row k="配置声明">
            <span className="mono selectable">{orDash(rec.spec || rec.specVersion)}</span>
          </Row>
          {rec.installedPackageName && rec.installedPackageName !== rec.name ? (
            <Row k="实际包名"><span className="mono selectable">{rec.installedPackageName}</span></Row>
          ) : null}
          {rec.remoteGitUrl &&
          (rec.sourceKind === 'file' || rec.sourceKind === 'link' || rec.sourceKind === 'workspace') ? (
            <Row k="远程出处">
              <span className="mono detail__spec selectable">{rec.remoteGitUrl}</span>
              <span className="muted detail__aside">来自插件声明{rec.remoteFrom ? `（${rec.remoteFrom}）` : ''}，并非来源认证。</span>
            </Row>
          ) : null}
          {rec.homepage ? <Row k="主页"><Link url={rec.homepage} /></Row> : null}
          {rec.repository ? <Row k="仓库"><Link url={rec.repository} /></Row> : null}
          {rec.author ? <Row k="作者"><span>{rec.author}</span></Row> : null}
          {rec.license ? <Row k="许可证"><span className="mono">{rec.license}</span></Row> : null}
          {rec.keywords.length > 0 ? (
            <div className="detail__chips">
              {rec.keywords.map((kw) => (
                <span className="detail__chip mono" key={kw}>
                  {kw}
                </span>
              ))}
            </div>
          ) : null}
        </details>

        {rec.installed && <section className="detail__section">
          <h3>升级到 {state.upgradeTarget} · 静态检查</h3>
          <p className="detail__desc">已安装 · 下次启动{loadsAfterRestart(rec) ? '加载' : '不加载'}</p>
          {verdict ? verdict.reasons.map(reason =>
            <p key={reason} className="detail__desc selectable">{reason}</p>) : <p role="status">检测中…</p>}
        </section>}
        <details className="detail__section">
          <summary><h3>兼容性声明</h3><ChevronDown size={15} /></summary>
          <Row k="本机 DSH"><span className="mono">{state.runtime?.runtimeVersion ?? '未检测到'}</span></Row>
          {rec.declaredCompatibility?.engine ? (
            <Row k="engines.dsh"><span className="mono selectable">{rec.declaredCompatibility.engine}</span></Row>
          ) : null}
          {rec.declaredCompatibility?.peers.map(({ name, requirement }) => (
            <Row k="DSH 依赖" key={name}><span className="mono selectable">{name} · {requirement}</span></Row>
          ))}
          <p className="detail__desc muted">{rec.declaredCompatibility
            ? '仅显示已安装版本的清单声明。是否可加载以当前 DSH 的检查和实际运行为准。'
            : '未读到已安装版本的 DSH 声明，不能据此判断兼容。'}</p>
        </details>

        <details className="detail__section">
          <summary><h3>安装信息</h3><ChevronDown size={15} /></summary>
          <Row k="依赖数">
            <span className="mono">{rec.depsCount}</span>
          </Row>
          <Row k="占用大小">
            {rec.sizeBytes !== null ? (
              <span className="mono">{formatBytes(rec.sizeBytes)}</span>
            ) : (
              <>
                <span className="mono dim">—</span>
                <button
                  type="button"
                  className="btn btn--sm btn--ghost detail__aside"
                  onClick={() => void actions.computeSize(rec)}
                  disabled={state.deepBusy !== null}
                  title="重新用 deep:true 拉一次列表，统计 node_modules 占用"
                >
                  {state.deepBusy ? <span className="spinner spinner--sm" /> : null}
                  计算大小
                </button>
              </>
            )}
          </Row>
          <Row k="安装时间">
            {rec.installedAt ? (
              <span className="mono" title={formatDateTime(rec.installedAt)}>
                {formatDateTime(rec.installedAt)}
              </span>
            ) : (
              <span className="dim">—</span>
            )}
          </Row>
          <Row k="安装路径">
            <span className="mono detail__path selectable" title={rec.path ?? undefined}>
              {orDash(rec.path)}
            </span>
          </Row>
        </details>

        <details className="detail__section" open={rec.disabledInPatch || undefined}>
          <summary><h3>加载配置</h3><ChevronDown size={15} /></summary>
          <Row k="已安装">
            <span className={`badge ${rec.installed ? 'badge--ok' : 'badge--warn'}`}>
              {rec.installed ? '是' : '否'}
            </span>
          </Row>
          <Row k="可卸载">
            <span className={`badge ${rec.removable ? 'badge--ok' : 'badge--muted'}`}>
              {rec.removable ? '是' : '否'}
            </span>
          </Row>
          <Row k="在 bundles 中">
            <span className={`badge ${rec.inBundles ? 'badge--ok' : 'badge--muted'}`}>
              {rec.inBundles ? '是' : '否'}
            </span>
            {rec.bundleIndex !== null ? (
              <span className="detail__aside mono dim">下标 {rec.bundleIndex}</span>
            ) : null}
          </Row>
          <Row k="bundle 包">
            <span className="mono">{rec.isBundlePackage ? '是' : '否'}</span>
            <span className="detail__aside mono dim">
              client {rec.hasClient ? '✓' : '×'} · server {rec.hasServer ? '✓' : '×'}
            </span>
          </Row>
          {impactNotice ? <p className="detail__desc selectable">{impactNotice}</p> : null}
          {rec.disabledInPatch ? (
            <div className="banner banner--warn detail__note">
              <span aria-hidden="true">▲</span>
              <span>在 cordis.patch.yml 里被外部停用。要恢复得改那个文件，这里的「启用」按钮改不到它。</span>
            </div>
          ) : null}
        </details>
        <details className="detail__section" onToggle={(event) => {
          if (event.currentTarget.open) setGalleryVisited(true)
        }}>
          <summary><h3>图片</h3><ChevronDown size={15} /></summary>
          {galleryVisited ? <PluginGallery profile={rec.profile} name={rec.name} /> : null}
        </details>
      </div>

      {/*
        换版本面板贴着底部操作栏展开 —— 它的开合按钮就在那排按钮里，眼睛不用来回跳。
        它也是固定块：正文仍然只有一层滚动，选择器自己的版本列表在 version-picker.css
        里有 max-height，不会把面板顶爆。
      */}
      {pickOpen && canPickVersion ? (
        <div className="detail__picker">
          <VersionPicker
            profile={rec.profile}
            input={pickerInput}
            current={rec.version}
            compact
            onPick={(option: VersionOption) => {
              closeVersionPicker()
              void actions.installSpec(option.spec, rec.profile, {
                normalized: option.spec,
                name: rec.name,
                version: option.value,
                isDshPlugin: rec.isBundlePackage
              })
            }}
            onCancel={closeVersionPicker}
          />
        </div>
      ) : null}

      {/*
        操作栏从「标题下面那条」搬到面板底部当固定栏：正文滚到哪，更新 / 停用 / 卸载
        都还在视野里；它也就不再和正文抢同一段高度。分隔线跟着从上沿走（见 detail.css）。
      */}
      <div className="detail__actions">
        {updatable ? (
          <button
            type="button"
            className="btn btn--sm btn--primary detail__action--stack"
            onClick={() => void actions.updateOne(rec)}
            disabled={busy}
            title={describeUpdateKind(rec.updateKind)}
          >
            <ArrowDownToLine size={15} /> 更新到 {orDash(rec.latestVersion)}
          </button>
        ) : null}
        {rec.rollback ? (
          <button type="button" className="btn btn--sm detail__action--stack" disabled={busy}
            onClick={() => actions.rollbackOne(rec)}>
            <RotateCcw size={14} aria-hidden="true" /> 回退到 {rec.rollback.version}
          </button>
        ) : null}
        {!rec.installed ? (
          <button
            type="button"
            className="btn btn--sm btn--primary detail__action--stack"
            onClick={() => void actions.reinstall(rec)}
            disabled={busy || !rec.spec}
          >
            {rec.brokenLink ? '重新链接' : '重新安装'}
          </button>
        ) : rec.disabled && !updatable ? (
          <button
            type="button"
            className="btn btn--sm btn--primary detail__action--stack"
            onClick={() => void actions.toggleOne(rec)}
            disabled={busy}
          >
            启用
          </button>
        ) : null}
        {canHold ? (
          <button type="button" className="btn btn--sm btn--ghost" disabled={busy}
            title="只影响本工具的批量更新，仍可手动换版本"
            onClick={() => void actions.toggleUpdateHold(rec)}>
            <Lock size={13} aria-hidden="true" /> {rec.updateHeld ? '解除更新锁定' : '锁定批量更新'}
          </button>
        ) : null}
        {canPickVersion ? (
          <button
            ref={versionTrigger}
            type="button"
            className={`btn btn--sm ${rec.installed && !updatable && !rec.disabled ? 'detail__action--stack' : 'btn--ghost'}`}
            onClick={() => setPickOpen((v) => !v)}
            disabled={busy}
            aria-expanded={pickOpen}
            title="列出所有版本 / 标签 / 分支，换一个装（也可以降级）"
          >
            换版本
          </button>
        ) : null}
        {rec.installed && (!rec.disabled || updatable) ? (
          <button type="button" className="btn btn--sm btn--ghost" onClick={() => void actions.toggleOne(rec)} disabled={busy}>
            {rec.disabled ? '启用' : '停用'}
          </button>
        ) : null}
        <button
          type="button"
          className="icon-btn"
          onClick={() => void actions.revealPath(rec.path)}
          disabled={!rec.path}
          title="打开目录"
          aria-label="打开目录"
        >
          <FolderOpen size={16} />
        </button>
        <button
          type="button"
          className="icon-btn detail__remove"
          onClick={() => void actions.uninstall(rec)}
          disabled={busy || !rec.removable}
          title={rec.removable ? '卸载插件' : '官方内置插件'}
          aria-label="卸载"
        >
          <Trash2 size={16} />
        </button>
      </div>
    </aside>
  )
}
