import { describe, expect, it } from '@effect/vitest'
import { RandomSeed } from '@nerima-games/mc-kernel'
import { craftGrid, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Result } from 'effect'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { craftHeadless } from '../../src/headless/crafting.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'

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
})
