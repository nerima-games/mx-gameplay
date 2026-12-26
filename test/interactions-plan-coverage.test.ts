import { describe, expect, it } from 'vitest'
import { Brand, Effect, Option, Ref, Result, Schema, Stream } from 'effect'
import * as FastCheck from 'fast-check'
import { CHUNK_HEIGHT } from '@nerima-games/mc-worldgen'
import {
  AngleRadians,
  AttackRangeDistance,
  BlockAxis,
  BlockId,
  DimensionIdSchema,
  type Dimension,
  EnchantmentLevel,
  EntityHealthPoints,
  EntitySerial,
  NonNegativeTickCount,
  PositionAxis,
  ProjectileIdSchema,
  SimulationTickSchema,
  StackCount,
  enchantmentsComponent,
  itemComponents,
  WorldIdSchema,
  WorldPositionSchema,
  blockIdOf,
  blockPosition,
  blockPositionKeyOf,
  itemIdOf,
  position,
  DeltaTimeSecs,
  type BlockPosition,
  type ItemType,
} from '@nerima-games/mc-kernel'
import {
  BrewingServiceStateSchema,
  BrewingServiceErrorSchema,
  DomainEventBus,
  EntityId,
  EntityKind,
  emptyFurnaceState,
  FishingStateSchema,
  FishingElapsedTicksSchema,
  FishingWaitTicksSchema,
  FishingApproachTicksSchema,
  FishingBiteWindowTicksSchema,
  CropSnapshotSchema,
  PlayerStorageSnapshotSchema,
  PlayerServiceSnapshotSchema,
  ProjectileServiceSnapshotSchema,
  PROJECTILE_REPLICATED_OWNER_ID,
  TNT_REPLICATED_OWNER_ID,
  SNOWBALL_PROFILE,
  WorldCommitCoordinator,
  WorldCommitEmptyRequest,
  makeBrewingService,
  makeEntityManager,
  makeFishingService,
  makeProjectileService,
  makeTimeService,
  makeWorldCommitCoordinator,
  emptyPlayerStorage,
  durabilityForItem,
  itemStack as makeItemStack,
  launchProjectile,
  type DomainEventBusApi,
  type PlayerStorage,
  type ProjectileLaunch,
  type EntityRoster,
  type ReplicatedOwnerId,
  makeReplicatedOwnerId,
  type ReplicatedOwnerUnknown,
  type ReplicatedSnapshot,
  type WorldReadSnapshot,
  type WorldCommitChunkStoreUnavailable,
  type WorldCommitCoordinatorApi,
  type WorldCommitRequest,
  type BrewingServiceApi,
  SPAWN_VITALS,
  HungerPoints,
  POTATO_MATURITY_SECS,
  WHEAT_MATURITY_SECS,
  advanceCropByBoneMeal,
  type Vitals,
} from '@nerima-games/mc-sim'
import { LightQueueUnderflowError, type ChunkStoreApi } from '@nerima-games/mc-worldgen'
import {
  drainItemUseResults,
  drainGameplayEntityStageFaults,
  drainBlockPlacementResults,
  drainBlockUseResults,
  drainBlockStateRuleResults,
  drainBowShotResults,
  drainMeleeAttackResults,
  drainVillagerTradeResults,
  gameplayStages,
  makeGameplayFrameStateForOwner,
  requestAnimalItemUse,
  requestTargetedAnimalItemUse,
  getAnimalsView,
  requestBlockBreak,
  requestBoneMeal,
  requestBlockPlacementCommand,
  validateBlockPlacementCommand,
  requestBlockUse,
  requestBowShot,
  requestEnderPearlThrow,
  requestMeleeAttack,
  requestVillagerTrade,
  requestPotatoHarvest,
  requestPotatoPlanting,
  requestSoilTill,
  requestFoodUse,
  requestItemUse,
  requestCollectBrewingBottle,
  requestFishingAdvance,
  requestFishingCancel,
  requestFishingCast,
  requestFishingReel,
  requestBlockPlacement,
  requestBucketUse,
  requestFurnaceAdvance,
  insertBrewingBottle,
  insertBrewingFuel,
  insertBrewingIngredient,
  useBrewingPotion,
  type GameplayFrameState,
  type ItemUseRequest,
} from '../src/stages/registration.js'
import {
  GAMEPLAY_BREWING_OWNER_ID,
  GAMEPLAY_CROPS_OWNER_ID,
  GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
  GameplayEntityRosterSchema,
  GAMEPLAY_FISHING_OWNER_ID,
  GAMEPLAY_FISHING_ENCHANTMENTS_OWNER_ID,
  GameplayFishingEnchantmentsSnapshotSchema,
  GAMEPLAY_PLAYER_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
  GAMEPLAY_TNT_SOURCES_OWNER_ID,
  GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
  gameplayOwnerRegistrations,
  type GameplayOwnerInitialState,
  GameplayVillagerTradeSnapshotSchema,
} from '../src/stages/gameplay-owner-registrations.js'
import { GAMEPLAY_STAGE_IDS } from '../src/stages/stage-ids.js'
import { potionItem } from '../src/domain/brewing.js'
import { INITIAL_DIMENSION, INITIAL_PLAYER_POSE } from '../src/domain/in-memory-player.js'
import { ENDERMITE_KIND, initialBehaviourOfKind, type MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { initialEcosystemMobState, MOB_MOVEMENT_POLICIES } from '../src/domain/mob/mob-ecosystem.js'
import { DroppedItemOwnerSnapshotSchema } from '../src/domain/entities/dropped-item.js'
import { ExperienceOrbVitalsOwnerSnapshotSchema } from '../src/domain/entities/xp-orb.js'
import { makeVillager, type VillagerTradeState } from '../src/domain/villager-trade.js'
import { BOW_FULL_CHARGE_SECS, BOW_MIN_CHARGE_SECS } from '../src/domain/interactions/draw-bow.js'
import { MeleeFallDistanceSchema } from '../src/domain/interactions/melee-attack.js'
import { placeBlock } from '../src/domain/interactions/place-block.js'
import { cactusSidesObjection } from '../src/domain/interactions/place-cactus-sides.js'
import { doorUpperBreakCell } from '../src/domain/interactions/place-door-upper.js'
import { sugarCaneWaterObjection } from '../src/domain/interactions/place-sugar-cane-water.js'
import { StatusEffectStateSchema } from '../src/domain/status-effect.js'
import { FrameServicesLayer } from './support/frame-services.js'
import { runFrames } from './support/frame-runner.js'
import { injectRawBlockId, makeTransactionalChunkStoreDouble } from './support/transactional-stage-doubles.js'
import { world } from './support/chunk-store-double.js'

const WORLD_ID = Schema.decodeUnknownSync(WorldIdSchema)('interaction-plan-coverage')
const DIMENSION = Schema.decodeUnknownSync(DimensionIdSchema)('overworld')
const PORTAL_WINDOW_CHUNKS = [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((z) => `${x},${z}`))
const FISHER = EntityId('plan-coverage:fisher')
const OTHER_FISHER = EntityId('plan-coverage:other-fisher')
const BOBBER = Schema.decodeUnknownSync(ProjectileIdSchema)('plan-coverage:bobber')
const NEXT_BOBBER = Schema.decodeUnknownSync(ProjectileIdSchema)('plan-coverage:next-bobber')
const FISHING_LAUNCH = {
  position: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
  yawRadians: AngleRadians(0),
  pitchRadians: AngleRadians(0),
  speed: Brand.nominal<ProjectileLaunch['speed']>()(1),
}

const fishingStateWithRod = (phase: 'cast' | 'bite' = 'cast') =>
  Schema.decodeUnknownSync(FishingStateSchema)({
    rods: [{ actor: FISHER, bobber: BOBBER, phase }],
  })

// The cast-time record a cast with an unenchanted rod in open water would have written.
const unenchantedOpenWaterRecord = () =>
  Schema.decodeUnknownSync(GameplayFishingEnchantmentsSnapshotSchema)({
    records: [{ actor: FISHER, lureLevel: 0, luckOfTheSeaLevel: 0, openWater: true }],
  })

const projectileStateWithBobber = () =>
  Schema.decodeUnknownSync(ProjectileServiceSnapshotSchema)({
    projectiles: [{
      id: BOBBER,
      dimension: DIMENSION,
      shooter: FISHER,
      kind: 'projectile',
      profile: SNOWBALL_PROFILE,
      projectile: launchProjectile({ ...FISHING_LAUNCH, shooterId: FISHER }),
    }],
  })

const combatTarget = (id: string, healthPoints = 20) => ({
  behaviour: undefined,
  id: EntityId(id),
  kind: EntityKind('creeper'),
  dimension: DIMENSION,
  feetPosition: position(
    PositionAxis(0),
    PositionAxis(64 - 0.9),
    PositionAxis(2),
  ),
  healthPoints: EntityHealthPoints(healthPoints),
})

const meleePlayerPose = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)({
  pose: {
    feetPosition: Schema.decodeUnknownSync(WorldPositionSchema)({
      dimension: DIMENSION,
      x: 0,
      y: 64 - 1.62,
      z: 0,
    }),
    yawRadians: Math.PI,
    pitchRadians: 0,
  },
}).pose

const brewingStateWithBottle = (bottleIndex = 0) =>
  Schema.decodeUnknownSync(BrewingServiceStateSchema)({
    bottles: Array.from({ length: 3 }, (_, index) =>
      index === bottleIndex ? Result.getOrThrow(makeItemStack('water_bottle', StackCount(1))) : undefined,
    ),
    ingredient: undefined,
    fuel: undefined,
    fuelCharges: 0,
    brewProgressSecs: 0,
  })

const fullPlayerStorage = (): PlayerStorage => {
  const empty = emptyPlayerStorage()
  const stack = Result.getOrThrow(makeItemStack('stone', StackCount(64)))
  return {
    ...empty,
    inventory: {
      ...empty.inventory,
      slots: empty.inventory.slots.map(() => stack),
    },
  }
}

const playerStorageWithItem = (item: ItemType, count: number): PlayerStorage => {
  const empty = emptyPlayerStorage()
  const stack = Result.getOrThrow(makeItemStack(item, StackCount(count)))
  return {
    ...empty,
    inventory: {
      ...empty.inventory,
      slots: empty.inventory.slots.map((slot, index) => index === 0 ? stack : slot),
    },
  }
}

const playerStorageWithItems = (items: ReadonlyArray<readonly [ItemType, number]>): PlayerStorage => {
  const empty = emptyPlayerStorage()
  const slots = empty.inventory.slots.map((_, index) => {
    const entry = items[index]
    return entry === undefined
      ? undefined
      : Result.getOrThrow(makeItemStack(entry[0], StackCount(entry[1])))
  })
  return {
    ...empty,
    inventory: { ...empty.inventory, slots },
    inventoryDurability: slots.map((slot) => slot === undefined ? null : durabilityForItem(slot.item)),
  }
}

const playerStorageWithBow = (): PlayerStorage => {
  const empty = emptyPlayerStorage()
  const bow = Result.getOrThrow(makeItemStack('bow', StackCount(1)))
  const slots = empty.inventory.slots.map((slot, index) => index === 0 ? bow : slot)
  return {
    ...empty,
    inventory: { ...empty.inventory, slots },
    inventoryDurability: slots.map((slot) => slot === undefined ? null : durabilityForItem(slot.item)),
  }
}

const playerStorageWithKnockbackSword = (): PlayerStorage => {
  const empty = emptyPlayerStorage()
  const enchantments = Result.getOrThrow(enchantmentsComponent({ 'minecraft:knockback': 2 }))
  const components = Result.getOrThrow(itemComponents('iron_sword', { enchantments }))
  const sword = Result.getOrThrow(makeItemStack('iron_sword', StackCount(1), { components }))
  const slots = empty.inventory.slots.map((slot, index) => index === 0 ? sword : slot)
  return {
    ...empty,
    inventory: { ...empty.inventory, slots },
    inventoryDurability: slots.map((slot) => slot === undefined ? null : durabilityForItem(slot.item)),
  }
}

const makeHarness = (options: Readonly<{
  readonly fishing?: Schema.Schema.Type<typeof FishingStateSchema>
  readonly fishingEnchantments?: GameplayOwnerInitialState['fishingEnchantments']
  readonly projectiles?: Schema.Schema.Type<typeof ProjectileServiceSnapshotSchema>
  readonly brewing?: Schema.Schema.Type<typeof BrewingServiceStateSchema>
  readonly playerStorage?: PlayerStorage
  readonly vitals?: Vitals
  readonly villagerTrades?: VillagerTradeState
  readonly entities?: Omit<EntityRoster<MobBehaviour>, 'entities'> & {
    readonly entities: ReadonlyArray<Omit<EntityRoster<MobBehaviour>['entities'][number], 'behaviour'> | EntityRoster<MobBehaviour>['entities'][number]>
  }
  readonly blocks?: ReadonlyArray<readonly [BlockPosition, BlockId]>
  readonly loadedChunks?: ReadonlyArray<string>
  readonly chunkStoreOverride?: (store: ChunkStoreApi) => ChunkStoreApi
  readonly omitProjectileOwnerId?: boolean
  readonly omitProjectileRegistration?: boolean
  readonly omitDroppedItemsOwnerId?: boolean
  readonly omitDroppedItemsRegistration?: boolean
  readonly omitInteractionEventBus?: boolean
  readonly omitBrewingRegistration?: boolean
  readonly omitPlayerStorageRegistration?: boolean
  readonly omitStatusEffectsOwnerId?: boolean
  readonly omitStatusEffectsRegistration?: boolean
  readonly omitVillagerTradesRegistration?: boolean
  readonly omitCropRegistration?: boolean
  readonly omitVillagerTradesOwnerId?: boolean
  readonly omitEntitiesOwnerId?: boolean
  readonly omitEntitiesRegistration?: boolean
  readonly omitPlayerRegistration?: boolean
  readonly omitVitalsRegistration?: boolean
  readonly omitBrewingService?: boolean
  readonly brewingServiceOverride?: (service: BrewingServiceApi) => BrewingServiceApi
  readonly playerPose?: Schema.Schema.Type<typeof PlayerServiceSnapshotSchema>['pose']
  readonly crops?: GameplayOwnerInitialState['crops']
  readonly droppedItems?: GameplayOwnerInitialState['droppedItems']
  readonly vitalsOwnerIdOverride?: ReplicatedOwnerId
  readonly commitVitalsOwnerIdOverride?: ReplicatedOwnerId
  readonly tntOwnerId?: ReplicatedOwnerId
  readonly getLight?: ChunkStoreApi['getLight']
}> = {}) => Effect.gen(function* () {
  const store = yield* makeTransactionalChunkStoreDouble(
    world(options.blocks ?? []),
    options.loadedChunks ?? ['0,0'],
  )
  const baseChunkStore: ChunkStoreApi = options.getLight === undefined
    ? store.api
    : { ...store.api, getLight: options.getLight }
  const chunkStore = options.chunkStoreOverride === undefined
    ? baseChunkStore
    : options.chunkStoreOverride(baseChunkStore)
  const registrationResult = gameplayOwnerRegistrations({
    ...(Object.hasOwn(options, 'playerPose')
      ? { playerPose: options.playerPose }
      : { playerPose: INITIAL_PLAYER_POSE }),
    ...(options.fishing === undefined ? {} : { fishing: options.fishing }),
    ...(options.fishingEnchantments === undefined ? {} : { fishingEnchantments: options.fishingEnchantments }),
    ...(options.projectiles === undefined ? {} : { projectiles: options.projectiles }),
    ...(options.brewing === undefined ? {} : { brewing: options.brewing }),
    ...(options.playerStorage === undefined ? {} : { playerStorage: options.playerStorage }),
    ...(options.vitals === undefined ? {} : { vitals: options.vitals }),
    ...(options.villagerTrades === undefined ? {} : { villagerTrades: options.villagerTrades }),
    ...(options.entities === undefined ? {} : { entities: options.entities }),
    ...(options.crops === undefined ? {} : { crops: options.crops }),
    ...(options.droppedItems === undefined ? {} : { droppedItems: options.droppedItems }),
  } as unknown as GameplayOwnerInitialState)
  if (Result.isFailure(registrationResult)) {
    throw new Error(`test fixture: invalid gameplay owner registrations: ${JSON.stringify(registrationResult.failure)}`)
  }
  const registrations = registrationResult.success
  const owners = registrations.filter(({ ownerId }) =>
    !(options.omitPlayerRegistration && ownerId === GAMEPLAY_PLAYER_OWNER_ID) &&
    !(options.omitVitalsRegistration && ownerId === GAMEPLAY_VITALS_OWNER_ID) &&
    !(options.omitVillagerTradesRegistration && ownerId === GAMEPLAY_VILLAGER_TRADES_OWNER_ID) &&
    !(options.omitCropRegistration && ownerId === GAMEPLAY_CROPS_OWNER_ID) &&
    !(options.omitDroppedItemsRegistration && ownerId === GAMEPLAY_DROPPED_ITEMS_OWNER_ID) &&
    !(options.omitPlayerStorageRegistration && ownerId === GAMEPLAY_PLAYER_STORAGE_OWNER_ID) &&
    !(options.omitBrewingRegistration && ownerId === GAMEPLAY_BREWING_OWNER_ID) &&
    !(options.omitStatusEffectsRegistration && ownerId === GAMEPLAY_STATUS_EFFECTS_OWNER_ID) &&
    !(options.omitEntitiesRegistration && ownerId === GAMEPLAY_ENTITIES_OWNER_ID) &&
    !(options.omitProjectileRegistration && ownerId === PROJECTILE_REPLICATED_OWNER_ID),
  )
  const baseCoordinator = yield* makeWorldCommitCoordinator({
    world: WORLD_ID,
    owners,
    chunkStores: { forDimension: () => chunkStore },
  })
  let commitCalls = 0
  let rejectCommit = false
  let rejectEventPublish = false
  let lastRequest: WorldCommitRequest | undefined
  const coordinator: WorldCommitCoordinatorApi = {
    ...baseCoordinator,
    commit: (request) => {
      commitCalls += 1
      lastRequest = request
      return rejectCommit
        ? Effect.fail(new WorldCommitEmptyRequest())
        : baseCoordinator.commit(request)
    },
  }
  const publishedEvents = yield* Ref.make<ReadonlyArray<Parameters<DomainEventBusApi['publish']>[0]>>([])
  const eventBus: DomainEventBusApi = {
    publish: (event) => {
      if (!rejectEventPublish) return Ref.update(publishedEvents, (events) => [...events, event])
      const invalid = Schema.decodeUnknownResult(Schema.String)(undefined)
      if (Result.isSuccess(invalid)) return Effect.void
      return Effect.fail(invalid.failure)
    },
    events: Stream.empty,
  }
  const fishingService = yield* makeFishingService(GAMEPLAY_FISHING_OWNER_ID).pipe(
    Effect.provideService(WorldCommitCoordinator, coordinator),
    Effect.provideService(DomainEventBus, eventBus),
  )
  const baseBrewingService = yield* makeBrewingService(GAMEPLAY_BREWING_OWNER_ID)
  const brewingService = options.brewingServiceOverride?.(baseBrewingService) ?? baseBrewingService
  const projectileService = yield* makeProjectileService().pipe(
    Effect.provideService(WorldCommitCoordinator, coordinator),
    Effect.provideService(DomainEventBus, eventBus),
  )
  const state = yield* makeGameplayFrameStateForOwner({
    coordinator,
    vitalsOwnerId: options.vitalsOwnerIdOverride ?? GAMEPLAY_VITALS_OWNER_ID,
  })
  const roster = yield* makeEntityManager<MobBehaviour>()
  const time = yield* makeTimeService()
  const commit = {
    coordinator,
    playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID,
    playerStorageOwnerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    cropOwnerId: GAMEPLAY_CROPS_OWNER_ID,
    ...(options.omitDroppedItemsOwnerId ? {} : { droppedItemsOwnerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID }),
    vitalsOwnerId: options.commitVitalsOwnerIdOverride ?? GAMEPLAY_VITALS_OWNER_ID,
    experienceOrbsOwnerId: GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
    ...(options.tntOwnerId === undefined ? {} : { tntOwnerId: options.tntOwnerId }),
    ...(options.omitVillagerTradesOwnerId ? {} : { villagerTradesOwnerId: GAMEPLAY_VILLAGER_TRADES_OWNER_ID }),
    ...(options.omitEntitiesOwnerId ? {} : { entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID }),
    tntSourcesOwnerId: GAMEPLAY_TNT_SOURCES_OWNER_ID,
    brewingOwnerId: GAMEPLAY_BREWING_OWNER_ID,
    ...(options.omitStatusEffectsOwnerId ? {} : { statusEffectsOwnerId: GAMEPLAY_STATUS_EFFECTS_OWNER_ID }),
    fishingOwnerId: GAMEPLAY_FISHING_OWNER_ID,
    ...(options.omitProjectileOwnerId ? {} : { projectileOwnerId: PROJECTILE_REPLICATED_OWNER_ID }),
    fishingService,
    ...(options.omitBrewingService ? {} : { brewingService }),
    projectileService,
    ...(options.omitInteractionEventBus ? {} : { eventBus }),
  }
  const interactionsWithCoordinator = (selectedCoordinator: WorldCommitCoordinatorApi) =>
    gameplayStages(
      state,
      chunkStore,
      roster,
      undefined,
      undefined,
      time,
      undefined,
      {},
      { ...commit, coordinator: selectedCoordinator },
    ).find(({ id }) => id === GAMEPLAY_STAGE_IDS.interactions)!
  const interactionsWithoutCommit = gameplayStages(
    state,
    chunkStore,
    roster,
    undefined,
    undefined,
    time,
    undefined,
    {},
    undefined,
  ).find(({ id }) => id === GAMEPLAY_STAGE_IDS.interactions)!
  const stagesWithoutCommit = gameplayStages(
    state,
    chunkStore,
    roster,
    undefined,
    undefined,
    time,
    undefined,
    {},
    undefined,
  )
  const stages = gameplayStages(
    state,
    chunkStore,
    roster,
    undefined,
    undefined,
    time,
    undefined,
    {},
    commit,
  )
  const interactions = stages.find(({ id }) => id === GAMEPLAY_STAGE_IDS.interactions)!

  return {
    state,
    coordinator,
    baseCoordinator,
    store,
    stages,
    stagesWithoutCommit,
    interactions,
    interactionsWithCoordinator,
    interactionsWithoutCommit,
    publishedEvents,
    commitCalls: () => commitCalls,
    lastRequest: () => lastRequest,
    rejectCommits: (reject: boolean) => { rejectCommit = reject },
    rejectEventPublishes: (reject: boolean) => { rejectEventPublish = reject },
    run: () => Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(
      Effect.provide(FrameServicesLayer),
    )),
  }
})

const bumpVillagerTradeRevision = (coordinator: WorldCommitCoordinatorApi) =>
  Effect.gen(function* () {
    const trades = yield* coordinator.snapshot(
      GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
      GameplayVillagerTradeSnapshotSchema,
    )
    const changed = Schema.decodeUnknownSync(GameplayVillagerTradeSnapshotSchema)({
      ...trades.state,
      restockElapsedSecs: trades.state.restockElapsedSecs + 1,
    })
    yield* coordinator.commit({
      expectedRevision: trades.revision,
      expectedDimensions: [],
      changes: [{ ownerId: GAMEPLAY_VILLAGER_TRADES_OWNER_ID, state: changed }],
    }).pipe(Effect.orDie)
  })

const coordinatorWithRevisionBump = (
  coordinator: WorldCommitCoordinatorApi,
  bumpBeforeOwner: ReplicatedOwnerId,
  timing: 'before' | 'after' = 'before',
  skipMatchingSnapshots = 0,
): WorldCommitCoordinatorApi => {
  let injected = false
  let matchingSnapshots = 0
  return {
    ...coordinator,
    snapshot: <Codec extends Schema.Codec<any, any>>(
      ownerId: ReplicatedOwnerId,
      schema: Codec,
    ): Effect.Effect<
      ReplicatedSnapshot<Codec>,
      Schema.SchemaError | ReplicatedOwnerUnknown,
      Schema.Codec.DecodingServices<Codec>
    > => Effect.gen(function* () {
      if (ownerId === bumpBeforeOwner && !injected && matchingSnapshots++ >= skipMatchingSnapshots) {
        injected = true
        if (timing === 'after') {
          const snapshot = yield* coordinator.snapshot(ownerId, schema)
          yield* bumpVillagerTradeRevision(coordinator).pipe(Effect.orDie)
          return snapshot
        }
        yield* bumpVillagerTradeRevision(coordinator).pipe(Effect.orDie)
      }
      return yield* coordinator.snapshot(ownerId, schema)
    }),
  }
}

const coordinatorWithObserveRevisionBump = (
  coordinator: WorldCommitCoordinatorApi,
  bumpBeforeOwner: ReplicatedOwnerId,
  timing: 'before' | 'after' = 'before',
): WorldCommitCoordinatorApi => {
  let injected = false
  const observe: WorldCommitCoordinatorApi['observe'] = <Codec extends Schema.Codec<any, any>>(
    ownerId: ReplicatedOwnerId,
    schema: Codec,
    reads: ReadonlyArray<Readonly<{ dimension: Dimension; position: BlockPosition }>>,
  ): Effect.Effect<
    WorldReadSnapshot<Codec>,
    Schema.SchemaError | ReplicatedOwnerUnknown | WorldCommitChunkStoreUnavailable,
    Schema.Codec.DecodingServices<Codec>
  > => Effect.gen(function* () {
    if (ownerId === bumpBeforeOwner && !injected) {
      injected = true
      if (timing === 'after') {
        const snapshot = yield* coordinator.observe(ownerId, schema, reads)
        yield* bumpVillagerTradeRevision(coordinator).pipe(Effect.orDie)
        return snapshot
      }
      yield* bumpVillagerTradeRevision(coordinator).pipe(Effect.orDie)
    }
    return yield* coordinator.observe(ownerId, schema, reads)
  })
  return { ...coordinator, observe }
}

const coordinatorWithOmittedWorldReads = (coordinator: WorldCommitCoordinatorApi): WorldCommitCoordinatorApi => {
  const observe: WorldCommitCoordinatorApi['observe'] = <Codec extends Schema.Codec<any, any>>(
    ownerId: ReplicatedOwnerId,
    schema: Codec,
    reads: ReadonlyArray<Readonly<{ dimension: Dimension; position: BlockPosition }>>,
  ): Effect.Effect<
    WorldReadSnapshot<Codec>,
    Schema.SchemaError | ReplicatedOwnerUnknown | WorldCommitChunkStoreUnavailable,
    Schema.Codec.DecodingServices<Codec>
  > => Effect.map(coordinator.observe(ownerId, schema, reads), (snapshot) => ({ ...snapshot, blocks: [] }))
  return { ...coordinator, observe }
}

const coordinatorWithOutOfWorldRead = (
  coordinator: WorldCommitCoordinatorApi,
  target: BlockPosition,
): WorldCommitCoordinatorApi => {
  const observe: WorldCommitCoordinatorApi['observe'] = <Codec extends Schema.Codec<any, any>>(
    ownerId: ReplicatedOwnerId,
    schema: Codec,
    reads: ReadonlyArray<Readonly<{ dimension: Dimension; position: BlockPosition }>>,
  ): Effect.Effect<
    WorldReadSnapshot<Codec>,
    Schema.SchemaError | ReplicatedOwnerUnknown | WorldCommitChunkStoreUnavailable,
    Schema.Codec.DecodingServices<Codec>
  > => Effect.map(coordinator.observe(ownerId, schema, reads), (snapshot) => {
    if (!('blocks' in snapshot)) return snapshot
    return {
      ...snapshot,
      blocks: snapshot.blocks.map((block) =>
        block.position.x === target.x && block.position.y === target.y && block.position.z === target.z
          ? { ...block, reading: { _tag: 'OutOfWorld' as const } }
          : block,
      ),
    }
  })
  return { ...coordinator, observe }
}

const coordinatorWithUnloadedRead = (
  coordinator: WorldCommitCoordinatorApi,
  target: BlockPosition,
): WorldCommitCoordinatorApi => {
  const unavailable: Readonly<{ _tag: 'ChunkNotLoaded' }> = { _tag: 'ChunkNotLoaded' }
  const observe: WorldCommitCoordinatorApi['observe'] = (ownerId, schema, reads) =>
    Effect.map(coordinator.observe(ownerId, schema, reads), (snapshot) => {
      if (!('blocks' in snapshot)) return snapshot
      return {
        ...snapshot,
        blocks: snapshot.blocks.map((block) =>
          block.position.x === target.x && block.position.y === target.y && block.position.z === target.z
            ? { ...block, reading: unavailable }
            : block,
        ),
      }
    })
  return { ...coordinator, observe }
}

const coordinatorWithCommitRevisionBump = (
  coordinator: WorldCommitCoordinatorApi,
  revisionCoordinator: WorldCommitCoordinatorApi,
): WorldCommitCoordinatorApi => {
  let injected = false
  return {
    ...coordinator,
    commit: (request) => Effect.gen(function* () {
      if (!injected) {
        injected = true
        yield* bumpVillagerTradeRevision(revisionCoordinator).pipe(Effect.orDie)
      }
      return yield* coordinator.commit(request)
    }),
  }
}

const coordinatorWithFirstCommitFailure = (
  coordinator: WorldCommitCoordinatorApi,
): WorldCommitCoordinatorApi => {
  let injected = false
  return {
    ...coordinator,
    commit: (request) => {
      if (injected) return coordinator.commit(request)
      injected = true
      return Effect.fail(new WorldCommitEmptyRequest())
    },
  }
}

const coordinatorWithMissingObservedBlocks = (
  coordinator: WorldCommitCoordinatorApi,
): WorldCommitCoordinatorApi => {
  const observe: WorldCommitCoordinatorApi['observe'] = <Codec extends Schema.Codec<any, any>>(
    ownerId: ReplicatedOwnerId,
    schema: Codec,
    reads: ReadonlyArray<Readonly<{ dimension: Dimension; position: BlockPosition }>>,
  ): Effect.Effect<
    WorldReadSnapshot<Codec>,
    Schema.SchemaError | ReplicatedOwnerUnknown | WorldCommitChunkStoreUnavailable,
    Schema.Codec.DecodingServices<Codec>
  > => Effect.map(coordinator.observe(ownerId, schema, reads), (snapshot) =>
    ownerId === GAMEPLAY_PLAYER_STORAGE_OWNER_ID && reads.length > 0
      ? { ...snapshot, blocks: [] }
      : snapshot,
  )

  return { ...coordinator, observe }
}

const coordinatorWithSnapshotFailure = (
  coordinator: WorldCommitCoordinatorApi,
  failOwnerId: ReplicatedOwnerId,
  skipMatchingSnapshots = 0,
): WorldCommitCoordinatorApi => {
  const unavailableOwnerId = makeReplicatedOwnerId('coverage:unavailable-snapshot-owner')
  let matchingSnapshots = 0
  return {
    ...coordinator,
    snapshot: <Codec extends Schema.Codec<any, any>>(
      ownerId: ReplicatedOwnerId,
      schema: Codec,
    ): Effect.Effect<
      ReplicatedSnapshot<Codec>,
      Schema.SchemaError | ReplicatedOwnerUnknown,
      Schema.Codec.DecodingServices<Codec>
    > => {
      if (ownerId === failOwnerId && matchingSnapshots++ >= skipMatchingSnapshots) {
        return coordinator.snapshot(unavailableOwnerId, schema)
      }
      return coordinator.snapshot(ownerId, schema)
    },
  }
}

