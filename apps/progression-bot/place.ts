import { BlockAxis, blockPosition, blockOfPlaceableItem, blockTypeOfId, isPlaceableItem } from '@nerima-games/mc-kernel'
import { PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, type StorageLocation } from '@nerima-games/mc-sim'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Option, Result } from 'effect'
import type { AutopilotIntent, AutopilotOutcome } from '../../src/autopilot/intent.js'
import { EYE_LEVEL_OFFSET } from '../../src/domain/in-memory-player.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { requestTargetedBlockPlacement, resolveTargetedBlock } from '../../src/stages/registration-core.js'

const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

export const placeHeadless = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, intent: Extract<AutopilotIntent, { readonly _tag: 'Place' }>, selected: StorageLocation | undefined): Effect.Effect<AutopilotOutcome> => Effect.gen(function* () {
  if (selected?._tag !== 'Inventory') return { _tag: 'Failed', reason: 'MissingItems' } as const
  const storage = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
  if (Result.isFailure(storage)) return { _tag: 'Failed', reason: 'Unavailable', cause: storage.failure } as const
  const item = storage.success.state.inventory.slots[selected.slotIndex]?.item
  if (item === undefined || !isPlaceableItem(item)) return { _tag: 'Failed', reason: 'MissingItems' } as const
  const player = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema))
  if (Result.isFailure(player)) return { _tag: 'Failed', reason: 'Unavailable', cause: player.failure } as const
  const feet = player.success.state.pose.feetPosition
  const store = stores.forDimension(feet.dimension)
  const before = yield* store.getBlock(intent.target)
  if (before._tag !== 'Block' || before.block !== 0) return { _tag: 'Failed', reason: 'Blocked' } as const
  const context = { coordinator: runtime.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID }
  let found = false
  for (const [sx, sy, sz] of [[0, -1, 0], [-1, 0, 0], [1, 0, 0], [0, 0, -1], [0, 0, 1], [0, 1, 0]] as const) {
    const support = blockPosition(BlockAxis(intent.target.x + sx), BlockAxis(intent.target.y + sy), BlockAxis(intent.target.z + sz))
    const reading = yield* store.getBlock(support)
    const type = reading._tag === 'Block' ? Result.getOrUndefined(blockTypeOfId(reading.block)) : undefined
    if (type === undefined || type === 'air' || type === 'water' || type === 'lava') continue
    const dx = support.x + 0.5 - sx * 0.49 - feet.x, dy = support.y + 0.5 - sy * 0.49 - (feet.y + EYE_LEVEL_OFFSET), dz = support.z + 0.5 - sz * 0.49 - feet.z
    const viewpoint = { yawRadians: Math.atan2(-dx, -dz), pitchRadians: Math.atan2(dy, Math.hypot(dx, dz)) }
    const aimed = yield* Effect.result(runtime.tick({ ...idle, viewpoint }))
    if (Result.isFailure(aimed)) return { _tag: 'Failed', reason: 'Blocked', cause: aimed.failure } as const
    const target = yield* Effect.result(resolveTargetedBlock(store, context))
    if (Result.isFailure(target)) return { _tag: 'Failed', reason: 'Unavailable', cause: target.failure } as const
    if (Option.isSome(target.success) && Number(target.success.value.adjacentPosition.x) === intent.target.x && Number(target.success.value.adjacentPosition.y) === intent.target.y && Number(target.success.value.adjacentPosition.z) === intent.target.z) {
      found = true
      break
    }
  }
  if (!found) return { _tag: 'Failed', reason: 'OutOfReach' } as const
  const queued = yield* Effect.result(requestTargetedBlockPlacement(runtime.state, store, context, item))
  if (Result.isFailure(queued)) return { _tag: 'Failed', reason: 'Unavailable', cause: queued.failure } as const
  const placed = yield* Effect.result(runtime.tick(idle))
  if (Result.isFailure(placed)) return { _tag: 'Failed', reason: 'Blocked', cause: placed.failure } as const
  const block = yield* store.getBlock(intent.target)
  return block._tag === 'Block' && Result.getOrUndefined(blockTypeOfId(block.block)) === blockOfPlaceableItem(item) ? { _tag: 'Completed' } as const : { _tag: 'Failed', reason: 'Blocked' } as const
})
