import { blockTypeOfId, RecipeStationTag, type BlockPosition } from '@nerima-games/mc-kernel'
import { craftFromGrid, PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, STARTER_RECIPES, withInventory, type CraftResult } from '@nerima-games/mc-sim'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'
import type { AutopilotIntent } from '../autopilot/intent.js'
import { EYE_LEVEL_OFFSET } from '../domain/in-memory-player.js'
import { GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../stages/gameplay-owner-registrations.js'
import { DEFAULT_BLOCK_REACH } from '../stages/registration-core.js'
import type { HeadlessRuntime } from './runtime.js'

export type HeadlessCraftResult = CraftResult | { readonly _tag: 'StationMissing' | 'OutOfReach' } | { readonly _tag: 'Failed'; readonly cause: unknown }

type CraftIntent = Extract<AutopilotIntent, { readonly _tag: 'Craft' }>

/** Craft once without advancing time. Grids up to 2 by 2 need no station; larger grids require a reachable crafting table. A Failed result retains its cause. */
export const craftHeadless = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, intent: CraftIntent): Effect.Effect<HeadlessCraftResult> =>
  Effect.gen(function* () {
    const playerResult = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema))
    if (Result.isFailure(playerResult)) return { _tag: 'Failed', cause: playerResult.failure } as const
    const player = playerResult.success.state.pose
    const grid = intent.grid
    let context: { station: ReturnType<typeof RecipeStationTag> } | undefined
    if (grid.width > 2 || grid.height > 2) {
      if (intent.station === undefined) return { _tag: 'StationMissing' } as const
      const target: BlockPosition = intent.station
      const feet = player.feetPosition
      const distance = Math.hypot(Math.max(target.x - feet.x, 0, feet.x - (target.x + 1)), Math.max(target.y - (feet.y + EYE_LEVEL_OFFSET), 0, feet.y + EYE_LEVEL_OFFSET - (target.y + 1)), Math.max(target.z - feet.z, 0, feet.z - (target.z + 1)))
      if (distance > DEFAULT_BLOCK_REACH) return { _tag: 'OutOfReach' } as const
      const reading = yield* stores.forDimension(feet.dimension).getBlock(target)
      if (reading._tag !== 'Block' || Result.getOrUndefined(blockTypeOfId(reading.block)) !== 'crafting_table') return { _tag: 'StationMissing' } as const
      context = { station: RecipeStationTag('crafting_table') }
    }
    const storageResult = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
    if (Result.isFailure(storageResult)) return { _tag: 'Failed', cause: storageResult.failure } as const
    if (Result.isFailure(STARTER_RECIPES)) return { _tag: 'Failed', cause: STARTER_RECIPES.failure } as const
    const storage = storageResult.success
    const outcome = craftFromGrid(storage.state.inventory, STARTER_RECIPES.success, grid, context)
    if (Result.isFailure(outcome)) return { _tag: 'Failed', cause: outcome.failure } as const
    if (outcome.success.result._tag !== 'Crafted') return outcome.success.result
    const updated = withInventory(storage.state, outcome.success.inventory)
    if (Result.isFailure(updated)) return { _tag: 'Failed', cause: updated.failure } as const
    const committed = yield* Effect.result(runtime.coordinator.commit({ expectedRevision: storage.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: updated.success }] }))
    return Result.isSuccess(committed) ? outcome.success.result : { _tag: 'Failed', cause: committed.failure } as const
  })
