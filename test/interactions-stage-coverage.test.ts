import { describe, expect, it } from '@effect/vitest'
import {
  AIR_BLOCK_ID,
  AngleRadians,
  AttackRangeDistance,
  DeltaTimeSecs,
  DimensionIdSchema,
  EntityHealthPoints,
  EntitySerial,
  ProjectileIdSchema,
  blockIdOf,
  enchantmentsComponent,
  itemComponents,
  propertyOfBlockId,
  type BlockId,
  type BlockPosition,
} from '@nerima-games/mc-kernel'
import {
  DomainEventBus,
  EntityId,
  FishingApproachTicksSchema,
  FishingBiteWindowTicksSchema,
  FishingElapsedTicksSchema,
  FishingStateSchema,
  FishingWaitTicksSchema,
  InventoryService,
  PlayerStorageSnapshotSchema,
  PlayerServiceSnapshotSchema,
  ProjectileServiceSnapshotSchema,
  PROJECTILE_REPLICATED_OWNER_ID,
  ReplicatedOwnerUnknown,
  SNOWBALL_PROFILE,
  TimeService,
  WorldCommitCoordinator,
  type WorldCommitCoordinatorApi,
  durabilityForItem,
  equipmentItem,
  itemStack,
  launchProjectile,
  makeTimeService,
  type DomainEventBusApi,
  type ProjectileLaunch,
  type Slot,
} from '@nerima-games/mc-sim'
import { Brand, Effect, Layer, Option, Ref, Result, Schema, Stream } from 'effect'
import { ChunkStore } from '@nerima-games/mc-worldgen'
import {
  GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_FISHING_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_PLAYER_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
  GameplayEntityRosterSchema,
} from '../src/stages/gameplay-owner-registrations.js'
import {
  drainItemUseResults,
  drainMeleeAttackResults,
  getMiningProgressFraction,
  getMiningView,
  makeGameplayFrameStateForOwner,
  requestBlockMining,
  requestEnchantmentTableApply,
  requestEnchantmentTableOffers,
  requestFishingReel,
  requestFishingAdvance,
  requestMeleeAttack,
  drainEnchantmentTableResults,
  requestStatusEffect,
  gameplayStages,
} from '../src/stages/registration.js'
import {
  drainGameplayUnsupportedOperations,
  GAMEPLAY_STAGE_IDS,
  entityManagerTag,
} from '../src/stages/registration-core.js'
import { DroppedItemOwnerSnapshotSchema } from '../src/domain/entities/dropped-item.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { makeGameplayStagesWithState } from '../src/stages/gameplay-stage-composition.js'
import { SHULKER_KIND, SPIDER_KIND } from '../src/domain/mob/mob-ecosystem.js'
import { emptyWorldStoreLayer, WATER, world } from './support/chunk-store-double.js'
import { emptyRosterLayer } from './support/entity-manager-double.js'
import { emptyInventoryLayer } from './support/inventory-service-double.js'
import {
  gameplayCommitServicesLayer,
  makeGameplayCommitServices,
  makeTransactionalChunkStoreDouble,
} from './support/transactional-stage-doubles.js'
import { blockPosition, position as fixturePosition } from './support/coordinate-fixtures.js'
import { runFrame } from './support/frame-runner.js'

const FISHING_ACTOR = EntityId('coverage-fisher')
const FISHING_BOBBER = Schema.decodeUnknownSync(ProjectileIdSchema)('coverage-fishing-bobber')
const FISHING_DIMENSION = Schema.decodeUnknownSync(DimensionIdSchema)('overworld')
const FISHING_LAUNCH: ProjectileLaunch = {
  position: fixturePosition(0, 64, 0),
  yawRadians: AngleRadians(0),
  pitchRadians: AngleRadians(0),
  speed: Brand.nominal<ProjectileLaunch['speed']>()(1),
}

const eventBus: DomainEventBusApi = {
  publish: () => Effect.void,
  events: Stream.empty,
}

const FISHING_OPEN_WATER_BOBBER = fixturePosition(8.5, 62.2, 8.5)

/** Water at y 61..62 under air across the 5x4x5 region around FISHING_OPEN_WATER_BOBBER. */
const fishingOpenWaterBlocks = (): ReadonlyArray<readonly [BlockPosition, BlockId]> =>
  Array.from({ length: 25 }, (_, index) => [6 + Math.floor(index / 5), 6 + (index % 5)] as const)
    .flatMap(([x, z]) => [
      [blockPosition(x, 61, z), WATER] as const,
      [blockPosition(x, 62, z), WATER] as const,
    ])

