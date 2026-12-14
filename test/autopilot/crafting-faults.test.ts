import { describe, expect, it } from '@effect/vitest'
import { RandomSeed } from '@nerima-games/mc-kernel'
import { craftGrid, ReplicatedOwnerUnknown } from '@nerima-games/mc-sim'
import { Effect, Result } from 'effect'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { craftHeadless } from '../../src/headless/crafting.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'

describe('headless crafting commit failures', () => {
  it.effect('returns failure without consuming material when snapshot or commit fails', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>()
    yield* world.inventory.add('oak_log', 1)
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const grid = Result.getOrThrow(craftGrid(2, 2, ['oak_log', undefined, undefined, undefined]))
    const action = { _tag: 'Craft' as const, grid }
    const error = new ReplicatedOwnerUnknown({ ownerId: GAMEPLAY_PLAYER_OWNER_ID })
    const brokenPlayer = { ...runtime, coordinator: { ...runtime.coordinator, snapshot: () => Effect.fail(error) } }
    expect((yield* craftHeadless(brokenPlayer, stores, action))._tag).toBe('Failed')
    const brokenStorage = { ...runtime, coordinator: { ...runtime.coordinator, snapshot: (owner: Parameters<typeof runtime.coordinator.snapshot>[0], schema: Parameters<typeof runtime.coordinator.snapshot>[1]) => owner === GAMEPLAY_PLAYER_STORAGE_OWNER_ID ? Effect.fail(error) : runtime.coordinator.snapshot(owner, schema) } }
    expect((yield* craftHeadless(brokenStorage, stores, action))._tag).toBe('Failed')
    const brokenCommit = { ...runtime, coordinator: { ...runtime.coordinator, commit: () => Effect.fail(error) } }
    expect(yield* craftHeadless(brokenCommit, stores, action)).toEqual({ _tag: 'Failed', cause: error })
    expect((yield* craftHeadless(runtime, stores, action))._tag).toBe('Crafted')
  }))
})
