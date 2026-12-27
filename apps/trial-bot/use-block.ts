import { blockTypeOfId } from '@nerima-games/mc-kernel'
import { PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, type StorageLocation } from '@nerima-games/mc-sim'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Ref, Result } from 'effect'
import type { AutopilotIntent, AutopilotOutcome } from '../../src/trial-autopilot/intent.js'
import { withinBlockReach } from '../../src/domain/interactions/block-reach.js'
import { isBucketItem } from '../../src/domain/interactions/use-bucket.js'
import { isIgnitionItem } from '../../src/domain/interactions/use-flint-and-steel.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { drainItemUseResults, requestBucketUse, requestItemUse, type BucketItemUseResult, type IgnitionItemUseResult, type ItemUseResult } from '../../src/stages/registration-core.js'

const isBucketResult = (entry: ItemUseResult): entry is BucketItemUseResult => 'action' in entry && entry.action === 'UseBucket'
const isIgnitionResult = (entry: ItemUseResult): entry is IgnitionItemUseResult => !('action' in entry) && 'heldItem' in entry

const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

/**
 * `UseBlock` is a right click on the target cell. A bed puts the player to sleep; with a bucket selected,
 * the cell is the fluid to scoop up or the empty cell to pour into.
 */
export const useBlockHeadless = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, intent: Extract<AutopilotIntent, { readonly _tag: 'UseBlock' }>, selected: StorageLocation | undefined): Effect.Effect<AutopilotOutcome> => Effect.gen(function* () {
  const player = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema))
  const storage = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
  if (Result.isFailure(player)) return { _tag: 'Failed', reason: 'Unavailable', cause: player.failure } as const
  if (Result.isFailure(storage)) return { _tag: 'Failed', reason: 'Unavailable', cause: storage.failure } as const
  const feet = player.success.state.pose.feetPosition
  const target = intent.target
  const reading = yield* stores.forDimension(feet.dimension).getBlock(target)
  const type = reading._tag === 'Block' ? Result.getOrUndefined(blockTypeOfId(reading.block)) : undefined
  const held = selected?._tag === 'Inventory' ? storage.success.state.inventory.slots[selected.slotIndex]?.item : undefined
  if (type === 'bed') return yield* sleepOn(runtime, intent)
  if (type === 'end_portal_frame' || type === 'end_portal') {
    const result = type === 'end_portal_frame' ? yield* runtime.end.insertEye(target, selected) : yield* runtime.end.usePortal(target)
    return result.kind === 'Completed' ? { _tag: 'Completed' } as const : { _tag: 'Failed', reason: result.reason } as const
  }
  if (held !== undefined && isIgnitionItem(held)) {
    if (!withinBlockReach(feet, target)) return { _tag: 'Failed', reason: 'OutOfReach' } as const
    const requestId = `autopilot-ignite-${yield* Ref.get(runtime.state.tickCount)}`
    yield* requestItemUse(runtime.state, requestId, target, held)
    const ticked = yield* Effect.result(runtime.tick(idle))
    if (Result.isFailure(ticked)) return { _tag: 'Failed', reason: 'Blocked', cause: ticked.failure } as const
    const result = (yield* drainItemUseResults(runtime.state)).filter(isIgnitionResult).find((entry) => entry.requestId === requestId)
    if (result === undefined) return { _tag: 'Failed', reason: 'Unavailable' } as const
    return result.success ? { _tag: 'Completed' } as const : { _tag: 'Failed', reason: 'Blocked', cause: result.outcome } as const
  }
  if (held === undefined || !isBucketItem(held)) return type === 'air' || type === 'water' || type === 'lava' ? { _tag: 'Failed', reason: 'MissingItems' } as const : { _tag: 'Failed', reason: 'Unavailable' } as const
  if (!withinBlockReach(feet, target)) return { _tag: 'Failed', reason: 'OutOfReach' } as const
  const requestId = `autopilot-bucket-${yield* Ref.get(runtime.state.tickCount)}`
  yield* requestBucketUse(runtime.state, requestId, target, held, feet.dimension)
  const ticked = yield* Effect.result(runtime.tick(idle))
  if (Result.isFailure(ticked)) return { _tag: 'Failed', reason: 'Blocked', cause: ticked.failure } as const
  const result = (yield* drainItemUseResults(runtime.state)).filter(isBucketResult).find((entry) => entry.requestId === requestId)
  if (result === undefined) return { _tag: 'Failed', reason: 'Unavailable' } as const
  if (result.success) return { _tag: 'Completed' } as const
  return { _tag: 'Failed', reason: result.outcome._tag === 'InventoryFull' ? 'NoRoom' : 'Blocked', cause: result.outcome } as const
})

const sleepOn = (runtime: HeadlessRuntime, intent: Extract<AutopilotIntent, { readonly _tag: 'UseBlock' }>): Effect.Effect<AutopilotOutcome> => Effect.gen(function* () {
  const slept = yield* runtime.bed.sleep(intent.target)
  switch (slept._tag) {
    case 'SleepAccepted': return { _tag: 'Completed' } as const
    case 'NotABed':
    case 'Interrupted':
    case 'Failed': return { _tag: 'Failed', reason: 'Blocked', cause: slept } as const
    case 'SleepRejected': return slept.reason === 'too-far'
      ? { _tag: 'Failed', reason: 'OutOfReach' } as const
      : { _tag: 'Failed', reason: 'Blocked', cause: slept } as const
    default: return slept satisfies never
  }
})
