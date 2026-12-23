import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, RandomSeed, StackCount, blockIdOf, blockPosition } from '@nerima-games/mc-kernel'
import { ReplicatedOwnerUnknown } from '@nerima-games/mc-sim'
import { Effect, Option } from 'effect'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeHeadlessFurnacePort } from '../../src/headless/furnace.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'

describe('headless furnace commit failures', () => {
  it.effect('does not move items when snapshot or commit fails', () => Effect.gen(function* () {
    const block = Option.getOrThrow(blockIdOf('furnace'))
    const station = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(3))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,64,3', block]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    yield* world.inventory.add('raw_iron', 1)
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const error = new ReplicatedOwnerUnknown({ ownerId: GAMEPLAY_PLAYER_OWNER_ID })
    const action = { _tag: 'Smelt' as const, station, operation: { _tag: 'InsertInput' as const, item: 'raw_iron' as const, count: StackCount(1) } }
    const brokenPlayer = { ...runtime.coordinator, snapshot: () => Effect.fail(error) }
    const first = makeHeadlessFurnacePort(brokenPlayer, stores, () => Effect.void)
    expect((yield* first.port.operate(action))._tag).toBe('Failed')
    const brokenStorage = { ...runtime.coordinator, snapshot: (owner: Parameters<typeof runtime.coordinator.snapshot>[0], schema: Parameters<typeof runtime.coordinator.snapshot>[1]) => owner === GAMEPLAY_PLAYER_STORAGE_OWNER_ID ? Effect.fail(error) : runtime.coordinator.snapshot(owner, schema) }
    const second = makeHeadlessFurnacePort(brokenStorage, stores, () => Effect.void)
    expect((yield* second.port.operate(action))._tag).toBe('Failed')
    const brokenCommit = { ...runtime.coordinator, commit: () => Effect.fail(error) }
    const third = makeHeadlessFurnacePort(brokenCommit, stores, () => Effect.void)
    expect(yield* third.port.operate(action)).toEqual({ _tag: 'Failed', cause: error })
    expect(yield* third.port.snapshot).toEqual([])
    expect((yield* runtime.furnace.operate(action))._tag).toBe('Transferred')
  }))
})
