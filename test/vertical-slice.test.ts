/**
 * THE SLICE, end to end. Two of them now.
 *
 * BLOCKS: the player breaks a block in `gameplay:interactions`, the sand above
 * it falls in `gameplay:entities` on a later tick, and the mined loot goes to
 * the player-storage owner.
 *
 * MOBS: a creeper spawns through the spawn rule in `gameplay:entities`, lights
 * its fuse as the player walks up, detonates exactly once, the blast kills the
 * mob beside it, that mob's gunpowder reaches the outbox, the crater's blocks go
 * through the falling-block queue, and the roster settles empty.
 *
 * ---------------------------------------------------------------------------
 * What is real here and what is a stand-in
 * ---------------------------------------------------------------------------
 *
 * REAL: everything on this repository's side of the line. The scenarios below
 * run the SHIPPED stage registrations — `gameplayStages` / `makeGameplayStages`
 * — over the shipped rules (`domain/interactions/break-block.ts`,
 * `domain/interactions/explosion-crater.ts`, `domain/entities/falling-block-move.ts`,
 * `domain/entities/mob-frame.ts` and all seven of `domain/mob/`) and the shipped
 * queue (`domain/falling-block.ts`). Nothing here re-implements a rule in order
 * to test it. That distinction is the point of this file: the port and the loop
 * were each proven separately before, and separately proven halves do not
 * compose by themselves.
 *
 * A STAND-IN: the store, `test/support/chunk-store-double.ts`; the roster,
 * `test/support/entity-manager-double.ts`; and the frame loop,
 * `test/support/frame-runner.ts`. The store double is now typed by
 * mc-worldgen's real `ChunkStoreApi` directly (the local mirror that used to
 * stand in for it, pinned by the now-deleted `test/chunk-store-mirror.test.ts`,
 * is gone); the roster double is typed by mc-sim's `EntityManager`. The third
 * resolves the `after` edges the way mc-compose will, rather than trusting the
 * array order. The same scenarios against the REAL services are
 * `mc-worldgen/test/vertical-slice.test.ts` and mc-sim's own entity tests.
 *
 * ---------------------------------------------------------------------------
 * The properties this file exists to protect
 * ---------------------------------------------------------------------------
 *
 *  1. **Work enters only through the rules that write blocks.** There is no
 *     "scan the world" call and no subscription to the dirty channel in any
 *     stage. The reference implementation rescanned every loaded chunk every
 *     maintenance tick — ~7M block reads, ~40% of the main thread while
 *     exploring (`falling-block-maintenance.ts:9-15`) — so an idle frame here
 *     is asserted to touch the store ZERO times, not merely to change nothing.
 *
 *  2. **`ChunkNotLoaded` is not air.** A two-valued read, which is what
 *     mc-meshing correctly uses for DRAWING, drops sand out of the world at the
 *     edge of the resident area.
 *
 *  3. **`Unchanged` does not dirty.** Breaking air must not enqueue work, must
 *     not put an item in the inventory and must not re-mesh a chunk. A creeper
 *     detonating in open sky is the same rule reached by a new writer.
 *
 *  4. **The rule never names a block.** It reads a byte out of the store and
 *     asks kernel's capability table. The identical stages are run over gravel
 *     below, with no code change anywhere.
 *
 *  5. **An idle frame ALLOCATES nothing per mob.** The roster's sweep returns
 *     the argument roster and the stage hands every mob the SAME step object, so
 *     the assertion is on reference identity rather than on contents — a stage
 *     that built one record per mob per frame would satisfy every other test in
 *     this file. That is property 1 again, made out of objects instead of block
 *     reads, and it is the one the whole `EntityManager` design exists for.
 */
import { describe, expect, it } from '@effect/vitest'
import { getGoalProgressView } from '../src/stages/goal-observation.js'
import fc from 'fast-check'
import {
  durability as makeDurability,
  emptyFurnaceState as makeEmptyFurnaceState,
  equipmentItem as makeEquipmentItem,
  itemStack as makeItemStack,
  makeWorldCommitCoordinator,
  PlayerStorageSnapshotSchema,
  PlayerServiceSnapshotSchema,
  playerStorageOwnerRegistration,
  ReplicatedOwnerIdSchema,
  WorldCommitCoordinatorErrorSchema,
  EntitySerial,
  type PlayerServiceApi,
  type EquipmentItem,
  type InventoryServiceApi,
  makeTimeService,
  type ReplicatedOwnerId,
  type Slot,
  type TimeServiceApi,
} from '@nerima-games/mc-sim'
import { Brand, Effect, Option, Ref, Result, Schema, Stream } from 'effect'
import {
  AIR_BLOCK_ID,
  AngleRadians,
  BlockIdSchema,
  BlockPositionSchema,
  blockIdOf,
  capabilityOfBlockId,
  DimensionRevisionSchema,
  DimensionIdSchema,
  EntityHealthPoints,
  ProjectileIdSchema,
  SimulationTickSchema,
  SimulationTick,
  PortalHeight,
  PortalWidth,
  WorldRevisionSchema,
  type BlockPosition,
  type Position,
} from '@nerima-games/mc-kernel'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { generatePortalLayout, type BlockWriteOutcome, type ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { NOON_FRACTION } from '../src/domain/day-night'
import {
  addVillager,
  advanceVillagerRestock,
  emptyVillagerTradeState,
  isValidVillagerTradeState,
  makeVillager,
  useVillagerOffer,
  VILLAGER_RESTOCK_INTERVAL_SECS,
} from '../src/domain/villager-trade'
import {
  CREEPER_KIND,
  CREEPER_MAX_HEALTH,
  ENDERMAN_KIND,
  ENDERMAN_TELEPORT_ROLLS,
  hostileMobSnapshot,
  isHostileMobSnapshot,
  MAX_HOSTILE_COUNT,
  MAX_PASSIVE_COUNT,
  STEADY_ENDERMAN,
  STRUCK_ENDERMAN,
  type MobBehaviour,
  type MobSpawnAttempt,
} from '../src/domain/entities/mob-frame'
import { SkyLightLevel, type SpawnCandidate } from '../src/domain/mob/hostile-spawn'
import { NETHER_HOSTILE_KINDS, PASSIVE_MOB_KINDS, initialEcosystemMobState } from '../src/domain/mob/mob-ecosystem'
import {
  DomainEventBus,
  EntityId,
  EntityKind,
  FishingApproachTicksSchema,
  FishingBiteWindowTicksSchema,
  FishingElapsedTicksSchema,
  FishingWaitTicksSchema,
  HungerPoints,
  makeBrewingService,
  makeFishingService,
  makeProjectileService,
  makeTntService,
  SNOWBALL_PROFILE,
  TNT_REPLICATED_OWNER_ID,
  WorldCommitCoordinator,
  type DomainEventBusApi,
  type EntityManagerApi,
  type ProjectileLaunch,
  type WorldCommitCoordinatorApi,
} from '@nerima-games/mc-sim'
import { SPAWN_PLAYER_VITALS } from '../src/domain/in-memory-vitals'
import { disturb } from '../src/domain/falling-block'
import {
  DroppedItemPickupRequestSchema,
  DroppedItemOwnerSnapshotSchema,
  droppedItemOwnerRegistration,
} from '../src/domain/entities/dropped-item'
import {
  BlockId,
  blockPositionKeyOf,
  DeltaTimeSecs,
  InterpolationFraction,
  StackCount,
} from '@nerima-games/mc-kernel'
import { blockPosition as fixtureBlockPosition, position as fixturePosition } from './support/coordinate-fixtures'
import {
  DEFAULT_ROLL_SEED,
  drawRolls as drawRollsResult,
  nextRoll as nextRollResult,
} from '../src/domain/frame-rolls'
import {
  FIRE_NATURAL_LIFETIME_TICKS,
  FIRE_TICK_INTERVAL_SECS,
} from '../src/domain/fire-lifecycle'
import { craterCells, craterRadius } from '../src/domain/interactions/explosion-crater'
import { BLOCK_LOOT_ROLLS } from '../src/domain/interactions/block-loot'
import { CREEPER_FUSE_SECS, DORMANT_FUSE } from '../src/domain/mob/creeper-fuse'
import {
  ENDERMAN_CHASE_TELEPORT_CHANCE,
  ENDERMAN_DAMAGE_TELEPORT_CHANCE,
  ENDERMAN_TELEPORT_MAX_BLOCKS,
  ENDERMAN_TELEPORT_MIN_BLOCKS,
  endermanTeleportCandidates,
} from '../src/domain/mob/enderman-teleport'
import {
  CREEPER_EXPLOSION_POWER,
  explosionDamageAmount as explosionDamageAmountResult,
} from '../src/domain/mob/explosion'
import { DESPAWN_DISTANCE_BLOCKS } from '../src/domain/mob/hostile-despawn'
import { ZOMBIE_KIND } from '../src/domain/mob/hostile-combat'
import { chunkCoordsAround } from '../src/domain/chunk-window'
import { PORTAL_WINDOW_RADIUS, ignitePortal } from '../src/domain/interactions/ignite-portal'
import { GAMEPLAY_STAGE_IDS } from '../src/stages/stage-ids'
import {
  drainItemUseResults,
  drainPlayerDamages,
  drainVillagerTradeResults,
  GameplayFishingItemUseResultSchema,
  gameplayStages,
  makeGameplayFrameStateForOwner,
  requestBlockBreak,
  requestDroppedItemPickup,
  requestFoodUse,
  requestFurnaceAdvance,
  requestFishingAdvance,
  requestFishingCancel,
  requestFishingCast,
  requestFishingReel,
  requestItemUse,
  requestBucketUse,
  requestPotatoHarvest,
  requestPotatoPlanting,
  requestSoilTill,
  requestVillagerTrade,
  restoreFireLifecycle,
  snapshotFireLifecycle,
  snapshotStatusEffects,
  type PlacementRequest,
} from '../src/stages/registration'
import {
  GAMEPLAY_BREWING_OWNER_ID,
  GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_FISHING_OWNER_ID,
  GAMEPLAY_PLAYER_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
  GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
  GameplayEntityRosterSchema,
  GameplayVillagerTradeSnapshotSchema,
  gameplayOwnerRegistrations,
  type GameplayOwnerInitialState,
} from '../src/stages/gameplay-owner-registrations'
import { MAX_FURNACE_ADVANCE_SECS } from '../src/domain/interactions/advance-furnace'
import {
  GRAVEL,
  chunkKeyOf,
  SAND,
  STONE,
  WATER,
  world,
} from './support/chunk-store-double'
import { makeEntityManagerDouble } from './support/entity-manager-double'
import { makeGameplayCommitServices, makeTransactionalChunkStoreDouble } from './support/transactional-stage-doubles'
import { makePlayerServiceDouble } from './support/player-service-double'
import {
  brimming,
  emptySlots,
  makeInventoryDouble,
} from './support/inventory-service-double'
import { runFrame, runFrames } from './support/frame-runner'
import { FrameServicesLayer } from './support/frame-services'
import { expectTenTickPickupDelay } from './support/pickup-delay'

const drawRolls = (...args: Parameters<typeof drawRollsResult>) => Result.getOrThrow(drawRollsResult(...args))
const nextRoll = (seed: number) => Result.getOrThrow(nextRollResult(seed))
const explosionDamageAmount = (power: number, distanceToCentre: number) =>
  Result.getOrThrow(explosionDamageAmountResult(power, distanceToCentre))

// ---------------------------------------------------------------------------
// The column under test. Chunk (0, 0), which is the only resident one unless a
// scenario says otherwise.
// ---------------------------------------------------------------------------

/**
 * Not exported by `./support/chunk-store-double`, and deliberately spelled here
 * rather than added there: the double's exports are the blocks its own scenarios
 * need, and lava appears in exactly the two liquid-displacement cases below.
 * `test/place-block.test.ts` spells it the same way for the same reason.
 */
const LAVA: BlockId = BlockId(11)

const support: BlockPosition = fixtureBlockPosition(2, 64, 3)
const floor: BlockPosition = fixtureBlockPosition(2, 63, 3)
const sandAt: BlockPosition = fixtureBlockPosition(2, 65, 3)
const aboveSand: BlockPosition = fixtureBlockPosition(2, 66, 3)
const topOfColumn: BlockPosition = fixtureBlockPosition(2, 67, 3)

const slice = (
  initial: ReadonlyMap<string, BlockId>,
  loaded: ReadonlyArray<string> = ['0,0'],
  inventorySlots = emptySlots(),
  ownerInitial: GameplayOwnerInitialState = {},
) =>
  Effect.gen(function* () {
    const store = yield* makeTransactionalChunkStoreDouble(initial, loaded)
    const roster = yield* makeEntityManagerDouble<MobBehaviour>()
    const inventory = yield* makeInventoryDouble(inventorySlots)
    const player = yield* makePlayerServiceDouble()
    const time = yield* makeTimeService()
    yield* time.setTimeOfDay(InterpolationFraction(0.9))
    const commitServices = yield* makeGameplayCommitServices(store.api, inventory.api, ownerInitial)
    const publishedEvents = yield* Ref.make<ReadonlyArray<Parameters<DomainEventBusApi['publish']>[0]>>([])
    const eventBus: DomainEventBusApi = {
      publish: (event) => Ref.update(publishedEvents, (events) => [...events, event]),
      events: Stream.empty,
    }
    const fishingService = yield* makeFishingService(GAMEPLAY_FISHING_OWNER_ID).pipe(
      Effect.provideService(WorldCommitCoordinator, commitServices.coordinator),
      Effect.provideService(DomainEventBus, eventBus),
    )
    const projectileService = yield* makeProjectileService().pipe(
      Effect.provideService(WorldCommitCoordinator, commitServices.coordinator),
      Effect.provideService(DomainEventBus, eventBus),
    )
    const brewingService = yield* makeBrewingService(GAMEPLAY_BREWING_OWNER_ID)
    const tntService = yield* makeTntService(TNT_REPLICATED_OWNER_ID).pipe(
      Effect.provideService(WorldCommitCoordinator, commitServices.coordinator),
    )
    const commit = {
      ...commitServices,
      fishingService,
      projectileService,
      brewingService,
      tntService,
      eventBus,
    }
    const state = yield* makeGameplayFrameStateForOwner({
      coordinator: commit.coordinator,
      vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
    })
    return {
      store,
      roster,
      player,
      inventory,
      state,
      time,
      commit,
      publishedEvents,
      stages: gameplayStages(state, store.api, roster.api, inventory.api, player.api, time, undefined, {}, commit),
    }
  })

const OVERWORLD_DIMENSION = Schema.decodeUnknownSync(DimensionIdSchema)('overworld')
const MINING_DIMENSION = OVERWORLD_DIMENSION
const MINING_DROPPED_ITEMS_OWNER_ID = Schema.decodeUnknownSync(ReplicatedOwnerIdSchema)(
  'vertical-slice-mining-dropped-items',
)

const withMiningDroppedItemsOwner = (
  store: ChunkStoreApi,
  inventory: InventoryServiceApi,
  coordinator: WorldCommitCoordinatorApi,
  playerStorageOwnerId: ReplicatedOwnerId,
) =>
  Effect.gen(function* () {
    const playerStorage = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(
      yield* inventory.storageSnapshot,
    )
    const droppedItems = Schema.decodeUnknownSync(DroppedItemOwnerSnapshotSchema)({ items: [] })
    const registrations = Result.getOrThrow(gameplayOwnerRegistrations({ playerStorage, droppedItems }))
    const miningCoordinator = yield* makeWorldCommitCoordinator({
      world: coordinator.worldId,
      owners: [
        ...registrations.filter((owner) => owner.ownerId !== playerStorageOwnerId),
        playerStorageOwnerRegistration(playerStorageOwnerId, playerStorage),
        Result.getOrThrow(droppedItemOwnerRegistration(MINING_DROPPED_ITEMS_OWNER_ID, droppedItems)),
      ],
      dimensions: [MINING_DIMENSION],
      chunkStores: { forDimension: () => store },
    })
    return {
      coordinator: miningCoordinator,
      droppedItemsOwnerId: MINING_DROPPED_ITEMS_OWNER_ID,
    }
  })

const countPlayerStorageItem = (
  storage: Schema.Schema.Type<typeof PlayerStorageSnapshotSchema>,
  item: string,
): number =>
  storage.inventory.slots.reduce(
    (count, slot) => count + (slot?.item === item ? slot.count : 0),
    0,
  )

const countDroppedOwnerItem = (
  snapshot: Schema.Schema.Type<typeof DroppedItemOwnerSnapshotSchema>,
  item: string,
): number =>
  snapshot.items.reduce(
    (count, dropped) => count + (dropped.behaviour.item === item ? dropped.behaviour.count : 0),
    0,
  )

const readPlayerStorageOwner = (
  coordinator: WorldCommitCoordinatorApi,
  ownerId: ReplicatedOwnerId,
) =>
  Effect.map(
    coordinator.snapshot(ownerId, PlayerStorageSnapshotSchema),
    (snapshot) => Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(snapshot.state),
  )

const readGameplayEntityRoster = (coordinator: WorldCommitCoordinatorApi) =>
  Effect.map(
    coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema),
    (snapshot) => snapshot.state,
  )

const commitGameplayEntityRoster = (
  coordinator: WorldCommitCoordinatorApi,
  entities: Schema.Schema.Type<typeof GameplayEntityRosterSchema>['entities'],
  nextSerial: number,
) =>
  Effect.gen(function* () {
    const current = yield* coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    yield* coordinator.commit({
      expectedRevision: current.revision,
      expectedDimensions: [],
      changes: [{
        ownerId: GAMEPLAY_ENTITIES_OWNER_ID,
        state: { entities, nextSerial: EntitySerial(nextSerial) },
      }],
    })
  })

const syncGameplayRosterOwner = (
  coordinator: WorldCommitCoordinatorApi,
  roster: Readonly<{ api: EntityManagerApi<MobBehaviour> }>,
  dimension: Schema.Schema.Type<typeof GameplayEntityRosterSchema>['entities'][number]['dimension'],
) =>
  Effect.gen(function* () {
    const entities = yield* roster.api.entities
    yield* commitGameplayEntityRoster(
      coordinator,
      entities.map((entity) => ({ ...entity, dimension })),
      entities.length,
    )
  })

const syncGameplayPlayerOwner = (
  coordinator: WorldCommitCoordinatorApi,
  player: PlayerServiceApi,
) =>
  Effect.gen(function* () {
    const current = yield* coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    const [pose, dimension] = yield* Effect.all([player.pose, player.dimension])
    const candidate = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)({
      ...current.state,
      pose: {
        ...current.state.pose,
        feetPosition: { dimension, ...pose.feetPosition },
        yawRadians: pose.yawRadians,
        pitchRadians: pose.pitchRadians,
      },
    })
    yield* coordinator.commit({
      expectedRevision: current.revision,
      expectedDimensions: [],
      changes: [{ ownerId: GAMEPLAY_PLAYER_OWNER_ID, state: candidate }],
    })
  })

const movePlayerAndSyncOwner = (
  player: PlayerServiceApi,
  coordinator: WorldCommitCoordinatorApi,
  position: Position,
) =>
  Effect.gen(function* () {
    yield* player.moveTo(position)
    yield* syncGameplayPlayerOwner(coordinator, player)
  })

const setPlayerDimensionAndSyncOwner = (
  player: PlayerServiceApi,
  coordinator: WorldCommitCoordinatorApi,
  dimension: 'overworld' | 'nether',
) =>
  Effect.gen(function* () {
    yield* player.setDimension(dimension)
    yield* syncGameplayPlayerOwner(coordinator, player)
  })

const readDroppedItemsOwner = (
  coordinator: WorldCommitCoordinatorApi,
  ownerId: ReplicatedOwnerId,
) =>
  Effect.map(
    coordinator.snapshot(ownerId, DroppedItemOwnerSnapshotSchema),
    (snapshot) => Schema.decodeUnknownSync(DroppedItemOwnerSnapshotSchema)(snapshot.state),
  )

const miningSlice = (
  initial: ReadonlyMap<string, BlockId>,
  loaded: ReadonlyArray<string> = ['0,0'],
  inventorySlots: ReadonlyArray<Slot> = emptySlots(),
) =>
  Effect.gen(function* () {
    const base = yield* slice(initial, loaded, inventorySlots)
    return {
      ...base,
      commit: {
        ...base.commit,
        droppedItemsOwnerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      },
    }
  })

const onePlacementItem = (item: PlacementRequest['heldItem']) =>
  emptySlots().map((_, index) =>
    index === 0 ? itemStack(item, StackCount(1)) : undefined,
  )

const oneBucketItem = (item: 'bucket' | 'water_bucket' | 'lava_bucket') =>
  emptySlots().map((_, index) =>
    index === 0 ? itemStack(item, StackCount(1)) : undefined,
  )

