import { EntityId, EntityKind, RandomSeed, WorldPositionSchema } from '@nerima-games/mc-kernel'
import { PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, type WorldCommitCoordinatorError } from '@nerima-games/mc-sim'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Schema } from 'effect'
import { decideAutopilot, startAutopilot, type AutopilotDecision, type AutopilotMemory, type AutopilotObjective } from '../../src/autopilot/decide.js'
import type { AutopilotOutcome } from '../../src/autopilot/intent.js'
import { observeForAutopilot, type AutopilotObservation } from '../../src/autopilot/observation.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { executeHeadless, makeExecutorState } from './headless-executor.js'
import { inventoryGoals } from '../../src/stages/goal-observation.js'

const endStages: ReadonlyArray<string> = ['ender-eyes', 'throw-eye', 'stronghold', 'insert-eye', 'enter-end', 'defeat-dragon', 'return-portal']

export const runProgressionBot = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, objective: AutopilotObjective, seed: RandomSeed, until?: (observation: AutopilotObservation) => boolean): Effect.Effect<Exclude<AutopilotDecision, { readonly _tag: 'Continue' }> | { readonly _tag: 'Stopped'; readonly memory: AutopilotMemory; readonly observation: AutopilotObservation }, WorldCommitCoordinatorError | Schema.SchemaError | Effect.Error<HeadlessRuntime["state"]["survivalHunger"]["snapshot"]>> => Effect.gen(function* () {
  let memory = startAutopilot(objective, seed)
  let lastOutcome: AutopilotOutcome | undefined
  const executorState = makeExecutorState()
  for (;;) {
    const frame = yield* runtime.observe
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const roster = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    const end = endStages.includes(objective.end) ? yield* runtime.end.snapshot : undefined
    const vitals = (yield* runtime.state.survivalHunger.snapshot).vitals
    const endEntities = end === undefined ? [] : yield* Effect.forEach([
      ...end.eyes.map((eye) => ({ id: eye.id, kind: EntityKind('eye_of_ender'), at: eye.position, dimension: player.state.pose.feetPosition.dimension })),
      ...(end.dragon === undefined ? [] : [{ id: EntityId(end.dragon.id), kind: EntityKind('ender_dragon'), at: end.dragon.position, dimension: 'end' as const }]),
    ], (entity) => Effect.map(Schema.decodeUnknownEffect(WorldPositionSchema)({ ...entity.at, dimension: entity.dimension }), (position) => ({ id: entity.id, kind: entity.kind, position })))
    const observation = yield* observeForAutopilot({
      tick: frame.tick, pose: player.state.pose, storage: storage.state, vitals, time: frame.time,
      entities: [
        ...(yield* Effect.forEach(roster.state.entities, (entity) => Effect.map(Schema.decodeUnknownEffect(WorldPositionSchema)({ ...entity.feetPosition, dimension: entity.dimension }), (position) => ({ id: entity.id, kind: entity.kind, position })))),
        ...endEntities,
      ],
      goals: inventoryGoals(storage.state), getBlock: stores.forDimension(player.state.pose.feetPosition.dimension).getBlock,
    })
    if (until?.(observation)) return { _tag: 'Stopped', memory, observation }
    const decision = decideAutopilot(memory, observation, lastOutcome)
    memory = decision.memory
    if (decision._tag !== 'Continue') return decision
    lastOutcome = yield* executeHeadless(runtime, stores, decision.intent, executorState)
  }
})
