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
  readonly outcome: 'TickLimit' | 'Died' | 'Timeout'
  constructor(outcome: 'TickLimit' | 'Died' | 'Timeout') { this.outcome = outcome }
}

type World = NightBranchWorld & Readonly<{ time: TimeServiceApi }>
type WorldOpener = (seed: number) => Effect.Effect<World, unknown>

const limited = (world: World, maxTicks: number, operations?: OperationRecord[], onTick?: (night: boolean, tick: number, stages: ReadonlyArray<string>) => void, deadline?: number, timeoutTick?: number): HeadlessRuntime => {
  const { runtime, stores, time } = world
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    const currentTick = (yield* runtime.observe).tick
    if ((deadline !== undefined && performance.now() >= deadline) || (timeoutTick !== undefined && currentTick >= timeoutTick)) return yield* Effect.die(new RunCut('Timeout'))
    if (currentTick >= maxTicks) return yield* Effect.die(new RunCut('TickLimit'))
    yield* runtime.tick(input)
    const frame = yield* runtime.observe
    const health = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
    operations?.push({ tick: frame.tick, intent: JSON.stringify(input), result: health <= 0 ? 'dead' : 'advanced', position: frame.pose.feetPosition, health })
    if (onTick !== undefined) onTick(isNight(frame.time), frame.tick, Object.values(yield* Ref.get(runtime.state.goalProgress)).flatMap((items) => [...(items ?? [])]))
    if (health <= 0) return yield* Effect.die(new RunCut('Died'))
  })
  const bed = makeHeadlessBedPort({ coordinator: runtime.coordinator, stores, time, weather: runtime.state.weather, tick })
  return Object.create(runtime, { tick: { value: tick, enumerable: true }, bed: { value: bed, enumerable: true } })
}