const oneInventoryItem = (item: Parameters<typeof makeItemStack>[0]) =>
  emptySlots().map((_, index) =>
    index === 0 ? itemStack(item, StackCount(1)) : undefined,
  )

const itemStack = (item: Parameters<typeof makeItemStack>[0], count: Parameters<typeof makeItemStack>[1]) =>
  Result.getOrThrow(makeItemStack(item, count))
const equipmentItem = (...args: Parameters<typeof makeEquipmentItem>) =>
  Result.getOrThrow(makeEquipmentItem(...args))
const durability = (...args: Parameters<typeof makeDurability>) =>
  Result.getOrThrow(makeDurability(...args))
const emptyFurnaceState = () => Result.getOrThrow(makeEmptyFurnaceState())
const positionOfBlock = (value: BlockPosition) => fixturePosition(value.x, value.y, value.z)

const fishingRod = (current = 64): EquipmentItem =>
  equipmentItem(itemStack('fishing_rod', 1), durability(current, 64))

const FISHING_ENVIRONMENT = {
  hasWater: true,
  hasSkyAccess: true,
  isRaining: false,
  isOpenWater: true,
} as const

const FISHING_ACTOR = EntityId('vertical-slice-fishing-actor')
const FISHING_BOBBER = Schema.decodeUnknownSync(ProjectileIdSchema)('vertical-slice-fishing-bobber')
const FISHING_DIMENSION = OVERWORLD_DIMENSION
const blocksPerSecond = Brand.nominal<ProjectileLaunch['speed']>()
const FISHING_LAUNCH: ProjectileLaunch = {
  position: fixturePosition(0, 64, 0),
  yawRadians: AngleRadians(0),
  pitchRadians: AngleRadians(0),
  speed: blocksPerSecond(1),
}

const enqueueFishingCast = (
  state: Parameters<typeof requestFishingCast>[0],
  requestId: string,
) =>
  requestFishingCast(state, {
    requestId,
    actor: FISHING_ACTOR,
    bobber: FISHING_BOBBER,
    tick: Schema.decodeUnknownSync(SimulationTickSchema)(0),
    dimension: FISHING_DIMENSION,
    launch: FISHING_LAUNCH,
    profile: SNOWBALL_PROFILE,
    rod: fishingRod(),
    environment: FISHING_ENVIRONMENT,
  })

const enqueueFishingAdvance = (
  state: Parameters<typeof requestFishingAdvance>[0],
  requestId: string,
  elapsedTicks: number,
  hasWater: boolean,
) =>
  requestFishingAdvance(state, {
    requestId,
    actor: FISHING_ACTOR,
    elapsedTicks: Schema.decodeUnknownSync(FishingElapsedTicksSchema)(elapsedTicks),
    waitTicks: Schema.decodeUnknownSync(FishingWaitTicksSchema)(100),
    approachTicks: Schema.decodeUnknownSync(FishingApproachTicksSchema)(20),
    biteWindowTicks: Schema.decodeUnknownSync(FishingBiteWindowTicksSchema)(20),
    environment: { hasWater },
  })

const samePosition = (left: BlockPosition, right: BlockPosition): boolean =>
  left.x === right.x && left.y === right.y && left.z === right.z

/** What mc-render's input stage will do, once mc-render is published. */
const requestBreak = requestBlockBreak

const requestWoodenPickaxeMine = (
  state: Parameters<typeof requestBlockBreak>[0],
  position: BlockPosition,
  slotIndex = 0,
): Effect.Effect<void> =>
  requestBlockBreak(
    state,
    position,
    { heldTier: 'wooden' },
    { dimension: MINING_DIMENSION, toolLocation: { _tag: 'Inventory', slotIndex } },
  )

/** kernel's answer for stone mined with a pickaxe: one cobblestone, no fortune. */

describe('the slice, through the stage registration', () => {
  it.effect('breaks a block in interactions and moves the sand in entities', () =>
    Effect.gen(function* () {
      const { store, inventory, roster, state, stages, commit } = yield* miningSlice(
        world([
          [floor, STONE],
          [support, STONE],
          [sandAt, SAND],
        ]),
        ['0,0'],
        oneInventoryItem('wooden_pickaxe'),
      )
      const localBefore = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(
        yield* inventory.api.storageSnapshot,
      )
      // mc-render's chunk-sync stage will hold one of these. Nothing in
      // mx-gameplay subscribes: a chunk coordinate cannot tell a rule WHICH
      // cell moved, so a stage that worked from it would have to scan.
      const renderer = yield* store.api.subscribeDirty

      yield* requestWoodenPickaxeMine(state, support)
      const snapshots: Array<{
        support: BlockId | undefined
        sand: BlockId | undefined
        cobblestoneCount: number
      }> = []
      for (let tick = 0; tick < 3; tick += 1) {
        yield* runFrame(stages)
        const owner = yield* commit.coordinator.snapshot(
          commit.playerStorageOwnerId,
          PlayerStorageSnapshotSchema,
        )
        const ownerStorage = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(owner.state)
        snapshots.push({
          support: yield* store.blockAt(support),
          sand: yield* store.blockAt(sandAt),
          cobblestoneCount: countPlayerStorageItem(ownerStorage, 'cobblestone'),
        })
        expect(yield* inventory.api.countOf('cobblestone')).toBe(0)
        expect(yield* Ref.get(state.pendingBreaks)).toStrictEqual([])
      }

      expect(snapshots).toStrictEqual(
        Array.from({ length: 3 }, () => ({
          support: SAND,
          sand: undefined,
          cobblestoneCount: 1,
        })),
      )

      // The owner snapshot is authoritative; InventoryService remains a local
      // input service and receives no mirror write from the mining stage.
      const miningOwner = yield* commit.coordinator.snapshot(
        commit.playerStorageOwnerId,
        PlayerStorageSnapshotSchema,
      )
      expect(
        countPlayerStorageItem(
          Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(miningOwner.state),
          'cobblestone',
        ),
      ).toBe(1)
      expect(yield* inventory.api.countOf('cobblestone')).toBe(0)
      expect(yield* roster.api.count).toBe(0)
      expect(
        Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(yield* inventory.api.storageSnapshot),
      ).toStrictEqual(localBefore)

      // ---- and the sand above it moved down, in the same frame -------------
      expect(snapshots[0]).toMatchObject({ support: SAND, sand: undefined })

      // ---- the renderer is told about the chunk once -----------------------
      // Three writes (the break, the clear, the place), one coordinate.
      expect(yield* renderer.drain).toStrictEqual({
        changed: [{ cx: 0, cz: 0, min: [2, 64, 3], max: [3, 66, 4] }],
        removed: [],
      })

      // ---- the inbox was consumed, not merely read -------------------------
      expect(yield* Ref.get(state.pendingBreaks)).toStrictEqual([])
    }),
  )

  it.effect('a multi-block cascade dirties the chunk once and then stops on its own', () =>
    Effect.gen(function* () {
      const { store, state, stages } = yield* slice(
        world([
          [floor, STONE],
          [support, STONE],
          [sandAt, SAND],
          [aboveSand, SAND],
          [topOfColumn, SAND],
        ]),
      )
      const renderer = yield* store.api.subscribeDirty

      yield* requestBreak(state, support)
      // A column sinks one cell per tick (DN-GP-1), so three sand blocks need
      // three ticks plus one to discover there is nothing left to do.
      yield* runFrames(stages, 6)

      // ---- the whole column moved down exactly one cell --------------------
      expect(yield* store.blockAt(support)).toBe(SAND)
      expect(yield* store.blockAt(sandAt)).toBe(SAND)
      expect(yield* store.blockAt(aboveSand)).toBe(SAND)
      expect(yield* store.blockAt(topOfColumn)).toBeUndefined()

      // ---- seven writes, ONE dirty coordinate ------------------------------
      // The break plus three moves of two writes each. A stream or a PubSub
      // would have delivered seven messages and re-meshed seven times; the
      // per-subscriber SET is what makes this one entry
      // (mc-worldgen §6-4, and the reason the channel is not a Stream).
      expect(yield* renderer.drain).toStrictEqual({
        changed: [{ cx: 0, cz: 0, min: [2, 64, 3], max: [3, 68, 4] }],
        removed: [],
      })

      // ---- and the cascade terminated by itself ----------------------------
      // Nothing external stopped it: the queue drained because the last move
      // fed back destinations that turned out to be supported.
      expect((yield* Ref.get(state.fallingBlocks)).pending.size).toBe(0)

      // Three idle frames add three portal probes and nothing else — no write,
      // no peek, and no read beyond the one per frame. See the O(FRAMES) note on
      // the idle-frame regression below.
      const before = yield* store.calls
      yield* runFrames(stages, 3)
      expect(yield* store.calls).toStrictEqual({ ...before, reads: before.reads + 3 })
    }),
  )

  it.effect('REGRESSION: an idle frame costs ONE read per frame, not O(chunks × blocks)', () =>
    Effect.gen(function* () {
      const { store, stages } = yield* slice(
        world([
          [floor, STONE],
          [support, STONE],
          [sandAt, SAND],
        ]),
      )
      const renderer = yield* store.api.subscribeDirty

      // Nobody broke anything.
      //
      // THIS USED TO ASSERT `reads: 0` AND NOW ASSERTS ONE READ PER FRAME, and
      // the change is a real cost rather than a relaxed test. `stepPortalTravel`
      // asks what block the player is standing in on EVERY frame, because that
      // is the only way to know whether a portal dwell is accruing — the
      // reference does the same (`physics-stage-portal.ts`).
      //
      // WHAT THE REGRESSION ACTUALLY GUARDS IS UNCHANGED and is now stated more
      // precisely than `0` could state it: the count is O(FRAMES), not
      // O(chunks × blocks). The pre-fix reference read ~7M blocks per frame here
      // regardless of what happened (`falling-block-maintenance.ts:9-15`); ten
      // frames now cost ten reads, and would cost ten in a world of any size.
      // A scan coming back would make this number enormous, not merely wrong.
      yield* runFrames(stages, 10)

      expect(yield* store.calls).toStrictEqual({ reads: 10, writes: 0, peeks: 0 })
      expect(yield* renderer.drain).toStrictEqual({ changed: [], removed: [] })
    }),
  )

  it.effect('adding a falling block is a row in kernel’s table, not a change here', () =>
    Effect.gen(function* () {
      const { store, inventory, roster, state, stages, commit } = yield* miningSlice(
        world([
          [floor, STONE],
          [support, STONE],
          [sandAt, GRAVEL],
        ]),
        ['0,0'],
        oneInventoryItem('wooden_pickaxe'),
      )
      const localBefore = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(
        yield* inventory.api.storageSnapshot,
      )

      yield* requestWoodenPickaxeMine(state, support)
      yield* runFrame(stages)

      // Identical stages, identical rules, different block. Neither file was
      // told that gravel exists — the reference implementation asked
      // `blockTypeToIndex('SAND')` in 229 places across 51 files (plan.md §3.1).
      expect(yield* store.blockAt(support)).toBe(GRAVEL)
      const owner = yield* commit.coordinator.snapshot(
        commit.playerStorageOwnerId,
        PlayerStorageSnapshotSchema,
      )
      expect(
        countPlayerStorageItem(
          Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(owner.state),
          'cobblestone',
        ),
      ).toBe(1)
      expect(yield* inventory.api.countOf('cobblestone')).toBe(0)
      expect(
        Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(yield* inventory.api.storageSnapshot),
      ).toStrictEqual(localBefore)
      expect(yield* roster.api.count).toBe(0)
    }),
  )

  /*
   * PORTED ORACLE. `<reference-impl>/packages/world/domain/falling-block.test.ts:132-141`
   * and `:143-152` — the last two cases in the reference's own falling-block
   * file, and the two its production code has a named comment for
   * (`falling-block.ts:12-14`):
   *
   *     Vanilla: falling blocks sink through liquids, not just air. The move
   *     writes the falling block INTO the liquid cell (displacing it); the
   *     fluid sim re-flows around the vacated source cell.
   *
   * The reference expresses the rule as a three-element id set,
   * `FALLABLE_INTO_BLOCK_IDXS = { AIR, WATER, LAVA }` (`:15-19`) — a fourth
   * hand-written membership list of the kind plan.md §3.1 counted. Here the same
   * two cases run through `isReplaceable`, so a fifth replaceable block is a row
   * in kernel's table and no edit to `domain/entities/falling-block-move.ts`.
   *
   * THE LAVA HALF IS THE ONE WORTH HAVING. The former `domain/block-vocabulary.ts`'s
   * own comment recorded that lava was missing from `REPLACEABLE_IDS` and stated the
   * consequence in two halves — 「falling sand and gravel did not displace lava,
   * and placement treated a lava cell as occupied」. `test/place-block.test.ts`
   * pins the second half; this test pins the first, so a kernel regression on
   * this capability would not go unnoticed again.
   */
  it.effect('sand sinks through water, because water is replaceable and not because it is water', () =>
    Effect.gen(function* () {
      const { store, state, stages } = yield* slice(
        world([
          [floor, STONE],
          [support, WATER],
          [sandAt, SAND],
        ]),
      )

      yield* Ref.update(state.fallingBlocks, (queue) => disturb(queue, [blockPositionKeyOf(fixtureBlockPosition(support.x, support.y, support.z))]))
      yield* runFrame(stages)

      expect(yield* store.blockAt(support)).toBe(SAND)
      expect(yield* store.blockAt(sandAt)).toBeUndefined()
    }),
  )

  it.effect('gravel sinks through lava — the half of the missing REPLACEABLE row nothing else pinned', () =>
    Effect.gen(function* () {
      const { store, state, stages } = yield* slice(
        world([
          [floor, STONE],
          [support, LAVA],
          [sandAt, GRAVEL],
        ]),
      )

      expect(Result.getOrThrow(capabilityOfBlockId(LAVA, 'replaceable'))).toBe(true)

      yield* Ref.update(state.fallingBlocks, (queue) => disturb(queue, [blockPositionKeyOf(fixtureBlockPosition(support.x, support.y, support.z))]))
      yield* runFrame(stages)

      expect(yield* store.blockAt(support)).toBe(GRAVEL)
      expect(yield* store.blockAt(sandAt)).toBeUndefined()
    }),
  )

  it.effect('REGRESSION: `ChunkNotLoaded` is not air — sand does not fall out of the world', () =>
    Effect.gen(function* () {
      // Chunk (-1, 0) is not resident. Whatever is in it is UNKNOWN, and a rule
      // that read "air" there would clear a cell it cannot see and drop the
      // block into ungenerated space.
      const edge: BlockPosition = fixtureBlockPosition(-1, 64, 3)
      const { store, inventory, state, stages } = yield* slice(world([[floor, STONE]]), ['0,0'])

      // Both entry points are exercised: a break request at the edge...
      yield* requestBreak(state, edge)
      // ...and a position that reached the queue some other way (an explosion
      // in a chunk that has since been unloaded, say).
      yield* Ref.update(state.fallingBlocks, (queue) => disturb(queue, [blockPositionKeyOf(fixtureBlockPosition(edge.x, edge.y, edge.z))]))
      yield* runFrames(stages, 3)

      const calls = yield* store.calls
      // The reads happened — that is how the rule LEARNED it must not act.
      expect(calls.reads).toBeGreaterThan(0)
      // The coordinator refuses the unavailable block before publishing a write.
      expect(calls.writes).toBe(0)
      expect(yield* inventory.api.countOf('cobblestone')).toBe(0)
      expect(yield* store.blockAt(edge)).toBeUndefined()
    }),
  )

  it.effect('REGRESSION: breaking air is `Unchanged` — no item, no dirty chunk, no falling-block work', () =>
    Effect.gen(function* () {
      const { store, inventory, state, stages } = yield* slice(
        world([
          [floor, STONE],
          [support, STONE],
        ]),
      )
      const renderer = yield* store.api.subscribeDirty

      // The player is holding the mine button over empty sky. The store answers
      // `Unchanged` and does not dirty; treating that as a break would put air
      // in the inventory and re-mesh the chunk on every frame of the hold.
      yield* requestBreak(state, sandAt)
      yield* requestBreak(state, aboveSand)
      yield* runFrames(stages, 3)

      expect(yield* inventory.api.countOf('cobblestone')).toBe(0)
      expect((yield* Ref.get(state.fallingBlocks)).pending.size).toBe(0)
      expect(yield* renderer.drain).toStrictEqual({ changed: [], removed: [] })
      expect(yield* store.blockAt(support)).toBe(STONE)

      // The two requests are coordinator observations. They never publish a
      // write, and the remaining reads are the per-frame portal probes.
      expect(yield* store.calls).toStrictEqual({ reads: 5, writes: 0, peeks: 0 })
    }),
  )

  /*
   * The two below drive the rule through a store that answers `ChunkNotLoaded`
   * for ONE cell.
   *
   * mc-worldgen's chunks are columns, so today a cell and the cell beneath it
   * are always in the same chunk and always agree about residency — which means
   * the scenarios here cannot be built out of the double's loaded-chunk set.
   * They are built by wrapping one method instead, because the PORT does not
   * promise the agreement: `getBlock` and `setBlock` are declared per position
   * (`mc-worldgen/docs/public-api.md` §6-3), and a sectioned chunk format, a
   * store that evicts under memory pressure, or a concurrent unload would each
   * make this reachable without changing a line of the interface.
   *
   * Both are pinned because the cost of being wrong is asymmetric: the failure
   * is not a crash but a block that ceases to exist, which no test that only
   * looks at the happy path can see.
   */
  it.effect('REGRESSION: a cell that reads `ChunkNotLoaded` does not receive a falling block', () =>
    Effect.gen(function* () {
      // The support is AIR, so without the wrapper below the sand falls into
      // it. The control is the very first test in this file.
      const { store, roster, inventory, state, player, time } = yield* slice(world([[sandAt, SAND]]))

      const hidesTheDestination: ChunkStoreApi = {
        ...store.api,
        getBlock: (position) =>
          samePosition(position, support)
            ? Effect.succeed({ _tag: 'ChunkNotLoaded' } as const)
            : store.api.getBlock(position),
      }

      const stages = gameplayStages(state, hidesTheDestination, roster.api, inventory.api, player.api, time)
      yield* Ref.update(state.fallingBlocks, (queue) => disturb(queue, [blockPositionKeyOf(fixtureBlockPosition(support.x, support.y, support.z))]))
      yield* runFrames(stages, 3)

      // Unknown is not empty: the sand stays where it is rather than being
      // written into a chunk nobody can see.
      expect(yield* store.blockAt(sandAt)).toBe(SAND)
      expect((yield* store.calls).writes).toBe(0)
    }),
  )

  it.effect('REGRESSION: a refused destination write puts the block back rather than losing it', () =>
    Effect.gen(function* () {
      const { store, roster, inventory, state, player, time } = yield* slice(world([[sandAt, SAND]]))

      // Reads say the move is legal; the destination write is refused anyway —
      // the window the source-first write order opens.
      const refusesTheDestination: ChunkStoreApi = {
        ...store.api,
        setBlock: (position, block) =>
          samePosition(position, support)
            ? Effect.succeed({ _tag: 'ChunkNotLoaded' } as const)
            : store.api.setBlock(position, block),
      }

      const stages = gameplayStages(state, refusesTheDestination, roster.api, inventory.api, player.api, time)
      yield* Ref.update(state.fallingBlocks, (queue) => disturb(queue, [blockPositionKeyOf(fixtureBlockPosition(support.x, support.y, support.z))]))
      yield* runFrame(stages)

      // The sand is still sand. A rule that trusted its own read would have
      // cleared the source, had the write refused, and deleted the block.
      expect(yield* store.blockAt(sandAt)).toBe(SAND)
      expect(yield* store.blockAt(support)).toBeUndefined()
    }),
  )

  it.effect('REGRESSION: a source write that did not vacate never places a second block below', () =>
    // The mirror image of the test above: this time the FIRST write is refused.
    // Placing the block below anyway would duplicate matter, which is the
    // failure mode the source-first order trades against losing it.
    Effect.forEach(
      [
        { _tag: 'Unchanged', previous: SAND },
        { _tag: 'ChunkNotLoaded' },
        { _tag: 'OutOfWorld' },
      ] as ReadonlyArray<BlockWriteOutcome>,
      (refusal) =>
        Effect.gen(function* () {
          const { store, roster, inventory, state, player, time } = yield* slice(world([[sandAt, SAND]]))

          const refusesTheSource: ChunkStoreApi = {
            ...store.api,
            setBlock: (position, block) =>
              samePosition(position, sandAt)
                ? Effect.succeed(refusal)
                : store.api.setBlock(position, block),
          }

          const stages = gameplayStages(state, refusesTheSource, roster.api, inventory.api, player.api, time)
          yield* Ref.update(state.fallingBlocks, (queue) => disturb(queue, [blockPositionKeyOf(fixtureBlockPosition(support.x, support.y, support.z))]))
          yield* runFrame(stages)

          expect(yield* store.blockAt(support)).toBeUndefined()
        }),
      { discard: true },
    ),
  )

  it.effect('REGRESSION: the floor of the world holds a block up — `OutOfWorld` is not a free cell', () =>
    Effect.gen(function* () {
      const bottom: BlockPosition = fixtureBlockPosition(2, 0, 3)
      const belowTheWorld: BlockPosition = fixtureBlockPosition(2, -1, 3)
      const { store, state, stages } = yield* slice(world([[bottom, SAND]]))

      yield* Ref.update(state.fallingBlocks, (queue) =>
        disturb(queue, [blockPositionKeyOf(fixtureBlockPosition(belowTheWorld.x, belowTheWorld.y, belowTheWorld.z))]),
      )
      yield* runFrames(stages, 2)

      expect(yield* store.blockAt(bottom)).toBe(SAND)
      expect((yield* store.calls).writes).toBe(0)
    }),
  )

  it.effect('nothing falls from above the build limit', () =>
    Effect.gen(function* () {
      const ceiling: BlockPosition = fixtureBlockPosition(2, 255, 3)
      const { store, state, stages } = yield* slice(world([]))

      // The cell examined is the one ABOVE the disturbance, and at y = 256 that
      // is outside the world rather than empty. Reading it as air would be
      // harmless; asking for it and then acting on the answer would not.
      yield* Ref.update(state.fallingBlocks, (queue) => disturb(queue, [blockPositionKeyOf(fixtureBlockPosition(ceiling.x, ceiling.y, ceiling.z))]))
      yield* runFrames(stages, 2)

      expect((yield* store.calls).writes).toBe(0)
    }),
  )

  it.effect('REGRESSION: a break below the world is `OutOfWorld`, and the frame carries on', () =>
    Effect.gen(function* () {
      const { store, inventory, roster, state, stages, commit } = yield* miningSlice(
        world([[floor, STONE]]),
        ['0,0'],
        oneInventoryItem('wooden_pickaxe'),
      )
      const localBefore = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(
        yield* inventory.api.storageSnapshot,
      )

      // `run` has no error channel, so "the player aimed at nothing" has to be
      // an ordinary outcome rather than a failure. The frame must complete and
      // the next request must still be serviced.
      yield* requestBreak(state, fixtureBlockPosition(2, -1, 3))
      yield* runFrame(stages)
      expect(yield* inventory.api.countOf('cobblestone')).toBe(0)

      yield* requestWoodenPickaxeMine(state, floor)
      yield* runFrame(stages)
      expect(yield* inventory.api.countOf('cobblestone')).toBe(0)
      const owner = yield* commit.coordinator.snapshot(
        commit.playerStorageOwnerId,
        PlayerStorageSnapshotSchema,
      )
      expect(
        countPlayerStorageItem(
          Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(owner.state),
          'cobblestone',
        ),
      ).toBe(1)
      expect(yield* store.blockAt(floor)).toBeUndefined()
      expect(
        Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(yield* inventory.api.storageSnapshot),
      ).toStrictEqual(localBefore)
      expect(yield* roster.api.count).toBe(0)
    }),
  )
})

