import { describe, expect, it } from 'vitest'
import { aggregateProgression, type Trial } from '../scripts/balance/progression.js'

const observed = <T>(value: T) => ({ status: 'observed' as const, value })
const trial = (seed: number): Trial => ({
  seed, trialId: `trial-${seed}`, complete: true,
  goals: {
    'first-log': observed(600), 'wooden-pickaxe': observed(3000), 'stone-tools': observed(4800),
    'first-cooked-food': observed(8400), 'first-night': observed(9600), 'first-iron': observed(18000), bed: observed(15000),
  },
  nightEndTick: observed(15000), damageBeforeDusk: observed(0), shelterDeath: observed(false),
  exposedDeath: observed(seed % 5 < 2), operations: [], shelterOrigin: `origin-${seed}`, exposedOrigin: `origin-${seed}`,
})

describe('progression upper bounds', () => {
  const trials = Array.from({ length: 10_000 }, (_, seed) => trial(seed))
  const bots = trials.slice(0, 20).map((item) => ({ ...item, trialId: `bot-${item.seed}` }))
  const cases = [
    ['first-log', 30], ['wooden-pickaxe', 150], ['first-cooked-food', 420], ['first-iron', 900],
  ] as const
  it.each(cases)('%s passes at its limit and fails one second later', (goal, seconds) => {
    for (const [offset, verdict] of [[0, 'pass'], [1, 'fail']] as const) {
      const initial = trial(0)
      const first = { ...initial, goals: { ...initial.goals, [goal]: observed((seconds + offset) * 20) } }
      const shard = { start: 0, end: 10_000, complete: true, trials: [first, ...trials.slice(1)] }
      expect(aggregateProgression(0, 10_000, [shard], bots)[goal].verdict).toBe(verdict)
    }
  })
})