const prefix = (open: WorldOpener, seed: number, maxTicks: number, deadline?: number) => Effect.gen(function* () {
  const world = yield* open(seed)
  const runtime = limited(world, maxTicks, undefined, undefined, deadline)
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

const branch = (open: WorldOpener, seed: number, maxTicks: number, expectedOrigin: string, expectedTick: number, kind: 'shelter' | 'exposed', deadline?: number) => Effect.gen(function* () {
  const started = performance.now()
  const start = yield* prefix(open, seed, maxTicks, deadline)
  if (start.end._tag === 'Timeout') return { summary: { origin: expectedOrigin, forkTick: expectedTick, death: { status: 'unobserved' as const, reason: 'time limit exceeded before branch origin' }, hostileDamages: 0, durationMs: Math.round(performance.now() - started) }, operations: [], timedOut: true }
  if (start.end._tag !== 'Forked' || start.origin !== expectedOrigin) return yield* Effect.die(new Error(`${kind} branch did not reach the playthrough fork`))
  const partial: OperationRecord[] = []
  const before = (yield* Ref.get(start.world.runtime.state.playerDamages)).length
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    if (deadline !== undefined && performance.now() >= deadline) return yield* Effect.die(new RunCut('Timeout'))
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
    summary: { origin: start.origin, forkTick: start.tick, death: { status: 'unmeasurable' as const, reason: attempted.failure instanceof RunCut && attempted.failure.outcome === 'Timeout' ? 'time limit exceeded' : String(attempted.failure) }, hostileDamages: (yield* Ref.get(runtime.state.playerDamages)).slice(before).filter((event) => event.damage.amount > 0).length, durationMs: Math.round(performance.now() - started) },
    operations: partial,
    timedOut: attempted.failure instanceof RunCut && attempted.failure.outcome === 'Timeout',
  }
  const outcome = attempted.success
  const { operations, ...rest } = outcome
  const summary: NightBranchSummary = { origin: start.origin, forkTick: start.tick, ...rest, durationMs: Math.round(performance.now() - started) }
  return { summary, operations, timedOut: false }
})

export const runPlaythrough = (directory: string, seed: number, code: CodeIdentity, open: WorldOpener = openGeneratedWorld): Effect.Effect<void, unknown> => Effect.gen(function* () {
  const plan = yield* Effect.tryPromise({ try: () => readPlaythroughPlan(directory), catch: (error: unknown) => error })
  if (!plan.seeds.includes(seed)) throw new Error(`seed ${seed} is not in playthroughs.json`)
  if (!Number.isSafeInteger(plan.maxTicks) || plan.maxTicks < 1) throw new Error('invalid maxTicks in playthroughs.json')
  const timeoutMs = plan.environment?.['timeoutMs']
  if (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1)) throw new Error('invalid timeoutMs in playthroughs.json')
  for (const key of ['commit', 'version', 'lockfileSha256', 'dependencies', 'nodeVersion', 'platform', 'arch', 'cpus'] as const) {
    if (JSON.stringify(plan.code[key]) !== JSON.stringify(code[key])) throw new Error(`${key} differs from playthroughs.json`)
  }
  if ((yield* Effect.tryPromise({ try: () => readPlaythrough(directory, seed, code), catch: (error: unknown) => error })) !== undefined) return
  const startedAt = new Date().toISOString()
  const runStart = performance.now()
  const loadStart = loadavg()
  const deadline = timeoutMs === undefined ? undefined : performance.now() + timeoutMs
  const prefixResult = yield* prefix(open, seed, plan.maxTicks, deadline)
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
    const runtime = limited({ ...world, runtime: watch.runtime }, plan.maxTicks, playOperations, (night, tick, progress) => {
      if (previousNight && !night && nightEndTick.status !== 'observed') nightEndTick = { status: 'observed', value: tick }
      previousNight = night
      for (const stage of progress) if (!reached.has(stage)) { reached.add(stage); stages.push({ stage, tick }) }
    }, prefixResult.end._tag === 'Timeout' ? undefined : deadline, prefixResult.end._tag === 'Timeout' ? prefixResult.tick : undefined)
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
  if (measured.origin !== prefixResult.origin && measured.end._tag !== 'Timeout') throw new Error('playthrough does not match the night branch origin')
  const playDurationMs = Math.round(performance.now() - playStart)
  const forked = prefixResult.end._tag === 'Forked' && measured.origin === prefixResult.origin
  const missing: Observation<boolean> = forked ? { status: 'unobserved', reason: 'night branch was not run' } : { status: prefixResult.end._tag === 'Died' ? 'death' : 'exploration-failed', reason: `playthrough ended before the night branch: ${measured.end._tag}` }
  const emptySummary: NightBranchSummary = { origin: measured.origin, forkTick: forked ? prefixResult.tick : measured.frame.tick, death: missing, hostileDamages: 0, durationMs: 0 }
  const shelter = forked && measured.end._tag !== 'Timeout' ? yield* branch(open, seed, plan.maxTicks, prefixResult.origin, prefixResult.tick, 'shelter', deadline) : { summary: emptySummary, operations: [], timedOut: false }
  const skippedSummary: NightBranchSummary = shelter.timedOut ? { ...emptySummary, death: { status: 'unobserved', reason: 'time limit exceeded before branch was run' } } : emptySummary
  const exposed = forked && measured.end._tag !== 'Timeout' && !shelter.timedOut ? yield* branch(open, seed, plan.maxTicks, prefixResult.origin, prefixResult.tick, 'exposed', deadline) : { summary: skippedSummary, operations: [], timedOut: false }
  const outcome = measured.end._tag
  const failure = measured.end._tag === 'Finished' ? undefined : { element: measured.end._tag === 'GaveUp' ? measured.end.element : 'unknown', reason: measured.end._tag === 'GaveUp' || measured.end._tag === 'Failed' ? measured.end.reason : measured.end._tag, ...(measured.end._tag === 'GaveUp' && measured.end.outcome !== undefined ? { detail: JSON.stringify(measured.end.outcome) ?? String(measured.end.outcome) } : {}) }
  const result: PlaythroughResult = {
    trial: { seed, trialId: `bot-${seed}`, complete: outcome === 'Finished', ...measured.goals, nightEndTick: measured.nightEndTick, shelterDeath: shelter.summary.death, exposedDeath: exposed.summary.death, shelterOrigin: shelter.summary.origin, exposedOrigin: exposed.summary.origin, operations: [] },
    playthrough: { outcome, ...(failure === undefined ? {} : { failure }), forkOrigin: measured.origin, tick: measured.frame.tick, health: measured.health, position: measured.position, elements, stages, durationMs: playDurationMs },
    branches: { shelter: shelter.summary, exposed: exposed.summary },
  }
  const operations: PlaythroughOperations = { playthrough: playOperations, shelter: shelter.operations, exposed: exposed.operations }
  yield* Effect.tryPromise({ try: () => savePlaythrough(directory, result, operations, code, { startedAt, finishedAt: new Date().toISOString(), durationMs: Math.round(performance.now() - runStart), maxRssBytes: process.resourceUsage().maxRSS * 1024, loadAverage: { start: loadStart, end: loadavg() }, jobs: 1 }), catch: (error: unknown) => error })
})