// ---------------------------------------------------------------------------
// The mob half of the slice.
//
// `stages/registration.ts` carried a headed paragraph for the whole of this
// repository's life saying THE CREEPER IS NOT RUN HERE, because running it needs
// a roster and a roster is mc-sim's. mc-sim built it. What follows is the slice
// that paragraph was describing: a creeper spawns through the spawn rule, lights
// its fuse as the player walks up, detonates exactly once, the blast lands on the
// mob beside it, that mob's drop reaches the outbox, the crater's blocks enter the
// falling-block queue, and the roster settles empty.
//
// A STAND-IN: the roster, `test/support/entity-manager-double.ts`, typed by this
// repository's mirror of mc-sim's `EntityManager` and pinned against the real
// interface by `test/entity-manager-mirror.test.ts`. It reproduces the three
// allocation properties of mc-sim's `sweepRoster` deliberately, because the
// headline property below — "the idle frame does no work" — is a claim about
// allocation rather than about contents.
// ---------------------------------------------------------------------------

/** Chunk (0, 0), so that a creeper's whole 3-block crater is resident. */
const creeperAt: BlockPosition = fixtureBlockPosition(5, 64, 5)
const bystanderAt: Position = fixturePosition(7, 64, 5)
/** 25 blocks off in XZ, which is inside `hostile-spawn`'s 24..40 band. */
const playerFar: Position = fixturePosition(25, 64, 5)
/** Two blocks from the creeper and four from the bystander: one lights, one does not. */
const playerNear: Position = fixturePosition(3, 64, 5)

/** In the crater (distance 1), and the creeper's floor. */
const craterFloor: BlockPosition = fixtureBlockPosition(5, 63, 5)
/** In the crater at exactly the radius (distance 3), and it is holding sand up. */
const craterLedge: BlockPosition = fixtureBlockPosition(5, 67, 5)
/** Outside the crater (distance 4), resting on the ledge. */
const ledgeSand: BlockPosition = fixtureBlockPosition(5, 68, 5)

/**
 * A candidate cell that `canHostileSpawnAt` says yes to.
 *
 * Every field is somebody else's fact and the test is playing all of them:
 * the configured night window, block light zero, a stone floor with two cells of
 * air, and a horizontal distance of 30 blocks.
 *
 * These tests keep OFFERING candidates through the inbox even though
 * `domain/entities/mob-spawn-search.ts` now gathers them for real. That is
 * deliberate: an offered cell states every fact in one literal, so a test about
 * the CAP or about a refusal reason is not also a test of the ring's geometry.
 * The search has its own file (`test/mob-spawn-search.test.ts`) and its own
 * end-to-end case below.
 */
const legalCandidate = {
  groundBlock: STONE,
  footBlock: AIR_BLOCK_ID,
  headBlock: AIR_BLOCK_ID,
  blockLight: 0,
  skyLight: SkyLightLevel(0),
  biome: 'PLAINS',
  timeOfDay: 0.9,
  distanceToPlayerBlocksXZ: 30,
} as const

const attemptAt = (feetPosition: Position, kind: EntityKind = CREEPER_KIND): MobSpawnAttempt => ({
  candidate: legalCandidate,
  // Named explicitly rather than defaulted. `MobSpawnAttempt` carries a kind
  // because the spawner now produces more than one hostile, and a test that let
  // the field be implicit would stop noticing which mob it asked for.
  kind,
  feetPosition,
})

const offerSpawns = (
  state: { readonly spawnAttempts: Ref.Ref<ReadonlyArray<MobSpawnAttempt>> },
  attempts: ReadonlyArray<MobSpawnAttempt>,
): Effect.Effect<void> =>
  Ref.update(state.spawnAttempts, (pending) => [...pending, ...attempts])

/**
 * A quarter of a second per frame, for the reason `test/mob.test.ts` gives:
 * quarter-seconds are exact in binary, so "six steps reach 1.5" is arithmetic
 * rather than a rounding coincidence.
 */
const STRIDE = DeltaTimeSecs(0.25)

/**
 * Put the world at noon so exposed fixture cells fail the hostile sky-light
 * rule. The scheduled search can still run; spawn-specific behavior is tested
 * separately below and in `test/mob-spawn-search.test.ts`.
 *
 * `domain/entities/mob-spawn-search.ts` is paced by registered-stage passes, and
 * daylight surface cells are rejected by the sky-light approximation. Set the
 * fraction explicitly so these tests do not depend on the TimeService default.
 *
 */
const daylight = (time: TimeServiceApi): Effect.Effect<void> =>
  time.setTimeOfDay(InterpolationFraction(NOON_FRACTION))

describe('the mob slice, through the stage registration', () => {
  it.effect('routes daylight Overworld passive and Nether hostile candidates through the registered entity owner', () =>
    Effect.gen(function* () {
      const routeSpawn = (dimension: 'overworld' | 'nether', kind: EntityKind) =>
        Effect.gen(function* () {
          const target = fixturePosition(0.5, 64, 0.5)
          const { store, state, player, time, stages, commit } = yield* slice(world([]))
          yield* movePlayerAndSyncOwner(player.api, commit.coordinator, target)
          yield* setPlayerDimensionAndSyncOwner(player.api, commit.coordinator, dimension)
          const candidate: SpawnCandidate = {
            ...legalCandidate,
            dimension,
            biome: dimension === 'nether' ? 'NETHER' : 'PLAINS',
            timeOfDay: NOON_FRACTION,
          }
          const attempt: MobSpawnAttempt = { candidate, kind, feetPosition: target }
          const allowedKinds = new Set<EntityKind>(
            dimension === 'nether' ? NETHER_HOSTILE_KINDS : PASSIVE_MOB_KINDS,
          )
          expect(allowedKinds.has(attempt.kind)).toBe(true)
          expect(attempt.candidate.dimension).toBe(dimension)
          yield* daylight(time)

          const entitiesBefore = yield* readGameplayEntityRoster(commit.coordinator)
          const revisionBefore = yield* commit.coordinator.revision
          yield* Ref.set(state.spawnAttempts, [attempt])
          const entitiesStage = stages.filter((stage) => stage.id === GAMEPLAY_STAGE_IDS.entities)
          yield* runFrame(entitiesStage, STRIDE)
          const entitiesAfter = yield* readGameplayEntityRoster(commit.coordinator)
          expect(entitiesAfter.entities.length).toBeGreaterThan(0)
          expect(entitiesAfter.entities.every((entity) => allowedKinds.has(entity.kind))).toBe(true)
          expect(entitiesAfter.entities.length).toBeLessThanOrEqual(
            dimension === 'nether' ? MAX_HOSTILE_COUNT : MAX_PASSIVE_COUNT,
          )
          expect(entitiesBefore.entities).toStrictEqual([])
          expect(yield* Ref.get(state.spawnAttempts)).toStrictEqual([])
          expect(yield* commit.coordinator.revision).toBe(revisionBefore + 1)
          expect((yield* store.calls).reads).toBe(0)
        })

      yield* routeSpawn('overworld', PASSIVE_MOB_KINDS[0])
      yield* routeSpawn('nether', NETHER_HOSTILE_KINDS[0])
    }),
  )

  it.effect('a creeper spawns, lights, detonates once, and the blast reaches the world', () =>
    Effect.gen(function* () {
      const movementFloor = Array.from({ length: 5 }, (_value, index) => [
        fixtureBlockPosition(index + 3, 63, 5),
        STONE,
      ] as const)
      const { store, inventory, state, player, time, stages, commit } = yield* slice(
        world([
          ...movementFloor,
          [craterLedge, STONE],
          [ledgeSand, SAND],
        ]),
      )
      yield* Ref.set(state.passiveInitialSpawnPending, false)

      // ---- the player is far away, and two creepers are offered ------------
      yield* daylight(time)
      yield* movePlayerAndSyncOwner(player.api, commit.coordinator, playerFar)
      yield* offerSpawns(state, [attemptAt(positionOfBlock(creeperAt)), attemptAt(bystanderAt)])
      yield* runFrame(stages, STRIDE)

      const spawnedRoster = yield* readGameplayEntityRoster(commit.coordinator)
      expect(spawnedRoster.entities.filter((entity) => entity.kind === CREEPER_KIND)).toHaveLength(2)
      const spawned = spawnedRoster.entities
      // A mob spawned this frame does not act this frame: the sweep runs before
      // the spawn, so both are dormant with full health and nothing has moved.
      expect(spawned.map((entity) => entity.behaviour)).toStrictEqual([
        hostileMobSnapshot(DORMANT_FUSE),
        hostileMobSnapshot(DORMANT_FUSE),
      ])
      expect(spawned.map((entity) => entity.healthPoints)).toStrictEqual([
        CREEPER_MAX_HEALTH,
        CREEPER_MAX_HEALTH,
      ])
      // `reads` is the per-frame portal probe (one per frame); see the
      // O(FRAMES) note on the idle-frame regression.
      expect(yield* store.calls).toStrictEqual({ reads: 1, writes: 0, peeks: 0 })

      // ---- the player walks up ---------------------------------------------
      yield* movePlayerAndSyncOwner(player.api, commit.coordinator, playerNear)
      yield* runFrames(stages, 5, DeltaTimeSecs(1 / 20))
      expect((yield* Ref.get(state.entityStageFaults)).pending).toStrictEqual([])

      // Lighting and burning are ONE step (`domain/mob/creeper-fuse.ts`). Five
      // fixed simulation ticks burn 0.25 seconds regardless of host frame delta.
      // The bystander is four blocks off — outside the three-block ignition
      // range — and is untouched.
      const lit = (yield* readGameplayEntityRoster(commit.coordinator)).entities
      expect(lit[0]?.behaviour).toMatchObject({
        _tag: 'HostileMob',
        behaviour: { _tag: 'Lit', burnedSecs: 0.25 },
        ageTicks: 5,
      })
      expect(lit[1]?.behaviour).toMatchObject({
        _tag: 'HostileMob',
        behaviour: DORMANT_FUSE,
        ageTicks: 5,
      })

      // The bystander is outside ignition range but SM3 closes the horizontal gap.
      expect(lit[1]).not.toBe(spawned[1])
      expect(lit[1]?.feetPosition.y).toBe(64)
      expect(Math.hypot((lit[1]?.feetPosition.x ?? 7) - 3, (lit[1]?.feetPosition.z ?? 5) - 5)).toBeLessThan(4)
      expect(Math.hypot((lit[1]?.feetPosition.x ?? 7) - 3, (lit[1]?.feetPosition.z ?? 5) - 5)).toBeGreaterThan(3)

      // ---- twenty more fixed ticks -----------------------------------------
      // 25 ticks is 1.25 seconds; another five ticks cross the 1.5-second fuse.
      expect(CREEPER_FUSE_SECS).toBe(1.5)
      yield* runFrames(stages, 20, DeltaTimeSecs(1 / 20))
      const advancedFuse = (yield* readGameplayEntityRoster(commit.coordinator)).entities[0]?.behaviour
      expect(advancedFuse).toMatchObject({
        _tag: 'HostileMob',
        behaviour: { _tag: 'Lit' },
        ageTicks: 25,
      })
      const burnedSecs = isHostileMobSnapshot(advancedFuse) && advancedFuse.behaviour?._tag === 'Lit'
        ? advancedFuse.behaviour.burnedSecs
        : Number.NaN
      expect(burnedSecs).toBeCloseTo(1.25, 10)

      const beforeBlast = yield* store.calls
      yield* Ref.set(state.rollSeed, 3)
      yield* runFrames(stages, 5, DeltaTimeSecs(1 / 20))

      // ---- the roster settles ----------------------------------------------
      // The creeper is gone because it detonated; the bystander is gone because
      // the blast killed it. Two blocks from a creeper is 24 damage against 20
      // health, and that number is `domain/mob/explosion.ts`'s curve rather than
      // this file's arithmetic.
      expect(explosionDamageAmount(CREEPER_EXPLOSION_POWER, 2)).toBe(24)
      expect((yield* readGameplayEntityRoster(commit.coordinator)).entities).toHaveLength(0)

      // A zero count is valid for creeper gunpowder, and the self-destructing
      // creeper never drops. Any item here can only come from the bystander.
      const mobDrops = yield* Ref.get(state.mobDrops)
      expect(mobDrops.length).toBeLessThanOrEqual(1)
      expect(mobDrops.every((drop) =>
        drop.item === 'gunpowder' && drop.count >= 1 && drop.count <= 2 && drop.source === spawned[1]?.id,
      )).toBe(true)
      expect(yield* inventory.api.countOf('cobblestone')).toBe(0)

      // ---- the crater emptied its cells, and only those --------------------
      expect(yield* store.blockAt(craterFloor)).toBeUndefined()
      // The ledge went too, and the sand that was resting on it FELL — in the
      // same frame, through the falling-block queue, because `disturb` is the
      // only way block work enters and the crater fed it. This is the property
      // `domain/mob/explosion.ts` predicted: 「a blast under a desert leaves the
      // sand hanging」 unless the crater disturbs.
      expect(yield* store.blockAt(ledgeSand)).toBeUndefined()
      expect(yield* store.blockAt(craterLedge)).toBe(SAND)

      // The movement window reads terrain for both creepers on each fixed tick;
      // the portal probe also reads once per pass. The crater reads each cell to
      // enforce block resistance, then writes each readable non-resistant cell.
      expect(beforeBlast.reads).toBeGreaterThanOrEqual(6)
      expect(beforeBlast.peeks).toBeGreaterThan(0)
      const craterCellCount = craterCells(creeperAt, CREEPER_EXPLOSION_POWER).length
      const afterBlast = yield* store.calls
      expect(afterBlast.reads).toBeGreaterThanOrEqual(beforeBlast.reads + craterCellCount)
      expect(afterBlast.writes).toBe(3)
    }),
  )

  it.effect('a zombie spawns with zombie health and no behaviour state', () =>
    Effect.gen(function* () {
      const { state, player, time, stages, commit } = yield* slice(world([]))

      yield* daylight(time)
      yield* movePlayerAndSyncOwner(player.api, commit.coordinator, playerFar)
      yield* offerSpawns(state, [attemptAt(positionOfBlock(creeperAt), ZOMBIE_KIND)])
      yield* runFrame(stages, STRIDE)

      const [zombie] = (yield* readGameplayEntityRoster(commit.coordinator)).entities
      expect(zombie?.kind).toBe(ZOMBIE_KIND)
      expect(zombie?.healthPoints).toBe(20)
      expect(zombie?.behaviour).toStrictEqual(hostileMobSnapshot(undefined))
    }),
  )

  it.effect('REGRESSION: unruled mobs stay zero-copy while a creeper follows its SM3 path', () =>
    Effect.gen(function* () {
      // THE PROPERTY THE WHOLE DESIGN PROTECTS, and the mob-side twin of the
      // idle-frame test above. mc-sim's sweep returns the ARGUMENT roster when
      // nothing changed and allocates no array; the one allocation it cannot
      // remove is the `{ transition, emit }` record the step function returns,
      // and `domain/entities/mob-frame.ts` shares that too. A stage that built a
      // fresh one per mob would be completely correct and would hand back
      // per-mob-per-frame garbage on the frame path — DN-GP-1's mistake made out
      // of objects instead of block reads.
      const movementFloor = Array.from({ length: 8 }, (_value, index) => [
        fixtureBlockPosition(index + 3, 63, 5),
        STONE,
      ] as const)
      const { store, roster, state, player, stages, commit } = yield* slice(world(movementFloor))

      // Three mobs this repository has no rule for, and one dormant creeper on
      // a loaded floor. It starts outside the 3-block ignition range and well
      // inside the 128-block despawn radius.
      const pig = EntityKind('pig')
      yield* Effect.forEach([0, 1, 2], (index) =>
        roster.api.spawn({
          kind: pig,
          feetPosition: fixturePosition(index, 64, 0 ),
          healthPoints: EntityHealthPoints(10),
          behaviour: undefined,
        }),
      )
      yield* roster.api.spawn({
        kind: CREEPER_KIND,
        feetPosition: fixturePosition(10, 64, 5),
        healthPoints: EntityHealthPoints(CREEPER_MAX_HEALTH),
        behaviour: DORMANT_FUSE,
      })
      yield* syncGameplayRosterOwner(commit.coordinator, roster, OVERWORLD_DIMENSION)
      yield* movePlayerAndSyncOwner(player.api, commit.coordinator, playerNear)

      const before = yield* readGameplayEntityRoster(commit.coordinator)
      const revisionBefore = yield* commit.coordinator.revision
      const entitiesStage = stages.filter((stage) => stage.id === GAMEPLAY_STAGE_IDS.entities)
      yield* runFrames(entitiesStage, 10, STRIDE)
      expect((yield* Ref.get(state.entityStageFaults)).pending).toStrictEqual([])

      const after = yield* readGameplayEntityRoster(commit.coordinator)
      expect(after.entities.slice(0, 3)).toStrictEqual(before.entities.slice(0, 3))
      const creeperAfter = after.entities[3]?.feetPosition
      const distanceAfter = creeperAfter === undefined
        ? undefined
        : Math.hypot(creeperAfter.x - 3, creeperAfter.z - 5)
      expect(distanceAfter).toBeLessThan(7)
      expect(yield* commit.coordinator.revision).toBeGreaterThan(revisionBefore)

      // One shared ignored result plus the hostile mob's changed movement result.
      // The count is per sweep, so this is the last frame's result.
      const calls = yield* roster.calls
      expect(calls.distinctStepObjects).toBe(0)
      expect(calls.sweeps).toBe(0)
      expect(calls.despawns).toBe(0)

      // SM3 reads the loaded floor to path and step the creeper. The unruled
      // pigs are absent from that movement work.
      expect((yield* store.calls).peeks).toBeGreaterThan(0)
      expect(yield* Ref.get(state.mobDrops)).toStrictEqual([])
    }),
  )

  it.effect('a mob past the despawn radius is swept, and leaves nothing behind', () =>
    Effect.gen(function* () {
      // The other end of the spawn rule's budget. A despawn is NOT a death:
      // nobody killed it, so `domain/mob/mob-drop.ts` is never consulted and the
      // outbox stays empty. Getting this wrong would have a player's inventory
      // fill up with the gunpowder of mobs they never met.
      const { roster, state, player, stages, commit } = yield* slice(world([]))

      yield* roster.api.spawn({
        kind: CREEPER_KIND,
        feetPosition: fixturePosition(DESPAWN_DISTANCE_BLOCKS + 1, 64, 0 ),
        healthPoints: EntityHealthPoints(CREEPER_MAX_HEALTH),
        behaviour: DORMANT_FUSE,
      })
      const kept = yield* roster.api.spawn({
        kind: CREEPER_KIND,
        // Exactly at the boundary. The comparison is STRICTLY GREATER, which the
        // reference's oracle pins and `domain/mob/hostile-despawn.ts` ports.
        feetPosition: fixturePosition(DESPAWN_DISTANCE_BLOCKS, 64, 0 ),
        healthPoints: EntityHealthPoints(CREEPER_MAX_HEALTH),
        behaviour: DORMANT_FUSE,
      })
      yield* syncGameplayRosterOwner(commit.coordinator, roster, OVERWORLD_DIMENSION)

      yield* movePlayerAndSyncOwner(player.api, commit.coordinator, fixturePosition(0, 64, 0 ))
      yield* runFrame(stages, STRIDE)

      expect((yield* readGameplayEntityRoster(commit.coordinator)).entities.map((entity) => entity.id)).toStrictEqual([kept.id])
      expect(yield* Ref.get(state.mobDrops)).toStrictEqual([])
    }),
  )

  it.effect('the population cap is a live census, re-read for every candidate', () =>
    Effect.gen(function* () {
      // `domain/mob/hostile-spawn.ts` leaves the difficulty cap to this layer.
      // `countOfKind` is
      // that census. The cap is re-read per attempt rather than hoisted, because
      // the frame in which the last slot is taken is the only frame in which the
      // cap is the thing being tested.
      const { roster, state, player, time, stages, commit } = yield* slice(world([]))
      yield* daylight(time)
      yield* movePlayerAndSyncOwner(player.api, commit.coordinator, playerFar)

      const offered = MAX_HOSTILE_COUNT + 4
      yield* offerSpawns(
        state,
        Array.from({ length: offered }, (_, index) => attemptAt(fixturePosition(index, 64, 5))),
      )
      yield* runFrame(stages, STRIDE)

      const candidates = (yield* readGameplayEntityRoster(commit.coordinator)).entities
      expect(candidates.filter((entity) => entity.kind === CREEPER_KIND)).toHaveLength(MAX_HOSTILE_COUNT)

      // The owner candidate is the stage's live census. A hoisted count would
      // have allowed all attempts through; only the configured normal cap may be committed.
      expect((yield* roster.calls).censuses).toBe(0)
    }),
  )

  it.effect('a refused cell spawns nothing, and daylight is a refusal like any other', () =>
    Effect.gen(function* () {
      // The night gate is `domain/day-night.ts`'s and is called rather than
      // re-derived: its header records the reference shipping a fresh world that
      // spawned at midnight with daylight-immune hostiles camped on the respawn
      // point — an unrecoverable death loop on world creation.
      const { roster, state, player, stages, commit } = yield* slice(world([]))
      yield* movePlayerAndSyncOwner(player.api, commit.coordinator, playerFar)

      yield* offerSpawns(state, [
        { candidate: { ...legalCandidate, timeOfDay: 0.5, skyLight: SkyLightLevel(15) }, kind: CREEPER_KIND, feetPosition: positionOfBlock(creeperAt) },
        { candidate: { ...legalCandidate, blockLight: 8 }, kind: CREEPER_KIND, feetPosition: positionOfBlock(creeperAt) },
        { candidate: { ...legalCandidate, distanceToPlayerBlocksXZ: 4 }, kind: CREEPER_KIND, feetPosition: positionOfBlock(creeperAt) },
        { candidate: { ...legalCandidate, groundBlock: AIR_BLOCK_ID }, kind: CREEPER_KIND, feetPosition: positionOfBlock(creeperAt) },
        { candidate: { ...legalCandidate, blockLight: Number.NaN }, kind: CREEPER_KIND, feetPosition: positionOfBlock(creeperAt) },
      ])
      yield* runFrame(stages, STRIDE)

      expect((yield* readGameplayEntityRoster(commit.coordinator)).entities).toHaveLength(0)
      // The inbox was CONSUMED, not merely read: a candidate offered between a
      // get and a set would be dropped without a trace (DN-GP-10).
      expect(yield* Ref.get(state.spawnAttempts)).toStrictEqual([])
      expect((yield* roster.calls).spawns).toBe(0)
    }),
  )

  it.effect('the drop is deterministic: two runs of one scenario produce the same loot', () =>
    Effect.gen(function* () {
      // plan.md §5.1-3 makes determinism the precondition for using the
      // reference's tests as an oracle, and `domain/frame-rolls.ts` is where
      // randomness enters a frame so that this holds. The creeper's own table
      // never consults a roll — `domain/mob/mob-drop.ts` says so — so what this
      // pins is the SEED PLUMBING: the same scenario advances the same generator
      // by the same number of draws.
      const run = Effect.gen(function* () {
        const floorCells = Array.from({ length: 5 }, (_value, index) => [
          fixtureBlockPosition(index + 3, 63, 5),
          STONE,
        ] as const)
        const { roster, state, player, stages, commit } = yield* slice(world(floorCells))
        yield* roster.api.spawn({
          kind: CREEPER_KIND,
          feetPosition: positionOfBlock(creeperAt),
          healthPoints: EntityHealthPoints(CREEPER_MAX_HEALTH),
          behaviour: DORMANT_FUSE,
        })
        yield* roster.api.spawn({
          kind: CREEPER_KIND,
          feetPosition: bystanderAt,
          healthPoints: EntityHealthPoints(CREEPER_MAX_HEALTH),
          behaviour: DORMANT_FUSE,
        })
        yield* syncGameplayRosterOwner(commit.coordinator, roster, OVERWORLD_DIMENSION)
        yield* movePlayerAndSyncOwner(player.api, commit.coordinator, playerNear)
        yield* runFrames(stages, 29, DeltaTimeSecs(1 / 20))
        yield* Ref.set(state.rollSeed, 3)
        yield* runFrame(stages, DeltaTimeSecs(1 / 20))

        return {
          drops: yield* Ref.get(state.mobDrops),
          seed: yield* Ref.get(state.rollSeed),
        }
      })

      const first = yield* run
      const second = yield* run

      expect(first.drops).toHaveLength(1)
      const [drop] = first.drops
      expect(drop).toMatchObject({
        item: 'gunpowder',
        count: 1,
        source: 'e:1',
        kind: CREEPER_KIND,
      })
      const blastDistance = drop === undefined
        ? undefined
        : Math.hypot(drop.at.x - 5, drop.at.z - 5)
      expect(blastDistance).toBeLessThanOrEqual(2)
      expect(second).toStrictEqual(first)
    }),
  )
})

