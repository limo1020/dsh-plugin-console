import assert from 'node:assert/strict'
import test from 'node:test'
import { safeLogText } from '../src/main/log-redaction.ts'

test('activity redaction skips plain package and progress lines without changing text', () => {
  const normal = [
    '@deepseek-ai/plugin-console@1.2.3',
    'Progress: resolved 785, reused 714, downloaded 0, added 0',
    'https://registry.npmjs.org/catalog',
    'resolved=' + 'a'.repeat(64)
  ]
  assert.deepEqual(normal.map(safeLogText), normal)
})

test('activity redaction still hides URL credentials, sensitive queries, headers and known token formats', () => {
  const text = [
    'git+https://account:TEST@example.invalid/project?access_token=TEST&keyword=visible',
    'Authorization: Bearer TEST',
    'https://example.invalid?apiKey=TEST&plain=yes',
    'proxy-authorization: Basic TEST',
    'ghp_EXAMPLEFAKE123',
    'npm_' + 'A'.repeat(20)
  ].join('\n')
  assert.equal(safeLogText(text), [
    'git+https://[已隐藏]@example.invalid/project?access_token=[已隐藏]&keyword=visible',
    'Authorization: [已隐藏]',
    'https://example.invalid?apiKey=[已隐藏]&plain=yes',
    'proxy-authorization: [已隐藏]',
    '[已隐藏]',
    '[已隐藏]'
  ].join('\n'))
})