const productionWorld = Layer.provideMerge(
  gameplayCommitServicesLayer,
  Layer.mergeAll(
    emptyWorldStoreLayer,
    emptyRosterLayer,
    Layer.effect(TimeService, makeTimeService()),
    emptyInventoryLayer,
    Layer.succeed(DomainEventBus, eventBus),
  ),
)

const productionWorldWithStore = (storeLayer: Layer.Layer<ChunkStore>) => Layer.provideMerge(
  gameplayCommitServicesLayer,
  Layer.mergeAll(
    storeLayer,
    emptyRosterLayer,
    Layer.effect(TimeService, makeTimeService()),
    emptyInventoryLayer,
    Layer.succeed(DomainEventBus, eventBus),
  ),
)

const storageWithSlots = (
  storage: Schema.Schema.Type<typeof PlayerStorageSnapshotSchema>,
  slots: ReadonlyArray<Slot>,
) => Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)({
  ...storage,
  inventory: { ...storage.inventory, slots },
  inventoryDurability: slots.map((slot) => slot === undefined ? null : durabilityForItem(slot.item)),
})

const MELEE_TARGET_ID = EntityId('coverage-spider')
const meleeTarget = {
  id: MELEE_TARGET_ID,
  kind: SPIDER_KIND,
  feetPosition: fixturePosition(0, 64.72, -2),
  healthPoints: EntityHealthPoints(20),
  behaviour: undefined,
  dimension: 'overworld',
} as const
const closedShulker = { ...meleeTarget, kind: SHULKER_KIND, healthPoints: EntityHealthPoints(5) } as const
const meleeEnchantments = Result.getOrThrow(enchantmentsComponent({
  'minecraft:bane_of_arthropods': 2,
  'minecraft:fire_aspect': 2,
  'minecraft:unbreaking': 3,
}))
const meleeComponents = Result.getOrThrow(itemComponents('diamond_sword', { enchantments: meleeEnchantments }))
const meleePlayerPose = {
  feetPosition: fixturePosition(0, 64, 0),
  yawRadians: 0,
  pitchRadians: 0,
} as const

// Match the passing scenario's owner initialization while exercising the
// production stage builder below.
const meleeWorldWith = (target: typeof meleeTarget | typeof closedShulker) => Layer.provideMerge(
  Layer.effect(
    WorldCommitCoordinator,
    Effect.gen(function* () {
      const store = yield* ChunkStore
      const inventory = yield* InventoryService
      const initialStorage = yield* inventory.storageSnapshot
      const slots: Array<Slot> = [...initialStorage.inventory.slots]
      slots[0] = Result.getOrThrow(itemStack('diamond_sword', 1, { components: meleeComponents }))
      const services = yield* makeGameplayCommitServices(store, inventory, {
        entities: { entities: [target], nextSerial: EntitySerial(1) },
        playerPose: meleePlayerPose,
        playerStorage: storageWithSlots(initialStorage, slots),
      })
      return services.coordinator
    }),
  ),
  Layer.mergeAll(
    emptyWorldStoreLayer,
    emptyRosterLayer,
    Layer.effect(TimeService, makeTimeService()),
    emptyInventoryLayer,
    Layer.succeed(DomainEventBus, eventBus),
  ),
)

/** Server ticks to mine a block without a tier gate by hand: ceil(hardness × 30 / speed 1). */
const handMiningTicks = (blockId: BlockId): number =>
  Math.ceil(Result.getOrThrow(propertyOfBlockId(blockId, 'hardness')) * 30)

const miningPlayerPose = {
  feetPosition: fixturePosition(0, 64, 0),
  yawRadians: 0,
  pitchRadians: 0,
} as const

const aquaAffinityHelmetStorage = (
  storage: Schema.Schema.Type<typeof PlayerStorageSnapshotSchema>,
): Schema.Schema.Type<typeof PlayerStorageSnapshotSchema> => {
  const enchantments = Result.getOrThrow(enchantmentsComponent({ 'minecraft:aqua_affinity': 1 }))
  const components = Result.getOrThrow(itemComponents('iron_helmet', { enchantments }))
  const helmet = Result.getOrThrow(equipmentItem(
    Result.getOrThrow(itemStack('iron_helmet', 1, { components })),
  ))
  return {
    ...storage,
    equipment: {
      ...storage.equipment,
      slots: { ...storage.equipment.slots, head: helmet },
    },
  }
}

