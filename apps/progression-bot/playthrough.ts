import { loadavg } from 'node:os'
import { RandomSeed } from '@nerima-games/mc-kernel'
import { isNight, PlayerServiceSnapshotSchema, type TimeServiceApi } from '@nerima-games/mc-sim'
import { Effect, Ref, Result } from 'effect'
import { readPlaythrough, readPlaythroughPlan, savePlaythrough, type CodeIdentity, type NightBranchSummary, type PlaythroughOperations, type PlaythroughResult } from '../../scripts/balance/campaign.js'
import { makeGoalWatch } from '../../scripts/balance/goal-watch.js'
import type { Observation, OperationRecord } from '../../scripts/balance/progression.js'
import type { AutopilotMemory } from '../../src/autopilot/decide.js'
import { GOAL_CATALOG, GoalStageId, updateGoalProgress } from '../../src/domain/goal-catalog.js'
import { makeHeadlessBedPort } from '../../src/headless/bed.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { openGeneratedWorld } from './entrypoints/run-seed.js'
import { runFullRun } from './full-run.js'
import { forkOrigin, runExposedPolicy, runShelterPolicy, type NightBranchWorld } from './night-branches.js'

class RunCut {
  readonly outcome: 'TickLimit' | 'Died'
  constructor(outcome: 'TickLimit' | 'Died') { this.outcome = outcome }
}

type World = NightBranchWorld & Readonly<{ time: TimeServiceApi }>
type WorldOpener = (seed: number) => Effect.Effect<World, unknown>

const limited = (world: World, maxTicks: number, operations?: OperationRecord[], onTick?: (night: boolean, tick: number) => void): HeadlessRuntime => {
  const { runtime, stores, time } = world
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    if ((yield* runtime.observe).tick >= maxTicks) return yield* Effect.die(new RunCut('TickLimit'))
    yield* runtime.tick(input)
    const frame = yield* runtime.observe
    const health = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
    operations?.push({ tick: frame.tick, intent: JSON.stringify(input), result: health <= 0 ? 'dead' : 'advanced', position: frame.pose.feetPosition, health })
    onTick?.(isNight(frame.time), frame.tick)
    if (health <= 0) return yield* Effect.die(new RunCut('Died'))
  })
  const bed = makeHeadlessBedPort({ coordinator: runtime.coordinator, stores, time, weather: runtime.state.weather, tick })
  return Object.create(runtime, { tick: { value: tick, enumerable: true }, bed: { value: bed, enumerable: true } })
}

const prefix = (open: WorldOpener, seed: number, maxTicks: number) => Effect.gen(function* () {
  const world = yield* open(seed)
  const runtime = limited(world, maxTicks)
  let memory: AutopilotMemory | undefined
  const attempted = yield* Effect.result(runFullRun(runtime, world.stores, RandomSeed(seed), {
    through: GoalStageId('return-portal'), stopAtNightFork: true, onMemory: (current) => { memory = current },
  }).pipe(Effect.catchDefect((defect) => Effect.succeed(defect instanceof RunCut ? { _tag: defect.outcome } as const : { _tag: 'Failed' as const, reason: String(defect) }))))
  const end = Result.isFailure(attempted) ? { _tag: 'Failed' as const, reason: String(attempted.failure) } : attempted.success
  if (end._tag === 'Forked') memory = end.memory
  if (memory === undefined) return yield* Effect.die(new Error('prefix ended without bot memory'))
  const origin = yield* forkOrigin(RandomSeed(seed), runtime, memory)
  return { world, end, origin, tick: (yield* runtime.observe).tick }
})