describe('animal item uses', () => {
  const nearbyPlayer = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)({ pose: {
    feetPosition: { dimension: DIMENSION, x: 0, y: 64, z: 0 }, yawRadians: 0, pitchRadians: 0,
  } }).pose
  it('observes a sheep still sheared after interactions and entities run on grass', async () => {
    const empty = emptyPlayerStorage()
    const stack = Result.getOrThrow(makeItemStack('shears', StackCount(1)))
    const playerStorage = { ...empty, inventory: { ...empty.inventory, slots: empty.inventory.slots.map((slot, i) => i === 27 ? stack : slot) },
      inventoryDurability: empty.inventoryDurability.map((value, i) => i === 27 ? durabilityForItem('shears') : value) }
    const id = EntityId('test:observed-sheep')
    const kind = EntityKind('sheep')
    const entities = { nextSerial: EntitySerial(1), entities: [{ id, kind,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(10), behaviour: initialBehaviourOfKind(kind) }] }
    const cell = blockPosition(BlockAxis(0), BlockAxis(63), BlockAxis(0))
    const grass = Option.getOrThrow(blockIdOf('grass_block'))
    const harness = await Effect.runPromise(makeHarness({ playerStorage, entities, playerPose: nearbyPlayer, blocks: [[cell, grass]] }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 100000))
    await Effect.runPromise(requestAnimalItemUse(harness.state, 'ShearAnimal', 'shear-observe', id, { mode: 'survival', slotIndex: 27 }))
    await harness.run()
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{ success: true, outcome: 'Sheared' }])
    const entitiesStage = harness.stages.find(({ id: stageId }) => stageId === GAMEPLAY_STAGE_IDS.entities)!
    await Effect.runPromise(entitiesStage.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))
    expect(await Effect.runPromise(getAnimalsView({ coordinator: harness.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID,
      entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID }, 10))).toMatchObject([{ kind: 'sheep', sheared: true }])
    expect(await Effect.runPromise(harness.store.api.getBlock(cell))).toMatchObject({ _tag: 'Block', block: grass })
  })
  it.each([[1, 1], [50000, 2], [100000, 3]])('shears %i seed into %i wool', async (seed, count) => {
    const empty = emptyPlayerStorage()
    const stack = Result.getOrThrow(makeItemStack('shears', StackCount(1)))
    const playerStorage = { ...empty, inventory: { ...empty.inventory, slots: empty.inventory.slots.map((slot, i) => i === 27 ? stack : slot) },
      inventoryDurability: empty.inventoryDurability.map((value, i) => i === 27 ? durabilityForItem('shears') : value) }
    const id = EntityId('test:sheep')
    const kind = EntityKind('sheep')
    const entities = { nextSerial: EntitySerial(1), entities: [{ id, kind,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(10), behaviour: initialBehaviourOfKind(kind) }] }
    const harness = await Effect.runPromise(makeHarness({ playerStorage, entities, playerPose: nearbyPlayer }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, seed))
    await Effect.runPromise(requestAnimalItemUse(harness.state, 'ShearAnimal', 'shear', id, { mode: 'survival', slotIndex: 27 }))
    await harness.run()
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{ success: true, outcome: 'Sheared' }])
    const drops = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema))
    expect(drops.state.items).toHaveLength(1)
    expect(drops.state.items[0]).toMatchObject({ behaviour: { item: 'wool', count } })
    expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).not.toBe(seed)
  })
  it.each([['cow', 'carrot'], ['pig', 'wheat']] as const)('rejects %s fed with %s without a commit or consumption', async (species, food) => {
    const empty = emptyPlayerStorage()
    const stack = Result.getOrThrow(makeItemStack(food, StackCount(2)))
    const playerStorage = { ...empty, inventory: { ...empty.inventory, slots: empty.inventory.slots.map((slot, index) => index === 27 ? stack : slot) } }
    const id = EntityId('test:animal')
    const kind = EntityKind(species)
    const entities = { nextSerial: EntitySerial(1), entities: [{ id, kind,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(10), behaviour: initialBehaviourOfKind(kind) }] }
    const harness = await Effect.runPromise(makeHarness({ playerStorage, entities, playerPose: nearbyPlayer }))
    const before = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))
    await Effect.runPromise(requestAnimalItemUse(harness.state, 'FeedAnimal', 'wrong-food', id, { mode: 'survival', slotIndex: 27 }))
    await harness.run()
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{ outcome: 'InvalidItem', success: false }])
    expect(harness.commitCalls()).toBe(0)
    expect((await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))).state).toEqual(playerStorage)
    expect(await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))).toEqual(before)
  })
  it.each(['FeedAnimal', 'ShearAnimal', 'MilkAnimal'] as const)('refuses %s when a required owner is missing', async (action) => {
    const harness = await Effect.runPromise(makeHarness(action === 'ShearAnimal' ? { omitDroppedItemsOwnerId: true } : { omitEntitiesOwnerId: true }))
    await Effect.runPromise(requestAnimalItemUse(harness.state, action, 'missing-owner', EntityId('test:animal'), { mode: 'survival', slotIndex: 27 }))
    await harness.run()
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{ outcome: 'Unavailable', success: false }])
    expect(harness.commitCalls()).toBe(0)
  })

  it('feeds in creative mode without consuming the held item', async () => {
    const empty = emptyPlayerStorage()
    const stack = Result.getOrThrow(makeItemStack('wheat', StackCount(2)))
    const playerStorage = { ...empty, inventory: { ...empty.inventory, slots: empty.inventory.slots.map((slot, i) => i === 27 ? stack : slot) } }
    const id = EntityId('test:animal')
    const entities = { nextSerial: EntitySerial(1), entities: [{ id, kind: EntityKind('cow'),
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(10), behaviour: initialBehaviourOfKind(EntityKind('cow')) }] }
    const harness = await Effect.runPromise(makeHarness({ playerStorage, entities, playerPose: nearbyPlayer }))
    await Effect.runPromise(requestAnimalItemUse(harness.state, 'FeedAnimal', 'creative', id, { mode: 'creative', slotIndex: 27 }))
    await harness.run()
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{ outcome: 'Fed', success: true }])
    expect((await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))).state).toEqual(playerStorage)
  })
  it('feeds a nearby baby with unwrapped animal behaviour and shortens growth', async () => {
    const empty = emptyPlayerStorage()
    const stack = Result.getOrThrow(makeItemStack('wheat', StackCount(1)))
    const playerStorage = { ...empty, inventory: { ...empty.inventory,
      slots: empty.inventory.slots.map((slot, index) => index === 27 ? stack : slot) } }
    const id = EntityId('test:baby-cow')
    const entities = { nextSerial: EntitySerial(1), entities: [{ id, kind: EntityKind('cow'),
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)), healthPoints: EntityHealthPoints(10),
      behaviour: { ...initialEcosystemMobState(), animal: { growthTicks: NonNegativeTickCount(100),
        loveTicks: NonNegativeTickCount(0), breedingCooldownTicks: NonNegativeTickCount(0), sheared: false } },
    }] }
    const harness = await Effect.runPromise(makeHarness({ playerStorage, entities, playerPose: nearbyPlayer }))
    await Effect.runPromise(requestAnimalItemUse(harness.state, 'FeedAnimal', 'baby', id, { mode: 'survival', slotIndex: 27 }))
    await harness.run()
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{ outcome: 'Fed', success: true }])
    expect((await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)))
      .state.entities[0]?.behaviour).toMatchObject({ animal: { growthTicks: 90 } })
  })

  it.each([
    { x: 20, dimension: 'overworld' },
    { x: 0, dimension: 'nether' },
  ] as const)('rejects a distant or cross-dimension target', async ({ x, dimension }) => {
    const empty = emptyPlayerStorage()
    const stack = Result.getOrThrow(makeItemStack('wheat', StackCount(1)))
    const playerStorage = { ...empty, inventory: { ...empty.inventory,
      slots: empty.inventory.slots.map((slot, index) => index === 27 ? stack : slot) } }
    const id = EntityId('test:remote-cow')
    const entities = { nextSerial: EntitySerial(1), entities: [{ id, kind: EntityKind('cow'), dimension,
      feetPosition: position(PositionAxis(x), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(10), behaviour: initialBehaviourOfKind(EntityKind('cow')) }] }
    const harness = await Effect.runPromise(makeHarness({ playerStorage, entities, playerPose: nearbyPlayer }))
    await Effect.runPromise(requestAnimalItemUse(harness.state, 'FeedAnimal', 'remote', id, { mode: 'survival', slotIndex: 27 }))
    await harness.run()
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{ outcome: 'InvalidTarget', success: false }])
    expect((await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))).state).toEqual(playerStorage)
  })

  it.each(['storage', 'drops', 'player'] as const)('retries when the %s owner revision changes during an animal interaction', async (which) => {
    const item = which === 'drops' ? 'shears' : 'wheat'
    const action = which === 'drops' ? 'ShearAnimal' : 'FeedAnimal'
    const empty = emptyPlayerStorage()
    const stack = Result.getOrThrow(makeItemStack(item, StackCount(1)))
    const playerStorage = { ...empty, inventory: { ...empty.inventory, slots: empty.inventory.slots.map((slot, i) => i === 27 ? stack : slot) },
      inventoryDurability: empty.inventoryDurability.map((value, i) => i === 27 ? durabilityForItem(item) : value) }
    const id = EntityId('test:animal')
    const kind = EntityKind(which === 'drops' ? 'sheep' : 'cow')
    const entities = { nextSerial: EntitySerial(1), entities: [{ id, kind,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(10), behaviour: initialBehaviourOfKind(kind) }] }
    const harness = await Effect.runPromise(makeHarness({ playerStorage, entities, playerPose: nearbyPlayer }))
    const owner = which === 'storage' ? GAMEPLAY_PLAYER_STORAGE_OWNER_ID : which === 'drops' ? GAMEPLAY_DROPPED_ITEMS_OWNER_ID : GAMEPLAY_PLAYER_OWNER_ID
    const coordinator = coordinatorWithRevisionBump(harness.coordinator, owner, 'before', which === 'player' ? 1 : 0)
    await Effect.runPromise(requestAnimalItemUse(harness.state, action, 'conflict', id, { mode: 'survival', slotIndex: 27 }))
    await Effect.runPromise(harness.interactionsWithCoordinator(coordinator).run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toHaveLength(1)
    expect((await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))).state).toEqual(playerStorage)
  })

  it.each([
    { kind: 'cow', item: 'wheat', action: 'FeedAnimal', outcome: 'Fed' },
    { kind: 'sheep', item: 'shears', action: 'ShearAnimal', outcome: 'Sheared' },
  ] as const)('settles $action and its inventory effects in one commit', async ({ kind, item, action, outcome }) => {
    const empty = emptyPlayerStorage()
    const stack = Result.getOrThrow(makeItemStack(item, StackCount(2 - Number(item === 'shears'))))
    const playerStorage: PlayerStorage = {
      ...empty,
      inventory: { ...empty.inventory, slots: empty.inventory.slots.map((slot, index) => index === 27 ? stack : slot) },
      inventoryDurability: empty.inventoryDurability.map((value, index) => index === 27 ? durabilityForItem(item) : value),
    }
    const id = EntityId('test:animal')
    const entities = { nextSerial: EntitySerial(2), entities: [{
      id, kind: EntityKind(kind), feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(10), behaviour: initialBehaviourOfKind(EntityKind(kind)),
    }, { id: EntityId('test:other'), kind: EntityKind('pig'), feetPosition: position(PositionAxis(1), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(10), behaviour: initialBehaviourOfKind(EntityKind('pig')) }] }
    const harness = await Effect.runPromise(makeHarness({ playerStorage, entities, playerPose: nearbyPlayer }))
    await Effect.runPromise(requestAnimalItemUse(harness.state, action, 'animal', id, { mode: 'survival', slotIndex: 27 }))
    await harness.run()
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{ action, success: true, outcome }])
    const saved = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))
    const restored = Schema.decodeUnknownSync(GameplayEntityRosterSchema)(JSON.parse(JSON.stringify(saved.state)))
    expect(restored).toEqual(saved.state)
    expect(saved.state.entities[0]?.behaviour).toMatchObject({ behaviour: { animal: action === 'FeedAnimal'
      ? { loveTicks: 600 } : { sheared: true } } })
    expect(saved.state.entities[1]).toMatchObject(entities.entities[1]!)
    const storage = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
    if (action === 'FeedAnimal') expect(storage.state.inventory.slots[27]?.count).toBe(1)
    else {
      expect(storage.state.inventoryDurability[27]?.current).toBe(237)
      const drops = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema))
      expect(drops.state.items).toHaveLength(1)
      expect(drops.state.items[0]).toMatchObject({ behaviour: { item: 'wool', count: 2 } })
    }
    expect(harness.commitCalls()).toBe(1)
  })

  it.each([
    { kind: 'cow', item: 'wheat', action: 'FeedAnimal', outcome: 'Fed' },
    { kind: 'sheep', item: 'shears', action: 'ShearAnimal', outcome: 'Sheared' },
  ] as const)('uses aimed input to perform $action', async ({ kind, item, action, outcome }) => {
    const empty = emptyPlayerStorage()
    const stack = Result.getOrThrow(makeItemStack(item, StackCount(1)))
    const storage: PlayerStorage = {
      ...empty,
      inventory: { ...empty.inventory, slots: empty.inventory.slots.map((slot, index) => index === 27 ? stack : slot) },
      inventoryDurability: empty.inventoryDurability.map((value, index) => index === 27 ? durabilityForItem(item) : value),
    }
    const entities = { nextSerial: EntitySerial(1), entities: [{
      id: EntityId('test:aimed-animal'), kind: EntityKind(kind),
      feetPosition: position(PositionAxis(0.5), PositionAxis(64.72), PositionAxis(4)),
      healthPoints: EntityHealthPoints(10), behaviour: initialBehaviourOfKind(EntityKind(kind)),
    }] }
    const playerPose = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)({ pose: {
      feetPosition: { dimension: DIMENSION, x: 0.5, y: 64, z: 5.5 }, yawRadians: 0, pitchRadians: 0,
    } }).pose
    const harness = await Effect.runPromise(makeHarness({ playerStorage: storage, entities, playerPose }))
    await Effect.runPromise(requestTargetedAnimalItemUse(harness.state, harness.store.api, {
      coordinator: harness.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID,
    }, { action, requestId: 'aimed', inventory: { mode: 'survival', slotIndex: 27 } }))
    await harness.run()
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{ action, outcome, success: true }])
    const saved = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))
    expect(saved.state.entities[0]?.behaviour).toMatchObject({ behaviour: { animal: action === 'FeedAnimal'
      ? { loveTicks: 600 } : { sheared: true } } })
    const observationContext = { coordinator: harness.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID }
    const observations = await Effect.runPromise(getAnimalsView(observationContext, 10))
    expect(observations).toMatchObject([{ kind, age: 'adult', loveTicks: action === 'FeedAnimal' ? 600 : 0,
      breedCooldownTicks: 0, ...(kind === 'sheep' ? { sheared: true } : {}) }])
    expect(await Effect.runPromise(getAnimalsView(observationContext, 0))).toEqual([])
  })

  it('observes babies, legacy animals and excludes dead, remote and other kinds', async () => {
    const behaviour = initialBehaviourOfKind(EntityKind('cow'))
    const entity = (id: string, kind: string, x: number, health: number, dimension = 'overworld') => ({
      id: EntityId(id), kind: EntityKind(kind), dimension,
      feetPosition: position(PositionAxis(x), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(health), behaviour,
    })
    const baby = { ...entity('baby', 'cow', 1, 10), behaviour: { ...initialEcosystemMobState(), animal: {
      growthTicks: NonNegativeTickCount(200), loveTicks: NonNegativeTickCount(12),
      breedingCooldownTicks: NonNegativeTickCount(4), sheared: false,
    } } }
    const entities = { nextSerial: EntitySerial(10), entities: [baby, entity('legacy', 'sheep', 2, 10),
      entity('dead', 'cow', 3, 0), entity('far', 'pig', 12, 10), entity('other', 'chicken', 1, 10, 'nether'),
      entity('hostile', 'zombie', 1, 10), entity('pig', 'pig', 1, 10), entity('chicken', 'chicken', 1, 10),
      entity('bee', 'bee', 1, 10), { ...entity('old-cow', 'cow', 1, 10), behaviour: undefined }] }
    const harness = await Effect.runPromise(makeHarness({ entities, playerPose: nearbyPlayer }))
    const context = { coordinator: harness.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID }
    expect(await Effect.runPromise(getAnimalsView(context, 10))).toEqual([
      { kind: 'cow', age: 'baby', loveTicks: 12, breedCooldownTicks: 4 },
      { kind: 'sheep', age: 'adult', loveTicks: 0, breedCooldownTicks: 0, sheared: false },
      { kind: 'pig', age: 'adult', loveTicks: 0, breedCooldownTicks: 0 },
      { kind: 'chicken', age: 'adult', loveTicks: 0, breedCooldownTicks: 0 },
      { kind: 'bee', age: 'adult', loveTicks: 0, breedCooldownTicks: 0 },
      { kind: 'cow', age: 'adult', loveTicks: 0, breedCooldownTicks: 0 },
    ])
    await expect(Effect.runPromise(getAnimalsView(context, -1))).rejects.toBeDefined()
  })

  it('does not queue animal use when no target is in reach', async () => {
    const harness = await Effect.runPromise(makeHarness({ playerPose: nearbyPlayer }))
    await Effect.runPromise(requestTargetedAnimalItemUse(harness.state, harness.store.api, {
      coordinator: harness.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID,
    }, { action: 'FeedAnimal', requestId: 'miss', inventory: { mode: 'survival', slotIndex: 27 } }))
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toEqual([])
  })

  it('retains the roster and inventory when the atomic commit fails', async () => {
    const empty = emptyPlayerStorage()
    const stack = Result.getOrThrow(makeItemStack('wheat', StackCount(2)))
    const playerStorage = { ...empty, inventory: { ...empty.inventory,
      slots: empty.inventory.slots.map((slot, index) => index === 27 ? stack : slot) } }
    const id = EntityId('test:animal')
    const entities = { nextSerial: EntitySerial(1), entities: [{ id, kind: EntityKind('cow'),
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(10), behaviour: initialBehaviourOfKind(EntityKind('cow')) }] }
    const harness = await Effect.runPromise(makeHarness({ playerStorage, entities, playerPose: nearbyPlayer }))
    const before = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))
    harness.rejectCommits(true)
    await Effect.runPromise(requestAnimalItemUse(harness.state, 'FeedAnimal', 'reject', id, { mode: 'survival', slotIndex: 27 }))
    await harness.run()
    expect(await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))).toEqual(before)
    expect((await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))).state).toEqual(playerStorage)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toHaveLength(1)
  })

  it.each([
    { kind: 'cow', action: 'FeedAnimal', outcome: 'InvalidItem' },
    { kind: 'sheep', action: 'ShearAnimal', outcome: 'InvalidItem' },
    { kind: 'cow', action: 'ShearAnimal', outcome: 'InvalidTarget' },
    { kind: 'squid', action: 'FeedAnimal', outcome: 'InvalidTarget' },
    { kind: 'cow', action: 'MilkAnimal', outcome: 'InvalidItem' },
    { kind: 'sheep', action: 'MilkAnimal', outcome: 'InvalidTarget' },
  ] as const)('rejects $action on $kind with an empty hand', async ({ kind, action, outcome }) => {
    const id = EntityId('test:animal')
    const entities = { nextSerial: EntitySerial(1), entities: [{ id, kind: EntityKind(kind),
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(10), behaviour: initialBehaviourOfKind(EntityKind(kind)) }] }
    const harness = await Effect.runPromise(makeHarness({ entities, playerPose: nearbyPlayer }))
    const before = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))
    await Effect.runPromise(requestAnimalItemUse(harness.state, action, 'reject', id, { mode: 'survival', slotIndex: 27 }))
    await harness.run()
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{ success: false, outcome }])
    expect(await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))).toEqual(before)
    expect(harness.commitCalls()).toBe(0)
  })

  it('rejects an unknown target without consuming the held item', async () => {
    const empty = emptyPlayerStorage()
    const stack = Result.getOrThrow(makeItemStack('wheat', StackCount(2)))
    const playerStorage = { ...empty, inventory: { ...empty.inventory,
      slots: empty.inventory.slots.map((slot, index) => index === 27 ? stack : slot) } }
    const harness = await Effect.runPromise(makeHarness({ playerStorage }))
    await Effect.runPromise(requestAnimalItemUse(harness.state, 'FeedAnimal', 'missing', EntityId('missing'),
      { mode: 'survival', slotIndex: 27 }))
    await harness.run()
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{ success: false, outcome: 'InvalidTarget' }])
    expect(harness.commitCalls()).toBe(0)
    const storage = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
    expect(storage.state).toEqual(playerStorage)
  })
})

describe('milking a cow', () => {
  const nearbyPlayer = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)({ pose: {
    feetPosition: { dimension: DIMENSION, x: 0, y: 64, z: 0 }, yawRadians: 0, pitchRadians: 0,
  } }).pose
  const HELD_SLOT = 27
  const cowId = EntityId('test:cow')
  const herd = (options: Readonly<{ x?: number; growthTicks?: number }> = {}) => ({
    nextSerial: EntitySerial(1),
    entities: [{
      id: cowId, kind: EntityKind('cow'),
      feetPosition: position(PositionAxis(options.x ?? 0), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(10),
      behaviour: { ...initialEcosystemMobState(), animal: {
        growthTicks: NonNegativeTickCount(options.growthTicks ?? 0), loveTicks: NonNegativeTickCount(0),
        breedingCooldownTicks: NonNegativeTickCount(0), sheared: false,
      } },
    }],
  })
  const storageWith = (
    items: Readonly<Record<number, readonly [ItemType, number]>>,
    base: PlayerStorage = emptyPlayerStorage(),
  ): PlayerStorage => ({
    ...base,
    inventory: { ...base.inventory, slots: base.inventory.slots.map((slot, index) => {
      const entry = items[index]
      return entry === undefined ? slot : Result.getOrThrow(makeItemStack(entry[0], StackCount(entry[1])))
    }) },
  })
  const itemsIn = (storage: PlayerStorage) => storage.inventory.slots.flatMap((stack, index) =>
    stack === undefined ? [] : [[index, stack.item, Number(stack.count)] as const])
  type Harness = Effect.Success<ReturnType<typeof makeHarness>>
  const storageOf = async (harness: Harness) => (await Effect.runPromise(
    harness.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))).state
  const cowOf = async (harness: Harness) => (await Effect.runPromise(
    harness.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))).state
  const milk = async (harness: Harness, mode: 'survival' | 'creative' = 'survival') => {
    await Effect.runPromise(requestAnimalItemUse(harness.state, 'MilkAnimal', 'milk', cowId, { mode, slotIndex: HELD_SLOT }))
    await harness.run()
    return Effect.runPromise(drainItemUseResults(harness.state))
  }

  it.each(['survival', 'creative'] as const)('turns the only bucket into milk in %s without changing the cow', async (mode) => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: storageWith({ [HELD_SLOT]: ['bucket', 1] }), entities: herd(), playerPose: nearbyPlayer,
    }))
    const cowBefore = await cowOf(harness)

    expect(await milk(harness, mode)).toStrictEqual([
      { action: 'MilkAnimal', requestId: 'milk', success: true, outcome: 'Milked' },
    ])

    expect(itemsIn(await storageOf(harness))).toStrictEqual([[0, 'milk_bucket', 1]])
    expect(await cowOf(harness)).toStrictEqual(cowBefore)
    expect(harness.commitCalls()).toBe(1)
  })

  it('milks the same cow twice in a row from one stack of buckets', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: storageWith({ [HELD_SLOT]: ['bucket', 3] }), entities: herd(), playerPose: nearbyPlayer,
    }))

    expect(await milk(harness)).toMatchObject([{ success: true, outcome: 'Milked' }])
    expect(await milk(harness)).toMatchObject([{ success: true, outcome: 'Milked' }])

    expect(itemsIn(await storageOf(harness))).toStrictEqual([
      [0, 'milk_bucket', 1], [1, 'milk_bucket', 1], [HELD_SLOT, 'bucket', 1],
    ])
  })

  it('takes the bucket from the held slot even when a later slot holds buckets too', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: storageWith({ [HELD_SLOT]: ['bucket', 2], 35: ['bucket', 2] }), entities: herd(), playerPose: nearbyPlayer,
    }))

    expect(await milk(harness)).toMatchObject([{ success: true, outcome: 'Milked' }])

    expect(itemsIn(await storageOf(harness))).toStrictEqual([
      [0, 'milk_bucket', 1], [HELD_SLOT, 'bucket', 1], [35, 'bucket', 2],
    ])
  })

  it('reuses the emptied held slot when every other slot is full', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: storageWith({ [HELD_SLOT]: ['bucket', 1] }, fullPlayerStorage()), entities: herd(), playerPose: nearbyPlayer,
    }))

    expect(await milk(harness)).toMatchObject([{ success: true, outcome: 'Milked' }])

    expect((await storageOf(harness)).inventory.slots[HELD_SLOT]).toMatchObject({ item: 'milk_bucket', count: 1 })
  })

  it.each([
    { reason: 'a full inventory', items: { [HELD_SLOT]: ['bucket', 2] }, base: fullPlayerStorage(), entities: herd(), outcome: 'InventoryFull' },
    { reason: 'a calf', items: { [HELD_SLOT]: ['bucket', 1] }, base: emptyPlayerStorage(), entities: herd({ growthTicks: 100 }), outcome: 'InvalidTarget' },
    { reason: 'a cow out of reach', items: { [HELD_SLOT]: ['bucket', 1] }, base: emptyPlayerStorage(), entities: herd({ x: 20 }), outcome: 'InvalidTarget' },
    { reason: 'a filled bucket', items: { [HELD_SLOT]: ['water_bucket', 1] }, base: emptyPlayerStorage(), entities: herd(), outcome: 'InvalidItem' },
  ] as const)('answers $outcome for $reason and changes nothing', async ({ items, base, entities, outcome }) => {
    const playerStorage = storageWith(items, base)
    const harness = await Effect.runPromise(makeHarness({ playerStorage, entities, playerPose: nearbyPlayer }))
    const cowBefore = await cowOf(harness)

    expect(await milk(harness)).toMatchObject([{ success: false, outcome }])

    expect(await storageOf(harness)).toEqual(playerStorage)
    expect(await cowOf(harness)).toStrictEqual(cowBefore)
    expect(harness.commitCalls()).toBe(0)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
  })

  it('retries after another owner commits between its snapshots', async () => {
    const playerStorage = storageWith({ [HELD_SLOT]: ['bucket', 1] })
    const harness = await Effect.runPromise(makeHarness({ playerStorage, entities: herd(), playerPose: nearbyPlayer }))
    const interactions = harness.interactionsWithCoordinator(
      coordinatorWithRevisionBump(harness.coordinator, GAMEPLAY_PLAYER_STORAGE_OWNER_ID))
    await Effect.runPromise(requestAnimalItemUse(harness.state, 'MilkAnimal', 'milk', cowId, { mode: 'survival', slotIndex: HELD_SLOT }))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await storageOf(harness)).toEqual(playerStorage)

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{ success: true, outcome: 'Milked' }])
    expect(itemsIn(await storageOf(harness))).toStrictEqual([[0, 'milk_bucket', 1]])
  })

  it('milks the cow under the crosshair', async () => {
    const playerPose = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)({ pose: {
      feetPosition: { dimension: DIMENSION, x: 0.5, y: 64, z: 5.5 }, yawRadians: 0, pitchRadians: 0,
    } }).pose
    const cow = herd().entities[0]!
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: storageWith({ [HELD_SLOT]: ['bucket', 1] }), playerPose,
      entities: { nextSerial: EntitySerial(1), entities: [
        { ...cow, feetPosition: position(PositionAxis(0.5), PositionAxis(64.72), PositionAxis(4)) },
      ] },
    }))
    await Effect.runPromise(requestTargetedAnimalItemUse(harness.state, harness.store.api, {
      coordinator: harness.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID,
    }, { action: 'MilkAnimal', requestId: 'aimed', inventory: { mode: 'survival', slotIndex: HELD_SLOT } }))
    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([
      { action: 'MilkAnimal', success: true, outcome: 'Milked' },
    ])
  })
})

describe('registered Fishing plans in the interactions stage', () => {
  it('uses the registered projectile owner default for Cast and commits both plans once', async () => {
    const harness = await Effect.runPromise(makeHarness({ omitProjectileOwnerId: true }))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(requestFishingCast(harness.state, {
      requestId: 'cast-default-projectile-owner',
      actor: FISHER,
      bobber: NEXT_BOBBER,
      tick: Schema.decodeUnknownSync(SimulationTickSchema)(1),
      dimension: INITIAL_DIMENSION,
      launch: FISHING_LAUNCH,
      profile: SNOWBALL_PROFILE,
      rod: null,
      environment: { hasWater: true, hasSkyAccess: true, isRaining: false, isOpenWater: true },
    }))

    await harness.run()

    const fishing = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))
    const projectiles = await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))
    const [result] = await Effect.runPromise(drainItemUseResults(harness.state))
    expect(result).toMatchObject({ action: 'CastFishing', requestId: 'cast-default-projectile-owner', success: true })
    expect(fishing.state.rods).toStrictEqual([{ actor: FISHER, bobber: NEXT_BOBBER, phase: 'cast' }])
    expect(projectiles.state.projectiles.map(({ id }) => id)).toStrictEqual([NEXT_BOBBER])
    expect(harness.commitCalls()).toBe(1)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toStrictEqual([
      GAMEPLAY_FISHING_OWNER_ID,
      PROJECTILE_REPLICATED_OWNER_ID,
      GAMEPLAY_FISHING_ENCHANTMENTS_OWNER_ID,
    ])
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 1)
  })

  it('requeues a Cast when its fishing and projectile plans observe different owner revisions', async () => {
    const harness = await Effect.runPromise(makeHarness())
    const coordinator = coordinatorWithObserveRevisionBump(
      harness.baseCoordinator,
      PROJECTILE_REPLICATED_OWNER_ID,
    )
    const interactions = harness.interactionsWithCoordinator(coordinator)
    const revisionBefore = await Effect.runPromise(harness.baseCoordinator.revision)
    const request = {
      requestId: 'cast-plan-revision-conflict',
      actor: FISHER,
      bobber: NEXT_BOBBER,
      tick: Schema.decodeUnknownSync(SimulationTickSchema)(1),
      dimension: INITIAL_DIMENSION,
      launch: FISHING_LAUNCH,
      profile: SNOWBALL_PROFILE,
      rod: null,
      environment: { hasWater: true, hasSkyAccess: true, isRaining: false, isOpenWater: true },
    }
    await Effect.runPromise(requestFishingCast(harness.state, request))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([
      { action: 'CastFishing', ...request },
    ])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'PlanBuild', subject: 'Fishing',
      error: { _tag: 'WorldCommitPlanRevisionConflict', expected: revisionBefore, actual: revisionBefore + 1 },
    }])
    expect((await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))).state.rods).toStrictEqual([])
    expect((await Effect.runPromise(harness.baseCoordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))).state.projectiles).toStrictEqual([])
    expect(await Effect.runPromise(harness.baseCoordinator.revision)).toBe(revisionBefore + 1)
    expect(harness.commitCalls()).toBe(0)
  })

  it('reports cancellation of an inactive actor as a plan failure without changing either owner', async () => {
    const harness = await Effect.runPromise(makeHarness({
      fishing: fishingStateWithRod(),
      fishingEnchantments: unenchantedOpenWaterRecord(),
      projectiles: projectileStateWithBobber(),
    }))
    const fishingBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))
    const projectilesBefore = await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))
    await Effect.runPromise(requestFishingCancel(harness.state, 'cancel-inactive-actor', OTHER_FISHER))

    await harness.run()

    expect(harness.commitCalls()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))).toStrictEqual(fishingBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))).toStrictEqual(projectilesBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed',
      operation: 'PlanBuild',
      subject: 'Fishing',
      error: { _tag: 'FishingInvalidState', actor: OTHER_FISHER, operation: 'cancel', reason: 'rod-not-active' },
    }])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
  })

  it('cancels an active cast after losing water and commits rod and bobber removal once', async () => {
    const harness = await Effect.runPromise(makeHarness({
      fishing: fishingStateWithRod(),
      fishingEnchantments: unenchantedOpenWaterRecord(),
      projectiles: projectileStateWithBobber(),
    }))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(requestFishingAdvance(harness.state, {
      requestId: 'advance-lost-water',
      actor: FISHER,
      elapsedTicks: Schema.decodeUnknownSync(FishingElapsedTicksSchema)(120),
      waitTicks: Schema.decodeUnknownSync(FishingWaitTicksSchema)(100),
      approachTicks: Schema.decodeUnknownSync(FishingApproachTicksSchema)(20),
      biteWindowTicks: Schema.decodeUnknownSync(FishingBiteWindowTicksSchema)(20),
      environment: { hasWater: false },
    }))

    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([{
      action: 'AdvanceFishing',
      requestId: 'advance-lost-water',
      success: true,
      outcome: { _tag: 'Cancelled', reason: 'LostWater', bobber: BOBBER },
    }])
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))).state.rods).toStrictEqual([])
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))).state.projectiles).toStrictEqual([])
    expect(harness.commitCalls()).toBe(1)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toStrictEqual([
      GAMEPLAY_FISHING_OWNER_ID,
      GAMEPLAY_FISHING_ENCHANTMENTS_OWNER_ID,
      PROJECTILE_REPLICATED_OWNER_ID,
    ])
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 1)
  })

  it('commits each valid positive fishing progress outcome and keeps the active bobber', async () => {
    const scenarios: ReadonlyArray<{
      readonly name: string
      readonly elapsedTicks: number
      readonly outcome: Readonly<Record<string, unknown>>
      readonly phase: 'cast' | 'bite'
    }> = [
      {
        name: 'waiting',
        elapsedTicks: 20,
        outcome: { _tag: 'Waiting', remainingTicks: 80 },
        phase: 'cast',
      },
      {
        name: 'approaching',
        elapsedTicks: 110,
        outcome: { _tag: 'Approaching', remainingTicks: 10 },
        phase: 'cast',
      },
      {
        name: 'bite',
        elapsedTicks: 120,
        outcome: { _tag: 'Bite', bobber: BOBBER },
        phase: 'bite',
      },
      {
        name: 'escaped',
        elapsedTicks: 140,
        outcome: { _tag: 'Escaped', bobber: BOBBER },
        phase: 'cast',
      },
    ]

    await Promise.all(scenarios.map(async (scenario) => {
      const harness = await Effect.runPromise(makeHarness({
        fishing: fishingStateWithRod(),
        fishingEnchantments: unenchantedOpenWaterRecord(),
        projectiles: projectileStateWithBobber(),
      }))
      const projectileBefore = await Effect.runPromise(harness.coordinator.snapshot(
        PROJECTILE_REPLICATED_OWNER_ID,
        ProjectileServiceSnapshotSchema,
      ))
      const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
      const requestId = `advance-${scenario.name}`
      await Effect.runPromise(requestFishingAdvance(harness.state, {
        requestId,
        actor: FISHER,
        elapsedTicks: Schema.decodeUnknownSync(FishingElapsedTicksSchema)(scenario.elapsedTicks),
        waitTicks: Schema.decodeUnknownSync(FishingWaitTicksSchema)(100),
        approachTicks: Schema.decodeUnknownSync(FishingApproachTicksSchema)(20),
        biteWindowTicks: Schema.decodeUnknownSync(FishingBiteWindowTicksSchema)(20),
        environment: { hasWater: true },
      }))

      await harness.run()

      expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([{
        action: 'AdvanceFishing',
        requestId,
        success: true,
        outcome: scenario.outcome,
      }])
      expect((await Effect.runPromise(harness.coordinator.snapshot(
        GAMEPLAY_FISHING_OWNER_ID,
        FishingStateSchema,
      ))).state.rods).toStrictEqual([{ actor: FISHER, bobber: BOBBER, phase: scenario.phase }])
      const projectileAfter = await Effect.runPromise(harness.coordinator.snapshot(
        PROJECTILE_REPLICATED_OWNER_ID,
        ProjectileServiceSnapshotSchema,
      ))
      expect(projectileAfter.state).toStrictEqual(projectileBefore.state)
      expect(projectileAfter.revision).toBe(revisionBefore + 1)
      expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toStrictEqual([
        GAMEPLAY_FISHING_OWNER_ID,
      ])
      expect(harness.commitCalls()).toBe(1)
      expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 1)
    }))
  })

  it('commits an event-free fishing advance when no interaction event bus is registered', async () => {
    const harness = await Effect.runPromise(makeHarness({
      fishing: fishingStateWithRod(),
      fishingEnchantments: unenchantedOpenWaterRecord(),
      projectiles: projectileStateWithBobber(),
      omitInteractionEventBus: true,
    }))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(requestFishingAdvance(harness.state, {
      requestId: 'advance-without-event-bus',
      actor: FISHER,
      elapsedTicks: Schema.decodeUnknownSync(FishingElapsedTicksSchema)(20),
      waitTicks: Schema.decodeUnknownSync(FishingWaitTicksSchema)(100),
      approachTicks: Schema.decodeUnknownSync(FishingApproachTicksSchema)(20),
      biteWindowTicks: Schema.decodeUnknownSync(FishingBiteWindowTicksSchema)(20),
      environment: { hasWater: true },
    }))

    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([{
      action: 'AdvanceFishing',
      requestId: 'advance-without-event-bus',
      success: true,
      outcome: { _tag: 'Waiting', remainingTicks: 80 },
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(1)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 1)
  })

  it('clears a cast when reeling before a bite without adding a catch to storage', async () => {
    const harness = await Effect.runPromise(makeHarness({
      fishing: fishingStateWithRod(),
      fishingEnchantments: unenchantedOpenWaterRecord(),
      projectiles: projectileStateWithBobber(),
    }))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(requestFishingReel(harness.state, 'reel-before-bite', FISHER))

    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([{
      action: 'ReelFishing',
      requestId: 'reel-before-bite',
      success: true,
      outcome: { _tag: 'NoBite' },
    }])
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))).state.rods).toStrictEqual([])
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))).state.projectiles).toStrictEqual([])
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).state.inventory.slots.every((slot) => slot === undefined)).toBe(true)
    expect(harness.commitCalls()).toBe(1)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 1)
  })

  it('uses the registered projectile owner default for Cancel and commits the rod removal once', async () => {
    const harness = await Effect.runPromise(makeHarness({
      fishing: fishingStateWithRod(),
      fishingEnchantments: unenchantedOpenWaterRecord(),
      projectiles: projectileStateWithBobber(),
      omitProjectileOwnerId: true,
    }))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(requestFishingCancel(harness.state, 'cancel-default-projectile-owner', FISHER))

    await harness.run()

    const fishing = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))
    const projectiles = await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))
    const [result] = await Effect.runPromise(drainItemUseResults(harness.state))
    expect(result).toMatchObject({
      action: 'CancelFishing',
      requestId: 'cancel-default-projectile-owner',
      success: true,
      outcome: { _tag: 'Cancelled', actor: FISHER, bobber: BOBBER },
    })
    expect(fishing.state.rods).toStrictEqual([])
    expect(projectiles.state.projectiles).toStrictEqual([])
    expect(harness.commitCalls()).toBe(1)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toStrictEqual([
      GAMEPLAY_FISHING_OWNER_ID,
      GAMEPLAY_FISHING_ENCHANTMENTS_OWNER_ID,
      PROJECTILE_REPLICATED_OWNER_ID,
    ])
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 1)
  })

  it('requeues Cancel when the active rod has no projectile entry', async () => {
    const harness = await Effect.runPromise(makeHarness({ fishing: fishingStateWithRod() }))
    const fishingBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))
    const projectilesBefore = await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(requestFishingCancel(harness.state, 'cancel-missing-projectile', FISHER))

    await harness.run()

    expect(harness.commitCalls()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))).toStrictEqual(fishingBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))).toStrictEqual(projectilesBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toMatchObject([
      { action: 'CancelFishing', requestId: 'cancel-missing-projectile', actor: FISHER },
    ])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
  })

  it('requeues a caught Reel when the registered player inventory has no capacity', async () => {
    const harness = await Effect.runPromise(makeHarness({
      fishing: fishingStateWithRod('bite'),
      fishingEnchantments: unenchantedOpenWaterRecord(),
      projectiles: projectileStateWithBobber(),
      playerStorage: fullPlayerStorage(),
    }))
    const fishingBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))
    const projectilesBefore = await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const seedBefore = await Effect.runPromise(Ref.get(harness.state.rollSeed))
    await Effect.runPromise(requestFishingReel(harness.state, 'reel-full-inventory', FISHER))

    await harness.run()

    expect(harness.commitCalls()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))).toStrictEqual(fishingBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))).toStrictEqual(projectilesBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).toBe(seedBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toMatchObject([
      { action: 'ReelFishing', requestId: 'reel-full-inventory', actor: FISHER },
    ])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
  })

  it('reports the fishing service rejection when casting for an actor with an active rod', async () => {
    const harness = await Effect.runPromise(makeHarness({
      fishing: fishingStateWithRod(),
      fishingEnchantments: unenchantedOpenWaterRecord(),
      projectiles: projectileStateWithBobber(),
    }))
    const fishingBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))
    const projectilesBefore = await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(requestFishingCast(harness.state, {
      requestId: 'cast-active-actor',
      actor: FISHER,
      bobber: NEXT_BOBBER,
      tick: Schema.decodeUnknownSync(SimulationTickSchema)(2),
      dimension: DIMENSION,
      launch: FISHING_LAUNCH,
      profile: SNOWBALL_PROFILE,
      rod: null,
      environment: { hasWater: true, hasSkyAccess: true, isRaining: false, isOpenWater: true },
    }))

    await harness.run()

    expect(harness.commitCalls()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))).toStrictEqual(fishingBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))).toStrictEqual(projectilesBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed',
      operation: 'PlanBuild',
      subject: 'Fishing',
      error: { _tag: 'FishingInvalidState' },
    }])
  })

  it('reels a catch into player storage and commits fishing, storage, and bobber removal once', async () => {
    const harness = await Effect.runPromise(makeHarness({
      fishing: fishingStateWithRod('bite'),
      fishingEnchantments: unenchantedOpenWaterRecord(),
      projectiles: projectileStateWithBobber(),
    }))
    const fishingBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const seedBefore = await Effect.runPromise(Ref.get(harness.state.rollSeed))
    await Effect.runPromise(requestFishingReel(harness.state, 'reel-catch', FISHER))

    await harness.run()

    const fishingAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))
    const projectilesAfter = await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))
    const storageAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      action: 'ReelFishing',
      requestId: 'reel-catch',
      success: true,
      outcome: { _tag: 'Caught' },
    }])
    expect(fishingAfter.state.rods).toStrictEqual([])
    expect(projectilesAfter.state.projectiles).toStrictEqual([])
    expect(storageAfter.state.inventory.slots.some((slot) => slot !== undefined)).toBe(true)
    expect(harness.commitCalls()).toBe(1)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toEqual(expect.arrayContaining([
      GAMEPLAY_FISHING_OWNER_ID,
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PROJECTILE_REPLICATED_OWNER_ID,
    ]))
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 1)
    expect(fishingAfter.revision).toBe(fishingBefore.revision + 1)
    expect(storageAfter.revision).toBe(storageBefore.revision + 1)
    expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).not.toBe(seedBefore)
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toHaveLength(1)
  })

  it('reports a caught Reel as unsupported when its required event bus is unavailable', async () => {
    const harness = await Effect.runPromise(makeHarness({
      fishing: fishingStateWithRod('bite'),
      fishingEnchantments: unenchantedOpenWaterRecord(),
      projectiles: projectileStateWithBobber(),
      omitInteractionEventBus: true,
    }))
    const fishingBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))
    const projectilesBefore = await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const seedBefore = await Effect.runPromise(Ref.get(harness.state.rollSeed))
    await Effect.runPromise(requestFishingReel(harness.state, 'reel-without-event-bus', FISHER))

    await harness.run()

    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))).toStrictEqual(fishingBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))).toStrictEqual(projectilesBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).toBe(seedBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toStrictEqual([{
      _tag: 'Unsupported',
      action: 'Fishing',
      requestId: 'reel-without-event-bus',
      reason: 'OwnerRegistrationUnavailable',
    }])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
  })

  it('rejects a cast whose valid projectile ID is already occupied', async () => {
    const harness = await Effect.runPromise(makeHarness({ projectiles: projectileStateWithBobber() }))
    const fishingBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))
    const projectilesBefore = await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(requestFishingCast(harness.state, {
      requestId: 'cast-occupied-projectile-id',
      actor: FISHER,
      bobber: BOBBER,
      tick: Schema.decodeUnknownSync(SimulationTickSchema)(1),
      dimension: INITIAL_DIMENSION,
      launch: FISHING_LAUNCH,
      profile: SNOWBALL_PROFILE,
      rod: null,
      environment: { hasWater: true, hasSkyAccess: true, isRaining: false, isOpenWater: true },
    }))

    await harness.run()

    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))).toStrictEqual(fishingBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))).toStrictEqual(projectilesBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'CandidateBuild', subject: 'Fishing', error: { _tag: 'SchemaError' },
    }])
    expect(harness.commitCalls()).toBe(0)
  })

  it('reports missing projectile registration for Cast and Reel without changing the active rod', async () => {
    const harness = await Effect.runPromise(makeHarness({
      fishing: fishingStateWithRod(),
      fishingEnchantments: unenchantedOpenWaterRecord(),
      omitProjectileOwnerId: true,
      omitProjectileRegistration: true,
    }))
    const fishingBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(requestFishingCast(harness.state, {
      requestId: 'cast-without-projectile-registration',
      actor: OTHER_FISHER,
      bobber: NEXT_BOBBER,
      tick: Schema.decodeUnknownSync(SimulationTickSchema)(2),
      dimension: DIMENSION,
      launch: FISHING_LAUNCH,
      profile: SNOWBALL_PROFILE,
      rod: null,
      environment: { hasWater: true, hasSkyAccess: true, isRaining: false, isOpenWater: true },
    }))
    await Effect.runPromise(requestFishingReel(
      harness.state,
      'reel-without-projectile-registration',
      FISHER,
    ))

    await harness.run()

    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))).toStrictEqual(fishingBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([
      { _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Fishing', error: { _tag: 'ReplicatedOwnerUnknown' } },
      { _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Fishing', error: { _tag: 'ReplicatedOwnerUnknown' } },
    ])
    expect(harness.commitCalls()).toBe(0)
  })

  it('does not reel a caught item when player storage owner observation fails', async () => {
    const harness = await Effect.runPromise(makeHarness({
      fishing: fishingStateWithRod('bite'),
      fishingEnchantments: unenchantedOpenWaterRecord(),
      projectiles: projectileStateWithBobber(),
      omitPlayerStorageRegistration: true,
    }))
    const fishingBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))
    const projectilesBefore = await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const seedBefore = await Effect.runPromise(Ref.get(harness.state.rollSeed))
    await Effect.runPromise(requestFishingReel(harness.state, 'reel-without-storage-owner', FISHER))

    await harness.run()

    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_FISHING_OWNER_ID,
      FishingStateSchema,
    ))).toStrictEqual(fishingBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))).toMatchObject({ state: projectilesBefore.state, revision: projectilesBefore.revision })
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).toBe(seedBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Fishing', error: { _tag: 'ReplicatedOwnerUnknown' },
    }])
    expect(harness.commitCalls()).toBe(0)
  })
})

