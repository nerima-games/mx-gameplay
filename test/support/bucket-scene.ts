/**
 * A saved world with the real chunk store, the real commit coordinator and the
 * real interaction and fluid stages. `open` is what a host does after a reload:
 * a new store, coordinator and frame state over the encoded chunks.
 */
import { makeEntityManagerDouble } from './entity-manager-double'
import { FrameServicesLayer } from './frame-services'
import { emptySlots, makeInventoryDouble } from './inventory-service-double'
import { makePlayerServiceDouble, SPAWN_POSE } from './player-service-double'
import { makeGameplayCommitServices } from './transactional-stage-doubles'
import { blockPosition } from './coordinate-fixtures'
import { makeTimeService } from '@nerima-games/mc-sim'
import type { InventoryDouble } from './inventory-service-double'
import {
  ChunkAxis,
  DeltaTimeSecs,
  blockIdOf,
  chunkCoord,
  itemStack,
  StackCount,
  type BlockId,
  type BlockPosition,
  type ChunkCoord,
  type Dimension,
} from '@nerima-games/mc-kernel'
import {
  CHUNK_FORMAT,
  ChunkCapacity,
  makeChunkStore,
  type ChunkStoreApi,
  type ChunkWithBlockStates,
} from '@nerima-games/mc-worldgen'
import { Effect, Option, Result, Schema } from 'effect'
import { cellKey, makeInMemoryWorld } from '../../src/domain/in-memory-world'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame'
import type { BucketItemType, BucketUseOutcome } from '../../src/domain/interactions/use-bucket'
import {
  drainItemUseResults,
  gameplayStages,
  makeGameplayFrameState,
  requestBucketUse,
  type GameplayFrameState,
} from '../../src/stages/registration'
import type { GameplayStageCommitServices } from '../../src/stages/registration-core'
import { GAMEPLAY_STAGE_IDS } from '../../src/stages/stage-ids'

export const id = (name: Parameters<typeof blockIdOf>[0]): BlockId => Option.getOrThrow(blockIdOf(name))

export const COORD: ChunkCoord = chunkCoord(ChunkAxis(0), ChunkAxis(0))
export const FLOOR_Y = 63

export type Cell = readonly [BlockPosition, BlockId]

export const floor = (): ReadonlyArray<Cell> =>
  Array.from({ length: 256 }, (_, index): Cell => [
    blockPosition(index % 16, FLOOR_Y, Math.floor(index / 16)),
    id('stone'),
  ])

type EncodedChunk = Schema.Codec.Encoded<typeof CHUNK_FORMAT.schema>

/** The saved chunks; every one of them is resident after `open`. */
export type Save = ReadonlyArray<EncodedChunk>

/** Whether the four chunks around the scene are resident and empty, or not loaded at all. */
export type Surroundings = 'loaded' | 'unloaded'

const encodeChunk = (chunk: ChunkWithBlockStates): EncodedChunk =>
  Schema.encodeSync(CHUNK_FORMAT.schema)(chunk)

const AROUND = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const

/** A save holding `cells` in chunk 0,0, every one of them in its default state. */
export const makeSave = (
  cells: ReadonlyArray<Cell>,
  surroundings: Surroundings = 'loaded',
): Effect.Effect<Save> =>
  Effect.gen(function* () {
    const coords = [
      COORD,
      ...(surroundings === 'loaded' ? AROUND.map(([cx, cz]) => chunkCoord(ChunkAxis(cx), ChunkAxis(cz))) : []),
    ]
    const world = yield* makeInMemoryWorld({
      world: {
        blocks: new Map(cells.map(([position, block]) => [cellKey(position), block])),
        loaded: coords.map(({ cx, cz }) => `${String(cx)},${String(cz)}`),
      },
    })
    return yield* Effect.forEach(coords, (coord) =>
      Effect.flatMap(world.chunkStore.snapshot(coord), (chunk) =>
        chunk === undefined
          ? Effect.die(new Error('a fixture chunk is not resident'))
          // The in-memory source generates no biomes, and the save format requires them.
          : Effect.succeed(encodeChunk({ ...chunk, biomes: Array.from({ length: 256 }, () => 'PLAINS' as const) }))))
  }).pipe(Effect.orDie)

const openStore = (save: Save) =>
  Effect.gen(function* () {
    const chunks = save.map((encoded) => Schema.decodeUnknownSync(CHUNK_FORMAT.schema)(encoded))
    const store = yield* makeChunkStore(
      (coord) => {
        const chunk = chunks.find((candidate) => candidate.coord.cx === coord.cx && candidate.coord.cz === coord.cz)
        return chunk === undefined
          ? Effect.die(new Error('the fixture save holds every chunk the scene loads'))
          : Effect.succeed(chunk)
      },
      ChunkCapacity(16),
    )
    for (const { coord } of chunks) yield* store.load(coord)
    return { store, coords: chunks.map(({ coord }) => coord) }
  })

export type SceneCell = Readonly<{ position: BlockPosition; level: unknown }>

export type Scene = Readonly<{
  store: ChunkStoreApi
  state: GameplayFrameState
  inventory: InventoryDouble
  commit: GameplayStageCommitServices
  useBucket: (position: BlockPosition, heldItem: BucketItemType) => Effect.Effect<BucketUseOutcome>
  tick: (count: number) => Effect.Effect<void>
  cellsOf: (block: BlockId) => Effect.Effect<ReadonlyArray<SceneCell>>
  save: Effect.Effect<Save>
}>

export const open = (saved: Save, dimension: Dimension = 'overworld'): Effect.Effect<Scene> =>
  Effect.gen(function* () {
    const { store, coords } = yield* openStore(saved)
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
      playerPose: SPAWN_POSE,
      dimension,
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
        if (result === undefined || !('action' in result) || result.action !== 'UseBucket') return yield* Effect.die(new Error('no bucket result'))
        return result.outcome satisfies BucketUseOutcome
      })

    const tick = (count: number) =>
      Effect.forEach(Array.from({ length: count }), () => run(GAMEPLAY_STAGE_IDS.fluids), { discard: true })

    const cellsOf = (block: BlockId) =>
      Effect.gen(function* () {
        const found: Array<SceneCell> = []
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
      }).pipe(Effect.orDie)

    const save = Effect.forEach(coords, (coord) =>
      Effect.flatMap(store.snapshot(coord), (chunk) =>
        chunk === undefined
          ? Effect.die(new Error('a scene chunk was unloaded'))
          : Effect.succeed(encodeChunk(chunk)))).pipe(Effect.orDie)

    return { store, state, inventory, commit, useBucket, tick, cellsOf, save }
  }).pipe(Effect.orDie)