const branch = (open: WorldOpener, seed: number, maxTicks: number, expectedOrigin: string, kind: 'shelter' | 'exposed') => Effect.gen(function* () {
  const started = performance.now()
  const start = yield* prefix(open, seed, maxTicks)
  if (start.end._tag !== 'Forked' || start.origin !== expectedOrigin) return yield* Effect.die(new Error(`${kind} branch did not reach the playthrough fork`))
  const partial: OperationRecord[] = []
  const before = (yield* Ref.get(start.world.runtime.state.playerDamages)).length
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    yield* start.world.runtime.tick(input)
    const frame = yield* start.world.runtime.observe
    const health = (yield* start.world.runtime.state.survivalHunger.snapshot).vitals.healthPoints
    partial.push({ tick: frame.tick, intent: JSON.stringify(input), result: health <= 0 ? 'dead' : 'advanced', position: frame.pose.feetPosition, health })
  })
  const runtime: HeadlessRuntime = Object.create(start.world.runtime, { tick: { value: tick, enumerable: true } })
  const world = { ...start.world, runtime }
  const policy = kind === 'shelter' ? runShelterPolicy(world, true) : runExposedPolicy(world)
  const attempted = yield* Effect.result(policy.pipe(Effect.catchDefect((defect) => Effect.fail(defect))))
  if (Result.isFailure(attempted)) return {
    summary: { origin: start.origin, forkTick: start.tick, death: { status: 'unmeasurable' as const, reason: String(attempted.failure) }, hostileDamages: (yield* Ref.get(runtime.state.playerDamages)).slice(before).filter((event) => event.damage.amount > 0).length, durationMs: Math.round(performance.now() - started) },
    operations: partial,
  }
  const outcome = attempted.success
  const { operations, ...rest } = outcome
  const summary: NightBranchSummary = { origin: start.origin, forkTick: start.tick, ...rest, durationMs: Math.round(performance.now() - started) }
  return { summary, operations }
})