// ---------------------------------------------------------------------------
// The enderman half of the slice.
//
// `domain/mob/enderman-teleport.ts` was written, tested against the reference's
// oracle in `test/mob.test.ts`, and then called by nothing at all — the same
// position `domain/mob/creeper-fuse.ts` was in before mc-sim published a roster.
// The stated blocker was that `endermanTeleportUrge` wants `damagedThisStep` and
// `stuckTicks` and 「mc-sim's entity has neither field」, which was true of
// `EntityState`'s three fields and irrelevant: mc-sim carries per-mob rule state
// on a TYPE PARAMETER that this repository instantiates, so a flag about a mob
// belongs on `MobBehaviour` and needed no change in mc-sim to put there.
//
// What follows is the wiring that argument was hiding. One of the two facts turns
// out to be measurable and the other does not, and the tests below pin both
// answers rather than only the good one.
// ---------------------------------------------------------------------------

/** Four blocks from the creeper: inside the blast, and a long way from killed. */
const endermanAt: Position = fixturePosition(9, 64, 5)

/**
 * An enderman's health at spawn.
 *
 * A LOCAL NUMBER AND NOT A CONSTANT, on purpose. A per-kind maximum is the rules
 * tier's (`CREEPER_MAX_HEALTH` says so, quoting mc-sim's §7-6), but nothing on
 * this side of the line spawns an enderman — see `ENDERMAN_KIND` — so a
 * `ENDERMAN_MAX_HEALTH` would be an exported constant with no producer, which is
 * the shape `domain/mob/shulker-shell.ts` refuses for `SHULKER_FORCED_CLOSED_TICKS`.
 * Forty is vanilla's; the test needs only "survives ten damage".
 */
const ENDERMAN_HEALTH = 40

/**
 * The first seed whose draw sequence does what a scenario needs.
 *
 * Searched rather than hard-coded, and the predicates below are written out of
 * the RULE's own constants and functions. A literal seed would be a number
 * nobody could check, and would silently stop meaning what its comment said the
 * day `nextRoll` or the teleport band moved.
 *
 * The bound is not arbitrary. MINSTD's first output is `16807 * seed` while that
 * product stays under the modulus, so scanning upward from 1 walks the FIRST ROLL
 * linearly through `[0, 1)` and runs out of roll space at `2^31 - 1` over 16807 —
 * a little under 128 thousand. Anything beyond that would be re-searching rolls
 * the scan has already offered, and a search that stopped at, say, twenty
 * thousand would silently be unable to ask for a first roll above 0.16.
 */
const MAX_SEED_SEARCH = Math.ceil(2_147_483_647 / 16_807)

const seedSuchThat = (accept: (seed: number) => boolean): number => {
  for (let seed = 1; seed <= MAX_SEED_SEARCH; seed += 1) {
    if (accept(seed)) {
      return seed
    }
  }
  throw new Error('no seed at all produces the draw sequence this scenario needs')
}

/** A loaded terrain snapshot where the second geometrically valid landing is safe. */
const teleportTerrain = (
  current: Position,
  anchor: Position,
  rolls: ReadonlyArray<number>,
) => {
  const candidates = endermanTeleportCandidates(current, anchor, rolls)
  const destination = candidates[1]
  if (destination === undefined) throw new Error('scenario needs two teleport candidates')
  return {
    destination,
    initial: world([[fixtureBlockPosition(destination.x, destination.y - 1, destination.z), STONE]]),
    loaded: [...new Set(candidates.flatMap((candidate) => [
      chunkKeyOf(fixtureBlockPosition(candidate.x, candidate.y - 1, candidate.z)),
      chunkKeyOf(fixtureBlockPosition(candidate.x, candidate.y, candidate.z)),
      chunkKeyOf(fixtureBlockPosition(candidate.x, candidate.y + 1, candidate.z)),
    ]))],
  }
}

const blocksApart = (from: Position, to: Position): number =>
  Math.hypot(from.x - to.x, from.y - to.y, from.z - to.z)

/** The one entity in the gameplay owner. `[0]` rather than a search: an id is not the point. */
const soleEntity = (coordinator: WorldCommitCoordinatorApi) =>
  Effect.map(readGameplayEntityRoster(coordinator), (roster) => roster.entities[0])

describe('the enderman slice: a rule that returns a displacement, run over a roster', () => {
  it.effect('WIRING: a restless enderman closes on the player, and lands in the 8..32 band', () =>
    Effect.gen(function* () {
      // THE TEST THAT FAILS IF THE WIRING IS ABSENT. Before this change the sweep
      // ignored every mob that was not a creeper, so the enderman below stayed
      // exactly where it was spawned for as many frames as anyone cared to run.
      // A seed whose FIRST roll passes the 5% chase gate and whose next
      // thirty-two find an offset inside the band. Both halves are the rule's own
      // arithmetic, so this is a scenario rather than a magic number.
      const seed = seedSuchThat((candidate) => {
        const urge = nextRoll(candidate)
        return (
          urge.roll < ENDERMAN_CHASE_TELEPORT_CHANCE &&
          endermanTeleportCandidates(endermanAt, playerNear, drawRolls(urge.seed, ENDERMAN_TELEPORT_ROLLS).rolls)
            .length >= 2
        )
      })
      const urge = nextRoll(seed)
      const terrain = teleportTerrain(
        endermanAt,
        playerNear,
        drawRolls(urge.seed, ENDERMAN_TELEPORT_ROLLS).rolls,
      )
      const { roster, state, player, stages, commit } = yield* slice(terrain.initial, terrain.loaded)

      yield* roster.api.spawn({
        kind: ENDERMAN_KIND,
        feetPosition: endermanAt,
        healthPoints: EntityHealthPoints(ENDERMAN_HEALTH),
        behaviour: hostileMobSnapshot(STEADY_ENDERMAN, { endermanAnger: {
          target: EntityId('mx-gameplay:player-avatar'), stareTicks: 5, expiresAt: SimulationTick(1000),
        }, ecosystem: { ...initialEcosystemMobState(), provoked: true } }),
      })
      yield* syncGameplayRosterOwner(commit.coordinator, roster, OVERWORLD_DIMENSION)
      yield* movePlayerAndSyncOwner(player.api, commit.coordinator, playerNear)
      yield* Ref.set(state.rollSeed, seed)
      yield* runFrame(stages, STRIDE)

      const moved = yield* soleEntity(commit.coordinator)

      // THE ANCHOR IS THE PLAYER, and that is the half of the rule the reference
      // lost: `reason: 'restless'` carries `anchor: 'target'`, so this is an
      // APPROACH — 8 to 32 blocks from you, from whatever distance it started at
      // — and not an escape. Measured against the player rather than against
      // where it stood, which is what tells the two anchors apart.
      expect(moved?.feetPosition).toStrictEqual(terrain.destination)
      const reach = blocksApart(moved?.feetPosition ?? endermanAt, playerNear)
      expect(reach).toBeGreaterThanOrEqual(ENDERMAN_TELEPORT_MIN_BLOCKS)
      expect(reach).toBeLessThanOrEqual(ENDERMAN_TELEPORT_MAX_BLOCKS)

      // ...and it kept its own altitude. `domain/mob/enderman-teleport.ts`
      // returns no `y` at all, and the reference copies the ANCHOR's — which puts
      // an approaching enderman at the player's altitude, usually inside rock.
      expect(moved?.feetPosition.y).toBe(endermanAt.y)

      // The seed advanced by the urge plus the whole search budget, and by
      // nothing else: an enderman that decided to go is what moved the generator.
      expect(yield* Ref.get(state.rollSeed)).toBe(
        drawRolls(nextRoll(seed).seed, ENDERMAN_TELEPORT_ROLLS).seed,
      )
    }),
  )

  it.effect('WIRING: a creeper’s blast marks the enderman beside it, and it flees on the next frame', () =>
    Effect.gen(function* () {
      // The whole path, end to end and across a frame boundary: the fuse ends,
      // `resolveBlasts` damages a bystander and arms its flinch, and the NEXT
      // sweep reads the flinch, rolls the 30%, and moves the mob. Two stages of
      // one frame plus one more frame, none of it re-implemented here.
      // A neutral enderman draws no chase roll before the blast. Its first draw
      // on the next frame must pass the 30% damage gate and find an offset.
      const seed = seedSuchThat((candidate) => {
        const flee = nextRoll(candidate)
        return (
          flee.roll < ENDERMAN_DAMAGE_TELEPORT_CHANCE &&
          endermanTeleportCandidates(endermanAt, endermanAt, drawRolls(flee.seed, ENDERMAN_TELEPORT_ROLLS).rolls)
            .length >= 2
        )
      })
      const flee = nextRoll(seed)
      const terrain = teleportTerrain(
        endermanAt,
        endermanAt,
        drawRolls(flee.seed, ENDERMAN_TELEPORT_ROLLS).rolls,
      )
      const { roster, state, player, stages, commit } = yield* slice(terrain.initial, terrain.loaded)

      yield* roster.api.spawn({
        kind: CREEPER_KIND,
        feetPosition: positionOfBlock(creeperAt),
        // One fixed tick from the end, so the next stage pass detonates.
        healthPoints: EntityHealthPoints(CREEPER_MAX_HEALTH),
        behaviour: { _tag: 'Lit', burnedSecs: 1.45 },
      })
      yield* roster.api.spawn({
        kind: ENDERMAN_KIND,
        feetPosition: endermanAt,
        healthPoints: EntityHealthPoints(ENDERMAN_HEALTH),
        behaviour: STEADY_ENDERMAN,
      })
      yield* syncGameplayRosterOwner(commit.coordinator, roster, OVERWORLD_DIMENSION)
      yield* movePlayerAndSyncOwner(player.api, commit.coordinator, playerNear)
      yield* Ref.set(state.rollSeed, seed)

      yield* runFrame(stages, STRIDE)

      // ---- the blast landed, and it is the ONE blow this repository measures --
      // Four blocks from a creeper is 10 damage against 40 health, and that
      // number is `domain/mob/explosion.ts`'s curve rather than this file's
      // arithmetic. The creeper is gone; the enderman is hurt and now REMEMBERS
      // being hurt, which is the field mc-sim's `EntityState` was said not to
      // have.
      expect(explosionDamageAmount(CREEPER_EXPLOSION_POWER, 4)).toBe(10)
      const struck = yield* soleEntity(commit.coordinator)
      expect((yield* readGameplayEntityRoster(commit.coordinator)).entities).toHaveLength(1)
      expect(struck?.healthPoints ?? 0).toBe(ENDERMAN_HEALTH - 10)
      expect(struck?.behaviour).toBe(STRUCK_ENDERMAN)
      // It has NOT moved yet: the blast is resolved after the sweep, so the
      // answer is a frame late and that is the design rather than a lag.
      expect(struck?.feetPosition).toStrictEqual(endermanAt)

      yield* runFrame(stages, STRIDE)

      // ---- and on the next frame it flees ------------------------------------
      // THE ANCHOR IS ITSELF. `reason: 'damaged'` carries `anchor: 'self'`, so
      // this is measured from where it was STANDING — the opposite of the
      // restless case above, and the distinction the reference makes by passing a
      // different argument at each of two call sites and recording it nowhere.
      const fled = yield* soleEntity(commit.coordinator)
      expect(fled?.feetPosition).toStrictEqual(terrain.destination)
      const escape = blocksApart(fled?.feetPosition ?? endermanAt, endermanAt)
      expect(escape).toBeGreaterThanOrEqual(ENDERMAN_TELEPORT_MIN_BLOCKS)
      expect(escape).toBeLessThanOrEqual(ENDERMAN_TELEPORT_MAX_BLOCKS)
      expect(fled?.feetPosition.y).toBe(endermanAt.y)

      // ...and the blow is SPENT. Keeping it would re-roll the same hit on every
      // later frame until one of them came up under 0.3, teleporting a mob for
      // damage it took ten seconds ago.
      expect(fled?.behaviour).toBe(STEADY_ENDERMAN)
    }),
  )

  it.effect('a hurt enderman that fails its 30% roll stays put — and still forgets the blow', () =>
    Effect.gen(function* () {
      // `endermanTeleportUrge`'s damage branch SHORT-CIRCUITS, which
      // `test/mob.test.ts` pins on the rule; this is the frame honouring it. The
      // interesting half is the second assertion: `Stay` must still consume the
      // flinch, or a cornered enderman becomes one that escapes every hit
      // eventually.
      //
      // It also exercises the constant the reference never ran: its only
      // damage-side caller passes a hard-coded roll of `0`, so `0 < 0.3` is
      // always true and a hurt enderman there teleports EVERY time. The frame
      // feeds a real roll, which is what makes the 30% a behaviour rather than a
      // comment.
      const { roster, state, stages, commit } = yield* slice(world([]))

      const seed = seedSuchThat(
        (candidate) => nextRoll(candidate).roll >= ENDERMAN_DAMAGE_TELEPORT_CHANCE,
      )

      const spawned = yield* roster.api.spawn({
        kind: ENDERMAN_KIND,
        feetPosition: endermanAt,
        healthPoints: EntityHealthPoints(ENDERMAN_HEALTH),
        behaviour: STRUCK_ENDERMAN,
      })
      yield* syncGameplayRosterOwner(commit.coordinator, roster, OVERWORLD_DIMENSION)
      // No target at all, so nothing but the flinch can make it act — the chase
      // lane does not run, and the damage branch anchors on `self` and needs no
      // player.
      yield* Ref.set(state.rollSeed, seed)
      yield* runFrame(stages, STRIDE)

      const settled = yield* soleEntity(commit.coordinator)
      expect(settled?.feetPosition).toStrictEqual(spawned.feetPosition)
      expect(settled?.behaviour).toBe(STEADY_ENDERMAN)

      // Exactly one roll was drawn: the urge said `Stay`, so the thirty-two-roll
      // search budget was never touched.
      expect(yield* Ref.get(state.rollSeed)).toBe(nextRoll(seed).seed)
    }),
  )

  it.effect('REGRESSION: endermen that stay cost one shared step object', () =>
    Effect.gen(function* () {
      // Neutral endermen do not chase, allocate chase steps, or draw chase rolls.
      const { roster, state, stages, commit } = yield* slice(world([]))

      const seed = 7
      yield* Ref.set(state.rollSeed, seed)

      yield* Effect.forEach([0, 1, 2], (index) =>
        roster.api.spawn({
          kind: ENDERMAN_KIND,
          feetPosition: fixturePosition(index, 64, 0 ),
          healthPoints: EntityHealthPoints(ENDERMAN_HEALTH),
          behaviour: STEADY_ENDERMAN,
        }),
      )
      yield* syncGameplayRosterOwner(commit.coordinator, roster, OVERWORLD_DIMENSION)
      const before = yield* readGameplayEntityRoster(commit.coordinator)
      const revisionBefore = yield* commit.coordinator.revision
      const entitiesStage = stages.filter((stage) => stage.id === GAMEPLAY_STAGE_IDS.entities)
      yield* runFrames(entitiesStage, 10, STRIDE)

      const after = yield* readGameplayEntityRoster(commit.coordinator)
      expect(after).toStrictEqual(before)
      expect(yield* commit.coordinator.revision).toBe(revisionBefore)
      const calls = yield* roster.calls
      expect(calls.distinctStepObjects).toBe(0)
      expect(calls.sweeps).toBe(0)
      expect(yield* Ref.get(state.rollSeed)).toBe(seed)
    }),
  )

  it.effect('DECIDED AND PINNED: standing still is not being stuck — no 41-frame clock', () =>
    Effect.gen(function* () {
      // `ENDERMAN_STUCK_TELEPORT_TICKS = 40` is the one branch of the rule the
      // frame cannot reach, and the temptation is to reach it anyway by counting
      // frames in which `feetPosition` did not change. Nothing in this repository
      // writes a mob's position except the teleport itself, so that counter would
      // be true for every mob on every frame: every enderman in the world would
      // teleport once every 41 frames, on a measurement carrying no information.
      //
      // So the frame passes zero, and this is what pins the decision — sixty
      // consecutive frames with a target and no blow, in which the ONLY thing
      // that can move the mob is the 5% chase roll. A frame counter would have
      // moved it on the 41st.
      const { roster, state, player, stages, commit } = yield* slice(world([]))

      const frames = 60
      const seed = seedSuchThat((candidate) => {
        let cursor = candidate
        for (let frame = 0; frame < frames; frame += 1) {
          const draw = nextRoll(cursor)
          if (draw.roll < ENDERMAN_CHASE_TELEPORT_CHANCE) {
            return false
          }
          cursor = draw.seed
        }
        return true
      })

      yield* roster.api.spawn({
        kind: ENDERMAN_KIND,
        feetPosition: endermanAt,
        healthPoints: EntityHealthPoints(ENDERMAN_HEALTH),
        behaviour: STEADY_ENDERMAN,
      })
      yield* syncGameplayRosterOwner(commit.coordinator, roster, OVERWORLD_DIMENSION)
      yield* movePlayerAndSyncOwner(player.api, commit.coordinator, playerNear)
      yield* Ref.set(state.rollSeed, seed)
      yield* runFrames(stages, frames, STRIDE)

      expect((yield* soleEntity(commit.coordinator))?.feetPosition).toStrictEqual(endermanAt)
    }),
  )

  it.effect('the teleport is deterministic: two runs of one scenario land in the same place', () =>
    Effect.gen(function* () {
      // The property `domain/frame-rolls.ts` exists for, applied to the first rule
      // in this repository that draws a roll on the FRAME path rather than on a
      // death. The seed is threaded through the sweep as a local cursor rather
      // than as a `Ref`, so "two runs agree" is also what pins that the cursor is
      // handed back rather than dropped.
      const seed = seedSuchThat((candidate) => {
        const urge = nextRoll(candidate)
        return urge.roll < ENDERMAN_CHASE_TELEPORT_CHANCE
          && endermanTeleportCandidates(
            endermanAt,
            playerNear,
            drawRolls(urge.seed, ENDERMAN_TELEPORT_ROLLS).rolls,
          ).length >= 2
      })
      const urge = nextRoll(seed)
      const terrain = teleportTerrain(
        endermanAt,
        playerNear,
        drawRolls(urge.seed, ENDERMAN_TELEPORT_ROLLS).rolls,
      )

      const run = Effect.gen(function* () {
        const { roster, state, player, stages, commit } = yield* slice(terrain.initial, terrain.loaded)
        yield* roster.api.spawn({
          kind: ENDERMAN_KIND,
          feetPosition: endermanAt,
          healthPoints: EntityHealthPoints(ENDERMAN_HEALTH),
          behaviour: hostileMobSnapshot(STEADY_ENDERMAN, { endermanAnger: {
            target: EntityId('mx-gameplay:player-avatar'), stareTicks: 5, expiresAt: SimulationTick(1000),
          }, ecosystem: { ...initialEcosystemMobState(), provoked: true } }),
        })
        yield* syncGameplayRosterOwner(commit.coordinator, roster, OVERWORLD_DIMENSION)
        yield* movePlayerAndSyncOwner(player.api, commit.coordinator, playerNear)
        yield* Ref.set(state.rollSeed, seed)
        yield* runFrames(stages, 1, STRIDE)

        return {
          position: (yield* soleEntity(commit.coordinator))?.feetPosition,
          seed: yield* Ref.get(state.rollSeed),
        }
      })

      const first = yield* run
      const second = yield* run

      expect(second).toStrictEqual(first)
      // The run has to actually reach the teleport, or it asserts nothing but
      // that two motionless mobs agree.
      expect(first.position).not.toStrictEqual(endermanAt)
      expect(first.seed).not.toBe(DEFAULT_ROLL_SEED)
    }),
  )

  it.effect('REGRESSION: a mob whose behaviour does not match its kind runs no rule at all', () =>
    Effect.gen(function* () {
      // `repairMobBehaviour` enforces the kind/behaviour agreement on the LOAD
      // path; `spawn` has no such guard, so the frame path enforces it too. The
      // failure this prevents is not cosmetic: dispatching on the tag alone would
      // make a pig carrying a fuse explode, and a creeper carrying a flinch
      // consult the teleport rule instead of burning down.
      const { roster, state, player, stages, commit } = yield* slice(world([]))

      const pig = EntityKind('pig')
      yield* roster.api.spawn({
        kind: pig,
        feetPosition: endermanAt,
        healthPoints: EntityHealthPoints(10),
        behaviour: STRUCK_ENDERMAN,
      })
      yield* roster.api.spawn({
        kind: CREEPER_KIND,
        feetPosition: positionOfBlock(creeperAt),
        healthPoints: EntityHealthPoints(CREEPER_MAX_HEALTH),
        behaviour: STRUCK_ENDERMAN,
      })
      yield* roster.api.spawn({
        kind: ENDERMAN_KIND,
        feetPosition: bystanderAt,
        healthPoints: EntityHealthPoints(ENDERMAN_HEALTH),
        // Two blocks from the player, which is well inside ignition range.
        behaviour: DORMANT_FUSE,
      })
      yield* syncGameplayRosterOwner(commit.coordinator, roster, OVERWORLD_DIMENSION)
      yield* movePlayerAndSyncOwner(player.api, commit.coordinator, playerNear)

      const before = yield* readGameplayEntityRoster(commit.coordinator)
      const revisionBefore = yield* commit.coordinator.revision
      const entitiesStage = stages.filter((stage) => stage.id === GAMEPLAY_STAGE_IDS.entities)
      yield* runFrames(entitiesStage, 10, STRIDE)

      // Nothing burned, nothing moved, nothing exploded, and the generator never
      // turned. The roster is the array it was.
      expect(yield* readGameplayEntityRoster(commit.coordinator)).toStrictEqual(before)
      expect(yield* commit.coordinator.revision).toBe(revisionBefore)
      expect((yield* roster.calls).distinctStepObjects).toBe(0)
      expect(yield* Ref.get(state.rollSeed)).toBe(DEFAULT_ROLL_SEED)
      expect(yield* Ref.get(state.mobDrops)).toStrictEqual([])
    }),
  )
})

