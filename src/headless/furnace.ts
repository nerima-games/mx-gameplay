import { blockTypeOfId, position as worldPosition, PositionAxis, type BlockPosition, type Dimension } from '@nerima-games/mc-kernel'
import { collectFurnaceOutput, emptyFurnaceState, matchSmeltingRecipe, PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, transferToFurnace, VANILLA_FUEL_RULES, withInventory, type FurnaceCollectionResult, type FurnaceFailure, type FurnaceState, type FurnaceTransferResult, type WorldCommitCoordinatorApi, type WorldCommitCoordinatorError } from '@nerima-games/mc-sim'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Result, Semaphore, type Schema } from 'effect'
import type { AutopilotIntent } from '../autopilot/intent.js'
import { EYE_LEVEL_OFFSET } from '../domain/in-memory-player.js'
import { appendDroppedItemSpawns, DroppedItemOwnerSnapshotSchema, droppedItemSpawnMetadataFromStack, type DroppedItemSpawnError } from '../domain/entities/dropped-item.js'
import { advanceFurnaceRuntime, planFurnaceAdvance } from '../domain/interactions/advance-furnace.js'
import { GAMEPLAY_DROPPED_ITEMS_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../stages/gameplay-owner-registrations.js'
import { DEFAULT_BLOCK_REACH } from '../stages/registration-core.js'

type SmeltIntent = Extract<AutopilotIntent, { readonly _tag: 'Smelt' }>
type FurnaceEntry = Readonly<{ dimension: Dimension; position: BlockPosition; state: FurnaceState }>
export type HeadlessSmeltResult = FurnaceTransferResult | FurnaceCollectionResult | { readonly _tag: 'StationMissing' | 'OutOfReach' | 'NoRecipe' | 'NoFuel' } | { readonly _tag: 'Failed'; readonly cause: unknown }

type FurnacePort = Readonly<{ operate: (intent: SmeltIntent) => Effect.Effect<HeadlessSmeltResult>; snapshot: Effect.Effect<ReadonlyArray<FurnaceEntry>> }>
type FurnaceRuntime = Readonly<{
  port: FurnacePort
  advance: (seconds: Parameters<typeof planFurnaceAdvance>[1]) => Effect.Effect<void, FurnaceFailure | WorldCommitCoordinatorError | Schema.SchemaError | DroppedItemSpawnError>
}>

export const makeHeadlessFurnacePort = (coordinator: WorldCommitCoordinatorApi, stores: ChunkStoreRegistryApi): FurnaceRuntime => {
  const entries = new Map<string, FurnaceEntry>()
  const mutex = Semaphore.makeUnsafe(1)
  const snapshot = mutex.withPermits(1)(Effect.sync((): ReadonlyArray<FurnaceEntry> => [...entries.values()]))
  const operate = (intent: SmeltIntent): Effect.Effect<HeadlessSmeltResult> => mutex.withPermits(1)(Effect.uninterruptible(Effect.gen(function* () {
    const player = yield* Effect.result(coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema))
    if (Result.isFailure(player)) return { _tag: 'Failed', cause: player.failure } as const
    const feet = player.success.state.pose.feetPosition
    const position = intent.station
    const distance = Math.hypot(Math.max(position.x - feet.x, 0, feet.x - (position.x + 1)), Math.max(position.y - (feet.y + EYE_LEVEL_OFFSET), 0, feet.y + EYE_LEVEL_OFFSET - (position.y + 1)), Math.max(position.z - feet.z, 0, feet.z - (position.z + 1)))
    if (distance > DEFAULT_BLOCK_REACH) return { _tag: 'OutOfReach' } as const
    const reading = yield* stores.forDimension(feet.dimension).getBlock(position)
    if (reading._tag !== 'Block' || Result.getOrUndefined(blockTypeOfId(reading.block)) !== 'furnace') return { _tag: 'StationMissing' } as const
    const storage = yield* Effect.result(coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
    if (Result.isFailure(storage)) return { _tag: 'Failed', cause: storage.failure } as const
    const id = JSON.stringify([feet.dimension, position.x, position.y, position.z])
    const empty = emptyFurnaceState()
    if (Result.isFailure(empty)) return { _tag: 'Failed', cause: empty.failure } as const
    const state = entries.get(id)?.state ?? empty.success
    const action = intent.operation
    if (action._tag === 'InsertInput') {
      const selected = storage.success.state.inventory.slots.find((slot) => slot?.item === action.item)
      if (selected !== undefined) {
        const recipe = matchSmeltingRecipe(selected)
        if (Result.isFailure(recipe)) return { _tag: 'Failed', cause: recipe.failure } as const
        if (recipe.success === undefined) return { _tag: 'NoRecipe' } as const
      }
    }
    if (action._tag === 'InsertFuel' && !VANILLA_FUEL_RULES.some((rule) => rule.fuel === action.item)) return { _tag: 'NoFuel' } as const
    if (action._tag === 'CollectOutput' && state.output === undefined && state.input !== undefined && state.fuel === undefined && state.fuelTimeRemainingSecs === 0) return { _tag: 'NoFuel' } as const
    const outcome = action._tag === 'CollectOutput'
      ? collectFurnaceOutput(storage.success.state.inventory, state)
      : transferToFurnace(storage.success.state.inventory, state, action._tag === 'InsertInput' ? 'input' : 'fuel', action.item, action.count)
    if (outcome.result._tag !== 'Transferred' && outcome.result._tag !== 'Collected') return outcome.result
    const updated = withInventory(storage.success.state, outcome.inventory)
    if (Result.isFailure(updated)) return { _tag: 'Failed', cause: updated.failure } as const
    const committed = yield* Effect.result(coordinator.commit({ expectedRevision: storage.success.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: updated.success }] }))
    if (Result.isFailure(committed)) return { _tag: 'Failed', cause: committed.failure } as const
    entries.set(id, { dimension: feet.dimension, position, state: outcome.furnace })
    return outcome.result
  })))
  const advance = (seconds: Parameters<typeof planFurnaceAdvance>[1]) => mutex.withPermits(1)(Effect.gen(function* () {
    for (const [id, entry] of entries) {
      const block = yield* stores.forDimension(entry.dimension).getBlock(entry.position)
      if (block._tag !== 'Block') continue
      if (Result.getOrUndefined(blockTypeOfId(block.block)) !== 'furnace') {
        const contents = [entry.state.input, entry.state.fuel, entry.state.output].filter((item) => item !== undefined)
        if (contents.length > 0) {
          const drops = yield* coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
          const at = worldPosition(PositionAxis(entry.position.x + 0.5), PositionAxis(entry.position.y + 0.5), PositionAxis(entry.position.z + 0.5))
          const spawns = yield* Effect.forEach(contents, (stack) => Effect.map(Effect.fromResult(droppedItemSpawnMetadataFromStack(stack, null)), (metadata) => ({ item: stack.item, count: stack.count, at, dimension: entry.dimension, ...metadata })))
          const updated = yield* Effect.fromResult(appendDroppedItemSpawns(drops.state, spawns, drops.revision))
          yield* coordinator.commit({ expectedRevision: drops.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, state: updated }] })
        }
        entries.delete(id)
        continue
      }
      const plan = yield* Effect.fromResult(planFurnaceAdvance(entry.state, seconds))
      entries.set(id, { ...entry, state: advanceFurnaceRuntime(entry.state, plan).state })
    }
  }))
  return { port: { operate, snapshot }, advance }
}
