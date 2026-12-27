import { EntityId, SimulationTick } from '@nerima-games/mc-kernel'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Option, Result } from 'effect'
import type { AutopilotIntent, AutopilotOutcome } from '../../src/trial-autopilot/intent.js'
import { DroppedItemOwnerSnapshotSchema } from '../../src/domain/entities/dropped-item.js'
import { EYE_LEVEL_OFFSET } from '../../src/domain/in-memory-player.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_DROPPED_ITEMS_OWNER_ID, GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, type StorageLocation } from '@nerima-games/mc-sim'
import { equipHeadless, selectHeadless } from '../../src/headless/inventory-move.js'
import { getMiningProgressFraction, requestBlockMining, requestDroppedItemPickup, resolveTargetedBlock } from '../../src/stages/registration-core.js'
import { takeMined } from '../../scripts/balance/take-mined.js'
import { executeCraftSmelt } from './craft-smelt.js'
import { placeHeadless } from './place.js'
import { attackHeadless } from './attack.js'
import { dropHeadless } from './drop.js'
import { watchForBlows } from './blows.js'
import { eatHeadless } from './food.js'
import { useBlockHeadless } from './use-block.js'
import { walkHeadless } from './walk.js'

/** Mining obsidian with a diamond pickaxe takes 188 loop ticks, 189 with the aiming tick. */
const MINING_TICK_LIMIT = 400
const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

export type ExecutorState = { readonly selected: () => StorageLocation | undefined; readonly select: (location: StorageLocation) => void }
export const makeExecutorState = (): ExecutorState => {
  let selected: StorageLocation | undefined
  return { selected: () => selected, select: (location) => { selected = location } }
}

