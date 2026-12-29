import type { RandomSeed } from '@nerima-games/mc-kernel'
import { isNight, PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, timeOfDay } from '@nerima-games/mc-sim'
import type { ChunkStoreApi, ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Ref, Result } from 'effect'
import { createHash } from 'node:crypto'
import type { Observation, OperationRecord, Trial } from '../../scripts/balance/progression.js'
import { observeNight } from '../../scripts/balance/observation.js'
import { constructShelter, isShelterSealed } from '../../scripts/balance/shelter.js'
import type { AutopilotMemory, AutopilotObjective } from '../../src/autopilot/decide.js'
import type { AutopilotObservation } from '../../src/autopilot/observation.js'
import { dayPhase } from '../../src/domain/day-night.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { runProgressionBot } from './main.js'

export const MAX_PREFIX_DECISIONS = 20_000
export const forkCondition = (observation: AutopilotObservation): boolean => {
  const phase = Result.getOrThrow(dayPhase(timeOfDay(observation.time)))
  return phase === 'dusk' || phase === 'night'
}
export const makeForkStop = (limit: number): { readonly until: (observation: AutopilotObservation) => boolean; readonly calls: () => number } => {
  let count = 0
  return {
    until: (observation: AutopilotObservation): boolean => {
      count += 1
      return count > limit || observation.vitals.healthPoints <= 0 || forkCondition(observation)
    },
    calls: () => count,
  }
}
export type ForkState = Readonly<{ tick: number; time: unknown; pose: unknown; storage: unknown; vitals: unknown; roster: ReadonlyArray<unknown>; memory: AutopilotMemory }>
export const readForkState = (runtime: HeadlessRuntime, memory: AutopilotMemory): Effect.Effect<ForkState, Effect.Error<ReturnType<typeof runProgressionBot>>> => Effect.gen(function* () {
  const frame = yield* runtime.observe
  const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
  const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
  const roster = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
  const vitals = (yield* runtime.state.survivalHunger.snapshot).vitals
  return { tick: frame.tick, time: frame.time, pose: player.state.pose, storage: storage.state, vitals, roster: roster.state.entities, memory }
})
export const originOf = (seed: RandomSeed, state: ForkState): string => {
  const digest = createHash('sha256').update(JSON.stringify(state)).digest('hex').slice(0, 16)
  return `bot-${Number(seed)}-t${state.tick}-${digest}`
}
export const forkOrigin = (seed: RandomSeed, runtime: HeadlessRuntime, memory: AutopilotMemory): Effect.Effect<string, Effect.Error<ReturnType<typeof readForkState>>> => Effect.map(readForkState(runtime, memory), (state) => originOf(seed, state))
export type NightBranchWorld = Readonly<{ runtime: HeadlessRuntime; stores: ChunkStoreRegistryApi; store: ChunkStoreApi }>
export type ForkResult =
  | Readonly<{ _tag: 'Forked'; origin: string; tick: number }>
  | Readonly<{ _tag: 'NoFork'; origin: string; tick: number; death: Observation<boolean> }>

export const runToFork = (world: NightBranchWorld, objective: AutopilotObjective, seed: RandomSeed): Effect.Effect<ForkResult, Effect.Error<ReturnType<typeof runProgressionBot>>> => Effect.gen(function* () {
  const stop = makeForkStop(MAX_PREFIX_DECISIONS)
  const result = yield* runProgressionBot(world.runtime, world.stores, objective, seed, stop.until)
  const origin = yield* forkOrigin(seed, world.runtime, result.memory)
  const frame = yield* world.runtime.observe
  const hp = (yield* world.runtime.state.survivalHunger.snapshot).vitals.healthPoints
  if (result._tag === 'GaveUp') {
    const reason = result.reason === 'ActionFailed'
      ? `ActionFailed ${result.outcome._tag}${'reason' in result.outcome ? ` ${result.outcome.reason}` : ''}`
      : result.reason
    return { _tag: 'NoFork', origin, tick: frame.tick, death: { status: 'exploration-failed', reason: `prefix gave up: ${reason}` } } as const
  }
  if (result._tag === 'Stopped' && stop.calls() > MAX_PREFIX_DECISIONS) return { _tag: 'NoFork', origin, tick: frame.tick, death: { status: 'unmeasurable', reason: 'prefix decision limit reached' } } as const
  if (hp <= 0) return { _tag: 'NoFork', origin, tick: frame.tick, death: { status: 'death', reason: 'player died before the fork' } } as const
  if (isNight(frame.time)) return { _tag: 'NoFork', origin, tick: frame.tick, death: { status: 'unmeasurable', reason: 'fork after night start' } } as const
  return { _tag: 'Forked', origin, tick: frame.tick } as const
})

export type NightBranchKind = 'shelter' | 'exposed'
export type NightBranchRecord = Readonly<{
  branch: NightBranchKind
  seed: number
  origin: string
  forkTick: number
  death: Observation<boolean>
  /** `brokenAt` is the first tick the shelter was found open. */
  shelter?: Readonly<{ position: { x: number; y: number; z: number }; closedAtEnd: boolean; brokenAt?: number }>
  /** Absent for the exposed branch, which stops at death. */
  nightEnd?: Observation<number>
  hostileDamages: number
  operations: ReadonlyArray<OperationRecord>
}>
export type BranchOutcome = Pick<NightBranchRecord, 'death' | 'shelter' | 'nightEnd' | 'hostileDamages' | 'operations'>

