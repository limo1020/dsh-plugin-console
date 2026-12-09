import assert from 'node:assert/strict'
import test from 'node:test'
import { MAX_STARTUP_ISOLATION_OBSERVATIONS, planStartupIsolation } from '../src/shared/startup-isolation.ts'

const entry = (name, bundleIndex, more = {}) => ({
  name, bundleIndex, installed: true, inBundles: true,
  disabled: false, disabledInPatch: false, builtin: false, removable: true, ...more
})

function follow(records, answer) {
  const reports = []
  const plans = []
  for (;;) {
    const plan = planStartupIsolation(records, reports)
    if (plan.status !== 'probe') return { plan, reports, plans }
    assert.ok(plans.length < MAX_STARTUP_ISOLATION_OBSERVATIONS)
    plans.push(plan)
    reports.push(answer(plan))
  }
}

test('preserves real loading order and excludes disabled packages from every trial', () => {
  const records = [
    entry('dsh-four', 5), entry('dsh-a', 0),
    entry('@deepseek-ai/host', 2, { builtin: true }),
    entry('locked', 4, { removable: false }),
    entry('no-load', 1, { disabled: true }), entry('patched', 3, { disabledInPatch: true }),
    entry('not-configured', null, { inBundles: false })
  ]
  const initial = planStartupIsolation(records)
  assert.equal(initial.phase, 'baseline')
  assert.deepEqual(initial.activeNames, ['dsh-a','@deepseek-ai/host','locked','dsh-four'])
  assert.deepEqual(initial.protectedNames, ['@deepseek-ai/host','locked'])
  assert.deepEqual(initial.excludedNames, [])
  const control = planStartupIsolation(records, ['reproduced'])
  assert.deepEqual(control.activeNames, initial.protectedNames)
  assert.deepEqual(control.excludedNames, ['dsh-a','dsh-four'])
  const plan = follow(records, (trial) => trial.activeNames.includes('dsh-four') ? 'reproduced' : 'not-reproduced').plan
  assert.equal(plan.evidence, 'single')
  assert.deepEqual(plan.activeNames, ['@deepseek-ai/host','locked','dsh-four'])
  assert.deepEqual(plan.excludedNames, ['dsh-a'])
  assert.match(plan.message, /不是已确认的根因/)
})

test('two simultaneous plugins produce an interaction candidate group, not a false singleton', () => {
  const openingNames = ['a','b','c','d','e','f']
  const result = follow(openingNames.map((name, i) => entry(name, i)), (trial) =>
    trial.activeNames.includes('b') && trial.activeNames.includes('e') ? 'reproduced' : 'not-reproduced')
  assert.equal(result.plan.status, 'complete')
  assert.equal(result.plan.evidence, 'group')
  assert.deepEqual(result.plan.candidateNames, ['b','e'])
  assert.match(result.plan.message, /可能涉及插件交互/)
  const isolation = result.plans.filter((item) => item.phase === 'isolate')
  assert.equal(new Set(isolation.map((item) => item.activeNames.join(','))).size, isolation.length)
})

test('unclear outcome does not remove a candidate, and a reproducing control cannot implicate third parties', () => {
  const records = [entry('alpha', 0), entry('gamma', 6)]
  const unknown = planStartupIsolation(records, ['unclear'])
  assert.equal(unknown.phase, 'baseline')
  assert.equal(unknown.status, 'probe')
  assert.equal(unknown.unclearTrialCount, 1)
  assert.match(unknown.message, /再试一次/)
  assert.equal(planStartupIsolation(records, ['unclear','unclear']).evidence, 'inconclusive')
  assert.equal(planStartupIsolation(records, ['reproduced', 'reproduced']).evidence, 'inconclusive')
  assert.equal(planStartupIsolation(records, ['reproduced', 'not-reproduced', 'unclear', 'not-reproduced']).evidence, 'group')
  assert.deepEqual(planStartupIsolation(records, ['reproduced', 'not-reproduced', 'unclear', 'not-reproduced']).candidateNames, ['alpha','gamma'])
})

test('configured missing plugins, inconsistent load slots and stale outcomes are not silently treated as evidence', () => {
  const records = [entry('present', 0), entry('missing', 1, { installed: false })]
  assert.equal(planStartupIsolation(records).status, 'unavailable')
  assert.match(planStartupIsolation(records).message, /missing/)
  assert.equal(planStartupIsolation([entry('duplicate', 0), entry('other', 0)]).status, 'unavailable')
  assert.equal(planStartupIsolation([entry('protected', 0, { builtin: true })]).status, 'unavailable')
  assert.equal(planStartupIsolation(records, ['anything']).status, 'invalid')
  assert.equal(planStartupIsolation([entry('present', 0)], ['not-reproduced','reproduced']).status, 'invalid')
})

test('stays bounded at 48 observed trials for a large ambiguous snapshot', () => {
  const records = Array.from({ length: 1000 }, (_, i) => entry('plugin-' + i, i))
  const { plan, reports } = follow(records, (trial) => trial.phase === 'baseline' ? 'reproduced'
    : trial.phase === 'protected-only' ? 'not-reproduced' : 'unclear')
  assert.equal(reports.length, MAX_STARTUP_ISOLATION_OBSERVATIONS)
  assert.equal(plan.evidence, 'inconclusive')
  assert.equal(plan.candidateNames.length, records.length)
  assert.equal(plan.unclearTrialCount, MAX_STARTUP_ISOLATION_OBSERVATIONS - 2)
})
