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
const shard = (policy: PolicyShard['policy'], status: PolicyShard['trials'][number]['status']): PolicyShard => ({
  schemaVersion: 1, policy, start: 0, end: 10000, complete: true,
  trials: Array.from({ length: 10000 }, (_, seed) => ({ seed, status: seed === 0 ? status : 'measured', observation: trial(seed) })),
})
for (const status of ['failed', 'timeout', 'partial'] as const) {
  it(`preserves ${status} as the reason for an incomplete trial`, () => {
    const result = aggregatePolicyShards(0, 10000, [shard('shelter', status), shard('exposed', 'measured')], bots)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.results['first-log'].verdict).toBe('unmeasurable')
    expect(result.results['first-log'].reason).toContain(status)
  })
}
it('preserves the unavailable crafting port reason when a trial is incomplete', () => {
  const result = aggregatePolicyShards(0, 10000, [shard('shelter', 'partial'), shard('exposed', 'measured')], bots)
  expect(result.ok).toBe(true)
  if (!result.ok) return
  for (const goal of ['wooden-pickaxe', 'stone-tools', 'first-cooked-food', 'first-iron', 'bed'] as const) {
    expect(result.results[goal]).toEqual({ verdict: 'unmeasurable', reason: 'unmeasurable: 製作の操作口が未着地' })
  }
})
