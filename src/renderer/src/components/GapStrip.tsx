import { Fragment, memo, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent } from 'react'
import type { PluginRecord } from '../../../shared/types'
import '../styles/load-ruler.css'

export function loadsAfterRestart(plugin: PluginRecord): boolean {
  return plugin.inBundles && !plugin.disabled && !plugin.disabledInPatch
}

function slotOf(plugin: PluginRecord): number | null {
  const { bundleIndex } = plugin
  return bundleIndex !== null && Number.isSafeInteger(bundleIndex) && bundleIndex >= 0 ? bundleIndex + 1 : null
}

function statusOf(plugin: PluginRecord): string {
  return loadsAfterRestart(plugin) ? '重启后加载'
    : plugin.disabledInPatch ? '补丁已停用'
    : plugin.disabled ? '已停用'
    : '未加入加载配置'
}

function positionOf(plugin: PluginRecord): string {
  const slot = slotOf(plugin)
  return slot === null ? '无加载序号' : `加载顺序 ${slot}`
}

function targetId(target: EventTarget | null): string | null {
  return target instanceof Element ? target.closest<HTMLElement>('[data-ruler-id]')?.dataset.rulerId ?? null : null
}

const RulerTicks = memo(function RulerTicks({ ordered, onPick, ticks }: {
  ordered: readonly PluginRecord[]
  onPick: (plugin: PluginRecord) => void
  ticks: { current: Array<HTMLButtonElement | null> }
}) {
  let previousSlot = 0
  return ordered.map((plugin, i) => {
    const loads = loadsAfterRestart(plugin)
    const slot = slotOf(plugin)
    const missing = slot === null ? 0 : slot - previousSlot - 1
    const gapLabel = missing === 1 ? `加载顺序 ${previousSlot + 1} 未在此图中显示`
      : `加载顺序 ${previousSlot + 1} 到 ${(slot ?? 1) - 1} 未在此图中显示`
    const startsUnordered = slot === null && i > 0 && slotOf(ordered[i - 1]!) !== null
    if (slot !== null) previousSlot = slot

    return (
      <Fragment key={plugin.id}>
        {missing > 0 ? <span className="load-ruler__break" role="img" aria-label={gapLabel} title={gapLabel}>…</span> : null}
        {startsUnordered ? <span className="load-ruler__divider" aria-hidden="true" /> : null}
        <button
          ref={(node) => { ticks.current[i] = node }}
          type="button"
          className="load-ruler__tick"
          data-ruler-id={plugin.id}
          data-ruler-index={i}
          data-loads={loads}
          title={`${plugin.name} · ${positionOf(plugin)} · ${statusOf(plugin)}`}
          aria-label={`${plugin.name}，${positionOf(plugin)}，${statusOf(plugin)}`}
          onClick={() => onPick(plugin)}
        >
          <span className="load-ruler__mark" aria-hidden="true" />
          <span className="load-ruler__number" aria-hidden="true">{slot ?? '—'}</span>
        </button>
      </Fragment>
    )
  })
})

export function GapStrip({ plugins, onPick }: {
  plugins: PluginRecord[]
  onPick: (plugin: PluginRecord) => void
}) {
  const { ordered, byId, loaded } = useMemo(() => {
    const ordered = plugins.toSorted((a, b) =>
      (slotOf(a) ?? Infinity) - (slotOf(b) ?? Infinity) || a.name.localeCompare(b.name))
    return { ordered, loaded: ordered.filter(loadsAfterRestart).length, byId: new Map(ordered.map((plugin) => [plugin.id, plugin])) }
  }, [plugins])
  const ticks = useRef<Array<HTMLButtonElement | null>>([])
  const [hovered, setHovered] = useState<string | null>(null)
  const [focused, setFocused] = useState<string | null>(null)
  const shown = byId.get(hovered ?? focused ?? '') ?? ordered[0]

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !(event.target instanceof HTMLButtonElement)) return
    const index = Number(event.target.dataset.rulerIndex)
    if (!Number.isInteger(index)) return
    const next = event.key === 'ArrowRight' ? Math.min(ordered.length - 1, index + 1)
      : event.key === 'ArrowLeft' ? Math.max(0, index - 1)
      : event.key === 'Home' ? 0
      : event.key === 'End' ? ordered.length - 1 : null
    if (next === null) return
    event.preventDefault()
    ticks.current[next]?.focus()
  }

  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    setHovered(null)
    setFocused(targetId(event.target))
  }
  const onPointerOver = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'touch') setHovered(targetId(event.target))
  }

  return (
    <div className="load-ruler">
      <p>{ordered.length} 个已安装 · {loaded} 个将在重启后加载</p>
      <div
        className="load-ruler__track"
        role="group"
        aria-label="重启后各插件的加载状态，可用左右方向键切换"
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        onBlur={() => setFocused(null)}
        onPointerOver={onPointerOver}
        onPointerLeave={() => setHovered(null)}
      >
        <RulerTicks ordered={ordered} onPick={onPick} ticks={ticks} />
      </div>
      {shown ? (
        <div className="load-ruler__readout" aria-hidden="true">
          <span className="load-ruler__meta">{positionOf(shown)} · {statusOf(shown)}</span>
          <span className="load-ruler__name">{shown.name}</span>
        </div>
      ) : null}
    </div>
  )
}
