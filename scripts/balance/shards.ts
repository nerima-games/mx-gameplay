import { PROGRESSION_GOALS, aggregateProgression, type Observation, type ProgressionResults, type TimedGoal, type Trial } from './progression.js'

export type PolicyShard = Readonly<{
  schemaVersion: 1
  policy: 'shelter' | 'exposed'
  start: number
  end: number
  complete: boolean
  trials: ReadonlyArray<Readonly<{
    seed: number
    status: 'measured' | 'failed' | 'dead' | 'timeout' | 'partial'
    observation: Trial
  }>>
}>

type Aggregation = { readonly ok: true; readonly results: ProgressionResults } | { readonly ok: false; readonly error: string }
const timedGoals: ReadonlyArray<TimedGoal> = ['first-log', 'wooden-pickaxe', 'stone-tools', 'first-cooked-food', 'first-night', 'first-iron', 'bed']
const craftingGoals = new Set<TimedGoal>(['wooden-pickaxe', 'stone-tools', 'first-cooked-food', 'first-iron', 'bed'])
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const validObservation = (value: unknown, kind: 'number' | 'boolean', partial = false): boolean => {
  if (!record(value) || typeof value['status'] !== 'string') return false
  if (value['status'] === 'observed' || (partial && value['status'] === 'partial')) {
    return typeof value['value'] === kind && (kind !== 'number' || (Number.isSafeInteger(value['value']) && (value['value'] as number) >= 0)) && (value['status'] !== 'partial' || typeof value['reason'] === 'string')
  }
  return ['unobserved', 'unmeasurable', 'death', 'exploration-failed'].includes(value['status']) && typeof value['reason'] === 'string' && value['reason'].length > 0
}
const validTrial = (value: unknown): value is Trial => {
  if (!record(value) || !record(value['goals']) || !Number.isSafeInteger(value['seed']) || typeof value['trialId'] !== 'string' || typeof value['complete'] !== 'boolean' || typeof value['shelterOrigin'] !== 'string' || typeof value['exposedOrigin'] !== 'string' || !Array.isArray(value['operations'])) return false
  return timedGoals.every((goal) => validObservation((value['goals'] as Record<string, unknown>)[goal], 'number')) && validObservation(value['nightEndTick'], 'number') && validObservation(value['damageBeforeDusk'], 'number', true) && validObservation(value['shelterDeath'], 'boolean') && validObservation(value['exposedDeath'], 'boolean')
}

const worse = (a: Observation<number>, b: Observation<number>, minimum: boolean): Observation<number> => {
  if (a.status !== 'observed') return a
  if (b.status !== 'observed') return b
  return { status: 'observed', value: minimum ? Math.min(a.value, b.value) : Math.max(a.value, b.value) }
}

export const aggregatePolicyShards = (start: number, end: number, shards: ReadonlyArray<unknown>, bots: ReadonlyArray<Trial>): Aggregation => {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= end) return { ok: false, error: 'invalid seed range' }
  const byPolicy = { shelter: new Map<number, PolicyShard['trials'][number]>(), exposed: new Map<number, PolicyShard['trials'][number]>() }
  for (const input of shards) {
    if (!record(input)) return { ok: false, error: 'invalid shard' }
    const shard = input as unknown as PolicyShard
    if (shard.schemaVersion !== 1 || (shard.policy !== 'shelter' && shard.policy !== 'exposed') || shard.complete !== true || !Number.isSafeInteger(shard.start) || !Number.isSafeInteger(shard.end) || shard.start < start || shard.end > end || shard.start >= shard.end || !Array.isArray(shard.trials)) return { ok: false, error: 'invalid or incomplete shard' }
    const seen = byPolicy[shard.policy]
    if (shard.trials.length !== shard.end - shard.start) return { ok: false, error: 'missing seed in shard' }
    for (const entry of shard.trials) {
      if (!record(entry as unknown) || typeof entry.seed !== 'number' || !Number.isSafeInteger(entry.seed) || entry.seed < shard.start || entry.seed >= shard.end || seen.has(entry.seed) || !['measured', 'failed', 'dead', 'timeout', 'partial'].includes(entry.status) || !validTrial(entry.observation) || entry.observation.seed !== entry.seed) return { ok: false, error: 'invalid or duplicate seed' }
      seen.set(entry.seed, entry)
    }
  }
  if (byPolicy.shelter.size !== end - start || byPolicy.exposed.size !== end - start) return { ok: false, error: 'missing policy seed' }
  const trials: Trial[] = []
  const incompleteStatuses = new Set<string>()
  for (let seed = start; seed < end; seed += 1) {
    const shelter = byPolicy.shelter.get(seed)
    const exposed = byPolicy.exposed.get(seed)
    if (shelter === undefined || exposed === undefined) return { ok: false, error: 'missing policy seed' }
    for (const entry of [shelter, exposed]) {
      if (entry.status === 'failed' || entry.status === 'timeout' || entry.status === 'partial') incompleteStatuses.add(entry.status)
    }
    const a = shelter.observation
    const b = exposed.observation
    const goals = Object.fromEntries(timedGoals.map((goal) => [goal, worse(a.goals[goal], b.goals[goal], goal === 'first-night')])) as Record<TimedGoal, Observation<number>>
    if (shelter.status === 'dead' || exposed.status === 'dead') {
      goals['first-log'] = { status: 'death', reason: 'player died during trial' }
      goals['first-night'] = { status: 'death', reason: 'player died during trial' }
    }
    for (const goal of craftingGoals) goals[goal] = { status: 'unmeasurable', reason: '製作の操作口が未着地' }

    const damage = [a.damageBeforeDusk, b.damageBeforeDusk]
    const positive = damage.find((value) => (value['status'] === 'observed' || value['status'] === 'partial') && value['value'] > 0)
    const unknown = damage.find((value) => value['status'] !== 'observed')
    trials.push({
      ...a, seed, trialId: `seed-${seed}`,
      complete: a.complete && b.complete && ['measured', 'dead'].includes(shelter.status) && ['measured', 'dead'].includes(exposed.status),
      goals, nightEndTick: a.nightEndTick,
      damageBeforeDusk: positive ?? unknown ?? a.damageBeforeDusk,
      shelterDeath: shelter.status === 'dead' && !(a.shelterDeath.status === 'observed' && a.shelterDeath.value) ? { status: 'unobserved', reason: 'death outside observed night' } : a.shelterDeath, exposedDeath: exposed.status === 'dead' && !(b.exposedDeath.status === 'observed' && b.exposedDeath.value) ? { status: 'unobserved', reason: 'death outside observed night' } : b.exposedDeath,
      shelterOrigin: a.shelterOrigin, exposedOrigin: b.exposedOrigin,
      operations: [...a.operations, ...b.operations],
    })
  }
  const results = { ...aggregateProgression(start, end, [{ start, end, complete: true, trials }], bots) }
  for (const goal of PROGRESSION_GOALS) {
    if (results[goal].verdict === 'unmeasurable' && results[goal].reason === 'Incomplete trial' && incompleteStatuses.size > 0) {
      results[goal] = { verdict: 'unmeasurable', reason: [...incompleteStatuses].join(', ') }
    }
  }
  for (const goal of craftingGoals) results[goal] = { verdict: 'unmeasurable', reason: 'unmeasurable: 製作の操作口が未着地' }
  return { ok: true, results }
}
