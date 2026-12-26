import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, BlockId, NonNegativeTickCount, RandomSeed, blockIdOf, blockPosition } from '@nerima-games/mc-kernel'
import { PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option } from 'effect'
import { executeHeadless, makeExecutorState } from '../../apps/progression-bot/headless-executor.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'

describe('place executor', () => {
  it.effect('places the selected table and consumes it', () => Effect.gen(function* () {
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const table = Option.getOrThrow(blockIdOf('crafting_table'))
    const target = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(2))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['2,63,2', stone], ['2,63,4', stone]]), loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    yield* world.inventory.add('crafting_table', 1)
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const state = makeExecutorState()
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: 0 } }, state)).toMatchObject({ _tag: 'Completed' })
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Place', target }, state)).toEqual({ _tag: 'Completed' })
    expect(yield* world.chunkStore.getBlock(target)).toMatchObject({ _tag: 'Block', block: table })
    expect((yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots.some((slot) => slot?.item === 'crafting_table')).toBe(false)
  }))

  it.effect.each([
    ['at the end of a staircase', 'stone', 15, 4.5], ['near the edge at the end of a staircase', 'stone', 15, 4.9],
    ['at the end of a bridge', 'stone', 2, 4.5], ['near the edge at the end of a bridge', 'stone', 2, 4.9],
    ['at the end of a roof', 'nether_brick', 15, 4.5],
  ] as const)('lays the next floor %s, where nothing in sight holds it, and stays on its feet', ([, floor, east, z]) => Effect.gen(function* () {
    const underfoot = Option.getOrThrow(blockIdOf(floor))
    const blocks = new Map<string, typeof underfoot>()
    for (let x = 2; x <= east; x += 1) for (let south = 0; south <= 4; south += 1) blocks.set(`${x},63,${south}`, underfoot)
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, z), yawRadians: 0, pitchRadians: 0 } })
    yield* world.inventory.add('cobblestone', 1)
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const state = makeExecutorState()
    yield* executeHeadless(runtime, stores, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: 0 } }, state)
    const target = blockPosition(BlockAxis(2), BlockAxis(63), BlockAxis(5))
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Place', target }, state)).toEqual({ _tag: 'Completed' })
    expect(yield* world.chunkStore.getBlock(target)).toMatchObject({ _tag: 'Block', block: Option.getOrThrow(blockIdOf('cobblestone')) })
    expect((yield* runtime.observe).pose.feetPosition.y).toBe(64)
    // Without the new floor its own still holds it up, no longer sneaking.
    yield* world.chunkStore.setBlock(target, BlockId(0))
    yield* executeHeadless(runtime, stores, { _tag: 'Wait', ticks: NonNegativeTickCount(20) }, state)
    const { feetPosition: feet } = (yield* runtime.observe).pose
    expect(feet.y).toBe(64)
    expect(feet.x).toBeCloseTo(2.5, 1)
    expect(feet.z).toBeLessThan(5.3)
  }))

  it.effect.each(['stone', 'nether_brick'] as const)('does not lean out over a floor of %s for a cell that only touches its own at the corner', (floor) => Effect.gen(function* () {
    const underfoot = Option.getOrThrow(blockIdOf(floor))
    const blocks = new Map<string, typeof underfoot>()
    for (let x = 0; x <= 15; x += 1) for (let z = 0; z <= 4; z += 1) blocks.set(`${x},63,${z}`, underfoot)
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(8.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    yield* world.inventory.add('cobblestone', 1)
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const state = makeExecutorState()
    yield* executeHeadless(runtime, stores, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: 0 } }, state)
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Place', target: blockPosition(BlockAxis(9), BlockAxis(63), BlockAxis(5)) }, state)).toEqual({ _tag: 'Failed', reason: 'OutOfReach' })
    const { feetPosition: feet } = (yield* runtime.observe).pose
    expect(feet.y).toBe(64)
    expect(feet.z).toBeCloseTo(4.5, 1)
  }))
})
