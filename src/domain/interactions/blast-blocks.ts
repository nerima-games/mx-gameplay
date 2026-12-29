import { Effect, Result } from 'effect'
import { BlockAxis, blockPosition, blockPositionKeyOf, type BlockId, type BlockPosition } from '@nerima-games/mc-kernel'
import { ExplosionPower, explosionBlockOf, explosionBlockReach, type ExplosionBlock, type ExplosionBlockReader } from '@nerima-games/mc-sim'
import type { EntityWorldQueryFailure } from '../entities/entity-world-cell.js'

export const explosionReadPositions = (
  center: Readonly<{ x: number; y: number; z: number }>,
  power: number,
): Effect.Effect<ReadonlyArray<BlockPosition>, unknown> => Effect.gen(function* () {
  const reach = explosionBlockReach(ExplosionPower(power))
  const axisRange = (coordinate: number) => Effect.gen(function* () {
    const first = BlockAxis.result(Math.floor(coordinate - reach))
    const last = BlockAxis.result(Math.floor(coordinate + reach))
    if (Result.isFailure(first)) return yield* Effect.fail(first.failure)
    if (Result.isFailure(last)) return yield* Effect.fail(last.failure)
    const values: Array<BlockPosition['x']> = []
    for (let index = 0; index <= last.success - first.success; index += 1) {
      values.push(Result.getOrThrow(BlockAxis.result(first.success + index)))
    }
    return values
  })
  const [xs, ys, zs] = yield* Effect.all([axisRange(center.x), axisRange(center.y), axisRange(center.z)])
  const positions: BlockPosition[] = []
  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) positions.push(blockPosition(x, y, z))
    }
  }
  return positions
})

export const explosionBlockReaderWithFaults = (
  blocks: ReadonlyArray<Readonly<{
    position: BlockPosition
    reading: Readonly<{ _tag: 'Block'; block: BlockId }>
      | Readonly<{ _tag: 'ChunkNotLoaded' }>
      | Readonly<{ _tag: 'OutOfWorld' }>
  }>>,
): Readonly<{ reader: ExplosionBlockReader; faults: ReadonlyArray<EntityWorldQueryFailure> }> => {
  const resolved = blocks.map(({ position: cell, reading }) => reading._tag === 'Block'
    ? Result.map(
        Result.mapError(explosionBlockOf(reading.block, { blueSkull: false }), (failure): EntityWorldQueryFailure =>
          failure._tag === 'ExplosionValidationFailure'
            ? { _tag: 'EntityWorldUnregisteredBlockId', cell, blockId: reading.block }
            : { _tag: 'EntityWorldRegistryFailure', cell, failure }),
        (block) => ({ cell, block }),
      )
    : Result.succeed(undefined))
  const byPosition = new Map<string, ExplosionBlock>()
  const faults: EntityWorldQueryFailure[] = []
  for (const entry of resolved) {
    if (Result.isFailure(entry)) faults.push(entry.failure)
    else if (entry.success !== undefined) byPosition.set(blockPositionKeyOf(entry.success.cell), entry.success.block)
  }
  return { reader: ({ x, y, z }) => byPosition.get(`${String(x)},${String(y)},${String(z)}`), faults }
}

export const explosionBlockReader = (
  blocks: Parameters<typeof explosionBlockReaderWithFaults>[0],
): Result.Result<ExplosionBlockReader, EntityWorldQueryFailure> => {
  const { reader, faults } = explosionBlockReaderWithFaults(blocks)
  const firstFault = faults[0]
  return firstFault === undefined ? Result.succeed(reader) : Result.fail(firstFault)
}