describe('interaction input and world boundaries', () => {
  it('records a bow knockback offset overflow when the host origin differs from the player pose', async () => {
    const target = {
      ...combatTarget('bow-offset-overflow'),
      feetPosition: position(PositionAxis(Number.MAX_VALUE), PositionAxis(64 - 0.9), PositionAxis(0)),
    }
    const playerPose = {
      ...meleePlayerPose,
      feetPosition: { ...meleePlayerPose.feetPosition, x: PositionAxis(-Number.MAX_VALUE) },
    }
    // The stage reads the held bow before resolving the hit, in creative mode too.
    const harness = await Effect.runPromise(makeHarness({
      playerPose: meleePlayerPose,
      playerStorage: playerStorageWithBow(),
      entities: { entities: [target], nextSerial: EntitySerial(1) },
    }))
    const before = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))
    let playerReads = 0
    const coordinator: WorldCommitCoordinatorApi = {
      ...harness.coordinator,
      snapshot: (ownerId, schema) => Effect.gen(function* () {
        if (ownerId === GAMEPLAY_PLAYER_OWNER_ID && ++playerReads === 2) {
          yield* harness.baseCoordinator.commit({
            expectedRevision: yield* harness.baseCoordinator.revision,
            expectedDimensions: [],
            changes: [{ ownerId, state: { pose: playerPose } }],
          }).pipe(Effect.orDie)
        }
        return yield* harness.coordinator.snapshot(ownerId, schema)
      }),
    }
    await Effect.runPromise(requestBowShot(harness.state, 'bow-offset-overflow', {
      origin: position(target.feetPosition.x, PositionAxis(target.feetPosition.y + 0.9), target.feetPosition.z),
      dirX: 0, dirY: 1, dirZ: 0, chargeSecs: BOW_FULL_CHARGE_SECS, inventory: { mode: 'creative', slotIndex: 0 },
    }))
    await Effect.runPromise(harness.interactionsWithCoordinator(coordinator).run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'CandidateBuild', subject: 'Entities', error: 'invalid-offset',
    }])
    const after = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))
    expect(after.state).toStrictEqual(before.state)
    expect(after.revision).toBe(before.revision + 1)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingMobKnockbacks))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
  })

  it('rejects malformed queued positions independently and continues with a valid request', async () => {
    const harness = await Effect.runPromise(makeHarness())
    const invalidKey = 'not-a-cell' as ReturnType<typeof blockPositionKeyOf>
    const requests: ReadonlyArray<ItemUseRequest> = [
      { action: 'TillSoil', requestId: 'bad-till', positionKey: invalidKey, heldItem: 'iron_hoe' },
      { action: 'PlantPotato', requestId: 'bad-plant', positionKey: invalidKey, heldItem: 'potato' },
      { action: 'HarvestPotato', requestId: 'bad-harvest', positionKey: invalidKey, roll: 0.5 },
      { action: 'UseBucket', requestId: 'bad-bucket', positionKey: invalidKey, heldItem: 'bucket', activeDimension: DIMENSION, targetDimension: DIMENSION },
      { requestId: 'bad-ignition', positionKey: invalidKey, heldItem: 'flint_and_steel' },
    ]
    await Effect.runPromise(Ref.set(harness.state.pendingItemUses, requests))
    await Effect.runPromise(Ref.set(harness.state.pendingPlacements, [{ positionKey: invalidKey, heldItem: 'stone' }]))
    await Effect.runPromise(Ref.set(harness.state.pendingBreaks, [invalidKey]))
    await Effect.runPromise(Ref.set(harness.state.pendingBlockUses, [{ requestId: 'bad-block-use', positionKey: invalidKey }]))
    await Effect.runPromise(requestBoneMeal(harness.state, 'valid-non-crop', blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))))
    await harness.run()

    const faults = await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))
    for (const request of requests) {
      expect(faults).toContainEqual({
        _tag: 'GameplayRequestFault', source: request.requestId === 'bad-ignition' ? 'Tnt' : 'ItemUse',
        requestId: request.requestId, reason: 'InvalidBlockPositionKey',
      })
    }
    expect(faults).toContainEqual({ _tag: 'GameplayRequestFault', source: 'ItemUse', reason: 'InvalidBlockPositionKey', positionKey: invalidKey })
    expect(faults).toContainEqual({ _tag: 'GameplayRequestFault', source: 'BlockUse', requestId: 'bad-block-use', reason: 'InvalidBlockPositionKey' })
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      requestId: 'valid-non-crop', success: false, outcome: { _tag: 'notCrop' },
    }])
    expect(harness.commitCalls()).toBe(0)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
  })

  it('rejects an invalid correlated placement command injected into the public queue', async () => {
    const harness = await Effect.runPromise(makeHarness())
    const command = { requestId: 'malformed-placement', positionKey: blockPositionKeyOf(blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))), heldItem: 'stone' as const }
    Object.defineProperty(command, 'requestId', { value: undefined, enumerable: true })
    await Effect.runPromise(Ref.set(harness.state.pendingPlacements, [command]))
    await harness.run()
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'PlanBuild', subject: 'ItemUse', error: { _tag: 'InvalidBlockPlacementCommand', field: 'requestId' },
    }])
    expect(await Effect.runPromise(drainBlockPlacementResults(harness.state))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
  })

  for (const [name, tool] of [
    ['undefined', undefined], ['null', null], ['primitive', 0], ['prototype', Object.create({ tool: 'pickaxe' })], ['fortune', { fortuneLevel: undefined }],
  ] as const) {
    it(`records a malformed ${name} mining context without mining`, async () => {
      const cell = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
      const stone = Option.getOrThrow(blockIdOf('stone'))
      const harness = await Effect.runPromise(makeHarness({ blocks: [[cell, stone]] }))
      await Effect.runPromise(Ref.set(harness.state.heldTool, tool as NonNullable<Parameters<typeof requestBlockBreak>[2]>))
      if (name === 'undefined') await Effect.runPromise(requestBlockBreak(harness.state, cell))
      else await Effect.runPromise(Ref.set(harness.state.pendingBreaks, [blockPositionKeyOf(cell)]))
      await harness.run()
      expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toMatchObject([{
        _tag: 'GameplayRequestFault', source: 'Mining',
        reason: name === 'fortune' ? 'InvalidBlockLootFortuneLevel' : 'InvalidBlockLootContext',
      }])
      expect(await Effect.runPromise(harness.store.api.getBlock(cell))).toStrictEqual({ _tag: 'Block', block: stone })
      expect(harness.commitCalls()).toBe(0)
    })
  }

  for (const [action, y] of [
    ['TillSoil', -1], ['TillSoil', CHUNK_HEIGHT - 1], ['PlantPotato', -1], ['PlantPotato', CHUNK_HEIGHT - 1], ['HarvestPotato', -1],
  ] as const) {
    it(`refuses ${action} at world boundary ${y} without committing`, async () => {
      const harness = await Effect.runPromise(makeHarness())
      const cell = blockPosition(BlockAxis(0), BlockAxis(y), BlockAxis(0))
      if (action === 'TillSoil') await Effect.runPromise(requestSoilTill(harness.state, 'world-boundary', cell, 'iron_hoe'))
      else if (action === 'PlantPotato') await Effect.runPromise(requestPotatoPlanting(harness.state, 'world-boundary', cell))
      else await Effect.runPromise(requestPotatoHarvest(harness.state, 'world-boundary', cell, 0.5))
      await harness.run()
      expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
        requestId: 'world-boundary', success: false, outcome: { _tag: 'OutOfWorld' },
      }])
      expect(harness.commitCalls()).toBe(0)
      expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    })
  }

  it('reports a registered crop mismatch when a crop block has no corresponding owner entry', async () => {
    const cell = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
    const crop = Option.getOrThrow(blockIdOf('potato_crop'))
    const harness = await Effect.runPromise(makeHarness({ blocks: [[cell, crop]] }))
    await Effect.runPromise(requestPotatoHarvest(harness.state, 'missing-crop-owner-entry', cell, 0.5))
    await harness.run()
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      requestId: 'missing-crop-owner-entry', success: false,
      outcome: { _tag: 'cropOwnerMismatch', block: 'potato_crop', registeredCrop: undefined },
    }])
    expect(harness.commitCalls()).toBe(0)
  })

})

describe('registered Brewing bottle collection in the interactions stage', () => {
  const collectBottle = (state: GameplayFrameState, bottleIndex = 0) => requestCollectBrewingBottle(state, {
    requestId: bottleIndex === 0 ? 'collect-brewing-bottle' : `collect-brewing-bottle-${String(bottleIndex)}`,
    actor: FISHER,
    tick: Schema.decodeUnknownSync(SimulationTickSchema)(12),
    address: {
      dimension: DIMENSION,
      position: blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1)),
    },
    bottleIndex,
  })

  it('rejects a schema-valid damageable bottle stack without committing', async () => {
    const brewing = Schema.decodeUnknownSync(BrewingServiceStateSchema)({
      bottles: [Result.getOrThrow(makeItemStack('wooden_sword', StackCount(1))), undefined, undefined],
      ingredient: undefined,
      fuel: undefined,
      fuelCharges: 0,
      brewProgressSecs: 0,
    })
    const harness = await Effect.runPromise(makeHarness({ brewing }))

    await Effect.runPromise(collectBottle(harness.state))
    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([{
      action: 'CollectBrewingBottle',
      requestId: 'collect-brewing-bottle',
      success: false,
      outcome: { _tag: 'InvalidStack' },
    }])
    expect(harness.commitCalls()).toBe(0)
  })

  it('returns InventoryFull without committing or changing the stand and storage owners', async () => {
    const harness = await Effect.runPromise(makeHarness({
      brewing: brewingStateWithBottle(),
      playerStorage: fullPlayerStorage(),
    }))
    const brewingBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_BREWING_OWNER_ID,
      BrewingServiceStateSchema,
    ))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(collectBottle(harness.state))

    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      action: 'CollectBrewingBottle',
      requestId: 'collect-brewing-bottle',
      success: false,
      outcome: { _tag: 'InventoryFull', item: 'water_bottle', count: 1 },
    }])
    expect(harness.commitCalls()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_BREWING_OWNER_ID,
      BrewingServiceStateSchema,
    ))).toStrictEqual(brewingBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
  })

  it('reports bottle collection as unsupported and removes it when its event bus is unavailable', async () => {
    const harness = await Effect.runPromise(makeHarness({
      brewing: brewingStateWithBottle(),
      omitInteractionEventBus: true,
    }))
    const brewingBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_BREWING_OWNER_ID,
      BrewingServiceStateSchema,
    ))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(collectBottle(harness.state))

    await harness.run()

    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_BREWING_OWNER_ID,
      BrewingServiceStateSchema,
    ))).toStrictEqual(brewingBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toStrictEqual([{
      _tag: 'Unsupported',
      action: 'CollectBrewingBottle',
      requestId: 'collect-brewing-bottle',
      reason: 'OwnerRegistrationUnavailable',
    }])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
  })

  it('keeps the owner commit and successful result when publishing its pickup event fails', async () => {
    const harness = await Effect.runPromise(makeHarness({ brewing: brewingStateWithBottle() }))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    harness.rejectEventPublishes(true)
    await Effect.runPromise(collectBottle(harness.state))

    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      action: 'CollectBrewingBottle',
      requestId: 'collect-brewing-bottle',
      success: true,
      outcome: { _tag: 'Collected', item: 'water_bottle', count: 1, remainingCount: 0 },
    }])
    const brewing = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_BREWING_OWNER_ID,
      BrewingServiceStateSchema,
    ))
    const storage = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    expect(brewing.state.bottles[0]).toBeUndefined()
    expect(storage.state.inventory.slots[0]).toMatchObject({ item: 'water_bottle', count: 1 })
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 1)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'EventPublish', subject: 'Brewing',
    }])
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(1)
  })

  it('requeues bottle pickup after atomic rejection and commits both owners plus its event once on retry', async () => {
    const harness = await Effect.runPromise(makeHarness({ brewing: brewingStateWithBottle() }))
    const brewingBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_BREWING_OWNER_ID,
      BrewingServiceStateSchema,
    ))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(collectBottle(harness.state))
    harness.rejectCommits(true)

    await harness.run()

    expect(harness.commitCalls()).toBe(1)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_BREWING_OWNER_ID,
      BrewingServiceStateSchema,
    ))).toStrictEqual(brewingBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toMatchObject([
      { action: 'CollectBrewingBottle', requestId: 'collect-brewing-bottle' },
    ])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed',
      operation: 'WorldCommit',
      subject: 'Brewing',
      error: { _tag: 'WorldCommitEmptyRequest' },
    }])

    harness.rejectCommits(false)
    await harness.run()

    const brewingAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_BREWING_OWNER_ID,
      BrewingServiceStateSchema,
    ))
    const storageAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      action: 'CollectBrewingBottle',
      requestId: 'collect-brewing-bottle',
      success: true,
      outcome: { _tag: 'Collected', item: 'water_bottle', count: 1, remainingCount: 0 },
    }])
    expect(brewingAfter.state.bottles[0]).toBeUndefined()
    expect(storageAfter.state.inventory.slots.some((slot) => slot?.item === 'water_bottle')).toBe(true)
    expect(harness.commitCalls()).toBe(2)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toStrictEqual([
      GAMEPLAY_BREWING_OWNER_ID,
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    ])
    expect(brewingAfter.revision).toBe(revisionBefore + 1)
    expect(storageAfter.revision).toBe(revisionBefore + 1)
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toMatchObject([{
      _tag: 'ItemPickedUp',
      source: { _tag: 'BrewingStand', address: {
        dimension: DIMENSION,
        position: blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1)),
      } },
    }])
  })

  it('collects from each bottle slot with one atomic owner commit (fast-check)', async () => {
    await FastCheck.assert(
      FastCheck.asyncProperty(FastCheck.integer({ min: 0, max: 2 }), async (bottleIndex) => {
        const harness = await Effect.runPromise(makeHarness({ brewing: brewingStateWithBottle(bottleIndex) }))
        const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
        await Effect.runPromise(collectBottle(harness.state, bottleIndex))

        await harness.run()

        const brewing = await Effect.runPromise(harness.coordinator.snapshot(
          GAMEPLAY_BREWING_OWNER_ID,
          BrewingServiceStateSchema,
        ))
        const storage = await Effect.runPromise(harness.coordinator.snapshot(
          GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
          PlayerStorageSnapshotSchema,
        ))
        expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
          action: 'CollectBrewingBottle',
          requestId: bottleIndex === 0 ? 'collect-brewing-bottle' : `collect-brewing-bottle-${String(bottleIndex)}`,
          success: true,
          outcome: { _tag: 'Collected', item: 'water_bottle', count: 1, remainingCount: 0 },
        }])
        expect(brewing.state.bottles[bottleIndex]).toBeUndefined()
        expect(storage.state.inventory.slots.some((slot) => slot?.item === 'water_bottle')).toBe(true)
        expect(harness.commitCalls()).toBe(1)
        expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toStrictEqual([
          GAMEPLAY_BREWING_OWNER_ID,
          GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        ])
        expect(harness.lastRequest()?.blockWrite).toBeUndefined()
        expect(brewing.revision).toBe(revisionBefore + 1)
        expect(storage.revision).toBe(revisionBefore + 1)
        expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 1)
        expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toMatchObject([{
          _tag: 'ItemPickedUp',
          source: { _tag: 'BrewingStand', address: {
            dimension: DIMENSION,
            position: blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1)),
          } },
        }])
      }),
      { numRuns: 24 },
    )
  })

  it('reports an empty stand slot without changing either registered owner', async () => {
    const harness = await Effect.runPromise(makeHarness())
    const brewingBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_BREWING_OWNER_ID,
      BrewingServiceStateSchema,
    ))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(collectBottle(harness.state))

    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([{
      action: 'CollectBrewingBottle',
      requestId: 'collect-brewing-bottle',
      success: false,
      outcome: { _tag: 'Empty' },
    }])
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_BREWING_OWNER_ID,
      BrewingServiceStateSchema,
    ))).toStrictEqual(brewingBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(harness.commitCalls()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
  })

  it('records owner snapshot failures when either collection owner is unregistered', async () => {
    const scenarios: ReadonlyArray<{
      readonly requestId: string
      readonly options: Readonly<{
        readonly omitBrewingRegistration?: boolean
        readonly omitPlayerStorageRegistration?: boolean
      }>
    }> = [
      {
        requestId: 'collect-without-brewing-owner',
        options: { omitBrewingRegistration: true },
      },
      {
        requestId: 'collect-without-storage-owner',
        options: { omitPlayerStorageRegistration: true },
      },
    ]

    await Promise.all(scenarios.map(async (scenario) => {
      const harness = await Effect.runPromise(makeHarness({
        brewing: brewingStateWithBottle(),
        ...scenario.options,
      }))
      const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
      await Effect.runPromise(requestCollectBrewingBottle(harness.state, {
        requestId: scenario.requestId,
        actor: FISHER,
        tick: Schema.decodeUnknownSync(SimulationTickSchema)(13),
        address: { dimension: DIMENSION, position: blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1)) },
        bottleIndex: 0,
      }))

      await harness.run()

      expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Brewing', error: { _tag: 'ReplicatedOwnerUnknown' },
      }])
      expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
      expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
      expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
      expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
      expect(harness.commitCalls()).toBe(0)
    }))
  })
})

describe('registered Brewing item plans in the interactions stage', () => {
  it('returns MissingItem for valid fuel and bottle requests when storage has neither item', async () => {
    const scenarios: ReadonlyArray<{
      readonly requestId: string
      readonly action: 'InsertBrewingFuel' | 'InsertBrewingBottle'
      readonly enqueue: (state: GameplayFrameState, requestId: string) => Effect.Effect<void, Schema.SchemaError>
    }> = [
      {
        requestId: 'fuel-without-blaze-powder',
        action: 'InsertBrewingFuel',
        enqueue: insertBrewingFuel,
      },
      {
        requestId: 'bottle-without-water-bottle',
        action: 'InsertBrewingBottle',
        enqueue: (state, requestId) => insertBrewingBottle(state, requestId, 0, 'water_bottle'),
      },
    ]

    await Promise.all(scenarios.map(async (scenario) => {
      const harness = await Effect.runPromise(makeHarness())
      const brewingBefore = await Effect.runPromise(harness.coordinator.snapshot(
        GAMEPLAY_BREWING_OWNER_ID,
        BrewingServiceStateSchema,
      ))
      const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      ))
      const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
      await Effect.runPromise(scenario.enqueue(harness.state, scenario.requestId))

      await harness.run()

      expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([{
        action: scenario.action,
        requestId: scenario.requestId,
        success: false,
        failure: 'MissingItem',
      }])
      expect(await Effect.runPromise(harness.coordinator.snapshot(
        GAMEPLAY_BREWING_OWNER_ID,
        BrewingServiceStateSchema,
      ))).toStrictEqual(brewingBefore)
      expect(await Effect.runPromise(harness.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      ))).toStrictEqual(storageBefore)
      expect(harness.commitCalls()).toBe(0)
      expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    }))
  })

  it('reports the storage snapshot failure for a valid brewing fuel request', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('blaze_powder', 1),
      omitPlayerStorageRegistration: true,
    }))
    const brewingBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_BREWING_OWNER_ID,
      BrewingServiceStateSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(insertBrewingFuel(harness.state, 'fuel-storage-snapshot-failure'))

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Brewing',
      error: { _tag: 'ReplicatedOwnerUnknown' },
    }])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_BREWING_OWNER_ID,
      BrewingServiceStateSchema,
    ))).toStrictEqual(brewingBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(harness.commitCalls()).toBe(0)
  })

  it('returns typed drink failures for an empty slot and a valid non-potion item', async () => {
    const empty = emptyPlayerStorage()
    const stone = Result.getOrThrow(makeItemStack('stone', StackCount(1)))
    const storageWithStone: PlayerStorage = {
      ...empty,
      inventory: {
        ...empty.inventory,
        slots: empty.inventory.slots.map((slot, index) => index === 0 ? stone : slot),
      },
    }
    const scenarios: ReadonlyArray<{
      readonly requestId: string
      readonly playerStorage: PlayerStorage
      readonly failure: Readonly<Record<string, unknown>>
    }> = [
      {
        requestId: 'drink-empty-slot',
        playerStorage: empty,
        failure: { _tag: 'PotionDrinkEmptySlot', slotIndex: 0 },
      },
      {
        requestId: 'drink-stone',
        playerStorage: storageWithStone,
        failure: { _tag: 'PotionDrinkNotDrinkable', slotIndex: 0, item: 'stone' },
      },
    ]

    await Promise.all(scenarios.map(async (scenario) => {
      const harness = await Effect.runPromise(makeHarness({ playerStorage: scenario.playerStorage }))
      const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
      await Effect.runPromise(useBrewingPotion(harness.state, {
        requestId: scenario.requestId,
        actor: FISHER,
        tick: Schema.decodeUnknownSync(SimulationTickSchema)(1),
        slotIndex: 0,
      }))

      await harness.run()

      expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([{
        action: 'DrinkPotion',
        requestId: scenario.requestId,
        success: false,
        failure: scenario.failure,
      }])
      expect(harness.commitCalls()).toBe(0)
      expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
      expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    }))
  })

  it('inserts speed_ii, speed_long, healing, and healing_ii as brewing bottles through the stage', async () => {
    const potions = ['speed_ii', 'speed_long', 'healing', 'healing_ii'] as const

    await Promise.all(potions.map(async (potion) => {
      const harness = await Effect.runPromise(makeHarness({
        playerStorage: playerStorageWithItem(potionItem[potion], 1),
      }))
      const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
      const requestId = `insert-${potion}-bottle`
      await Effect.runPromise(insertBrewingBottle(harness.state, requestId, 0, { potion }))

      await harness.run()

      expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([{
        action: 'InsertBrewingBottle',
        requestId,
        success: true,
        outcome: undefined,
      }])
      const brewing = await Effect.runPromise(harness.coordinator.snapshot(
        GAMEPLAY_BREWING_OWNER_ID,
        BrewingServiceStateSchema,
      ))
      const storage = await Effect.runPromise(harness.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      ))
      expect(brewing.state.bottles[0]).toMatchObject({ item: potionItem[potion], count: 1 })
      expect(storage.state.inventory.slots[0]).toBeUndefined()
      expect(harness.commitCalls()).toBe(1)
      expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toEqual(expect.arrayContaining([
        GAMEPLAY_BREWING_OWNER_ID,
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      ]))
      expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 1)
    }))
  })

  it('drinks speed_ii, speed_long, healing, and healing_ii as mc-sim 0.17 defines them', async () => {
    const potions = [
      ['speed_ii', { type: 'speed', durationSecs: 90, amplifier: 1 }],
      ['speed_long', { type: 'speed', durationSecs: 480, amplifier: 0 }],
      ['healing', { type: 'instant_health', durationSecs: 0, amplifier: 0 }],
      ['healing_ii', { type: 'instant_health', durationSecs: 0, amplifier: 1 }],
    ] as const

    await Promise.all(potions.map(async ([potion, effect]) => {
      const harness = await Effect.runPromise(makeHarness({
        playerStorage: playerStorageWithItem(potionItem[potion], 1),
      }))
      const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
      const requestId = `drink-${potion}`
      await Effect.runPromise(useBrewingPotion(harness.state, {
        requestId,
        actor: FISHER,
        tick: Schema.decodeUnknownSync(SimulationTickSchema)(6),
        slotIndex: 0,
      }))

      await harness.run()

      const results = await Effect.runPromise(drainItemUseResults(harness.state))
      expect(results).toHaveLength(1)
      expect(results[0]).toMatchObject({
        action: 'DrinkPotion',
        requestId,
        success: true,
        outcome: { _tag: 'Consumed', item: potionItem[potion], effect },
      })
      const storage = await Effect.runPromise(harness.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      ))
      expect(storage.state.inventory.slots[0]).toMatchObject({ item: 'glass_bottle', count: 1 })
      expect(harness.commitCalls()).toBe(1)
      expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 1)
      expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
      expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toMatchObject([{
        _tag: 'ItemConsumed',
        actor: FISHER,
        tick: 6,
        use: 'potion',
      }])
    }))
  })

  it('preserves a valid poison potion when its storage or status-effect owner is unavailable', async () => {
    const scenarios: ReadonlyArray<{
      readonly requestId: string
      readonly options: Readonly<{
        readonly omitPlayerStorageRegistration?: boolean
        readonly omitStatusEffectsOwnerId?: boolean
        readonly omitStatusEffectsRegistration?: boolean
      }>
      readonly failure: 'OwnerSnapshot' | 'Unsupported'
      readonly failureCount: number
    }> = [
      {
        requestId: 'drink-without-storage-registration',
        options: { omitPlayerStorageRegistration: true },
        failure: 'OwnerSnapshot',
        failureCount: 1,
      },
      {
        requestId: 'drink-without-status-owner-id',
        options: { omitStatusEffectsOwnerId: true },
        failure: 'Unsupported',
        failureCount: 0,
      },
      {
        requestId: 'drink-without-status-registration',
        options: { omitStatusEffectsRegistration: true },
        failure: 'OwnerSnapshot',
        failureCount: 2,
      },
    ]

    await Promise.all(scenarios.map(async (scenario) => {
      const harness = await Effect.runPromise(makeHarness({
        playerStorage: playerStorageWithItem('potion_of_poison', 1),
        ...scenario.options,
      }))
      const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
      const storageBefore = scenario.options.omitPlayerStorageRegistration
        ? undefined
        : await Effect.runPromise(harness.coordinator.snapshot(
          GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
          PlayerStorageSnapshotSchema,
        ))
      await Effect.runPromise(useBrewingPotion(harness.state, {
        requestId: scenario.requestId,
        actor: FISHER,
        tick: Schema.decodeUnknownSync(SimulationTickSchema)(14),
        slotIndex: 0,
      }))

      await harness.run()

      if (scenario.failure === 'Unsupported') {
        expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toMatchObject([{
          _tag: 'Unsupported', action: 'Brewing', requestId: scenario.requestId,
          reason: 'OwnerRegistrationUnavailable',
        }])
      } else {
        expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject(
          Array.from({ length: scenario.failureCount }, () => ({
            _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Brewing',
            error: { _tag: 'ReplicatedOwnerUnknown' },
          })),
        )
      }
      expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
      expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
      expect(await Effect.runPromise(Ref.get(harness.state.playerMovementSpeedMultiplier))).toBe(1)
      if (storageBefore !== undefined) {
        expect(await Effect.runPromise(harness.coordinator.snapshot(
          GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
          PlayerStorageSnapshotSchema,
        ))).toStrictEqual(storageBefore)
      }
      expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
      expect(harness.commitCalls()).toBe(0)
    }))
  })

  it('records typed unsupported outcomes when the interaction stage has no commit context', async () => {
    const harness = await Effect.runPromise(makeHarness())
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(requestFishingCancel(harness.state, 'cancel-without-commit', FISHER))
    await Effect.runPromise(requestFishingCast(harness.state, {
      requestId: 'cast-without-commit',
      actor: FISHER,
      bobber: NEXT_BOBBER,
      tick: Schema.decodeUnknownSync(SimulationTickSchema)(1),
      dimension: DIMENSION,
      launch: FISHING_LAUNCH,
      profile: SNOWBALL_PROFILE,
      rod: null,
      environment: { hasWater: true, hasSkyAccess: true, isRaining: false, isOpenWater: true },
    }))
    await Effect.runPromise(requestFishingAdvance(harness.state, {
      requestId: 'advance-without-commit',
      actor: FISHER,
      elapsedTicks: Schema.decodeUnknownSync(FishingElapsedTicksSchema)(120),
      waitTicks: Schema.decodeUnknownSync(FishingWaitTicksSchema)(100),
      approachTicks: Schema.decodeUnknownSync(FishingApproachTicksSchema)(20),
      biteWindowTicks: Schema.decodeUnknownSync(FishingBiteWindowTicksSchema)(20),
      environment: { hasWater: true },
    }))
    await Effect.runPromise(requestFishingReel(harness.state, 'reel-without-commit', FISHER))
    await Effect.runPromise(insertBrewingFuel(harness.state, 'fuel-without-commit'))
    await Effect.runPromise(insertBrewingBottle(harness.state, 'bottle-without-commit', 0, 'water_bottle'))
    await Effect.runPromise(insertBrewingIngredient(harness.state, 'ingredient-without-commit', 'nether_wart'))
    await Effect.runPromise(useBrewingPotion(harness.state, {
      requestId: 'drink-without-commit',
      actor: FISHER,
      tick: Schema.decodeUnknownSync(SimulationTickSchema)(1),
      slotIndex: 0,
    }))
    await Effect.runPromise(requestCollectBrewingBottle(harness.state, {
      requestId: 'collect-without-commit',
      actor: FISHER,
      tick: Schema.decodeUnknownSync(SimulationTickSchema)(1),
      address: { dimension: DIMENSION, position: blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1)) },
      bottleIndex: 0,
    }))
    const bowRequest = {
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      dirX: 0,
      dirY: 0,
      dirZ: 1,
      chargeSecs: BOW_FULL_CHARGE_SECS,
      inventory: { mode: 'creative' as const, slotIndex: 0 },
    }
    await Effect.runPromise(requestBowShot(harness.state, 'bow-without-commit', bowRequest))
    const meleeRequest = {
      requestId: 'melee-without-commit',
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      direction: position(PositionAxis(0), PositionAxis(0), PositionAxis(1)),
      reach: AttackRangeDistance(3),
      damage: 4,
    }
    await Effect.runPromise(requestMeleeAttack(harness.state, meleeRequest))
    await Effect.runPromise(requestBlockBreak(
      harness.state,
      blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(2)),
      undefined,
      { dimension: DIMENSION, toolLocation: undefined },
    ))
    const placePosition = blockPosition(BlockAxis(3), BlockAxis(64), BlockAxis(3))
    await Effect.runPromise(requestBlockPlacement(harness.state, {
      positionKey: blockPositionKeyOf(placePosition),
      heldItem: 'stone',
    }))
    const commandPosition = blockPosition(BlockAxis(4), BlockAxis(64), BlockAxis(3))
    await Effect.runPromise(requestBlockPlacementCommand(harness.state, {
      requestId: 'place-command-without-commit',
      positionKey: blockPositionKeyOf(commandPosition),
      heldItem: 'stone',
    }))
    await Effect.runPromise(requestEnderPearlThrow(harness.state, {
      requestId: 'pearl-without-commit',
      dirX: 1,
      dirY: 0,
      dirZ: 0,
      hitDistance: 2,
      inventory: { mode: 'creative', slotIndex: 0 },
    }))

    await Effect.runPromise(harness.interactionsWithoutCommit.run(DeltaTimeSecs(0)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toEqual(expect.arrayContaining([
      {
        _tag: 'Unsupported',
        action: 'Fishing',
        requestId: 'cancel-without-commit',
        reason: 'WorldCommitCoordinatorUnavailable',
      },
      ...['cast-without-commit', 'advance-without-commit', 'reel-without-commit'].map((requestId) => ({
        _tag: 'Unsupported',
        action: 'Fishing',
        requestId,
        reason: 'WorldCommitCoordinatorUnavailable',
      })),
      {
        _tag: 'Unsupported',
        action: 'Brewing',
        requestId: 'fuel-without-commit',
        reason: 'WorldCommitCoordinatorUnavailable',
      },
      ...['bottle-without-commit', 'ingredient-without-commit', 'drink-without-commit'].map((requestId) => ({
        _tag: 'Unsupported',
        action: 'Brewing',
        requestId,
        reason: 'WorldCommitCoordinatorUnavailable',
      })),
      {
        _tag: 'Unsupported',
        action: 'CollectBrewingBottle',
        requestId: 'collect-without-commit',
        reason: 'WorldCommitCoordinatorUnavailable',
      },
      {
        _tag: 'Unsupported',
        action: 'BowShot',
        requestId: 'bow-without-commit',
        reason: 'WorldCommitCoordinatorUnavailable',
      },
      {
        _tag: 'Unsupported',
        action: 'MeleeAttack',
        requestId: 'melee-without-commit',
        reason: 'WorldCommitCoordinatorUnavailable',
      },
      {
        _tag: 'Unsupported',
        action: 'MineBlock',
        requestId: '0',
        reason: 'WorldCommitCoordinatorUnavailable',
      },
      { _tag: 'Unsupported', action: 'PlaceBlock', reason: 'WorldCommitCoordinatorUnavailable' },
      { _tag: 'Unsupported', action: 'EnderPearl', reason: 'WorldCommitCoordinatorUnavailable' },
    ]))
    expect(await Effect.runPromise(Ref.get(harness.state.pendingBowShots))).toStrictEqual([{
      ...bowRequest,
      requestId: 'bow-without-commit',
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingMeleeAttacks))).toStrictEqual([meleeRequest])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingPearlThrows))).toStrictEqual([])
    expect(await Effect.runPromise(drainBlockPlacementResults(harness.state))).toStrictEqual([{
      requestId: 'place-command-without-commit',
      success: false,
      consumed: false,
      replayed: false,
      outcome: { _tag: 'Unsupported', reason: 'WorldCommitCoordinatorUnavailable' },
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
  })

  it('reports a potion use as unsupported and removes it when its post-commit event bus is unavailable', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('potion_of_poison', 1),
      omitInteractionEventBus: true,
    }))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const effectsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
      StatusEffectStateSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const request = {
      requestId: 'drink-poison-without-event-bus',
      actor: FISHER,
      tick: Schema.decodeUnknownSync(SimulationTickSchema)(6),
      slotIndex: 0,
    }
    await Effect.runPromise(useBrewingPotion(harness.state, request))

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toStrictEqual([{
      _tag: 'Unsupported',
      action: 'Brewing',
      requestId: request.requestId,
      reason: 'OwnerRegistrationUnavailable',
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
      StatusEffectStateSchema,
    ))).toStrictEqual(effectsBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
  })

  it('requeues a potion plan after its owner commit is rejected and applies it on retry', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('potion_of_swiftness', 1),
    }))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const request = {
      requestId: 'drink-speed-retry',
      actor: FISHER,
      tick: Schema.decodeUnknownSync(SimulationTickSchema)(6),
      slotIndex: 0,
    }
    await Effect.runPromise(useBrewingPotion(harness.state, request))
    harness.rejectCommits(true)

    await harness.run()

    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.playerMovementSpeedMultiplier))).toBe(1)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toMatchObject([
      { action: 'DrinkPotion', requestId: request.requestId },
    ])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'WorldCommit', subject: 'Brewing',
      error: { _tag: 'WorldCommitEmptyRequest' },
    }])
    expect(harness.commitCalls()).toBe(1)

    harness.rejectCommits(false)
    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      action: 'DrinkPotion',
      requestId: request.requestId,
      success: true,
      outcome: { _tag: 'Consumed' },
    }])
    const storageAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    expect(storageAfter.state.inventory.slots[0]).toMatchObject({ item: 'glass_bottle', count: 1 })
    expect(await Effect.runPromise(Ref.get(harness.state.playerMovementSpeedMultiplier))).toBe(1.2)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 1)
    expect(harness.commitCalls()).toBe(2)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toEqual(expect.arrayContaining([
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
    ]))
  })

  it('consumes a water bottle without effects and applies poison without granting speed', async () => {
    const scenarios: ReadonlyArray<{
      readonly requestId: string
      readonly item: ItemType
      readonly outcome: Readonly<Record<string, unknown>>
      readonly statusEffects: ReadonlyArray<Readonly<Record<string, unknown>>>
      readonly changedOwners: ReadonlyArray<ReplicatedOwnerId>
    }> = [
      {
        requestId: 'drink-water-without-effect',
        item: 'water_bottle',
        outcome: { _tag: 'ConsumedWithoutEffect', item: 'water_bottle' },
        statusEffects: [],
        changedOwners: [GAMEPLAY_PLAYER_STORAGE_OWNER_ID],
      },
      {
        requestId: 'drink-poison-without-speed',
        item: 'potion_of_poison',
        outcome: {
          _tag: 'Consumed',
          item: 'potion_of_poison',
          effect: { type: 'poison', durationSecs: 45, amplifier: 0 },
        },
        statusEffects: [{ type: 'poison', remainingSecs: 45, pulseClockSecs: 0, amplifier: 0 }],
        changedOwners: [GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GAMEPLAY_STATUS_EFFECTS_OWNER_ID],
      },
    ]

    await Promise.all(scenarios.map(async (scenario) => {
      const harness = await Effect.runPromise(makeHarness({
        playerStorage: playerStorageWithItem(scenario.item, 1),
      }))
      const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
      await Effect.runPromise(useBrewingPotion(harness.state, {
        requestId: scenario.requestId,
        actor: FISHER,
        tick: Schema.decodeUnknownSync(SimulationTickSchema)(7),
        slotIndex: 0,
      }))

      await harness.run()

      expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([{
        action: 'DrinkPotion',
        requestId: scenario.requestId,
        success: true,
        outcome: scenario.outcome,
      }])
      const storage = await Effect.runPromise(harness.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      ))
      const status = await Effect.runPromise(harness.coordinator.snapshot(
        GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
        StatusEffectStateSchema,
      ))
      expect(storage.state.inventory.slots[0]).toMatchObject({ item: 'glass_bottle', count: 1 })
      expect(status.state.effects).toStrictEqual(scenario.statusEffects)
      expect(status.revision).toBe(revisionBefore + 1)
      expect(await Effect.runPromise(Ref.get(harness.state.playerMovementSpeedMultiplier))).toBe(1)
      expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toStrictEqual(scenario.changedOwners)
      expect(harness.commitCalls()).toBe(1)
      expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 1)
      expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toMatchObject([{
        _tag: 'ItemConsumed',
        actor: FISHER,
        item: itemIdOf(scenario.item),
        tick: 7,
        use: 'potion',
      }])
    }))
  })

  it('commits fuel, bottle, ingredient, and potion effects with their registered owner candidates', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItems([
        ['blaze_powder', 1],
        ['water_bottle', 1],
        ['nether_wart', 1],
        ['potion_of_swiftness', 1],
      ]),
    }))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)

    await Effect.runPromise(insertBrewingFuel(harness.state, 'insert-fuel-success'))
    await harness.run()
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([{
      action: 'InsertBrewingFuel',
      requestId: 'insert-fuel-success',
      success: true,
      outcome: undefined,
    }])
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toEqual(expect.arrayContaining([
      GAMEPLAY_BREWING_OWNER_ID,
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    ]))

    await Effect.runPromise(insertBrewingBottle(harness.state, 'insert-bottle-success', 0, 'water_bottle'))
    await harness.run()
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([{
      action: 'InsertBrewingBottle',
      requestId: 'insert-bottle-success',
      success: true,
      outcome: undefined,
    }])

    await Effect.runPromise(insertBrewingIngredient(harness.state, 'insert-ingredient-success', 'nether_wart'))
    await harness.run()
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([{
      action: 'InsertBrewingIngredient',
      requestId: 'insert-ingredient-success',
      success: true,
      outcome: undefined,
    }])

    await Effect.runPromise(useBrewingPotion(harness.state, {
      requestId: 'drink-speed-potion',
      actor: FISHER,
      tick: Schema.decodeUnknownSync(SimulationTickSchema)(5),
      slotIndex: 3,
    }))
    await harness.run()
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      action: 'DrinkPotion',
      requestId: 'drink-speed-potion',
      success: true,
      outcome: { _tag: 'Consumed' },
    }])

    const brewing = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_BREWING_OWNER_ID,
      BrewingServiceStateSchema,
    ))
    const storage = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    expect(brewing.state.fuelCharges).toBeGreaterThan(0)
    expect(brewing.state.bottles[0]).toMatchObject({ item: 'water_bottle', count: 1 })
    expect(brewing.state.ingredient).toMatchObject({ item: 'nether_wart', count: 1 })
    expect(storage.state.inventory.slots.slice(0, 4)).toMatchObject([
      { item: 'glass_bottle', count: 1 },
      undefined,
      undefined,
      undefined,
    ])
    expect(await Effect.runPromise(Ref.get(harness.state.playerMovementSpeedMultiplier))).toBe(1.2)
    expect(harness.commitCalls()).toBe(4)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 4)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toEqual(expect.arrayContaining([
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
    ]))
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([{
      _tag: 'ItemConsumed',
      actor: FISHER,
      count: 1,
      item: itemIdOf('potion_of_swiftness'),
      tick: 5,
      use: 'potion',
    }])
  })
})

