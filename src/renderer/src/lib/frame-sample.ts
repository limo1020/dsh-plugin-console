// A callback interval measures UI scheduling, not the display's physical refresh rate.
export function frameSummary(intervals: number[]) {
  if (!intervals.length) return '没有采集到画面'
  const ms = intervals.reduce((sum, t) => sum + t, 0)
  const fps = intervals.length * 1000 / ms
  const ordered = [...intervals].sort((a, b) => a - b)
  const p95 = ordered[Math.ceil(ordered.length * .95) - 1]
  return `平均 ${fps.toFixed(1)} FPS · 95% 帧间隔 ≤ ${p95.toFixed(1)} ms`
}

export function sampleFrames(duration = 10000): Promise<string> {
  return new Promise(resolve => {
    const intervals: number[] = []
    let request = 0
    let start: number | undefined
    let last: number | undefined
    function finish() {
      document.removeEventListener('visibilitychange', finish)
      cancelAnimationFrame(request)
      resolve(document.hidden ? '窗口进入后台，测量已停止' : frameSummary(intervals))
    }
    function frame(now: number) {
      start ??= now
      if (last !== undefined) intervals.push(now - last)
      last = now
      if (now - start >= duration) finish()
      else request = requestAnimationFrame(frame)
    }
    if (document.hidden) return finish()
    document.addEventListener('visibilitychange', finish)
    request = requestAnimationFrame(frame)
  })
}
