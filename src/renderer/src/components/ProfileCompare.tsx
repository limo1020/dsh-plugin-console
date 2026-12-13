import { transitionView } from '../lib/motion'
import { useEffect, useMemo, useState } from 'react'
import { ArrowLeftRight, RefreshCw } from 'lucide-react'
import type { PluginRecord } from '../../../shared/types'
import { api, toMessage } from '../api'
import { compareProfiles, comparisonLoadStatus } from '../lib/profile-compare'
import { useConsole } from '../lib/store'
import { IconPlaceholder } from './PluginIcon'
import '../styles/profile-compare.css'

type Snapshot =
  | { key: string; left: PluginRecord[]; right: PluginRecord[] }
  | { key: string; error: string }

function ProfileCell({ plugin }: { plugin: ReturnType<typeof compareProfiles>[number]['first'] }) {
  if (!plugin) return <span className="muted">配置中没有此插件</span>
  return (
    <div className="profile-compare__value">
      <span className="mono">{plugin.installed ? plugin.version ?? '版本未知' : '—'}</span>
      <span className="muted">{comparisonLoadStatus(plugin)}</span>
    </div>
  )
}

export default function ProfileCompare() {
  const { state } = useConsole()
  const { activeProfile, profiles, op, lastResult } = state
  const [selection, setSelection] = useState<{ left?: string; right?: string }>({})
  const [refreshIndex, setRefreshIndex] = useState(0)
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const left = profiles.find(({ name }) => name === selection.left)?.name ??
    profiles.find(({ name }) => name === activeProfile)?.name ?? profiles[0]?.name ?? ''
  const right = profiles.find(({ name }) => name === selection.right && name !== left)?.name ??
    profiles.find(({ name }) => name !== left)?.name ?? ''
  const writableOperation = Boolean(op)
  const requestKey = JSON.stringify([left, right, refreshIndex, writableOperation, lastResult?.opId])
  const selectedSnapshot = snapshot?.key === requestKey ? snapshot : undefined
  const loading = Boolean(left && right && !writableOperation && !selectedSnapshot)

  useEffect(() => {
    if (!left || !right || writableOperation) {
      setSnapshot(undefined)
      return
    }
    let active = true
    void (async () => {
      try {
        const [first, second] = await Promise.all([api().plugins(left, { strict: true }), api().plugins(right, { strict: true })])
        if (active) setSnapshot({ key: requestKey, left: first, right: second })
      } catch (error) {
        if (active) setSnapshot({ key: requestKey, error: toMessage(error) })
      }
    })()
    return () => { active = false }
  }, [left, right, requestKey, writableOperation])

  const differences = useMemo(() => selectedSnapshot && 'left' in selectedSnapshot
    ? compareProfiles(selectedSnapshot.left, selectedSnapshot.right)
    : null, [selectedSnapshot])
  const error = selectedSnapshot && 'error' in selectedSnapshot ? selectedSnapshot.error : null

  return (
    <section className="profile-compare" aria-labelledby="profile-compare-title">
      <header className="page-heading">
        <div>
          <h1 id="profile-compare-title">配置对比</h1>
          <p>只读比较，不会修改或切换当前配置。</p>
        </div>
        <button className="btn btn--sm" type="button" onClick={() => setRefreshIndex(i => i + 1)}
          disabled={!left || !right || writableOperation || loading}>
          <RefreshCw size={14} aria-hidden="true" /> 刷新对比
        </button>
      </header>
      <div className="profile-compare__toolbar">
        <label>
          <span>左侧配置</span>
          <select className="select" value={left} disabled={!left} onChange={e => {
            const name = e.target.value
            setSelection({ left: name, right: name === right ? left : right })
            setRefreshIndex(i => i + 1)
          }}>
            {!left ? <option value="">无可用配置</option> : null}
            {profiles.map(({ name }) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <button className="icon-btn profile-compare__swap" type="button" title="交换左右配置" aria-label="交换左右配置"
          disabled={!left || !right || writableOperation}
          onClick={() => transitionView('swap', () => setSelection({ left: right, right: left }))}>
          <ArrowLeftRight size={18} aria-hidden="true" />
        </button>
        <label>
          <span>右侧配置</span>
          <select className="select" value={right} disabled={!right} onChange={e => {
            setSelection({ left, right: e.target.value })
            setRefreshIndex(i => i + 1)
          }}>
            {!right ? <option value="">无可用配置</option> : null}
            {profiles.filter(({ name }) => name !== left).map(({ name }) =>
              <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
      </div>
      {!right ? <p className="profile-compare__notice" role="status">至少需要两个可用配置才能对比。</p>
        : writableOperation ? <p className="profile-compare__notice" role="status">插件操作结束后将重新读取配置。</p>
        : loading ? <p className="profile-compare__notice" role="status">正在读取两侧配置…</p>
        : error !== null ? <p className="profile-compare__notice" role="alert">读取配置失败：{error}</p>
        : differences?.length === 0 ? <p className="profile-compare__notice" role="status">未发现插件、已装版本或加载状态差异。</p>
        : differences ? (
          <>
            <p className="profile-compare__count muted" role="status">{differences.length} 个插件有差异</p>
            <div className="profile-compare__scroll" role="region" aria-label="可滚动的配置差异" tabIndex={0}>
              <table className="profile-compare__table">
                <thead><tr>
                  <th scope="col">插件</th>
                  <th scope="col">{left}</th>
                  <th scope="col">{right}</th>
                </tr></thead>
                <tbody>
                  {differences.map(({ name, first, second, labels }) => (
                    <tr key={name}>
                      <th scope="row">
                        <div className="profile-compare__plugin">
                          <IconPlaceholder name={name} size={34} />
                          <div><span>{name}</span><span className="profile-compare__tag">{labels.join(' · ')}</span></div>
                        </div>
                      </th>
                      <td><ProfileCell plugin={first} /></td>
                      <td><ProfileCell plugin={second} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
    </section>
  )
}