const productionMiningWorld = (
  storeLayer: Layer.Layer<ChunkStore>,
  aquaAffinity: boolean,
) => Layer.provideMerge(
  Layer.effect(
    WorldCommitCoordinator,
    Effect.gen(function* () {
      const store = yield* ChunkStore
      const inventory = yield* InventoryService
      const initialStorage = yield* inventory.storageSnapshot
      const playerStorage = aquaAffinity ? aquaAffinityHelmetStorage(initialStorage) : initialStorage
      const services = yield* makeGameplayCommitServices(store, inventory, {
        playerPose: miningPlayerPose,
        playerStorage,
      })
      return services.coordinator
    }),
  ),
  Layer.mergeAll(
    storeLayer,
    emptyRosterLayer,
    Layer.effect(TimeService, makeTimeService()),
    emptyInventoryLayer,
    Layer.succeed(DomainEventBus, eventBus),
  ),
)

/** Run one hand-mining tick against dirt with water at the player's eye block. */
const underwaterHandMiningFraction = (aquaAffinity: boolean) =>
  Effect.gen(function* () {
    const dirt = Option.getOrThrow(blockIdOf('dirt'))
    const position = blockPosition(1, 64, 1)
    const eyePosition = blockPosition(0, 65, 0)
    const transactionalStore = yield* makeTransactionalChunkStoreDouble(
      world([[eyePosition, WATER], [position, dirt]]),
      ['0,0'],
    )
    return yield* Effect.gen(function* () {
      const coordinator = yield* WorldCommitCoordinator
      const state = yield* makeGameplayFrameStateForOwner({
        coordinator,
        vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
      })
      const dimension = Schema.decodeUnknownSync(DimensionIdSchema)('overworld')
      const stages = yield* makeGameplayStagesWithState(state)

      yield* requestBlockMining(state, { position, dimension })
      yield* runFrame(stages, DeltaTimeSecs(1 / 20))
      return yield* getMiningProgressFraction(state)
    }).pipe(Effect.provide(Layer.orDie(productionMiningWorld(transactionalStore.layer, aquaAffinity))))
  })

const droppedStacks = (coordinator: WorldCommitCoordinatorApi) =>
  Effect.map(
    coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema),
    ({ state }) => state.items.map(({ behaviour }) => [behaviour.item, behaviour.count]),
  )