describe('the crater is the other radius, and it is the falling-block queue’s newest source', () => {
  it.effect('destroys blocks out to floor(power), not out to the damage radius', () =>
    Effect.sync(() => {
      // `domain/mob/explosion.ts` warns about exactly this call site: the
      // reference damages out to `power * 2` = 6 and destroys out to
      // `Math.floor(power)` = 3, and the temptation at a crater is to reach for
      // the one that is already in scope.
      expect(craterRadius(CREEPER_EXPLOSION_POWER)).toBe(3)

      const cells = craterCells({ x: 0, y: 64, z: 0 }, CREEPER_EXPLOSION_POWER)
      // A SOLID Euclidean sphere: every integer offset with dx² + dy² + dz² <= 9,
      // boundary included, which is 123 cells and not the 343 of the cube.
      expect(cells.length).toBe(123)
      expect(cells).toContainEqual({ x: 3, y: 64, z: 0 })
      expect(cells).not.toContainEqual({ x: 3, y: 65, z: 0 })

      // TOTAL, in the inert direction: a power that is not a number has no
      // crater rather than a `NaN` bound that empties the loop by accident.
      expect(craterCells({ x: 0, y: 0, z: 0 }, Number.NaN)).toStrictEqual([])
      expect(craterCells({ x: Number.NaN, y: 0, z: 0 }, 3)).toStrictEqual([])
      expect(craterRadius(0)).toBe(0)
    }),
  )

  it.effect('emits in y-major, then x, then z order, which is the nesting the queue relies on', () =>
    Effect.sync(() => {
      // The test above counts the sphere and asks `toContainEqual`, and both of
      // those are blind to the NESTING: reversing two of the three loops keeps
      // exactly the same 123 cells and leaves every assertion in it green.
      //
      // The order is not incidental. `domain/interactions/explosion-crater.ts`
      // states it — y outermost, then x, then z — because
      // `domain/falling-block.ts`'s pending set is a native insertion-ordered
      // `Set` and `takeBatch` returns a PREFIX of it. Two blasts that disturb
      // the same cells in a different order hand the falling-block pass a
      // different batch, so the nesting is what makes that queue an oracle.
      //
      // Stated as a property of the sequence rather than as a transcribed list,
      // so it cannot agree with a wrong table the way a golden array would.
      const cells = craterCells({ x: 0, y: 64, z: 0 }, CREEPER_EXPLOSION_POWER)

      const ascends = cells.every((cell, index) => {
        const previous = cells[index - 1]
        if (previous === undefined) {
          return true
        }
        if (previous.y !== cell.y) {
          return previous.y < cell.y
        }
        if (previous.x !== cell.x) {
          return previous.x < cell.x
        }
        return previous.z < cell.z
      })
      expect(ascends).toBe(true)

      // The two poles of the sphere, which is where the outermost loop starts
      // and ends. A y/x swap moves both of them.
      expect(cells[0]).toStrictEqual({ x: 0, y: 61, z: 0 })
      expect(cells[cells.length - 1]).toStrictEqual({ x: 0, y: 67, z: 0 })
    }),
  )

  it.effect('a blast in open sky enqueues nothing, because `Unchanged` did not dirty', () =>
    Effect.gen(function* () {
      // The interactions stage's rule, applied to a new writer: queueing a
      // disturbance for a write that changed nothing is how a cheap event
      // becomes a per-tick workload. A creeper detonating in mid-air writes air
      // over air 123 times and must leave the queue empty.
      const { store, roster, state, player, stages, commit } = yield* slice(world([]))

      yield* roster.api.spawn({
        kind: CREEPER_KIND,
        feetPosition: positionOfBlock(creeperAt),
        healthPoints: EntityHealthPoints(CREEPER_MAX_HEALTH),
        // One fixed tick from the end, so the next stage pass detonates.
        behaviour: { _tag: 'Lit', burnedSecs: 1.45 },
      })
      yield* syncGameplayRosterOwner(commit.coordinator, roster, OVERWORLD_DIMENSION)
      yield* movePlayerAndSyncOwner(player.api, commit.coordinator, playerNear)
      yield* runFrame(stages, STRIDE)

      expect((yield* readGameplayEntityRoster(commit.coordinator)).entities).toHaveLength(0)
      const craterCellCount = craterCells(creeperAt, CREEPER_EXPLOSION_POWER).length
      expect((yield* store.calls).writes).toBe(0)
      expect((yield* Ref.get(state.fallingBlocks)).pending.size).toBe(0)
      // The crater reads once per cell; beyond those, only the portal probe
      // reads. The falling-block pass had an empty batch and touched no cells.
      expect((yield* store.calls).reads).toBe(craterCellCount + 1)
    }),
  )
})

describe('the stage supplies its rolls from a seed', () => {
  const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src')

  it.effect('REGRESSION-PROOF BY SHAPE: nothing on the frame path reads a random number or a clock', () =>
    Effect.sync(() => {
      // `test/mob.test.ts` reads `domain/mob/` and fails on `Math.random`, which
      // is what makes "the rules take their rolls as parameters" enforceable
      // rather than aspirational. Wiring those rules into a stage is exactly the
      // moment somebody reaches for the global generator to feed them — the
      // reference did, in the application layer, twice
      // (`interaction-melee-handler.ts:185`, `interaction-mob-drops.ts:18`), and
      // that is why its drops cannot be replayed.
      //
      // So the same check now covers the code that CALLS the rules. The clock
      // half of it duplicates `pnpm check:deps` on purpose: two gates, and the
      // one that runs in the test suite is the one a developer sees first.
      const directories = ['stages', 'domain/entities', 'domain/interactions']
      const files = [
        path.join(repositoryRoot, 'domain/frame-rolls.ts'),
        ...directories.flatMap((directory) =>
          readdirSync(path.join(repositoryRoot, directory))
            .filter((name) => name.endsWith('.ts'))
            .map((name) => path.join(repositoryRoot, directory, name)),
        ),
      ]
      expect(files.length).toBeGreaterThan(4)

      for (const file of files) {
        const source = readFileSync(file, 'utf8')
        const offending = source
          .split('\n')
          .filter((line) => !line.trimStart().startsWith('*') && !line.trimStart().startsWith('//'))
          .filter(
            (line) =>
              line.includes('Math.random') ||
              line.includes('Date.now') ||
              line.includes('performance.now'),
          )

        expect({ file: path.relative(repositoryRoot, file), offending }).toStrictEqual({
          file: path.relative(repositoryRoot, file),
          offending: [],
        })
      }
    }),
  )
})

// ---------------------------------------------------------------------------
// The mining site, end to end: swing, loot, place, cascade
// ---------------------------------------------------------------------------

/**
 * THE LOOP THE PREVIEW'S 「採掘場」 SCREEN IS ABOUT, and the one plan.md §3.11
 * names as the first of its three: 「掘る / 置く / ドロップ確認」.
 *
 * It could not be written before, and the reason is worth keeping: the
 * interactions stage held one rule, `breakBlock`, and pushed the byte it
 * returned into an outbox. So "dig" was real, "drop" was "the block that was
 * there", and "place" did not exist at all — `apps/preview-mining-site/site.ts`
 * carried a `pokeBlock` that wrote the store directly and said so in the HUD.
 *
 * All three run here, through the shipped registrations, in one frame each.
 */
