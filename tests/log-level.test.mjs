import { test } from 'node:test'
import assert from 'node:assert/strict'
import { displayLogLevel } from '../src/renderer/src/lib/log-level.ts'

const operation = {
  id: 'log-1',
  at: 123,
  level: 'info',
  source: 'operations',
  message: '更新插件完成 · 已更新 1 个包',
  detail: '耗时 1200 ms · 退出码 0\n需要重启 DSH',
  runId: 'op-1'
}

test('clean app operation summaries are presented as successes', () => {
  assert.equal(displayLogLevel(operation), 'success')
  assert.equal(displayLogLevel({ ...operation, message: '回退插件完成 · 已恢复旧版' }), 'success')
  assert.equal(displayLogLevel({ ...operation, detail: '耗时 1200 ms · 退出码 0\r\n需要重启 DSH' }), 'success')
})

test('process output and absent, nonzero, or unknown command exit codes stay informational', () => {
  assert.equal(displayLogLevel({ ...operation, detail: undefined }), 'info')
  assert.equal(displayLogLevel({ ...operation, detail: '耗时 1200 ms · 退出码 1' }), 'info')
  assert.equal(displayLogLevel({ ...operation, detail: '耗时 1200 ms · 退出码 —' }), 'info')
  assert.equal(displayLogLevel({ ...operation, runId: undefined }), 'info')
  assert.equal(displayLogLevel({ ...operation, message: '脚本完成 · build ok' }), 'info')
  assert.equal(displayLogLevel({ ...operation, message: '更新插件完成 · 已更新 1 个包；安装命令有警告，见运行日志' }), 'info')
})

test('warning and error outrank success-looking text', () => {
  assert.equal(displayLogLevel({ ...operation, level: 'warn' }), 'warn')
  assert.equal(displayLogLevel({ ...operation, level: 'error' }), 'error')
  assert.equal(displayLogLevel({ ...operation, level: 'warn', message: '批量更新部分完成 · 有 1 个失败' }), 'warn')
})

test('only the clean end-of-check summary gets a success badge', () => {
  const check = { ...operation, source: 'updates', message: '更新检查完成 · desktop' }
  assert.equal(displayLogLevel({ ...check, detail: '可更新 3 · 失败 0 · 跳过 1 · 共 5 个 · 130 ms' }), 'success')
  assert.equal(displayLogLevel({ ...check, detail: '可更新 3 · 失败 1 · 跳过 1 · 共 5 个 · 130 ms' }), 'info')
  assert.equal(displayLogLevel({ ...check, message: '检查更新 · desktop · 5 个插件' }), 'info')
})
