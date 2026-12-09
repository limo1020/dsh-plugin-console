import { useEffect, useMemo, useState } from 'react'
import type { ReleaseNoteResult } from '../../../shared/types'
import { api } from '../api'
import type { ConfirmRequest } from '../lib/store'
import '../styles/update-release-notes.css'

const MAX_LOOKUPS = 8

export function useUpdateReleaseNotes(rows: ConfirmRequest['updateRows']) {
  const plan = useMemo(() => {
    const eligible = rows?.flatMap((row) => (
      'releaseProfile' in row && row.releaseProfile && row.before && row.target
        ? [{ name: row.name, before: row.before, target: row.target, profile: row.releaseProfile }]
        : []
    )) ?? []
    if (!eligible.length) return null
    const { profile } = eligible[0]!
    return { profile, items: eligible.filter((item) => item.profile === profile).slice(0, MAX_LOOKUPS)
      .map(({ name, before, target }) => ({ name, before, target })) }
  }, [rows])
  const [reply, setReply] = useState<{ plan: typeof plan; results: ReadonlyMap<string, ReleaseNoteResult> } | null>(null)
  useEffect(() => {
    if (!plan) return
    let live = true
    const receive = (rows: ReleaseNoteResult[]) => {
      if (live) setReply({ plan, results: new Map((Array.isArray(rows) ? rows : []).map((row) => [row.name, row])) })
    }
    void Promise.resolve().then(() => live ? api().releaseNotes(plan.profile, plan.items) : [])
      .then(receive, () => receive([]))
    return () => { live = false }
  }, [plan])
  return (name: string) => {
    const requested = Boolean(plan?.items.some((item) => item.name === name))
    return {
      loading: requested && reply?.plan !== plan,
      result: requested && reply?.plan === plan ? reply.results.get(name) : undefined
    }
  }
}

export function UpdateReleaseNotes({ loading, result }: {
  loading: boolean
  result?: ReleaseNoteResult
}) {
  if (loading) return <p className="update-release-notes__fallback" role="status">正在读取上游更新说明…</p>
  if (!result?.releases.length) return <p className="update-release-notes__fallback">上游更新说明：此版本范围暂无可核对的说明。</p>
  return (
    <details className="update-release-notes">
      <summary>上游更新说明 · {result.releases.length} 条</summary>
      <p className="update-release-notes__source">GitHub Releases：{result.repository}（近期发布记录中的说明）</p>
      {result.releases.map((release) => (
        <div className="update-release-notes__entry" key={release.tag}>
          <strong><code>{release.tag}</code>{release.title ? ` · ${release.title}` : ''}</strong>
          <p className="selectable">{release.text}</p>
        </div>
      ))}
    </details>
  )
}
