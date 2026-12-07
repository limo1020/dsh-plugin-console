import assert from 'node:assert/strict'
import test from 'node:test'
import { declaredDependencyNames, declaredDshCompatibility, indexBundlePositions } from '../src/main/engine/inventory-metadata.ts'
import { declaredDisableImpact, disableImpactNotice } from '../src/renderer/src/lib/disable-impact.ts'

test('bundle index preserves first occurrence and does not coalesce aliases with canonical package names', () => {
  const entries = ['alias', '@scope/pkg', 'another-alias', 'alias', 'constructor', '@scope/pkg']
  const index = indexBundlePositions(entries)
  assert.deepEqual([...index], [['alias', 0], ['@scope/pkg', 1], ['another-alias', 2], ['constructor', 4]])
  assert.equal(index.get('pkg'), undefined)
  assert.deepEqual([...indexBundlePositions([])], [])
})

test('dependency declarations include alias identities, but not optional or development-only dependencies', () => {
  assert.deepEqual(declaredDependencyNames({
    dependencies: { alias: 'npm:@scope/package@^1.0.0', ordinary: '^2.0.0', optional: '1', invalid: 1 },
    optionalDependencies: { optional: '1', otherOptional: '2' },
    peerDependencies: { ordinary: '2', requiredPeer: '3', optionalPeer: '4' },
    peerDependenciesMeta: { optionalPeer: { optional: true } },
    devDependencies: { dev: '5' }
  }), ['alias', '@scope/package', 'ordinary', 'requiredPeer'])
})

test('compatibility surfaces DSH declarations, never asserting compatibility from absence', () => {
  assert.deepEqual(declaredDshCompatibility({
    engines: { dsh: ' >=0.2.0 ', node: '20' },
    peerDependencies: { '@deepseek-ai/dsh': '0.2.x', '@deepseek-ai/dsh-agent': 'workspace:^', vue: '3', '@deepseek-ai/dshfoo': '1' }
  }), { engine: '>=0.2.0', peers: [
    { name: '@deepseek-ai/dsh', requirement: '0.2.x' },
    { name: '@deepseek-ai/dsh-agent', requirement: 'workspace:^' }
  ] })
  assert.equal(declaredDshCompatibility({ engines: { node: '20' }, peerDependencies: { './bogus': '..' } }), undefined)
  assert.equal(declaredDshCompatibility(null), undefined)
})

test('disable impact limits matches to still-loaded same-profile plugins and accounts for aliases', () => {
  const entry = (name, patch = {}) => ({
    name, profile: 'desktop', installed: true, inBundles: true,
    disabled: false, disabledInPatch: false, ...patch
  })
  const target = entry('alias', { installedPackageName: '@scope/original' })
  const both = entry('other-selected', { declaredDependencies: ['alias'] })
  const records = [
    target, both,
    entry('relying-on-key', { declaredDependencies: ['alias'] }),
    entry('relying-on-package', { declaredDependencies: ['@scope/original'] }),
    entry('external', { profile: 'web', declaredDependencies: ['alias'] }),
    entry('unloaded', { disabledInPatch: true, declaredDependencies: ['alias'] }),
    entry('no-dependency', { declaredDependencies: ['different'] })
  ]
  const impacted = declaredDisableImpact(records, [target, both])
  assert.deepEqual(impacted, ['relying-on-key', 'relying-on-package'])
  assert.match(disableImpactNotice(impacted), /不代表已验证实际的服务依赖/)
  assert.equal(disableImpactNotice([]), undefined)
  assert.deepEqual(declaredDisableImpact(records, [{ ...target, disabledInPatch: true }]), [])
})
