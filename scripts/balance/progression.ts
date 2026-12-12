import { BALANCE_HARNESS_TICKS_PER_SECOND } from './gameplay-harness.js'

export const PROGRESSION_GOALS = [
  'first-log', 'wooden-pickaxe', 'stone-tools', 'first-cooked-food', 'first-night',
  'first-iron', 'bed', 'death-risk-shelter', 'death-risk-no-shelter', 'hostile-damage-before-dusk',
] as const

export type ProgressionGoal = typeof PROGRESSION_GOALS[number]
export type TimedGoal = Exclude<ProgressionGoal, 'death-risk-shelter' | 'death-risk-no-shelter' | 'hostile-damage-before-dusk'>
export type Observation<T> =
  | { readonly status: 'observed'; readonly value: T }
  | { readonly status: 'unobserved' | 'unmeasurable' | 'death' | 'exploration-failed'; readonly reason: string }
export type Verdict = 'pass' | 'fail' | 'unmeasurable'

export type OperationRecord = Readonly<{
  tick: number
  intent: string
  result: string
  position: Readonly<{ x: number; y: number; z: number }>
  health: number
}>

export type Trial = Readonly<{
  seed: number
  trialId: string
  complete: boolean
  goals: Readonly<Record<TimedGoal, Observation<number>>>
  nightEndTick: Observation<number>
  damageBeforeDusk: Observation<number> | Readonly<{ status: 'partial'; value: number; reason: string }>
  shelterDeath: Observation<boolean>
  exposedDeath: Observation<boolean>
  shelterOrigin: string
  exposedOrigin: string
  operations: ReadonlyArray<OperationRecord>
}>

export type Shard = Readonly<{
  start: number
  end: number
  complete: boolean
  trials: ReadonlyArray<Trial>
}>

export type GoalResult = Readonly<{ verdict: Verdict; reason: string }>
export type ProgressionResults = Readonly<Record<ProgressionGoal, GoalResult>>

const limits: Readonly<Record<Exclude<TimedGoal, 'bed'>, number>> = {
  'first-log': 30 * BALANCE_HARNESS_TICKS_PER_SECOND,
  'wooden-pickaxe': 150 * BALANCE_HARNESS_TICKS_PER_SECOND,
  'stone-tools': 240 * BALANCE_HARNESS_TICKS_PER_SECOND,
  'first-cooked-food': 420 * BALANCE_HARNESS_TICKS_PER_SECOND,
  'first-night': 480 * BALANCE_HARNESS_TICKS_PER_SECOND,
  'first-iron': 900 * BALANCE_HARNESS_TICKS_PER_SECOND,
}

const unavailable = (reason: string): GoalResult => ({ verdict: 'unmeasurable', reason })
const judged = (pass: boolean): GoalResult => ({ verdict: pass ? 'pass' : 'fail', reason: pass ? 'All trials meet the target' : 'Target not met' })
const validTick = (value: number): boolean => Number.isSafeInteger(value) && value >= 0
const hasDamage = (value: Trial['damageBeforeDusk']): boolean =>
  (value.status === 'observed' || value.status === 'partial') && Number.isSafeInteger(value.value) && value.value > 0

