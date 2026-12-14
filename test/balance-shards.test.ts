import { describe, expect, it } from 'vitest'
import { aggregatePolicyShards, type PolicyShard } from '../scripts/balance/shards.js'
import type { Trial } from '../scripts/balance/progression.js'

const observed = <T>(value: T) => ({ status: 'observed' as const, value })
const sample: Trial = {
  seed: 0, trialId: 'seed-0', complete: true,
  goals: { 'first-log': observed(1), 'wooden-pickaxe': observed(1), 'stone-tools': observed(1), 'first-cooked-food': observed(1), 'first-night': observed(10000), 'first-iron': observed(1), bed: observed(1) },
  nightEndTick: observed(20000), damageBeforeDusk: observed(0), shelterDeath: observed(false), exposedDeath: observed(false), shelterOrigin: 'initial', exposedOrigin: 'initial', operations: [],
}
const shard = (policy: PolicyShard['policy']): PolicyShard => ({
  schemaVersion: 1, policy, start: 0, end: 2, complete: true,
  trials: [0, 1].map((seed) => ({ seed, status: 'measured', observation: { ...sample, seed, trialId: `seed-${seed}` } })),
})

describe('policy shards', () => {
  it('accepts complete matching policy ranges', () => {
    expect(aggregatePolicyShards(0, 2, [shard('shelter'), shard('exposed')], []).ok).toBe(true)
  })
  it('never passes a missed threshold in either policy', () => {
    const many = (policy: PolicyShard['policy']): PolicyShard => ({ schemaVersion: 1, policy, start: 0, end: 10000, complete: true, trials: Array.from({ length: 10000 }, (_, seed) => ({ seed, status: 'measured' as const, observation: { ...sample, seed, trialId: `seed-${seed}`, goals: { ...sample.goals, 'first-log': observed(policy === 'exposed' && seed === 0 ? 601 : 600) } } })) })
    const bots = Array.from({ length: 20 }, (_, seed) => ({ ...sample, seed, trialId: `bot-${seed}` }))
    const result = aggregatePolicyShards(0, 10000, [many('shelter'), many('exposed')], bots)
    expect(result.ok && result.results['first-log'].verdict).toBe('fail')
    for (const goal of ['wooden-pickaxe', 'stone-tools', 'first-cooked-food', 'first-iron', 'bed'] as const) {
      expect(result.ok && result.results[goal].verdict).toBe('pass')
    }
  })
  it('judges an observed wooden pickaxe and retains missing resource reasons', () => {
    const missing = { status: 'unmeasurable' as const, reason: 'resource exploration unavailable' }
    const many = (policy: PolicyShard['policy']): PolicyShard => ({
      schemaVersion: 1, policy, start: 0, end: 10000, complete: true,
      trials: Array.from({ length: 10000 }, (_, seed) => ({ seed, status: 'measured' as const, observation: { ...sample, seed, trialId: `seed-${seed}`, goals: { ...sample.goals, 'wooden-pickaxe': observed(policy === 'exposed' && seed === 0 ? 3001 : 3000), 'stone-tools': missing, 'first-cooked-food': missing, 'first-iron': missing, bed: missing } } })),
    })
    const bots = Array.from({ length: 20 }, (_, seed) => ({ ...sample, seed, trialId: `bot-${seed}` }))
    const result = aggregatePolicyShards(0, 10000, [many('shelter'), many('exposed')], bots)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.results['wooden-pickaxe'].verdict).toBe('fail')
    for (const goal of ['stone-tools', 'first-cooked-food', 'first-iron', 'bed'] as const) expect(result.results[goal]).toEqual({ verdict: 'unmeasurable', reason: 'unmeasurable: resource exploration unavailable' })
  })
  it('rejects missing, duplicate, out-of-range, incomplete and wrong-version shards', () => {
    const shelter = shard('shelter')
    const exposed = shard('exposed')
    const invalid = [
      [shelter], [shelter, shelter, exposed],
      [shelter, { ...exposed, trials: exposed.trials.slice(1) }],
      [shelter, { ...exposed, complete: false }],
      [shelter, { ...exposed, schemaVersion: 2 }],
      [shelter, { ...exposed, trials: [exposed.trials[0]!, { ...exposed.trials[1]!, seed: 2 }] }],
    ]
    for (const shards of invalid) expect(aggregatePolicyShards(0, 2, shards, []).ok).toBe(false)
  })
})
