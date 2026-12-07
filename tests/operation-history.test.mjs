import { registerHooks } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { diagnoseFailure, formatDiagnosticCopy } from '../src/renderer/src/lib/failure-diagnosis.ts'

const historyUrl = new URL('../src/renderer/src/lib/operation-history.ts', import.meta.url)
const hook = registerHooks({
  resolve(specifier, context, next) {
    return next(context.parentURL === historyUrl.href && specifier === './failure-diagnosis' ? specifier + '.ts' : specifier, context)
  }
})
const { readOperationHistory, operationHistoryMatches, operationHistoryEvidence } = await import(historyUrl.href)
hook.deregister()

let seq = 0
const row = (at, message, detail, options = {}) => ({
  id: String(++seq), at, message, detail, source: 'operations', level: 'info', runId: 'op-one', ...options
})

test('operation history groups persisted rows by run, not chronological adjacency', () => {
  const history = readOperationHistory([
    row(5, '卸载插件完成 · 已移除包', '耗时 12 ms · 退出码 0', { runId: 'op-two' }),
    row(1, '安装插件 · desktop', '@private/demo'),
    row(4, '安装插件失败 · 无法安装', '耗时 13 ms · 退出码 1', { level: 'error' }),
    row(2, '卸载插件 · office', 'other-plugin', { runId: 'op-two' }),
    row(3, 'EACCES: Error opening package file'),
    row(6, '更新检查完成 · desktop', '可更新 5 · 失败 0', { source: 'updates', runId: 'check-one' })
  ])
  assert.deepEqual(history.map(({ id, kind, profile, status, exitCode }) => [id, kind, profile, status, exitCode]), [
    ['op-two', 'uninstall', 'office', 'success', 0],
    ['op-one', 'install', 'desktop', 'failed', 1]
  ])
  assert.ok(operationHistoryMatches(history[1], 'desktop @private EACCES'))
  assert.equal(operationHistoryMatches(history[1], 'desktop wrong-plugin'), false)
  assert.match(operationHistoryEvidence(history[1]).join('\n'), /EACCES/)
})

test('incomplete historical runs are not shown as ongoing or falsely complete', () => {
  const items = readOperationHistory([
    row(1, '安装插件 · desktop'),
    row(2, '安装插件完成 · looks successful'),
    row(3, '更新插件 · alternate', undefined, { runId: 'active-run' })
  ], 'active-run')
  assert.deepEqual(items.map(({ status }) => status), ['running', 'unrecorded'])
})

test('history distinguishes partial completion, warning, cancellation and missing exit code', () => {
  const items = readOperationHistory([
    row(1, '更新插件完成 · 安装命令有警告，见运行日志', '耗时 9 ms · 退出码 0'),
    row(2, '批量更新部分完成 · 已更新 1 个包', '耗时 13 ms · 退出码 1', { runId: 'op-partial' }),
    row(3, '安装插件失败 · 操作已取消', '耗时 1 ms · 退出码 —', { runId: 'op-cancel' })
  ])
  assert.deepEqual(items.map(({ status, exitCode }) => [status, exitCode]), [['cancelled', null], ['partial', 1], ['warning', 0]])
})

test('diagnosis does not infer security software from EACCES or unqualified errors', () => {
  const denied = diagnoseFailure(['EACCES C:\\Users\\栗末\\file']);
  assert.equal(denied.title, '本地文件访问失败')
  assert.match(denied.suggestion, /不能确认是安全软件/)
  assert.deepEqual(denied.codes, ['EACCES'])
  assert.equal(diagnoseFailure(['unknown error about EACCES_backup']).title, '还不能确定失败原因')
  const blocked = diagnoseFailure(['0x800700E1'])
  assert.deepEqual(blocked.codes, ['0x800700E1'])
  assert.match(blocked.suggestion, /不要关闭防护/)
})

test('diagnostic export originates from allowlisted fields, never raw trace data', () => {
  const text = formatDiagnosticCopy({ kind: 'update-all', at: 1000, exitCode: 1, partial: true }, [
    'ETIMEDOUT private-registry.example',
    'authorization=Bearer tok_123 private email dev@example.com',
    'file:///C:/Users/Private%20User/Documents/plugin.zip',
    'git+https://user:secret@private-registry.example/package.git?key=SecretKey',
    '@internal/private-plugin'
  ])
  assert.match(text, /结果：部分完成/)
  assert.match(text, /错误码：ETIMEDOUT/)
  assert.doesNotMatch(text, /private-registry|authorization|tok_123|dev@example|plugin.zip|Private%20User|SecretKey|internal/)
})
