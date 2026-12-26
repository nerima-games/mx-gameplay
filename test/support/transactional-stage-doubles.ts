import {
  BucketService,
  BucketServiceLayer,
  InventoryService,
  makeBucketService,
  makeWorldCommitCoordinator,
  PROJECTILE_REPLICATED_OWNER_ID,
  TNT_REPLICATED_OWNER_ID,
  WorldCommitCoordinator,
  type EntitySerialExhausted,
  type InventoryServiceApi,
  type ItemStackFailure,
  type PlayerStorageFailure,
  type RecipeFailure,
  type WorldCommitCoordinatorError,
} from '@nerima-games/mc-sim'
import {
  AIR_BLOCK_ID,
  WorldIdSchema,
  chunkCoordOfBlock,
  localCoordOfBlock,
  type BlockId,
  type BlockPosition,
  type Dimension,
} from '@nerima-games/mc-kernel'
import {
  ChunkStore,
  blockIndex,
  type ChunkBiomeType,
  type ChunkStoreApi,
  type ChunkStoreError,
} from '@nerima-games/mc-worldgen'
import { Effect, Layer, Ref, Schema } from 'effect'
import { makeInMemoryWorld, type WorldInputFailure } from '../../src/domain/in-memory-world.js'
import {
  GAMEPLAY_BREWING_OWNER_ID,
  GAMEPLAY_CROPS_OWNER_ID,
  GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
  GAMEPLAY_FISHING_OWNER_ID,
  GAMEPLAY_FISHING_ENCHANTMENTS_OWNER_ID,
  GAMEPLAY_PLAYER_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
  GAMEPLAY_TNT_SOURCES_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
  GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
  gameplayOwnerRegistrations,
  type GameplayOwnerInitialState,
  type GameplayOwnerRegistrationFailure,
} from '../../src/stages/gameplay-owner-registrations.js'
import type { GameplayStageCommitServices } from '../../src/stages/registration-core.js'
import type { ChunkStoreDouble, StoreCalls } from './chunk-store-double.js'

const WORLD_ID = Schema.decodeUnknownSync(WorldIdSchema)('gameplay-stage-tests')

/** Inject a corrupt persisted id after the valid chunk has been loaded. */
export const injectRawBlockId = (
  store: ChunkStoreApi,
  position: BlockPosition,
  block: BlockId,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const chunk = yield* store.peek(chunkCoordOfBlock(position))
    if (chunk === undefined) return yield* Effect.die(new Error('Raw block injection requires a loaded chunk'))

    const local = localCoordOfBlock(position)
    const index = blockIndex(local.lx, local.ly, local.lz)
    if (!Reflect.set(chunk.blocks, index, block)) {
      return yield* Effect.die(new Error('Raw block injection could not update the chunk buffer'))
    }
  })

export const makeTransactionalChunkStoreDouble = (
  initial: ReadonlyMap<string, BlockId>,
  loaded: ReadonlyArray<string>,
): Effect.Effect<
  ChunkStoreDouble,
  | WorldInputFailure
  | ItemStackFailure
  | RecipeFailure
  | PlayerStorageFailure
  | EntitySerialExhausted
  | ChunkStoreError
