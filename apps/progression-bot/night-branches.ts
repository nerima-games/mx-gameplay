import type { RandomSeed } from '@nerima-games/mc-kernel'
import { isNight, PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, timeOfDay } from '@nerima-games/mc-sim'
import type { ChunkStoreApi, ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'
import { createHash } from 'node:crypto'
import type { Observation } from '../../scripts/balance/progression.js'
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
