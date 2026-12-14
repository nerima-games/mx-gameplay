import { describe, expect, it } from 'vitest'
import { aggregateProgression, PROGRESSION_GOALS, type Trial, type Shard } from '../scripts/balance/progression.js'

const observed = <T>(value: T) => ({ status: 'observed' as const, value })
const trial = (seed: number): Trial => ({
  seed, trialId: `trial-${seed}`, complete: true,
  goals: {
    'first-log': observed(600), 'wooden-pickaxe': observed(3000), 'stone-tools': observed(4800),
    'first-cooked-food': observed(8400), 'first-night': observed(9600), 'first-iron': observed(18000), 'bed': observed(15000),
  },
  nightEndTick: observed(15000), damageBeforeDusk: observed(0), shelterDeath: observed(false), exposedDeath: observed(seed % 5 < 2), operations: [],
  shelterOrigin: `origin-${seed}`, exposedOrigin: `origin-${seed}`,
})
const trials = Array.from({ length: 10_000 }, (_, seed) => trial(seed))
const bots = trials.slice(0, 20).map((item) => ({ ...item, trialId: `bot-${item.seed}` }))
const shard = (items: ReadonlyArray<Trial> = trials): Shard => ({ start: 0, end: 10_000, complete: true, trials: items })

describe('progression aggregation', () => {
  it('passes only complete coverage at inclusive thresholds', () => {
    const result = aggregateProgression(0, 10_000, [shard()], bots)
    expect(PROGRESSION_GOALS).toHaveLength(10)
    for (const goal of PROGRESSION_GOALS) expect(result[goal].verdict, goal).toBe('pass')
  })
  it('judges death-rate boundaries independently for seeds and bots', () => {
    const cases = [
      { field: 'shelterDeath', goal: 'death-risk-shelter', seedDeaths: 1000, botDeaths: 2, verdict: 'pass' },
      { field: 'shelterDeath', goal: 'death-risk-shelter', seedDeaths: 1001, botDeaths: 2, verdict: 'fail' },
      { field: 'shelterDeath', goal: 'death-risk-shelter', seedDeaths: 1000, botDeaths: 3, verdict: 'fail' },
      { field: 'exposedDeath', goal: 'death-risk-no-shelter', seedDeaths: 3000, botDeaths: 6, verdict: 'pass' },
      { field: 'exposedDeath', goal: 'death-risk-no-shelter', seedDeaths: 5000, botDeaths: 10, verdict: 'pass' },
      { field: 'exposedDeath', goal: 'death-risk-no-shelter', seedDeaths: 2999, botDeaths: 6, verdict: 'fail' },
      { field: 'exposedDeath', goal: 'death-risk-no-shelter', seedDeaths: 5001, botDeaths: 10, verdict: 'fail' },
      { field: 'exposedDeath', goal: 'death-risk-no-shelter', seedDeaths: 3000, botDeaths: 5, verdict: 'fail' },
      { field: 'exposedDeath', goal: 'death-risk-no-shelter', seedDeaths: 5000, botDeaths: 11, verdict: 'fail' },
    ] as const
    for (const { field, goal, seedDeaths, botDeaths, verdict } of cases) {
      const seedFixture = trials.map((item, index) => ({ ...item, [field]: observed(index < seedDeaths) }))
      const botFixture = bots.map((item, index) => ({ ...item, [field]: observed(index < botDeaths) }))
      expect(aggregateProgression(0, 10_000, [shard(seedFixture)], botFixture)[goal].verdict, `${goal}: ${seedDeaths}, ${botDeaths}`).toBe(verdict)
    }
  })
  it('marks either unobserved death branch unmeasurable', () => {
    for (const [field, goal] of [['shelterDeath', 'death-risk-shelter'], ['exposedDeath', 'death-risk-no-shelter']] as const) {
      for (const source of ['seed', 'bot'] as const) {
        const unknown = { status: 'unobserved' as const, reason: 'not recorded' }
        const seedFixture = source === 'seed' ? [{ ...trials[0]!, [field]: unknown }, ...trials.slice(1)] : trials
        const botFixture = source === 'bot' ? [{ ...bots[0]!, [field]: unknown }, ...bots.slice(1)] : bots
        expect(aggregateProgression(0, 10_000, [shard(seedFixture)], botFixture)[goal].verdict, `${goal}: ${source}`).toBe('unmeasurable')
      }
    }
  })
  it('marks invalid counts and unavailable time observations unmeasurable', () => {
    for (const result of [aggregateProgression(0, 10_000, [shard()], bots.slice(0, 19)), aggregateProgression(0, 9_999, [shard()], bots)]) {
      for (const goal of PROGRESSION_GOALS) expect(result[goal].verdict, goal).toBe('unmeasurable')
    }
    const noNightEnd: Trial = { ...trials[0]!, nightEndTick: { status: 'unobserved', reason: 'not recorded' } }
    expect(aggregateProgression(0, 10_000, [shard([noNightEnd, ...trials.slice(1)])], bots).bed).toEqual({ verdict: 'unmeasurable', reason: 'Night end not observed' })
    for (const value of [-1, 1.5, Number.NaN]) {
      const invalid: Trial = { ...trials[0]!, goals: { ...trials[0]!.goals, 'first-log': observed(value) } }
      expect(aggregateProgression(0, 10_000, [shard([invalid, ...trials.slice(1)])], bots)['first-log']).toEqual({ verdict: 'unmeasurable', reason: 'Invalid tick' })
    }
  })
  it('rejects omitted, duplicated and interrupted trials', () => {
    for (const input of [shard(trials.slice(1)), shard([...trials.slice(0, -1), trials[0]!]), { ...shard(), complete: false }]) {
      const result = aggregateProgression(0, 10_000, [input], bots)
      for (const goal of PROGRESSION_GOALS) expect(result[goal].verdict, goal).toBe('unmeasurable')
    }
  })
  it('rejects overlapping shard ranges', () => {
    const left: Shard = { start: 0, end: 5001, complete: true, trials: trials.slice(0, 5001) }
    const right: Shard = { start: 5000, end: 10000, complete: true, trials: trials.slice(5000) }
    expect(aggregateProgression(0, 10000, [left, right], bots)['first-log'].verdict).toBe('unmeasurable')
  })
  it('rejects gaps between shard ranges', () => {
    const left: Shard = { start: 0, end: 5000, complete: true, trials: trials.slice(0, 5000) }
    const right: Shard = { start: 5001, end: 10000, complete: true, trials: trials.slice(5001) }
    expect(aggregateProgression(0, 10000, [left, right], bots)['first-log'].verdict).toBe('unmeasurable')
  })
  it('does not count seed trials again as bot trials', () => {
    const result = aggregateProgression(0, 10_000, [shard()], trials.slice(0, 20))
    for (const goal of PROGRESSION_GOALS) expect(result[goal].verdict, goal).toBe('unmeasurable')
  })
  it('keeps unknown observations out of pass and preserves known damage', () => {
    for (const status of ['unobserved', 'unmeasurable', 'death', 'exploration-failed'] as const) {
      const altered: Trial = { ...trials[0]!, goals: { ...trials[0]!.goals, 'first-log': { status, reason: 'test' } }, damageBeforeDusk: { status, reason: 'test' } }
      const result = aggregateProgression(0, 10_000, [shard([altered, ...trials.slice(1)])], bots)
      expect(result['first-log'].verdict).toBe('unmeasurable')
      expect(result['hostile-damage-before-dusk'].verdict).toBe('unmeasurable')
      const damaged: Trial = { ...trials[1]!, damageBeforeDusk: observed(1) }
      expect(aggregateProgression(0, 10_000, [shard([altered, damaged, ...trials.slice(2)])], bots)['hostile-damage-before-dusk'].verdict).toBe('fail')
    }
  })
  it('fails when damage was observed before an interrupted observation', () => {
    const partial: Trial = { ...trials[0]!, damageBeforeDusk: { status: 'partial', value: 1, reason: 'interrupted' } }
    expect(aggregateProgression(0, 10_000, [shard([partial, ...trials.slice(1)])], bots)['hostile-damage-before-dusk'].verdict).toBe('fail')
    const incomplete = { ...partial, complete: false }
    expect(aggregateProgression(0, 10_000, [shard([incomplete, ...trials.slice(1)])], bots)['hostile-damage-before-dusk'].verdict).toBe('fail')
  })
  it('does not pass death rates when branches start from different states', () => {
    const different: Trial = { ...trials[0]!, exposedOrigin: 'different' }
    const result = aggregateProgression(0, 10_000, [shard([different, ...trials.slice(1)])], bots)
    expect(result['death-risk-shelter'].verdict).toBe('unmeasurable')
    expect(result['death-risk-no-shelter'].verdict).toBe('unmeasurable')
  })
  it('fails targets immediately outside their boundaries', () => {
    const bad: Trial = { ...trials[0]!, goals: { ...trials[0]!.goals, 'stone-tools': observed(4801), 'first-night': observed(9599), bed: observed(15001) } }
    const result = aggregateProgression(0, 10_000, [shard([bad, ...trials.slice(1)])], bots)
    expect(result['stone-tools'].verdict).toBe('fail')
    expect(result['first-night'].verdict).toBe('fail')
    expect(result.bed.verdict).toBe('fail')
  })
})
