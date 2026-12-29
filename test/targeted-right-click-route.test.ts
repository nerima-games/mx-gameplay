import { describe, expect, it } from '@effect/vitest'
import { Effect, Option, Result } from 'effect'

import { BlockId, blockIdOf, type BlockPosition } from '@nerima-games/mc-kernel'
import { cellKey, chunkKey, chunkOf, makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import { targetedRightClickRoute } from '../src/stages/targeted-right-click-route'
import { blockPosition, position as fixturePosition } from './support/coordinate-fixtures.js'
import { injectRawBlockId } from './support/transactional-stage-doubles.js'

const TARGET = blockPosition(0, 1, 0)
const BEHIND_TARGET = blockPosition(0, 1, -1)
const SPAWN_POSE = {
  feetPosition: fixturePosition(0.5, 0, 2.5),
  yawRadians: 0,
  pitchRadians: 0,
}
const CRAFTING_TABLE_ID = Option.getOrThrow(blockIdOf('crafting_table'))
const CHEST_ID = Option.getOrThrow(blockIdOf('chest'))
const SHULKER_BOX_ID = Option.getOrThrow(blockIdOf('shulker_box'))
const DIRT_ID = Option.getOrThrow(blockIdOf('dirt'))
// 60_000: inside kernel's `BlockId` brand range ([0, 65535], a storage bound)
// but far outside its registry (~120 rows), so it is genuinely unregistered
// rather than out-of-range-invalid — `999_999` used to stand in for this
// before the mirror's unbranded `BlockId` was repointed to kernel's real,
// range-validated one.
const UNKNOWN_BLOCK_ID = 60_000

const makeTargetedWorld = (block: number, loaded: boolean = true) =>
  Effect.gen(function* () {
    const world = yield* makeInMemoryWorld({
      world: {
        blocks: new Map([[cellKey(TARGET), BlockId(block)]]),
        loaded: loaded
          ? [chunkKey(chunkOf(TARGET)), chunkKey(chunkOf(BEHIND_TARGET))]
          : [],
      },
      spawnPose: SPAWN_POSE,
    })
    return { ...world, pose: yield* world.player.pose }
  })

describe('targetedRightClickRoute', () => {
  it.effect.each(['water', 'lava'] as const)('finds a chest behind %s', (fluid) =>
    Effect.gen(function* () {
      const world = yield* makeTargetedWorld(CHEST_ID)
      yield* world.chunkStore.setBlock(blockPosition(0, 1, 1), Option.getOrThrow(blockIdOf(fluid)))
      expect(yield* targetedRightClickRoute(world.chunkStore, world.pose)).toEqual({
        kind: 'storage', at: TARGET, block: 'chest',
      })
    }),
  )

  it.effect('resolves a crafting-table route from player targeting state', () =>
    Effect.gen(function* () {
      const world = yield* makeTargetedWorld(CRAFTING_TABLE_ID)
      const route = yield* targetedRightClickRoute(world.chunkStore, world.pose)

      expect(route).toEqual({ kind: 'craftingTable', at: TARGET })
    }),
  )

  it.effect('preserves chest identity through targeting and routing', () =>
    Effect.gen(function* () {
      const world = yield* makeTargetedWorld(CHEST_ID)

      expect(yield* targetedRightClickRoute(world.chunkStore, world.pose)).toEqual({
        kind: 'storage',
        at: TARGET,
        block: 'chest',
      })
    }),
  )

  it.effect('preserves shulker-box identity through targeting and routing', () =>
    Effect.gen(function* () {
      const world = yield* makeTargetedWorld(SHULKER_BOX_ID)

      expect(yield* targetedRightClickRoute(world.chunkStore, world.pose)).toEqual({
        kind: 'storage',
        at: TARGET,
        block: 'shulker_box',
      })
    }),
  )

  it.effect('returns undefined when the targeted block has no right-click route', () =>
    Effect.gen(function* () {
      const world = yield* makeTargetedWorld(DIRT_ID)
      const route = yield* targetedRightClickRoute(world.chunkStore, world.pose)

      expect(route).toBeUndefined()
    }),
  )

  it.effect('honors a shorter maximum targeting distance', () =>
    Effect.gen(function* () {
      const world = yield* makeTargetedWorld(CRAFTING_TABLE_ID)
      const route = yield* targetedRightClickRoute(
        world.chunkStore,
        world.pose,
        0.5,
      )

      expect(route).toBeUndefined()
    }),
  )

  it.effect('returns a typed failure for an explicitly undefined maximum distance', () =>
    Effect.gen(function* () {
      const world = yield* makeTargetedWorld(CRAFTING_TABLE_ID)
      const result = yield* Effect.result(
        targetedRightClickRoute(world.chunkStore, world.pose, undefined as unknown as number),
      )

      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) {
        expect(result.failure).toMatchObject({
          _tag: 'TargetedRightClickRouteInputFailure',
          field: 'maxDistance',
          reason: 'undefined',
        })
      }
    }),
  )

  it.effect('propagates a typed player-pose failure', () =>
    Effect.gen(function* () {
      const world = yield* makeTargetedWorld(CRAFTING_TABLE_ID)
      const result = yield* Effect.result(targetedRightClickRoute(world.chunkStore, {
        ...world.pose,
        yawRadians: Number.NaN,
      }))

      expect(Result.isFailure(result)).toBe(true)
    }),
  )

  it.effect('propagates a typed block-id failure from the world read', () =>
    Effect.gen(function* () {
      const world = yield* makeTargetedWorld(CRAFTING_TABLE_ID)
      const store = {
        ...world.chunkStore,
        getBlock: (_position: BlockPosition) =>
          Effect.succeed({ _tag: 'Block' as const, block: 70_000 as never }),
      }
      const result = yield* Effect.result(targetedRightClickRoute(store, world.pose))

      expect(Result.isFailure(result)).toBe(true)
    }),
  )

  it.effect('supports asynchronous block reads without reading a coordinate twice', () =>
    Effect.gen(function* () {
      const world = yield* makeTargetedWorld(CRAFTING_TABLE_ID)
      const readCounts = new Map<string, number>()
      const store = {
        ...world.chunkStore,
        getBlock: (position: BlockPosition) =>
          Effect.promise(async () => {
            const key = cellKey(position)
            readCounts.set(key, (readCounts.get(key) ?? 0) + 1)
            return Effect.runSync(world.chunkStore.getBlock(position))
          }),
      }

      const route = yield* targetedRightClickRoute(store, world.pose)

      expect(route).toEqual({ kind: 'craftingTable', at: TARGET })
      expect(readCounts.get(cellKey(TARGET))).toBe(1)
      expect(readCounts.has(cellKey(BEHIND_TARGET))).toBe(false)
      expect([...readCounts.values()].every((count) => count === 1)).toBe(true)
    }),
  )

  it.effect('returns undefined when the ray crosses only air', () =>
    Effect.gen(function* () {
      const world = yield* makeTargetedWorld(0)

      expect(
        yield* targetedRightClickRoute(world.chunkStore, world.pose),
      ).toBeUndefined()
    }),
  )

  it.effect('preserves the ChunkNotLoaded reading when the ray enters an unloaded chunk', () =>
    Effect.gen(function* () {
      const world = yield* makeTargetedWorld(CRAFTING_TABLE_ID, false)

      expect(yield* targetedRightClickRoute(world.chunkStore, world.pose)).toMatchObject({
        _tag: 'ChunkNotLoaded',
      })
    }),
  )

  it.effect('looks past the cells above the build limit to the block on the top layer', () =>
    Effect.gen(function* () {
      const top = blockPosition(0, 255, 0)
      const world = yield* makeInMemoryWorld({
        world: { blocks: new Map([[cellKey(top), CRAFTING_TABLE_ID]]), loaded: [chunkKey(chunkOf(top))] },
        spawnPose: { feetPosition: fixturePosition(0.5, 256, 0.5), yawRadians: 0, pitchRadians: -Math.PI / 2 },
      })

      expect(yield* targetedRightClickRoute(world.chunkStore, yield* world.player.pose))
        .toEqual({ kind: 'craftingTable', at: top })
    }),
  )

  it.effect('finds nothing when the whole ray is outside the world', () =>
    Effect.gen(function* () {
      const world = yield* makeTargetedWorld(CRAFTING_TABLE_ID)
      const store = {
        ...world.chunkStore,
        getBlock: (_position: BlockPosition) => Effect.succeed({ _tag: 'OutOfWorld' as const }),
      }

      expect(yield* targetedRightClickRoute(store, world.pose)).toBeUndefined()
    }),
  )

  it.effect('returns a typed failure for an unknown non-air block id', () =>
    Effect.gen(function* () {
      const world = yield* makeTargetedWorld(DIRT_ID)
      yield* injectRawBlockId(world.chunkStore, TARGET, BlockId(UNKNOWN_BLOCK_ID))
      const result = yield* Effect.result(targetedRightClickRoute(world.chunkStore, world.pose))

      expect(result).toStrictEqual(Result.fail({
        _tag: 'UnknownTargetBlockId',
        position: TARGET,
        blockId: BlockId(UNKNOWN_BLOCK_ID),
      }))
    }),
  )
})
