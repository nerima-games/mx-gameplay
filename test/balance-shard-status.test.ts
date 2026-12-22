import { expect, it } from 'vitest'
import { aggregatePolicyShards, type PolicyShard } from '../scripts/balance/shards.js'
import type { Trial } from '../scripts/balance/progression.js'

const observed = <T>(value: T) => ({ status: 'observed' as const, value })
const trial = (seed: number): Trial => ({
  seed, trialId: `seed-${seed}`, complete: true,
  goals: { 'first-log': observed(600), 'wooden-pickaxe': observed(3000), 'stone-tools': observed(4800), 'first-cooked-food': observed(8400), 'first-night': observed(9600), 'first-iron': observed(18000), bed: observed(15000) },
  nightEndTick: observed(15000), damageBeforeDusk: observed(0), shelterDeath: observed(false), exposedDeath: observed(seed % 5 < 2), shelterOrigin: 'initial', exposedOrigin: 'initial', operations: [],
})
const bots = Array.from({ length: 20 }, (_, seed) => ({ ...trial(seed), trialId: `bot-${seed}` }))
const shard = (policy: PolicyShard['policy'], status: PolicyShard['trials'][number]['status'], unknown: boolean): PolicyShard => ({
  schemaVersion: 1, policy, start: 0, end: 10000, complete: true,
  trials: Array.from({ length: 10000 }, (_, seed) => ({ seed, status: seed === 0 ? status : 'measured', observation: { ...trial(seed), goals: { ...trial(seed).goals, 'first-log': seed === 0 && unknown ? { status: 'unobserved', reason: 'missing observation' } : observed(600) } } })),
})
for (const status of ['failed', 'timeout', 'partial'] as const) {
  it(`does not pass ${status}`, () => {
    const result = aggregatePolicyShards(0, 10000, [shard('shelter', status, false), shard('exposed', 'measured', false)], bots)
    expect(result.ok && result.results['first-log'].verdict).not.toBe('pass')
  })
}
it('does not pass a falsely negative night observation when the player died', () => {
  const result = aggregatePolicyShards(0, 10000, [shard('shelter', 'dead', false), shard('exposed', 'measured', false)], bots)
  expect(result.ok && result.results['death-risk-shelter'].verdict).toBe('unmeasurable')
})
const exposedNightDeaths = (): PolicyShard => {
  const input = shard('exposed', 'measured', false)
  return { ...input, trials: input.trials.map((entry) => entry.observation.exposedDeath.status === 'observed' && entry.observation.exposedDeath.value ? { ...entry, status: 'dead' } : entry) }
}
it('keeps goals observed before a death measurable', () => {
  const result = aggregatePolicyShards(0, 10000, [shard('shelter', 'measured', false), exposedNightDeaths()], bots)
  if (!result.ok) throw new Error(result.error)
  for (const goal of ['first-log', 'wooden-pickaxe', 'first-night', 'death-risk-no-shelter'] as const) {
    expect(result.results[goal].verdict).toBe('pass')
  }
})
it('reports a goal the player died before reaching as a death', () => {
  const result = aggregatePolicyShards(0, 10000, [shard('shelter', 'measured', false), shard('exposed', 'dead', true)], bots)
  expect(result.ok && result.results['first-log']).toEqual({ verdict: 'unmeasurable', reason: 'death: player died during trial' })
})

it('does not pass an unknown observation', () => {
  const result = aggregatePolicyShards(0, 10000, [shard('shelter', 'measured', true), shard('exposed', 'measured', false)], bots)
  expect(result.ok && result.results['first-log'].verdict).toBe('unmeasurable')
})

it('keeps known hostile damage as a failure when a seed times out', () => {
  const input = shard('shelter', 'timeout', false)
  const first = input.trials[0]!
  const damaged: PolicyShard = { ...input, trials: [{ ...first, observation: { ...first.observation, damageBeforeDusk: { status: 'partial', value: 1, reason: 'timeout' } } }, ...input.trials.slice(1)] }
  const result = aggregatePolicyShards(0, 10000, [damaged, shard('exposed', 'measured', false)], bots)
  expect(result.ok && result.results['hostile-damage-before-dusk'].verdict).toBe('fail')
})