describe('owner-backed mining and villager trade coverage in the interactions stage', () => {
  it('spills mature loot with a full inventory and requeues the same mining intent after commit rejection', async () => {
    const target = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(2))
    const dirt = Option.getOrThrow(blockIdOf('dirt'))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[target, dirt]],
      playerStorage: fullPlayerStorage(),
    }))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const dropsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const seedBefore = await Effect.runPromise(Ref.get(harness.state.rollSeed))
    await Effect.runPromise(requestBlockBreak(harness.state, target, undefined, {
      dimension: DIMENSION,
      toolLocation: undefined,
    }))
    harness.rejectCommits(true)

    await harness.run()

    expect(await Effect.runPromise(harness.store.blockAt(target))).toBe(dirt)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))).toStrictEqual(dropsBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).toBe(seedBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingBreaks))).toHaveLength(1)
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed',
      operation: 'WorldCommit',
      subject: 'Mining',
      error: { _tag: 'WorldCommitEmptyRequest' },
    }])

    harness.rejectCommits(false)
    await harness.run()

    const storageAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const dropsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))
    expect(await Effect.runPromise(harness.store.blockAt(target))).toBeUndefined()
    expect(storageAfter.state.inventory.slots.every((slot) => slot?.item === 'stone')).toBe(true)
    expect(dropsAfter.state.items).toMatchObject([{
      feetPosition: { x: 2.5, y: 64.5, z: 2.5 },
      dimension: DIMENSION,
      behaviour: { _tag: 'DroppedItem', item: 'dirt', count: 1, eligibleFromFrame: 10 },
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingBreaks))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(2)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toStrictEqual([
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
    ])
    expect(harness.lastRequest()?.blockWrite?.edits).toHaveLength(1)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 1)
  })

  it('leaves both trade owners unchanged when the single trade commit is rejected', async () => {
    const villager = makeVillager('coverage-trader', 'farmer')
    const offer = villager.offers.find(({ input }) => input.item === 'wheat')!
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('wheat', 64),
      villagerTrades: { villagers: [villager], restockElapsedSecs: 0 },
    }))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const tradesBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
      GameplayVillagerTradeSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(requestVillagerTrade(harness.state, {
      requestId: 'trade-commit-rejected',
      villagerId: villager.id,
      offerId: offer.id,
    }))
    harness.rejectCommits(true)

    await harness.run()

    expect(harness.commitCalls()).toBe(1)
    expect(await Effect.runPromise(drainVillagerTradeResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
      GameplayVillagerTradeSnapshotSchema,
    ))).toStrictEqual(tradesBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed',
      operation: 'WorldCommit',
      subject: 'ItemUse',
      error: { _tag: 'WorldCommitEmptyRequest' },
    }])
  })

  it('records the owner snapshot failure when the host omitted the villager trade registration', async () => {
    const villager = makeVillager('unregistered-coverage-trader', 'farmer')
    const offer = villager.offers.find(({ input }) => input.item === 'wheat')!
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('wheat', 64),
      villagerTrades: { villagers: [villager], restockElapsedSecs: 0 },
      omitVillagerTradesRegistration: true,
    }))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    await Effect.runPromise(requestVillagerTrade(harness.state, {
      requestId: 'trade-owner-not-registered',
      villagerId: villager.id,
      offerId: offer.id,
    }))

    await harness.run()

    expect(harness.commitCalls()).toBe(0)
    expect(await Effect.runPromise(drainVillagerTradeResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed',
      operation: 'OwnerSnapshot',
      subject: 'ItemUse',
      error: { _tag: 'ReplicatedOwnerUnknown' },
    }])
  })

  it('requeues a trade when storage and trade snapshots span a concurrent owner revision', async () => {
    const villager = makeVillager('revision-coverage-trader', 'farmer')
    const offer = villager.offers.find(({ input }) => input.item === 'wheat')!
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('wheat', 64),
      villagerTrades: { villagers: [villager], restockElapsedSecs: 0 },
    }))
    const baseCoordinator = harness.baseCoordinator
    const storageBefore = await Effect.runPromise(baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    let injected = false
    const coordinator: WorldCommitCoordinatorApi = {
      ...baseCoordinator,
      snapshot: <Codec extends Schema.Codec<any, any>>(ownerId: ReplicatedOwnerId, schema: Codec) =>
        Effect.gen(function* () {
          if (ownerId === GAMEPLAY_VILLAGER_TRADES_OWNER_ID && !injected) {
            injected = true
            const trades = yield* baseCoordinator.snapshot(ownerId, GameplayVillagerTradeSnapshotSchema)
            const changedTrades = Schema.decodeUnknownSync(GameplayVillagerTradeSnapshotSchema)({
              ...trades.state,
              restockElapsedSecs: trades.state.restockElapsedSecs + 1,
            })
            yield* baseCoordinator.commit({
              expectedRevision: trades.revision,
              expectedDimensions: [],
              changes: [{ ownerId: GAMEPLAY_VILLAGER_TRADES_OWNER_ID, state: changedTrades }],
            }).pipe(Effect.orDie)
          }
          return yield* baseCoordinator.snapshot(ownerId, schema)
        }),
    }
    const interactions = harness.interactionsWithCoordinator(coordinator)
    const revisionBefore = await Effect.runPromise(baseCoordinator.revision)
    const request = {
      requestId: 'trade-revision-conflict',
      villagerId: villager.id,
      offerId: offer.id,
    }
    await Effect.runPromise(requestVillagerTrade(harness.state, request))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    const tradesAfter = await Effect.runPromise(baseCoordinator.snapshot(
      GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
      GameplayVillagerTradeSnapshotSchema,
    ))
    expect(injected).toBe(true)
    expect(harness.commitCalls()).toBe(0)
    expect(await Effect.runPromise(drainVillagerTradeResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingVillagerTrades))).toStrictEqual([request])
    expect(tradesAfter.state.restockElapsedSecs).toBe(1)
    expect(await Effect.runPromise(baseCoordinator.revision)).toBe(revisionBefore + 1)
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed',
      operation: 'OwnerSnapshot',
      subject: 'ItemUse',
      error: {
        _tag: 'WorldRevisionConflict',
        expected: revisionBefore,
        actual: revisionBefore + 1,
      },
    }])

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    const storageAfterRetry = await Effect.runPromise(baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const tradesAfterRetry = await Effect.runPromise(baseCoordinator.snapshot(
      GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
      GameplayVillagerTradeSnapshotSchema,
    ))
    expect(await Effect.runPromise(Ref.get(harness.state.pendingVillagerTrades))).toStrictEqual([])
    expect(await Effect.runPromise(drainVillagerTradeResults(harness.state))).toStrictEqual([
      { ...request, _tag: 'Traded' },
    ])
    expect(storageAfterRetry.state.inventory).not.toStrictEqual(storageBefore.state.inventory)
    expect(tradesAfterRetry.state.villagers[0]?.offers.find(({ id }) => id === offer.id)?.uses).toBe(1)
    expect(await Effect.runPromise(baseCoordinator.revision)).toBe(revisionBefore + 2)
  })

  it('preserves unrelated villagers in the committed trade candidate', async () => {
    const villager = makeVillager('candidate-preservation-trader', 'farmer')
    const unrelatedVillager = makeVillager('unrelated-candidate-trader', 'toolsmith')
    const offer = villager.offers.find(({ input }) => input.item === 'wheat')
    if (offer === undefined) throw new Error('Farmer fixture must include a wheat offer')
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('wheat', 64),
      villagerTrades: {
        villagers: [villager, unrelatedVillager],
        restockElapsedSecs: 0,
      },
    }))
    const request = {
      requestId: 'trade-preserves-unrelated-villager',
      villagerId: villager.id,
      offerId: offer.id,
    }
    await Effect.runPromise(requestVillagerTrade(harness.state, request))

    await harness.run()

    const candidateState = harness.lastRequest()?.changes.find(({ ownerId }) =>
      ownerId === GAMEPLAY_VILLAGER_TRADES_OWNER_ID
    )?.state
    const candidate = Schema.decodeUnknownSync(GameplayVillagerTradeSnapshotSchema)(candidateState)
    const committed = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
      GameplayVillagerTradeSnapshotSchema,
    ))

    expect(await Effect.runPromise(drainVillagerTradeResults(harness.state))).toStrictEqual([
      { ...request, _tag: 'Traded' },
    ])
    expect(candidate.villagers).toContainEqual(unrelatedVillager)
    expect(committed.state.villagers).toContainEqual(unrelatedVillager)
  })

  it('returns a typed UnknownOffer rejection without committing either trade owner', async () => {
    const villager = makeVillager('unknown-offer-trader', 'farmer')
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('wheat', 64),
      villagerTrades: { villagers: [villager], restockElapsedSecs: 0 },
    }))
    const request = {
      requestId: 'trade-unknown-offer',
      villagerId: villager.id,
      offerId: 'not-an-offer',
    }
    await Effect.runPromise(requestVillagerTrade(harness.state, request))

    await harness.run()

    expect(await Effect.runPromise(drainVillagerTradeResults(harness.state))).toStrictEqual([
      { ...request, _tag: 'Rejected', reason: 'UnknownOffer' },
    ])
    expect(harness.commitCalls()).toBe(0)
  })
})

describe('retrying item-use intents after owner revision conflicts', () => {
  it('commits effectful food consumption with its status effects in one owner revision', async () => {
    const vitals = { ...SPAWN_VITALS, hungerPoints: HungerPoints(10) }
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('pufferfish', 1),
      vitals,
    }))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(requestFoodUse(harness.state, 'pufferfish-atomic-effects', 'pufferfish', {
      healthPoints: vitals.healthPoints,
      hungerPoints: vitals.hungerPoints,
      maxHungerPoints: vitals.maxHungerPoints,
    }, { _tag: 'Inventory', slotIndex: 0 }))

    await harness.run()

    const storage = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const nextVitals = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const status = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
      StatusEffectStateSchema,
    ))
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      action: 'EatFood',
      requestId: 'pufferfish-atomic-effects',
      success: true,
      consumedCount: 1,
      outcome: { _tag: 'consume' },
    }])
    expect(storage.state.inventory.slots[0]).toBeUndefined()
    expect(nextVitals.state.vitals.hungerPoints).toBeGreaterThan(vitals.hungerPoints)
    expect(status.state.effects.map(({ type }) => type)).toStrictEqual(['hunger', 'nausea', 'poison'])
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toStrictEqual([
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      GAMEPLAY_VITALS_OWNER_ID,
      GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
    ])
    expect([storage.revision, nextVitals.revision, status.revision]).toStrictEqual([
      revisionBefore + 1,
      revisionBefore + 1,
      revisionBefore + 1,
    ])
    expect(harness.commitCalls()).toBe(1)
  })

  it('grants ordinary golden apple absorption through the committed food interaction', async () => {
    const vitals = { ...SPAWN_VITALS, hungerPoints: HungerPoints(10) }
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('golden_apple', 1),
      vitals,
    }))
    await Effect.runPromise(requestFoodUse(harness.state, 'golden-apple-effects', 'golden_apple', {
      healthPoints: vitals.healthPoints,
      hungerPoints: vitals.hungerPoints,
      maxHungerPoints: vitals.maxHungerPoints,
    }, { _tag: 'Inventory', slotIndex: 0 }))

    await harness.run()

    const status = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
      StatusEffectStateSchema,
    ))
    expect(status.state.effects.map(({ type, amplifier, remainingSecs }) => ({ type, amplifier, remainingSecs })))
      .toStrictEqual([
        { type: 'absorption', amplifier: 0, remainingSecs: 120 },
        { type: 'regeneration', amplifier: 1, remainingSecs: 5 },
      ])
    expect(status.state.absorptionHealthPoints).toBe(4)
  })

  it('grants every enchanted golden apple effect with its absorption hearts', async () => {
    const vitals = { ...SPAWN_VITALS, hungerPoints: HungerPoints(10) }
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('enchanted_golden_apple', 1),
      vitals,
    }))
    await Effect.runPromise(requestFoodUse(harness.state, 'enchanted-golden-apple-effects', 'enchanted_golden_apple', {
      healthPoints: vitals.healthPoints,
      hungerPoints: vitals.hungerPoints,
      maxHungerPoints: vitals.maxHungerPoints,
    }, { _tag: 'Inventory', slotIndex: 0 }))

    await harness.run()

    const status = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
      StatusEffectStateSchema,
    ))
    expect(status.state.effects.map(({ type, amplifier, remainingSecs }) => ({ type, amplifier, remainingSecs })))
      .toStrictEqual([
        { type: 'absorption', amplifier: 3, remainingSecs: 120 },
        { type: 'fire_resistance', amplifier: 0, remainingSecs: 300 },
        { type: 'regeneration', amplifier: 1, remainingSecs: 20 },
        { type: 'resistance', amplifier: 0, remainingSecs: 300 },
      ])
    expect(status.state.absorptionHealthPoints).toBe(16)
  })

  it('clears good and bad effects and absorption hearts with milk and returns the bucket', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItems([['enchanted_golden_apple', 1], ['pufferfish', 1], ['milk_bucket', 1]]),
      vitals: { ...SPAWN_VITALS, hungerPoints: HungerPoints(5) },
    }))
    const vitalsOf = async () => (await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))).state.vitals
    const statusOf = async () => (await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_STATUS_EFFECTS_OWNER_ID, StatusEffectStateSchema))).state
    const use = async (item: ItemType, slotIndex: number) => {
      const { healthPoints, hungerPoints, maxHungerPoints } = await vitalsOf()
      await Effect.runPromise(requestFoodUse(harness.state, item, item,
        { healthPoints, hungerPoints, maxHungerPoints }, { _tag: 'Inventory', slotIndex }))
      await harness.run()
      return Effect.runPromise(drainItemUseResults(harness.state))
    }
    await use('enchanted_golden_apple', 0)
    await use('pufferfish', 1)
    const active = await statusOf()
    expect(active.effects.map(({ type }) => type)).toEqual(expect.arrayContaining(['regeneration', 'absorption', 'poison', 'hunger']))
    expect(active.absorptionHealthPoints).toBe(16)
    const vitalsBefore = await vitalsOf()

    expect(await use('milk_bucket', 2)).toMatchObject([
      { action: 'EatFood', success: true, consumedCount: 1, outcome: { _tag: 'consume', clearsEffects: true } },
    ])

    expect(await statusOf()).toStrictEqual({ effects: [] })
    expect(await vitalsOf()).toStrictEqual(vitalsBefore)
    const storage = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
    expect(storage.state.inventory.slots.flatMap((stack) => stack === undefined ? [] : [[stack.item, Number(stack.count)]]))
      .toStrictEqual([['bucket', 1]])
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toStrictEqual([
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GAMEPLAY_VITALS_OWNER_ID, GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
    ])
  })

  it('drinks milk at full hunger with no active effect and stacks the returned bucket', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItems([['bucket', 1], ['milk_bucket', 1]]),
      vitals: SPAWN_VITALS,
    }))
    const { healthPoints, hungerPoints, maxHungerPoints } = SPAWN_VITALS
    expect(hungerPoints).toBe(maxHungerPoints)
    await Effect.runPromise(requestFoodUse(harness.state, 'milk', 'milk_bucket',
      { healthPoints, hungerPoints, maxHungerPoints }, { _tag: 'Inventory', slotIndex: 1 }))

    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{ success: true, consumedCount: 1 }])
    const storage = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
    expect(storage.state.inventory.slots.flatMap((stack) => stack === undefined ? [] : [[stack.item, Number(stack.count)]]))
      .toStrictEqual([['bucket', 2]])
    const vitals = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))
    expect(vitals.state.vitals).toStrictEqual(SPAWN_VITALS)
    const status = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_STATUS_EFFECTS_OWNER_ID, StatusEffectStateSchema))
    expect(status.state).toStrictEqual({ effects: [] })
  })

  it('does not consume effectful food when its status-effect owner is unavailable', async () => {
    const vitals = { ...SPAWN_VITALS, hungerPoints: HungerPoints(10) }
    const requestVitals = {
      healthPoints: vitals.healthPoints,
      hungerPoints: vitals.hungerPoints,
      maxHungerPoints: vitals.maxHungerPoints,
    }
    const missingId = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('pufferfish', 1),
      vitals,
      omitStatusEffectsOwnerId: true,
    }))
    const storageBefore = await Effect.runPromise(missingId.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const vitalsBefore = await Effect.runPromise(missingId.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    await Effect.runPromise(requestFoodUse(missingId.state, 'food-status-owner-id-missing', 'pufferfish', requestVitals, { _tag: 'Inventory', slotIndex: 0 }))

    await missingId.run()

    expect(await Effect.runPromise(Ref.get(missingId.state.unsupportedOperations))).toContainEqual({
      _tag: 'Unsupported',
      action: 'EatFood',
      requestId: 'food-status-owner-id-missing',
      reason: 'OwnerRegistrationUnavailable',
    })
    expect(await Effect.runPromise(drainItemUseResults(missingId.state))).toStrictEqual([])
    expect((await Effect.runPromise(missingId.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).state).toStrictEqual(storageBefore.state)
    expect((await Effect.runPromise(missingId.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))).state).toStrictEqual(vitalsBefore.state)
    expect(missingId.commitCalls()).toBe(0)

    const missingSnapshot = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('pufferfish', 1),
      vitals,
    }))
    const failedSnapshotInteractions = missingSnapshot.interactionsWithCoordinator(
      coordinatorWithSnapshotFailure(missingSnapshot.baseCoordinator, GAMEPLAY_STATUS_EFFECTS_OWNER_ID),
    )
    const failedStorageBefore = await Effect.runPromise(missingSnapshot.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    await Effect.runPromise(requestFoodUse(
      missingSnapshot.state,
      'food-status-owner-snapshot-failed',
      'pufferfish',
      requestVitals,
      { _tag: 'Inventory', slotIndex: 0 },
    ))

    await Effect.runPromise(failedSnapshotInteractions.run(DeltaTimeSecs(0)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(await Effect.runPromise(Ref.get(missingSnapshot.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse',
      error: { _tag: 'ReplicatedOwnerUnknown' },
    }])
    expect(await Effect.runPromise(drainItemUseResults(missingSnapshot.state))).toStrictEqual([])
    expect((await Effect.runPromise(missingSnapshot.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).state).toStrictEqual(failedStorageBefore.state)
    expect(missingSnapshot.commitCalls()).toBe(0)
  })

  it('requeues effectful food when the status snapshot sees a newer owner revision', async () => {
    const vitals = { ...SPAWN_VITALS, hungerPoints: HungerPoints(10) }
    const requestVitals = {
      healthPoints: vitals.healthPoints,
      hungerPoints: vitals.hungerPoints,
      maxHungerPoints: vitals.maxHungerPoints,
    }
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('pufferfish', 1),
      vitals,
    }))
    const coordinator = coordinatorWithRevisionBump(
      harness.baseCoordinator,
      GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
    )
    const interactions = harness.interactionsWithCoordinator(coordinator)
    const revisionBefore = await Effect.runPromise(harness.baseCoordinator.revision)
    const storageBefore = await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    await Effect.runPromise(requestFoodUse(
      harness.state,
      'food-status-revision-conflict',
      'pufferfish',
      requestVitals,
      { _tag: 'Inventory', slotIndex: 0 },
    ))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toMatchObject([{
      action: 'EatFood', requestId: 'food-status-revision-conflict', heldItem: 'pufferfish',
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse',
      error: { _tag: 'WorldRevisionConflict', expected: revisionBefore, actual: revisionBefore + 1 },
    }])
    expect(await Effect.runPromise(harness.baseCoordinator.revision)).toBe(revisionBefore + 1)
    expect((await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).state).toStrictEqual(storageBefore.state)
    expect(harness.commitCalls()).toBe(0)

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    const storageAfter = await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const statusAfter = await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
      StatusEffectStateSchema,
    ))
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      action: 'EatFood', requestId: 'food-status-revision-conflict', success: true, consumedCount: 1,
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(storageAfter.state.inventory.slots[0]).toBeUndefined()
    expect(statusAfter.state.effects.map(({ type }) => type)).toStrictEqual(['hunger', 'nausea', 'poison'])
    expect(await Effect.runPromise(harness.baseCoordinator.revision)).toBe(revisionBefore + 2)
  })

  it('requeues the current and remaining bucket requests after a concurrent owner commit', async () => {
    const firstTarget = blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1))
    const secondTarget = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(1))
    const water = Option.getOrThrow(blockIdOf('water'))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[firstTarget, water], [secondTarget, water]],
      playerStorage: playerStorageWithItems([['bucket', 1], ['bucket', 1]]),
    }))
    const storageBefore = await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.baseCoordinator.revision)
    const interactions = harness.interactionsWithCoordinator(coordinatorWithCommitRevisionBump(
      harness.coordinator,
      harness.baseCoordinator,
    ))
    await Effect.runPromise(requestBucketUse(
      harness.state, 'bucket-revision-conflict-first', firstTarget, 'bucket', DIMENSION,
    ))
    await Effect.runPromise(requestBucketUse(
      harness.state, 'bucket-revision-conflict-second', secondTarget, 'bucket', DIMENSION,
    ))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toMatchObject([
      { action: 'UseBucket', requestId: 'bucket-revision-conflict-first' },
      { action: 'UseBucket', requestId: 'bucket-revision-conflict-second' },
    ])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'WorldCommit', subject: 'ItemUse',
      error: { _tag: 'WorldRevisionConflict' },
    }])
    expect((await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).state).toStrictEqual(storageBefore.state)
    expect(await Effect.runPromise(harness.store.blockAt(firstTarget))).toBe(water)
    expect(await Effect.runPromise(harness.store.blockAt(secondTarget))).toBe(water)
    expect(await Effect.runPromise(harness.baseCoordinator.revision)).toBe(revisionBefore + 1)

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([
      { action: 'UseBucket', requestId: 'bucket-revision-conflict-first', success: true, outcome: { _tag: 'Collected' } },
      { action: 'UseBucket', requestId: 'bucket-revision-conflict-second', success: true, outcome: { _tag: 'Collected' } },
    ])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(await Effect.runPromise(harness.store.blockAt(firstTarget))).toBeUndefined()
    expect(await Effect.runPromise(harness.store.blockAt(secondTarget))).toBeUndefined()
    const storageAfter = await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    expect(storageAfter.state.inventory.slots.slice(0, 2)).toMatchObject([
      { item: 'water_bucket', count: 1 },
      { item: 'water_bucket', count: 1 },
    ])
    expect(harness.commitCalls()).toBe(3)
    expect(await Effect.runPromise(harness.baseCoordinator.revision)).toBe(revisionBefore + 3)
  })

  it('continues after a nonretryable bucket commit failure without publishing its result', async () => {
    const firstTarget = blockPosition(BlockAxis(3), BlockAxis(64), BlockAxis(1))
    const secondTarget = blockPosition(BlockAxis(4), BlockAxis(64), BlockAxis(1))
    const water = Option.getOrThrow(blockIdOf('water'))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[firstTarget, water], [secondTarget, water]],
      playerStorage: playerStorageWithItems([['bucket', 1], ['bucket', 1]]),
    }))
    const interactions = harness.interactionsWithCoordinator(
      coordinatorWithFirstCommitFailure(harness.coordinator),
    )
    await Effect.runPromise(requestBucketUse(harness.state, 'bucket-permanent-failure', firstTarget, 'bucket', DIMENSION))
    await Effect.runPromise(requestBucketUse(harness.state, 'bucket-after-permanent-failure', secondTarget, 'bucket', DIMENSION))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      action: 'UseBucket', requestId: 'bucket-after-permanent-failure', success: true,
      outcome: { _tag: 'Collected' },
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'WorldCommit', subject: 'ItemUse',
      error: { _tag: 'WorldCommitEmptyRequest' },
    }])
    expect(await Effect.runPromise(harness.store.blockAt(firstTarget))).toBe(water)
    expect(await Effect.runPromise(harness.store.blockAt(secondTarget))).toBeUndefined()
    expect(harness.commitCalls()).toBe(1)
  })

  it('publishes a failed bucket result when an empty bucket targets a solid block', async () => {
    const target = blockPosition(BlockAxis(10), BlockAxis(64), BlockAxis(1))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[target, stone]],
      playerStorage: playerStorageWithItem('bucket', 1),
    }))
    await Effect.runPromise(requestBucketUse(
      harness.state,
      'bucket-wrong-target',
      target,
      'bucket',
      DIMENSION,
    ))

    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([{
      action: 'UseBucket',
      requestId: 'bucket-wrong-target',
      heldItem: 'bucket',
      success: false,
      outcome: { _tag: 'WrongTarget', block: stone },
    }])
    expect(await Effect.runPromise(harness.store.blockAt(target))).toBe(stone)
    expect(harness.commitCalls()).toBe(0)
  })

  it('publishes a successful furnace plan through the registered interaction stage', async () => {
    const furnace = {
      ...Result.getOrThrow(emptyFurnaceState()),
      input: Result.getOrThrow(makeItemStack('raw_iron', StackCount(3))),
      fuel: Result.getOrThrow(makeItemStack('coal', StackCount(1))),
    }
    const harness = await Effect.runPromise(makeHarness())
    await Effect.runPromise(requestFurnaceAdvance(
      harness.state,
      'registered-furnace-advance',
      furnace,
      25,
    ))

    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      action: 'AdvanceFurnace',
      requestId: 'registered-furnace-advance',
      success: true,
      plan: { advancedSecs: 10, deferredSecs: 15 },
    }])
  })

  it('replans food consumption after a concurrent commit advances the owner revision', async () => {
    const vitals = { ...SPAWN_VITALS, hungerPoints: HungerPoints(10) }
    const foodVitals = {
      healthPoints: vitals.healthPoints,
      hungerPoints: vitals.hungerPoints,
      maxHungerPoints: vitals.maxHungerPoints,
    }
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('cod', 1),
      vitals,
    }))
    const coordinator = coordinatorWithRevisionBump(
      harness.baseCoordinator,
      GAMEPLAY_VITALS_OWNER_ID,
    )
    const interactions = harness.interactionsWithCoordinator(coordinator)
    const revisionBefore = await Effect.runPromise(harness.baseCoordinator.revision)
    await Effect.runPromise(requestFoodUse(
      harness.state,
      'food-revision-conflict-retry',
      'cod',
      foodVitals,
      { _tag: 'Inventory', slotIndex: 0 },
    ))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toMatchObject([{
      action: 'EatFood',
      requestId: 'food-revision-conflict-retry',
      heldItem: 'cod',
    }])
    expect(await Effect.runPromise(harness.baseCoordinator.revision)).toBe(revisionBefore + 1)
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed',
      operation: 'OwnerSnapshot',
      subject: 'Vitals',
      error: { _tag: 'WorldRevisionConflict', expected: revisionBefore, actual: revisionBefore + 1 },
    }])

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    const storageAfter = await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const vitalsAfter = await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      action: 'EatFood',
      requestId: 'food-revision-conflict-retry',
      success: true,
      consumedCount: 1,
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(storageAfter.state.inventory.slots[0]).toBeUndefined()
    expect(vitalsAfter.state.vitals.hungerPoints).toBeGreaterThan(vitals.hungerPoints)
    expect(await Effect.runPromise(harness.baseCoordinator.revision)).toBe(revisionBefore + 2)
  })
})