> =>
  Effect.gen(function* () {
    const world = yield* makeInMemoryWorld({
      world: { blocks: initial, loaded: new Set(loaded) },
    })
    const calls = yield* Ref.make<StoreCalls>({ reads: 0, writes: 0, peeks: 0 })
    const backing = world.chunkStore
    const api: ChunkStoreApi = {
      ...backing,
      getBlock: (position) =>
        Effect.flatMap(
          Ref.update(calls, (current) => ({ ...current, reads: current.reads + 1 })),
          () => backing.getBlock(position),
        ),
      getLight: (position) =>
        Effect.flatMap(
          Ref.update(calls, (current) => ({ ...current, reads: current.reads + 1 })),
          () => backing.getLight(position),
        ),
      peek: (coord) =>
        Effect.map(
          Effect.flatMap(
            Ref.update(calls, (current) => ({ ...current, peeks: current.peeks + 1 })),
            () => backing.peek(coord),
          ),
          (chunk) => chunk === undefined
            ? undefined
            : {
                ...chunk,
                // The in-memory world omits generated biome data; provide the
                // default biome so spawn-search tests exercise the full chunk API.
                biomes: Array.from(
                  { length: 256 },
                  (_, index): ChunkBiomeType => chunk.biomes[index] ?? 'PLAINS',
                ),
              },
        ),
      setBlock: (position, block, state) =>
        Effect.flatMap(
          Ref.update(calls, (current) => ({ ...current, writes: current.writes + 1 })),
          () => backing.setBlock(position, block, state),
        ),
      publish: (prepared) =>
        Effect.flatMap(
          Ref.update(calls, (current) => ({ ...current, writes: current.writes + 1 })),
          () => backing.publish(prepared),
        ),
    }

    return {
      api,
      layer: Layer.succeed(ChunkStore, api),
      calls: Ref.get(calls),
      blockAt: (position: BlockPosition) =>
        Effect.map(backing.getBlock(position), (reading) =>
          reading._tag === 'Block' && reading.block !== AIR_BLOCK_ID ? reading.block : undefined,
        ),
    }
  })

export const makeGameplayCommitServices = (
  store: ChunkStoreApi,
  inventory: InventoryServiceApi,
  initial: GameplayOwnerInitialState = {},
  // Chunk store per dimension for coordinator reads; every dimension reads `store` when omitted.
  storeFor: (dimension: Dimension) => ChunkStoreApi = () => store,
): Effect.Effect<
  GameplayStageCommitServices,
  WorldCommitCoordinatorError | GameplayOwnerRegistrationFailure
> =>
  Effect.gen(function* () {
    const initialStorage = yield* inventory.storageSnapshot
    const ownerInitialState = Object.hasOwn(initial, 'playerStorage')
      ? initial
      : { ...initial, playerStorage: initialStorage }
    const owners = yield* Effect.fromResult(gameplayOwnerRegistrations(ownerInitialState))
    const coordinator = yield* makeWorldCommitCoordinator({
      world: WORLD_ID,
      owners,
      chunkStores: { forDimension: storeFor },
    })
    const bucketService = yield* makeBucketService().pipe(
      Effect.provideService(WorldCommitCoordinator, coordinator),
    )
    return {
      coordinator,
      bucketService,
      playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID,
      playerStorageOwnerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      cropOwnerId: GAMEPLAY_CROPS_OWNER_ID,
      droppedItemsOwnerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
      experienceOrbsOwnerId: GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      villagerTradesOwnerId: GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
      brewingOwnerId: GAMEPLAY_BREWING_OWNER_ID,
      fishingOwnerId: GAMEPLAY_FISHING_OWNER_ID,
      fishingEnchantmentsOwnerId: GAMEPLAY_FISHING_ENCHANTMENTS_OWNER_ID,
      entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID,
      tntSourcesOwnerId: GAMEPLAY_TNT_SOURCES_OWNER_ID,
      statusEffectsOwnerId: GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
      projectileOwnerId: PROJECTILE_REPLICATED_OWNER_ID,
      tntOwnerId: TNT_REPLICATED_OWNER_ID,
    }
  })


export const gameplayCommitServicesLayer: Layer.Layer<
  BucketService | WorldCommitCoordinator,
  WorldCommitCoordinatorError | GameplayOwnerRegistrationFailure,
  ChunkStore | InventoryService
> = Layer.provideMerge(
  BucketServiceLayer,
  Layer.effect(
    WorldCommitCoordinator,
    Effect.gen(function* () {
      const store = yield* ChunkStore
      const inventory = yield* InventoryService
      const initialStorage = yield* inventory.storageSnapshot
      const owners = yield* Effect.fromResult(gameplayOwnerRegistrations({ playerStorage: initialStorage }))
      return yield* makeWorldCommitCoordinator({
        world: WORLD_ID,
        owners,
        chunkStores: { forDimension: () => store },
      })
    }),
  ),
)
