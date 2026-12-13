import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTaskProgress } from '../src/renderer/src/lib/task-progress.ts'
import { frameSummary } from '../src/renderer/src/lib/frame-sample.ts'

test('progress coalesces bursts, rejects late packets and expires once', t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const job = createTaskProgress()
  const frames = []
  const off = job.subscribe(() => frames.push(job.getSnapshot()))
  job.startCheck('desktop', 1000, false)
  const tick = { profile:'desktop', done:1, total:1000, name:'dsh', result:'ok' }
  for (let done=1; done<=998; done++) job.check({...tick,done})
  for (const done of [4, -1, NaN, 1001]) job.check({...tick,done})
  job.check({...tick,profile:'web',done:999})
  assert.equal(frames.length,1)
  t.mock.timers.tick(64)
  assert.equal(frames.length,2)
  assert.equal(frames[1].done,998)
  job.check({...tick,done:1000})
  job.finish('check','success')
  assert.equal(job.getSnapshot().done,1000)
  job.check(tick)
  t.mock.timers.tick(1050)
  assert.equal(job.getSnapshot(),null)
  off()
  job.reset()
  assert.equal(frames.length,4)
})

test('fast automatic tasks stay silent and cannot replace a newer installation', t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const job = createTaskProgress()
  job.startCheck('desktop',10,true)
  job.finish('check','success')
  t.mock.timers.tick(700)
  assert.equal(job.getSnapshot(),null)
  job.startCheck('desktop',10,true)
  job.startOp('安装 dsh')
  job.finish('check','error')
  assert.equal(job.operation({opId:'one',phase:'preparing'}),true)
  assert.equal(job.operation({opId:'old',phase:'verifying'}),false)
  assert.equal(job.getSnapshot().step.phase,'preparing')
  job.operation({opId:'one',phase:'installing'})
  job.operation({opId:'one',phase:'installing',counts:{added:9}})
  job.finish('op','error')
  assert.equal(job.getSnapshot().step.counts.added,9)
  assert.equal(job.getSnapshot().outcome,'error')
  job.startOp('下一项')
  t.mock.timers.tick(2000)
  assert.equal(job.getSnapshot().label,'下一项')
  job.reset()
})

test('frame report includes slow frames and does not assume a 60 Hz screen', () => {
  assert.match(frameSummary([8,8,8]), /125.0 FPS/)
  assert.match(frameSummary([10,10,20,40]), /50.0 FPS.*40.0 ms/)
  assert.match(frameSummary([]),/没有采集/)
})