describe('registered block-use and placement requests in the interactions stage', () => {
  it('requires an own request id and preserves the omitted-mode default', () => {
    const base = {
      positionKey: blockPositionKeyOf(blockPosition(BlockAxis(3), BlockAxis(64), BlockAxis(3))),
      heldItem: 'stone' as const,
    }
    const omittedMode = { ...base, requestId: 'valid-placement' }
    expect(validateBlockPlacementCommand(omittedMode)).toStrictEqual(Result.succeed(omittedMode))
    expect(validateBlockPlacementCommand(base)).toMatchObject({
      _tag: 'Failure', failure: { _tag: 'InvalidBlockPlacementCommand', field: 'requestId' },
    })
    expect(validateBlockPlacementCommand({ ...omittedMode, requestId: undefined })).toMatchObject({
      _tag: 'Failure', failure: { _tag: 'InvalidBlockPlacementCommand', field: 'requestId' },
    })
    expect(validateBlockPlacementCommand({ ...omittedMode, mode: undefined })).toMatchObject({
      _tag: 'Failure', failure: { _tag: 'InvalidBlockPlacementCommand', field: 'mode' },
    })

    FastCheck.assert(FastCheck.property(FastCheck.anything(), (requestId) => {
      const result = validateBlockPlacementCommand({ ...base, requestId })
      expect(Result.isFailure(result)).toBe(typeof requestId !== 'string')
    }))
    FastCheck.assert(FastCheck.property(FastCheck.anything(), (mode) => {
      const result = validateBlockPlacementCommand({ ...omittedMode, mode })
      expect(Result.isFailure(result)).toBe(mode !== 'survival' && mode !== 'creative')
    }))
  })

  it('records malformed placement commands and processes the next valid request', async () => {
    const target = blockPosition(BlockAxis(11), BlockAxis(64), BlockAxis(3))
    const harness = await Effect.runPromise(makeHarness())
    await Effect.runPromise(requestBlockPlacementCommand(harness.state, {
      positionKey: blockPositionKeyOf(target),
      heldItem: 'stone',
    } as never))
    await Effect.runPromise(requestBlockPlacementCommand(harness.state, {
      requestId: undefined,
      positionKey: blockPositionKeyOf(target),
      heldItem: 'stone',
    } as never))
    await Effect.runPromise(requestBlockPlacementCommand(harness.state, {
      requestId: 'placement-own-undefined-mode',
      positionKey: blockPositionKeyOf(target),
      heldItem: 'stone',
      mode: undefined,
    } as never))
    await Effect.runPromise(requestBlockPlacementCommand(harness.state, {
      requestId: 'placement-invalid-mode',
      positionKey: blockPositionKeyOf(target),
      heldItem: 'stone',
      mode: 'adventure',
    } as never))
    await Effect.runPromise(requestBlockPlacementCommand(harness.state, {
      requestId: 'placement-after-invalid-input',
      positionKey: blockPositionKeyOf(target),
      heldItem: 'stone',
      mode: 'creative',
    }))

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([
      { _tag: 'Failed', operation: 'PlanBuild', subject: 'ItemUse', error: { _tag: 'InvalidBlockPlacementCommand', field: 'requestId' } },
      { _tag: 'Failed', operation: 'PlanBuild', subject: 'ItemUse', error: { _tag: 'InvalidBlockPlacementCommand', field: 'requestId' } },
      { _tag: 'Failed', operation: 'PlanBuild', subject: 'ItemUse', error: { _tag: 'InvalidBlockPlacementCommand', field: 'mode' } },
      { _tag: 'Failed', operation: 'PlanBuild', subject: 'ItemUse', error: { _tag: 'InvalidBlockPlacementCommand', field: 'mode' } },
    ])
    expect(await Effect.runPromise(drainBlockPlacementResults(harness.state))).toMatchObject([{
      requestId: 'placement-after-invalid-input',
      success: true,
      outcome: { _tag: 'Placed' },
    }])
    expect(await Effect.runPromise(harness.store.blockAt(target))).toBe(Option.getOrThrow(blockIdOf('stone')))
    expect(harness.commitCalls()).toBe(1)
  })

  it('reports dead-player refusals for placement, bow, and melee intents', async () => {
    const harness = await Effect.runPromise(makeHarness({
      vitals: { ...SPAWN_VITALS, healthPoints: EntityHealthPoints(0) },
    }))
    await Effect.runPromise(requestBlockPlacementCommand(harness.state, {
      requestId: 'dead-player-placement',
      positionKey: blockPositionKeyOf(blockPosition(BlockAxis(3), BlockAxis(64), BlockAxis(3))),
      heldItem: 'stone',
      mode: 'creative',
    }))
    await Effect.runPromise(requestBowShot(harness.state, 'dead-player-bow', {
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      dirX: 0,
      dirY: 1,
      dirZ: 0,
      chargeSecs: BOW_FULL_CHARGE_SECS,
      inventory: { mode: 'creative', slotIndex: 0 },
    }))
    await Effect.runPromise(requestMeleeAttack(harness.state, {
      requestId: 'dead-player-melee',
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      direction: position(PositionAxis(0), PositionAxis(0), PositionAxis(1)),
      reach: AttackRangeDistance(3),
      damage: 4,
    }))

    await harness.run()

    expect(await Effect.runPromise(drainBlockPlacementResults(harness.state))).toMatchObject([{
      requestId: 'dead-player-placement',
      success: false,
      outcome: { _tag: 'PlayerDead' },
    }])
    expect(await Effect.runPromise(drainBowShotResults(harness.state))).toStrictEqual([{
      requestId: 'dead-player-bow', success: false, outcome: 'PlayerDead',
    }])
    expect(await Effect.runPromise(drainMeleeAttackResults(harness.state))).toStrictEqual([{
      requestId: 'dead-player-melee', success: false, outcome: 'PlayerDead',
    }])
    expect(harness.commitCalls()).toBe(0)
  })

  it('reports lever, non-lever, and unloaded block-use outcomes without committing', async () => {
    const leverPosition = blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1))
    const solidPosition = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(1))
    const unloadedPosition = blockPosition(BlockAxis(32), BlockAxis(64), BlockAxis(1))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [
        [leverPosition, Option.getOrThrow(blockIdOf('lever'))],
        [solidPosition, Option.getOrThrow(blockIdOf('stone'))],
      ],
    }))
    await Effect.runPromise(requestBlockUse(harness.state, 'use-lever', leverPosition))
    await Effect.runPromise(requestBlockUse(harness.state, 'use-stone', solidPosition))
    await Effect.runPromise(requestBlockUse(harness.state, 'use-unloaded', unloadedPosition))

    await harness.run()

    expect(await Effect.runPromise(drainBlockUseResults(harness.state))).toMatchObject([
      { requestId: 'use-lever', success: true, outcome: { _tag: 'ToggleLever', position: leverPosition } },
      { requestId: 'use-stone', success: false, outcome: { _tag: 'NotLever', position: solidPosition } },
      { requestId: 'use-unloaded', success: false, outcome: { _tag: 'ChunkNotLoaded', position: unloadedPosition } },
    ])
    expect(harness.commitCalls()).toBe(0)
  })

  it('routes a door block use through the registered block-state rule stage', async () => {
    const doorPosition = blockPosition(BlockAxis(3), BlockAxis(64), BlockAxis(1))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[doorPosition, Option.getOrThrow(blockIdOf('door'))]],
    }))
    await Effect.runPromise(requestBlockUse(harness.state, 'use-door', doorPosition))

    await harness.run()

    expect(await Effect.runPromise(drainBlockUseResults(harness.state))).toStrictEqual([])
    const stateRules = harness.stages.find(({ id }) => id === GAMEPLAY_STAGE_IDS.blockStateRules)
    expect(stateRules).toBeDefined()
    await Effect.runPromise(stateRules!.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))
    expect(await Effect.runPromise(drainBlockStateRuleResults(harness.state))).toStrictEqual([{
      requestId: 'use-door',
      outcome: { _tag: 'PortUnavailable', position: doorPosition },
    }])
    expect(harness.commitCalls()).toBe(0)
  })

  it('returns a typed failure for a door use when registered stages have no player dimension', async () => {
    const doorPosition = blockPosition(BlockAxis(3), BlockAxis(64), BlockAxis(1))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[doorPosition, Option.getOrThrow(blockIdOf('door'))]],
    }))
    await Effect.runPromise(requestBlockUse(harness.state, 'door-without-player-state', doorPosition))

    await Effect.runPromise(runFrames(harness.stagesWithoutCommit, 1, DeltaTimeSecs(0)))

    expect(await Effect.runPromise(drainBlockUseResults(harness.state))).toStrictEqual([{
      requestId: 'door-without-player-state',
      success: false,
      outcome: 'PlayerStateUnavailable',
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingBlockUses))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingBlockStateRules))).toStrictEqual([])
  })

  it('queues stair-neighbor refresh only after a successful stair break', async () => {
    const target = blockPosition(BlockAxis(3), BlockAxis(64), BlockAxis(2))
    const assertSuccessfulStairBreak = async (stair: 'oak_stairs' | 'purpur_stairs') => {
      const harness = await Effect.runPromise(makeHarness({
        blocks: [[target, Option.getOrThrow(blockIdOf(stair))]],
      }))
      await Effect.runPromise(requestBlockBreak(harness.state, target, undefined, {
        dimension: DIMENSION, toolLocation: undefined,
      }))

      await harness.run()

      expect(await Effect.runPromise(Ref.get(harness.state.pendingBlockStateRules))).toMatchObject([{
        position: target,
        operation: { _tag: 'RefreshStairShapes' },
      }])
      expect(harness.commitCalls()).toBe(1)
    }
    await Promise.all((['oak_stairs', 'purpur_stairs'] as const).map(assertSuccessfulStairBreak))

    const rejected = await Effect.runPromise(makeHarness({
      blocks: [[target, Option.getOrThrow(blockIdOf('oak_stairs'))]],
    }))
    await Effect.runPromise(requestBlockBreak(rejected.state, target, undefined, {
      dimension: DIMENSION, toolLocation: undefined,
    }))
    rejected.rejectCommits(true)
    await rejected.run()
    expect(await Effect.runPromise(Ref.get(rejected.state.pendingBlockStateRules))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(rejected.state.pendingBreaks))).toHaveLength(1)

    const nonStair = await Effect.runPromise(makeHarness({
      blocks: [[target, Option.getOrThrow(blockIdOf('stone'))]],
    }))
    await Effect.runPromise(requestBlockBreak(nonStair.state, target, undefined, {
      dimension: DIMENSION, toolLocation: undefined,
    }))
    await nonStair.run()
    expect(await Effect.runPromise(Ref.get(nonStair.state.pendingBlockStateRules))).toStrictEqual([])

    const keyOnly = await Effect.runPromise(makeHarness({
      blocks: [[target, Option.getOrThrow(blockIdOf('purpur_stairs'))]],
    }))
    await Effect.runPromise(Ref.update(keyOnly.state.pendingBreaks, (pending) => [
      ...pending,
      blockPositionKeyOf(target),
    ]))
    await keyOnly.run()
    expect(await Effect.runPromise(Ref.get(keyOnly.state.pendingBlockStateRules))).toStrictEqual([{
      requestId: `${blockPositionKeyOf(target)}:refresh-stair-shapes`,
      position: target,
      operation: { _tag: 'RefreshStairShapes' },
      dimension: DIMENSION,
    }])
  })

  it('commits a survival placement block write and inventory consumption once', async () => {
    const target = blockPosition(BlockAxis(3), BlockAxis(64), BlockAxis(3))
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('stone', 1),
    }))
    await Effect.runPromise(requestBlockPlacementCommand(harness.state, {
      requestId: 'place-stone-once',
      positionKey: blockPositionKeyOf(target),
      heldItem: 'stone',
    }))

    await harness.run()

    expect(await Effect.runPromise(drainBlockPlacementResults(harness.state))).toMatchObject([{
      requestId: 'place-stone-once',
      success: true,
      consumed: true,
      replayed: false,
      outcome: { _tag: 'Placed' },
    }])
    expect(await Effect.runPromise(harness.store.blockAt(target))).toStrictEqual(Option.getOrThrow(blockIdOf('stone')))
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).state.inventory.slots.every((slot) => slot?.item !== 'stone')).toBe(true)
    expect(harness.commitCalls()).toBe(1)
    expect(harness.lastRequest()?.blockWrite?.edits).toHaveLength(1)
  })

  it('reports a mushroom light-read failure without committing the placement', async () => {
    const target = blockPosition(BlockAxis(3), BlockAxis(64), BlockAxis(3))
    const below = blockPosition(BlockAxis(3), BlockAxis(63), BlockAxis(3))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[below, Option.getOrThrow(blockIdOf('dirt'))]],
      playerStorage: playerStorageWithItem('brown_mushroom', 1),
      getLight: () => Effect.fail(new LightQueueUnderflowError({ index: 0 })),
    }))
    await Effect.runPromise(requestBlockPlacementCommand(harness.state, {
      requestId: 'place-mushroom-light-failure',
      positionKey: blockPositionKeyOf(target),
      heldItem: 'brown_mushroom',
    }))

    await harness.run()

    expect(await Effect.runPromise(drainBlockPlacementResults(harness.state))).toMatchObject([{
      requestId: 'place-mushroom-light-failure',
      success: false,
      consumed: false,
      replayed: false,
      outcome: {
        _tag: 'WorldDataFailed',
        reason: { _tag: 'LightQueueUnderflowError', index: 0 },
      },
    }])
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toMatchObject([{
      _tag: 'WorldDataFailure',
      source: 'ItemUse',
      operation: 'ReadLight',
      position: target,
      reason: { _tag: 'LightQueueUnderflowError', index: 0 },
    }])
    expect(await Effect.runPromise(harness.store.blockAt(target))).toBeUndefined()
    expect(harness.commitCalls()).toBe(0)
  })

  it('records a mushroom light-read failure for a legacy placement request', async () => {
    const target = blockPosition(BlockAxis(3), BlockAxis(64), BlockAxis(3))
    const below = blockPosition(BlockAxis(3), BlockAxis(63), BlockAxis(3))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[below, Option.getOrThrow(blockIdOf('dirt'))]],
      playerStorage: playerStorageWithItem('brown_mushroom', 1),
      getLight: () => Effect.fail(new LightQueueUnderflowError({ index: 0 })),
    }))
    await Effect.runPromise(requestBlockPlacement(harness.state, {
      positionKey: blockPositionKeyOf(target),
      heldItem: 'brown_mushroom',
    }))

    await harness.run()

    expect(await Effect.runPromise(drainBlockPlacementResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toMatchObject([{
      _tag: 'WorldDataFailure',
      source: 'ItemUse',
      operation: 'ReadLight',
      position: target,
      reason: { _tag: 'LightQueueUnderflowError', index: 0 },
    }])
    expect(await Effect.runPromise(harness.store.blockAt(target))).toBeUndefined()
    expect(harness.commitCalls()).toBe(0)
  })

  it('does not commit an unavailable survival item but places a creative block without consuming storage', async () => {
    const unavailable = blockPosition(BlockAxis(4), BlockAxis(64), BlockAxis(3))
    const creative = blockPosition(BlockAxis(5), BlockAxis(64), BlockAxis(3))
    const harness = await Effect.runPromise(makeHarness())
    await Effect.runPromise(requestBlockPlacementCommand(harness.state, {
      requestId: 'place-missing-survival-item',
      positionKey: blockPositionKeyOf(unavailable),
      heldItem: 'dirt',
    }))
    await Effect.runPromise(requestBlockPlacementCommand(harness.state, {
      requestId: 'place-creative-stone',
      positionKey: blockPositionKeyOf(creative),
      heldItem: 'stone',
      mode: 'creative',
    }))

    await harness.run()

    expect(await Effect.runPromise(drainBlockPlacementResults(harness.state))).toMatchObject([
      {
        requestId: 'place-missing-survival-item',
        success: false,
        consumed: false,
        outcome: { _tag: 'InventoryUnavailable' },
      },
      {
        requestId: 'place-creative-stone',
        success: true,
        consumed: false,
        outcome: { _tag: 'Placed' },
      },
    ])
    expect(await Effect.runPromise(harness.store.blockAt(unavailable))).toBeUndefined()
    expect(await Effect.runPromise(harness.store.blockAt(creative))).toBe(Option.getOrThrow(blockIdOf('stone')))
    expect(harness.commitCalls()).toBe(1)
    expect(harness.lastRequest()?.changes).toStrictEqual([])
    expect(harness.lastRequest()?.blockWrite?.edits).toHaveLength(1)
  })

  it('returns a correlated failure when the configured player-storage owner is unregistered', async () => {
    const harness = await Effect.runPromise(makeHarness({ omitPlayerStorageRegistration: true }))
    await Effect.runPromise(requestBlockPlacementCommand(harness.state, {
      requestId: 'place-unregistered-storage-owner',
      positionKey: blockPositionKeyOf(blockPosition(BlockAxis(7), BlockAxis(64), BlockAxis(3))),
      heldItem: 'stone',
    }))

    await harness.run()

    expect(await Effect.runPromise(drainBlockPlacementResults(harness.state))).toMatchObject([{
      requestId: 'place-unregistered-storage-owner',
      success: false,
      consumed: false,
      outcome: { _tag: 'CommitFailed', error: { _tag: 'ReplicatedOwnerUnknown' } },
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse',
      error: { _tag: 'ReplicatedOwnerUnknown' },
    }])
    expect(harness.commitCalls()).toBe(0)
  })

  it('rejects a placement when the player snapshot is unavailable before dispatch', async () => {
    const harness = await Effect.runPromise(makeHarness({ omitPlayerRegistration: true }))
    const target = blockPosition(BlockAxis(9), BlockAxis(64), BlockAxis(3))
    await Effect.runPromise(requestBlockPlacementCommand(harness.state, {
      requestId: 'place-without-player-snapshot',
      positionKey: blockPositionKeyOf(target),
      heldItem: 'stone',
    }))

    await harness.run()

    expect(await Effect.runPromise(drainBlockPlacementResults(harness.state))).toStrictEqual([{
      requestId: 'place-without-player-snapshot',
      success: false,
      consumed: false,
      replayed: false,
      outcome: { _tag: 'Unsupported', reason: 'OwnerRegistrationUnavailable' },
    }])
    expect(await Effect.runPromise(harness.store.blockAt(target))).toBeUndefined()
    expect(await Effect.runPromise(Ref.get(harness.state.pendingPlacements))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player',
      error: { _tag: 'ReplicatedOwnerUnknown' },
    }])
    expect(harness.commitCalls()).toBe(0)
  })

  it('reports a rejected placement commit without changing the block or inventory owner', async () => {
    const target = blockPosition(BlockAxis(8), BlockAxis(64), BlockAxis(3))
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('stone', 1),
    }))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(requestBlockPlacementCommand(harness.state, {
      requestId: 'place-rejected-commit',
      positionKey: blockPositionKeyOf(target),
      heldItem: 'stone',
    }))
    harness.rejectCommits(true)

    await harness.run()

    expect(await Effect.runPromise(drainBlockPlacementResults(harness.state))).toMatchObject([{
      requestId: 'place-rejected-commit',
      success: false,
      consumed: false,
      replayed: false,
      outcome: { _tag: 'CommitFailed', error: { _tag: 'WorldCommitEmptyRequest' } },
    }])
    expect(await Effect.runPromise(harness.store.blockAt(target))).toBeUndefined()
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(harness.commitCalls()).toBe(1)
    expect(harness.lastRequest()?.blockWrite?.edits).toMatchObject([{ position: target }])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed',
      operation: 'WorldCommit',
      subject: 'ItemUse',
      error: { _tag: 'WorldCommitEmptyRequest' },
    }])
  })

})

describe('registered combat and teleport requests in the interactions stage', () => {
  it('keeps legacy uncorrelated bow and melee requests pending without synthetic results', async () => {
    const harness = await Effect.runPromise(makeHarness())
    const bowRequest = {
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      dirX: 0,
      dirY: 1,
      dirZ: 0,
      chargeSecs: BOW_FULL_CHARGE_SECS,
      inventory: { mode: 'creative' as const, slotIndex: 0 },
    }
    const meleeRequest = {
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      direction: position(PositionAxis(0), PositionAxis(0), PositionAxis(1)),
      reach: AttackRangeDistance(3),
      damage: 4,
    }
    await Effect.runPromise(requestBowShot(harness.state, bowRequest))
    await Effect.runPromise(requestMeleeAttack(harness.state, meleeRequest))

    await Effect.runPromise(harness.interactionsWithoutCommit.run(DeltaTimeSecs(0)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toMatchObject([
      { _tag: 'Unsupported', action: 'BowShot', reason: 'WorldCommitCoordinatorUnavailable' },
      { _tag: 'Unsupported', action: 'MeleeAttack', reason: 'WorldCommitCoordinatorUnavailable' },
    ])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingBowShots))).toStrictEqual([bowRequest])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingMeleeAttacks))).toStrictEqual([meleeRequest])
    expect(await Effect.runPromise(drainBowShotResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(drainMeleeAttackResults(harness.state))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
  })

  it('commits server-computed melee damage once and requeues it after commit rejection', async () => {
    const target = combatTarget('coverage-melee-target')
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
      playerPose: meleePlayerPose,
    }))
    const targetBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))
    const request = {
      requestId: 'melee-damage-retry',
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      direction: position(PositionAxis(0), PositionAxis(0), PositionAxis(1)),
      reach: AttackRangeDistance(3),
      damage: 4,
    }
    await Effect.runPromise(requestMeleeAttack(harness.state, request))
    harness.rejectCommits(true)

    await harness.run()

    expect((await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))).state).toStrictEqual(targetBefore.state)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingMeleeAttacks))).toStrictEqual([request])
    expect(await Effect.runPromise(drainMeleeAttackResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])

    harness.rejectCommits(false)
    await harness.run()

    const targetAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))
    expect(targetAfter.state.entities[0]?.healthPoints).toBe(19)
    expect(await Effect.runPromise(drainMeleeAttackResults(harness.state))).toMatchObject([{
      requestId: 'melee-damage-retry',
      success: true,
      target: { id: target.id, distance: 1.7 },
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingMeleeAttacks))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(2)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toStrictEqual([
      GAMEPLAY_ENTITIES_OWNER_ID,
    ])
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toMatchObject([{
      _tag: 'EntityDamaged',
      entity: target.id,
      amount: 1,
      cause: 'mob',
    }])
  })

  it('queues one push for a melee hit with an enchanted sword', async () => {
    const target = combatTarget('coverage-melee-knockback-target')
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
      playerStorage: playerStorageWithKnockbackSword(),
      playerPose: meleePlayerPose,
    }))
    await Effect.runPromise(requestMeleeAttack(harness.state, {
      requestId: 'melee-knockback-outbox',
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      direction: position(PositionAxis(0), PositionAxis(0), PositionAxis(1)),
      reach: AttackRangeDistance(3),
      damage: 4,
      toolLocation: { _tag: 'Inventory', slotIndex: 0 },
    }))

    await harness.run()

    expect(await Effect.runPromise(drainMeleeAttackResults(harness.state))).toMatchObject([{
      requestId: 'melee-knockback-outbox',
      success: true,
      target: { id: target.id, distance: 1.7 },
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingMobKnockbacks))).toStrictEqual([{
      id: target.id,
      direction: { _tag: 'Away', x: 0, z: 1 },
      distance: 1.225,
    }])
    expect(harness.commitCalls()).toBe(1)
  })

  it.each([
    ['a standing hit', false, 0.35],
    ['a sprinting hit', true, 0.7875],
  ] as const)('shoves the target of %s with a bare hand', async (_name, sprinting, distance) => {
    const target = combatTarget('coverage-bare-hand-knockback-target')
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
      playerPose: meleePlayerPose,
    }))
    await Effect.runPromise(requestMeleeAttack(harness.state, {
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      direction: position(PositionAxis(0), PositionAxis(0), PositionAxis(1)),
      reach: AttackRangeDistance(3),
      damage: 1,
      motion: {
        onGround: true,
        fallDistance: Schema.decodeUnknownSync(MeleeFallDistanceSchema)(0),
        onClimbable: false,
        inWater: false,
        sprinting,
        passenger: false,
      },
    }))

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.pendingMobKnockbacks))).toStrictEqual([{
      id: target.id,
      direction: { _tag: 'Away', x: 0, z: 1 },
      distance: expect.closeTo(distance, 10),
    }])
  })

  it('keeps a lethal melee hit pending when its mob drop owner is not registered', async () => {
    const target = combatTarget('coverage-missing-drop-owner-target', 1)
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
      omitDroppedItemsOwnerId: true,
      playerPose: meleePlayerPose,
    }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 3))
    const request = {
      requestId: 'melee-missing-drop-owner',
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      direction: position(PositionAxis(0), PositionAxis(0), PositionAxis(1)),
      reach: AttackRangeDistance(3),
      damage: 4,
    }
    await Effect.runPromise(requestMeleeAttack(harness.state, request))

    await harness.run()

    const entities = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))
    expect(entities.state.entities).toStrictEqual([target])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingMeleeAttacks))).toStrictEqual([request])
    expect(await Effect.runPromise(drainMeleeAttackResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toMatchObject([{
      _tag: 'Unsupported',
      action: 'MobDrop',
      reason: 'OwnerRegistrationUnavailable',
    }])
    expect(harness.commitCalls()).toBe(0)
  })

  it('commits a lethal melee hit with its dropped item, experience, and damage event', async () => {
    const target = combatTarget('coverage-lethal-drop-target', 1)
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
      playerPose: meleePlayerPose,
    }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 3))
    await Effect.runPromise(requestMeleeAttack(harness.state, {
      requestId: 'melee-lethal-drop-commit',
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      direction: position(PositionAxis(0), PositionAxis(0), PositionAxis(1)),
      reach: AttackRangeDistance(3),
      damage: 4,
    }))

    await harness.run()

    const entities = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))
    const droppedItems = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))
    expect(entities.state.entities).toStrictEqual([])
    expect(droppedItems.state.items).toHaveLength(1)
    expect(droppedItems.state.items[0]?.behaviour).toMatchObject({ _tag: 'DroppedItem', item: 'gunpowder', count: 1 })
    expect(await Effect.runPromise(Ref.get(harness.state.mobDrops))).toHaveLength(1)
    expect(await Effect.runPromise(Ref.get(harness.state.mobExperience))).toMatchObject([{ amount: 5 }])
    expect(await Effect.runPromise(drainMeleeAttackResults(harness.state))).toMatchObject([{ success: true }])
    expect(harness.commitCalls()).toBe(1)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toStrictEqual([
      GAMEPLAY_ENTITIES_OWNER_ID,
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
    ])
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toMatchObject([{ _tag: 'EntityDamaged' }])
  })

  it('reports unknown mob loot and XP rules after a lethal bow commit', async () => {
    const target = {
      ...combatTarget('coverage-unknown-mob-target', 1),
      kind: EntityKind('unregistered'),
    }
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
      playerStorage: playerStorageWithItems([['bow', 1], ['arrow', 1]]),
    }))
    await Effect.runPromise(requestBowShot(harness.state, 'bow-unknown-mob', {
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      dirX: 0,
      dirY: 0,
      dirZ: 1,
      chargeSecs: BOW_FULL_CHARGE_SECS,
      inventory: { mode: 'survival', slotIndex: 0 },
    }))

    await harness.run()

    const entities = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))
    expect(entities.state.entities).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toEqual(expect.arrayContaining([
      {
        _tag: 'Unsupported',
        action: 'MobDrop',
        reason: 'UnknownMobKind',
        mobKind: 'unregistered',
      },
      {
        _tag: 'Unsupported',
        action: 'MobExperience',
        reason: 'UnknownMobKind',
        mobKind: 'unregistered',
      },
    ]))
    expect(await Effect.runPromise(Ref.get(harness.state.mobDrops))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.mobExperience))).toStrictEqual([])
    expect(await Effect.runPromise(drainBowShotResults(harness.state))).toStrictEqual([{
      requestId: 'bow-unknown-mob',
      success: true,
      outcome: 'Fired',
    }])
    expect(harness.commitCalls()).toBe(1)
  })

  it('requeues a lethal hit when the registered dropped-item owner cannot be snapshotted', async () => {
    const target = combatTarget('coverage-drop-snapshot-target', 1)
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
      omitDroppedItemsRegistration: true,
      playerPose: meleePlayerPose,
    }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 3))
    const request = {
      requestId: 'melee-drop-snapshot-failure',
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      direction: position(PositionAxis(0), PositionAxis(0), PositionAxis(1)),
      reach: AttackRangeDistance(3),
      damage: 4,
    }
    await Effect.runPromise(requestMeleeAttack(harness.state, request))

    await harness.run()

    const entities = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))
    expect(entities.state.entities).toStrictEqual([target])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingMeleeAttacks))).toStrictEqual([request])
    expect(await Effect.runPromise(drainMeleeAttackResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse',
      error: { _tag: 'ReplicatedOwnerUnknown' },
    }])
    expect(harness.commitCalls()).toBe(0)
  })

  it('requeues a lethal hit when the dropped-item snapshot races another owner revision', async () => {
    const target = combatTarget('coverage-drop-revision-target', 1)
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
      playerPose: meleePlayerPose,
    }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 3))
    let injected = false
    const coordinator: WorldCommitCoordinatorApi = {
      ...harness.coordinator,
      snapshot: <Codec extends Schema.Codec<any, any>>(
        ownerId: ReplicatedOwnerId,
        schema: Codec,
      ): Effect.Effect<
        ReplicatedSnapshot<Codec>,
        Schema.SchemaError | ReplicatedOwnerUnknown,
        Schema.Codec.DecodingServices<Codec>
      > => Effect.gen(function* () {
        if (ownerId === GAMEPLAY_DROPPED_ITEMS_OWNER_ID && !injected) {
          injected = true
          const trades = yield* harness.baseCoordinator.snapshot(
            GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
            GameplayVillagerTradeSnapshotSchema,
          )
          yield* harness.baseCoordinator.commit({
            expectedRevision: trades.revision,
            expectedDimensions: [],
            changes: [{ ownerId: GAMEPLAY_VILLAGER_TRADES_OWNER_ID, state: trades.state }],
          }).pipe(Effect.orDie)
        }
        return yield* harness.coordinator.snapshot(ownerId, schema)
      }),
    }
    const interactions = harness.interactionsWithCoordinator(coordinator)
    const request = {
      requestId: 'melee-drop-revision-conflict',
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      direction: position(PositionAxis(0), PositionAxis(0), PositionAxis(1)),
      reach: AttackRangeDistance(3),
      damage: 4,
    }
    await Effect.runPromise(requestMeleeAttack(harness.state, request))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    const entities = await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))
    expect(entities.state.entities).toStrictEqual([target])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingMeleeAttacks))).toStrictEqual([request])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse',
      error: { _tag: 'WorldRevisionConflict' },
    }])
    expect(harness.commitCalls()).toBe(0)
  })

  it('records an event-bus failure after committing melee damage to the entity owner', async () => {
    const target = combatTarget('coverage-event-publish-target')
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
      playerPose: meleePlayerPose,
    }))
    harness.rejectEventPublishes(true)
    await Effect.runPromise(requestMeleeAttack(harness.state, {
      requestId: 'melee-event-publish-failed',
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      direction: position(PositionAxis(0), PositionAxis(0), PositionAxis(1)),
      reach: AttackRangeDistance(3),
      damage: 4,
    }))

    await harness.run()

    const entities = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))
    expect(entities.state.entities[0]?.healthPoints).toBe(19)
    expect(await Effect.runPromise(drainMeleeAttackResults(harness.state))).toMatchObject([{
      requestId: 'melee-event-publish-failed',
      success: true,
    }])
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'EventPublish', subject: 'Player',
    }])
    expect(harness.commitCalls()).toBe(1)
  })

  it('commits melee damage without an optional event-bus registration', async () => {
    const target = combatTarget('coverage-no-event-bus-target')
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
      omitInteractionEventBus: true,
      playerPose: meleePlayerPose,
    }))
    await Effect.runPromise(requestMeleeAttack(harness.state, {
      requestId: 'melee-no-event-bus',
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      direction: position(PositionAxis(0), PositionAxis(0), PositionAxis(1)),
      reach: AttackRangeDistance(3),
      damage: 4,
    }))

    await harness.run()

    const entities = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))
    expect(entities.state.entities[0]?.healthPoints).toBe(19)
    expect(harness.commitCalls()).toBe(1)
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toStrictEqual([])
  })

  it('commits a charged survival bow hit with its storage changes and owner damage in one request', async () => {
    const target = combatTarget('coverage-bow-target')
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
      playerStorage: playerStorageWithItems([['bow', 1], ['arrow', 1]]),
    }))
    await Effect.runPromise(requestBowShot(harness.state, 'bow-owner-damage', {
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      dirX: 0,
      dirY: 0,
      dirZ: 1,
      chargeSecs: BOW_FULL_CHARGE_SECS,
      inventory: { mode: 'survival', slotIndex: 0 },
    }))

    await harness.run()

    const entities = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))
    const storage = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    expect(await Effect.runPromise(drainBowShotResults(harness.state))).toStrictEqual([{
      requestId: 'bow-owner-damage',
      success: true,
      outcome: 'Fired',
    }])
    expect(entities.state.entities[0]?.healthPoints).toBe(11)
    expect(storage.state.inventory.slots[0]?.item).toBe('bow')
    expect(storage.state.inventory.slots.some((slot) => slot?.item === 'arrow')).toBe(false)
    expect(harness.commitCalls()).toBe(1)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toStrictEqual([
      GAMEPLAY_ENTITIES_OWNER_ID,
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    ])
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toMatchObject([{
      _tag: 'EntityDamaged',
      entity: target.id,
      amount: 9,
      cause: 'projectile',
    }])
  })

  it('requeues a bow shot when player and entity snapshots span different revisions', async () => {
    const target = combatTarget('coverage-bow-player-revision-target')
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
      playerStorage: playerStorageWithItems([['bow', 1], ['arrow', 1]]),
    }))
    const coordinator = coordinatorWithRevisionBump(
      harness.baseCoordinator,
      GAMEPLAY_ENTITIES_OWNER_ID,
    )
    const interactions = harness.interactionsWithCoordinator(coordinator)
    const revisionBefore = await Effect.runPromise(harness.baseCoordinator.revision)
    const shot = {
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      dirX: 0,
      dirY: 0,
      dirZ: 1,
      chargeSecs: BOW_FULL_CHARGE_SECS,
      inventory: { mode: 'survival' as const, slotIndex: 0 },
    }
    await Effect.runPromise(requestBowShot(harness.state, 'bow-player-revision-conflict', shot))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(drainBowShotResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingBowShots))).toHaveLength(1)
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player',
      error: { _tag: 'WorldRevisionConflict', expected: revisionBefore, actual: revisionBefore + 1 },
    }])
    expect(await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))).toMatchObject({ state: { entities: [target] } })
    expect(harness.commitCalls()).toBe(0)
    expect(await Effect.runPromise(harness.baseCoordinator.revision)).toBe(revisionBefore + 1)
  })

  it('requeues a bow shot when its storage snapshot observes a newer revision', async () => {
    const target = combatTarget('coverage-bow-storage-revision-target')
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
      playerStorage: playerStorageWithItems([['bow', 1], ['arrow', 1]]),
    }))
    const coordinator = coordinatorWithRevisionBump(
      harness.baseCoordinator,
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    )
    const interactions = harness.interactionsWithCoordinator(coordinator)
    const revisionBefore = await Effect.runPromise(harness.baseCoordinator.revision)
    await Effect.runPromise(requestBowShot(harness.state, 'bow-storage-revision-conflict', {
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      dirX: 0,
      dirY: 0,
      dirZ: 1,
      chargeSecs: BOW_FULL_CHARGE_SECS,
      inventory: { mode: 'survival', slotIndex: 0 },
    }))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(drainBowShotResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingBowShots))).toHaveLength(1)
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player',
      error: { _tag: 'WorldRevisionConflict', expected: revisionBefore, actual: revisionBefore + 1 },
    }])
    expect(await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))).toMatchObject({ state: { entities: [target] } })
    expect(harness.commitCalls()).toBe(0)
    expect(await Effect.runPromise(harness.baseCoordinator.revision)).toBe(revisionBefore + 1)
  })

  it('commits a lethal survival bow hit with storage, drop, and experience owners together', async () => {
    const target = combatTarget('coverage-lethal-bow-target', 1)
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
      playerStorage: playerStorageWithItems([['bow', 1], ['arrow', 1]]),
    }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 3))
    await Effect.runPromise(requestBowShot(harness.state, 'bow-lethal-owner-damage', {
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      dirX: 0,
      dirY: 0,
      dirZ: 1,
      chargeSecs: BOW_FULL_CHARGE_SECS,
      inventory: { mode: 'survival', slotIndex: 0 },
    }))

    await harness.run()

    const entities = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))
    const storage = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const drops = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))
    expect(await Effect.runPromise(drainBowShotResults(harness.state))).toStrictEqual([{
      requestId: 'bow-lethal-owner-damage', success: true, outcome: 'Fired',
    }])
    expect(entities.state.entities).toStrictEqual([])
    expect(storage.state.inventory.slots.some((slot) => slot?.item === 'arrow')).toBe(false)
    expect(drops.state.items).toHaveLength(1)
    expect(await Effect.runPromise(Ref.get(harness.state.mobDrops))).toHaveLength(1)
    expect(await Effect.runPromise(Ref.get(harness.state.mobExperience))).toMatchObject([{ amount: 5 }])
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toEqual(expect.arrayContaining([
      GAMEPLAY_ENTITIES_OWNER_ID,
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
    ]))
    expect(harness.commitCalls()).toBe(1)
  })

  it('requeues a charged bow shot after a rejected owner commit and then retries it', async () => {
    const target = combatTarget('coverage-bow-commit-retry-target')
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
      playerStorage: playerStorageWithItems([['bow', 1], ['arrow', 1]]),
    }))
    const entitiesBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const request = {
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      dirX: 0,
      dirY: 0,
      dirZ: 1,
      chargeSecs: BOW_FULL_CHARGE_SECS,
      inventory: { mode: 'survival' as const, slotIndex: 0 },
    }
    await Effect.runPromise(requestBowShot(harness.state, 'bow-owner-commit-retry', request))
    harness.rejectCommits(true)

    await harness.run()

    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))).toStrictEqual(entitiesBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(drainBowShotResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingBowShots))).toHaveLength(1)
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'WorldCommit', subject: 'Player',
      error: { _tag: 'WorldCommitEmptyRequest' },
    }])
    expect(harness.commitCalls()).toBe(1)

    harness.rejectCommits(false)
    await harness.run()

    expect(await Effect.runPromise(drainBowShotResults(harness.state))).toStrictEqual([{
      requestId: 'bow-owner-commit-retry', success: true, outcome: 'Fired',
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingBowShots))).toStrictEqual([])
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 1)
    expect(harness.commitCalls()).toBe(2)
  })

  it('consumes a charged survival bow shot blocked by terrain without damaging the target', async () => {
    const target = combatTarget('coverage-blocked-bow-target')
    const obstacle = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(1))
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
      playerStorage: playerStorageWithItems([['bow', 1], ['arrow', 1]]),
      blocks: [[obstacle, Option.getOrThrow(blockIdOf('stone'))]],
    }))
    await Effect.runPromise(requestBowShot(harness.state, 'bow-blocked-by-terrain', {
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      dirX: 0,
      dirY: 0,
      dirZ: 1,
      chargeSecs: BOW_FULL_CHARGE_SECS,
      inventory: { mode: 'survival', slotIndex: 0 },
    }))

    await harness.run()

    const entities = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))
    const storage = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    expect(await Effect.runPromise(drainBowShotResults(harness.state))).toStrictEqual([{
      requestId: 'bow-blocked-by-terrain',
      success: true,
      outcome: 'Fired',
    }])
    expect(entities.state.entities[0]?.healthPoints).toBe(20)
    expect(storage.state.inventory.slots[0]?.item).toBe('bow')
    expect(storage.state.inventory.slots.some((slot) => slot?.item === 'arrow')).toBe(false)
    expect(harness.commitCalls()).toBe(1)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toStrictEqual([
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    ])
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
  })

  it('completes a charged creative bow miss without committing owners', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItems([['bow', 1]]),
    }))
    await Effect.runPromise(requestBowShot(harness.state, 'creative-bow-miss', {
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      dirX: 0,
      dirY: 1,
      dirZ: 0,
      chargeSecs: BOW_FULL_CHARGE_SECS,
      inventory: { mode: 'creative', slotIndex: 0 },
    }))

    await harness.run()

    expect(await Effect.runPromise(drainBowShotResults(harness.state))).toStrictEqual([{
      requestId: 'creative-bow-miss',
      success: true,
      outcome: 'Fired',
    }])
    expect(harness.commitCalls()).toBe(0)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingMobKnockbacks))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
  })

  it('reports undercharge and duplicate bow request IDs without committing owners twice', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItems([['bow', 1]]),
    }))
    const shot = {
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      dirX: 0,
      dirY: 1,
      dirZ: 0,
      inventory: { mode: 'creative' as const, slotIndex: 0 },
    }
    await Effect.runPromise(requestBowShot(harness.state, 'undercharged-bow', {
      ...shot,
      chargeSecs: 0,
    }))
    await Effect.runPromise(requestBowShot(harness.state, 'duplicate-bow-shot', {
      ...shot,
      chargeSecs: BOW_FULL_CHARGE_SECS,
    }))
    await Effect.runPromise(requestBowShot(harness.state, 'duplicate-bow-shot', {
      ...shot,
      chargeSecs: BOW_FULL_CHARGE_SECS,
    }))

    await harness.run()

    expect(await Effect.runPromise(drainBowShotResults(harness.state))).toStrictEqual([
      { requestId: 'undercharged-bow', success: false, outcome: 'Undercharged' },
      { requestId: 'duplicate-bow-shot', success: true, outcome: 'Fired' },
      { requestId: 'duplicate-bow-shot', success: false, outcome: 'DuplicateRequest' },
    ])
    expect(harness.commitCalls()).toBe(0)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingBowShots))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingMobKnockbacks))).toStrictEqual([])
  })

  it('returns InventoryUnavailable when a charged survival bow has no registered arrow', async () => {
    const target = combatTarget('coverage-bow-without-arrow')
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
      playerStorage: playerStorageWithItems([['bow', 1]]),
    }))
    const entitiesBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(requestBowShot(harness.state, 'bow-without-arrow', {
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      dirX: 0,
      dirY: 0,
      dirZ: 1,
      chargeSecs: BOW_FULL_CHARGE_SECS,
      inventory: { mode: 'survival', slotIndex: 0 },
    }))

    await harness.run()

    expect(await Effect.runPromise(drainBowShotResults(harness.state))).toStrictEqual([{
      requestId: 'bow-without-arrow',
      success: false,
      outcome: 'InventoryUnavailable',
    }])
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))).toStrictEqual(entitiesBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(harness.commitCalls()).toBe(0)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingBowShots))).toStrictEqual([])
  })

  it('returns an unsuccessful melee result when no target is in reach', async () => {
    const target = combatTarget('coverage-melee-missed-target')
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
    }))
    const entitiesBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(requestMeleeAttack(harness.state, {
      requestId: 'melee-miss',
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      direction: position(PositionAxis(1), PositionAxis(0), PositionAxis(0)),
      reach: AttackRangeDistance(3),
      damage: 4,
    }))

    await harness.run()

    expect(await Effect.runPromise(drainMeleeAttackResults(harness.state))).toStrictEqual([{
      requestId: 'melee-miss',
      success: false,
    }])
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))).toStrictEqual(entitiesBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingMeleeAttacks))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
  })

  it('consumes an uncorrelated melee miss without creating a host result', async () => {
    const target = combatTarget('coverage-legacy-melee-miss-target')
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
    }))
    const entitiesBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))
    await Effect.runPromise(requestMeleeAttack(harness.state, {
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      direction: position(PositionAxis(1), PositionAxis(0), PositionAxis(0)),
      reach: AttackRangeDistance(3),
      damage: 4,
    }))

    await harness.run()

    expect(await Effect.runPromise(drainMeleeAttackResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingMeleeAttacks))).toStrictEqual([])
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))).toStrictEqual(entitiesBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
  })

  it('requeues a melee attack when the player snapshot observes a newer owner revision', async () => {
    const target = combatTarget('coverage-melee-player-revision-target')
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [target], nextSerial: EntitySerial(1) },
    }))
    const coordinator = coordinatorWithRevisionBump(
      harness.baseCoordinator,
      GAMEPLAY_ENTITIES_OWNER_ID,
      'after',
    )
    const interactions = harness.interactionsWithCoordinator(coordinator)
    const revisionBefore = await Effect.runPromise(harness.baseCoordinator.revision)
    const request = {
      requestId: 'melee-player-revision-conflict',
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      direction: position(PositionAxis(0), PositionAxis(0), PositionAxis(1)),
      reach: AttackRangeDistance(3),
      damage: 4,
    }
    await Effect.runPromise(requestMeleeAttack(harness.state, request))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(drainMeleeAttackResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingMeleeAttacks))).toStrictEqual([request])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player',
      error: { _tag: 'WorldRevisionConflict', expected: revisionBefore, actual: revisionBefore + 1 },
    }])
    expect(await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))).toMatchObject({ state: { entities: [target] } })
    expect(harness.commitCalls()).toBe(0)
    expect(await Effect.runPromise(harness.baseCoordinator.revision)).toBe(revisionBefore + 1)
  })

  it('commits a survival ender-pearl movement, consumption, and vitals update once', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('ender_pearl', 1),
    }))
    await Effect.runPromise(requestEnderPearlThrow(harness.state, {
      requestId: 'pearl-owner-move',
      dirX: 1,
      dirY: 0,
      dirZ: 0,
      hitDistance: 2,
      inventory: { mode: 'survival', slotIndex: 0 },
    }))

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.enderPearlOutcomes))).toHaveLength(1)
    expect(harness.commitCalls()).toBe(1)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toEqual(expect.arrayContaining([
      GAMEPLAY_PLAYER_OWNER_ID,
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      GAMEPLAY_VITALS_OWNER_ID,
    ]))
    expect(await Effect.runPromise(Ref.get(harness.state.pendingPearlThrows))).toStrictEqual([])
  })

  it('commits an endermite spawn with the pearl movement, consumption, and vitals update', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('ender_pearl', 1),
    }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 1))
    await Effect.runPromise(requestEnderPearlThrow(harness.state, {
      requestId: 'pearl-endermite-spawn',
      dirX: 1,
      dirY: 0,
      dirZ: 0,
      hitDistance: 2,
      inventory: { mode: 'survival', slotIndex: 0 },
    }))

    await harness.run()

    const entities = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_ENTITIES_OWNER_ID,
      GameplayEntityRosterSchema,
    ))
    expect(entities.state.entities).toHaveLength(1)
    const spawnedEndermite = entities.state.entities[0]
    expect(spawnedEndermite?.kind).toBe(ENDERMITE_KIND)
    expect(spawnedEndermite?.behaviour).toMatchObject({
      _tag: 'HostileMob',
      behaviour: { _tag: 'EcosystemMob' },
    })
    expect(MOB_MOVEMENT_POLICIES.has(ENDERMITE_KIND)).toBe(true)
    expect(harness.commitCalls()).toBe(1)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toEqual(expect.arrayContaining([
      GAMEPLAY_ENTITIES_OWNER_ID,
      GAMEPLAY_PLAYER_OWNER_ID,
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      GAMEPLAY_VITALS_OWNER_ID,
    ]))
  })

  it('keeps creative pearl movement free of storage consumption and vital damage', async () => {
    const harness = await Effect.runPromise(makeHarness())
    const vitalsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    await Effect.runPromise(requestEnderPearlThrow(harness.state, {
      requestId: 'creative-pearl-no-damage',
      dirX: 1,
      dirY: 0,
      dirZ: 0,
      hitDistance: 2,
      inventory: { mode: 'creative', slotIndex: 0 },
    }))

    await harness.run()

    const vitalsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    expect(await Effect.runPromise(Ref.get(harness.state.enderPearlOutcomes))).toMatchObject([{ damage: undefined }])
    expect(vitalsAfter.state).toStrictEqual(vitalsBefore.state)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toContain(GAMEPLAY_VITALS_OWNER_ID)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).not.toContain(GAMEPLAY_PLAYER_STORAGE_OWNER_ID)
    expect(harness.commitCalls()).toBe(1)
  })

  it('reports an unsupported pearl throw when its endermite owner ID is unavailable', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('ender_pearl', 1),
      omitEntitiesOwnerId: true,
    }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 1))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const seedBefore = await Effect.runPromise(Ref.get(harness.state.rollSeed))
    await Effect.runPromise(requestEnderPearlThrow(harness.state, {
      requestId: 'pearl-without-endermite-owner-id',
      dirX: 1,
      dirY: 0,
      dirZ: 0,
      hitDistance: 2,
      inventory: { mode: 'survival', slotIndex: 0 },
    }))

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toMatchObject([{
      _tag: 'Unsupported', action: 'EnderPearl', reason: 'OwnerRegistrationUnavailable',
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.enderPearlOutcomes))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingPearlThrows))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).toBe(seedBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(harness.commitCalls()).toBe(0)
  })

  it('records a typed owner snapshot failure when the endermite entity owner is unregistered', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('ender_pearl', 1),
      omitEntitiesRegistration: true,
    }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 1))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const seedBefore = await Effect.runPromise(Ref.get(harness.state.rollSeed))
    await Effect.runPromise(requestEnderPearlThrow(harness.state, {
      requestId: 'pearl-unregistered-endermite-owner',
      dirX: 1,
      dirY: 0,
      dirZ: 0,
      hitDistance: 2,
      inventory: { mode: 'survival', slotIndex: 0 },
    }))

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player',
      error: { _tag: 'ReplicatedOwnerUnknown' },
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.enderPearlOutcomes))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingPearlThrows))).toStrictEqual([])
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).toBe(seedBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(harness.commitCalls()).toBe(0)
  })

  it('rejects an endermite pearl plan when the entity snapshot races a newer owner revision', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('ender_pearl', 1),
    }))
    const coordinator = coordinatorWithRevisionBump(
      harness.baseCoordinator,
      GAMEPLAY_ENTITIES_OWNER_ID,
    )
    const interactions = harness.interactionsWithCoordinator(coordinator)
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 1))
    const storageBefore = await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.baseCoordinator.revision)
    const seedBefore = await Effect.runPromise(Ref.get(harness.state.rollSeed))
    await Effect.runPromise(requestEnderPearlThrow(harness.state, {
      requestId: 'pearl-entity-revision-conflict',
      dirX: 1,
      dirY: 0,
      dirZ: 0,
      hitDistance: 2,
      inventory: { mode: 'survival', slotIndex: 0 },
    }))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player',
      error: { _tag: 'WorldRevisionConflict', expected: revisionBefore, actual: revisionBefore + 1 },
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.enderPearlOutcomes))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingPearlThrows))).toStrictEqual([])
    expect(await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toMatchObject({ state: storageBefore.state })
    expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).toBe(seedBefore)
    expect(await Effect.runPromise(harness.baseCoordinator.revision)).toBe(revisionBefore + 1)
    expect(harness.commitCalls()).toBe(0)
  })

  it('keeps a rejected pearl throw unchanged and retries its queued owner commit', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('ender_pearl', 1),
    }))
    const playerBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_OWNER_ID,
      PlayerServiceSnapshotSchema,
    ))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const vitalsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const seedBefore = await Effect.runPromise(Ref.get(harness.state.rollSeed))
    const request = {
      requestId: 'pearl-rejected-then-retried',
      dirX: 1,
      dirY: 0,
      dirZ: 0,
      hitDistance: 2,
      inventory: { mode: 'survival' as const, slotIndex: 0 },
    }
    await Effect.runPromise(requestEnderPearlThrow(harness.state, request))
    harness.rejectCommits(true)

    await harness.run()

    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_OWNER_ID,
      PlayerServiceSnapshotSchema,
    ))).toStrictEqual(playerBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))).toStrictEqual(vitalsBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).toBe(seedBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.enderPearlOutcomes))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingPearlThrows))).toStrictEqual([request])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'WorldCommit', subject: 'Player',
      error: { _tag: 'WorldCommitEmptyRequest' },
    }])
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(1)

    harness.rejectCommits(false)
    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.pendingPearlThrows))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.enderPearlOutcomes))).toHaveLength(1)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 1)
    expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).not.toBe(seedBefore)
    expect(harness.commitCalls()).toBe(2)
  })

  it('rejects a pearl throw when its storage snapshot races a newer owner revision', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('ender_pearl', 1),
    }))
    const coordinator = coordinatorWithRevisionBump(harness.baseCoordinator, GAMEPLAY_PLAYER_STORAGE_OWNER_ID)
    const interactions = harness.interactionsWithCoordinator(coordinator)
    const revisionBefore = await Effect.runPromise(harness.baseCoordinator.revision)
    const storageBefore = await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    await Effect.runPromise(requestEnderPearlThrow(harness.state, {
      requestId: 'pearl-storage-revision-conflict',
      dirX: 1,
      dirY: 0,
      dirZ: 0,
      hitDistance: 2,
      inventory: { mode: 'survival', slotIndex: 0 },
    }))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toMatchObject({ state: storageBefore.state })
    expect(await Effect.runPromise(Ref.get(harness.state.enderPearlOutcomes))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingPearlThrows))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player',
      error: { _tag: 'WorldRevisionConflict', expected: revisionBefore, actual: revisionBefore + 1 },
    }])
    expect(harness.commitCalls()).toBe(0)
    expect(await Effect.runPromise(harness.baseCoordinator.revision)).toBe(revisionBefore + 1)
  })
})

