import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, BlockId, RandomSeed, StackCount, blockIdOf, blockPosition } from '@nerima-games/mc-kernel'
import { Effect, Option, Schema } from 'effect'
import { CHUNK_NOT_LOADED } from '@nerima-games/mc-worldgen'
import { PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { DroppedItemOwnerSnapshotSchema } from '../../src/domain/entities/dropped-item.js'
import { GAMEPLAY_DROPPED_ITEMS_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { makeHeadlessFurnacePort } from '../../src/headless/furnace.js'
import { position } from '../support/coordinate-fixtures.js'

const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }
const furnace = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(3))

describe('headless furnace', () => {
  it.effect('transfers materials and advances through ordinary runtime ticks', () => Effect.gen(function* () {
    const block = Option.getOrThrow(blockIdOf('furnace'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,64,3', block], ['2,63,4', stone]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    yield* world.inventory.add('raw_iron', 1)
    yield* world.inventory.add('coal', 1)
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), { forDimension: () => world.chunkStore })
    const insert = yield* runtime.furnace.operate({ _tag: 'Smelt', station: furnace, operation: { _tag: 'InsertInput', item: 'raw_iron', count: StackCount(1) } })
    expect(insert._tag).toBe('Transferred')
    const noFuel = yield* runtime.furnace.operate({ _tag: 'Smelt', station: furnace, operation: { _tag: 'CollectOutput' } })
    expect(noFuel._tag).toBe('NoFuel')
    const fuel = yield* runtime.furnace.operate({ _tag: 'Smelt', station: furnace, operation: { _tag: 'InsertFuel', item: 'coal', count: StackCount(1) } })
    expect(fuel._tag).toBe('Transferred')
    for (let tick = 0; tick < 201; tick += 1) yield* runtime.tick(idle)
    const observed = yield* runtime.observe
    expect(observed.furnaces[0]?.state.output?.item).toBe('iron_ingot')
    const collected = yield* runtime.furnace.operate({ _tag: 'Smelt', station: furnace, operation: { _tag: 'CollectOutput' } })
    expect(collected).toMatchObject({ _tag: 'Collected', output: { item: 'iron_ingot', count: 1 } })
    yield* world.chunkStore.setBlock(furnace, BlockId(0))
    yield* runtime.tick(idle)
    expect((yield* runtime.observe).furnaces).toEqual([])
    expect((yield* runtime.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)).state.items).toEqual([])
  }))

  it.effect('keeps the remaining burn time while empty and smelts the next input with it', () => Effect.gen(function* () {
    const block = Option.getOrThrow(blockIdOf('furnace'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,64,3', block], ['2,63,4', stone]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    yield* world.inventory.add('raw_iron', 2)
    yield* world.inventory.add('coal', 1)
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), { forDimension: () => world.chunkStore })
    const insert = runtime.furnace.operate({ _tag: 'Smelt', station: furnace, operation: { _tag: 'InsertInput', item: 'raw_iron', count: StackCount(1) } })
    const collect = runtime.furnace.operate({ _tag: 'Smelt', station: furnace, operation: { _tag: 'CollectOutput' } })
    yield* insert
    yield* runtime.furnace.operate({ _tag: 'Smelt', station: furnace, operation: { _tag: 'InsertFuel', item: 'coal', count: StackCount(1) } })
    for (let tick = 0; tick < 201; tick += 1) yield* runtime.tick(idle)
    yield* collect
    const emptied = (yield* runtime.observe).furnaces[0]?.state
    expect(emptied?.fuelTimeRemainingSecs).toBeGreaterThan(0)
    for (let tick = 0; tick < 100; tick += 1) yield* runtime.tick(idle)
    expect((yield* runtime.observe).furnaces[0]?.state).toEqual(emptied)
    yield* insert
    for (let tick = 0; tick < 201; tick += 1) yield* runtime.tick(idle)
    expect(yield* collect).toMatchObject({ _tag: 'Collected', output: { item: 'iron_ingot', count: 1 } })
  }))

  it.effect('drops the contents when a furnace block is removed', () => Effect.gen(function* () {
    const block = Option.getOrThrow(blockIdOf('furnace'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,64,3', block], ['2,63,4', stone]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    yield* world.inventory.add('raw_iron', 1)
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), { forDimension: () => world.chunkStore })
    expect((yield* runtime.furnace.operate({ _tag: 'Smelt', station: furnace, operation: { _tag: 'InsertInput', item: 'raw_iron', count: StackCount(1) } }))._tag).toBe('Transferred')
    yield* world.chunkStore.setBlock(furnace, BlockId(0))
    yield* runtime.tick(idle)
    expect((yield* runtime.observe).furnaces).toStrictEqual([])
    const drops = yield* runtime.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
    expect(drops.state.items.map((drop) => drop.behaviour.item)).toContain('raw_iron')
  }))

  it.effect('retains the state while the furnace chunk is unloaded', () => Effect.gen(function* () {
    const block = Option.getOrThrow(blockIdOf('furnace'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,64,3', block]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    yield* world.inventory.add('raw_iron', 1)
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), { forDimension: () => world.chunkStore })
    let loaded = true
    const stores = { forDimension: () => ({ ...world.chunkStore, getBlock: (target: typeof furnace) => loaded ? world.chunkStore.getBlock(target) : Effect.succeed(CHUNK_NOT_LOADED) }) }
    const port = makeHeadlessFurnacePort(runtime.coordinator, stores, () => Effect.void)
    expect((yield* port.port.operate({ _tag: 'Smelt', station: furnace, operation: { _tag: 'InsertInput', item: 'raw_iron', count: StackCount(1) } }))._tag).toBe('Transferred')
    const before = yield* port.port.snapshot
    loaded = false
    yield* port.advance(1)
    expect(yield* port.port.snapshot).toEqual(before)
  }))

  it.effect('does not consume items when the furnace slot is full', () => Effect.gen(function* () {
    const block = Option.getOrThrow(blockIdOf('furnace'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,64,3', block]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    yield* world.inventory.add('raw_iron', 65)
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), { forDimension: () => world.chunkStore })
    const fill = { _tag: 'Smelt' as const, station: furnace, operation: { _tag: 'InsertInput' as const, item: 'raw_iron' as const, count: StackCount(64) } }
    expect((yield* runtime.furnace.operate(fill))._tag).toBe('Transferred')
    const before = yield* runtime.observe
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const result = yield* runtime.furnace.operate({ ...fill, operation: { ...fill.operation, count: StackCount(1) } })
    expect(result._tag).toBe('NoRoom')
    expect((yield* runtime.observe).furnaces).toEqual(before.furnaces)
    expect(yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).toEqual(storage)
  }))

  it.effect('keeps furnaces at the same coordinates in different dimensions separate', () => Effect.gen(function* () {
    const block = Option.getOrThrow(blockIdOf('furnace'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,64,3', block]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    yield* world.inventory.add('raw_iron', 2)
    yield* world.inventory.add('coal', 1)
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), { forDimension: () => world.chunkStore })
    const action = { _tag: 'Smelt' as const, station: furnace, operation: { _tag: 'InsertInput' as const, item: 'raw_iron' as const, count: StackCount(1) } }
    expect((yield* runtime.furnace.operate(action))._tag).toBe('Transferred')
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    const nether = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)({ pose: { ...player.state.pose, feetPosition: { ...player.state.pose.feetPosition, dimension: 'nether' } } })
    yield* runtime.coordinator.commit({ expectedRevision: player.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_OWNER_ID, state: nether }] })
    expect((yield* runtime.furnace.operate(action))._tag).toBe('Transferred')
    expect((yield* runtime.furnace.operate({ _tag: 'Smelt', station: furnace, operation: { _tag: 'InsertFuel', item: 'coal', count: StackCount(1) } }))._tag).toBe('Transferred')
    const entries = (yield* runtime.observe).furnaces
    expect(entries).toHaveLength(2)
    expect(entries.find((entry) => entry.dimension === 'overworld')?.state.fuel).toBeUndefined()
    expect(entries.find((entry) => entry.dimension === 'nether')?.state.fuel?.item).toBe('coal')
  }))

  it.effect('reports unavailable stations, missing material, and invalid recipes', () => Effect.gen(function* () {
    const block = Option.getOrThrow(blockIdOf('furnace'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,64,3', block]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    yield* world.inventory.add('stick', 1)
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), { forDimension: () => world.chunkStore })
    const input = { _tag: 'InsertInput' as const, item: 'raw_iron' as const, count: StackCount(1) }
    const missing = blockPosition(BlockAxis(3), BlockAxis(64), BlockAxis(3))
    expect((yield* runtime.furnace.operate({ _tag: 'Smelt', station: missing, operation: input }))._tag).toBe('StationMissing')
    const far = blockPosition(BlockAxis(15), BlockAxis(64), BlockAxis(3))
    expect((yield* runtime.furnace.operate({ _tag: 'Smelt', station: far, operation: input }))._tag).toBe('OutOfReach')
    expect((yield* runtime.furnace.operate({ _tag: 'Smelt', station: furnace, operation: input }))._tag).toBe('InsufficientItems')
    expect((yield* runtime.furnace.operate({ _tag: 'Smelt', station: furnace, operation: { _tag: 'InsertInput', item: 'stick', count: StackCount(1) } }))._tag).toBe('NoRecipe')
    expect((yield* runtime.furnace.operate({ _tag: 'Smelt', station: furnace, operation: { _tag: 'InsertFuel', item: 'raw_iron', count: StackCount(1) } }))._tag).toBe('NoFuel')
    expect((yield* runtime.observe).furnaces).toStrictEqual([])
  }))
})
