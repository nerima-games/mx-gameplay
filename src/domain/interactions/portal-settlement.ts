import {
  AIR_BLOCK_ID, BlockAxis, DimensionIdSchema,
  blockIdOf, blockPosition, blockPositionKeyOf,
  type BlockId, type BlockPosition, type Dimension,
} from '@nerima-games/mc-kernel'
import { PlayerStorageSnapshotSchema, WorldRevisionConflict, type ReplicatedOwnerId, type WorldCommitCoordinatorApi, type WorldCommitCoordinatorError } from '@nerima-games/mc-sim'
import { Effect, Option, Ref, Result, Schema } from 'effect'

const portal = Option.getOrThrow(blockIdOf('nether_portal'))
const obsidian = Option.getOrThrow(blockIdOf('obsidian'))
const offsets = [[-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1]] as const
type Reading = BlockId | 'unloaded'
export type PortalSettlementFailure = WorldCommitCoordinatorError | Readonly<{ _tag: 'PortalSettlementIncomplete' }>

const adjacent = (cell: BlockPosition): ReadonlyArray<BlockPosition | undefined> => offsets.map(([dx, dy, dz]) => {
  const x = Result.getOrUndefined(BlockAxis.result(cell.x + dx))
  const y = Result.getOrUndefined(BlockAxis.result(cell.y + dy))
  const z = Result.getOrUndefined(BlockAxis.result(cell.z + dz))
  return x === undefined || y === undefined || z === undefined ? undefined : blockPosition(x, y, z)
})

/**
 * Extinguish every nether portal that the removal of `origins` left without a complete frame,
 * and drop the removed cells from `candidates`.
 *
 * Call it after the write that removed `origins` has committed. A failure leaves that write in
 * place and removes no portal block.
 */
export const settleNetherPortals = (
  coordinator: WorldCommitCoordinatorApi,
  ownerId: ReplicatedOwnerId,
  candidates: Ref.Ref<ReadonlyMap<Dimension, ReadonlyArray<BlockPosition>>>,
  dimension: Dimension,
  origins: ReadonlyArray<BlockPosition>,
): Effect.Effect<void, PortalSettlementFailure> => Effect.gen(function* () {
  if (origins.length === 0) return
  const forget = (keys: ReadonlySet<string>) => Ref.update(candidates, (current) => {
    const next = new Map(current)
    const positions = current.get(dimension)
    if (positions !== undefined) next.set(dimension, positions.filter((position) => !keys.has(blockPositionKeyOf(position))))
    return next
  })
  yield* forget(new Set(origins.map(blockPositionKeyOf)))
  const revision = yield* coordinator.revision
  const dimensionRevision = yield* coordinator.dimensionRevision(dimension)
  const cache = new Map<string, Reading>()
  const removed = new Map<string, BlockPosition>()
  let frontier = new Map<string, BlockPosition>()
  for (const origin of origins) for (const neighbor of adjacent(origin)) {
    if (neighbor !== undefined) frontier.set(blockPositionKeyOf(neighbor), neighbor)
  }
  while (frontier.size > 0) {
    const reads = new Map<string, BlockPosition>()
    for (const cell of frontier.values()) for (const position of [cell, ...adjacent(cell)]) {
      if (position === undefined) continue
      const key = blockPositionKeyOf(position)
      if (!cache.has(key)) reads.set(key, position)
    }
    if (reads.size > 0) {
      const observed = yield* coordinator.observe(ownerId, PlayerStorageSnapshotSchema,
        [...reads.values()].map((position) => ({ dimension, position })))
      if (observed.revision !== revision) return yield* Effect.fail(new WorldRevisionConflict({ expected: revision, actual: observed.revision }))
      for (const { position, reading } of observed.blocks) {
        cache.set(blockPositionKeyOf(position), reading._tag === 'Block' ? reading.block : reading._tag === 'ChunkNotLoaded' ? 'unloaded' : AIR_BLOCK_ID)
      }
      if ([...reads.keys()].some((key) => !cache.has(key))) return yield* Effect.fail({ _tag: 'PortalSettlementIncomplete' as const })
    }
    const next = new Map<string, BlockPosition>()
    for (const cell of frontier.values()) {
      const key = blockPositionKeyOf(cell)
      if (removed.has(key) || cache.get(key) !== portal) continue
      const neighbors = adjacent(cell).map((position): Reading => {
        if (position === undefined) return AIR_BLOCK_ID
        const neighborKey = blockPositionKeyOf(position)
        return removed.has(neighborKey) ? AIR_BLOCK_ID : Option.getOrThrow(Option.fromNullishOr(cache.get(neighborKey)))
      })
      const supported = (reading: Reading | undefined) => reading === portal || reading === obsidian || reading === 'unloaded'
      const isPortal = (reading: Reading | undefined) => reading === portal || reading === 'unloaded'
      const axis = (a: Reading | undefined, b: Reading | undefined) => supported(a) && supported(b) && (isPortal(a) || isPortal(b))
      if (supported(neighbors[2]) && supported(neighbors[3]) && (axis(neighbors[0], neighbors[1]) || axis(neighbors[4], neighbors[5]))) continue
      removed.set(key, cell)
      for (const neighbor of adjacent(cell)) if (neighbor !== undefined) next.set(blockPositionKeyOf(neighbor), neighbor)
    }
    frontier = next
  }
  if (removed.size > 0) {
    const writeDimension = Schema.decodeUnknownSync(DimensionIdSchema)(dimension)
    yield* coordinator.commit({
      expectedRevision: revision,
      expectedDimensions: [{ dimension, expectedRevision: dimensionRevision }],
      changes: [],
      blockWrite: { world: coordinator.worldId, expectedWorldRevision: revision, dimension: writeDimension,
        expectedDimensionRevision: dimensionRevision, edits: [...removed.values()].map((position) => ({ position, block: AIR_BLOCK_ID })) },
    })
  }
  yield* forget(new Set(removed.keys()))
})