describe('schema-valid interaction edge paths', () => {
  it('keeps an uncorrelated charged bow request pending when the entity owner ID is unavailable', async () => {
    const harness = await Effect.runPromise(makeHarness({ omitEntitiesOwnerId: true }))
    const request = {
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      dirX: 0,
      dirY: 1,
      dirZ: 0,
      chargeSecs: BOW_FULL_CHARGE_SECS,
      inventory: { mode: 'creative' as const, slotIndex: 0 },
    }
    await Effect.runPromise(requestBowShot(harness.state, request))

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toMatchObject([{
      _tag: 'Unsupported', action: 'BowShot', reason: 'OwnerRegistrationUnavailable',
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingBowShots))).toStrictEqual([request])
    expect(await Effect.runPromise(drainBowShotResults(harness.state))).toStrictEqual([])
  })

  it('reports brewing as unsupported when the host omits its service', async () => {
    const harness = await Effect.runPromise(makeHarness({ omitBrewingService: true }))
    await Effect.runPromise(insertBrewingFuel(harness.state, 'missing-brewing-service'))

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toMatchObject([{
      _tag: 'Unsupported', action: 'Brewing', requestId: 'missing-brewing-service',
      reason: 'OwnerRegistrationUnavailable',
    }])
    expect(harness.commitCalls()).toBe(0)
  })

  it('records typed brewing service failures for plans that reject valid operations', async () => {
    const failure = Schema.decodeUnknownSync(BrewingServiceErrorSchema)({
      _tag: 'BrewingValidationFailure', path: 'plan', reason: 'deterministic service rejection',
    })
    const scenarios: ReadonlyArray<{
      readonly requestId: string
      readonly options: Readonly<{
        readonly playerStorage?: PlayerStorage
        readonly brewing?: Schema.Schema.Type<typeof BrewingServiceStateSchema>
      }>
      readonly override: (service: BrewingServiceApi) => BrewingServiceApi
      readonly enqueue: (state: GameplayFrameState, requestId: string) => Effect.Effect<void, Schema.SchemaError>
    }> = [
      {
        requestId: 'reject-set-fuel',
        options: { playerStorage: playerStorageWithItem('blaze_powder', 1) },
        override: (service) => ({ ...service, planSetFuel: () => Effect.fail(failure) }),
        enqueue: (state, requestId) => insertBrewingFuel(state, requestId),
      },
      {
        requestId: 'reject-add-fuel',
        options: { playerStorage: playerStorageWithItem('blaze_powder', 1) },
        override: (service) => ({ ...service, planAddFuel: () => Effect.fail(failure) }),
        enqueue: (state, requestId) => insertBrewingFuel(state, requestId),
      },
      {
        requestId: 'reject-set-bottle',
        options: { playerStorage: playerStorageWithItem('water_bottle', 1) },
        override: (service) => ({ ...service, planSetBottle: () => Effect.fail(failure) }),
        enqueue: (state, requestId) => insertBrewingBottle(state, requestId, 0, 'water_bottle'),
      },
      {
        requestId: 'reject-set-ingredient',
        options: { playerStorage: playerStorageWithItem('nether_wart', 1) },
        override: (service) => ({ ...service, planSetIngredient: () => Effect.fail(failure) }),
        enqueue: (state, requestId) => insertBrewingIngredient(state, requestId, 'nether_wart'),
      },
      {
        requestId: 'reject-collect-bottle',
        options: { brewing: brewingStateWithBottle() },
        override: (service) => ({ ...service, planSetBottle: () => Effect.fail(failure) }),
        enqueue: (state, requestId) => requestCollectBrewingBottle(state, {
          requestId,
          actor: FISHER,
          tick: Schema.decodeUnknownSync(SimulationTickSchema)(1),
          address: { dimension: DIMENSION, position: blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1)) },
          bottleIndex: 0,
        }),
      },
    ]

    await Promise.all(scenarios.map(async (scenario) => {
      const harness = await Effect.runPromise(makeHarness({
        ...scenario.options,
        brewingServiceOverride: scenario.override,
      }))
      await Effect.runPromise(scenario.enqueue(harness.state, scenario.requestId))

      await harness.run()

      expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
        _tag: 'Failed', operation: 'PlanBuild', subject: 'Brewing', error: failure,
      }])
      expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
      expect(harness.commitCalls()).toBe(0)
    }))
  })

  it('records a non-drink service failure separately from typed potion refusals', async () => {
    const failure = Schema.decodeUnknownSync(BrewingServiceErrorSchema)({
      _tag: 'BrewingValidationFailure', path: 'drink', reason: 'deterministic service rejection',
    })
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('potion_of_poison', 1),
      brewingServiceOverride: (service) => ({
        ...service,
        planDrinkPotion: () => Effect.fail(failure),
      }),
    }))
    await Effect.runPromise(useBrewingPotion(harness.state, {
      requestId: 'unexpected-potion-plan-failure',
      actor: FISHER,
      tick: Schema.decodeUnknownSync(SimulationTickSchema)(1),
      slotIndex: 0,
    }))

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'PlanBuild', subject: 'Brewing', error: failure,
    }])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
  })

  it('retries a brewing insertion when the two owner snapshots observe different revisions', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('blaze_powder', 1),
    }))
    const coordinator = coordinatorWithObserveRevisionBump(
      harness.baseCoordinator,
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    )
    const interactions = harness.interactionsWithCoordinator(coordinator)
    await Effect.runPromise(insertBrewingFuel(harness.state, 'brewing-revision-conflict'))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Brewing',
      error: { _tag: 'WorldRevisionConflict' },
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toMatchObject([{
      requestId: 'brewing-revision-conflict', action: 'InsertBrewingFuel',
    }])
    expect(harness.commitCalls()).toBe(0)
  })


  it('requeues a brewing insertion after a rejected commit and succeeds on the next frame', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('blaze_powder', 1),
    }))
    const brewingBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_BREWING_OWNER_ID,
      BrewingServiceStateSchema,
    ))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(insertBrewingFuel(harness.state, 'brewing-commit-retry'))
    harness.rejectCommits(true)

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'WorldCommit', subject: 'Brewing',
      error: { _tag: 'WorldCommitEmptyRequest' },
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toMatchObject([{
      action: 'InsertBrewingFuel', requestId: 'brewing-commit-retry',
    }])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_BREWING_OWNER_ID,
      BrewingServiceStateSchema,
    ))).toStrictEqual(brewingBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(harness.commitCalls()).toBe(1)

    harness.rejectCommits(false)
    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([{
      action: 'InsertBrewingFuel',
      requestId: 'brewing-commit-retry',
      success: true,
      outcome: undefined,
    }])
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_BREWING_OWNER_ID,
      BrewingServiceStateSchema,
    ))).state.fuelCharges).toBeGreaterThan(0)
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).state.inventory.slots.some((slot) => slot?.item === 'blaze_powder')).toBe(false)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 1)
    expect(harness.commitCalls()).toBe(2)
  })

  it('rejects a fuel increment that exceeds the valid item stack limit', async () => {
    const maxFuel = Result.getOrThrow(makeItemStack('blaze_powder', StackCount(64)))
    const harness = await Effect.runPromise(makeHarness({
      brewing: Schema.decodeUnknownSync(BrewingServiceStateSchema)({
        bottles: [undefined, undefined, undefined],
        ingredient: undefined,
        fuel: maxFuel,
        fuelCharges: 0,
        brewProgressSecs: 0,
      }),
      playerStorage: playerStorageWithItem('blaze_powder', 1),
    }))
    await Effect.runPromise(insertBrewingFuel(harness.state, 'fuel-stack-at-limit'))

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'CandidateBuild', subject: 'Brewing',
    }])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
  })

  it('keeps legacy placement uncorrelated when storage observation fails', async () => {
    const harness = await Effect.runPromise(makeHarness({ omitPlayerStorageRegistration: true }))
    await Effect.runPromise(requestBlockPlacement(harness.state, {
      positionKey: blockPositionKeyOf(blockPosition(BlockAxis(6), BlockAxis(64), BlockAxis(7))),
      heldItem: 'stone',
    }))

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse',
      error: { _tag: 'ReplicatedOwnerUnknown' },
    }])
    expect(await Effect.runPromise(drainBlockPlacementResults(harness.state))).toStrictEqual([])
  })

  it('records player and vitals owner snapshot failures for valid pearl throws', async () => {
    const scenarios = [
      { options: { omitPlayerRegistration: true }, subject: 'Player' },
      { options: { omitVitalsRegistration: true }, subject: 'Vitals' },
    ] as const

    await Promise.all(scenarios.map(async (scenario, index) => {
      const harness = await Effect.runPromise(makeHarness({
        playerStorage: playerStorageWithItem('ender_pearl', 1),
        ...scenario.options,
      }))
      await Effect.runPromise(requestEnderPearlThrow(harness.state, {
        requestId: `pearl-owner-snapshot-failure-${index}`,
        dirX: 1,
        dirY: 0,
        dirZ: 0,
        hitDistance: 2,
        inventory: { mode: 'survival', slotIndex: 0 },
      }))

      await harness.run()

      expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: scenario.subject,
        error: { _tag: 'ReplicatedOwnerUnknown' },
      }])
      expect(await Effect.runPromise(Ref.get(harness.state.enderPearlOutcomes))).toStrictEqual([])
      expect(harness.commitCalls()).toBe(0)
    }))
  })

  it('records a valid roster serial exhaustion when an endermite would spawn', async () => {
    const harness = await Effect.runPromise(makeHarness({
      entities: { entities: [], nextSerial: EntitySerial(Number.MAX_SAFE_INTEGER) },
    }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 1))
    await Effect.runPromise(requestEnderPearlThrow(harness.state, {
      requestId: 'pearl-endermite-serial-exhaustion',
      dirX: 1,
      dirY: 0,
      dirZ: 0,
      hitDistance: 2,
      inventory: { mode: 'creative', slotIndex: 0 },
    }))

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'CandidateBuild', subject: 'Player',
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.enderPearlOutcomes))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
  })

  it('records a pearl vitals snapshot failure when the commit owner is absent', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('ender_pearl', 1),
      commitVitalsOwnerIdOverride: makeReplicatedOwnerId('coverage:missing-vitals'),
    }))
    await Effect.runPromise(requestEnderPearlThrow(harness.state, {
      requestId: 'pearl-missing-vitals-owner',
      dirX: 1,
      dirY: 0,
      dirZ: 0,
      hitDistance: 2,
      inventory: { mode: 'survival', slotIndex: 0 },
    }))

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Vitals',
      error: { _tag: 'ReplicatedOwnerUnknown' },
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.enderPearlOutcomes))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
  })

  it('records player, storage, and vitals snapshot failures during a pearl plan', async () => {
    const scenarios = [
      { ownerId: GAMEPLAY_PLAYER_OWNER_ID, skip: 1, subject: 'Player' },
      { ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, skip: 0, subject: 'Player' },
      { ownerId: GAMEPLAY_VITALS_OWNER_ID, skip: 0, subject: 'Vitals' },
    ] as const

    await Promise.all(scenarios.map(async (scenario, index) => {
      const harness = await Effect.runPromise(makeHarness({
        playerStorage: playerStorageWithItem('ender_pearl', 1),
      }))
      const interactions = harness.interactionsWithCoordinator(coordinatorWithSnapshotFailure(
        harness.coordinator,
        scenario.ownerId,
        scenario.skip,
      ))
      await Effect.runPromise(requestEnderPearlThrow(harness.state, {
        requestId: `pearl-plan-snapshot-failure-${index}`,
        dirX: 1,
        dirY: 0,
        dirZ: 0,
        hitDistance: 2,
        inventory: { mode: 'survival', slotIndex: 0 },
      }))

      await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

      expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: scenario.subject,
        error: { _tag: 'ReplicatedOwnerUnknown' },
      }])
      expect(await Effect.runPromise(Ref.get(harness.state.enderPearlOutcomes))).toStrictEqual([])
      expect(await Effect.runPromise(Ref.get(harness.state.pendingPearlThrows))).toStrictEqual([])
      expect(harness.commitCalls()).toBe(0)
    }))
  })

  it('reports a missing villager-trade owner ID without observing or mutating trade owners', async () => {
    const villager = makeVillager('missing-trade-owner-id', 'farmer')
    const offer = villager.offers.find(({ input }) => input.item === 'wheat')!
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('wheat', 64),
      villagerTrades: { villagers: [villager], restockElapsedSecs: 0 },
      omitVillagerTradesOwnerId: true,
    }))
    await Effect.runPromise(requestVillagerTrade(harness.state, {
      requestId: 'trade-missing-owner-id', villagerId: villager.id, offerId: offer.id,
    }))

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toContainEqual({
      _tag: 'Unsupported', action: 'VillagerTrade', requestId: 'trade-missing-owner-id',
      reason: 'OwnerRegistrationUnavailable',
    })
    expect(await Effect.runPromise(drainVillagerTradeResults(harness.state))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
  })

  it('records a storage snapshot failure before attempting a villager trade', async () => {
    const villager = makeVillager('trade-storage-snapshot-failure', 'farmer')
    const offer = villager.offers.find(({ input }) => input.item === 'wheat')!
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('wheat', 64),
      villagerTrades: { villagers: [villager], restockElapsedSecs: 0 },
      omitPlayerStorageRegistration: true,
    }))
    await Effect.runPromise(requestVillagerTrade(harness.state, {
      requestId: 'trade-storage-snapshot-failure', villagerId: villager.id, offerId: offer.id,
    }))

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse',
      error: { _tag: 'ReplicatedOwnerUnknown' },
    }])
    expect(await Effect.runPromise(drainVillagerTradeResults(harness.state))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
  })

  it('rejects a trade whose output cannot fit after consuming its input', async () => {
    const villager = makeVillager('trade-inventory-overflow', 'farmer')
    const offer = villager.offers.find(({ input }) => input.item === 'wheat')!
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItems([
        ['wheat', 64],
        ...Array.from({ length: 35 }, () => ['stone', 64] as const),
      ]),
      villagerTrades: { villagers: [villager], restockElapsedSecs: 0 },
    }))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    await Effect.runPromise(requestVillagerTrade(harness.state, {
      requestId: 'trade-inventory-overflow', villagerId: villager.id, offerId: offer.id,
    }))

    await harness.run()

    expect(await Effect.runPromise(drainVillagerTradeResults(harness.state))).toStrictEqual([{
      requestId: 'trade-inventory-overflow', villagerId: villager.id, offerId: offer.id,
      _tag: 'Rejected', reason: 'InventoryFull',
    }])
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(harness.commitCalls()).toBe(0)
  })

  it('returns typed failures and records stage faults for unregistered farming block IDs', async () => {
    const tillPosition = blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1))
    const plantPosition = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(1))
    const harvestPosition = blockPosition(BlockAxis(3), BlockAxis(64), BlockAxis(1))
    const unknownBlock = BlockId(0xffff)
    const knownBlock = Option.getOrThrow(blockIdOf('stone'))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [
        [tillPosition, knownBlock],
        [blockPosition(BlockAxis(1), BlockAxis(65), BlockAxis(1)), knownBlock],
        [plantPosition, knownBlock],
        [blockPosition(BlockAxis(2), BlockAxis(65), BlockAxis(1)), knownBlock],
        [harvestPosition, knownBlock],
      ],
      playerStorage: playerStorageWithItems([['iron_hoe', 1], ['potato', 1]]),
      crops: { crops: [{ dimension: 'overworld', position: harvestPosition, crop: 'potato_crop', growthSecs: POTATO_MATURITY_SECS }] },
    }))
    const corruptBlockPositions = [
      tillPosition,
      blockPosition(BlockAxis(1), BlockAxis(65), BlockAxis(1)),
      plantPosition,
      blockPosition(BlockAxis(2), BlockAxis(65), BlockAxis(1)),
      harvestPosition,
    ]
    await Promise.all(corruptBlockPositions.map((rawPosition) =>
      Effect.runPromise(injectRawBlockId(harness.store.api, rawPosition, unknownBlock)),
    ))
    await Effect.runPromise(requestSoilTill(harness.state, 'unknown-till-block', tillPosition, 'iron_hoe'))
    await Effect.runPromise(requestPotatoPlanting(harness.state, 'unknown-plant-block', plantPosition))
    await Effect.runPromise(requestPotatoHarvest(harness.state, 'unknown-harvest-block', harvestPosition, 0.5))

    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([
      {
        action: 'TillSoil',
        requestId: 'unknown-till-block',
        success: false,
        durabilityDamage: 0,
        outcome: {
          _tag: 'WorldDataFailed',
          reason: { _tag: 'BlockTypeDecodeFailed', position: tillPosition, block: unknownBlock, failure: { _tag: 'UnregisteredBlockId' } },
        },
      },
      {
        action: 'PlantPotato',
        requestId: 'unknown-plant-block',
        success: false,
        consumedCount: 0,
        outcome: {
          _tag: 'WorldDataFailed',
          reason: { _tag: 'BlockTypeDecodeFailed', position: plantPosition, block: unknownBlock, failure: { _tag: 'UnregisteredBlockId' } },
        },
      },
      {
        action: 'HarvestPotato',
        requestId: 'unknown-harvest-block',
        success: false,
        outcome: {
          _tag: 'WorldDataFailed',
          reason: { _tag: 'BlockTypeDecodeFailed', position: harvestPosition, block: unknownBlock, failure: { _tag: 'UnregisteredBlockId' } },
        },
      },
    ])
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toStrictEqual(
      [tillPosition, blockPosition(BlockAxis(1), BlockAxis(65), BlockAxis(1)), plantPosition,
        blockPosition(BlockAxis(2), BlockAxis(65), BlockAxis(1)), harvestPosition]
        .map((cell) => ({
          _tag: 'WorldDataFailure',
          source: 'ItemUse',
          operation: 'DecodeBlockType',
          position: cell,
          reason: { _tag: 'BlockTypeDecodeFailed', position: cell, block: unknownBlock, failure: { _tag: 'UnregisteredBlockId' } },
        })),
    )
    expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
  })

  it('reads the upper cell before reporting unregistered tilling and planting targets', async () => {
    const tillPosition = blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1))
    const tillAbove = blockPosition(BlockAxis(1), BlockAxis(65), BlockAxis(1))
    const plantPosition = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(1))
    const plantAbove = blockPosition(BlockAxis(2), BlockAxis(65), BlockAxis(1))
    const unknownBlock = BlockId(0xffff)
    const knownBlock = Option.getOrThrow(blockIdOf('stone'))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [
        [tillPosition, knownBlock],
        [tillAbove, knownBlock],
        [plantPosition, knownBlock],
        [plantAbove, knownBlock],
      ],
      playerStorage: playerStorageWithItems([['iron_hoe', 1], ['potato', 1]]),
    }))
    await Promise.all([
      Effect.runPromise(injectRawBlockId(harness.store.api, tillAbove, unknownBlock)),
      Effect.runPromise(injectRawBlockId(harness.store.api, plantAbove, unknownBlock)),
    ])
    await Effect.runPromise(requestSoilTill(harness.state, 'unknown-till-above', tillPosition, 'iron_hoe'))
    await Effect.runPromise(requestPotatoPlanting(harness.state, 'unknown-plant-above', plantPosition))

    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([
      {
        action: 'TillSoil',
        requestId: 'unknown-till-above',
        success: false,
        outcome: {
          _tag: 'WorldDataFailed',
          reason: { _tag: 'BlockTypeDecodeFailed', position: tillAbove, block: unknownBlock, failure: { _tag: 'UnregisteredBlockId' } },
        },
      },
      {
        action: 'PlantPotato',
        requestId: 'unknown-plant-above',
        success: false,
        outcome: {
          _tag: 'WorldDataFailed',
          reason: { _tag: 'BlockTypeDecodeFailed', position: plantAbove, block: unknownBlock, failure: { _tag: 'UnregisteredBlockId' } },
        },
      },
    ])
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toMatchObject([
      { operation: 'DecodeBlockType', position: tillAbove },
      { operation: 'DecodeBlockType', position: plantAbove },
    ])
    expect(harness.commitCalls()).toBe(0)
  })

  it('rejects planting at an unrepresentable crop cell as an invalid target', async () => {
    const soil = blockPosition(BlockAxis(0), BlockAxis(Number.MAX_SAFE_INTEGER), BlockAxis(0))
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('potato', 1),
    }))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    await Effect.runPromise(requestPotatoPlanting(harness.state, 'plant-invalid-crop-cell', soil))

    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([{
      action: 'PlantPotato',
      requestId: 'plant-invalid-crop-cell',
      heldItem: 'potato',
      success: false,
      consumedCount: 0,
      outcome: { _tag: 'invalidPosition' },
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toStrictEqual([])
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).state).toStrictEqual(storageBefore.state)
    expect(harness.commitCalls()).toBe(0)
  })

  it('requeues a valid potato planting when its owner and block commit is rejected', async () => {
    const soil = blockPosition(BlockAxis(11), BlockAxis(64), BlockAxis(2))
    const cropPosition = blockPosition(BlockAxis(11), BlockAxis(65), BlockAxis(2))
    const farmland = Option.getOrThrow(blockIdOf('farmland'))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[soil, farmland]],
      playerStorage: playerStorageWithItem('potato', 1),
      crops: { crops: [] },
    }))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const requestId = 'plant-commit-rejected'
    await Effect.runPromise(requestPotatoPlanting(harness.state, requestId, soil))
    harness.rejectCommits(true)

    await harness.run()

    expect(harness.commitCalls()).toBe(1)
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed',
      operation: 'WorldCommit',
      subject: 'ItemUse',
      error: { _tag: 'WorldCommitEmptyRequest' },
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toMatchObject([{
      action: 'PlantPotato',
      requestId,
      heldItem: 'potato',
    }])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(harness.store.blockAt(soil))).toBe(farmland)
    expect(await Effect.runPromise(harness.store.blockAt(cropPosition))).toBeUndefined()
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).state).toStrictEqual(storageBefore.state)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
  })

  it('handles bone meal crop-owner absence and stale crop registration', async () => {
    const boneMealPosition = blockPosition(BlockAxis(4), BlockAxis(64), BlockAxis(1))
    const plantingPosition = blockPosition(BlockAxis(5), BlockAxis(64), BlockAxis(1))
    const harvestPosition = blockPosition(BlockAxis(6), BlockAxis(64), BlockAxis(1))
    const wheatBlock = Option.getOrThrow(blockIdOf('wheat_crop'))
    const potatoBlock = Option.getOrThrow(blockIdOf('potato_crop'))
    const stale = await Effect.runPromise(makeHarness({
      blocks: [
        [boneMealPosition, wheatBlock],
        [plantingPosition, Option.getOrThrow(blockIdOf('farmland'))],
        [harvestPosition, potatoBlock],
      ],
      playerStorage: playerStorageWithItems([['bone_meal', 1], ['potato', 1]]),
      crops: { crops: [
        { dimension: 'overworld', position: boneMealPosition, crop: 'wheat_crop', growthSecs: 0 },
        { dimension: 'overworld', position: harvestPosition, crop: 'potato_crop', growthSecs: POTATO_MATURITY_SECS },
      ] },
      omitCropRegistration: true,
    }))
    await Effect.runPromise(requestBoneMeal(stale.state, 'bone-meal-crop-owner-missing', boneMealPosition))
    await Effect.runPromise(requestPotatoPlanting(stale.state, 'plant-crop-owner-missing', plantingPosition))
    await Effect.runPromise(requestPotatoHarvest(stale.state, 'harvest-crop-owner-missing', harvestPosition, 0.5))
    await stale.run()

    expect(await Effect.runPromise(Ref.get(stale.state.operationFailures))).toMatchObject(
      Array.from({ length: 3 }, () => ({
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse',
        error: { _tag: 'ReplicatedOwnerUnknown' },
      })),
    )
    expect(await Effect.runPromise(Ref.get(stale.state.unsupportedOperations))).toStrictEqual([])
    expect(await Effect.runPromise(drainItemUseResults(stale.state))).toStrictEqual([])

    const mismatched = await Effect.runPromise(makeHarness({
      blocks: [[boneMealPosition, wheatBlock]],
      playerStorage: playerStorageWithItem('bone_meal', 1),
      crops: { crops: [] },
    }))
    await Effect.runPromise(requestBoneMeal(mismatched.state, 'bone-meal-crop-not-tracked', boneMealPosition))
    await mismatched.run()
    expect(await Effect.runPromise(drainItemUseResults(mismatched.state))).toMatchObject([{
      action: 'ApplyBoneMeal',
      requestId: 'bone-meal-crop-not-tracked',
      success: false,
      consumedCount: 0,
      outcome: { _tag: 'cropOwnerMismatch', block: 'wheat_crop', registeredCrop: undefined },
    }])
    expect(await Effect.runPromise(Ref.get(mismatched.state.unsupportedOperations))).toStrictEqual([])
  })

  it('returns a no-op result when bone meal targets a non-crop block', async () => {
    const boneMealTarget = blockPosition(BlockAxis(4), BlockAxis(64), BlockAxis(1))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[boneMealTarget, stone]],
      playerStorage: playerStorageWithItem('bone_meal', 1),
    }))
    await Effect.runPromise(requestBoneMeal(harness.state, 'bone-meal-on-stone', boneMealTarget))
    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      action: 'ApplyBoneMeal',
      requestId: 'bone-meal-on-stone',
      success: false,
      consumedCount: 0,
      outcome: { _tag: 'notCrop', at: boneMealTarget, block: 'stone' },
    }])
    expect(harness.commitCalls()).toBe(0)
  })

  it('reports a harvest when the crop owner disagrees with the world block', async () => {
    const target = blockPosition(BlockAxis(4), BlockAxis(64), BlockAxis(1))
    const wheatBlock = Option.getOrThrow(blockIdOf('wheat_crop'))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[target, wheatBlock]],
      crops: { crops: [{ dimension: 'overworld', position: target, crop: 'potato_crop', growthSecs: 0 }] },
    }))
    await Effect.runPromise(requestPotatoHarvest(harness.state, 'harvest-crop-owner-mismatch', target, 0.5))

    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      action: 'HarvestPotato',
      requestId: 'harvest-crop-owner-mismatch',
      success: false,
      outcome: {
        _tag: 'cropOwnerMismatch',
        block: 'wheat_crop',
        registeredCrop: 'potato_crop',
      },
    }])
    expect(harness.commitCalls()).toBe(0)
  })

  it('records a missing block result returned by the host coordinator', async () => {
    const target = blockPosition(BlockAxis(4), BlockAxis(64), BlockAxis(1))
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('bone_meal', 1),
    }))
    const interactions = harness.interactionsWithCoordinator(
      coordinatorWithMissingObservedBlocks(harness.coordinator),
    )
    await Effect.runPromise(requestBoneMeal(harness.state, 'bone-meal-missing-read', target))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      action: 'ApplyBoneMeal',
      requestId: 'bone-meal-missing-read',
      success: false,
      consumedCount: 0,
      outcome: {
        _tag: 'WorldDataFailed',
        reason: { _tag: 'MissingBlockReadResult', position: target },
      },
    }])
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toMatchObject([{
      _tag: 'WorldDataFailure',
      source: 'ItemUse',
      operation: 'ReadBlock',
      position: target,
      reason: { _tag: 'MissingBlockReadResult', position: target },
    }])
  })

  it.each([
    { name: 'advances a tracked crop and consumes one bone meal', growthSecs: 0, held: 'bone_meal', success: true, outcome: 'applied' },
    { name: 'leaves a mature crop and its bone meal alone', growthSecs: WHEAT_MATURITY_SECS, held: 'bone_meal', success: false, outcome: 'mature' },
    { name: 'does not grow a crop without bone meal in storage', growthSecs: 0, held: 'potato', success: false, outcome: 'applied' },
  ] as const)('$name', async ({ growthSecs, held, success, outcome }) => {
    const cell = blockPosition(BlockAxis(8), BlockAxis(64), BlockAxis(1))
    const crop = { dimension: DIMENSION, position: cell, crop: 'wheat_crop' as const, growthSecs }
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[cell, Option.getOrThrow(blockIdOf('wheat_crop'))]],
      playerStorage: playerStorageWithItem(held, 1),
      crops: { crops: [crop] },
    }))
    await Effect.runPromise(requestBoneMeal(harness.state, 'grow', cell))

    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([{
      action: 'ApplyBoneMeal', requestId: 'grow', heldItem: 'bone_meal', success,
      consumedCount: success ? 1 : 0, outcome: { _tag: outcome, at: cell },
    }])
    const crops = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema))
    expect(crops.state.crops).toStrictEqual([success ? advanceCropByBoneMeal(crop) : crop])
    const storage = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema,
    ))
    expect(storage.state.inventory.slots.filter(Boolean)).toHaveLength(success ? 0 : 1)
  })

  it('detects crop-owner revision conflicts for bone meal, planting and harvesting', async () => {
    const wheatPosition = blockPosition(BlockAxis(5), BlockAxis(64), BlockAxis(1))
    const plantPosition = blockPosition(BlockAxis(6), BlockAxis(64), BlockAxis(1))
    const harvestPosition = blockPosition(BlockAxis(7), BlockAxis(64), BlockAxis(1))
    const wheat = Option.getOrThrow(blockIdOf('wheat_crop'))
    const farmland = Option.getOrThrow(blockIdOf('farmland'))
    const potato = Option.getOrThrow(blockIdOf('potato_crop'))
    const scenarios = [
      {
        name: 'bone meal',
        action: 'ApplyBoneMeal',
        requestId: 'crop-revision-bone-meal',
        worldPosition: wheatPosition,
        initialBlock: wheat,
        expectedBlock: wheat,
        options: {
          blocks: [[wheatPosition, wheat]] as const,
          playerStorage: playerStorageWithItem('bone_meal', 1),
          crops: { crops: [{ dimension: DIMENSION, position: wheatPosition, crop: 'wheat_crop' as const, growthSecs: 0 }] },
        },
        enqueue: (state: GameplayFrameState) => requestBoneMeal(state, 'crop-revision-bone-meal', wheatPosition),
      },
      {
        name: 'planting',
        action: 'PlantPotato',
        requestId: 'crop-revision-plant',
        worldPosition: blockPosition(BlockAxis(6), BlockAxis(65), BlockAxis(1)),
        initialBlock: undefined,
        expectedBlock: potato,
        options: {
          blocks: [[plantPosition, farmland]] as const,
          playerStorage: playerStorageWithItem('potato', 1),
          crops: { crops: [] },
        },
        enqueue: (state: GameplayFrameState) => requestPotatoPlanting(state, 'crop-revision-plant', plantPosition),
      },
      {
        name: 'harvesting',
        action: 'HarvestPotato',
        requestId: 'crop-revision-harvest',
        worldPosition: harvestPosition,
        initialBlock: potato,
        expectedBlock: undefined,
        options: {
          blocks: [[harvestPosition, potato]] as const,
          crops: { crops: [{ dimension: DIMENSION, position: harvestPosition, crop: 'potato_crop' as const, growthSecs: POTATO_MATURITY_SECS }] },
        },
        enqueue: (state: GameplayFrameState) => requestPotatoHarvest(state, 'crop-revision-harvest', harvestPosition, 0.5),
      },
    ]

    await Promise.all(scenarios.map(async (scenario) => {
      const harness = await Effect.runPromise(makeHarness(scenario.options))
      const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
      const interactions = harness.interactionsWithCoordinator(coordinatorWithRevisionBump(
        harness.coordinator,
        GAMEPLAY_CROPS_OWNER_ID,
      ))
      const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      ))
      const cropsBefore = await Effect.runPromise(harness.coordinator.snapshot(
        GAMEPLAY_CROPS_OWNER_ID,
        CropSnapshotSchema,
      ))
      const droppedItems = harness.coordinator.snapshot(
        GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
        DroppedItemOwnerSnapshotSchema,
      )
      await Effect.runPromise(scenario.enqueue(harness.state))
      const queuedIntent = await Effect.runPromise(Ref.get(harness.state.pendingItemUses))
      const worldBlockBefore = await Effect.runPromise(harness.store.blockAt(scenario.worldPosition))
      await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

      expect(await Effect.runPromise(Ref.get(harness.state.operationFailures)), scenario.name).toMatchObject([{
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse',
        error: { _tag: 'WorldRevisionConflict', expected: revisionBefore, actual: revisionBefore + 1 },
      }])
      expect(await Effect.runPromise(drainItemUseResults(harness.state)), scenario.name).toStrictEqual([])
      expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses)), scenario.name).toStrictEqual(queuedIntent)
      expect(queuedIntent, scenario.name).toHaveLength(1)
      expect((await Effect.runPromise(harness.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      ))).state, scenario.name).toStrictEqual(storageBefore.state)
      expect((await Effect.runPromise(harness.coordinator.snapshot(
        GAMEPLAY_CROPS_OWNER_ID,
        CropSnapshotSchema,
      ))).state, scenario.name).toStrictEqual(cropsBefore.state)
      expect(await Effect.runPromise(harness.store.blockAt(scenario.worldPosition)), scenario.name).toBe(worldBlockBefore)
      expect(await Effect.runPromise(Ref.get(harness.publishedEvents)), scenario.name).toStrictEqual([])
      expect(harness.commitCalls(), scenario.name).toBe(1)
      expect(await Effect.runPromise(harness.coordinator.revision), scenario.name).toBe(revisionBefore + 1)

      await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

      expect(await Effect.runPromise(drainItemUseResults(harness.state)), scenario.name).toMatchObject([{
        action: scenario.action,
        requestId: scenario.requestId,
        success: true,
      }])
      expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses)), scenario.name).toStrictEqual([])
      expect(harness.commitCalls(), scenario.name).toBe(2)
      expect(await Effect.runPromise(harness.coordinator.revision), scenario.name).toBe(revisionBefore + 2)
      const storageAfter = await Effect.runPromise(harness.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      ))
      const harvested = (await Effect.runPromise(droppedItems)).state.items.map(({ behaviour }) => behaviour.item)
      if (scenario.name === 'harvesting') {
        expect(harvested).toContain('potato')
        expect(storageAfter.state).toStrictEqual(storageBefore.state)
      } else {
        expect(harvested).toStrictEqual([])
        expect(storageAfter.state).not.toStrictEqual(storageBefore.state)
      }
      expect((await Effect.runPromise(harness.coordinator.snapshot(
        GAMEPLAY_CROPS_OWNER_ID,
        CropSnapshotSchema,
      ))).state).not.toStrictEqual(cropsBefore.state)
      expect(await Effect.runPromise(harness.store.blockAt(scenario.worldPosition)), scenario.name)
        .toBe(scenario.expectedBlock)
    }))
  })

  it('refuses a planting operation when the crop owner already tracks its target cell', async () => {
    const soil = blockPosition(BlockAxis(8), BlockAxis(64), BlockAxis(1))
    const cropCell = blockPosition(BlockAxis(8), BlockAxis(65), BlockAxis(1))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[soil, Option.getOrThrow(blockIdOf('farmland'))]],
      playerStorage: playerStorageWithItem('potato', 1),
      crops: { crops: [{ dimension: 'overworld', position: cropCell, crop: 'potato_crop', growthSecs: 0 }] },
    }))
    await Effect.runPromise(requestPotatoPlanting(harness.state, 'plant-tracked-cell', soil))

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toStrictEqual([])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      action: 'PlantPotato',
      requestId: 'plant-tracked-cell',
      success: false,
      consumedCount: 0,
      outcome: { _tag: 'cropOwnerMismatch', crop: 'potato_crop', at: cropCell },
    }])
    expect(harness.commitCalls()).toBe(0)
  })

  it('rejects a harvest with full storage when the dropped-item owner cannot be observed', async () => {
    const harvestPosition = blockPosition(BlockAxis(9), BlockAxis(64), BlockAxis(1))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[harvestPosition, Option.getOrThrow(blockIdOf('potato_crop'))]],
      crops: { crops: [{ dimension: 'overworld', position: harvestPosition, crop: 'potato_crop', growthSecs: POTATO_MATURITY_SECS }] },
      playerStorage: playerStorageWithItems(Array.from({ length: 36 }, () => ['potato', 64] as const)),
      omitDroppedItemsRegistration: true,
    }))
    await Effect.runPromise(requestPotatoHarvest(harness.state, 'harvest-dropped-owner-missing', harvestPosition, 0.5))

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse',
      error: { _tag: 'ReplicatedOwnerUnknown' },
    }])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
  })

  it('covers mining drop-owner omissions, snapshot failures, and legacy retry behavior', async () => {
    const dirt = Option.getOrThrow(blockIdOf('dirt'))
    const omittedIdPosition = blockPosition(BlockAxis(11), BlockAxis(64), BlockAxis(1))
    const omittedId = await Effect.runPromise(makeHarness({
      blocks: [[omittedIdPosition, dirt]],
      playerStorage: fullPlayerStorage(),
      omitDroppedItemsOwnerId: true,
    }))
    await Effect.runPromise(requestBlockBreak(omittedId.state, omittedIdPosition, undefined, {
      dimension: DIMENSION, toolLocation: undefined,
    }))
    await omittedId.run()
    expect(await Effect.runPromise(Ref.get(omittedId.state.unsupportedOperations))).toContainEqual({
      _tag: 'Unsupported', action: 'MineBlock', requestId: expect.any(String),
      reason: 'OwnerRegistrationUnavailable',
    })

    const legacyMissingIdPosition = blockPosition(BlockAxis(12), BlockAxis(64), BlockAxis(1))
    const legacyMissingId = await Effect.runPromise(makeHarness({
      blocks: [[legacyMissingIdPosition, dirt]],
      playerStorage: fullPlayerStorage(),
      omitDroppedItemsOwnerId: true,
    }))
    await Effect.runPromise(Ref.update(legacyMissingId.state.pendingBreaks, (pending) => [
      ...pending,
      blockPositionKeyOf(legacyMissingIdPosition),
    ]))
    await legacyMissingId.run()
    expect(await Effect.runPromise(Ref.get(legacyMissingId.state.unsupportedOperations))).toContainEqual({
      _tag: 'Unsupported', action: 'MineBlock', reason: 'OwnerRegistrationUnavailable',
    })

    const snapshotPosition = blockPosition(BlockAxis(13), BlockAxis(64), BlockAxis(1))
    const snapshotFailure = await Effect.runPromise(makeHarness({
      blocks: [[snapshotPosition, dirt]],
      playerStorage: fullPlayerStorage(),
      omitDroppedItemsRegistration: true,
    }))
    await Effect.runPromise(requestBlockBreak(snapshotFailure.state, snapshotPosition, undefined, {
      dimension: DIMENSION, toolLocation: undefined,
    }))
    await snapshotFailure.run()
    expect(await Effect.runPromise(Ref.get(snapshotFailure.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Mining',
      error: { _tag: 'ReplicatedOwnerUnknown' },
    }])

    const retryPosition = blockPosition(BlockAxis(14), BlockAxis(64), BlockAxis(1))
    const legacyRetry = await Effect.runPromise(makeHarness({
      blocks: [[retryPosition, dirt]],
      playerStorage: fullPlayerStorage(),
    }))
    await Effect.runPromise(Ref.update(legacyRetry.state.pendingBreaks, (pending) => [
      ...pending,
      blockPositionKeyOf(retryPosition),
    ]))
    legacyRetry.rejectCommits(true)
    await legacyRetry.run()
    expect(await Effect.runPromise(Ref.get(legacyRetry.state.pendingBreaks))).toContain(
      blockPositionKeyOf(retryPosition),
    )
    expect(await Effect.runPromise(Ref.get(legacyRetry.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'WorldCommit', subject: 'Mining',
      error: { _tag: 'WorldCommitEmptyRequest' },
    }])

    expect(omittedId.commitCalls()).toBe(0)
    expect(legacyMissingId.commitCalls()).toBe(0)
    expect(snapshotFailure.commitCalls()).toBe(0)
    expect(legacyRetry.commitCalls()).toBe(1)
  })

  it('requeues correlated and legacy breaks when their follow-up observation sees a newer revision', async () => {
    const target = blockPosition(BlockAxis(15), BlockAxis(64), BlockAxis(1))
    const dirt = Option.getOrThrow(blockIdOf('dirt'))
    const assertRevisionRetry = async (requestId: string, correlated: boolean) => {
      const harness = await Effect.runPromise(makeHarness({ blocks: [[target, dirt]] }))
      const revisionBefore = await Effect.runPromise(harness.baseCoordinator.revision)
      const interactions = harness.interactionsWithCoordinator(coordinatorWithObserveRevisionBump(
        harness.baseCoordinator,
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        'after',
      ))
      if (correlated) {
        await Effect.runPromise(requestBlockBreak(harness.state, target, undefined, {
          dimension: DIMENSION,
          toolLocation: undefined,
        }))
      } else {
        await Effect.runPromise(Ref.update(harness.state.pendingBreaks, (pending) => [
          ...pending,
          blockPositionKeyOf(target),
        ]))
      }

      await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

      expect(await Effect.runPromise(harness.store.blockAt(target)), requestId).toBe(dirt)
      expect(await Effect.runPromise(Ref.get(harness.state.pendingBreaks)), requestId).toStrictEqual([
        blockPositionKeyOf(target),
      ])
      expect(await Effect.runPromise(Ref.get(harness.state.operationFailures)), requestId).toMatchObject([{
        _tag: 'Failed', operation: 'CandidateBuild', subject: 'Mining',
        error: { _tag: 'ObservationChanged', expectedWorldRevision: revisionBefore, actualWorldRevision: revisionBefore + 1 },
      }])
      expect(await Effect.runPromise(harness.baseCoordinator.revision), requestId).toBe(revisionBefore + 1)
      expect(harness.commitCalls(), requestId).toBe(0)

      await harness.run()

      expect(await Effect.runPromise(harness.store.blockAt(target)), requestId).toBeUndefined()
      expect(await Effect.runPromise(Ref.get(harness.state.pendingBreaks)), requestId).toStrictEqual([])
      expect(harness.commitCalls(), requestId).toBe(1)
      expect(await Effect.runPromise(harness.baseCoordinator.revision), requestId).toBe(revisionBefore + 2)
    }

    await assertRevisionRetry('break-observation-changed-correlated', true)
    await assertRevisionRetry('break-observation-changed-legacy', false)
  })

  it('records food storage and vitals owner snapshot failures', async () => {
    const requestVitals = {
      healthPoints: SPAWN_VITALS.healthPoints,
      hungerPoints: SPAWN_VITALS.hungerPoints,
      maxHungerPoints: SPAWN_VITALS.maxHungerPoints,
    }
    const storageMissing = await Effect.runPromise(makeHarness({ omitPlayerStorageRegistration: true }))
    await Effect.runPromise(requestFoodUse(storageMissing.state, 'food-storage-owner-missing', 'rotten_flesh', requestVitals, { _tag: 'Inventory', slotIndex: 0 }))
    await storageMissing.run()
    expect(await Effect.runPromise(Ref.get(storageMissing.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse',
      error: { _tag: 'ReplicatedOwnerUnknown' },
    }])

    const vitalsMissing = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('rotten_flesh', 1),
      commitVitalsOwnerIdOverride: makeReplicatedOwnerId('coverage:food-vitals-missing'),
    }))
    await Effect.runPromise(requestFoodUse(vitalsMissing.state, 'food-vitals-owner-missing', 'rotten_flesh', requestVitals, { _tag: 'Inventory', slotIndex: 0 }))
    await vitalsMissing.run()
    expect(await Effect.runPromise(Ref.get(vitalsMissing.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Vitals',
      error: { _tag: 'ReplicatedOwnerUnknown' },
    }])
    expect(await Effect.runPromise(drainItemUseResults(vitalsMissing.state))).toStrictEqual([])
    expect(storageMissing.commitCalls()).toBe(0)
    expect(vitalsMissing.commitCalls()).toBe(0)
  })

  it('does not eat when the returned container fits neither the inventory nor the dropped items', async () => {
    const full = fullPlayerStorage()
    const honey = Result.getOrThrow(makeItemStack('honey_bottle', StackCount(2)))
    const playerStorage: PlayerStorage = {
      ...full,
      inventory: { ...full.inventory, slots: full.inventory.slots.map((slot, index) => index === 0 ? honey : slot) },
    }
    const requestVitals = {
      healthPoints: SPAWN_VITALS.healthPoints,
      hungerPoints: SPAWN_VITALS.hungerPoints,
      maxHungerPoints: SPAWN_VITALS.maxHungerPoints,
    }
    const eat = async (options: Parameters<typeof makeHarness>[0], requestId: string) => {
      const harness = await Effect.runPromise(makeHarness({ ...options, playerStorage }))
      await Effect.runPromise(requestFoodUse(harness.state, requestId, 'honey_bottle', requestVitals, { _tag: 'Inventory', slotIndex: 0 }))
      return harness
    }

    const ownerIdMissing = await eat({ omitDroppedItemsOwnerId: true }, 'food-drop-owner-id-missing')
    await ownerIdMissing.run()
    expect(await Effect.runPromise(Ref.get(ownerIdMissing.state.unsupportedOperations))).toMatchObject([
      { _tag: 'Unsupported', action: 'EatFood' },
    ])
    expect(ownerIdMissing.commitCalls()).toBe(0)

    const ownerMissing = await eat({ omitDroppedItemsRegistration: true }, 'food-drop-owner-missing')
    await ownerMissing.run()
    expect(await Effect.runPromise(Ref.get(ownerMissing.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse',
      error: { _tag: 'ReplicatedOwnerUnknown' },
    }])
    expect(ownerMissing.commitCalls()).toBe(0)

    const changed = await eat({}, 'food-drop-revision-changed')
    let mutated = false
    const coordinator: WorldCommitCoordinatorApi = {
      ...changed.coordinator,
      snapshot: (ownerId, schema) => Effect.gen(function* () {
        if (ownerId === GAMEPLAY_DROPPED_ITEMS_OWNER_ID && !mutated) {
          mutated = true
          const current = yield* changed.baseCoordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
          yield* changed.baseCoordinator.commit({
            expectedRevision: current.revision,
            expectedDimensions: [],
            changes: [{ ownerId, state: current.state }],
          }).pipe(Effect.orDie)
        }
        return yield* changed.baseCoordinator.snapshot(ownerId, schema)
      }),
    }
    await Effect.runPromise(changed.interactionsWithCoordinator(coordinator).run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))
    expect(changed.commitCalls()).toBe(0)
    expect((await Effect.runPromise(Ref.get(changed.state.pendingItemUses))).map(({ requestId }) => requestId))
      .toStrictEqual(['food-drop-revision-changed'])
  })

  it('reports ignition storage failures, a missing ignition item, and an unloaded portal target', async () => {
    const target = blockPosition(BlockAxis(10), BlockAxis(64), BlockAxis(1))
    const snapshotFailure = await Effect.runPromise(makeHarness({ omitPlayerStorageRegistration: true }))
    await Effect.runPromise(requestItemUse(snapshotFailure.state, 'ignite-storage-owner-missing', target, 'flint_and_steel'))
    await snapshotFailure.run()
    expect(await Effect.runPromise(Ref.get(snapshotFailure.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse',
      error: { _tag: 'ReplicatedOwnerUnknown' },
    }])

    const missingItem = await Effect.runPromise(makeHarness())
    await Effect.runPromise(requestItemUse(missingItem.state, 'ignite-item-missing', target, 'flint_and_steel'))
    await missingItem.run()
    expect(await Effect.runPromise(Ref.get(missingItem.state.unsupportedOperations))).toContainEqual({
      _tag: 'Unsupported', action: 'IgniteTnt', requestId: 'ignite-item-missing',
      reason: 'OwnerRegistrationUnavailable',
    })

    const unloaded = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItems([['flint_and_steel', 1]]),
    }))
    await Effect.runPromise(requestItemUse(
      unloaded.state,
      'ignite-unloaded-portal-target',
      blockPosition(BlockAxis(32), BlockAxis(64), BlockAxis(1)),
      'flint_and_steel',
    ))
    await unloaded.run()
    expect(await Effect.runPromise(drainItemUseResults(unloaded.state))).toMatchObject([{
      requestId: 'ignite-unloaded-portal-target',
      success: false,
      outcome: { _tag: 'Portal', outcome: { _tag: 'ChunkNotLoaded' } },
    }])
    expect(snapshotFailure.commitCalls()).toBe(0)
    expect(missingItem.commitCalls()).toBe(0)
    expect(unloaded.commitCalls()).toBe(0)
  })

  it('records a TNT-source owner snapshot failure without publishing an ignition result', async () => {
    const target = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
    const tnt = Option.getOrThrow(blockIdOf('tnt'))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[target, tnt]],
      playerStorage: playerStorageWithItems([['flint_and_steel', 1]]),
      tntOwnerId: TNT_REPLICATED_OWNER_ID,
    }))
    const interactions = harness.interactionsWithCoordinator(coordinatorWithSnapshotFailure(
      harness.baseCoordinator,
      GAMEPLAY_TNT_SOURCES_OWNER_ID,
    ))
    const storageBefore = await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    await Effect.runPromise(requestItemUse(harness.state, 'ignite-tnt-sources-snapshot-failed', target, 'flint_and_steel'))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse',
      error: { _tag: 'ReplicatedOwnerUnknown' },
    }])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(harness.store.blockAt(target))).toBe(tnt)
    expect((await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).state).toStrictEqual(storageBefore.state)
    expect(harness.commitCalls()).toBe(0)
  })

  it('requeues TNT ignition when the source snapshot advances the owner revision', async () => {
    const target = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
    const tnt = Option.getOrThrow(blockIdOf('tnt'))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[target, tnt]],
      playerStorage: playerStorageWithItems([['flint_and_steel', 1]]),
      tntOwnerId: TNT_REPLICATED_OWNER_ID,
    }))
    const coordinator = coordinatorWithRevisionBump(
      harness.coordinator,
      GAMEPLAY_TNT_SOURCES_OWNER_ID,
    )
    const interactions = harness.interactionsWithCoordinator(coordinator)
    const revisionBefore = await Effect.runPromise(harness.baseCoordinator.revision)
    const storageBefore = await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    await Effect.runPromise(requestItemUse(
      harness.state,
      'ignite-tnt-source-revision-conflict',
      target,
      'flint_and_steel',
    ))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toMatchObject([{
      requestId: 'ignite-tnt-source-revision-conflict',
      heldItem: 'flint_and_steel',
    }])
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed',
      operation: 'OwnerSnapshot',
      subject: 'ItemUse',
      error: {
        _tag: 'WorldRevisionConflict',
        expected: revisionBefore,
        actual: revisionBefore + 1,
      },
    }])
    expect(await Effect.runPromise(harness.baseCoordinator.revision)).toBe(revisionBefore + 1)
    expect(await Effect.runPromise(harness.store.blockAt(target))).toBe(tnt)
    expect((await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).state).toStrictEqual(storageBefore.state)
    expect(harness.commitCalls()).toBe(1)

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      requestId: 'ignite-tnt-source-revision-conflict',
      heldItem: 'flint_and_steel',
      success: true,
      outcome: { _tag: 'Tnt', outcome: { _tag: 'Lit' } },
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
    expect(await Effect.runPromise(harness.store.blockAt(target))).toBeUndefined()
    const storageAfter = await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    expect(storageAfter.state.inventoryDurability[0]).not.toStrictEqual(storageBefore.state.inventoryDurability[0])
    expect(await Effect.runPromise(harness.baseCoordinator.revision)).toBe(revisionBefore + 2)
    expect(harness.commitCalls()).toBe(2)
  })

  it('requeues a fire ignition after a concurrent commit and succeeds on the next frame', async () => {
    const target = blockPosition(BlockAxis(8), BlockAxis(64), BlockAxis(8))
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItems([['flint_and_steel', 1]]),
      loadedChunks: PORTAL_WINDOW_CHUNKS,
    }))
    const interactions = harness.interactionsWithCoordinator(coordinatorWithCommitRevisionBump(
      harness.coordinator,
      harness.baseCoordinator,
    ))
    const storageBefore = await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.baseCoordinator.revision)
    const fire = Option.getOrThrow(blockIdOf('fire'))
    await Effect.runPromise(requestItemUse(harness.state, 'fire-revision-conflict', target, 'flint_and_steel'))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toMatchObject([{
      requestId: 'fire-revision-conflict', heldItem: 'flint_and_steel',
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'WorldCommit', subject: 'ItemUse',
      error: { _tag: 'WorldRevisionConflict' },
    }])
    expect(await Effect.runPromise(harness.baseCoordinator.revision)).toBe(revisionBefore + 1)
    expect(await Effect.runPromise(harness.store.blockAt(target))).toBeUndefined()
    expect((await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).state).toStrictEqual(storageBefore.state)
    expect(harness.commitCalls()).toBe(1)

    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      requestId: 'fire-revision-conflict',
      success: true,
      outcome: { _tag: 'Fire', outcome: { _tag: 'Lit', position: target } },
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(await Effect.runPromise(harness.store.blockAt(target))).toBe(fire)
    expect(await Effect.runPromise(harness.baseCoordinator.revision)).toBe(revisionBefore + 2)
    expect(harness.commitCalls()).toBe(2)
  })

  it('continues to the next ignition after a nonretryable fire commit failure', async () => {
    const firstTarget = blockPosition(BlockAxis(8), BlockAxis(64), BlockAxis(8))
    const secondTarget = blockPosition(BlockAxis(9), BlockAxis(64), BlockAxis(8))
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItems([['flint_and_steel', 1]]),
      loadedChunks: PORTAL_WINDOW_CHUNKS,
    }))
    const interactions = harness.interactionsWithCoordinator(coordinatorWithFirstCommitFailure(harness.coordinator))
    const fire = Option.getOrThrow(blockIdOf('fire'))
    await Effect.runPromise(requestItemUse(harness.state, 'fire-nonretryable-failure', firstTarget, 'flint_and_steel'))
    await Effect.runPromise(requestItemUse(harness.state, 'fire-after-nonretryable-failure', secondTarget, 'flint_and_steel'))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      requestId: 'fire-after-nonretryable-failure',
      success: true,
      outcome: { _tag: 'Fire', outcome: { _tag: 'Lit', position: secondTarget } },
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'WorldCommit', subject: 'ItemUse',
      error: { _tag: 'WorldCommitEmptyRequest' },
    }])
    expect(await Effect.runPromise(harness.store.blockAt(firstTarget))).toBeUndefined()
    expect(await Effect.runPromise(harness.store.blockAt(secondTarget))).toBe(fire)
    expect(harness.commitCalls()).toBe(1)
  })

  it('maps a potion bottle selection to the registered brewing item', async () => {
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('potion_of_swiftness', 1),
    }))
    await Effect.runPromise(insertBrewingBottle(
      harness.state,
      'insert-swiftness-bottle',
      0,
      { potion: 'speed' },
    ))

    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([{
      action: 'InsertBrewingBottle',
      requestId: 'insert-swiftness-bottle',
      success: true,
      outcome: undefined,
    }])
    const brewing = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_BREWING_OWNER_ID,
      BrewingServiceStateSchema,
    ))
    const storage = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    expect(brewing.state.bottles[0]).toMatchObject({
      item: 'potion_of_swiftness',
      count: 1,
    })
    expect(storage.state.inventory.slots[0]).toBeUndefined()
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toEqual(expect.arrayContaining([
      GAMEPLAY_BREWING_OWNER_ID,
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    ]))
    expect(harness.commitCalls()).toBe(1)
  })

  it('keeps a legacy placement uncorrelated when its owner commit is rejected', async () => {
    const placementTarget = blockPosition(BlockAxis(5), BlockAxis(64), BlockAxis(7))
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('stone', 1),
    }))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    await Effect.runPromise(requestBlockPlacement(harness.state, {
      positionKey: blockPositionKeyOf(placementTarget),
      heldItem: 'stone',
    }))
    harness.rejectCommits(true)

    await harness.run()

    expect(await Effect.runPromise(harness.store.blockAt(placementTarget))).toBeUndefined()
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(drainBlockPlacementResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed',
      operation: 'WorldCommit',
      subject: 'ItemUse',
      error: { _tag: 'WorldCommitEmptyRequest' },
    }])
    expect(harness.commitCalls()).toBe(1)
  })

  it('requeues a legacy placement after a concurrent commit advances the owner revision', async () => {
    const placementTarget = blockPosition(BlockAxis(6), BlockAxis(64), BlockAxis(7))
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('stone', 1),
    }))
    const storageBefore = await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.baseCoordinator.revision)
    const interactions = harness.interactionsWithCoordinator(coordinatorWithCommitRevisionBump(
      harness.coordinator,
      harness.baseCoordinator,
    ))
    await Effect.runPromise(requestBlockPlacement(harness.state, {
      positionKey: blockPositionKeyOf(placementTarget),
      heldItem: 'stone',
    }))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(drainBlockPlacementResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingPlacements))).toMatchObject([{
      positionKey: blockPositionKeyOf(placementTarget),
      heldItem: 'stone',
    }])
    expect(await Effect.runPromise(harness.store.blockAt(placementTarget))).toBeUndefined()
    expect((await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).state).toStrictEqual(storageBefore.state)
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'WorldCommit', subject: 'ItemUse',
      error: { _tag: 'WorldRevisionConflict' },
    }])
    expect(await Effect.runPromise(harness.baseCoordinator.revision)).toBe(revisionBefore + 1)
    expect(harness.commitCalls()).toBe(1)

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.pendingPlacements))).toStrictEqual([])
    expect(await Effect.runPromise(harness.store.blockAt(placementTarget))).toBe(Option.getOrThrow(blockIdOf('stone')))
    expect((await Effect.runPromise(harness.baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).state.inventory.slots[0]).toBeUndefined()
    expect(await Effect.runPromise(harness.baseCoordinator.revision)).toBe(revisionBefore + 2)
    expect(harness.commitCalls()).toBe(2)
  })

  it('keeps a mature crop when its full inventory has no registered drop owner ID', async () => {
    const harvestTarget = blockPosition(BlockAxis(8), BlockAxis(64), BlockAxis(1))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[harvestTarget, Option.getOrThrow(blockIdOf('potato_crop'))]],
      crops: {
        crops: [{
          dimension: DIMENSION,
          position: harvestTarget,
          crop: 'potato_crop',
          growthSecs: POTATO_MATURITY_SECS,
        }],
      },
      playerStorage: fullPlayerStorage(),
      omitDroppedItemsOwnerId: true,
    }))
    const cropBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_CROPS_OWNER_ID,
      CropSnapshotSchema,
    ))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    await Effect.runPromise(requestPotatoHarvest(
      harness.state,
      'harvest-without-drop-owner-id',
      harvestTarget,
      0.5,
    ))

    await harness.run()

    expect(await Effect.runPromise(harness.store.blockAt(harvestTarget))).toBe(
      Option.getOrThrow(blockIdOf('potato_crop')),
    )
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_CROPS_OWNER_ID,
      CropSnapshotSchema,
    ))).toStrictEqual(cropBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toContainEqual({
      _tag: 'Unsupported',
      action: 'HarvestPotato',
      requestId: 'harvest-without-drop-owner-id',
      reason: 'OwnerRegistrationUnavailable',
    })
    expect(harness.commitCalls()).toBe(0)
  })

  it('records a player-storage snapshot failure for a valid potato harvest', async () => {
    const harvestTarget = blockPosition(BlockAxis(10), BlockAxis(64), BlockAxis(2))
    const potatoCrop = Option.getOrThrow(blockIdOf('potato_crop'))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[harvestTarget, potatoCrop]],
      crops: {
        crops: [{
          dimension: DIMENSION,
          position: harvestTarget,
          crop: 'potato_crop',
          growthSecs: POTATO_MATURITY_SECS,
        }],
      },
      playerStorage: playerStorageWithItem('potato', 1),
      omitPlayerStorageRegistration: true,
    }))
    await Effect.runPromise(requestPotatoHarvest(
      harness.state,
      'harvest-storage-snapshot-failure',
      harvestTarget,
      0.5,
    ))

    await harness.run()

    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed',
      operation: 'OwnerSnapshot',
      subject: 'ItemUse',
      error: { _tag: 'ReplicatedOwnerUnknown' },
    }])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(harness.store.blockAt(harvestTarget))).toBe(potatoCrop)
    expect(harness.commitCalls()).toBe(0)
  })

  it('rejects a harvest whose dropped-item snapshot races a newer owner revision', async () => {
    const harvestTarget = blockPosition(BlockAxis(9), BlockAxis(64), BlockAxis(1))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[harvestTarget, Option.getOrThrow(blockIdOf('potato_crop'))]],
      crops: {
        crops: [{
          dimension: DIMENSION,
          position: harvestTarget,
          crop: 'potato_crop',
          growthSecs: POTATO_MATURITY_SECS,
        }],
      },
      playerStorage: fullPlayerStorage(),
    }))
    const baseCoordinator = harness.baseCoordinator
    const coordinator = coordinatorWithRevisionBump(
      baseCoordinator,
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
    )
    const interactions = harness.interactionsWithCoordinator(coordinator)
    const revisionBefore = await Effect.runPromise(baseCoordinator.revision)
    const cropBefore = await Effect.runPromise(baseCoordinator.snapshot(
      GAMEPLAY_CROPS_OWNER_ID,
      CropSnapshotSchema,
    ))
    const storageBefore = await Effect.runPromise(baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const droppedItemsBefore = await Effect.runPromise(baseCoordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))
    await Effect.runPromise(requestPotatoHarvest(
      harness.state,
      'harvest-dropped-owner-revision-race',
      harvestTarget,
      0.5,
    ))

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(await Effect.runPromise(baseCoordinator.revision)).toBe(revisionBefore + 1)
    expect(await Effect.runPromise(baseCoordinator.snapshot(
      GAMEPLAY_CROPS_OWNER_ID,
      CropSnapshotSchema,
    )).then(({ state }) => state)).toStrictEqual(cropBefore.state)
    expect(await Effect.runPromise(baseCoordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    )).then(({ state }) => state)).toStrictEqual(storageBefore.state)
    expect(await Effect.runPromise(baseCoordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    )).then(({ state }) => state)).toStrictEqual(droppedItemsBefore.state)
    expect(await Effect.runPromise(harness.store.blockAt(harvestTarget))).toBe(
      Option.getOrThrow(blockIdOf('potato_crop')),
    )
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed',
      operation: 'OwnerSnapshot',
      subject: 'ItemUse',
      error: {
        _tag: 'WorldRevisionConflict',
        expected: revisionBefore,
        actual: revisionBefore + 1,
      },
    }])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
  })
  it('rejects a legacy placement when the player snapshot is unavailable', async () => {
    const target = blockPosition(BlockAxis(10), BlockAxis(64), BlockAxis(2))
    const harness = await Effect.runPromise(makeHarness({
      omitPlayerRegistration: true,
      playerStorage: playerStorageWithItem('stone', 1),
    }))
    await Effect.runPromise(requestBlockPlacement(harness.state, {
      positionKey: blockPositionKeyOf(target),
      heldItem: 'stone',
    }))

    await harness.run()

    expect(await Effect.runPromise(harness.store.blockAt(target))).toBeUndefined()
    expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toContainEqual({
      _tag: 'Unsupported',
      action: 'PlaceBlock',
      reason: 'OwnerRegistrationUnavailable',
    })
    expect(await Effect.runPromise(drainBlockPlacementResults(harness.state))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
  })

  it('reports legacy key-only mining requests when the coordinator is unavailable', async () => {
    const target = blockPosition(BlockAxis(17), BlockAxis(64), BlockAxis(1))
    const harness = await Effect.runPromise(makeHarness({ blocks: [[target, Option.getOrThrow(blockIdOf('dirt'))]] }))
    await Effect.runPromise(Ref.update(harness.state.pendingBreaks, (pending) => [
      ...pending,
      blockPositionKeyOf(target),
    ]))

    await Effect.runPromise(harness.interactionsWithoutCommit.run(DeltaTimeSecs(0)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toContainEqual({
      _tag: 'Unsupported', action: 'MineBlock', reason: 'WorldCommitCoordinatorUnavailable',
    })
    expect(harness.commitCalls()).toBe(0)
  })

  it('records unregistered block ids in mining and placement reads and leaves the world unchanged', async () => {
    const unknownBlock = BlockId(65_535)
    const miningCell = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(1))
    const occupiedTarget = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(1))
    const torchTarget = blockPosition(BlockAxis(4), BlockAxis(64), BlockAxis(1))
    const torchSupport = blockPosition(BlockAxis(4), BlockAxis(63), BlockAxis(1))
    const caneTarget = blockPosition(BlockAxis(6), BlockAxis(64), BlockAxis(1))
    const caneSupport = blockPosition(BlockAxis(6), BlockAxis(63), BlockAxis(1))
    const caneNeighbour = blockPosition(BlockAxis(7), BlockAxis(63), BlockAxis(1))
    const cactusTarget = blockPosition(BlockAxis(9), BlockAxis(64), BlockAxis(1))
    const cactusSupport = blockPosition(BlockAxis(9), BlockAxis(63), BlockAxis(1))
    const cactusNeighbour = blockPosition(BlockAxis(10), BlockAxis(64), BlockAxis(1))
    const doorTarget = blockPosition(BlockAxis(12), BlockAxis(64), BlockAxis(1))
    const doorSupport = blockPosition(BlockAxis(12), BlockAxis(63), BlockAxis(1))
    const doorUpper = blockPosition(BlockAxis(12), BlockAxis(65), BlockAxis(1))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const sand = Option.getOrThrow(blockIdOf('sand'))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [
        [miningCell, stone],
        [occupiedTarget, stone],
        [torchSupport, stone],
        [caneSupport, sand],
        [caneNeighbour, stone],
        [cactusSupport, sand],
        [cactusNeighbour, stone],
        [doorSupport, stone],
        [doorUpper, stone],
      ],
      playerStorage: playerStorageWithItems([
        ['stone', 1],
        ['torch', 1],
        ['sugar_cane', 1],
        ['cactus', 1],
        ['door', 1],
      ]),
    }))

    await Promise.all([miningCell, occupiedTarget, torchSupport, caneNeighbour, cactusNeighbour, doorUpper]
      .map((cell) => Effect.runPromise(injectRawBlockId(harness.store.api, cell, unknownBlock))))

    await Effect.runPromise(requestBlockBreak(harness.state, miningCell, undefined, {
      dimension: DIMENSION,
      toolLocation: undefined,
    }))
    const placementRequests = [
      [occupiedTarget, 'stone'],
      [torchTarget, 'torch'],
      [caneTarget, 'sugar_cane'],
      [cactusTarget, 'cactus'],
      [doorTarget, 'door'],
    ] as const
    await Promise.all(
      placementRequests.map(([targetPosition, heldItem]) =>
        Effect.runPromise(requestBlockPlacement(harness.state, {
          positionKey: blockPositionKeyOf(targetPosition),
          heldItem,
        })),
      ),
    )

    await harness.run()

    const faults = await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))
    const faultFor = (source: 'Mining' | 'ItemUse', cell: BlockPosition) => ({
      _tag: 'EntityWorldDataFault',
      source,
      target: { _tag: 'Cell', cell },
      failure: { _tag: 'EntityWorldUnregisteredBlockId', cell, blockId: unknownBlock },
    })
    expect(faults).toEqual(expect.arrayContaining([
      faultFor('Mining', miningCell),
      faultFor('ItemUse', occupiedTarget),
      faultFor('ItemUse', torchSupport),
      faultFor('ItemUse', caneNeighbour),
      faultFor('ItemUse', cactusNeighbour),
      faultFor('ItemUse', doorUpper),
    ]))
    expect(await Effect.runPromise(harness.store.blockAt(miningCell))).toBe(unknownBlock)
    expect(await Effect.runPromise(harness.store.blockAt(occupiedTarget))).toBe(unknownBlock)
    expect(await Effect.runPromise(harness.store.blockAt(torchSupport))).toBe(unknownBlock)
    expect(await Effect.runPromise(harness.store.blockAt(caneNeighbour))).toBe(unknownBlock)
    expect(await Effect.runPromise(harness.store.blockAt(cactusNeighbour))).toBe(unknownBlock)
    expect(await Effect.runPromise(harness.store.blockAt(doorUpper))).toBe(unknownBlock)
    expect(harness.commitCalls()).toBe(0)
  })

  it('returns a typed fault when a door placement cannot decode its upper cell', async () => {
    const target = blockPosition(BlockAxis(12), BlockAxis(64), BlockAxis(1))
    const support = blockPosition(BlockAxis(12), BlockAxis(63), BlockAxis(1))
    const upper = blockPosition(BlockAxis(12), BlockAxis(65), BlockAxis(1))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const unknownBlock = BlockId(65_535)
    const store = await Effect.runPromise(makeTransactionalChunkStoreDouble(
      world([[support, stone], [upper, stone]]),
      ['0,0'],
    ))

    await Effect.runPromise(injectRawBlockId(store.api, upper, unknownBlock))

    const outcome = await Effect.runPromise(placeBlock(store.api, { position: target, heldItem: 'door' }))

    expect(outcome).toStrictEqual({
      _tag: 'WorldDataFault',
      failure: { _tag: 'EntityWorldUnregisteredBlockId', cell: upper, blockId: unknownBlock },
    })
    expect(await Effect.runPromise(store.blockAt(target))).toBeUndefined()
    expect(await Effect.runPromise(store.blockAt(upper))).toBe(unknownBlock)
    expect((await Effect.runPromise(store.calls)).writes).toBe(0)
  })

  it('keeps an unloaded cactus side blocked without treating it as a block id', async () => {
    const target = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(4))
    const cactus = Option.getOrThrow(blockIdOf('cactus'))
    const store = await Effect.runPromise(makeTransactionalChunkStoreDouble(world([]), ['0,0']))

    const refusal = await Effect.runPromise(cactusSidesObjection(store.api, cactus, target))

    expect(refusal).toStrictEqual({ _tag: 'SidesBlocked' })
    expect((await Effect.runPromise(store.calls)).reads).toBe(4)
  })

  it('leaves a door lower-half break alone when the upper cell is unreadable', async () => {
    const target = blockPosition(BlockAxis(4), BlockAxis(64), BlockAxis(4))
    const door = Option.getOrThrow(blockIdOf('door'))
    const store = await Effect.runPromise(makeTransactionalChunkStoreDouble(world([]), []))

    const upper = await Effect.runPromise(doorUpperBreakCell(store.api, door, target))

    expect(upper).toStrictEqual({ _tag: 'NoDoorAbove' })
    expect((await Effect.runPromise(store.calls)).reads).toBe(1)
    expect((await Effect.runPromise(store.calls)).writes).toBe(0)
  })

  it('reports an invalid sugar-cane support before reading water neighbors', async () => {
    const target = blockPosition(BlockAxis(6), BlockAxis(64), BlockAxis(1))
    const support = blockPosition(BlockAxis(6), BlockAxis(63), BlockAxis(1))
    const cane = Option.getOrThrow(blockIdOf('sugar_cane'))
    const unknownBlock = BlockId(65_535)
    const store = await Effect.runPromise(makeTransactionalChunkStoreDouble(world([]), ['0,0']))

    const refusal = await Effect.runPromise(sugarCaneWaterObjection(store.api, cane, target, {
      _tag: 'Block', block: unknownBlock,
    }))

    expect(refusal).toStrictEqual({
      _tag: 'WorldDataFault',
      failure: { _tag: 'EntityWorldUnregisteredBlockId', cell: support, blockId: unknownBlock },
    })
    expect((await Effect.runPromise(store.calls)).reads).toBe(0)
  })

  it('does not treat an unloaded sugar-cane neighbor as water', async () => {
    const target = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(4))
    const support = blockPosition(BlockAxis(0), BlockAxis(63), BlockAxis(4))
    const sand = Option.getOrThrow(blockIdOf('sand'))
    const cane = Option.getOrThrow(blockIdOf('sugar_cane'))
    const store = await Effect.runPromise(makeTransactionalChunkStoreDouble(world([[support, sand]]), ['0,0']))

    const refusal = await Effect.runPromise(sugarCaneWaterObjection(store.api, cane, target, { _tag: 'Block', block: sand }))

    expect(refusal).toStrictEqual({ _tag: 'NoAdjacentWater' })
    expect((await Effect.runPromise(store.calls)).reads).toBe(4)
  })

  it('reports a typed bone-meal failure when its observed block id is unregistered', async () => {
    const target = blockPosition(BlockAxis(5), BlockAxis(64), BlockAxis(1))
    const unknownBlock = BlockId(65_535)
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[target, Option.getOrThrow(blockIdOf('stone'))]],
      playerStorage: playerStorageWithItem('bone_meal', 1),
    }))
    await Effect.runPromise(injectRawBlockId(harness.store.api, target, unknownBlock))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    await Effect.runPromise(requestBoneMeal(harness.state, 'bone-meal-unregistered-target', target))

    await harness.run()

    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual({
      _tag: 'WorldDataFailure',
      source: 'ItemUse',
      operation: 'DecodeBlockType',
      position: target,
      reason: { _tag: 'BlockTypeDecodeFailed', position: target, block: unknownBlock, failure: { _tag: 'UnregisteredBlockId' } },
    })
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      action: 'ApplyBoneMeal',
      requestId: 'bone-meal-unregistered-target',
      success: false,
      consumedCount: 0,
      outcome: { _tag: 'WorldDataFailed', reason: { _tag: 'BlockTypeDecodeFailed', position: target, block: unknownBlock, failure: { _tag: 'UnregisteredBlockId' } } },
    }])
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).state).toStrictEqual(storageBefore.state)
    expect(harness.commitCalls()).toBe(0)
  })

  it('reports a typed bone-meal failure when the owner snapshot omits its requested block read', async () => {
    const target = blockPosition(BlockAxis(5), BlockAxis(64), BlockAxis(1))
    const wheat = Option.getOrThrow(blockIdOf('wheat_crop'))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[target, wheat]],
      playerStorage: playerStorageWithItem('bone_meal', 1),
    }))
    await Effect.runPromise(requestBoneMeal(harness.state, 'bone-meal-missing-read', target))
    const interactions = harness.interactionsWithCoordinator(
      coordinatorWithOmittedWorldReads(harness.coordinator),
    )

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual({
      _tag: 'WorldDataFailure',
      source: 'ItemUse',
      operation: 'ReadBlock',
      position: target,
      reason: { _tag: 'MissingBlockReadResult', position: target },
    })
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      action: 'ApplyBoneMeal',
      requestId: 'bone-meal-missing-read',
      success: false,
      consumedCount: 0,
      outcome: { _tag: 'WorldDataFailed', reason: { _tag: 'MissingBlockReadResult', position: target } },
    }])
    expect(harness.commitCalls()).toBe(0)
  })

  it('records an invalid item-use position and continues with the next queued request', async () => {
    const validTarget = blockPosition(BlockAxis(5), BlockAxis(64), BlockAxis(1))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [[validTarget, stone]],
      playerStorage: playerStorageWithItem('bone_meal', 1),
    }))
    await Effect.runPromise(requestBoneMeal(harness.state, 'invalid-position', validTarget))
    await Effect.runPromise(requestBoneMeal(harness.state, 'after-invalid-position', validTarget))
    await Effect.runPromise(Ref.update(harness.state.pendingItemUses, (requests) => requests.map((request) =>
      request.requestId === 'invalid-position' && 'positionKey' in request
        ? { ...request, positionKey: 'malformed-position-key' as typeof request.positionKey }
        : request,
    )))

    await harness.run()

    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual({
      _tag: 'GameplayRequestFault',
      source: 'ItemUse',
      requestId: 'invalid-position',
      reason: 'InvalidBlockPositionKey',
    })
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      action: 'ApplyBoneMeal',
      requestId: 'after-invalid-position',
      success: false,
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
  })

  const farmingActions: ReadonlyArray<'TillSoil' | 'PlantPotato'> = ['TillSoil', 'PlantPotato']
  const unavailableCells: ReadonlyArray<'lower' | 'upper'> = ['lower', 'upper']
  for (const action of farmingActions) {
    for (const unavailableCell of unavailableCells) {
      it(`requeues ${action} when the host reports its ${unavailableCell} cell as unloaded`, async () => {
        const lower = blockPosition(BlockAxis(5), BlockAxis(64), BlockAxis(1))
        const upper = blockPosition(BlockAxis(5), BlockAxis(65), BlockAxis(1))
        const groundBlock = Option.getOrThrow(blockIdOf(action === 'TillSoil' ? 'dirt' : 'farmland'))
        const harness = await Effect.runPromise(makeHarness({
          blocks: [[lower, groundBlock]],
          playerStorage: playerStorageWithItems([['iron_hoe', 1], ['potato', 1]]),
        }))
        const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
          GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema,
        ))
        const cropsBefore = await Effect.runPromise(harness.coordinator.snapshot(
          GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema,
        ))
        const requestId = `${action}-${unavailableCell}-unloaded`
        if (action === 'TillSoil') {
          await Effect.runPromise(requestSoilTill(harness.state, requestId, lower, 'iron_hoe'))
        } else {
          await Effect.runPromise(requestPotatoPlanting(harness.state, requestId, lower))
        }
        const interactions = harness.interactionsWithCoordinator(coordinatorWithUnloadedRead(
          harness.coordinator, unavailableCell === 'lower' ? lower : upper,
        ))

        await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

        expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
        expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toStrictEqual([])
        expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toMatchObject([{ action, requestId }])
        expect(await Effect.runPromise(harness.coordinator.snapshot(
          GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema,
        ))).toStrictEqual(storageBefore)
        expect(await Effect.runPromise(harness.coordinator.snapshot(
          GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema,
        ))).toStrictEqual(cropsBefore)
        expect(await Effect.runPromise(harness.store.blockAt(lower))).toBe(groundBlock)
        expect(await Effect.runPromise(harness.store.blockAt(upper))).toBeUndefined()
        expect(harness.commitCalls()).toBe(0)
      })
    }
  }

  it('requeues bone meal when its target chunk is not loaded', async () => {
    const target = blockPosition(BlockAxis(16), BlockAxis(64), BlockAxis(1))
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('bone_meal', 1),
      loadedChunks: ['0,0'],
    }))
    await Effect.runPromise(requestBoneMeal(harness.state, 'bone-meal-unloaded-target', target))

    await harness.run()

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toMatchObject([{
      action: 'ApplyBoneMeal',
      requestId: 'bone-meal-unloaded-target',
    }])
    expect(harness.commitCalls()).toBe(0)
  })

  it('returns a named refusal when the bone-meal target is outside the world', async () => {
    const target = blockPosition(BlockAxis(5), BlockAxis(320), BlockAxis(1))
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('bone_meal', 1),
    }))
    await Effect.runPromise(requestBoneMeal(harness.state, 'bone-meal-out-of-world', target))
    const interactions = harness.interactionsWithCoordinator(
      coordinatorWithOutOfWorldRead(harness.coordinator, target),
    )

    await Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))

    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([{
      action: 'ApplyBoneMeal',
      requestId: 'bone-meal-out-of-world',
      success: false,
      consumedCount: 0,
      outcome: { _tag: 'OutOfWorld', position: target },
    }])
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
  })

  it('places at the lowest writable Y and tracks its lower neighbor', async () => {
    const target = blockPosition(BlockAxis(1), BlockAxis(0), BlockAxis(1))
    const below = blockPosition(BlockAxis(1), BlockAxis(-1), BlockAxis(1))
    const harness = await Effect.runPromise(makeHarness({
      playerStorage: playerStorageWithItem('stone', 1),
    }))
    await Effect.runPromise(requestBlockPlacement(harness.state, {
      positionKey: blockPositionKeyOf(target),
      heldItem: 'stone',
    }))

    await harness.run()

    expect(await Effect.runPromise(harness.store.blockAt(target))).toBe(Option.getOrThrow(blockIdOf('stone')))
    expect(harness.lastRequest()?.blockWrite?.edits[0]?.position.y).toBe(0)
    expect(await Effect.runPromise(Ref.get(harness.state.fallingBlocks))).toStrictEqual({
      pending: new Set([blockPositionKeyOf(below)]),
    })
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(1)
  })

  it('records dropped-item candidate failures at the largest valid simulation tick', async () => {
    const minePosition = blockPosition(BlockAxis(15), BlockAxis(64), BlockAxis(1))
    const harvestPosition = blockPosition(BlockAxis(9), BlockAxis(64), BlockAxis(1))
    const dirt = Option.getOrThrow(blockIdOf('dirt'))
    const potatoCrop = Option.getOrThrow(blockIdOf('potato_crop'))
    const mining = await Effect.runPromise(makeHarness({
      blocks: [[minePosition, dirt]],
      playerStorage: fullPlayerStorage(),
    }))
    const harvesting = await Effect.runPromise(makeHarness({
      blocks: [[harvestPosition, potatoCrop]],
      crops: { crops: [{ dimension: DIMENSION, position: harvestPosition, crop: 'potato_crop', growthSecs: POTATO_MATURITY_SECS }] },
      playerStorage: fullPlayerStorage(),
    }))
    await Promise.all([
      Effect.runPromise(Ref.set(mining.state.tickCount, Number.MAX_SAFE_INTEGER)),
      Effect.runPromise(Ref.set(harvesting.state.tickCount, Number.MAX_SAFE_INTEGER)),
      Effect.runPromise(requestBlockBreak(mining.state, minePosition, undefined, {
        dimension: DIMENSION,
        toolLocation: undefined,
      })),
      Effect.runPromise(requestPotatoHarvest(harvesting.state, 'harvest-max-safe-tick', harvestPosition, 0.5)),
    ])
    await Promise.all([mining.run(), harvesting.run()])

    expect(await Effect.runPromise(Ref.get(mining.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'CandidateBuild', subject: 'Mining',
      error: { _tag: 'SchemaError' },
    }])
    expect(await Effect.runPromise(Ref.get(harvesting.state.operationFailures))).toMatchObject([{
      _tag: 'Failed', operation: 'CandidateBuild', subject: 'ItemUse',
      error: { _tag: 'SchemaError' },
    }])
    expect(await Effect.runPromise(mining.store.blockAt(minePosition))).toBe(dirt)
    expect(await Effect.runPromise(harvesting.store.blockAt(harvestPosition))).toBe(potatoCrop)
    expect(mining.commitCalls()).toBe(0)
    expect(harvesting.commitCalls()).toBe(0)
  })

  it('faults invalid crop rolls at registration and stage while harvesting boundary rolls', async () => {
    const boundaryLow = blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1))
    const boundaryHigh = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(1))
    const invalidNegative = blockPosition(BlockAxis(3), BlockAxis(64), BlockAxis(1))
    const invalidOne = blockPosition(BlockAxis(4), BlockAxis(64), BlockAxis(1))
    const invalidNaN = blockPosition(BlockAxis(5), BlockAxis(64), BlockAxis(1))
    const injectedInvalid = blockPosition(BlockAxis(6), BlockAxis(64), BlockAxis(1))
    const potatoCrop = Option.getOrThrow(blockIdOf('potato_crop'))
    const cropState = (cropPosition: BlockPosition) => ({
      dimension: DIMENSION,
      position: cropPosition,
      crop: 'potato_crop' as const,
      growthSecs: POTATO_MATURITY_SECS,
    })
    const harness = await Effect.runPromise(makeHarness({
      blocks: [boundaryLow, boundaryHigh, invalidNegative, invalidOne, invalidNaN, injectedInvalid]
        .map((cropPosition) => [cropPosition, potatoCrop] as const),
      crops: { crops: [boundaryLow, boundaryHigh, invalidNegative, invalidOne, invalidNaN, injectedInvalid].map(cropState) },
      playerStorage: playerStorageWithItem('potato', 1),
    }))

    await Effect.runPromise(requestPotatoHarvest(harness.state, 'crop-roll-low-boundary', boundaryLow, 0))
    await Effect.runPromise(requestPotatoHarvest(
      harness.state,
      'crop-roll-high-boundary',
      boundaryHigh,
      1 - Number.EPSILON,
    ))
    await Effect.runPromise(requestPotatoHarvest(
      harness.state,
      'crop-roll-negative-outside',
      invalidNegative,
      -Number.EPSILON,
    ))
    await Effect.runPromise(requestPotatoHarvest(harness.state, 'crop-roll-one-outside', invalidOne, 1))
    await Effect.runPromise(requestPotatoHarvest(harness.state, 'crop-roll-nan', invalidNaN, Number.NaN))
    await Effect.runPromise(requestPotatoHarvest(harness.state, 'crop-roll-nan', invalidNaN, Number.NaN))
    await Effect.runPromise(Ref.update(harness.state.pendingItemUses, (pending) => [
      ...pending,
      {
        action: 'HarvestPotato' as const,
        requestId: 'crop-roll-stage-injected',
        positionKey: blockPositionKeyOf(injectedInvalid),
        roll: Number.POSITIVE_INFINITY,
      },
    ]))

    await harness.run()

    const faults = await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))
    expect(faults).toEqual(
      expect.arrayContaining([
        { _tag: 'GameplayRequestFault', source: 'ItemUse', requestId: 'crop-roll-negative-outside', reason: 'InvalidCropRoll' },
        { _tag: 'GameplayRequestFault', source: 'ItemUse', requestId: 'crop-roll-one-outside', reason: 'InvalidCropRoll' },
        { _tag: 'GameplayRequestFault', source: 'ItemUse', requestId: 'crop-roll-nan', reason: 'InvalidCropRoll' },
        { _tag: 'GameplayRequestFault', source: 'ItemUse', requestId: 'crop-roll-stage-injected', reason: 'InvalidCropRoll' },
      ]),
    )
    expect(faults.filter((fault) =>
      fault._tag === 'GameplayRequestFault' && fault.requestId === 'crop-roll-nan',
    )).toHaveLength(1)
    expect(await Effect.runPromise(drainItemUseResults(harness.state))).toMatchObject([
      {
        action: 'HarvestPotato',
        requestId: 'crop-roll-low-boundary',
        success: true,
        outcome: { _tag: 'drops', drops: [{ item: 'potato', count: 2 }] },
      },
      {
        action: 'HarvestPotato',
        requestId: 'crop-roll-high-boundary',
        success: true,
        outcome: { _tag: 'drops', drops: [{ item: 'potato', count: 5 }] },
      },
    ])
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_CROPS_OWNER_ID,
      CropSnapshotSchema,
    ))).state.crops.map(({ position: cropPosition }) => cropPosition)).toStrictEqual([
      invalidNegative,
      invalidOne,
      invalidNaN,
      injectedInvalid,
    ])
    expect(harness.commitCalls()).toBe(2)
  })

  it('faults invalid mining loot contexts and continues with valid and unrelated breaks', async () => {
    const invalidUndefined = blockPosition(BlockAxis(6), BlockAxis(64), BlockAxis(1))
    const invalidNaN = blockPosition(BlockAxis(7), BlockAxis(64), BlockAxis(1))
    const invalidNegative = blockPosition(BlockAxis(8), BlockAxis(64), BlockAxis(1))
    const invalidFraction = blockPosition(BlockAxis(9), BlockAxis(64), BlockAxis(1))
    const invalidUnsafe = blockPosition(BlockAxis(10), BlockAxis(64), BlockAxis(1))
    const invalidShape = blockPosition(BlockAxis(11), BlockAxis(64), BlockAxis(1))
    const validBoundary = blockPosition(BlockAxis(12), BlockAxis(64), BlockAxis(1))
    const validUpper = blockPosition(BlockAxis(13), BlockAxis(64), BlockAxis(1))
    const injectedInvalid = blockPosition(BlockAxis(14), BlockAxis(64), BlockAxis(1))
    const invalidOverflow = blockPosition(BlockAxis(15), BlockAxis(64), BlockAxis(1))
    const dirt = Option.getOrThrow(blockIdOf('dirt'))
    const harness = await Effect.runPromise(makeHarness({
      blocks: [
        invalidUndefined,
        invalidNaN,
        invalidNegative,
        invalidFraction,
        invalidUnsafe,
        invalidShape,
        validBoundary,
        validUpper,
        injectedInvalid,
        invalidOverflow,
      ]
        .map((miningPosition) => [miningPosition, dirt] as const),
    }))
    const malformedFortune = (value: unknown) => {
      const context = {}
      Object.defineProperty(context, 'fortuneLevel', { value, enumerable: true })
      return context
    }
    const explicitUndefinedFortune = malformedFortune(undefined)

    await Effect.runPromise(requestBlockBreak(harness.state, invalidUndefined, explicitUndefinedFortune))
    await Effect.runPromise(requestBlockBreak(harness.state, invalidUndefined, explicitUndefinedFortune))
    await Effect.runPromise(requestBlockBreak(harness.state, invalidNaN, malformedFortune(Number.NaN)))
    await Effect.runPromise(requestBlockBreak(harness.state, invalidNegative, malformedFortune(-1)))
    await Effect.runPromise(requestBlockBreak(harness.state, invalidFraction, malformedFortune(1.5)))
    await Effect.runPromise(requestBlockBreak(harness.state, invalidUnsafe, malformedFortune(Number.MAX_SAFE_INTEGER + 1)))
    await Effect.runPromise(requestBlockBreak(harness.state, invalidShape, null as never))
    await Effect.runPromise(requestBlockBreak(harness.state, invalidOverflow, malformedFortune(256)))
    await Effect.runPromise(requestBlockBreak(harness.state, validBoundary, { fortuneLevel: EnchantmentLevel(0) }))
    await Effect.runPromise(requestBlockBreak(harness.state, validUpper, {
      fortuneLevel: EnchantmentLevel(255),
    }))

    expect(await Effect.runPromise(Ref.get(harness.state.pendingBreaks))).toStrictEqual([
      blockPositionKeyOf(validBoundary),
      blockPositionKeyOf(validUpper),
    ])

    await Effect.runPromise(Ref.set(harness.state.heldTool, malformedFortune(1.5)))
    await Effect.runPromise(Ref.update(harness.state.pendingBreaks, (pending) => [
      ...pending,
      blockPositionKeyOf(injectedInvalid),
    ]))
    await harness.run()

    const faults = await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))
    expect(faults).toEqual(
      expect.arrayContaining([
        {
          _tag: 'GameplayRequestFault',
          source: 'Mining',
          requestId: blockPositionKeyOf(invalidUndefined),
          reason: 'InvalidBlockLootFortuneLevel',
        },
        {
          _tag: 'GameplayRequestFault',
          source: 'Mining',
          requestId: blockPositionKeyOf(invalidNaN),
          reason: 'InvalidBlockLootFortuneLevel',
        },
        ...[invalidNegative, invalidFraction, invalidUnsafe, invalidOverflow].map((miningPosition) => ({
          _tag: 'GameplayRequestFault',
          source: 'Mining',
          requestId: blockPositionKeyOf(miningPosition),
          reason: 'InvalidBlockLootFortuneLevel',
        })),
        {
          _tag: 'GameplayRequestFault',
          source: 'Mining',
          requestId: blockPositionKeyOf(invalidShape),
          reason: 'InvalidBlockLootContext',
        },
        {
          _tag: 'GameplayRequestFault',
          source: 'Mining',
          requestId: blockPositionKeyOf(injectedInvalid),
          reason: 'InvalidBlockLootFortuneLevel',
        },
      ]),
    )
    expect(faults.filter((fault) =>
      fault._tag === 'GameplayRequestFault' && fault.requestId === blockPositionKeyOf(invalidUndefined),
    )).toHaveLength(1)
    expect(await Effect.runPromise(harness.store.blockAt(validBoundary))).toBeUndefined()
    expect(await Effect.runPromise(harness.store.blockAt(validUpper))).toBeUndefined()
    expect(await Effect.runPromise(harness.store.blockAt(invalidUndefined))).toBe(dirt)
    expect(await Effect.runPromise(harness.store.blockAt(invalidNaN))).toBe(dirt)
    expect(await Effect.runPromise(harness.store.blockAt(invalidNegative))).toBe(dirt)
    expect(await Effect.runPromise(harness.store.blockAt(invalidFraction))).toBe(dirt)
    expect(await Effect.runPromise(harness.store.blockAt(invalidUnsafe))).toBe(dirt)
    expect(await Effect.runPromise(harness.store.blockAt(invalidOverflow))).toBe(dirt)
    expect(await Effect.runPromise(harness.store.blockAt(invalidShape))).toBe(dirt)
    expect(await Effect.runPromise(harness.store.blockAt(injectedInvalid))).toBe(dirt)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingBreaks))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(2)
  })

  it('faults invalid bow charge and Power requests at registration and stage', async () => {
    // A creative shot still needs a bow in the named slot.
    const harness = await Effect.runPromise(makeHarness({ playerStorage: playerStorageWithBow() }))
    const shot = {
      origin: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      dirX: 0,
      dirY: 0,
      dirZ: 1,
      inventory: { mode: 'creative' as const, slotIndex: 0 },
    }
    await Effect.runPromise(requestBowShot(harness.state, 'bow-charge-nan', {
      ...shot,
      chargeSecs: Number.NaN,
    }))
    await Effect.runPromise(requestBowShot(harness.state, 'bow-charge-nan', {
      ...shot,
      chargeSecs: Number.NaN,
    }))
    await Effect.runPromise(requestBowShot(harness.state, 'bow-charge-negative', {
      ...shot,
      chargeSecs: -Number.EPSILON,
    }))
    const explicitUndefinedPower = { ...shot, chargeSecs: BOW_MIN_CHARGE_SECS }
    Object.defineProperty(explicitUndefinedPower, 'powerLevel', { value: undefined, enumerable: true })
    await Effect.runPromise(requestBowShot(harness.state, 'bow-power-undefined', explicitUndefinedPower))
    await Effect.runPromise(requestBowShot(harness.state, 'bow-power-fraction', {
      ...shot,
      chargeSecs: BOW_MIN_CHARGE_SECS,
      powerLevel: 1.5,
    }))
    await Effect.runPromise(requestBowShot(harness.state, 'bow-power-overflow', {
      ...shot,
      chargeSecs: BOW_MIN_CHARGE_SECS,
      powerLevel: 256,
    }))
    await Effect.runPromise(requestBowShot(harness.state, 'bow-valid-boundary', {
      ...shot,
      chargeSecs: BOW_MIN_CHARGE_SECS,
      powerLevel: 0,
    }))

    const stageInvalidCharge = {
      ...shot,
      requestId: 'bow-charge-stage-injected',
      chargeSecs: Number.POSITIVE_INFINITY,
    }
    const stageInvalidPower = {
      ...shot,
      requestId: 'bow-power-stage-injected',
      chargeSecs: BOW_MIN_CHARGE_SECS,
    }
    Object.defineProperty(stageInvalidPower, 'powerLevel', { value: undefined, enumerable: true })
    await Effect.runPromise(Ref.update(harness.state.pendingBowShots, (pending) => [
      ...pending,
      stageInvalidCharge,
      stageInvalidPower,
      { ...shot, requestId: 'bow-power-stage-overflow', chargeSecs: BOW_MIN_CHARGE_SECS, powerLevel: 256 },
    ]))
    await harness.run()

    const faults = await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))
    expect(faults).toEqual(
      expect.arrayContaining([
        { _tag: 'GameplayRequestFault', source: 'ItemUse', requestId: 'bow-charge-nan', reason: 'InvalidBowChargeSecs' },
        { _tag: 'GameplayRequestFault', source: 'ItemUse', requestId: 'bow-charge-negative', reason: 'InvalidBowChargeSecs' },
        { _tag: 'GameplayRequestFault', source: 'ItemUse', requestId: 'bow-power-undefined', reason: 'InvalidBowPowerLevel' },
        { _tag: 'GameplayRequestFault', source: 'ItemUse', requestId: 'bow-power-fraction', reason: 'InvalidBowPowerLevel' },
        { _tag: 'GameplayRequestFault', source: 'ItemUse', requestId: 'bow-charge-stage-injected', reason: 'InvalidBowChargeSecs' },
        { _tag: 'GameplayRequestFault', source: 'ItemUse', requestId: 'bow-power-stage-injected', reason: 'InvalidBowPowerLevel' },
        { _tag: 'GameplayRequestFault', source: 'ItemUse', requestId: 'bow-power-overflow', reason: 'InvalidBowPowerLevel' },
        { _tag: 'GameplayRequestFault', source: 'ItemUse', requestId: 'bow-power-stage-overflow', reason: 'InvalidBowPowerLevel' },
      ]),
    )
    expect(faults.filter((fault) =>
      fault._tag === 'GameplayRequestFault' && fault.requestId === 'bow-charge-nan',
    )).toHaveLength(1)
    expect(await Effect.runPromise(drainBowShotResults(harness.state))).toStrictEqual([{
      requestId: 'bow-valid-boundary',
      success: true,
      outcome: 'Fired',
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingBowShots))).toStrictEqual([])
    expect(harness.commitCalls()).toBe(0)
  })
})