describe('the mining site slice: dig, drop, place', () => {
  const cell: BlockPosition = fixtureBlockPosition(4, 64, 3)
  const under: BlockPosition = fixtureBlockPosition(4, 63, 3)
  const fullCobblestoneWithPickaxe = () =>
    brimming('cobblestone').map((slot, index) =>
      index === 0 ? itemStack('wooden_pickaxe', StackCount(1)) : slot,
    )

  const requestPlace = (
    state: { readonly pendingPlacements: Ref.Ref<ReadonlyArray<PlacementRequest>> },
    position: BlockPosition,
    heldItem: PlacementRequest['heldItem'],
  ): Effect.Effect<void> =>
    Ref.update(state.pendingPlacements, (queue): ReadonlyArray<PlacementRequest> => [
      ...queue,
      { positionKey: blockPositionKeyOf(fixtureBlockPosition(position.x, position.y, position.z)), heldItem },
    ])

  it.effect('a pickaxe turns a stone block into cobblestone in the outbox', () =>
    Effect.gen(function* () {
      const { store, inventory, roster, state, stages, commit } = yield* miningSlice(
        world([
          [under, STONE],
          [cell, STONE],
        ]),
        ['0,0'],
        oneInventoryItem('wooden_pickaxe'),
      )
      const localBefore = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(
        yield* inventory.api.storageSnapshot,
      )

      // Bare-handed first: the swing lands, the block goes, and NOTHING is
      // yielded. That is the tool gate, and it is the half of this change that
      // is invisible from a screenshot.
      yield* requestBreak(state, cell)
      yield* runFrame(stages)
      expect(yield* store.blockAt(cell)).toBeUndefined()
      expect(yield* inventory.api.countOf('cobblestone')).toBe(0)
      expect(
        countPlayerStorageItem(
          yield* readPlayerStorageOwner(commit.coordinator, commit.playerStorageOwnerId),
          'cobblestone',
        ),
      ).toBe(0)

      // ...and with a pickaxe, against the block below.
      yield* requestWoodenPickaxeMine(state, under)
      yield* runFrame(stages)
      expect(yield* inventory.api.countOf('cobblestone')).toBe(0)
      expect(
        countPlayerStorageItem(
          yield* readPlayerStorageOwner(commit.coordinator, commit.playerStorageOwnerId),
          'cobblestone',
        ),
      ).toBe(1)
      expect(yield* roster.api.count).toBe(0)
      expect(
        Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(yield* inventory.api.storageSnapshot),
      ).toStrictEqual(localBefore)
    }),
  )

  it.effect('places a block back, spends the item, and the cascade picks it up', () =>
    Effect.gen(function* () {
      const floorLevel: BlockPosition = fixtureBlockPosition(4, 60, 3)
      const { store, state, stages } = yield* slice(
        world([[floorLevel, STONE]]),
        ['0,0'],
        onePlacementItem('sand'),
      )

      yield* requestPlace(state, cell, 'sand')
      yield* runFrame(stages)

      // The item left the stack exactly once...
      expect(yield* Ref.get(state.consumedItems)).toStrictEqual(['sand'])
      // ...and the sand is already one cell lower, because `gameplay:entities`
      // runs `after` `gameplay:interactions` and the placement disturbed the
      // cell UNDER what it wrote.
      expect(yield* store.blockAt(cell)).toBeUndefined()
      expect(yield* store.blockAt(fixtureBlockPosition(4, 63, 3))).toBe(SAND)
    }),
  )

  // The whole loop, in the order a player does it, in ONE frame — which is the
  // claim the `after` edges make and the thing an array-ordered runner would
  // pass anyway. `test/support/frame-runner.ts` resolves the constraints, so
  // this is evidence about the edges.
  it.effect('dig then place, in one frame, with both outboxes correct', () =>
    Effect.gen(function* () {
      const placementAndPickaxe = onePlacementItem('sand').map((slot, index) =>
        index === 1 ? itemStack('wooden_pickaxe', StackCount(1)) : slot,
      )
      const { store, inventory, roster, state, stages, commit } = yield* miningSlice(
        world([
          [under, STONE],
          [cell, STONE],
        ]),
        ['0,0'],
        placementAndPickaxe,
      )
      const localBefore = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(
        yield* inventory.api.storageSnapshot,
      )

      yield* requestWoodenPickaxeMine(state, cell, 1)
      yield* requestPlace(state, cell, 'sand')
      yield* runFrame(stages)

      expect(yield* inventory.api.countOf('cobblestone')).toBe(0)
      expect(
        countPlayerStorageItem(
          yield* readPlayerStorageOwner(commit.coordinator, commit.playerStorageOwnerId),
          'cobblestone',
        ),
      ).toBe(1)
      expect(yield* roster.api.count).toBe(0)
      expect(
        Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(yield* inventory.api.storageSnapshot),
      ).toStrictEqual(localBefore)
      expect(yield* Ref.get(state.consumedItems)).toStrictEqual(['sand'])
      // The sand rests on the stone that was already under the cell, so nothing
      // cascades and the queue is empty again.
      expect(yield* store.blockAt(cell)).toBe(SAND)
      expect((yield* Ref.get(state.fallingBlocks)).pending.size).toBe(0)
    }),
  )

  /* The committed mining result reaches the player-storage owner without a local mirror. */
  it.effect('the loot chain reaches the player-storage owner — the §2.3-1 worked example, end to end', () =>
    Effect.gen(function* () {
      const { inventory, roster, state, stages, commit } = yield* miningSlice(
        world([[cell, STONE]]),
        ['0,0'],
        oneInventoryItem('wooden_pickaxe'),
      )
      const localBefore = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(
        yield* inventory.api.storageSnapshot,
      )

      yield* requestWoodenPickaxeMine(state, cell)
      yield* runFrame(stages)

      const ownerStorage = yield* readPlayerStorageOwner(commit.coordinator, commit.playerStorageOwnerId)
      expect(countPlayerStorageItem(ownerStorage, 'cobblestone')).toBe(1)
      expect(
        Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(yield* inventory.api.storageSnapshot),
      ).toStrictEqual(localBefore)
      expect(yield* inventory.api.countOf('cobblestone')).toBe(0)

      // Nothing in this repository holds the total. The frame state has no
      // inventory; `test/stage-registration.test.ts` pins the whole key list.
      expect(Object.keys(state)).not.toContain('inventory')

      // The owner accepted the whole stack, so no dropped-item owner record exists.
      const droppedStorage = yield* readDroppedItemsOwner(
        commit.coordinator,
        commit.droppedItemsOwnerId,
      )
      expect(droppedStorage.items).toStrictEqual([])
      expect(yield* roster.api.count).toBe(0)
    }),
  )

  it.effect('commits mining, tool wear, and inventory or drop output atomically (fast-check)', () =>
    Effect.promise(async () => {
      const verifyScenario = (cascadeHeight: number, inventoryFull: boolean, conflict: boolean) =>
        Effect.gen(function* () {
          // Vanilla fixture: stone mined with a wooden pickaxe yields cobblestone,
          // and unsupported sand falls. https://minecraft.wiki/w/Stone
          // https://minecraft.wiki/w/Sand https://minecraft.wiki/w/Wooden_Pickaxe
          const mineAt = Schema.decodeUnknownSync(BlockPositionSchema)(cell)
          const floorAt = Schema.decodeUnknownSync(BlockPositionSchema)(under)
          const stone = Schema.decodeUnknownSync(BlockIdSchema)(STONE)
          const sand = Schema.decodeUnknownSync(BlockIdSchema)(SAND)
          const cascade = Array.from({ length: cascadeHeight }, (_, index) =>
            Schema.decodeUnknownSync(BlockPositionSchema)({
              x: mineAt.x,
              y: mineAt.y + index + 1,
              z: mineAt.z,
            }),
          )
          const initialBlocks = new Map<string, BlockId>([
            [blockPositionKeyOf(mineAt), stone],
            [blockPositionKeyOf(floorAt), stone],
            ...cascade.map((position) => [blockPositionKeyOf(position), sand] as const),
          ])
          const inventorySlots = inventoryFull
            ? brimming('cobblestone').map((slot, index) =>
                index === 0 ? itemStack('wooden_pickaxe', StackCount(1)) : slot,
              )
            : oneInventoryItem('wooden_pickaxe')
          const { store, roster, player, time, state, inventory, commit } = yield* slice(
            initialBlocks,
            ['0,0'],
            inventorySlots,
          )
          const miningOwners = yield* withMiningDroppedItemsOwner(
            store.api,
            inventory.api,
            commit.coordinator,
            commit.playerStorageOwnerId,
          )
          let commitAttempts = 0
          const coordinator: WorldCommitCoordinatorApi = {
            ...miningOwners.coordinator,
            commit: (request) => {
              commitAttempts += 1
              const prepared = conflict
                ? (() => {
                    const expectedRevision = Schema.decodeUnknownSync(WorldRevisionSchema)(
                      request.expectedRevision + 1,
                    )
                    return {
                      ...request,
                      expectedRevision,
                      ...(request.blockWrite === undefined
                        ? {}
                        : {
                            blockWrite: {
                              ...request.blockWrite,
                              expectedWorldRevision: expectedRevision,
                            },
                          }),
                    }
                  })()
                : request
              return miningOwners.coordinator.commit(prepared)
            },
          }
          const stageCommit = {
            ...commit,
            coordinator,
            droppedItemsOwnerId: miningOwners.droppedItemsOwnerId,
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
            stageCommit,
          )
          const playerBefore = yield* coordinator.snapshot(
            commit.playerStorageOwnerId,
            PlayerStorageSnapshotSchema,
          )
          const droppedBefore = yield* coordinator.snapshot(
            miningOwners.droppedItemsOwnerId,
            DroppedItemOwnerSnapshotSchema,
          )
          const playerStorageBefore = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(
            playerBefore.state,
          )
          const droppedStorageBefore = Schema.decodeUnknownSync(DroppedItemOwnerSnapshotSchema)(
            droppedBefore.state,
          )
          const localStorageBefore = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(
            yield* inventory.api.storageSnapshot,
          )
          expect(playerStorageBefore).toStrictEqual(localStorageBefore)
          const toolBefore = playerStorageBefore.inventoryDurability[0]
          if (toolBefore === undefined || toolBefore === null) {
            throw new Error('the wooden pickaxe fixture has no durability')
          }
          const worldRevisionBefore = Schema.decodeUnknownSync(WorldRevisionSchema)(
            yield* coordinator.revision,
          )
          const dimensionRevisionBefore = Schema.decodeUnknownSync(DimensionRevisionSchema)(
            yield* coordinator.dimensionRevision(MINING_DIMENSION),
          )
          const rollSeedBefore = yield* Ref.get(state.rollSeed)

          yield* requestBlockBreak(
            state,
            mineAt,
            { heldTier: 'wooden' },
            { dimension: MINING_DIMENSION, toolLocation: { _tag: 'Inventory', slotIndex: 0 } },
          )
          const interactions = stages.find(({ id }) => id === GAMEPLAY_STAGE_IDS.interactions)
          if (interactions === undefined) throw new Error('the interactions stage was not registered')
          yield* runFrame([interactions])

          const playerAfter = yield* coordinator.snapshot(
            commit.playerStorageOwnerId,
            PlayerStorageSnapshotSchema,
          )
          const droppedAfter = yield* coordinator.snapshot(
            miningOwners.droppedItemsOwnerId,
            DroppedItemOwnerSnapshotSchema,
          )
          const playerStorageAfter = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(
            playerAfter.state,
          )
          const droppedStorageAfter = Schema.decodeUnknownSync(DroppedItemOwnerSnapshotSchema)(
            droppedAfter.state,
          )
          const localStorageAfter = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(
            yield* inventory.api.storageSnapshot,
          )
          const worldRevisionAfter = Schema.decodeUnknownSync(WorldRevisionSchema)(
            yield* coordinator.revision,
          )
          const dimensionRevisionAfter = Schema.decodeUnknownSync(DimensionRevisionSchema)(
            yield* coordinator.dimensionRevision(MINING_DIMENSION),
          )
          const pending = yield* Ref.get(state.fallingBlocks)
          const expectedDisturbance = conflict ? [] : [blockPositionKeyOf(mineAt)]

          expect(commitAttempts).toBe(1)
          expect(localStorageAfter).toStrictEqual(localStorageBefore)
          expect(yield* inventory.deposits).toStrictEqual([])
          expect(yield* roster.api.count).toBe(0)
          expect(yield* Ref.get(state.consumedItems)).toStrictEqual([])
          expect(yield* Ref.get(state.unsupportedOperations)).toStrictEqual([])
          expect(yield* Ref.get(state.pendingBreaks)).toStrictEqual(
            conflict ? [blockPositionKeyOf(mineAt)] : [],
          )

          if (conflict) {
            const failures = yield* Ref.get(state.operationFailures)
            expect(failures).toHaveLength(1)
            const miningFailure = failures[0]
            if (miningFailure === undefined) throw new Error('the failed mining commit was not recorded')
            expect(miningFailure).toMatchObject({ operation: 'WorldCommit', subject: 'Mining' })
            const error = Schema.decodeUnknownSync(WorldCommitCoordinatorErrorSchema)(
              miningFailure.error,
            )
            expect(error._tag).toBe('WorldRevisionConflict')
            expect(playerStorageAfter).toStrictEqual(playerStorageBefore)
            expect(droppedStorageAfter).toStrictEqual(droppedStorageBefore)
            expect(worldRevisionAfter).toBe(worldRevisionBefore)
            expect(playerAfter.revision).toBe(playerBefore.revision)
            expect(dimensionRevisionAfter).toBe(dimensionRevisionBefore)
            expect(yield* store.blockAt(mineAt)).toBe(stone)
            expect(yield* store.blockAt(floorAt)).toBe(stone)
            for (const position of cascade) {
              expect(yield* store.blockAt(position)).toBe(sand)
            }
            expect(yield* Ref.get(state.rollSeed)).toBe(rollSeedBefore)
            expect([...pending.pending]).toStrictEqual(expectedDisturbance)
          } else {
            expect(yield* Ref.get(state.operationFailures)).toStrictEqual([])
            expect(playerAfter.revision).toBe(playerBefore.revision + 1)
            expect(worldRevisionAfter).toBe(worldRevisionBefore + 1)
            expect(dimensionRevisionAfter).toBe(dimensionRevisionBefore + 1)
            expect(yield* store.blockAt(mineAt)).toBeUndefined()
            expect(yield* store.blockAt(floorAt)).toBe(stone)
            for (const position of cascade) {
              expect(yield* store.blockAt(position)).toBe(sand)
            }
            const toolAfter = playerStorageAfter.inventoryDurability[0]
            if (toolAfter === undefined || toolAfter === null) {
              throw new Error('the wooden pickaxe disappeared from the player owner')
            }
            expect(toolAfter.current).toBe(toolBefore.current - 1)
            const inventoryAdded =
              countPlayerStorageItem(playerStorageAfter, 'cobblestone') -
              countPlayerStorageItem(playerStorageBefore, 'cobblestone')
            const droppedAdded =
              countDroppedOwnerItem(droppedStorageAfter, 'cobblestone') -
              countDroppedOwnerItem(droppedStorageBefore, 'cobblestone')
            expect(inventoryAdded + droppedAdded).toBe(1)
            expect(inventoryAdded).toBe(inventoryFull ? 0 : 1)
            expect(droppedAdded).toBe(inventoryFull ? 1 : 0)
            expect(yield* Ref.get(state.rollSeed)).toBe(
              drawRolls(rollSeedBefore, BLOCK_LOOT_ROLLS).seed,
            )
            expect([...pending.pending]).toStrictEqual(expectedDisturbance)

            const entitiesStage = stages.filter((stage) => stage.id === GAMEPLAY_STAGE_IDS.entities)
            yield* runFrames(entitiesStage, cascadeHeight + 1, STRIDE)
            for (let index = 0; index < cascadeHeight; index += 1) {
              expect(yield* store.blockAt(fixtureBlockPosition(mineAt.x, mineAt.y + index, mineAt.z))).toBe(sand)
            }
            expect(yield* store.blockAt(fixtureBlockPosition(mineAt.x, mineAt.y + cascadeHeight, mineAt.z))).toBeUndefined()
            expect((yield* Ref.get(state.fallingBlocks)).pending.size).toBe(0)
          }
        })

      await fc.assert(
        fc.asyncProperty(fc.integer({ min: 1, max: 4 }), async (cascadeHeight) => {
          const scenarios = [false, true].flatMap((inventoryFull) =>
            [false, true].map((conflict) => verifyScenario(cascadeHeight, inventoryFull, conflict)),
          )
          await Promise.all(scenarios.map((scenario) => Effect.runPromise(scenario)))
        }),
        { numRuns: 4 },
      )
    }),
  )

  /* One block loot stack with count 2 must add both glowstone dust items. */
  it.effect('preserves the loot table count for glowstone', () =>
    Effect.gen(function* () {
      const GLOWSTONE: BlockId = BlockId(15)
      // https://minecraft.wiki/w/Glowstone
      const { inventory, roster, state, stages, commit } = yield* miningSlice(
        world([[cell, GLOWSTONE]]),
      )
      const localBefore = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(
        yield* inventory.api.storageSnapshot,
      )

      // Bare hands: glowstone needs no tool, so this is the loot table's count
      // and nothing else. No fortune either — the roll budget is drawn, and
      // `NO_TOOL` carries no `fortuneLevel`, so the base count stands.
      yield* requestBreak(state, cell)
      yield* runFrame(stages)

      expect(yield* inventory.api.countOf('glowstone_dust')).toBe(0)
      expect(
        countPlayerStorageItem(
          yield* readPlayerStorageOwner(commit.coordinator, commit.playerStorageOwnerId),
          'glowstone_dust',
        ),
      ).toBe(2)
      expect(
        Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(yield* inventory.api.storageSnapshot),
      ).toStrictEqual(localBefore)
      expect(yield* roster.api.count).toBe(0)
    }),
  )

  it.effect('stores the full refused stack at the broken block', () =>
    Effect.gen(function* () {
      // https://minecraft.wiki/w/Stone https://minecraft.wiki/w/Wooden_Pickaxe
      const { inventory, roster, state, stages, store, commit } = yield* miningSlice(
        world([[cell, STONE]]),
        ['0,0'],
        fullCobblestoneWithPickaxe(),
      )
      const localBefore = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(
        yield* inventory.api.storageSnapshot,
      )

      yield* requestWoodenPickaxeMine(state, cell)
      yield* runFrame(stages)

      expect(yield* store.blockAt(cell)).toBeUndefined()
      expect(yield* inventory.api.countOf('cobblestone')).toBe(35 * 64)
      expect(
        countPlayerStorageItem(
          yield* readPlayerStorageOwner(commit.coordinator, commit.playerStorageOwnerId),
          'cobblestone',
        ),
      ).toBe(35 * 64)
      expect(
        yield* readDroppedItemsOwner(commit.coordinator, commit.droppedItemsOwnerId),
      ).toMatchObject({
        items: [{
          feetPosition: { ...cell, y: cell.y - 16 / 3600 },
          behaviour: { _tag: 'DroppedItem', item: 'cobblestone', count: 1, durability: null },
        }],
      })
      expect(
        Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(yield* inventory.api.storageSnapshot),
      ).toStrictEqual(localBefore)
      expect(yield* roster.api.count).toBe(0)
    }),
  )

  it.effect('stores only the part of a mined stack that the inventory refused', () =>
    Effect.gen(function* () {
      const GLOWSTONE: BlockId = BlockId(15)
      // https://minecraft.wiki/w/Glowstone
      const almostFull = brimming('glowstone_dust').map((slot, index) =>
        index === 0 ? itemStack('glowstone_dust', StackCount(63)) : slot,
      )
      const { inventory, roster, state, stages, commit } = yield* miningSlice(
        world([[cell, GLOWSTONE]]),
        ['0,0'],
        almostFull,
      )
      const localBefore = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(
        yield* inventory.api.storageSnapshot,
      )

      yield* requestBreak(state, cell)
      yield* runFrame(stages)

      expect(yield* inventory.api.countOf('glowstone_dust')).toBe(36 * 64 - 1)
      expect(
        countPlayerStorageItem(
          yield* readPlayerStorageOwner(commit.coordinator, commit.playerStorageOwnerId),
          'glowstone_dust',
        ),
      ).toBe(36 * 64)
      expect(
        yield* readDroppedItemsOwner(commit.coordinator, commit.droppedItemsOwnerId),
      ).toMatchObject({
        items: [{
          feetPosition: { ...cell, y: cell.y - 16 / 3600 },
          behaviour: { _tag: 'DroppedItem', item: 'glowstone_dust', count: 1, durability: null },
        }],
      })
      expect(
        Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(yield* inventory.api.storageSnapshot),
      ).toStrictEqual(localBefore)
      expect(yield* roster.api.count).toBe(0)
    }),
  )

  it.effect('commits each refused drop at its own break position in one frame', () =>
    Effect.gen(function* () {
      // https://minecraft.wiki/w/Stone https://minecraft.wiki/w/Wooden_Pickaxe
      const { inventory, roster, state, stages, commit } = yield* miningSlice(
        world([
          [cell, STONE],
          [under, STONE],
        ]),
        ['0,0'],
        fullCobblestoneWithPickaxe(),
      )
      const localBefore = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(
        yield* inventory.api.storageSnapshot,
      )

      const spawnTick = yield* Ref.get(state.tickCount)
      yield* requestWoodenPickaxeMine(state, cell)
      yield* requestWoodenPickaxeMine(state, under)
      yield* runFrame(stages)

      expect(yield* inventory.api.countOf('cobblestone')).toBe(35 * 64)
      expect(
        countPlayerStorageItem(
          yield* readPlayerStorageOwner(commit.coordinator, commit.playerStorageOwnerId),
          'cobblestone',
        ),
      ).toBe(35 * 64)
      const dropped = yield* readDroppedItemsOwner(commit.coordinator, commit.droppedItemsOwnerId)
      expect(dropped.items.map(({ feetPosition, behaviour }) => ({
        at: feetPosition,
        item: behaviour.item,
        count: behaviour.count,
        durability: behaviour.durability,
      }))).toStrictEqual([
        { at: { ...cell, y: cell.y - 16 / 3600 }, item: 'cobblestone', count: 1, durability: null },
        { at: { ...under, y: under.y - 16 / 3600 }, item: 'cobblestone', count: 1, durability: null },
      ])
      yield* expectTenTickPickupDelay(dropped, spawnTick, 2, 'overworld')
      expect(
        Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(yield* inventory.api.storageSnapshot),
      ).toStrictEqual(localBefore)
      expect(yield* roster.api.count).toBe(0)
    }),
  )

  it.effect('picks the refused owner drop up without a local inventory or roster mirror', () =>
    Effect.gen(function* () {
      // https://minecraft.wiki/w/Stone https://minecraft.wiki/w/Wooden_Pickaxe
      const { inventory, roster, state, stages, commit } = yield* miningSlice(
        world([[cell, STONE]]),
        ['0,0'],
        fullCobblestoneWithPickaxe(),
      )
      const localBefore = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(
        yield* inventory.api.storageSnapshot,
      )

      const spawnTick = yield* Ref.get(state.tickCount)
      yield* requestWoodenPickaxeMine(state, cell)
      yield* runFrame(stages)

      const minedStorage = yield* readPlayerStorageOwner(
        commit.coordinator,
        commit.playerStorageOwnerId,
      )
      const storageWithRoom = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)({
        ...minedStorage,
        inventory: {
          ...minedStorage.inventory,
          slots: minedStorage.inventory.slots.map((slot, index) =>
            index === 1 ? itemStack('cobblestone', StackCount(63)) : slot,
          ),
        },
      })
      yield* commit.coordinator.commit({
        expectedRevision: Schema.decodeUnknownSync(WorldRevisionSchema)(
          yield* commit.coordinator.revision,
        ),
        expectedDimensions: [],
        changes: [{ ownerId: commit.playerStorageOwnerId, state: storageWithRoom }],
      }).pipe(Effect.orDie)
      const pickup = Schema.decodeUnknownSync(DroppedItemPickupRequestSchema)({
        actor: 'vertical-slice-player',
        tick: 0,
        position: fixturePosition(cell.x + 0.5, cell.y, cell.z),
      })
      // The refused drop is held back for ten ticks; every earlier request leaves it on the ground.
      const requestPickupFrame = Effect.andThen(requestDroppedItemPickup(state, pickup), runFrame(stages))
      while ((yield* Ref.get(state.tickCount)) < spawnTick + 10) {
        yield* requestPickupFrame
        expect(
          (yield* readDroppedItemsOwner(commit.coordinator, commit.droppedItemsOwnerId)).items,
        ).toHaveLength(1)
      }
      yield* requestPickupFrame

      expect(
        countPlayerStorageItem(
          yield* readPlayerStorageOwner(commit.coordinator, commit.playerStorageOwnerId),
          'cobblestone',
        ),
      ).toBe(35 * 64)
      expect(
        (yield* readDroppedItemsOwner(commit.coordinator, commit.droppedItemsOwnerId)).items,
      ).toStrictEqual([])
      expect(
        Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(yield* inventory.api.storageSnapshot),
      ).toStrictEqual(localBefore)
      expect(yield* inventory.api.countOf('cobblestone')).toBe(35 * 64)
      expect(yield* inventory.deposits).toStrictEqual([])
      expect(yield* roster.api.count).toBe(0)
    }),
  )
})