export const executeHeadless = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, intent: AutopilotIntent, state: ExecutorState = makeExecutorState()): Effect.Effect<AutopilotOutcome> => Effect.gen(function* () {
  if (intent._tag === 'Select') {
    const selection = yield* selectHeadless(runtime, intent.location)
    if (selection._tag === 'Failed') return { _tag: 'Failed', reason: 'Unavailable', cause: selection.cause } as const
    if (selection._tag !== 'Selected') return { _tag: 'Failed', reason: selection._tag } as const
    state.select(selection.location)
    return { _tag: 'Completed', selected: selection.location } as const
  }
  if (intent._tag === 'Equip') {
    const equipped = yield* equipHeadless(runtime, intent.location)
    if (equipped._tag === 'Equipped') return { _tag: 'Completed' } as const
    return equipped._tag === 'Failed' ? { _tag: 'Failed', reason: 'Unavailable', cause: equipped.cause } as const : { _tag: 'Failed', reason: 'Unavailable' } as const
  }
  if (intent._tag === 'Drop') {
    const dropped = yield* dropHeadless(runtime, intent.location)
    if (dropped._tag === 'Completed') state.select(dropped.selected ?? intent.location)
    return dropped
  }
  if (intent._tag === 'Craft' || intent._tag === 'Smelt') return yield* executeCraftSmelt(runtime, stores, intent)
  if (intent._tag === 'Place') return yield* placeHeadless(runtime, stores, intent, state.selected())
  if (intent._tag === 'Attack') return yield* attackHeadless(runtime, stores, intent, state.selected())
  if (intent._tag === 'UseItem') {
    const selected = state.selected()
    const storage = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
    if (Result.isFailure(storage)) return { _tag: 'Failed', reason: 'Unavailable', cause: storage.failure } as const
    const item = selected?._tag === 'Inventory' ? storage.success.state.inventory.slots[selected.slotIndex]?.item : undefined
    if (item !== 'eye_of_ender') return yield* eatHeadless(runtime, selected)
    const thrown = yield* runtime.end.throwEye(selected)
    if (thrown.kind === 'Failed') return { _tag: 'Failed', reason: thrown.reason } as const
    const ticked = yield* Effect.result(runtime.tick(idle))
    if (Result.isFailure(ticked)) return { _tag: 'Failed', reason: 'Blocked', cause: ticked.failure } as const
    return { _tag: 'Completed' } as const
  }
  if (intent._tag === 'Walk') return yield* walkHeadless(runtime, stores, intent)
  if (intent._tag === 'UseBlock') return yield* useBlockHeadless(runtime, stores, intent, state.selected())
  // Whatever strikes is to be seen to before the work goes on.
  const struck = yield* watchForBlows(runtime, stores)
  if (intent._tag === 'Wait') {
    for (let tick = 0; tick < intent.ticks; tick += 1) {
      const waited = yield* Effect.result(runtime.tick(idle))
      if (Result.isFailure(waited)) return { _tag: 'Failed', reason: 'Blocked', cause: waited.failure } as const
      if ((yield* struck) && tick + 1 < intent.ticks) return { _tag: 'TimedOut' } as const
    }
    return { _tag: 'Completed' } as const
  }
  if (intent._tag !== 'Break') return { _tag: 'Failed', reason: 'Unavailable' } as const
  const selected = state.selected()
  const player = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema))
  if (Result.isFailure(player)) return { _tag: 'Failed', reason: 'Unavailable', cause: player.failure } as const
  const feet = player.success.state.pose.feetPosition
  const target = intent.target
  const dx = target.x + 0.5 - feet.x, dy = target.y + 0.5 - (feet.y + EYE_LEVEL_OFFSET), dz = target.z + 0.5 - feet.z
  const viewpoint = { yawRadians: Math.atan2(-dx, -dz), pitchRadians: Math.atan2(dy, Math.hypot(dx, dz)) }
  const store = stores.forDimension(feet.dimension)
  const initial = yield* store.getBlock(target)
  if (initial._tag !== 'Block' || initial.block === 0) return { _tag: 'Failed', reason: 'Unavailable' } as const
  if (selected !== undefined) {
    const aimed = yield* Effect.result(runtime.tick({ ...idle, viewpoint }))
    if (Result.isFailure(aimed)) return { _tag: 'Failed', reason: 'Blocked', cause: aimed.failure } as const
  }
  let spent = false
  for (let tick = 0; tick < MINING_TICK_LIMIT; tick += 1) {
    if (selected !== undefined) {
      const aimed = yield* Effect.result(resolveTargetedBlock(store, { coordinator: runtime.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID }))
      if (Result.isFailure(aimed)) return { _tag: 'Failed', reason: 'Unavailable', cause: aimed.failure } as const
      if (Option.isNone(aimed.success) || Number(aimed.success.value.position.x) !== target.x || Number(aimed.success.value.position.y) !== target.y || Number(aimed.success.value.position.z) !== target.z) return { _tag: 'Failed', reason: 'OutOfReach' } as const
      yield* requestBlockMining(runtime.state, { position: target, dimension: feet.dimension, toolLocation: selected })
    }
    yield* takeMined(runtime, target)
    const result = yield* Effect.result(runtime.tick(selected === undefined ? { ...idle, mine: true, viewpoint } : { ...idle, viewpoint }))
    if (Result.isFailure(result)) return { _tag: 'Failed', reason: 'Blocked', cause: result.failure } as const
    const current = yield* store.getBlock(target)
    if (current._tag === 'Block' && current.block !== initial.block) {
      const activity = yield* Effect.result(runtime.state.survivalHunger.submit({ _tag: 'mine', blocks: 1 }))
      if (Result.isFailure(activity)) return { _tag: 'Failed', reason: 'Unavailable', cause: activity.failure } as const
      const observation = yield* runtime.observe
      const drops = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema))
      if (Result.isFailure(drops)) return { _tag: 'Failed', reason: 'Unavailable', cause: drops.failure } as const
      if (drops.success.state.items.some((item) => item.dimension === feet.dimension && Math.hypot(item.feetPosition.x - observation.pose.feetPosition.x, item.feetPosition.y - observation.pose.feetPosition.y, item.feetPosition.z - observation.pose.feetPosition.z) <= 2)) {
        yield* requestDroppedItemPickup(runtime.state, { actor: EntityId('autopilot'), tick: SimulationTick(observation.tick), position: observation.pose.feetPosition })
        const pickup = yield* Effect.result(runtime.tick({ ...idle, mine: false }))
        if (Result.isFailure(pickup)) return { _tag: 'Failed', reason: 'Blocked', cause: pickup.failure } as const
      }
      return { _tag: 'Completed' } as const
    }
    // Sand that came down into the cell as the last of it broke is not dug any further until the button is let go.
    const through = (yield* getMiningProgressFraction(runtime.state)) >= 1
    if (through && spent) {
      const released = yield* Effect.result(runtime.tick({ ...idle, mine: false, viewpoint }))
      if (Result.isFailure(released)) return { _tag: 'Failed', reason: 'Blocked', cause: released.failure } as const
    }
    spent = through && !spent
    if (yield* struck) break
  }
  return { _tag: 'TimedOut' } as const
})
