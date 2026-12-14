import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, RandomSeed, blockIdOf, blockPosition } from '@nerima-games/mc-kernel'
import { craftGrid, HOTBAR_START, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { craftHeadless } from '../../src/headless/crafting.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'

describe('headless crafting', () => {
  it.effect('crafts from the committed inventory and preserves failures', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>()
    yield* world.inventory.add('oak_log', 1)
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const grid = Result.getOrThrow(craftGrid(2, 2, ['oak_log', undefined, undefined, undefined]))
    const first = yield* craftHeadless(runtime, stores, { _tag: 'Craft', grid })
    expect(first).toMatchObject({ _tag: 'Crafted', output: { item: 'oak_planks', count: 4 } })
    const before = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const second = yield* craftHeadless(runtime, stores, { _tag: 'Craft', grid })
    expect(second._tag).toBe('MissingIngredients')
    const after = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(after).toStrictEqual(before)
    const invalid = Result.getOrThrow(craftGrid(2, 2, ['oak_planks', undefined, undefined, 'oak_planks']))
    expect((yield* craftHeadless(runtime, stores, { _tag: 'Craft', grid: invalid }))._tag).toBe('NoMatch')
  }))

  it.effect('accepts every hand-sized grid and a reachable rectangular station grid', () => Effect.gen(function* () {
    const table = Option.getOrThrow(blockIdOf('crafting_table'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,64,3', table]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    yield* world.inventory.add('oak_log', 4)
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    for (const [width, height, cells] of [
      [1, 1, ['oak_log']],
      [1, 2, ['oak_log', undefined]],
      [2, 1, ['oak_log', undefined]],
      [2, 2, ['oak_log', undefined, undefined, undefined]],
    ] as const) {
      const grid = Result.getOrThrow(craftGrid(width, height, cells))
      expect((yield* craftHeadless(runtime, stores, { _tag: 'Craft', grid }))._tag).toBe('Crafted')
    }
    const grid = Result.getOrThrow(craftGrid(3, 2, ['oak_planks', undefined, 'oak_planks', 'oak_planks', 'oak_planks', 'oak_planks']))
    const tallGrid = Result.getOrThrow(craftGrid(2, 3, ['oak_planks', 'oak_planks', 'oak_planks', 'oak_planks', 'oak_planks', undefined]))
    expect((yield* craftHeadless(runtime, stores, { _tag: 'Craft', grid: tallGrid }))._tag).toBe('StationMissing')
    const station = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(3))
    expect((yield* craftHeadless(runtime, stores, { _tag: 'Craft', grid }))._tag).toBe('StationMissing')
    expect((yield* craftHeadless(runtime, stores, { _tag: 'Craft', grid, station }))._tag).toBe('Crafted')
  }))

  it.effect('requires a reachable crafting table for the 3 by 3 grid', () => Effect.gen(function* () {
    const table = Option.getOrThrow(blockIdOf('crafting_table'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,64,3', table], ['12,64,3', table]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    yield* world.inventory.add('oak_planks', 3)
    yield* world.inventory.add('stick', 2)
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const grid = Result.getOrThrow(craftGrid(3, 3, ['oak_planks', 'oak_planks', 'oak_planks', undefined, 'stick', undefined, undefined, 'stick', undefined]))
    const missing = yield* craftHeadless(runtime, stores, { _tag: 'Craft', grid })
    expect(missing._tag).toBe('StationMissing')
    const far = blockPosition(BlockAxis(12), BlockAxis(64), BlockAxis(3))
    expect((yield* craftHeadless(runtime, stores, { _tag: 'Craft', grid, station: far }))._tag).toBe('OutOfReach')
    const absent = blockPosition(BlockAxis(3), BlockAxis(64), BlockAxis(3))
    expect((yield* craftHeadless(runtime, stores, { _tag: 'Craft', grid, station: absent }))._tag).toBe('StationMissing')
    const near = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(3))
    expect(yield* craftHeadless(runtime, stores, { _tag: 'Craft', grid, station: near })).toMatchObject({ _tag: 'Crafted', output: { item: 'wooden_pickaxe' } })
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const pickaxeSlot = storage.state.inventory.slots.findIndex((slot) => slot?.item === 'wooden_pickaxe')
    expect(pickaxeSlot).toBeGreaterThanOrEqual(0)
    expect(pickaxeSlot).toBeLessThan(HOTBAR_START)
  }))
})