/**
 * ITEM USE, through the shipped registration.
 *
 * plan.md §3.11's responsibility 1 names three verbs — 「採掘 / 設置 / アイテム使用」 —
 * and until this describe existed the third had no path through a frame at all.
 * `docs/testing.md` §3-1 recorded it as 「アイテム使用が無い」 and recorded the
 * ignition half of responsibility 6 in the same row.
 *
 * The claims here are about the WIRING, not about the two rules: `test/ignite.test.ts`
 * owns those. What is asserted below is that a request queued the way mc-render
 * will queue it reaches the rule, that the item is reported as used only when
 * something lit, and that it happens AFTER placements in the same frame.
 */
describe('the furnace slice: host-owned state crosses the interaction stage', () => {
  it.effect('bounds work, returns deferred time and drains the correlated plan once', () =>
    Effect.gen(function* () {
      const { state, stages } = yield* slice(world([]))
      const furnace = {
        ...emptyFurnaceState(),
        input: itemStack('raw_iron', 2),
        fuel: itemStack('coal', 1),
      }

      yield* requestFurnaceAdvance(state, 'furnace-1', furnace, 25)
      yield* runFrame(stages)

      const [result] = yield* drainItemUseResults(state)
      expect(result).toMatchObject({
        action: 'AdvanceFurnace',
        requestId: 'furnace-1',
        success: true,
        plan: {
          advancedSecs: MAX_FURNACE_ADVANCE_SECS,
          deferredSecs: 15,
          smeltedCount: 1,
          after: { output: itemStack('iron_ingot', 1) },
        },
      })
      expect(yield* drainItemUseResults(state)).toStrictEqual([])
    }),
  )

  it.effect('does not report an empty furnace as successful', () =>
    Effect.gen(function* () {
      const { state, stages } = yield* slice(world([]))

      yield* requestFurnaceAdvance(state, 'empty-furnace', emptyFurnaceState(), 10)
      yield* runFrame(stages)

      expect(yield* drainItemUseResults(state)).toMatchObject([
        { action: 'AdvanceFurnace', requestId: 'empty-furnace', success: false },
      ])
    }),
  )
})

