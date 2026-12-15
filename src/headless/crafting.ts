import { blockTypeOfId, RecipeStationTag, type BlockPosition } from '@nerima-games/mc-kernel'
import { craftFromGrid, PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, STARTER_RECIPES, withInventory, type CraftResult } from '@nerima-games/mc-sim'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'
import type { AutopilotIntent } from '../autopilot/intent.js'
import { withinBlockReach } from './reach.js'
import { GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../stages/gameplay-owner-registrations.js'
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
      if (!withinBlockReach(feet, target)) return { _tag: 'OutOfReach' } as const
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
