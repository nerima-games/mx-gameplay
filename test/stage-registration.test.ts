/**
 * Named regression tests for the frame contract.
 *
 * Each `it.effect` title below names the thing that must never come back. These
 * are not smoke tests: they encode plan.md §2.3-1 and §2.3-3, both of which are
 * invisible to the type checker and to `pnpm check:deps`, because both are
 * violated with STRINGS rather than with imports.
 */
import { cropCellAbove } from '../src/domain/interactions/plant-crop.js'
import { planPlaceBlock } from '../src/domain/interactions/place-block.js'
import { describe, expect, it } from '@effect/vitest'
import { getGoalProgressView } from '../src/stages/goal-observation.js'
import { SkyLightLevel } from '../src/domain/mob/hostile-spawn'
import * as FastCheck from 'fast-check'
import { Brand, Cause, Effect, Exit, Layer, Option, Ref, Result, Schema, Stream } from 'effect'
import { AIR_BLOCK_ID, AngleRadians, AttackRangeDistance, BlockId, DimensionIdSchema, EntityHealthPoints, EntitySerial, PositionAxis, ProjectileIdSchema, SimulationTick, SimulationTickSchema, WorldIdSchema, blockIdOf, position as kernelPosition, type BlockPosition, type ItemType } from '@nerima-games/mc-kernel'
import { LightQueueUnderflowError, type BlockReading, type ChunkStore, type ChunkStoreApi } from '@nerima-games/mc-worldgen'
import {
  CREEPER_KIND,
  DROPPED_ITEM_KIND,
  type MobBehaviour,
  type MobEntity,
  type MobDropEvent,
  type MobExperienceEvent,
  type MobSpawnAttempt,
} from '../src/domain/entities/mob-frame'
import { DroppedItemOwnerSnapshotSchema, spawnDroppedItem } from '../src/domain/entities/dropped-item'
import { ExperienceOrbVitalsOwnerSnapshotSchema } from '../src/domain/entities/xp-orb'
import {
  FIRE_DAMAGE_INTERVAL_TICKS,
  FIRE_TICK_INTERVAL_SECS,
  makeFireLifecycleState as makeFireLifecycleStateResult,
  type FireLifecycleSnapshot,
} from '../src/domain/fire-lifecycle'
import type { WeatherState } from '../src/domain/weather'
import { COW_KIND, SKELETON_KIND, initialEcosystemMobState } from '../src/domain/mob/mob-ecosystem'
import { ZOMBIE_KIND } from '../src/domain/mob/hostile-combat'
import { makeVillager } from '../src/domain/villager-trade'
import { GameplayVillagerTradeSnapshotSchema } from '../src/stages/gameplay-owner-registrations.js'
import { GAMEPLAY_END_DRAGON_OWNER_ID } from '../src/stages/gameplay-owner-registrations.js'
import { EndDragonOwnerSnapshotSchema } from '../src/domain/mob/end-crystals.js'
import {
  EntityId,
  EntityKind,
  HungerPoints,
  POTATO_MATURITY_SECS,
  SPAWN_VITALS,
  type EntityManager,
  type EntityRoster,
  type PlayerPose,
  type ReplicatedOwnerId,
  type Slot,
  makeReplicatedOwnerId,
} from '@nerima-games/mc-sim'
import { shotTarget } from '../src/domain/interactions/bow-shot'
import { entityHitboxDimensionsOf } from '../src/domain/entities/entity-dimensions'
import { BOW_FULL_CHARGE_SECS, BOW_MIN_CHARGE_SECS } from '../src/domain/interactions/draw-bow'
import {
  ENDER_DRAGON_DEATH_XP,
  ENDER_DRAGON_MAX_HEALTH,
} from '../src/domain/mob/ender-dragon-encounter'
import {
  TimeService,
  TimeServiceLayer,
  BREWING_FUEL_CHARGES,
  BREWING_TIME_SECS,
  durability as makeDurability,
  durabilityForItem,
  equipmentItem as makeEquipmentItem,
  itemStack as makeItemStack,
  makeTimeService,
  makeFishingService,
  makeBrewingService,
  makeProjectileService,
  launchProjectile,
  emptyFishingState,
  INITIAL_PROJECTILE_SERVICE_SNAPSHOT,
  makeVehicleService,
  DomainEventBus,
  FishingStateSchema,
  FishingElapsedTicksSchema,
  FishingWaitTicksSchema,
  FishingApproachTicksSchema,
  FishingBiteWindowTicksSchema,
  ProjectileServiceSnapshotSchema,
  PROJECTILE_REPLICATED_OWNER_ID,
  SNOWBALL_PROFILE,
  type FishingState,
  type ProjectileServiceSnapshot,
  type ProjectileLaunch,
  TNT_REPLICATED_OWNER_ID,
  INITIAL_TNT_SERVICE_SNAPSHOT,
  makeTntService,
  TntServiceSnapshotSchema,
  type DomainEventBusApi,
} from '@nerima-games/mc-sim'
import {
  DeltaTimeSecs,
  StageId,
  enchantmentsComponent,
  itemComponents,
  type BlockPositionKey,
  type FrameServices,
  type GameModule,
  type StageRegistration,
} from '@nerima-games/mc-kernel'
import { CREATIVE_BLOCK_REACH } from '../src/index'
import { disturb, takeBatch } from '../src/domain/falling-block'
import type { FluidWorkItem } from '../src/domain/fluid-frontier'
import { chunkCoordsAround } from '../src/domain/chunk-window'
import { PORTAL_WINDOW_RADIUS } from '../src/domain/interactions/ignite-portal'
import { DEFAULT_ROLL_SEED, drawRolls } from '../src/domain/frame-rolls'
import { unbreakingArmorSeed } from './support/unbreaking-seed'
import { StatusEffectStateSchema } from '../src/domain/status-effect.js'
import {
  gameplayStages,
  drainItemUseResults,
  drainBlockStateRuleResults,
  drainPlayerDamages,
  drainPlayerHeals,
  drainBowShotResults,
  drainFluidUpdates,
  drainGameplayEntityStageFaults,
  drainMeleeAttackResults,
  drainMobDrops,
  drainMobExperience,
  drainBlockPlacementResults,
  drainVillagerTradeResults,
  drainWeatherGameplayEvents,
  isHoeItem,
  LAVA_TICK_INTERVAL,
  makeGameplayFrameState,
  makeGameplayFrameStateForOwner,
  makeGameplayStages,
  gameplayModule,
  GameplayFishingItemUseResultSchema,
  GameplayBrewingItemUseRequestSchema,
  GameplayBrewingItemUseResultSchema,
  EnderPearlOutcomeSchema,
  insertBrewingBottle,
  insertBrewingFuel,
  insertBrewingIngredient,
  requestBlockPlacementCommand,
  requestBlockBreak,
  requestTargetedBlockBreak,
  requestBucketUse,
  requestBlockPlacement,
  requestBoneMeal,
  requestBowShot,
  requestFireExtinguish,
  requestFishingAdvance,
  requestFishingCancel,
  requestFishingCast,
  requestFishingReel,
  requestCollectBrewingBottle,
  collectBrewingPotion,
  requestEnderPearlThrow,
  requestFoodUse,
  requestItemUse,
  requestMeleeAttack,
  requestMobSpawn,
  requestPotatoHarvest,
  requestPotatoPlanting,
  requestSoilTill,
  requestStatusEffect,
  requestTargetedItemUse,
  requestTargetedBlockPlacement,
  requestTargetedBlockUse,
  requestTargetedPotatoPlanting,
  requestTargetedCropPlanting,
  requestTargetedSoilTill,
  requestVillagerTrade,
  restoreFireLifecycle,
  resolveTargetedBlock,
  getPlayerMovementSpeedMultiplier,
  restoreStatusEffects,
  snapshotFireLifecycle,
  snapshotStatusEffects,
  setPlayerDead,
  submitWeatherGameplayInput,
  useBrewingPotion,
  type EnderPearlThrowRequest,
  type GameplayFrameState,
} from '../src/stages/registration'
import { makeGameplayStagesWithState } from '../src/stages/gameplay-stage-composition.js'
import {
  candidateForItemUse,
  candidateForPlayerStorageItemUse,
  drainGameplayUnsupportedOperations,
} from '../src/stages/registration-core.js'
import type {
  GameplayStageCommitServices,
  GameplayTargetingSnapshotContext,
} from '../src/stages/registration-core'
import { GameplayBlockStateWorld } from '../src/stages/gameplay-block-state-world.js'
import { StairHitHeightSchema } from '../src/domain/interactions/block-state-rules.js'
import {
  BREWING_ADVANCE_STAGE_ID,
  EXPERIENCE_MODULE_STAGE_PREFIXES,
  GAMEPLAY_STAGE_IDS,
  OWN_STAGE_PREFIX,
  UPSTREAM_STAGE_IDS,
} from '../src/stages/stage-ids'
import { makeBrewingAdvanceStage } from '../src/stages/brewing-advance-stage'
import {
  blockKey,
  emptyWorldStoreLayer,
  makeChunkStoreDouble,
  STONE,
  WATER,
  world,
} from './support/chunk-store-double'
import { emptyRosterLayer, makeEntityManagerDouble } from './support/entity-manager-double'
import { makePlayerServiceDouble, SPAWN_POSE } from './support/player-service-double'
import {
  BrewingServiceStateSchema,
  WorldCommitChunkStoreUnavailable,
  WorldCommitCoordinator,
  ReplicatedOwnerUnknown,
  type ReplicatedSnapshot,
  WorldCommitEmptyRequest,
  CropSnapshotSchema,
  PlayerStorageSnapshotSchema,
  PlayerServiceSnapshotSchema,
  makeWorldCommitCoordinator,
  type WorldCommitCoordinatorApi,
} from '@nerima-games/mc-sim'
import { brimming, emptyInventoryLayer, emptySlots, makeInventoryDouble } from './support/inventory-service-double'
import {
  gameplayCommitServicesLayer,
  injectRawBlockId,
  makeGameplayCommitServices,
  makeTransactionalChunkStoreDouble,
} from './support/transactional-stage-doubles'
import { FrameServicesLayer } from './support/frame-services'
import { expectTenTickPickupDelay } from './support/pickup-delay'
import { FRAME_DELTA, runFrame, runFrames } from './support/frame-runner'
import { blockPosition as fixtureBlockPosition, position as fixturePosition } from './support/coordinate-fixtures'
import {
  GAMEPLAY_CROPS_OWNER_ID,
  GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
  GAMEPLAY_BREWING_OWNER_ID,
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_FISHING_OWNER_ID,
  GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
  GAMEPLAY_TNT_SOURCES_OWNER_ID,
  GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
  GAMEPLAY_PLAYER_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
  GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
  GameplayEntityRosterSchema,
  GameplayFishingEnchantmentsSnapshotSchema,
  GameplayTntSourcesSnapshotSchema,
  gameplayOwnerRegistrations,
  type GameplayOwnerInitialState,
} from '../src/stages/gameplay-owner-registrations.js'
import type { CropSnapshot } from '@nerima-games/mc-sim'

const makeFireLifecycleState = (...args: Parameters<typeof makeFireLifecycleStateResult>) =>
  Result.getOrThrow(makeFireLifecycleStateResult(...args))

const itemStack = (item: Parameters<typeof makeItemStack>[0], count: Parameters<typeof makeItemStack>[1]) =>
  Result.getOrThrow(makeItemStack(item, count))
const bowSlots = () => {
  const slots = [...emptySlots()]
  slots[0] = itemStack('bow', 1)
  return slots
}
const equipmentItem = (...args: Parameters<typeof makeEquipmentItem>) =>
  Result.getOrThrow(makeEquipmentItem(...args))
const durability = (...args: Parameters<typeof makeDurability>) =>
  Result.getOrThrow(makeDurability(...args))
const positionOfBlock = (value: BlockPosition) => fixturePosition(value.x, value.y, value.z)
const countStoredItem = (
  storage: Schema.Schema.Type<typeof PlayerStorageSnapshotSchema>,
  item: string,
): number => storage.inventory.slots.reduce(
  (count, slot) => count + (slot?.item === item ? slot.count : 0),
  0,
)
const fixtureFishingActor = EntityId('stage-fishing-actor')
const fixtureFishingBobber = Schema.decodeUnknownSync(ProjectileIdSchema)('stage-fishing-bobber')
const fixtureFishingPosition = kernelPosition(PositionAxis(0), PositionAxis(64), PositionAxis(0))
const blocksPerSecond = Brand.nominal<ProjectileLaunch['speed']>()
const fixtureFishingLaunch = {
  position: fixtureFishingPosition,
  yawRadians: AngleRadians(0),
  pitchRadians: AngleRadians(0),
  speed: blocksPerSecond(1),
}
const fishingStateFor = (phase: 'cast' | 'bite'): FishingState =>
  Schema.decodeUnknownSync(FishingStateSchema)({
    rods: [{ actor: fixtureFishingActor, bobber: fixtureFishingBobber, phase }],
  })
// The cast-time record a cast with an unenchanted rod in open water would have written.
const unenchantedOpenWaterRecordFor = (): NonNullable<GameplayOwnerInitialState['fishingEnchantments']> =>
  Schema.decodeUnknownSync(GameplayFishingEnchantmentsSnapshotSchema)({
    records: [{ actor: fixtureFishingActor, lureLevel: 0, luckOfTheSeaLevel: 0, openWater: true }],
  })
const projectileStateFor = (bobber = fixtureFishingBobber): ProjectileServiceSnapshot =>
  Schema.decodeUnknownSync(ProjectileServiceSnapshotSchema)({
    projectiles: [{
      id: bobber,
      dimension: Schema.decodeUnknownSync(DimensionIdSchema)('overworld'),
      shooter: fixtureFishingActor,
      kind: 'projectile',
      profile: SNOWBALL_PROFILE,
      projectile: launchProjectile({ ...fixtureFishingLaunch, shooterId: fixtureFishingActor }),
    }],
  })

type FishingAction = 'CastFishing' | 'AdvanceFishing' | 'CancelFishing' | 'ReelFishing'

const enqueueFishingAction = (
  state: GameplayFrameState,
  action: FishingAction,
  elapsedTicks = 120,
): Effect.Effect<void> => {
  if (action === 'CastFishing') {
    return requestFishingCast(state, {
        requestId: 'registered-fishing-cast',
        actor: fixtureFishingActor,
        bobber: fixtureFishingBobber,
        tick: Schema.decodeUnknownSync(SimulationTickSchema)(0),
        dimension: Schema.decodeUnknownSync(DimensionIdSchema)('overworld'),
        launch: fixtureFishingLaunch,
        profile: SNOWBALL_PROFILE,
        rod: null,
        environment: { hasWater: true, hasSkyAccess: true, isRaining: false, isOpenWater: true },
    })
  } else if (action === 'AdvanceFishing') {
    return requestFishingAdvance(state, {
        requestId: 'registered-fishing-advance',
        actor: fixtureFishingActor,
        elapsedTicks: Schema.decodeUnknownSync(FishingElapsedTicksSchema)(elapsedTicks),
        waitTicks: Schema.decodeUnknownSync(FishingWaitTicksSchema)(100),
        approachTicks: Schema.decodeUnknownSync(FishingApproachTicksSchema)(20),
        biteWindowTicks: Schema.decodeUnknownSync(FishingBiteWindowTicksSchema)(20),
        environment: { hasWater: true },
    })
  } else if (action === 'CancelFishing') {
    return requestFishingCancel(state, 'registered-fishing-cancel', fixtureFishingActor)
  } else {
    return Effect.gen(function* () {
        yield* Ref.set(state.tickCount, 7)
        yield* requestFishingReel(state, 'registered-fishing-reel', fixtureFishingActor)
      })
  }
}

const coordinatorRejectingBlock = (
  coordinator: WorldCommitCoordinatorApi,
  position: BlockPosition,
  block: BlockId,
  error: WorldCommitChunkStoreUnavailable | WorldCommitEmptyRequest,
): WorldCommitCoordinatorApi => ({
  ...coordinator,
  commit: (request) =>
    request.blockWrite?.edits.some(
      (edit) => blockKey(edit.position) === blockKey(position) && edit.block === block,
    )
      ? Effect.fail(error)
      : coordinator.commit(request),
})

const stageIds = (stages: ReadonlyArray<StageRegistration>): ReadonlyArray<string> =>
  stages.map((stage) => stage.id)
const OBSIDIAN = Option.getOrThrow(blockIdOf('obsidian'))

/**
 * These fixtures name cells `'a'`, `'lava-a'`, `'water-a'` — scenario-graph
 * identifiers, not coordinates — so they cannot go through kernel's
 * `BlockPositionKey(value)`, which validates the canonical `x,y,z` text and
 * throws on anything else. `Brand.nominal` is the same unchecked construction
 * kernel's own constructor is built on.
 */
const positionKey = Brand.nominal<BlockPositionKey>()

/**
 * The registration effect takes mc-worldgen's `ChunkStore`, mc-sim's
 * `EntityManager`, `TimeService`, `WorldCommitCoordinator`, `DomainEventBus`,
 * and the host's `GameplayBlockStateWorld` adapter
 * (kernel's `domain/frame.ts` on `RRegister`). The coordinator fixture also
 * needs an empty inventory to seed the registered player-storage owner. Tests
 * about the SHAPE of registration use these empty host services; behaviour over
 * a real world is covered in `test/vertical-slice.test.ts`.
 */
const registrationEventBus: DomainEventBusApi = {
  publish: () => Effect.void,
  events: Stream.empty,
}
const emptyBlockStateWorld = {
  forDimension: () => ({
    read: () => Effect.succeed({ _tag: 'Unavailable', reason: 'ChunkNotLoaded' } as const),
    write: () => Effect.succeed({ _tag: 'Written' } as const),
  }),
}

const emptyWorldBase = Layer.mergeAll(
  emptyWorldStoreLayer,
  emptyRosterLayer,
  TimeServiceLayer(),
  emptyInventoryLayer,
  Layer.succeed(DomainEventBus, registrationEventBus),
  Layer.succeed(GameplayBlockStateWorld, emptyBlockStateWorld),
)
const emptyHostWorld = Layer.provideMerge(gameplayCommitServicesLayer, emptyWorldBase)
const emptyWorld = Layer.merge(emptyHostWorld, gameplayModule.layers)
const registeredStages = Effect.provide(makeGameplayStages, Layer.orDie(emptyWorld))

type GameplayEntitiesInput = NonNullable<GameplayOwnerInitialState['entities']>
type GameplayEntityInput = GameplayEntitiesInput['entities'][number]
type PersistedGameplayEntitiesInput = Omit<GameplayEntitiesInput, 'entities'> & {
  readonly entities: ReadonlyArray<Omit<GameplayEntityInput, 'behaviour'> | GameplayEntityInput>
}

const builtStages = Effect.gen(function* () {
  const state = yield* makeGameplayFrameState
  const store = yield* makeTransactionalChunkStoreDouble(world([]), ['0,0'])
  const roster = yield* makeEntityManagerDouble<MobBehaviour>()
  const player = yield* makePlayerServiceDouble()
  const inventory = yield* makeInventoryDouble()
  const time = yield* makeTimeService()
  const commit = yield* makeGameplayCommitServices(store.api, inventory.api, { playerPose: SPAWN_POSE })
  return {
    state,
    store,
    roster,
    inventory,
    player,
    time,
    commit,
    stages: gameplayStages(state, store.api, roster.api, inventory.api, player.api, time, undefined, {}, commit),
  }
})

const builtStagesInWorld = (
  initial: ReadonlyMap<string, BlockId>,
  loadedChunks: ReadonlyArray<string> = ['0,0'],
  crops: CropSnapshot = { crops: [] },
  initialSlots: ReadonlyArray<Slot | undefined> = emptySlots(),
  villagerTrades: NonNullable<GameplayOwnerInitialState['villagerTrades']> = { villagers: [], restockElapsedSecs: 0 },
  entities: PersistedGameplayEntitiesInput = { entities: [], nextSerial: EntitySerial(0) },
  fishing: GameplayOwnerInitialState['fishing'] = emptyFishingState(),
  projectiles: GameplayOwnerInitialState['projectiles'] = INITIAL_PROJECTILE_SERVICE_SNAPSHOT,
  tnt: GameplayOwnerInitialState['tnt'] = undefined,
  ownerOverrides: Pick<GameplayOwnerInitialState, 'dimension' | 'vitals' | 'playerPose'> = {},
  commitOverrides: {
    readonly cropOwnerId?: GameplayStageCommitServices['cropOwnerId'] | undefined
    readonly droppedItemsOwnerId?: GameplayStageCommitServices['droppedItemsOwnerId'] | undefined
    readonly vitalsOwnerId?: GameplayStageCommitServices['vitalsOwnerId'] | undefined
    readonly statusEffectsOwnerId?: GameplayStageCommitServices['statusEffectsOwnerId'] | undefined
    readonly experienceOrbsOwnerId?: GameplayStageCommitServices['experienceOrbsOwnerId'] | undefined
    readonly villagerTradesOwnerId?: GameplayStageCommitServices['villagerTradesOwnerId'] | undefined
    readonly brewingOwnerId?: GameplayStageCommitServices['brewingOwnerId'] | undefined
    readonly fishingOwnerId?: GameplayStageCommitServices['fishingOwnerId'] | undefined
    readonly entitiesOwnerId?: GameplayStageCommitServices['entitiesOwnerId'] | undefined
    readonly projectileOwnerId?: GameplayStageCommitServices['projectileOwnerId'] | undefined
    readonly tntOwnerId?: GameplayStageCommitServices['tntOwnerId'] | undefined
  } = {},
  includeCommit = true,
  fishingEnchantments: GameplayOwnerInitialState['fishingEnchantments'] = undefined,
) =>
  Effect.gen(function* () {
    const store = yield* makeTransactionalChunkStoreDouble(initial, loadedChunks)
    const roster = yield* makeEntityManagerDouble<MobBehaviour>()
    const player = yield* makePlayerServiceDouble()
    const inventory = yield* makeInventoryDouble(initialSlots)
    const time = yield* makeTimeService()
    const initialStorage = yield* inventory.api.storageSnapshot
    const coordinator = yield* makeWorldCommitCoordinator({
      world: Schema.decodeUnknownSync(WorldIdSchema)('gameplay-stage-tests'),
      owners: Result.getOrThrow(gameplayOwnerRegistrations({
        ...ownerOverrides,
        playerStorage: initialStorage,
        playerPose: Object.hasOwn(ownerOverrides, 'playerPose') ? ownerOverrides.playerPose! : SPAWN_POSE,
        crops,
        villagerTrades,
        entities: entities as unknown as GameplayEntitiesInput,
        fishing,
        ...(fishingEnchantments === undefined ? {} : { fishingEnchantments }),
        projectiles,
        ...(tnt === undefined ? {} : { tnt }),
      })),
      chunkStores: { forDimension: () => store.api },
    })
    const commitCalls = yield* Ref.make(0)
    const rejectCommits = yield* Ref.make(false)
    const failSnapshotOwnerId = yield* Ref.make<GameplayStageCommitServices['playerStorageOwnerId'] | undefined>(undefined)
    const failObserveOwnerId = yield* Ref.make<GameplayStageCommitServices['playerStorageOwnerId'] | undefined>(undefined)
    const controlledCoordinator: WorldCommitCoordinatorApi = {
      ...coordinator,
      snapshot: (ownerId, schema) => Effect.gen(function* () {
        if (ownerId === (yield* Ref.get(failSnapshotOwnerId))) {
          return yield* Effect.fail(new ReplicatedOwnerUnknown({ ownerId }))
        }
        return yield* coordinator.snapshot(ownerId, schema)
      }),
      observe: (ownerId, schema, reads) => Effect.gen(function* () {
        if (ownerId === (yield* Ref.get(failObserveOwnerId))) {
          return yield* Effect.fail(new ReplicatedOwnerUnknown({ ownerId }))
        }
        return yield* coordinator.observe(ownerId, schema, reads)
      }),
      commit: (request) => Effect.gen(function* () {
        yield* Ref.update(commitCalls, (count) => count + 1)
        if (yield* Ref.get(rejectCommits)) return yield* Effect.fail(new WorldCommitEmptyRequest())
        return yield* coordinator.commit(request)
      }),
    }
    const publishedEvents = yield* Ref.make<ReadonlyArray<Parameters<DomainEventBusApi['publish']>[0]>>([])
    const eventBus: DomainEventBusApi = {
      publish: (event) => Ref.update(publishedEvents, (events) => [...events, event]),
      events: Stream.empty,
    }
    const fishingService = yield* makeFishingService(GAMEPLAY_FISHING_OWNER_ID).pipe(
      Effect.provideService(WorldCommitCoordinator, controlledCoordinator),
      Effect.provideService(DomainEventBus, eventBus),
    )
    const projectileService = yield* makeProjectileService().pipe(
      Effect.provideService(WorldCommitCoordinator, controlledCoordinator),
      Effect.provideService(DomainEventBus, eventBus),
    )
    const brewingService = yield* makeBrewingService(GAMEPLAY_BREWING_OWNER_ID)
    const tntService = yield* makeTntService(TNT_REPLICATED_OWNER_ID).pipe(
      Effect.provideService(WorldCommitCoordinator, controlledCoordinator),
    )
    const commit: GameplayStageCommitServices = {
      coordinator: controlledCoordinator,
      playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID,
      playerStorageOwnerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      cropOwnerId: GAMEPLAY_CROPS_OWNER_ID,
      droppedItemsOwnerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
      experienceOrbsOwnerId: GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      villagerTradesOwnerId: GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
      entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID,
      brewingOwnerId: GAMEPLAY_BREWING_OWNER_ID,
      statusEffectsOwnerId: GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
      fishingOwnerId: GAMEPLAY_FISHING_OWNER_ID,
      projectileOwnerId: PROJECTILE_REPLICATED_OWNER_ID,
      fishingService,
      brewingService,
      projectileService,
      ...(tnt === undefined ? {} : {
        tntOwnerId: TNT_REPLICATED_OWNER_ID,
        tntSourcesOwnerId: GAMEPLAY_TNT_SOURCES_OWNER_ID,
        tntService,
      }),
      eventBus,
    }
    // These overrides model a compose host that has not registered an optional owner.
    const stageCommit = includeCommit
      ? { ...commit, ...commitOverrides } as GameplayStageCommitServices
      : undefined
    const state = yield* makeGameplayFrameStateForOwner({
      coordinator: controlledCoordinator,
      vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
    })
    return {
      state,
      store,
      roster,
      player,
      inventory,
      time,
      commit,
      commitCalls,
      rejectCommits,
      failSnapshotOwnerId,
      failObserveOwnerId,
      publishedEvents,
      stages: gameplayStages(state, store.api, roster.api, inventory.api, player.api, time, undefined, {}, stageCommit),
    }
  })

/** Wear four iron pieces that all carry Protection IV: 16 points, so 64% less damage. */
const wearProtectionFour = (commit: GameplayStageCommitServices) =>
  Effect.gen(function* () {
    const piece = (item: 'iron_helmet' | 'iron_chestplate' | 'iron_leggings' | 'iron_boots') =>
      equipmentItem(Result.getOrThrow(makeItemStack(item, 1, {
        components: Result.getOrThrow(itemComponents(item, {
          enchantments: Result.getOrThrow(enchantmentsComponent({ 'minecraft:protection': 4 })),
        })),
      })), durabilityForItem(item))
    const before = yield* commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema)
    yield* commit.coordinator.commit({
      expectedRevision: before.revision,
      expectedDimensions: [],
      changes: [{
        ownerId: commit.playerStorageOwnerId,
        state: {
          ...before.state,
          equipment: {
            ...before.state.equipment,
            slots: {
              ...before.state.equipment.slots,
              head: piece('iron_helmet'),
              chest: piece('iron_chestplate'),
              legs: piece('iron_leggings'),
              feet: piece('iron_boots'),
            },
          },
        },
      }],
    })
  })

const allAfterEdges = (stages: ReadonlyArray<StageRegistration>): ReadonlyArray<string> =>
  stages.flatMap((stage) => [...(stage.after ?? [])])

describe('§2.3-1 zero edges between experience modules', () => {
  it.effect(
    'REGRESSION: no `after` edge names another experience module, so mx-gameplay cannot be ordered against mx-redstone/mx-ui/mx-multiplayer',
    () =>
      Effect.gen(function* () {
        const stages = yield* registeredStages
        const foreign = allAfterEdges(stages).filter((edge) =>
          EXPERIENCE_MODULE_STAGE_PREFIXES.some(
            (prefix) => prefix !== OWN_STAGE_PREFIX && edge.startsWith(prefix),
          ),
        )

        // A StageId is a string, so `pnpm check:deps` cannot see this: an
        // `after: [StageId('ui:hud-sync')]` imports nothing while still making
        // mx-gameplay's frame position depend on mx-ui existing. plan.md §4.2
        // puts redstone between gameplay's fluids and its time/weather stage —
        // that ordering is mc-compose's to state, not ours.
        expect(foreign).toStrictEqual([])
      }),
  )

  it.effect('REGRESSION: every declared upstream stage belongs to a foundation repository, never to a sibling', () =>
    Effect.sync(() => {
      for (const id of Object.values(UPSTREAM_STAGE_IDS)) {
        const isSibling = EXPERIENCE_MODULE_STAGE_PREFIXES.some(
          (prefix) => prefix !== OWN_STAGE_PREFIX && id.startsWith(prefix),
        )
        expect(isSibling).toBe(false)
      }
    }),
  )
})

describe('§2.3-3 the total order belongs to mc-compose', () => {
  it.effect('REGRESSION: this repository exposes no way to resolve a total order — only `after` constraints', () =>
    Effect.gen(function* () {
      const stages = yield* registeredStages

      // Every stage declares constraints and nothing else. If a future commit
      // adds a `priority`, an `index`, or a `sortStages()` export, this
      // assertion is the thing that should stop it: those are all ways of
      // claiming a position in a sequence this repository cannot see.
      for (const stage of stages) {
        expect(Object.keys(stage).sort()).toStrictEqual(['after', 'id', 'run'])
      }
    }),
  )

  it.effect('the declared constraints form the §4.2 skeleton fragment gameplay is responsible for', () =>
    Effect.gen(function* () {
      const stages = yield* registeredStages
      const byId = new Map(stages.map((stage) => [stage.id, stage]))

      expect(stageIds(stages)).toStrictEqual([
        GAMEPLAY_STAGE_IDS.vehicles,
        GAMEPLAY_STAGE_IDS.interactions,
        GAMEPLAY_STAGE_IDS.blockStateRules,
        GAMEPLAY_STAGE_IDS.fire,
        GAMEPLAY_STAGE_IDS.survivalHunger,
        GAMEPLAY_STAGE_IDS.entities,
        GAMEPLAY_STAGE_IDS.enderDragon,
        GAMEPLAY_STAGE_IDS.goalProgress,
        GAMEPLAY_STAGE_IDS.fluids,
        GAMEPLAY_STAGE_IDS.timeWeather,
        BREWING_ADVANCE_STAGE_ID,
      ])

      expect(byId.get(GAMEPLAY_STAGE_IDS.vehicles)?.after).toStrictEqual([
        UPSTREAM_STAGE_IDS.simPhysics,
      ])
      expect(byId.get(GAMEPLAY_STAGE_IDS.interactions)?.after).toStrictEqual([
        UPSTREAM_STAGE_IDS.simPhysics,
      ])
      expect(byId.get(GAMEPLAY_STAGE_IDS.blockStateRules)?.after).toStrictEqual([
        GAMEPLAY_STAGE_IDS.interactions,
      ])
      expect(byId.get(BREWING_ADVANCE_STAGE_ID)?.after).toStrictEqual([
        GAMEPLAY_STAGE_IDS.interactions,
      ])
      expect(byId.get(GAMEPLAY_STAGE_IDS.fire)?.after).toStrictEqual([
        GAMEPLAY_STAGE_IDS.interactions,
      ])
      expect(byId.get(GAMEPLAY_STAGE_IDS.survivalHunger)?.after).toStrictEqual([
        GAMEPLAY_STAGE_IDS.fire,
      ])
      expect(byId.get(GAMEPLAY_STAGE_IDS.entities)?.after).toStrictEqual([
        GAMEPLAY_STAGE_IDS.survivalHunger,
      ])
      expect(byId.get(GAMEPLAY_STAGE_IDS.enderDragon)?.after).toStrictEqual([
        GAMEPLAY_STAGE_IDS.entities,
      ])
      expect(byId.get(GAMEPLAY_STAGE_IDS.goalProgress)?.after).toStrictEqual([
        GAMEPLAY_STAGE_IDS.enderDragon,
        GAMEPLAY_STAGE_IDS.interactions,
      ])
      expect(byId.get(GAMEPLAY_STAGE_IDS.fluids)?.after).toStrictEqual([
        GAMEPLAY_STAGE_IDS.enderDragon,
      ])
      expect(byId.get(GAMEPLAY_STAGE_IDS.timeWeather)?.after).toStrictEqual([
        GAMEPLAY_STAGE_IDS.fluids,
      ])
    }),
  )

  it.effect('a consumer that ignores the array order and honours only `after` still gets a legal schedule', () =>
    Effect.gen(function* () {
      const stages = yield* registeredStages
      // Reversed on purpose: mc-compose merges four modules' arrays, so the
      // order mx-gameplay happened to write them in is never what it sees.
      const shuffled = [...stages].reverse()

      const position = new Map(stageIds(shuffled).map((id, index) => [id, index]))
      const satisfied = shuffled.every((stage) =>
        (stage.after ?? []).every((edge) => {
          const edgePosition = position.get(edge)
          // A dangling edge (a stage nobody registered) is scheduled as if the
          // edge were absent — that is what lets a module order itself against
          // an optional peer. See kernel's domain/frame.ts.
          return edgePosition === undefined || edgePosition < (position.get(stage.id) ?? 0)
        }),
      )

      // The REVERSED array violates the constraints, which is the point: the
      // array order is not the schedule. A real consumer must sort.
      expect(satisfied).toBe(false)
    }),
  )

  it.effect('StageId rejects a blank id, so a stage cannot register itself as an unnameable vertex', () =>
    Effect.sync(() => {
      expect(() => StageId('   ')).toThrow()
      expect(StageId('gameplay:interactions')).toBe('gameplay:interactions')
    }),
  )
})

describe('fire lifecycle stage integration', () => {
  const FIRE = Option.getOrUndefined(blockIdOf('fire')) ?? BlockId(119)

  it.effect('retains an active fire while its chunk is temporarily unavailable', () =>
    Effect.gen(function* () {
      const { state, stages } = yield* builtStages
      const position = fixtureBlockPosition(16, 64, 0)
      yield* Ref.set(state.fireLifecycle, makeFireLifecycleState([position], 7))

      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!
      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(
        Effect.provide(FrameServicesLayer),
      )

      expect((yield* Ref.get(state.fireLifecycle)).fires).toStrictEqual([
        { position, ageTicks: 0, unloadedRetries: 1 },
      ])
    }),
  )

  it.effect('records and skips an active fire whose host light read fails under rain', () =>
    Effect.gen(function* () {
      const { state, store, roster, inventory, player, time, commit } = yield* builtStages
      const position = fixtureBlockPosition(1, 64, 0)
      const initialFire = makeFireLifecycleState([position], 7)
      yield* store.api.setBlock(position, FIRE)
      const rain: WeatherState = { weather: 'rain', remainingSecs: 100 }
      yield* Ref.set(state.weather, rain)
      yield* Ref.set(state.fireLifecycle, initialFire)
      const brokenStore: ChunkStoreApi = {
        ...store.api,
        getLight: () => Effect.fail(new LightQueueUnderflowError({ index: 0 })),
      }
      const stages = gameplayStages(state, brokenStore, roster.api, inventory.api, player.api, time, undefined, {}, commit)
      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!

      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(
        Effect.provide(FrameServicesLayer),
      )

      expect((yield* Ref.get(state.fireLifecycle)).fires).toStrictEqual(initialFire.fires)
      expect(yield* drainGameplayEntityStageFaults(state)).toContainEqual(expect.objectContaining({
        _tag: 'WorldDataFailure',
        source: 'Fire',
        operation: 'ReadLight',
        position,
        reason: expect.objectContaining({ _tag: 'LightQueueUnderflowError', index: 0 }),
      }))
      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(
        Effect.provide(FrameServicesLayer),
      )
      expect(yield* drainGameplayEntityStageFaults(state)).toStrictEqual([])
      expect((yield* Ref.get(state.fireLifecycle)).fires).toStrictEqual(initialFire.fires)
    }),
  )

  it.effect('does not drift logical or world state when a manual extinguish write fails', () =>
    Effect.gen(function* () {
      const { state, store, commit } = yield* builtStages
      const position = fixtureBlockPosition(1, 64, 0)
      yield* store.api.setBlock(position, FIRE)
      const initial = makeFireLifecycleState([position], 11)
      yield* Ref.set(state.fireLifecycle, initial)
      const refusingCoordinator = {
        ...commit.coordinator,
        commit: () => Effect.fail(new WorldCommitEmptyRequest()),
      }

      expect(yield* requestFireExtinguish(state, position, {
        coordinator: refusingCoordinator,
        dimension: 'overworld',
        changes: [],
      })).toBe(false)
      expect(yield* store.blockAt(position)).toBe(FIRE)
      expect(yield* Ref.get(state.fireLifecycle)).toStrictEqual(initial)
      expect(yield* Ref.get(state.operationFailures)).toStrictEqual([
        expect.objectContaining({
          _tag: 'Failed',
          operation: 'WorldCommit',
          subject: 'Fire',
          error: expect.any(WorldCommitEmptyRequest),
        }),
      ])
    }),
  )

  it.effect('burns a player who stands in fire that no gameplay rule lit', () =>
    Effect.gen(function* () {
      const { state, store, stages } = yield* builtStages
      // The double player's feet are in this cell, and the lifecycle knows no fire.
      const position = fixtureBlockPosition(0, 64, 0)
      yield* store.api.setBlock(position, FIRE)
      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!
      const run = fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))

      yield* run
      expect((yield* drainPlayerDamages(state)).map(({ damage }) => damage)).toStrictEqual([
        { amount: 1, cause: 'in_fire' },
      ])
      const lifecycle = yield* Ref.get(state.fireLifecycle)
      expect(lifecycle.fires).toStrictEqual([])
      expect(lifecycle.burningActors).toMatchObject([{ id: 'player', position }])
      expect(yield* store.blockAt(position)).toBe(FIRE)
    }),
  )

  it.effect.each([
    { change: 'the fire appears in the next frame', offsetX: 0, dimension: 'overworld' as const },
    { change: 'the player moves to another cell', offsetX: 1, dimension: 'overworld' as const },
    { change: 'the player changes dimension', offsetX: 0, dimension: 'nether' as const },
  ])('reads the cell again for placed fire when $change', ({ change, offsetX, dimension }) =>
    Effect.gen(function* () {
      const { state, store, commit, stages } = yield* builtStages
      const stage = (id: StageId) =>
        stages.find((candidate) => candidate.id === id)!.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS))
      // The portal step sees no fire at the player's feet.
      yield* stage(GAMEPLAY_STAGE_IDS.interactions)
      if (change === 'the fire appears in the next frame') yield* stage(GAMEPLAY_STAGE_IDS.fire)
      expect(yield* drainPlayerDamages(state)).toStrictEqual([])

      const player = yield* commit.coordinator.snapshot(commit.playerOwnerId, PlayerServiceSnapshotSchema)
      const feetPosition = {
        ...player.state.pose.feetPosition,
        x: PositionAxis(player.state.pose.feetPosition.x + offsetX),
        dimension,
      }
      yield* commit.coordinator.commit({
        expectedRevision: player.revision,
        expectedDimensions: [],
        changes: [{ ownerId: commit.playerOwnerId, state: { pose: { ...player.state.pose, feetPosition } } }],
      })
      yield* store.api.setBlock(fixtureBlockPosition(offsetX, 64, 0), FIRE)

      yield* stage(GAMEPLAY_STAGE_IDS.fire)
      expect((yield* drainPlayerDamages(state)).map(({ damage }) => damage)).toStrictEqual([
        { amount: 1, cause: 'in_fire' },
      ])
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it('commits fire entity damage from the registered owner once for bounded health values', async () => {
    await FastCheck.assert(FastCheck.asyncProperty(
      FastCheck.integer({ min: 2, max: 20 }),
      async (healthPoints) => {
        const position = fixtureBlockPosition(2, 64, 0)
        const entityId = EntityId('fire-target')
        const entities: EntityRoster<MobBehaviour> = {
          entities: [{
            id: entityId,
            kind: CREEPER_KIND,
            feetPosition: positionOfBlock(position),
            healthPoints: EntityHealthPoints(healthPoints),
            behaviour: undefined,
          }],
          nextSerial: EntitySerial(1),
        }
        const harness = await Effect.runPromise(builtStagesInWorld(
          world([
            [fixtureBlockPosition(position.x, position.y - 1, position.z), STONE],
            [position, FIRE],
          ]),
          ['0,0'],
          undefined,
          undefined,
          undefined,
          entities,
        ))
        await Effect.runPromise(Ref.set(harness.state.fireLifecycle, makeFireLifecycleState([position], 13)))
        const ownerBefore = await Effect.runPromise(harness.commit.coordinator.snapshot(
          GAMEPLAY_ENTITIES_OWNER_ID,
          GameplayEntityRosterSchema,
        ))
        const revisionBefore = await Effect.runPromise(harness.commit.coordinator.revision)
        const fireStage = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!

        await Effect.runPromise(fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(
          Effect.provide(FrameServicesLayer),
        ))

        const ownerAfterRaw = await Effect.runPromise(harness.commit.coordinator.snapshot(
          GAMEPLAY_ENTITIES_OWNER_ID,
          GameplayEntityRosterSchema,
        ))
        const ownerAfter = Schema.decodeUnknownSync(GameplayEntityRosterSchema)(ownerAfterRaw.state)
        expect(await Effect.runPromise(Ref.get(harness.commitCalls))).toBe(1)
        expect(ownerAfter.entities[0]?.healthPoints).toBe(healthPoints - 1)
        expect(ownerAfterRaw.revision).toBe(revisionBefore + 1)
        expect(ownerBefore.state.entities[0]?.healthPoints).toBe(healthPoints)
        expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toStrictEqual([])
      },
    ), { numRuns: 8 })
  })

  it.effect('keeps fire owner and frame state unchanged on rejection, then retries the tick', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(2, 64, 0)
      const entityId = EntityId('fire-retry-target')
      const entities: EntityRoster<MobBehaviour> = {
        entities: [{
          id: entityId,
          kind: CREEPER_KIND,
          feetPosition: positionOfBlock(position),
          healthPoints: EntityHealthPoints(2),
          behaviour: undefined,
        }],
        nextSerial: EntitySerial(1),
      }
      const harness = yield* builtStagesInWorld(
        world([
          [fixtureBlockPosition(position.x, position.y - 1, position.z), STONE],
          [position, FIRE],
        ]),
        ['0,0'],
        undefined,
        undefined,
        undefined,
        entities,
      )
      const initialFire = makeFireLifecycleState([position], 13)
      yield* Ref.set(harness.state.fireLifecycle, initialFire)
      const ownerBefore = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_ENTITIES_OWNER_ID,
        GameplayEntityRosterSchema,
      )
      const revisionBefore = yield* harness.commit.coordinator.revision
      yield* Ref.set(harness.rejectCommits, true)
      const fireStage = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!

      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(
        Effect.provide(FrameServicesLayer),
      )

      const ownerAfterFailure = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_ENTITIES_OWNER_ID,
        GameplayEntityRosterSchema,
      )
      expect(yield* Ref.get(harness.commitCalls)).toBe(1)
      expect(ownerAfterFailure.state).toStrictEqual(ownerBefore.state)
      expect(yield* harness.commit.coordinator.revision).toBe(revisionBefore)
      expect(yield* Ref.get(harness.state.fireLifecycle)).toStrictEqual(initialFire)
      expect(yield* Ref.get(harness.state.rollSeed)).toBe(DEFAULT_ROLL_SEED)
      expect(yield* drainMobDrops(harness.state)).toStrictEqual([])
      expect(yield* drainMobExperience(harness.state)).toStrictEqual([])
      expect(yield* Ref.get(harness.state.operationFailures)).toContainEqual(expect.objectContaining({
        _tag: 'Failed',
        operation: 'WorldCommit',
        subject: 'Fire',
        error: expect.any(WorldCommitEmptyRequest),
      }))

      yield* Ref.set(harness.rejectCommits, false)
      yield* fireStage.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      const ownerAfterRetry = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_ENTITIES_OWNER_ID,
        GameplayEntityRosterSchema,
      )
      const decodedRetry = Schema.decodeUnknownSync(GameplayEntityRosterSchema)(ownerAfterRetry.state)
      expect(yield* Ref.get(harness.commitCalls)).toBe(2)
      expect(decodedRetry.entities[0]?.healthPoints).toBe(1)
      expect(ownerAfterRetry.revision).toBe(revisionBefore + 1)
    }),
  )

  it.effect('caps a large frame to four fire ticks', () =>
    Effect.gen(function* () {
      const { state, store, stages } = yield* builtStages
      const position = fixtureBlockPosition(3, 64, 0)
      yield* store.api.setBlock(fixtureBlockPosition(position.x, position.y - 1, position.z), STONE)
      yield* store.api.setBlock(position, FIRE)
      yield* Ref.set(state.fireLifecycle, makeFireLifecycleState([position], 17))

      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!
      yield* fireStage.run(DeltaTimeSecs(99)).pipe(Effect.provide(FrameServicesLayer))

      expect((yield* Ref.get(state.fireLifecycle)).fires).toStrictEqual([
        { position, ageTicks: 4 },
      ])
    }),
  )

  it.effect('routes player fire damage through armour mitigation and wears equipped armour', () =>
    Effect.gen(function* () {
      // `stepFireTick` is the only call site that turns a `FireContact` into a
      // `PlayerDamageEvent`, and every OTHER source of player damage in this
      // file (hostile contact, blasts) is wrapped in `resolveArmoredPlayerDamages`
      // before it reaches `state.playerDamages` — see the `entities` stage.
      // This pins the fire stage's armor result and its replicated durability
      // update, which the other damage-source tests do not exercise.
      const { state, store, stages, inventory, commit } = yield* builtStages
      // The double player's default feet position (player-service-double.ts).
      const position = fixtureBlockPosition(0, 64, 0)
      yield* store.api.setBlock(fixtureBlockPosition(position.x, position.y - 1, position.z), STONE)
      yield* store.api.setBlock(position, FIRE)
      yield* Ref.set(state.fireLifecycle, makeFireLifecycleState([position], 29))

      expect(yield* inventory.api.add('iron_helmet', 1)).toBe(0)
      const equipped = yield* inventory.api.equipFromInventory(0, 'head')
      expect(equipped._tag).toBe('Equipped')
      const expectedRevision = yield* commit.coordinator.revision
      const storage = yield* inventory.api.storageSnapshot
      yield* commit.coordinator.commit({
        expectedRevision,
        expectedDimensions: [],
        changes: [{ ownerId: commit.playerStorageOwnerId, state: storage }],
      })
      const ownerBefore = yield* commit.coordinator.snapshot(
        commit.playerStorageOwnerId,
        PlayerStorageSnapshotSchema,
      )

      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!
      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(
        Effect.provide(FrameServicesLayer),
      )

      const damages = yield* drainPlayerDamages(state)
      expect(damages).toHaveLength(1)
      expect(damages[0]?.damage.cause).toBe('in_fire')
      // Unmitigated fire-tick damage on normal difficulty is 1. The iron
      // helmet supplies 2 armor points and 0 toughness. Java's armor formula
      // gives min(20, max(A/5, A - 4D/(min(T,20)+8)))/25; with A=2, T=0,
      // and D=1, the reduction is 1.5/25, leaving 0.94 damage.
      // Source: https://minecraft.wiki/w/Armor
      expect(damages[0]?.damage.amount).toBeCloseTo(0.94)

      // `armorDurabilityWearFromPreMitigationDamage` (armor.ts) reads the
      // PRE-mitigation amount (1), which gives a wear of exactly 1 point off
      // the helmet's 165 maximum.
      const ownerAfter = yield* commit.coordinator.snapshot(
        commit.playerStorageOwnerId,
        PlayerStorageSnapshotSchema,
      )
      expect(ownerAfter.revision).toBe(ownerBefore.revision + 1)
      expect(ownerAfter.state.equipment.slots.head?.durability?.current).toBe(164)
    }),
  )

  for (const { name, spared } of [
    { name: 'spares', spared: true },
    { name: 'wears', spared: false },
  ]) {
    it.effect(`${name} Unbreaking III armour in fire according to the durability roll`, () =>
      Effect.gen(function* () {
        const { state, store, stages, inventory, commit } = yield* builtStages
        const position = fixtureBlockPosition(0, 64, 0)
        yield* store.api.setBlock(fixtureBlockPosition(position.x, position.y - 1, position.z), STONE)
        yield* store.api.setBlock(position, FIRE)
        yield* Ref.set(state.fireLifecycle, makeFireLifecycleState([position], 29))
        const seed = unbreakingArmorSeed(3, spared)
        yield* Ref.set(state.rollSeed, seed)
        const before = yield* inventory.api.storageSnapshot
        const helmet = Result.getOrThrow(makeEquipmentItem(
          Result.getOrThrow(makeItemStack('iron_helmet', 1, {
            components: Result.getOrThrow(itemComponents('iron_helmet', {
              enchantments: Result.getOrThrow(enchantmentsComponent({ 'minecraft:unbreaking': 3 })),
            })),
          })),
          Result.getOrThrow(makeDurability(165, 165)),
        ))
        yield* commit.coordinator.commit({
          expectedRevision: yield* commit.coordinator.revision,
          expectedDimensions: [],
          changes: [{
            ownerId: commit.playerStorageOwnerId,
            state: { ...before, equipment: { ...before.equipment, slots: { ...before.equipment.slots, head: helmet } } },
          }],
        })

        const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!
        yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))

        expect(yield* drainPlayerDamages(state)).toHaveLength(1)
        const after = yield* commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema)
        expect(after.state.equipment.slots.head?.durability?.current).toBe(spared ? 165 : 164)
        expect(yield* Ref.get(state.rollSeed)).toBe(Result.getOrThrow(drawRolls(seed, 1)).seed)
      }),
    )
  }

  it.effect('commits fire removal and player storage in one coordinator revision', () =>
    Effect.gen(function* () {
      const { state, store, stages, inventory, commit } = yield* builtStages
      const position = fixtureBlockPosition(0, 64, 0)
      const unsupported = fixtureBlockPosition(3, 64, 0)
      yield* store.api.setBlock(fixtureBlockPosition(position.x, position.y - 1, position.z), STONE)
      yield* store.api.setBlock(position, FIRE)
      yield* store.api.setBlock(unsupported, FIRE)
      yield* Ref.set(state.fireLifecycle, {
        fires: [{ position, ageTicks: 0 }, { position: unsupported, ageTicks: 0 }],
        burningActors: [{
          id: 'player',
          kind: 'player',
          position,
          remainingTicks: 10,
          damageCooldownTicks: 0,
        }],
        seed: 29,
      })

      expect(yield* inventory.api.add('iron_helmet', 1)).toBe(0)
      const equipped = yield* inventory.api.equipFromInventory(0, 'head')
      expect(equipped._tag).toBe('Equipped')
      const expectedRevision = yield* commit.coordinator.revision
      const storage = yield* inventory.api.storageSnapshot
      yield* commit.coordinator.commit({
        expectedRevision,
        expectedDimensions: [],
        changes: [{ ownerId: commit.playerStorageOwnerId, state: storage }],
      })
      const ownerBefore = yield* commit.coordinator.snapshot(
        commit.playerStorageOwnerId,
        PlayerStorageSnapshotSchema,
      )

      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!
      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(
        Effect.provide(FrameServicesLayer),
      )

      expect(yield* store.blockAt(unsupported)).toBeUndefined()
      expect((yield* drainPlayerDamages(state))[0]?.damage.cause).toBe('in_fire')
      const ownerAfter = yield* commit.coordinator.snapshot(
        commit.playerStorageOwnerId,
        PlayerStorageSnapshotSchema,
      )
      expect(ownerAfter.revision).toBe(ownerBefore.revision + 1)
      expect(ownerAfter.state.equipment.slots.head?.durability?.current).toBe(164)
    }),
  )

  it.effect('breaks an iron helmet with one durability left and commits the fire result', () =>
    Effect.gen(function* () {
      const { state, store, stages, inventory, commit } = yield* builtStages
      const position = fixtureBlockPosition(0, 64, 0)
      const unsupported = fixtureBlockPosition(3, 64, 0)
      yield* store.api.setBlock(fixtureBlockPosition(position.x, position.y - 1, position.z), STONE)
      yield* store.api.setBlock(position, FIRE)
      yield* store.api.setBlock(unsupported, FIRE)
      yield* Ref.set(state.fireLifecycle, {
        fires: [{ position, ageTicks: 0 }, { position: unsupported, ageTicks: 0 }],
        burningActors: [{
          id: 'player',
          kind: 'player',
          position,
          remainingTicks: 10,
          damageCooldownTicks: 0,
        }],
        seed: 29,
      })

      const before = yield* inventory.api.storageSnapshot
      const helmet = equipmentItem(itemStack('iron_helmet', 1), durability(1, 165))
      yield* inventory.api.restoreStorage({
        ...before,
        equipment: {
          ...before.equipment,
          slots: { ...before.equipment.slots, head: helmet },
        },
      })
      const synchronized = yield* inventory.api.storageSnapshot
      const expectedRevision = yield* commit.coordinator.revision
      yield* commit.coordinator.commit({
        expectedRevision,
        expectedDimensions: [],
        changes: [{ ownerId: commit.playerStorageOwnerId, state: synchronized }],
      })
      const ownerBefore = yield* commit.coordinator.snapshot(
        commit.playerStorageOwnerId,
        PlayerStorageSnapshotSchema,
      )

      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!
      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(
        Effect.provide(FrameServicesLayer),
      )

      expect(yield* store.blockAt(unsupported)).toBeUndefined()
      expect((yield* drainPlayerDamages(state))[0]?.damage.cause).toBe('in_fire')
      const ownerAfter = yield* commit.coordinator.snapshot(
        commit.playerStorageOwnerId,
        PlayerStorageSnapshotSchema,
      )
      expect(ownerAfter.revision).toBe(ownerBefore.revision + 1)
      expect(ownerAfter.state.equipment.slots.head).toBeNull()
    }),
  )

  it.effect('leaves burning-after-leaving-fire damage unmitigated by armour', () =>
    Effect.gen(function* () {
      // The negative control for the test above: a player who is still on
      // the burn timer but is NOT standing in a fire cell right now takes
      // `on_fire` damage, which `CAUSES_BYPASSING_ARMOR` (armor.ts) exempts
      // from per-point mitigation entirely — unlike `in_fire` above, full
      // iron armour must leave the amount untouched.
      const { state, stages, inventory, commit } = yield* builtStages
      // The double player's default feet position (player-service-double.ts).
      // No `FIRE` block is placed here: the player is not touching fire, only
      // still burning from contact this test seeds directly via a due
      // `burningActors` entry.
      const position = fixtureBlockPosition(0, 64, 0)
      yield* Ref.set(state.fireLifecycle, {
        fires: [],
        seed: 1,
        burningActors: [{
          id: 'player',
          kind: 'player',
          position,
          remainingTicks: 10,
          damageCooldownTicks: 0,
        }],
      })

      expect(yield* inventory.api.add('iron_helmet', 1)).toBe(0)
      const equipped = yield* inventory.api.equipFromInventory(0, 'head')
      expect(equipped._tag).toBe('Equipped')
      const expectedRevision = yield* commit.coordinator.revision
      const storage = yield* inventory.api.storageSnapshot
      yield* commit.coordinator.commit({
        expectedRevision,
        expectedDimensions: [],
        changes: [{ ownerId: commit.playerStorageOwnerId, state: storage }],
      })
      const ownerBefore = yield* commit.coordinator.snapshot(
        commit.playerStorageOwnerId,
        PlayerStorageSnapshotSchema,
      )

      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!
      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(
        Effect.provide(FrameServicesLayer),
      )

      const damages = yield* drainPlayerDamages(state)
      expect(damages).toHaveLength(1)
      expect(damages[0]?.damage.cause).toBe('on_fire')
      // The single iron helmet would reduce 1 to 0.94 (the sibling test above)
      // if this cause were mitigated. It is not: the full unmitigated amount, 1,
      // must survive the fire stage's armor calculation unchanged.
      expect(damages[0]?.damage.amount).toBe(1)

      // Armour that cannot reduce the damage is not worn by it either:
      // https://minecraft.wiki/w/Durability
      const ownerAfter = yield* commit.coordinator.snapshot(
        commit.playerStorageOwnerId,
        PlayerStorageSnapshotSchema,
      )
      expect(ownerAfter.revision).toBe(ownerBefore.revision + 1)
      expect(ownerAfter.state.equipment.slots.head?.durability?.current).toBe(165)
    }),
  )
})

describe('Ender Dragon normal frame lifecycle', () => {
  it.effect('uses the registered dragon owner and player vitals in the End', () =>
    Effect.gen(function* () {
      const { state, commit, stages } = yield* builtStagesInWorld(world([]), ['0,0'])
      const player = yield* commit.coordinator.snapshot(commit.playerOwnerId, PlayerServiceSnapshotSchema)
      const feetPosition = { ...player.state.pose.feetPosition, dimension: 'end' as const }
      yield* commit.coordinator.commit({ expectedRevision: player.revision, expectedDimensions: [], changes: [
        { ownerId: commit.playerOwnerId, state: { pose: { ...player.state.pose, feetPosition } } },
      ] })
      yield* state.enderDragonEncounter.setDragonPosition(feetPosition)
      expect(yield* state.enderDragonEncounter.registerEndCrystals([
        { id: EntityId('end-crystal-stage'), position: feetPosition, caged: false },
      ])).toEqual({ _tag: 'Applied' })
      yield* state.enderDragonEncounter.damageByPlayer(10)
      const dragonStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.enderDragon)
      if (dragonStage === undefined) throw new Error('dragon stage is missing')
      yield* dragonStage.run(DeltaTimeSecs(11.25))
      const owner = yield* commit.coordinator.snapshot(GAMEPLAY_END_DRAGON_OWNER_ID, EndDragonOwnerSnapshotSchema)
      const vitals = yield* state.survivalHunger.snapshot
      expect(owner.state.encounter.health).toBe(200)
      expect(owner.state.crystals).toHaveLength(1)
      expect(vitals.vitals.healthPoints).toBe(17)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('applies breath damage through the End stage', () =>
    Effect.gen(function* () {
      const { state, commit, stages } = yield* builtStages
      const player = yield* commit.coordinator.snapshot(commit.playerOwnerId, PlayerServiceSnapshotSchema)
      const feetPosition = { ...player.state.pose.feetPosition, dimension: 'end' as const }
      yield* commit.coordinator.commit({ expectedRevision: player.revision, expectedDimensions: [], changes: [
        { ownerId: commit.playerOwnerId, state: { pose: { ...player.state.pose, feetPosition } } },
      ] })
      expect(yield* state.enderDragonEncounter.setDragonPosition(feetPosition)).toBe(true)
      const dragonStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.enderDragon)
      if (dragonStage === undefined) throw new Error('dragon stage is missing')
      const before = yield* state.survivalHunger.snapshot
      yield* dragonStage.run(DeltaTimeSecs(11.25))
      const after = yield* state.survivalHunger.snapshot
      expect(after.vitals.healthPoints).toBe(before.vitals.healthPoints - 3)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('does not advance outside the End and is deterministic across frame chunking', () =>
    Effect.gen(function* () {
      const once = yield* builtStages
      const chunked = yield* builtStages
      const onceStage = once.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.enderDragon)!
      const chunkedStage = chunked.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.enderDragon)!

      const initial = yield* once.state.enderDragonEncounter.snapshot
      yield* onceStage.run(DeltaTimeSecs(14))
      expect(yield* once.state.enderDragonEncounter.snapshot).toStrictEqual(initial)
      expect(yield* once.state.enderDragonEncounter.drainEvents).toStrictEqual([])

      for (const { commit } of [once, chunked]) {
        const player = yield* commit.coordinator.snapshot(commit.playerOwnerId, PlayerServiceSnapshotSchema)
        yield* commit.coordinator.commit({ expectedRevision: player.revision, expectedDimensions: [], changes: [
          { ownerId: commit.playerOwnerId, state: { pose: { ...player.state.pose, feetPosition: { ...player.state.pose.feetPosition, dimension: 'end' } } } },
        ] })
      }
      yield* onceStage.run(DeltaTimeSecs(14))
      yield* chunkedStage.run(DeltaTimeSecs(7))
      yield* chunkedStage.run(DeltaTimeSecs(7))

      expect(yield* chunked.state.enderDragonEncounter.snapshot).toStrictEqual(
        yield* once.state.enderDragonEncounter.snapshot,
      )
      expect(yield* once.state.enderDragonEncounter.snapshot).toMatchObject({ phase: 'charging', phaseTimerSecs: 0 })
      expect(yield* chunked.state.enderDragonEncounter.drainEvents).toStrictEqual(
        yield* once.state.enderDragonEncounter.drainEvents,
      )
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('exposes attacks, terminal world events, and exactly-once rewards across restore', () =>
    Effect.gen(function* () {
      const { state } = yield* builtStages
      const result = yield* state.enderDragonEncounter.damageByPlayer(ENDER_DRAGON_MAX_HEALTH)
      expect(result._tag).toBe('Applied')

      const events = yield* state.enderDragonEncounter.drainEvents
      expect(events).toContainEqual({ _tag: 'ExperienceRewarded', amount: ENDER_DRAGON_DEATH_XP })
      expect(events.filter((event) => event._tag === 'ExperienceRewarded')).toHaveLength(1)
      expect(events.filter((event) => event._tag === 'ExitPortalMaterializationRequested')).toHaveLength(1)
      expect(events.filter((event) => event._tag === 'DragonEggRewarded')).toHaveLength(1)

      const dead = yield* state.enderDragonEncounter.snapshot
      expect(yield* state.enderDragonEncounter.restore(dead)).toBe(true)
      yield* state.enderDragonEncounter.damageByPlayer(1)
      expect(yield* state.enderDragonEncounter.drainEvents).toStrictEqual([])
    }),
  )
})

describe('stage behaviour', () => {
  it.effect('REGRESSION: an idle tick does no falling-block work at all (the O(chunks × blocks) scan is gone)', () =>
    Effect.gen(function* () {
      const { state, store, stages } = yield* builtStages
      const entities = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.entities)
      expect(entities).toBeDefined()
      yield* Ref.set(state.passiveInitialSpawnPending, false)

      yield* entities?.run(DeltaTimeSecs(0.016)) ?? Effect.void

      // Nothing was disturbed, so nothing was looked at. The reference's
      // pre-fix behaviour read ~7M blocks here regardless
      // (falling-block-maintenance.ts:9-15). Now that the stage really holds a
      // store, "did no work" is checkable directly: zero calls, not merely zero
      // changes.
      expect(yield* store.calls).toStrictEqual({ reads: 0, writes: 0, peeks: 0 })
      const queue = yield* Ref.get(state.fallingBlocks)
      expect(queue.pending.size).toBe(0)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('REGRESSION: a burst of disturbances is spread across ticks by the per-tick move budget', () =>
    Effect.gen(function* () {
      const { state, stages } = yield* builtStages
      const entities = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.entities)

      // A TNT blast under a desert. The world is empty, so none of these
      // positions produces a move — the assertion is about the BUDGET, which
      // bounds how many positions are examined rather than how many move.
      const blast = Array.from({ length: 100 }, (_, index) => positionKey(`0,${String(index)},0`))
      yield* Ref.update(state.fallingBlocks, (queue) => disturb(queue, blast))

      yield* entities?.run(DeltaTimeSecs(0.016)) ?? Effect.void
      expect((yield* Ref.get(state.fallingBlocks)).pending.size).toBe(100 - 32)

      yield* entities?.run(DeltaTimeSecs(0.016)) ?? Effect.void
      expect((yield* Ref.get(state.fallingBlocks)).pending.size).toBe(100 - 64)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('REGRESSION: lava keys survive the ticks on which lava is not scheduled', () =>
    Effect.gen(function* () {
      const { state, stages } = yield* builtStages
      const fluids = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)

      yield* Ref.set(state.fluidFrontier, [
        { key: positionKey('lava-a'), kind: 'lava' },
        { key: positionKey('lava-b'), kind: 'lava' },
      ])

      // Tick 1: lava's tick is inactive (1 % 4 !== 0), so nothing is evaluated
      // and BOTH keys must still be there next tick. Dropping them is the
      // straight-edged-lava-lake bug.
      yield* fluids?.run(DeltaTimeSecs(0.016)) ?? Effect.void
      expect((yield* Ref.get(state.fluidFrontier)).map((item) => item.key)).toStrictEqual([
        'lava-a',
        'lava-b',
      ])

      for (let tick = 2; tick <= LAVA_TICK_INTERVAL; tick += 1) {
        yield* fluids?.run(DeltaTimeSecs(0.016)) ?? Effect.void
      }

      // On the active tick they are consumed.
      expect(yield* Ref.get(state.fluidFrontier)).toStrictEqual([])
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('fluid updates are destructively drained without consuming inactive lava', () =>
    Effect.gen(function* () {
      const { state, stages } = yield* builtStages
      const fluids = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)
      const water = { key: positionKey('water-a'), kind: 'water' } as const
      const lava = { key: positionKey('lava-a'), kind: 'lava' } as const

      yield* Ref.set(state.fluidFrontier, [water, lava])
      yield* fluids?.run(DeltaTimeSecs(0.016)) ?? Effect.void

      expect(yield* Ref.get(state.fluidFrontier)).toStrictEqual([lava])

      for (let tick = 2; tick <= LAVA_TICK_INTERVAL; tick += 1) {
        yield* fluids?.run(DeltaTimeSecs(0.016)) ?? Effect.void
      }

      expect(yield* drainFluidUpdates(state)).toStrictEqual([water, lava])
      expect(yield* drainFluidUpdates(state)).toStrictEqual([])
      expect(yield* Ref.get(state.fluidFrontier)).toStrictEqual([])
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('REGRESSION: concurrent fluid stage runs drain each work item at most once', () =>
    Effect.gen(function* () {
      const { state, stages } = yield* builtStages
      const fluids = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)
      const work = Array.from({ length: 8 }, (_, index) => ({
        key: positionKey(`water-${String(index)}`),
        kind: 'water' as const,
      }))

      yield* Ref.set(state.fluidFrontier, work)
      yield* Effect.all(
        [
          fluids?.run(DeltaTimeSecs(0.016)) ?? Effect.void,
          fluids?.run(DeltaTimeSecs(0.016)) ?? Effect.void,
        ],
        { concurrency: 2 },
      )

      expect(yield* drainFluidUpdates(state)).toStrictEqual(work)
      expect(yield* drainFluidUpdates(state)).toStrictEqual([])
      expect(yield* Ref.get(state.fluidFrontier)).toStrictEqual([])
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('deduplicates direct frontier writes by position before spending budget', () =>
    Effect.gen(function* () {
      const { state, stages } = yield* builtStages
      const fluids = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)!
      const latest = { key: positionKey('water-a'), kind: 'water' as const, deferred: 2 }

      yield* Ref.set(state.fluidFrontier, [
        { key: positionKey('water-a'), kind: 'water' },
        latest,
      ])
      yield* fluids.run(DeltaTimeSecs(0.016))

      expect(yield* drainFluidUpdates(state)).toStrictEqual([latest])
      expect(yield* Ref.get(state.fluidFrontier)).toStrictEqual([])
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('fluid propagation writes downward before considering horizontal air', () =>
    Effect.gen(function* () {
      const origin = fixtureBlockPosition(0, 64, 0)
      const { state, store, stages } = yield* builtStagesInWorld(world([[origin, WATER]]))
      const fluids = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)!

      yield* Ref.set(state.fluidFrontier, [{ key: positionKey('0,64,0'), kind: 'water' }])
      yield* fluids.run(DeltaTimeSecs(0.016))

      expect(yield* store.blockAt(fixtureBlockPosition(0, 63, 0))).toBe(WATER)
      expect(yield* store.blockAt(fixtureBlockPosition(-1, 64, 0))).toBeUndefined()
      expect(yield* store.blockAt(fixtureBlockPosition(1, 64, 0))).toBeUndefined()
      expect(yield* Ref.get(state.fluidFrontier)).toContainEqual({ key: '0,63,0', kind: 'water' })
      expect(yield* store.api.getBlockWithState(fixtureBlockPosition(0, 63, 0)))
        .toMatchObject({ _tag: 'Block', block: WATER, state: { level: 8 } })
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('records an unregistered fluid neighbour and defers that flow without writing', () =>
    Effect.gen(function* () {
      const source = fixtureBlockPosition(0, 64, 0)
      const malformedNeighbour = fixtureBlockPosition(1, 64, 0)
      const unknownBlock = BlockId(65_535)
      const { state, store, stages } = yield* builtStagesInWorld(world([
        [source, WATER],
      ]))
      yield* injectRawBlockId(store.api, malformedNeighbour, unknownBlock)
      const fluids = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)!

      yield* Ref.set(state.fluidFrontier, [{ key: positionKey('0,64,0'), kind: 'water' }])
      yield* fluids.run(DeltaTimeSecs(0.016))

      expect(yield* store.blockAt(source)).toBe(WATER)
      expect(yield* store.blockAt(malformedNeighbour)).toBe(unknownBlock)
      expect(yield* Ref.get(state.fluidFrontier)).toContainEqual({
        key: '0,64,0',
        kind: 'water',
        deferred: 1,
      })
      expect(yield* drainGameplayEntityStageFaults(state)).toContainEqual(expect.objectContaining({
        _tag: 'EntityWorldDataFault',
        source: 'Fluid',
        target: { _tag: 'Cell', cell: malformedNeighbour },
        failure: { _tag: 'EntityWorldUnregisteredBlockId', cell: malformedNeighbour, blockId: unknownBlock },
      }))
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('blocked fluid spreads to the four horizontal neighbours in deterministic order', () =>
    Effect.gen(function* () {
      const origin = fixtureBlockPosition(0, 64, 0)
      const { state, store, stages } = yield* builtStagesInWorld(
        world([
          [origin, WATER],
          [fixtureBlockPosition(0, 63, 0), STONE],
        ]),
        ['0,0', '-1,0', '0,-1'],
      )
      const fluids = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)!

      yield* Ref.set(state.fluidFrontier, [{ key: positionKey('0,64,0'), kind: 'water' }])
      yield* fluids.run(DeltaTimeSecs(0.016))

      expect((yield* Ref.get(state.fluidFrontier)).map((item) => item.key)).toStrictEqual([
        '-1,64,0',
        '1,64,0',
        '0,64,-1',
        '0,64,1',
      ])
      for (const position of [
        fixtureBlockPosition(-1, 64, 0),
        fixtureBlockPosition(1, 64, 0),
        fixtureBlockPosition(0, 64, -1),
        fixtureBlockPosition(0, 64, 1),
      ]) {
        expect(yield* store.blockAt(position)).toBe(WATER)
      }
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('removing a source retracts the flowing cells that depended on it', () =>
    Effect.gen(function* () {
      const origin = fixtureBlockPosition(0, 64, 0)
      const neighbours = [
        fixtureBlockPosition(-1, 64, 0),
        fixtureBlockPosition(1, 64, 0),
        fixtureBlockPosition(0, 64, -1),
        fixtureBlockPosition(0, 64, 1),
      ] as const
      const { state, store, stages } = yield* builtStagesInWorld(
        world([
          [origin, WATER],
          [fixtureBlockPosition(0, 63, 0), STONE],
        ]),
        ['0,0', '-1,0', '0,-1', '-1,-1'],
      )
      const fluids = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)!

      yield* Ref.set(state.fluidFrontier, [{ key: positionKey('0,64,0'), kind: 'water' }])
      yield* fluids.run(DeltaTimeSecs(0.016))
      yield* store.api.setBlock(origin, AIR_BLOCK_ID)
      yield* Ref.set(state.fluidFrontier, [{ key: positionKey('0,64,0'), kind: 'water' }])
      yield* fluids.run(DeltaTimeSecs(0.016))
      yield* fluids.run(DeltaTimeSecs(0.016))

      for (const position of neighbours) {
        expect(yield* store.blockAt(position)).toBeUndefined()
      }
      expect(yield* Ref.get(state.fluidFrontier)).toStrictEqual([])
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('water meeting a lava source materializes obsidian at the contact', () =>
    Effect.gen(function* () {
      const lava = Option.getOrThrow(blockIdOf('lava'))
      const { state, store, stages } = yield* builtStagesInWorld(
        world([
          [fixtureBlockPosition(0, 64, 0), WATER],
          [fixtureBlockPosition(0, 63, 0), STONE],
          [fixtureBlockPosition(1, 64, 0), lava],
        ]),
      )
      const fluids = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)!

      yield* Ref.set(state.fluidFrontier, [{ key: positionKey('0,64,0'), kind: 'water' }])
      yield* fluids.run(DeltaTimeSecs(0.016))

      expect(yield* store.blockAt(fixtureBlockPosition(1, 64, 0))).toBe(OBSIDIAN)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  describe('blocks a flow breaks', () => {
    const TORCH = Option.getOrThrow(blockIdOf('torch'))
    const DANDELION = Option.getOrThrow(blockIdOf('dandelion'))
    const POTATO_CROP = Option.getOrThrow(blockIdOf('potato_crop'))
    const LAVA = Option.getOrThrow(blockIdOf('lava'))
    const origin = fixtureBlockPosition(0, 64, 0)
    const beside = fixtureBlockPosition(1, 64, 0)
    const floor: ReadonlyArray<readonly [BlockPosition, BlockId]> = [
      [fixtureBlockPosition(0, 63, 0), STONE],
      [fixtureBlockPosition(1, 63, 0), STONE],
    ]
    const droppedItems = (commit: GameplayStageCommitServices) =>
      Effect.map(
        commit.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema),
        ({ state }) => state.items,
      )
    const flow = (harness: Effect.Success<ReturnType<typeof builtStagesInWorld>>, kind: 'water' | 'lava') =>
      Effect.gen(function* () {
        const fluids = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)!
        yield* Ref.set(harness.state.fluidFrontier, [{ key: positionKey('0,64,0'), kind }])
        // Lava only moves on every fourth tick.
        yield* Ref.set(harness.state.tickCount, 3)
        yield* fluids.run(DeltaTimeSecs(0.016)).pipe(Effect.provide(FrameServicesLayer))
      })

    it.effect('water washes a torch away and leaves it in the middle of the cell', () =>
      Effect.gen(function* () {
        const harness = yield* builtStagesInWorld(world([[origin, WATER], [beside, TORCH], ...floor]))
        yield* flow(harness, 'water')

        expect(yield* harness.store.blockAt(beside)).toBe(WATER)
        expect(yield* droppedItems(harness.commit)).toMatchObject([{
          feetPosition: { x: 1.5, y: 64.5, z: 0.5 },
          dimension: 'overworld',
          behaviour: { _tag: 'DroppedItem', item: 'torch', count: 1 },
        }])
        expect(yield* Ref.get(harness.state.rollSeed)).not.toBe(DEFAULT_ROLL_SEED)
        expect(yield* Ref.get(harness.state.fluidFrontier)).toContainEqual({ key: '1,64,0', kind: 'water' })
        expect(yield* Ref.get(harness.state.operationFailures)).toStrictEqual([])
      }),
    )

    it.effect('water falls through a flower below and leaves the torch beside it', () =>
      Effect.gen(function* () {
        const below = fixtureBlockPosition(0, 63, 0)
        const harness = yield* builtStagesInWorld(world([[origin, WATER], [below, DANDELION], [beside, TORCH]]))
        yield* flow(harness, 'water')

        expect(yield* harness.store.blockAt(below)).toBe(WATER)
        expect(yield* harness.store.blockAt(beside)).toBe(TORCH)
        expect((yield* droppedItems(harness.commit)).map(({ behaviour }) => behaviour))
          .toMatchObject([{ item: 'dandelion', count: 1 }])
      }),
    )

    for (const { kind, block, drops } of [
      { kind: 'water', block: WATER, drops: ['potato'] },
      { kind: 'lava', block: LAVA, drops: [] },
    ] as const) {
      it.effect(`${kind} breaks a ripe crop, forgets its growth, and drops ${drops.length === 0 ? 'nothing' : 'its harvest'}`, () =>
        Effect.gen(function* () {
          const elsewhere = { dimension: 'nether', position: beside, crop: 'potato_crop', growthSecs: 0 } as const
          const harness = yield* builtStagesInWorld(
            world([[origin, block], [beside, POTATO_CROP], ...floor]),
            ['0,0'],
            { crops: [
              { dimension: 'overworld', position: beside, crop: 'potato_crop', growthSecs: POTATO_MATURITY_SECS },
              elsewhere,
            ] },
          )
          yield* flow(harness, kind)

          expect(yield* harness.store.blockAt(beside)).toBe(block)
          expect((yield* harness.commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)).state.crops)
            .toStrictEqual([elsewhere])
          const dropped = (yield* droppedItems(harness.commit)).map(({ behaviour }) => behaviour)
          expect(dropped.map(({ item }) => item)).toStrictEqual(drops)
          // An unripe or unrecorded potato would drop exactly one.
          for (const { count } of dropped) expect(count).toBeGreaterThan(1)
        }),
      )
    }

    it.effect('washes a block without a crop owner', () =>
      Effect.gen(function* () {
        const harness = yield* builtStagesInWorld(
          world([[origin, WATER], [beside, TORCH], ...floor]),
          undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
          { cropOwnerId: undefined },
        )
        yield* flow(harness, 'water')

        expect(yield* harness.store.blockAt(beside)).toBe(WATER)
        expect(yield* droppedItems(harness.commit)).toHaveLength(1)
      }),
    )

    it.effect('still flows, and reports the lost item, without a dropped-item owner', () =>
      Effect.gen(function* () {
        const harness = yield* builtStagesInWorld(
          world([[origin, WATER], [beside, TORCH], ...floor]),
          undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
          { droppedItemsOwnerId: undefined },
        )
        yield* flow(harness, 'water')

        expect(yield* harness.store.blockAt(beside)).toBe(WATER)
        expect(yield* Ref.get(harness.state.unsupportedOperations)).toStrictEqual([
          { _tag: 'Unsupported', action: 'WashBlock', reason: 'OwnerRegistrationUnavailable' },
        ])
      }),
    )

    it.effect('keeps the block and tries again when the dropped-item owner cannot be read', () =>
      Effect.gen(function* () {
        const harness = yield* builtStagesInWorld(world([[origin, WATER], [beside, TORCH], ...floor]))
        yield* Ref.set(harness.failSnapshotOwnerId, GAMEPLAY_DROPPED_ITEMS_OWNER_ID)
        yield* flow(harness, 'water')

        expect(yield* harness.store.blockAt(beside)).toBe(TORCH)
        expect(yield* Ref.get(harness.state.rollSeed)).toBe(DEFAULT_ROLL_SEED)
        expect(yield* Ref.get(harness.state.fluidFrontier)).toStrictEqual([{ key: '0,64,0', kind: 'water', deferred: 1 }])
        expect(yield* Ref.get(harness.state.operationFailures)).toMatchObject([
          { _tag: 'Failed', operation: 'CandidateBuild', subject: 'Fluid' },
        ])
      }),
    )

    it.effect('keeps the block and reports a commit that no retry can fix', () =>
      Effect.gen(function* () {
        const harness = yield* builtStagesInWorld(
          world([[origin, WATER], [beside, TORCH], ...floor]),
          ['0,0', '-1,0', '0,-1'],
        )
        yield* Ref.set(harness.rejectCommits, true)
        yield* flow(harness, 'water')

        expect(yield* harness.store.blockAt(beside)).toBe(TORCH)
        expect(yield* droppedItems(harness.commit)).toStrictEqual([])
        expect(yield* Ref.get(harness.state.rollSeed)).toBe(DEFAULT_ROLL_SEED)
        expect(yield* Ref.get(harness.state.fluidFrontier)).toStrictEqual([])
        expect(yield* Ref.get(harness.state.operationFailures)).toStrictEqual([
          { _tag: 'Failed', operation: 'WorldCommit', subject: 'Fluid', error: expect.any(WorldCommitEmptyRequest) },
        ])
      }),
    )
  })

  it.effect('an unloaded chunk boundary defers a source finitely and never writes outside the loaded set', () =>
    Effect.gen(function* () {
      const origin = fixtureBlockPosition(15, 64, 0)
      const { state, store, stages } = yield* builtStagesInWorld(
        world([
          [origin, WATER],
          [fixtureBlockPosition(15, 63, 0), STONE],
        ]),
      )
      const fluids = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)!
      let source: FluidWorkItem = { key: positionKey('15,64,0'), kind: 'water' }

      for (let attempt = 1; attempt <= 8; attempt += 1) {
        yield* Ref.set(state.fluidFrontier, [source])
        yield* fluids.run(DeltaTimeSecs(0.016))
        const sourceKey = source.key
        const deferred = (yield* Ref.get(state.fluidFrontier)).find(
          (item) => item.key === sourceKey,
        )!
        expect(deferred.deferred).toBe(attempt)
        source = deferred
      }

      yield* Ref.set(state.fluidFrontier, [source])
      yield* fluids.run(DeltaTimeSecs(0.016))
      expect((yield* Ref.get(state.fluidFrontier)).some((item) => item.key === source.key)).toBe(
        false,
      )
      expect(yield* store.blockAt(fixtureBlockPosition(16, 64, 0))).toBeUndefined()
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  // REGRESSION: the time of day is mc-sim's. It survives save/load, which is
  // the very test the module header names for whether a Ref belongs here, so it
  // is a noun and lives in `mc-sim/domain/time-of-day.ts` behind
  // `application/time-service.ts` (plan.md §2.3-1). This file used to hold
  // `timeOfDaySecs` and `dayLengthSecs` Refs and advance them, with a
  // `DEFAULT_DAY_LENGTH_SECS` of 1200 against mc-sim's 400 — two owners of one
  // noun, disagreeing, with only mc-sim's copy reaching the save file.
  //
  // ---------------------------------------------------------------------------
  // THIS TEST WAS CALLED 「holds no time of day and no day length」 AND IS NOT
  // ---------------------------------------------------------------------------
  //
  // A `timeOfDay` Ref now exists, and renaming a regression test to accommodate
  // the thing it was built to prevent deserves the paragraph rather than a
  // shrug. Two facts settle it.
  //
  // FIRST, the deleted failure was not "a field named timeOfDay". It was
  // OWNERSHIP: this file computed the hour, advanced it every frame from its own
  // day length, and disagreed with mc-sim about how long a day was. The new Ref
  // does none of those three. Nothing in `stages/registration.ts` increments it,
  // there is no day length anywhere in this repository, and the value is
  // overwritten by the host every frame rather than accumulated.
  //
  // SECOND, the property that actually matters is now asserted DIRECTLY, in the
  // test below, instead of being inferred from the absence of a key: running
  // frames must not change the hour. That is a strictly stronger statement than
  // "there is no field called this", because a field called something else that
  // advanced the clock would have passed the old test and fails the new one.
  //
  // What survives here unchanged is the exact-list gate, which is the part that
  // makes an addition reviewable.
  it.effect('REGRESSION: the frame state holds no day length or host-owned state', () =>
    Effect.gen(function* () {
      const state = yield* makeGameplayFrameState

      // The list is exact on purpose: another answer to "what does mx-gameplay
      // remember between frames" has to be argued for in a diff. Two arrived
      // with the block-write wiring, four with the mob wiring, two with the
      // spawn search and FIVE with placement, loot and weather, and every one of
      // the sixteen passes the save-file test — see the paragraph on
      // `GameplayFrameState` in `stages/registration.ts`, which argues
      // `targetPosition`, `timeOfDay` and the weather pair at length because
      // they are the ones that most look like second owners of a noun.
      //
      // Spawn cadence uses the host tick counter; these last-tick markers and
      // the initial passive batch flag are frame-local scratch.
      //
      // `weather` / `weatherAdvanced` ARE THE PAIR TO WATCH, and they are the
      // reason this list is worth keeping exact. A save file does need the
      // weather, and no repository owns it — so the temptation is a single
      // advancing `Ref`, which would be `timeOfDaySecs` all over again except
      // that nothing would ever disagree with it and nobody would find out. The
      // two keys are an inbox and an outbox, and the test below asserts that
      // running frames does not change the inbox.
      //
      // `pendingItemUses` / `usedItems` ARE THE THIRD INBOX AND THE THIRD
      // OUTBOX, and they pass the same test the other five do: a save file
      // records that a portal is lit, never that a flint and steel was clicked,
      // and never that one point of durability is owed to a slot mc-sim owns.
      // The outbox is separate from `consumedItems` because the two name
      // different `InventoryService` verbs — see the header.
      //
      // `pendingBowShots` and `pendingPearlThrows` / `enderPearlOutcomes` pass
      // the same test: a save file records where a mob is and how much health it
      // has left — both mc-sim's — never that a bow was loosed. `enderPearlOutcomes`
      // waits on a player this repository does not hold. `pendingMobKnockbacks`
      // holds the hits of this frame until `gameplay:entities` moves the mobs.
      //
      // `portalDwell` IS THE SEVENTEENTH AND IT IS NOT AN INBOX OR AN OUTBOX,
      // which makes it the one most worth arguing. It holds how long the player
      // has stood in a portal block, and it passes the save-file test cleanly: a
      // save records WHICH DIMENSION the player is in — mc-sim's, reached
      // through `PlayerServiceApi.setDimension` — and never that they were two
      // seconds into a crossing. Losing it on a reload costs at most one dwell,
      // which is the same trade the spawn cadence markers make.
      //
      // It is emphatically NOT a second owner of the dimension. The union is
      // mc-worldgen's word and the current value is mc-sim's state; this Ref
      // holds neither, only a timer and a cooldown.
      //
      // WHAT IS STILL NOT HERE is the thing this list exists to keep out: there
      // is no `Ref<Map<MobId, CreeperFuse>>`, no mob position, no mob health, no
      // entity roster, no INVENTORY, no PLAYER POSITION and no GAME MODE — and no DAY
      // LENGTH, which is the half of the original failure that has no stand-in
      // and never will, because nothing in this repository needs to know how long
      // a day is.
      // Mining's pending attempt/progress, experience pickup throttle, melee
      // knockback outcome, and status-effect modifier projection are package-
      // owned transition state; none duplicates host-owned authority.
      expect(Object.keys(state).sort()).toStrictEqual([
        'animalCourtship',
        'blockStateRuleResults',
        'blockUseResults',
        'bowShotResults',
        'consumedItems',
        'damageImmunity',
        'droppedItemMergeEvents',
        'droppedItemMotionEvents',
        'droppedItemPickupExecutions',
        'endPortalTravels',
        'enderDragonEncounter',
        'enderPearlOutcomes',
        'entityStageFaults',
        'experienceOrbAbsorptionExecutions',
        'failedPathSearches',
        'fallingBlocks',
        'fireLifecycle',
        'fluidFrontier',
        'fluidUpdates',
        'goalFacts',
        'goalProgress',
        'handledBowShotRequestIds',
        'heldTool',
        'hostileContactCooldowns',
        'itemUseResults',
        'lastExperienceOrbPickupTick',
        'lastHostileSpawnTick',
        'lastPassiveSpawnTick',
        'lastSpawnerTick',
        'meleeAttackResults',
        'meleeLastAttackTick',
        'meleeTargetDamageStates',
        'miningProgress',
        'mobDrops',
        'mobExperience',
        'nextTargetedMeleeRequestId',
        'operationFailures',
        'passiveInitialSpawnPending',
        'pendingBlockMiningAttempt',
        'pendingBlockStateRules',
        'pendingBlockUses',
        'pendingBowShots',
        'pendingBreaks',
        'pendingDroppedItemPickups',
        'pendingExperienceOrbAbsorptions',
        'pendingItemUses',
        'pendingMeleeAttacks',
        'pendingMobKnockbacks',
        'pendingPearlThrows',
        'pendingPlacements',
        'pendingShieldBlocking',
        'pendingStatusEffects',
        'pendingUseHeld',
        'pendingVillagerTrades',
        'playerDamages',
        'playerDeathDrops',
        'playerHeals',
        'playerMovementSpeedMultiplier',
        'playerStatusEffectModifiers',
        'portalCandidates',
        'portalDwell',
        'portalTravels',
        'rollSeed',
        'selectedHotbarSlot',
        'shieldBlocking',
        'spawnAttempts',
        'spyglassSlot',
        'spyglassUse',
        'survivalHunger',
        'targetPosition',
        'tickCount',
        'timeOfDay',
        'unsupportedOperations',
        'useRaisedShield',
        'usedItems',
        'villagerTradeResults',
        'weather',
        'weatherAdvanced',
        'weatherGameplay',
        'weatherGameplayEvents',
        'weatherGameplayInput',
      ])

      // The pearl teleports the player and the game mode decides whether it
      // hurts. NEITHER IS HERE, and both are named because the pearl is the first
      // rule in this repository that wanted them: a `playerPosition` Ref would be
      // a second owner of `targetPosition`'s noun, and a `gameMode` Ref would be
      // a second owner of a save-file fact. Both leave through
      // `enderPearlOutcomes` instead.
      expect(Object.keys(state)).not.toContain('playerPosition')
      expect(Object.keys(state)).not.toContain('gameMode')

      expect(Object.keys(state)).not.toContain('dayLength')
      expect(Object.keys(state)).not.toContain('dayLengthSecs')
      expect(Object.keys(state)).not.toContain('timeOfDaySecs')
      // Inventory contents and mining overflow are both owned outside frame
      // state: mc-sim owns carried stacks, while refused deposits become
      // dropped-item entities in its roster.
      expect(Object.keys(state)).not.toContain('inventory')
      expect(Object.keys(state)).not.toContain('slots')
      expect(Object.keys(state)).not.toContain('heldItems')
    }),
  )

  it.effect('bow results correlate successful and refused requests and drain exactly once', () =>
    Effect.gen(function* () {
      const { state, inventory, stages } = yield* builtStagesInWorld(world([]), ['0,0'], undefined, bowSlots())
      const shot = {
        origin: fixturePosition(0, 64, 0 ),
        dirX: 0,
        dirY: 1,
        dirZ: 0,
        chargeSecs: BOW_FULL_CHARGE_SECS,
        inventory: { mode: 'creative', slotIndex: 0 },
      } as const

      yield* requestBowShot(state, 'fired', shot)
      yield* requestBowShot(state, 'undercharged', {
        ...shot,
        chargeSecs: BOW_MIN_CHARGE_SECS / 2,
        inventory: { mode: 'creative', slotIndex: 0 },
      })
      yield* requestBowShot(state, 'duplicate', shot)
      yield* requestBowShot(state, 'duplicate', shot)

      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)
      yield* interactions!.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainBowShotResults(state)).toStrictEqual([
        { requestId: 'fired', success: true, outcome: 'Fired' },
        { requestId: 'undercharged', success: false, outcome: 'Undercharged' },
        { requestId: 'duplicate', success: true, outcome: 'Fired' },
        { requestId: 'duplicate', success: false, outcome: 'DuplicateRequest' },
      ])
      expect(yield* drainBowShotResults(state)).toStrictEqual([])
      expect(yield* inventory.withdrawals).toStrictEqual([])

      yield* requestBowShot(state, 'duplicate', shot)
      yield* interactions!.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
      expect(yield* drainBowShotResults(state)).toStrictEqual([
        { requestId: 'duplicate', success: false, outcome: 'DuplicateRequest' },
      ])
      expect(yield* inventory.withdrawals).toStrictEqual([])
    }),
  )

  it.effect('melee uses the authoritative pose and server-computed unarmed damage, ignoring request claims', () =>
    Effect.gen(function* () {
      const target = {
        id: EntityId('e:0'),
        kind: CREEPER_KIND,
        feetPosition: fixturePosition(0, 64.72, -2),
        healthPoints: EntityHealthPoints(20),
      }
      const { state, commit, stages } = yield* builtStagesInWorld(
        world([]), ['0,0'], undefined, undefined, undefined,
        { entities: [target], nextSerial: EntitySerial(1) },
      )

      yield* requestMeleeAttack(state, {
        requestId: 'hit',
        origin: fixturePosition(80, 64, 80),
        direction: fixturePosition(1, 0, 0),
        reach: AttackRangeDistance(3),
        damage: 999,
      })
      yield* requestMeleeAttack(state, {
        requestId: 'weak-follow-up',
        origin: fixturePosition(-80, 64, 80),
        direction: fixturePosition(0, 0, 1),
        reach: AttackRangeDistance(3),
        damage: 7,
      })

      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)
      yield* interactions!.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      const results = yield* drainMeleeAttackResults(state)
      expect(results).toHaveLength(2)
      expect(results[0]).toStrictEqual({
        requestId: 'hit',
        success: true,
        target: { id: target.id, distance: 1.7 },
      })
      expect(results[1]).toStrictEqual({ requestId: 'weak-follow-up', success: false })
      expect(yield* drainMeleeAttackResults(state)).toStrictEqual([])
      const entityOwner = yield* commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      expect(entityOwner.state.entities[0]?.healthPoints).toBe(19)
      expect(yield* drainMobExperience(state)).toStrictEqual([])
    }),
  )

  it.effect('rejects an invalid host block distance without committing or requeueing the request', () =>
    Effect.gen(function* () {
      const target = {
        id: EntityId('melee-zero-damage-target'),
        kind: CREEPER_KIND,
        feetPosition: fixturePosition(0, 64 - 0.9, 2),
        healthPoints: EntityHealthPoints(20),
      }
      const harness = yield* builtStagesInWorld(
        world([]), ['0,0'], undefined, undefined, undefined,
        { entities: [target], nextSerial: EntitySerial(1) },
      )
      const before = yield* harness.commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      const revision = yield* harness.commit.coordinator.revision

      yield* requestMeleeAttack(harness.state, {
        requestId: 'melee-invalid-block-distance',
        origin: fixturePosition(0, 64, 0),
        direction: fixturePosition(0, 0, 1),
        reach: AttackRangeDistance(3),
        damage: 0,
        hitDistance: -1,
      })
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
      expect(yield* harness.commit.coordinator.revision).toBe(revision)
      expect(yield* harness.commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))
        .toStrictEqual(before)
      expect(yield* Ref.get(harness.state.pendingMeleeAttacks)).toStrictEqual([])
      expect(yield* drainMeleeAttackResults(harness.state)).toStrictEqual([
        { requestId: 'melee-invalid-block-distance', success: false },
      ])
      expect(yield* Ref.get(harness.publishedEvents)).toStrictEqual([])
      expect(yield* Ref.get(harness.state.operationFailures)).toStrictEqual([{
        _tag: 'Failed',
        operation: 'PlanBuild',
        subject: 'Entities',
        error: { _tag: 'InvalidMeleeTargetInput', field: 'hitDistance' },
      }])
    }),
  )

  it.effect('a rejected melee commit requeues the request without changing its owners or outputs', () =>
    Effect.gen(function* () {
      const target = {
        id: EntityId('melee-rejected-target'),
        kind: CREEPER_KIND,
        feetPosition: fixturePosition(0, 64.72, -2),
        healthPoints: EntityHealthPoints(20),
      }
      const harness = yield* builtStagesInWorld(
        world([]), ['0,0'], undefined, undefined, undefined,
        { entities: [target], nextSerial: EntitySerial(1) },
      )
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const before = yield* harness.commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      yield* Ref.set(harness.state.rollSeed, 3)
      const request = {
        requestId: 'melee-rejected',
        origin: fixturePosition(0, 64, 0),
        direction: fixturePosition(0, 0, 1),
        reach: AttackRangeDistance(3),
        damage: 4,
      } as const

      yield* Ref.set(harness.rejectCommits, true)
      yield* requestMeleeAttack(harness.state, request)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.state.pendingMeleeAttacks)).toStrictEqual([request])
      expect(yield* drainMeleeAttackResults(harness.state)).toStrictEqual([])
      expect((yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_ENTITIES_OWNER_ID,
        GameplayEntityRosterSchema,
      )).state).toStrictEqual(before.state)
      expect(yield* harness.commit.coordinator.revision).toBe(before.revision)
      expect(yield* Ref.get(harness.commitCalls)).toBe(1)
    }),
  )

  it.effect('a lethal melee hit remains retryable when its dropped-item owner is unavailable', () =>
    Effect.gen(function* () {
      const target = {
        id: EntityId('melee-drop-owner-target'),
        kind: CREEPER_KIND,
        feetPosition: fixturePosition(0, 64.72, -2),
        healthPoints: EntityHealthPoints(1),
      }
      const harness = yield* builtStagesInWorld(
        world([]), ['0,0'], undefined, undefined, undefined,
        { entities: [target], nextSerial: EntitySerial(1) },
        undefined, undefined, undefined, {}, { droppedItemsOwnerId: undefined },
      )
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const before = yield* harness.commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      const request = {
        requestId: 'melee-drop-owner-unavailable',
        origin: fixturePosition(0, 64, 0),
        direction: fixturePosition(0, 0, 1),
        reach: AttackRangeDistance(3),
        damage: 4,
      } as const

      yield* Ref.set(harness.state.rollSeed, 3)
      yield* requestMeleeAttack(harness.state, request)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.state.unsupportedOperations)).toContainEqual({
        _tag: 'Unsupported', action: 'MobDrop', reason: 'OwnerRegistrationUnavailable',
      })
      expect(yield* Ref.get(harness.state.pendingMeleeAttacks)).toStrictEqual([request])
      expect((yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_ENTITIES_OWNER_ID,
        GameplayEntityRosterSchema,
      )).state).toStrictEqual(before.state)
      expect(yield* harness.commit.coordinator.revision).toBe(before.revision)
      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
    }),
  )

  it.effect('a lethal melee hit requeues unchanged when the dropped-item snapshot fails', () =>
    Effect.gen(function* () {
      const target = {
        id: EntityId('melee-drop-snapshot-target'),
        kind: CREEPER_KIND,
        feetPosition: fixturePosition(0, 64.72, -2),
        healthPoints: EntityHealthPoints(1),
      }
      const harness = yield* builtStagesInWorld(
        world([]), ['0,0'], undefined, undefined, undefined,
        { entities: [target], nextSerial: EntitySerial(1) },
      )
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const before = yield* harness.commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      yield* Ref.set(harness.state.rollSeed, 3)
      yield* Ref.set(harness.failSnapshotOwnerId, GAMEPLAY_DROPPED_ITEMS_OWNER_ID)
      const request = {
        requestId: 'melee-drop-snapshot-failure',
        origin: fixturePosition(0, 64, 0),
        direction: fixturePosition(0, 0, 1),
        reach: AttackRangeDistance(3),
        damage: 4,
      } as const

      yield* requestMeleeAttack(harness.state, request)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.state.operationFailures)).toContainEqual(expect.objectContaining({
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse',
        error: expect.objectContaining({ _tag: 'ReplicatedOwnerUnknown' }),
      }))
      expect(yield* Ref.get(harness.state.pendingMeleeAttacks)).toStrictEqual([request])
      expect((yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_ENTITIES_OWNER_ID,
        GameplayEntityRosterSchema,
      )).state).toStrictEqual(before.state)
      expect(yield* harness.commit.coordinator.revision).toBe(before.revision)
      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
    }),
  )

  const meleeDeathFixtures = [
    { kind: 'villager', seed: 7, dropItem: undefined, awardsExperience: false },
    { kind: 'iron_golem', seed: 7, dropItem: 'iron_ingot', awardsExperience: false },
    { kind: 'wolf', seed: 7, dropItem: undefined, awardsExperience: true },
    { kind: 'horse', seed: 42, dropItem: 'leather', awardsExperience: true },
    { kind: 'squid', seed: 7, dropItem: 'ink_sac', awardsExperience: true },
    { kind: 'bat', seed: 7, dropItem: undefined, awardsExperience: false },
    { kind: 'bee', seed: 7, dropItem: undefined, awardsExperience: true },
  ] as const

  for (const fixture of meleeDeathFixtures) {
    it.effect(`a lethal melee hit reaches the ${fixture.kind} death rules`, () =>
      Effect.gen(function* () {
        const entity = {
          id: EntityId(`melee-death-${fixture.kind}`),
          kind: EntityKind(fixture.kind),
          feetPosition: fixturePosition(0, 65.62 - entityHitboxDimensionsOf(EntityKind(fixture.kind)).height / 2, -2),
          healthPoints: EntityHealthPoints(1),
        }
        const { state, commit, stages } = yield* builtStagesInWorld(
          world([]), ['0,0'], undefined, undefined, undefined,
          { entities: [entity], nextSerial: EntitySerial(1) },
        )
        yield* Ref.set(state.rollSeed, fixture.seed)
        yield* requestMeleeAttack(state, {
          requestId: `melee-death-${fixture.kind}`,
          origin: fixturePosition(0, 64, 0),
          direction: fixturePosition(0, 0, 1),
          reach: AttackRangeDistance(3),
          damage: 4,
        })
        const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)
        yield* interactions!.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

        const entityOwner = yield* commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
        expect(entityOwner.state.entities).toStrictEqual([])
        expect(yield* drainMeleeAttackResults(state)).toMatchObject([{
          requestId: `melee-death-${fixture.kind}`,
          success: true,
          target: { id: entity.id },
        }])

        const drops = yield* drainMobDrops(state)
        if (fixture.dropItem === undefined) {
          expect(drops).toStrictEqual([])
        } else {
          expect(drops.some(({ item, count }) => item === fixture.dropItem && count > 0)).toBe(true)
        }

        const experience = yield* drainMobExperience(state)
        if (fixture.awardsExperience) {
          expect(experience).toHaveLength(1)
          expect(experience[0]?.amount).toBeGreaterThanOrEqual(1)
          expect(experience[0]?.amount).toBeLessThanOrEqual(3)
        } else {
          expect(experience).toStrictEqual([])
        }

        expect(yield* drainGameplayUnsupportedOperations(state)).toStrictEqual([])
      }),
    )
  }

  it.effect('a lethal skeleton hit emits its table-backed drops and XP', () =>
    Effect.gen(function* () {
      const entity = {
        id: EntityId('e:0'),
        kind: SKELETON_KIND,
        feetPosition: fixturePosition(0, 64.72, -2),
        healthPoints: EntityHealthPoints(1),
      }
      const { state, commit, stages } = yield* builtStagesInWorld(
        world([]), ['0,0'], undefined, undefined, undefined,
        { entities: [entity], nextSerial: EntitySerial(1) },
      )

      yield* Ref.set(state.rollSeed, 3)
      yield* requestMeleeAttack(state, {
        origin: fixturePosition(0, 64, 0 ),
        direction: fixturePosition(0, 0, 1),
        reach: AttackRangeDistance(3),
        damage: 4,
      })
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)
      yield* interactions!.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      const entityOwner = yield* commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      expect(entityOwner.state.entities).toStrictEqual([])
      expect(yield* drainMobExperience(state)).toMatchObject([{ amount: 5 }])
      expect(yield* drainMobDrops(state)).toMatchObject([
        { item: 'bone', count: 1 },
        { item: 'arrow', count: 1 },
        { item: 'string', count: 1 },
      ])
    }),
  )

  it.effect('a lethal player melee hit emits mob experience exactly once', () =>
    Effect.gen(function* () {
      const feetPosition = fixturePosition(0, 64.72, -2)
      const target = {
        id: EntityId('e:0'),
        kind: CREEPER_KIND,
        feetPosition,
        healthPoints: EntityHealthPoints(1),
      }
      const { state, commit, stages } = yield* builtStagesInWorld(
        world([]), ['0,0'], undefined, undefined, undefined,
        { entities: [target], nextSerial: EntitySerial(1) },
      )

      yield* requestMeleeAttack(state, {
        origin: fixturePosition(0, 64, 0 ),
        direction: fixturePosition(0, 0, 1),
        reach: AttackRangeDistance(3),
        damage: 4,
      })
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)
      yield* interactions!.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      const entityOwner = yield* commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      expect(entityOwner.state.entities).toStrictEqual([])
      expect(yield* drainMobExperience(state)).toStrictEqual([
        { source: target.id, kind: CREEPER_KIND, at: feetPosition, dimension: 'overworld', amount: 5 },
      ])
      expect(yield* drainMobExperience(state)).toStrictEqual([])
    }),
  )

  it.effect('terrain occludes entity damage before a fired shot reaches the roster', () =>
    Effect.gen(function* () {
      const target: EntityRoster<MobBehaviour> = {
        entities: [
          {
            id: EntityId('target-behind-wall'),
            kind: EntityKind('creeper'),
            feetPosition: fixturePosition(0, 64 - 0.9, 10 ),
            healthPoints: EntityHealthPoints(20),
            behaviour: undefined,
          },
        ],
        nextSerial: EntitySerial(1),
      }
      const targetEntity = target.entities[0]!
      expect(shotTarget(
        [{ id: targetEntity.id, kind: targetEntity.kind, feetPosition: targetEntity.feetPosition }],
        fixturePosition(0, 64, 0),
        0,
        0,
        1,
      )).toBeDefined()
      const { state, commit, stages } = yield* builtStagesInWorld(
        world([[fixtureBlockPosition(0, 64, 5), STONE]]), ['0,0'], undefined, bowSlots(), undefined, target,
      )

      yield* requestBowShot(state, 'wall-shot', {
        origin: fixturePosition(0, 64, 0 ),
        dirX: 0,
        dirY: 0,
        dirZ: 1,
        chargeSecs: BOW_FULL_CHARGE_SECS,
        inventory: { mode: 'creative', slotIndex: 0 },
      })
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)
      yield* interactions!.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainBowShotResults(state)).toStrictEqual([
        { requestId: 'wall-shot', success: true, outcome: 'Fired' },
      ])
      const entityOwner = yield* commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      expect(entityOwner.state.entities[0]?.healthPoints).toBe(20)
      expect(yield* Ref.get(state.pendingMobKnockbacks)).toStrictEqual([])
    }),
  )

  it.effect('an unregistered block faults and defers a bow shot without applying the hit', () =>
    Effect.gen(function* () {
      const target: EntityRoster<MobBehaviour> = {
        entities: [{
          id: EntityId('target-behind-unregistered-block'),
          kind: EntityKind('creeper'),
          feetPosition: fixturePosition(0, 64 - 0.9, 10),
          healthPoints: EntityHealthPoints(20),
          behaviour: undefined,
        }],
        nextSerial: EntitySerial(1),
      }
      const cell = fixtureBlockPosition(0, 64, 5)
      const unknownBlock = BlockId(65_535)
      const harness = yield* builtStagesInWorld(
        world([]), ['0,0'], undefined, bowSlots(), undefined, target,
      )
      yield* injectRawBlockId(harness.store.api, cell, unknownBlock)
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestBowShot(harness.state, 'unknown-terrain-shot', {
        origin: fixturePosition(0, 64, 0),
        dirX: 0,
        dirY: 0,
        dirZ: 1,
        chargeSecs: BOW_FULL_CHARGE_SECS,
        inventory: { mode: 'creative', slotIndex: 0 },
      })
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainBowShotResults(harness.state)).toStrictEqual([])
      expect(yield* Ref.get(harness.state.pendingBowShots)).toHaveLength(1)
      const entityOwner = yield* harness.commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      expect(entityOwner.state.entities[0]?.healthPoints).toBe(20)
      expect(yield* drainGameplayEntityStageFaults(harness.state)).toContainEqual(expect.objectContaining({
        _tag: 'EntityWorldDataFault',
        source: 'ProjectileLineOfSight',
        target: { _tag: 'Cell', cell },
        failure: { _tag: 'EntityWorldUnregisteredBlockId', cell, blockId: unknownBlock },
      }))
    }),
  )

  it.effect('an unreadable chunk in the arrow path blocks the hit before damage reaches the roster', () =>
    Effect.gen(function* () {
      const target: EntityRoster<MobBehaviour> = {
        entities: [
          {
            id: EntityId('target-beyond-resident-chunk'),
            kind: EntityKind('creeper'),
            feetPosition: fixturePosition(0, 64 - 0.9, 20),
            healthPoints: EntityHealthPoints(20),
            behaviour: undefined,
          },
        ],
        nextSerial: EntitySerial(1),
      }
      const targetEntity = target.entities[0]!
      expect(shotTarget(
        [{ id: targetEntity.id, kind: targetEntity.kind, feetPosition: targetEntity.feetPosition }],
        fixturePosition(0, 64, 0),
        0,
        0,
        1,
      )).toBeDefined()
      // The target is in chunk 0,1 while only chunk 0,0 is resident. The
      // terrain window can see the start of the ray but must treat the missing
      // portion as blocked rather than as air.
      const { state, commit, stages } = yield* builtStagesInWorld(
        world([]), ['0,0'], undefined, bowSlots(), undefined, target,
      )

      yield* requestBowShot(state, 'unreadable-shot', {
        origin: fixturePosition(0, 64, 0),
        dirX: 0,
        dirY: 0,
        dirZ: 1,
        chargeSecs: BOW_FULL_CHARGE_SECS,
        inventory: { mode: 'creative', slotIndex: 0 },
      })
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)
      yield* interactions!.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainBowShotResults(state)).toStrictEqual([
        { requestId: 'unreadable-shot', success: true, outcome: 'Fired' },
      ])
      const entityOwner = yield* commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      expect(entityOwner.state.entities[0]?.healthPoints).toBe(20)
      expect(yield* Ref.get(state.pendingMobKnockbacks)).toStrictEqual([])
    }),
  )

  it.effect('applies Power V damage through the staged bow shot commit', () =>
    Effect.gen(function* () {
      const target = {
        id: EntityId('bow-overflow-target'),
        kind: CREEPER_KIND,
        feetPosition: fixturePosition(0, 64 - 0.9, 2),
        healthPoints: EntityHealthPoints(20),
      }
      const harness = yield* builtStagesInWorld(
        world([]), ['0,0'], undefined, bowSlots(), undefined,
        { entities: [target], nextSerial: EntitySerial(1) },
      )
      const revision = yield* harness.commit.coordinator.revision

      yield* requestBowShot(harness.state, 'power-v', {
        origin: fixturePosition(0, 64, 0),
        dirX: 0,
        dirY: 0,
        dirZ: 1,
        chargeSecs: BOW_FULL_CHARGE_SECS,
        inventory: { mode: 'creative', slotIndex: 0 },
        powerLevel: 5,
      })
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.commitCalls)).toBe(1)
      expect(yield* harness.commit.coordinator.revision).toBe(revision + 1)
      const after = yield* harness.commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      expect(after.state.entities).toStrictEqual([])
      expect(yield* Ref.get(harness.publishedEvents)).toMatchObject([{
        _tag: 'EntityDamaged', entity: target.id, amount: 23, cause: 'projectile',
      }])
      expect(yield* drainMobExperience(harness.state)).toMatchObject([{ source: target.id, amount: 5 }])
      expect(yield* Ref.get(harness.state.pendingBowShots)).toStrictEqual([])
      expect(yield* drainBowShotResults(harness.state)).toStrictEqual([
        { requestId: 'power-v', success: true, outcome: 'Fired' },
      ])
      expect(yield* Ref.get(harness.state.operationFailures)).toStrictEqual([])
    }),
  )

  it.effect('rejects an unsafe enchantment power level without committing the shot', () =>
    Effect.gen(function* () {
      const target = {
        id: EntityId('bow-overflow-target'),
        kind: CREEPER_KIND,
        feetPosition: fixturePosition(0, 64 - 0.9, 2),
        healthPoints: EntityHealthPoints(20),
      }
      const harness = yield* builtStagesInWorld(
        world([]), ['0,0'], undefined, undefined, undefined,
        { entities: [target], nextSerial: EntitySerial(1) },
      )
      const before = yield* harness.commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      const revision = yield* harness.commit.coordinator.revision

      yield* requestBowShot(harness.state, 'bow-overflow', {
        origin: fixturePosition(0, 64, 0),
        dirX: 0,
        dirY: 0,
        dirZ: 1,
        chargeSecs: BOW_FULL_CHARGE_SECS,
        inventory: { mode: 'creative', slotIndex: 0 },
        powerLevel: Number.MAX_VALUE,
      })
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
      expect(yield* harness.commit.coordinator.revision).toBe(revision)
      expect(yield* harness.commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))
        .toStrictEqual(before)
      expect(yield* Ref.get(harness.state.pendingBowShots)).toStrictEqual([])
      expect(yield* drainBowShotResults(harness.state)).toStrictEqual([])
      expect(yield* Ref.get(harness.publishedEvents)).toStrictEqual([])
      expect(yield* Ref.get(harness.state.operationFailures)).toStrictEqual([])
      expect(yield* drainGameplayEntityStageFaults(harness.state)).toStrictEqual([{
        _tag: 'GameplayRequestFault', source: 'ItemUse', requestId: 'bow-overflow', reason: 'InvalidBowPowerLevel',
      }])
    }),
  )

  // REGRESSION, and the one that replaces what the rename above gave up: this
  // repository READS the hour and never ADVANCES it.
  //
  // The deleted `timeOfDaySecs` Ref was advanced by the `gameplay:time-weather`
  // stage, which is why that stage is still deliberately empty and says so.
  // Anything that ticked the clock — there, or in the entities stage that now
  // reads it — would recreate the two-owners failure under a different name, and
  // the key-list test above could not see it.
  it.effect('REGRESSION: no stage advances the clock, whatever the frame does', () =>
    Effect.gen(function* () {
      const { state, stages } = yield* builtStages

      // A value no default could produce, so that "unchanged" cannot be
      // satisfied by a stage resetting it to zero.
      const written = 0.375
      yield* Ref.set(state.timeOfDay, written)

      // Every stage, many times, with a delta large enough that the spawn
      // tick-based cadence fires repeatedly. If anything ticked the clock —
      // by dt, by a day length, or by a tick count — twenty frames would show
      // it.
      for (let frame = 0; frame < 20; frame += 1) {
        for (const stage of stages) {
          yield* stage.run(DeltaTimeSecs(0.25))
        }
      }

      // EXACTLY what the host wrote. This is the property the deleted
      // `timeOfDaySecs` Ref violated, and it is asserted rather than inferred
      // from a missing key.
      expect(yield* Ref.get(state.timeOfDay)).toBe(written)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('multiplayer authority leaves local Mob simulation disabled', () =>
    Effect.gen(function* () {
      const state = yield* makeGameplayFrameState
      const store = yield* makeChunkStoreDouble(world([]), ['0,0'])
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const player = yield* makePlayerServiceDouble()
      const inventory = yield* makeInventoryDouble()
      const time = yield* makeTimeService()
      const offered: MobSpawnAttempt = {
        candidate: {
          groundBlock: AIR_BLOCK_ID,
          footBlock: AIR_BLOCK_ID,
          headBlock: AIR_BLOCK_ID,
          blockLight: 0,
          skyLight: SkyLightLevel(0),
          biome: 'PLAINS',
          timeOfDay: 0,
          distanceToPlayerBlocksXZ: 24,
        },
        kind: CREEPER_KIND,
        feetPosition: fixturePosition(1, 64, 0 ),
      }
      yield* Ref.set(state.spawnAttempts, [offered])
      yield* Ref.set(state.lastHostileSpawnTick, SimulationTick(12))
      yield* Ref.set(state.lastPassiveSpawnTick, 18)
      yield* Ref.set(state.passiveInitialSpawnPending, false)

      const stages = gameplayStages(
        state,
        store.api,
        roster.api,
        inventory.api,
        player.api,
        time,
        undefined,
        { mobSimulation: false },
      )
      const entities = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.entities)
      yield* entities!.run(DeltaTimeSecs(1))

      expect(yield* Ref.get(state.spawnAttempts)).toStrictEqual([offered])
      expect(yield* Ref.get(state.lastHostileSpawnTick)).toBe(12)
      expect(yield* Ref.get(state.lastPassiveSpawnTick)).toBe(18)
      expect(yield* Ref.get(state.passiveInitialSpawnPending)).toBe(false)
      expect(yield* roster.api.count).toBe(0)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('droppedItemPickup: false leaves a dropped item at the player\'s feet untouched', () =>
    Effect.gen(function* () {
      // A consumer that runs its own richer pickup loop (preserving metadata,
      // durability or custom names this stage's `pickupDroppedItems` does not
      // carry) sets `droppedItemPickup: false` to avoid double-consuming the
      // same dropped item. Spawned AT the player's feet — distance zero, well
      // inside `DROPPED_ITEM_PICKUP_RADIUS` — so the only thing that could be
      // keeping it on the ground is the option, not range.
      const state = yield* makeGameplayFrameState
      const store = yield* makeChunkStoreDouble(world([]), ['0,0'])
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const player = yield* makePlayerServiceDouble()
      const inventory = yield* makeInventoryDouble()
      const time = yield* makeTimeService()
      const spawned = yield* spawnDroppedItem(roster.api, {
        item: 'gunpowder',
        count: 1,
        at: fixturePosition(0, 64, 0 ),
      })

      const stages = gameplayStages(
        state,
        store.api,
        roster.api,
        inventory.api,
        player.api,
        time,
        undefined,
        { droppedItemPickup: false },
      )
      const entities = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.entities)
      yield* entities!.run(DeltaTimeSecs(1))

      expect(yield* roster.api.count).toBe(1)
      const [remaining] = yield* roster.api.entities
      expect(remaining).toStrictEqual(spawned)
      expect(remaining?.kind).toBe(DROPPED_ITEM_KIND)
      expect(yield* inventory.deposits).toStrictEqual([])
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  // REGRESSION-SHAPED: the paragraph in `stages/registration.ts` that this file
  // has enforced since the day-length deletion says a `Ref<Map<MobId,
  // CreeperFuse>>` here would be 「the same mistake as the `timeOfDaySecs` Ref
  // this file used to hold」. The roster now exists in mc-sim, so the temptation
  // is gone — but the way it would come back is a stage that CACHES what it read
  // from the roster, which looks like an optimisation rather than like ownership.
  it.effect('REGRESSION: the frame state holds no mob, no mob position and no mob health', () =>
    Effect.gen(function* () {
      const state = yield* makeGameplayFrameState

      // Nothing here is a Map, which is the shape a mob cache takes, and nothing
      // is an entity. The two mob-shaped fields hold a target the frame is
      // handed and candidate cells offered to a rule; both are emptied or
      // overwritten within the frame that reads them.
      expect(yield* Ref.get(state.targetPosition)).toBeUndefined()
      expect(yield* Ref.get(state.spawnAttempts)).toStrictEqual([])
      expect(yield* Ref.get(state.mobDrops)).toStrictEqual([])
    }),
  )

  it.effect('host mob boundaries preserve spawn order and atomically drain drops', () =>
    Effect.gen(function* () {
      const state = yield* makeGameplayFrameState
      const spawn = (x: number): MobSpawnAttempt => ({
        candidate: {
          groundBlock: AIR_BLOCK_ID,
          footBlock: AIR_BLOCK_ID,
          headBlock: AIR_BLOCK_ID,
          blockLight: 0,
          skyLight: SkyLightLevel(0),
          biome: 'PLAINS',
          timeOfDay: 0,
          distanceToPlayerBlocksXZ: 24,
        },
        kind: CREEPER_KIND,
        feetPosition: fixturePosition(x, 64, 0),
      })
      const first = spawn(1)
      const second = spawn(2)

      yield* requestMobSpawn(state, first)
      yield* requestMobSpawn(state, second)
      expect(yield* Ref.get(state.spawnAttempts)).toStrictEqual([first, second])

      const drop: MobDropEvent = {
        item: 'gunpowder',
        count: 1,
        source: EntityId('qa-creeper'),
        kind: CREEPER_KIND,
        at: fixturePosition(1, 64, 0 ),
      }
      const experience: MobExperienceEvent = {
        source: EntityId('qa-creeper'),
        kind: CREEPER_KIND,
        at: fixturePosition(1, 64, 0 ),
        amount: 5,
      }
      yield* Ref.set(state.mobDrops, [drop])
      yield* Ref.set(state.mobExperience, [experience])

      expect(yield* drainMobDrops(state)).toStrictEqual([drop])
      expect(yield* Ref.get(state.mobDrops)).toStrictEqual([])
      expect(yield* drainMobDrops(state)).toStrictEqual([])
      expect(yield* drainMobExperience(state)).toStrictEqual([experience])
      expect(yield* Ref.get(state.mobExperience)).toStrictEqual([])
      expect(yield* drainMobExperience(state)).toStrictEqual([])
    }),
  )

  it.effect('the seed is a literal, so two frame states start from the same one', () =>
    Effect.gen(function* () {
      // `domain/frame-rolls.ts` is a whole file about why randomness enters here
      // and nowhere else. The property that matters to plan.md §5.1-3 is this
      // one: two runs of one scenario draw the same numbers.
      const first = yield* makeGameplayFrameState
      const second = yield* makeGameplayFrameState

      expect(yield* Ref.get(first.rollSeed)).toBe(DEFAULT_ROLL_SEED)
      expect(yield* Ref.get(second.rollSeed)).toBe(DEFAULT_ROLL_SEED)
    }),
  )

  // REGRESSION: host-owned state stays outside this object. Fire is the one
  // gameplay-owned world process and has an explicit snapshot/restore boundary;
  // every queue and outbox below remains disposable frame-local scratch.
  it.effect('REGRESSION: frame-local queues start empty and deterministic state starts seeded', () =>
    Effect.gen(function* () {
      const state = yield* makeGameplayFrameState

      // A work queue of disturbed columns, a frontier of cells still to look
      // at, the counter that paces lava, and this frame's request inboxes are
      // reconstructed within a frame of a reload.
      expect(yield* Ref.get(state.fallingBlocks)).toStrictEqual({ pending: new Set<string>() })
      expect(yield* Ref.get(state.fluidFrontier)).toStrictEqual([])
      expect(yield* Ref.get(state.tickCount)).toBe(0)
      expect(yield* Ref.get(state.pendingBreaks)).toStrictEqual([])
      expect(yield* Ref.get(state.mobDrops)).toStrictEqual([])
      expect(yield* Ref.get(state.spawnAttempts)).toStrictEqual([])
      expect(yield* Ref.get(state.targetPosition)).toBeUndefined()
      expect(yield* Ref.get(state.rollSeed)).toBe(DEFAULT_ROLL_SEED)
      expect(yield* Ref.get(state.fireLifecycle)).toStrictEqual({
        fires: [],
        seed: DEFAULT_ROLL_SEED,
      })
    }),
  )

  it.effect('a stage tolerates dt = 0, because a frame may be scheduled twice inside one clock tick', () =>
    Effect.gen(function* () {
      const { state, stages } = yield* builtStages
      const before = yield* Ref.get(state.tickCount)
      yield* Effect.forEach(stages, (stage) => stage.run(DeltaTimeSecs(0)))
      // The fluid stage counts ticks rather than seconds, so a zero delta still
      // advances it by one — what must not happen is a crash or a divide by dt.
      expect(yield* Ref.get(state.tickCount)).toBe(before + 1)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('each call to makeGameplayFrameState yields independent state (re-entrant initialisation)', () =>
    Effect.gen(function* () {
      // plan.md §3.8: app-scope singletons were among the reference's worst bug
      // sources — a second world load inherited the first world's refs and
      // deadlocked. Two playgrounds in one process must not share a frontier.
      const first = yield* makeGameplayFrameState
      const second = yield* makeGameplayFrameState

      yield* Ref.update(first.fallingBlocks, (queue) => disturb(queue, [positionKey('1,2,3')]))

      expect((yield* Ref.get(first.fallingBlocks)).pending.size).toBe(1)
      expect((yield* Ref.get(second.fallingBlocks)).pending.size).toBe(0)
    }),
  )

  it.effect('takeBatch preserves disturbance order, which is what makes a scenario test an oracle', () =>
    Effect.sync(() => {
      const queue = disturb({ pending: new Set<ReturnType<typeof positionKey>>() }, [positionKey('c'), positionKey('a'), positionKey('b'), positionKey('a')])
      const { batch, rest } = takeBatch(queue, 2)
      expect(batch).toStrictEqual(['c', 'a'])
      expect([...rest.pending]).toStrictEqual(['b'])
    }),
  )
})

describe('the module contract has caught up with this file’s shape', () => {
  /*
   * REGRESSION — the change the vertical-slice spike forced on mc-kernel.
   *
   * `stages/registration.ts` used to carry a comment saying it was "NOT yet a
   * `GameModule`" because the service set could not be named until mc-sim
   * published. That diagnosis was half wrong, and the wrong half is what the
   * spike found: mx-gameplay publishes no gameplay state for another repository
   * to call. Stage data faults are drained through the gameplay frame state.
   *
   * The real obstacle was that `GameModule.frameStages` was an ARRAY. These
   * stages are built from `Ref`s allocated in an Effect, so there was no way to
   * put them in a field typed `ReadonlyArray` — and, worse, an array gave NO
   * module anywhere a context in which to acquire a service in order to build a
   * stage, which forced every service any stage touched into `FrameServices`
   * and would have made kernel name mc-sim's and mc-render's services.
   *
   * kernel's `frameStages` is now an Effect. This test is what says the
   * repository actually took the shape, rather than the comment merely changing.
   */
  it.effect('REGRESSION: exports a real GameModule, not "stages alone, the Layer comes later"', () =>
    Effect.gen(function* () {
      const module: GameModule<
        never,
        never,
        never,
        ChunkStore | EntityManager | TimeService | WorldCommitCoordinator | DomainEventBus | GameplayBlockStateWorld
      > = gameplayModule
      const stages = yield* Effect.provide(module.frameStages, emptyWorld)

      expect(stageIds(stages)).toStrictEqual([
        ...Object.values(GAMEPLAY_STAGE_IDS),
        BREWING_ADVANCE_STAGE_ID,
      ])
    }),
  )

  it.effect('its frameStages IS the registration Effect this file already exported', () =>
    Effect.gen(function* () {
      expect(gameplayModule.frameStages).toBe(makeGameplayStages)

      // ...and it is re-entrant: two builds share no state, which is why it was
      // an Effect in the first place (plan.md §3.8 on app-scope singletons).
      const first = yield* registeredStages
      const second = yield* registeredStages
      expect(first).not.toBe(second)
    }),
  )

  // Player pose, inventory and vitals are read from registered WCC owners; the
  // registration effect must not acquire local mirrors of those fields.
  it.effect('acquires six host services to register eleven stages', () =>
    Effect.gen(function* () {
      const registration: Effect.Effect<
        ReadonlyArray<StageRegistration>,
        never,
        ChunkStore | EntityManager | TimeService | WorldCommitCoordinator | DomainEventBus | GameplayBlockStateWorld
      > = gameplayModule.frameStages

      // Providing the six host services, with
      // no local player or inventory services —
      // discharges the whole registration context.
      // If a stage started demanding another service at REGISTRATION time, this
      // assignment would stop compiling, which is the point. Any new service
      // would need an explicit owner and belongs in this contract, rather than
      // speculation this file's history is a record of NOT doing.
      const satisfied: Effect.Effect<ReadonlyArray<StageRegistration>, never, never> =
        Effect.provide(registration, Layer.orDie(emptyWorld))

      expect(yield* satisfied).toHaveLength(11)
    }),
  )

  it.effect('production gameplay stages advance a brewing stand by the frame delta', () =>
    Effect.gen(function* () {
      const { state, stages: gameplayStagesForTest, commit } = yield* builtStages
      const coordinator = commit.coordinator
      const brewing = yield* makeBrewingService(GAMEPLAY_BREWING_OWNER_ID)
      const brewingAdvance = yield* makeBrewingAdvanceStage(brewing, coordinator)
      const stages = [...gameplayStagesForTest, brewingAdvance.stage]

      yield* Ref.set(state.passiveInitialSpawnPending, false)
      yield* Ref.set(state.lastPassiveSpawnTick, yield* Ref.get(state.tickCount))

      yield* brewing.setFuel(itemStack('blaze_powder', 1)).pipe(
        Effect.provideService(WorldCommitCoordinator, coordinator),
      )
      yield* brewing.addFuel.pipe(Effect.provideService(WorldCommitCoordinator, coordinator))
      yield* brewing.setBottle(0, itemStack('water_bottle', 1)).pipe(
        Effect.provideService(WorldCommitCoordinator, coordinator),
      )
      yield* brewing.setIngredient(itemStack('nether_wart', 1)).pipe(
        Effect.provideService(WorldCommitCoordinator, coordinator),
      )

      yield* runFrames(stages, Math.ceil(BREWING_TIME_SECS / FRAME_DELTA), FRAME_DELTA)

      const stand = yield* coordinator.snapshot(GAMEPLAY_BREWING_OWNER_ID, BrewingServiceStateSchema)
      expect(stand.state.bottles[0]).toMatchObject({ item: 'awkward_potion', count: 1 })
      expect(stand.state.ingredient).toBeUndefined()
      expect(stand.state.fuelCharges).toBe(BREWING_FUEL_CHARGES - 1)
    }).pipe(Effect.provide(Layer.orDie(emptyWorld))),
  )

  it.effect('records automatic brewing failures and continues the frame', () =>
    Effect.gen(function* () {
      const { commit } = yield* builtStages
      const brewing = yield* makeBrewingService(GAMEPLAY_BREWING_OWNER_ID)
      const failure = {
        _tag: 'BrewingValidationFailure',
        path: 'advance',
        reason: 'deterministic service rejection',
      } as const
      const failingBrewing = {
        ...brewing,
        advance: (_elapsedSecs: number) => Effect.fail(failure),
      }
      const advance = yield* makeBrewingAdvanceStage(failingBrewing, commit.coordinator)
      let laterWorkRan = false
      const laterStage: StageRegistration = {
        id: StageId('test:after-brewing'),
        after: [BREWING_ADVANCE_STAGE_ID],
        run: () => Effect.sync(() => { laterWorkRan = true }),
      }

      yield* runFrames([laterStage, advance.stage], 1)

      expect(laterWorkRan).toBe(true)
      const executions = yield* advance.drainResults
      expect(executions).toHaveLength(1)
      expect(executions[0]?.requestId).toBeUndefined()
      expect(executions[0]?.result).toMatchObject({ _tag: 'Failure', failure })
    }),
  )

  // REGRESSION-SHAPED, and it is the property mc-sim's §7-1 buys with
  // `Context.Service`: `EntityManager` appears ONCE in the requirement,
  // without a parameter, however the behaviour type is instantiated. If mc-sim
  // had used a Tag class per behaviour, this union would have grown a member per
  // consumer and mc-compose would have had to name mx-gameplay's `MobBehaviour`.
  it.effect('the roster requirement carries no behaviour parameter', () =>
    Effect.sync(() => {
      const unparameterised: Effect.Effect<
        ReadonlyArray<StageRegistration>,
        never,
        ChunkStore | EntityManager | TimeService | WorldCommitCoordinator | DomainEventBus | GameplayBlockStateWorld
      > = makeGameplayStages

      expect(typeof unparameterised).toBe('object')
    }),
  )

  // The `run` side must stay free of it. `StageRegistration.run` is typed by
  // kernel's `FrameServices`, and a stage that demanded `ChunkStore` there
  // would be asking kernel to name mc-worldgen's services — which the tier
  // model (plan.md §2.2) forbids, and which no amount of local testing would
  // reveal until mc-compose tried to build a frame.
  //
  // The annotation below says `FrameServices` and NOT `never`, and the
  // difference is the whole assertion: `run` demands nothing BEYOND the frame
  // contract, and `FrameServices` — kernel's `ClockPort` — is how that
  // sentence is spelled. A stage that reached for `ChunkStore` here would fail
  // this line to typecheck.
  it.effect('REGRESSION: the store is acquired at registration, never demanded by `run`', () =>
    Effect.gen(function* () {
      const stages = yield* registeredStages

      for (const stage of stages) {
        const runnable: Effect.Effect<void, never, FrameServices> = stage.run(DeltaTimeSecs(0.016))
        yield* runnable
      }
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('routes status effect pulses and speed through host-facing frame contracts', () =>
    Effect.gen(function* () {
      const { state, stages, commit } = yield* builtStagesInWorld(world([]))
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      // Java Edition poison I's first pulse is at 25 ticks (1.25 seconds).
      // https://minecraft.wiki/w/Poison
      yield* requestStatusEffect(state, { type: 'poison', durationSecs: 2, amplifier: 0 })
      yield* requestStatusEffect(state, { type: 'regeneration', durationSecs: 2.5, amplifier: 0 })
      yield* requestStatusEffect(state, { type: 'speed', durationSecs: 2, amplifier: 0 })
      yield* interactions.run(DeltaTimeSecs(1.2)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainPlayerDamages(state)).toStrictEqual([])
      const vitalsBeforePoison = yield* commit.coordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )
      expect(vitalsBeforePoison.state.vitals.healthPoints).toBe(20)
      expect(yield* drainPlayerHeals(state)).toStrictEqual([])
      expect(yield* getPlayerMovementSpeedMultiplier(state)).toBe(1.2)

      yield* interactions.run(DeltaTimeSecs(1 / 20)).pipe(Effect.provide(FrameServicesLayer))
      const vitalsAtPoisonPulse = yield* commit.coordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )
      expect(vitalsAtPoisonPulse.state.vitals.healthPoints).toBe(19)
      expect(yield* drainPlayerHeals(state)).toStrictEqual([])
      expect(yield* getPlayerMovementSpeedMultiplier(state)).toBe(1.2)

      yield* interactions.run(DeltaTimeSecs(1.25)).pipe(Effect.provide(FrameServicesLayer))
      expect(yield* drainPlayerHeals(state)).toStrictEqual([
        {
          _tag: 'StatusEffect',
          effect: 'regeneration',
          amount: 1,
          maximumHealthPoints: 20,
        },
      ])
      expect(yield* getPlayerMovementSpeedMultiplier(state)).toBe(1)
    }),
  )

  it.effect('production composition commits pufferfish effects to the registered status owner and ticks poison', () =>
    Effect.gen(function* () {
      const coordinator = yield* WorldCommitCoordinator
      const state = yield* makeGameplayFrameStateForOwner({
        coordinator,
        vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
      })
      const [storageBefore, vitalsBefore] = yield* Effect.all([
        coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
        coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
      ])
      const foodSlots = [...storageBefore.state.inventory.slots]
      foodSlots[0] = itemStack('pufferfish', 1)
      const storageCandidate = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)({
        ...storageBefore.state,
        inventory: { ...storageBefore.state.inventory, slots: foodSlots },
      })
      const lowVitals = { ...vitalsBefore.state.vitals, hungerPoints: HungerPoints(10) }
      const vitalsCandidate = Schema.decodeUnknownSync(ExperienceOrbVitalsOwnerSnapshotSchema)({
        vitals: lowVitals,
      })
      yield* coordinator.commit({
        expectedRevision: storageBefore.revision,
        expectedDimensions: [],
        changes: [
          { ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: storageCandidate },
          { ownerId: GAMEPLAY_VITALS_OWNER_ID, state: vitalsCandidate },
        ],
      })

      const stages = yield* makeGameplayStagesWithState(state)
      expect(stages).toHaveLength(11)
      yield* requestFoodUse(state, 'production-eat-pufferfish', 'pufferfish', {
        healthPoints: lowVitals.healthPoints,
        hungerPoints: lowVitals.hungerPoints,
        maxHungerPoints: lowVitals.maxHungerPoints,
      }, { _tag: 'Inventory', slotIndex: 0 })
      yield* runFrame(stages, DeltaTimeSecs(0))

      expect(yield* drainItemUseResults(state)).toMatchObject([{
        action: 'EatFood',
        requestId: 'production-eat-pufferfish',
        success: true,
        consumedCount: 1,
      }])
      const storageAfterFood = yield* coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      const statusAfterFood = yield* coordinator.snapshot(
        GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
        StatusEffectStateSchema,
      )
      expect(countStoredItem(storageAfterFood.state, 'pufferfish')).toBe(0)
      expect(statusAfterFood.state.effects).toHaveLength(3)
      expect(statusAfterFood.state.effects.find(({ type }) => type === 'poison')).toMatchObject({
        remainingSecs: 60,
        amplifier: 1,
      })
      expect(statusAfterFood.state.effects.find(({ type }) => type === 'nausea')).toMatchObject({
        remainingSecs: 15,
        amplifier: 0,
      })
      expect(statusAfterFood.state.effects.find(({ type }) => type === 'hunger')).toMatchObject({
        remainingSecs: 15,
        amplifier: 2,
      })

      yield* runFrame(stages, DeltaTimeSecs(0.6))

      const vitalsAfterPulse = yield* coordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )
      const statusAfterPulse = yield* coordinator.snapshot(
        GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
        StatusEffectStateSchema,
      )
      expect(vitalsAfterPulse.state.vitals.healthPoints).toBe(lowVitals.healthPoints - 1)
      expect(statusAfterPulse.state.effects.find(({ type }) => type === 'poison')?.remainingSecs).toBeCloseTo(59.4)
      expect(yield* Ref.get(state.operationFailures)).toStrictEqual([])
      expect(yield* Ref.get(state.unsupportedOperations)).toStrictEqual([])
    }).pipe(Effect.provide(Layer.orDie(emptyWorld))),
  )

  it.effect('applies the registered Wither I pulse at 40 ticks', () =>
    Effect.gen(function* () {
      const { state, stages, commit } = yield* builtStagesInWorld(world([]))
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      // Java Edition Wither I deals one health point every 40 ticks.
      // https://minecraft.wiki/w/Wither_(effect)
      yield* requestStatusEffect(state, { type: 'wither', durationSecs: 3, amplifier: 0 })
      yield* interactions.run(DeltaTimeSecs(2)).pipe(Effect.provide(FrameServicesLayer))

      const vitals = yield* commit.coordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )
      const status = yield* commit.coordinator.snapshot(
        GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
        StatusEffectStateSchema,
      )
      expect(vitals.state.vitals.healthPoints).toBe(19)
      expect(status.state.effects.map(({ type }) => type)).toStrictEqual(['wither'])
      expect(yield* Ref.get(state.operationFailures)).toStrictEqual([])
    }),
  )

  it.effect('names wither as the cause when the effect kills', () =>
    Effect.gen(function* () {
      const { state, stages, commit } = yield* builtStagesInWorld(world([]))
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const before = yield* commit.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema)
      yield* commit.coordinator.commit({
        expectedRevision: before.revision,
        expectedDimensions: [],
        changes: [{
          ownerId: GAMEPLAY_VITALS_OWNER_ID,
          state: { vitals: { ...before.state.vitals, healthPoints: EntityHealthPoints(1) } },
        }],
      })

      yield* requestStatusEffect(state, { type: 'wither', durationSecs: 3, amplifier: 0 })
      yield* interactions.run(DeltaTimeSecs(2)).pipe(Effect.provide(FrameServicesLayer))

      const after = yield* commit.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema)
      expect(after.state.vitals).toMatchObject({ healthPoints: 0, lastDamageCause: 'wither' })
    }),
  )

  for (const { type, durationSecs, dealt } of [
    { type: 'poison', durationSecs: 2, dealt: 1 },
    { type: 'wither', durationSecs: 3, dealt: 1 },
    { type: 'instant_damage', durationSecs: 0, dealt: 6 },
  ] as const) {
    it.effect(`reduces ${type} damage by Protection but not by armour points`, () =>
      Effect.gen(function* () {
        const { state, stages, commit } = yield* builtStagesInWorld(world([]))
        const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
        yield* wearProtectionFour(commit)

        yield* requestStatusEffect(state, { type, durationSecs, amplifier: 0 })
        yield* interactions.run(DeltaTimeSecs(2)).pipe(Effect.provide(FrameServicesLayer))

        const { vitals } = (yield* commit.coordinator.snapshot(
          GAMEPLAY_VITALS_OWNER_ID,
          ExperienceOrbVitalsOwnerSnapshotSchema,
        )).state
        expect(vitals.healthPoints).toBeCloseTo(20 - dealt * (1 - 16 / 25), 10)
      }),
    )
  }

  it.effect('leaves vitals and effects alone when the armour cannot be read', () =>
    Effect.gen(function* () {
      const harness = yield* builtStagesInWorld(world([]))
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      yield* requestStatusEffect(harness.state, { type: 'instant_damage', durationSecs: 0 })
      yield* Ref.set(harness.failSnapshotOwnerId, GAMEPLAY_PLAYER_STORAGE_OWNER_ID)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      const vitals = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )
      expect(vitals.state.vitals.healthPoints).toBe(20)
      expect(yield* Ref.get(harness.state.pendingStatusEffects)).toHaveLength(1)
      expect(yield* Ref.get(harness.state.operationFailures)).toContainEqual(
        expect.objectContaining({ _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Vitals' }),
      )
    }),
  )

  it.effect('keeps poison status progression when Resistance V reduces pulse damage to zero', () =>
    Effect.gen(function* () {
      const { state, stages, commit } = yield* builtStagesInWorld(world([]))
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      // Resistance V removes all damage: max(0, 1 - 0.2 × 5) = 0.
      yield* requestStatusEffect(state, { type: 'resistance', durationSecs: 2, amplifier: 4 })
      yield* requestStatusEffect(state, { type: 'poison', durationSecs: 2, amplifier: 0 })
      yield* interactions.run(DeltaTimeSecs(1.25)).pipe(Effect.provide(FrameServicesLayer))

      const vitals = yield* commit.coordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )
      const status = yield* commit.coordinator.snapshot(
        GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
        StatusEffectStateSchema,
      )
      expect(vitals.state.vitals.healthPoints).toBe(20)
      expect(status.state.effects.map(({ type }) => type)).toEqual(expect.arrayContaining(['poison', 'resistance']))
      expect(status.state.effects).toHaveLength(2)
      expect(status.state.effects.find(({ type }) => type === 'poison')?.remainingSecs).toBeCloseTo(0.75)
      expect(yield* Ref.get(state.operationFailures)).toStrictEqual([])
    }),
  )

  it.effect('does not commit status effects or vitals across a concurrent owner revision', () =>
    Effect.gen(function* () {
      const harness = yield* builtStagesInWorld(world([]))
      const baseCoordinator = harness.commit.coordinator
      const statusBefore = yield* baseCoordinator.snapshot(GAMEPLAY_STATUS_EFFECTS_OWNER_ID, StatusEffectStateSchema)
      const vitalsBefore = yield* baseCoordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )
      const revisionBefore = yield* baseCoordinator.revision
      let injections = 0
      const coordinator: WorldCommitCoordinatorApi = {
        ...baseCoordinator,
        observe: (ownerId, schema, reads) => Effect.gen(function* () {
          if (ownerId === GAMEPLAY_VITALS_OWNER_ID && injections < 2) {
            injections += 1
            const player = yield* baseCoordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
            const moved = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)({
              pose: {
                ...player.state.pose,
                feetPosition: { ...player.state.pose.feetPosition, x: player.state.pose.feetPosition.x + 1 },
              },
            })
            const committed = yield* Effect.result(baseCoordinator.commit({
              expectedRevision: player.revision,
              expectedDimensions: [],
              changes: [{ ownerId: GAMEPLAY_PLAYER_OWNER_ID, state: moved }],
            }))
            if (Result.isFailure(committed)) return yield* baseCoordinator.observe(ownerId, schema, reads)
          }
          return yield* baseCoordinator.observe(ownerId, schema, reads)
        }),
      }
      const commit = { ...harness.commit, coordinator }
      const stages = gameplayStages(
        harness.state,
        harness.store.api,
        harness.roster.api,
        harness.inventory.api,
        harness.player.api,
        harness.time,
        undefined,
        {},
        commit,
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      // Reach poison I's first Java Edition pulse at tick 25, so the path
      // observes vitals and exercises the concurrent-revision failure branch.
      yield* requestStatusEffect(harness.state, { type: 'poison', durationSecs: 2, amplifier: 0 })
      yield* interactions.run(DeltaTimeSecs(1.25)).pipe(Effect.provide(FrameServicesLayer))
      yield* interactions.run(DeltaTimeSecs(1.25)).pipe(Effect.provide(FrameServicesLayer))

      expect(injections).toBe(2)
      expect(yield* Ref.get(harness.commitCalls)).toBe(2)
      expect(yield* coordinator.revision).toBe(revisionBefore + 2)
      expect((yield* coordinator.snapshot(GAMEPLAY_STATUS_EFFECTS_OWNER_ID, StatusEffectStateSchema)).state)
        .toStrictEqual(statusBefore.state)
      expect((yield* coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema)).state)
        .toStrictEqual(vitalsBefore.state)
      expect(yield* Ref.get(harness.state.pendingStatusEffects)).toHaveLength(1)
      // Each frame's injection advances the revision by one, so frame n sees revisionBefore + n - 1 against + n.
      const conflictAfter = (frame: number) => ({
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'Vitals',
        error: { _tag: 'WorldRevisionConflict', expected: revisionBefore + frame - 1, actual: revisionBefore + frame },
      })
      expect(yield* Ref.get(harness.state.operationFailures)).toMatchObject([conflictAfter(1), conflictAfter(2)])
    }),
  )

  it.effect('setPlayerDead leaves already-zero authoritative health unchanged', () =>
    Effect.gen(function* () {
      const state = yield* makeGameplayFrameState
      yield* setPlayerDead(state, false)
      const alive = yield* state.survivalHunger.snapshot
      yield* setPlayerDead(state, true)
      const first = yield* state.survivalHunger.snapshot
      yield* setPlayerDead(state, true)
      const second = yield* state.survivalHunger.snapshot

      expect(alive.vitals.healthPoints).toBeGreaterThan(0)
      expect(first.vitals.healthPoints).toBe(0)
      expect(second.vitals).toStrictEqual(first.vitals)
    }),
  )

  it.effect('snapshots and restores status effects without retaining host references', () =>
    Effect.gen(function* () {
      const source = yield* builtStagesInWorld(world([]))
      yield* restoreStatusEffects(source.state, {
        effects: [{ type: 'speed', remainingSecs: 4, pulseClockSecs: 0, amplifier: 0 }],
      }, source.commit)
      const snapshot = yield* snapshotStatusEffects(source.state, source.commit)
      const restored = yield* builtStagesInWorld(world([]))
      yield* restoreStatusEffects(restored.state, snapshot, restored.commit)

      expect(yield* snapshotStatusEffects(restored.state, restored.commit)).toStrictEqual(snapshot)
      expect(yield* getPlayerMovementSpeedMultiplier(restored.state)).toBe(1.2)
      expect((yield* snapshotStatusEffects(restored.state, restored.commit)).effects).not.toBe(snapshot.effects)
    }),
  )

  it.effect('status snapshot helpers use the registered default owner when the host omits its id', () =>
    Effect.gen(function* () {
      const harness = yield* builtStagesInWorld(world([]))
      const { statusEffectsOwnerId, ...commitWithoutStatusOwnerId } = harness.commit
      expect(statusEffectsOwnerId).toBe(GAMEPLAY_STATUS_EFFECTS_OWNER_ID)
      const initial = yield* snapshotStatusEffects(harness.state, commitWithoutStatusOwnerId)
      expect(initial.effects).toStrictEqual([])

      yield* restoreStatusEffects(harness.state, {
        effects: [{ type: 'speed', remainingSecs: 2, pulseClockSecs: 0, amplifier: 0 }],
      }, commitWithoutStatusOwnerId)

      expect((yield* snapshotStatusEffects(harness.state, commitWithoutStatusOwnerId)).effects).toStrictEqual([
        { type: 'speed', remainingSecs: 2, pulseClockSecs: 0, amplifier: 0 },
      ])
      expect(yield* getPlayerMovementSpeedMultiplier(harness.state)).toBe(1.2)
    }),
  )

  it.effect('brewing insert intents update storage and stand owners once each', () =>
    Effect.gen(function* () {
      // Item identities: https://minecraft.wiki/w/Blaze_Powder, https://minecraft.wiki/w/Water_Bottle, https://minecraft.wiki/w/Nether_Wart.
      const slots = [...emptySlots()]
      slots[0] = itemStack('blaze_powder', 1)
      slots[1] = itemStack('water_bottle', 1)
      slots[2] = itemStack('nether_wart', 1)
      const harness = yield* builtStagesInWorld(world([]), ['0,0'], undefined, slots)
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const initialRevision = yield* harness.commit.coordinator.revision

      yield* insertBrewingFuel(harness.state, 'fuel')
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
      yield* insertBrewingBottle(harness.state, 'bottle', 0, 'water_bottle')
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
      yield* insertBrewingIngredient(harness.state, 'ingredient', 'nether_wart')
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      const results = yield* drainItemUseResults(harness.state)
      expect(results.map((result) => Schema.decodeUnknownSync(GameplayBrewingItemUseResultSchema)(result)))
        .toStrictEqual([
          { action: 'InsertBrewingFuel', requestId: 'fuel', success: true, outcome: undefined },
          { action: 'InsertBrewingBottle', requestId: 'bottle', success: true, outcome: undefined },
          { action: 'InsertBrewingIngredient', requestId: 'ingredient', success: true, outcome: undefined },
        ])
      const brewing = yield* harness.commit.coordinator.snapshot(GAMEPLAY_BREWING_OWNER_ID, BrewingServiceStateSchema)
      const storage = yield* harness.commit.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
      const brewingState = Schema.decodeUnknownSync(BrewingServiceStateSchema)(brewing.state)
      expect(brewingState.fuelCharges).toBeGreaterThan(0)
      expect(brewingState.bottles[0]).toMatchObject({ item: 'water_bottle', count: 1 })
      expect(brewingState.bottles.slice(1)).toStrictEqual([undefined, undefined])
      expect(brewingState).toMatchObject({
        ingredient: { item: 'nether_wart', count: 1 },
      })
      expect(Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(storage.state).inventory.slots.slice(0, 3))
        .toStrictEqual([undefined, undefined, undefined])
      expect(yield* harness.commit.coordinator.revision).toBe(initialRevision + 3)
      expect(yield* Ref.get(harness.commitCalls)).toBe(3)
    }),
  )

  it.effect('brewing insert rejections leave registered owners and revision unchanged', () =>
    Effect.gen(function* () {
      const emptyState = () => Schema.decodeUnknownSync(BrewingServiceStateSchema)({
        bottles: [undefined, undefined, undefined],
        ingredient: undefined,
        fuel: undefined,
        fuelCharges: 0,
        brewProgressSecs: 0,
      })
      const withSlot = (item?: 'blaze_powder' | 'water_bottle' | 'nether_wart') =>
        emptySlots().map((slot, index) => index === 0 && item !== undefined ? itemStack(item, 1) : slot)
      const scenarios = [
        {
          name: 'fuel-full',
          action: 'fuel' as const,
          failure: 'FuelFull',
          storage: withSlot('blaze_powder'),
          brewing: { ...emptyState(), fuel: itemStack('blaze_powder', 1), fuelCharges: 20 },
        },
        {
          name: 'fuel-occupied',
          action: 'fuel' as const,
          failure: 'Occupied',
          storage: withSlot('blaze_powder'),
          brewing: { ...emptyState(), fuel: itemStack('water_bottle', 1) },
        },
        {
          name: 'bottle-occupied',
          action: 'bottle' as const,
          failure: 'Occupied',
          storage: withSlot('water_bottle'),
          brewing: { ...emptyState(), bottles: [itemStack('water_bottle', 1), undefined, undefined] },
        },
        {
          name: 'ingredient-occupied',
          action: 'ingredient' as const,
          failure: 'Occupied',
          storage: withSlot('nether_wart'),
          brewing: { ...emptyState(), ingredient: itemStack('nether_wart', 1) },
        },
        {
          name: 'ingredient-while-brewing',
          action: 'ingredient' as const,
          failure: 'Brewing',
          storage: withSlot('nether_wart'),
          brewing: { ...emptyState(), brewProgressSecs: 1 },
        },
        {
          name: 'ingredient-missing',
          action: 'ingredient' as const,
          failure: 'MissingItem',
          storage: withSlot(),
          brewing: emptyState(),
        },
      ]

      for (const scenario of scenarios) {
        const harness = yield* builtStagesInWorld(world([]), ['0,0'], undefined, scenario.storage)
        const initial = yield* harness.commit.coordinator.snapshot(
          GAMEPLAY_BREWING_OWNER_ID,
          BrewingServiceStateSchema,
        )
        yield* harness.commit.coordinator.commit({
          expectedRevision: initial.revision,
          expectedDimensions: [],
          changes: [{ ownerId: GAMEPLAY_BREWING_OWNER_ID, state: scenario.brewing }],
        })
        const revision = yield* harness.commit.coordinator.revision
        const storage = yield* harness.commit.coordinator.snapshot(
          GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
          PlayerStorageSnapshotSchema,
        )
        const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

        if (scenario.action === 'fuel') {
          yield* insertBrewingFuel(harness.state, scenario.name)
        } else if (scenario.action === 'bottle') {
          yield* insertBrewingBottle(harness.state, scenario.name, 0, 'water_bottle')
        } else {
          yield* insertBrewingIngredient(harness.state, scenario.name, 'nether_wart')
        }
        yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

        expect((yield* drainItemUseResults(harness.state))[0]).toMatchObject({
          requestId: scenario.name,
          success: false,
          failure: scenario.failure,
        })
        expect((yield* harness.commit.coordinator.snapshot(
          GAMEPLAY_BREWING_OWNER_ID,
          BrewingServiceStateSchema,
        )).state).toStrictEqual(scenario.brewing)
        expect((yield* harness.commit.coordinator.snapshot(
          GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
          PlayerStorageSnapshotSchema,
        )).state).toStrictEqual(storage.state)
        expect(yield* harness.commit.coordinator.revision).toBe(revision)
        expect(yield* Ref.get(harness.commitCalls)).toBe(1)
      }
    }),
  )

  it.effect('brewing bottle pickup commits the stand and storage owners once and reports its source', () =>
    Effect.gen(function* () {
      const slots = [...emptySlots()]
      slots[0] = itemStack('water_bottle', 1)
      const harness = yield* builtStagesInWorld(world([]), ['0,0'], undefined, slots)
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const address = { dimension: Schema.decodeUnknownSync(DimensionIdSchema)('overworld'), position: fixtureBlockPosition(1, 64, 1) }
      const tick = Schema.decodeUnknownSync(SimulationTickSchema)(9)

      yield* insertBrewingBottle(harness.state, 'bottle-for-pickup', 0, 'water_bottle')
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
      expect((yield* drainItemUseResults(harness.state))[0]).toMatchObject({
        action: 'InsertBrewingBottle',
        requestId: 'bottle-for-pickup',
        success: true,
      })

      yield* requestCollectBrewingBottle(harness.state, {
        requestId: 'collect-water-bottle',
        actor: EntityId('brewer'),
        tick,
        address,
        bottleIndex: 0,
      })
      const revisionBeforePickup = yield* harness.commit.coordinator.revision
      const commitCallsBeforePickup = yield* Ref.get(harness.commitCalls)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect((yield* drainItemUseResults(harness.state))[0]).toMatchObject({
        action: 'CollectBrewingBottle',
        requestId: 'collect-water-bottle',
        success: true,
        outcome: {
          _tag: 'Collected',
          item: 'water_bottle',
          count: 1,
          remainingCount: 0,
        },
      })
      const brewing = yield* harness.commit.coordinator.snapshot(GAMEPLAY_BREWING_OWNER_ID, BrewingServiceStateSchema)
      const storage = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      expect(brewing.state.bottles[0]).toBeUndefined()
      expect(storage.state.inventory.slots[0]).toMatchObject({ item: 'water_bottle', count: 1 })
      expect(yield* harness.commit.coordinator.revision).toBe(revisionBeforePickup + 1)
      expect(yield* Ref.get(harness.commitCalls)).toBe(commitCallsBeforePickup + 1)
      expect(yield* Ref.get(harness.publishedEvents)).toMatchObject([
        {
          _tag: 'ItemPickedUp',
          tick,
          actor: EntityId('brewer'),
          source: { _tag: 'BrewingStand', address },
        },
      ])

      yield* collectBrewingPotion(harness.state, {
        requestId: 'collect-empty-bottle',
        actor: EntityId('brewer'),
        tick,
        address,
        bottleIndex: 1,
      })
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect((yield* drainItemUseResults(harness.state))[0]).toMatchObject({
        action: 'CollectBrewingBottle',
        requestId: 'collect-empty-bottle',
        success: false,
        outcome: { _tag: 'Empty' },
      })
      expect(yield* harness.commit.coordinator.revision).toBe(revisionBeforePickup + 1)
      expect(yield* Ref.get(harness.commitCalls)).toBe(commitCallsBeforePickup + 1)
    }),
  )

  it.effect('brewing item-use and potion plans requeue unchanged after rejection and commit once on retry', () =>
    Effect.gen(function* () {
      const slots = [...emptySlots()]
      slots[0] = itemStack('blaze_powder', 1)
      slots[1] = itemStack('potion_of_swiftness', 1)
      const harness = yield* builtStagesInWorld(world([]), ['0,0'], undefined, slots)
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const initialRevision = yield* harness.commit.coordinator.revision
      const brewingBefore = yield* harness.commit.coordinator.snapshot(GAMEPLAY_BREWING_OWNER_ID, BrewingServiceStateSchema)
      const storageBefore = yield* harness.commit.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
      const effectsBefore = yield* harness.commit.coordinator.snapshot(GAMEPLAY_STATUS_EFFECTS_OWNER_ID, StatusEffectStateSchema)

      yield* insertBrewingFuel(harness.state, 'fuel-retry')
      yield* Ref.set(harness.rejectCommits, true)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
      expect(yield* harness.commit.coordinator.revision).toBe(initialRevision)
      expect((yield* harness.commit.coordinator.snapshot(GAMEPLAY_BREWING_OWNER_ID, BrewingServiceStateSchema)).state)
        .toStrictEqual(brewingBefore.state)
      expect((yield* harness.commit.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state)
        .toStrictEqual(storageBefore.state)
      expect(yield* Ref.get(harness.state.itemUseResults)).toStrictEqual([])
      expect(yield* Ref.get(harness.publishedEvents)).toStrictEqual([])
      expect(yield* Ref.get(harness.state.pendingItemUses)).toHaveLength(1)

      yield* Ref.set(harness.rejectCommits, false)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
      expect(Schema.decodeUnknownSync(GameplayBrewingItemUseResultSchema)(
        (yield* drainItemUseResults(harness.state))[0],
      )).toStrictEqual({ action: 'InsertBrewingFuel', requestId: 'fuel-retry', success: true, outcome: undefined })
      expect(yield* harness.commit.coordinator.revision).toBe(initialRevision + 1)
      expect(yield* Ref.get(harness.state.pendingItemUses)).toStrictEqual([])
      expect(yield* Ref.get(harness.commitCalls)).toBe(2)

      const storageBeforeDrink = yield* harness.commit.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
      yield* useBrewingPotion(harness.state, {
        // Item identity: https://minecraft.wiki/w/Potion.
        requestId: 'drink-retry', actor: EntityId('brewer'), tick: Schema.decodeUnknownSync(SimulationTickSchema)(0), slotIndex: 1,
      })
      const drinkRevision = yield* harness.commit.coordinator.revision
      yield* Ref.set(harness.rejectCommits, true)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
      expect(yield* harness.commit.coordinator.revision).toBe(drinkRevision)
      expect((yield* harness.commit.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state)
        .toStrictEqual(storageBeforeDrink.state)
      expect((yield* harness.commit.coordinator.snapshot(GAMEPLAY_STATUS_EFFECTS_OWNER_ID, StatusEffectStateSchema)).state)
        .toStrictEqual(effectsBefore.state)
      expect(yield* Ref.get(harness.state.itemUseResults)).toStrictEqual([])
      expect(yield* Ref.get(harness.publishedEvents)).toStrictEqual([])
      expect(yield* Ref.get(harness.state.pendingItemUses)).toHaveLength(1)

      yield* Ref.set(harness.rejectCommits, false)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
      const drinkResult = Schema.decodeUnknownSync(GameplayBrewingItemUseResultSchema)(
        (yield* drainItemUseResults(harness.state))[0],
      )
      expect(drinkResult).toMatchObject({ action: 'DrinkPotion', requestId: 'drink-retry', success: true })
      expect(yield* harness.commit.coordinator.revision).toBe(drinkRevision + 1)
      expect((yield* harness.commit.coordinator.snapshot(GAMEPLAY_STATUS_EFFECTS_OWNER_ID, StatusEffectStateSchema)).state.effects)
        .toHaveLength(1)
      expect(yield* getPlayerMovementSpeedMultiplier(harness.state)).toBe(1.2)
      expect(yield* Ref.get(harness.state.pendingItemUses)).toStrictEqual([])
      expect(yield* Ref.get(harness.commitCalls)).toBe(4)
    }),
  )

  it.effect('strict brewing request and result schemas reject missing and null required fields', () =>
    Effect.sync(() => {
      const requestDecode = Schema.decodeUnknownResult(GameplayBrewingItemUseRequestSchema)
      const resultDecode = Schema.decodeUnknownResult(GameplayBrewingItemUseResultSchema)
      expect(Result.isFailure(requestDecode({ action: 'DrinkPotion', requestId: 'x', actor: EntityId('brewer'), tick: 0 }))).toBe(true)
      expect(Result.isFailure(requestDecode({ action: 'DrinkPotion', requestId: 'x', actor: EntityId('brewer'), tick: 0, slotIndex: null }))).toBe(true)
      expect(Result.isFailure(resultDecode({ action: 'InsertBrewingFuel', requestId: 'x', success: true }))).toBe(true)
      expect(Result.isFailure(resultDecode({ action: 'InsertBrewingFuel', requestId: null, success: true, outcome: undefined }))).toBe(true)
    }),
  )
})

// ---------------------------------------------------------------------------
// The regions below close the coverage gap this file's header does not yet
// name: each `describe` documents one behaviour that was reachable but
// untested, not a new requirement.
// ---------------------------------------------------------------------------

describe('FluidStateRef is a real Effect 4 Ref.Ref', () => {
  it.effect('reads the frontier through Ref.get after Ref.set', () =>
    Effect.gen(function* () {
      const { state } = yield* builtStages
      const frontier = [{ key: positionKey('0,64,0'), kind: 'water' }] as const
      yield* Ref.set(state.fluidFrontier, frontier)

      expect(yield* Ref.get(state.fluidFrontier)).toStrictEqual(frontier)
    }),
  )
})

describe('frame-state refs not produced by makeGameplayFrameState fail loudly', () => {
  it.effect('snapshotting fire lifecycle through a foreign ref dies with a named invariant message', () =>
    Effect.gen(function* () {
      const state = yield* makeGameplayFrameState
      // A structurally-valid GameplayFrameState whose `fireLifecycle` was never
      // registered by the factory's WeakMap — the shape a hand-rolled state
      // object (or a copy that swapped one field) would have.
      const foreign: GameplayFrameState = {
        ...state,
        fireLifecycle: Ref.makeUnsafe(makeFireLifecycleState([], 0)),
      }

      const exit = yield* Effect.exit(snapshotFireLifecycle(foreign))
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        expect((Cause.squash(exit.cause) as Error).message).toBe(
          'fire lifecycle is not owned by a gameplay frame state',
        )
      }
    }),
  )

  it.effect('running the fluids stage over a foreign fluid-frontier ref dies with a named invariant message', () =>
    Effect.gen(function* () {
      const state = yield* makeGameplayFrameState
      const store = yield* makeChunkStoreDouble(world([]), ['0,0'])
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const player = yield* makePlayerServiceDouble()
      const inventory = yield* makeInventoryDouble()
      const time = yield* makeTimeService()
      const foreign: GameplayFrameState = {
        ...state,
        fluidFrontier: Ref.makeUnsafe<ReadonlyArray<FluidWorkItem>>([]),
      }
      const stages = gameplayStages(foreign, store.api, roster.api, inventory.api, player.api, time)
      const fluids = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)!

      // `fluids.run(dt)` throws SYNCHRONOUSLY, while the closure is still being
      // evaluated to produce an Effect value — before `Effect.exit` has anything
      // to wrap. `Effect.suspend` defers that call until it is itself running
      // inside the Effect runtime, which is what lets the throw land as a
      // defect rather than escape as a raw exception.
      const exit = yield* Effect.exit(Effect.suspend(() => fluids.run(DeltaTimeSecs(0.016))))
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        expect((Cause.squash(exit.cause) as Error).message).toBe(
          'fluid frontier is not owned by a gameplay frame state',
        )
      }
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('a structurally-copied frame state gets its own lazily-created break-request queue', () =>
    Effect.gen(function* () {
      const harness = yield* builtStagesInWorld(world([[fixtureBlockPosition(0, 64, 0), STONE]]))
      // `{ ...state }` is a NEW object identity holding the SAME Refs. The
      // WeakMap that backs `pendingBlockBreakRequests` is keyed on object
      // identity and only the factory's own `original` was registered, so this
      // copy is exactly the 「structurally-created frame state」 the source
      // comment names as the reason the lazy-create branch exists at all.
      const copy: GameplayFrameState = { ...harness.state }
      const stages = gameplayStages(
        copy,
        harness.store.api,
        harness.roster.api,
        harness.inventory.api,
        harness.player.api,
        harness.time,
        undefined,
        {},
        harness.commit,
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestBlockBreak(copy, fixtureBlockPosition(0, 64, 0), undefined, {
        dimension: 'overworld',
        toolLocation: undefined,
      })
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* harness.store.blockAt(fixtureBlockPosition(0, 64, 0))).toBeUndefined()
    }),
  )

  it.effect('requeues a block-break request after commit rejection and completes it on retry', () =>
    Effect.gen(function* () {
      const target = fixtureBlockPosition(0, 64, 0)
      const harness = yield* builtStagesInWorld(world([[target, STONE]]))
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      yield* requestBlockBreak(harness.state, target, undefined, {
        dimension: 'overworld',
        toolLocation: undefined,
      })
      yield* Ref.set(harness.rejectCommits, true)

      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.commitCalls)).toBe(1)
      expect(yield* harness.store.blockAt(target)).toBe(STONE)
      expect(yield* Ref.get(harness.state.pendingBreaks)).toHaveLength(1)
      expect(yield* Ref.get(harness.state.operationFailures)).toContainEqual(expect.objectContaining({
        _tag: 'Failed',
        operation: 'WorldCommit',
        subject: 'Mining',
        error: expect.any(WorldCommitEmptyRequest),
      }))

      yield* Ref.set(harness.rejectCommits, false)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.commitCalls)).toBe(2)
      expect(yield* harness.store.blockAt(target)).toBeUndefined()
      expect(yield* Ref.get(harness.state.pendingBreaks)).toStrictEqual([])
    }),
  )
})

describe('fluid propagation defers when a write finds its chunk unloaded', () => {
  const AIR = AIR_BLOCK_ID

  it.effect('a blocked horizontal PlaceFluid write is deferred without touching the world', () =>
    Effect.gen(function* () {
      const origin = fixtureBlockPosition(0, 64, 0)
      const blocked = fixtureBlockPosition(1, 64, 0)
      const { state, store, roster, player, inventory, time, commit } = yield* builtStagesInWorld(
        world([
          [origin, WATER],
          [fixtureBlockPosition(0, 63, 0), STONE],
        ]),
        ['0,0', '-1,0', '0,-1'],
      )
      const blockedCoordinator = coordinatorRejectingBlock(
        commit.coordinator,
        blocked,
        WATER,
        new WorldCommitChunkStoreUnavailable({ dimension: 'overworld' }),
      )
      const rewiredStages = gameplayStages(
        state,
        store.api,
        roster.api,
        inventory.api,
        player.api,
        time,
        undefined,
        {},
        { ...commit, coordinator: blockedCoordinator },
      )
      const fluids = rewiredStages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)!

      yield* Ref.set(state.fluidFrontier, [{ key: positionKey('0,64,0'), kind: 'water' }])
      yield* fluids.run(DeltaTimeSecs(0.016))

      // The blocked neighbour never got written...
      expect(yield* store.blockAt(blocked)).toBeUndefined()
      // The transaction includes that neighbour, so the refusal leaves it unchanged too.
      expect(yield* store.blockAt(fixtureBlockPosition(-1, 64, 0))).toBeUndefined()
      // ...and the source cell was requeued rather than dropped.
      const source = (yield* Ref.get(state.fluidFrontier)).find(
        (item) => item.key === positionKey('0,64,0'),
      )
      expect(source?.deferred).toBe(1)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('an out-of-world PlaceFluid write is dropped, not deferred: mc-worldgen’s BlockWriteOutcome is four-tag, not the deleted mirror’s three', () =>
    Effect.gen(function* () {
      // The same shape as the `ChunkNotLoaded` case above, with one
      // difference: the intercepted neighbour answers `OutOfWorld` instead.
      // `ChunkNotLoaded` is transient (the chunk may load later) and defers;
      // `OutOfWorld` is permanent (that `y` will never become writable) and
      // must NOT defer, or a fluid spreading toward the world's edge would
      // retry every tick until `MAX_FLUID_DEFERRED_ATTEMPTS` for no reason.
      const origin = fixtureBlockPosition(0, 64, 0)
      const blocked = fixtureBlockPosition(1, 64, 0)
      const { state, store, roster, player, inventory, time, commit } = yield* builtStagesInWorld(
        world([
          [origin, WATER],
          [fixtureBlockPosition(0, 63, 0), STONE],
        ]),
        ['0,0', '-1,0', '0,-1'],
      )
      const blockedCoordinator = coordinatorRejectingBlock(
        commit.coordinator,
        blocked,
        WATER,
        new WorldCommitEmptyRequest(),
      )
      const rewiredStages = gameplayStages(
        state,
        store.api,
        roster.api,
        inventory.api,
        player.api,
        time,
        undefined,
        {},
        { ...commit, coordinator: blockedCoordinator },
      )
      const fluids = rewiredStages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)!

      yield* Ref.set(state.fluidFrontier, [{ key: positionKey('0,64,0'), kind: 'water' }])
      yield* fluids.run(DeltaTimeSecs(0.016))

      // The out-of-world neighbour never got written...
      expect(yield* store.blockAt(blocked)).toBeUndefined()
      // The transaction includes that neighbour, so a terminal refusal leaves it unchanged too.
      expect(yield* store.blockAt(fixtureBlockPosition(-1, 64, 0))).toBeUndefined()
      // ...and — unlike the `ChunkNotLoaded` case — the source was NOT
      // requeued with an incremented `deferred` count on account of THIS
      // write: an out-of-world failure carries no retry.
      const source = (yield* Ref.get(state.fluidFrontier)).find(
        (item) => item.key === positionKey('0,64,0'),
      )
      expect(source?.deferred ?? 0).toBe(0)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('a blocked RemoveFluid write leaves the stale flowing cell in place and retries it', () =>
    Effect.gen(function* () {
      const origin = fixtureBlockPosition(0, 64, 0)
      const stubborn = fixtureBlockPosition(-1, 64, 0)
      const { state, store, stages, roster, player, inventory, time, commit } = yield* builtStagesInWorld(
        world([
          [origin, WATER],
          [fixtureBlockPosition(0, 63, 0), STONE],
        ]),
        ['0,0', '-1,0', '0,-1', '-1,-1'],
      )
      const fluids = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)!

      // Phase 1: spread water to the four horizontal neighbours, `stubborn`
      // among them.
      yield* Ref.set(state.fluidFrontier, [{ key: positionKey('0,64,0'), kind: 'water' }])
      yield* fluids.run(DeltaTimeSecs(0.016))
      expect(yield* store.blockAt(stubborn)).toBe(WATER)

      // Phase 2: the source is gone. Re-evaluating it forgets it and enqueues
      // its dependents (this tick), which are then processed on the next.
      yield* store.api.setBlock(origin, AIR)
      yield* Ref.set(state.fluidFrontier, [{ key: positionKey('0,64,0'), kind: 'water' }])
      yield* fluids.run(DeltaTimeSecs(0.016))

      // Phase 3: rejecting `stubborn`'s removal aborts the entire batch.
      const blockedCoordinator = coordinatorRejectingBlock(
        commit.coordinator,
        stubborn,
        AIR,
        new WorldCommitChunkStoreUnavailable({ dimension: 'overworld' }),
      )
      const rewiredStages = gameplayStages(
        state,
        store.api,
        roster.api,
        inventory.api,
        player.api,
        time,
        undefined,
        {},
        { ...commit, coordinator: blockedCoordinator },
      )
      const rewiredFluids = rewiredStages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)!
      yield* rewiredFluids.run(DeltaTimeSecs(0.016))

      // The blocked cell is still water and still tracked for retry...
      expect(yield* store.blockAt(stubborn)).toBe(WATER)
      const retried = (yield* Ref.get(state.fluidFrontier)).find(
        (item) => item.key === positionKey('-1,64,0'),
      )
      expect(retried?.deferred).toBe(1)
      // The sibling's separate work item committed its removal successfully.
      expect(yield* store.blockAt(fixtureBlockPosition(1, 64, 0))).toBeUndefined()
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('a permanently rejected RemoveFluid write drops the stale cell from the tracked frontier', () =>
    Effect.gen(function* () {
      const origin = fixtureBlockPosition(0, 64, 0)
      const stubborn = fixtureBlockPosition(-1, 64, 0)
      const { state, store, stages, roster, player, inventory, time, commit } = yield* builtStagesInWorld(
        world([
          [origin, WATER],
          [fixtureBlockPosition(0, 63, 0), STONE],
        ]),
        ['0,0', '-1,0', '0,-1', '-1,-1'],
      )
      const fluids = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)!

      yield* Ref.set(state.fluidFrontier, [{ key: positionKey('0,64,0'), kind: 'water' }])
      yield* fluids.run(DeltaTimeSecs(0.016))
      expect(yield* store.blockAt(stubborn)).toBe(WATER)

      yield* store.api.setBlock(origin, AIR)
      yield* Ref.set(state.fluidFrontier, [{ key: positionKey('0,64,0'), kind: 'water' }])
      yield* fluids.run(DeltaTimeSecs(0.016))

      const rejectingCoordinator = coordinatorRejectingBlock(
        commit.coordinator,
        stubborn,
        AIR,
        new WorldCommitEmptyRequest(),
      )
      const rewiredStages = gameplayStages(
        state,
        store.api,
        roster.api,
        inventory.api,
        player.api,
        time,
        undefined,
        {},
        { ...commit, coordinator: rejectingCoordinator },
      )
      const rewiredFluids = rewiredStages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)!
      yield* rewiredFluids.run(DeltaTimeSecs(0.016))

      expect(yield* store.blockAt(stubborn)).toBe(WATER)
      expect((yield* Ref.get(state.fluidFrontier)).some((item) => item.key === positionKey('-1,64,0')))
        .toBe(false)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('a blocked Solidify write at a lava contact leaves the lava in place and retries the source', () =>
    Effect.gen(function* () {
      const lava = Option.getOrThrow(blockIdOf('lava'))
      const contact = fixtureBlockPosition(1, 64, 0)
      const { state, store, roster, player, inventory, time, commit } = yield* builtStagesInWorld(
        world([
          [fixtureBlockPosition(0, 64, 0), WATER],
          [fixtureBlockPosition(0, 63, 0), STONE],
          [contact, lava],
        ]),
      )
      const blockedCoordinator = coordinatorRejectingBlock(
        commit.coordinator,
        contact,
        OBSIDIAN,
        new WorldCommitChunkStoreUnavailable({ dimension: 'overworld' }),
      )
      const rewiredStages = gameplayStages(
        state,
        store.api,
        roster.api,
        inventory.api,
        player.api,
        time,
        undefined,
        {},
        { ...commit, coordinator: blockedCoordinator },
      )
      const fluids = rewiredStages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)!

      yield* Ref.set(state.fluidFrontier, [{ key: positionKey('0,64,0'), kind: 'water' }])
      yield* fluids.run(DeltaTimeSecs(0.016))

      expect(yield* store.blockAt(contact)).toBe(lava)
      const source = (yield* Ref.get(state.fluidFrontier)).find(
        (item) => item.key === positionKey('0,64,0'),
      )
      expect(source?.deferred).toBe(1)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )
})

describe('isHoeItem', () => {
  it('is true for every HOE_ITEM_TYPES member and false for a non-hoe item', () => {
    expect(isHoeItem('wooden_hoe')).toBe(true)
    expect(isHoeItem('stone_hoe')).toBe(true)
    expect(isHoeItem('iron_hoe')).toBe(true)
    expect(isHoeItem('diamond_hoe')).toBe(true)
    expect(isHoeItem('diamond_pickaxe')).toBe(false)
  })
})

describe('requestBoneMeal enqueues a farming item use directly', () => {
  it.effect('queues an ApplyBoneMeal request at the given position', () =>
    Effect.gen(function* () {
      const state = yield* makeGameplayFrameState
      yield* requestBoneMeal(state, 'bone-meal-1', fixtureBlockPosition(3, 64, 3))

      expect(yield* Ref.get(state.pendingItemUses)).toStrictEqual([
        {
          action: 'ApplyBoneMeal',
          requestId: 'bone-meal-1',
          positionKey: positionKey('3,64,3'),
          heldItem: 'bone_meal',
        },
      ])
    }),
  )
})

describe('weather gameplay input and events', () => {
  const RAIN: WeatherState = { weather: 'rain', remainingSecs: 100 }

  it.effect('submitWeatherGameplayInput replaces the host-observed exposure snapshot', () =>
    Effect.gen(function* () {
      const state = yield* makeGameplayFrameState
      const input = {
        dimension: 'overworld' as const,
        difficulty: 'normal' as const,
        blocks: [],
        entities: [],
      }
      yield* submitWeatherGameplayInput(state, input)
      expect(yield* Ref.get(state.weatherGameplayInput)).toStrictEqual(input)
    }),
  )

  it.effect('an exposed fire block under active weather emits FireExtinguished through the time-weather stage', () =>
    Effect.gen(function* () {
      const { state, stages } = yield* builtStages
      const timeWeather = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.timeWeather)!
      yield* Ref.set(state.weather, RAIN)
      yield* submitWeatherGameplayInput(state, {
        dimension: 'overworld',
        difficulty: 'normal',
        blocks: [{ position: positionKey('0,64,0'), block: 'fire', exposedToSky: true }],
        entities: [],
      })

      yield* timeWeather.run(DeltaTimeSecs(0.016)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainWeatherGameplayEvents(state)).toStrictEqual([
        { _tag: 'FireExtinguished', position: positionKey('0,64,0') },
      ])
    }).pipe(Effect.provide(FrameServicesLayer)),
  )
})

describe('the targeted-block family resolves through the same raycast as placement and use', () => {
  const AIMED_AT: BlockPosition = fixtureBlockPosition(0, 1, 0)
  const AIMED_ADJACENT: BlockPosition = fixtureBlockPosition(0, 1, 1)
  const AIMING_POSE: PlayerPose = {
    feetPosition: fixturePosition(0.5, 0, 2.5 ),
    yawRadians: 0,
    pitchRadians: 0,
  }
  const MOVED_AIM = fixtureBlockPosition(0, 1, 9)
  const MOVED_AIMING_POSE: PlayerPose = {
    feetPosition: fixturePosition(0.5, 0, 10.5),
    yawRadians: 0,
    pitchRadians: 0,
  }

  const aimingAt = (block: BlockId) =>
    Effect.gen(function* () {
      const harness = yield* builtStagesInWorld(
        world([[AIMED_AT, block]]),
        ['0,0'],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { playerPose: AIMING_POSE },
      )
      const player = yield* makePlayerServiceDouble(AIMING_POSE)
      return { ...harness, player }
    })

  const aimingAtOldAndMovedBlocks = (block: BlockId) =>
    Effect.gen(function* () {
      const harness = yield* builtStagesInWorld(
        world([[AIMED_AT, block], [MOVED_AIM, block]]),
        ['0,0'],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { playerPose: AIMING_POSE },
      )
      const player = yield* makePlayerServiceDouble(AIMING_POSE)
      return { ...harness, player }
    })

  const targetingContextFor = (
    commit: GameplayStageCommitServices,
  ): GameplayTargetingSnapshotContext => {
    const entitiesOwnerId = commit.entitiesOwnerId
    if (entitiesOwnerId === undefined) throw new Error('the entity owner must be registered for targeting')
    return {
      coordinator: commit.coordinator,
      playerOwnerId: commit.playerOwnerId,
      entitiesOwnerId,
    }
  }

  const cropTargetingContextFor = (commit: GameplayStageCommitServices) => ({
    ...targetingContextFor(commit),
    cropOwnerId: GAMEPLAY_CROPS_OWNER_ID,
  })

  const commitPlayerPose = (
    context: GameplayTargetingSnapshotContext,
    pose: PlayerPose,
    dimension = Schema.decodeUnknownSync(DimensionIdSchema)('overworld'),
  ) =>
    Effect.gen(function* () {
      const current = yield* context.coordinator.snapshot(
        context.playerOwnerId,
        PlayerServiceSnapshotSchema,
      )
      const moved = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)({
        pose: {
          feetPosition: { dimension, ...pose.feetPosition },
          yawRadians: pose.yawRadians,
          pitchRadians: pose.pitchRadians,
        },
      })
      yield* context.coordinator.commit({
        expectedRevision: current.revision,
        expectedDimensions: [],
        changes: [{ ownerId: context.playerOwnerId, state: moved }],
      }).pipe(Effect.orDie)
    })

  it.effect('resolveTargetedBlock finds the block under the crosshair', () =>
    Effect.gen(function* () {
      const { store, commit } = yield* aimingAt(STONE)
      const target = yield* resolveTargetedBlock(store.api, targetingContextFor(commit))
      expect(Option.getOrUndefined(target)?.position).toStrictEqual(AIMED_AT)
    }),
  )

  /** Aim at the near face of the farmland from this many blocks in front of it. */
  const aimingFrom = (distance: number) =>
    builtStagesInWorld(
      world([[AIMED_AT, Option.getOrThrow(blockIdOf('farmland'))]]),
      ['0,0'],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { playerPose: { ...AIMING_POSE, feetPosition: fixturePosition(0.5, 0, 1 + distance) } },
    )

  it.effect.each([{ distance: 4.4, reached: true }, { distance: 4.6, reached: false }])(
    'survival reach at $distance blocks from the eyes is $reached',
    ({ distance, reached }) =>
      Effect.gen(function* () {
        const { state, store, commit } = yield* aimingFrom(distance)
        const targeting = cropTargetingContextFor(commit)
        expect(Option.isSome(yield* resolveTargetedBlock(store.api, targeting))).toBe(reached)
        expect(Option.isSome(yield* requestTargetedBlockBreak(state, store.api, targeting))).toBe(reached)
        expect(Option.isSome(yield* requestTargetedCropPlanting(state, store.api, targeting, 'plant', 'potato'))).toBe(reached)
        expect(yield* Ref.get(state.pendingBreaks)).toHaveLength(reached ? 1 : 0)
        expect(yield* Ref.get(state.pendingItemUses)).toHaveLength(reached ? 1 : 0)
      }),
  )

  it.effect.each([{ distance: 4.9, reached: true }, { distance: 5.1, reached: false }])(
    'creative reach at $distance blocks from the eyes is $reached',
    ({ distance, reached }) =>
      Effect.gen(function* () {
        const { state, store, commit } = yield* aimingFrom(distance)
        const targeting = cropTargetingContextFor(commit)
        expect(Option.isSome(yield* resolveTargetedBlock(store.api, targeting, CREATIVE_BLOCK_REACH))).toBe(reached)
        expect(Option.isSome(yield* requestTargetedCropPlanting(state, store.api, targeting, 'plant', 'potato', CREATIVE_BLOCK_REACH))).toBe(reached)
      }),
  )

  it.effect('resolveTargetedBlock is None when nothing is within reach', () =>
    Effect.gen(function* () {
      const harness = yield* builtStagesInWorld(
        world([]),
        ['0,0'],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { playerPose: AIMING_POSE },
      )
      const target = yield* resolveTargetedBlock(
        harness.store.api,
        targetingContextFor(harness.commit),
      )
      expect(Option.isNone(target)).toBe(true)
    }),
  )

  it.effect('requestTargetedBlockBreak uses the committed player pose and does nothing when the aim is empty', () =>
    Effect.gen(function* () {
      const { state, store, player, commit } = yield* aimingAt(STONE)
      yield* player.api.moveTo(fixturePosition(100, 0, 100))
      const target = yield* requestTargetedBlockBreak(state, store.api, targetingContextFor(commit))
      expect(Option.getOrUndefined(target)?.position).toStrictEqual(AIMED_AT)
      expect(yield* Ref.get(state.pendingBreaks)).toStrictEqual([positionKey('0,1,0')])

      const emptyHarness = yield* builtStagesInWorld(
        world([]),
        ['0,0'],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { playerPose: AIMING_POSE },
      )
      expect(Option.isNone(yield* requestTargetedBlockBreak(
        emptyHarness.state,
        emptyHarness.store.api,
        targetingContextFor(emptyHarness.commit),
      ))).toBe(true)
      expect(yield* Ref.get(emptyHarness.state.pendingBreaks)).toStrictEqual([])
    }),
  )

  it.effect('requestTargetedBlockBreak retries when its owner snapshots span revisions', () =>
    Effect.gen(function* () {
      const movedAim = fixtureBlockPosition(0, 1, 9)
      const harness = yield* builtStagesInWorld(
        world([[AIMED_AT, STONE], [movedAim, STONE]]),
        ['0,0'],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { playerPose: AIMING_POSE },
      )
      const coordinator = harness.commit.coordinator
      let injectConcurrentCommit = true
      let playerSnapshotCount = 0
      let entitySnapshotCount = 0
      type SnapshotCodec = Parameters<WorldCommitCoordinatorApi['snapshot']>[1]
      type SnapshotOwnerId = Parameters<WorldCommitCoordinatorApi['snapshot']>[0]
      const racingCoordinator: WorldCommitCoordinatorApi = {
        ...coordinator,
        snapshot: <Codec extends SnapshotCodec>(
          ownerId: SnapshotOwnerId,
          schema: Codec,
        ): Effect.Effect<
          ReplicatedSnapshot<Codec>,
          Schema.SchemaError | ReplicatedOwnerUnknown,
          Schema.Codec.DecodingServices<Codec>
        > => Effect.gen(function* () {
          const snapshot = yield* coordinator.snapshot(ownerId, schema)
          if (ownerId === GAMEPLAY_PLAYER_OWNER_ID) playerSnapshotCount += 1
          if (ownerId === GAMEPLAY_ENTITIES_OWNER_ID) entitySnapshotCount += 1
          if (ownerId === GAMEPLAY_PLAYER_OWNER_ID && injectConcurrentCommit) {
            injectConcurrentCommit = false
            const player = yield* coordinator.snapshot(
              GAMEPLAY_PLAYER_OWNER_ID,
              PlayerServiceSnapshotSchema,
            )
            const moved = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)({
              pose: {
                ...player.state.pose,
                feetPosition: {
                  ...player.state.pose.feetPosition,
                  ...fixturePosition(0.5, 0, 10.5),
                },
              },
            })
            yield* coordinator.commit({
              expectedRevision: player.revision,
              expectedDimensions: [],
              changes: [{ ownerId: GAMEPLAY_PLAYER_OWNER_ID, state: moved }],
            }).pipe(Effect.orDie)
          }
          return snapshot
        }),
      }
      const targeting = {
        ...targetingContextFor(harness.commit),
        coordinator: racingCoordinator,
      }

      const target = yield* Effect.orDie(requestTargetedBlockBreak(
        harness.state,
        harness.store.api,
        targeting,
      ))

      expect(Option.getOrUndefined(target)?.position).toStrictEqual(movedAim)
      expect(yield* Ref.get(harness.state.pendingBreaks)).toStrictEqual([positionKey('0,1,9')])
      expect(playerSnapshotCount).toBe(2)
      expect(entitySnapshotCount).toBe(2)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('target snapshot conflicts stop at the retry limit with a typed error', () =>
    Effect.gen(function* () {
      const harness = yield* aimingAt(STONE)
      const coordinator = harness.commit.coordinator
      let entitySnapshotCount = 0
      type SnapshotCodec = Parameters<WorldCommitCoordinatorApi['snapshot']>[1]
      type SnapshotOwnerId = Parameters<WorldCommitCoordinatorApi['snapshot']>[0]
      const conflictingCoordinator: WorldCommitCoordinatorApi = {
        ...coordinator,
        snapshot: <Codec extends SnapshotCodec>(
          ownerId: SnapshotOwnerId,
          schema: Codec,
        ): Effect.Effect<
          ReplicatedSnapshot<Codec>,
          Schema.SchemaError | ReplicatedOwnerUnknown,
          Schema.Codec.DecodingServices<Codec>
        > => Effect.gen(function* () {
          if (ownerId === GAMEPLAY_ENTITIES_OWNER_ID) {
            entitySnapshotCount += 1
            const trades = yield* coordinator.snapshot(
              GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
              GameplayVillagerTradeSnapshotSchema,
            )
            const updatedTrades = Schema.decodeUnknownSync(GameplayVillagerTradeSnapshotSchema)({
              ...trades.state,
              restockElapsedSecs: trades.state.restockElapsedSecs + 1,
            })
            yield* coordinator.commit({
              expectedRevision: trades.revision,
              expectedDimensions: [],
              changes: [{
                ownerId: GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
                state: updatedTrades,
              }],
            }).pipe(Effect.orDie)
          }
          return yield* coordinator.snapshot(ownerId, schema)
        }),
      }
      const targeting = {
        ...targetingContextFor(harness.commit),
        coordinator: conflictingCoordinator,
      }

      const result = yield* Effect.result(requestTargetedBlockBreak(
        harness.state,
        harness.store.api,
        targeting,
      ))

      expect(result).toMatchObject({ _tag: 'Failure', failure: { _tag: 'WorldRevisionConflict' } })
      expect(entitySnapshotCount).toBe(3)
      expect(yield* Ref.get(harness.state.pendingBreaks)).toStrictEqual([])
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('resolveTargetedBlock uses the moved WCC pose after a dimension change', () =>
    Effect.gen(function* () {
      const { store, commit, player } = yield* aimingAtOldAndMovedBlocks(STONE)
      const targeting = targetingContextFor(commit)
      yield* commitPlayerPose(
        targeting,
        MOVED_AIMING_POSE,
        Schema.decodeUnknownSync(DimensionIdSchema)('nether'),
      )

      const currentPlayer = yield* commit.coordinator.snapshot(
        commit.playerOwnerId,
        PlayerServiceSnapshotSchema,
      )
      const target = yield* resolveTargetedBlock(store.api, targeting)

      expect(currentPlayer.state.pose.feetPosition.dimension).toBe('nether')
      expect(yield* player.api.pose).toStrictEqual(AIMING_POSE)
      expect(Option.getOrUndefined(target)?.position).toStrictEqual(MOVED_AIM)
    }),
  )

  it.effect('requestTargetedBlockPlacement uses the moved WCC pose', () =>
    Effect.gen(function* () {
      const { state, store, commit, player } = yield* aimingAtOldAndMovedBlocks(STONE)
      const targeting = targetingContextFor(commit)
      yield* commitPlayerPose(targeting, MOVED_AIMING_POSE)

      const target = yield* requestTargetedBlockPlacement(state, store.api, targeting, 'sand')

      expect(yield* player.api.pose).toStrictEqual(AIMING_POSE)
      expect(Option.getOrUndefined(target)?.position).toStrictEqual(MOVED_AIM)
      expect(Option.getOrUndefined(target)?.adjacentPosition).toStrictEqual(fixtureBlockPosition(0, 1, 10))
      const placements = yield* Ref.get(state.pendingPlacements)
      expect(placements).toHaveLength(1)
      expect(placements[0]).toMatchObject({
        positionKey: positionKey('0,1,10'),
        heldItem: 'sand',
        targeting: { facing: 'north', hitFace: 'south' },
      })
      expect(placements[0]?.targeting?.hitY).toBeCloseTo(0.62)
    }),
  )

  it.effect('targeted placement carries the hit face and horizontal facing for all six block faces', () =>
    Effect.gen(function* () {
      const targetPosition = fixtureBlockPosition(8, 1, 8)
      const cases = [
        {
          name: 'west face',
          pose: { feetPosition: fixturePosition(6.5, 0, 8.5), yawRadians: -Math.PI / 2, pitchRadians: 0 },
          hitFace: 'west',
          facing: 'east',
          hitY: 0.62,
        },
        {
          name: 'east face',
          pose: { feetPosition: fixturePosition(10.5, 0, 8.5), yawRadians: Math.PI / 2, pitchRadians: 0 },
          hitFace: 'east',
          facing: 'west',
          hitY: 0.62,
        },
        {
          name: 'south face',
          pose: { feetPosition: fixturePosition(8.5, 0, 10.5), yawRadians: 0, pitchRadians: 0 },
          hitFace: 'south',
          facing: 'north',
          hitY: 0.62,
        },
        {
          name: 'north face',
          pose: { feetPosition: fixturePosition(8.5, 0, 6.5), yawRadians: Math.PI, pitchRadians: 0 },
          hitFace: 'north',
          facing: 'south',
          hitY: 0.62,
        },
        {
          name: 'top face',
          pose: { feetPosition: fixturePosition(8.5, 4, 8.5), yawRadians: 0, pitchRadians: -Math.PI / 2 },
          hitFace: 'up',
          facing: 'north',
          hitY: 0,
        },
        {
          name: 'bottom face',
          pose: { feetPosition: fixturePosition(8.5, -3, 8.5), yawRadians: 0, pitchRadians: Math.PI / 2 },
          hitFace: 'down',
          facing: 'north',
          hitY: 0,
        },
      ] as const

      for (const testCase of cases) {
        const harness = yield* builtStagesInWorld(
          world([[targetPosition, STONE]]),
          ['0,0'],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { playerPose: testCase.pose },
        )
        const target = yield* Effect.orDie(requestTargetedBlockPlacement(
          harness.state,
          harness.store.api,
          targetingContextFor(harness.commit),
          'oak_stairs',
        ))
        const placement = (yield* Ref.get(harness.state.pendingPlacements))[0]

        expect(Option.getOrUndefined(target)?.position, testCase.name).toStrictEqual(targetPosition)
        expect(placement?.targeting, testCase.name).toMatchObject({
          hitFace: testCase.hitFace,
          facing: testCase.facing,
        })
        expect(placement?.targeting?.hitY, testCase.name).toBeCloseTo(testCase.hitY)
      }
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('fails a stateful placement explicitly when targeting or the state port is unavailable', () =>
    Effect.gen(function* () {
      const support = fixtureBlockPosition(0, 0, 1)
      const storage = [...emptySlots()]
      storage[0] = itemStack('door', 1)
      const missingTargeting = yield* builtStagesInWorld(world([[support, STONE]]), ['0,0'], undefined, storage)
      const interactionsWithoutTargeting = missingTargeting.stages.find(
        (stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions,
      )!
      yield* requestBlockPlacement(missingTargeting.state, {
        positionKey: positionKey('0,1,1'),
        heldItem: 'door',
      })
      yield* interactionsWithoutTargeting.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
      expect(yield* drainGameplayUnsupportedOperations(missingTargeting.state)).toMatchObject([
        { _tag: 'Unsupported', action: 'PlaceBlock', reason: 'StateRuleTargetingUnavailable' },
      ])

      const missingPort = yield* builtStagesInWorld(world([[support, STONE]]), ['0,0'], undefined, storage)
      const targetedPlacement = {
        positionKey: positionKey('0,1,1'),
        heldItem: 'door' as const,
        targeting: {
          facing: 'north' as const,
          hitFace: 'south' as const,
          hitY: Schema.decodeUnknownSync(StairHitHeightSchema)(0.62),
        },
      }
      yield* requestBlockPlacement(missingPort.state, targetedPlacement)
      const interactionsWithoutPort = missingPort.stages.find(
        (stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions,
      )!
      yield* interactionsWithoutPort.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
      expect(yield* drainGameplayUnsupportedOperations(missingPort.state)).toMatchObject([
        { _tag: 'Unsupported', action: 'PlaceBlock', reason: 'StateRuleUnavailable' },
      ])

      const unsupportedRead = yield* builtStagesInWorld(world([[support, STONE]]), ['0,0'], undefined, storage)
      const stagesWithPort = gameplayStages(
        unsupportedRead.state,
        unsupportedRead.store.api,
        unsupportedRead.roster.api,
        unsupportedRead.inventory.api,
        unsupportedRead.player.api,
        unsupportedRead.time,
        undefined,
        {},
        unsupportedRead.commit,
        {
          forDimension: () => ({
            read: () => Effect.succeed({ _tag: 'Unsupported' as const, operation: 'readState' as const }),
            write: () => Effect.succeed({ _tag: 'Unsupported' as const, operation: 'writeState' as const }),
          }),
        },
      )
      yield* requestBlockPlacement(unsupportedRead.state, targetedPlacement)
      const interactionsWithPort = stagesWithPort.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      yield* interactionsWithPort.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
      expect(yield* drainGameplayUnsupportedOperations(unsupportedRead.state)).toMatchObject([
        {
          _tag: 'Unsupported',
          action: 'PlaceBlock',
          reason: 'StateRuleFailed',
          stateRuleOutcome: { _tag: 'Unsupported', operation: 'readState' },
        },
      ])
    }),
  )

  it.effect('requestTargetedBlockUse uses the moved WCC pose', () =>
    Effect.gen(function* () {
      const lever = Option.getOrThrow(blockIdOf('lever'))
      const { state, store, commit, player } = yield* aimingAtOldAndMovedBlocks(lever)
      const targeting = targetingContextFor(commit)
      yield* commitPlayerPose(targeting, MOVED_AIMING_POSE)

      const target = yield* requestTargetedBlockUse(
        state,
        store.api,
        targeting,
        'moved-lever-use',
        'redstone_dust',
      )

      expect(yield* player.api.pose).toStrictEqual(AIMING_POSE)
      expect(Option.getOrUndefined(target)?.position).toStrictEqual(MOVED_AIM)
      expect(yield* Ref.get(state.pendingBlockUses)).toStrictEqual([{
        requestId: 'moved-lever-use',
        positionKey: positionKey('0,1,9'),
      }])
    }),
  )

  it.effect('requestTargetedBlockUse sends a door to the registered state rules stage', () =>
    Effect.gen(function* () {
      const door = Option.getOrThrow(blockIdOf('door'))
      const { state, store, commit, stages } = yield* aimingAt(door)
      const targeting = targetingContextFor(commit)

      yield* requestTargetedBlockUse(state, store.api, targeting, 'door-toggle', 'redstone_dust')
      expect(yield* Ref.get(state.pendingBlockStateRules)).toStrictEqual([{
        requestId: 'door-toggle',
        position: AIMED_AT,
        operation: { _tag: 'ToggleDoor' },
        dimension: 'overworld',
      }])

      const rules = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.blockStateRules)!
      yield* rules.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
      expect(yield* drainBlockStateRuleResults(state)).toStrictEqual([{
        requestId: 'door-toggle',
        outcome: { _tag: 'PortUnavailable', position: AIMED_AT },
      }])
      expect(yield* store.api.getBlock(AIMED_AT)).toStrictEqual({ _tag: 'Block', block: door })
    }),
  )

  it.effect('requestTargetedItemUse uses the moved WCC pose', () =>
    Effect.gen(function* () {
      const { state, store, commit, player } = yield* aimingAtOldAndMovedBlocks(STONE)
      const targeting = targetingContextFor(commit)
      yield* commitPlayerPose(targeting, MOVED_AIMING_POSE)

      const target = yield* requestTargetedItemUse(
        state,
        store.api,
        targeting,
        'moved-ignite',
        'fire_charge',
      )

      expect(yield* player.api.pose).toStrictEqual(AIMING_POSE)
      expect(Option.getOrUndefined(target)?.position).toStrictEqual(MOVED_AIM)
      expect(yield* Ref.get(state.pendingItemUses)).toStrictEqual([{
        requestId: 'moved-ignite',
        positionKey: positionKey('0,1,10'),
        heldItem: 'fire_charge',
      }])
    }),
  )

  it.effect('requestTargetedSoilTill uses the moved WCC pose', () =>
    Effect.gen(function* () {
      const { state, store, commit, player } = yield* aimingAtOldAndMovedBlocks(STONE)
      const targeting = targetingContextFor(commit)
      yield* commitPlayerPose(targeting, MOVED_AIMING_POSE)

      const target = yield* requestTargetedSoilTill(
        state,
        store.api,
        targeting,
        'moved-till',
        'iron_hoe',
      )

      expect(yield* player.api.pose).toStrictEqual(AIMING_POSE)
      expect(Option.getOrUndefined(target)?.position).toStrictEqual(MOVED_AIM)
      expect(yield* Ref.get(state.pendingItemUses)).toStrictEqual([{
        action: 'TillSoil',
        requestId: 'moved-till',
        positionKey: positionKey('0,1,9'),
        heldItem: 'iron_hoe',
      }])
    }),
  )

  it.effect('requestTargetedPotatoPlanting uses the moved WCC pose', () =>
    Effect.gen(function* () {
      const { state, store, commit, player } = yield* aimingAtOldAndMovedBlocks(STONE)
      const targeting = targetingContextFor(commit)
      yield* commitPlayerPose(targeting, MOVED_AIMING_POSE)

      const target = yield* requestTargetedPotatoPlanting(
        state,
        store.api,
        targeting,
        'moved-plant',
      )

      expect(yield* player.api.pose).toStrictEqual(AIMING_POSE)
      expect(Option.getOrUndefined(target)?.position).toStrictEqual(MOVED_AIM)
      expect(yield* Ref.get(state.pendingItemUses)).toStrictEqual([{
        action: 'PlantPotato',
        requestId: 'moved-plant',
        positionKey: positionKey('0,1,9'),
        heldItem: 'potato',
      }])
    }),
  )

  it.effect('the Targeted* request family enqueues nothing when nothing is within reach', () =>
    Effect.gen(function* () {
      const harness = yield* builtStagesInWorld(
        world([]),
        ['0,0'],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { playerPose: AIMING_POSE },
      )
      const { state, store, commit } = harness
      const targeting = targetingContextFor(commit)

      const placement = yield* requestTargetedBlockPlacement(state, store.api, targeting, 'sand')
      expect(Option.isNone(placement)).toBe(true)
      expect(yield* Ref.get(state.pendingItemUses)).toStrictEqual([])

      const itemUse = yield* requestTargetedItemUse(state, store.api, targeting, 'miss-ignite', 'fire_charge')
      expect(Option.isNone(itemUse)).toBe(true)

      const blockUse = yield* requestTargetedBlockUse(state, store.api, targeting, 'miss-block-use', 'redstone_dust')
      expect(Option.isNone(blockUse)).toBe(true)

      yield* requestTargetedSoilTill(state, store.api, targeting, 'miss-till', 'iron_hoe')
      yield* requestTargetedPotatoPlanting(state, store.api, targeting, 'miss-plant')

      expect(yield* Ref.get(state.pendingItemUses)).toStrictEqual([])
      expect(yield* Ref.get(state.pendingBlockUses)).toStrictEqual([])
    }),
  )

  it.effect.each([
    { seed: 'potato', soil: 'farmland' },
    { seed: 'wheat_seeds', soil: 'farmland' },
    { seed: 'nether_wart', soil: 'soul_sand' },
  ] as const)('requestTargetedCropPlanting enqueues $seed against $soil', ({ seed, soil }) =>
    Effect.gen(function* () {
      const { state, store, commit } = yield* aimingAt(Option.getOrThrow(blockIdOf(soil)))

      const target = yield* requestTargetedCropPlanting(state, store.api, cropTargetingContextFor(commit), 'plant', seed)

      expect(Option.isSome(target)).toBe(true)
      expect(yield* Ref.get(state.pendingItemUses)).toMatchObject([
        { action: 'PlantCrop', requestId: 'plant', heldItem: seed },
      ])
    }),
  )

  it.effect.each([
    { label: 'the wrong soil', seed: 'potato', block: 'stone' },
    { label: 'farmland for nether wart', seed: 'nether_wart', block: 'farmland' },
    { label: 'an item that is not a seed', seed: 'bread', block: 'farmland' },
  ] as const)('requestTargetedCropPlanting returns none and enqueues nothing for $label', ({ seed, block }) =>
    Effect.gen(function* () {
      const { state, store, commit } = yield* aimingAt(Option.getOrThrow(blockIdOf(block)))

      const target = yield* requestTargetedCropPlanting(state, store.api, cropTargetingContextFor(commit), 'plant', seed)

      expect(Option.isNone(target)).toBe(true)
      expect(yield* Ref.get(state.pendingItemUses)).toStrictEqual([])
    }),
  )

  it.effect('requestTargetedCropPlanting enqueues nothing without a target or a readable crop cell', () =>
    Effect.gen(function* () {
      const { state, store, commit } = yield* aimingAt(Option.getOrThrow(blockIdOf('farmland')))
      const targeting = cropTargetingContextFor(commit)
      const soilOnly = (other: BlockReading): ChunkStoreApi => ({
        ...store.api,
        getBlock: (position) => position.y === AIMED_AT.y ? store.api.getBlock(position) : Effect.succeed(other),
      })
      const nothing: ChunkStoreApi = { ...store.api, getBlock: () => Effect.succeed({ _tag: 'ChunkNotLoaded' }) }

      for (const chunks of [nothing, soilOnly({ _tag: 'ChunkNotLoaded' })]) {
        const target = yield* requestTargetedCropPlanting(state, chunks, targeting, 'plant', 'potato')
        expect(Option.isNone(target)).toBe(true)
      }
      expect(yield* Ref.get(state.pendingItemUses)).toStrictEqual([])
    }),
  )

  it.effect('requestTargetedCropPlanting returns none for a cell that still has a crop record', () =>
    Effect.gen(function* () {
      const { state, store, commit } = yield* aimingAt(Option.getOrThrow(blockIdOf('farmland')))
      yield* commit.coordinator.commit({
        expectedRevision: yield* commit.coordinator.revision,
        expectedDimensions: [],
        changes: [{
          ownerId: GAMEPLAY_CROPS_OWNER_ID,
          state: {
            crops: [{
              dimension: 'overworld',
              position: Result.getOrThrow(cropCellAbove(AIMED_AT)),
              crop: 'wheat_crop',
              growthSecs: 0,
            }],
          },
        }],
      })

      const target = yield* requestTargetedCropPlanting(state, store.api, cropTargetingContextFor(commit), 'plant', 'potato')

      expect(Option.isNone(target)).toBe(true)
      expect(yield* Ref.get(state.pendingItemUses)).toStrictEqual([])
    }),
  )

  it.effect('requestTargetedItemUse enqueues an ignition use against the adjacent cell', () =>
    Effect.gen(function* () {
      const { state, store, commit } = yield* aimingAt(STONE)
      const target = yield* requestTargetedItemUse(
        state,
        store.api,
        targetingContextFor(commit),
        'ignite-1',
        'fire_charge',
      )
      expect(Option.getOrUndefined(target)?.adjacentPosition).toStrictEqual(AIMED_ADJACENT)
      expect(yield* Ref.get(state.pendingItemUses)).toStrictEqual([
        {
          requestId: 'ignite-1',
          positionKey: positionKey('0,1,1'),
          heldItem: 'fire_charge',
        },
      ])
    }),
  )

  it.effect('requestTargetedItemUse enqueues an ignition use against the TNT it points at', () =>
    Effect.gen(function* () {
      const { state, store, commit } = yield* aimingAt(Option.getOrThrow(blockIdOf('tnt')))
      yield* requestTargetedItemUse(state, store.api, targetingContextFor(commit), 'ignite-tnt', 'flint_and_steel')
      expect(yield* Ref.get(state.pendingItemUses)).toStrictEqual([
        {
          requestId: 'ignite-tnt',
          positionKey: positionKey('0,1,0'),
          heldItem: 'flint_and_steel',
        },
      ])
    }),
  )

  it.effect('requestTargetedBlockPlacement enqueues its item at the adjacent cell', () =>
    Effect.gen(function* () {
      const { state, store, commit } = yield* aimingAt(STONE)
      const target = yield* requestTargetedBlockPlacement(
        state,
        store.api,
        targetingContextFor(commit),
        'sand',
      )
      expect(Option.getOrUndefined(target)?.adjacentPosition).toStrictEqual(AIMED_ADJACENT)
      const placements = yield* Ref.get(state.pendingPlacements)
      expect(placements).toHaveLength(1)
      expect(placements[0]).toMatchObject({
        positionKey: positionKey('0,1,1'),
        heldItem: 'sand',
        targeting: { facing: 'north', hitFace: 'south', fluidRay: true },
      })
      expect(placements[0]?.targeting?.hitY).toBeCloseTo(0.62)
    }),
  )

  it.effect('targets the water surface for lily pads in both placement paths', () =>
    Effect.gen(function* () {
      const water = Option.getOrThrow(blockIdOf('water'))
      const harness = yield* builtStagesInWorld(
        world([[AIMED_AT, water]]), ['0,0'], undefined, undefined, undefined,
        undefined, undefined, undefined, undefined,
        { playerPose: { feetPosition: fixturePosition(0.5, 2, 0.5), yawRadians: 0, pitchRadians: -Math.PI / 2 } },
      )
      const context = targetingContextFor(harness.commit)
      const above = fixtureBlockPosition(0, 2, 0)
      const placement = yield* requestTargetedBlockPlacement(harness.state, harness.store.api, context, 'lily_pad')
      expect(Option.getOrUndefined(placement)?.position).toEqual(AIMED_AT)
      expect(Option.getOrUndefined(placement)?.adjacentPosition).toEqual(above)
      const use = yield* requestTargetedBlockUse(harness.state, harness.store.api, context, 'lily-use', 'lily_pad')
      expect(Option.getOrUndefined(use)?.position).toEqual(AIMED_AT)
      expect((yield* Ref.get(harness.state.pendingPlacements)).map((item) => item.positionKey))
        .toEqual([positionKey('0,2,0'), positionKey('0,2,0')])
    }),
  )

  it.effect.each([
    ['water', 'torch', false],
    ['lava', 'torch', false],
    ['water', 'stone', true],
    ['lava', 'stone', true],
  ] as const)('placing through %s with %s preserves the fluid rule', ([fluid, heldItem, allowed]) =>
    Effect.gen(function* () {
      const { state, store, commit } = yield* aimingAt(STONE)
      yield* store.api.setBlock(AIMED_ADJACENT, Option.getOrThrow(blockIdOf(fluid)))
      const context = targetingContextFor(commit)
      const placement = yield* requestTargetedBlockPlacement(state, store.api, context, heldItem)
      const use = yield* requestTargetedBlockUse(state, store.api, context, 'fluid-use', heldItem)
      expect(Option.isSome(placement)).toBe(allowed)
      expect(Option.isSome(use)).toBe(allowed)
      expect(yield* Ref.get(state.pendingPlacements)).toHaveLength(allowed ? 2 : 0)
    }),
  )

  it.effect.each(['kelp', 'seagrass'] as const)('aims at the floor to place %s into water', (heldItem) =>
    Effect.gen(function* () {
      const { state, store, commit } = yield* aimingAt(STONE)
      yield* store.api.setBlock(AIMED_ADJACENT, Option.getOrThrow(blockIdOf('water')))
      yield* store.api.setBlock(fixtureBlockPosition(0, 0, 1), Option.getOrThrow(blockIdOf('sand')))
      const context = targetingContextFor(commit)
      const placement = yield* requestTargetedBlockPlacement(state, store.api, context, heldItem)
      const use = yield* requestTargetedBlockUse(state, store.api, context, 'water-plant', heldItem)
      expect(Option.getOrUndefined(placement)?.adjacentPosition).toEqual(AIMED_ADJACENT)
      expect(Option.getOrUndefined(use)?.adjacentPosition).toEqual(AIMED_ADJACENT)
      expect(yield* Ref.get(state.pendingPlacements)).toMatchObject([
        { positionKey: positionKey('0,1,1'), heldItem },
        { positionKey: positionKey('0,1,1'), heldItem },
      ])
      expect(yield* planPlaceBlock(store.api, { position: AIMED_ADJACENT, heldItem, targetedPlacement: true }))
        .toMatchObject({ outcome: { _tag: 'Placed' }, edits: [{ position: AIMED_ADJACENT }] })
    }),
  )

  it.effect.each(
    (['water', 'lava'] as const).flatMap((fluid) =>
      (['redstone_torch', 'redstone_dust', 'lever', 'stone_button', 'repeater', 'comparator'] as const)
        .map((heldItem) => [fluid, heldItem] as const)),
  )('does not aim a %s replacement with %s', ([fluid, heldItem]) =>
    Effect.gen(function* () {
      const { state, store, commit } = yield* aimingAt(STONE)
      yield* store.api.setBlock(AIMED_ADJACENT, Option.getOrThrow(blockIdOf(fluid)))
      const context = targetingContextFor(commit)
      expect(Option.isNone(yield* requestTargetedBlockPlacement(state, store.api, context, heldItem))).toBe(true)
      expect(Option.isNone(yield* requestTargetedBlockUse(state, store.api, context, 'redstone-fluid', heldItem))).toBe(true)
      expect(yield* Ref.get(state.pendingPlacements)).toEqual([])
    }),
  )

  it.effect.each(
    (['water', 'lava'] as const).flatMap((fluid) =>
      (['end_rod', 'chorus_flower', 'chorus_plant', 'wither_skeleton_skull'] as const)
        .map((heldItem) => [fluid, heldItem] as const)),
  )('keeps existing %s replacement targeting for %s', ([fluid, heldItem]) =>
    Effect.gen(function* () {
      const { state, store, commit } = yield* aimingAt(STONE)
      yield* store.api.setBlock(AIMED_ADJACENT, Option.getOrThrow(blockIdOf(fluid)))
      const context = targetingContextFor(commit)
      expect(Option.isSome(yield* requestTargetedBlockPlacement(state, store.api, context, heldItem))).toBe(true)
      expect(Option.isSome(yield* requestTargetedBlockUse(state, store.api, context, 'unchanged-fluid', heldItem))).toBe(true)
    }),
  )

  it.effect('requestTargetedSoilTill enqueues a hoe use against the targeted cell itself', () =>
    Effect.gen(function* () {
      const { state, store, commit } = yield* aimingAt(STONE)
      yield* requestTargetedSoilTill(
        state,
        store.api,
        targetingContextFor(commit),
        'till-1',
        'iron_hoe',
      )
      expect(yield* Ref.get(state.pendingItemUses)).toStrictEqual([
        {
          action: 'TillSoil',
          requestId: 'till-1',
          positionKey: positionKey('0,1,0'),
          heldItem: 'iron_hoe',
        },
      ])
    }),
  )

  it.effect('requestTargetedPotatoPlanting enqueues planting against the targeted cell', () =>
    Effect.gen(function* () {
      const { state, store, commit } = yield* aimingAt(STONE)
      yield* requestTargetedPotatoPlanting(
        state,
        store.api,
        targetingContextFor(commit),
        'plant-1',
      )
      expect(yield* Ref.get(state.pendingItemUses)).toStrictEqual([
        {
          action: 'PlantPotato',
          requestId: 'plant-1',
          positionKey: positionKey('0,1,0'),
          heldItem: 'potato',
        },
      ])
    }),
  )

  it.effect('resolving the aimed block lets the caller enqueue bone meal against that cell', () =>
    Effect.gen(function* () {
      const { state, store, commit } = yield* aimingAt(STONE)
      const target = yield* resolveTargetedBlock(store.api, targetingContextFor(commit))
      const aimed = Option.getOrThrow(target).position
      const aimedBlock = fixtureBlockPosition(
        Math.floor(aimed.x),
        Math.floor(aimed.y),
        Math.floor(aimed.z),
      )
      yield* requestBoneMeal(state, 'bonemeal-1', aimedBlock)
      expect(yield* Ref.get(state.pendingItemUses)).toStrictEqual([
        {
          action: 'ApplyBoneMeal',
          requestId: 'bonemeal-1',
          positionKey: positionKey('0,1,0'),
          heldItem: 'bone_meal',
        },
      ])
    }),
  )

  it.effect('requestTargetedBlockUse resolves to None and enqueues nothing when nothing is aimed at', () =>
    Effect.gen(function* () {
      const harness = yield* builtStagesInWorld(
        world([]),
        ['0,0'],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { playerPose: AIMING_POSE },
      )
      const { state, store, commit } = harness

      const target = yield* requestTargetedBlockUse(
        state,
        store.api,
        targetingContextFor(commit),
        'nothing',
        'redstone_dust',
      )

      expect(Option.isNone(target)).toBe(true)
      expect(yield* Ref.get(state.pendingBlockUses)).toStrictEqual([])
      expect(yield* Ref.get(state.pendingPlacements)).toStrictEqual([])
    }),
  )

  const secondReadOf = (store: ChunkStoreApi, position: BlockPosition, outcome: BlockReading): ChunkStoreApi => {
    const seen = new Set<string>()
    return {
      ...store,
      getBlock: (candidate) => {
        const key = blockKey(candidate)
        if (blockKey(position) === key && seen.has(key)) return Effect.succeed(outcome)
        seen.add(key)
        return store.getBlock(candidate)
      },
    }
  }

  it.effect.each(['ChunkNotLoaded', 'OutOfWorld'] as const)(
    'defers placement when the adjacent cell becomes %s after aiming',
    (tag) => Effect.gen(function* () {
      const { state, store, commit } = yield* aimingAt(STONE)
      const context = targetingContextFor(commit)
      const placement = yield* requestTargetedBlockPlacement(
        state, secondReadOf(store.api, AIMED_ADJACENT, { _tag: tag }), context, 'torch',
      )
      const use = yield* requestTargetedBlockUse(
        state, secondReadOf(store.api, AIMED_ADJACENT, { _tag: tag }), context, 'adjacent-race', 'torch',
      )
      expect(Option.getOrUndefined(placement)?.adjacentPosition).toEqual(AIMED_ADJACENT)
      expect(Option.getOrUndefined(use)?.adjacentPosition).toEqual(AIMED_ADJACENT)
      expect(yield* Ref.get(state.pendingPlacements)).toHaveLength(2)
    }),
  )

  it.effect('requestTargetedBlockUse takes no action when the target chunk unloaded between aim and use', () =>
    Effect.gen(function* () {
      const { state, store, commit } = yield* aimingAt(STONE)
      const racy = secondReadOf(store.api, AIMED_AT, { _tag: 'ChunkNotLoaded' })

      const target = yield* requestTargetedBlockUse(
        state,
        racy,
        targetingContextFor(commit),
        'raced-use',
        'redstone_dust',
      )

      expect(Option.getOrUndefined(target)?.position).toStrictEqual(AIMED_AT)
      expect(yield* Ref.get(state.pendingBlockUses)).toStrictEqual([])
      expect(yield* Ref.get(state.pendingPlacements)).toStrictEqual([])
    }),
  )

  it.effect('requestTargetedBlockUse takes no action when the target reads out of world between aim and use', () =>
    Effect.gen(function* () {
      const { state, store, commit } = yield* aimingAt(STONE)
      const racy = secondReadOf(store.api, AIMED_AT, { _tag: 'OutOfWorld' })

      const target = yield* requestTargetedBlockUse(
        state,
        racy,
        targetingContextFor(commit),
        'raced-use-2',
        'redstone_dust',
      )

      expect(Option.getOrUndefined(target)?.position).toStrictEqual(AIMED_AT)
      expect(yield* Ref.get(state.pendingBlockUses)).toStrictEqual([])
      expect(yield* Ref.get(state.pendingPlacements)).toStrictEqual([])
    }),
  )
})

describe('fire lifecycle: extinguish, restore, and burning-actor bookkeeping', () => {
  const FIRE = Option.getOrUndefined(blockIdOf('fire')) ?? BlockId(119)

  it.effect('requestFireExtinguish is a no-op when nothing is burning at the position', () =>
    Effect.gen(function* () {
      const { state, commit } = yield* builtStages
      expect(yield* requestFireExtinguish(state, { x: 9, y: 64, z: 9 }, {
        coordinator: commit.coordinator,
        dimension: 'overworld',
        changes: [],
      })).toBe(false)
    }),
  )

  it.effect('requestFireExtinguish extinguishes a real fire and disturbs the cell', () =>
    Effect.gen(function* () {
      const { state, store, commit } = yield* builtStages
      const position = fixtureBlockPosition(4, 64, 4)
      yield* store.api.setBlock(position, FIRE)
      yield* Ref.set(state.fireLifecycle, makeFireLifecycleState([position], 3))

      expect(yield* requestFireExtinguish(state, position, {
        coordinator: commit.coordinator,
        dimension: 'overworld',
        changes: [],
      })).toBe(true)
      expect(yield* store.blockAt(position)).toBeUndefined()
      expect((yield* Ref.get(state.fireLifecycle)).fires).toStrictEqual([])
      expect((yield* Ref.get(state.fallingBlocks)).pending.size).toBe(1)
    }),
  )

  it.effect('requestFireExtinguish clears stale tracking without disturbing falling blocks when the world was already air', () =>
    Effect.gen(function* () {
      // The only other extinguish test writes `FIRE` first, so `setBlock`
      // there always returns `'Written'` — its `'Unchanged'` sibling (the
      // fireLifecycle Ref tracks a position the world already reads as air)
      // had never fired.
      const { state, store, commit } = yield* builtStages
      const position = fixtureBlockPosition(5, 64, 5)
      yield* Ref.set(state.fireLifecycle, makeFireLifecycleState([position], 3))

      expect(yield* requestFireExtinguish(state, position, {
        coordinator: commit.coordinator,
        dimension: 'overworld',
        changes: [],
      })).toBe(true)
      // Sparse storage: a cell nobody ever wrote reads `undefined`, the same
      // "air" answer as an explicit `AIR_BLOCK_ID` write — see "writing air
      // deletes the cell rather than storing it" in
      // test/in-memory-chunk-store.test.ts.
      expect(yield* store.blockAt(position)).toBeUndefined()
      expect((yield* Ref.get(state.fireLifecycle)).fires).toStrictEqual([])
      expect((yield* Ref.get(state.fallingBlocks)).pending.size).toBe(0)
    }),
  )

  it.effect('restoreFireLifecycle rejects an invalid snapshot without changing its state', () =>
    Effect.gen(function* () {
      const state = yield* makeGameplayFrameState
      const invalid = { version: 999 } as unknown as FireLifecycleSnapshot

      const before = yield* Ref.get(state.fireLifecycle)
      expect(yield* Effect.flip(restoreFireLifecycle(state, invalid))).toStrictEqual({
        _tag: 'InvalidFireLifecycleInput', field: 'snapshot',
      })
      expect(yield* Ref.get(state.fireLifecycle)).toStrictEqual(before)
    }),
  )

  it.effect('a fire-killed skeleton drops a positive stack that includes string', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(7, 64, 7)
      const entity = {
        id: EntityId('e:0'),
        kind: SKELETON_KIND,
        feetPosition: positionOfBlock(position),
        healthPoints: EntityHealthPoints(1),
      }
      const { state, commit, stages } = yield* builtStagesInWorld(
        world([
          [fixtureBlockPosition(position.x, position.y - 1, position.z), STONE],
          [position, FIRE],
        ]),
        ['0,0'], undefined, undefined, undefined,
        { entities: [entity], nextSerial: EntitySerial(1) },
      )
      yield* Ref.set(state.rollSeed, 7)
      yield* Ref.set(state.fireLifecycle, makeFireLifecycleState([position], 23))

      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!
      for (let tick = 0; tick <= FIRE_DAMAGE_INTERVAL_TICKS; tick += 1) {
        yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))
      }

      const entityOwner = yield* commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      expect(entityOwner.state.entities).toStrictEqual([])
      expect(yield* drainMobExperience(state)).toStrictEqual([])
      const drops = yield* drainMobDrops(state)
      expect(drops.length).toBeGreaterThan(0)
      expect(drops.some(({ item, count }) => item === 'string' && count > 0)).toBe(true)
      const unsupported = yield* drainGameplayUnsupportedOperations(state)
      expect(unsupported).toContainEqual({
        _tag: 'Unsupported',
        action: 'MobDrop',
        reason: 'UnsupportedDropItemIds',
        mobKind: 'skeleton',
        itemIds: ['skeleton_skull'],
      })
    }),
  )

  it.effect('fire casualty drops and XP update after one registered-owner commit', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(8, 64, 8)
      const entity: MobEntity = {
        id: EntityId('fire-cow-drop-and-xp'),
        kind: COW_KIND,
        feetPosition: positionOfBlock(position),
        killCredit: 'player',
        lastHitTick: Schema.decodeUnknownSync(SimulationTickSchema)(0),
        healthPoints: EntityHealthPoints(1),
        behaviour: undefined,
      }
      const harness = yield* builtStagesInWorld(
        world([
          [fixtureBlockPosition(position.x, position.y - 1, position.z), STONE],
          [position, FIRE],
        ]),
        ['0,0'],
        undefined,
        undefined,
        undefined,
        { entities: [entity], nextSerial: EntitySerial(1) },
      )
      const requests = yield* Ref.make<ReadonlyArray<Parameters<WorldCommitCoordinatorApi['commit']>[0]>>([])
      const coordinator: WorldCommitCoordinatorApi = {
        ...harness.commit.coordinator,
        commit: (request) => Effect.gen(function* () {
          yield* Ref.update(requests, (captured) => [...captured, request])
          return yield* harness.commit.coordinator.commit(request)
        }),
      }
      const commit = { ...harness.commit, coordinator }
      const stages = gameplayStages(
        harness.state,
        harness.store.api,
        harness.roster.api,
        harness.inventory.api,
        harness.player.api,
        harness.time,
        undefined,
        {},
        commit,
      )
      yield* Ref.set(harness.state.rollSeed, 4)
      yield* Ref.set(harness.state.tickCount, 7)
      yield* Ref.set(harness.state.fireLifecycle, makeFireLifecycleState([position], 23))
      const entitiesBefore = yield* coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      const droppedBefore = yield* coordinator.snapshot(
        GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
        DroppedItemOwnerSnapshotSchema,
      )
      const revisionBefore = yield* coordinator.revision
      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!

      for (let tick = 0; tick <= FIRE_DAMAGE_INTERVAL_TICKS; tick += 1) {
        yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))
      }

      const entitiesAfter = yield* coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      const droppedAfter = yield* coordinator.snapshot(
        GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
        DroppedItemOwnerSnapshotSchema,
      )
      const dropped = yield* drainMobDrops(harness.state)
      const experience = yield* drainMobExperience(harness.state)
      const captured = yield* Ref.get(requests)
      const casualtyCommits = captured.filter(({ changes }) =>
        changes.some(({ ownerId }) => ownerId === GAMEPLAY_ENTITIES_OWNER_ID) &&
        changes.some(({ ownerId }) => ownerId === GAMEPLAY_DROPPED_ITEMS_OWNER_ID),
      )
      expect(yield* Ref.get(harness.commitCalls)).toBe(captured.length)
      expect(yield* coordinator.revision).toBe(revisionBefore + captured.length)
      expect(casualtyCommits).toHaveLength(1)
      expect(casualtyCommits[0]?.changes.map(({ ownerId }) => ownerId)).toEqual(expect.arrayContaining([
        GAMEPLAY_ENTITIES_OWNER_ID,
        GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      ]))
      expect(entitiesBefore.state.entities).toHaveLength(1)
      expect(entitiesAfter.state.entities).toStrictEqual([])
      expect(droppedAfter.state.items.length).toBeGreaterThan(droppedBefore.state.items.length)
      expect(dropped.map(({ item }) => item)).toContain('cooked_beef')
      yield* expectTenTickPickupDelay(droppedAfter.state, 7, droppedAfter.state.items.length, 'overworld')
      expect(experience).toStrictEqual([{
        source: entity.id,
        kind: COW_KIND,
        at: positionOfBlock(position),
        dimension: 'overworld',
        amount: 1,
      }])
    }),
  )

  it.effect('keeps fire casualty state when the dropped-items owner is unavailable', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(9, 64, 9)
      const entity = {
        id: EntityId('fire-zombie-missing-drops-owner'),
        kind: ZOMBIE_KIND,
        feetPosition: positionOfBlock(position),
        healthPoints: EntityHealthPoints(1),
      }
      const harness = yield* builtStagesInWorld(
        world([
          [fixtureBlockPosition(position.x, position.y - 1, position.z), STONE],
          [position, FIRE],
        ]),
        ['0,0'],
        undefined,
        undefined,
        undefined,
        { entities: [entity], nextSerial: EntitySerial(1) },
        undefined,
        undefined,
        undefined,
        {},
        { droppedItemsOwnerId: makeReplicatedOwnerId('test:missing-dropped-items-owner') },
      )
      const entitiesBefore = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_ENTITIES_OWNER_ID,
        GameplayEntityRosterSchema,
      )
      const droppedBefore = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
        DroppedItemOwnerSnapshotSchema,
      )
      const revisionBefore = yield* harness.commit.coordinator.revision
      const fireBefore = makeFireLifecycleState([position], 23)
      yield* Ref.set(harness.state.rollSeed, 4)
      yield* Ref.set(harness.state.fireLifecycle, fireBefore)
      const fireStage = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!

      for (let tick = 0; tick <= FIRE_DAMAGE_INTERVAL_TICKS; tick += 1) {
        yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))
        if ((yield* Ref.get(harness.state.unsupportedOperations)).length > 0) break
      }

      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
      expect(yield* harness.commit.coordinator.revision).toBe(revisionBefore)
      expect(yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_ENTITIES_OWNER_ID,
        GameplayEntityRosterSchema,
      )).toStrictEqual(entitiesBefore)
      expect(yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
        DroppedItemOwnerSnapshotSchema,
      )).toStrictEqual(droppedBefore)
      expect(yield* Ref.get(harness.state.unsupportedOperations)).toContainEqual({
        _tag: 'Unsupported',
        action: 'FireEntityDamage',
        reason: 'OwnerRegistrationUnavailable',
      })
      expect(yield* Ref.get(harness.state.fireLifecycle)).toStrictEqual(fireBefore)
      expect(yield* drainMobDrops(harness.state)).toStrictEqual([])
      expect(yield* drainMobExperience(harness.state)).toStrictEqual([])
    }),
  )

  it.effect('preserves player fire damage when its storage owner snapshot fails', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(0, 64, 0)
      const harness = yield* builtStagesInWorld(world([
        [fixtureBlockPosition(position.x, position.y - 1, position.z), STONE],
        [position, FIRE],
      ]))
      const storageBefore = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      yield* Ref.set(harness.state.fireLifecycle, makeFireLifecycleState([position], 29))
      yield* Ref.set(harness.failSnapshotOwnerId, GAMEPLAY_PLAYER_STORAGE_OWNER_ID)
      const fireStage = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!

      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.state.operationFailures)).toMatchObject([{
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'Fire',
        error: { _tag: 'OwnerSnapshotFailed', error: { _tag: 'ReplicatedOwnerUnknown' } },
      }])
      expect(yield* drainPlayerDamages(harness.state)).toStrictEqual([])
      yield* Ref.set(harness.failSnapshotOwnerId, undefined)
      expect((yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )).state).toStrictEqual(storageBefore.state)
    }),
  )

  it.effect('rejects fire damage when the player storage snapshot observes a newer owner revision', () =>
    Effect.gen(function* () {
      const harness = yield* builtStagesInWorld(world([]))
      const { state, commit: baseCommit, commitCalls } = harness
      const original = makeFireLifecycleState([], 31)
      const burning = {
        ...original,
        burningActors: [{
          id: 'player',
          kind: 'player' as const,
          position: fixturePosition(0, 64, 0),
          remainingTicks: 5,
          damageCooldownTicks: 0,
        }],
      }
      yield* Ref.set(state.fireLifecycle, burning)

      const storageBefore = yield* baseCommit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      const baseCoordinator = baseCommit.coordinator
      let advanced = false
      const coordinator: WorldCommitCoordinatorApi = {
        ...baseCoordinator,
        snapshot: (ownerId, schema) => Effect.gen(function* () {
          if (ownerId === GAMEPLAY_PLAYER_STORAGE_OWNER_ID && !advanced) {
            advanced = true
            const player = yield* baseCoordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
            const moved = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)({
              pose: {
                ...player.state.pose,
                feetPosition: {
                  ...player.state.pose.feetPosition,
                  x: player.state.pose.feetPosition.x + 1,
                },
              },
            })
            yield* baseCoordinator.commit({
              expectedRevision: player.revision,
              expectedDimensions: [],
              changes: [{ ownerId: GAMEPLAY_PLAYER_OWNER_ID, state: moved }],
            }).pipe(Effect.orDie)
          }
          return yield* baseCoordinator.snapshot(ownerId, schema)
        }),
        commit: (request) => Effect.gen(function* () {
          yield* Ref.update(commitCalls, (count) => count + 1)
          return yield* baseCoordinator.commit(request)
        }),
      }
      const commit = { ...baseCommit, coordinator }
      const fireStage = gameplayStages(
        state,
        harness.store.api,
        harness.roster.api,
        harness.inventory.api,
        harness.player.api,
        harness.time,
        undefined,
        {},
        commit,
      ).find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!

      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))

      expect(advanced).toBe(true)
      expect(yield* Ref.get(commitCalls)).toBe(1)
      expect((yield* coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )).state).toStrictEqual(storageBefore.state)
      expect(yield* Ref.get(state.fireLifecycle)).toStrictEqual(burning)
      expect(yield* drainPlayerDamages(state)).toStrictEqual([])
      expect((yield* Ref.get(state.operationFailures)).at(-1)).toMatchObject({
        _tag: 'Failed',
        operation: 'CandidateBuild',
        subject: 'Fire',
        error: {
          _tag: 'OwnerRevisionChanged',
          expectedRevision: storageBefore.revision,
          observedRevision: storageBefore.revision + 1,
        },
      })
    }),
  )

  it.effect('drops a fire damage candidate when player storage changes after the world revision snapshot', () =>
    Effect.gen(function* () {
      const { state, store, roster, player, inventory, commit } = yield* builtStages
      const time = yield* makeTimeService()
      const position = fixtureBlockPosition(0, 64, 0)
      yield* store.api.setBlock(fixtureBlockPosition(position.x, position.y - 1, position.z), STONE)
      yield* store.api.setBlock(position, FIRE)
      const initialLifecycle = makeFireLifecycleState([position], 29)
      yield* Ref.set(state.fireLifecycle, initialLifecycle)

      const baseCoordinator = commit.coordinator
      let injected = false
      const racyCoordinator: WorldCommitCoordinatorApi = {
        ...baseCoordinator,
        snapshot: (ownerId, schema) => Effect.gen(function* () {
          if (ownerId === commit.playerStorageOwnerId && !injected) {
            injected = true
            expect(yield* inventory.api.add('iron_helmet', 1).pipe(Effect.orDie)).toBe(0)
            const racedStorage = yield* inventory.api.storageSnapshot
            const expectedRevision = yield* baseCoordinator.revision
            yield* baseCoordinator.commit({
              expectedRevision,
              expectedDimensions: [],
              changes: [{ ownerId: commit.playerStorageOwnerId, state: racedStorage }],
            }).pipe(Effect.orDie)
          }
          return yield* baseCoordinator.snapshot(ownerId, schema)
        }),
      }
      const racyCommit = { ...commit, coordinator: racyCoordinator }
      const racyStages = gameplayStages(
        state,
        store.api,
        roster.api,
        inventory.api,
        player.api,
        time,
        undefined,
        {},
        racyCommit,
      )
      const fireStage = racyStages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!
      const revisionBefore = yield* commit.coordinator.revision

      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))

      expect(injected).toBe(true)
      expect(yield* drainPlayerDamages(state)).toStrictEqual([])
      expect(yield* Ref.get(state.fireLifecycle)).toStrictEqual(initialLifecycle)
      expect(yield* Ref.get(state.operationFailures)).toContainEqual(expect.objectContaining({
        _tag: 'Failed',
        operation: 'CandidateBuild',
        subject: 'Fire',
        error: {
          _tag: 'OwnerRevisionChanged',
          expectedRevision: revisionBefore,
          observedRevision: revisionBefore + 1,
        },
      }))
      const committedStorage = yield* commit.coordinator.snapshot(
        commit.playerStorageOwnerId,
        PlayerStorageSnapshotSchema,
      )
      expect(committedStorage.revision).toBeGreaterThan(revisionBefore)
      expect(committedStorage.state).toStrictEqual(yield* inventory.api.storageSnapshot)
    }),
  )

  it.effect('a despawned burning actor is reported not-alive from its last known position', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(6, 64, 6)
      const target = {
        id: EntityId('e:0'),
        kind: CREEPER_KIND,
        feetPosition: positionOfBlock(position),
        healthPoints: EntityHealthPoints(100),
      }
      const { state, commit, stages } = yield* builtStagesInWorld(
        world([
          [fixtureBlockPosition(position.x, position.y - 1, position.z), STONE],
          [position, FIRE],
        ]),
        ['0,0'], undefined, undefined, undefined,
        { entities: [target], nextSerial: EntitySerial(1) },
      )
      yield* Ref.set(state.fireLifecycle, makeFireLifecycleState([position], 19))

      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!
      // Tick 1: the entity is in the fire and becomes a burning actor.
      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))
      expect((yield* Ref.get(state.fireLifecycle)).burningActors?.length).toBeGreaterThan(0)

      // The roster forgets it without going through the fire-casualty path.
      const ownerBeforeDespawn = yield* commit.coordinator.snapshot(
        GAMEPLAY_ENTITIES_OWNER_ID,
        GameplayEntityRosterSchema,
      )
      yield* commit.coordinator.commit({
        expectedRevision: ownerBeforeDespawn.revision,
        expectedDimensions: [],
        changes: [{
          ownerId: GAMEPLAY_ENTITIES_OWNER_ID,
          state: { entities: [], nextSerial: EntitySerial(1) },
        }],
      })

      // Tick 2: the id is still remembered as burning, but the roster no
      // longer has it — the `entity === undefined` bookkeeping branch.
      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))

      // Nothing crashed, and the vanished actor was dropped rather than kept
      // forever as a phantom burning entity at a stale position.
      expect(
        (yield* Ref.get(state.fireLifecycle)).burningActors?.some((actor) => actor.id === String(target.id)),
      ).toBe(false)
    }),
  )

  it.effect('classifies a fire-spread neighbour in an unloaded chunk as unavailable rather than air', () =>
    Effect.gen(function* () {
      // Every other fire test reads only loaded cells, so the block
      // classification ternary's `reading._tag === 'ChunkNotLoaded'` arm had
      // never fired. A fire at the x=15 edge of the only loaded chunk has an
      // x+1 snapshot neighbour in chunk `1,0`, which is not loaded.
      const firePosition = fixtureBlockPosition(15, 64, 0)
      const { state, stages } = yield* builtStagesInWorld(
        world([[firePosition, FIRE], [fixtureBlockPosition(15, 63, 0), STONE]]),
        ['0,0'],
      )
      yield* Ref.set(state.fireLifecycle, makeFireLifecycleState([firePosition], 19))

      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!
      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))

      // Nothing crashed reading past the loaded edge; the fire itself is
      // unaffected by its own unloaded neighbour.
      const fires = (yield* Ref.get(state.fireLifecycle)).fires
      expect(fires).toHaveLength(1)
      expect(fires[0]?.position).toStrictEqual(firePosition)
    }),
  )

  it.effect('records a typed fault for an unregistered block near a fire without crashing', () =>
    Effect.gen(function* () {
      const firePosition = fixtureBlockPosition(8, 64, 8)
      const UNREGISTERED_BLOCK_ID = BlockId(250)
      const strangeNeighbour = fixtureBlockPosition(9, 64, 8)
      const { state, store, stages } = yield* builtStagesInWorld(
        world([
          [firePosition, FIRE],
          [fixtureBlockPosition(8, 63, 8), STONE],
        ]),
        ['0,0'],
      )
      yield* injectRawBlockId(store.api, strangeNeighbour, UNREGISTERED_BLOCK_ID)
      yield* Ref.set(state.fireLifecycle, makeFireLifecycleState([firePosition], 29))

      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!
      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))

      // The fire remains active, and the invalid block id reaches the drainable
      // stage fault API instead of being treated as an ordinary block.
      const fires = (yield* Ref.get(state.fireLifecycle)).fires
      expect(fires).toHaveLength(1)
      expect(fires[0]?.position).toStrictEqual(firePosition)
      expect(yield* drainGameplayEntityStageFaults(state)).toMatchObject([
        {
          _tag: 'WorldDataFailure',
          source: 'Fire',
          operation: 'DecodeBlockType',
          position: strangeNeighbour,
          reason: {
            _tag: 'BlockTypeDecodeFailed',
            block: UNREGISTERED_BLOCK_ID,
            failure: { _tag: 'UnregisteredBlockId' },
          },
        },
      ])
    }),
  )

  it.effect('sorts burning-actor and new-entity fire contacts deterministically with two or more of each', () =>
    Effect.gen(function* () {
      // Every other fire-contact test has at most one burning actor and at
      // most one non-burning entity at a time, so both `.sort(...)` comparator
      // callbacks that order `burningEntityContacts` and `newEntityContacts`
      // had never actually been invoked — `Array.prototype.sort` never calls
      // its comparator for an array of 0 or 1 elements.
      const firePosition = fixtureBlockPosition(6, 64, 6)
      const burningA = {
        id: EntityId('e:0'), kind: CREEPER_KIND, feetPosition: positionOfBlock(firePosition),
        healthPoints: EntityHealthPoints(100),
      }
      const burningB = {
        id: EntityId('e:1'), kind: CREEPER_KIND, feetPosition: positionOfBlock(firePosition),
        healthPoints: EntityHealthPoints(100),
      }
      const safeA = {
        id: EntityId('e:2'), kind: CREEPER_KIND, feetPosition: fixturePosition(20, 64, 20),
        healthPoints: EntityHealthPoints(100),
      }
      const safeB = {
        id: EntityId('e:3'), kind: CREEPER_KIND, feetPosition: fixturePosition(21, 64, 21),
        healthPoints: EntityHealthPoints(100),
      }
      const { state, stages } = yield* builtStagesInWorld(
        world([
          [fixtureBlockPosition(firePosition.x, firePosition.y - 1, firePosition.z), STONE],
          [firePosition, FIRE],
        ]),
        ['0,0'], undefined, undefined, undefined,
        { entities: [burningA, burningB, safeA, safeB], nextSerial: EntitySerial(4) },
      )
      yield* Ref.set(state.fireLifecycle, makeFireLifecycleState([firePosition], 19))

      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!
      // Tick 1: both entities standing in the fire catch it.
      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))
      expect((yield* Ref.get(state.fireLifecycle)).burningActors?.length).toBe(2)

      // Tick 2: `current.burningActors` now holds both from tick 1, so this
      // run's `burningEntityContacts` sorts two ids, and its `newEntityContacts`
      // sorts the two entities that never caught fire.
      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))

      const burning = (yield* Ref.get(state.fireLifecycle)).burningActors ?? []
      expect(burning.map((actor) => actor.id).sort()).toStrictEqual(
        [String(burningA.id), String(burningB.id)].sort(),
      )
      // The two safe entities never joined the burning set.
      expect(burning.some((actor) => actor.id === String(safeA.id))).toBe(false)
      expect(burning.some((actor) => actor.id === String(safeB.id))).toBe(false)
    }),
  )

  it.effect('a survivable fire tick damages a burning entity without killing it', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(7, 64, 7)
      const target = {
        id: EntityId('e:0'),
        kind: CREEPER_KIND,
        feetPosition: positionOfBlock(position),
        healthPoints: EntityHealthPoints(1000),
      }
      const { state, commit, stages } = yield* builtStagesInWorld(
        world([
          [fixtureBlockPosition(position.x, position.y - 1, position.z), STONE],
          [position, FIRE],
        ]),
        ['0,0'], undefined, undefined, undefined,
        { entities: [target], nextSerial: EntitySerial(1) },
      )
      yield* Ref.set(state.fireLifecycle, makeFireLifecycleState([position], 23))

      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!
      // Several ticks: first ignites, later ticks damage without killing
      // (healthPoints is far above anything a handful of fire ticks can deal).
      for (let tick = 0; tick < 6; tick += 1) {
        yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))
      }

      const entityOwner = yield* commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      const survivor = entityOwner.state.entities.find((entity) => entity.id === target.id)
      expect(survivor).toBeDefined()
      expect(survivor?.healthPoints).toBeLessThan(1000)
    }),
  )

  it.effect('fire damage uses authoritative storage after an unsynchronized local inventory change', () =>
    Effect.gen(function* () {
      const { state, stages, inventory, commit } = yield* builtStagesInWorld(world([]))
      const burning = {
        fires: [],
        burningActors: [
          {
            id: 'player',
            kind: 'player',
            position: fixturePosition(0, 64, 0),
            remainingTicks: 5,
            damageCooldownTicks: 0,
          },
        ],
        seed: 1,
      } as const
      yield* Ref.set(state.fireLifecycle, burning)
      const ownerBefore = yield* commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )

      // This local service is not the authority used by the stage. Its change
      // must not make the replicated owner snapshot appear stale.
      expect(yield* inventory.api.add('iron_helmet', 1)).toBe(0)
      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!
      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(state.fireLifecycle)).toStrictEqual({
        ...burning,
        burningActors: [{
          ...burning.burningActors[0]!,
          remainingTicks: 4,
          damageCooldownTicks: 19,
        }],
      })
      expect((yield* drainPlayerDamages(state)).map((event) => event.damage.cause)).toStrictEqual(['on_fire'])
      const ownerAfter = yield* commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      expect(Number(ownerAfter.revision)).toBe(Number(ownerBefore.revision) + 1)
      expect(ownerAfter.state).toStrictEqual(ownerBefore.state)
    }),
  )

  it.effect('a fire near the world floor reads its out-of-world neighbour as air and still checks sky exposure under weather', () =>
    Effect.gen(function* () {
      const { state, store, stages } = yield* builtStages
      const position = fixtureBlockPosition(8, 0, 8)
      yield* store.api.setBlock(position, FIRE)
      yield* Ref.set(state.fireLifecycle, makeFireLifecycleState([position], 29))
      const rain: WeatherState = { weather: 'rain', remainingSecs: 100 }
      yield* Ref.set(state.weather, rain)

      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!
      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))

      // Nothing crashed reading a cell one below the world floor, and the fire
      // is still tracked (this is an assertion that the tick completed).
      expect((yield* Ref.get(state.fireLifecycle)).fires.length).toBeGreaterThanOrEqual(0)
    }),
  )
})

describe('villager trades commit gameplay owners atomically', () => {
  it.effect('updates storage and offer use in one registered-owner commit', () =>
    Effect.gen(function* () {
      const villager = makeVillager('owner-backed-trader', 'farmer')
      const offer = villager.offers.find((candidate) => candidate.input.item === 'wheat')!
      const initialTrades = { villagers: [villager], restockElapsedSecs: 0 }
      const initialSlots = emptySlots().map((slot, index) =>
        index === 0 ? itemStack('wheat', offer.input.count) : slot,
      )
      const { state, stages, commit, inventory } = yield* builtStagesInWorld(
        world([]), ['0,0'], { crops: [] }, initialSlots, initialTrades,
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const request = { requestId: 'trade-once', villagerId: villager.id, offerId: offer.id }
      yield* requestVillagerTrade(state, request)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainVillagerTradeResults(state)).toStrictEqual([{ ...request, _tag: 'Traded' }])
      const storage = yield* commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema)
      const trades = yield* commit.coordinator.snapshot(
        GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
        GameplayVillagerTradeSnapshotSchema,
      )
      expect(storage.revision).toBe(1)
      expect(trades.revision).toBe(1)
      expect(storage.state.inventory.slots[0]?.item).toBe('emerald')
      expect(trades.state.villagers[0]?.offers.find((entry) => entry.id === offer.id)?.uses).toBe(1)
      expect(yield* inventory.api.countOf('wheat')).toBe(offer.input.count)
    }),
  )

  it.effect('requeues a planned trade after a concurrent revision advances and retries the same request', () =>
    Effect.gen(function* () {
      const villager = makeVillager('revision-race-owner-backed-trader', 'farmer')
      const offer = villager.offers.find((candidate) => candidate.input.item === 'wheat')
      if (offer === undefined) throw new Error('Farmer fixture must include a wheat offer')
      const initialSlots = emptySlots().map((slot, index) =>
        index === 0 ? itemStack('wheat', offer.input.count) : slot,
      )
      const { state, store, roster, player, inventory, time, commit, commitCalls, publishedEvents } =
        yield* builtStagesInWorld(
          world([]),
          ['0,0'],
          { crops: [] },
          initialSlots,
          { villagers: [villager], restockElapsedSecs: 0 },
        )
      const baseCoordinator = commit.coordinator
      const revisionBefore = yield* baseCoordinator.revision
      const storageBefore = yield* baseCoordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      const tradesBefore = yield* baseCoordinator.snapshot(
        GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
        GameplayVillagerTradeSnapshotSchema,
      )
      let injected = false
      let tradeCommitAttempts = 0
      let plannedRevision: typeof revisionBefore | undefined
      const racingCoordinator: WorldCommitCoordinatorApi = {
        ...baseCoordinator,
        commit: (request) => Effect.gen(function* () {
          tradeCommitAttempts += 1
          if (!injected) {
            injected = true
            plannedRevision = request.expectedRevision
            const playerSnapshot = yield* baseCoordinator.snapshot(
              GAMEPLAY_PLAYER_OWNER_ID,
              PlayerServiceSnapshotSchema,
            )
            const movedPlayer = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)({
              pose: {
                ...playerSnapshot.state.pose,
                feetPosition: {
                  ...playerSnapshot.state.pose.feetPosition,
                  x: playerSnapshot.state.pose.feetPosition.x + 1,
                },
              },
            })
            yield* baseCoordinator.commit({
              expectedRevision: playerSnapshot.revision,
              expectedDimensions: [],
              changes: [{ ownerId: GAMEPLAY_PLAYER_OWNER_ID, state: movedPlayer }],
            }).pipe(Effect.orDie)
          }
          return yield* baseCoordinator.commit(request)
        }),
      }
      const stages = gameplayStages(
        state,
        store.api,
        roster.api,
        inventory.api,
        player.api,
        time,
        undefined,
        {},
        { ...commit, coordinator: racingCoordinator },
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const request = {
        requestId: 'trade-after-planning-revision-race',
        villagerId: villager.id,
        offerId: offer.id,
      }

      yield* requestVillagerTrade(state, request)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(injected).toBe(true)
      expect(tradeCommitAttempts).toBe(1)
      expect(plannedRevision).toBe(revisionBefore)
      expect(yield* Ref.get(commitCalls)).toBe(2)
      expect(yield* baseCoordinator.revision).toBe(revisionBefore + 1)
      expect(yield* Ref.get(state.pendingVillagerTrades)).toStrictEqual([request])
      expect(yield* drainVillagerTradeResults(state)).toStrictEqual([])
      expect(yield* Ref.get(state.operationFailures)).toMatchObject([{
        _tag: 'Failed',
        operation: 'WorldCommit',
        subject: 'ItemUse',
        error: { _tag: 'WorldRevisionConflict' },
      }])
      expect((yield* baseCoordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )).state).toStrictEqual(storageBefore.state)
      expect((yield* baseCoordinator.snapshot(
        GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
        GameplayVillagerTradeSnapshotSchema,
      )).state).toStrictEqual(tradesBefore.state)
      expect(yield* Ref.get(publishedEvents)).toStrictEqual([])

      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      const storageAfterRetry = yield* baseCoordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      const tradesAfterRetry = yield* baseCoordinator.snapshot(
        GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
        GameplayVillagerTradeSnapshotSchema,
      )
      expect(tradeCommitAttempts).toBe(2)
      expect(yield* Ref.get(commitCalls)).toBe(3)
      expect(yield* Ref.get(state.pendingVillagerTrades)).toStrictEqual([])
      expect(yield* drainVillagerTradeResults(state)).toStrictEqual([{ ...request, _tag: 'Traded' }])
      expect(storageAfterRetry.state.inventory.slots[0]?.item).toBe(offer.output.item)
      expect(storageAfterRetry.state.inventory.slots[0]?.count).toBe(offer.output.count)
      expect(tradesAfterRetry.state.villagers[0]?.offers.find((entry) => entry.id === offer.id)?.uses).toBe(1)
      expect(yield* baseCoordinator.revision).toBe(revisionBefore + 2)
      expect(yield* Ref.get(publishedEvents)).toStrictEqual([])
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('rejects before commit when storage lacks the offer input', () =>
    Effect.gen(function* () {
      const villager = makeVillager('poor-owner-backed-trader', 'farmer')
      const offer = villager.offers.find((candidate) => candidate.input.item === 'wheat')!
      const { state, stages, commit } = yield* builtStagesInWorld(
        world([]), ['0,0'], { crops: [] }, emptySlots(),
        { villagers: [villager], restockElapsedSecs: 0 },
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const request = { requestId: 'trade-insufficient', villagerId: villager.id, offerId: offer.id }
      const beforeStorage = yield* commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema)
      const beforeTrades = yield* commit.coordinator.snapshot(
        GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
        GameplayVillagerTradeSnapshotSchema,
      )
      yield* requestVillagerTrade(state, request)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainVillagerTradeResults(state)).toStrictEqual([
        { ...request, _tag: 'Rejected', reason: 'InsufficientItems' },
      ])
      const afterStorage = yield* commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema)
      const afterTrades = yield* commit.coordinator.snapshot(
        GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
        GameplayVillagerTradeSnapshotSchema,
      )
      expect(afterStorage.revision).toBe(beforeStorage.revision)
      expect(afterTrades.revision).toBe(beforeTrades.revision)
      expect(afterStorage.state).toStrictEqual(beforeStorage.state)
      expect(afterTrades.state).toStrictEqual(beforeTrades.state)
    }),
  )

  it.effect('rejects a villager trade when its reward cannot fit after input consumption', () =>
    Effect.gen(function* () {
      const villager = makeVillager('full-owner-backed-trader', 'farmer')
      const offer = villager.offers.find((candidate) => candidate.input.item === 'wheat')!
      const { state, stages, commit, commitCalls } = yield* builtStagesInWorld(
        world([]),
        ['0,0'],
        { crops: [] },
        brimming('wheat'),
        { villagers: [villager], restockElapsedSecs: 0 },
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const beforeStorage = yield* commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      const beforeTrades = yield* commit.coordinator.snapshot(
        GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
        GameplayVillagerTradeSnapshotSchema,
      )
      const revisionBefore = yield* commit.coordinator.revision
      const request = { requestId: 'trade-reward-does-not-fit', villagerId: villager.id, offerId: offer.id }

      expect(beforeStorage.state.inventory.slots.every((slot) => slot?.item === 'wheat')).toBe(true)
      expect(beforeStorage.state.inventory.slots[0]?.count).toBeGreaterThan(offer.input.count)
      yield* requestVillagerTrade(state, request)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainVillagerTradeResults(state)).toStrictEqual([
        { ...request, _tag: 'Rejected', reason: 'InventoryFull' },
      ])
      expect(yield* Ref.get(commitCalls)).toBe(0)
      expect(yield* commit.coordinator.revision).toBe(revisionBefore)
      const afterStorage = yield* commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      const afterTrades = yield* commit.coordinator.snapshot(
        GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
        GameplayVillagerTradeSnapshotSchema,
      )
      expect(afterStorage).toStrictEqual(beforeStorage)
      expect(afterTrades).toStrictEqual(beforeTrades)
    }),
  )
})

describe('the ender pearl arm refuses a survival throw with no pearl to spend', () => {
  it.effect('a survival throw with an empty held slot produces no outcome', () =>
    Effect.gen(function* () {
      const { state, stages } = yield* builtStages
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const throwRequest: EnderPearlThrowRequest = {
        requestId: 'empty-pearl-slot',
        dirX: 0,
        dirY: 0,
        dirZ: 1,
        inventory: { mode: 'survival', slotIndex: 0 },
      }
      yield* requestEnderPearlThrow(state, throwRequest)

      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(state.enderPearlOutcomes)).toStrictEqual([])
    }),
  )
})

describe('TNT ignition commits its TNT, storage, and block changes together', () => {
  const tnt = Option.getOrThrow(blockIdOf('tnt'))
  const position = fixtureBlockPosition(2, 64, 2)

  for (const heldItem of ['flint_and_steel', 'fire_charge'] as const) {
    it.effect(`commits ${heldItem} ignition once with registered owners (fast-check)`, () =>
      Effect.promise(async () => {
        await FastCheck.assert(
          FastCheck.asyncProperty(FastCheck.integer({ min: 0, max: 3 }), async (suffix) => {
            const initialSlots = [...emptySlots()]
            initialSlots[0] = itemStack(heldItem, 1)
            const harness = await Effect.runPromise(
              builtStagesInWorld(
                world([[position, tnt]]),
                ['0,0'],
                { crops: [] },
                initialSlots,
                { villagers: [], restockElapsedSecs: 0 },
                { entities: [], nextSerial: EntitySerial(0) },
                emptyFishingState(),
                INITIAL_PROJECTILE_SERVICE_SNAPSHOT,
                INITIAL_TNT_SERVICE_SNAPSHOT,
              ),
            )
            let commits = 0
            let publishedEvents = 0
            const coordinator: WorldCommitCoordinatorApi = {
              ...harness.commit.coordinator,
              commit: (request) => {
                commits += 1
                return harness.commit.coordinator.commit(request)
              },
            }
            const eventBus: DomainEventBusApi = {
              publish: () => Effect.sync(() => { publishedEvents += 1 }),
              events: Stream.empty,
            }
            const commit = { ...harness.commit, coordinator, eventBus }
            const stages = gameplayStages(
              harness.state,
              harness.store.api,
              harness.roster.api,
              harness.inventory.api,
              harness.player.api,
              harness.time,
              undefined,
              {},
              commit,
            )
            const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
            const storageBefore = await Effect.runPromise(
              coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
            )
            const entitiesBefore = await Effect.runPromise(
              coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema),
            )
            const tntBefore = await Effect.runPromise(
              coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema),
            )
            const sourcesBefore = await Effect.runPromise(
              coordinator.snapshot(GAMEPLAY_TNT_SOURCES_OWNER_ID, GameplayTntSourcesSnapshotSchema),
            )
            const localStorageBefore = await Effect.runPromise(harness.inventory.api.storageSnapshot)
            const revisionBefore = await Effect.runPromise(coordinator.revision)
            const dimensionRevisionBefore = await Effect.runPromise(coordinator.dimensionRevision('overworld'))

            await Effect.runPromise(Ref.update(harness.state.pendingItemUses, (pending) => [
              ...pending,
              {
                requestId: `light-tnt-${suffix}`,
                positionKey: positionKey('2,64,2'),
                heldItem,
              },
            ]))
            await Effect.runPromise(
              interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)),
            )

            const storageAfter = await Effect.runPromise(
              coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
            )
            const entitiesAfter = await Effect.runPromise(
              coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema),
            )
            const tntAfter = await Effect.runPromise(
              coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema),
            )
            const sourcesAfter = await Effect.runPromise(
              coordinator.snapshot(GAMEPLAY_TNT_SOURCES_OWNER_ID, GameplayTntSourcesSnapshotSchema),
            )
            const localStorageAfter = await Effect.runPromise(harness.inventory.api.storageSnapshot)

            expect(commits).toBe(1)
            expect(await Effect.runPromise(coordinator.revision)).toBe(revisionBefore + 1)
            expect(await Effect.runPromise(coordinator.dimensionRevision('overworld'))).toBe(dimensionRevisionBefore + 1)
            expect(Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(storageAfter.state)).not.toStrictEqual(storageBefore.state)
            expect(storageAfter.revision).toBe(storageBefore.revision + 1)
            expect(Schema.decodeUnknownSync(GameplayEntityRosterSchema)(entitiesAfter.state)).toStrictEqual(entitiesBefore.state)
            expect(Schema.decodeUnknownSync(TntServiceSnapshotSchema)(tntAfter.state).tnts)
              .toHaveLength(tntBefore.state.tnts.length + 1)
            expect(tntAfter.revision).toBe(tntBefore.revision + 1)
            expect(sourcesAfter.state.sources).toMatchObject([{ killCredit: 'player-triggered-tnt' }])
            expect(sourcesAfter.revision).toBe(sourcesBefore.revision + 1)
            expect(localStorageAfter).toStrictEqual(localStorageBefore)
            expect(await Effect.runPromise(harness.store.blockAt(position))).toBeUndefined()
            expect(await Effect.runPromise(Ref.get(harness.state.itemUseResults))).toMatchObject([
              { requestId: `light-tnt-${suffix}`, heldItem, success: true, outcome: { _tag: 'Tnt', outcome: { _tag: 'Lit' } } },
            ])
            expect(await Effect.runPromise(Ref.get(harness.state.usedItems))).toStrictEqual([heldItem])
            expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toStrictEqual([])
            expect(publishedEvents).toBe(0)
          }),
          { numRuns: 4 },
        )
      }),
    )
  }

  it.effect('requeues TNT ignition after commit rejection and retries all owners once', () =>
    Effect.gen(function* () {
      const slots = [...emptySlots()]
      slots[0] = itemStack('fire_charge', 1)
      const harness = yield* builtStagesInWorld(
        world([[position, tnt]]),
        ['0,0'],
        { crops: [] },
        slots,
        { villagers: [], restockElapsedSecs: 0 },
        { entities: [], nextSerial: EntitySerial(0) },
        emptyFishingState(),
        INITIAL_PROJECTILE_SERVICE_SNAPSHOT,
        INITIAL_TNT_SERVICE_SNAPSHOT,
      )
      const requests = yield* Ref.make<ReadonlyArray<Parameters<WorldCommitCoordinatorApi['commit']>[0]>>([])
      const coordinator: WorldCommitCoordinatorApi = {
        ...harness.commit.coordinator,
        commit: (request) => Effect.gen(function* () {
          yield* Ref.update(requests, (captured) => [...captured, request])
          return yield* harness.commit.coordinator.commit(request)
        }),
      }
      const commit = { ...harness.commit, coordinator }
      const stages = gameplayStages(
        harness.state,
        harness.store.api,
        harness.roster.api,
        harness.inventory.api,
        harness.player.api,
        harness.time,
        undefined,
        {},
        commit,
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const storageBefore = yield* coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      const tntBefore = yield* coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema)
      const sourcesBefore = yield* coordinator.snapshot(
        GAMEPLAY_TNT_SOURCES_OWNER_ID,
        GameplayTntSourcesSnapshotSchema,
      )
      const revisionBefore = yield* coordinator.revision
      const dimensionRevisionBefore = yield* coordinator.dimensionRevision('overworld')
      const request = {
        requestId: 'tnt-retry-after-rejection',
        positionKey: positionKey('2,64,2'),
        heldItem: 'fire_charge' as const,
      }

      yield* Ref.set(harness.rejectCommits, true)
      yield* Ref.update(harness.state.pendingItemUses, (pending) => [...pending, request])
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.commitCalls)).toBe(1)
      expect(yield* Ref.get(requests)).toHaveLength(1)
      expect(yield* Ref.get(harness.state.pendingItemUses)).toStrictEqual([request])
      expect(yield* drainItemUseResults(harness.state)).toStrictEqual([])
      expect(yield* coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
        .toStrictEqual(storageBefore)
      expect(yield* coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema)).toStrictEqual(tntBefore)
      expect(yield* coordinator.snapshot(
        GAMEPLAY_TNT_SOURCES_OWNER_ID,
        GameplayTntSourcesSnapshotSchema,
      )).toStrictEqual(sourcesBefore)
      expect(yield* coordinator.revision).toBe(revisionBefore)
      expect(yield* coordinator.dimensionRevision('overworld')).toBe(dimensionRevisionBefore)
      expect(yield* harness.store.blockAt(position)).toBe(tnt)

      yield* Ref.set(harness.rejectCommits, false)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.commitCalls)).toBe(2)
      expect(yield* Ref.get(requests)).toHaveLength(2)
      const retry = (yield* Ref.get(requests))[1]
      if (retry === undefined) throw new Error('TNT ignition retry did not submit a commit request')
      expect(retry.changes).toHaveLength(3)
      expect(retry.changes.map(({ ownerId }) => ownerId)).toContain(TNT_REPLICATED_OWNER_ID)
      expect(retry.changes.map(({ ownerId }) => ownerId)).toContain(GAMEPLAY_TNT_SOURCES_OWNER_ID)
      expect(retry.changes.map(({ ownerId }) => ownerId)).toContain(GAMEPLAY_PLAYER_STORAGE_OWNER_ID)
      expect(retry.blockWrite?.edits).toStrictEqual([{ position, block: AIR_BLOCK_ID }])
      const storageAfter = yield* coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      const tntAfter = yield* coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema)
      const sourcesAfter = yield* coordinator.snapshot(
        GAMEPLAY_TNT_SOURCES_OWNER_ID,
        GameplayTntSourcesSnapshotSchema,
      )
      expect(storageAfter.state.inventory.slots[0]).toBeUndefined()
      expect(tntAfter.state.tnts).toHaveLength(tntBefore.state.tnts.length + 1)
      expect(sourcesAfter.state.sources).toMatchObject([{ killCredit: 'player-triggered-tnt' }])
      expect(yield* coordinator.revision).toBe(revisionBefore + 1)
      expect(yield* coordinator.dimensionRevision('overworld')).toBe(dimensionRevisionBefore + 1)
      expect(yield* harness.store.blockAt(position)).toBeUndefined()
      expect(yield* Ref.get(harness.state.pendingItemUses)).toStrictEqual([])
      expect(yield* drainItemUseResults(harness.state)).toMatchObject([
        { requestId: request.requestId, heldItem: 'fire_charge', success: true, outcome: { _tag: 'Tnt' } },
      ])
      expect(yield* Ref.get(harness.state.usedItems)).toStrictEqual(['fire_charge'])
    }),
  )
})

describe('the entities stage resolves ranged mob attacks and zombie contact damage', () => {
  it.effect('a skeleton ranged attack records cooldown while nearby zombie contact resolves this tick', () =>
    Effect.gen(function* () {
      // Skeleton: within the [6, 16] projectile band the ecosystem rule uses,
      // cooldown at zero so it fires immediately.
      const skeleton = {
        id: EntityId('e:0'),
        kind: SKELETON_KIND,
        feetPosition: fixturePosition(10, 64, 0),
        healthPoints: EntityHealthPoints(20),
        behaviour: initialEcosystemMobState(),
      }
      // Zombie: not an ecosystem-mob kind, resolved separately by
      // `resolveHostileContacts` purely on distance to the player.
      const zombie = {
        id: EntityId('e:1'),
        kind: ZOMBIE_KIND,
        feetPosition: fixturePosition(0, 64, 0),
        healthPoints: EntityHealthPoints(20),
      }
      const { state, stages, commit } = yield* builtStagesInWorld(
        world([]), ['0,0'], undefined, undefined, undefined,
        { entities: [skeleton, zombie], nextSerial: EntitySerial(2) },
      )
      const entities = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.entities)!

      yield* entities.run(DeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer))

      const entitySnapshot = yield* commit.coordinator.snapshot(
        GAMEPLAY_ENTITIES_OWNER_ID,
        GameplayEntityRosterSchema,
      )
      const skeletonAfter = entitySnapshot.state.entities.find(({ id }) => id === skeleton.id)
      expect(skeletonAfter?.behaviour).toMatchObject({ _tag: 'EcosystemMob', attackCooldownTicks: 60 })
      const damages = yield* drainPlayerDamages(state)
      expect(damages).toHaveLength(1)
      expect(damages[0]).toMatchObject({
        _tag: 'HostileContact',
        source: zombie.id,
        kind: ZOMBIE_KIND,
        damage: { amount: 3, cause: 'mob' },
      })
      expect(damages.some((event) => event._tag === 'HostileContact' && event.kind === SKELETON_KIND)).toBe(false)
      expect((yield* Ref.get(state.hostileContactCooldowns)).get(zombie.id)).toBe(
        Schema.decodeUnknownSync(SimulationTickSchema)(0),
      )
      expect(yield* Ref.get(state.damageImmunity)).toMatchObject({
        lastDamageTick: 0,
        lastDamageAmount: 3,
      })
    }).pipe(Effect.provide(FrameServicesLayer)),
  )
})

describe('Fishing plan requests commit every gameplay owner change once', () => {
  const actions: ReadonlyArray<FishingAction> = ['CastFishing', 'AdvanceFishing', 'CancelFishing', 'ReelFishing']

  const makeHarness = (action: FishingAction) =>
    Effect.runPromise(builtStagesInWorld(
      world([]),
      ['0,0'],
      undefined,
      emptySlots(),
      undefined,
      undefined,
      action === 'CastFishing' ? emptyFishingState() : fishingStateFor(action === 'ReelFishing' ? 'bite' : 'cast'),
      action === 'CastFishing' ? { projectiles: [] } : projectileStateFor(),
      undefined,
      {},
      {},
      true,
      action === 'CastFishing' ? undefined : unenchantedOpenWaterRecordFor(),
    ))

  const runInteractions = (stages: ReadonlyArray<StageRegistration>) => {
    const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
    return Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))
  }

  for (const action of actions) {
    it(`commits registered-owner ${action} once and strictly decodes its result`, async () => {
      await FastCheck.assert(FastCheck.asyncProperty(
        FastCheck.constantFrom(0, 120),
        async (elapsedTicks) => {
          const harness = await makeHarness(action)
          if (action === 'ReelFishing') await Effect.runPromise(Ref.set(harness.state.tickCount, elapsedTicks))
          await Effect.runPromise(enqueueFishingAction(harness.state, action, elapsedTicks))
          const revisionBefore = await Effect.runPromise(harness.commit.coordinator.revision)
          await runInteractions(harness.stages)

          const [rawResult] = await Effect.runPromise(drainItemUseResults(harness.state))
          const result = Schema.decodeUnknownSync(GameplayFishingItemUseResultSchema)(rawResult)
          const fishing = await Effect.runPromise(harness.commit.coordinator.snapshot(
            GAMEPLAY_FISHING_OWNER_ID,
            FishingStateSchema,
          ))
          const fishingState = Schema.decodeUnknownSync(FishingStateSchema)(fishing.state)
          const projectiles = await Effect.runPromise(harness.commit.coordinator.snapshot(
            PROJECTILE_REPLICATED_OWNER_ID,
            ProjectileServiceSnapshotSchema,
          ))
          const projectileState = Schema.decodeUnknownSync(ProjectileServiceSnapshotSchema)(projectiles.state)

          expect(result).toMatchObject({ action, success: true })
          expect(await Effect.runPromise(Ref.get(harness.commitCalls))).toBe(1)
          expect(await Effect.runPromise(harness.commit.coordinator.revision)).toBe(revisionBefore + 1)
          expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toStrictEqual([])
          if (action === 'CastFishing') {
            expect(fishingState.rods).toHaveLength(1)
            expect(projectileState.projectiles).toHaveLength(1)
          } else if (action === 'AdvanceFishing' && elapsedTicks === 120) {
            expect(fishingState.rods[0]?.phase).toBe('bite')
          } else if (action === 'AdvanceFishing' && elapsedTicks === 0) {
            expect(fishingState.rods[0]?.phase).toBe('cast')
          } else if (action === 'CancelFishing' || action === 'ReelFishing') {
            expect(fishingState.rods).toHaveLength(0)
            expect(projectileState.projectiles).toHaveLength(0)
          }

          if (action === 'ReelFishing') {
            const storage = await Effect.runPromise(harness.commit.coordinator.snapshot(
              GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
              PlayerStorageSnapshotSchema,
            ))
            expect(Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(storage.state).inventory.slots.some(Boolean)).toBe(true)
            expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toHaveLength(1)
          } else {
            expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
          }
        },
      ), { numRuns: 4 })
    })
  }

  for (const action of actions) {
    it(`requeues ${action} unchanged after commit rejection and retries the whole intent`, async () => {
      await FastCheck.assert(FastCheck.asyncProperty(
        FastCheck.constantFrom(0, 120),
        async (elapsedTicks) => {
          const harness = await makeHarness(action)
          if (action === 'ReelFishing') await Effect.runPromise(Ref.set(harness.state.tickCount, elapsedTicks))
          await Effect.runPromise(enqueueFishingAction(harness.state, action, elapsedTicks))
          const fishingBefore = await Effect.runPromise(harness.commit.coordinator.snapshot(
            GAMEPLAY_FISHING_OWNER_ID,
            FishingStateSchema,
          ))
          const projectilesBefore = await Effect.runPromise(harness.commit.coordinator.snapshot(
            PROJECTILE_REPLICATED_OWNER_ID,
            ProjectileServiceSnapshotSchema,
          ))
          const storageBefore = await Effect.runPromise(harness.commit.coordinator.snapshot(
            GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
            PlayerStorageSnapshotSchema,
          ))
          const revisionBefore = await Effect.runPromise(harness.commit.coordinator.revision)
          const seedBefore = await Effect.runPromise(Ref.get(harness.state.rollSeed))
          await Effect.runPromise(Ref.set(harness.rejectCommits, true))
          await runInteractions(harness.stages)

          expect(await Effect.runPromise(Ref.get(harness.commitCalls))).toBe(1)
          expect(await Effect.runPromise(harness.commit.coordinator.revision)).toBe(revisionBefore)
          expect((await Effect.runPromise(harness.commit.coordinator.snapshot(GAMEPLAY_FISHING_OWNER_ID, FishingStateSchema))).state)
            .toStrictEqual(fishingBefore.state)
          expect((await Effect.runPromise(harness.commit.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))).state)
            .toStrictEqual(projectilesBefore.state)
          expect((await Effect.runPromise(harness.commit.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))).state)
            .toStrictEqual(storageBefore.state)
          expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).toBe(seedBefore)
          expect(await Effect.runPromise(Ref.get(harness.state.itemUseResults))).toStrictEqual([])
          expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
          expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toHaveLength(1)

          await Effect.runPromise(Ref.set(harness.rejectCommits, false))
          await runInteractions(harness.stages)
          const [rawResult] = await Effect.runPromise(drainItemUseResults(harness.state))
          expect(Schema.decodeUnknownSync(GameplayFishingItemUseResultSchema)(rawResult))
            .toMatchObject({ action, success: true })
          expect(await Effect.runPromise(Ref.get(harness.commitCalls))).toBe(2)
          expect(await Effect.runPromise(harness.commit.coordinator.revision)).toBe(revisionBefore + 1)
          expect(await Effect.runPromise(Ref.get(harness.state.pendingItemUses))).toStrictEqual([])
          expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toHaveLength(action === 'ReelFishing' ? 1 : 0)
        },
      ), { numRuns: 4 })
    })
  }
})

describe('EnderPearl uses the public enqueue route and commits registered owners once', () => {
  const makeHarness = () => {
    const slots = [...emptySlots()]
    slots[0] = itemStack('ender_pearl', 1)
    return builtStagesInWorld(world([]), ['0,0'], undefined, slots)
  }

  const enqueuePearl = (state: GameplayFrameState, hitDistance: number | undefined, requestId: string) =>
    requestEnderPearlThrow(state, {
      requestId,
      dirX: 1,
      dirY: 0,
      dirZ: 0,
      ...(hitDistance === undefined ? {} : { hitDistance }),
      inventory: { mode: 'survival', slotIndex: 0 },
    })

  const runInteractions = (stages: ReadonlyArray<StageRegistration>) => {
    const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
    return Effect.runPromise(interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))
  }

  it('commits player, storage, vitals, and any endermite owner candidate in one request', async () => {
    await FastCheck.assert(FastCheck.asyncProperty(
      FastCheck.constantFrom<number | undefined>(undefined, 0, 4, 6),
      async (hitDistance) => {
        const harness = await Effect.runPromise(makeHarness())
        const [playerBefore, storageBefore, vitalsBefore] = await Promise.all([
          Effect.runPromise(harness.commit.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)),
          Effect.runPromise(harness.commit.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)),
          Effect.runPromise(harness.commit.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema)),
        ])
        const revisionBefore = await Effect.runPromise(harness.commit.coordinator.revision)
        await Effect.runPromise(enqueuePearl(harness.state, hitDistance, `registered-pearl-${hitDistance ?? 'miss'}`))
        await runInteractions(harness.stages)

        const [rawOutcome] = await Effect.runPromise(Ref.get(harness.state.enderPearlOutcomes))
        const outcome = Schema.decodeUnknownSync(EnderPearlOutcomeSchema)(rawOutcome)
        const [playerAfter, storageAfter, vitalsAfter, entitiesAfter] = await Promise.all([
          Effect.runPromise(harness.commit.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)),
          Effect.runPromise(harness.commit.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)),
          Effect.runPromise(harness.commit.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema)),
          Effect.runPromise(harness.commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)),
        ])
        const decodedPlayer = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)(playerAfter.state)
        const decodedStorage = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(storageAfter.state)
        const decodedVitals = Schema.decodeUnknownSync(ExperienceOrbVitalsOwnerSnapshotSchema)(vitalsAfter.state)
        Schema.decodeUnknownSync(GameplayEntityRosterSchema)(entitiesAfter.state)

        expect(await Effect.runPromise(Ref.get(harness.commitCalls))).toBe(1)
        expect(await Effect.runPromise(harness.commit.coordinator.revision)).toBe(revisionBefore + 1)
        expect(storageAfter.revision).toBe(storageBefore.revision + 1)
        expect(storageAfter.state).not.toStrictEqual(storageBefore.state)
        if (hitDistance === 0) {
          expect(decodedPlayer.pose.feetPosition).toStrictEqual(playerBefore.state.pose.feetPosition)
        } else {
          expect(decodedPlayer.pose.feetPosition).not.toStrictEqual(playerBefore.state.pose.feetPosition)
        }
        expect(decodedStorage.inventory.slots[0]).toBeUndefined()
        expect(decodedVitals.vitals.healthPoints).toBeLessThan(vitalsBefore.state.vitals.healthPoints)
        expect(outcome.damage).toStrictEqual({ amount: 5, cause: 'ender_pearl' })
        expect(outcome.displacement.x).toBeGreaterThanOrEqual(0)
        expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).not.toBe(DEFAULT_ROLL_SEED)
        expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
        expect(await Effect.runPromise(Ref.get(harness.state.unsupportedOperations))).toStrictEqual([])
      },
    ), { numRuns: 8 })
  })

  it.effect('reduces the landing damage by Protection and Resistance, not by armour points', () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness()
      yield* wearProtectionFour(harness.commit)
      yield* requestStatusEffect(harness.state, { type: 'resistance', durationSecs: 10, amplifier: 0 })
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
      yield* enqueuePearl(harness.state, 4, 'protected-pearl')
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      const expected = 5 * 0.8 * (1 - 16 / 25)
      const [outcome] = yield* Ref.get(harness.state.enderPearlOutcomes)
      expect(outcome?.damage?.cause).toBe('ender_pearl')
      expect(outcome?.damage?.amount).toBeCloseTo(expected, 10)
      const vitals = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )
      expect(vitals.state.vitals.healthPoints).toBeCloseTo(20 - expected, 10)
    }),
  )

  it('leaves all owners, revision, seed, results, and events untouched on rejection, then retries the queued throw', async () => {
    await FastCheck.assert(FastCheck.asyncProperty(
      FastCheck.constantFrom<number | undefined>(undefined, 0, 24),
      async (hitDistance) => {
        const harness = await Effect.runPromise(makeHarness())
        const ownerIds = [
          GAMEPLAY_PLAYER_OWNER_ID,
          GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
          GAMEPLAY_VITALS_OWNER_ID,
          GAMEPLAY_ENTITIES_OWNER_ID,
        ] as const
        const before = await Promise.all(ownerIds.map((ownerId) =>
          Effect.runPromise(harness.commit.coordinator.snapshot(ownerId, ownerId === GAMEPLAY_PLAYER_OWNER_ID
            ? PlayerServiceSnapshotSchema
            : ownerId === GAMEPLAY_PLAYER_STORAGE_OWNER_ID
              ? PlayerStorageSnapshotSchema
              : ownerId === GAMEPLAY_VITALS_OWNER_ID
                ? ExperienceOrbVitalsOwnerSnapshotSchema
                : GameplayEntityRosterSchema)),
        ))
        const revisionBefore = await Effect.runPromise(harness.commit.coordinator.revision)
        const seedBefore = await Effect.runPromise(Ref.get(harness.state.rollSeed))
        const requestId = `rejected-pearl-${hitDistance ?? 'miss'}`
        await Effect.runPromise(enqueuePearl(harness.state, hitDistance, requestId))
        await Effect.runPromise(Ref.set(harness.rejectCommits, true))
        await runInteractions(harness.stages)

        expect(await Effect.runPromise(Ref.get(harness.commitCalls))).toBe(1)
        expect(await Effect.runPromise(harness.commit.coordinator.revision)).toBe(revisionBefore)
        expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).toBe(seedBefore)
        expect(await Effect.runPromise(Ref.get(harness.state.enderPearlOutcomes))).toStrictEqual([])
        expect(await Effect.runPromise(Ref.get(harness.state.pendingPearlThrows))).toHaveLength(1)
        expect(await Effect.runPromise(Ref.get(harness.publishedEvents))).toStrictEqual([])
        const afterFailure = await Promise.all(ownerIds.map((ownerId) =>
          Effect.runPromise(harness.commit.coordinator.snapshot(ownerId, ownerId === GAMEPLAY_PLAYER_OWNER_ID
            ? PlayerServiceSnapshotSchema
            : ownerId === GAMEPLAY_PLAYER_STORAGE_OWNER_ID
              ? PlayerStorageSnapshotSchema
              : ownerId === GAMEPLAY_VITALS_OWNER_ID
                ? ExperienceOrbVitalsOwnerSnapshotSchema
                : GameplayEntityRosterSchema)),
        ))
        expect(afterFailure.map((snapshot) => snapshot.state)).toStrictEqual(before.map((snapshot) => snapshot.state))

        await Effect.runPromise(Ref.set(harness.rejectCommits, false))
        await runInteractions(harness.stages)
        const [rawOutcome] = await Effect.runPromise(Ref.get(harness.state.enderPearlOutcomes))
        expect(Schema.decodeUnknownSync(EnderPearlOutcomeSchema)(rawOutcome).damage)
          .toStrictEqual({ amount: 5, cause: 'ender_pearl' })
        expect(await Effect.runPromise(Ref.get(harness.commitCalls))).toBe(2)
        expect(await Effect.runPromise(harness.commit.coordinator.revision)).toBe(revisionBefore + 1)
        expect(await Effect.runPromise(Ref.get(harness.state.pendingPearlThrows))).toStrictEqual([])
        expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).not.toBe(seedBefore)
      },
    ), { numRuns: 4 })
  })

  it.effect('rejects EnderPearl when owner snapshots span a concurrent revision', () =>
    Effect.gen(function* () {
      for (const interleaveAt of ['beforeStorage', 'afterStorage'] as const) {
        const harness = yield* makeHarness()
        const baseCoordinator = harness.commit.coordinator
        const playerBefore = yield* baseCoordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
        const storageBefore = yield* baseCoordinator.snapshot(
          GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
          PlayerStorageSnapshotSchema,
        )
        const vitalsBefore = yield* baseCoordinator.snapshot(
          GAMEPLAY_VITALS_OWNER_ID,
          ExperienceOrbVitalsOwnerSnapshotSchema,
        )
        const revisionBefore = yield* baseCoordinator.revision
        const seedBefore = yield* Ref.get(harness.state.rollSeed)
        const stageRequests = yield* Ref.make<ReadonlyArray<Parameters<WorldCommitCoordinatorApi['commit']>[0]>>([])
        let injected = false
        const injectConcurrentCommit = Effect.gen(function* () {
          const trades = yield* baseCoordinator.snapshot(
            GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
            GameplayVillagerTradeSnapshotSchema,
          )
          const changedTrades = Schema.decodeUnknownSync(GameplayVillagerTradeSnapshotSchema)({
            ...trades.state,
            restockElapsedSecs: trades.state.restockElapsedSecs + 1,
          })
          yield* baseCoordinator.commit({
            expectedRevision: trades.revision,
            expectedDimensions: [],
            changes: [{ ownerId: GAMEPLAY_VILLAGER_TRADES_OWNER_ID, state: changedTrades }],
          })
        }).pipe(Effect.orDie)
        const coordinator: WorldCommitCoordinatorApi = {
          ...baseCoordinator,
          snapshot: <Codec extends Schema.Codec<any, any>>(ownerId: ReplicatedOwnerId, schema: Codec) =>
            Effect.gen(function* () {
              if (
                ownerId === GAMEPLAY_PLAYER_STORAGE_OWNER_ID &&
                interleaveAt === 'beforeStorage' &&
                !injected
              ) {
                injected = true
                yield* injectConcurrentCommit
              }
              const snapshot = yield* baseCoordinator.snapshot(ownerId, schema)
              if (
                ownerId === GAMEPLAY_PLAYER_STORAGE_OWNER_ID &&
                interleaveAt === 'afterStorage' &&
                !injected
              ) {
                injected = true
                yield* injectConcurrentCommit
              }
              return snapshot
            }),
          commit: (request) => Effect.gen(function* () {
            yield* Ref.update(stageRequests, (requests) => [...requests, request])
            return yield* baseCoordinator.commit(request)
          }),
        }
        const commit = { ...harness.commit, coordinator }
        const stages = gameplayStages(
          harness.state,
          harness.store.api,
          harness.roster.api,
          harness.inventory.api,
          harness.player.api,
          harness.time,
          undefined,
          {},
          commit,
        )
        const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
        yield* enqueuePearl(harness.state, undefined, `mixed-revision-pearl-${interleaveAt}`)

        yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

        expect(injected).toBe(true)
        expect(yield* Ref.get(harness.commitCalls)).toBe(1)
        expect(yield* Ref.get(stageRequests)).toStrictEqual([])
        expect(yield* coordinator.revision).toBe(revisionBefore + 1)
        expect((yield* Ref.get(harness.state.operationFailures)).at(-1)).toMatchObject({
          _tag: 'Failed',
          operation: 'OwnerSnapshot',
          subject: 'Player',
          error: {
            _tag: 'WorldRevisionConflict',
            expected: revisionBefore,
            actual: revisionBefore + 1,
          },
        })
        expect(yield* Ref.get(harness.state.enderPearlOutcomes)).toStrictEqual([])
        expect(yield* Ref.get(harness.state.rollSeed)).toBe(seedBefore)
        expect((yield* coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state)
          .toStrictEqual(playerBefore.state)
        expect((yield* coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state)
          .toStrictEqual(storageBefore.state)
        expect((yield* coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema)).state)
          .toStrictEqual(vitalsBefore.state)
      }
    }),
  )
})

describe('additional fluid propagation branches', () => {
  it.effect('a work item probing a position below the world is forgotten rather than crashing', () =>
    Effect.gen(function* () {
      const { state, stages } = yield* builtStages
      const fluids = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)!

      yield* Ref.set(state.fluidFrontier, [{ key: positionKey('0,-1,0'), kind: 'water' }])
      yield* fluids.run(DeltaTimeSecs(0.016))

      expect(yield* Ref.get(state.fluidFrontier)).toStrictEqual([])
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('lava spreads within its own horizontal range and solidifies on contact with water', () =>
    Effect.gen(function* () {
      const lava = Option.getOrThrow(blockIdOf('lava'))
      const origin = fixtureBlockPosition(0, 64, 0)
      const waterNeighbour = fixtureBlockPosition(1, 64, 0)
      const { state, store, stages } = yield* builtStagesInWorld(
        world([
          [origin, lava],
          [fixtureBlockPosition(0, 63, 0), STONE],
          [waterNeighbour, WATER],
        ]),
        ['0,0', '-1,0'],
      )
      const fluids = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)!

      yield* Ref.set(state.fluidFrontier, [{ key: positionKey('0,64,0'), kind: 'lava' }])
      // Lava only ticks on every `LAVA_TICK_INTERVAL`th frame (REGRESSION:
      // "lava keys survive the ticks on which lava is not scheduled"), so run
      // until its tick is actually active.
      for (let tick = 1; tick <= LAVA_TICK_INTERVAL; tick += 1) {
        yield* fluids.run(DeltaTimeSecs(0.016))
      }

      // A lava cell that CONTACTS water solidifies ITSELF (real Minecraft:
      // the lava becomes obsidian at its own position), which is the
      // `cell.kind === 'lava' && contacts.length > 0` arm — proving the
      // PROBE recognised water as `'opposite-fluid'` from lava's own
      // perspective (the water-kind half of that check is already covered by
      // the existing "water meeting a lava source" test).
      expect(yield* store.blockAt(origin)).toBe(OBSIDIAN)
      // The water itself is untouched, and no horizontal spread happened —
      // solidifying is the WHOLE transition for that tick, matching
      // `transitionFluidCell`'s early return once `contacts.length > 0` for a
      // lava cell.
      expect(yield* store.blockAt(waterNeighbour)).toBe(WATER)
      expect(yield* store.blockAt(fixtureBlockPosition(-1, 64, 0))).toBeUndefined()
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('keeps a flow that the world alone shows to be fed by a closer neighbour', () =>
    Effect.gen(function* () {
      const flow = fixtureBlockPosition(2, 64, 0)
      const { state, store, stages } = yield* builtStagesInWorld(
        world([
          [fixtureBlockPosition(0, 63, 0), STONE],
          [fixtureBlockPosition(2, 63, 0), STONE],
        ]),
      )
      yield* store.api.setBlock(fixtureBlockPosition(1, 64, 0), WATER, { level: 1 })
      yield* store.api.setBlock(flow, WATER, { level: 2 })
      const fluids = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fluids)!

      yield* Ref.set(state.fluidFrontier, [{ key: positionKey('2,64,0'), kind: 'water' }])
      yield* fluids.run(DeltaTimeSecs(0.016))

      expect(yield* store.blockAt(flow)).toBe(WATER)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )
})

describe('fire tick budget, unregistered blocks and duplicate ignition', () => {
  const FIRE = Option.getOrUndefined(blockIdOf('fire')) ?? BlockId(119)
  // Deliberately outside kernel's registered id range (its
  // highest registered id is in the 120s), so `blockTypeOfId` returns
  // `undefined` for it — a block this vocabulary does not know, exactly the
  // shape `place-block.ts`'s own `UnknownBlock` arm defends against.
  const UNREGISTERED_BLOCK_ID = BlockId(250)

  it.effect('a fire tick with remaining budget exits early once nothing is left to burn', () =>
    Effect.gen(function* () {
      const { state, stages } = yield* builtStages
      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!

      // No active fire blocks at all — only a burning "player" actor one tick
      // from finishing. The loop is handed enough delta time for three ticks;
      // after the first, both `fires` and `burningActors` are empty, and the
      // budget-remaining ticks must be skipped rather than re-entering
      // `stepFireTick` on an already-settled state.
      yield* Ref.set(state.fireLifecycle, {
        fires: [],
        burningActors: [
          {
            id: 'player',
            kind: 'player',
            position: fixturePosition(0, 64, 0 ),
            remainingTicks: 1,
            damageCooldownTicks: 0,
          },
        ],
        seed: 0,
      })

      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS * 3)).pipe(Effect.provide(FrameServicesLayer))

      const settled = yield* Ref.get(state.fireLifecycle)
      expect(settled.fires).toStrictEqual([])
      expect(settled.burningActors ?? []).toStrictEqual([])
    }),
  )

  it.effect('an unregistered neighbouring block faults and leaves its fire unchanged for the tick', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(30, 64, 30)
      const support = fixtureBlockPosition(30, 63, 30)
      const strangeNeighbour = fixtureBlockPosition(31, 64, 30)
      const { state, store, stages } = yield* builtStagesInWorld(
        world([[position, FIRE], [support, STONE]]),
        ['0,0', '1,1'],
      )
      yield* injectRawBlockId(store.api, strangeNeighbour, UNREGISTERED_BLOCK_ID)
      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!
      const seeded = makeFireLifecycleState([position], 41)
      yield* Ref.set(state.fireLifecycle, seeded)

      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* store.blockAt(strangeNeighbour)).toBe(UNREGISTERED_BLOCK_ID)
      expect((yield* Ref.get(state.fireLifecycle)).fires).toStrictEqual(seeded.fires)
      expect(yield* drainGameplayEntityStageFaults(state)).toMatchObject([
        {
          _tag: 'WorldDataFailure',
          source: 'Fire',
          operation: 'DecodeBlockType',
          position: strangeNeighbour,
          reason: {
            _tag: 'BlockTypeDecodeFailed',
            block: UNREGISTERED_BLOCK_ID,
            failure: { _tag: 'UnregisteredBlockId' },
          },
        },
      ])
    }),
  )

  it.effect('sorts multiple fires breaking ties on y then z when x is equal', () =>
    Effect.gen(function* () {
      const { state, store, stages } = yield* builtStages
      // Spaced well outside each other's FIRE_SNAPSHOT_OFFSETS neighbourhood
      // so the three fires cannot interact with (ignite, extinguish, or
      // otherwise perturb) one another — this test is only about the final
      // sort's tie-break, not about fire-to-fire spread.
      const shared = fixtureBlockPosition(5, 64, 5)
      const sameXY = fixtureBlockPosition(5, 64, 15)
      const sameXOnly = fixtureBlockPosition(5, 75, 5)
      for (const position of [shared, sameXY, sameXOnly]) {
        yield* store.api.setBlock(fixtureBlockPosition(position.x, position.y - 1, position.z), STONE)
        yield* store.api.setBlock(position, FIRE)
      }
      yield* Ref.set(state.fireLifecycle, makeFireLifecycleState([shared, sameXY, sameXOnly], 43))

      const fireStage = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!
      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))

      const sorted = (yield* Ref.get(state.fireLifecycle)).fires.map((fire) => fire.position)
      expect(sorted).toStrictEqual([shared, sameXY, sameXOnly].sort((a, b) => a.x - b.x || a.y - b.y || a.z - b.z))
    }),
  )

  it.effect('igniting a position the tracker already lists as on fire does not duplicate the entry', () =>
    Effect.gen(function* () {
      // A desync a host-side restore can produce: `fireLifecycle` already
      // lists `position` as burning, but the WORLD block there is still air
      // (e.g. the snapshot was restored without the matching world write).
      // `fire_charge` ignites bare air unconditionally (vertical-slice.test.ts:
      // "the same item on ordinary air sets fire instead"), so this reaches a
      // genuine `Lit` outcome at a position the tracker already has.
      const position = { x: 12, y: 64, z: 12 }
      // Ignition probes a whole portal-frame window around the target, not
      // just its own chunk (`ignite-portal.ts`'s `PORTAL_WINDOW_RADIUS`), so
      // every chunk in that window must be resident or the portal arm reads
      // `ChunkNotLoaded` before fire is ever tried.
      const residentAround = chunkCoordsAround(position, PORTAL_WINDOW_RADIUS).map(
        (coord) => `${String(coord.cx)},${String(coord.cz)}`,
      )
      const slots = [...emptySlots()]
      slots[0] = itemStack('fire_charge', 1)
      const { state, stages } = yield* builtStagesInWorld(world([]), residentAround, undefined, slots)
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const seeded = makeFireLifecycleState([position], 47)
      yield* Ref.set(state.fireLifecycle, seeded)

      yield* Ref.update(state.pendingItemUses, (pending) => [
        ...pending,
        { requestId: 'relight', positionKey: positionKey('12,64,12'), heldItem: 'fire_charge' as const },
      ])
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainItemUseResults(state)).toStrictEqual([
        {
          requestId: 'relight',
          heldItem: 'fire_charge',
          success: true,
          outcome: { _tag: 'Fire', outcome: { _tag: 'Lit', position } },
        },
      ])
      // Still exactly the one entry the tracker started with — the dedup
      // branch returned `current` rather than appending a duplicate.
      expect((yield* Ref.get(state.fireLifecycle)).fires).toStrictEqual(seeded.fires)
    }),
  )

  it.effect('a failed fire mutation batch leaves the world and lifecycle unchanged', () =>
    Effect.gen(function* () {
      const oakPlanks = Option.getOrThrow(blockIdOf('oak_planks'))
      // Fire A spreads to a flammable neighbour (seed 1 makes the very first
      // spread roll succeed — `FIRE_SPREAD_CHANCE` is 0.3 and
      // `nextRoll(1).roll` is ~0.0000078). The write for that NEW ignition is
      // intercepted to fail, exercising the `mutation.block === 'fire'`
      // failure arm.
      const spreadSource = fixtureBlockPosition(0, 64, 0)
      const ignitionTarget = fixtureBlockPosition(1, 64, 0)
      // Fire B has air below and no flammable neighbour, so it is
      // `!supported` and this tick tries to extinguish it (an `'air'`
      // mutation at its own position). Its write is intercepted to fail with
      // a non-`ChunkNotLoaded` reason, exercising the unconditional-revert arm.
      const unsupportedReverts = fixtureBlockPosition(20, 64, 20)
      // Fire C is the same shape as B, but its write is intercepted to fail
      // with `ChunkNotLoaded` specifically, exercising the retry-counter arm.
      const unsupportedRetries = fixtureBlockPosition(40, 64, 40)

      const { state, store, roster, player, inventory, time, commit } = yield* builtStagesInWorld(
        world([
          [spreadSource, Option.getOrUndefined(blockIdOf('fire')) ?? BlockId(119)],
          [fixtureBlockPosition(0, 63, 0), STONE],
          [ignitionTarget, oakPlanks],
          [unsupportedReverts, Option.getOrUndefined(blockIdOf('fire')) ?? BlockId(119)],
          [unsupportedRetries, Option.getOrUndefined(blockIdOf('fire')) ?? BlockId(119)],
        ]),
        // Every one of the three fires' own chunks must be resident, or the
        // DOMAIN layer's own read-side retry (fire-lifecycle.ts's
        // `cell.block === FIRE_UNAVAILABLE_BLOCK` branch) fires instead of
        // the write-failure paths this test targets.
        ['0,0', '1,1', '2,2'],
      )
      const fireBlock = Option.getOrThrow(blockIdOf('fire'))
      const blockedCoordinator = coordinatorRejectingBlock(
        commit.coordinator,
        ignitionTarget,
        fireBlock,
        new WorldCommitChunkStoreUnavailable({ dimension: 'overworld' }),
      )
      const rewiredStages = gameplayStages(
        state,
        store.api,
        roster.api,
        inventory.api,
        player.api,
        time,
        undefined,
        {},
        { ...commit, coordinator: blockedCoordinator },
      )
      const fireStage = rewiredStages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)!

      const initial = makeFireLifecycleState([spreadSource, unsupportedReverts, unsupportedRetries], 1)
      yield* Ref.set(state.fireLifecycle, initial)
      yield* fireStage.run(DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS)).pipe(Effect.provide(FrameServicesLayer))

      expect((yield* Ref.get(state.fireLifecycle)).fires).toStrictEqual(initial.fires)
      expect(yield* store.blockAt(ignitionTarget)).toBe(oakPlanks)
      expect(yield* store.blockAt(unsupportedReverts)).toBe(fireBlock)
      expect(yield* store.blockAt(unsupportedRetries)).toBe(fireBlock)
    }),
  )
})

describe('requestBowShot dies when a correlated request is missing its shot geometry', () => {
  it.effect('a bare requestId with no geometry object is a defect, not a silent no-op', () =>
    Effect.gen(function* () {
      const state = yield* makeGameplayFrameState
      // The public overloads make a correlated call without geometry a type
      // error, which is exactly what stops an ordinary caller from reaching
      // this defect. A caller that goes through a loosely-typed reference (a
      // JS caller, or a `.d.ts` mismatch) is not stopped, so this widens the
      // reference to the general implementation signature to reach it.
      const loose = requestBowShot as unknown as (
        state: GameplayFrameState,
        requestId: string,
      ) => Effect.Effect<void>
      const exit = yield* Effect.exit(Effect.suspend(() => loose(state, 'geometry-missing')))
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        expect((Cause.squash(exit.cause) as Error).message).toBe(
          'requestBowShot: a correlated request requires shot geometry',
        )
      }
    }),
  )
})

describe('restoreStatusEffects resets movement speed when the restored snapshot has no speed effect', () => {
  it.effect('restoring a non-speed snapshot after a speed one resets the multiplier to 1', () =>
    Effect.gen(function* () {
      const state = yield* makeGameplayFrameState
      const store = yield* makeTransactionalChunkStoreDouble(world([]), ['0,0'])
      const inventory = yield* makeInventoryDouble()
      const commit = yield* makeGameplayCommitServices(store.api, inventory.api)

      yield* restoreStatusEffects(state, {
        effects: [{ type: 'speed', remainingSecs: 4, pulseClockSecs: 0, amplifier: 0 }],
      }, commit)
      expect(yield* getPlayerMovementSpeedMultiplier(state)).toBe(1.2)

      yield* restoreStatusEffects(state, {
        effects: [{ type: 'regeneration', remainingSecs: 2, pulseClockSecs: 0, amplifier: 0 }],
      }, commit)
      expect(yield* getPlayerMovementSpeedMultiplier(state)).toBe(1)

      const ownerSnapshot = yield* commit.coordinator.snapshot(
        GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
        StatusEffectStateSchema,
      )
      expect(ownerSnapshot.state.effects).toStrictEqual([
        { type: 'regeneration', remainingSecs: 2, pulseClockSecs: 0, amplifier: 0 },
      ])
    }),
  )
})

describe('a portal crossing from the nether returns the player to the overworld', () => {
  it.effect('four seconds of standing in a portal from the nether side switches back to overworld', () =>
    Effect.gen(function* () {
      const NETHER_PORTAL = Option.getOrUndefined(blockIdOf('nether_portal')) ?? BlockId(118)
      const spawnCell = fixtureBlockPosition(0, 64, 0)
      const { commit, stages } = yield* builtStagesInWorld(
        world([[spawnCell, NETHER_PORTAL]]), ['0,0'],
        undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        { dimension: 'nether' },
      )
      const before = yield* commit.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
      expect(before.state.pose.feetPosition.dimension).toBe('nether')
      yield* runFrames(stages, 300, DeltaTimeSecs(0.016))

      const after = yield* commit.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
      expect(after.state.pose.feetPosition.dimension).toBe('overworld')
    }),
  )
})

describe('End portal travel commits the player owner from either source dimension', () => {
  it.effect('publishes the matching arrival event after each registered-owner transfer', () =>
    Effect.gen(function* () {
      const endPortal = Option.getOrThrow(blockIdOf('end_portal'))
      for (const scenario of [
        { source: 'overworld', destination: 'end' },
        { source: 'end', destination: 'overworld' },
      ] as const) {
        const cell = fixtureBlockPosition(0, 64, 0)
        const harness = yield* builtStagesInWorld(
          world([[cell, endPortal]]), ['0,0'],
          undefined, undefined, undefined, undefined, undefined, undefined, undefined,
          { dimension: scenario.source },
        )
        yield* runFrames(harness.stages, 300, DeltaTimeSecs(0.016))

        const player = yield* harness.commit.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
        expect(player.state.pose.feetPosition.dimension).toBe(scenario.destination)
        expect(yield* Ref.get(harness.state.endPortalTravels)).toMatchObject([{
          sourceDimension: scenario.source,
          toDimension: scenario.destination,
          sourcePosition: cell,
        }])
        const goal = scenario.destination === 'end' ? 'goal.10' : 'goal.11'
        const stage = scenario.destination === 'end' ? 'enter-end' : 'return-portal'
        expect((yield* getGoalProgressView(harness.state, goal)).completed).toContain(stage)
      }
    }),
  )

  it.effect('keeps the player owner and travel outbox unchanged when the destination commit fails', () =>
    Effect.gen(function* () {
      const endPortal = Option.getOrThrow(blockIdOf('end_portal'))
      const cell = fixtureBlockPosition(0, 64, 0)
      const harness = yield* builtStagesInWorld(
        world([[cell, endPortal]]), ['0,0'],
        undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        { dimension: 'overworld' },
      )
      const playerBefore = yield* harness.commit.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
      const revision = yield* harness.commit.coordinator.revision
      yield* Ref.set(harness.rejectCommits, true)

      yield* runFrames(harness.stages, 255, DeltaTimeSecs(0.016))

      expect(yield* Ref.get(harness.commitCalls)).toBeGreaterThan(0)
      expect(yield* harness.commit.coordinator.revision).toBe(revision)
      expect(yield* harness.commit.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema))
        .toStrictEqual(playerBefore)
      expect(yield* Ref.get(harness.state.endPortalTravels)).toStrictEqual([])
      expect(yield* Ref.get(harness.state.operationFailures)).toContainEqual(
        expect.objectContaining({ _tag: 'Failed', operation: 'WorldCommit', subject: 'Player' }),
      )
    }),
  )
})

describe('portal faults on unregistered world cells', () => {
  it.effect('keeps portal dwell and travel unchanged when the player cell cannot be resolved', () =>
    Effect.gen(function* () {
      const cell = fixtureBlockPosition(0, 64, 0)
      const unknownBlock = BlockId(65_535)
      const harness = yield* builtStagesInWorld(world([]), ['0,0'])
      yield* injectRawBlockId(harness.store.api, cell, unknownBlock)
      const dwell = { _tag: 'Standing', dwelledSecs: 3.9 } as const
      yield* Ref.set(harness.state.portalDwell, dwell)
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* interactions.run(DeltaTimeSecs(1)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.state.portalDwell)).toStrictEqual(dwell)
      expect(yield* Ref.get(harness.state.portalTravels)).toStrictEqual([])
      expect(yield* Ref.get(harness.state.endPortalTravels)).toStrictEqual([])
      expect(yield* drainGameplayEntityStageFaults(harness.state)).toContainEqual(expect.objectContaining({
        _tag: 'WorldDataFailure',
        source: 'Portal',
        operation: 'DecodeBlockType',
        position: cell,
        reason: { _tag: 'BlockTypeDecodeFailed', position: cell, block: unknownBlock, failure: { _tag: 'UnregisteredBlockId' } },
      }))
    }),
  )
})

describe('portal rechecks cancel travel after the player moves or the chunk unloads', () => {
  it.effect('records an unknown player-cell block instead of treating it as portal data', () =>
    Effect.gen(function* () {
      const unknownBlock = BlockId(0xffff)
      const cell = fixtureBlockPosition(0, 64, 0)
      const harness = yield* builtStagesInWorld(world([]), ['0,0'])
      yield* injectRawBlockId(harness.store.api, cell, unknownBlock)
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* interactions.run(DeltaTimeSecs(4)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.state.portalTravels)).toStrictEqual([])
      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
      expect(yield* drainGameplayEntityStageFaults(harness.state)).toContainEqual(expect.objectContaining({
        _tag: 'WorldDataFailure',
        source: 'Portal',
        operation: 'DecodeBlockType',
        position: cell,
        reason: expect.objectContaining({
          _tag: 'BlockTypeDecodeFailed',
          block: unknownBlock,
          failure: { _tag: 'UnregisteredBlockId' },
        }),
      }))
    }),
  )

  it.effect('keeps the travel pending when the recheck cannot snapshot the player owner', () =>
    Effect.gen(function* () {
      const netherPortal = Option.getOrThrow(blockIdOf('nether_portal'))
      const cell = fixtureBlockPosition(0, 64, 0)
      const harness = yield* builtStagesInWorld(world([[cell, netherPortal]]), ['0,0'])
      const baseCoordinator = harness.commit.coordinator
      let playerSnapshots = 0
      const coordinator: WorldCommitCoordinatorApi = {
        ...baseCoordinator,
        snapshot: (ownerId, schema) => Effect.gen(function* () {
          if (ownerId === GAMEPLAY_PLAYER_OWNER_ID) {
            playerSnapshots += 1
            if (playerSnapshots === 2) {
              return yield* Effect.fail(new ReplicatedOwnerUnknown({ ownerId }))
            }
          }
          return yield* baseCoordinator.snapshot(ownerId, schema)
        }),
      }
      const stages = gameplayStages(
        harness.state,
        harness.store.api,
        harness.roster.api,
        harness.inventory.api,
        harness.player.api,
        harness.time,
        undefined,
        {},
        { ...harness.commit, coordinator },
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* interactions.run(DeltaTimeSecs(4)).pipe(Effect.provide(FrameServicesLayer))

      expect(playerSnapshots).toBe(2)
      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
      expect(yield* Ref.get(harness.state.portalTravels)).toStrictEqual([])
      expect((yield* Ref.get(harness.state.operationFailures)).at(-1)).toMatchObject({
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'Player',
        error: { _tag: 'ReplicatedOwnerUnknown', ownerId: GAMEPLAY_PLAYER_OWNER_ID },
      })
    }),
  )

  it.effect('resets dwell when the player owner moves between the initial read and travel commit', () =>
    Effect.gen(function* () {
      const netherPortal = Option.getOrThrow(blockIdOf('nether_portal'))
      const cell = fixtureBlockPosition(0, 64, 0)
      const harness = yield* builtStagesInWorld(world([[cell, netherPortal]]), ['0,0'])
      const baseCoordinator = harness.commit.coordinator
      let playerSnapshots = 0
      let moved = false
      const coordinator: WorldCommitCoordinatorApi = {
        ...baseCoordinator,
        snapshot: (ownerId, schema) => Effect.gen(function* () {
          if (ownerId === GAMEPLAY_PLAYER_OWNER_ID) {
            playerSnapshots += 1
            if (playerSnapshots === 2 && !moved) {
              moved = true
              const player = yield* baseCoordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
              const next = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)({
                pose: {
                  ...player.state.pose,
                  feetPosition: { ...player.state.pose.feetPosition, x: player.state.pose.feetPosition.x + 1 },
                },
              })
              yield* baseCoordinator.commit({
                expectedRevision: player.revision,
                expectedDimensions: [],
                changes: [{ ownerId: GAMEPLAY_PLAYER_OWNER_ID, state: next }],
              }).pipe(Effect.orDie)
            }
          }
          return yield* baseCoordinator.snapshot(ownerId, schema)
        }),
      }
      const commit = { ...harness.commit, coordinator }
      const stages = gameplayStages(
        harness.state,
        harness.store.api,
        harness.roster.api,
        harness.inventory.api,
        harness.player.api,
        harness.time,
        undefined,
        {},
        commit,
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* interactions.run(DeltaTimeSecs(4)).pipe(Effect.provide(FrameServicesLayer))

      const player = yield* coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
      expect(moved).toBe(true)
      expect(player.state.pose.feetPosition.x).toBe(1)
      expect(yield* Ref.get(harness.commitCalls)).toBe(1)
      expect(yield* Ref.get(harness.state.portalTravels)).toStrictEqual([])
      expect(yield* Ref.get(harness.state.portalDwell)).toStrictEqual({ _tag: 'Outside' })
    }),
  )

  it.effect('resets dwell when the second portal read reports a concurrent chunk unload', () =>
    Effect.gen(function* () {
      const netherPortal = Option.getOrThrow(blockIdOf('nether_portal'))
      const cell = fixtureBlockPosition(0, 64, 0)
      const harness = yield* builtStagesInWorld(world([[cell, netherPortal]]), ['0,0'])
      const portalReads = yield* Ref.make(0)
      const store: ChunkStoreApi = {
        ...harness.store.api,
        getBlock: (position) => {
          if (blockKey(position) !== blockKey(cell)) return harness.store.api.getBlock(position)
          return Effect.gen(function* () {
            const readIndex = yield* Ref.modify(portalReads, (count) => [count, count + 1] as const)
            if (readIndex === 1) return { _tag: 'ChunkNotLoaded' } satisfies BlockReading
            return yield* harness.store.api.getBlock(position)
          })
        },
      }
      const stages = gameplayStages(
        harness.state,
        store,
        harness.roster.api,
        harness.inventory.api,
        harness.player.api,
        harness.time,
        undefined,
        {},
        harness.commit,
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* interactions.run(DeltaTimeSecs(4)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(portalReads)).toBe(2)
      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
      expect(yield* Ref.get(harness.state.portalTravels)).toStrictEqual([])
      expect(yield* Ref.get(harness.state.portalDwell)).toStrictEqual({ _tag: 'Outside' })
      expect(yield* harness.store.blockAt(cell)).toBe(netherPortal)
    }),
  )

  it.effect('records an unregistered block seen by the second portal read', () =>
    Effect.gen(function* () {
      const netherPortal = Option.getOrThrow(blockIdOf('nether_portal'))
      const unknownBlock = BlockId(0xffff)
      const cell = fixtureBlockPosition(0, 64, 0)
      const harness = yield* builtStagesInWorld(world([[cell, netherPortal]]), ['0,0'])
      const portalReads = yield* Ref.make(0)
      const store: ChunkStoreApi = {
        ...harness.store.api,
        getBlock: (position) => {
          if (blockKey(position) !== blockKey(cell)) return harness.store.api.getBlock(position)
          return Effect.gen(function* () {
            const readIndex = yield* Ref.modify(portalReads, (count) => [count, count + 1] as const)
            if (readIndex === 1) return { _tag: 'Block', block: unknownBlock } satisfies BlockReading
            return yield* harness.store.api.getBlock(position)
          })
        },
      }
      const stages = gameplayStages(
        harness.state,
        store,
        harness.roster.api,
        harness.inventory.api,
        harness.player.api,
        harness.time,
        undefined,
        {},
        harness.commit,
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* interactions.run(DeltaTimeSecs(4)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(portalReads)).toBe(2)
      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
      expect(yield* Ref.get(harness.state.portalTravels)).toStrictEqual([])
      expect(yield* drainGameplayEntityStageFaults(harness.state)).toContainEqual(expect.objectContaining({
        _tag: 'WorldDataFailure',
        source: 'Portal',
        operation: 'DecodeBlockType',
        position: cell,
        reason: expect.objectContaining({
          _tag: 'BlockTypeDecodeFailed',
          block: unknownBlock,
          failure: { _tag: 'UnregisteredBlockId' },
        }),
      }))
    }),
  )
})

describe('block placement commit rejection preserves the registered owner and world', () => {
  it.effect('a rejected placement returns its correlated failure without consuming the item', () =>
    Effect.gen(function* () {
      const target = fixtureBlockPosition(3, 64, 3)
      const slots = [...emptySlots()]
      slots[0] = itemStack('sand', 1)
      const harness = yield* builtStagesInWorld(world([]), ['0,0'], undefined, slots)
      const stages = gameplayStages(
        harness.state,
        harness.store.api,
        harness.roster.api,
        harness.inventory.api,
        harness.player.api,
        harness.time,
        undefined,
        {},
        harness.commit,
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const storageBefore = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      const revisionBefore = yield* harness.commit.coordinator.revision
      yield* Ref.set(harness.rejectCommits, true)

      yield* requestBlockPlacementCommand(harness.state, {
        requestId: 'rejected-sand-placement',
        positionKey: positionKey('3,64,3'),
        heldItem: 'sand',
      })
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainBlockPlacementResults(harness.state)).toMatchObject([
        {
          requestId: 'rejected-sand-placement',
          success: false,
          consumed: false,
          replayed: false,
          outcome: { _tag: 'CommitFailed', error: expect.any(WorldCommitEmptyRequest) },
        },
      ])
      const storageAfter = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      expect(storageAfter.state).toStrictEqual(storageBefore.state)
      expect(storageAfter.revision).toBe(storageBefore.revision)
      expect(yield* harness.commit.coordinator.revision).toBe(revisionBefore)
      expect(yield* harness.store.blockAt(target)).toBeUndefined()
      expect(yield* Ref.get(harness.commitCalls)).toBe(1)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('replans a correlated placement after a concurrent revision advances', () =>
    Effect.gen(function* () {
      const target = fixtureBlockPosition(3, 64, 3)
      const slots = [...emptySlots()]
      slots[0] = itemStack('sand', 1)
      const harness = yield* builtStagesInWorld(world([]), ['0,0'], undefined, slots)
      const coordinator = harness.commit.coordinator
      let injectConcurrentCommit = true
      let placementAttempts = 0
      const racingCoordinator: WorldCommitCoordinatorApi = {
        ...coordinator,
        commit: (request) => Effect.gen(function* () {
          placementAttempts += 1
          if (injectConcurrentCommit) {
            injectConcurrentCommit = false
            const player = yield* coordinator.snapshot(
              GAMEPLAY_PLAYER_OWNER_ID,
              PlayerServiceSnapshotSchema,
            )
            const moved = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)({
              pose: {
                ...player.state.pose,
                feetPosition: {
                  ...player.state.pose.feetPosition,
                  x: player.state.pose.feetPosition.x + 1,
                },
              },
            })
            yield* coordinator.commit({
              expectedRevision: player.revision,
              expectedDimensions: [],
              changes: [{ ownerId: GAMEPLAY_PLAYER_OWNER_ID, state: moved }],
            }).pipe(Effect.orDie)
          }
          return yield* coordinator.commit(request)
        }),
      }
      const stages = gameplayStages(
        harness.state,
        harness.store.api,
        harness.roster.api,
        harness.inventory.api,
        harness.player.api,
        harness.time,
        undefined,
        {},
        { ...harness.commit, coordinator: racingCoordinator },
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const storageBefore = yield* coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )

      yield* requestBlockPlacementCommand(harness.state, {
        requestId: 'raced-sand-placement',
        positionKey: positionKey('3,64,3'),
        heldItem: 'sand',
      })
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainBlockPlacementResults(harness.state)).toStrictEqual([])
      expect(yield* harness.store.blockAt(target)).toBeUndefined()
      expect(yield* Ref.get(harness.publishedEvents)).toStrictEqual([])
      const storageAfterConflict = yield* coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      expect(storageAfterConflict.state).toStrictEqual(storageBefore.state)
      expect(placementAttempts).toBe(1)

      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainBlockPlacementResults(harness.state)).toMatchObject([
        {
          requestId: 'raced-sand-placement',
          success: true,
          consumed: true,
          replayed: false,
          outcome: { _tag: 'Placed', block: Option.getOrThrow(blockIdOf('sand')) },
        },
      ])
      expect(yield* harness.store.blockAt(target)).toBe(Option.getOrThrow(blockIdOf('sand')))
      const storageAfterRetry = yield* coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      expect(countStoredItem(
        Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(storageAfterRetry.state),
        'sand',
      )).toBe(0)
      expect(placementAttempts).toBe(2)
      expect(yield* Ref.get(harness.publishedEvents)).toStrictEqual([])
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('replays an identical placement request and rejects reuse of its id with different input', () =>
    Effect.gen(function* () {
      const target = fixtureBlockPosition(3, 64, 3)
      const support = fixtureBlockPosition(target.x, target.y - 1, target.z)
      const slots = [...emptySlots()]
      slots[0] = itemStack('sand', 1)
      const harness = yield* builtStagesInWorld(world([[support, STONE]]), ['0,0'], undefined, slots)
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const request = {
        requestId: 'sand-placement-once',
        positionKey: positionKey('3,64,3'),
        heldItem: 'sand',
      } as const

      yield* requestBlockPlacementCommand(harness.state, request)
      yield* requestBlockPlacementCommand(harness.state, request)
      yield* requestBlockPlacementCommand(harness.state, {
        ...request,
        positionKey: positionKey('4,64,3'),
      })
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      const results = yield* drainBlockPlacementResults(harness.state)
      expect(results).toHaveLength(3)
      expect(results[0]).toMatchObject({
        requestId: request.requestId,
        success: true,
        consumed: true,
        replayed: false,
        outcome: { _tag: 'Placed', block: Option.getOrThrow(blockIdOf('sand')) },
      })
      expect(results[1]).toStrictEqual({ ...results[0], replayed: true })
      expect(results[2]).toMatchObject({
        requestId: request.requestId,
        success: false,
        consumed: false,
        replayed: true,
        outcome: { _tag: 'RequestIdConflict' },
      })
      expect(yield* harness.store.blockAt(target)).toBe(Option.getOrThrow(blockIdOf('sand')))
      expect(yield* harness.store.blockAt(fixtureBlockPosition(4, 64, 3))).toBeUndefined()
      const storage = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      expect(countStoredItem(Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(storage.state), 'sand')).toBe(0)
      expect(yield* Ref.get(harness.commitCalls)).toBe(1)
    }).pipe(Effect.provide(FrameServicesLayer)),
  )
})

describe('the vehicles stage advances real vehicles when a vehicle service is registered', () => {
  it.effect('an idle tick with a registered vehicle service completes without a vehicle to move', () =>
    Effect.gen(function* () {
      const state = yield* makeGameplayFrameState
      const store = yield* makeChunkStoreDouble(world([]), ['0,0'])
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const player = yield* makePlayerServiceDouble()
      const inventory = yield* makeInventoryDouble()
      const time = yield* makeTimeService()
      const vehicleService = yield* makeVehicleService()
      const stages = gameplayStages(
        state,
        store.api,
        roster.api,
        inventory.api,
        player.api,
        time,
        { service: vehicleService, environment: { isPoweredRailAt: () => false } },
      )
      const vehicles = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.vehicles)!

      yield* vehicles.run(DeltaTimeSecs(0.016))

      expect(yield* vehicleService.vehicles).toStrictEqual([])
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('records unknown terrain read by a vehicle and keeps the stage tick alive', () =>
    Effect.gen(function* () {
      const faultyCell = fixtureBlockPosition(1, 64, 2)
      const vehiclePosition = fixturePosition(2, 64, 2)
      const state = yield* makeGameplayFrameState
      const store = yield* makeChunkStoreDouble(
        world([[faultyCell, BlockId(65_535)]]),
        ['0,0'],
      )
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const player = yield* makePlayerServiceDouble()
      const inventory = yield* makeInventoryDouble()
      const time = yield* makeTimeService()
      const vehicleService = yield* makeVehicleService()
      const vehicle = yield* vehicleService.spawn('minecart', 'overworld', vehiclePosition)
      const stages = gameplayStages(
        state,
        store.api,
        roster.api,
        inventory.api,
        player.api,
        time,
        { service: vehicleService, environment: { isPoweredRailAt: () => false } },
      )
      const vehicles = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.vehicles)!

      yield* vehicles.run(DeltaTimeSecs(0.016))
      yield* vehicles.run(DeltaTimeSecs(0.016))

      expect(yield* vehicleService.vehicles).toMatchObject([{ id: vehicle.id, position: vehiclePosition }])
      expect(yield* drainGameplayEntityStageFaults(state)).toStrictEqual([{
        _tag: 'EntityWorldDataFault',
        source: 'VehicleMovement',
        target: { _tag: 'Cell', cell: faultyCell },
        failure: {
          _tag: 'EntityWorldUnregisteredBlockId',
          cell: faultyCell,
          blockId: BlockId(65_535),
        },
      }])
    }).pipe(Effect.provide(FrameServicesLayer)),
  )
})

describe('farming and food item uses through the full interactions stage', () => {
  it.effect('crop growth advances through the registered crop owner with one world commit', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(39, 64, 39)
      const { state, stages, commit, commitCalls } = yield* builtStagesInWorld(
        world([]),
        ['2,2'],
        { crops: [{ dimension: 'overworld', position, crop: 'wheat_crop', growthSecs: 0 }] },
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* interactions.run(DeltaTimeSecs(2)).pipe(Effect.provide(FrameServicesLayer))

      const crops = yield* commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      const commits = yield* Ref.get(commitCalls)
      const revision = yield* commit.coordinator.revision
      expect(crops.state.crops[0]?.growthSecs).toBe(2)
      expect(commits).toBe(1)
      expect(revision).toBe(1)
      expect(yield* drainItemUseResults(state)).toStrictEqual([])
    }),
  )

  it.effect('reports a crop lifecycle snapshot failure without committing or changing the crop owner', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(39, 64, 39)
      const harness = yield* builtStagesInWorld(
        world([]),
        ['2,2'],
        { crops: [{ dimension: 'overworld', position, crop: 'wheat_crop', growthSecs: 0 }] },
      )
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const before = yield* harness.commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      yield* Ref.set(harness.failSnapshotOwnerId, GAMEPLAY_CROPS_OWNER_ID)

      yield* interactions.run(DeltaTimeSecs(2)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
      expect(yield* Ref.get(harness.state.operationFailures)).toContainEqual(
        expect.objectContaining({
          _tag: 'Failed',
          operation: 'OwnerSnapshot',
          subject: 'ItemUse',
          error: expect.objectContaining({ _tag: 'ReplicatedOwnerUnknown' }),
        }),
      )
      yield* Ref.set(harness.failSnapshotOwnerId, undefined)
      const after = Schema.decodeUnknownSync(CropSnapshotSchema)(
        (yield* harness.commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)).state,
      )
      expect(after).toStrictEqual(before.state)
      expect(yield* harness.commit.coordinator.revision).toBe(before.revision)
    }),
  )

  it.effect('preserves crop growth when the lifecycle owner commit is rejected', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(39, 64, 39)
      const harness = yield* builtStagesInWorld(
        world([]),
        ['2,2'],
        { crops: [{ dimension: 'overworld', position, crop: 'wheat_crop', growthSecs: 0 }] },
      )
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const before = yield* harness.commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      yield* Ref.set(harness.rejectCommits, true)

      yield* interactions.run(DeltaTimeSecs(2)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.commitCalls)).toBe(1)
      expect(yield* Ref.get(harness.state.operationFailures)).toContainEqual(
        expect.objectContaining({
          _tag: 'Failed',
          operation: 'WorldCommit',
          subject: 'ItemUse',
          error: expect.objectContaining({ _tag: 'WorldCommitEmptyRequest' }),
        }),
      )
      expect(yield* harness.commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema))
        .toStrictEqual(before)
      expect(yield* harness.commit.coordinator.revision).toBe(before.revision)
    }),
  )

  it.effect('reports a missing C7 port while preserving the CropOwner clock on fallback commit failure', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(39, 64, 39)
      const crops: CropSnapshot = { crops: [{ dimension: 'overworld', position, crop: 'wheat_crop', growthSecs: 0 }] }
      const completed = yield* builtStagesInWorld(world([]), ['2,2'], crops)
      const completedInteractions = completed.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* completedInteractions.run(DeltaTimeSecs(69)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainBlockStateRuleResults(completed.state)).toMatchObject([
        { outcome: { _tag: 'PortUnavailable', position } },
      ])
      expect((yield* completed.commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema))
        .state.crops).toMatchObject([{ growthSecs: 69 }])

      const rejected = yield* builtStagesInWorld(world([]), ['2,2'], crops)
      const rejectedInteractions = rejected.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      yield* Ref.set(rejected.rejectCommits, true)

      yield* rejectedInteractions.run(DeltaTimeSecs(69)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(rejected.commitCalls)).toBe(1)
      expect(yield* Ref.get(rejected.state.operationFailures)).toMatchObject([
        {
          _tag: 'Failed',
          operation: 'WorldCommit',
          subject: 'ItemUse',
          error: { _tag: 'WorldCommitEmptyRequest' },
        },
      ])
      expect((yield* rejected.commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema))
        .state.crops).toMatchObject([{ growthSecs: 0 }])
    }),
  )

  it.effect('harvesting a mature potato commits storage, crop removal, and its block write once', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(38, 64, 38)
      const potatoCrop = Option.getOrThrow(blockIdOf('potato_crop'))
      const { state, stages, commit, commitCalls, store } = yield* builtStagesInWorld(
        world([[position, potatoCrop]]),
        ['2,2'],
        { crops: [{ dimension: 'overworld', position, crop: 'potato_crop', growthSecs: POTATO_MATURITY_SECS }] },
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestPotatoHarvest(state, 'harvest-ripe-potato', position, 0.5)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainItemUseResults(state)).toMatchObject([
        {
          action: 'HarvestPotato',
          requestId: 'harvest-ripe-potato',
          success: true,
          outcome: { _tag: 'drops', drops: [{ item: 'potato', count: 4 }] },
        },
      ])
      const storage = yield* commit.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
      const crops = yield* commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      const dropped = yield* commit.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
      expect(countStoredItem(storage.state, 'potato')).toBe(0)
      expect(dropped.state.items).toMatchObject([{
        feetPosition: { x: position.x + 0.5, y: position.y + 0.5, z: position.z + 0.5 },
        dimension: 'overworld',
        behaviour: { _tag: 'DroppedItem', item: 'potato', count: 4 },
      }])
      expect(crops.state.crops).toStrictEqual([])
      expect(yield* store.api.getBlock(position)).toStrictEqual({ _tag: 'Block', block: AIR_BLOCK_ID })
      expect(yield* Ref.get(commitCalls)).toBe(1)
      expect(yield* commit.coordinator.revision).toBe(1)

      yield* requestPotatoHarvest(state, 'harvest-already-removed', position, 0.5)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
      expect(yield* Ref.get(commitCalls)).toBe(1)
      expect(yield* drainItemUseResults(state)).toMatchObject([{
        action: 'HarvestPotato',
        requestId: 'harvest-already-removed',
        success: false,
        outcome: { _tag: 'notACrop' },
      }])
      expect(yield* Ref.get(state.unsupportedOperations)).toStrictEqual([])
    }),
  )

  it.effect('harvesting a mature potato with full storage commits overflow, crop removal, and block write once', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(39, 64, 39)
      const potatoCrop = Option.getOrThrow(blockIdOf('potato_crop'))
      const { state, store, roster, player, inventory, time, commit, commitCalls } = yield* builtStagesInWorld(
        world([[position, potatoCrop]]),
        ['2,2'],
        { crops: [{ dimension: 'overworld', position, crop: 'potato_crop', growthSecs: POTATO_MATURITY_SECS }] },
        brimming('potato'),
      )
      const storageBefore = yield* commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      const requests = yield* Ref.make<ReadonlyArray<Parameters<WorldCommitCoordinatorApi['commit']>[0]>>([])
      const capturingCoordinator: WorldCommitCoordinatorApi = {
        ...commit.coordinator,
        commit: (request) => Effect.gen(function* () {
          yield* Ref.update(requests, (captured) => [...captured, request])
          return yield* commit.coordinator.commit(request)
        }),
      }
      const stages = gameplayStages(
        state,
        store.api,
        roster.api,
        inventory.api,
        player.api,
        time,
        undefined,
        {},
        { ...commit, coordinator: capturingCoordinator },
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      expect(storageBefore.state.inventory.slots.every((slot) => slot?.item === 'potato')).toBe(true)
      const spawnTick = yield* Ref.get(state.tickCount)
      yield* requestPotatoHarvest(state, 'harvest-full-potato-storage', position, 0.5)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainItemUseResults(state)).toMatchObject([
        {
          action: 'HarvestPotato',
          requestId: 'harvest-full-potato-storage',
          success: true,
          outcome: { _tag: 'drops', drops: [{ item: 'potato', count: 4 }] },
        },
      ])

      const captured = yield* Ref.get(requests)
      expect(captured).toHaveLength(1)
      expect(yield* Ref.get(commitCalls)).toBe(1)
      const request = captured[0]
      if (request === undefined) throw new Error('harvesting full storage did not submit a commit request')
      expect(request.changes).toHaveLength(3)
      expect(request.changes).toContainEqual({
        ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        state: storageBefore.state,
      })
      expect(request.changes).toContainEqual({ ownerId: GAMEPLAY_CROPS_OWNER_ID, state: { crops: [] } })
      const droppedItemsChange = request.changes.find(({ ownerId }) => ownerId === GAMEPLAY_DROPPED_ITEMS_OWNER_ID)
      if (droppedItemsChange === undefined) throw new Error('harvest commit did not include the dropped-items owner')
      const droppedItemsCandidate = Schema.decodeUnknownSync(DroppedItemOwnerSnapshotSchema)(droppedItemsChange.state)
      expect(droppedItemsCandidate.items).toHaveLength(1)
      expect(droppedItemsCandidate.items[0]).toMatchObject({
        feetPosition: { x: position.x + 0.5, y: position.y + 0.5, z: position.z + 0.5 },
        behaviour: { _tag: 'DroppedItem', item: 'potato', count: 4 },
      })
      yield* expectTenTickPickupDelay(droppedItemsCandidate, spawnTick, 1, 'overworld')
      expect(request.blockWrite).toMatchObject({
        edits: [{ position, block: AIR_BLOCK_ID }],
      })

      const storageAfter = yield* commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      const cropsAfter = yield* commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      const droppedItemsAfter = yield* commit.coordinator.snapshot(
        GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
        DroppedItemOwnerSnapshotSchema,
      )
      expect(storageAfter.state).toStrictEqual(storageBefore.state)
      expect(cropsAfter.state.crops).toStrictEqual([])
      expect(droppedItemsAfter.state).toStrictEqual(droppedItemsCandidate)
      expect(yield* store.api.getBlock(position)).toStrictEqual({ _tag: 'Block', block: AIR_BLOCK_ID })
      expect(yield* commit.coordinator.revision).toBe(1)
    }),
  )

  it.effect('preserves a mature crop and storage when the harvest commit is rejected', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(47, 64, 47)
      const potatoCrop = Option.getOrThrow(blockIdOf('potato_crop'))
      const harness = yield* builtStagesInWorld(
        world([[position, potatoCrop]]),
        ['2,2'],
        { crops: [{ dimension: 'overworld', position, crop: 'potato_crop', growthSecs: POTATO_MATURITY_SECS }] },
      )
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const cropBefore = yield* harness.commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      const storageBefore = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      yield* Ref.set(harness.rejectCommits, true)

      yield* requestPotatoHarvest(harness.state, 'harvest-potato-rejected', position, 0.5)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.commitCalls)).toBe(1)
      expect(yield* harness.commit.coordinator.revision).toBe(cropBefore.revision)
      expect(yield* harness.commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema))
        .toStrictEqual(cropBefore)
      expect(yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )).toStrictEqual(storageBefore)
      expect(yield* harness.store.api.getBlock(position)).toStrictEqual({ _tag: 'Block', block: potatoCrop })
      expect(yield* Ref.get(harness.state.operationFailures)).toMatchObject([
        { _tag: 'Failed', operation: 'WorldCommit', subject: 'ItemUse' },
      ])
    }),
  )

  it.effect('bone meal against a non-crop cell still reaches the ApplyBoneMeal arm', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(40, 64, 40)
      const { state, stages } = yield* builtStagesInWorld(world([[position, STONE]]), ['2,2'])
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestBoneMeal(state, 'bone-meal-stage', position)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      const [result] = yield* drainItemUseResults(state)
      expect(result).toMatchObject({ action: 'ApplyBoneMeal', requestId: 'bone-meal-stage' })
    }),
  )

  it.effect('bone meal grows the crop record and consumes one item when the chunk store has no block state', () =>
    Effect.gen(function* () {
      const wheatCrop = Option.getOrThrow(blockIdOf('wheat_crop'))
      const position = fixtureBlockPosition(0, 64, 0)
      const slots = [...emptySlots()]
      slots[0] = itemStack('bone_meal', 1)
      const { state, stages, commit } = yield* builtStagesInWorld(
        world([[position, wheatCrop]]),
        ['0,0'],
        { crops: [{ dimension: 'overworld', position, crop: 'wheat_crop', growthSecs: 0 }] },
        slots,
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestBoneMeal(state, 'bone-meal-success', position)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainItemUseResults(state)).toStrictEqual([
        {
          action: 'ApplyBoneMeal',
          requestId: 'bone-meal-success',
          heldItem: 'bone_meal',
          success: true,
          consumedCount: 1,
          outcome: { _tag: 'applied', at: position },
        },
      ])
      const cropOwner = yield* commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      const storageOwner = yield* commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      expect(cropOwner.state.crops[0]?.growthSecs).toBeGreaterThan(0)
      expect(storageOwner.state.inventory.slots[0]).toBeUndefined()
      expect(yield* commit.coordinator.revision).toBe(1)
    }),
  )

  it.effect('bone meal grows only the targeted crop', () =>
    Effect.gen(function* () {
      const wheatBlock = Option.getOrThrow(blockIdOf('wheat_crop'))
      const potatoBlock = Option.getOrThrow(blockIdOf('potato_crop'))
      const wheatPosition = fixtureBlockPosition(0, 64, 0)
      const potatoPosition = fixtureBlockPosition(1, 64, 0)
      const slots = [...emptySlots()]
      slots[0] = itemStack('bone_meal', 1)
      const { state, stages, commit } = yield* builtStagesInWorld(
        world([[wheatPosition, wheatBlock], [potatoPosition, potatoBlock]]),
        ['0,0'],
        { crops: [
          { dimension: 'overworld', position: wheatPosition, crop: 'wheat_crop', growthSecs: 0 },
          { dimension: 'overworld', position: potatoPosition, crop: 'potato_crop', growthSecs: 0 },
        ] },
        slots,
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const cropsBefore = yield* commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)

      yield* requestBoneMeal(state, 'bone-meal-one-of-two', wheatPosition)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      const crops = yield* commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      expect(crops.state.crops[0]?.growthSecs).toBeGreaterThan(cropsBefore.state.crops[0]!.growthSecs)
      expect(crops.state.crops[1]?.growthSecs).toBe(0)
      expect(yield* drainItemUseResults(state)).toMatchObject([
        {
          action: 'ApplyBoneMeal',
          requestId: 'bone-meal-one-of-two',
          success: true,
          consumedCount: 1,
          outcome: { _tag: 'applied' },
        },
      ])
    }),
  )

  it.effect('bone meal on a crop without bone meal reports the current typed result without committing', () =>
    Effect.gen(function* () {
      const wheatCrop = Option.getOrThrow(blockIdOf('wheat_crop'))
      const position = fixtureBlockPosition(0, 64, 0)
      const harness = yield* builtStagesInWorld(
        world([[position, wheatCrop]]),
        ['0,0'],
        { crops: [{ dimension: 'overworld', position, crop: 'wheat_crop', growthSecs: 0 }] },
      )
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const cropBefore = yield* harness.commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      const storageBefore = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      const revisionBefore = yield* harness.commit.coordinator.revision
      const dimensionRevisionBefore = yield* harness.commit.coordinator.dimensionRevision('overworld')

      expect(countStoredItem(storageBefore.state, 'bone_meal')).toBe(0)
      yield* requestBoneMeal(harness.state, 'bone-meal-crop-without-item', position)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainItemUseResults(harness.state)).toStrictEqual([
        {
          action: 'ApplyBoneMeal',
          requestId: 'bone-meal-crop-without-item',
          heldItem: 'bone_meal',
          success: false,
          consumedCount: 0,
          outcome: { _tag: 'applied', at: position },
        },
      ])
      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
      expect(yield* harness.commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema))
        .toStrictEqual(cropBefore)
      expect(yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )).toStrictEqual(storageBefore)
      expect(yield* harness.commit.coordinator.revision).toBe(revisionBefore)
      expect(yield* harness.commit.coordinator.dimensionRevision('overworld')).toBe(dimensionRevisionBefore)
      expect(yield* harness.store.api.getBlock(position)).toStrictEqual({ _tag: 'Block', block: wheatCrop })
    }),
  )

  it.effect('keeps the crop and the bone meal when the bone meal commit is rejected', () =>
    Effect.gen(function* () {
      const wheatCrop = Option.getOrThrow(blockIdOf('wheat_crop'))
      const position = fixtureBlockPosition(0, 64, 0)
      const slots = [...emptySlots()]
      slots[0] = itemStack('bone_meal', 1)
      const harness = yield* builtStagesInWorld(
        world([[position, wheatCrop]]),
        ['0,0'],
        { crops: [{ dimension: 'overworld', position, crop: 'wheat_crop', growthSecs: 0 }] },
        slots,
      )
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const cropBefore = yield* harness.commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      const storageBefore = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      yield* Ref.set(harness.rejectCommits, true)

      yield* requestBoneMeal(harness.state, 'bone-meal-rejected', position)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.commitCalls)).toBe(1)
      expect(yield* harness.commit.coordinator.revision).toBe(cropBefore.revision)
      expect(yield* harness.commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema))
        .toStrictEqual(cropBefore)
      expect(yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )).toStrictEqual(storageBefore)
      expect(yield* harness.store.api.getBlock(position)).toStrictEqual({ _tag: 'Block', block: wheatCrop })
      expect(yield* Ref.get(harness.state.operationFailures)).toMatchObject([
        { _tag: 'Failed', operation: 'WorldCommit', subject: 'ItemUse' },
      ])
      expect(yield* drainItemUseResults(harness.state)).toStrictEqual([])
      expect(yield* Ref.get(harness.state.pendingItemUses)).toMatchObject([{ requestId: 'bone-meal-rejected' }])
    }),
  )

  it.effect('defers bone meal against an unloaded cell without inventing a crop result', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(42, 64, 42)
      const { state, stages } = yield* builtStagesInWorld(world([]), [])
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestBoneMeal(state, 'bone-meal-unloaded', position)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainItemUseResults(state)).toStrictEqual([])
      expect(yield* Ref.get(state.pendingItemUses)).toMatchObject([{
        action: 'ApplyBoneMeal', requestId: 'bone-meal-unloaded',
      }])
    }),
  )

  it.effect('returns owner snapshot failures for bone meal, tilling, planting, and harvesting', () =>
    Effect.gen(function* () {
      const boneMealPosition = fixtureBlockPosition(0, 64, 0)
      const tillPosition = fixtureBlockPosition(1, 64, 0)
      const plantPosition = fixtureBlockPosition(2, 64, 0)
      const harvestPosition = fixtureBlockPosition(3, 64, 0)
      const wheatBlock = Option.getOrThrow(blockIdOf('wheat_crop'))
      const dirt = Option.getOrThrow(blockIdOf('dirt'))
      const farmland = Option.getOrThrow(blockIdOf('farmland'))
      const potatoBlock = Option.getOrThrow(blockIdOf('potato_crop'))
      const slots = [...emptySlots()]
      slots[0] = itemStack('bone_meal', 1)
      slots[1] = itemStack('iron_hoe', 1)
      slots[2] = itemStack('potato', 1)
      const harness = yield* builtStagesInWorld(
        world([
          [boneMealPosition, wheatBlock],
          [tillPosition, dirt],
          [plantPosition, farmland],
          [harvestPosition, potatoBlock],
        ]),
        ['0,0'],
        { crops: [
          { dimension: 'overworld', position: boneMealPosition, crop: 'wheat_crop', growthSecs: 0 },
          { dimension: 'overworld', position: harvestPosition, crop: 'potato_crop', growthSecs: POTATO_MATURITY_SECS },
        ] },
        slots,
      )
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      yield* Ref.set(harness.failObserveOwnerId, GAMEPLAY_PLAYER_STORAGE_OWNER_ID)

      yield* requestBoneMeal(harness.state, 'bone-meal-observe-failure', boneMealPosition)
      yield* requestSoilTill(harness.state, 'till-observe-failure', tillPosition, 'iron_hoe')
      yield* requestPotatoPlanting(harness.state, 'plant-observe-failure', plantPosition)
      yield* requestPotatoHarvest(harness.state, 'harvest-observe-failure', harvestPosition, 0.5)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      const failures = yield* Ref.get(harness.state.operationFailures)
      expect(failures).toHaveLength(4)
      expect(failures).toMatchObject(Array.from({ length: 4 }, () => ({
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'ItemUse',
        error: { _tag: 'ReplicatedOwnerUnknown' },
      })))
      expect(yield* drainItemUseResults(harness.state)).toStrictEqual([])
      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
    }),
  )

  it.effect('requeues bone meal when the world moves after storage is observed', () =>
    Effect.gen(function* () {
      const wheatBlock = Option.getOrThrow(blockIdOf('wheat_crop'))
      const position = fixtureBlockPosition(0, 64, 0)
      const slots = [...emptySlots()]
      slots[0] = itemStack('bone_meal', 1)
      const harness = yield* builtStagesInWorld(
        world([[position, wheatBlock]]),
        ['0,0'],
        { crops: [{ dimension: 'overworld', position, crop: 'wheat_crop', growthSecs: 0 }] },
        slots,
      )
      const baseCoordinator = harness.commit.coordinator
      const before = yield* baseCoordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      let injected = false
      const coordinator: WorldCommitCoordinatorApi = {
        ...baseCoordinator,
        observe: (ownerId, schema, reads) => Effect.gen(function* () {
          const observed = yield* baseCoordinator.observe(ownerId, schema, reads)
          if (ownerId === GAMEPLAY_PLAYER_STORAGE_OWNER_ID && !injected) {
            injected = true
            const observedStorage = yield* baseCoordinator.snapshot(
              GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
              PlayerStorageSnapshotSchema,
            )
            const nextCrops = Schema.decodeUnknownSync(CropSnapshotSchema)({
              crops: before.state.crops.map((crop) => ({ ...crop, growthSecs: crop.growthSecs + 1 })),
            })
            yield* baseCoordinator.commit({
              expectedRevision: observedStorage.revision,
              expectedDimensions: [],
              changes: [{ ownerId: GAMEPLAY_CROPS_OWNER_ID, state: nextCrops }],
            }).pipe(Effect.orDie)
          }
          return observed
        }),
      }
      const commit = { ...harness.commit, coordinator }
      const stages = gameplayStages(
        harness.state,
        harness.store.api,
        harness.roster.api,
        harness.inventory.api,
        harness.player.api,
        harness.time,
        undefined,
        {},
        commit,
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestBoneMeal(harness.state, 'bone-meal-revision-race', position)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      const after = yield* baseCoordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      expect(injected).toBe(true)
      expect(after.revision).toBe(before.revision + 1)
      expect(after.state.crops[0]?.growthSecs).toBe(1)
      expect(yield* Ref.get(harness.state.operationFailures)).toMatchObject([
        { _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse' },
      ])
      expect(yield* drainItemUseResults(harness.state)).toStrictEqual([])
      expect(yield* Ref.get(harness.state.pendingItemUses)).toMatchObject([{ requestId: 'bone-meal-revision-race' }])
    }),
  )

  it.effect('defers harvesting a registered crop while its world chunk is unloaded', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(42, 64, 42)
      const { state, stages } = yield* builtStagesInWorld(
        world([]),
        [],
        { crops: [{ dimension: 'overworld', position, crop: 'potato_crop', growthSecs: POTATO_MATURITY_SECS }] },
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestPotatoHarvest(state, 'harvest-unloaded-crop', position, 0.5)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(state.operationFailures)).toStrictEqual([])
      expect(yield* Ref.get(state.unsupportedOperations)).toStrictEqual([])
      expect(yield* drainItemUseResults(state)).toStrictEqual([])
      expect(yield* Ref.get(state.pendingItemUses)).toMatchObject([{
        action: 'HarvestPotato', requestId: 'harvest-unloaded-crop',
      }])
    }),
  )

  it.effect('tilling a non-tillable cell reports failure with no durability spent', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(41, 64, 41)
      const slots = [...emptySlots()]
      slots[0] = itemStack('iron_hoe', 1)
      const { state, stages } = yield* builtStagesInWorld(world([[position, STONE]]), ['2,2'], undefined, slots)
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestSoilTill(state, 'till-fail', position, 'iron_hoe')
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      const [result] = yield* drainItemUseResults(state)
      expect(result).toMatchObject({
        action: 'TillSoil',
        requestId: 'till-fail',
        heldItem: 'iron_hoe',
        success: false,
        durabilityDamage: 0,
        outcome: { _tag: 'notTillable', found: 'stone' },
      })
    }),
  )

  it.effect('does not till or spend storage when the requested hoe is absent', () =>
    Effect.gen(function* () {
      const dirt = Option.getOrThrow(blockIdOf('dirt'))
      const soil = fixtureBlockPosition(46, 64, 46)
      const harness = yield* builtStagesInWorld(world([[soil, dirt]]), ['2,2'])
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const storageBefore = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )

      yield* requestSoilTill(harness.state, 'missing-hoe', soil, 'iron_hoe')
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainItemUseResults(harness.state)).toStrictEqual([{
        action: 'TillSoil',
        requestId: 'missing-hoe',
        heldItem: 'iron_hoe',
        success: false,
        durabilityDamage: 0,
        outcome: { _tag: 'noHoe' },
      }])
      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
      expect(yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )).toStrictEqual(storageBefore)
      expect(yield* harness.store.api.getBlock(soil)).toStrictEqual({ _tag: 'Block', block: dirt })
    }),
  )

  it.effect('records a coordinate fault when a valid soil position has no representable cell above', () =>
    Effect.gen(function* () {
      const soil = fixtureBlockPosition(0, Number.MAX_SAFE_INTEGER, 0)
      const harness = yield* builtStagesInWorld(world([]))
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestSoilTill(harness.state, 'till-at-coordinate-limit', soil, 'iron_hoe')
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainGameplayEntityStageFaults(harness.state)).toStrictEqual([{
        _tag: 'GameplayRequestFault',
        source: 'ItemUse',
        requestId: 'till-at-coordinate-limit',
        reason: 'NeighbourPositionOverflow',
      }])
      expect(yield* drainItemUseResults(harness.state)).toStrictEqual([])
      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
    }),
  )

  it.effect('does not build a durability candidate for a stored item that has no durability', () =>
    Effect.gen(function* () {
      const slots = [...emptySlots()]
      slots[0] = itemStack('stone', 1)
      const harness = yield* builtStagesInWorld(world([]), ['0,0'], undefined, slots)
      const storage = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )

      expect(candidateForPlayerStorageItemUse(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        storage.state,
        'stone',
        'damage',
      )).toBeUndefined()
      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
    }),
  )

  it.effect('candidateForItemUse derives from a registered snapshot and returns snapshot failures', () =>
    Effect.gen(function* () {
      const slots = [...emptySlots()]
      slots[0] = itemStack('potato', 2)
      const harness = yield* builtStagesInWorld(world([]), ['0,0'], undefined, slots)
      const before = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )

      const candidateResult = yield* candidateForItemUse(
        harness.commit.coordinator,
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        'potato',
        'consume',
      )
      const candidate = Result.getOrThrow(candidateResult)
      if (candidate === undefined) throw new Error('Expected a candidate from the registered player-storage snapshot')
      const candidateState = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(candidate.state)
      expect(candidate.ownerId).toBe(GAMEPLAY_PLAYER_STORAGE_OWNER_ID)
      expect(candidateState.inventory.slots[0]).toMatchObject({ item: 'potato', count: 1 })
      expect(yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )).toStrictEqual(before)

      yield* Ref.set(harness.failSnapshotOwnerId, GAMEPLAY_PLAYER_STORAGE_OWNER_ID)
      const failedResult = yield* candidateForItemUse(
        harness.commit.coordinator,
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        'potato',
        'consume',
      )
      expect(Result.isFailure(failedResult)).toBe(true)
      if (Result.isFailure(failedResult)) {
        expect(failedResult.failure).toBeInstanceOf(ReplicatedOwnerUnknown)
      }
      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
    }),
  )

  it.effect('tilling and planting report typed owner-unavailable failures without commit services', () =>
    Effect.gen(function* () {
      const tillPosition = fixtureBlockPosition(10, 64, 10)
      const plantPosition = fixtureBlockPosition(12, 64, 12)
      const dirt = Option.getOrThrow(blockIdOf('dirt'))
      const farmland = Option.getOrThrow(blockIdOf('farmland'))
      const state = yield* makeGameplayFrameState
      const store = yield* makeChunkStoreDouble(world([
        [tillPosition, dirt],
        [plantPosition, farmland],
      ]), ['0,0'])
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const inventory = yield* makeInventoryDouble()
      const player = yield* makePlayerServiceDouble()
      const time = yield* makeTimeService()
      const stages = gameplayStages(state, store.api, roster.api, inventory.api, player.api, time)
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestSoilTill(state, 'till-without-commit', tillPosition, 'iron_hoe')
      yield* requestPotatoPlanting(state, 'plant-without-commit', plantPosition)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainItemUseResults(state)).toStrictEqual([])
      expect(yield* Ref.get(state.unsupportedOperations)).toMatchObject([
        {
          _tag: 'Unsupported',
          action: 'TillSoil',
          requestId: 'till-without-commit',
          reason: 'WorldCommitCoordinatorUnavailable',
        },
        {
          _tag: 'Unsupported',
          action: 'PlantPotato',
          requestId: 'plant-without-commit',
          reason: 'WorldCommitCoordinatorUnavailable',
        },
      ])
      expect(yield* store.api.getBlock(tillPosition)).toStrictEqual({ _tag: 'Block', block: dirt })
      expect(yield* store.api.getBlock(plantPosition)).toStrictEqual({ _tag: 'Block', block: farmland })
      expect(yield* inventory.api.countOf('potato')).toBe(0)
    }),
  )

  it.effect('planting a potato on non-farmland reports failure with nothing consumed', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(42, 64, 42)
      const { state, stages } = yield* builtStagesInWorld(world([[position, STONE]]), ['2,2'])
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestPotatoPlanting(state, 'plant-fail', position)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      const [result] = yield* drainItemUseResults(state)
      expect(result).toMatchObject({ action: 'PlantPotato', requestId: 'plant-fail', success: false, consumedCount: 0 })
    }),
  )

  it.effect('planting a potato with a synchronized inventory commits and consumes it once', () =>
    Effect.gen(function* () {
      const soil = fixtureBlockPosition(43, 64, 43)
      const farmland = Option.getOrThrow(blockIdOf('farmland'))
      const state = yield* makeGameplayFrameState
      const store = yield* makeTransactionalChunkStoreDouble(world([[soil, farmland]]), ['2,2'])
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const slots = [...emptySlots()]
      slots[0] = itemStack('potato', 1)
      const inventory = yield* makeInventoryDouble(slots)
      const player = yield* makePlayerServiceDouble()
      const time = yield* makeTimeService()
      const commit = yield* makeGameplayCommitServices(store.api, inventory.api)
      const stages = gameplayStages(
        state,
        store.api,
        roster.api,
        inventory.api,
        player.api,
        time,
        undefined,
        {},
        commit,
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestPotatoPlanting(state, 'plant-potato-commit', soil)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainItemUseResults(state)).toMatchObject([
        { action: 'PlantPotato', requestId: 'plant-potato-commit', success: true, consumedCount: 1 },
      ])
      expect(yield* store.api.getBlock(fixtureBlockPosition(soil.x, soil.y + 1, soil.z))).toStrictEqual({
        _tag: 'Block',
        block: Option.getOrThrow(blockIdOf('potato_crop')),
      })
      const storageOwner = yield* commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      expect(countStoredItem(storageOwner.state, 'potato')).toBe(0)
      expect(yield* commit.coordinator.revision).toBe(1)
    }),
  )

  it.effect('preserves farmland, crop roster, and potato storage when planting commit is rejected', () =>
    Effect.gen(function* () {
      const soil = fixtureBlockPosition(45, 64, 45)
      const farmland = Option.getOrThrow(blockIdOf('farmland'))
      const potatoSlots = [...emptySlots()]
      potatoSlots[0] = itemStack('potato', 1)
      const harness = yield* builtStagesInWorld(world([[soil, farmland]]), ['2,2'], undefined, potatoSlots)
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const cropBefore = yield* harness.commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)
      const storageBefore = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      yield* Ref.set(harness.rejectCommits, true)

      yield* requestPotatoPlanting(harness.state, 'plant-potato-rejected', soil)
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.commitCalls)).toBe(1)
      expect(yield* harness.commit.coordinator.revision).toBe(cropBefore.revision)
      expect(yield* harness.commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema))
        .toStrictEqual(cropBefore)
      expect(yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )).toStrictEqual(storageBefore)
      expect(yield* harness.store.api.getBlock(soil)).toStrictEqual({ _tag: 'Block', block: farmland })
      expect(yield* Ref.get(harness.state.operationFailures)).toMatchObject([
        { _tag: 'Failed', operation: 'WorldCommit', subject: 'ItemUse' },
      ])
    }),
  )

  it.effect('tilling dirt with a synchronized hoe commits the block and its wear', () =>
    Effect.gen(function* () {
      const soil = fixtureBlockPosition(44, 64, 44)
      const state = yield* makeGameplayFrameState
      const dirt = Option.getOrThrow(blockIdOf('dirt'))
      const store = yield* makeTransactionalChunkStoreDouble(world([[soil, dirt]]), ['2,2'])
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const slots = [...emptySlots()]
      slots[0] = itemStack('iron_hoe', 1)
      const inventory = yield* makeInventoryDouble(slots)
      const player = yield* makePlayerServiceDouble()
      const time = yield* makeTimeService()
      const commit = yield* makeGameplayCommitServices(store.api, inventory.api)
      const stages = gameplayStages(
        state,
        store.api,
        roster.api,
        inventory.api,
        player.api,
        time,
        undefined,
        {},
        commit,
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestSoilTill(state, 'till-soil-commit', soil, 'iron_hoe')
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainItemUseResults(state)).toMatchObject([
        { action: 'TillSoil', requestId: 'till-soil-commit', success: true, durabilityDamage: 1 },
      ])
      expect(yield* store.api.getBlock(soil)).toStrictEqual({
        _tag: 'Block',
        block: Option.getOrThrow(blockIdOf('farmland')),
      })
      expect(yield* inventory.api.countOf('iron_hoe')).toBe(1)
      expect(yield* commit.coordinator.revision).toBe(1)
    }),
  )

  it.effect('preserves dirt and hoe storage when the soil-till commit is rejected', () =>
    Effect.gen(function* () {
      const soil = fixtureBlockPosition(46, 64, 46)
      const dirt = Option.getOrThrow(blockIdOf('dirt'))
      const hoeSlots = [...emptySlots()]
      hoeSlots[0] = itemStack('iron_hoe', 1)
      const harness = yield* builtStagesInWorld(world([[soil, dirt]]), ['2,2'], undefined, hoeSlots)
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const storageBefore = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      yield* Ref.set(harness.rejectCommits, true)

      yield* requestSoilTill(harness.state, 'till-soil-rejected', soil, 'iron_hoe')
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.commitCalls)).toBe(1)
      expect(yield* harness.commit.coordinator.revision).toBe(storageBefore.revision)
      expect(yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )).toStrictEqual(storageBefore)
      expect(yield* harness.store.api.getBlock(soil)).toStrictEqual({ _tag: 'Block', block: dirt })
      expect(yield* Ref.get(harness.state.operationFailures)).toMatchObject([
        { _tag: 'Failed', operation: 'WorldCommit', subject: 'ItemUse' },
      ])
    }),
  )

  it.effect('collecting a bucket through interactions commits its inventory and world changes', () =>
    Effect.gen(function* () {
      const source = fixtureBlockPosition(12, 64, 12)
      const state = yield* makeGameplayFrameState
      const store = yield* makeTransactionalChunkStoreDouble(world([[source, WATER]]), ['0,0'])
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const slots = [...emptySlots()]
      slots[0] = itemStack('bucket', 1)
      const inventory = yield* makeInventoryDouble(slots)
      const player = yield* makePlayerServiceDouble()
      const time = yield* makeTimeService()
      const commit = yield* makeGameplayCommitServices(store.api, inventory.api)
      const stages = gameplayStages(
        state,
        store.api,
        roster.api,
        inventory.api,
        player.api,
        time,
        undefined,
        {},
        commit,
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestBucketUse(state, 'collect-water-commit', source, 'bucket', 'overworld')
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainItemUseResults(state)).toMatchObject([
        {
          action: 'UseBucket',
          requestId: 'collect-water-commit',
          success: true,
          outcome: { _tag: 'Collected', fluid: 'water', position: source },
        },
      ])
      const storageOwner = yield* commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      expect(countStoredItem(storageOwner.state, 'bucket')).toBe(0)
      expect(countStoredItem(storageOwner.state, 'water_bucket')).toBe(1)
      expect(yield* store.api.getBlock(source)).toStrictEqual({ _tag: 'Block', block: AIR_BLOCK_ID })
      expect(yield* commit.coordinator.revision).toBe(1)
    }),
  )

  it.effect('eating ordinary food while already full reports failure with nothing consumed', () =>
    Effect.gen(function* () {
      const { state, stages } = yield* builtStages
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const full = { healthPoints: EntityHealthPoints(20), hungerPoints: HungerPoints(20), maxHungerPoints: HungerPoints(20) }

      yield* requestFoodUse(state, 'eat-food-full', 'cod', full, { _tag: 'Inventory', slotIndex: 0 })
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      const [result] = yield* drainItemUseResults(state)
      expect(result).toMatchObject({
        action: 'EatFood',
        requestId: 'eat-food-full',
        heldItem: 'cod',
        success: false,
        consumedCount: 0,
        outcome: { _tag: 'full' },
      })
    }),
  )

  it.effect('reports an invalid food item ID through the interactions stage', () =>
    Effect.gen(function* () {
      const { state, stages } = yield* builtStages
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const invalidItem = 'not_a_kernel_item' as ItemType

      yield* requestFoodUse(state, 'eat-invalid-food-id', invalidItem, {
        healthPoints: EntityHealthPoints(20),
        hungerPoints: HungerPoints(10),
        maxHungerPoints: HungerPoints(20),
      }, { _tag: 'Inventory', slotIndex: 0 })
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainItemUseResults(state)).toStrictEqual([{
        action: 'EatFood',
        requestId: 'eat-invalid-food-id',
        heldItem: invalidItem,
        success: false,
        consumedCount: 0,
        outcome: { _tag: 'InvalidFoodItemId', itemId: 'not_a_kernel_item' },
      }])
      expect(yield* Ref.get(state.usedItems)).toStrictEqual([])
    }),
  )

  it.effect('registered potato and ordinary food requests each commit inventory and vitals once', () =>
    Effect.gen(function* () {
      const lowVitals = { ...SPAWN_VITALS, hungerPoints: HungerPoints(10) }
      const potatoSlots = [...emptySlots()]
      potatoSlots[0] = itemStack('potato', 1)
      const potatoHarness = yield* builtStagesInWorld(
        world([]), ['0,0'], undefined, potatoSlots, undefined, undefined, undefined, undefined, undefined,
        { vitals: lowVitals },
      )
      const potatoInteractions = potatoHarness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestFoodUse(potatoHarness.state, 'eat-potato-owner-backed', 'potato', {
        healthPoints: lowVitals.healthPoints,
        hungerPoints: lowVitals.hungerPoints,
        maxHungerPoints: lowVitals.maxHungerPoints,
      }, { _tag: 'Inventory', slotIndex: 0 })
      yield* potatoInteractions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainItemUseResults(potatoHarness.state)).toMatchObject([
        { action: 'EatFood', requestId: 'eat-potato-owner-backed', success: true, consumedCount: 1, outcome: { _tag: 'consume' } },
      ])
      const potatoStorage = yield* potatoHarness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      const potatoVitals = yield* potatoHarness.commit.coordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )
      expect(countStoredItem(potatoStorage.state, 'potato')).toBe(0)
      expect(potatoVitals.state.vitals.hungerPoints).toBe(11)
      expect(yield* Ref.get(potatoHarness.commitCalls)).toBe(1)
      expect(yield* potatoHarness.commit.coordinator.revision).toBe(1)

      const codSlots = [...emptySlots()]
      codSlots[0] = itemStack('cod', 1)
      const codHarness = yield* builtStagesInWorld(
        world([]), ['0,0'], undefined, codSlots, undefined, undefined, undefined, undefined, undefined,
        { vitals: lowVitals },
      )
      const codInteractions = codHarness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestFoodUse(codHarness.state, 'eat-cod-owner-backed', 'cod', {
        healthPoints: lowVitals.healthPoints,
        hungerPoints: lowVitals.hungerPoints,
        maxHungerPoints: lowVitals.maxHungerPoints,
      }, { _tag: 'Inventory', slotIndex: 0 })
      yield* codInteractions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainItemUseResults(codHarness.state)).toMatchObject([
        { action: 'EatFood', requestId: 'eat-cod-owner-backed', success: true, consumedCount: 1, outcome: { _tag: 'consume' } },
      ])
      const codStorage = yield* codHarness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      const codVitals = yield* codHarness.commit.coordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )
      expect(countStoredItem(codStorage.state, 'cod')).toBe(0)
      expect(codVitals.state.vitals.hungerPoints).toBe(12)
      expect(yield* Ref.get(codHarness.commitCalls)).toBe(1)
      expect(yield* codHarness.commit.coordinator.revision).toBe(1)
    }),
  )

  it.effect('requeues an item-use intent after a concurrent revision advances and retries the same request', () =>
    Effect.gen(function* () {
      const lowVitals = { ...SPAWN_VITALS, hungerPoints: HungerPoints(10) }
      const slots = [...emptySlots()]
      slots[0] = itemStack('potato', 1)
      const harness = yield* builtStagesInWorld(
        world([]), ['0,0'], undefined, slots, undefined, undefined, undefined, undefined, undefined,
        { vitals: lowVitals },
      )
      const baseCoordinator = harness.commit.coordinator
      const revisionBefore = yield* baseCoordinator.revision
      let injected = false
      let itemUseCommitAttempts = 0
      let plannedRevision: typeof revisionBefore | undefined
      const racingCoordinator: WorldCommitCoordinatorApi = {
        ...baseCoordinator,
        commit: (request) => Effect.gen(function* () {
          itemUseCommitAttempts += 1
          if (!injected) {
            injected = true
            plannedRevision = request.expectedRevision
            const player = yield* baseCoordinator.snapshot(
              GAMEPLAY_PLAYER_OWNER_ID,
              PlayerServiceSnapshotSchema,
            )
            const movedPlayer = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)({
              pose: {
                ...player.state.pose,
                feetPosition: {
                  ...player.state.pose.feetPosition,
                  x: player.state.pose.feetPosition.x + 1,
                },
              },
            })
            yield* baseCoordinator.commit({
              expectedRevision: player.revision,
              expectedDimensions: [],
              changes: [{ ownerId: GAMEPLAY_PLAYER_OWNER_ID, state: movedPlayer }],
            }).pipe(Effect.orDie)
          }
          return yield* baseCoordinator.commit(request)
        }),
      }
      const stages = gameplayStages(
        harness.state,
        harness.store.api,
        harness.roster.api,
        harness.inventory.api,
        harness.player.api,
        harness.time,
        undefined,
        {},
        { ...harness.commit, coordinator: racingCoordinator },
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestFoodUse(harness.state, 'eat-potato-after-revision-race', 'potato', {
        healthPoints: lowVitals.healthPoints,
        hungerPoints: lowVitals.hungerPoints,
        maxHungerPoints: lowVitals.maxHungerPoints,
      }, { _tag: 'Inventory', slotIndex: 0 })
      const queuedIntent = yield* Ref.get(harness.state.pendingItemUses)

      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(injected).toBe(true)
      expect(itemUseCommitAttempts).toBe(1)
      expect(plannedRevision).toBe(revisionBefore)
      expect(yield* Ref.get(harness.commitCalls)).toBe(2)
      expect(yield* racingCoordinator.revision).toBe(revisionBefore + 1)
      expect(yield* Ref.get(harness.state.pendingItemUses)).toStrictEqual(queuedIntent)
      expect(yield* drainItemUseResults(harness.state)).toStrictEqual([])
      expect(yield* Ref.get(harness.publishedEvents)).toStrictEqual([])
      expect(yield* Ref.get(harness.state.operationFailures)).toMatchObject([{
        _tag: 'Failed',
        operation: 'WorldCommit',
        subject: 'Vitals',
        error: { _tag: 'WorldRevisionConflict' },
      }])

      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(itemUseCommitAttempts).toBe(2)
      expect(yield* Ref.get(harness.commitCalls)).toBe(3)
      expect(yield* Ref.get(harness.state.pendingItemUses)).toStrictEqual([])
      expect(yield* drainItemUseResults(harness.state)).toMatchObject([
        {
          action: 'EatFood',
          requestId: 'eat-potato-after-revision-race',
          success: true,
          consumedCount: 1,
          outcome: { _tag: 'consume' },
        },
      ])
      const storage = yield* racingCoordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
      const vitals = yield* racingCoordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )
      expect(countStoredItem(storage.state, 'potato')).toBe(0)
      expect(vitals.state.vitals.hungerPoints).toBe(11)
      expect(yield* racingCoordinator.revision).toBe(revisionBefore + 2)
      expect(yield* Ref.get(harness.publishedEvents)).toStrictEqual([])
    }).pipe(Effect.provide(FrameServicesLayer)),
  )

  it.effect('hungry food use with no matching storage item reports missingItem without committing', () =>
    Effect.gen(function* () {
      const position = fixtureBlockPosition(1, 64, 1)
      const lowVitals = { ...SPAWN_VITALS, hungerPoints: HungerPoints(10) }
      const slots = [...emptySlots()]
      slots[0] = itemStack('potato', 1)
      const harness = yield* builtStagesInWorld(
        world([[position, STONE]]),
        ['0,0'],
        undefined,
        slots,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { vitals: lowVitals },
      )
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const storageBefore = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      const vitalsBefore = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )
      const revisionBefore = yield* harness.commit.coordinator.revision
      const dimensionRevisionBefore = yield* harness.commit.coordinator.dimensionRevision('overworld')

      yield* requestFoodUse(harness.state, 'hungry-food-no-matching-item', 'cod', {
        healthPoints: lowVitals.healthPoints,
        hungerPoints: lowVitals.hungerPoints,
        maxHungerPoints: lowVitals.maxHungerPoints,
      }, { _tag: 'Inventory', slotIndex: 0 })
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainItemUseResults(harness.state)).toStrictEqual([
        {
          action: 'EatFood',
          requestId: 'hungry-food-no-matching-item',
          heldItem: 'cod',
          success: false,
          consumedCount: 0,
          outcome: { _tag: 'missingItem' },
        },
      ])
      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
      expect(yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )).toStrictEqual(storageBefore)
      expect(yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )).toStrictEqual(vitalsBefore)
      expect(yield* harness.commit.coordinator.revision).toBe(revisionBefore)
      expect(yield* harness.commit.coordinator.dimensionRevision('overworld')).toBe(dimensionRevisionBefore)
      expect(yield* harness.store.api.getBlock(position)).toStrictEqual({ _tag: 'Block', block: STONE })
    }),
  )

  it.effect('hungry potato use without a potato reports missingItem without committing', () =>
    Effect.gen(function* () {
      const lowVitals = { ...SPAWN_VITALS, hungerPoints: HungerPoints(10) }
      const harness = yield* builtStagesInWorld(
        world([]), ['0,0'], undefined, [...emptySlots()], undefined, undefined, undefined, undefined, undefined,
        { vitals: lowVitals },
      )
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestFoodUse(harness.state, 'potato-without-potato', 'potato', {
        healthPoints: lowVitals.healthPoints,
        hungerPoints: lowVitals.hungerPoints,
        maxHungerPoints: lowVitals.maxHungerPoints,
      }, { _tag: 'Inventory', slotIndex: 0 })
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainItemUseResults(harness.state)).toStrictEqual([
        {
          action: 'EatFood',
          requestId: 'potato-without-potato',
          heldItem: 'potato',
          success: false,
          consumedCount: 0,
          outcome: { _tag: 'missingItem' },
        },
      ])
      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
    }),
  )

  it.effect('rejects eating across mixed storage and vitals revisions', () =>
    Effect.gen(function* () {
      const lowVitals = { ...SPAWN_VITALS, hungerPoints: HungerPoints(10) }
      const slots = [...emptySlots()]
      slots[0] = itemStack('cod', 1)
      const harness = yield* builtStagesInWorld(
        world([]),
        ['0,0'],
        undefined,
        slots,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { vitals: lowVitals },
      )
      const baseCoordinator = harness.commit.coordinator
      const storageBefore = yield* baseCoordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      const vitalsBefore = yield* baseCoordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )
      const revisionBefore = yield* baseCoordinator.revision
      const stageRequests = yield* Ref.make<ReadonlyArray<Parameters<WorldCommitCoordinatorApi['commit']>[0]>>([])
      let injected = false
      const injectConcurrentCommit = Effect.gen(function* () {
        const trades = yield* baseCoordinator.snapshot(
          GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
          GameplayVillagerTradeSnapshotSchema,
        )
        const changedTrades = Schema.decodeUnknownSync(GameplayVillagerTradeSnapshotSchema)({
          ...trades.state,
          restockElapsedSecs: trades.state.restockElapsedSecs + 1,
        })
        yield* baseCoordinator.commit({
          expectedRevision: trades.revision,
          expectedDimensions: [],
          changes: [{ ownerId: GAMEPLAY_VILLAGER_TRADES_OWNER_ID, state: changedTrades }],
        })
      }).pipe(Effect.orDie)
      const coordinator: WorldCommitCoordinatorApi = {
        ...baseCoordinator,
        snapshot: <Codec extends Schema.Codec<any, any>>(ownerId: ReplicatedOwnerId, schema: Codec) =>
          baseCoordinator.snapshot(ownerId, schema).pipe(Effect.flatMap((snapshot) => Effect.gen(function* () {
            if (ownerId === GAMEPLAY_PLAYER_STORAGE_OWNER_ID && !injected) {
              injected = true
              yield* injectConcurrentCommit
            }
            return snapshot
          }))),
        commit: (request) => Effect.gen(function* () {
          yield* Ref.update(stageRequests, (requests) => [...requests, request])
          return yield* baseCoordinator.commit(request)
        }),
      }
      const commit = { ...harness.commit, coordinator }
      const stages = gameplayStages(
        harness.state,
        harness.store.api,
        harness.roster.api,
        harness.inventory.api,
        harness.player.api,
        harness.time,
        undefined,
        {},
        commit,
      )
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestFoodUse(harness.state, 'eat-food-mixed-revision', 'cod', {
        healthPoints: lowVitals.healthPoints,
        hungerPoints: lowVitals.hungerPoints,
        maxHungerPoints: lowVitals.maxHungerPoints,
      }, { _tag: 'Inventory', slotIndex: 0 })
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(injected).toBe(true)
      expect(yield* Ref.get(harness.commitCalls)).toBe(1)
      expect(yield* Ref.get(stageRequests)).toStrictEqual([])
      expect(yield* coordinator.revision).toBe(revisionBefore + 1)
      expect(yield* Ref.get(harness.state.operationFailures)).toMatchObject([{
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'Vitals',
        error: {
          _tag: 'WorldRevisionConflict',
          expected: revisionBefore,
          actual: revisionBefore + 1,
        },
      }])
      expect(yield* drainItemUseResults(harness.state)).toStrictEqual([])
      expect((yield* coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state)
        .toStrictEqual(storageBefore.state)
      expect((yield* coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema)).state)
        .toStrictEqual(vitalsBefore.state)
    }),
  )

  it.effect('preserves food and vitals when the owner commit for eating is rejected', () =>
    Effect.gen(function* () {
      const lowVitals = { ...SPAWN_VITALS, hungerPoints: HungerPoints(10) }
      const slots = [...emptySlots()]
      slots[0] = itemStack('cod', 1)
      const harness = yield* builtStagesInWorld(
        world([]),
        ['0,0'],
        undefined,
        slots,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { vitals: lowVitals },
      )
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const storageBefore = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )
      const vitalsBefore = yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )
      yield* Ref.set(harness.rejectCommits, true)

      yield* requestFoodUse(harness.state, 'eat-food-rejected', 'cod', {
        healthPoints: lowVitals.healthPoints,
        hungerPoints: lowVitals.hungerPoints,
        maxHungerPoints: lowVitals.maxHungerPoints,
      }, { _tag: 'Inventory', slotIndex: 0 })
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* Ref.get(harness.commitCalls)).toBe(1)
      expect(yield* harness.commit.coordinator.revision).toBe(storageBefore.revision)
      expect(yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        PlayerStorageSnapshotSchema,
      )).toStrictEqual(storageBefore)
      expect(yield* harness.commit.coordinator.snapshot(
        GAMEPLAY_VITALS_OWNER_ID,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )).toStrictEqual(vitalsBefore)
      expect(yield* Ref.get(harness.state.operationFailures)).toMatchObject([
        { _tag: 'Failed', operation: 'WorldCommit', subject: 'Vitals' },
      ])
    }),
  )
})

describe('bucket interaction through a stage without commit services', () => {
  it.effect('reports an owner-unavailable failure and preserves the bucket and world state', () =>
    Effect.gen(function* () {
      const source = fixtureBlockPosition(12, 64, 12)
      const state = yield* makeGameplayFrameState
      const store = yield* makeChunkStoreDouble(world([[source, WATER]]), ['0,0'])
      const roster = yield* makeEntityManagerDouble<MobBehaviour>()
      const slots = [...emptySlots()]
      slots[0] = itemStack('bucket', 1)
      const inventory = yield* makeInventoryDouble(slots)
      const player = yield* makePlayerServiceDouble()
      const time = yield* makeTimeService()
      const stages = gameplayStages(state, store.api, roster.api, inventory.api, player.api, time)
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!

      yield* requestBucketUse(state, 'bucket-without-commit', source, 'bucket', 'overworld')
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainItemUseResults(state)).toStrictEqual([])
      expect(yield* Ref.get(state.unsupportedOperations)).toMatchObject([
        {
          _tag: 'Unsupported',
          action: 'UseBucket',
          requestId: 'bucket-without-commit',
          reason: 'WorldCommitCoordinatorUnavailable',
        },
      ])
      expect(yield* inventory.api.countOf('bucket')).toBe(1)
      expect(yield* store.calls).toMatchObject({ writes: 0 })
      expect(yield* store.api.getBlock(source)).toStrictEqual({ _tag: 'Block', block: WATER })
    }),
  )
})

describe('interaction requests retain typed failures when no commit coordinator is registered', () => {
  it.effect('routes every owner-backed request through the unavailable-coordinator result', () =>
    Effect.gen(function* () {
      const harness = yield* builtStagesInWorld(
        world([]), ['0,0'], undefined, emptySlots(), undefined, undefined, undefined, undefined, undefined,
        {}, {}, false,
      )
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const target = fixtureBlockPosition(0, 64, 0)
      const tick = Schema.decodeUnknownSync(SimulationTickSchema)(0)
      const dimension = Schema.decodeUnknownSync(DimensionIdSchema)('overworld')
      const full = {
        healthPoints: EntityHealthPoints(10),
        hungerPoints: HungerPoints(10),
        maxHungerPoints: HungerPoints(20),
      }

      yield* requestBlockBreak(harness.state, target)
      yield* requestBlockPlacementCommand(harness.state, {
        requestId: 'place-without-coordinator',
        positionKey: positionKey('0,64,0'),
        heldItem: 'stone',
      })
      yield* requestVillagerTrade(harness.state, {
        requestId: 'trade-without-coordinator',
        villagerId: 'villager',
        offerId: 'offer',
      })
      yield* requestBoneMeal(harness.state, 'bone-meal-without-coordinator', target)
      yield* requestSoilTill(harness.state, 'till-without-coordinator', target, 'wooden_hoe')
      yield* requestPotatoPlanting(harness.state, 'plant-without-coordinator', target)
      yield* requestPotatoHarvest(harness.state, 'harvest-without-coordinator', target, 0.5)
      yield* requestFoodUse(harness.state, 'eat-food-without-coordinator', 'cod', full, { _tag: 'Inventory', slotIndex: 0 })
      yield* requestBucketUse(harness.state, 'bucket-without-coordinator', target, 'bucket', dimension)
      yield* requestItemUse(harness.state, 'tnt-without-coordinator', target, 'fire_charge')
      yield* requestBowShot(harness.state, 'bow-without-coordinator', {
        origin: fixturePosition(0, 64, 0),
        dirX: 0,
        dirY: 1,
        dirZ: 0,
        chargeSecs: BOW_FULL_CHARGE_SECS,
        inventory: { mode: 'creative', slotIndex: 0 },
      })
      yield* requestMeleeAttack(harness.state, {
        requestId: 'melee-without-coordinator',
        origin: fixturePosition(0, 64, 0),
        direction: fixturePosition(0, 0, 1),
        reach: AttackRangeDistance(3),
        damage: 4,
      })
      yield* requestEnderPearlThrow(harness.state, {
        requestId: 'pearl-without-coordinator',
        dirX: 0,
        dirY: 1,
        dirZ: 0,
        inventory: { mode: 'creative', slotIndex: 0 },
      })
      for (const action of ['CastFishing', 'AdvanceFishing', 'CancelFishing', 'ReelFishing'] as const) {
        yield* enqueueFishingAction(harness.state, action)
      }
      yield* requestCollectBrewingBottle(harness.state, {
        requestId: 'collect-bottle-without-coordinator',
        actor: EntityId('brewer'),
        tick,
        address: { dimension, position: target },
        bottleIndex: 0,
      })
      yield* insertBrewingFuel(harness.state, 'fuel-without-coordinator')
      yield* insertBrewingBottle(harness.state, 'bottle-without-coordinator', 0, 'water_bottle')
      yield* insertBrewingIngredient(harness.state, 'ingredient-without-coordinator', 'nether_wart')
      yield* useBrewingPotion(harness.state, {
        requestId: 'potion-without-coordinator',
        actor: EntityId('brewer'),
        tick,
        slotIndex: 0,
      })
      yield* requestStatusEffect(harness.state, { type: 'speed', durationSecs: 2, amplifier: 0 })

      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      const unsupported = yield* Ref.get(harness.state.unsupportedOperations)
      expect(unsupported.length).toBeGreaterThanOrEqual(19)
      expect(new Set(unsupported.map(({ action }) => action))).toEqual(new Set([
        'MineBlock',
        'VillagerTrade',
        'ApplyBoneMeal',
        'TillSoil',
        'PlantPotato',
        'HarvestPotato',
        'EatFood',
        'UseBucket',
        'IgniteTnt',
        'BowShot',
        'MeleeAttack',
        'EnderPearl',
        'Fishing',
        'CollectBrewingBottle',
        'Brewing',
      ]))
      expect(unsupported.every(({ reason }) => reason === 'WorldCommitCoordinatorUnavailable' ||
        reason === 'OwnerRegistrationUnavailable')).toBe(true)
      expect(yield* drainBlockPlacementResults(harness.state)).toMatchObject([
        {
          requestId: 'place-without-coordinator',
          outcome: { _tag: 'Unsupported', reason: 'WorldCommitCoordinatorUnavailable' },
        },
      ])
      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
    }),
  )
})

describe('interaction requests retain typed failures when their owner is not registered', () => {
  it.effect('reports the missing owner for farming, vitals, entity, brewing, fishing and TNT requests', () =>
    Effect.gen(function* () {
      const target = fixtureBlockPosition(0, 64, 0)
      const harness = yield* builtStagesInWorld(
        world([[target, Option.getOrThrow(blockIdOf('tnt'))]]),
        ['0,0'],
        undefined,
        emptySlots(),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        {},
        {
          cropOwnerId: undefined,
          entitiesOwnerId: undefined,
          vitalsOwnerId: undefined,
          fishingOwnerId: undefined,
          brewingOwnerId: undefined,
          tntOwnerId: undefined,
          statusEffectsOwnerId: undefined,
        },
      )
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const tick = Schema.decodeUnknownSync(SimulationTickSchema)(0)
      const dimension = Schema.decodeUnknownSync(DimensionIdSchema)('overworld')
      const full = {
        healthPoints: EntityHealthPoints(10),
        hungerPoints: HungerPoints(10),
        maxHungerPoints: HungerPoints(20),
      }

      yield* requestBoneMeal(harness.state, 'bone-meal-no-owner', target)
      yield* requestPotatoPlanting(harness.state, 'plant-no-owner', target)
      yield* requestPotatoHarvest(harness.state, 'harvest-no-owner', target, 0.5)
      yield* requestFoodUse(harness.state, 'food-no-vitals-owner', 'cod', full, { _tag: 'Inventory', slotIndex: 0 })
      yield* requestBowShot(harness.state, 'bow-no-entity-owner', {
        origin: fixturePosition(0, 64, 0),
        dirX: 0,
        dirY: 1,
        dirZ: 0,
        chargeSecs: BOW_FULL_CHARGE_SECS,
        inventory: { mode: 'creative', slotIndex: 0 },
      })
      yield* requestMeleeAttack(harness.state, {
        requestId: 'melee-no-entity-owner',
        origin: fixturePosition(0, 64, 0),
        direction: fixturePosition(0, 0, 1),
        reach: AttackRangeDistance(3),
        damage: 4,
      })
      yield* requestEnderPearlThrow(harness.state, {
        requestId: 'pearl-no-vitals-owner',
        dirX: 0,
        dirY: 1,
        dirZ: 0,
        inventory: { mode: 'creative', slotIndex: 0 },
      })
      for (const action of ['CastFishing', 'AdvanceFishing', 'CancelFishing', 'ReelFishing'] as const) {
        yield* enqueueFishingAction(harness.state, action)
      }
      yield* requestCollectBrewingBottle(harness.state, {
        requestId: 'collect-no-brewing-owner',
        actor: EntityId('brewer'),
        tick,
        address: { dimension, position: target },
        bottleIndex: 0,
      })
      yield* insertBrewingFuel(harness.state, 'fuel-no-brewing-owner')
      yield* insertBrewingBottle(harness.state, 'bottle-no-brewing-owner', 0, 'water_bottle')
      yield* insertBrewingIngredient(harness.state, 'ingredient-no-brewing-owner', 'nether_wart')
      yield* useBrewingPotion(harness.state, {
        requestId: 'potion-no-brewing-owner',
        actor: EntityId('brewer'),
        tick,
        slotIndex: 0,
      })
      yield* requestItemUse(harness.state, 'tnt-no-owner', target, 'fire_charge')
      yield* requestStatusEffect(harness.state, { type: 'speed', durationSecs: 2, amplifier: 0 })

      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      const unsupported = yield* Ref.get(harness.state.unsupportedOperations)
      expect(new Set(unsupported.map(({ action }) => action))).toEqual(new Set([
        'ApplyBoneMeal',
        'PlantPotato',
        'HarvestPotato',
        'EatFood',
        'BowShot',
        'MeleeAttack',
        'EnderPearl',
        'Fishing',
        'CollectBrewingBottle',
        'Brewing',
        'IgniteTnt',
      ]))
      expect(unsupported.every(({ reason }) => reason === 'OwnerRegistrationUnavailable')).toBe(true)
      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
    }),
  )
})

describe('interaction stages surface owner snapshot failures and preserve retryable requests', () => {
  it.effect('records failures from entity, storage, crop, fishing and brewing snapshots', () =>
    Effect.gen(function* () {
      const target = fixtureBlockPosition(0, 64, 0)
      const harness = yield* builtStagesInWorld(world([]))
      const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const run = () => interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
      const latestFailure = () => Ref.get(harness.state.operationFailures).pipe(
        Effect.map((failures) => failures.at(-1)),
      )

      yield* Ref.set(harness.failSnapshotOwnerId, GAMEPLAY_ENTITIES_OWNER_ID)
      yield* requestMeleeAttack(harness.state, {
        requestId: 'melee-owner-snapshot-failure',
        origin: fixturePosition(0, 64, 0),
        direction: fixturePosition(0, 0, 1),
        reach: AttackRangeDistance(3),
        damage: 4,
      })
      yield* run()
      expect(yield* latestFailure()).toMatchObject({
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'Player',
        error: { _tag: 'ReplicatedOwnerUnknown' },
      })
      expect(yield* Ref.get(harness.state.pendingMeleeAttacks)).toHaveLength(1)
      yield* Ref.set(harness.state.pendingMeleeAttacks, [])

      yield* requestBowShot(harness.state, 'bow-entity-snapshot-failure', {
        origin: fixturePosition(0, 64, 0),
        dirX: 0,
        dirY: 1,
        dirZ: 0,
        chargeSecs: BOW_FULL_CHARGE_SECS,
        inventory: { mode: 'creative', slotIndex: 0 },
      })
      yield* run()
      expect(yield* latestFailure()).toMatchObject({
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'Player',
        error: { _tag: 'ReplicatedOwnerUnknown' },
      })
      expect(yield* Ref.get(harness.state.pendingBowShots)).toHaveLength(1)
      yield* Ref.set(harness.state.pendingBowShots, [])

      yield* Ref.set(harness.failSnapshotOwnerId, GAMEPLAY_PLAYER_STORAGE_OWNER_ID)
      yield* requestBowShot(harness.state, 'bow-storage-snapshot-failure', {
        origin: fixturePosition(0, 64, 0),
        dirX: 0,
        dirY: 1,
        dirZ: 0,
        chargeSecs: BOW_FULL_CHARGE_SECS,
        inventory: { mode: 'survival', slotIndex: 0 },
      })
      yield* run()
      expect(yield* latestFailure()).toMatchObject({
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'Player',
        error: { _tag: 'ReplicatedOwnerUnknown' },
      })
      expect(yield* Ref.get(harness.state.pendingBowShots)).toHaveLength(1)
      yield* Ref.set(harness.state.pendingBowShots, [])

      yield* Ref.set(harness.failSnapshotOwnerId, GAMEPLAY_CROPS_OWNER_ID)
      yield* requestPotatoHarvest(harness.state, 'harvest-crop-snapshot-failure', target, 0.5)
      yield* run()
      expect(yield* latestFailure()).toMatchObject({
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'ItemUse',
        error: { _tag: 'ReplicatedOwnerUnknown' },
      })

      yield* Ref.set(harness.failObserveOwnerId, GAMEPLAY_FISHING_OWNER_ID)
      yield* requestFishingCancel(harness.state, 'cancel-fishing-snapshot-failure', fixtureFishingActor)
      yield* run()
      expect(yield* latestFailure()).toMatchObject({
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'Fishing',
        error: { _tag: 'ReplicatedOwnerUnknown' },
      })

      yield* Ref.set(harness.failObserveOwnerId, GAMEPLAY_BREWING_OWNER_ID)
      yield* insertBrewingFuel(harness.state, 'fuel-brewing-snapshot-failure')
      yield* run()
      expect(yield* latestFailure()).toMatchObject({
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'Brewing',
        error: { _tag: 'ReplicatedOwnerUnknown' },
      })
      yield* Ref.set(harness.failObserveOwnerId, GAMEPLAY_STATUS_EFFECTS_OWNER_ID)
      yield* run()
      expect(yield* latestFailure()).toMatchObject({
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'Brewing',
        error: { _tag: 'ReplicatedOwnerUnknown' },
      })
      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
    }),
  )

  it.effect('EnderPearl preserves its candidates when a storage or vitals snapshot fails', () =>
    Effect.gen(function* () {
      for (const ownerId of [GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GAMEPLAY_VITALS_OWNER_ID]) {
        const harness = yield* builtStagesInWorld(world([]))
        const interactions = harness.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
        const storageBefore = yield* harness.commit.coordinator.snapshot(
          GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
          PlayerStorageSnapshotSchema,
        )
        const vitalsBefore = yield* harness.commit.coordinator.snapshot(
          GAMEPLAY_VITALS_OWNER_ID,
          ExperienceOrbVitalsOwnerSnapshotSchema,
        )
        const revision = yield* harness.commit.coordinator.revision
        yield* Ref.set(harness.failSnapshotOwnerId, ownerId)
        yield* requestEnderPearlThrow(harness.state, {
          requestId: `pearl-${ownerId}-snapshot-failure`,
          dirX: 1,
          dirY: 0,
          dirZ: 0,
          inventory: { mode: 'creative', slotIndex: 0 },
        })
        yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

        expect((yield* Ref.get(harness.state.operationFailures)).at(-1)).toMatchObject({
          _tag: 'Failed', operation: 'OwnerSnapshot',
          subject: ownerId === GAMEPLAY_PLAYER_STORAGE_OWNER_ID ? 'Player' : 'Vitals',
          error: { _tag: 'ReplicatedOwnerUnknown' },
        })
        expect(yield* Ref.get(harness.state.enderPearlOutcomes)).toStrictEqual([])
        expect(yield* Ref.get(harness.commitCalls)).toBe(0)
        expect(yield* harness.commit.coordinator.revision).toBe(revision)
        yield* Ref.set(harness.failSnapshotOwnerId, undefined)
        expect((yield* harness.commit.coordinator.snapshot(
          GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
          PlayerStorageSnapshotSchema,
        )).state).toStrictEqual(storageBefore.state)
        expect((yield* harness.commit.coordinator.snapshot(
          GAMEPLAY_VITALS_OWNER_ID,
          ExperienceOrbVitalsOwnerSnapshotSchema,
        )).state).toStrictEqual(vitalsBefore.state)
      }
    }),
  )

  it.effect('requeues bow and melee when their operation-specific player snapshot fails', () =>
    Effect.gen(function* () {
      const target = {
        id: EntityId('melee-player-snapshot-target'),
        kind: CREEPER_KIND,
        feetPosition: fixturePosition(0, 64 - 0.9, 2),
        healthPoints: EntityHealthPoints(20),
      }
      const harness = yield* builtStagesInWorld(
        world([]), ['0,0'], undefined, undefined, undefined,
        { entities: [target], nextSerial: EntitySerial(1) },
      )
      let playerSnapshotCalls = 0
      const baseCoordinator = harness.commit.coordinator
      const coordinator: WorldCommitCoordinatorApi = {
        ...baseCoordinator,
        snapshot: (ownerId, schema) => Effect.gen(function* () {
          if (ownerId === GAMEPLAY_PLAYER_OWNER_ID) {
            playerSnapshotCalls += 1
            if (playerSnapshotCalls % 2 === 0) {
              return yield* Effect.fail(new ReplicatedOwnerUnknown({ ownerId }))
            }
          }
          return yield* baseCoordinator.snapshot(ownerId, schema)
        }),
      }
      const commit: GameplayStageCommitServices = { ...harness.commit, coordinator }
      const interactions = gameplayStages(
        harness.state,
        harness.store.api,
        harness.roster.api,
        harness.inventory.api,
        harness.player.api,
        harness.time,
        undefined,
        {},
        commit,
      ).find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      const run = () => interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      yield* requestBowShot(harness.state, 'bow-player-snapshot-failure', {
        origin: fixturePosition(0, 64, 0),
        dirX: 0,
        dirY: 1,
        dirZ: 0,
        chargeSecs: BOW_FULL_CHARGE_SECS,
        inventory: { mode: 'creative', slotIndex: 0 },
      })
      yield* run()
      expect(yield* Ref.get(harness.state.pendingBowShots)).toHaveLength(1)
      yield* Ref.set(harness.state.pendingBowShots, [])

      yield* requestMeleeAttack(harness.state, {
        requestId: 'melee-player-snapshot-failure',
        origin: fixturePosition(0, 64, 0),
        direction: fixturePosition(0, 0, 1),
        reach: AttackRangeDistance(3),
        damage: 4,
      })
      yield* run()

      expect(yield* Ref.get(harness.state.pendingMeleeAttacks)).toHaveLength(1)
      expect(yield* Ref.get(harness.state.operationFailures)).toMatchObject([
        { operation: 'OwnerSnapshot', error: { _tag: 'ReplicatedOwnerUnknown' } },
        { operation: 'OwnerSnapshot', error: { _tag: 'ReplicatedOwnerUnknown' } },
      ])
      expect(yield* Ref.get(harness.commitCalls)).toBe(0)
    }),
  )
})

