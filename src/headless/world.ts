import { BLOCK_PROPERTY_DEFAULTS, DimensionIdSchema, blockPosition, isEmpty, resolvedBlockOfId } from '@nerima-games/mc-kernel'
import { blockEnvironmentFromKernel, BlockLength, HalfHeight, type BlockIdAt } from '@nerima-games/mc-physics'
import type { SimPhysicsConfig, WorldCommitCoordinatorApi } from '@nerima-games/mc-sim'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { Effect, Result, Schema } from 'effect'
import { PLAYER_HALF_HEIGHT, PLAYER_HALF_WIDTH } from '../domain/interactions/place-block.js'
import type { GameplayBlockStateWorldApi } from '../stages/gameplay-block-state-world.js'

export const runtimePhysics = (
  store: ChunkStoreApi,
  options: Readonly<{ stepHeight: number; walkSpeed: number; jumpSpeed: number }>,
): SimPhysicsConfig => {
  const blockPropertiesAt: SimPhysicsConfig['resolve']['blockPropertiesAt'] = (x, y, z) => {
    const reading = Effect.runSync(store.getBlock(blockPosition(x, y, z)))
    if (reading._tag !== 'Block') return Result.succeed(BLOCK_PROPERTY_DEFAULTS)
    if (isEmpty(reading.block)) return Result.succeed(null)
    return Result.map(resolvedBlockOfId(reading.block), (resolved) => resolved?.properties ?? null)
  }
  const blockIdAt: BlockIdAt = (x, y, z) => {
    const reading = Effect.runSync(store.getBlock(blockPosition(x, y, z)))
    return reading._tag === 'Block' ? reading.block : null
  }
  return {
    resolve: {
      blockPropertiesAt,
      environment: blockEnvironmentFromKernel(blockIdAt),
      halfWidth: BlockLength(PLAYER_HALF_WIDTH),
      halfHeight: HalfHeight(PLAYER_HALF_HEIGHT),
      stepHeight: BlockLength(options.stepHeight),
    },
    walkSpeed: options.walkSpeed,
    jumpSpeed: options.jumpSpeed,
  }
}

export const runtimeBlockStateWorld = (
  store: ChunkStoreApi,
  coordinator: WorldCommitCoordinatorApi,
): GameplayBlockStateWorldApi => ({
  forDimension: (dimension, boundChanges, expectedRevision) => ({
    read: (position) => store.getBlockWithState(position).pipe(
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