export const runPlaythrough = (directory: string, seed: number, code: CodeIdentity, open: WorldOpener = openGeneratedWorld): Effect.Effect<void, unknown> => Effect.gen(function* () {
  const plan = yield* Effect.tryPromise({ try: () => readPlaythroughPlan(directory), catch: (error: unknown) => error })
  if (!plan.seeds.includes(seed)) throw new Error(`seed ${seed} is not in playthroughs.json`)
  if (!Number.isSafeInteger(plan.maxTicks) || plan.maxTicks < 1) throw new Error('invalid maxTicks in playthroughs.json')
  for (const key of ['commit', 'version', 'lockfileSha256', 'dependencies', 'nodeVersion', 'platform', 'arch', 'cpus'] as const) {
    if (JSON.stringify(plan.code[key]) !== JSON.stringify(code[key])) throw new Error(`${key} differs from playthroughs.json`)
  }
  if ((yield* Effect.tryPromise({ try: () => readPlaythrough(directory, seed, code), catch: (error: unknown) => error })) !== undefined) return
  const startedAt = new Date().toISOString()
  const loadStart = loadavg()
  const prefixResult = yield* prefix(open, seed, plan.maxTicks)
  const playOperations: OperationRecord[] = []
  const elements: Array<{ element: string; tick: number; unmet?: true }> = []
  const stages: Array<{ stage: string; tick: number }> = []
  const reached = new Set<string>()
  const playStart = performance.now()
  const measured = yield* Effect.gen(function* () {
    const world = yield* open(seed)
    const watch = yield* makeGoalWatch(world.runtime)
    let previousNight = isNight((yield* world.runtime.observe).time)
    let nightEndTick: Observation<number> = { status: 'unobserved', reason: 'night did not end' }
    let memory: AutopilotMemory | undefined
    let origin: string | undefined
    const runtime = limited({ ...world, runtime: watch.runtime }, plan.maxTicks, playOperations, (night, tick) => {
      if (previousNight && !night && nightEndTick.status !== 'observed') nightEndTick = { status: 'observed', value: tick }
      previousNight = night
    })
    const attempted = yield* Effect.result(runFullRun(runtime, world.stores, RandomSeed(seed), {
      through: GoalStageId('return-portal'),
      onMemory: (current) => { memory = current },
      onNightFork: (current) => Effect.map(forkOrigin(RandomSeed(seed), runtime, current), (value) => { origin = value }),
      watch: (observation) => {
        watch.observe(observation)
        const progress = updateGoalProgress(GOAL_CATALOG, {}, observation.goals)
        for (const stage of Object.values(progress).flatMap((items) => [...(items ?? [])])) {
          if (!reached.has(stage)) { reached.add(stage); stages.push({ stage, tick: observation.tick }) }
        }
      },
      note: (entry) => { if (entry['type'] === 'element' && typeof entry['element'] === 'string' && typeof entry['tick'] === 'number') elements.push({ element: entry['element'], tick: entry['tick'], ...(entry['unmet'] === true ? { unmet: true } : {}) }) },
      onOperation: (intent, outcome, observation) => { playOperations.push({ tick: observation.tick, intent: intent._tag, result: outcome._tag, position: observation.pose.feetPosition, health: observation.vitals.healthPoints }) },
      onShelterOperations: (operations) => { playOperations.push(...operations) },
    }).pipe(Effect.catchDefect((defect) => Effect.succeed(defect instanceof RunCut ? { _tag: defect.outcome } as const : { _tag: 'Failed' as const, reason: String(defect) }))))
    const end = Result.isFailure(attempted) ? { _tag: 'Failed' as const, reason: String(attempted.failure) } : attempted.success
    const frame = yield* runtime.observe
    const goals = yield* watch.report(end._tag === 'GaveUp' ? end.reason : end._tag)
    if (origin === undefined) {
      if (memory === undefined) return yield* Effect.die(new Error('playthrough ended without bot memory'))
      origin = yield* forkOrigin(RandomSeed(seed), runtime, memory)
    }
    const position = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose.feetPosition
    return { end, frame, goals, nightEndTick, origin, position, health: (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints, progress: yield* Ref.get(runtime.state.goalProgress) }
  })
  for (const stage of Object.values(measured.progress).flatMap((items) => [...(items ?? [])])) if (!reached.has(stage)) { reached.add(stage); stages.push({ stage, tick: measured.frame.tick }) }
  if (measured.end._tag === 'Forked') throw new Error('playthrough stopped at the branch point')
  if (measured.origin !== prefixResult.origin) throw new Error('playthrough does not match the night branch origin')
  const outcome = measured.end._tag
  const playDurationMs = Math.round(performance.now() - playStart)
  const failure = measured.end._tag === 'Finished' ? undefined : { element: measured.end._tag === 'GaveUp' ? measured.end.element : 'unknown', reason: measured.end._tag === 'GaveUp' || measured.end._tag === 'Failed' ? measured.end.reason : measured.end._tag }
  const missing: Observation<boolean> = { status: prefixResult.end._tag === 'Died' ? 'death' : 'exploration-failed', reason: `playthrough ended before the night branch: ${prefixResult.end._tag}` }
  const emptySummary: NightBranchSummary = { origin: prefixResult.origin, forkTick: prefixResult.tick, death: missing, hostileDamages: 0, durationMs: 0 }
  const shelter = prefixResult.end._tag === 'Forked' ? yield* branch(open, seed, plan.maxTicks, prefixResult.origin, 'shelter') : { summary: emptySummary, operations: [] }
  const exposed = prefixResult.end._tag === 'Forked' ? yield* branch(open, seed, plan.maxTicks, prefixResult.origin, 'exposed') : { summary: emptySummary, operations: [] }
  const result: PlaythroughResult = {
    trial: { seed, trialId: `bot-${seed}`, complete: outcome === 'Finished', ...measured.goals, nightEndTick: measured.nightEndTick, shelterDeath: shelter.summary.death, exposedDeath: exposed.summary.death, shelterOrigin: shelter.summary.origin, exposedOrigin: exposed.summary.origin, operations: [] },
    playthrough: { outcome, ...(failure === undefined ? {} : { failure }), forkOrigin: prefixResult.origin, tick: measured.frame.tick, health: measured.health, position: measured.position, elements, stages, durationMs: playDurationMs },
    branches: { shelter: shelter.summary, exposed: exposed.summary },
  }
  const operations: PlaythroughOperations = { playthrough: playOperations, shelter: shelter.operations, exposed: exposed.operations }
  yield* Effect.tryPromise({ try: () => savePlaythrough(directory, result, operations, code, { startedAt, finishedAt: new Date().toISOString(), durationMs: playDurationMs + shelter.summary.durationMs + exposed.summary.durationMs, maxRssBytes: process.resourceUsage().maxRSS * 1024, loadAverage: { start: loadStart, end: loadavg() }, jobs: 1 }), catch: (error: unknown) => error })
})
