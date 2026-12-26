import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, RandomSeed, blockIdOf, blockPosition } from '@nerima-games/mc-kernel'
import { craftGrid, damageAt, HOTBAR_START, itemStack, PlayerStorageSnapshotSchema, ReplicatedOwnerUnknown } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { executeHeadless, makeExecutorState } from '../../apps/progression-bot/headless-executor.js'
import { DroppedItemOwnerSnapshotSchema } from '../../src/domain/entities/dropped-item.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { craftHeadless } from '../../src/headless/crafting.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_DROPPED_ITEMS_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'

const total = (slots: typeof PlayerStorageSnapshotSchema.Type['inventory']['slots']) => slots.reduce((sum, slot) => sum + (slot?.count ?? 0), 0)
const station = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(3))
const stoneTarget = blockPosition(BlockAxis(2), BlockAxis(65), BlockAxis(2))

describe('inventory selection', () => {
  it.effect('preserves worn durability and prefers an empty hotbar slot', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>()
    yield* world.inventory.add('wooden_pickaxe', 1)
    yield* world.inventory.setSlot(HOTBAR_START, Result.getOrThrow(itemStack('stone', 1)))
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const snapshot = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const worn = damageAt(snapshot.state, { _tag: 'Inventory', slotIndex: 0 }, 5).storage
    yield* runtime.coordinator.commit({ expectedRevision: snapshot.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: worn }] })
    const before = worn.inventoryDurability[0]
    expect(before?.current).toBeLessThan(before?.max ?? 0)
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: 0 } }, makeExecutorState())).toEqual({ _tag: 'Completed', selected: { _tag: 'Inventory', slotIndex: HOTBAR_START + 1 } })
    const after = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state
    expect(after.inventory.slots[HOTBAR_START]?.item).toBe('stone')
    expect(after.inventoryDurability[HOTBAR_START + 1]).toEqual(before)
    expect(total(after.inventory.slots)).toBe(total(worn.inventory.slots))
  }))
  it.effect('moves a crafted pickaxe to the hotbar and mines stone', () => Effect.gen(function* () {
    const table = Option.getOrThrow(blockIdOf('crafting_table'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['2,64,3', table], ['2,65,2', stone], ['2,63,4', stone]]), loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    yield* world.inventory.add('oak_planks', 3)
    yield* world.inventory.add('stick', 2)
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const grid = Result.getOrThrow(craftGrid(3, 3, ['oak_planks', 'oak_planks', 'oak_planks', undefined, 'stick', undefined, undefined, 'stick', undefined]))
    expect((yield* craftHeadless(runtime, stores, { _tag: 'Craft', grid, station }))._tag).toBe('Crafted')
    const before = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state
    const source = before.inventory.slots.findIndex((slot) => slot?.item === 'wooden_pickaxe')
    expect(source).toBeGreaterThanOrEqual(0)
    expect(source).toBeLessThan(HOTBAR_START)
    const executor = makeExecutorState()
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: source } }, executor)).toEqual({ _tag: 'Completed', selected: { _tag: 'Inventory', slotIndex: HOTBAR_START } })
    const after = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state
    expect(total(after.inventory.slots)).toBe(total(before.inventory.slots))
    expect(after.inventoryDurability[HOTBAR_START]).toStrictEqual(before.inventoryDurability[source])
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Break', target: stoneTarget }, executor)).toEqual({ _tag: 'Completed' })
    expect((yield* world.chunkStore.getBlock(stoneTarget))).toMatchObject({ _tag: 'Block', block: 0 })
    expect((yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots.some((slot) => slot?.item === 'cobblestone')).toBe(true)
  }))

  it.effect('swaps with a full hotbar without changing item totals', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>()
    yield* world.inventory.add('wooden_pickaxe', 1)
    for (let index = HOTBAR_START; index < HOTBAR_START + 9; index += 1) yield* world.inventory.setSlot(index, Result.getOrThrow(itemStack('stone', 1)))
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const before = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state
    const source = before.inventory.slots.findIndex((slot) => slot?.item === 'wooden_pickaxe')
    const selected = yield* executeHeadless(runtime, stores, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: source } }, makeExecutorState())
    expect(selected).toEqual({ _tag: 'Completed', selected: { _tag: 'Inventory', slotIndex: HOTBAR_START } })
    const after = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state
    expect(total(after.inventory.slots)).toBe(total(before.inventory.slots))
    expect(after.inventory.slots[source]?.item).toBe('stone')
    expect(after.inventory.slots[HOTBAR_START]?.item).toBe('wooden_pickaxe')
  }))

  it.effect('reports no room when every possible merge is partial', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>()
    yield* world.inventory.add('oak_planks', 64)
    for (let index = HOTBAR_START; index < HOTBAR_START + 9; index += 1) yield* world.inventory.setSlot(index, Result.getOrThrow(itemStack('oak_planks', 63)))
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const before = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: 0 } }, makeExecutorState())).toEqual({ _tag: 'Failed', reason: 'NoRoom' })
    expect(yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).toEqual(before)
  }))
  it.effect('puts on a piece of armor with the wear it has, and only one', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>()
    yield* world.inventory.setSlot(0, Result.getOrThrow(itemStack('iron_helmet', 1)))
    yield* world.inventory.setSlot(1, Result.getOrThrow(itemStack('iron_helmet', 1)))
    yield* world.inventory.setSlot(2, Result.getOrThrow(itemStack('stone', 1)))
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const snapshot = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const worn = damageAt(snapshot.state, { _tag: 'Inventory', slotIndex: 0 }, 5).storage
    yield* runtime.coordinator.commit({ expectedRevision: snapshot.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: worn }] })
    const equip = (slotIndex: number) => executeHeadless(runtime, stores, { _tag: 'Equip', location: { _tag: 'Inventory', slotIndex } })
    expect(yield* equip(0)).toEqual({ _tag: 'Completed' })
    const after = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state
    expect(after.equipment.slots.head).toMatchObject({ item: 'iron_helmet', durability: worn.inventoryDurability[0] })
    expect(after.inventory.slots[0]).toBeUndefined()
    for (const refused of [0, 1, 2]) expect(yield* equip(refused)).toEqual({ _tag: 'Failed', reason: 'Unavailable' })
    expect((yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state).toEqual(after)
  }))

  it.effect('throws a whole stack away behind it, and looks ahead again', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>()
    yield* world.inventory.setSlot(0, Result.getOrThrow(itemStack('cobblestone', 64)))
    yield* world.inventory.setSlot(1, Result.getOrThrow(itemStack('iron_ingot', 3)))
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const pose = Effect.map(runtime.observe, (seen) => seen.pose)
    const before = yield* pose
    const state = makeExecutorState()
    const outcome = yield* executeHeadless(runtime, stores, { _tag: 'Drop', location: { _tag: 'Inventory', slotIndex: 0 } }, state)
    expect(outcome).toEqual({ _tag: 'Completed', selected: { _tag: 'Inventory', slotIndex: HOTBAR_START } })
    expect(state.selected()).toEqual({ _tag: 'Inventory', slotIndex: HOTBAR_START })
    const held = Effect.map(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema), ({ state: { inventory } }) => inventory.slots.flatMap((slot) => slot === undefined ? [] : [[slot.item, slot.count]]))
    expect(yield* held).toEqual([['iron_ingot', 3]])
    expect((yield* pose).yawRadians).toBeCloseTo(before.yawRadians)
    const thrown = (yield* runtime.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)).state.items[0]
    expect(thrown).toMatchObject({ item: 'cobblestone', count: 64 })
    // Ahead is the way of -sin and -cos of the yaw.
    expect(Math.sin(before.yawRadians) * (thrown!.feetPosition.x - before.feetPosition.x) + Math.cos(before.yawRadians) * (thrown!.feetPosition.z - before.feetPosition.z)).toBeGreaterThan(0)
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Drop', location: { _tag: 'Inventory', slotIndex: 0 } }, state)).toEqual({ _tag: 'Failed', reason: 'Unavailable' })
  }))

  it.effect('preserves snapshot failures and rejects equipment selections', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>()
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Select', location: { _tag: 'Equipment', slot: 'offhand' } })).toEqual({ _tag: 'Failed', reason: 'Unavailable' })
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Drop', location: { _tag: 'Equipment', slot: 'offhand' } })).toEqual({ _tag: 'Failed', reason: 'Unavailable' })
    const cause = new ReplicatedOwnerUnknown({ ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID })
    const broken = { ...runtime, coordinator: { ...runtime.coordinator, snapshot: () => Effect.fail(cause) } }
    expect(yield* executeHeadless(broken, stores, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: 0 } })).toEqual({ _tag: 'Failed', reason: 'Unavailable', cause })
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Equip', location: { _tag: 'Equipment', slot: 'head' } })).toEqual({ _tag: 'Failed', reason: 'Unavailable' })
    expect(yield* executeHeadless(broken, stores, { _tag: 'Equip', location: { _tag: 'Inventory', slotIndex: 0 } })).toEqual({ _tag: 'Failed', reason: 'Unavailable', cause })
  }))
})