const damageCount = (world: NightBranchWorld, before: number) => Effect.map(Ref.get(world.runtime.state.playerDamages), (events) => events.slice(before).filter((event) => event.damage.amount > 0).length)

export const runShelterPolicy = (world: NightBranchWorld, finishAfterDusk = false): Effect.Effect<BranchOutcome, unknown> => Effect.gen(function* () {
  const before = (yield* Ref.get(world.runtime.state.playerDamages)).length
  let wasNight = isNight((yield* world.runtime.observe).time)
  let nightEnd: Observation<number> | undefined
  let diedAtNight = false
  let position: { x: number; y: number; z: number } | undefined
  let brokenAt: number | undefined
  let damagesAtDeath: number | undefined
  const runtime: HeadlessRuntime = Object.create(world.runtime, {
    tick: {
      value: (input: Parameters<HeadlessRuntime['tick']>[0]) => Effect.gen(function* () {
        yield* world.runtime.tick(input)
        const frame = yield* world.runtime.observe
        const night = isNight(frame.time)
        if (wasNight && !night && nightEnd === undefined) nightEnd = { status: 'observed', value: frame.tick }
        wasNight = night
        if (damagesAtDeath !== undefined) return
        if ((yield* world.runtime.state.survivalHunger.snapshot).vitals.healthPoints <= 0) {
          damagesAtDeath = yield* damageCount(world, before)
          diedAtNight = night
        }
        if (position !== undefined && brokenAt === undefined && !(yield* Effect.orDie(isShelterSealed(world.store, position)))) brokenAt = (yield* world.runtime.observe).tick
      }),
      enumerable: true,
    },
  })
  const result = yield* constructShelter(runtime, world.store, { finishAfterDusk })
  position = result.status === 'closed' ? result.position : undefined
  const night = nightEnd === undefined ? yield* observeNight(runtime, 24000, undefined, undefined, true) : undefined
  const operations = [...result.operations, ...(night?.operations ?? [])]
  const end = nightEnd ?? night?.nightEnd
  const observedDeath: Observation<boolean> = diedAtNight ? { status: 'observed', value: true }
    : damagesAtDeath === undefined && end?.status === 'observed' ? { status: 'observed', value: false }
    : night?.nightDeath ?? { status: 'unobserved', reason: 'night observation incomplete' }
  const hostileDamages = damagesAtDeath ?? (yield* damageCount(world, before))
  if (position === undefined) {
    const death: Observation<boolean> = diedAtNight ? observedDeath : result.operations.some((operation) => operation.result === 'dead')
      ? { status: 'death', reason: 'player died while constructing shelter' }
      : { status: 'unmeasurable', reason: result.reason }
    return { death, ...(end === undefined ? {} : { nightEnd: end }), hostileDamages, operations }
  }
  return {
    death: observedDeath,
    shelter: { position, closedAtEnd: yield* isShelterSealed(world.store, position), ...(brokenAt === undefined ? {} : { brokenAt }) },
    ...(end === undefined ? {} : { nightEnd: end }),
    hostileDamages,
    operations,
  }
})

export const runExposedPolicy = (world: NightBranchWorld): Effect.Effect<BranchOutcome, unknown> => Effect.gen(function* () {
  const before = (yield* Ref.get(world.runtime.state.playerDamages)).length
  const night = yield* observeNight(world.runtime, 24000)
  return { death: night.nightDeath, hostileDamages: yield* damageCount(world, before), operations: night.operations }
})

export const runNightBranch = (open: () => Effect.Effect<NightBranchWorld, unknown>, objective: AutopilotObjective, seed: RandomSeed, branch: NightBranchKind): Effect.Effect<NightBranchRecord, unknown> => Effect.gen(function* () {
  const world = yield* open()
  const fork = yield* runToFork(world, objective, seed)
  const outcome: BranchOutcome = fork._tag === 'NoFork'
    ? { death: fork.death, hostileDamages: 0, operations: [] }
    : yield* (branch === 'shelter' ? runShelterPolicy(world) : runExposedPolicy(world))
  return { branch, seed: Number(seed), origin: fork.origin, forkTick: fork.tick, ...outcome }
})

export const runNightBranches = (open: () => Effect.Effect<NightBranchWorld, unknown>, objective: AutopilotObjective, seed: RandomSeed): Effect.Effect<Readonly<{
  shelter: NightBranchRecord
  exposed: NightBranchRecord
  trial: Pick<Trial, 'shelterDeath' | 'exposedDeath' | 'shelterOrigin' | 'exposedOrigin'>
}>, unknown> => Effect.gen(function* () {
  const shelter = yield* runNightBranch(open, objective, seed, 'shelter')
  const exposed = yield* runNightBranch(open, objective, seed, 'exposed')
  return { shelter, exposed, trial: { shelterDeath: shelter.death, exposedDeath: exposed.death, shelterOrigin: shelter.origin, exposedOrigin: exposed.origin } }
})
