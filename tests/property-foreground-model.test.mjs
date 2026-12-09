import assert from 'node:assert/strict'
import test from 'node:test'
import { createForegroundRefresh } from '../src/renderer/src/lib/foreground-refresh.ts'

const events = ['away', 'focus', 'switch-profile', 'manual-read', 'mutation', 'resolve', 'reject', 'dispose']
const tick = () => Promise.resolve()

function* traces(prefix = [], depth = 4) {
  if (!depth) { yield prefix; return }
  for (const event of events) yield* traces([...prefix, event], depth - 1)
}

test('all 4096 bounded focus/read interleavings reject stale inventory and never run two scans', async () => {
  let staleCompletions = 0
  let validCompletions = 0
  for (const trace of traces()) {
    // Start from a launched read, where crossings against profile/mutation/visibility matter.
    let target = { profile: 'desktop', listEpoch: 0, mutationEpoch: 0 }
    let generation = 0
    let away = false
    let disposed = false
    let id = 0
    const inFlight = new Map()
    const tasks = new Map()
    const committed = []
    const refresh = createForegroundRefresh({
      scope: () => target,
      read: profile => {
        assert.equal(inFlight.size, 0, 'overlapping reads: ' + trace.join(' → '))
        assert.equal(profile, target.profile)
        const taskId = id++
        return new Promise((resolve, reject) => {
          const task = { taskId, generation, resolve, reject }
          tasks.set(taskId, task)
          inFlight.set(taskId, task)
        })
      },
      publish: (_scope, rows) => {
        const task = tasks.get(rows[0])
        assert.ok(task)
        assert.equal(task.generation, generation, 'stale publication: ' + trace.join(' → '))
        assert.equal(disposed, false)
        assert.equal(away, false)
        assert.ok(!committed.includes(task.taskId), 'double commit')
        committed.push(task.taskId)
      }
    })
    const launches = []
    const markAway = () => {
      if (!away) generation++
      away = true
      refresh.markAway()
    }
    const activate = () => {
      away = false
      launches.push(refresh.activate())
    }
    markAway()
    activate()
    const complete = async (reject = false) => {
      const next = inFlight.values().next().value
      if (!next) return
      const fresh = !reject && !disposed && !away && next.generation === generation
      inFlight.delete(next.taskId)
      if (reject) next.reject(new Error('fixture read failed'))
      else next.resolve([next.taskId])
      await tick()
      assert.equal(committed.includes(next.taskId), fresh, trace.join(' → '))
      if (fresh) validCompletions++
      else staleCompletions++
    }
    for (const event of trace) {
      switch (event) {
        case 'away': markAway(); break
        case 'focus': activate(); break
        case 'switch-profile': generation++; target = { ...target, profile: target.profile === 'web' ? 'desktop' : 'web', listEpoch: target.listEpoch + 1 }; break
        case 'manual-read': generation++; target = { ...target, listEpoch: target.listEpoch + 1 }; break
        case 'mutation': generation++; target = { ...target, mutationEpoch: target.mutationEpoch + 1 }; break
        case 'resolve': await complete(); break
        case 'reject': await complete(true); break
        case 'dispose': disposed = true; refresh.dispose(); break
      }
      await tick()
    }
    while (inFlight.size) await complete()
    await Promise.all(launches)
  }
  assert.ok(staleCompletions > 1_000 && validCompletions > 100, 'exhaustion must cover both branches')
})
