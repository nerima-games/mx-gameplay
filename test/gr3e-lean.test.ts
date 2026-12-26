// Measurement only.
import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, NonNegativeTickCount, RandomSeed, blockIdOf, blockPosition } from '@nerima-games/mc-kernel'
import { Effect, Option } from 'effect'
import { executeHeadless, makeExecutorState } from '../apps/progression-bot/headless-executor.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../src/headless/runtime.js'
import { position } from './support/coordinate-fixtures.js'

describe('leaning out', () => {
  it.effect.each([
    ['at the end of a staircase', 'stone', 15, 4.5], ['near the edge at the end of a staircase', 'stone', 15, 4.9],
    ['at the end of a bridge', 'stone', 2, 4.5], ['near the edge at the end of a bridge', 'stone', 2, 4.9],
  ] as const)('stays on its feet %s, where it leans out sneaking', ([, floor, east, z]) => Effect.gen(function* () {
    const underfoot = Option.getOrThrow(blockIdOf(floor))
    const blocks = new Map<string, typeof underfoot>()
    for (let x = 2; x <= east; x += 1) for (let south = 0; south <= 4; south += 1) blocks.set(`${x},63,${south}`, underfoot)
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, z), yawRadians: 0, pitchRadians: 0 } })
    yield* world.inventory.add('cobblestone', 1)
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const state = makeExecutorState()
    yield* executeHeadless(runtime, stores, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: 0 } }, state)
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Place', target: blockPosition(BlockAxis(2), BlockAxis(63), BlockAxis(5)) }, state)).toEqual({ _tag: 'Completed' })
    yield* executeHeadless(runtime, stores, { _tag: 'Wait', ticks: NonNegativeTickCount(20) }, state)
    const { feetPosition: feet } = (yield* runtime.observe).pose
    expect(feet.y).toBe(64)
    console.log(`LEAN ${floor} ${east} ${z} ended at ${feet.z}`)
  }))
})