export const aggregateProgression = (
  start: number,
  end: number,
  shards: ReadonlyArray<Shard>,
  bots: ReadonlyArray<Trial>,
): ProgressionResults => {
  const knownDamage = [...shards.flatMap((shard) => shard.trials), ...bots].some(({ damageBeforeDusk: value }) =>
    hasDamage(value),
  )
  const invalid = (reason: string): ProgressionResults => Object.fromEntries(
    PROGRESSION_GOALS.map((goal) => [goal, goal === 'hostile-damage-before-dusk' && knownDamage ? judged(false) : unavailable(reason)]),
  ) as ProgressionResults
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end - start !== 10_000) return invalid('Expected 10,000 seeds')
  const seen = new Map<number, Trial>()
  for (const shard of shards) {
    if (!shard.complete || !Number.isSafeInteger(shard.start) || !Number.isSafeInteger(shard.end) || shard.start < start || shard.end > end || shard.start >= shard.end) return invalid('Incomplete or invalid shard')
    for (const trial of shard.trials) {
      if (!Number.isSafeInteger(trial.seed) || trial.seed < shard.start || trial.seed >= shard.end || seen.has(trial.seed)) return invalid('Duplicate or out-of-range seed')
      seen.set(trial.seed, trial)
    }
    if (shard.trials.length !== shard.end - shard.start) return invalid('Missing seed in shard')
  }
  if (seen.size !== end - start) return invalid('Missing seeds')
  const seedTrialIds = new Set([...seen.values()].map((trial) => trial.trialId))
  if (bots.length !== 20 || bots.some((bot) => bot.trialId.length === 0 || seedTrialIds.has(bot.trialId)) || new Set(bots.map((bot) => bot.trialId)).size !== 20) return invalid('Expected 20 independent bot trials')
  const trials = [...seen.values(), ...bots]
  if (trials.some((trial) => !trial.complete)) return invalid('Incomplete trial')
  const results = {} as Record<ProgressionGoal, GoalResult>
  for (const goal of PROGRESSION_GOALS) {
    if (goal === 'death-risk-shelter' || goal === 'death-risk-no-shelter') {
      if (trials.some((trial) => trial.shelterOrigin.length === 0 || trial.shelterOrigin !== trial.exposedOrigin)) {
        results[goal] = unavailable('Night branches do not share a recorded origin')
        continue
      }
      const field = goal === 'death-risk-shelter' ? 'shelterDeath' : 'exposedDeath'
      const sets = [[...seen.values()], bots]
      const observations = sets.map((set) => set.map((trial) => trial[field]))
      const unknown = observations.flat().find((observation) => observation.status !== 'observed')
      if (unknown !== undefined) {
        results[goal] = unavailable(`${unknown.status}: ${unknown.reason}`)
        continue
      }
      results[goal] = judged(observations.every((set) => {
        const rate = set.filter((observation) => observation.status === 'observed' && observation.value).length / set.length
        return goal === 'death-risk-shelter' ? rate <= 0.1 : rate >= 0.3 && rate <= 0.5
      }))
      continue
    }
    if (goal === 'hostile-damage-before-dusk') {
      const values = trials.map((trial) => trial.damageBeforeDusk)
      const unknown = values.find((value) => value.status !== 'observed')
      if (values.some(hasDamage)) results[goal] = judged(false)
      else if (unknown !== undefined) results[goal] = unavailable(`${unknown.status}: ${unknown.reason}`)
      else if (values.some((value) => value.status === 'observed' && (!Number.isSafeInteger(value.value) || value.value < 0))) results[goal] = unavailable('Invalid damage count')
      else results[goal] = judged(values.every((value) => value.status === 'observed' && value.value === 0))
      continue
    }
    const values = trials.map((trial) => trial.goals[goal])
    const unknown = values.find((value) => value.status !== 'observed')
    if (unknown !== undefined) {
      results[goal] = unavailable(`${unknown.status}: ${unknown.reason}`)
      continue
    }
    if (values.some((value) => value.status === 'observed' && !validTick(value.value))) {
      results[goal] = unavailable('Invalid tick')
      continue
    }
    if (goal === 'bed') {
      const ends = trials.map((trial) => trial.nightEndTick)
      if (ends.some((endTick) => endTick.status !== 'observed' || !validTick(endTick.value))) results[goal] = unavailable('Night end not observed')
      else results[goal] = judged(trials.every((trial) => trial.goals.bed.status === 'observed' && trial.nightEndTick.status === 'observed' && trial.goals.bed.value <= trial.nightEndTick.value))
    } else {
      results[goal] = judged(values.every((value) => value.status === 'observed' && (goal === 'first-night' ? value.value >= limits[goal] : value.value <= limits[goal])))
    }
  }
  return results
}
