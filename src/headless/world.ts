/** Physics reads a fixed chunk window for one tick; the runtime opens a new window at the next tick. */
import { BLOCK_PROPERTY_DEFAULTS, DimensionIdSchema, isEmpty, resolvedBlockOfId } from '@nerima-games/mc-kernel'
import { blockEnvironmentFromKernel, BlockLength, BlocksPerSecond, HalfHeight, type BlockIdAt } from '@nerima-games/mc-physics'
import type { SimPhysicsConfig, WorldCommitCoordinatorApi } from '@nerima-games/mc-sim'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Result, Schema } from 'effect'
import { PLAYER_HALF_HEIGHT, PLAYER_HALF_WIDTH } from '../domain/interactions/place-block.js'
import { UNREADABLE_BLOCK, type ChunkWindow } from '../domain/chunk-window.js'
import type { GameplayBlockStateWorldApi } from '../stages/gameplay-block-state-world.js'

export const runtimePhysics = (
  window: ChunkWindow,
  options: Readonly<{ stepHeight: BlockLength; walkSpeed: BlocksPerSecond; jumpSpeed: BlocksPerSecond }>,
): SimPhysicsConfig => {
  const blockPropertiesAt: SimPhysicsConfig['resolve']['blockPropertiesAt'] = (x, y, z) => {
    const block = window.blockAt(x, y, z)
    if (block === UNREADABLE_BLOCK) return Result.succeed(BLOCK_PROPERTY_DEFAULTS)
    if (isEmpty(block)) return Result.succeed(null)
    return Result.map(resolvedBlockOfId(block), (resolved) => resolved?.properties ?? null)
  }
  const blockIdAt: BlockIdAt = (x, y, z) => {
    const block = window.blockAt(x, y, z)
    return block === UNREADABLE_BLOCK ? null : block
  }
  return {
    resolve: {
      blockPropertiesAt,
      environment: blockEnvironmentFromKernel(blockIdAt),
      halfWidth: BlockLength(PLAYER_HALF_WIDTH),
      halfHeight: HalfHeight(PLAYER_HALF_HEIGHT),
      stepHeight: options.stepHeight,
    },
    walkSpeed: options.walkSpeed,
    jumpSpeed: options.jumpSpeed,
  }
}

export const runtimeBlockStateWorld = (
  stores: ChunkStoreRegistryApi,
  coordinator: WorldCommitCoordinatorApi,
): GameplayBlockStateWorldApi => ({
  forDimension: (dimension, boundChanges, expectedRevision) => ({
    read: (position) => stores.forDimension(dimension).getBlockWithState(position).pipe(
      Effect.map((reading) => reading._tag === 'Block'
        ? { _tag: 'Found' as const, cell: { block: reading.block, state: reading.state ?? {} } }
        : { _tag: 'Unavailable' as const, reason: reading._tag }),
      Effect.orDie,
    ),
    write: (edits, changes) => Effect.gen(function* () {
      const revision = expectedRevision ?? (yield* coordinator.revision)
      const dimensionRevision = yield* coordinator.dimensionRevision(dimension)
      const result = yield* Effect.result(coordinator.commit({
        expectedRevision: revision,
        expectedDimensions: [{ dimension, expectedRevision: dimensionRevision }],
        changes: [...boundChanges ?? [], ...changes ?? []],
        blockWrite: {
          world: coordinator.worldId,
          expectedWorldRevision: revision,
          dimension: Schema.decodeUnknownSync(DimensionIdSchema)(dimension),
          expectedDimensionRevision: dimensionRevision,
          edits,
        },
      }))
      if (Result.isSuccess(result)) return { _tag: 'Written' as const }
      if (result.failure._tag === 'WorldRevisionConflict' || result.failure._tag === 'DimensionRevisionConflict'
        || result.failure._tag === 'WorldWriteChunkUnavailable'
        || (result.failure._tag === 'WorldWriteStale' && result.failure.actualRevision._tag === 'None')) {
        return { _tag: 'Unsupported' as const, operation: 'writeState' as const }
      }
      return yield* Effect.die(result.failure)
    }),
  }),
})
