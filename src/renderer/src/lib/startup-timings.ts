const marks = Object.freeze({
  shell: 'dsh:shell-committed',
  plugins: 'dsh:plugins-interactive',
  remoteStart: 'dsh:remote-check-started',
  remoteDone: 'dsh:remote-check-settled'
})

type Milestone = keyof typeof marks

export function markStartup(point: Milestone): void {
  const name = marks[point]
  if (performance.getEntriesByName(name, 'mark').length === 0) performance.mark(name)
}

export function getStartupTimings() {
  const read = (point: Milestone) => {
    const timestamp = performance.getEntriesByName(marks[point], 'mark')[0]?.startTime
    return timestamp === undefined ? null : Math.round(timestamp)
  }
  const remoteStart = read('remoteStart')
  const remoteDone = read('remoteDone')
  return {
    shell: read('shell'),
    plugins: read('plugins'),
    remote: remoteStart !== null && remoteDone !== null ? Math.max(0, remoteDone - remoteStart) : null
  }
}
