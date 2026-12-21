import { EntityId, SimulationTick } from '@nerima-games/mc-kernel'
import { PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, type StorageLocation } from '@nerima-games/mc-sim'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'
import type { AutopilotIntent, AutopilotOutcome } from '../../src/autopilot/intent.js'
import { entityDimensionsOf } from '../../src/domain/entities/entity-dimensions.js'
import { EYE_LEVEL_OFFSET } from '../../src/domain/in-memory-player.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { drainMeleeAttackResults, requestDroppedItemPickup, requestTargetedPrimaryAttack, resolveTargetedPrimaryAttack } from '../../src/stages/registration-core.js'

const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

export const attackHeadless = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, intent: Extract<AutopilotIntent, { readonly _tag: 'Attack' }>, selected: StorageLocation | undefined): Effect.Effect<AutopilotOutcome> => Effect.gen(function* () {
  const player = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema))
  if (Result.isFailure(player)) return { _tag: 'Failed', reason: 'Unavailable', cause: player.failure }
  if (intent.target === 'ender-dragon') {
    const dragon = (yield* runtime.end.snapshot).dragon
    if (dragon === undefined) return { _tag: 'Failed', reason: 'Unavailable' }
    const before = yield* runtime.state.enderDragonEncounter.snapshot
    const feet = player.success.state.pose.feetPosition
    const dx = dragon.position.x - feet.x, dy = dragon.position.y - feet.y - EYE_LEVEL_OFFSET, dz = dragon.position.z - feet.z
    if (Math.hypot(dx, dy, dz) > 5) return { _tag: 'Failed', reason: 'Unavailable' }
    const aimed = yield* Effect.result(runtime.tick({ ...idle, viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: Math.atan2(dy, Math.hypot(dx, dz)) } }))
    if (Result.isFailure(aimed)) return { _tag: 'Failed', reason: 'Blocked', cause: aimed.failure }
    const attacked = yield* runtime.end.attackDragon(selected)
    if (attacked.kind === 'Failed') {
      const after = yield* runtime.state.enderDragonEncounter.snapshot
      if (attacked.reason !== 'OutOfReach' || before.phase !== 'perching' || after.phase === 'perching') return { _tag: 'Failed', reason: attacked.reason }
    }
    for (let tick = 0; tick < 20; tick += 1) {
      const waited = yield* Effect.result(runtime.tick(idle))
      if (Result.isFailure(waited)) return { _tag: 'Failed', reason: 'Blocked', cause: waited.failure }
    }
    return { _tag: 'Completed' }
  }
  const roster = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))
  if (Result.isFailure(roster)) return { _tag: 'Failed', reason: 'Unavailable', cause: roster.failure }
  const target = roster.success.state.entities.find((entity) => entity.id === intent.target && entity.dimension === player.success.state.pose.feetPosition.dimension)
  if (target === undefined) return { _tag: 'Failed', reason: 'Unavailable' }
  const feet = player.success.state.pose.feetPosition
  const dx = target.feetPosition.x - feet.x, dy = target.feetPosition.y + entityDimensionsOf(target.kind).height / 2 - feet.y - EYE_LEVEL_OFFSET, dz = target.feetPosition.z - feet.z
  const aimed = yield* Effect.result(runtime.tick({ ...idle, viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: Math.atan2(dy, Math.hypot(dx, dz)) } }))
  if (Result.isFailure(aimed)) return { _tag: 'Failed', reason: 'Blocked', cause: aimed.failure }
  const store = stores.forDimension(feet.dimension)
  const context = { coordinator: runtime.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID }
  const resolution = yield* Effect.result(resolveTargetedPrimaryAttack(store, context))
  if (Result.isFailure(resolution)) return { _tag: 'Failed', reason: 'Unavailable', cause: resolution.failure }
  if (resolution.success._tag !== 'Melee' || resolution.success.target.id !== intent.target) return { _tag: 'Failed', reason: 'OutOfReach' }
  const storage = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
  if (Result.isFailure(storage)) return { _tag: 'Failed', reason: 'Unavailable', cause: storage.failure }
  const held = selected?._tag === 'Inventory' ? storage.success.state.inventory.slots[selected.slotIndex] : undefined
  if (selected !== undefined && held === undefined) return { _tag: 'Failed', reason: 'Unavailable' }
  const activity = yield* Effect.result(runtime.state.survivalHunger.submit({ _tag: 'attack', count: 1 }))
  if (Result.isFailure(activity)) return { _tag: 'Failed', reason: 'Unavailable', cause: activity.failure }
  const queued = yield* Effect.result(requestTargetedPrimaryAttack(runtime.state, store, context, selected === undefined ? {} : { toolLocation: selected }))
  if (Result.isFailure(queued)) return { _tag: 'Failed', reason: 'Unavailable', cause: queued.failure }
  if (queued.success._tag !== 'Melee' || queued.success.target.id !== intent.target) return { _tag: 'Failed', reason: 'Blocked' }
  const requestId = queued.success.requestId
  const attackTick = yield* Effect.result(runtime.tick(idle))
  if (Result.isFailure(attackTick)) return { _tag: 'Failed', reason: 'Blocked', cause: attackTick.failure }
  const results = yield* drainMeleeAttackResults(runtime.state)
  if (!results.some((result) => result.requestId === requestId && result.success)) return { _tag: 'Failed', reason: 'Blocked', cause: results }
  for (let tick = 0; tick < 20; tick += 1) {
    const waited = yield* Effect.result(runtime.tick(idle))
    if (Result.isFailure(waited)) return { _tag: 'Failed', reason: 'Blocked', cause: waited.failure }
  }
  const frame = yield* runtime.observe
  yield* requestDroppedItemPickup(runtime.state, { actor: EntityId('autopilot'), tick: SimulationTick(frame.tick), position: frame.pose.feetPosition })
  const pickup = yield* Effect.result(runtime.tick(idle))
  if (Result.isFailure(pickup)) return { _tag: 'Failed', reason: 'Blocked', cause: pickup.failure }
  return { _tag: 'Completed' }
})
