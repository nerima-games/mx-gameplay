import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, RandomSeed, StackCount, blockIdOf, blockPosition } from '@nerima-games/mc-kernel'
import { craftGrid, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { executeHeadless } from '../../apps/progression-bot/headless-executor.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'

const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

describe('craft and smelt executor', () => {
  it.effect('changes inventory and furnace through operations while preserving failures', () => Effect.gen(function* () {
    const furnace = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(3))
    const block = Option.getOrThrow(blockIdOf('furnace'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['2,64,3', block], ['2,63,4', stone]]), loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    yield* world.inventory.add('oak_log', 1)
    yield* world.inventory.add('raw_iron', 1)
    yield* world.inventory.add('coal', 1)
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const grid = Result.getOrThrow(craftGrid(1, 1, ['oak_log']))
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Craft', grid })).toEqual({ _tag: 'Completed' })
    expect((yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots.some((slot) => slot?.item === 'oak_planks')).toBe(true)
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Craft', grid })).toEqual({ _tag: 'Failed', reason: 'MissingItems' })
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Smelt', station: furnace, operation: { _tag: 'InsertInput', item: 'raw_iron', count: StackCount(1) } })).toEqual({ _tag: 'Completed' })
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Smelt', station: furnace, operation: { _tag: 'CollectOutput' } })).toEqual({ _tag: 'Failed', reason: 'NoFuel' })
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Smelt', station: furnace, operation: { _tag: 'InsertFuel', item: 'coal', count: StackCount(1) } })).toEqual({ _tag: 'Completed' })
    for (let tick = 0; tick < 201; tick += 1) yield* runtime.tick(idle)
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Smelt', station: furnace, operation: { _tag: 'CollectOutput' } })).toEqual({ _tag: 'Completed' })
    expect((yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots.some((slot) => slot?.item === 'iron_ingot')).toBe(true)
  }))
})