describe('production interactions-stage coverage', () => {
  it.effect('routes arthropod damage, Unbreaking preservation, and Fire Aspect through a melee request', () =>
    Effect.gen(function* () {
      const coordinator = yield* WorldCommitCoordinator
      const state = yield* makeGameplayFrameStateForOwner({
        coordinator,
        vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
      })
      const [entitiesBeforeAttack, playerBeforeAttack, storageBeforeAttack] = yield* Effect.all([
        coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema),
        coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema),
        coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
      ])
      expect(entitiesBeforeAttack.state.entities).toMatchObject([{
        id: MELEE_TARGET_ID,
        feetPosition: fixturePosition(0, 64.72, -2),
      }])
      expect(playerBeforeAttack.state.pose).toMatchObject({
        feetPosition: { dimension: 'overworld', ...fixturePosition(0, 64, 0) },
        yawRadians: 0,
        pitchRadians: 0,
      })
      const initialSeed = yield* Ref.get(state.rollSeed)
      const stages = yield* makeGameplayStagesWithState(state)

      yield* requestMeleeAttack(state, {
        requestId: 'arthropod-enchanted-melee',
        origin: fixturePosition(0, 64, 0),
        direction: fixturePosition(0, 0, 1),
        reach: AttackRangeDistance(3),
        damage: 7,
        toolLocation: { _tag: 'Inventory', slotIndex: 0 },
      })
      yield* runFrame(stages, DeltaTimeSecs(0))

      expect(yield* drainMeleeAttackResults(state)).toStrictEqual([{
        requestId: 'arthropod-enchanted-melee',
        success: true,
        target: { id: MELEE_TARGET_ID, distance: 1.3 },
      }])
      const entitiesAfter = yield* coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      // Vanilla: diamond sword base damage 7 plus Bane II's 2.5 × 2 = 12 total.
      expect(Number(entitiesAfter.state.entities[0]?.healthPoints)).toBe(8)
      expect((yield* Ref.get(state.fireLifecycle)).burningActors).toMatchObject([
        { id: MELEE_TARGET_ID, remainingTicks: 160 },
      ])

      const storageAfterAttack = yield* coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      expect(storageAfterAttack.state.inventoryDurability[0])
        .toStrictEqual(storageBeforeAttack.state.inventoryDurability[0])
      expect(yield* Ref.get(state.rollSeed)).not.toBe(initialSeed)
    }).pipe(Effect.provide(Layer.orDie(meleeWorldWith(meleeTarget)))),
  )

  it.effect('sets a closed shulker alight when its shell lets it survive a Fire Aspect hit', () =>
    Effect.gen(function* () {
      const coordinator = yield* WorldCommitCoordinator
      const state = yield* makeGameplayFrameStateForOwner({ coordinator, vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID })
      const stages = yield* makeGameplayStagesWithState(state)

      yield* requestMeleeAttack(state, {
        requestId: 'shulker-melee',
        origin: fixturePosition(0, 64, 0),
        direction: fixturePosition(0, 0, 1),
        reach: AttackRangeDistance(3),
        damage: 7,
        toolLocation: { _tag: 'Inventory', slotIndex: 0 },
      })
      yield* runFrame(stages, DeltaTimeSecs(0))

      const { state: roster } = yield* coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      // Java's armor formula at 20 points: 7 * (1 - (20 - 4 * 7 / 8) / 25) = 2.38.
      expect(Number(roster.entities[0]?.healthPoints)).toBeCloseTo(2.62, 5)
      expect((yield* Ref.get(state.fireLifecycle)).burningActors).toMatchObject([{ id: MELEE_TARGET_ID }])
    }).pipe(Effect.provide(Layer.orDie(meleeWorldWith(closedShulker)))),
  )

  it.effect('uses an inventory-held fishing rod for a production reel request', () =>
    Effect.gen(function* () {
      // No cast-time record exists, so the reel rebuilds Luck of the Sea from the held rod and
      // open water from the blocks around the bobber.
      const transactionalStore = yield* makeTransactionalChunkStoreDouble(
        world(fishingOpenWaterBlocks()),
        ['0,0'],
      )
      yield* Effect.gen(function* () {
        const coordinator = yield* WorldCommitCoordinator
        const state = yield* makeGameplayFrameStateForOwner({
          coordinator,
          vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
        })
        const storage = yield* coordinator.snapshot(
          GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
          PlayerStorageSnapshotSchema,
        )
        const enchantments = Result.getOrThrow(enchantmentsComponent({
          'minecraft:lure': 1,
          'minecraft:luck_of_the_sea': 3,
        }))
        const components = Result.getOrThrow(itemComponents('fishing_rod', { enchantments }))
        const slots: Array<Slot> = [...storage.state.inventory.slots]
        slots[0] = Result.getOrThrow(itemStack('fishing_rod', 1, { components }))
        const storageWithRod = storageWithSlots(storage.state, slots)
        const fishingCandidate = Schema.decodeUnknownSync(FishingStateSchema)({
          rods: [{ actor: FISHING_ACTOR, bobber: FISHING_BOBBER, phase: 'bite' }],
        })
        const projectileCandidate = Schema.decodeUnknownSync(ProjectileServiceSnapshotSchema)({
          projectiles: [{
            id: FISHING_BOBBER,
            dimension: FISHING_DIMENSION,
            shooter: FISHING_ACTOR,
            kind: 'projectile',
            profile: SNOWBALL_PROFILE,
            projectile: launchProjectile({
              ...FISHING_LAUNCH,
              position: FISHING_OPEN_WATER_BOBBER,
              shooterId: FISHING_ACTOR,
            }),
          }],
        })
        yield* coordinator.commit({
          expectedRevision: storage.revision,
          expectedDimensions: [],
          changes: [
            { ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: storageWithRod },
            { ownerId: GAMEPLAY_FISHING_OWNER_ID, state: fishingCandidate },
            { ownerId: PROJECTILE_REPLICATED_OWNER_ID, state: projectileCandidate },
          ],
        })
        const stages = yield* makeGameplayStagesWithState(state)
        yield* Ref.set(state.rollSeed, 113_335)

        yield* requestFishingReel(state, 'inventory-rod-reel', FISHING_ACTOR, {
          _tag: 'Inventory',
          slotIndex: 0,
        })
        yield* runFrame(stages, DeltaTimeSecs(0))

        expect(yield* drainItemUseResults(state)).toMatchObject([{
          action: 'ReelFishing',
          requestId: 'inventory-rod-reel',
          success: true,
          outcome: { _tag: 'Caught', item: 'name_tag' },
        }])
        const storageAfter = yield* coordinator.snapshot(
          GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
          PlayerStorageSnapshotSchema,
        )
        expect(storageAfter.state.inventoryDurability[0]?.current).toBe(63)
        expect(storageAfter.state.inventory.slots[0]?.item).toBe('fishing_rod')
        expect(storageAfter.state.inventory.slots.some((slot) => slot?.item === 'name_tag')).toBe(true)
      }).pipe(Effect.provide(Layer.orDie(productionWorldWithStore(transactionalStore.layer))))
    }),
  )

  it.effect('reports an invalid fishing wait from the queued public request through production stages', () =>
    Effect.gen(function* () {
      const coordinator = yield* WorldCommitCoordinator
      const state = yield* makeGameplayFrameStateForOwner({
        coordinator,
        vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
      })
      const stages = yield* makeGameplayStagesWithState(state)

      yield* requestFishingAdvance(state, {
        requestId: 'invalid-fishing-wait',
        actor: FISHING_ACTOR,
        elapsedTicks: Schema.decodeUnknownSync(FishingElapsedTicksSchema)(0),
        waitTicks: Brand.nominal<Schema.Schema.Type<typeof FishingWaitTicksSchema>>()(-1),
        approachTicks: Schema.decodeUnknownSync(FishingApproachTicksSchema)(20),
        biteWindowTicks: Schema.decodeUnknownSync(FishingBiteWindowTicksSchema)(20),
        environment: { hasWater: true },
      })
      yield* runFrame(stages, DeltaTimeSecs(0))

      expect(yield* Ref.get(state.operationFailures)).toContainEqual(expect.objectContaining({
        _tag: 'Failed', operation: 'PlanBuild', subject: 'Fishing',
      }))
      expect(yield* Ref.get(state.pendingItemUses)).toStrictEqual([])
    }).pipe(Effect.provide(Layer.orDie(productionWorld))),
  )

  it.effect('uses an empty inventory slot for hand mining, then clears progress when the target is air', () =>
    Effect.gen(function* () {
      const position = blockPosition(1, 64, 1)
      const dirt = Option.getOrThrow(blockIdOf('dirt'))
      const transactionalStore = yield* makeTransactionalChunkStoreDouble(
        world([[position, dirt]]),
        ['0,0'],
      )

      return yield* Effect.gen(function* () {
        const coordinator = yield* WorldCommitCoordinator
        const store = yield* ChunkStore
        const state = yield* makeGameplayFrameStateForOwner({
          coordinator,
          vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
        })
        const storage = yield* coordinator.snapshot(
          GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
          PlayerStorageSnapshotSchema,
        )
        const slots: Array<Slot> = [...storage.state.inventory.slots]
        slots[0] = undefined
        yield* coordinator.commit({
          expectedRevision: storage.revision,
          expectedDimensions: [],
          changes: [{ ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: storageWithSlots(storage.state, slots) }],
        })
        const dimension = Schema.decodeUnknownSync(DimensionIdSchema)('overworld')
        const stages = yield* makeGameplayStagesWithState(state)
        const emptySlot = { _tag: 'Inventory' as const, slotIndex: 0 }

        yield* requestBlockMining(state, { position, dimension, toolLocation: emptySlot })
        yield* runFrame(stages, DeltaTimeSecs(1 / 20))
        expect(yield* getMiningProgressFraction(state)).toBeGreaterThan(0)
        expect(yield* getMiningView(state, null)).toMatchObject({ canHarvest: true, remainingSecs: 0.7 })

        yield* requestBlockMining(state, {
          position,
          dimension,
          toolLocation: emptySlot,
        })
        // Dirt has no tier gate, so hand mining uses divisor 30 and speed 1. The first frame
        // above already advanced one tick; this frame supplies the remaining ticks.
        yield* runFrame(stages, DeltaTimeSecs((handMiningTicks(dirt) - 1) / 20))

        expect(yield* store.getBlock(position)).toStrictEqual({ _tag: 'Block', block: AIR_BLOCK_ID })
        expect(yield* getMiningView(state, null)).toBeNull()

        expect(yield* droppedStacks(coordinator)).toStrictEqual([['dirt', 1]])
        expect(yield* Ref.get(state.operationFailures)).toStrictEqual([])

        yield* requestBlockMining(state, { position, dimension, toolLocation: emptySlot })
        yield* runFrame(stages, DeltaTimeSecs(1 / 20))

        expect(yield* getMiningProgressFraction(state)).toBe(0)
        expect(yield* Ref.get(state.pendingBlockMiningAttempt)).toBeNull()
      }).pipe(Effect.provide(Layer.orDie(productionWorldWithStore(transactionalStore.layer))))
    }),
  )

  it.effect('mines with no selected inventory slot through production stages', () =>
    Effect.gen(function* () {
      const position = blockPosition(2, 64, 1)
      const dirt = Option.getOrThrow(blockIdOf('dirt'))
      const transactionalStore = yield* makeTransactionalChunkStoreDouble(
        world([[position, dirt]]),
        ['0,0'],
      )

      return yield* Effect.gen(function* () {
        const coordinator = yield* WorldCommitCoordinator
        const store = yield* ChunkStore
        const state = yield* makeGameplayFrameStateForOwner({
          coordinator,
          vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
        })
        const dimension = Schema.decodeUnknownSync(DimensionIdSchema)('overworld')
        const stages = yield* makeGameplayStagesWithState(state)

        for (let tick = 0; tick < handMiningTicks(dirt); tick += 1) {
          yield* requestBlockMining(state, { position, dimension })
          yield* runFrame(stages, DeltaTimeSecs(1 / 20))
        }

        expect(yield* store.getBlock(position)).toStrictEqual({ _tag: 'Block', block: AIR_BLOCK_ID })
        expect(yield* droppedStacks(coordinator)).toStrictEqual([['dirt', 1]])
        expect(yield* Ref.get(state.operationFailures)).toStrictEqual([])
      }).pipe(Effect.provide(Layer.orDie(productionWorldWithStore(transactionalStore.layer))))
    }),
  )

  it.effect('mines underwater at full speed when the helmet has Aqua Affinity', () =>
    Effect.gen(function* () {
      const dirt = Option.getOrThrow(blockIdOf('dirt'))
      const dryFraction = 1 / (Result.getOrThrow(propertyOfBlockId(dirt, 'hardness')) * 30)

      expect(yield* underwaterHandMiningFraction(true)).toBeCloseTo(dryFraction, 12)
    }),
  )

  it.effect('mines underwater at one fifth speed without Aqua Affinity', () =>
    Effect.gen(function* () {
      const dirt = Option.getOrThrow(blockIdOf('dirt'))
      const dryFraction = 1 / (Result.getOrThrow(propertyOfBlockId(dirt, 'hardness')) * 30)

      expect(yield* underwaterHandMiningFraction(false)).toBeCloseTo(dryFraction / 5, 12)
    }),
  )

  it.effect('keeps the target block and reports a storage snapshot failure in production mining', () =>
    Effect.gen(function* () {
      const position = blockPosition(1, 64, 1)
      const torch = Option.getOrThrow(blockIdOf('torch'))
      const transactionalStore = yield* makeTransactionalChunkStoreDouble(
        world([[position, torch]]),
        ['0,0'],
      )

      return yield* Effect.gen(function* () {
        const coordinator = yield* WorldCommitCoordinator
        const store = yield* ChunkStore
        const state = yield* makeGameplayFrameStateForOwner({
          coordinator,
          vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
        })
        let failStorageSnapshot = true
        const snapshotFailingCoordinator: WorldCommitCoordinatorApi = {
          ...coordinator,
          snapshot: (ownerId, schema) => {
            if (ownerId === GAMEPLAY_PLAYER_STORAGE_OWNER_ID && failStorageSnapshot) {
              failStorageSnapshot = false
              return Effect.fail(new ReplicatedOwnerUnknown({ ownerId }))
            }
            return coordinator.snapshot(ownerId, schema)
          },
        }
        const stages = yield* makeGameplayStagesWithState(state).pipe(
          Effect.provideService(WorldCommitCoordinator, snapshotFailingCoordinator),
        )
        const dimension = Schema.decodeUnknownSync(DimensionIdSchema)('overworld')

        yield* requestBlockMining(state, { position, dimension })
        yield* runFrame(stages, DeltaTimeSecs(1.5))

        expect(yield* store.getBlock(position)).toStrictEqual({ _tag: 'Block', block: torch })
        expect(yield* Ref.get(state.pendingBlockMiningAttempt)).toBeNull()
        const failure = (yield* Ref.get(state.operationFailures)).find((entry) =>
          entry._tag === 'Failed' && entry.operation === 'OwnerSnapshot' && entry.subject === 'Mining',
        )
        expect(failure?._tag).toBe('Failed')
        expect(failure?.error).toMatchObject({ _tag: 'ReplicatedOwnerUnknown' })
      }).pipe(Effect.provide(Layer.orDie(productionWorldWithStore(transactionalStore.layer))))
    }),
  )

  it.effect('keeps the target block and reports a player snapshot failure in production mining', () =>
    Effect.gen(function* () {
      const position = blockPosition(1, 64, 1)
      const torch = Option.getOrThrow(blockIdOf('torch'))
      const transactionalStore = yield* makeTransactionalChunkStoreDouble(
        world([[position, torch]]),
        ['0,0'],
      )

      return yield* Effect.gen(function* () {
        const coordinator = yield* WorldCommitCoordinator
        const store = yield* ChunkStore
        const state = yield* makeGameplayFrameStateForOwner({
          coordinator,
          vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
        })
        let playerSnapshotCalls = 0
        const snapshotFailingCoordinator: WorldCommitCoordinatorApi = {
          ...coordinator,
          snapshot: (ownerId, schema) => {
            if (ownerId === GAMEPLAY_PLAYER_OWNER_ID) {
              playerSnapshotCalls += 1
              if (playerSnapshotCalls === 2) {
                return Effect.fail(new ReplicatedOwnerUnknown({ ownerId }))
              }
            }
            return coordinator.snapshot(ownerId, schema)
          },
        }
        const stages = yield* makeGameplayStagesWithState(state).pipe(
          Effect.provideService(WorldCommitCoordinator, snapshotFailingCoordinator),
        )
        const dimension = Schema.decodeUnknownSync(DimensionIdSchema)('overworld')

        yield* requestBlockMining(state, { position, dimension })
        yield* runFrame(stages, DeltaTimeSecs(1.5))

        expect(yield* store.getBlock(position)).toStrictEqual({ _tag: 'Block', block: torch })
        expect(yield* getMiningProgressFraction(state)).toBe(0)
        expect(yield* Ref.get(state.pendingBlockMiningAttempt)).toBeNull()
        const failure = (yield* Ref.get(state.operationFailures)).find((entry) =>
          entry._tag === 'Failed' && entry.operation === 'OwnerSnapshot' && entry.subject === 'Player',
        )
        expect(failure?._tag).toBe('Failed')
        expect(failure?.error).toMatchObject({ _tag: 'ReplicatedOwnerUnknown' })
      }).pipe(Effect.provide(Layer.orDie(productionWorldWithStore(transactionalStore.layer))))
    }),
  )

  it.effect('reports unsupported operations when lower-level gameplay services are omitted', () =>
    Effect.gen(function* () {
      const position = blockPosition(1, 64, 1)
      const torch = Option.getOrThrow(blockIdOf('torch'))
      const transactionalStore = yield* makeTransactionalChunkStoreDouble(
        world([[position, torch]]),
        ['0,0'],
      )

      return yield* Effect.gen(function* () {
        const coordinator = yield* WorldCommitCoordinator
        const store = yield* ChunkStore
        const roster = yield* entityManagerTag<MobBehaviour>()
        const time = yield* TimeService
        const state = yield* makeGameplayFrameStateForOwner({
          coordinator,
          vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
        })
        const stages = gameplayStages(state, store, roster, undefined, undefined, time)
        const dimension = Schema.decodeUnknownSync(DimensionIdSchema)('overworld')

        yield* requestBlockMining(state, { position, dimension })
        yield* runFrame(stages, DeltaTimeSecs(1 / 20))
        expect(yield* drainGameplayUnsupportedOperations(state)).toContainEqual(expect.objectContaining({
          _tag: 'Unsupported', action: 'MineBlock', reason: 'WorldCommitCoordinatorUnavailable',
        }))

        const commit = {
          coordinator,
          playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID,
          playerStorageOwnerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
          vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
        }
        const stagesWithoutTableService = gameplayStages(
          state,
          store,
          roster,
          undefined,
          undefined,
          time,
          undefined,
          {},
          commit,
        )
        yield* requestEnchantmentTableOffers(state, {
          requestId: 'missing-table-offers', itemSlot: 0, lapisSlot: 1, tablePosition: { x: 0, y: 64, z: 0 },
        })
        yield* requestEnchantmentTableApply(state, {
          requestId: 'missing-table-apply', tableSlot: 0,
        })
        yield* runFrame(stagesWithoutTableService, DeltaTimeSecs(0))

        expect(yield* drainEnchantmentTableResults(state)).toEqual([
          { _tag: 'Rejected', requestId: 'missing-table-offers', reason: 'service-unavailable' },
          { _tag: 'Rejected', requestId: 'missing-table-apply', reason: 'service-unavailable' },
        ])
      }).pipe(Effect.provide(Layer.orDie(productionWorldWithStore(transactionalStore.layer))))
    }),
  )

  it.effect('applies Silk Touch from an inventory pickaxe through production mining and block commit', () =>
    Effect.gen(function* () {
      const position = blockPosition(2, 64, 1)
      const stone = Option.getOrThrow(blockIdOf('stone'))
      const transactionalStore = yield* makeTransactionalChunkStoreDouble(
        world([[position, stone]]),
        ['0,0'],
      )

      return yield* Effect.gen(function* () {
        const coordinator = yield* WorldCommitCoordinator
        const store = yield* ChunkStore
        const state = yield* makeGameplayFrameStateForOwner({
          coordinator,
          vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
        })
        const storage = yield* coordinator.snapshot(
          GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
          PlayerStorageSnapshotSchema,
        )
        const slots: Array<Slot> = [...storage.state.inventory.slots]
        const enchantments = Result.getOrThrow(enchantmentsComponent({ 'minecraft:silk_touch': 1 }))
        const components = Result.getOrThrow(itemComponents('diamond_pickaxe', { enchantments }))
        slots[0] = Result.getOrThrow(itemStack('diamond_pickaxe', 1, { components }))
        yield* coordinator.commit({
          expectedRevision: storage.revision,
          expectedDimensions: [],
          changes: [{ ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: storageWithSlots(storage.state, slots) }],
        })

        const stages = yield* makeGameplayStagesWithState(state)
        const dimension = Schema.decodeUnknownSync(DimensionIdSchema)('overworld')
        // A diamond pickaxe satisfies the stone tier gate, so the divisor is 30 and the speed is 8.
        const stoneTicks = Math.ceil((Result.getOrThrow(propertyOfBlockId(stone, 'hardness')) * 30) / 8)
        for (let frame = 0; frame < stoneTicks; frame += 1) {
          yield* requestBlockMining(state, {
            position,
            dimension,
            toolLocation: { _tag: 'Inventory', slotIndex: 0 },
          })
          yield* runFrame(stages, DeltaTimeSecs(1 / 20))
        }

        expect(yield* store.getBlock(position)).toStrictEqual({ _tag: 'Block', block: AIR_BLOCK_ID })
        const after = yield* coordinator.snapshot(
          GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
          PlayerStorageSnapshotSchema,
        )
        expect(after.state.inventory.slots[0]?.item).toBe('diamond_pickaxe')
        expect(after.state.inventoryDurability[0]?.current).toBe(1_560)
        expect(yield* droppedStacks(coordinator)).toStrictEqual([['stone', 1]])
        expect(yield* Ref.get(state.operationFailures)).toStrictEqual([])
      }).pipe(Effect.provide(Layer.orDie(productionWorldWithStore(transactionalStore.layer))))
    }),
  )

  it.effect('records an exhaustion conversion failure from an extreme hunger tick in production stages', () =>
    Effect.gen(function* () {
      const transactionalStore = yield* makeTransactionalChunkStoreDouble(world([]), ['0,0'])

      return yield* Effect.gen(function* () {
        const coordinator = yield* WorldCommitCoordinator
        const state = yield* makeGameplayFrameStateForOwner({
          coordinator,
          vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
        })
        const stages = yield* makeGameplayStagesWithState(state)
        const interactions = stages.filter((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)
        expect(interactions).toHaveLength(1)
        const application = { type: 'hunger' as const, durationSecs: Number.MAX_VALUE, amplifier: 255 }

        yield* requestStatusEffect(state, application)
        yield* runFrame(interactions, DeltaTimeSecs(Number.MAX_VALUE))

        const failure = (yield* Ref.get(state.operationFailures)).find((entry) =>
          entry._tag === 'Failed' && entry.operation === 'CandidateBuild' && entry.subject === 'Vitals',
        )
        expect(failure?._tag).toBe('Failed')
        expect(failure?.error).toMatchObject({ _tag: 'BrandError' })
        expect(yield* Ref.get(state.pendingStatusEffects)).toStrictEqual([application])
      }).pipe(Effect.provide(Layer.orDie(productionWorldWithStore(transactionalStore.layer))))
    }),
  )
})