describe('the bucket slice: item use atomically exchanges fluid and owner storage', () => {
  const source: BlockPosition = fixtureBlockPosition(12, 64, 12)

  it.effect('collects water in one owner and block commit before reporting completion', () =>
    Effect.gen(function* () {
      const { store, inventory, state, stages, commit } = yield* slice(
        world([[source, WATER]]),
        ['0,0'],
        oneBucketItem('bucket'),
      )
      const ownerBefore = yield* commit.coordinator.snapshot(
        commit.playerStorageOwnerId,
        PlayerStorageSnapshotSchema,
      )

      yield* requestBucketUse(state, 'collect-water', source, 'bucket', 'overworld')
      yield* runFrame(stages.filter((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions), DeltaTimeSecs(0))

      expect(yield* store.blockAt(source)).toBeUndefined()
      const ownerAfter = yield* commit.coordinator.snapshot(
        commit.playerStorageOwnerId,
        PlayerStorageSnapshotSchema,
      )
      expect(ownerAfter.revision).toBe(ownerBefore.revision + 1)
      expect(ownerAfter.state.inventory.slots).toStrictEqual(oneBucketItem('water_bucket'))
      expect(yield* inventory.api.countOf('bucket')).toBe(1)
      expect(yield* inventory.api.countOf('water_bucket')).toBe(0)
      expect(yield* drainItemUseResults(state)).toMatchObject([
        {
          action: 'UseBucket',
          requestId: 'collect-water',
          heldItem: 'bucket',
          success: true,
          outcome: { _tag: 'Collected', fluid: 'water', position: source },
        },
      ])
      expect(yield* drainItemUseResults(state)).toStrictEqual([])
    }),
  )

  it.effect('rejects a cross-dimension request without mutating world or owner state', () =>
    Effect.gen(function* () {
      const { store, inventory, state, stages, commit } = yield* slice(
        world([[source, WATER]]),
        ['0,0'],
        oneBucketItem('bucket'),
      )
      const ownerBefore = yield* commit.coordinator.snapshot(
        commit.playerStorageOwnerId,
        PlayerStorageSnapshotSchema,
      )

      yield* requestBucketUse(
        state,
        'wrong-dimension',
        source,
        'bucket',
        'overworld',
        'nether',
      )
      yield* runFrame(stages.filter((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions), DeltaTimeSecs(0))

      expect(yield* store.blockAt(source)).toBe(WATER)
      const ownerAfter = yield* commit.coordinator.snapshot(
        commit.playerStorageOwnerId,
        PlayerStorageSnapshotSchema,
      )
      expect(ownerAfter.revision).toBe(ownerBefore.revision)
      expect(ownerAfter.state).toStrictEqual(ownerBefore.state)
      expect(yield* inventory.api.countOf('bucket')).toBe(1)
      expect(yield* inventory.api.countOf('water_bucket')).toBe(0)
      expect(yield* drainItemUseResults(state)).toStrictEqual([
        {
          action: 'UseBucket',
          requestId: 'wrong-dimension',
          heldItem: 'bucket',
          success: false,
          outcome: {
            _tag: 'WrongDimension',
            activeDimension: 'overworld',
            targetDimension: 'nether',
          },
        },
      ])
    }),
  )
})

describe('the fishing slice: gameplay holds casts while the host owns settlement', () => {
  it.effect('casts, bites, and stores the catch without mutating host inventory', () =>
    Effect.gen(function* () {
      const { inventory, state, stages, commit } = yield* slice(
        world([]),
        ['0,0'],
        oneInventoryItem('fishing_rod'),
      )
      const localBefore = Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(
        yield* inventory.api.storageSnapshot,
      )

      yield* enqueueFishingCast(state, 'cast')
      yield* runFrame(stages)
      const [rawCast] = yield* drainItemUseResults(state)
      expect(Schema.decodeUnknownSync(GameplayFishingItemUseResultSchema)(rawCast)).toStrictEqual({
        action: 'CastFishing',
        requestId: 'cast',
        success: true,
        outcome: undefined,
      })

      const seedAfterCast = yield* Ref.get(state.rollSeed)
      yield* enqueueFishingCast(state, 'duplicate-cast')
      yield* runFrame(stages)
      expect(yield* drainItemUseResults(state)).toStrictEqual([])
      expect(yield* Ref.get(state.rollSeed)).toBe(seedAfterCast)
      expect(yield* Ref.get(state.operationFailures)).toMatchObject([
        {
          operation: 'PlanBuild',
          subject: 'Fishing',
          error: {
            _tag: 'FishingInvalidState',
            actor: FISHING_ACTOR,
            operation: 'cast',
            reason: 'rod-already-active',
          },
        },
      ])

      yield* enqueueFishingAdvance(state, 'bite', 120, true)
      yield* runFrame(stages)
      const [rawAdvance] = yield* drainItemUseResults(state)
      expect(Schema.decodeUnknownSync(GameplayFishingItemUseResultSchema)(rawAdvance)).toStrictEqual({
        action: 'AdvanceFishing',
        requestId: 'bite',
        success: true,
        outcome: { _tag: 'Bite', bobber: FISHING_BOBBER },
      })

      yield* Ref.set(state.tickCount, 7)
      yield* requestFishingReel(state, 'reel', FISHING_ACTOR)
      yield* runFrame(stages)
      const [rawReel] = yield* drainItemUseResults(state)
      const reel = Schema.decodeUnknownSync(GameplayFishingItemUseResultSchema)(rawReel)
      expect(reel).toMatchObject({ action: 'ReelFishing', requestId: 'reel', success: true })
      if (reel.action !== 'ReelFishing' || !reel.success || reel.outcome._tag !== 'Caught') {
        throw new Error('Expected a caught fishing result')
      }

      const storage = yield* readPlayerStorageOwner(commit.coordinator, commit.playerStorageOwnerId)
      expect(countPlayerStorageItem(storage, 'fishing_rod')).toBe(1)
      expect(countPlayerStorageItem(storage, reel.outcome.item)).toBe(1)
      expect(yield* inventory.api.countOf('fishing_rod')).toBe(1)
      expect(Schema.decodeUnknownSync(PlayerStorageSnapshotSchema)(
        yield* inventory.api.storageSnapshot,
      )).toStrictEqual(localBefore)
    }),
  )

  it.effect('returns the active bobber on cancellation and clears a cast lost with its water', () =>
    Effect.gen(function* () {
      const { state, stages } = yield* slice(world([]))

      yield* enqueueFishingCast(state, 'cast-to-cancel')
      yield* runFrame(stages)
      expect(Schema.decodeUnknownSync(GameplayFishingItemUseResultSchema)(
        (yield* drainItemUseResults(state))[0],
      )).toMatchObject({ action: 'CastFishing', success: true })

      yield* requestFishingCancel(state, 'cancel', FISHING_ACTOR)
      yield* runFrame(stages)
      expect(Schema.decodeUnknownSync(GameplayFishingItemUseResultSchema)(
        (yield* drainItemUseResults(state))[0],
      )).toStrictEqual({
        action: 'CancelFishing',
        requestId: 'cancel',
        success: true,
        outcome: { _tag: 'Cancelled', actor: FISHING_ACTOR, bobber: FISHING_BOBBER },
      })

      yield* enqueueFishingAdvance(state, 'after-cancel', 1, true)
      yield* runFrame(stages)
      expect(yield* drainItemUseResults(state)).toStrictEqual([])
      expect(yield* Ref.get(state.operationFailures)).toMatchObject([
        {
          operation: 'PlanBuild',
          subject: 'Fishing',
          error: { _tag: 'FishingInvalidState', operation: 'advance', reason: 'rod-not-active' },
        },
      ])
      yield* Ref.set(state.operationFailures, [])

      yield* enqueueFishingCast(state, 'cast-to-lose')
      yield* runFrame(stages)
      expect(Schema.decodeUnknownSync(GameplayFishingItemUseResultSchema)(
        (yield* drainItemUseResults(state))[0],
      )).toMatchObject({ action: 'CastFishing', success: true })

      yield* enqueueFishingAdvance(state, 'lose-water', 1, false)
      yield* runFrame(stages)
      expect(Schema.decodeUnknownSync(GameplayFishingItemUseResultSchema)(
        (yield* drainItemUseResults(state))[0],
      )).toStrictEqual({
        action: 'AdvanceFishing',
        requestId: 'lose-water',
        success: true,
        outcome: { _tag: 'Cancelled', reason: 'LostWater', bobber: FISHING_BOBBER },
      })

      yield* requestFishingReel(state, 'after-water-loss', FISHING_ACTOR)
      yield* runFrame(stages)
      expect(yield* drainItemUseResults(state)).toStrictEqual([])
      expect(yield* Ref.get(state.operationFailures)).toMatchObject([
        {
          operation: 'PlanBuild',
          subject: 'Fishing',
          error: { _tag: 'FishingInvalidState', operation: 'reel', reason: 'rod-not-active' },
        },
      ])
    }),
  )
})

describe('the ignition slice: an item use reaches the world', () => {
  const origin: BlockPosition = fixtureBlockPosition(4, 64, 3)

  const NETHER_PORTAL = Option.getOrUndefined(blockIdOf('nether_portal')) ?? BlockId(118)
  const FIRE = Option.getOrUndefined(blockIdOf('fire')) ?? BlockId(119)
  const OBSIDIAN = Option.getOrUndefined(blockIdOf('obsidian')) ?? BlockId(40)

  /** Every chunk the portal window peeks, so nothing is unreadable by accident. */
  const residentAround = (centre: BlockPosition): ReadonlyArray<string> =>
    chunkCoordsAround(centre, PORTAL_WINDOW_RADIUS).map(
      (coord) => `${String(coord.cx)},${String(coord.cz)}`,
    )

  const requestPlace = (
    state: { readonly pendingPlacements: Ref.Ref<ReadonlyArray<PlacementRequest>> },
    position: BlockPosition,
    heldItem: PlacementRequest['heldItem'],
  ): Effect.Effect<void> =>
    Ref.update(state.pendingPlacements, (queue): ReadonlyArray<PlacementRequest> => [
      ...queue,
      { positionKey: blockPositionKeyOf(fixtureBlockPosition(position.x, position.y, position.z)), heldItem },
    ])

  it.effect('a flint and steel on a finished frame lights the portal and spends the item', () =>
    Effect.gen(function* () {
      const ring = generatePortalLayout(origin, 'x', PortalWidth(2), PortalHeight(3)).frame
      const { store, state, stages, commit } = yield* slice(
        world(ring.map((cell) => [cell, OBSIDIAN] as const)),
        residentAround(origin),
        oneInventoryItem('flint_and_steel'),
      )
      const revisionBefore = yield* commit.coordinator.revision
      const ownerBefore = yield* readPlayerStorageOwner(commit.coordinator, commit.playerStorageOwnerId)
      const durabilityBefore = ownerBefore.inventoryDurability[0]
      if (durabilityBefore === null || durabilityBefore === undefined) {
        throw new Error('expected the flint and steel fixture to have durability')
      }

      yield* requestItemUse(state, 'portal-use', origin, 'flint_and_steel')
      yield* runFrame(stages.filter((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions))
      yield* runFrame(stages.filter((stage) => stage.id === GAMEPLAY_STAGE_IDS.goalProgress))
      expect((yield* getGoalProgressView(state, 'goal.7')).completed).toContain('portal-frame')

      expect(yield* commit.coordinator.revision).toBe(revisionBefore + 1)
      expect(yield* store.blockAt(origin)).toBe(NETHER_PORTAL)
      // The outbox, and it is NOT `consumedItems`: a placement takes the item
      // off the stack while this damages a slot by one point. Two verbs, two
      // lists — and this one stays a list for a reason the mining wiring made
      // sharper rather than weaker: mc-sim's published api has `add` and
      // `remove` and NO `damageSlot`, so half of this list has no method to
      // become a call to.
      expect(yield* Ref.get(state.usedItems)).toStrictEqual(['flint_and_steel'])
      expect(yield* Ref.get(state.consumedItems)).toStrictEqual([])
      const ownerAfter = yield* readPlayerStorageOwner(commit.coordinator, commit.playerStorageOwnerId)
      const durabilityAfter = ownerAfter.inventoryDurability[0]
      expect(durabilityAfter?.current).toBe(durabilityBefore.current - 1)
      const [result] = yield* drainItemUseResults(state)
      expect(result).toMatchObject({
        requestId: 'portal-use',
        heldItem: 'flint_and_steel',
        success: true,
        outcome: { _tag: 'Portal', outcome: { _tag: 'Lit' } },
      })
    }),
  )

  it.effect('replans a portal item use after a concurrent commit advances the owner revision', () =>
    Effect.gen(function* () {
      const ring = generatePortalLayout(origin, 'x', PortalWidth(2), PortalHeight(3)).frame
      const { store, state, roster, player, time, inventory, commit } = yield* slice(
        world(ring.map((cell) => [cell, OBSIDIAN] as const)),
        residentAround(origin),
        oneInventoryItem('flint_and_steel'),
      )
      const revisionBefore = yield* commit.coordinator.revision
      const ownerBefore = yield* readPlayerStorageOwner(commit.coordinator, commit.playerStorageOwnerId)
      let injected = false
      const racingCoordinator: WorldCommitCoordinatorApi = {
        ...commit.coordinator,
        commit: (request) => Effect.gen(function* () {
          if (!injected) {
            injected = true
            const trades = yield* commit.coordinator.snapshot(
              GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
              GameplayVillagerTradeSnapshotSchema,
            )
            const changedTrades = Schema.decodeUnknownSync(GameplayVillagerTradeSnapshotSchema)({
              ...trades.state,
              restockElapsedSecs: trades.state.restockElapsedSecs + 1,
            })
            yield* commit.coordinator.commit({
              expectedRevision: trades.revision,
              expectedDimensions: [],
              changes: [{ ownerId: GAMEPLAY_VILLAGER_TRADES_OWNER_ID, state: changedTrades }],
            })
            return yield* commit.coordinator.commit(request)
          }
          return yield* commit.coordinator.commit(request)
        }),
      }
      const racingCommit = { ...commit, coordinator: racingCoordinator }
      const interactions = gameplayStages(
        state,
        store.api,
        roster.api,
        inventory.api,
        player.api,
        time,
        undefined,
        {},
        racingCommit,
      ).filter((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)

      yield* requestItemUse(state, 'portal-conflict', origin, 'flint_and_steel')
      yield* runFrame(interactions)

      expect(injected).toBe(true)
      expect(yield* commit.coordinator.revision).toBe(revisionBefore + 1)
      expect(yield* store.blockAt(origin)).toBeUndefined()
      expect(yield* readPlayerStorageOwner(commit.coordinator, commit.playerStorageOwnerId)).toStrictEqual(ownerBefore)
      expect(yield* Ref.get(state.usedItems)).toStrictEqual([])
      expect(yield* drainItemUseResults(state)).toStrictEqual([])
      expect(yield* Ref.get(state.pendingItemUses)).toMatchObject([{
        requestId: 'portal-conflict',
        heldItem: 'flint_and_steel',
      }])

      yield* runFrame(gameplayStages(
        state,
        store.api,
        roster.api,
        inventory.api,
        player.api,
        time,
        undefined,
        {},
        commit,
      ).filter((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions))

      expect(yield* store.blockAt(origin)).toBe(NETHER_PORTAL)
      expect(yield* Ref.get(state.pendingItemUses)).toStrictEqual([])
      expect(yield* Ref.get(state.usedItems)).toStrictEqual(['flint_and_steel'])
      expect(yield* drainItemUseResults(state)).toMatchObject([{
        requestId: 'portal-conflict',
        success: true,
        outcome: { _tag: 'Portal', outcome: { _tag: 'Lit' } },
      }])
    }),
  )

  it.effect('the same item on ordinary air sets fire instead', () =>
    Effect.gen(function* () {
      const { store, state, stages, commit } = yield* slice(
        world([]),
        residentAround(origin),
        oneInventoryItem('fire_charge'),
      )

      yield* requestItemUse(state, 'fire-use', origin, 'fire_charge')
      yield* runFrame(stages)

      expect(yield* store.blockAt(origin)).toBe(FIRE)
      expect(yield* Ref.get(state.usedItems)).toStrictEqual(['fire_charge'])
      expect(countPlayerStorageItem(
        yield* readPlayerStorageOwner(commit.coordinator, commit.playerStorageOwnerId),
        'fire_charge',
      )).toBe(0)
      expect(yield* drainItemUseResults(state)).toStrictEqual([
        {
          requestId: 'fire-use',
          heldItem: 'fire_charge',
          success: true,
          outcome: { _tag: 'Fire', outcome: { _tag: 'Lit', position: origin } },
        },
      ])
    }),
  )

  it.effect('a synchronized fire charge is consumed when its world change commits', () =>
    Effect.gen(function* () {
      const { store, state, stages, commit } = yield* slice(
        world([]),
        residentAround(origin),
        oneInventoryItem('fire_charge'),
      )

      yield* requestItemUse(state, 'committed-fire-use', origin, 'fire_charge')
      yield* runFrame(stages)

      expect(yield* store.blockAt(origin)).toBe(FIRE)
      expect(countPlayerStorageItem(
        yield* readPlayerStorageOwner(commit.coordinator, commit.playerStorageOwnerId),
        'fire_charge',
      )).toBe(0)
      expect(yield* drainItemUseResults(state)).toMatchObject([
        {
          requestId: 'committed-fire-use',
          heldItem: 'fire_charge',
          success: true,
          outcome: { _tag: 'Fire', outcome: { _tag: 'Lit', position: origin } },
        },
      ])
    }),
  )

  it.effect('breaks a synchronized flint and steel with one durability left when it lights fire', () =>
    Effect.gen(function* () {
      const { inventory, store, state, stages, commit } = yield* slice(
        world([]),
        residentAround(origin),
        oneInventoryItem('flint_and_steel'),
      )
      const before = yield* inventory.api.storageSnapshot
      const initialDurability = before.inventoryDurability[0]
      if (initialDurability === null || initialDurability === undefined) {
        throw new Error('expected inventory initialization to assign flint and steel durability')
      }
      const inventoryDurability = [...before.inventoryDurability]
      inventoryDurability[0] = durability(1, initialDurability.max)
      yield* inventory.api.restoreStorage({ ...before, inventoryDurability })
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

      yield* requestItemUse(state, 'last-use-flint-and-steel', origin, 'flint_and_steel')
      const interactions = stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)
      if (interactions === undefined) throw new Error('the interactions stage was not registered')
      yield* runFrame([interactions])

      expect(yield* store.blockAt(origin)).toBe(FIRE)
      expect(yield* drainItemUseResults(state)).toMatchObject([
        {
          requestId: 'last-use-flint-and-steel',
          heldItem: 'flint_and_steel',
          success: true,
          outcome: { _tag: 'Fire', outcome: { _tag: 'Lit', position: origin } },
        },
      ])
      const ownerAfter = yield* commit.coordinator.snapshot(
        commit.playerStorageOwnerId,
        PlayerStorageSnapshotSchema,
      )
      expect(ownerAfter.revision).toBe(ownerBefore.revision + 1)
      expect(ownerAfter.state.inventory.slots[0]).toBeUndefined()
      expect(ownerAfter.state.inventoryDurability[0]).toBeNull()
      expect(countPlayerStorageItem(ownerAfter.state, 'flint_and_steel')).toBe(0)
    }),
  )

  it.effect('a lit fire advances through the stage into spread and contact damage', () =>
    Effect.gen(function* () {
      const contactOrigin: BlockPosition = fixtureBlockPosition(0, 64, 0)
      const fuel: BlockPosition = fixtureBlockPosition(1, 64, 0)
      const oakPlanks = Option.getOrUndefined(blockIdOf('oak_planks'))
      expect(oakPlanks).toBeDefined()
      const { store, state, stages } = yield* slice(
        world([[fuel, oakPlanks ?? STONE]]),
        residentAround(contactOrigin),
        oneInventoryItem('flint_and_steel'),
        {
          playerPose: {
            feetPosition: fixturePosition(contactOrigin.x, contactOrigin.y, contactOrigin.z),
            yawRadians: 0,
            pitchRadians: 0,
          },
        },
      )

      yield* requestItemUse(state, 'tracked-fire', contactOrigin, 'flint_and_steel')
      yield* runFrame(stages)
      const registered = yield* snapshotFireLifecycle(state)
      expect(registered.fires).toStrictEqual([{ position: contactOrigin, ageTicks: 0 }])

      yield* restoreFireLifecycle(state, { ...registered, seed: 1 })
      yield* runFrame(stages, DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS))

      expect(yield* store.blockAt(fuel)).toBe(FIRE)
      expect(yield* drainPlayerDamages(state)).toStrictEqual([
        { _tag: 'FireContact', at: contactOrigin, damage: { amount: 1, cause: 'in_fire' } },
      ])
      expect((yield* snapshotFireLifecycle(state)).fires).toContainEqual({
        position: fuel,
        ageTicks: 0,
      })
    }),
  )

  it.effect('an item-lit fire naturally expires through gameplay frames', () =>
    Effect.gen(function* () {
      const { store, state, stages } = yield* slice(
        world([]),
        residentAround(origin),
        oneInventoryItem('fire_charge'),
      )

      yield* requestItemUse(state, 'expiring-fire', origin, 'fire_charge')
      yield* runFrame(stages)
      yield* runFrames(
        stages,
        FIRE_NATURAL_LIFETIME_TICKS,
        DeltaTimeSecs(FIRE_TICK_INTERVAL_SECS),
      )

      expect(yield* store.blockAt(origin)).toBeUndefined()
      expect((yield* snapshotFireLifecycle(state)).fires).toStrictEqual([])
    }),
  )

  it.effect('fire lifetime is independent of the host render frequency', () =>
    Effect.gen(function* () {
      const simulate = (frequency: number) =>
        Effect.gen(function* () {
          const { store, state, stages } = yield* slice(
            world([]),
            residentAround(origin),
            oneInventoryItem('fire_charge'),
          )
          yield* requestItemUse(state, `fire-${frequency}`, origin, 'fire_charge')
          yield* runFrame(stages, DeltaTimeSecs(0))
          // The full schedule handles ignition above; cadence steps only advance fire.
          const fireStages = stages.filter((stage) => stage.id === GAMEPLAY_STAGE_IDS.fire)
          yield* runFrames(
            fireStages,
            (FIRE_NATURAL_LIFETIME_TICKS * frequency) / 20,
            DeltaTimeSecs(1 / frequency),
          )
          return {
            block: yield* store.blockAt(origin),
            snapshot: yield* snapshotFireLifecycle(state),
          }
        })

      const at20Hz = yield* simulate(20)
      const at60Hz = yield* simulate(60)
      const at120Hz = yield* simulate(120)

      expect(at20Hz).toStrictEqual(at60Hz)
      expect(at60Hz).toStrictEqual(at120Hz)
      expect(at120Hz.block).toBeUndefined()
      expect(at120Hz.snapshot.fires).toStrictEqual([])
    }),
  )

  it.effect('REGRESSION: a use that lights nothing spends nothing', () =>
    Effect.gen(function* () {
      // The reference damages the held item inside each successful arm rather
      // than around the dispatch, and this is that rule. Clicking a stone wall
      // must not wear a flint and steel out.
      const { state, stages, commit } = yield* slice(
        world([[origin, STONE]]),
        residentAround(origin),
        oneInventoryItem('flint_and_steel'),
      )
      const ownerBefore = yield* readPlayerStorageOwner(commit.coordinator, commit.playerStorageOwnerId)

      yield* requestItemUse(state, 'refused-use', origin, 'flint_and_steel')
      yield* runFrame(stages)

      expect(yield* Ref.get(state.usedItems)).toStrictEqual([])
      expect(yield* readPlayerStorageOwner(commit.coordinator, commit.playerStorageOwnerId)).toStrictEqual(ownerBefore)
      expect(yield* drainItemUseResults(state)).toStrictEqual([
        {
          requestId: 'refused-use',
          heldItem: 'flint_and_steel',
          success: false,
          outcome: { _tag: 'Fire', outcome: { _tag: 'Occupied', existing: STONE } },
        },
      ])
    }),
  )

  it.effect('correlates multiple requests in order and drains their results exactly once', () =>
    Effect.gen(function* () {
      const second: BlockPosition = fixtureBlockPosition(origin.x + 1, origin.y, origin.z)
      const inventorySlots = oneInventoryItem('flint_and_steel').map((slot, index) =>
        index === 1 ? itemStack('fire_charge', StackCount(1)) : slot,
      )
      const { state, stages, commit } = yield* slice(
        world([]),
        residentAround(origin),
        inventorySlots,
      )

      yield* requestItemUse(state, 'first', origin, 'flint_and_steel')
      yield* requestItemUse(state, 'second', second, 'fire_charge')
      yield* runFrame(stages)

      const results = yield* drainItemUseResults(state)
      expect(results.map((result) => ({
        requestId: result.requestId,
        heldItem: 'heldItem' in result ? result.heldItem : undefined,
        success: result.success,
      })))
        .toStrictEqual([
          { requestId: 'first', heldItem: 'flint_and_steel', success: true },
          { requestId: 'second', heldItem: 'fire_charge', success: true },
        ])
      expect(yield* drainItemUseResults(state)).toStrictEqual([])
      const ownerAfter = yield* readPlayerStorageOwner(commit.coordinator, commit.playerStorageOwnerId)
      expect(countPlayerStorageItem(ownerAfter, 'fire_charge')).toBe(0)
      expect(countPlayerStorageItem(ownerAfter, 'flint_and_steel')).toBe(1)
    }),
  )

  it.effect('the LAST obsidian block placed and the ignition, in ONE frame', () =>
    Effect.gen(function* () {
      // ITEM USES ARE SERVICED AFTER PLACEMENTS, and this is the case that
      // makes the order matter rather than a preference: the other order asks
      // `detectNetherPortal` about a ring that is one block short, and the
      // player gets a fire in the middle of the portal they just finished.
      // THE CELL LEFT OUT MUST NOT BE A CORNER, and a mutation run is what
      // said so: with `frame[0]` — which `generatePortalLayout` emits as the
      // bottom-left CORNER — this test passed with the two loops in either
      // order, because detection deliberately does not require corners. A
      // portal missing a corner is already a portal.
      //
      // The middle of the bottom edge is the cell mc-worldgen's own preview
      // knocks out for the same reason.
      const layout = generatePortalLayout(origin, 'x', PortalWidth(2), PortalHeight(3))
      const lastCell: BlockPosition = fixtureBlockPosition(origin.x, origin.y - 1, origin.z)
      const alreadyBuilt = layout.frame.filter((cell) => !samePosition(cell, lastCell))
      expect(alreadyBuilt).toHaveLength(layout.frame.length - 1)
      const placementAndIgnition = onePlacementItem('obsidian').map((slot, index) =>
        index === 1 ? itemStack('flint_and_steel', StackCount(1)) : slot,
      )

      const { store, state, stages } = yield* slice(
        world(alreadyBuilt.map((cell) => [cell, OBSIDIAN] as const)),
        residentAround(origin),
        placementAndIgnition,
      )

      // ...and without it there is no portal, so the assertion below is about
      // the ORDER rather than about a frame that was already valid.
      expect(yield* ignitePortal(store.api, origin)).toStrictEqual({ _tag: 'NoFrame' })

      yield* requestPlace(state, lastCell, 'obsidian')
      yield* requestItemUse(state, 'placed-then-lit', origin, 'flint_and_steel')
      yield* runFrame(stages)

      expect(yield* Ref.get(state.consumedItems)).toStrictEqual(['obsidian'])
      expect(yield* Ref.get(state.usedItems)).toStrictEqual(['flint_and_steel'])
      expect(yield* store.blockAt(origin)).toBe(NETHER_PORTAL)
    }),
  )

  it.effect('REGRESSION: an idle frame does not drain an empty item-use inbox into store calls', () =>
    Effect.gen(function* () {
      // The inbox is drained with `getAndSet` up front and the stage returns
      // immediately when all three are empty — so adding a third inbox must not
      // have added a per-frame cost. DN-GP-1 measured in the unit that catches it.
      const { store, stages } = yield* slice(world([]), residentAround(origin))

      yield* runFrame(stages)

      // `reads` is the per-frame portal probe (one per frame); see the
      // O(FRAMES) note on the idle-frame regression.
      expect(yield* store.calls).toStrictEqual({ reads: 1, writes: 0, peeks: 0 })
    }),
  )

  it.effect('nothing enters the falling-block queue: filling a hole cannot start a fall', () =>
    Effect.gen(function* () {
      const ring = generatePortalLayout(origin, 'x', PortalWidth(2), PortalHeight(3)).frame
      const { state, stages } = yield* slice(
        world(ring.map((cell) => [cell, OBSIDIAN] as const)),
        residentAround(origin),
        oneInventoryItem('flint_and_steel'),
      )

      yield* requestItemUse(state, 'no-fall', origin, 'flint_and_steel')
      yield* runFrame(stages)

      // A break disturbs because it makes a hole. Both ignitions write into
      // cells that were air, which is the opposite of one — so the queue must
      // be empty even though six blocks changed.
      expect((yield* Ref.get(state.fallingBlocks)).pending.size).toBe(0)
    }),
  )
})

describe('the potato farming slice: host input reaches farming rules', () => {
  const DIRT = Option.getOrUndefined(blockIdOf('dirt')) ?? BlockId(3)
  const FARMLAND = Option.getOrUndefined(blockIdOf('farmland')) ?? BlockId(49)
  const POTATO_CROP = Option.getOrUndefined(blockIdOf('potato_crop')) ?? BlockId(72)
  const soil: BlockPosition = fixtureBlockPosition(8, 64, 8)

  it.effect('all published hoe tiers till soil and report one durability point', () =>
    Effect.gen(function* () {
      const hoes = ['wooden_hoe', 'stone_hoe', 'iron_hoe', 'diamond_hoe'] as const
      const cells = hoes.map((_, index): BlockPosition => fixtureBlockPosition(soil.x + index, soil.y, soil.z))
      const hoeSlots = emptySlots().map((_, index) => {
        const hoe = hoes[index]
        return hoe === undefined ? undefined : itemStack(hoe, StackCount(1))
      })
      const { store, state, stages } = yield* slice(
        world(cells.map((cell) => [cell, DIRT] as const)),
        ['0,0'],
        hoeSlots,
      )

      for (const [index, hoe] of hoes.entries()) {
        yield* requestSoilTill(state, `till-${hoe}`, cells[index]!, hoe)
      }
      yield* runFrame(stages)

      for (const cell of cells) {
        expect(yield* store.blockAt(cell)).toBe(FARMLAND)
      }
      expect(yield* drainItemUseResults(state)).toStrictEqual(
        hoes.map((hoe, index) => ({
          action: 'TillSoil',
          requestId: `till-${hoe}`,
          heldItem: hoe,
          success: true,
          durabilityDamage: 1,
          outcome: { _tag: 'tilled', at: cells[index] },
        })),
      )
    }),
  )

  it.effect('plants, exposes mature harvest drops, and exposes potato food use', () =>
    Effect.gen(function* () {
      const crop: BlockPosition = fixtureBlockPosition(soil.x, soil.y + 1, soil.z)
      const { store, state, stages } = yield* slice(
        world([[soil, FARMLAND]]),
        ['0,0'],
        oneInventoryItem('potato'),
        { vitals: { ...SPAWN_PLAYER_VITALS, hungerPoints: HungerPoints(10) } },
      )

      yield* requestPotatoPlanting(state, 'plant', soil)
      yield* runFrame(stages, DeltaTimeSecs(0))

      expect(yield* store.blockAt(crop)).toBe(POTATO_CROP)
      expect(yield* drainItemUseResults(state)).toStrictEqual([
        {
          action: 'PlantPotato',
          requestId: 'plant',
          heldItem: 'potato',
          success: true,
          consumedCount: 1,
          outcome: { _tag: 'planted', crop: 'potato_crop', at: crop },
        },
      ])

      yield* runFrame(stages, DeltaTimeSecs(480))
      yield* requestPotatoHarvest(state, 'harvest', crop, 0.5)
      yield* requestFoodUse(state, 'eat', 'potato', {
        healthPoints: EntityHealthPoints(20),
        hungerPoints: HungerPoints(10),
        maxHungerPoints: HungerPoints(20),
      }, { _tag: 'Inventory', slotIndex: 0 })
      yield* runFrame(stages, DeltaTimeSecs(0))

      expect(yield* store.blockAt(crop)).toBeUndefined()
      expect(yield* drainItemUseResults(state)).toStrictEqual([
        {
          action: 'HarvestPotato',
          requestId: 'harvest',
          positionKey: blockPositionKeyOf(fixtureBlockPosition(crop.x, crop.y, crop.z)),
          success: true,
          outcome: { _tag: 'drops', drops: [{ item: 'potato', count: 4 }] },
        },
        {
          action: 'EatFood',
          requestId: 'eat',
          heldItem: 'potato',
          success: true,
          consumedCount: 1,
          outcome: {
            _tag: 'consume',
            count: 1,
            foodPoints: 1,
            saturationModifier: 0.3,
            effects: [],
          },
        },
      ])
    }),
  )

  it.effect('routes pufferfish food effects into status and hunger runtime state', () =>
    Effect.gen(function* () {
      const { state, stages, commit } = yield* slice(world([]), ['0,0'], oneInventoryItem('pufferfish'), {
        vitals: { ...SPAWN_PLAYER_VITALS, hungerPoints: HungerPoints(10) },
      })

      yield* requestFoodUse(state, 'eat-pufferfish', 'pufferfish', {
        healthPoints: EntityHealthPoints(20),
        hungerPoints: HungerPoints(10),
        maxHungerPoints: HungerPoints(20),
      }, { _tag: 'Inventory', slotIndex: 0 })
      yield* runFrame(stages, STRIDE)

      expect(yield* drainItemUseResults(state)).toStrictEqual([
        {
          action: 'EatFood',
          requestId: 'eat-pufferfish',
          heldItem: 'pufferfish',
          success: true,
          consumedCount: 1,
          outcome: {
            _tag: 'consume',
            count: 1,
            foodPoints: 1,
            saturationModifier: 0.1,
            effects: [
              { type: 'poison', durationSecs: 60, amplifier: 1 },
              { type: 'nausea', durationSecs: 15, amplifier: 0 },
              { type: 'hunger', durationSecs: 15, amplifier: 2 },
            ],
          },
        },
      ])

      yield* runFrame(stages, STRIDE)

      expect((yield* snapshotStatusEffects(state, commit)).effects).toStrictEqual([
        { type: 'hunger', remainingSecs: 14.75, pulseClockSecs: 0, amplifier: 2 },
        { type: 'nausea', remainingSecs: 14.75, pulseClockSecs: 0, amplifier: 0 },
        { type: 'poison', remainingSecs: 59.75, pulseClockSecs: 0.25, amplifier: 1 },
      ])
      expect((yield* state.survivalHunger.snapshot).vitals.exhaustion).toBeCloseTo(0.075)
    }),
  )
})

describe('the villager trading slice: host input reaches deterministic offers', () => {
  it('validates persisted villager trade invariants', () => {
    const villager = makeVillager('validation-farmer', 'farmer')
    expect(isValidVillagerTradeState({ villagers: [villager], restockElapsedSecs: 0 })).toBe(true)
    expect(isValidVillagerTradeState({
      villagers: [{ ...villager, offers: [{ ...villager.offers[0]!, uses: 17 }] }],
      restockElapsedSecs: 0,
    })).toBe(false)
    expect(isValidVillagerTradeState({
      villagers: [villager, villager],
      restockElapsedSecs: 0,
    })).toBe(false)
  })

  it.effect('atomically exchanges items and persists offer stock in registered owner snapshots', () =>
    Effect.gen(function* () {
      const slots = emptySlots().map((_, index) =>
        index === 0 ? itemStack('wheat', 20) : undefined,
      )
      const villager = makeVillager('farmer-1', 'farmer')
      const offer = villager.offers.find((candidate) => candidate.input.item === 'wheat')!
      const initialTrades = addVillager(emptyVillagerTradeState(), villager)
      const runtime = yield* slice(world([]), ['0,0'], slots, { villagerTrades: initialTrades })

      const request = { requestId: 'trade-1', villagerId: villager.id, offerId: offer.id }
      yield* requestVillagerTrade(runtime.state, request)
      const interactions = runtime.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))

      expect(yield* drainVillagerTradeResults(runtime.state)).toStrictEqual([
        { ...request, _tag: 'Traded' },
      ])
      const storage = yield* readPlayerStorageOwner(
        runtime.commit.coordinator,
        runtime.commit.playerStorageOwnerId,
      )
      const tradesSnapshot = yield* runtime.commit.coordinator.snapshot(
        GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
        GameplayVillagerTradeSnapshotSchema,
      )
      const trades = Schema.decodeUnknownSync(GameplayVillagerTradeSnapshotSchema)(tradesSnapshot.state)

      expect(storage.inventory.slots[0]?.item).toBe('emerald')
      expect(countPlayerStorageItem(storage, 'wheat')).toBe(0)
      expect(countPlayerStorageItem(storage, 'emerald')).toBe(1)
      expect(trades.villagers[0]?.offers.find((candidate) => candidate.id === offer.id)?.uses).toBe(1)
      expect(tradesSnapshot.revision).toBe(1)
      expect(yield* runtime.inventory.api.countOf('wheat')).toBe(20)
      expect(yield* runtime.inventory.api.countOf('emerald')).toBe(0)
    }),
  )

  it.effect('rejects unavailable stock without changing the owner and applies the restock boundary', () =>
    Effect.gen(function* () {
      const villager = makeVillager('farmer-stock', 'farmer')
      const offer = villager.offers[0]!
      let exhausted = addVillager(emptyVillagerTradeState(), villager)
      for (let use = 0; use < offer.maxUses; use += 1) {
        exhausted = useVillagerOffer(exhausted, villager.id, offer.id)!
      }
      const runtime = yield* slice(world([]), ['0,0'], emptySlots(), {
        villagerTrades: exhausted,
      })
      const request = { requestId: 'sold-out', villagerId: villager.id, offerId: offer.id }
      const before = yield* runtime.commit.coordinator.snapshot(
        GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
        GameplayVillagerTradeSnapshotSchema,
      )

      yield* requestVillagerTrade(runtime.state, request)
      const interactions = runtime.stages.find((stage) => stage.id === GAMEPLAY_STAGE_IDS.interactions)!
      yield* interactions.run(DeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer))
      expect(yield* drainVillagerTradeResults(runtime.state)).toStrictEqual([
        { ...request, _tag: 'Rejected', reason: 'OutOfStock' },
      ])
      const rejected = yield* runtime.commit.coordinator.snapshot(
        GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
        GameplayVillagerTradeSnapshotSchema,
      )
      expect(rejected.revision).toBe(before.revision)
      expect(rejected.state).toStrictEqual(before.state)

      const restockedState = advanceVillagerRestock(
        Schema.decodeUnknownSync(GameplayVillagerTradeSnapshotSchema)(before.state),
        VILLAGER_RESTOCK_INTERVAL_SECS,
      )
      expect(restockedState.villagers[0]?.offers.every((candidate) => candidate.uses === 0)).toBe(true)
    }),
  )
})
