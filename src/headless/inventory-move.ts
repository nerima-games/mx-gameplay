import { equipFromInventory, equipmentDefinitionFor, HOTBAR_START, makeInventoryService, PlayerStorageSnapshotSchema, withInventory, type StorageLocation } from '@nerima-games/mc-sim'
import { Effect, Result } from 'effect'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../stages/gameplay-owner-registrations.js'
import type { HeadlessRuntime } from './runtime.js'

type SelectionResult =
  | { readonly _tag: 'Selected'; readonly location: StorageLocation }
  | { readonly _tag: 'Unavailable' | 'NoRoom' }
  | { readonly _tag: 'Failed'; readonly cause: unknown }

type EquipResult =
  | { readonly _tag: 'Equipped' | 'Unavailable' }
  | { readonly _tag: 'Failed'; readonly cause: unknown }

/** Put on what a slot holds, unless a piece is worn there already. */
export const equipHeadless = (runtime: HeadlessRuntime, location: StorageLocation): Effect.Effect<EquipResult> => Effect.gen(function* () {
  if (location._tag !== 'Inventory') return { _tag: 'Unavailable' } as const
  const snapshot = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
  const held = snapshot.state.inventory.slots[location.slotIndex]
  const definition = held === undefined ? undefined : equipmentDefinitionFor(held.item)
  if (definition === undefined) return { _tag: 'Unavailable' } as const
  const { storage, result } = equipFromInventory(snapshot.state, location.slotIndex, definition.slot)
  if (result._tag !== 'Equipped') return { _tag: 'Unavailable' } as const
  yield* runtime.coordinator.commit({ expectedRevision: snapshot.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: storage }] })
  return { _tag: 'Equipped' } as const
}).pipe(Effect.result, Effect.map((result) => Result.isSuccess(result) ? result.success : { _tag: 'Failed' as const, cause: result.failure }))

export const selectHeadless = (runtime: HeadlessRuntime, location: StorageLocation): Effect.Effect<SelectionResult> => Effect.gen(function* () {
  if (location._tag !== 'Inventory') return { _tag: 'Unavailable' } as const
  const snapshot = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
  const source = location.slotIndex
  const slots = snapshot.state.inventory.slots
  if (!Number.isInteger(source) || source < 0 || source >= slots.length || slots[source] === undefined) return { _tag: 'Unavailable' } as const
  if (source >= HOTBAR_START) return { _tag: 'Selected', location } as const
  const service = yield* makeInventoryService()
  const indices = Array.from({ length: slots.length - HOTBAR_START }, (_, index) => index + HOTBAR_START)
  indices.sort((a, b) => Number(slots[a] !== undefined) - Number(slots[b] !== undefined))
  for (const target of indices) {
    yield* service.restoreStorage(snapshot.state)
    const moved = yield* service.moveStack(source, target)
    if ((moved._tag !== 'Moved' && moved._tag !== 'Merged' && moved._tag !== 'Swapped') || moved.source !== undefined && moved._tag !== 'Swapped') continue
    const storage = yield* service.storageSnapshot
    const updated = yield* Effect.fromResult(withInventory(storage, storage.inventory))
    yield* runtime.coordinator.commit({ expectedRevision: snapshot.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: updated }] })
    return { _tag: 'Selected', location: { _tag: 'Inventory', slotIndex: target } } as const
  }
  return { _tag: 'NoRoom' } as const
}).pipe(Effect.result, Effect.map((result) => Result.isSuccess(result) ? result.success : { _tag: 'Failed' as const, cause: result.failure }))
