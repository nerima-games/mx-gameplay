/**
 * A persisted world with the real chunk store, the real commit coordinator and
 * the real interaction and fluid stages. `open` is what a host does after a
 * reload: a new store, coordinator and frame state over the same save.
 */
import { makeEntityManagerDouble } from './entity-manager-double'
import { FrameServicesLayer } from './frame-services'
import { emptySlots, makeInventoryDouble } from './inventory-service-double'
import { makePlayerServiceDouble, SPAWN_POSE } from './player-service-double'
import { makeGameplayCommitServices } from './transactional-stage-doubles'
import { blockPosition } from './coordinate-fixtures'
import { makeTimeService } from '@nerima-games/mc-sim'
import {
  ChunkAxis,
  DeltaTimeSecs,
  blockIdOf,
  chunkCoord,
  itemStack,
  StackCount,
  type BlockId,
  type BlockPosition,
  type Dimension,
} from '@nerima-games/mc-kernel'
import { StoragePort, makeInMemoryStorage, type StorageService } from '@nerima-games/mc-save'
import {
  ChunkCapacity,
  makeChunkPersistence,
  makePersistentChunkStore,
  type ChunkStoreApi,
} from '@nerima-games/mc-worldgen'
import { Effect, Option, Result } from 'effect'
import { cellKey, makeInMemoryWorld } from '../../src/domain/in-memory-world'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame'
import type { BucketItemType, BucketUseOutcome } from '../../src/domain/interactions/use-bucket'
import {
  drainItemUseResults,
  gameplayStages,
  makeGameplayFrameState,
  requestBucketUse,
} from '../../src/stages/registration'
import { GAMEPLAY_STAGE_IDS } from '../../src/stages/stage-ids'

export const id = (name: Parameters<typeof blockIdOf>[0]): BlockId => Option.getOrThrow(blockIdOf(name))

export const COORD = chunkCoord(ChunkAxis(0), ChunkAxis(0))
export const FLOOR_Y = 63

export type Cell = readonly [BlockPosition, BlockId]

export const floor = (): ReadonlyArray<Cell> =>
  Array.from({ length: 256 }, (_, index): Cell => [
    blockPosition(index % 16, FLOOR_Y, Math.floor(index / 16)),
    id('stone'),
  ])

/** A save holding one chunk with `cells`, every one of them in its default state. */
export const makeSave = (cells: ReadonlyArray<Cell>, dimension: Dimension = 'overworld') =>
  Effect.gen(function* () {
    const storage = yield* makeInMemoryStorage
    const world = yield* makeInMemoryWorld({
      world: {
        blocks: new Map(cells.map(([position, block]) => [cellKey(position), block])),
        loaded: ['0,0'],
      },
    })
    const chunk = yield* world.chunkStore.snapshot(COORD)
    if (chunk === undefined) return yield* Effect.die(new Error('the fixture chunk is not resident'))
    const persistence = yield* makeChunkPersistence({ worldId: 'bucket-scene', dimension }).pipe(
      Effect.provideService(StoragePort, storage),
    )
    // The in-memory source generates no biomes, and the save format requires them.
    yield* persistence.save({ ...chunk, biomes: Array.from({ length: 256 }, () => 'PLAINS' as const) })
    return storage
  })

const openStore = (storage: StorageService, dimension: Dimension) =>
  Effect.gen(function* () {
    const store = yield* makePersistentChunkStore(
      () => Effect.die(new Error('the fixture save holds every chunk the scene reads')),
      { worldId: 'bucket-scene', dimension },
      ChunkCapacity(16),
    ).pipe(Effect.provideService(StoragePort, storage))
    yield* store.load(COORD)
    return store
  })

export const open = (storage: StorageService, dimension: Dimension = 'overworld') =>
  Effect.gen(function* () {
    const store: ChunkStoreApi = yield* openStore(storage, dimension)
    const state = yield* makeGameplayFrameState
    const inventory = yield* makeInventoryDouble([
      Result.getOrThrow(itemStack('water_bucket', StackCount(1))),
      Result.getOrThrow(itemStack('water_bucket', StackCount(1))),
      Result.getOrThrow(itemStack('lava_bucket', StackCount(1))),
      Result.getOrThrow(itemStack('lava_bucket', StackCount(1))),
      Result.getOrThrow(itemStack('bucket', StackCount(1))),
      ...emptySlots().slice(5),
    ])
    const player = yield* makePlayerServiceDouble()
    const commit = yield* makeGameplayCommitServices(store, inventory.api, {
      playerPose: { ...SPAWN_POSE, feetPosition: { ...SPAWN_POSE.feetPosition, dimension } },
    })
    const roster = yield* makeEntityManagerDouble<MobBehaviour>()
    const time = yield* makeTimeService()
    const stages = gameplayStages(
      state, store, roster.api, inventory.api, player.api, time, undefined, {}, commit,
    )
    const run = (stageId: string) =>
      Effect.suspend(() => {
        const stage = stages.find((candidate) => candidate.id === stageId)
        return stage === undefined
          ? Effect.die(new Error(`missing stage ${stageId}`))
          : stage.run(DeltaTimeSecs(0.016)).pipe(Effect.provide(FrameServicesLayer))
      })

    let requests = 0
    const useBucket = (position: BlockPosition, heldItem: BucketItemType) =>
      Effect.gen(function* () {
        requests += 1
        yield* requestBucketUse(state, `bucket-${String(requests)}`, position, heldItem, dimension)
        yield* run(GAMEPLAY_STAGE_IDS.interactions)
        const [result] = yield* drainItemUseResults(state)
        if (result?.action !== 'UseBucket') return yield* Effect.die(new Error('no bucket result'))
        return result.outcome satisfies BucketUseOutcome
      })

    const tick = (count: number) =>
      Effect.forEach(Array.from({ length: count }), () => run(GAMEPLAY_STAGE_IDS.fluids), { discard: true })

    const cellsOf = (block: BlockId) =>
      Effect.gen(function* () {
        const found: Array<{ readonly position: BlockPosition; readonly level: unknown }> = []
        for (let y = FLOOR_Y; y < FLOOR_Y + 8; y += 1) {
          for (let x = 0; x < 16; x += 1) {
            for (let z = 0; z < 16; z += 1) {
              const position = blockPosition(x, y, z)
              const reading = yield* store.getBlockWithState(position)
              if (reading._tag === 'Block' && reading.block === block) {
                found.push({ position, level: reading.state?.['level'] })
              }
            }
          }
        }
        return found
      })

    /** Unload writes the dirty chunk, so the next `open` reads exactly what was saved. */
    const save = store.unload(COORD)

    return { store, state, inventory, commit, useBucket, tick, cellsOf, save }
  })
