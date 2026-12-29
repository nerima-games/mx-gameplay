import { describe, expect, it, vi } from 'vitest'
import { getGoalProgressView } from '../src/stages/goal-observation.js'
import * as fc from 'fast-check'
import { Brand, Effect, Option, Ref, Result, Schema, Stream } from 'effect'
import { EntityWorldQueryFailureSchema } from '../src/domain/entities/entity-world-cell.js'
import { MIN_SPAWN_DISTANCE_BLOCKS, SkyLightLevel } from '../src/domain/mob/hostile-spawn'
import { SPAWN_RING_ANGLES, SPAWN_RING_RADIUS_INSET_BLOCKS } from '../src/domain/entities/mob-spawn-search'
import {
  BlockAxis,
  AIR_BLOCK_ID,
  DamageAmountSchema,
  DeltaTimeSecs as makeDeltaTimeSecs,
  DimensionIdSchema,
  DimensionRevisionSchema,
  EntityHealthPoints,
  EntitySerial,
  InterpolationFraction,
  NonNegativeTickCount,
  PositionAxis,
  ProjectileIdSchema,
  RandomSeed,
  SimulationTick,
  StackCount,
  WorldPositionSchema,
  WorldRevisionSchema,
  WorldIdSchema,
  BlockId,
  blockIdOf,
  blockPosition,
  blockPositionKeyOf,
  enchantmentsComponent,
  itemComponents,
  position,
  type DeltaTimeSecs,
} from '@nerima-games/mc-kernel'
import { type ChunkBiomeType, LightQueueUnderflowError } from '@nerima-games/mc-worldgen'
import {
  EntityId,
  EntityKind,
  emptyPlayerStorage,
  equipmentItem,
  ARROW_PROFILE,
  makeEntityManager,
  makeProjectileService,
  makeReplicatedOwnerId,
  makeTntService,
  makeTimeService,
  makeWorldCommitCoordinator,
  DomainEventBus,
  durability,
  durabilityForItem,
  PlayerServiceSnapshotSchema,
  PlayerStorageSnapshotSchema,
  ProjectileServiceSnapshotSchema,
  MobMovementStateSchema,
  PROJECTILE_REPLICATED_OWNER_ID,
  TntServiceSnapshotSchema,
  TNT_REPLICATED_OWNER_ID,
  WorldCommitCoordinator,
  WorldRevisionConflict,
  SPAWN_VITALS,
  itemStack,
  type PlayerPose,
  type PlayerStorage,
  type DomainEventBusApi,
  type TntServiceSnapshot,
  type Vitals,
  type WorldCommitCoordinatorApi,
  type WorldCommitRequest,
} from '@nerima-games/mc-sim'
import { injectRawBlockId, makeTransactionalChunkStoreDouble } from './support/transactional-stage-doubles.js'
import { SAND, STONE, world } from './support/chunk-store-double.js'
import { disturb } from '../src/domain/falling-block.js'
import {
  drainGameplayUnsupportedOperations,
  makeGameplayFrameState,
  requestShieldBlocking,
  getShieldView,
  shieldCooldownsFor,
  requestDroppedItemPickup,
  requestExperienceOrbAbsorption,
  HOSTILE_SPAWN_INTERVAL_TICKS,
  requestMobSpawn,
  recordGameplayEntityStageFault,
} from '../src/stages/registration-core.js'
import { knockbackDirection } from '../src/domain/interactions/knockback.js'
import { BlockLength } from '@nerima-games/mc-physics'
import { drainGameplayEntityStageFaults, drainPlayerDamages, requestMobKnockback } from '../src/stages/registration.js'
import { INITIAL_DIMENSION, INITIAL_PLAYER_POSE } from '../src/domain/in-memory-player.js'
import {
  DroppedItemOwnerSnapshotSchema,
  type DroppedItemOwnerSnapshot,
} from '../src/domain/entities/dropped-item.js'
import {
  ExperienceOrbOwnerSnapshotSchema,
  ExperienceOrbVitalsOwnerSnapshotSchema,
  ExperienceOrbCountSchema,
  createExperienceOrbValue,
  type ExperienceOrbOwnerSnapshot,
} from '../src/domain/entities/xp-orb.js'
import { entityStageFaultForMobMovement, makeEntitiesStage } from '../src/stages/entities-stage.js'
import { makeFireStage } from '../src/stages/fire-stage.js'
import { FIRE_TICK_INTERVAL_SECS } from '../src/domain/fire-lifecycle.js'
import { SHEEP_GRAZING_ODDS } from '../src/domain/mob/animal-interaction.js'
import { applyStatusEffect, emptyStatusEffectState, StatusEffectStateSchema } from '../src/domain/status-effect.js'
import { drawRolls, nextRoll as nextRollResult } from '../src/domain/frame-rolls.js'
import {
  CREEPER_KIND,
  PRIMED_TNT_KIND,
  initialBehaviourOfKind,
  hostileMobSnapshot,
  STEADY_ENDERMAN,
  isHostileMobSnapshot,
  type MobBehaviour,
  type MobEntity,
  planMobBlastRoster,
  planMobRosterSweep,
  repairMobBehaviour,
  rollCasualtyDrops as rollCasualtyDropsResult,
} from '../src/domain/entities/mob-frame.js'
import { FRESH_PRIMED_TNT } from '../src/domain/mob/primed-tnt.js'
import { BLAZE_KIND, GHAST_KIND, initialEcosystemMobState, SHULKER_KIND, SKELETON_KIND, SPIDER_KIND, WITCH_KIND } from '../src/domain/mob/mob-ecosystem.js'
import { ZOMBIE_KIND } from '../src/domain/mob/hostile-combat.js'
import { COW_KIND, ENDERMAN_KIND } from '../src/domain/mob/mob-ecosystem.js'
import {
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_PLAYER_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
  GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
  GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
  GAMEPLAY_TNT_SOURCES_OWNER_ID,
  GameplayEntityRosterSchema,
  GameplayTntSourcesSnapshotSchema,
  gameplayOwnerRegistrations,
} from '../src/stages/gameplay-owner-registrations.js'
import type { GameplayStageContext } from '../src/stages/registration-core.js'
import { FrameServicesLayer } from './support/frame-services.js'
import { expectTenTickPickupDelay } from './support/pickup-delay.js'
import { unbreakingArmorSeed } from './support/unbreaking-seed.js'

const nextRoll = (seed: number) => Result.getOrThrow(nextRollResult(seed))
const rollCasualtyDrops = (...args: Parameters<typeof rollCasualtyDropsResult>) =>
  Result.getOrThrow(rollCasualtyDropsResult(...args))

const unsafeMovementX = 2 ** 53
const movementWorldFaultInjection = vi.hoisted(() => ({ enabled: false }))
const blockStateFaultInjection = vi.hoisted(() => ({ enabled: false }))

vi.mock('@nerima-games/mc-kernel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nerima-games/mc-kernel')>()
  const { Result: EffectResult } = await import('effect')
  return {
    ...actual,
    defaultBlockState: (block: Parameters<typeof actual.defaultBlockState>[0]) => blockStateFaultInjection.enabled
      ? EffectResult.fail({ _tag: 'BlockStateCodecFailure' as const, reason: 'unknown-block-id' as const })
      : actual.defaultBlockState(block),
  }
})

vi.mock('../src/domain/entities/mob-movement-world.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/domain/entities/mob-movement-world.js')>()
  return {
    ...actual,
    mobMovementWorldFromChunkWindow: (...args: Parameters<typeof actual.mobMovementWorldFromChunkWindow>) => {
      const adapter = actual.mobMovementWorldFromChunkWindow(...args)
      return {
        ...adapter,
        bodyOverlapsUnloadedCell: (movement: Parameters<typeof adapter.bodyOverlapsUnloadedCell>[0]) => {
          if (!movementWorldFaultInjection.enabled) return adapter.bodyOverlapsUnloadedCell(movement)
          return Result.fail({
            _tag: 'EntityWorldInvalidCell',
            reason: 'not-block-coordinate',
            position: position(PositionAxis(unsafeMovementX), PositionAxis(64), PositionAxis(0)),
          })
        },
      }
    },
  }
})

const spawnAreaSpy = vi.hoisted(() => vi.fn<(area: unknown) => void>())

vi.mock('../src/domain/entities/mob-frame.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/domain/entities/mob-frame.js')>()
  return {
    ...actual,
    planSpawnAttemptsOnRoster: (...args: Parameters<typeof actual.planSpawnAttemptsOnRoster>) => {
      spawnAreaSpy(args[3])
      return actual.planSpawnAttemptsOnRoster(...args)
    },
  }
})

const worldId = Schema.decodeUnknownSync(WorldIdSchema)('entities-stage-owner-tests')

const creeperAt = (x: number, y = 0): MobEntity => ({
  id: EntityId('test:creeper'),
  kind: CREEPER_KIND,
  feetPosition: position(PositionAxis(x), PositionAxis(y), PositionAxis(0)),
  healthPoints: EntityHealthPoints(20),
  behaviour: { _tag: 'Dormant' as const },
})

const zombieAt = (x: number, y: number): MobEntity => ({
  id: EntityId('test:zombie'),
  kind: ZOMBIE_KIND,
  feetPosition: position(PositionAxis(x), PositionAxis(y), PositionAxis(0)),
  healthPoints: EntityHealthPoints(20),
  behaviour: hostileMobSnapshot(undefined),
})

const beeAt = (x: number, y: number, health: number): MobEntity => ({
  id: EntityId('test:bee'),
  kind: EntityKind('bee'),
  feetPosition: position(PositionAxis(x), PositionAxis(y), PositionAxis(0)),
  healthPoints: EntityHealthPoints(health),
  behaviour: initialBehaviourOfKind(EntityKind('bee')),
})

const ecosystemMobAt = (id: string, kind: typeof BLAZE_KIND | typeof SKELETON_KIND | typeof WITCH_KIND, x: number, y: number): MobEntity => ({
  id: EntityId(id),
  kind,
  feetPosition: position(PositionAxis(x), PositionAxis(y), PositionAxis(0)),
  healthPoints: EntityHealthPoints(20),
  behaviour: hostileMobSnapshot(initialEcosystemMobState()),
})

const equippedIronHelmetStorage = (): PlayerStorage => {
  const storage = emptyPlayerStorage()
  const helmet = Result.getOrThrow(equipmentItem(
    Result.getOrThrow(itemStack('iron_helmet', StackCount(1))),
  ))
  return {
    ...storage,
    equipment: {
      ...storage.equipment,
      slots: { ...storage.equipment.slots, head: helmet },
    },
  }
}

const storageWithShield = (currentDurability = 336, unbreaking = 0): PlayerStorage => {
  const storage = emptyPlayerStorage()
  const components = Result.getOrThrow(itemComponents('shield', unbreaking === 0 ? {} : {
    enchantments: Result.getOrThrow(enchantmentsComponent({ 'minecraft:unbreaking': unbreaking })),
  }))
  const shield = Result.getOrThrow(equipmentItem(
    Result.getOrThrow(itemStack('shield', StackCount(1), { components })),
    Result.getOrThrow(durability(currentDurability, 336)),
  ))
  return {
    ...storage,
    equipment: {
      ...storage.equipment,
      slots: { ...storage.equipment.slots, offhand: shield },
    },
  }
}

const protectionFourArmorStorage = (): PlayerStorage => {
  const storage = emptyPlayerStorage()
  const piece = (item: 'iron_helmet' | 'iron_chestplate' | 'iron_leggings' | 'iron_boots') =>
    Result.getOrThrow(equipmentItem(
      Result.getOrThrow(itemStack(item, StackCount(1), {
        components: Result.getOrThrow(itemComponents(item, {
          enchantments: Result.getOrThrow(enchantmentsComponent({ 'minecraft:protection': 4 })),
        })),
      })),
      durabilityForItem(item),
    ))
  return {
    ...storage,
    equipment: {
      ...storage.equipment,
      slots: {
        ...storage.equipment.slots,
        head: piece('iron_helmet'),
        chest: piece('iron_chestplate'),
        legs: piece('iron_leggings'),
        feet: piece('iron_boots'),
      },
    },
  }
}

const nearlyBrokenIronHelmetStorage = (): PlayerStorage => {
  const storage = emptyPlayerStorage()
  const helmet = Result.getOrThrow(equipmentItem(
    Result.getOrThrow(itemStack('iron_helmet', StackCount(1))),
    Result.getOrThrow(durability(1, 165)),
  ))
  return {
    ...storage,
    equipment: {
      ...storage.equipment,
      slots: { ...storage.equipment.slots, head: helmet },
    },
  }
}

const mendingIronHelmetStorage = (currentDurability = 163): PlayerStorage => {
  const storage = emptyPlayerStorage()
  const components = Result.getOrThrow(itemComponents('iron_helmet', {
    enchantments: Result.getOrThrow(enchantmentsComponent({ 'minecraft:mending': 1 })),
  }))
  const helmet = Result.getOrThrow(equipmentItem(
    Result.getOrThrow(itemStack('iron_helmet', StackCount(1), { components })),
    Result.getOrThrow(durability(currentDurability, 165)),
  ))
  return {
    ...storage,
    equipment: {
      ...storage.equipment,
      slots: { ...storage.equipment.slots, head: helmet },
    },
  }
}

const mendingIronPickaxeStorage = (pickaxeSlots: ReadonlyArray<number>): PlayerStorage => {
  const storage = emptyPlayerStorage()
  const components = Result.getOrThrow(itemComponents('iron_pickaxe', {
    enchantments: Result.getOrThrow(enchantmentsComponent({ 'minecraft:mending': 1 })),
  }))
  const pickaxe = Result.getOrThrow(itemStack('iron_pickaxe', StackCount(1), { components }))
  const slots = [...storage.inventory.slots]
  const inventoryDurability = [...storage.inventoryDurability]
  for (const slot of pickaxeSlots) {
    slots[slot] = pickaxe
    inventoryDurability[slot] = Result.getOrThrow(durability(244, 250))
  }
  return {
    ...storage,
    inventory: { ...storage.inventory, slots },
    inventoryDurability,
  }
}

const thornsIronHelmetStorage = (): PlayerStorage => {
  const storage = emptyPlayerStorage()
  const components = Result.getOrThrow(itemComponents('iron_helmet', {
    enchantments: Result.getOrThrow(enchantmentsComponent({ 'minecraft:thorns': 1 })),
  }))
  const helmet = Result.getOrThrow(equipmentItem(
    Result.getOrThrow(itemStack('iron_helmet', StackCount(1), { components })),
    Result.getOrThrow(durability(100, 165)),
  ))
  return {
    ...storage,
    equipment: {
      ...storage.equipment,
      slots: { ...storage.equipment.slots, head: helmet },
    },
  }
}

const nearlyBrokenThornsIronHelmetStorage = (): PlayerStorage => {
  const storage = emptyPlayerStorage()
  const components = Result.getOrThrow(itemComponents('iron_helmet', {
    enchantments: Result.getOrThrow(enchantmentsComponent({ 'minecraft:thorns': 1 })),
  }))
  const helmet = Result.getOrThrow(equipmentItem(
    Result.getOrThrow(itemStack('iron_helmet', StackCount(1), { components })),
    Result.getOrThrow(durability(1, 165)),
  ))
  return {
    ...storage,
    equipment: {
      ...storage.equipment,
      slots: { ...storage.equipment.slots, head: helmet },
    },
  }
}

const plainDurableIronHelmetStorage = (): PlayerStorage => {
  const storage = emptyPlayerStorage()
  const helmet = Result.getOrThrow(equipmentItem(
    Result.getOrThrow(itemStack('iron_helmet', StackCount(1))),
    Result.getOrThrow(durability(100, 165)),
  ))
  return {
    ...storage,
    equipment: {
      ...storage.equipment,
      slots: { ...storage.equipment.slots, head: helmet },
    },
  }
}

const makeHarness = (options: Readonly<{
  readonly entity?: MobEntity | null
  readonly entities?: ReadonlyArray<MobEntity>
  readonly onChunkPeek?: (coord: Readonly<{ cx: number; cz: number }>) => void
  readonly onLightRead?: (position: Readonly<{ x: number; y: number; z: number }>) => void
  readonly tntSources?: Schema.Schema.Type<typeof GameplayTntSourcesSnapshotSchema>
  readonly block?: Readonly<{ position: ReturnType<typeof blockPosition>; id: BlockId }>
  readonly blocks?: ReadonlyArray<readonly [ReturnType<typeof blockPosition>, BlockId]>
  readonly loadedChunks?: ReadonlyArray<string>
  readonly dimension?: Schema.Schema.Type<typeof DimensionIdSchema>
  readonly rejectCommit?: boolean
  readonly onCommit?: (request: WorldCommitRequest) => void
  readonly rejectTntSnapshotCommit?: boolean
  readonly provideTntService?: boolean
  readonly playerPose?: PlayerPose
  readonly playerStorage?: PlayerStorage
  readonly droppedItems?: DroppedItemOwnerSnapshot
  readonly vitals?: Vitals
  readonly experienceOrbs?: ExperienceOrbOwnerSnapshot
  readonly tnt?: TntServiceSnapshot
  readonly projectileService?: boolean
  readonly statusEffects?: boolean
  readonly shortChunkBuffer?: boolean
  readonly playerInvulnerable?: boolean
  readonly structureMarkers?: ReadonlyArray<Readonly<Record<string, unknown>>>
  readonly biome?: ChunkBiomeType
  readonly armSnapshotMismatchAfterProjectileSnapshot?: Readonly<{
    readonly snapshotNumber: number
    readonly ownerId: ReturnType<typeof makeReplicatedOwnerId>
    readonly count?: number
  }>
  readonly mismatchSnapshotAt?: Readonly<{
    readonly snapshotNumber: number
    readonly ownerId: ReturnType<typeof makeReplicatedOwnerId>
    readonly count?: number
  }>
}> = {}) => Effect.gen(function* () {
  const entities = options.entities ?? (options.entity === null ? [] : [options.entity ?? creeperAt(3)])
  const playerPose = options.playerPose ?? (entities[0]?.feetPosition.y === 64
    ? { ...INITIAL_PLAYER_POSE, feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)) }
    : INITIAL_PLAYER_POSE)
  const entries = options.blocks ?? (options.block === undefined
    ? []
    : [[options.block.position, options.block.id] as const])
  const store = yield* makeTransactionalChunkStoreDouble(world(entries), options.loadedChunks ?? ['0,0'])
  const chunkStoreApi = options.shortChunkBuffer === true
    ? {
        ...store.api,
        peek: (coord: Parameters<typeof store.api.peek>[0]) => Effect.map(store.api.peek(coord), (chunk) =>
          chunk === undefined ? undefined : { ...chunk, blocks: Uint16Array.from(chunk.blocks).subarray(0, 1) },
        ),
      }
    : store.api
  const markedStoreApi = options.structureMarkers === undefined
    ? chunkStoreApi
    : {
        ...chunkStoreApi,
        peek: (coord: Parameters<typeof store.api.peek>[0]) => Effect.map(chunkStoreApi.peek(coord), (chunk) =>
          chunk === undefined ? undefined : {
            ...chunk,
            naturalStructureMarkers: options.structureMarkers,
            ...(options.biome === undefined ? {} : { biomes: Array.from({ length: 256 }, () => options.biome!) }),
          },
        ),
      }
  const chunkObservedStoreApi = options.onChunkPeek === undefined
    ? markedStoreApi
    : {
        ...markedStoreApi,
        peek: (coord: Parameters<typeof store.api.peek>[0]) => {
          options.onChunkPeek?.({ cx: Number(coord.cx), cz: Number(coord.cz) })
          return markedStoreApi.peek(coord)
        },
      }
  const observedStoreApi = options.onLightRead === undefined
    ? chunkObservedStoreApi
    : {
        ...chunkObservedStoreApi,
        getLight: (lightPosition: Parameters<typeof store.api.getLight>[0]) => {
          options.onLightRead?.(lightPosition)
          return store.api.getLight(lightPosition)
        },
      }
  const baseCoordinator = yield* makeWorldCommitCoordinator({
    world: worldId,
    owners: Result.getOrThrow(gameplayOwnerRegistrations({
      playerPose,
      ...(Object.hasOwn(options, 'dimension') ? { dimension: options.dimension } : {}),
      ...(options.playerStorage === undefined ? {} : { playerStorage: options.playerStorage }),
      ...(options.droppedItems === undefined ? {} : { droppedItems: options.droppedItems }),
      ...(options.vitals === undefined ? {} : { vitals: options.vitals }),
      ...(options.experienceOrbs === undefined ? {} : { experienceOrbs: options.experienceOrbs }),
      entities: { entities, nextSerial: EntitySerial(entities.length) },
      ...(options.tntSources === undefined ? {} : { tntSources: options.tntSources }),
      ...(options.tnt === undefined ? {} : { tnt: options.tnt }),
    })),
    chunkStores: { forDimension: () => observedStoreApi },
  })
  let commits = 0
  let rejectCommits = options.rejectCommit === true
  let tntCommits = 0
  let tntSnapshotCommits = 0
  let lastRequest: WorldCommitRequest | undefined
  let mismatchNextSnapshotOwnerId: ReturnType<typeof makeReplicatedOwnerId> | undefined
  let mismatchSkipSnapshots = 0
  let mismatchSnapshotsRemaining = 0
  let mismatchedSnapshots = 0
  const snapshotsByOwner = new Map<ReturnType<typeof makeReplicatedOwnerId>, number>()
  const coordinator: WorldCommitCoordinatorApi = {
    ...baseCoordinator,
    snapshot: <Codec extends Schema.Codec<any, any>>(ownerId: ReturnType<typeof makeReplicatedOwnerId>, schema: Codec) => {
      const snapshotNumber = (snapshotsByOwner.get(ownerId) ?? 0) + 1
      snapshotsByOwner.set(ownerId, snapshotNumber)
      return baseCoordinator.snapshot(ownerId, schema).pipe(Effect.flatMap((snapshot) => {
        const armedOwner = ownerId === mismatchNextSnapshotOwnerId && mismatchSnapshotsRemaining > 0
        const armedMismatch = armedOwner && mismatchSkipSnapshots === 0
        if (armedOwner && mismatchSkipSnapshots > 0) mismatchSkipSnapshots -= 1
        const scheduledMismatch = options.mismatchSnapshotAt?.ownerId === ownerId &&
          snapshotNumber >= options.mismatchSnapshotAt.snapshotNumber &&
          snapshotNumber < options.mismatchSnapshotAt.snapshotNumber + (options.mismatchSnapshotAt.count ?? 1)
        if (!armedMismatch && !scheduledMismatch) {
          return Effect.succeed(snapshot)
        }
        mismatchedSnapshots += 1
        if (armedMismatch) {
          mismatchSnapshotsRemaining -= 1
          if (mismatchSnapshotsRemaining === 0) mismatchNextSnapshotOwnerId = undefined
        }
        const snapshotSchema = Schema.Struct({
          world: WorldIdSchema,
          revision: WorldRevisionSchema,
          state: schema,
        })
        return baseCoordinator.revision.pipe(Effect.map((revision) =>
          Schema.decodeUnknownSync(snapshotSchema)({
            ...snapshot,
            revision: revision + 1,
          }),
        ))
      }))
    },
    commit: (request) => {
      options.onCommit?.(request)
      commits += 1
      lastRequest = request
      return rejectCommits
        ? Effect.fail(new WorldRevisionConflict({
            expected: request.expectedRevision,
            actual: request.expectedRevision,
          }))
        : baseCoordinator.commit(request)
    },
    commitFromSnapshot: (ownerId, schema, buildRequest) => {
      tntSnapshotCommits += 1
      return options.rejectTntSnapshotCommit === true
        ? Effect.fail(new WorldRevisionConflict({ expected: revision, actual: revision }))
        : baseCoordinator.commitFromSnapshot(ownerId, schema, buildRequest)
    },
  }
  const state = yield* makeGameplayFrameState
  const roster = yield* makeEntityManager<MobBehaviour>()
  const time = yield* makeTimeService()
  yield* time.setTimeOfDay(InterpolationFraction(0.9))
  const tntServiceBase = yield* makeTntService(TNT_REPLICATED_OWNER_ID).pipe(
    Effect.provideService(WorldCommitCoordinator, coordinator),
  )
  const revision = yield* coordinator.revision
  const tntService = {
    ...tntServiceBase,
    commitDetonation: (
      reference: Parameters<typeof tntServiceBase.commitDetonation>[0],
      affectedEntityChanges?: Parameters<typeof tntServiceBase.commitDetonation>[1],
    ) => {
      tntCommits += 1
      return tntServiceBase.commitDetonation(reference, affectedEntityChanges)
    },
  }
  const eventBus: DomainEventBusApi = {
    publish: () => Effect.void,
    events: Stream.empty,
  }
  const baseProjectileService = options.projectileService === true
    ? yield* makeProjectileService().pipe(
      Effect.provideService(WorldCommitCoordinator, coordinator),
      Effect.provideService(DomainEventBus, eventBus),
    )
    : undefined
  let projectileSnapshotReads = 0
  const projectileService = baseProjectileService === undefined
    ? undefined
    : {
        ...baseProjectileService,
        get snapshot() {
          projectileSnapshotReads += 1
          const snapshotEffect = baseProjectileService.snapshot
          const mismatch = options.armSnapshotMismatchAfterProjectileSnapshot
          if (mismatch?.snapshotNumber !== projectileSnapshotReads) return snapshotEffect
          return snapshotEffect.pipe(Effect.map((snapshot) => {
            mismatchNextSnapshotOwnerId = mismatch.ownerId
            mismatchSnapshotsRemaining = mismatch.count ?? 1
            return snapshot
          }))
        },
      }
  const context: GameplayStageContext = {
    state,
    store: observedStoreApi,
    roster,
    time,
    vehicles: undefined,
    options: options.playerInvulnerable === undefined ? {} : { playerInvulnerable: options.playerInvulnerable },
    commit: {
      coordinator,
      playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID,
      playerStorageOwnerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      droppedItemsOwnerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
      experienceOrbsOwnerId: GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID,
      ...(options.statusEffects === true ? { statusEffectsOwnerId: GAMEPLAY_STATUS_EFFECTS_OWNER_ID } : {}),
      tntSourcesOwnerId: GAMEPLAY_TNT_SOURCES_OWNER_ID,
      tntOwnerId: TNT_REPLICATED_OWNER_ID,
      ...(projectileService === undefined ? {} : {
        projectileOwnerId: PROJECTILE_REPLICATED_OWNER_ID,
        projectileService,
        eventBus,
      }),
      ...(options.provideTntService === false ? {} : { tntService }),
    },
    blockStateWorld: undefined,
  }
  return {
    context,
    state,
    store,
    coordinator,
    time,
    stage: makeEntitiesStage(context),
    commits: () => commits,
    rejectCommits: (reject: boolean) => { rejectCommits = reject },
    mismatchNextSnapshot: (ownerId: ReturnType<typeof makeReplicatedOwnerId>, count = 1, skip = 0) => {
      mismatchNextSnapshotOwnerId = ownerId
      mismatchSkipSnapshots = skip
      mismatchSnapshotsRemaining = count
    },
    mismatchedSnapshots: () => mismatchedSnapshots,
    tntCommits: () => tntCommits,
    tntSnapshotCommits: () => tntSnapshotCommits,
    lastRequest: () => lastRequest,
    run: (dt: DeltaTimeSecs) =>
      Effect.runPromise(makeEntitiesStage(context).run(dt).pipe(Effect.provide(FrameServicesLayer))),
  }
})

const makeMobBlastHarness = async (
  extraBlocks: ReadonlyArray<readonly [ReturnType<typeof blockPosition>, BlockId]> = [],
  playerInvulnerable = false,
  centerBlock: BlockId = STONE,
) => {
  const centre = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
  const creeper = {
    ...creeperAt(0, 64),
    behaviour: { _tag: 'Lit' as const, burnedSecs: 1.49 },
  }
  const zombie = { ...zombieAt(1, 64), healthPoints: EntityHealthPoints(1) }
  const playerPose = {
    ...INITIAL_PLAYER_POSE,
    feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
  }
  const harness = await Effect.runPromise(makeHarness({
    entity: null,
    entities: [creeper, zombie],
    playerPose,
    blocks: [[centre, centerBlock], ...extraBlocks],
    playerInvulnerable,
  }))
  await Effect.runPromise(Ref.set(harness.state.rollSeed, 3))
  return { harness, zombie, centre }
}

const strictRoster = (coordinator: WorldCommitCoordinatorApi) =>
  coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)

const expectEntityStageExecutionFailure = async (
  state: GameplayStageContext['state'],
  failureTag?: string,
): Promise<void> => {
  const failures = await Effect.runPromise(Ref.get(state.operationFailures))
  const recorded = [...failures].reverse().find((failure) =>
    failure.operation === 'EntityExecution' && failure.subject === 'Entities',
  )
  expect(recorded).toBeDefined()
  expect(recorded?.error).toMatchObject({
    _tag: 'EntitiesStageExecutionFailure',
    ...(failureTag === undefined ? {} : { failureTag }),
  })
}

const expectEntityStagePlanBuildFailure = async (
  state: GameplayStageContext['state'],
  error: unknown,
): Promise<void> => {
  const failures = await Effect.runPromise(Ref.get(state.operationFailures))
  const recorded = [...failures].reverse().find((failure) =>
    failure.operation === 'PlanBuild' && failure.subject === 'Entities',
  )
  expect(recorded).toBeDefined()
  expect(recorded).toMatchObject({
    _tag: 'Failed',
    operation: 'PlanBuild',
    subject: 'Entities',
    error,
  })
}

const seedPendingMobProjectileImpact = async (
  coordinator: WorldCommitCoordinatorApi,
  impact: Readonly<{
    readonly kind?: typeof BLAZE_KIND | typeof GHAST_KIND | typeof SKELETON_KIND | typeof WITCH_KIND | typeof SHULKER_KIND
    readonly projectileId?: string
    readonly entityId?: ReturnType<typeof EntityId>
    readonly point?: ReturnType<typeof position>
    readonly hitKind?: 'block' | 'entity'
  }> = {},
) => {
  const snapshot = await Effect.runPromise(strictRoster(coordinator))
  const projectileId = Schema.decodeUnknownSync(ProjectileIdSchema)(
    impact.projectileId ?? 'mx-gameplay:mob:arrow:test:skeleton:1',
  )
  const point = Schema.decodeUnknownSync(WorldPositionSchema)({
    dimension: 'overworld',
    x: impact.point?.x ?? 0,
    y: impact.point?.y ?? 64,
    z: impact.point?.z ?? 0,
  })
  const state = Schema.decodeUnknownSync(GameplayEntityRosterSchema)({
    ...snapshot.state,
    pendingMobProjectileImpacts: [{
      id: projectileId,
      source: EntityId(impact.kind === BLAZE_KIND ? 'test:blaze' : 'test:skeleton'),
      kind: impact.kind ?? SKELETON_KIND,
      hit: impact.hitKind === 'block'
        ? { kind: 'block', point }
        : { kind: 'entity', entityId: impact.entityId ?? EntityId('mx-gameplay:player-avatar'), point },
    }],
  })
  await Effect.runPromise(coordinator.commit({
    expectedRevision: snapshot.revision,
    expectedDimensions: [],
    changes: [{ ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state }],
  }))
  return projectileId
}

const seedExpiredMobProjectile = async (
  coordinator: WorldCommitCoordinatorApi,
  withExplicitEmptyPending: boolean,
  markResolved = false,
) => {
  const entities = await Effect.runPromise(strictRoster(coordinator))
  const projectileId = Schema.decodeUnknownSync(ProjectileIdSchema)(
    'mx-gameplay:mob:arrow:test:0',
  )
  const source = EntityId('test:skeleton')
  const state = Schema.decodeUnknownSync(GameplayEntityRosterSchema)({
    ...entities.state,
    ...(withExplicitEmptyPending
      ? {
          resolvedMobProjectileIds: markResolved ? [projectileId] : [],
          pendingMobProjectileImpacts: [],
        }
      : {}),
  })
  const projectiles = Schema.decodeUnknownSync(ProjectileServiceSnapshotSchema)({
    projectiles: [{
      id: projectileId,
      dimension: 'overworld',
      shooter: source,
      kind: 'projectile',
      profile: ARROW_PROFILE,
      projectile: {
        state: 'despawned',
        reason: 'lifetime',
        position: position(PositionAxis(8), PositionAxis(64), PositionAxis(0)),
        velocity: { x: 0, y: 0, z: 0 },
        ageSeconds: 3,
        shooterId: source,
      },
    }],
  })
  await Effect.runPromise(coordinator.commit({
    expectedRevision: entities.revision,
    expectedDimensions: [],
    changes: [
      { ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state },
      { ownerId: PROJECTILE_REPLICATED_OWNER_ID, state: projectiles },
    ],
  }))
  return projectileId
}

const seedFlyingMobProjectile = async (
  coordinator: WorldCommitCoordinatorApi,
  id: string,
  at: ReturnType<typeof position>,
  velocity: Readonly<{ x: number; y: number; z: number }>,
) => {
  const entities = await Effect.runPromise(strictRoster(coordinator))
  const source = EntityId('test:skeleton')
  const projectiles = Schema.decodeUnknownSync(ProjectileServiceSnapshotSchema)({
    projectiles: [{
      id: Schema.decodeUnknownSync(ProjectileIdSchema)(id),
      dimension: 'overworld',
      shooter: source,
      kind: 'projectile',
      profile: ARROW_PROFILE,
      projectile: {
        state: 'flying',
        position: at,
        velocity,
        ageSeconds: 0,
        shooterId: source,
      },
    }],
  })
  await Effect.runPromise(coordinator.commit({
    expectedRevision: entities.revision,
    expectedDimensions: [],
    changes: [{ ownerId: PROJECTILE_REPLICATED_OWNER_ID, state: projectiles }],
  }))
}

const spiderAtUnsafeMovementX = (movement?: Schema.Schema.Type<typeof MobMovementStateSchema>): MobEntity => ({
  id: EntityId('test:spider'),
  kind: SPIDER_KIND,
  feetPosition: position(PositionAxis(unsafeMovementX), PositionAxis(64), PositionAxis(0)),
  healthPoints: EntityHealthPoints(16),
  behaviour: hostileMobSnapshot({
    ...initialEcosystemMobState(),
    attackCooldownTicks: 2,
  }, movement === undefined ? {} : { movement }),
})

describe('entities stage owner-backed MobSimulation', () => {
  it('keeps a requested push until a commit takes it', async () => {
    const zombie: MobEntity = {
      ...zombieAt(8, 64),
      feetPosition: position(PositionAxis(8.5), PositionAxis(64), PositionAxis(8.5)),
    }
    const harness = await Effect.runPromise(makeHarness({ entity: zombie, rejectCommit: true }))
    const knockback = {
      id: zombie.id,
      direction: Result.getOrThrow(knockbackDirection(1, 0)),
      distance: BlockLength(2),
    }
    await Effect.runPromise(requestMobKnockback(harness.state, knockback))

    await harness.run(makeDeltaTimeSecs(0.05))
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.entities[0]?.feetPosition.x).toBe(8.5)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingMobKnockbacks))).toStrictEqual([knockback])

    harness.rejectCommits(false)
    await harness.run(makeDeltaTimeSecs(0.05))
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.entities[0]?.feetPosition.x).toBeGreaterThan(10)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingMobKnockbacks))).toStrictEqual([])
  })

  it('leads an animal with wheat in storage slot 0', async () => {
    const cow: MobEntity = {
      id: EntityId('test:following-cow'), kind: COW_KIND,
      feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(4)), healthPoints: EntityHealthPoints(10),
      behaviour: hostileMobSnapshot(initialEcosystemMobState()),
    }
    const storage = emptyPlayerStorage()
    const slots = [...storage.inventory.slots]
    slots[0] = Result.getOrThrow(itemStack('wheat', StackCount(1)))
    const harness = await Effect.runPromise(makeHarness({ entity: cow,
      playerStorage: { ...storage, inventory: { ...storage.inventory, slots } },
    }))
    await Effect.runPromise(Ref.set(harness.state.selectedHotbarSlot, 0))
    await harness.run(makeDeltaTimeSecs(0.05))
    const after = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(after.state.entities[0]?.behaviour).toMatchObject({ behaviour: {
      movementGoal: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    } })
  })
  it('uses the selected hotbar item to lead a nearby animal', async () => {
    const cow: MobEntity = {
      id: EntityId('test:following-cow'), kind: COW_KIND,
      feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(4)), healthPoints: EntityHealthPoints(10),
      behaviour: hostileMobSnapshot(initialEcosystemMobState()),
    }
    const storage = emptyPlayerStorage()
    const slots = [...storage.inventory.slots]
    slots[27] = Result.getOrThrow(itemStack('wheat', StackCount(1)))
    const harness = await Effect.runPromise(makeHarness({ entity: cow,
      playerStorage: { ...storage, inventory: { ...storage.inventory, slots } },
    }))
    await Effect.runPromise(Ref.set(harness.state.selectedHotbarSlot, 27))
    await harness.run(makeDeltaTimeSecs(0.05))
    const after = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(after.state.entities[0]?.behaviour).toMatchObject({ behaviour: {
      movementGoal: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    } })
  })
  it('counts the passive cap around the player, in the player\'s dimension', async () => {
    const feetPosition = position(PositionAxis(20), PositionAxis(64), PositionAxis(-7))
    const harness = await Effect.runPromise(makeHarness({ entity: null,
      playerPose: { feetPosition, yawRadians: 0, pitchRadians: 0 } }))
    await harness.run(makeDeltaTimeSecs(0.05))
    expect(spawnAreaSpy).toHaveBeenLastCalledWith({ centre: feetPosition, dimension: 'overworld' })
  })
  it('does not commit following when the selected item snapshot has a stale revision', async () => {
    const harness = await Effect.runPromise(makeHarness())
    await Effect.runPromise(Ref.set(harness.state.selectedHotbarSlot, 27))
    harness.mismatchNextSnapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID)
    await harness.run(makeDeltaTimeSecs(0.05))
    await expectEntityStageExecutionFailure(harness.state, 'WorldRevisionConflict')
    expect(harness.commits()).toBe(0)
  })
  it.each([
    { floor: Option.getOrThrow(blockIdOf('grass_block')), seed: 1, growthTicks: 0, expectedSheared: false },
    { floor: Option.getOrThrow(blockIdOf('grass_block')), seed: 1000, growthTicks: 0, expectedSheared: true },
    { floor: Option.getOrThrow(blockIdOf('grass_block')), seed: 1000, growthTicks: 100, expectedSheared: false },
    { floor: Option.getOrThrow(blockIdOf('grass_block')), seed: 100000, growthTicks: 100, expectedSheared: true },
    { floor: STONE, seed: 1, growthTicks: 0, expectedSheared: true },
  ])('grazes only on grass and a successful roll: $seed / $growthTicks', async ({ floor, seed, growthTicks, expectedSheared }) => {
    const dirt = Option.getOrThrow(blockIdOf('dirt'))
    const cell = blockPosition(BlockAxis(4), BlockAxis(63), BlockAxis(4))
    const sheep: MobEntity = {
      id: EntityId('test:sheep'), kind: EntityKind('sheep'),
      feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(4)), healthPoints: EntityHealthPoints(10),
      behaviour: hostileMobSnapshot({ ...initialEcosystemMobState(), animal: {
        growthTicks: NonNegativeTickCount(growthTicks), loveTicks: NonNegativeTickCount(0),
        breedingCooldownTicks: NonNegativeTickCount(0), sheared: true,
      } }),
    }
    const harness = await Effect.runPromise(makeHarness({ entity: sheep, block: { position: cell, id: floor } }))
    const odds = growthTicks > 0 ? SHEEP_GRAZING_ODDS.baby : SHEEP_GRAZING_ODDS.adult
    if (floor !== STONE) expect(nextRoll(seed).roll < 1 / odds).toBe(!expectedSheared)
    await Effect.runPromise(Ref.set(harness.state.rollSeed, seed))
    await harness.run(makeDeltaTimeSecs(0))
    const after = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(after.state.entities[0]?.behaviour).toMatchObject({ behaviour: { animal: { sheared: expectedSheared } } })
    const reading = await Effect.runPromise(harness.store.api.getBlock(cell))
    expect(reading).toMatchObject({ _tag: 'Block', block: expectedSheared ? floor : dirt })
  })

  it('lets only one sheep consume the same grass block', async () => {
    const cell = blockPosition(BlockAxis(4), BlockAxis(63), BlockAxis(4))
    const sheep = (id: string): MobEntity => ({
      id: EntityId(id), kind: EntityKind('sheep'),
      feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(4)), healthPoints: EntityHealthPoints(10),
      behaviour: { ...initialEcosystemMobState(), animal: {
        growthTicks: NonNegativeTickCount(0), loveTicks: NonNegativeTickCount(0),
        breedingCooldownTicks: NonNegativeTickCount(0), sheared: true,
      } },
    })
    const harness = await Effect.runPromise(makeHarness({ entities: [sheep('first'), sheep('second')],
      block: { position: cell, id: Option.getOrThrow(blockIdOf('grass_block')) } }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 1))
    await harness.run(makeDeltaTimeSecs(0))
    const after = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(after.state.entities[0]?.behaviour).toMatchObject({ animal: { sheared: false } })
    expect(after.state.entities[1]?.behaviour).toMatchObject({ animal: { sheared: true } })
  })
  it('draws grazing at most once per tick', async () => {
    const cell = blockPosition(BlockAxis(4), BlockAxis(63), BlockAxis(4))
    const sheep: MobEntity = {
      id: EntityId('test:sheep-once'), kind: EntityKind('sheep'),
      feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(4)), healthPoints: EntityHealthPoints(10),
      behaviour: { ...initialEcosystemMobState(), animal: {
        growthTicks: NonNegativeTickCount(0), loveTicks: NonNegativeTickCount(0),
        breedingCooldownTicks: NonNegativeTickCount(0), sheared: true,
      } },
    }
    const harness = await Effect.runPromise(makeHarness({ entity: sheep,
      block: { position: cell, id: Option.getOrThrow(blockIdOf('grass_block')) } }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 100000))
    await harness.run(makeDeltaTimeSecs(0))
    const afterFirst = await Effect.runPromise(Ref.get(harness.state.rollSeed))
    expect(afterFirst).toBe(nextRoll(100000).seed)
    await harness.run(makeDeltaTimeSecs(0))
    expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).toBe(afterFirst)
  })
  it('keeps the grazing seed after a later projectile failure', async () => {
    const cell = blockPosition(BlockAxis(4), BlockAxis(63), BlockAxis(4))
    const sheep: MobEntity = {
      id: EntityId('test:sheep-projectile-failure'), kind: EntityKind('sheep'),
      feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(4)), healthPoints: EntityHealthPoints(10),
      behaviour: { ...initialEcosystemMobState(), animal: {
        growthTicks: NonNegativeTickCount(0), loveTicks: NonNegativeTickCount(0),
        breedingCooldownTicks: NonNegativeTickCount(0), sheared: true,
      } },
    }
    const harness = await Effect.runPromise(makeHarness({ entity: sheep,
      block: { position: cell, id: Option.getOrThrow(blockIdOf('grass_block')) } }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 1))
    const context: GameplayStageContext = { ...harness.context,
      commit: { ...harness.context.commit!, projectileOwnerId: GAMEPLAY_VITALS_OWNER_ID } }
    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)))
    await expectEntityStageExecutionFailure(harness.state, 'SchemaError')
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.entities[0]?.behaviour)
      .toMatchObject({ animal: { sheared: false } })
    expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).toBe(nextRoll(1).seed)
  })
  it('sets each courting animal goal to its distant partner', async () => {
    const parent = (id: string, x: number): MobEntity => ({
      id: EntityId(id), kind: COW_KIND, feetPosition: position(PositionAxis(x), PositionAxis(64), PositionAxis(4)),
      healthPoints: EntityHealthPoints(10), behaviour: hostileMobSnapshot({
        ...initialEcosystemMobState(), animal: { growthTicks: NonNegativeTickCount(0), loveTicks: NonNegativeTickCount(600),
          breedingCooldownTicks: NonNegativeTickCount(0), sheared: false },
      }),
    })
    const harness = await Effect.runPromise(makeHarness({ entities: [parent('a', 4), parent('b', 10)] }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const after = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(after.state.entities[0]?.behaviour).toMatchObject({ behaviour: { movementGoal: position(PositionAxis(10), PositionAxis(64), PositionAxis(4)) } })
    expect(after.state.entities[1]?.behaviour).toMatchObject({ behaviour: { movementGoal: position(PositionAxis(4), PositionAxis(64), PositionAxis(4)) } })
  })
  it('persists breeding and does not advance courtship twice in one tick', async () => {
    const parent = (id: string): MobEntity => ({
      id: EntityId(id), kind: COW_KIND, feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(4)),
      healthPoints: EntityHealthPoints(10), behaviour: hostileMobSnapshot({
        ...initialEcosystemMobState(), animal: { growthTicks: NonNegativeTickCount(0),
          loveTicks: NonNegativeTickCount(600), breedingCooldownTicks: NonNegativeTickCount(0), sheared: false },
      }),
    })
    const harness = await Effect.runPromise(makeHarness({ entities: [parent('a'), parent('b')] }))
    const advance = async (tick: number): Promise<void> => {
      if (tick === 59) return
      await Effect.runPromise(Ref.set(harness.state.tickCount, tick))
      await harness.run(makeDeltaTimeSecs(0.05))
      await advance(tick + 1)
    }
    await advance(0)
    await harness.run(makeDeltaTimeSecs(0.05))
    const before = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(before.state.entities).toHaveLength(2)
    await Effect.runPromise(Ref.set(harness.state.tickCount, 59))
    await harness.run(makeDeltaTimeSecs(0.05))
    const after = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(after.state.entities).toHaveLength(3)
    expect(Schema.decodeUnknownSync(GameplayEntityRosterSchema)(JSON.parse(JSON.stringify(after.state)))).toEqual(after.state)
    expect(after.state.entities[2]?.behaviour).toMatchObject({ behaviour: { animal: { growthTicks: 24000 } } })
    const orbs = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID, ExperienceOrbOwnerSnapshotSchema))
    expect(orbs.state.orbs.length).toBeGreaterThan(0)
    expect(orbs.state.orbs.reduce((total, orb) => total + orb.value * (orb.count ?? 1), 0)).toBeGreaterThanOrEqual(1)
    expect(orbs.state.orbs.reduce((total, orb) => total + orb.value * (orb.count ?? 1), 0)).toBeLessThanOrEqual(7)
    for (const entity of after.state.entities.slice(0, 2)) {
      expect(entity.behaviour).toMatchObject({ behaviour: { animal: { loveTicks: 0, breedingCooldownTicks: 6000 } } })
    }
  })
  it('records a blaze defeat before the experience owner consumes its reward', async () => {
    const harness = await Effect.runPromise(makeHarness({}))
    await Effect.runPromise(Ref.set(harness.state.mobExperience, [{
      source: EntityId('test:blaze'), kind: EntityKind('blaze'),
      at: position(PositionAxis(4), PositionAxis(64), PositionAxis(4)), amount: 10,
    }]))
    await harness.run(makeDeltaTimeSecs(0.05))
    expect(await Effect.runPromise(Ref.get(harness.state.mobExperience))).toStrictEqual([])
    const progress = await Effect.runPromise(getGoalProgressView(harness.state, 'goal.8'))
    expect(progress.completed).toContain('defeat-blaze')
    const orbs = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID, ExperienceOrbOwnerSnapshotSchema))
    expect(orbs.state.orbs.length).toBeGreaterThan(0)
  })
  it('keeps other simulation updates when the breeding experience owner is unavailable', async () => {
    const parent = (id: string, growth: number): MobEntity => ({
      id: EntityId(id), kind: COW_KIND, feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(4)),
      healthPoints: EntityHealthPoints(10), behaviour: hostileMobSnapshot({ ...initialEcosystemMobState(), animal: {
        growthTicks: NonNegativeTickCount(growth), loveTicks: NonNegativeTickCount(growth === 0 ? 600 : 0),
        breedingCooldownTicks: NonNegativeTickCount(0), sheared: false,
      } }),
    })
    const harness = await Effect.runPromise(makeHarness({ entities: [parent('a', 0), parent('b', 0), parent('baby', 100)] }))
    await Effect.runPromise(Ref.set(harness.state.animalCourtship, { tick: null,
      pairs: [{ first: EntityId('a'), second: EntityId('b'), ticks: NonNegativeTickCount(59) }] }))
    const registeredCommit = harness.context.commit
    if (registeredCommit === undefined) throw new Error('expected commit context')
    const { experienceOrbsOwnerId: _unused, ...commit } = registeredCommit
    const stage = makeEntitiesStage({ ...harness.context, commit })
    await Effect.runPromise(stage.run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)))
    const after = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(after.state.entities).toHaveLength(3)
    expect(after.state.entities[2]?.behaviour).toMatchObject({ behaviour: { animal: { growthTicks: 99 } } })
    expect((await Effect.runPromise(Ref.get(harness.state.animalCourtship))).pairs[0]?.ticks).toBe(59)
  })
  it('does not commit breeding when the experience snapshot has a stale revision', async () => {
    const parent = (id: string): MobEntity => ({
      id: EntityId(id), kind: COW_KIND, feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(4)),
      healthPoints: EntityHealthPoints(10), behaviour: hostileMobSnapshot({ ...initialEcosystemMobState(), animal: {
        growthTicks: NonNegativeTickCount(0), loveTicks: NonNegativeTickCount(600),
        breedingCooldownTicks: NonNegativeTickCount(0), sheared: false,
      } }),
    })
    const harness = await Effect.runPromise(makeHarness({ entities: [parent('a'), parent('b')] }))
    await Effect.runPromise(Ref.set(harness.state.animalCourtship, { tick: null,
      pairs: [{ first: EntityId('a'), second: EntityId('b'), ticks: NonNegativeTickCount(59) }] }))
    harness.mismatchNextSnapshot(GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID, 1, 1)
    await harness.run(makeDeltaTimeSecs(0.05))
    await expectEntityStageExecutionFailure(harness.state, 'WorldRevisionConflict')
    expect(harness.commits()).toBe(0)
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.entities).toHaveLength(2)
  })
  it('commits enderman hostility after five visible gaze ticks, freezes while watched, and pursues the same player afterward', async () => {
    const enderman: MobEntity = {
      id: EntityId('test:enderman-gaze'), kind: EntityKind('enderman'),
      feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(8)),
      healthPoints: EntityHealthPoints(40), behaviour: initialBehaviourOfKind(EntityKind('enderman')),
    }
    const feet = position(PositionAxis(4), PositionAxis(64), PositionAxis(0))
    const floor = Array.from({ length: 16 }, (_, z) =>
      [blockPosition(BlockAxis(4), BlockAxis(63), BlockAxis(z)), STONE] as const)
    const harness = await Effect.runPromise(makeHarness({ entity: enderman,
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: feet, yawRadians: Math.PI, pitchRadians: Math.atan(0.93 / 8) },
      blocks: floor,
    }))
    await Effect.runPromise(Effect.gen(function* () {
      for (let tick = 1; tick <= 5; tick += 1) {
        yield* Ref.set(harness.state.tickCount, SimulationTick(tick - 1))
        yield* harness.stage.run(makeDeltaTimeSecs(tick === 1 ? 0 : 0.05)).pipe(Effect.provide(FrameServicesLayer))
        const saved = yield* strictRoster(harness.coordinator)
        expect(saved.state.entities[0]?.behaviour).toMatchObject({ endermanAnger: {
          target: 'mx-gameplay:player-avatar', stareTicks: tick,
        } })
        expect(saved.state.entities[0]?.feetPosition).toEqual(enderman.feetPosition)
      }
    }))
    const player = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema))
    await Effect.runPromise(harness.coordinator.commit({ expectedRevision: player.revision, expectedDimensions: [],
      changes: [{ ownerId: GAMEPLAY_PLAYER_OWNER_ID, state: { ...player.state,
        pose: { ...player.state.pose, yawRadians: 0 },
      } }],
    }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 3))
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(5)))
    await harness.run(makeDeltaTimeSecs(0.05))
    const chasing = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(chasing.state.entities[0]?.behaviour).toMatchObject({ endermanAnger: { stareTicks: 5 }, movement: {
      goal: { x: 4, y: 64, z: 0 }, profile: { height: 2.9 },
    } })
    expect(chasing.state.entities[0]?.feetPosition.z).toBeLessThan(8)
  })

  it.each(['stone', 'glass', 'torch', 'stone_slab'] as const)('checks enderman gaze against the %s collision shape', async (block) => {
    const enderman: MobEntity = {
      id: EntityId('test:enderman-obstruction'), kind: EntityKind('enderman'),
      feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(8)),
      healthPoints: EntityHealthPoints(40), behaviour: initialBehaviourOfKind(EntityKind('enderman')),
    }
    const harness = await Effect.runPromise(makeHarness({ entity: enderman,
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(0)),
        yawRadians: Math.PI, pitchRadians: Math.atan(0.93 / 8) },
      block: { position: blockPosition(BlockAxis(4), BlockAxis(66), BlockAxis(4)), id: Option.getOrThrow(blockIdOf(block)) },
    }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const saved = await Effect.runPromise(strictRoster(harness.coordinator))
    if (block === 'stone' || block === 'glass' || block === 'stone_slab') {
      expect(saved.state.entities[0]?.behaviour).not.toHaveProperty('endermanAnger')
    } else {
      expect(saved.state.entities[0]?.behaviour).toMatchObject({ endermanAnger: { stareTicks: 1 } })
    }
  })

  it('resets enderman warmup when the owner pose turns away, and routes an angry enderman hit through armor and vitals', async () => {
    const enderman: MobEntity = {
      id: EntityId('test:enderman-hit'), kind: EntityKind('enderman'),
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(1)),
      healthPoints: EntityHealthPoints(40), behaviour: hostileMobSnapshot({ _tag: 'Steady' }, {
        endermanAnger: { target: EntityId('mx-gameplay:player-avatar'), stareTicks: 4 },
      }),
    }
    const harness = await Effect.runPromise(makeHarness({ entity: enderman,
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
        yawRadians: Math.PI, pitchRadians: 0 },
    }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const saved = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(saved.state.entities[0]?.behaviour).not.toHaveProperty('endermanAnger')
    await Effect.runPromise(harness.coordinator.commit({ expectedRevision: saved.revision, expectedDimensions: [], changes: [{
      ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: { ...saved.state, entities: [{ ...enderman, dimension: INITIAL_DIMENSION,
        behaviour: hostileMobSnapshot({ _tag: 'Steady' }, { endermanAnger: {
          target: EntityId('mx-gameplay:player-avatar'), stareTicks: 5, expiresAt: SimulationTick(400),
        } }),
      }] },
    }] }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const vitals = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))
    expect(vitals.state.vitals.healthPoints).toBe(13)
    const after = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(after.state.entities[0]?.behaviour).toMatchObject({
      endermanAnger: { stareTicks: 5 }, ecosystem: { attackCooldownTicks: 20 },
    })
  })

  it('resets an enderman gaze candidate when its eye ray enters an unloaded chunk', async () => {
    const enderman: MobEntity = {
      id: EntityId('test:enderman-unloaded'), kind: EntityKind('enderman'),
      feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(20)),
      healthPoints: EntityHealthPoints(40), behaviour: hostileMobSnapshot({ _tag: 'Steady' }, {
        endermanAnger: { target: EntityId('mx-gameplay:player-avatar'), stareTicks: 4 },
      }),
    }
    const harness = await Effect.runPromise(makeHarness({ entity: enderman, loadedChunks: ['0,0'],
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(0)),
        yawRadians: Math.PI, pitchRadians: Math.atan(0.93 / 20) },
    }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const saved = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(saved.state.entities[0]?.behaviour).not.toHaveProperty('endermanAnger')
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toEqual([])
  })

  it('preserves a gaze-faulted enderman and drains the corrupt cell reason only once', async () => {
    const enderman: MobEntity = {
      id: EntityId('test:enderman-corrupt'), kind: EntityKind('enderman'),
      feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(8)),
      healthPoints: EntityHealthPoints(40), behaviour: hostileMobSnapshot({ _tag: 'Steady' }, {
        endermanAnger: { target: EntityId('mx-gameplay:player-avatar'), stareTicks: 4 },
      }),
    }
    const harness = await Effect.runPromise(makeHarness({ entity: enderman, shortChunkBuffer: true,
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(0)),
        yawRadians: Math.PI, pitchRadians: Math.atan(0.93 / 8) },
    }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const saved = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(saved.state.entities[0]).toMatchObject(enderman)
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toMatchObject([{
      _tag: 'EntityWorldDataFault', source: 'EndermanGaze', target: { _tag: 'Cell' },
      failure: { _tag: 'EntityWorldCorruptBuffer' },
    }])
    await harness.run(makeDeltaTimeSecs(0.05))
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toEqual([])
  })

  it('allows a watched angry enderman twenty blocks away to approach', async () => {
    const enderman: MobEntity = {
      id: EntityId('test:enderman-far-stare'), kind: EntityKind('enderman'),
      feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(20)),
      healthPoints: EntityHealthPoints(40), behaviour: hostileMobSnapshot({ _tag: 'Steady' }, {
        endermanAnger: { target: EntityId('mx-gameplay:player-avatar'), stareTicks: 5, expiresAt: SimulationTick(400) },
      }),
    }
    const harness = await Effect.runPromise(makeHarness({ entity: enderman, loadedChunks: ['0,0', '0,1'],
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(0)),
        yawRadians: Math.PI, pitchRadians: Math.atan(0.93 / 20) },
      blocks: Array.from({ length: 24 }, (_, z) => [blockPosition(BlockAxis(4), BlockAxis(63), BlockAxis(z)), STONE] as const),
    }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 100000))
    await harness.run(makeDeltaTimeSecs(0.05))
    const saved = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(saved.state.entities[0]?.feetPosition.z).toBeLessThan(20)
  })

  it.each(['cactus', 'torch'] as const)('requires a clear eye segment before an angry enderman attacks across %s', async (obstruction) => {
    const enderman: MobEntity = {
      id: EntityId('test:enderman-melee-los'), kind: EntityKind('enderman'),
      feetPosition: position(PositionAxis(1.24), PositionAxis(64), PositionAxis(0.5)),
      healthPoints: EntityHealthPoints(40), behaviour: hostileMobSnapshot({ _tag: 'Steady' }, {
        endermanAnger: { target: EntityId('mx-gameplay:player-avatar'), stareTicks: 5, expiresAt: SimulationTick(400) },
      }),
    }
    const id = Option.getOrThrow(blockIdOf(obstruction))
    const harness = await Effect.runPromise(makeHarness({ entity: enderman, loadedChunks: ['-1,0', '0,0'],
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: position(PositionAxis(-0.24), PositionAxis(64), PositionAxis(0.5)),
        yawRadians: Math.PI, pitchRadians: 0 },
      blocks: [[blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0)), id],
        [blockPosition(BlockAxis(0), BlockAxis(65), BlockAxis(0)), id]],
    }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const vitals = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))
    expect(vitals.state.vitals.healthPoints).toBe(obstruction === 'cactus' ? 20 : 13)
  })

  it.each([-4, 300])('observes an enderman eye segment at world height %s without inventing loaded cells', async (y) => {
    const enderman: MobEntity = {
      id: EntityId('test:enderman-world-height'), kind: EntityKind('enderman'),
      feetPosition: position(PositionAxis(4), PositionAxis(y), PositionAxis(8)),
      healthPoints: EntityHealthPoints(40), behaviour: initialBehaviourOfKind(EntityKind('enderman')),
    }
    const harness = await Effect.runPromise(makeHarness({ entity: enderman,
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: position(PositionAxis(4), PositionAxis(y), PositionAxis(0)),
        yawRadians: Math.PI, pitchRadians: Math.atan(0.93 / 8) },
    }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const saved = await Effect.runPromise(strictRoster(harness.coordinator))
    if (y < 0) expect(saved.state.entities[0]?.behaviour).not.toHaveProperty('endermanAnger')
    else expect(saved.state.entities[0]?.behaviour).toMatchObject({ endermanAnger: { stareTicks: 1 } })
  })

  it('records an enderman eye ray whose origin cannot be represented as a block cell', async () => {
    const enderman: MobEntity = {
      id: EntityId('test:enderman-unrepresentable-ray'), kind: EntityKind('enderman'),
      feetPosition: position(PositionAxis(Number.MAX_SAFE_INTEGER), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(40), behaviour: initialBehaviourOfKind(EntityKind('enderman')),
    }
    const harness = await Effect.runPromise(makeHarness({ entity: enderman,
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: position(PositionAxis(2 ** 53), PositionAxis(64), PositionAxis(0)),
        yawRadians: Math.PI / 2, pitchRadians: Math.atan(0.93) },
    }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const faults = await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))
    expect(faults).toContainEqual(expect.objectContaining({
      source: 'EndermanGaze', failure: expect.objectContaining({
        _tag: 'EntityWorldRaycastFailure',
        failure: expect.objectContaining({ _tag: 'BrandError', message: expect.any(String), issue: expect.any(Object) }),
      }),
    }))
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.entities[0]).toMatchObject(enderman)
  })

  it('retains either physics failure type when decoding a recorded raycast fault', () => {
    const brandFailure = Option.getOrThrow(Result.getFailure(BlockAxis.result(2 ** 53)))
    const failures = [brandFailure, new RangeError('ray traversal bound exceeded')]
    for (const failure of failures) {
      const fault = { _tag: 'EntityWorldRaycastFailure', position: INITIAL_PLAYER_POSE.feetPosition, failure }
      expect(Schema.decodeUnknownSync(EntityWorldQueryFailureSchema)(fault)).toBe(fault)
    }
    expect(Result.isFailure(Schema.decodeUnknownResult(EntityWorldQueryFailureSchema)({
      _tag: 'EntityWorldRaycastFailure', position: INITIAL_PLAYER_POSE.feetPosition, failure: 'unreadable',
    }))).toBe(true)
    expect(Result.isFailure(Schema.decodeUnknownResult(EntityWorldQueryFailureSchema)({
      _tag: 'EntityWorldRaycastFailure', position: null, failure: brandFailure,
    }))).toBe(true)
    expect(brandFailure).toBeInstanceOf(Brand.BrandError)
  })

  it('acquires an enderman at the feet range boundary even when its eye segment exceeds 64 blocks', async () => {
    const enderman: MobEntity = {
      id: EntityId('test:enderman-range-edge'), kind: EntityKind('enderman'),
      feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(64)),
      healthPoints: EntityHealthPoints(40), behaviour: initialBehaviourOfKind(EntityKind('enderman')),
    }
    const harness = await Effect.runPromise(makeHarness({ entity: enderman,
      loadedChunks: ['0,0', '0,1', '0,2', '0,3', '0,4'],
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(0)),
        yawRadians: Math.PI, pitchRadians: Math.atan(0.93 / 64) },
    }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const saved = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(saved.state.entities[0]?.behaviour).toMatchObject({ endermanAnger: { stareTicks: 1 } })
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toEqual([])
  })

  it('uses one shared gaze window for two endermen in the same loaded region', async () => {
    const first: MobEntity = {
      id: EntityId('test:enderman-shared-window-a'), kind: EntityKind('enderman'),
      feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(8)),
      healthPoints: EntityHealthPoints(40), behaviour: initialBehaviourOfKind(EntityKind('enderman')),
    }
    const second: MobEntity = { ...first, id: EntityId('test:enderman-shared-window-b'),
      feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(9)) }
    let singlePeeks = 0
    let pairPeeks = 0
    const playerPose = { ...INITIAL_PLAYER_POSE, feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(0)),
      yawRadians: Math.PI, pitchRadians: Math.atan(0.93 / 8) }
    const single = await Effect.runPromise(makeHarness({ entities: [first], playerPose,
      onChunkPeek: () => { singlePeeks += 1 } }))
    const pair = await Effect.runPromise(makeHarness({ entities: [first, second], playerPose,
      onChunkPeek: () => { pairPeeks += 1 } }))
    await single.run(makeDeltaTimeSecs(0.05))
    await pair.run(makeDeltaTimeSecs(0.05))
    expect(singlePeeks).toBeGreaterThan(0)
    expect(pairPeeks).toBe(singlePeeks)
    const saved = await Effect.runPromise(strictRoster(pair.coordinator))
    expect(saved.state.entities).toHaveLength(2)
    expect(saved.state.entities.map(({ behaviour }) => behaviour)).toMatchObject([
      { endermanAnger: { stareTicks: 1 } }, { endermanAnger: { stareTicks: 1 } },
    ])
  })

  it.each([
    { height: 1, healthPoints: 13 },
    { height: 2, healthPoints: 20 },
  ])('uses the shared three-dimensional melee range for an angry enderman $height above the player', async ({ height, healthPoints }) => {
    const enderman: MobEntity = {
      id: EntityId('test:enderman-elevated-melee'), kind: EntityKind('enderman'),
      feetPosition: position(PositionAxis(0), PositionAxis(64 + height), PositionAxis(1)),
      healthPoints: EntityHealthPoints(40), behaviour: hostileMobSnapshot({ _tag: 'Steady' }, {
        endermanAnger: { target: EntityId('mx-gameplay:player-avatar'), stareTicks: 5, expiresAt: SimulationTick(400) },
      }),
    }
    const harness = await Effect.runPromise(makeHarness({ entity: enderman,
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
        yawRadians: Math.PI, pitchRadians: 0 },
    }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const vitals = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))
    expect(vitals.state.vitals.healthPoints).toBe(healthPoints)
  })

  it('clears enderman anger on player death and does not restore it when that player revives', async () => {
    const enderman: MobEntity = {
      id: EntityId('test:enderman-dead-target'), kind: EntityKind('enderman'),
      feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(8)),
      healthPoints: EntityHealthPoints(40), behaviour: hostileMobSnapshot({ _tag: 'Steady' }, {
        endermanAnger: { target: EntityId('mx-gameplay:player-avatar'), stareTicks: 5, expiresAt: SimulationTick(400) },
      }),
    }
    const harness = await Effect.runPromise(makeHarness({ entity: enderman,
      vitals: { ...SPAWN_VITALS, healthPoints: EntityHealthPoints(0) },
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(0)),
        yawRadians: Math.PI, pitchRadians: 0 },
    }))
    await harness.run(makeDeltaTimeSecs(0.05))
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.entities[0]?.behaviour)
      .not.toHaveProperty('endermanAnger')
    const vitals = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))
    await Effect.runPromise(harness.coordinator.commit({ expectedRevision: vitals.revision, expectedDimensions: [], changes: [{
      ownerId: GAMEPLAY_VITALS_OWNER_ID, state: { vitals: SPAWN_VITALS },
    }] }))
    await harness.run(makeDeltaTimeSecs(0.05))
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.entities[0]?.behaviour)
      .not.toHaveProperty('endermanAnger')
  })

  it('clears the angry target of an enderman left in another dimension without ticking that mob', async () => {
    const enderman: MobEntity = {
      id: EntityId('test:enderman-other-dimension'), kind: EntityKind('enderman'), dimension: 'nether',
      feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(8)),
      healthPoints: EntityHealthPoints(40), behaviour: hostileMobSnapshot({ _tag: 'Steady' }, {
        ageTicks: 40,
        endermanAnger: { target: EntityId('mx-gameplay:player-avatar'), stareTicks: 5, expiresAt: SimulationTick(400) },
      }),
    }
    const harness = await Effect.runPromise(makeHarness({ entity: enderman }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const saved = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(saved.state.entities[0]?.behaviour).not.toHaveProperty('endermanAnger')
    expect(saved.state.entities[0]?.behaviour).toMatchObject({ ageTicks: 40 })
    expect(saved.state.entities[0]?.feetPosition).toEqual(enderman.feetPosition)
    expect(saved.state.entities[0]?.healthPoints).toBe(enderman.healthPoints)
  })

  it('keeps an already neutral enderman in another dimension unchanged', async () => {
    const enderman: MobEntity = {
      id: EntityId('test:enderman-neutral-other-dimension'), kind: EntityKind('enderman'), dimension: 'nether',
      feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(8)),
      healthPoints: EntityHealthPoints(40), behaviour: hostileMobSnapshot({ _tag: 'Steady' }, { ageTicks: 40 }),
    }
    const harness = await Effect.runPromise(makeHarness({ entity: enderman }))
    const before = await Effect.runPromise(strictRoster(harness.coordinator))
    await harness.run(makeDeltaTimeSecs(0.05))
    expect(await Effect.runPromise(strictRoster(harness.coordinator))).toStrictEqual(before)
    expect(harness.commits()).toBe(0)
  })

  it('preserves enderman anger when the vitals owner is unavailable and continues other mobs', async () => {
    const enderman: MobEntity = {
      id: EntityId('test:enderman-missing-vitals'), kind: EntityKind('enderman'),
      feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(8)),
      healthPoints: EntityHealthPoints(40), behaviour: hostileMobSnapshot({ _tag: 'Steady' }, {
        endermanAnger: { target: EntityId('mx-gameplay:player-avatar'), stareTicks: 5, expiresAt: SimulationTick(400) },
      }),
    }
    const cow: MobEntity = {
      id: EntityId('test:cow-with-unavailable-enderman-vitals'), kind: COW_KIND,
      feetPosition: position(PositionAxis(6), PositionAxis(64), PositionAxis(8)),
      healthPoints: EntityHealthPoints(10), behaviour: initialBehaviourOfKind(COW_KIND),
    }
    const harness = await Effect.runPromise(makeHarness({ entities: [enderman, cow] }))
    const before = await Effect.runPromise(strictRoster(harness.coordinator))
    const commit = harness.context.commit
    if (commit === undefined) throw new Error('the harness must provide commit services')
    const { vitalsOwnerId, ...withoutVitals } = commit
    expect(vitalsOwnerId).toBe(GAMEPLAY_VITALS_OWNER_ID)
    const context = { ...harness.context, commit: withoutVitals }
    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)))
    const saved = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(saved.state.entities.find(({ id }) => id === enderman.id)).toEqual(before.state.entities[0])
    expect(saved.state.entities.find(({ id }) => id === cow.id)?.behaviour).toMatchObject({ ageTicks: 1 })
    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toContainEqual({
      _tag: 'Unsupported', action: 'MobSimulation', reason: 'OwnerRegistrationUnavailable',
    })
  })

  it('leaves enderman anger unchanged when the observed vitals revision differs', async () => {
    const enderman: MobEntity = {
      id: EntityId('test:enderman-vitals-revision'), kind: EntityKind('enderman'),
      feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(8)),
      healthPoints: EntityHealthPoints(40), behaviour: hostileMobSnapshot({ _tag: 'Steady' }, {
        endermanAnger: { target: EntityId('mx-gameplay:player-avatar'), stareTicks: 5, expiresAt: SimulationTick(400) },
      }),
    }
    const harness = await Effect.runPromise(makeHarness({ entity: enderman }))
    const before = await Effect.runPromise(strictRoster(harness.coordinator))
    harness.mismatchNextSnapshot(GAMEPLAY_VITALS_OWNER_ID)
    await harness.run(makeDeltaTimeSecs(0.05))
    expect(await Effect.runPromise(strictRoster(harness.coordinator))).toStrictEqual(before)
    expect(harness.commits()).toBe(0)
    await expectEntityStageExecutionFailure(harness.state, 'WorldRevisionConflict')
  })

  it('preserves one gaze-faulted enderman while another acquires the player through the shared window', async () => {
    const faulted: MobEntity = {
      id: EntityId('test:enderman-isolated-gaze-fault'), kind: EntityKind('enderman'),
      feetPosition: position(PositionAxis(4.9), PositionAxis(64), PositionAxis(8)),
      healthPoints: EntityHealthPoints(40), behaviour: initialBehaviourOfKind(EntityKind('enderman')),
    }
    const visible: MobEntity = { ...faulted, id: EntityId('test:enderman-isolated-gaze-success'),
      feetPosition: position(PositionAxis(5.3), PositionAxis(64), PositionAxis(8)) }
    const harness = await Effect.runPromise(makeHarness({ entities: [faulted, visible],
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: position(PositionAxis(4.9), PositionAxis(64), PositionAxis(0)),
        yawRadians: Math.PI, pitchRadians: Math.atan(0.93 / 8) },
    }))
    const before = await Effect.runPromise(strictRoster(harness.coordinator))
    const invalidCell = blockPosition(BlockAxis(4), BlockAxis(66), BlockAxis(4))
    await Effect.runPromise(injectRawBlockId(harness.store.api, invalidCell, BlockId(60_000)))
    await harness.run(makeDeltaTimeSecs(0.05))
    const saved = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(saved.state.entities.find(({ id }) => id === faulted.id)).toEqual(before.state.entities[0])
    expect(saved.state.entities.find(({ id }) => id === visible.id)?.behaviour).toMatchObject({
      endermanAnger: { target: 'mx-gameplay:player-avatar', stareTicks: 1 },
    })
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toEqual([{
      _tag: 'EntityWorldDataFault', source: 'EndermanGaze', target: { _tag: 'Cell', cell: invalidCell },
      failure: { _tag: 'EntityWorldUnregisteredBlockId', cell: invalidCell, blockId: BlockId(60_000) },
    }])
  })

  it('maps every typed mob movement fault to its stage fault', () => {
    const entityId = EntityId('test:movement-fault-mapping')
    const simulationFailure = {
      _tag: 'MobMovementPhysicsFailure' as const,
      index: NonNegativeTickCount(0),
      reason: 'invalid-body' as const,
    }
    const repairFailure = { _tag: 'EcosystemMobStateRepairFailure' as const, field: 'burningTicks' as const }

    expect([
      entityStageFaultForMobMovement({
        _tag: 'MobMovementRosterFailure', reason: 'invalid-state', entityId,
      }),
      entityStageFaultForMobMovement({
        _tag: 'MobMovementRosterFailure', reason: 'invalid-state', entityId, entityKind: COW_KIND, repairFailure,
      }),
      entityStageFaultForMobMovement({
        _tag: 'MobMovementRosterFailure', reason: 'invalid-goal', entityId,
      }),
      entityStageFaultForMobMovement({
        _tag: 'MobMovementRosterFailure', reason: 'simulation-rejected', entityId, failure: simulationFailure,
      }),
      entityStageFaultForMobMovement({
        _tag: 'MobMovementRosterFailure', reason: 'step-failed', entityId, failure: simulationFailure,
      }),
    ]).toStrictEqual([
      { _tag: 'MobMovementExecutionFault', entityId, reason: 'invalid-state' },
      { _tag: 'MobBehaviourRepairFault', entityId, entityKind: COW_KIND, failure: repairFailure },
      { _tag: 'MobMovementExecutionFault', entityId, reason: 'invalid-goal' },
      { _tag: 'MobMovementExecutionFault', entityId, reason: 'simulation-rejected', failure: simulationFailure },
      { _tag: 'MobMovementExecutionFault', entityId, reason: 'step-failed', failure: simulationFailure },
    ])
  })

  it.each([
    [new Error('snapshot failed'), 'Error'],
    [{}, 'UnknownFailure'],
    ['unavailable', 'string'],
  ] as const)('records the stage failure tag for %s', async (failure, failureTag) => {
    const harness = await Effect.runPromise(makeHarness({ entity: null }))
    const commit = harness.context.commit!
    const failedCoordinator: WorldCommitCoordinatorApi = {
      ...commit.coordinator,
      snapshot: <Codec extends Schema.Codec<any, any>>(
        _ownerId: ReturnType<typeof makeReplicatedOwnerId>,
        _schema: Codec,
      ) => Effect.fail(failure as never),
    }
    const context: GameplayStageContext = {
      ...harness.context,
      commit: { ...commit, coordinator: failedCoordinator },
    }

    const exit = await Effect.runPromiseExit(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, failureTag)
  })

  it('deduplicates typed registry and movement-repair fault identities across drains', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null }))
    const cell = { x: BlockAxis(0), y: BlockAxis(64), z: BlockAxis(0) }
    const registryFailure = {
      _tag: 'EntityWorldRegistryFailure' as const,
      cell,
      failure: {
        _tag: 'BlockPropertyFailure' as const,
        reason: 'type' as const,
        message: 'block properties are unavailable',
      },
    }
    const registryFault = {
      _tag: 'EntityWorldDataFault' as const,
      source: 'MobMovement' as const,
      target: { _tag: 'Cell' as const, cell },
      failure: registryFailure,
    }
    const repairFault = {
      _tag: 'MobBehaviourRepairFault' as const,
      entityId: EntityId('test:movement-state-repair'),
      entityKind: COW_KIND,
      failure: { _tag: 'MobMovementStateRepairFailure' as const },
    }

    await Effect.runPromise(recordGameplayEntityStageFault(harness.state, registryFault))
    await Effect.runPromise(recordGameplayEntityStageFault(harness.state, registryFault))
    await Effect.runPromise(recordGameplayEntityStageFault(harness.state, repairFault))
    await Effect.runPromise(recordGameplayEntityStageFault(harness.state, repairFault))

    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toStrictEqual([
      registryFault,
      repairFault,
    ])
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toStrictEqual([])
  })

  it.each([
    ['invalid-state', undefined],
    ['invalid-goal', 'previous-movement'],
  ] as const)('records a typed movement fault for %s at an unsafe finite goal', async (reason, previousMovement) => {
    const spider = spiderAtUnsafeMovementX()
    const movement = previousMovement === undefined
      ? undefined
      : Schema.decodeUnknownSync(MobMovementStateSchema)({
          id: spider.id,
          body: {
            kind: 'dynamic',
            x: unsafeMovementX,
            y: 64.45,
            z: 0,
            vx: 0,
            vy: 0,
            vz: 0,
          },
          profile: { kind: 'spider', width: 1.4, height: 0.9 },
          goal: { x: 0, y: 64, z: 0 },
          path: [],
          pathIndex: 0,
          stuckTicks: 0,
          isGrounded: false,
          movementSpeed: 3,
        })
    const entity = spiderAtUnsafeMovementX(movement)
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(unsafeMovementX), PositionAxis(66), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({ entity, playerPose }))
    const rosterBefore = await Effect.runPromise(strictRoster(harness.coordinator))
    const playerBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_OWNER_ID,
      PlayerServiceSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)

    expect(Number.isFinite(unsafeMovementX)).toBe(true)
    expect(Number.isSafeInteger(unsafeMovementX)).toBe(false)
    expect(rosterBefore.state.entities[0]?.feetPosition.x).toBe(unsafeMovementX)
    expect(playerBefore.state.pose.feetPosition.x).toBe(unsafeMovementX)
    expect(playerBefore.state.pose.feetPosition.y).toBe(66)

    const exit = await Effect.runPromiseExit(
      harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)),
    )

    expect(exit._tag).toBe('Success')
    expect(await Effect.runPromise(Ref.get(harness.state.entityStageFaults))).toMatchObject({
      pending: expect.arrayContaining([{
        _tag: 'MobMovementExecutionFault',
        reason,
        entityId: EntityId('test:spider'),
      }]),
    })
    expect(await Effect.runPromise(Ref.get(harness.state.entityStageFaults))).toMatchObject({
      pending: expect.arrayContaining([expect.objectContaining({
        _tag: 'EntityWorldDataFault',
        source: 'MobMovement',
        failure: expect.objectContaining({ _tag: 'EntityWorldInvalidCell', reason: 'not-block-coordinate' }),
      })]),
    })
    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(strictRoster(harness.coordinator))).toStrictEqual(rosterBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
  })

  it('records an invalid player target as a position when no block cell can be selected', async () => {
    const target = position(PositionAxis(unsafeMovementX), PositionAxis(64), PositionAxis(0))
    const harness = await Effect.runPromise(makeHarness({
      entity: spiderAtUnsafeMovementX(),
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: target,
      },
    }))

    const exit = await Effect.runPromiseExit(
      harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)),
    )
    const faults = await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))

    expect(exit._tag).toBe('Success')
    expect(faults).toContainEqual({
      _tag: 'EntityWorldDataFault',
      source: 'MobMovement',
      target: { _tag: 'Position', position: target },
      failure: { _tag: 'EntityWorldInvalidCell', reason: 'not-block-coordinate', position: target },
    })
    expect(faults).toContainEqual(expect.objectContaining({
      _tag: 'MobMovementExecutionFault',
      entityId: EntityId('test:spider'),
    }))
  })

  it('records an invalid movement world query against its entity', async () => {
    const entityId = EntityId('test:spider')
    const feetPosition = position(PositionAxis(3.5), PositionAxis(64), PositionAxis(0.5))
    const movement = Schema.decodeUnknownSync(MobMovementStateSchema)({
      id: entityId,
      body: { kind: 'dynamic', x: 3.5, y: 64.45, z: 0.5, vx: 0.1, vy: 0, vz: 0 },
      profile: { kind: 'spider', width: 1.4, height: 0.9 },
      goal: { x: 3, y: 64, z: 0 },
      path: [{ x: 3, y: 64, z: 0, action: 'start' }],
      pathIndex: 1,
      stuckTicks: 0,
      isGrounded: true,
      movementSpeed: 3,
    })
    const entity = {
      ...spiderAtUnsafeMovementX(movement),
      feetPosition,
    }
    const harness = await Effect.runPromise(makeHarness({
      entity,
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition,
      },
    }))

    movementWorldFaultInjection.enabled = true
    try {
      const exit = await Effect.runPromiseExit(
        harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)),
      )
      const faults = await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))

      expect(exit._tag).toBe('Success')
      expect(faults).toContainEqual({
        _tag: 'EntityWorldDataFault',
        source: 'MobMovement',
        target: { _tag: 'Entity', entityId },
        failure: {
          _tag: 'EntityWorldInvalidCell',
          reason: 'not-block-coordinate',
          position: position(PositionAxis(unsafeMovementX), PositionAxis(64), PositionAxis(0)),
        },
      })
    } finally {
      movementWorldFaultInjection.enabled = false
    }
  })

  it('commits the registered entity owner exactly once across generated frame deltas', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 10 }), async (ticks) => {
        const harness = await Effect.runPromise(makeHarness())
        const before = await Effect.runPromise(strictRoster(harness.coordinator))
        const initial = Schema.decodeUnknownSync(GameplayEntityRosterSchema)(before.state)
        const dt = (ticks * 0.05) as Parameters<typeof harness.stage.run>[0]
        await harness.run(dt)
        const after = await Effect.runPromise(strictRoster(harness.coordinator))
        const decoded = Schema.decodeUnknownSync(GameplayEntityRosterSchema)(after.state)

        expect(harness.commits()).toBe(1)
        expect(decoded.entities[0]?.behaviour).not.toStrictEqual(initial.entities[0]?.behaviour)
        expect(after.revision).toBe(before.revision + 1)
      }),
      { numRuns: 12 },
    )
  })

  it('commits registered mob-contact damage and the mob roster in one owner request', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: zombieAt(1, 64),
      playerPose,
    }))
    const beforeVitals = await Effect.runPromise(
      harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
    )
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)

    await harness.run(0.25 as DeltaTimeSecs)

    const afterRoster = await Effect.runPromise(strictRoster(harness.coordinator))
    const afterVitals = await Effect.runPromise(
      harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
    )
    const decodedRoster = Schema.decodeUnknownSync(GameplayEntityRosterSchema)(afterRoster.state)
    const decodedVitals = Schema.decodeUnknownSync(ExperienceOrbVitalsOwnerSnapshotSchema)(afterVitals.state)
    const damages = await Effect.runPromise(Ref.get(harness.state.playerDamages))

    expect(harness.commits()).toBe(1)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toContain(GAMEPLAY_ENTITIES_OWNER_ID)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toContain(GAMEPLAY_VITALS_OWNER_ID)
    expect(afterRoster.revision).toBe(revisionBefore + 1)
    expect(decodedRoster.entities[0]?.behaviour).toMatchObject({ ageTicks: 1 })
    expect(decodedVitals.vitals.healthPoints).toBeLessThan(beforeVitals.state.vitals.healthPoints)
    expect(damages).toMatchObject([{
      _tag: 'HostileContact',
      source: EntityId('test:zombie'),
      damage: { amount: 3, cause: 'mob' },
    }])
  })

  it('retaliates with Thorns across the 15 percent boundary without changing player damage', async () => {
    // Java Edition 26.3 gives Thorns I a 15% chance per armor piece and 1–5 damage.
    // https://minecraft.wiki/w/Thorns
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const run = async (seed: number, playerStorage: PlayerStorage) => {
      const harness = await Effect.runPromise(makeHarness({
        entity: zombieAt(1, 64),
        playerPose,
        playerStorage,
      }))
      await Effect.runPromise(Ref.set(harness.state.rollSeed, seed))
      await harness.run(makeDeltaTimeSecs(0.25))
      const [roster, vitals, storage, playerDamages] = await Effect.runPromise(Effect.all([
        strictRoster(harness.coordinator),
        harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
        harness.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
        Ref.get(harness.state.playerDamages),
      ]))
      return {
        harness,
        zombieHealth: Number(roster.state.entities.find(({ id }) => id === EntityId('test:zombie'))?.healthPoints),
        playerHealth: Number(vitals.state.vitals.healthPoints),
        helmetDurability: storage.state.equipment.slots.head?.durability?.current,
        playerDamages,
      }
    }

    const successSeed = 146_939
    const failureSeed = 785_805
    const successRoll = nextRoll(successSeed)
    const failureRoll = nextRoll(failureSeed)
    expect(successRoll.roll).toBe(0.14999887214507854)
    expect(failureRoll.roll).toBe(0.15000009543728088)
    const expectedRetaliationDamage = 1.1242078729552254

    const retaliating = await run(successSeed, thornsIronHelmetStorage())
    const noThorns = await run(successSeed, plainDurableIronHelmetStorage())
    const outsideChance = await run(failureSeed, thornsIronHelmetStorage())

    expect(retaliating.zombieHealth).toBeCloseTo(20 - expectedRetaliationDamage, 10)
    expect(noThorns.zombieHealth).toBe(20)
    expect(outsideChance.zombieHealth).toBe(20)
    expect(retaliating.playerDamages).toStrictEqual(noThorns.playerDamages)
    expect(outsideChance.playerDamages).toStrictEqual(noThorns.playerDamages)
    expect(retaliating.playerHealth).toBe(noThorns.playerHealth)
    expect(outsideChance.playerHealth).toBe(noThorns.playerHealth)
    expect(retaliating.helmetDurability).toBe((noThorns.helmetDurability ?? 0) - 2)
    expect(outsideChance.helmetDurability).toBe(noThorns.helmetDurability)
    expect(retaliating.harness.commits()).toBe(1)
    expect(retaliating.harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toEqual(
      expect.arrayContaining([GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GAMEPLAY_VITALS_OWNER_ID]),
    )
  })

  it('does not reuse a Thorns helmet after an earlier contact breaks it in the same frame', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const spider = ecosystemMobAt('test:spider-before-zombie', SPIDER_KIND, 1, 64)
    const zombie = zombieAt(1.4, 64)
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      entities: [spider, zombie],
      playerPose,
      playerStorage: nearlyBrokenThornsIronHelmetStorage(),
    }))
    const seed = 19_166
    const firstThornsRoll = nextRoll(seed)
    const staleSnapshotSecondRoll = nextRoll(firstThornsRoll.seed)
    expect(firstThornsRoll.roll).toBeGreaterThanOrEqual(0.15)
    expect(staleSnapshotSecondRoll.roll).toBeLessThan(0.15)
    await Effect.runPromise(Ref.set(harness.state.rollSeed, seed))

    await harness.run(makeDeltaTimeSecs(0.25))

    const [roster, storage, playerDamages] = await Effect.runPromise(Effect.all([
      strictRoster(harness.coordinator),
      harness.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
      Ref.get(harness.state.playerDamages),
    ]))
    const spiderAfter = roster.state.entities.find(({ id }) => id === spider.id)
    const zombieAfter = roster.state.entities.find(({ id }) => id === zombie.id)

    expect(playerDamages).toMatchObject([
      { _tag: 'HostileContact', source: spider.id },
      { _tag: 'HostileContact', source: zombie.id },
    ])
    expect(playerDamages.map(({ damage }) => damage.amount)).toStrictEqual([1.92, 1])
    expect(Number(spiderAfter?.healthPoints)).toBe(20)
    expect(Number(zombieAfter?.healthPoints)).toBe(20)
    expect(storage.state.equipment.slots.head).toBeNull()
    expect(harness.commits()).toBe(1)
  })

  it('routes AI attacks, contact, and explosions through Peaceful damage resolution', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const creeper = {
      ...creeperAt(0, 64),
      behaviour: { _tag: 'Lit' as const, burnedSecs: 1.49 },
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      entities: [creeper, zombieAt(1, 64), ecosystemMobAt('test:skeleton', SKELETON_KIND, 8, 64)],
      playerPose,
      block: { position: blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0)), id: STONE },
    }))
    await Effect.runPromise(harness.state.survivalHunger.setDifficulty('peaceful'))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 3))
    const before = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))

    await harness.run(0.25 as DeltaTimeSecs)

    const after = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    expect(after.state.vitals.healthPoints).toBe(before.state.vitals.healthPoints)
    expect(await Effect.runPromise(Ref.get(harness.state.playerDamages))).toEqual([])
  })

  it('applies Hard difficulty to an AI attack before storing hurt resistance', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      entities: [zombieAt(1, 64)],
      playerPose,
    }))
    await Effect.runPromise(harness.state.survivalHunger.setDifficulty('hard'))

    await harness.run(0.05 as DeltaTimeSecs)

    expect(await Effect.runPromise(Ref.get(harness.state.playerDamages))).toMatchObject([{
      damage: { amount: 4.5, cause: 'mob' },
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.damageImmunity))).toMatchObject({
      lastDamageAmount: 4.5,
    })
  })

  it('runs the fortress spawner once per delay in the Nether', async () => {
    const brick = Option.getOrThrow(blockIdOf('nether_brick'))
    const floor = Array.from({ length: 9 }, (_, x) => [6, 7, 8, 9, 10].map((z) =>
      [blockPosition(BlockAxis(x + 4), BlockAxis(63), BlockAxis(z)), brick] as const)).flat()
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      dimension: Schema.decodeUnknownSync(DimensionIdSchema)('nether'),
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(8), PositionAxis(64), PositionAxis(2)),
      },
      blocks: floor,
      structureMarkers: [{ kind: 'spawner', entity: 'blaze', structureKind: 'nether-fortress', structureId: 'f', x: 8, y: 65, z: 8 }],
    }))
    const blazes = async () => (await Effect.runPromise(strictRoster(harness.coordinator)))
      .state.entities.filter(({ kind }) => kind === EntityKind('blaze')).length

    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(1)))
    await harness.run(0.05 as DeltaTimeSecs)
    const first = await blazes()
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(2)))
    await harness.run(0.05 as DeltaTimeSecs)

    expect(first).toBe(4)
    expect(await blazes()).toBe(4)
    expect(await Effect.runPromise(Ref.get(harness.state.lastSpawnerTick))).toBe(2)
  })

  it('gives the last population slot to the fortress candidate', async () => {
    const brick = Option.getOrThrow(blockIdOf('nether_brick'))
    // Floor all around the player, so that the ordinary ring search finds candidates too.
    const chunks = [-4, -3, -2, -1, 0].flatMap((cx) => [-2, -1, 0, 1, 2].map((cz) => [cx, cz] as const))
    const floor = chunks.flatMap(([cx, cz]) => Array.from({ length: 256 }, (_, cell) =>
      [blockPosition(BlockAxis(cx * 16 + (cell % 16)), BlockAxis(63), BlockAxis(cz * 16 + Math.floor(cell / 16))), brick] as const))
    const crowd = Array.from({ length: 8 }, (_, index): MobEntity => ({ ...zombieAt(-24 + index, 64), id: EntityId(`test:crowd-${index}`) }))
    const harness = await Effect.runPromise(makeHarness({
      entities: crowd,
      dimension: Schema.decodeUnknownSync(DimensionIdSchema)('nether'),
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(-24), PositionAxis(64), PositionAxis(8)),
      },
      blocks: floor,
      loadedChunks: chunks.map(([cx, cz]) => `${cx},${cz}`),
      biome: 'nether_wastes',
      structureMarkers: [{ kind: 'spawner', entity: 'blaze', structureKind: 'nether-fortress', structureId: 'f', x: 8, y: 65, z: 8 }],
    }))

    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(1000)))
    await harness.run(0.05 as DeltaTimeSecs)

    const added = (await Effect.runPromise(strictRoster(harness.coordinator)))
      .state.entities.filter(({ id }) => !crowd.some((mob) => mob.id === id))
    expect(added).toHaveLength(1)
    expect(['blaze', 'wither_skeleton']).toContain(String(added[0]?.kind))
  })

  it('reports an unreadable block found by the fortress spawner', async () => {
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      dimension: Schema.decodeUnknownSync(DimensionIdSchema)('nether'),
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(8), PositionAxis(64), PositionAxis(2)),
      },
      structureMarkers: [{ kind: 'spawner', entity: 'blaze', structureKind: 'nether-fortress', structureId: 'f', x: 8, y: 65, z: 8 }],
    }))

    await Effect.runPromise(injectRawBlockId(
      harness.context.store, blockPosition(BlockAxis(8), BlockAxis(63), BlockAxis(8)), BlockId(65_535),
    ))
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(1)))
    await harness.run(0.05 as DeltaTimeSecs)

    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(expect.objectContaining({
      _tag: 'EntityWorldDataFault', failure: expect.objectContaining({ blockId: 65_535, cell: { x: 8, y: 63, z: 8 } }),
    }))
  })

  it('routes shielded contact through the stage-held shield state', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      yawRadians: -Math.PI / 2 as typeof INITIAL_PLAYER_POSE.yawRadians,
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: zombieAt(1, 64),
      playerPose,
      playerStorage: storageWithShield(),
    }))
    await Effect.runPromise(harness.state.survivalHunger.setDifficulty('easy'))
    await Effect.runPromise(Ref.set(harness.state.hostileContactCooldowns, new Map([
      [EntityId('test:zombie'), SimulationTick(0)],
    ])))
    const actor = EntityId('mx-gameplay:player-avatar')
    await Effect.runPromise(requestShieldBlocking(harness.state, {
      _tag: 'SetShieldBlocking',
      actor,
      blocking: true,
    }))

    await Effect.runPromise(Effect.forEach(
      Array.from({ length: 20 }, (_, index) => index + 1),
      (tick) => Effect.gen(function* () {
        yield* Ref.set(harness.state.tickCount, SimulationTick(tick))
        yield* Effect.promise(() => harness.run(0.05 as DeltaTimeSecs))
      }),
      { concurrency: 1 },
    ))

    expect(await Effect.runPromise(Ref.get(harness.state.shieldBlocking))).toMatchObject({ actor })
    expect(await Effect.runPromise(Ref.get(harness.state.damageImmunity))).toBeNull()
    expect(await Effect.runPromise(Ref.get(harness.state.playerDamages))).toEqual([])
    const contactCooldowns = await Effect.runPromise(Ref.get(harness.state.hostileContactCooldowns))
    expect(contactCooldowns.get(EntityId('test:zombie'))).toBe(SimulationTick(20))
  })

  it.each([
    ['iron_axe', true],
    ['iron_pickaxe', false],
  ] as const)('disables the shield when the attacker holds %s: %s', async (heldItem, disabled) => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      yawRadians: -Math.PI / 2 as typeof INITIAL_PLAYER_POSE.yawRadians,
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: { ...zombieAt(1, 64), behaviour: hostileMobSnapshot(undefined, { heldItem }) },
      playerPose,
      playerStorage: storageWithShield(),
    }))
    const actor = EntityId('mx-gameplay:player-avatar')
    await Effect.runPromise(harness.state.survivalHunger.setDifficulty('easy'))
    await Effect.runPromise(Ref.set(harness.state.hostileContactCooldowns, new Map([[EntityId('test:zombie'), SimulationTick(0)]])))
    await Effect.runPromise(requestShieldBlocking(harness.state, { _tag: 'SetShieldBlocking', actor, blocking: true }))
    await Effect.runPromise(Effect.forEach(Array.from({ length: 20 }, (_, index) => index + 1), (tick) => Effect.gen(function* () {
      yield* Ref.set(harness.state.tickCount, SimulationTick(tick))
      yield* Effect.promise(() => harness.run(0.05 as DeltaTimeSecs))
    }), { concurrency: 1 }))
    const cooldowns = await Effect.runPromise(Ref.get(shieldCooldownsFor(harness.state)))
    expect(cooldowns.get(actor)).toBe(disabled ? SimulationTick(120) : undefined)
  })

  it('does not block hostile contact while a shield cooldown is active', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      yawRadians: -Math.PI / 2 as typeof INITIAL_PLAYER_POSE.yawRadians,
    }
    const harness = await Effect.runPromise(makeHarness({ entity: zombieAt(1, 64), playerPose, playerStorage: storageWithShield() }))
    const actor = EntityId('mx-gameplay:player-avatar')
    await Effect.runPromise(harness.state.survivalHunger.setDifficulty('easy'))
    await Effect.runPromise(Ref.set(harness.state.hostileContactCooldowns, new Map([[EntityId('test:zombie'), SimulationTick(0)]])))
    await Effect.runPromise(Ref.set(shieldCooldownsFor(harness.state), new Map([[actor, SimulationTick(101)]])))
    await Effect.runPromise(requestShieldBlocking(harness.state, { _tag: 'SetShieldBlocking', actor, blocking: true }))
    await Effect.runPromise(Effect.forEach(Array.from({ length: 20 }, (_, index) => index + 1), (tick) => Effect.gen(function* () {
      yield* Ref.set(harness.state.tickCount, SimulationTick(tick))
      yield* Effect.promise(() => harness.run(0.05 as DeltaTimeSecs))
    }), { concurrency: 1 }))
    expect(await Effect.runPromise(Ref.get(harness.state.playerDamages))).toMatchObject([{ damage: { amount: 2.5, cause: 'mob' } }])
    expect(await Effect.runPromise(getShieldView(harness.state, actor))).toMatchObject({ raised: true, blocking: false })
  })

  it('damages or breaks a shield after a blocked hard contact', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      yawRadians: -Math.PI / 2 as typeof INITIAL_PLAYER_POSE.yawRadians,
    }
    const runBlockedContact = async (shieldDurability: number) => {
      const harness = await Effect.runPromise(makeHarness({
        entity: zombieAt(1, 64),
        playerPose,
        playerStorage: storageWithShield(shieldDurability),
      }))
      await Effect.runPromise(harness.state.survivalHunger.setDifficulty('hard'))
      await Effect.runPromise(Ref.set(harness.state.hostileContactCooldowns, new Map([
        [EntityId('test:zombie'), SimulationTick(0)],
      ])))
      await Effect.runPromise(requestShieldBlocking(harness.state, {
        _tag: 'SetShieldBlocking',
        actor: EntityId('mx-gameplay:player-avatar'),
        blocking: true,
      }))

      await Effect.runPromise(Effect.forEach(
        Array.from({ length: 19 }, (_, index) => index + 1),
        (tick) => Effect.gen(function* () {
          yield* Ref.set(harness.state.tickCount, SimulationTick(tick))
          yield* Effect.promise(() => harness.run(0.05 as DeltaTimeSecs))
        }),
        { concurrency: 1 },
      ))
      await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(20)))
      harness.rejectCommits(true)
      const exit = await Effect.runPromiseExit(
        harness.stage.run(0.05 as DeltaTimeSecs).pipe(Effect.provide(FrameServicesLayer)),
      )
      const storageChange = harness.lastRequest()?.changes.find(({ ownerId }) =>
        ownerId === GAMEPLAY_PLAYER_STORAGE_OWNER_ID
      )
      return { harness, exit, storageCandidate: storageChange?.state }
    }

    const damaged = await runBlockedContact(336)
    const broken = await runBlockedContact(1)

    expect(damaged.exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(damaged.harness.state, 'WorldRevisionConflict')
    expect(damaged.storageCandidate).toMatchObject({
      equipment: { slots: { offhand: { durability: { current: 331 } } } },
    })
    expect(broken.exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(broken.harness.state, 'WorldRevisionConflict')
    expect(broken.storageCandidate).toMatchObject({
      equipment: { slots: { offhand: null } },
    })
  })

  it('observes shield raising, cooldown after release, and expiry', async () => {
    const actor = EntityId('mx-gameplay:player-avatar')
    const harness = await Effect.runPromise(makeHarness({ entity: null, playerStorage: storageWithShield() }))
    expect(await Effect.runPromise(getShieldView(harness.state, actor))).toEqual({ raised: false, blocking: false, disabledRemainingTicks: 0 })
    await Effect.runPromise(requestShieldBlocking(harness.state, { _tag: 'SetShieldBlocking', actor, blocking: true }))
    await harness.run(0.05 as DeltaTimeSecs)
    expect(await Effect.runPromise(getShieldView(harness.state, actor))).toMatchObject({ raised: true, blocking: false })
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(6)))
    expect(await Effect.runPromise(getShieldView(harness.state, actor))).toMatchObject({ raised: true, blocking: true })
    await Effect.runPromise(Ref.set(shieldCooldownsFor(harness.state), new Map([[actor, SimulationTick(106)]])))
    expect(await Effect.runPromise(getShieldView(harness.state, actor))).toEqual({ raised: true, blocking: false, disabledRemainingTicks: 100 })
    await Effect.runPromise(requestShieldBlocking(harness.state, { _tag: 'SetShieldBlocking', actor, blocking: false }))
    await harness.run(0.05 as DeltaTimeSecs)
    expect(await Effect.runPromise(getShieldView(harness.state, actor))).toEqual({ raised: false, blocking: false, disabledRemainingTicks: 100 })
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(106)))
    await harness.run(0.05 as DeltaTimeSecs)
    expect(await Effect.runPromise(getShieldView(harness.state, actor))).toEqual({ raised: false, blocking: false, disabledRemainingTicks: 0 })
    expect((await Effect.runPromise(Ref.get(shieldCooldownsFor(harness.state)))).size).toBe(0)
  })

  it('rejects shield-block requests from the wrong actor and without a shield', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null }))
    await Effect.runPromise(requestShieldBlocking(harness.state, {
      _tag: 'SetShieldBlocking',
      actor: EntityId('test:zombie'),
      blocking: true,
    }))
    await Effect.runPromise(requestShieldBlocking(harness.state, {
      _tag: 'SetShieldBlocking',
      actor: EntityId('mx-gameplay:player-avatar'),
      blocking: true,
    }))
    await Effect.runPromise(requestShieldBlocking(harness.state, {
      _tag: 'SetShieldBlocking',
      actor: EntityId('mx-gameplay:player-avatar'),
      blocking: false,
    }))

    await harness.run(0.05 as DeltaTimeSecs)

    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toContainEqual(
      expect.objectContaining({
        operation: 'CandidateBuild',
        subject: 'Player',
        error: { _tag: 'ShieldBlockingPreparation', reason: 'invalid-authoritative-state' },
      }),
    )
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toContainEqual(
      expect.objectContaining({
        operation: 'CandidateBuild',
        subject: 'Player',
        error: { _tag: 'ShieldBlockingPreparation', reason: 'shield-not-equipped' },
      }),
    )
  })

  it('suppresses weaker contact during the ten-tick hurt-resistance window', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      entities: [zombieAt(1, 64)],
      playerPose,
    }))
    await Effect.runPromise(Ref.set(harness.state.damageImmunity, {
      lastDamageTick: SimulationTick(0),
      lastDamageAmount: Schema.decodeUnknownSync(DamageAmountSchema)(6),
    }))
    await harness.run(0.05 as DeltaTimeSecs)
    expect(await Effect.runPromise(Ref.get(harness.state.damageImmunity))).toMatchObject({
      lastDamageTick: 0,
      lastDamageAmount: 6,
    })
    expect((await Effect.runPromise(Ref.get(harness.state.hostileContactCooldowns))).size).toBe(1)
    expect(await Effect.runPromise(Ref.get(harness.state.playerDamages))).toStrictEqual([])

    await Effect.runPromise(Effect.forEach(
      Array.from({ length: 9 }, (_, index) => index + 1),
      (tick) => Effect.gen(function* () {
        yield* Ref.set(harness.state.tickCount, SimulationTick(tick))
        yield* Ref.set(harness.state.hostileContactCooldowns, new Map())
        yield* Effect.promise(() => harness.run(0.05 as DeltaTimeSecs))
      }),
      { concurrency: 1 },
    ))

    expect(await Effect.runPromise(Ref.get(harness.state.damageImmunity))).toMatchObject({
      lastDamageTick: 0,
      lastDamageAmount: 6,
    })
    expect((await Effect.runPromise(Ref.get(harness.state.hostileContactCooldowns))).size).toBe(1)
    expect(await Effect.runPromise(Ref.get(harness.state.playerDamages))).toStrictEqual([])
  })

  it('keeps same logical tick contact counts and cooldown ticks independent of dt', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const runSchedule = async (secondDeltaSecs: number) => {
      const zombieId = EntityId('test:zombie')
      const harness = await Effect.runPromise(makeHarness({
        entity: zombieAt(1, 64),
        playerPose,
      }))

      await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(0)))
      await harness.run(makeDeltaTimeSecs(0.05))
      const firstDamages = await Effect.runPromise(Ref.get(harness.state.playerDamages))
      const firstCooldowns = await Effect.runPromise(Ref.get(harness.state.hostileContactCooldowns))
      await Effect.runPromise(Ref.set(harness.state.playerDamages, []))

      await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(10)))
      // A recent hostile search keeps this contact-cooldown check independent of spawn cadence.
      await Effect.runPromise(Ref.set(harness.state.lastHostileSpawnTick, SimulationTick(10)))
      await harness.run(makeDeltaTimeSecs(secondDeltaSecs))
      const secondDamages = await Effect.runPromise(Ref.get(harness.state.playerDamages))
      const secondCooldowns = await Effect.runPromise(Ref.get(harness.state.hostileContactCooldowns))

      return {
        firstDamage: firstDamages[0],
        damageCounts: [firstDamages.length, secondDamages.length],
        contactCounts: [firstCooldowns.size, secondCooldowns.size],
        contactTicks: [firstCooldowns.get(zombieId), secondCooldowns.get(zombieId)],
      }
    }

    const shortDelta = await runSchedule(0.05)
    const longDelta = await runSchedule(1)

    expect(shortDelta.firstDamage).toMatchObject({
      _tag: 'HostileContact',
      source: EntityId('test:zombie'),
      kind: ZOMBIE_KIND,
      damage: { amount: 3, cause: 'mob' },
    })
    expect(longDelta.firstDamage).toMatchObject({
      _tag: 'HostileContact',
      source: EntityId('test:zombie'),
      kind: ZOMBIE_KIND,
      damage: { amount: 3, cause: 'mob' },
    })
    expect(shortDelta.damageCounts).toStrictEqual([1, 0])
    expect(longDelta.damageCounts).toStrictEqual([1, 0])
    expect(shortDelta.contactCounts).toStrictEqual([1, 1])
    expect(longDelta.contactCounts).toStrictEqual([1, 1])
    expect(shortDelta.contactTicks).toStrictEqual([SimulationTick(0), SimulationTick(0)])
    expect(longDelta.contactTicks).toStrictEqual([SimulationTick(0), SimulationTick(0)])
  })

  it('keeps dead-player vitals unchanged while recording a valid mob-contact hit', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: zombieAt(1, 64),
      playerPose,
      vitals: { ...SPAWN_VITALS, healthPoints: EntityHealthPoints(0) },
    }))
    const vitalsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))

    await harness.run(makeDeltaTimeSecs(0.25))

    const vitalsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const damages = await Effect.runPromise(Ref.get(harness.state.playerDamages))
    expect(harness.commits()).toBe(1)
    expect(vitalsAfter.state).toStrictEqual(vitalsBefore.state)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).not.toContain(
      GAMEPLAY_VITALS_OWNER_ID,
    )
    expect(damages).toMatchObject([{
      _tag: 'HostileContact',
      source: EntityId('test:zombie'),
      damage: { amount: 3, cause: 'mob' },
    }])
  })

  it('commits equipped armor wear with mob-contact damage', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: zombieAt(1, 64),
      playerPose,
      playerStorage: equippedIronHelmetStorage(),
    }))
    const before = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))

    await harness.run(makeDeltaTimeSecs(0.25))

    const after = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    expect(harness.commits()).toBe(1)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toContain(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    )
    expect(after.state.equipment.slots.head?.durability?.current).toBeLessThan(
      before.state.equipment.slots.head?.durability?.current ?? Number.MAX_SAFE_INTEGER,
    )
  })

  it('breaks the last armor point with mob-contact damage', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: zombieAt(1, 64),
      playerPose,
      playerStorage: nearlyBrokenIronHelmetStorage(),
    }))
    const before = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))

    await harness.run(makeDeltaTimeSecs(0.25))

    const after = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const damages = await Effect.runPromise(Ref.get(harness.state.playerDamages))
    expect(harness.commits()).toBe(1)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toContain(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    )
    expect(before.state.equipment.slots.head?.durability?.current).toBe(1)
    expect(after.state.equipment.slots.head).toBeNull()
    expect(damages).toMatchObject([{
      _tag: 'HostileContact',
      source: EntityId('test:zombie'),
      damage: { cause: 'mob' },
    }])
    expect(damages[0]?.damage.amount).toBeGreaterThan(0)
  })

  it('commits mob blast casualties, loot, damage, and block edits together', async () => {
    const { harness, zombie, centre } = await makeMobBlastHarness()

    await Effect.runPromise(Ref.set(harness.state.tickCount, 7))

    await harness.run(makeDeltaTimeSecs(0.02))

    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    const droppedItems = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))
    const outputs = await Effect.runPromise(Effect.all({
      drops: Ref.get(harness.state.mobDrops),
      experience: Ref.get(harness.state.mobExperience),
      damages: Ref.get(harness.state.playerDamages),
    }))
    await Effect.runPromise(expectTenTickPickupDelay(droppedItems.state, 7, 1, 'overworld'))
    expect(harness.commits()).toBe(1)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toContain(
      GAMEPLAY_ENTITIES_OWNER_ID,
    )
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toContain(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
    )
    expect(harness.lastRequest()?.blockWrite?.edits.length).toBeGreaterThan(0)
    expect(roster.state.entities.some(({ id }) => id === zombie.id)).toBe(false)
    expect(droppedItems.state.items[0]?.behaviour).toMatchObject({
      _tag: 'DroppedItem',
      item: 'rotten_flesh',
      count: 1,
    })
    expect(outputs.drops).toMatchObject([{ item: 'rotten_flesh', count: 1 }])
    expect(outputs.experience).toStrictEqual([])
    expect(outputs.damages.length).toBeGreaterThan(0)
    expect(await Effect.runPromise(harness.store.blockAt(centre))).toBeUndefined()
  })

  it('records an unregistered mob-blast cell while continuing the explosion tick', async () => {
    const unknownCell = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(0))
    const unknownBlock = BlockId(65_535)
    const { harness, centre } = await makeMobBlastHarness([[unknownCell, STONE]])
    await Effect.runPromise(injectRawBlockId(harness.context.store, unknownCell, unknownBlock))

    const exit = await Effect.runPromiseExit(harness.stage.run(makeDeltaTimeSecs(0.02)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(exit._tag).toBe('Success')
    expect(harness.commits()).toBe(1)
    expect(await Effect.runPromise(harness.store.blockAt(centre))).toBeUndefined()
    expect(await Effect.runPromise(harness.store.blockAt(unknownCell))).toBe(unknownBlock)
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(
      expect.objectContaining({
        _tag: 'EntityWorldDataFault',
        source: 'TntExplosion',
        target: { _tag: 'Cell', cell: unknownCell },
        failure: { _tag: 'EntityWorldUnregisteredBlockId', cell: unknownCell, blockId: unknownBlock },
      }),
    )
  })

  it('reports unknown mob loot and XP after a successful mob blast commit', async () => {
    const centre = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
    const creeper = {
      ...creeperAt(0, 64),
      behaviour: { _tag: 'Lit' as const, burnedSecs: 1.49 },
    }
    const unknownMob = {
      ...zombieAt(1, 64),
      id: EntityId('test:unknown-blast-casualty'),
      kind: EntityKind('unregistered'),
      healthPoints: EntityHealthPoints(1),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      entities: [creeper, unknownMob],
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      },
      block: { position: centre, id: STONE },
    }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 3))

    await harness.run(makeDeltaTimeSecs(0.02))

    expect(harness.commits()).toBe(1)
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.entities).toStrictEqual([])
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
  })

  it('commits a mob blast casualty and stacks its XP reward in the registered owner', async () => {
    const creeper: MobEntity = {
      ...creeperAt(0, 64),
      behaviour: { _tag: 'Lit', burnedSecs: 1.49 },
    }
    const zombie: MobEntity = {
      ...zombieAt(1, 64),
      healthPoints: EntityHealthPoints(1),
      killCredit: 'player',
      lastHitTick: SimulationTick(0),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      entities: [creeper, zombie],
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(1), PositionAxis(64), PositionAxis(0)),
      },
      experienceOrbs: {
        orbs: [{
          id: EntityId('test:existing-experience-orb-stack'),
          value: Result.getOrThrow(createExperienceOrbValue(3)),
          position: Schema.decodeUnknownSync(WorldPositionSchema)({
            dimension: INITIAL_DIMENSION,
            ...position(PositionAxis(1), PositionAxis(64), PositionAxis(0)),
          }),
          spawnedAt: SimulationTick(0),
        }],
      },
    }))
    await Effect.runPromise(Ref.set(harness.state.lastExperienceOrbPickupTick, SimulationTick(0)))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 3))

    await harness.run(makeDeltaTimeSecs(0.02))

    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    const experienceOrbs = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))
    expect(harness.commits()).toBe(2)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toContain(GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID)
    expect(roster.state.entities).toStrictEqual([])
    // Java Edition 26.3 splits 5 XP as 3+1+1; same-value orbs at one position stack by count.
    // https://minecraft.wiki/w/Experience#Experience_orbs
    expect(experienceOrbs.state.orbs.map(({ value, count }) => [Number(value), count ?? 1]))
      .toStrictEqual([[3, 2], [1, 2]])
    expect(experienceOrbs.state.orbs[0]?.position).toMatchObject({ x: zombie.feetPosition.x, y: zombie.feetPosition.y, z: zombie.feetPosition.z })
  })

  it('does not commit mob blast casualties when the dropped-item owner revision differs', async () => {
    const { harness, centre } = await makeMobBlastHarness()
    const rosterBefore = await Effect.runPromise(strictRoster(harness.coordinator))
    const droppedBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const outputsBefore = await Effect.runPromise(Effect.all({
      seed: Ref.get(harness.state.rollSeed),
      drops: Ref.get(harness.state.mobDrops),
      experience: Ref.get(harness.state.mobExperience),
      damages: Ref.get(harness.state.playerDamages),
      fallingBlocks: Ref.get(harness.state.fallingBlocks),
    }))
    harness.mismatchNextSnapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, 1, 1)

    const exit = await Effect.runPromiseExit(
      harness.stage.run(makeDeltaTimeSecs(0.02)).pipe(Effect.provide(FrameServicesLayer)),
    )

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, 'WorldRevisionConflict')
    expect(harness.mismatchedSnapshots()).toBe(1)
    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(strictRoster(harness.coordinator))).toStrictEqual(rosterBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))).toStrictEqual(droppedBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(harness.store.blockAt(centre))).toBe(STONE)
    expect(await Effect.runPromise(Effect.all({
      seed: Ref.get(harness.state.rollSeed),
      drops: Ref.get(harness.state.mobDrops),
      experience: Ref.get(harness.state.mobExperience),
      damages: Ref.get(harness.state.playerDamages),
      fallingBlocks: Ref.get(harness.state.fallingBlocks),
    }))).toStrictEqual(outputsBefore)
  })

  it('deduplicates block edits shared by overlapping mob blasts', async () => {
    const centre = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
    const harness = await Effect.runPromise(makeHarness({
      entities: [
        {
          ...creeperAt(0, 64),
          id: EntityId('test:creeper-first-blast'),
          behaviour: { _tag: 'Lit', burnedSecs: 1.49 },
        },
        {
          ...creeperAt(1, 64),
          id: EntityId('test:creeper-second-blast'),
          behaviour: { _tag: 'Lit', burnedSecs: 1.49 },
        },
      ],
      block: { position: centre, id: STONE },
    }))

    await harness.run(makeDeltaTimeSecs(0.02))

    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    const edits = harness.lastRequest()?.blockWrite?.edits ?? []
    expect(harness.commits()).toBe(1)
    expect(roster.state.entities).toStrictEqual([])
    const centreKey = blockPositionKeyOf(centre)
    expect(edits.filter(({ position: editPosition }) =>
      blockPositionKeyOf(editPosition) === centreKey,
    )).toHaveLength(1)
    expect(await Effect.runPromise(harness.store.blockAt(centre))).toBeUndefined()
  })

  it('keeps mob casualty drops unsupported when their owner is not registered', async () => {
    const { harness, centre } = await makeMobBlastHarness()
    const rosterBefore = await Effect.runPromise(strictRoster(harness.coordinator))
    const droppedBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))
    const { droppedItemsOwnerId: _omittedDroppedOwner, ...commitWithoutDroppedOwner } = harness.context.commit!
    const context: GameplayStageContext = {
      ...harness.context,
      commit: commitWithoutDroppedOwner,
    }

    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.02)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(strictRoster(harness.coordinator))).toStrictEqual(rosterBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))).toStrictEqual(droppedBefore)
    expect(await Effect.runPromise(harness.store.blockAt(centre))).toBe(STONE)
    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toContainEqual(
      expect.objectContaining({ action: 'MobSimulation', reason: 'OwnerRegistrationUnavailable' }),
    )
  })

  it('fails without committing when the player snapshot revision differs from the entity roster', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: zombieAt(1, 64) }))
    const rosterBefore = await Effect.runPromise(strictRoster(harness.coordinator))
    const playerBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_OWNER_ID,
      PlayerServiceSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    harness.mismatchNextSnapshot(GAMEPLAY_PLAYER_OWNER_ID)

    const exit = await Effect.runPromiseExit(
      harness.stage.run(makeDeltaTimeSecs(0.25)).pipe(Effect.provide(FrameServicesLayer)),
    )

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, 'WorldRevisionConflict')
    expect(harness.mismatchedSnapshots()).toBe(1)
    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(strictRoster(harness.coordinator))).toStrictEqual(rosterBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_OWNER_ID,
      PlayerServiceSnapshotSchema,
    ))).toStrictEqual(playerBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
  })

  it('fails without committing mob damage when the vitals snapshot revision differs', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: zombieAt(1, 64),
      playerPose,
    }))
    const rosterBefore = await Effect.runPromise(strictRoster(harness.coordinator))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const vitalsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    harness.mismatchNextSnapshot(GAMEPLAY_VITALS_OWNER_ID)

    const exit = await Effect.runPromiseExit(
      harness.stage.run(makeDeltaTimeSecs(0.25)).pipe(Effect.provide(FrameServicesLayer)),
    )

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, 'WorldRevisionConflict')
    expect(harness.mismatchedSnapshots()).toBe(1)
    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(strictRoster(harness.coordinator))).toStrictEqual(rosterBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))).toStrictEqual(vitalsBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.playerDamages))).toStrictEqual([])
  })

  it('fails without committing mob damage when the storage snapshot revision differs', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: zombieAt(1, 64),
      playerPose,
    }))
    const rosterBefore = await Effect.runPromise(strictRoster(harness.coordinator))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const vitalsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    harness.mismatchNextSnapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID)

    const exit = await Effect.runPromiseExit(
      harness.stage.run(makeDeltaTimeSecs(0.25)).pipe(Effect.provide(FrameServicesLayer)),
    )

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, 'WorldRevisionConflict')
    expect(harness.mismatchedSnapshots()).toBe(1)
    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(strictRoster(harness.coordinator))).toStrictEqual(rosterBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))).toStrictEqual(vitalsBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.playerDamages))).toStrictEqual([])
  })

  it('rejects mob projectile preparation when entity and projectile revisions differ', async () => {
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      projectileService: true,
      armSnapshotMismatchAfterProjectileSnapshot: {
        snapshotNumber: 2,
        ownerId: GAMEPLAY_ENTITIES_OWNER_ID,
      },
    }))
    await seedPendingMobProjectileImpact(harness.coordinator)
    const entitiesBefore = await Effect.runPromise(strictRoster(harness.coordinator))
    const projectilesBefore = await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const commitsBefore = harness.commits()

    const exit = await Effect.runPromiseExit(
      harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)),
    )

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, 'WorldRevisionConflict')
    expect(harness.mismatchedSnapshots()).toBe(1)
    expect(harness.commits()).toBe(commitsBefore)
    expect(await Effect.runPromise(strictRoster(harness.coordinator))).toStrictEqual(entitiesBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))).toStrictEqual(projectilesBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
  })

  it('rejects mob projectile resolution when projectile and entity revisions differ', async () => {
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      projectileService: true,
      armSnapshotMismatchAfterProjectileSnapshot: {
        snapshotNumber: 2,
        ownerId: PROJECTILE_REPLICATED_OWNER_ID,
        count: 3,
      },
    }))
    await seedPendingMobProjectileImpact(harness.coordinator)
    const entitiesBefore = await Effect.runPromise(strictRoster(harness.coordinator))
    const projectilesBefore = await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const commitsBefore = harness.commits()

    const exit = await Effect.runPromiseExit(
      harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)),
    )

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, 'WorldRevisionConflict')
    expect(harness.mismatchedSnapshots()).toBe(3)
    expect(harness.commits()).toBe(commitsBefore)
    expect(await Effect.runPromise(strictRoster(harness.coordinator))).toStrictEqual(entitiesBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))).toStrictEqual(projectilesBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
  })

  for (const { name, spared } of [
    { name: 'spares', spared: true },
    { name: 'wears', spared: false },
  ]) {
    it(`${name} Unbreaking III armour hit by an arrow according to the durability roll`, async () => {
      const storage = emptyPlayerStorage()
      const helmet = Result.getOrThrow(equipmentItem(
        Result.getOrThrow(itemStack('iron_helmet', StackCount(1), {
          components: Result.getOrThrow(itemComponents('iron_helmet', {
            enchantments: Result.getOrThrow(enchantmentsComponent({ 'minecraft:unbreaking': 3 })),
          })),
        })),
        Result.getOrThrow(durability(165, 165)),
      ))
      const harness = await Effect.runPromise(makeHarness({
        entity: null,
        projectileService: true,
        playerStorage: { ...storage, equipment: { ...storage.equipment, slots: { ...storage.equipment.slots, head: helmet } } },
      }))
      const seed = unbreakingArmorSeed(3, spared)
      await Effect.runPromise(Ref.set(harness.state.rollSeed, seed))
      await seedPendingMobProjectileImpact(harness.coordinator)

      await harness.run(makeDeltaTimeSecs(0.05))

      const after = await Effect.runPromise(harness.coordinator.snapshot(
        GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema,
      ))
      expect(await Effect.runPromise(drainPlayerDamages(harness.state))).toHaveLength(1)
      expect(after.state.equipment.slots.head?.durability?.current).toBe(spared ? 165 : 164)
      expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).toBe(Result.getOrThrow(drawRolls(seed, 1)).seed)
    })
  }

  it('consumes a saved projectile impact after its target has left the roster', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null, projectileService: true }))
    const staleTarget = EntityId('test:despawned-target')
    const projectileId = await seedPendingMobProjectileImpact(harness.coordinator, {
      kind: BLAZE_KIND,
      entityId: staleTarget,
    })

    await harness.run(makeDeltaTimeSecs(0.05))

    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(roster.state.entities.map(({ id }) => id)).not.toContain(staleTarget)
    expect(roster.state.pendingMobProjectileImpacts ?? []).toStrictEqual([])
    expect(roster.state.resolvedMobProjectileIds).toContain(projectileId)
    expect(await Effect.runPromise(Ref.get(harness.state.playerDamages))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.fireLifecycle))).toMatchObject({ fires: [] })
  })

  it('isolates an undead light-read failure and drains its reason only once across ticks', async () => {
    const failed = ecosystemMobAt('test:failed-daylight', SKELETON_KIND, 8, 64)
    const healthy = ecosystemMobAt('test:healthy-daylight', SKELETON_KIND, 4, 64)
    const harness = await Effect.runPromise(makeHarness({ entity: null, entities: [failed, healthy] }))
    await Effect.runPromise(harness.time.setTimeOfDay(InterpolationFraction(0.5)))
    const before = await Effect.runPromise(strictRoster(harness.coordinator))
    const failure = new LightQueueUnderflowError({ index: 7 })
    const context: GameplayStageContext = {
      ...harness.context,
      store: {
        ...harness.context.store,
        getLight: (at) => at.x === 8
          ? Effect.fail(failure)
          : Effect.succeed({ _tag: 'Light' as const, sky: 15, block: 0 }),
      },
    }
    const run = () => Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    await run()

    const after = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(after.state.entities.find(({ id }) => id === failed.id)).toStrictEqual(
      before.state.entities.find(({ id }) => id === failed.id),
    )
    expect(after.state.entities.find(({ id }) => id === healthy.id)?.behaviour).toMatchObject({
      behaviour: { burningTicks: 159 },
    })
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toStrictEqual([{
      _tag: 'WorldDataFailure',
      source: 'UndeadDaylight',
      operation: 'ReadLight',
      position: blockPosition(BlockAxis(8), BlockAxis(65), BlockAxis(0)),
      reason: failure,
    }])

    await run()

    const next = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(next.state.entities.find(({ id }) => id === failed.id)).toStrictEqual(
      before.state.entities.find(({ id }) => id === failed.id),
    )
    expect(next.state.entities.find(({ id }) => id === healthy.id)?.behaviour).toMatchObject({
      behaviour: { burningTicks: 158 },
    })
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toStrictEqual([])
  })

  it('advances dry squid time and clears it in water', async () => {
    const squid = (id: string, x: number): MobEntity => ({
      id: EntityId(id), kind: EntityKind('squid'), feetPosition: position(PositionAxis(x), PositionAxis(64), PositionAxis(4)),
      healthPoints: EntityHealthPoints(10), dimension: 'overworld',
      behaviour: { ...initialEcosystemMobState(), squidDryTicks: NonNegativeTickCount(10) },
    })
    const dry = squid('test:dry-squid', 8)
    const wet = squid('test:wet-squid', 4)
    const harness = await Effect.runPromise(makeHarness({
      entities: [dry, wet], blocks: [[blockPosition(BlockAxis(4), BlockAxis(64), BlockAxis(4)), Option.getOrThrow(blockIdOf('water'))]],
    }))

    await harness.run(makeDeltaTimeSecs(0.05))

    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(roster.state.entities.find(({ id }) => id === dry.id)?.behaviour).toMatchObject({ squidDryTicks: 11 })
    expect(roster.state.entities.find(({ id }) => id === wet.id)?.behaviour).toMatchObject({ squidDryTicks: 0 })
  })

  it('damages a dry squid by two at 320 ticks and every 20 ticks thereafter', async () => {
    const squid: MobEntity = {
      id: EntityId('test:dry-squid'), kind: EntityKind('squid'),
      feetPosition: position(PositionAxis(8), PositionAxis(64), PositionAxis(4)),
      healthPoints: EntityHealthPoints(10), dimension: 'overworld',
      behaviour: { ...initialEcosystemMobState(), squidDryTicks: NonNegativeTickCount(318) },
    }
    const wet: MobEntity = { ...squid, id: EntityId('test:wet-squid'), feetPosition: position(PositionAxis(4), PositionAxis(64), PositionAxis(4)) }
    const wrappedWet: MobEntity = { ...wet, id: EntityId('test:wrapped-wet-squid'),
      feetPosition: position(PositionAxis(6), PositionAxis(64), PositionAxis(4)),
      behaviour: hostileMobSnapshot({ ...initialEcosystemMobState(), squidDryTicks: NonNegativeTickCount(299) }) }
    const entering: MobEntity = { ...squid, id: EntityId('test:entering-squid'), feetPosition: position(PositionAxis(12), PositionAxis(64), PositionAxis(4)) }
    const falling: MobEntity = { ...squid, id: EntityId('test:falling-squid'), feetPosition: position(PositionAxis(14), PositionAxis(64), PositionAxis(4)) }
    const cow: MobEntity = { ...squid, id: EntityId('test:nearby-cow'), kind: EntityKind('cow'),
      feetPosition: position(PositionAxis(2), PositionAxis(64), PositionAxis(4)), behaviour: initialEcosystemMobState() }
    const harness = await Effect.runPromise(makeHarness({
      entities: [squid, wet, wrappedWet, entering, falling, cow], blocks: [
        [blockPosition(BlockAxis(8), BlockAxis(63), BlockAxis(4)), Option.getOrThrow(blockIdOf('stone'))],
        [blockPosition(BlockAxis(4), BlockAxis(64), BlockAxis(4)), Option.getOrThrow(blockIdOf('water'))],
        [blockPosition(BlockAxis(6), BlockAxis(64), BlockAxis(4)), Option.getOrThrow(blockIdOf('water'))],
        [blockPosition(BlockAxis(12), BlockAxis(63), BlockAxis(4)), Option.getOrThrow(blockIdOf('water'))],
      ],
    }))

    await harness.run(makeDeltaTimeSecs(0.05))

    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.entities.find(({ id }) => id === squid.id)?.healthPoints).toBe(10)
    await harness.run(makeDeltaTimeSecs(0.05))

    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(roster.state.entities.find(({ id }) => id === squid.id)?.healthPoints).toBe(8)
    expect(roster.state.entities.find(({ id }) => id === wet.id)?.healthPoints).toBe(10)
    expect(roster.state.entities.find(({ id }) => id === wrappedWet.id)?.behaviour).toMatchObject({ behaviour: { squidDryTicks: 0 } })
    expect(roster.state.entities.find(({ id }) => id === entering.id)?.healthPoints).toBe(10)
    expect(roster.state.entities.find(({ id }) => id === entering.id)?.behaviour).toMatchObject({ squidDryTicks: 0 })
    expect(roster.state.entities.find(({ id }) => id === falling.id)?.healthPoints).toBe(8)
    expect(roster.state.entities.find(({ id }) => id === cow.id)?.healthPoints).toBe(10)
    await Effect.runPromise(Effect.forEach(Array.from({ length: 19 }), () =>
      Effect.promise(() => harness.run(makeDeltaTimeSecs(0.05))), { concurrency: 1 }))
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.entities.find(({ id }) => id === squid.id)?.healthPoints).toBe(8)
    await harness.run(makeDeltaTimeSecs(0.05))
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.entities.find(({ id }) => id === squid.id)?.healthPoints).toBe(6)
  })

  it('does not damage a dry squid when its chunk is unavailable', async () => {
    const squid: MobEntity = {
      id: EntityId('test:unloaded-squid'), kind: EntityKind('squid'),
      feetPosition: position(PositionAxis(8), PositionAxis(64), PositionAxis(4)),
      healthPoints: EntityHealthPoints(10), dimension: 'overworld',
      behaviour: { ...initialEcosystemMobState(), squidDryTicks: NonNegativeTickCount(320) },
    }
    const missing: MobEntity = { ...squid, id: EntityId('test:unloaded-squid-missing-time'), behaviour: initialEcosystemMobState() }
    const harness = await Effect.runPromise(makeHarness({ entities: [squid, missing], loadedChunks: [] }))

    await harness.run(makeDeltaTimeSecs(0.05))

    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(roster.state.entities.find(({ id }) => id === squid.id)?.healthPoints).toBe(10)
    expect(roster.state.entities.find(({ id }) => id === squid.id)?.behaviour).toMatchObject({ squidDryTicks: 320 })
    expect(roster.state.entities.find(({ id }) => id === missing.id)?.healthPoints).toBe(10)
  })

  it('keeps a squid safe when its head coordinate is outside the block grid', async () => {
    const squid: MobEntity = {
      id: EntityId('test:out-of-grid-squid'), kind: EntityKind('squid'),
      feetPosition: position(PositionAxis(8), PositionAxis(Number.MAX_SAFE_INTEGER), PositionAxis(4)),
      healthPoints: EntityHealthPoints(10), dimension: 'overworld',
      behaviour: hostileMobSnapshot({ ...initialEcosystemMobState(), squidDryTicks: NonNegativeTickCount(320) }, { persistent: true }),
    }
    const harness = await Effect.runPromise(makeHarness({ entity: squid }))

    await harness.run(makeDeltaTimeSecs(0.05))

    const after = (await Effect.runPromise(strictRoster(harness.coordinator))).state.entities.find(({ id }) => id === squid.id)
    expect(after?.healthPoints).toBe(10)
  })

  it('keeps a squid in water when knockback would push it onto land', async () => {
    const squid: MobEntity = {
      id: EntityId('test:knocked-squid'), kind: EntityKind('squid'),
      feetPosition: position(PositionAxis(8.5), PositionAxis(64), PositionAxis(4.5)),
      healthPoints: EntityHealthPoints(10), dimension: 'overworld',
      behaviour: { ...initialEcosystemMobState(), squidDryTicks: NonNegativeTickCount(299) },
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: squid, blocks: [[blockPosition(BlockAxis(8), BlockAxis(64), BlockAxis(4)), Option.getOrThrow(blockIdOf('water'))]],
    }))
    await Effect.runPromise(requestMobKnockback(harness.state, {
      id: squid.id, direction: Result.getOrThrow(knockbackDirection(1, 0)), distance: BlockLength(2),
    }))

    await harness.run(makeDeltaTimeSecs(0.05))

    const after = (await Effect.runPromise(strictRoster(harness.coordinator))).state.entities.find(({ id }) => id === squid.id)
    expect(after?.feetPosition.x).toBeGreaterThanOrEqual(8)
    expect(after?.feetPosition.x).toBeLessThan(9)
    expect(after?.healthPoints).toBe(10)
    expect(after?.behaviour).toMatchObject({ squidDryTicks: 0 })
  })

  it('keeps a squid with dormant behaviour when sensing water', async () => {
    const squid: MobEntity = {
      id: EntityId('test:dormant-squid'), kind: EntityKind('squid'),
      feetPosition: position(PositionAxis(8), PositionAxis(64), PositionAxis(4)),
      healthPoints: EntityHealthPoints(10), dimension: 'overworld', behaviour: { _tag: 'Dormant' },
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: squid, blocks: [[blockPosition(BlockAxis(8), BlockAxis(64), BlockAxis(4)), Option.getOrThrow(blockIdOf('water'))]],
    }))

    await harness.run(makeDeltaTimeSecs(0.05))

    const after = (await Effect.runPromise(strictRoster(harness.coordinator))).state.entities.find(({ id }) => id === squid.id)
    expect(after?.healthPoints).toBe(10)
    expect(after?.behaviour).toMatchObject({ _tag: 'Dormant' })
  })

  it('keeps undead protected when their chunk and skylight are unavailable', async () => {
    const lightReads: Array<Readonly<{ x: number; y: number; z: number }>> = []
    const skeleton: MobEntity = {
      ...ecosystemMobAt('test:unloaded-skeleton', SKELETON_KIND, 8, 64),
      dimension: 'overworld',
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      entities: [skeleton],
      loadedChunks: [],
      onLightRead: (at) => lightReads.push(at),
    }))
    await Effect.runPromise(harness.time.setTimeOfDay(InterpolationFraction(0.5)))

    await harness.run(makeDeltaTimeSecs(0.05))

    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(lightReads).toContainEqual({ x: 8, y: 65, z: 0 })
    expect(roster.state.entities[0]?.healthPoints).toBe(20)
    expect(roster.state.entities[0]?.behaviour).toMatchObject({
      behaviour: { burningTicks: 0 },
    })
  })

  it('launches a shulker bullet and applies its impact damage', async () => {
    const commits: WorldCommitRequest[] = []
    const shulker: MobEntity = {
      id: EntityId('test:shulker'), kind: EntityKind('shulker'),
      feetPosition: position(PositionAxis(12), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(30),
      behaviour: hostileMobSnapshot(undefined, { shulker: {
        shell: { _tag: 'Open' }, cooldownTicks: NonNegativeTickCount(0), damaged: false,
      } }),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: shulker, dimension: Schema.decodeUnknownSync(DimensionIdSchema)('end'),
      projectileService: true, statusEffects: true, onCommit: (request) => commits.push(request),
      loadedChunks: ['-1,-1', '-1,0', '0,-1', '0,0', '1,-1', '1,0'],
    }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const projectiles = await Effect.runPromise(harness.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))
    expect(projectiles.state.projectiles).toContainEqual(expect.objectContaining({
      id: expect.stringContaining('mx-gameplay:mob:shulker-bullet-guided:'), shooter: shulker.id,
    }))
    const firstId = projectiles.state.projectiles[0]!.id
    expect(projectiles.state.projectiles[0]!.projectile.position.y).toBeCloseTo(65.62, 1)
    expect(projectiles.state.projectiles[0]!.profile).toMatchObject({ gravity: 0, airDrag: 1, waterDrag: 1, maxLifetimeSeconds: 60 })
    const healthByTick: number[] = []
    await Effect.runPromise(Effect.forEach(Array.from({ length: 150 }, (_, index) => index + 1), (tick) =>
      Effect.gen(function* () {
        yield* Ref.set(harness.state.tickCount, SimulationTick(tick))
        yield* Effect.promise(() => harness.run(makeDeltaTimeSecs(0.05)))
        if (tick === 80) {
          const flying = yield* harness.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema)
          expect(flying.state.projectiles.filter(({ projectile }) => projectile.ageSeconds > 0).length).toBeGreaterThanOrEqual(2)
        }
        const vitals = yield* harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema)
        healthByTick.push(vitals.state.vitals.healthPoints)
      }), { concurrency: 1 }))
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toEqual([])
    expect(healthByTick.find((health) => health < 20)).toBe(16)
    const status = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_STATUS_EFFECTS_OWNER_ID, StatusEffectStateSchema))
    expect(status.state.effects).toContainEqual(expect.objectContaining({ type: 'levitation', remainingSecs: 10, amplifier: 0 }))
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.shulkerBulletTracking ?? {}).not.toHaveProperty(firstId)
    let sawFirstBullet = false
    expect(commits.some((request) => {
      const entityChange = request.changes.find(({ ownerId }) => ownerId === GAMEPLAY_ENTITIES_OWNER_ID)
      const projectileChange = request.changes.find(({ ownerId }) => ownerId === PROJECTILE_REPLICATED_OWNER_ID)
      if (entityChange === undefined || projectileChange === undefined) return false
      const entities = Schema.decodeUnknownSync(GameplayEntityRosterSchema)(entityChange.state)
      const bullets = Schema.decodeUnknownSync(ProjectileServiceSnapshotSchema)(projectileChange.state)
      const present = bullets.projectiles.some(({ id }) => id === firstId)
      const removedTogether = sawFirstBullet && !present && entities.shulkerBulletTracking?.[firstId] === undefined
      if (present && entities.shulkerBulletTracking?.[firstId] !== undefined) sawFirstBullet = true
      return removedTogether
    })).toBe(true)
  })

  it('retires a shulker bullet at the 60 second lifetime', async () => {
    const shulker: MobEntity = { id: EntityId('test:shulker-expiry'), kind: SHULKER_KIND,
      feetPosition: position(PositionAxis(12), PositionAxis(64), PositionAxis(0)), healthPoints: EntityHealthPoints(30),
      behaviour: hostileMobSnapshot(undefined, { shulker: {
        shell: { _tag: 'Open' }, cooldownTicks: NonNegativeTickCount(0), damaged: false,
      } }) }
    const harness = await Effect.runPromise(makeHarness({ entity: shulker, dimension: Schema.decodeUnknownSync(DimensionIdSchema)('end'),
      projectileService: true, statusEffects: true, loadedChunks: ['-1,-1', '-1,0', '0,-1', '0,0', '1,-1', '1,0'] }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const saved = await Effect.runPromise(harness.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))
    const bullet = saved.state.projectiles[0]!
    await Effect.runPromise(harness.coordinator.commit({ expectedRevision: saved.revision, expectedDimensions: [], changes: [{
      ownerId: PROJECTILE_REPLICATED_OWNER_ID,
      state: { projectiles: [{ ...bullet, projectile: { ...bullet.projectile, ageSeconds: 59.95 } }] },
    }] }))
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(1)))
    await harness.run(makeDeltaTimeSecs(0.05))
    const expired = await Effect.runPromise(harness.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))
    expect(expired.state.projectiles[0]?.projectile).toMatchObject({ state: 'despawned', reason: 'lifetime', ageSeconds: 60 })
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(2)))
    await harness.run(makeDeltaTimeSecs(0.05))
    expect((await Effect.runPromise(harness.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))).state.projectiles).toEqual([])
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.shulkerBulletTracking?.[bullet.id]).toBeUndefined()
  })

  it('advances an arrow alongside a guided shulker bullet', async () => {
    const shulker: MobEntity = { id: EntityId('test:shulker-mixed'), kind: EntityKind('shulker'),
      feetPosition: position(PositionAxis(12), PositionAxis(64), PositionAxis(0)), healthPoints: EntityHealthPoints(30),
      behaviour: hostileMobSnapshot(undefined, { shulker: {
        shell: { _tag: 'Open' }, cooldownTicks: NonNegativeTickCount(0), damaged: false,
      } }) }
    const harness = await Effect.runPromise(makeHarness({ entity: shulker, dimension: Schema.decodeUnknownSync(DimensionIdSchema)('end'),
      projectileService: true, statusEffects: true, loadedChunks: ['-1,-1', '-1,0', '0,-1', '0,0', '1,-1', '1,0'] }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const before = await Effect.runPromise(harness.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))
    const bullet = before.state.projectiles[0]!
    const arrowId = Schema.decodeUnknownSync(ProjectileIdSchema)('mx-gameplay:mob:arrow:test:skeleton:1')
    const arrow = { ...bullet, id: arrowId, profile: ARROW_PROFILE }
    await Effect.runPromise(harness.coordinator.commit({ expectedRevision: before.revision, expectedDimensions: [], changes: [
      { ownerId: PROJECTILE_REPLICATED_OWNER_ID, state: { projectiles: [bullet, arrow] } },
    ] }))
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(1)))
    await harness.run(makeDeltaTimeSecs(0.05))
    const after = (await Effect.runPromise(harness.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))).state
    expect(after.projectiles).toHaveLength(2)
    expect(after.projectiles.find(({ id }) => id === arrowId)?.projectile.ageSeconds).toBeGreaterThan(arrow.projectile.ageSeconds)
    expect(after.projectiles.find(({ id }) => id === bullet.id)?.projectile.ageSeconds).toBeGreaterThan(bullet.projectile.ageSeconds)
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toEqual([])
  })

  it('restores a tracked shulker bullet and advances it identically to the saved flight', async () => {
    const shulker: MobEntity = { id: EntityId('test:shulker-restore'), kind: EntityKind('shulker'),
      feetPosition: position(PositionAxis(12), PositionAxis(64), PositionAxis(0)), healthPoints: EntityHealthPoints(30),
      behaviour: hostileMobSnapshot(undefined, { shulker: {
        shell: { _tag: 'Open' }, cooldownTicks: NonNegativeTickCount(0), damaged: false,
      } }) }
    const options = { entity: shulker, dimension: Schema.decodeUnknownSync(DimensionIdSchema)('end'),
      projectileService: true, statusEffects: true, loadedChunks: ['-1,-1', '-1,0', '0,-1', '0,0', '1,-1', '1,0'] }
    const original = await Effect.runPromise(makeHarness(options))
    await original.run(makeDeltaTimeSecs(0.05))
    await Effect.runPromise(Effect.forEach([1, 2, 3, 4, 5], (tick) => Effect.gen(function* () {
      yield* Ref.set(original.state.tickCount, SimulationTick(tick))
      yield* Effect.promise(() => original.run(makeDeltaTimeSecs(0.05)))
    }), { concurrency: 1 }))
    const savedProjectiles = (await Effect.runPromise(original.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))).state
    const beforeSave = await Effect.runPromise(strictRoster(original.coordinator))
    const savedId = savedProjectiles.projectiles[0]!.id
    expect(beforeSave.state.shulkerBulletTracking?.[savedId]).toBeDefined()
    await Effect.runPromise(original.coordinator.commit({ expectedRevision: beforeSave.revision, expectedDimensions: [], changes: [{
      ownerId: GAMEPLAY_ENTITIES_OWNER_ID,
      state: { ...beforeSave.state, shulkerBulletTracking: { ...beforeSave.state.shulkerBulletTracking,
        [savedId]: { ...beforeSave.state.shulkerBulletTracking![savedId]!, steps: NonNegativeTickCount(1) } } },
    }] }))
    const savedRoster = (await Effect.runPromise(strictRoster(original.coordinator))).state
    expect(Object.keys(savedRoster.shulkerBulletTracking ?? {})).toHaveLength(1)
    expect(savedProjectiles.projectiles).toHaveLength(1)
    expect(Result.isSuccess(gameplayOwnerRegistrations({ entities: savedRoster, projectiles: savedProjectiles, dimension: 'end' }))).toBe(true)
    const restored = await Effect.runPromise(makeHarness(options))
    const restoredRevision = await Effect.runPromise(restored.coordinator.revision)
    await Effect.runPromise(restored.coordinator.commit({ expectedRevision: restoredRevision, expectedDimensions: [], changes: [
      { ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: Schema.decodeUnknownSync(GameplayEntityRosterSchema)(JSON.parse(JSON.stringify(savedRoster))) },
      { ownerId: PROJECTILE_REPLICATED_OWNER_ID, state: Schema.decodeUnknownSync(ProjectileServiceSnapshotSchema)(JSON.parse(JSON.stringify(savedProjectiles))) },
    ] }))
    await Effect.runPromise(Ref.set(original.state.tickCount, SimulationTick(6)))
    await original.run(makeDeltaTimeSecs(0.05))
    await restored.run(makeDeltaTimeSecs(0.05))
    const next = (await Effect.runPromise(original.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))).state
    const restoredNext = (await Effect.runPromise(restored.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))).state
    expect(next.projectiles[0]?.projectile.position).not.toEqual(savedProjectiles.projectiles[0]?.projectile.position)
    expect(restoredNext).toEqual(next)
    const restoredTracking = (await Effect.runPromise(strictRoster(restored.coordinator))).state.shulkerBulletTracking?.[savedId]
    const originalTracking = (await Effect.runPromise(strictRoster(original.coordinator))).state.shulkerBulletTracking?.[savedId]
    expect(restoredTracking).toEqual({ ...originalTracking, lastSteeredTick: 1 })
    expect((await Effect.runPromise(strictRoster(restored.coordinator))).state.shulkerBulletTracking?.[savedId]?.steps).toBe(10)
    await restored.run(makeDeltaTimeSecs(0.05))
    expect((await Effect.runPromise(restored.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))).state)
      .toEqual(restoredNext)
    await original.run(makeDeltaTimeSecs(0.05))
    expect((await Effect.runPromise(original.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))).state)
      .toEqual(next)

    const id = savedProjectiles.projectiles[0]!.id
    const storedGuidance = savedRoster.shulkerBulletTracking![id]!
    const { shulkerBulletTracking: _tracking, ...legacyRoster } = savedRoster
    const legacyId = Schema.decodeUnknownSync(ProjectileIdSchema)(id.replace('shulker-bullet-guided', 'shulker-bullet'))
    const legacyProjectiles = { projectiles: savedProjectiles.projectiles.map((record) => ({ ...record, id: legacyId, profile: ARROW_PROFILE })) }
    const zeroStepProjectiles = { projectiles: savedProjectiles.projectiles.map((record) => ({ ...record, profile: ARROW_PROFILE })) }
    const withoutGuidance = await Effect.runPromise(makeHarness(options))
    const zeroSteps = await Effect.runPromise(makeHarness(options))
    await Promise.all(([
      [withoutGuidance, legacyRoster, legacyProjectiles],
      [zeroSteps, { ...legacyRoster, shulkerBulletTracking: { [id]: { ...storedGuidance, steps: 0 } } }, zeroStepProjectiles],
    ] as const).map(async ([harness, roster, projectileState]) => {
      const revision = await Effect.runPromise(harness.coordinator.revision)
      await Effect.runPromise(harness.coordinator.commit({ expectedRevision: revision, expectedDimensions: [], changes: [
        { ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: roster },
        { ownerId: PROJECTILE_REPLICATED_OWNER_ID, state: projectileState },
      ] }))
      await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(6)))
      await harness.run(makeDeltaTimeSecs(0.05))
    }))
    const legacyNext = (await Effect.runPromise(withoutGuidance.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))).state
    const zeroNext = (await Effect.runPromise(zeroSteps.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))).state
    expect((await Effect.runPromise(strictRoster(zeroSteps.coordinator))).state.shulkerBulletTracking?.[id]?.lastSteeredTick).toBe(7)
    await zeroSteps.run(makeDeltaTimeSecs(0.05))
    expect((await Effect.runPromise(zeroSteps.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))).state).toEqual(zeroNext)
    expect(legacyNext.projectiles[0]?.projectile).toEqual(zeroNext.projectiles[0]?.projectile)
    expect(legacyNext.projectiles[0]!.projectile.velocity.x).toBeCloseTo(savedProjectiles.projectiles[0]!.projectile.velocity.x * ARROW_PROFILE.airDrag)
    expect(legacyNext.projectiles[0]!.projectile.velocity.y).toBeCloseTo((savedProjectiles.projectiles[0]!.projectile.velocity.y - ARROW_PROFILE.gravity * 0.05) * ARROW_PROFILE.airDrag)
    expect(legacyNext).not.toEqual(next)
  })

  it.each([
    { x: 30, y: 64, z: 0, axis: 'x', sign: 1, direction: 'east', previous: 'north' },
    { x: -20, y: 64, z: 0, axis: 'x', sign: -1, direction: 'west', previous: 'south' },
    { x: 0, y: 95, z: 0, axis: 'y', sign: 1, direction: 'up', previous: 'east' },
    { x: 0, y: 33, z: 0, axis: 'y', sign: -1, direction: 'down', previous: 'west' },
    { x: 0, y: 64, z: -30, axis: 'z', sign: -1, direction: 'north', previous: 'up' },
    { x: 0, y: 64, z: 30, axis: 'z', sign: 1, direction: 'south', previous: 'down' },
    { x: 30, y: 64, z: 10, axis: 'z', sign: 1, direction: 'south', previous: 'east' },
  ] as const)('turns a tracked bullet toward the moved target at a step boundary: $direction', async ({ x, y, z, axis, sign, direction, previous }) => {
    const shulker: MobEntity = { id: EntityId('test:shulker-turn'), kind: EntityKind('shulker'),
      feetPosition: position(PositionAxis(12), PositionAxis(64), PositionAxis(0)), healthPoints: EntityHealthPoints(30),
      behaviour: hostileMobSnapshot(undefined, { shulker: {
        shell: { _tag: 'Open' }, cooldownTicks: NonNegativeTickCount(0), damaged: false,
      } }) }
    const harness = await Effect.runPromise(makeHarness({ entity: shulker, dimension: Schema.decodeUnknownSync(DimensionIdSchema)('end'),
      projectileService: true, statusEffects: true, loadedChunks: ['-2,0', '-1,-1', '-1,0', '0,-2', '0,-1', '0,0', '1,-1', '1,0', '0,1', '0,2', '1,1'] }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    const before = (await Effect.runPromise(harness.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))).state
    const id = Schema.decodeUnknownSync(ProjectileIdSchema)(Object.keys(roster.state.shulkerBulletTracking ?? {})[0]!)
    expect(id).toContain('shulker-bullet-guided')
    const player = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema))
    await Effect.runPromise(harness.coordinator.commit({ expectedRevision: player.revision, expectedDimensions: [], changes: [
      { ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: { ...roster.state, shulkerBulletTracking: {
        [id]: { ...roster.state.shulkerBulletTracking![id]!, steps: 1, direction: previous },
      } } },
      { ownerId: GAMEPLAY_PLAYER_OWNER_ID, state: { ...player.state, pose: { ...player.state.pose,
        feetPosition: { ...player.state.pose.feetPosition, x: PositionAxis(x), y: PositionAxis(y), z: PositionAxis(z) } } } },
    ] }))
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(1)))
    await harness.run(makeDeltaTimeSecs(0.05))
    const moved = (await Effect.runPromise(harness.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))).state
    expect(moved.projectiles[0]!.projectile.velocity[axis]).toBeCloseTo(before.projectiles[0]!.projectile.velocity[axis] * 0.8 + sign * 0.6)
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.shulkerBulletTracking?.[id]?.direction).toBe(direction)
  })

  it('lets a tracked bullet fall after its target dies without reacquiring on revival', async () => {
    const shulker: MobEntity = { id: EntityId('test:shulker-target-dies'), kind: EntityKind('shulker'),
      feetPosition: position(PositionAxis(12), PositionAxis(64), PositionAxis(0)), healthPoints: EntityHealthPoints(30),
      behaviour: hostileMobSnapshot(undefined, { shulker: {
        shell: { _tag: 'Open' }, cooldownTicks: NonNegativeTickCount(0), damaged: false,
      } }) }
    const harness = await Effect.runPromise(makeHarness({ entity: shulker, dimension: Schema.decodeUnknownSync(DimensionIdSchema)('end'),
      projectileService: true, statusEffects: true, loadedChunks: ['-1,-1', '-1,0', '0,-1', '0,0', '1,-1', '1,0'] }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const before = (await Effect.runPromise(harness.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))).state
    const id = before.projectiles[0]!.id
    const vitals = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))
    await Effect.runPromise(harness.coordinator.commit({ expectedRevision: vitals.revision, expectedDimensions: [], changes: [
      { ownerId: GAMEPLAY_VITALS_OWNER_ID, state: { vitals: { ...vitals.state.vitals, healthPoints: EntityHealthPoints(0) } } },
    ] }))
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(1)))
    await harness.run(makeDeltaTimeSecs(0.05))
    const falling = (await Effect.runPromise(harness.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))).state
    expect(falling.projectiles[0]!.profile.gravity).toBe(16)
    expect(falling.projectiles[0]!.projectile.velocity.y).toBeLessThan(before.projectiles[0]!.projectile.velocity.y)
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.shulkerBulletTracking?.[id]?.steps).toBe(0)
    const deadVitals = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))
    await Effect.runPromise(harness.coordinator.commit({ expectedRevision: deadVitals.revision, expectedDimensions: [], changes: [
      { ownerId: GAMEPLAY_VITALS_OWNER_ID, state: { vitals: { ...deadVitals.state.vitals, healthPoints: EntityHealthPoints(20) } } },
    ] }))
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(2)))
    await harness.run(makeDeltaTimeSecs(0.05))
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.shulkerBulletTracking?.[id]?.steps).toBe(0)
  })

  it('removes retired shulker bullet tracking in the same commit', async () => {
    const commits: WorldCommitRequest[] = []
    const shulker: MobEntity = { id: EntityId('test:shulker-retired'), kind: EntityKind('shulker'),
      feetPosition: position(PositionAxis(12), PositionAxis(64), PositionAxis(0)), healthPoints: EntityHealthPoints(30),
      behaviour: hostileMobSnapshot(undefined, { shulker: {
        shell: { _tag: 'Open' }, cooldownTicks: NonNegativeTickCount(0), damaged: false,
      } }) }
    const harness = await Effect.runPromise(makeHarness({ entity: shulker, dimension: Schema.decodeUnknownSync(DimensionIdSchema)('end'),
      projectileService: true, statusEffects: true, onCommit: (request) => commits.push(request),
      loadedChunks: ['-1,-1', '-1,0', '0,-1', '0,0', '1,-1', '1,0'] }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    const snapshot = await Effect.runPromise(harness.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))
    const bullet = snapshot.state.projectiles[0]!
    expect(roster.state.shulkerBulletTracking?.[bullet.id]).toBeDefined()
    await Effect.runPromise(harness.coordinator.commit({ expectedRevision: snapshot.revision, expectedDimensions: [], changes: [{
      ownerId: PROJECTILE_REPLICATED_OWNER_ID,
      state: { projectiles: [{ ...bullet, projectile: { ...bullet.projectile, state: 'despawned', reason: 'lifetime' } }] },
    }] }))
    commits.length = 0
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(1)))
    await harness.run(makeDeltaTimeSecs(0.05))
    expect(commits.some((request) => {
      const entityChange = request.changes.find(({ ownerId }) => ownerId === GAMEPLAY_ENTITIES_OWNER_ID)
      const projectileChange = request.changes.find(({ ownerId }) => ownerId === PROJECTILE_REPLICATED_OWNER_ID)
      if (entityChange === undefined || projectileChange === undefined) return false
      const entities = Schema.decodeUnknownSync(GameplayEntityRosterSchema)(entityChange.state)
      const projectiles = Schema.decodeUnknownSync(ProjectileServiceSnapshotSchema)(projectileChange.state)
      return entities.shulkerBulletTracking?.[bullet.id] === undefined && !projectiles.projectiles.some(({ id }) => id === bullet.id)
    })).toBe(true)
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toEqual([])
  })

  it('rejects an orphan tracking ID before advancing another bullet', async () => {
    const shulker: MobEntity = { id: EntityId('test:shulker-orphan'), kind: EntityKind('shulker'),
      feetPosition: position(PositionAxis(12), PositionAxis(64), PositionAxis(0)), healthPoints: EntityHealthPoints(30),
      behaviour: hostileMobSnapshot(undefined, { shulker: {
        shell: { _tag: 'Open' }, cooldownTicks: NonNegativeTickCount(0), damaged: false,
      } }) }
    const harness = await Effect.runPromise(makeHarness({ entity: shulker, dimension: Schema.decodeUnknownSync(DimensionIdSchema)('end'),
      projectileService: true, statusEffects: true, loadedChunks: ['-1,-1', '-1,0', '0,-1', '0,0', '1,-1', '1,0'] }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    const id = Schema.decodeUnknownSync(ProjectileIdSchema)(Object.keys(roster.state.shulkerBulletTracking ?? {})[0]!)
    const before = (await Effect.runPromise(harness.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))).state
    await Effect.runPromise(harness.coordinator.commit({ expectedRevision: roster.revision, expectedDimensions: [], changes: [
      { ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: { ...roster.state, shulkerBulletTracking: {
        ...roster.state.shulkerBulletTracking, 'missing:projectile': roster.state.shulkerBulletTracking![id]!,
      } } },
    ] }))
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(1)))
    await harness.run(makeDeltaTimeSecs(0.05))
    await expectEntityStageExecutionFailure(harness.state, 'InvalidShulkerBulletTracking')
    expect((await Effect.runPromise(harness.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))).state).toEqual(before)
  })

  it('launches a ghast fireball through the projectile owner', async () => {
    const ghast: MobEntity = {
      id: EntityId('test:ghast'), kind: GHAST_KIND,
      feetPosition: position(PositionAxis(12), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(10), behaviour: hostileMobSnapshot(initialEcosystemMobState()),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: ghast, dimension: Schema.decodeUnknownSync(DimensionIdSchema)('nether'),
      projectileService: true, loadedChunks: ['-1,-1', '-1,0', '0,-1', '0,0', '1,-1', '1,0'],
    }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const projectiles = await Effect.runPromise(harness.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))
    expect(projectiles.state.projectiles).toContainEqual(expect.objectContaining({
      id: expect.stringContaining('mx-gameplay:mob:ghast-fireball:'), shooter: ghast.id,
    }))
    const healthByTick: number[] = []
    await Effect.runPromise(Effect.forEach(Array.from({ length: 20 }, (_, index) => index + 1), (tick) =>
      Effect.gen(function* () {
        yield* Ref.set(harness.state.tickCount, SimulationTick(tick))
        yield* Effect.promise(() => harness.run(makeDeltaTimeSecs(0.05)))
        const vitals = yield* harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema)
        healthByTick.push(vitals.state.vitals.healthPoints)
      }), { concurrency: 1 }))
    expect(healthByTick.find((health) => health < 20)).toBe(18)
  })

  it('requires body space for externally offered ghast spawn attempts', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null, dimension: Schema.decodeUnknownSync(DimensionIdSchema)('nether') }))
    const candidate = { groundBlock: STONE, footBlock: AIR_BLOCK_ID, headBlock: AIR_BLOCK_ID,
      blockLight: 0, skyLight: SkyLightLevel(0), biome: 'NETHER' as const, dimension: 'nether' as const,
      timeOfDay: 0.9, distanceToPlayerBlocksXZ: 30 }
    const attempt = { candidate, kind: GHAST_KIND, feetPosition: position(PositionAxis(30), PositionAxis(64), PositionAxis(0)) }
    await Effect.runPromise(requestMobSpawn(harness.state, attempt))
    await Effect.runPromise(requestMobSpawn(harness.state, { ...attempt, candidate: { ...candidate, ghastBodySpace: 'clear' } }))
    await harness.run(makeDeltaTimeSecs(0))
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.entities.map((entity) => entity.kind)).toEqual([GHAST_KIND])
  })

  it('accepts an externally offered End shulker spawn', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null, dimension: Schema.decodeUnknownSync(DimensionIdSchema)('end') }))
    const candidate = { groundBlock: STONE, footBlock: AIR_BLOCK_ID, headBlock: AIR_BLOCK_ID,
      blockLight: 0, skyLight: SkyLightLevel(0), biome: 'END' as const, dimension: 'end' as const,
      timeOfDay: 0.9, distanceToPlayerBlocksXZ: 30 }
    await Effect.runPromise(requestMobSpawn(harness.state, { candidate, kind: EntityKind('shulker'),
      feetPosition: position(PositionAxis(30), PositionAxis(64), PositionAxis(0)) }))
    await harness.run(makeDeltaTimeSecs(0))
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.entities)
      .toContainEqual(expect.objectContaining({ kind: EntityKind('shulker'), healthPoints: 30 }))
  })

  it('applies a saved shulker bullet impact to another mob', async () => {
    const victim: MobEntity = { id: EntityId('test:victim'), kind: EntityKind('zombie'),
      feetPosition: position(PositionAxis(8), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind('zombie')) }
    const harness = await Effect.runPromise(makeHarness({ entity: victim, projectileService: true, statusEffects: true }))
    await seedPendingMobProjectileImpact(harness.coordinator, { kind: EntityKind('shulker'), entityId: victim.id })
    await harness.run(makeDeltaTimeSecs(0.05))
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.entities[0]?.healthPoints).toBe(16)
  })

  it('retains a guided shulker impact when the status owner is unavailable', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null, projectileService: true }))
    const id = await seedPendingMobProjectileImpact(harness.coordinator, {
      kind: EntityKind('shulker'), projectileId: 'mx-gameplay:mob:shulker-bullet-guided:test:1',
    })
    const before = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))
    await harness.run(makeDeltaTimeSecs(0.05))
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.pendingMobProjectileImpacts)
      .toContainEqual(expect.objectContaining({ id }))
    expect((await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))).state)
      .toEqual(before.state)
    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state)))
      .toContainEqual(expect.objectContaining({ action: 'MobSimulation', reason: 'OwnerRegistrationUnavailable' }))
  })

  it('resolves a saved ghast impact exactly once as an explosion', async () => {
    const playerPose = { ...INITIAL_PLAYER_POSE, feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)) }
    const harness = await Effect.runPromise(makeHarness({ entity: null, projectileService: true, playerPose }))
    const id = await seedPendingMobProjectileImpact(harness.coordinator, { kind: GHAST_KIND })
    const before = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))
    await harness.run(makeDeltaTimeSecs(0.05))
    const after = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))
    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(after.state.vitals.healthPoints).toBeLessThan(before.state.vitals.healthPoints)
    expect(roster.state.pendingMobProjectileImpacts ?? []).not.toContainEqual(expect.objectContaining({ id }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const repeated = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))
    expect(repeated.state.vitals.healthPoints).toBe(after.state.vitals.healthPoints)
  })

  it.each(['absent', 'flying'] as const)('resolves a saved ghast block impact with a %s projectile record', async (state) => {
    const cell = blockPosition(BlockAxis(8), BlockAxis(64), BlockAxis(8))
    const harness = await Effect.runPromise(makeHarness({ entity: null, projectileService: true,
      block: { position: cell, id: Option.getOrThrow(blockIdOf('dirt')) } }))
    const id = await seedPendingMobProjectileImpact(harness.coordinator, {
      kind: GHAST_KIND, hitKind: 'block', point: position(PositionAxis(8.5), PositionAxis(64.5), PositionAxis(8.5)),
    })
    if (state === 'flying') {
      await seedFlyingMobProjectile(harness.coordinator, String(id), position(PositionAxis(8.5), PositionAxis(64.5), PositionAxis(8.5)), { x: 1, y: 0, z: 0 })
    }
    await harness.run(makeDeltaTimeSecs(0.05))
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.pendingMobProjectileImpacts ?? [])
      .not.toContainEqual(expect.objectContaining({ id }))
    expect(await Effect.runPromise(harness.store.blockAt(cell))).toBeUndefined()
    await harness.run(makeDeltaTimeSecs(0.05))
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.pendingMobProjectileImpacts ?? [])
      .not.toContainEqual(expect.objectContaining({ id }))
  })

  it.each(['stone', 'cobblestone', 'dirt'] as const)(
    'uses vanilla ghast resistance for adjacent %s', async (material) => {
      const cell = blockPosition(BlockAxis(9), BlockAxis(64), BlockAxis(8))
      const block = Option.getOrThrow(blockIdOf(material))
      const harness = await Effect.runPromise(makeHarness({
        entity: null, projectileService: true, block: { position: cell, id: block },
      }))
      await seedPendingMobProjectileImpact(harness.coordinator, {
        kind: GHAST_KIND,
        point: position(PositionAxis(8.8), PositionAxis(64.5), PositionAxis(8.5)),
      })
      await harness.run(makeDeltaTimeSecs(0.05))
      expect(await Effect.runPromise(harness.store.blockAt(cell))).toBe(material === 'dirt' ? undefined : block)
    },
  )

  it('keeps the second of two stone walls behind a creeper blast', async () => {
    const wall = (x: number) => Array.from({ length: 169 }, (_, index) =>
      blockPosition(BlockAxis(x), BlockAxis(58 + Math.floor(index / 13)), BlockAxis(2 + index % 13)))
    const first = wall(9)
    const second = wall(10)
    const feetPosition = position(PositionAxis(8.5), PositionAxis(64), PositionAxis(8.5))
    const harness = await Effect.runPromise(makeHarness({
      entity: { ...creeperAt(8.5, 64), feetPosition, behaviour: { _tag: 'Lit', burnedSecs: 1.49 } },
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition },
      blocks: [...first, ...second].map((cell) => [cell, STONE] as const),
    }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const firstAfter = await Promise.all(first.map((cell) => Effect.runPromise(harness.store.blockAt(cell))))
    const secondAfter = await Promise.all(second.map((cell) => Effect.runPromise(harness.store.blockAt(cell))))
    expect(firstAfter).toContain(undefined)
    expect(secondAfter.every((block) => block === STONE)).toBe(true)
  })

  it('never writes resistant blocks or queues them for falling after a creeper blast', async () => {
    const bedrockAt = blockPosition(BlockAxis(9), BlockAxis(64), BlockAxis(8))
    const obsidianAt = blockPosition(BlockAxis(8), BlockAxis(65), BlockAxis(8))
    const dirtAt = blockPosition(BlockAxis(8), BlockAxis(63), BlockAxis(8))
    const bedrock = Option.getOrThrow(blockIdOf('bedrock'))
    const obsidian = Option.getOrThrow(blockIdOf('obsidian'))
    const dirt = Option.getOrThrow(blockIdOf('dirt'))
    const feetPosition = position(PositionAxis(8.5), PositionAxis(64), PositionAxis(8.5))
    const harness = await Effect.runPromise(makeHarness({
      entity: { ...creeperAt(8.5, 64), feetPosition, behaviour: { _tag: 'Lit', burnedSecs: 1.49 } },
      blocks: [[bedrockAt, bedrock], [obsidianAt, obsidian], [dirtAt, dirt]],
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition },
    }))
    await harness.run(makeDeltaTimeSecs(0.05))
    expect(await Effect.runPromise(harness.store.blockAt(dirtAt))).toBeUndefined()
    expect(await Effect.runPromise(harness.store.blockAt(bedrockAt))).toBe(bedrock)
    expect(await Effect.runPromise(harness.store.blockAt(obsidianAt))).toBe(obsidian)
    const edits = harness.lastRequest()?.blockWrite?.edits ?? []
    expect(edits.map(({ position: cell }) => cell)).not.toContainEqual(bedrockAt)
    expect(edits.map(({ position: cell }) => cell)).not.toContainEqual(obsidianAt)
    const pending = (await Effect.runPromise(Ref.get(harness.state.fallingBlocks))).pending
    expect(pending.has(blockPositionKeyOf(bedrockAt))).toBe(false)
    expect(pending.has(blockPositionKeyOf(obsidianAt))).toBe(false)
  })

  it('writes destroyed blocks in y, z, x order through the entities stage', async () => {
    const lower = blockPosition(BlockAxis(8), BlockAxis(63), BlockAxis(8))
    const west = blockPosition(BlockAxis(7), BlockAxis(64), BlockAxis(8))
    const dirt = Option.getOrThrow(blockIdOf('dirt'))
    const feetPosition = position(PositionAxis(8.5), PositionAxis(64), PositionAxis(8.5))
    const harness = await Effect.runPromise(makeHarness({
      entity: { ...creeperAt(8.5, 64), feetPosition, behaviour: { _tag: 'Lit', burnedSecs: 1.49 } },
      blocks: [[west, dirt], [lower, dirt]],
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition },
    }))
    await harness.run(makeDeltaTimeSecs(0.05))
    expect(harness.lastRequest()?.blockWrite?.edits.map(({ position: cell }) => cell)).toStrictEqual([lower, west])
  })

  it('does not write or queue a block in an unloaded chunk after a creeper blast', async () => {
    const nearby = blockPosition(BlockAxis(15), BlockAxis(63), BlockAxis(8))
    const unloaded = blockPosition(BlockAxis(16), BlockAxis(64), BlockAxis(8))
    const dirt = Option.getOrThrow(blockIdOf('dirt'))
    const feetPosition = position(PositionAxis(15.5), PositionAxis(64), PositionAxis(8.5))
    const harness = await Effect.runPromise(makeHarness({
      entity: { ...creeperAt(15.5, 64), feetPosition, behaviour: { _tag: 'Lit', burnedSecs: 1.49 } },
      blocks: [[nearby, dirt], [unloaded, dirt]], loadedChunks: ['0,0'],
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition },
    }))
    await harness.run(makeDeltaTimeSecs(0.05))
    expect(await Effect.runPromise(harness.store.blockAt(nearby))).toBeUndefined()
    expect((await Effect.runPromise(harness.store.api.getBlock(unloaded)))._tag).toBe('ChunkNotLoaded')
    expect((harness.lastRequest()?.blockWrite?.edits ?? []).map(({ position: cell }) => cell)).not.toContainEqual(unloaded)
    expect((await Effect.runPromise(Ref.get(harness.state.fallingBlocks))).pending.has(blockPositionKeyOf(unloaded))).toBe(false)
  })

  it('reaches dirt at distance three but not six across translated creeper blasts', async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 4, max: 11 }), async (x) => {
      const near = blockPosition(BlockAxis(x), BlockAxis(61), BlockAxis(8))
      const far = blockPosition(BlockAxis(x), BlockAxis(58), BlockAxis(8))
      const dirt = Option.getOrThrow(blockIdOf('dirt'))
      const feetPosition = position(PositionAxis(x + 0.5), PositionAxis(64), PositionAxis(8.5))
      const harness = await Effect.runPromise(makeHarness({
        entity: { ...creeperAt(x + 0.5, 64), feetPosition, behaviour: { _tag: 'Lit', burnedSecs: 1.49 } },
        blocks: [[near, dirt], [far, dirt]], playerPose: { ...INITIAL_PLAYER_POSE, feetPosition },
      }))
      await harness.run(makeDeltaTimeSecs(0.05))
      expect(await Effect.runPromise(harness.store.blockAt(near))).toBeUndefined()
      expect(await Effect.runPromise(harness.store.blockAt(far))).toBe(dirt)
      expect((harness.lastRequest()?.blockWrite?.edits ?? []).map(({ position: cell }) => cell)).not.toContainEqual(far)
    }), { numRuns: 8 })
  })

  it('applies ghast blast damage by distance and removes eight sand blocks', async () => {
    const cells = Array.from({ length: 27 }, (_, index) => {
      const x = 7 + index % 3
      const y = 63 + Math.floor(index / 3) % 3
      const z = 7 + Math.floor(index / 9)
      return [blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)), SAND] as const
    })
    await Promise.all(([[0, 15], [1.5, 3], [3, 0]] as const).map(async ([distance, damage]) => {
      const playerPose = { ...INITIAL_PLAYER_POSE, feetPosition: position(PositionAxis(8 + distance), PositionAxis(64), PositionAxis(8)) }
      // The falloff is read in open air: in the sand the player would be buried and shielded.
      const harness = await Effect.runPromise(makeHarness({ entity: null, projectileService: true, playerPose }))
      await seedPendingMobProjectileImpact(harness.coordinator, { kind: GHAST_KIND, point: position(PositionAxis(8), PositionAxis(64), PositionAxis(8)) })
      await harness.run(makeDeltaTimeSecs(0.05))
      const vitals = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))
      expect(vitals.state.vitals.healthPoints, `distance ${String(distance)}`).toBe(20 - damage)
    }))
    const sand = await Effect.runPromise(makeHarness({ entity: null, projectileService: true, blocks: cells }))
    await seedPendingMobProjectileImpact(sand.coordinator, { kind: GHAST_KIND, point: position(PositionAxis(8), PositionAxis(64), PositionAxis(8)) })
    await sand.run(makeDeltaTimeSecs(0.05))
    expect(sand.lastRequest()?.blockWrite?.edits).toHaveLength(8)
  })

  it('retains a saved ghast impact when the projectile owner is unavailable', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null }))
    const id = await seedPendingMobProjectileImpact(harness.coordinator, { kind: GHAST_KIND })
    await harness.run(makeDeltaTimeSecs(0.05))
    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toContainEqual(
      expect.objectContaining({ action: 'MobSimulation', reason: 'OwnerRegistrationUnavailable' }),
    )
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.pendingMobProjectileImpacts)
      .toContainEqual(expect.objectContaining({ id }))
  })

  it('retains a saved ghast impact when its projectile snapshot revision changes', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null, projectileService: true }))
    const id = await seedPendingMobProjectileImpact(harness.coordinator, { kind: GHAST_KIND })
    harness.mismatchNextSnapshot(PROJECTILE_REPLICATED_OWNER_ID)
    await harness.run(makeDeltaTimeSecs(0.05))
    await expectEntityStageExecutionFailure(harness.state, 'WorldRevisionConflict')
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.pendingMobProjectileImpacts)
      .toContainEqual(expect.objectContaining({ id }))
  })

  it('retains a saved ghast impact when the final projectile snapshot revision changes', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null, projectileService: true }))
    const id = await seedPendingMobProjectileImpact(harness.coordinator, { kind: GHAST_KIND })
    harness.mismatchNextSnapshot(PROJECTILE_REPLICATED_OWNER_ID, 1, 1)
    await harness.run(makeDeltaTimeSecs(0.05))
    await expectEntityStageExecutionFailure(harness.state, 'WorldRevisionConflict')
    expect(harness.mismatchedSnapshots()).toBe(1)
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.pendingMobProjectileImpacts)
      .toContainEqual(expect.objectContaining({ id }))
  })

  it.each([['easy', 0, true], ['normal', 10, true], ['hard', 18, true], ['normal', 10, false]] as const)('persists one bee sting on %s for %s seconds (wrapped=%s)', async (difficulty, duration, wrapped) => {
    const behaviour = { ...initialEcosystemMobState(), provoked: true }
    const bee = { ...beeAt(1, 64, 10), behaviour: wrapped ? hostileMobSnapshot(behaviour) : behaviour }
    const harness = await Effect.runPromise(makeHarness({ entity: bee }))
    await Effect.runPromise(harness.state.survivalHunger.setDifficulty(difficulty))
    const context = { ...harness.context, commit: { ...harness.context.commit!, statusEffectsOwnerId: GAMEPLAY_STATUS_EFFECTS_OWNER_ID } }
    const run = () => Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)))
    await run()
    const vitals = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))
    const status = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_STATUS_EFFECTS_OWNER_ID, StatusEffectStateSchema))
    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(vitals.state.vitals.healthPoints).toBeLessThan(20)
    if (duration === 0) expect(status.state.effects).toStrictEqual([])
    else expect(status.state.effects).toContainEqual(expect.objectContaining({ type: 'poison', remainingSecs: duration }))
    expect(roster.state.entities[0]?.behaviour).toMatchObject(wrapped
      ? { behaviour: { beeStingTicks: 1100, provoked: false } }
      : { beeStingTicks: 1100, provoked: false })
    await run()
    const again = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))
    expect(again.state.vitals.healthPoints).toBe(vitals.state.vitals.healthPoints)
  })

  it('does not commit a bee sting when the status owner is unavailable', async () => {
    const bee = { ...beeAt(1, 64, 10), behaviour: hostileMobSnapshot({ ...initialEcosystemMobState(), provoked: true }) }
    const harness = await Effect.runPromise(makeHarness({ entity: bee }))
    await harness.run(makeDeltaTimeSecs(0.05))
    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toContainEqual(
      expect.objectContaining({ action: 'MobSimulation', reason: 'OwnerRegistrationUnavailable' }),
    )
    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(roster.state.entities[0]?.behaviour).toMatchObject({ behaviour: { provoked: true } })
    const vitals = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))
    expect(vitals.state.vitals.healthPoints).toBe(20)
  })

  it('does not mark a calm bee as stung', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: beeAt(1, 64, 10) }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const saved = (await Effect.runPromise(strictRoster(harness.coordinator))).state.entities[0]?.behaviour
    expect(saved).toMatchObject({ behaviour: { provoked: false } })
    expect(saved).not.toMatchObject({ behaviour: { beeStingTicks: expect.any(Number) } })
  })

  it('removes a bee when its saved sting countdown expires', async () => {
    const bee = { ...beeAt(8, 64, 10), behaviour: hostileMobSnapshot({ ...initialEcosystemMobState(), beeStingTicks: NonNegativeTickCount(1) }) }
    const harness = await Effect.runPromise(makeHarness({ entity: bee }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(roster.state.entities.some(({ id }) => id === bee.id)).toBe(false)
  })

  it('records an unavailable projectile owner when its registration is unknown', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null }))
    const context: GameplayStageContext = {
      ...harness.context,
      commit: {
        ...harness.context.commit!,
        projectileOwnerId: makeReplicatedOwnerId('test:unknown-projectile-owner'),
      },
    }

    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toContainEqual(
      expect.objectContaining({ action: 'MobSimulation', reason: 'OwnerRegistrationUnavailable' }),
    )
  })

  it('propagates a non-unknown projectile owner snapshot failure', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null }))
    const context: GameplayStageContext = {
      ...harness.context,
      commit: {
        ...harness.context.commit!,
        projectileOwnerId: GAMEPLAY_VITALS_OWNER_ID,
      },
    }

    const exit = await Effect.runPromiseExit(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, 'SchemaError')
  })

  it('does not report a resolved projectile as outstanding without its service', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null, projectileService: true }))
    await seedExpiredMobProjectile(harness.coordinator, true, true)
    const { projectileService: registeredService, eventBus: registeredEventBus, ...commitWithoutService } =
      harness.context.commit!
    void registeredService
    void registeredEventBus
    const context: GameplayStageContext = {
      ...harness.context,
      commit: commitWithoutService,
    }

    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toStrictEqual([])
  })

  it('blocks a witch launch when the status effect owner is unavailable', async () => {
    const witch = ecosystemMobAt('test:witch', WITCH_KIND, 6, 64)
    const harness = await Effect.runPromise(makeHarness({ entity: witch, projectileService: true }))
    await Effect.runPromise(harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)))
    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toContainEqual(
      expect.objectContaining({ action: 'MobSimulation', reason: 'OwnerRegistrationUnavailable' }),
    )
    const projectiles = await Effect.runPromise(harness.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))
    expect(projectiles.state.projectiles).toStrictEqual([])
  })

  it('does not step an unresolved witch potion without the status effect owner', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null, projectileService: true }))
    await seedFlyingMobProjectile(harness.coordinator, 'mx-gameplay:mob:potion:test:0',
      position(PositionAxis(2), PositionAxis(65), PositionAxis(0)), { x: 1, y: 0, z: 0 })
    const before = await Effect.runPromise(harness.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))
    await Effect.runPromise(harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)))
    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toContainEqual(
      expect.objectContaining({ action: 'MobSimulation', reason: 'OwnerRegistrationUnavailable' }),
    )
    const after = await Effect.runPromise(harness.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema))
    expect(after.state.projectiles).toStrictEqual(before.state.projectiles)
  })

  it('retains a witch impact when the status effect owner is unavailable', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null, projectileService: true }))
    const projectileId = await seedPendingMobProjectileImpact(harness.coordinator, { kind: WITCH_KIND })

    await Effect.runPromise(harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toContainEqual(
      expect.objectContaining({ action: 'MobSimulation', reason: 'OwnerRegistrationUnavailable' }),
    )
    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(roster.state.pendingMobProjectileImpacts).toContainEqual(expect.objectContaining({ id: projectileId }))
  })

  it.each([
    { armor: 'no armour', playerStorage: emptyPlayerStorage(), dealt: 6 },
    { armor: 'Protection IV armour', playerStorage: protectionFourArmorStorage(), dealt: 6 * (1 - 16 / 25) },
  ])('a witch potion of Harming deals $dealt through $armor', async ({ playerStorage, dealt }) => {
    const harness = await Effect.runPromise(makeHarness({
      entity: null, projectileService: true, statusEffects: true, playerStorage,
    }))
    const status = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_STATUS_EFFECTS_OWNER_ID, StatusEffectStateSchema))
    // A target that already has the other three effects is thrown Harming.
    const afflicted = (['poison', 'slowness', 'weakness'] as const).reduce(
      (state, type) => Result.getOrThrow(applyStatusEffect(state, { type, durationSecs: 100 })).state,
      emptyStatusEffectState(),
    )
    await Effect.runPromise(harness.coordinator.commit({
      expectedRevision: status.revision,
      expectedDimensions: [],
      changes: [{ ownerId: GAMEPLAY_STATUS_EFFECTS_OWNER_ID, state: afflicted }],
    }))
    await seedPendingMobProjectileImpact(harness.coordinator, { kind: WITCH_KIND })

    await Effect.runPromise(harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)))

    const { vitals } = (await Effect.runPromise(
      harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
    )).state
    expect(vitals.healthPoints).toBeCloseTo(20 - dealt, 10)
  })

  it('fails closed when projectile support has no dropped item owner', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null, projectileService: true }))
    await seedPendingMobProjectileImpact(harness.coordinator, { entityId: EntityId('test:despawned-target') })
    const { droppedItemsOwnerId: omittedOwner, ...commitWithoutDroppedItemsOwner } = harness.context.commit!
    void omittedOwner
    const context: GameplayStageContext = {
      ...harness.context,
      commit: commitWithoutDroppedItemsOwner,
    }

    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toContainEqual(
      expect.objectContaining({ action: 'MobSimulation', reason: 'OwnerRegistrationUnavailable' }),
    )
  })

  it('records an unknown preflight owner as unsupported projectile simulation', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null, projectileService: true }))
    await seedPendingMobProjectileImpact(harness.coordinator, { entityId: EntityId('test:despawned-target') })
    const context: GameplayStageContext = {
      ...harness.context,
      commit: {
        ...harness.context.commit!,
        droppedItemsOwnerId: makeReplicatedOwnerId('test:unknown-dropped-items-owner'),
      },
    }

    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toContainEqual(
      expect.objectContaining({ action: 'MobSimulation', reason: 'OwnerRegistrationUnavailable' }),
    )
  })

  it('propagates a non-unknown projectile preflight failure', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null, projectileService: true }))
    await seedPendingMobProjectileImpact(harness.coordinator, { entityId: EntityId('test:despawned-target') })
    const context: GameplayStageContext = {
      ...harness.context,
      commit: {
        ...harness.context.commit!,
        droppedItemsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
      },
    }

    const exit = await Effect.runPromiseExit(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, 'SchemaError')
  })

  it.each([false, true])('retires expired mob projectiles with explicitEmptyPending=%s', async (withExplicitEmptyPending) => {
    const harness = await Effect.runPromise(makeHarness({ entity: null, projectileService: true }))
    const projectileId = await seedExpiredMobProjectile(harness.coordinator, withExplicitEmptyPending)

    await harness.run(makeDeltaTimeSecs(0.05))

    const projectiles = await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))
    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(projectiles.state.projectiles).toStrictEqual([])
    expect(roster.state.resolvedMobProjectileIds ?? []).not.toContain(projectileId)
    if (withExplicitEmptyPending) {
      expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toStrictEqual([
        PROJECTILE_REPLICATED_OWNER_ID,
      ])
    }
  })

  it('does not launch an arrow from a skeleton killed by a same-tick creeper blast', async () => {
    const creeper: MobEntity = {
      ...creeperAt(3, 64),
      behaviour: { _tag: 'Lit', burnedSecs: 1.49 },
    }
    const skeleton: MobEntity = {
      ...ecosystemMobAt('test:blast-killed-skeleton', SKELETON_KIND, 8, 64),
      healthPoints: EntityHealthPoints(1),
    }
    const spider: MobEntity = {
      id: EntityId('test:movement-tick-spider'),
      kind: SPIDER_KIND,
      feetPosition: position(PositionAxis(12), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(16),
      behaviour: hostileMobSnapshot(initialEcosystemMobState()),
    }
    const loadedChunks = [-2, -1, 0, 1, 2].flatMap((chunkX) =>
      [-2, -1, 0, 1, 2].map((chunkZ) => `${String(chunkX)},${String(chunkZ)}`),
    )
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      entities: [creeper, skeleton, spider],
      loadedChunks,
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      },
      projectileService: true,
    }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, RandomSeed(3)))

    await harness.run(makeDeltaTimeSecs(0.02))

    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    const projectiles = await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))
    const afterSpider = roster.state.entities.find(({ id }) => id === spider.id)
    expect(roster.state.entities.map(({ id }) => id)).not.toContain(skeleton.id)
    expect(projectiles.state.projectiles).toStrictEqual([])
    expect(afterSpider?.behaviour).toMatchObject({ _tag: 'HostileMob', movement: expect.any(Object) })
  })

  it('records invalid projectile coordinates and continues the entities tick', async () => {
    const far = 2 ** 60
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(far), PositionAxis(64), PositionAxis(0)),
      },
      loadedChunks: [],
      projectileService: true,
    }))
    await seedFlyingMobProjectile(
      harness.coordinator,
      'mx-gameplay:mob:arrow:empty-world:0',
      position(PositionAxis(far), PositionAxis(65), PositionAxis(0)),
      { x: 1, y: 0, z: 0 },
    )

    const exit = await Effect.runPromiseExit(harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(exit._tag).toBe('Success')
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(
      expect.objectContaining({
        _tag: 'EntityWorldDataFault',
        source: 'ProjectileStep',
        failure: expect.objectContaining({ _tag: 'EntityWorldInvalidCell', reason: 'not-block-coordinate' }),
      }),
    )
  })

  it('uses the saved projectile coordinate when the player position is outside the world', async () => {
    const far = 2 ** 60
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(far), PositionAxis(64), PositionAxis(0)),
      },
      loadedChunks: [],
      projectileService: true,
    }))
    await seedFlyingMobProjectile(
      harness.coordinator,
      'mx-gameplay:mob:arrow:valid-cell-invalid-player:0',
      position(PositionAxis(0.5), PositionAxis(65), PositionAxis(0.5)),
      { x: 1, y: 0, z: 0 },
    )

    const exit = await Effect.runPromiseExit(harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(exit._tag).toBe('Success')
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(
      expect.objectContaining({
        _tag: 'EntityWorldDataFault',
        source: 'ProjectileStep',
        failure: expect.objectContaining({
          _tag: 'EntityWorldInvalidCell',
          position: position(PositionAxis(far), PositionAxis(64), PositionAxis(0)),
        }),
      }),
    )
  })

  it('does not tick mobs outside the player dimension', async () => {
    const nether = Schema.decodeUnknownSync(DimensionIdSchema)('nether')
    const skeleton: MobEntity = {
      ...ecosystemMobAt('test:off-dimension-skeleton', SKELETON_KIND, 10, 64),
      dimension: nether,
    }
    const overworldSpider: MobEntity = {
      id: EntityId('test:in-dimension-spider'),
      kind: SPIDER_KIND,
      feetPosition: position(PositionAxis(100), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(16),
      behaviour: hostileMobSnapshot({
        ...initialEcosystemMobState(),
        movementGoal: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      }),
      dimension: INITIAL_DIMENSION,
    }
    const floor = Array.from({ length: 63 }, (_value, index) => {
      const x = 90 + index % 21
      const z = Math.floor(index / 21) - 1
      return [blockPosition(BlockAxis(x), BlockAxis(63), BlockAxis(z)), STONE] as const
    })
    const queriedChunks = new Set<string>()
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      entities: [skeleton, overworldSpider],
      blocks: floor,
      loadedChunks: ['0,0', '6,0'],
      onChunkPeek: ({ cx, cz }) => queriedChunks.add(`${cx},${cz}`),
      projectileService: true,
    }))
    const before = await Effect.runPromise(strictRoster(harness.coordinator))

    await harness.run(makeDeltaTimeSecs(0.05))

    const after = await Effect.runPromise(strictRoster(harness.coordinator))
    const beforeNetherSkeleton = before.state.entities.find(({ id }) => id === skeleton.id)
    const afterNetherSkeleton = after.state.entities.find(({ id }) => id === skeleton.id)
    const afterOverworldSpider = after.state.entities.find(({ id }) => id === overworldSpider.id)
    const projectiles = await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))
    expect(afterNetherSkeleton).toStrictEqual(beforeNetherSkeleton)
    expect(afterOverworldSpider).toBeDefined()
    expect(queriedChunks.has('6,0')).toBe(true)
    expect(projectiles.state.projectiles).toStrictEqual([])
  })

  it.each([
    { growth: 0, hit: true },
    { growth: 100, hit: false },
  ])('uses the animal age for projectile collision: growth=$growth', async ({ growth, hit }) => {
    const cow: MobEntity = { id: EntityId('test:projectile-cow'), kind: COW_KIND,
      feetPosition: position(PositionAxis(5), PositionAxis(64), PositionAxis(0)), healthPoints: EntityHealthPoints(10),
      behaviour: hostileMobSnapshot({ ...initialEcosystemMobState(), animal: {
        growthTicks: NonNegativeTickCount(growth), loveTicks: NonNegativeTickCount(0),
        breedingCooldownTicks: NonNegativeTickCount(0), sheared: false,
      } }) }
    const harness = await Effect.runPromise(makeHarness({ entities: [cow], projectileService: true }))
    await seedFlyingMobProjectile(harness.coordinator, 'mx-gameplay:mob:arrow:baby-target:0',
      position(PositionAxis(4), PositionAxis(64.9), PositionAxis(0)), { x: 20, y: 0, z: 0 })
    await harness.run(makeDeltaTimeSecs(0.05))
    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    const saved = roster.state.entities.find(({ id }) => id === cow.id)
    expect(saved).toBeDefined()
    expect((saved?.healthPoints ?? 0) < 10).toBe(hit)
  })

  it('does not use a repair-fault mob as a projectile collision target', async () => {
    const faultedCow: MobEntity = {
      id: EntityId('test:faulted-projectile-target'),
      kind: COW_KIND,
      feetPosition: position(PositionAxis(5), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(10),
      behaviour: repairMobBehaviour(COW_KIND, {
        _tag: 'EcosystemMob',
        attackCooldownTicks: 0,
        motionPhase: 0,
        provoked: false,
        hasHeadProtection: false,
        burningTicks: 'invalid',
      }),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      entities: [faultedCow],
      projectileService: true,
    }))
    await seedFlyingMobProjectile(
      harness.coordinator,
      'mx-gameplay:mob:arrow:repair-fault-target:0',
      position(PositionAxis(4), PositionAxis(64.9), PositionAxis(0.5)),
      { x: 20, y: 0, z: 0 },
    )

    await harness.run(makeDeltaTimeSecs(0.05))

    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    const projectiles = await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))
    expect(roster.state.entities.find(({ id }) => id === faultedCow.id)?.behaviour).toMatchObject({
      _tag: 'MobBehaviourRepairFault',
    })
    expect(projectiles.state.projectiles).not.toStrictEqual([])
    expect(roster.state.pendingMobProjectileImpacts ?? []).not.toContainEqual(
      expect.objectContaining({ hit: expect.objectContaining({ entityId: faultedCow.id }) }),
    )
  })

  it('records a typed failure when a mob projectile appears between service snapshots', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null, projectileService: true }))
    await seedFlyingMobProjectile(
      harness.coordinator,
      'mx-gameplay:mob:arrow:between-snapshots:0',
      position(PositionAxis(8), PositionAxis(65.5), PositionAxis(0)),
      { x: 1, y: 0, z: 0 },
    )
    const commit = harness.context.commit!
    const service = commit.projectileService!
    let snapshotReads = 0
    const changingProjectileService = {
      ...service,
      snapshot: service.snapshot.pipe(Effect.map((snapshot) => {
        snapshotReads += 1
        return snapshotReads === 1
          ? { ...snapshot, state: { ...snapshot.state, projectiles: [] } }
          : snapshot
      })),
    }
    const context: GameplayStageContext = {
      ...harness.context,
      commit: { ...commit, projectileService: changingProjectileService },
    }

    const exit = await Effect.runPromiseExit(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, 'ProjectileWorldUnavailable')
  })

  it('records a block query fault outside the safe block-coordinate range', async () => {
    const edge = 2 ** 53
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(edge - 20), PositionAxis(64), PositionAxis(0)),
      },
      loadedChunks: [],
      projectileService: true,
    }))
    await seedFlyingMobProjectile(
      harness.coordinator,
      'mx-gameplay:mob:arrow:unsafe-block:0',
      position(PositionAxis(edge), PositionAxis(65.5), PositionAxis(0)),
      { x: 1000, y: 0, z: 0 },
    )

    const exit = await Effect.runPromiseExit(harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(exit._tag).toBe('Success')
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(
      expect.objectContaining({
        _tag: 'EntityWorldDataFault',
        failure: expect.objectContaining({ _tag: 'EntityWorldInvalidCell', reason: 'not-block-coordinate' }),
      }),
    )
  })

  it('records a ranged line-of-sight fault from a corrupt chunk cell', async () => {
    const blaze = ecosystemMobAt('test:corrupt-ray-blaze', BLAZE_KIND, 10, 64)
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      entities: [blaze],
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      },
      dimension: Schema.decodeUnknownSync(DimensionIdSchema)('nether'),
      projectileService: true,
      shortChunkBuffer: true,
    }))

    const exit = await Effect.runPromiseExit(harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(exit._tag).toBe('Success')
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(
      expect.objectContaining({
        _tag: 'EntityWorldDataFault',
        source: 'ProjectileLineOfSight',
        failure: expect.objectContaining({ _tag: 'EntityWorldCorruptBuffer' }),
      }),
    )
  })

  it.each([
    { cell: 'unloaded', start: position(PositionAxis(16.5), PositionAxis(64.5), PositionAxis(0.5)) },
    { cell: 'above world', start: position(PositionAxis(0.5), PositionAxis(256.5), PositionAxis(0.5)) },
    { cell: 'below world', start: position(PositionAxis(0.5), PositionAxis(-0.5), PositionAxis(0.5)) },
  ])('queries projectile cells above, below, and outside loaded chunks as ordinary world states ($cell)', async ({ cell, start }) => {
    const harness = await Effect.runPromise(makeHarness({ entity: null, projectileService: true }))
    await seedFlyingMobProjectile(
      harness.coordinator,
      `mx-gameplay:mob:arrow:${cell.replaceAll(' ', '-')}:0`,
      start,
      { x: 1, y: 0, z: 0 },
    )

    const exit = await Effect.runPromiseExit(harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(exit._tag).toBe('Success')
  })

  it('drains a corrupt projectile cell fault once and continues later ticks', async () => {
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      projectileService: true,
      shortChunkBuffer: true,
    }))
    await seedFlyingMobProjectile(
      harness.coordinator,
      'mx-gameplay:mob:arrow:corrupt-sweep:0',
      position(PositionAxis(0.5), PositionAxis(64.5), PositionAxis(0.5)),
      { x: 1, y: 0, z: 0 },
    )

    const exit = await Effect.runPromiseExit(harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(exit._tag).toBe('Success')
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(
      expect.objectContaining({
        _tag: 'EntityWorldDataFault',
        source: 'ProjectileStep',
        failure: expect.objectContaining({ _tag: 'EntityWorldCorruptBuffer' }),
      }),
    )
    await harness.run(makeDeltaTimeSecs(0.05))
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toStrictEqual([])
  })

  it('reports when the projectile service disagrees with the stage preview', async () => {
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      block: { position: blockPosition(BlockAxis(8), BlockAxis(65), BlockAxis(0)), id: STONE },
      projectileService: true,
    }))
    await seedFlyingMobProjectile(
      harness.coordinator,
      'mx-gameplay:mob:arrow:preview-mismatch:0',
      position(PositionAxis(10.5), PositionAxis(65.5), PositionAxis(0.5)),
      { x: -60, y: 0, z: 0 },
    )

    const commit = harness.context.commit!
    const service = commit.projectileService!
    const projectileService = {
      ...service,
      step: (request: Parameters<typeof service.step>[0]) => service.step(request).pipe(
        Effect.map((outcome) => {
          const { hit, ...withoutHit } = outcome
          void hit
          return withoutHit
        }),
      ),
    }
    const context: GameplayStageContext = {
      ...harness.context,
      commit: { ...commit, projectileService },
    }
    const exit = await Effect.runPromiseExit(
      makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)),
    )

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, 'MobProjectilePreviewMismatch')
  })

  it.each([SKELETON_KIND, BLAZE_KIND].flatMap((kind) => [
    { kind, boundary: 'at 64 blocks', playerY: 125.38, launches: true },
    { kind, boundary: 'just beyond 64 blocks', playerY: 125.38000009999999, launches: false },
    { kind, boundary: 'with an 80-block eye height difference', playerY: 142.38, launches: false },
  ]))('keeps the $kind projectile line of sight limit $boundary', async ({ kind, playerY, launches }) => {
    const sourceY = kind === BLAZE_KIND ? 62.5 : 62.38
    const source = ecosystemMobAt(`test:bounded-ray:${String(kind)}`, kind, 0, sourceY)
    const horizontal = Math.sqrt(127)
    const harness = await Effect.runPromise(makeHarness({ entity: source, projectileService: true,
      playerPose: { ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(horizontal), PositionAxis(playerY), PositionAxis(0)),
      },
    }))
    // The source eye is y=64; sqrt(127)^2 + 63^2 is 64^2, inside the ranged horizontal band.
    const length = Math.hypot(horizontal, playerY + 1.62 - 64)
    if (launches) expect(length).toBe(64)
    else expect(length).toBeGreaterThan(64)

    await harness.run(makeDeltaTimeSecs(0.05))

    const projectiles = await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema,
    ))
    expect(projectiles.state.projectiles).toHaveLength(launches ? 1 : 0)
    const faults = await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))
    expect(faults).toEqual([])
  })

  it('continues a saved arrow when another mob exceeds the projectile line of sight limit', async () => {
    const source = ecosystemMobAt('test:bounded-ray-with-saved-arrow', SKELETON_KIND, 0, 62.38)
    const projectileId = 'mx-gameplay:mob:arrow:test:previous-flight:0'
    const harness = await Effect.runPromise(makeHarness({ entity: source, projectileService: true,
      playerPose: { ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(Math.sqrt(127)), PositionAxis(142.38), PositionAxis(0)),
      },
    }))
    await seedFlyingMobProjectile(harness.coordinator, projectileId,
      position(PositionAxis(0), PositionAxis(100), PositionAxis(4)), { x: 2, y: 0, z: 0 })

    await harness.run(makeDeltaTimeSecs(0.05))

    const faults = await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))
    expect(faults).toEqual([])
    const snapshot = await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema,
    ))
    const arrow = snapshot.state.projectiles.find(({ id }) => String(id) === projectileId)
    expect(arrow?.projectile.position.x).toBeGreaterThan(0)
    expect(arrow?.projectile.ageSeconds).toBe(0.05)
    expect(faults.filter((fault) => fault._tag === 'EntityWorldDataFault' && fault.source === 'ProjectileStep')).toEqual([])
  })

  it('treats an unrepresentable ranged ray as blocked at the stage boundary', async () => {
    const edge = 2 ** 53
    const sourceChunkX = Math.floor(Number.MAX_SAFE_INTEGER / 16)
    const targetChunkX = Math.floor((edge + 8) / 16)
    const loadedChunks = []
    for (let chunkX = sourceChunkX - 2; chunkX <= targetChunkX + 2; chunkX += 1) {
      for (let chunkZ = -2; chunkZ <= 2; chunkZ += 1) {
        loadedChunks.push(`${String(chunkX)},${String(chunkZ)}`)
      }
    }
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(edge + 8), PositionAxis(64), PositionAxis(0)),
    }
    const skeleton: MobEntity = {
      ...ecosystemMobAt('test:unrepresentable-ray-skeleton', SKELETON_KIND, Number.MAX_SAFE_INTEGER, 64),
      dimension: 'overworld',
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      entities: [skeleton],
      playerPose,
      loadedChunks,
      projectileService: true,
    }))

    await harness.run(makeDeltaTimeSecs(0.05))

    const projectiles = await Effect.runPromise(harness.coordinator.snapshot(
      PROJECTILE_REPLICATED_OWNER_ID,
      ProjectileServiceSnapshotSchema,
    ))
    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    const afterSkeleton = roster.state.entities.find(({ id }) => id === skeleton.id)
    expect(projectiles.state.projectiles).toStrictEqual([])
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(expect.objectContaining({
      _tag: 'EntityWorldDataFault', source: 'ProjectileLineOfSight',
      failure: expect.objectContaining({
        _tag: 'EntityWorldRaycastFailure',
        failure: expect.objectContaining({ _tag: 'BrandError', message: expect.any(String), issue: expect.any(Object) }),
      }),
    }))
    const hostileSnapshot = afterSkeleton?.behaviour
    expect(hostileSnapshot?._tag).toBe('HostileMob')
    if (hostileSnapshot?._tag !== 'HostileMob') return
    const ecosystemState = hostileSnapshot.behaviour
    expect(ecosystemState?._tag).toBe('EcosystemMob')
    if (ecosystemState?._tag !== 'EcosystemMob') return
    expect(ecosystemState.attackCooldownTicks).toBeGreaterThan(0)
  })

  it('applies saved mob projectile damage and wear to equipped player armor', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      playerPose,
      playerStorage: equippedIronHelmetStorage(),
      projectileService: true,
    }))
    const beforeVitals = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    await seedPendingMobProjectileImpact(harness.coordinator, {
      point: position(PositionAxis(1), PositionAxis(64), PositionAxis(0)),
    })

    await harness.run(makeDeltaTimeSecs(0.05))

    const afterVitals = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const storageChange = harness.lastRequest()?.changes.find(({ ownerId }) =>
      ownerId === GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    )?.state as PlayerStorage | undefined
    expect(afterVitals.state.vitals.healthPoints).toBeLessThan(beforeVitals.state.vitals.healthPoints)
    expect(await Effect.runPromise(Ref.get(harness.state.playerDamages))).toMatchObject([{
      _tag: 'HostileContact',
      kind: SKELETON_KIND,
      damage: { cause: 'projectile' },
    }])
    expect(storageChange?.equipment.slots.head?.durability?.current).toBeLessThan(165)
  })

  it.each([
    { name: 'unblocked living player', shield: false, health: 20, levitation: true },
    { name: 'shielded player', shield: true, health: 20, levitation: false },
    { name: 'dead player', shield: false, health: 0, levitation: false },
  ])('applies shulker levitation only to an unblocked living player: $name', async ({ shield, health, levitation }) => {
    const playerPose = { ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      yawRadians: -Math.PI / 2 as typeof INITIAL_PLAYER_POSE.yawRadians }
    const harness = await Effect.runPromise(makeHarness({ entity: null, playerPose, projectileService: true,
      statusEffects: true, ...(shield ? { playerStorage: storageWithShield(1) } : {}) }))
    if (shield) await Effect.runPromise(Ref.set(harness.state.shieldBlocking, {
      actor: EntityId('mx-gameplay:player-avatar'), raisedAt: SimulationTick(1),
    }))
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(15)))
    const vitals = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))
    await Effect.runPromise(harness.coordinator.commit({ expectedRevision: vitals.revision, expectedDimensions: [], changes: [{
      ownerId: GAMEPLAY_VITALS_OWNER_ID, state: { vitals: { ...vitals.state.vitals, healthPoints: EntityHealthPoints(health) } },
    }] }))
    await seedPendingMobProjectileImpact(harness.coordinator, { kind: SHULKER_KIND,
      projectileId: 'mx-gameplay:mob:shulker-bullet-guided:test:1',
      point: position(PositionAxis(1), PositionAxis(64), PositionAxis(0)) })
    await harness.run(makeDeltaTimeSecs(0.05))
    const status = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_STATUS_EFFECTS_OWNER_ID, StatusEffectStateSchema))
    expect(status.state.effects.some(({ type }) => type === 'levitation')).toBe(levitation)
    const after = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))
    expect(after.state.vitals.healthPoints).toBe(shield ? health : levitation ? 16 : health)
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toEqual([])
  })

  it('blocks a saved Blaze fireball with a ready shield and records shield wear', async () => {
    const runBlockedFireball = async (shieldDurability: number, resistant = false) => {
      const playerPose = {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
        yawRadians: -Math.PI / 2 as typeof INITIAL_PLAYER_POSE.yawRadians,
      }
      const harness = await Effect.runPromise(makeHarness({
        entity: null,
        playerPose,
        projectileService: true,
        playerStorage: storageWithShield(shieldDurability),
      }))
      await Effect.runPromise(Ref.set(harness.state.shieldBlocking, {
        actor: EntityId('mx-gameplay:player-avatar'),
        raisedAt: SimulationTick(1),
      }))
      await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(15)))
      if (resistant) {
        await Effect.runPromise(Ref.set(harness.state.damageImmunity, {
          lastDamageTick: SimulationTick(10),
          lastDamageAmount: Schema.decodeUnknownSync(DamageAmountSchema)(3),
        }))
      }
      await seedPendingMobProjectileImpact(harness.coordinator, {
        kind: BLAZE_KIND,
        point: position(PositionAxis(1), PositionAxis(64), PositionAxis(0)),
      })
      if (shieldDurability > 1) harness.rejectCommits(true)

      const exit = await Effect.runPromiseExit(
        harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)),
      )
      expect(exit._tag).toBe('Success')
      if (shieldDurability > 1) {
        await expectEntityStageExecutionFailure(harness.state, 'WorldRevisionConflict')
      }
      const storageChange = harness.lastRequest()?.changes.find(({ ownerId }) =>
        ownerId === GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      )?.state as PlayerStorage | undefined
      return {
        offhand: storageChange?.equipment.slots.offhand,
        fires: (await Effect.runPromise(Ref.get(harness.state.fireLifecycle))).burningActors ?? [],
        damages: await Effect.runPromise(Ref.get(harness.state.playerDamages)),
      }
    }

    const durable = await runBlockedFireball(336)
    const broken = await runBlockedFireball(1)
    const resistant = await runBlockedFireball(1, true)

    expect(durable.offhand?.item).toBe('shield')
    expect(durable.offhand?.durability?.current).toBeLessThan(336)
    expect(broken.offhand).toBeNull()
    expect(broken.fires).toStrictEqual([])
    expect(resistant.offhand).toBeNull()
    expect(resistant.damages).toStrictEqual([])
    expect(resistant.fires).toStrictEqual([])
  })

  it('wears an Unbreaking shield less when it blocks a projectile', async () => {
    const seeds = Array.from({ length: 10 }, (_, index) => RandomSeed(index + 1))
    const totalWear = async (unbreaking: number) => {
      const wears = await Promise.all(seeds.map(async (seed) => {
        const harness = await Effect.runPromise(makeHarness({
          entity: null,
          playerPose: {
            ...INITIAL_PLAYER_POSE,
            feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
            yawRadians: -Math.PI / 2 as typeof INITIAL_PLAYER_POSE.yawRadians,
          },
          projectileService: true,
          playerStorage: storageWithShield(336, unbreaking),
        }))
        await Effect.runPromise(Ref.set(harness.state.rollSeed, seed))
        await Effect.runPromise(Ref.set(harness.state.shieldBlocking, {
          actor: EntityId('mx-gameplay:player-avatar'),
          raisedAt: SimulationTick(1),
        }))
        await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(15)))
        await seedPendingMobProjectileImpact(harness.coordinator, {
          point: position(PositionAxis(1), PositionAxis(64), PositionAxis(0)),
        })
        await harness.run(makeDeltaTimeSecs(0.05))
        const after = await Effect.runPromise(
          harness.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
        )
        return 336 - after.state.equipment.slots.offhand!.durability!.current
      }))
      return wears.reduce((total, wear) => total + wear, 0)
    }

    expect(await totalWear(0)).toBe(3 * seeds.length)
    const enchanted = await totalWear(3)
    expect(enchanted).toBeGreaterThan(0)
    expect(enchanted).toBeLessThan(3 * seeds.length)
  })

  it.each([
    ['player', GAMEPLAY_PLAYER_OWNER_ID, 3],
    ['player storage', GAMEPLAY_PLAYER_STORAGE_OWNER_ID, 2],
    ['vitals', GAMEPLAY_VITALS_OWNER_ID, 2],
  ] as const)('rejects a saved projectile impact when the %s owner revision diverges', async (_label, ownerId, snapshotNumber) => {
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      projectileService: true,
      mismatchSnapshotAt: {
        ownerId,
        snapshotNumber,
        count: 3,
      },
    }))
    await seedPendingMobProjectileImpact(harness.coordinator, {
      point: position(PositionAxis(1), PositionAxis(64), PositionAxis(0)),
    })

    const exit = await Effect.runPromiseExit(
      harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)),
    )

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, 'WorldRevisionConflict')
    expect(harness.mismatchedSnapshots()).toBe(3)
  })

  it('rejects saved projectile casualty drops when the dropped-item revision changes', async () => {
    const pig = {
      id: EntityId('test:pig'),
      kind: EntityKind('pig'),
      feetPosition: position(PositionAxis(8), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(3),
    } as unknown as MobEntity
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      entities: [pig],
      projectileService: true,
      mismatchSnapshotAt: {
        snapshotNumber: 3,
        ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
        count: 3,
      },
    }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, RandomSeed(1)))
    await seedPendingMobProjectileImpact(harness.coordinator, { entityId: pig.id })

    const exit = await Effect.runPromiseExit(
      harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)),
    )

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, 'WorldRevisionConflict')
    expect(harness.mismatchedSnapshots()).toBe(3)
    expect(await Effect.runPromise(Ref.get(harness.state.mobDrops))).toStrictEqual([])
  })

  it('records unavailable player damage owners without committing a mob contact candidate', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: zombieAt(1, 64) }))
    const rosterBefore = await Effect.runPromise(strictRoster(harness.coordinator))
    const vitalsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const { vitalsOwnerId: omittedVitalsOwner, ...commitWithoutVitalsOwner } = harness.context.commit!
    void omittedVitalsOwner
    const context: GameplayStageContext = {
      ...harness.context,
      commit: commitWithoutVitalsOwner,
    }

    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.25)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(strictRoster(harness.coordinator))).toStrictEqual(rosterBefore)
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))).state).toStrictEqual(vitalsBefore.state)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toContainEqual(
      expect.objectContaining({ action: 'MobSimulation', reason: 'OwnerRegistrationUnavailable' }),
    )
  })

  it('records a rejected owner commit without advancing frame outputs', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: zombieAt(1, 64),
      playerPose,
      rejectCommit: true,
    }))
    const rosterBefore = await Effect.runPromise(strictRoster(harness.coordinator))
    const vitalsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const localBefore = await Effect.runPromise(Effect.all({
      damages: Ref.get(harness.state.playerDamages),
      cooldowns: Ref.get(harness.state.hostileContactCooldowns),
      lastHostileSpawnTick: Ref.get(harness.state.lastHostileSpawnTick),
      lastPassiveSpawnTick: Ref.get(harness.state.lastPassiveSpawnTick),
      passiveInitialSpawnPending: Ref.get(harness.state.passiveInitialSpawnPending),
    }))

    const exit = await Effect.runPromiseExit(
      harness.stage.run(0.25 as DeltaTimeSecs).pipe(Effect.provide(FrameServicesLayer)),
    )

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state)
    expect(harness.commits()).toBe(1)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toStrictEqual([
      GAMEPLAY_ENTITIES_OWNER_ID,
      GAMEPLAY_VITALS_OWNER_ID,
    ])
    expect(await Effect.runPromise(strictRoster(harness.coordinator))).toStrictEqual(rosterBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))).toStrictEqual(vitalsBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Effect.all({
      damages: Ref.get(harness.state.playerDamages),
      cooldowns: Ref.get(harness.state.hostileContactCooldowns),
      lastHostileSpawnTick: Ref.get(harness.state.lastHostileSpawnTick),
      lastPassiveSpawnTick: Ref.get(harness.state.lastPassiveSpawnTick),
      passiveInitialSpawnPending: Ref.get(harness.state.passiveInitialSpawnPending),
    }))).toStrictEqual(localBefore)
  })

  it('pins the fuse ignition threshold at 3 blocks, including the just-outside case', async () => {
    const boundary = await Effect.runPromise(makeHarness({ entity: creeperAt(3) }))
    await boundary.run(0 as DeltaTimeSecs)
    const lit = await Effect.runPromise(strictRoster(boundary.coordinator))
    expect(lit.state.entities[0]?.behaviour).toMatchObject({ _tag: 'Lit', burnedSecs: 0.05 })
    expect(boundary.commits()).toBe(1)

    const outside = await Effect.runPromise(makeHarness({ entity: creeperAt(3.0001) }))
    const before = await Effect.runPromise(strictRoster(outside.coordinator))
    await outside.run(0 as DeltaTimeSecs)
    const after = await Effect.runPromise(strictRoster(outside.coordinator))
    expect(after.state.entities[0]?.behaviour).toMatchObject({
      _tag: 'HostileMob',
      behaviour: { _tag: 'Dormant' },
    })
    expect(after.state.entities[0]?.feetPosition).toStrictEqual(before.state.entities[0]?.feetPosition)
    expect(outside.commits()).toBe(1)
  })

  it('runs passive and hostile spawn searches on the cadence with their distinct seed rules', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null }))
    const initialSeed = await Effect.runPromise(Ref.get(harness.state.rollSeed))
    await Effect.runPromise(harness.context.time.setTimeOfDay(InterpolationFraction(0.5)))

    await harness.run(makeDeltaTimeSecs(0))

    const passiveSeed = await Effect.runPromise(Ref.get(harness.state.rollSeed))
    const initialPending = await Effect.runPromise(Ref.get(harness.state.passiveInitialSpawnPending))
    const passiveCalls = await Effect.runPromise(harness.store.calls)
    expect(passiveSeed).not.toBe(initialSeed)
    expect(initialPending).toBe(false)
    expect(passiveCalls.peeks).toBeGreaterThan(0)

    await Effect.runPromise(harness.context.time.setTimeOfDay(InterpolationFraction(0.9)))
    await Effect.runPromise(Ref.set(harness.state.tickCount, HOSTILE_SPAWN_INTERVAL_TICKS - 1))
    await harness.run(makeDeltaTimeSecs(0))

    expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).not.toBe(passiveSeed)
    expect(await Effect.runPromise(Ref.get(harness.state.lastHostileSpawnTick))).toBe(HOSTILE_SPAWN_INTERVAL_TICKS)
  })

  it('records host light-read failures from hostile and passive spawn searches', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const spawnFloor = Array.from({ length: 16 * 16 }, (_, index) => {
      const x = 16 + index % 16
      const z = Math.floor(index / 16)
      return [blockPosition(BlockAxis(x), BlockAxis(63), BlockAxis(z)), STONE] as const
    })

    await Promise.all([
      { timeOfDay: 0.9, tickCount: HOSTILE_SPAWN_INTERVAL_TICKS - 1 },
      { timeOfDay: 0.5, tickCount: 0 },
    ].map(async ({ timeOfDay, tickCount }) => {
      const harness = await Effect.runPromise(makeHarness({
        entity: null,
        playerPose,
        blocks: spawnFloor,
        loadedChunks: ['1,0'],
      }))
      await Effect.runPromise(harness.context.time.setTimeOfDay(InterpolationFraction(timeOfDay)))
      await Effect.runPromise(Ref.set(harness.state.tickCount, tickCount))
      const context: GameplayStageContext = {
        ...harness.context,
        store: {
          ...harness.context.store,
          getLight: () => Effect.fail(new LightQueueUnderflowError({ index: 0 })),
        },
      }

      await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.02)).pipe(
        Effect.provide(FrameServicesLayer),
      ))

      expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(expect.objectContaining({
        _tag: 'WorldDataFailure',
        source: 'MobSpawnSearch',
        operation: 'ReadLight',
        reason: expect.objectContaining({ _tag: 'LightQueueUnderflowError', index: 0 }),
      }))
    }))
  })

  it('records passive spawn world faults and advances its cadence without retrying early', async () => {
    const loadedChunks = Array.from({ length: 7 * 7 }, (_, index) => {
      const cx = Math.floor(index / 7) - 3
      const cz = index % 7 - 3
      return `${cx},${cz}`
    })
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      loadedChunks,
      shortChunkBuffer: true,
    }))
    await Effect.runPromise(harness.state.survivalHunger.setDifficulty('peaceful'))
    await Effect.runPromise(harness.context.time.setTimeOfDay(InterpolationFraction(0.5)))
    const seedBefore = await Effect.runPromise(Ref.get(harness.state.rollSeed))

    const exit = await Effect.runPromiseExit(
      harness.stage.run(makeDeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)),
    )
    const faults = await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))
    const spawnFault = faults.find((fault) => fault._tag === 'EntityWorldDataFault')

    expect(exit._tag).toBe('Success')
    expect(spawnFault).toBeDefined()
    if (spawnFault === undefined || spawnFault._tag !== 'EntityWorldDataFault' ||
      spawnFault.failure._tag !== 'EntityWorldCorruptBuffer') {
      throw new Error('passive spawn search did not record a corrupt world cell')
    }
    expect(spawnFault.source).toBe('MobSpawnSearch')
    expect(spawnFault.target).toStrictEqual({ _tag: 'Cell', cell: spawnFault.failure.cell })
    expect(spawnFault.failure.length).toBe(1)
    expect(await Effect.runPromise(Ref.get(harness.state.rollSeed))).not.toBe(seedBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.passiveInitialSpawnPending))).toBe(false)
    expect(await Effect.runPromise(Ref.get(harness.state.lastPassiveSpawnTick))).toBe(1)

    await harness.run(makeDeltaTimeSecs(0))

    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.lastPassiveSpawnTick))).toBe(1)
  })

  it('commits casualty drops, XP orbs, and a passive spawn in the same simulation tick', async () => {
    const centre = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
    const creeper: MobEntity = {
      ...creeperAt(0, 64),
      behaviour: { _tag: 'Lit', burnedSecs: 1.49 },
    }
    const zombie: MobEntity = {
      ...zombieAt(1, 64),
      healthPoints: EntityHealthPoints(1),
      killCredit: 'player',
      lastHitTick: SimulationTick(0),
    }
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      entities: [creeper, zombie],
      playerPose,
      block: { position: centre, id: STONE },
    }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 3))
    await Effect.runPromise(harness.context.time.setTimeOfDay(InterpolationFraction(0.5)))
    await Effect.runPromise(requestMobSpawn(harness.state, {
      candidate: {
        groundBlock: STONE,
        footBlock: AIR_BLOCK_ID,
        headBlock: AIR_BLOCK_ID,
        blockLight: 0,
        skyLight: SkyLightLevel(0),
        biome: 'PLAINS',
        timeOfDay: 0.5,
        distanceToPlayerBlocksXZ: 30,
      },
      kind: COW_KIND,
      feetPosition: position(PositionAxis(30), PositionAxis(64), PositionAxis(0)),
    }))

    await harness.run(makeDeltaTimeSecs(0.02))

    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    const experienceOrbs = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))
    const outputs = await Effect.runPromise(Effect.all({
      drops: Ref.get(harness.state.mobDrops),
      lastPassiveSpawnTick: Ref.get(harness.state.lastPassiveSpawnTick),
      passiveInitialSpawnPending: Ref.get(harness.state.passiveInitialSpawnPending),
    }))
    expect(harness.commits()).toBe(2)
    expect(roster.state.entities.some(({ kind }) =>
      kind === 'cow' || kind === 'pig' || kind === 'sheep' || kind === 'chicken',
    )).toBe(true)
    expect(roster.state.entities.some(({ id }) => id === zombie.id)).toBe(false)
    expect(outputs.drops).toMatchObject([{ item: 'rotten_flesh', count: 1 }])
    expect(experienceOrbs.state.orbs.map(({ value, count }) => [Number(value), count ?? 1]))
      .toStrictEqual([[3, 1], [1, 2]])
    expect(outputs.lastPassiveSpawnTick).toBe(1)
    expect(outputs.passiveInitialSpawnPending).toBe(false)
  })

  it.each([
    { kind: WITCH_KIND, item: 'redstone_dust' },
    { kind: EntityKind('zombie_villager'), item: 'rotten_flesh' },
    { kind: EntityKind('drowned'), item: 'rotten_flesh' },
    { kind: GHAST_KIND, item: 'gunpowder' },
  ])('commits drops and experience for a defeated $kind', async ({ kind, item }) => {
    const creeper: MobEntity = { ...creeperAt(0, 64), behaviour: { _tag: 'Lit', burnedSecs: 1.49 } }
    const victim: MobEntity = {
      ...ecosystemMobAt('test:reward-victim', kind, 1, 64),
      healthPoints: EntityHealthPoints(1),
      killCredit: 'player',
      lastHitTick: SimulationTick(0),
    }
    const harness = await Effect.runPromise(makeHarness({ entity: null, entities: [creeper, victim] }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 3))
    await harness.run(makeDeltaTimeSecs(0.02))
    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    const drops = await Effect.runPromise(Ref.get(harness.state.mobDrops))
    const xp = await Effect.runPromise(harness.coordinator.snapshot(GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID, ExperienceOrbOwnerSnapshotSchema))
    expect(roster.state.entities.some(({ id }) => id === victim.id)).toBe(false)
    expect(drops).toContainEqual(expect.objectContaining({ item, count: expect.any(Number) }))
    expect(xp.state.orbs.reduce((total, orb) => total + Number(orb.value) * (orb.count ?? 1), 0)).toBe(5)
  })


  it('feeds a variable casualty XP roll into the same-tick hostile spawn seed', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const detonatingCreeper: MobEntity = {
      ...creeperAt(0, 64),
      behaviour: { _tag: 'Lit', burnedSecs: 1.49 },
    }
    const bee = {
      ...beeAt(3, 64, 1),
      killCredit: 'player' as const,
      lastHitTick: SimulationTick(0),
    }
    const deadSearchLightPositions: Array<string> = []
    const livingSearchLightPositions: Array<string> = []
    const spawnFloor = Array.from({ length: 16 * 16 }, (_, index) => {
      const x = 16 + index % 16
      const z = Math.floor(index / 16)
      return [blockPosition(BlockAxis(x), BlockAxis(63), BlockAxis(z)), STONE] as const
    })
    const creditedDeath = await Effect.runPromise(makeHarness({
      entity: null,
      entities: [detonatingCreeper, bee],
      playerPose,
      blocks: spawnFloor,
      loadedChunks: ['1,0'],
      onLightRead: ({ x, y, z }) => deadSearchLightPositions.push(`${String(x)},${String(y)},${String(z)}`),
    }))
    const survivingBee = await Effect.runPromise(makeHarness({
      entity: null,
      entities: [detonatingCreeper, { ...bee, healthPoints: EntityHealthPoints(20) }],
      playerPose,
      blocks: spawnFloor,
      loadedChunks: ['1,0'],
      onLightRead: ({ x, y, z }) => livingSearchLightPositions.push(`${String(x)},${String(y)},${String(z)}`),
    }))
    const initialRoster = await Effect.runPromise(strictRoster(creditedDeath.coordinator))
    const expectedHostileSearchPosition = (seed: number): string => {
      const rotation = nextRoll(seed).roll
      const firstRadius = MIN_SPAWN_DISTANCE_BLOCKS + SPAWN_RING_RADIUS_INSET_BLOCKS
      const angle = rotation / SPAWN_RING_ANGLES * 2 * Math.PI
      const x = Math.floor(playerPose.feetPosition.x + firstRadius * Math.cos(angle))
      const z = Math.floor(playerPose.feetPosition.z + firstRadius * Math.sin(angle))
      return `${String(x)},64,${String(z)}`
    }
    const expectedSeedFlowFor = (frameSeed: number) => {
      const sweep = planMobRosterSweep(initialRoster.state, {
        target: playerPose.feetPosition,
        simulationTick: SimulationTick(1),
        endermanGaze: { target: EntityId('mx-gameplay:player-avatar'), looking: new Set(), visible: new Set() },
        dt: makeDeltaTimeSecs(0.02),
      }, RandomSeed(frameSeed))
      const blast = planMobBlastRoster(
        sweep.roster,
        sweep.blasts,
        SimulationTick(HOSTILE_SPAWN_INTERVAL_TICKS),
      )
      const drops = rollCasualtyDrops(blast.casualties, sweep.seed)
      const experienceRoll = nextRoll(drops.seed)
      return {
        frameSeed,
        casualties: blast.casualties,
        experienceRoll,
        expectedSearchPosition: expectedHostileSearchPosition(experienceRoll.seed),
        searchPositionWithoutExperienceRoll: expectedHostileSearchPosition(drops.seed),
      }
    }
    let seedFixture: ReturnType<typeof expectedSeedFlowFor> | undefined
    for (let frameSeed = 3; frameSeed < 131; frameSeed += 1) {
      const candidate = expectedSeedFlowFor(frameSeed)
      if (
        candidate.casualties.length === 1 && candidate.casualties[0]?.id === bee.id &&
        candidate.expectedSearchPosition !== candidate.searchPositionWithoutExperienceRoll
      ) {
        seedFixture = candidate
        break
      }
    }
    expect(seedFixture).toBeDefined()
    if (seedFixture === undefined) return
    const {
      frameSeed,
      casualties,
      experienceRoll: expectedExperienceRoll,
      expectedSearchPosition,
      searchPositionWithoutExperienceRoll,
    } = seedFixture
    expect(casualties.map(({ id }) => id)).toStrictEqual([bee.id])
    const runHostileSearchTick = async (harness: typeof creditedDeath) => {
      await Effect.runPromise(Ref.set(harness.state.rollSeed, frameSeed))
      await Effect.runPromise(harness.context.time.setTimeOfDay(InterpolationFraction(0.9)))
      await Effect.runPromise(Ref.set(harness.state.tickCount, HOSTILE_SPAWN_INTERVAL_TICKS - 1))
      await harness.run(makeDeltaTimeSecs(0.02))
    }
    await runHostileSearchTick(creditedDeath)
    await runHostileSearchTick(survivingBee)

    const deadRoster = await Effect.runPromise(strictRoster(creditedDeath.coordinator))
    const livingRoster = await Effect.runPromise(strictRoster(survivingBee.coordinator))
    const deadOrbs = await Effect.runPromise(creditedDeath.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))
    const livingOrbs = await Effect.runPromise(survivingBee.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))
    const outputs = await Effect.runPromise(Effect.all({
      deadSeed: Ref.get(creditedDeath.state.rollSeed),
      livingSeed: Ref.get(survivingBee.state.rollSeed),
      deadHostileTick: Ref.get(creditedDeath.state.lastHostileSpawnTick),
      livingHostileTick: Ref.get(survivingBee.state.lastHostileSpawnTick),
    }))
    const deadSearchCalls = await Effect.runPromise(creditedDeath.store.calls)
    const livingSearchCalls = await Effect.runPromise(survivingBee.store.calls)

    expect(deadOrbs.state.orbs.reduce((total, { value, count }) => total + Number(value) * (count ?? 1), 0)).toBe(
      1 + Math.floor(expectedExperienceRoll.roll * 3),
    )
    expect(livingOrbs.state.orbs).toStrictEqual([])
    expect(outputs.deadSeed).toBe(nextRoll(outputs.livingSeed).seed)
    expect(outputs.deadHostileTick).toBe(HOSTILE_SPAWN_INTERVAL_TICKS)
    expect(outputs.livingHostileTick).toBe(HOSTILE_SPAWN_INTERVAL_TICKS)
    expect(deadSearchCalls.peeks).toBeGreaterThan(0)
    expect(livingSearchCalls.peeks).toBeGreaterThan(0)
    expect(deadSearchLightPositions[0]).toBe(expectedSearchPosition)
    expect(deadSearchLightPositions[0]).not.toBe(searchPositionWithoutExperienceRoll)
    expect(livingSearchLightPositions[0]).toBeDefined()
    expect(deadRoster.state.entities.some(({ id }) => id === bee.id)).toBe(false)
    expect(livingRoster.state.entities.some(({ id }) => id === bee.id)).toBe(true)
  })

  it('merges an offered spawn ahead of the cadence search and drains the offered attempt', async () => {
    const ground: Array<readonly [ReturnType<typeof blockPosition>, BlockId]> = []
    const loadedChunks = new Set<string>()
    // The stage advances the seed as it sweeps the roster; floor the full 24-to-40
    // band so the search result does not depend on the cursor's resulting angle.
    for (let x = -48; x <= 47; x += 1) {
      for (let z = -48; z <= 47; z += 1) {
        ground.push([blockPosition(BlockAxis(x), BlockAxis(63), BlockAxis(z)), STONE])
      }
    }
    for (let chunkX = -3; chunkX <= 2; chunkX += 1) {
      for (let chunkZ = -3; chunkZ <= 2; chunkZ += 1) {
        loadedChunks.add(`${String(chunkX)},${String(chunkZ)}`)
      }
    }
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      playerPose,
      blocks: ground,
      loadedChunks: [...loadedChunks],
    }))
    const offered = {
      candidate: {
        groundBlock: STONE,
        footBlock: AIR_BLOCK_ID,
        headBlock: AIR_BLOCK_ID,
        blockLight: 0,
        skyLight: SkyLightLevel(0),
        biome: 'PLAINS' as const,
        timeOfDay: 0.9,
        distanceToPlayerBlocksXZ: 30,
      },
      kind: CREEPER_KIND,
      feetPosition: position(PositionAxis(30), PositionAxis(64), PositionAxis(0)),
    }
    await Effect.runPromise(harness.context.time.setTimeOfDay(InterpolationFraction(0.9)))
    await Effect.runPromise(requestMobSpawn(harness.state, offered))

    await Effect.runPromise(Ref.set(harness.state.tickCount, HOSTILE_SPAWN_INTERVAL_TICKS - 1))
    await harness.run(makeDeltaTimeSecs(0))

    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(roster.state.entities).toHaveLength(2)
    expect(roster.state.entities[0]?.feetPosition).toStrictEqual(offered.feetPosition)
    expect(await Effect.runPromise(Ref.get(harness.state.spawnAttempts))).toStrictEqual([])
    expect(harness.commits()).toBe(1)
  })

  it('records an exhausted offered spawn and keeps it queued for retry', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null }))
    const rosterBefore = await Effect.runPromise(strictRoster(harness.coordinator))
    await Effect.runPromise(harness.coordinator.commit({
      expectedRevision: rosterBefore.revision,
      expectedDimensions: [],
      changes: [{
        ownerId: GAMEPLAY_ENTITIES_OWNER_ID,
        state: { ...rosterBefore.state, nextSerial: EntitySerial(Number.MAX_SAFE_INTEGER) },
      }],
    }))
    const exhaustedRoster = await Effect.runPromise(strictRoster(harness.coordinator))
    const offered = {
      candidate: {
        groundBlock: STONE,
        footBlock: AIR_BLOCK_ID,
        headBlock: AIR_BLOCK_ID,
        blockLight: 0,
        skyLight: SkyLightLevel(0),
        biome: 'PLAINS' as const,
        timeOfDay: 0.9,
        distanceToPlayerBlocksXZ: 30,
      },
      kind: CREEPER_KIND,
      feetPosition: position(PositionAxis(30), PositionAxis(64), PositionAxis(0)),
    }
    await Effect.runPromise(requestMobSpawn(harness.state, offered))

    const exit = await Effect.runPromiseExit(
      harness.stage.run(makeDeltaTimeSecs(0)).pipe(Effect.provide(FrameServicesLayer)),
    )

    expect(exit._tag).toBe('Success')
    await expectEntityStagePlanBuildFailure(harness.state, { _tag: 'EntitySerialExhausted' })
    expect(harness.commits()).toBe(1)
    expect(await Effect.runPromise(strictRoster(harness.coordinator))).toStrictEqual(exhaustedRoster)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(exhaustedRoster.revision)
    expect(await Effect.runPromise(Ref.get(harness.state.spawnAttempts))).toStrictEqual([offered])
    expect(await Effect.runPromise(Ref.get(harness.state.lastHostileSpawnTick))).toBe(0)
    const failuresBeforeRetry = await Effect.runPromise(Ref.get(harness.state.operationFailures))
    await harness.run(makeDeltaTimeSecs(0))
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toStrictEqual(failuresBeforeRetry)
    expect(await Effect.runPromise(Ref.get(harness.state.spawnAttempts))).toStrictEqual([offered])
    expect(await Effect.runPromise(strictRoster(harness.coordinator))).toStrictEqual(exhaustedRoster)

    await Effect.runPromise(harness.coordinator.commit({
      expectedRevision: exhaustedRoster.revision,
      expectedDimensions: [],
      changes: [{
        ownerId: GAMEPLAY_ENTITIES_OWNER_ID,
        state: { ...exhaustedRoster.state, nextSerial: EntitySerial(0) },
      }],
    }))
    await harness.run(makeDeltaTimeSecs(0))
    expect(await Effect.runPromise(Ref.get(harness.state.spawnAttempts))).toStrictEqual([])
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.entities).toMatchObject([{
      kind: CREEPER_KIND, feetPosition: offered.feetPosition,
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toStrictEqual(failuresBeforeRetry)
    const recoveredRoster = await Effect.runPromise(strictRoster(harness.coordinator))
    await Effect.runPromise(harness.coordinator.commit({
      expectedRevision: recoveredRoster.revision,
      expectedDimensions: [],
      changes: [{
        ownerId: GAMEPLAY_ENTITIES_OWNER_ID,
        state: { ...recoveredRoster.state, nextSerial: EntitySerial(Number.MAX_SAFE_INTEGER) },
      }],
    }))
    await Effect.runPromise(requestMobSpawn(harness.state, offered))
    await harness.run(makeDeltaTimeSecs(0))
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toStrictEqual([
      ...failuresBeforeRetry,
      { _tag: 'Failed', operation: 'PlanBuild', subject: 'Entities', error: { _tag: 'EntitySerialExhausted' } },
    ])
    expect(await Effect.runPromise(Ref.get(harness.state.spawnAttempts))).toStrictEqual([offered])
  })

  it('skips an invalid-position mob while preserving the rest of the entities tick', async () => {
    const outsideSafeInteger = Number.MAX_SAFE_INTEGER + 1
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(outsideSafeInteger), PositionAxis(64), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: {
        ...creeperAt(outsideSafeInteger, 64),
        behaviour: { _tag: 'Lit', burnedSecs: 1.49 },
      },
      playerPose,
    }))
    const rosterBefore = await Effect.runPromise(strictRoster(harness.coordinator))
    const vitalsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))

    await harness.run(makeDeltaTimeSecs(0.02))

    const rosterAfter = await Effect.runPromise(strictRoster(harness.coordinator))
    const vitalsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const damages = await Effect.runPromise(Ref.get(harness.state.playerDamages))
    expect(harness.commits()).toBe(0)
    expect(rosterAfter.state.entities).toStrictEqual(rosterBefore.state.entities)
    expect(vitalsAfter.state.vitals.healthPoints).toBe(vitalsBefore.state.vitals.healthPoints)
    expect(damages).toStrictEqual([])
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(
      expect.objectContaining({ _tag: 'MobMovementExecutionFault', entityId: EntityId('test:creeper') }),
    )
    expect(harness.lastRequest()?.blockWrite).toBeUndefined()
    expect((await Effect.runPromise(harness.store.calls)).reads).toBe(0)
  })

  it('requeues the lower destination after a falling block moves', async () => {
    const target = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
    const source = blockPosition(BlockAxis(0), BlockAxis(65), BlockAxis(0))
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      block: { position: source, id: SAND },
    }))
    await Effect.runPromise(Ref.update(harness.state.fallingBlocks, (queue) =>
      disturb(queue, [blockPositionKeyOf(target)]),
    ))

    await harness.run(makeDeltaTimeSecs(0))

    expect(await Effect.runPromise(harness.store.blockAt(target))).toBe(SAND)
    expect(await Effect.runPromise(harness.store.api.getBlock(source))).toStrictEqual({
      _tag: 'Block',
      block: AIR_BLOCK_ID,
    })
    expect([...((await Effect.runPromise(Ref.get(harness.state.fallingBlocks))).pending)]).toStrictEqual([
      blockPositionKeyOf(blockPosition(BlockAxis(0), BlockAxis(63), BlockAxis(0))),
      blockPositionKeyOf(source),
    ])
  })

  it('records a typed world-data failure when a falling-block source write fails', async () => {
    const target = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
    const source = blockPosition(BlockAxis(0), BlockAxis(65), BlockAxis(0))
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      block: { position: source, id: SAND },
    }))
    await Effect.runPromise(Ref.update(harness.state.fallingBlocks, (queue) =>
      disturb(queue, [blockPositionKeyOf(target)]),
    ))
    const failure = new LightQueueUnderflowError({ index: 0 })
    const context: GameplayStageContext = {
      ...harness.context,
      store: {
        ...harness.context.store,
        setBlock: () => Effect.fail(failure),
      },
    }

    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(await Effect.runPromise(harness.store.blockAt(source))).toBe(SAND)
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(expect.objectContaining({
      _tag: 'WorldDataFailure',
      source: 'FallingBlock',
      operation: 'WriteBlock',
      position: source,
      reason: expect.objectContaining({ _tag: 'LightQueueUnderflowError', index: 0 }),
    }))
  })

  it('records an unregistered falling-block source and retries that column after a successful tick', async () => {
    const target = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
    const source = blockPosition(BlockAxis(0), BlockAxis(65), BlockAxis(0))
    const unknownBlock = BlockId(65_535)
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      blocks: [[source, SAND]],
    }))
    await Effect.runPromise(injectRawBlockId(harness.context.store, source, unknownBlock))
    await Effect.runPromise(Ref.update(harness.state.fallingBlocks, (queue) =>
      disturb(queue, [blockPositionKeyOf(target)]),
    ))

    const exit = await Effect.runPromiseExit(harness.stage.run(makeDeltaTimeSecs(0)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(exit._tag).toBe('Success')
    expect(await Effect.runPromise(harness.store.blockAt(source))).toBe(unknownBlock)
    expect([...((await Effect.runPromise(Ref.get(harness.state.fallingBlocks))).pending)]).toContain(
      blockPositionKeyOf(target),
    )
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(
      expect.objectContaining({
        _tag: 'EntityWorldDataFault',
        source: 'FallingBlock',
        target: { _tag: 'Cell', cell: source },
        failure: { _tag: 'EntityWorldUnregisteredBlockId', cell: source, blockId: unknownBlock },
      }),
    )
  })
  it('records a rejected combined blast commit without advancing entity, block, revision, or output state', async () => {
    const centre = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
    const harness = await Effect.runPromise(makeHarness({
      entity: { ...creeperAt(0, 64), behaviour: { _tag: 'Lit', burnedSecs: 1.49 } },
      block: { position: centre, id: STONE },
      rejectCommit: true,
    }))
    const ownerBefore = await Effect.runPromise(strictRoster(harness.coordinator))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const playerBefore = await Effect.runPromise(
      harness.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema),
    )
    const localBefore = await Effect.runPromise(Effect.all({
      seed: Ref.get(harness.state.rollSeed),
      damages: Ref.get(harness.state.playerDamages),
      drops: Ref.get(harness.state.mobDrops),
      experience: Ref.get(harness.state.mobExperience),
      cooldowns: Ref.get(harness.state.hostileContactCooldowns),
      attempts: Ref.get(harness.state.spawnAttempts),
    }))

    const exit = await Effect.runPromiseExit(
      harness.stage.run(0.02 as DeltaTimeSecs).pipe(Effect.provide(FrameServicesLayer)),
    )
    const ownerAfter = await Effect.runPromise(strictRoster(harness.coordinator))
    const revisionAfter = await Effect.runPromise(harness.coordinator.revision)
    const playerAfter = await Effect.runPromise(
      harness.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema),
    )
    const localAfter = await Effect.runPromise(Effect.all({
      seed: Ref.get(harness.state.rollSeed),
      damages: Ref.get(harness.state.playerDamages),
      drops: Ref.get(harness.state.mobDrops),
      experience: Ref.get(harness.state.mobExperience),
      cooldowns: Ref.get(harness.state.hostileContactCooldowns),
      attempts: Ref.get(harness.state.spawnAttempts),
    }))

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state)
    expect(harness.commits()).toBe(1)
    expect(harness.lastRequest()?.blockWrite?.edits.length).toBeGreaterThan(0)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toContain(GAMEPLAY_ENTITIES_OWNER_ID)
    expect(ownerAfter).toStrictEqual(ownerBefore)
    expect(playerAfter.state).toStrictEqual(playerBefore.state)
    expect(revisionAfter).toBe(revisionBefore)
    expect(await Effect.runPromise(harness.store.blockAt(centre))).toBe(STONE)
    expect(localAfter).toStrictEqual(localBefore)
  })

  it('reads TNT explosion air and blocks across the full ray reach', async () => {
    const stone = blockPosition(BlockAxis(9), BlockAxis(64), BlockAxis(8))
    const bedrock = blockPosition(BlockAxis(10), BlockAxis(64), BlockAxis(8))
    const distant = blockPosition(BlockAxis(14), BlockAxis(64), BlockAxis(8))
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      blocks: [[stone, STONE], [bedrock, Option.getOrThrow(blockIdOf('bedrock'))], [distant, STONE]],
      tnt: {
        tnts: [{
          id: EntityId('test:tnt-reader'),
          dimension: INITIAL_DIMENSION,
          center: { x: 8, y: 64, z: 8 },
          state: { kind: 'primed', remainingFuseSecs: 0.01 },
        }],
      },
    }))
    const service = harness.context.commit?.tntService
    if (service === undefined) throw new Error('missing TNT service')
    const advance = service.advance
    const reads: unknown[] = []
    vi.spyOn(service, 'advance').mockImplementation((request) => {
      reads.push(
        request.blocks({ x: 8, y: 64, z: 8 }),
        request.blocks(stone),
        request.blocks(bedrock),
        request.blocks(distant),
        request.blocks({ x: 0, y: 64, z: 8 }),
      )
      return advance(request)
    })

    await harness.run(0.05 as DeltaTimeSecs)

    expect(reads).toStrictEqual([
      { kind: 'air' },
      { kind: 'block', resistance: 6, destructible: true },
      { kind: 'block', resistance: 3_600_000, destructible: false },
      { kind: 'block', resistance: 6, destructible: true },
      undefined,
    ])
    expect(harness.tntCommits()).toBe(1)
  })

  it('allows TNT rays to destroy dirt five cells from the center', async () => {
    const target = blockPosition(BlockAxis(8), BlockAxis(59), BlockAxis(8))
    const dirt = Option.getOrThrow(blockIdOf('dirt'))
    const destroyed = await Promise.all(Array.from({ length: 8 }, async (_, index) => {
      const seed = index + 1
      const harness = await Effect.runPromise(makeHarness({
        entity: null,
        block: { position: target, id: dirt },
        tnt: {
          tnts: [{
            id: EntityId('test:tnt-reach'),
            dimension: INITIAL_DIMENSION,
            center: { x: 8.5, y: 64.0625, z: 8.5 },
            state: { kind: 'primed', remainingFuseSecs: 0.01 },
          }],
        },
      }))
      await Effect.runPromise(Ref.set(harness.state.rollSeed, seed))
      await harness.run(0.05 as DeltaTimeSecs)
      expect(harness.tntCommits()).toBe(1)
      return await Effect.runPromise(harness.store.blockAt(target)) === undefined
    }))
    expect(destroyed.filter(Boolean)).not.toHaveLength(0)
  })

  it('detonates registered TNT through one service commit with entity, player, and block candidates', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 5 }), async (fuseTicks) => {
        const centre = blockPosition(BlockAxis(0), BlockAxis(63), BlockAxis(0))
        const tntId = EntityId('test:tnt')
        const harness = await Effect.runPromise(makeHarness({
          entity: creeperAt(0, 64),
          block: { position: centre, id: STONE },
          tnt: {
            tnts: [{
              id: tntId,
              dimension: INITIAL_DIMENSION,
              center: { x: 0, y: 64, z: 0 },
              state: { kind: 'primed', remainingFuseSecs: fuseTicks / 100 },
            }],
          },
        }))
        const tntBefore = await Effect.runPromise(
          harness.coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema),
        )
        const entityBefore = await Effect.runPromise(strictRoster(harness.coordinator))
        const vitalsBefore = await Effect.runPromise(
          harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
        )
        const revisionBefore = await Effect.runPromise(harness.coordinator.revision)

        await harness.run(0.05 as DeltaTimeSecs)

        const tntAfter = await Effect.runPromise(
          harness.coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema),
        )
        const entityAfter = await Effect.runPromise(strictRoster(harness.coordinator))
        const vitalsAfter = await Effect.runPromise(
          harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
        )
        const decodedTnt = Schema.decodeUnknownSync(TntServiceSnapshotSchema)(tntAfter.state)
        const decodedEntity = Schema.decodeUnknownSync(GameplayEntityRosterSchema)(entityAfter.state)
        const revisionAfter = await Effect.runPromise(harness.coordinator.revision)
        const outputs = await Effect.runPromise(Effect.all({
          damages: Ref.get(harness.state.playerDamages),
          drops: Ref.get(harness.state.mobDrops),
          experience: Ref.get(harness.state.mobExperience),
        }))

        expect(harness.commits()).toBe(0)
        expect(harness.tntCommits()).toBe(1)
        expect(revisionAfter).toBe(revisionBefore + 1)
        expect(decodedTnt.tnts[0]?.state).toStrictEqual({ kind: 'detonated' })
        expect(decodedEntity.entities).toStrictEqual([])
        expect(vitalsAfter.state.vitals.healthPoints).toBeLessThan(vitalsBefore.state.vitals.healthPoints)
        expect(await Effect.runPromise(harness.store.blockAt(centre))).toBeUndefined()
        expect(outputs.damages).toHaveLength(1)
        expect(Schema.decodeUnknownSync(GameplayEntityRosterSchema)(entityBefore.state).entities).toHaveLength(1)
        expect(Schema.decodeUnknownSync(TntServiceSnapshotSchema)(tntBefore.state).tnts[0]?.state.kind).toBe('primed')
      }),
      { numRuns: 8 },
    )
  })

  it('rolls player-triggered TNT cow experience from the frame seed and replays it', async () => {
    const tntId = EntityId('test:tnt-cow-xp')
    const cowId = EntityId('test:cow-xp')
    const run = async () => {
      const harness = await Effect.runPromise(makeHarness({
        entity: null,
        entities: [{
          id: cowId,
          kind: COW_KIND,
          feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
          healthPoints: EntityHealthPoints(1),
          behaviour: initialBehaviourOfKind(COW_KIND),
        }],
        block: { position: blockPosition(BlockAxis(0), BlockAxis(63), BlockAxis(0)), id: STONE },
        tntSources: { sources: [{ tntId, killCredit: 'player-triggered-tnt' }] },
        tnt: {
          tnts: [{
            id: tntId,
          dimension: INITIAL_DIMENSION,
            center: { x: 0, y: 64, z: 0 },
            state: { kind: 'primed', remainingFuseSecs: 0.01 },
          }],
        },
      }))
      await Effect.runPromise(Ref.set(harness.state.rollSeed, 133))
      await harness.run(0.05 as DeltaTimeSecs)
      const tntAfter = await Effect.runPromise(harness.coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema))
      const rosterAfter = await Effect.runPromise(strictRoster(harness.coordinator))
      expect(tntAfter.state.tnts[0]?.state.kind).toBe('detonated')
      expect(rosterAfter.state.entities.some(({ id }) => id === cowId)).toBe(false)
      const { drops, experienceOrbs, seed } = await Effect.runPromise(Effect.all({
        drops: Ref.get(harness.state.mobDrops),
        experienceOrbs: harness.coordinator.snapshot(
          GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
          ExperienceOrbOwnerSnapshotSchema,
        ),
        seed: Ref.get(harness.state.rollSeed),
      }))
      return { drops, experience: experienceOrbs.state.orbs.map(({ value }) => Number(value)), seed }
    }

    const first = await run()
    const replay = await run()
    expect(first.drops).toContainEqual(expect.objectContaining({
      source: cowId,
      kind: COW_KIND,
      item: 'beef',
    }))
    expect(first.experience).toStrictEqual([3])
    expect(replay).toStrictEqual(first)
    expect(first.seed).not.toBe(133)
  })

  it('wears equipped armor in the same owner revision as TNT blast damage', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      playerPose,
      playerStorage: equippedIronHelmetStorage(),
      tnt: {
        tnts: [{
          id: EntityId('test:tnt-armor-wear'),
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0 },
        }],
      },
    }))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)

    await harness.run(makeDeltaTimeSecs(0.05))

    const storageAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    expect(harness.tntCommits()).toBe(1)
    expect(storageAfter.revision).toBe(revisionBefore + 1)
    expect(storageAfter.state.equipment.slots.head?.durability?.current).toBeLessThan(
      storageBefore.state.equipment.slots.head?.durability?.current ?? Number.MAX_SAFE_INTEGER,
    )
  })

  it('breaks the final helmet point and applies a TNT blast with z-only knockback', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(63.1), PositionAxis(2)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      playerPose,
      playerStorage: nearlyBrokenIronHelmetStorage(),
      tnt: {
        tnts: [{
          id: EntityId('test:tnt-z-knockback'),
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0 },
        }],
      },
    }))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const vitalsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))

    await harness.run(makeDeltaTimeSecs(0.05))

    const playerAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_OWNER_ID,
      PlayerServiceSnapshotSchema,
    ))
    const storageAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const vitalsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    expect(harness.tntCommits()).toBe(1)
    expect(playerAfter.state.pose.feetPosition).toMatchObject({ x: 0, y: 63.1 })
    expect(playerAfter.state.pose.feetPosition.z).toBeGreaterThan(2)
    expect(storageBefore.state.equipment.slots.head?.durability?.current).toBe(1)
    expect(storageAfter.state.equipment.slots.head).toBeNull()
    expect(vitalsAfter.state.vitals.healthPoints).toBeLessThan(vitalsBefore.state.vitals.healthPoints)
  })

  it('keeps a player at the blast center and preserves depleted vitals', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(63.1), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      playerPose,
      vitals: { ...SPAWN_VITALS, healthPoints: EntityHealthPoints(0) },
      tnt: {
        tnts: [{
          id: EntityId('test:tnt-centered-on-depleted-player'),
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0 },
        }],
      },
    }))
    const playerBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_OWNER_ID,
      PlayerServiceSnapshotSchema,
    ))
    const vitalsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))

    await harness.run(makeDeltaTimeSecs(0.05))

    const playerAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_OWNER_ID,
      PlayerServiceSnapshotSchema,
    ))
    const vitalsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const damages = await Effect.runPromise(Ref.get(harness.state.playerDamages))
    expect(harness.tntCommits()).toBe(1)
    expect(playerAfter.state).toStrictEqual(playerBefore.state)
    expect(vitalsAfter.state).toStrictEqual(vitalsBefore.state)
    expect(damages).toMatchObject([{
      _tag: 'Explosion',
      damage: { cause: 'explosion' },
    }])
    expect(damages[0]?.damage.amount).toBeGreaterThan(0)
  })

  it('sets off a row of TNT one blast at a time', async () => {
    const cellAt = (x: number) => blockPosition(BlockAxis(x), BlockAxis(64), BlockAxis(8))
    const tnt = Option.getOrThrow(blockIdOf('tnt'))
    const firstId = EntityId('test:tnt-row')
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      blocks: [[cellAt(7), tnt], [cellAt(11), tnt], [cellAt(13), STONE]],
      tntSources: { sources: [{ tntId: firstId, killCredit: 'player-triggered-tnt' }] },
      tnt: {
        tnts: [{
          id: firstId,
          dimension: INITIAL_DIMENSION,
          center: { x: 4.5, y: 64.5, z: 8.5 },
          state: { kind: 'primed', remainingFuseSecs: 0 },
        }],
      },
    }))
    const read = () => Effect.runPromise(Effect.all({
      tnts: Effect.map(harness.coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema), ({ state }) => state.tnts),
      sources: Effect.map(
        harness.coordinator.snapshot(GAMEPLAY_TNT_SOURCES_OWNER_ID, GameplayTntSourcesSnapshotSchema),
        ({ state }) => state.sources,
      ),
      blocks: Effect.all([7, 11, 13].map((x) => harness.store.blockAt(cellAt(x)))),
    }))

    await harness.run(makeDeltaTimeSecs(0.05))
    const first = await read()
    expect(first.blocks).toStrictEqual([undefined, tnt, STONE])
    expect(first.tnts.map(({ state }) => state.kind)).toStrictEqual(['detonated', 'primed'])
    expect(first.tnts[1]).toMatchObject({ dimension: INITIAL_DIMENSION, center: { x: 7.5, y: 64.5, z: 8.5 } })
    const caught = first.tnts[1]?.state
    const fuse = caught?.kind === 'primed' ? caught.remainingFuseSecs : Number.NaN
    expect(fuse).toBeGreaterThanOrEqual(0.5)
    expect(fuse).toBeLessThan(1.5)
    expect(first.sources).toStrictEqual([{ tntId: first.tnts[1]?.id, killCredit: 'player-triggered-tnt' }])

    await harness.run(makeDeltaTimeSecs(1.5))
    const second = await read()
    expect(second.blocks).toStrictEqual([undefined, undefined, STONE])
    expect(second.tnts.map(({ state }) => state.kind)).toStrictEqual(['detonated', 'detonated', 'primed'])

    await harness.run(makeDeltaTimeSecs(1.5))
    const third = await read()
    expect(third.blocks).toStrictEqual([undefined, undefined, undefined])
    expect(third.tnts.map(({ state }) => state.kind)).toStrictEqual(['detonated', 'detonated', 'detonated'])
    expect(new Set(third.tnts.map(({ id }) => id)).size).toBe(3)
    expect(third.sources).toStrictEqual([])
    expect(harness.tntCommits()).toBe(3)
  })

  it('gives no player credit to TNT lit by a blast that no player triggered', async () => {
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      blocks: [[blockPosition(BlockAxis(6), BlockAxis(64), BlockAxis(8)), Option.getOrThrow(blockIdOf('tnt'))]],
      tnt: {
        tnts: [{
          id: EntityId('test:tnt-uncredited'),
          dimension: INITIAL_DIMENSION,
          center: { x: 4.5, y: 64.5, z: 8.5 },
          state: { kind: 'primed', remainingFuseSecs: 0 },
        }],
      },
    }))

    await harness.run(makeDeltaTimeSecs(0.05))

    const { tnt, sources } = await Effect.runPromise(Effect.all({
      tnt: harness.coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema),
      sources: harness.coordinator.snapshot(GAMEPLAY_TNT_SOURCES_OWNER_ID, GameplayTntSourcesSnapshotSchema),
    }))
    expect(tnt.state.tnts.map(({ state }) => state.kind)).toStrictEqual(['detonated', 'primed'])
    expect(sources.state.sources).toStrictEqual([])
  })

  it('lights the TNT a creeper blast reaches in the same commit', async () => {
    const cell = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(0))
    const { harness } = await makeMobBlastHarness([[cell, Option.getOrThrow(blockIdOf('tnt'))]], false, AIR_BLOCK_ID)

    await harness.run(makeDeltaTimeSecs(0.02))

    const { state } = await Effect.runPromise(harness.coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema))
    expect(state.tnts).toMatchObject([{ center: { x: 2.5, y: 64.5, z: 0.5 }, state: { kind: 'primed' } }])
    expect(await Effect.runPromise(harness.store.blockAt(cell))).toBeUndefined()
    expect(harness.commits()).toBe(1)
  })

  it('only breaks the TNT a creeper blast reaches when no TNT owner is registered', async () => {
    const cell = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(0))
    const { harness } = await makeMobBlastHarness([[cell, Option.getOrThrow(blockIdOf('tnt'))]], false, AIR_BLOCK_ID)
    const { tntOwnerId: _owner, tntService: _service, ...commit } = harness.context.commit!

    await Effect.runPromise(makeEntitiesStage({ ...harness.context, commit }).run(makeDeltaTimeSecs(0.02)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    const { state } = await Effect.runPromise(harness.coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema))
    expect(state.tnts).toStrictEqual([])
    expect(await Effect.runPromise(harness.store.blockAt(cell))).toBeUndefined()
  })

  it('leaves the falling-block queue alone when a TNT blast destroys no blocks', async () => {
    const centre = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
    const bedrock = Option.getOrThrow(blockIdOf('bedrock'))
    const blocks: Array<readonly [ReturnType<typeof blockPosition>, BlockId]> = []
    for (let x = -3; x <= 3; x += 1) {
      for (let y = 61; y <= 67; y += 1) {
        for (let z = -3; z <= 3; z += 1) {
          blocks.push([blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)), bedrock])
        }
      }
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      blocks,
      tnt: {
        tnts: [{
          id: EntityId('test:tnt-no-destroyed-blocks'),
          dimension: INITIAL_DIMENSION,
          center: { x: centre.x, y: centre.y, z: centre.z },
          state: { kind: 'primed', remainingFuseSecs: 0 },
        }],
      },
    }))
    const fallingBefore = await Effect.runPromise(Ref.get(harness.state.fallingBlocks))

    await harness.run(makeDeltaTimeSecs(0.05))

    const current = await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))
    const calls = await Effect.runPromise(harness.store.calls)
    expect(harness.tntCommits()).toBe(1)
    expect(current.state.tnts[0]?.state).toStrictEqual({ kind: 'detonated' })
    expect(calls.writes).toBe(0)
    expect(await Effect.runPromise(Ref.get(harness.state.fallingBlocks))).toStrictEqual(fallingBefore)
  })

  it('records an unregistered block from the TNT observation and keeps the detonation pending', async () => {
    const centre = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
    const tntId = EntityId('test:tnt-unregistered-cell')
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      blocks: [[centre, STONE]],
      tnt: {
        tnts: [{
          id: tntId,
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0 },
        }],
      },
    }))

    await Effect.runPromise(injectRawBlockId(harness.context.store, centre, BlockId(65_535)))
    const exit = await Effect.runPromiseExit(harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(exit._tag).toBe('Success')
    expect(harness.tntCommits()).toBe(0)
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(
      expect.objectContaining({
        _tag: 'EntityWorldDataFault',
        source: 'TntExplosion',
        failure: expect.objectContaining({
          _tag: 'EntityWorldUnregisteredBlockId',
          cell: { x: 0, y: 64, z: 0 },
          blockId: 65_535,
        }),
      }),
    )
  })

  it('records unsafe TNT cells and continues without committing the detonation', async () => {
    const assertBoundaryFailure = async (x: number) => {
      const harness = await Effect.runPromise(makeHarness({
        entity: null,
        tnt: {
          tnts: [{
            id: EntityId(`test:tnt-boundary-${x}`),
            dimension: INITIAL_DIMENSION,
            center: { x, y: 64, z: 0 },
            state: { kind: 'primed', remainingFuseSecs: 0 },
          }],
        },
      }))
      const before = await Effect.runPromise(harness.coordinator.snapshot(
        TNT_REPLICATED_OWNER_ID,
        TntServiceSnapshotSchema,
      ))

      const exit = await Effect.runPromiseExit(
        harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)),
      )

      expect(exit._tag).toBe('Success')
      expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(
        expect.objectContaining({
          _tag: 'EntityWorldDataFault',
          source: 'TntExplosion',
          failure: expect.objectContaining({ _tag: 'EntityWorldInvalidCell', reason: 'not-block-coordinate' }),
        }),
      )
      expect(harness.commits()).toBe(0)
      expect(harness.tntCommits()).toBe(0)
      expect(await Effect.runPromise(harness.coordinator.snapshot(
        TNT_REPLICATED_OWNER_ID,
        TntServiceSnapshotSchema,
      ))).toStrictEqual(before)
    }
    await Promise.all([
      Number.MAX_SAFE_INTEGER + 10,
      Number.MAX_SAFE_INTEGER,
    ].map(assertBoundaryFailure))
  })

  it('does not include or damage a player in a different dimension during TNT detonation', async () => {
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      dimension: Schema.decodeUnknownSync(DimensionIdSchema)('nether'),
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      },
      tnt: {
        tnts: [{
          id: EntityId('test:tnt-other-dimension'),
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0 },
        }],
      },
    }))
    const vitalsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)

    await harness.run(makeDeltaTimeSecs(0.05))

    expect(harness.tntCommits()).toBe(1)
    expect(harness.commits()).toBe(0)
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))).state).toStrictEqual(vitalsBefore.state)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 1)
    expect(await Effect.runPromise(Ref.get(harness.state.playerDamages))).toStrictEqual([])
  })

  it('does not damage a mob in another dimension at the same coordinates during TNT detonation', async () => {
    const overworldDimension = Schema.decodeUnknownSync(DimensionIdSchema)('overworld')
    const netherDimension = Schema.decodeUnknownSync(DimensionIdSchema)('nether')
    const overworldMob: MobEntity = {
      ...zombieAt(1, 64),
      id: EntityId('test:overworld-mob'),
      healthPoints: EntityHealthPoints(100),
      dimension: overworldDimension,
    }
    const netherMob: MobEntity = {
      ...zombieAt(1, 64),
      id: EntityId('test:nether-mob'),
      healthPoints: EntityHealthPoints(100),
      dimension: netherDimension,
    }
    const harness = await Effect.runPromise(makeHarness({
      entities: [overworldMob, netherMob],
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(20), PositionAxis(64), PositionAxis(0)),
      },
      tnt: {
        tnts: [{
          id: EntityId('test:tnt-dimension-filter'),
          dimension: overworldDimension,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0 },
        }],
      },
    }))

    await harness.run(makeDeltaTimeSecs(0.05))

    const final = await Effect.runPromise(strictRoster(harness.coordinator))
    const sameDimensionMob = final.state.entities.find(({ id }) => id === overworldMob.id)
    const otherDimensionMob = final.state.entities.find(({ id }) => id === netherMob.id)
    expect(sameDimensionMob?.healthPoints).toBeLessThan(EntityHealthPoints(100))
    expect(otherDimensionMob?.healthPoints).toBe(EntityHealthPoints(100))
    expect(otherDimensionMob?.dimension).toBe(netherDimension)
  })

  it('keeps a schema-valid blast-immune block intact during TNT detonation', async () => {
    const centre = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
    const bedrock = Option.getOrThrow(blockIdOf('bedrock'))
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      block: { position: centre, id: bedrock },
      tnt: {
        tnts: [{
          id: EntityId('test:tnt-bedrock'),
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0 },
        }],
      },
    }))

    await harness.run(makeDeltaTimeSecs(0.05))

    expect(harness.tntCommits()).toBe(1)
    expect(await Effect.runPromise(harness.store.blockAt(centre))).toBe(bedrock)
  })

  it('records TNT owner snapshot revision faults before planning', async () => {
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      tnt: {
        tnts: [{
          id: EntityId('test:tnt-revision-mismatch'),
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0 },
        }],
      },
    }))
    const tntBefore = await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))
    const rosterBefore = await Effect.runPromise(strictRoster(harness.coordinator))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    harness.mismatchNextSnapshot(GAMEPLAY_PLAYER_OWNER_ID)

    const exit = await Effect.runPromiseExit(
      harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)),
    )

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, 'WorldRevisionConflict')
    expect(harness.mismatchedSnapshots()).toBe(1)
    expect(harness.tntCommits()).toBe(0)
    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))).toStrictEqual(tntBefore)
    expect(await Effect.runPromise(strictRoster(harness.coordinator))).toStrictEqual(rosterBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
  })

  it('uses the entity observation revision when that snapshot races another owner transaction', async () => {
    const tntId = EntityId('test:tnt-roster-observation-race')
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      tnt: {
        tnts: [{
          id: tntId,
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0 },
        }],
      },
    }))
    const playerBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_OWNER_ID,
      PlayerServiceSnapshotSchema,
    ))
    const tntBefore = await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))
    let injected = false
    const coordinator: WorldCommitCoordinatorApi = {
      ...harness.coordinator,
      observe: (...args) => Effect.gen(function* () {
        if (!injected) {
          injected = true
          const player = yield* harness.coordinator.snapshot(
            GAMEPLAY_PLAYER_OWNER_ID,
            PlayerServiceSnapshotSchema,
          )
          yield* Effect.orDie(harness.coordinator.commit({
            expectedRevision: player.revision,
            expectedDimensions: [],
            changes: [{
              ownerId: GAMEPLAY_PLAYER_OWNER_ID,
              state: {
                ...player.state,
                pose: {
                  ...player.state.pose,
                  feetPosition: {
                    ...player.state.pose.feetPosition,
                    x: player.state.pose.feetPosition.x + 1,
                  },
                },
              },
            }],
          }))
        }
        return yield* harness.coordinator.observe(...args)
      }),
    }
    const context: GameplayStageContext = {
      ...harness.context,
      commit: { ...harness.context.commit!, coordinator },
    }

    const exit = await Effect.runPromiseExit(
      makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)),
    )

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, 'WorldRevisionConflict')
    expect(injected).toBe(true)
    expect(harness.commits()).toBe(1)
    expect(harness.tntCommits()).toBe(0)
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))).state).toStrictEqual(tntBefore.state)
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_OWNER_ID,
      PlayerServiceSnapshotSchema,
    ))).state.pose.feetPosition.x).toBe(playerBefore.state.pose.feetPosition.x + 1)
  })

  it.each([
    ['player storage', GAMEPLAY_PLAYER_STORAGE_OWNER_ID],
    ['vitals', GAMEPLAY_VITALS_OWNER_ID],
  ] as const)('does not commit TNT when the %s snapshot revision differs', async (_label, ownerId) => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      playerPose,
      tnt: {
        tnts: [{
          id: EntityId('test:tnt-owner-revision-mismatch'),
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0 },
        }],
      },
    }))
    const tntBefore = await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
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
    harness.mismatchNextSnapshot(ownerId)

    const exit = await Effect.runPromiseExit(
      harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)),
    )

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, 'WorldRevisionConflict')
    expect(harness.mismatchedSnapshots()).toBe(1)
    expect(harness.tntCommits()).toBe(0)
    expect(harness.commits()).toBe(0)
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))).state).toStrictEqual(tntBefore.state)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))).toStrictEqual(vitalsBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.playerDamages))).toStrictEqual([])
  })

  it('uses the observed revision when a valid player transaction races TNT owner observation', async () => {
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      tnt: {
        tnts: [{
          id: EntityId('test:tnt-observation-race'),
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0 },
        }],
      },
    }))
    const playerBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_OWNER_ID,
      PlayerServiceSnapshotSchema,
    ))
    const tntBefore = await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    let injected = false
    const coordinator: WorldCommitCoordinatorApi = {
      ...harness.coordinator,
      dimensionRevision: (dimension) => Effect.orDie(Effect.gen(function* () {
        const dimensionRevision = yield* harness.coordinator.dimensionRevision(dimension)
        if (!injected) {
          injected = true
          const player = yield* harness.coordinator.snapshot(
            GAMEPLAY_PLAYER_OWNER_ID,
            PlayerServiceSnapshotSchema,
          )
          yield* harness.coordinator.commit({
            expectedRevision: player.revision,
            expectedDimensions: [],
            changes: [{
              ownerId: GAMEPLAY_PLAYER_OWNER_ID,
              state: {
                ...player.state,
                pose: {
                  ...player.state.pose,
                  feetPosition: {
                    ...player.state.pose.feetPosition,
                    x: player.state.pose.feetPosition.x + 1,
                  },
                },
              },
            }],
          })
        }
        return dimensionRevision
      })),
    }
    const context: GameplayStageContext = {
      ...harness.context,
      commit: { ...harness.context.commit!, coordinator },
    }

    const exit = await Effect.runPromiseExit(
      makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)),
    )

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, 'WorldRevisionConflict')
    expect(injected).toBe(true)
    expect(harness.commits()).toBe(1)
    expect(harness.tntCommits()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore + 1)
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_OWNER_ID,
      PlayerServiceSnapshotSchema,
    ))).state.pose.feetPosition.x).toBe(playerBefore.state.pose.feetPosition.x + 1)
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))).state).toStrictEqual(tntBefore.state)
  })

  it('records TNT as unsupported when its blast affects a player without a registered vitals owner', async () => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      playerPose,
      tnt: {
        tnts: [{
          id: EntityId('test:tnt-missing-vitals-owner'),
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0 },
        }],
      },
    }))
    const tntBefore = await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))
    const vitalsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const { vitalsOwnerId: _omittedVitalsOwner, ...commitWithoutVitalsOwner } = harness.context.commit!
    const context: GameplayStageContext = {
      ...harness.context,
      commit: commitWithoutVitalsOwner,
    }

    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toContainEqual(
      expect.objectContaining({ action: 'MobSimulation', reason: 'OwnerRegistrationUnavailable' }),
    )
    expect(harness.tntCommits()).toBe(0)
    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))).toStrictEqual(tntBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))).toStrictEqual(vitalsBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.playerDamages))).toStrictEqual([])
  })

  it('commits blast loot without XP when TNT has no player ignition credit', async () => {
    const centre = blockPosition(BlockAxis(0), BlockAxis(63), BlockAxis(0))
    const tntId = EntityId('test:tnt-with-loot')
    const zombie = { ...zombieAt(1, 64), healthPoints: EntityHealthPoints(1) }
    const unknownMob = {
      ...zombieAt(1, 64),
      id: EntityId('test:tnt-unknown-mob'),
      kind: EntityKind('unregistered'),
      healthPoints: EntityHealthPoints(1),
    }
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(2), PositionAxis(64), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      entities: [zombie, unknownMob],
      playerPose,
      block: { position: centre, id: STONE },
      tnt: {
        tnts: [{
          id: tntId,
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0.01 },
        }],
      },
    }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 3))
    await Effect.runPromise(Ref.set(harness.state.tickCount, 7))

    await harness.run(0.02 as DeltaTimeSecs)

    const entities = await Effect.runPromise(strictRoster(harness.coordinator))
    const droppedItems = await Effect.runPromise(
      harness.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema),
    )
    await Effect.runPromise(expectTenTickPickupDelay(droppedItems.state, 7, 1, 'overworld'))
    const player = await Effect.runPromise(
      harness.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema),
    )
    const outputs = await Effect.runPromise(Effect.all({
      drops: Ref.get(harness.state.mobDrops),
      experience: Ref.get(harness.state.mobExperience),
      unsupported: Ref.get(harness.state.unsupportedOperations),
    }))

    expect(harness.tntCommits()).toBe(1)
    expect(entities.state.entities).toStrictEqual([])
    expect(droppedItems.state.items).toHaveLength(1)
    expect(droppedItems.state.items[0]?.behaviour).toMatchObject({
      _tag: 'DroppedItem',
      item: 'rotten_flesh',
      count: 1,
    })
    expect(player.state.pose.feetPosition.x).not.toBe(playerPose.feetPosition.x)
    expect(outputs.drops).toMatchObject([{ item: 'rotten_flesh', count: 1 }])
    expect(outputs.experience).toStrictEqual([])
    expect(outputs.unsupported).toContainEqual({
      _tag: 'Unsupported',
      action: 'MobExperience',
      reason: 'UnknownMobKind',
      mobKind: 'unregistered',
    })
  })

  it('awards XP only for TNT with player ignition provenance and consumes that provenance', async () => {
    const tntId = EntityId('test:player-triggered-tnt')
    const zombie = { ...zombieAt(1, 64), healthPoints: EntityHealthPoints(1) }
    const harness = await Effect.runPromise(makeHarness({
      entity: zombie,
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(20), PositionAxis(64), PositionAxis(0)),
      },
      tntSources: {
        sources: [{ tntId, killCredit: 'player-triggered-tnt' }],
      },
      tnt: {
        tnts: [{
          id: tntId,
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0 },
        }],
      },
    }))

    await harness.run(makeDeltaTimeSecs(0.05))

    const experienceOrbs = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))
    const sources = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_TNT_SOURCES_OWNER_ID,
      GameplayTntSourcesSnapshotSchema,
    ))
    expect(experienceOrbs.state.orbs.reduce((total, { value, count }) => total + Number(value) * (count ?? 1), 0))
      .toBe(5)
    expect(sources.state.sources).toStrictEqual([])
    expect(harness.tntCommits()).toBe(1)
  })

  it('keeps TNT casualty loot unsupported when the dropped-item owner is absent', async () => {
    const zombie = { ...zombieAt(1, 64), healthPoints: EntityHealthPoints(1) }
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(20), PositionAxis(64), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: zombie,
      playerPose,
      tnt: {
        tnts: [{
          id: EntityId('test:tnt-with-unregistered-loot-owner'),
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0.01 },
        }],
      },
    }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 3))
    const tntBefore = await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))
    const { droppedItemsOwnerId: _omittedOwner, ...commitWithoutDroppedOwner } = harness.context.commit!
    const context: GameplayStageContext = {
      ...harness.context,
      commit: commitWithoutDroppedOwner,
    }

    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.02)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(harness.tntCommits()).toBe(0)
    expect(harness.commits()).toBe(1)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).not.toContain(
      TNT_REPLICATED_OWNER_ID,
    )
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))).state).toStrictEqual(tntBefore.state)
    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toContainEqual(
      expect.objectContaining({ action: 'MobSimulation', reason: 'OwnerRegistrationUnavailable' }),
    )
  })

  it('does not commit TNT loot when the dropped-item owner snapshot revision differs', async () => {
    const zombie = { ...zombieAt(1, 64), healthPoints: EntityHealthPoints(1) }
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(2), PositionAxis(64), PositionAxis(0)),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: zombie,
      playerPose,
      tnt: {
        tnts: [{
          id: EntityId('test:tnt-dropped-owner-revision-mismatch'),
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0.01 },
        }],
      },
    }))
    await Effect.runPromise(Ref.set(harness.state.rollSeed, 3))
    const tntBefore = await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))
    const rosterBefore = await Effect.runPromise(strictRoster(harness.coordinator))
    const droppedBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const outputsBefore = await Effect.runPromise(Effect.all({
      seed: Ref.get(harness.state.rollSeed),
      damages: Ref.get(harness.state.playerDamages),
      drops: Ref.get(harness.state.mobDrops),
      experience: Ref.get(harness.state.mobExperience),
    }))
    harness.mismatchNextSnapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, 1, 1)

    const exit = await Effect.runPromiseExit(
      harness.stage.run(makeDeltaTimeSecs(0.02)).pipe(Effect.provide(FrameServicesLayer)),
    )

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, 'WorldRevisionConflict')
    expect(harness.mismatchedSnapshots()).toBe(1)
    expect(harness.tntCommits()).toBe(0)
    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))).toStrictEqual(tntBefore)
    expect(await Effect.runPromise(strictRoster(harness.coordinator))).toStrictEqual(rosterBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))).toStrictEqual(droppedBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Effect.all({
      seed: Ref.get(harness.state.rollSeed),
      damages: Ref.get(harness.state.playerDamages),
      drops: Ref.get(harness.state.mobDrops),
      experience: Ref.get(harness.state.mobExperience),
    }))).toStrictEqual(outputsBefore)
  })

  it('advances a live TNT fuse with the service-owned single commit', async () => {
    const tntId = EntityId('test:tnt')
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      tnt: {
        tnts: [{
          id: tntId,
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 1 },
        }],
      },
    }))
    const before = await Effect.runPromise(
      harness.coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema),
    )
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)

    await harness.run(0.1 as DeltaTimeSecs)

    const after = await Effect.runPromise(
      harness.coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema),
    )
    const decoded = Schema.decodeUnknownSync(TntServiceSnapshotSchema)(after.state)
    expect(harness.commits()).toBe(1)
    expect(harness.tntCommits()).toBe(0)
    expect(after.revision).toBe(revisionBefore + 1)
    expect(decoded.tnts[0]?.state).toStrictEqual({ kind: 'primed', remainingFuseSecs: 0.9 })
    expect(Schema.decodeUnknownSync(TntServiceSnapshotSchema)(before.state).tnts[0]?.state.kind).toBe('primed')
  })

  it('does not report a missing TNT service when its registered owner has no primed record', async () => {
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      provideTntService: false,
    }))
    const before = await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))

    await harness.run(makeDeltaTimeSecs(0.05))

    expect(await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))).toStrictEqual(before)
    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toStrictEqual([])
    expect(harness.commits()).toBe(0)
  })

  it('reports an unregistered TNT service owner as unsupported', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null }))
    const tntService = await Effect.runPromise(makeTntService(
      makeReplicatedOwnerId('test:unregistered-tnt-service-owner'),
    ).pipe(Effect.provideService(WorldCommitCoordinator, harness.coordinator)))
    const context: GameplayStageContext = {
      ...harness.context,
      commit: { ...harness.context.commit!, tntService },
    }

    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toContainEqual(
      expect.objectContaining({ action: 'MobSimulation', reason: 'OwnerRegistrationUnavailable' }),
    )
  })

  it('records a schema mismatch when the registered TNT owner id names another owner', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null, provideTntService: false }))
    const { tntService: _tntService, ...commitWithoutService } = harness.context.commit!
    void _tntService
    const context: GameplayStageContext = {
      ...harness.context,
      commit: {
        ...commitWithoutService,
        tntOwnerId: GAMEPLAY_ENTITIES_OWNER_ID,
      },
    }

    const exit = await Effect.runPromiseExit(
      makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)),
    )

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, 'SchemaError')
    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toStrictEqual([])
  })

  it('records a schema mismatch from a TNT service bound to another registered owner', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null }))
    const tntService = await Effect.runPromise(makeTntService(
      GAMEPLAY_ENTITIES_OWNER_ID,
    ).pipe(Effect.provideService(WorldCommitCoordinator, harness.coordinator)))
    const context: GameplayStageContext = {
      ...harness.context,
      commit: { ...harness.context.commit!, tntService },
    }

    const exit = await Effect.runPromiseExit(
      makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)),
    )

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state, 'SchemaError')
    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toStrictEqual([])
  })

  it('skips a primed TNT record already advanced by another owner transaction', async () => {
    const tntId = EntityId('test:tnt-raced-detonation')
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      tnt: {
        tnts: [{
          id: tntId,
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0.01 },
        }],
      },
    }))
    const tntService = harness.context.commit!.tntService!
    let snapshotReads = 0
    const interleavedService = {
      ...tntService,
      snapshot: Effect.suspend(() => Effect.gen(function* () {
        const snapshot = yield* tntService.snapshot
        snapshotReads += 1
        if (snapshotReads === 1) {
          const state: TntServiceSnapshot = {
            tnts: snapshot.state.tnts.map((record) => record.id === tntId
              ? { ...record, state: { kind: 'detonated' as const } }
              : record),
          }
          yield* harness.coordinator.commit({
            expectedRevision: snapshot.revision,
            expectedDimensions: [],
            changes: [{ ownerId: TNT_REPLICATED_OWNER_ID, state }],
          })
        }
        return snapshot
      })),
    }
    const context: GameplayStageContext = {
      ...harness.context,
      commit: { ...harness.context.commit!, tntService: interleavedService },
    }

    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.02)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    const current = await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))
    expect(snapshotReads).toBe(2)
    expect(current.state.tnts[0]?.state).toStrictEqual({ kind: 'detonated' })
    expect(harness.tntCommits()).toBe(0)
    expect(harness.commits()).toBe(1)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toStrictEqual([
      TNT_REPLICATED_OWNER_ID,
    ])
    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toStrictEqual([])
  })

  it('reports the missing TNT service when the registered TNT owner has a primed record', async () => {
    const tntId = EntityId('test:tnt')
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      provideTntService: false,
      tnt: {
        tnts: [{
          id: tntId,
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 1 },
        }],
      },
    }))
    const tntBefore = await Effect.runPromise(
      harness.coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema),
    )

    await harness.run(0.1 as DeltaTimeSecs)

    const tntAfter = await Effect.runPromise(
      harness.coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema),
    )
    const unsupported = await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))

    expect(unsupported).toContainEqual(expect.objectContaining({
      action: 'MobSimulation',
      reason: 'TntServiceUnavailable',
    }))
    expect(tntAfter).toStrictEqual(tntBefore)
    expect(harness.commits()).toBe(0)
  })

  it('records an unavailable TNT owner when the host supplies an unknown owner id', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null, provideTntService: false }))
    const context: GameplayStageContext = {
      ...harness.context,
      commit: {
        ...harness.context.commit!,
        tntOwnerId: makeReplicatedOwnerId('test:unknown-tnt-owner'),
      },
    }

    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.1)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toContainEqual(
      expect.objectContaining({ action: 'MobSimulation', reason: 'OwnerRegistrationUnavailable' }),
    )
  })

  it('reports a missing TNT owner id before advancing a registered primed TNT', async () => {
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      tnt: {
        tnts: [{
          id: EntityId('test:tnt-without-owner-id'),
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 1 },
        }],
      },
    }))
    const before = await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))
    const { tntOwnerId: omittedTntOwner, ...commitWithoutTntOwner } = harness.context.commit!
    void omittedTntOwner
    const context: GameplayStageContext = {
      ...harness.context,
      commit: commitWithoutTntOwner,
    }

    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.1)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(harness.tntCommits()).toBe(0)
    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))).toStrictEqual(before)
    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toContainEqual(
      expect.objectContaining({ action: 'MobSimulation', reason: 'OwnerRegistrationUnavailable' }),
    )
  })

  it('requires the TNT provenance owner before planning a due detonation', async () => {
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      tnt: {
        tnts: [{
          id: EntityId('test:tnt-without-provenance-owner'),
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0 },
        }],
      },
    }))
    const before = await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))
    const { tntSourcesOwnerId: omittedTntSourcesOwner, ...commitWithoutTntSourcesOwner } =
      harness.context.commit!
    void omittedTntSourcesOwner
    const context: GameplayStageContext = {
      ...harness.context,
      commit: commitWithoutTntSourcesOwner,
    }

    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(harness.tntCommits()).toBe(0)
    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))).toStrictEqual(before)
    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toContainEqual(
      expect.objectContaining({ action: 'MobSimulation', reason: 'OwnerRegistrationUnavailable' }),
    )
  })

  it('does not plan TNT detonation without a registered entity roster owner', async () => {
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      tnt: {
        tnts: [{
          id: EntityId('test:tnt-without-roster-owner'),
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0 },
        }],
      },
    }))
    const before = await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))
    const { entitiesOwnerId: omittedEntitiesOwner, ...commitWithoutEntitiesOwner } = harness.context.commit!
    void omittedEntitiesOwner
    const context: GameplayStageContext = {
      ...harness.context,
      commit: commitWithoutEntitiesOwner,
    }

    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(harness.tntCommits()).toBe(0)
    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      TNT_REPLICATED_OWNER_ID,
      TntServiceSnapshotSchema,
    ))).toStrictEqual(before)
    expect(await Effect.runPromise(drainGameplayUnsupportedOperations(harness.state))).toContainEqual(
      expect.objectContaining({ action: 'MobSimulation', reason: 'EntityRosterOwnerUnavailable' }),
    )
  })

  it('keeps owners, blocks, revision, and output queues unchanged when TNT commit fails', async () => {
    const centre = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
    const tntId = EntityId('test:tnt')
    const harness = await Effect.runPromise(makeHarness({
      entity: creeperAt(0, 64),
      block: { position: centre, id: STONE },
      rejectTntSnapshotCommit: true,
      tnt: {
        tnts: [{
          id: tntId,
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0.01 },
        }],
      },
    }))
    const tntBefore = await Effect.runPromise(
      harness.coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema),
    )
    const entityBefore = await Effect.runPromise(strictRoster(harness.coordinator))
    const playerBefore = await Effect.runPromise(
      harness.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema),
    )
    const storageBefore = await Effect.runPromise(
      harness.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
    )
    const vitalsBefore = await Effect.runPromise(
      harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
    )
    const droppedBefore = await Effect.runPromise(
      harness.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema),
    )
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const outputsBefore = await Effect.runPromise(Effect.all({
      seed: Ref.get(harness.state.rollSeed),
      damages: Ref.get(harness.state.playerDamages),
      drops: Ref.get(harness.state.mobDrops),
      experience: Ref.get(harness.state.mobExperience),
      fallingBlocks: Ref.get(harness.state.fallingBlocks),
      unsupported: Ref.get(harness.state.unsupportedOperations),
    }))

    const exit = await Effect.runPromiseExit(
      harness.stage.run(0.02 as DeltaTimeSecs).pipe(Effect.provide(FrameServicesLayer)),
    )

    const tntAfter = await Effect.runPromise(
      harness.coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema),
    )
    const entityAfter = await Effect.runPromise(strictRoster(harness.coordinator))
    const playerAfter = await Effect.runPromise(
      harness.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema),
    )
    const storageAfter = await Effect.runPromise(
      harness.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
    )
    const vitalsAfter = await Effect.runPromise(
      harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
    )
    const droppedAfter = await Effect.runPromise(
      harness.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema),
    )
    const revisionAfter = await Effect.runPromise(harness.coordinator.revision)
    const outputsAfter = await Effect.runPromise(Effect.all({
      seed: Ref.get(harness.state.rollSeed),
      damages: Ref.get(harness.state.playerDamages),
      drops: Ref.get(harness.state.mobDrops),
      experience: Ref.get(harness.state.mobExperience),
      fallingBlocks: Ref.get(harness.state.fallingBlocks),
      unsupported: Ref.get(harness.state.unsupportedOperations),
    }))

    expect(exit._tag).toBe('Success')
    await expectEntityStageExecutionFailure(harness.state)
    expect(harness.commits()).toBe(0)
    expect(harness.tntCommits()).toBe(1)
    expect(harness.tntSnapshotCommits()).toBe(1)
    expect(tntAfter).toStrictEqual(tntBefore)
    expect(entityAfter).toStrictEqual(entityBefore)
    expect(playerAfter).toStrictEqual(playerBefore)
    expect(storageAfter).toStrictEqual(storageBefore)
    expect(vitalsAfter).toStrictEqual(vitalsBefore)
    expect(droppedAfter).toStrictEqual(droppedBefore)
    expect(revisionAfter).toBe(revisionBefore)
    expect(await Effect.runPromise(harness.store.blockAt(centre))).toBe(STONE)
    expect(outputsAfter).toStrictEqual(outputsBefore)
  })

  it('commits registered dropped-item pickup owners once and publishes its event afterward', async () => {
    const droppedItem = {
      id: EntityId('test:dropped-item'),
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      behaviour: {
        _tag: 'DroppedItem' as const,
        item: 'gunpowder' as const,
        count: StackCount(3),
        durability: null,
      },
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      droppedItems: { items: [droppedItem] },
    }))
    const request = {
      actor: EntityId('test:player'),
      tick: 1,
      position: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    await Effect.runPromise(requestDroppedItemPickup(harness.state, request))
    const beforeStorage = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const beforeDropped = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))

    await harness.run(0 as DeltaTimeSecs)

    const afterStorage = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const afterDropped = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))
    const executions = await Effect.runPromise(Ref.get(harness.state.droppedItemPickupExecutions))

    expect(harness.commits()).toBe(1)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toStrictEqual([
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
    ])
    expect(harness.lastRequest()?.blockWrite).toBeUndefined()
    expect(afterStorage.revision).toBe(beforeStorage.revision + 1)
    expect(afterDropped.revision).toBe(beforeDropped.revision + 1)
    expect(afterStorage.state.inventory.slots.some(
      (slot) => slot?.item === 'gunpowder' && slot.count === 3,
    )).toBe(true)
    expect(afterDropped.state.items).toStrictEqual([])
    expect(executions).toHaveLength(1)
    expect(executions[0]?.outcome).toMatchObject({
      _tag: 'Completed',
      result: [{
        event: {
          _tag: 'ItemPickedUp',
          source: { _tag: 'DroppedItem', id: droppedItem.id },
          count: 3,
        },
      }],
    })
  })

  it('records an unknown registered dropped-item snapshot as a typed failure without committing', async () => {
    const droppedItem = {
      id: EntityId('test:dropped-item-missing-owner'),
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      behaviour: {
        _tag: 'DroppedItem' as const,
        item: 'gunpowder' as const,
        count: StackCount(2),
        durability: null,
      },
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      droppedItems: { items: [droppedItem] },
    }))
    const request = {
      actor: EntityId('test:player'),
      tick: 10,
      position: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    await Effect.runPromise(requestDroppedItemPickup(harness.state, request))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const droppedBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    const context: GameplayStageContext = {
      ...harness.context,
      commit: {
        ...harness.context.commit!,
        droppedItemsOwnerId: makeReplicatedOwnerId('test:unknown-dropped-items-owner'),
      },
    }

    await Effect.runPromise(makeEntitiesStage(context).run(0 as DeltaTimeSecs).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))).toStrictEqual(droppedBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingDroppedItemPickups))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.droppedItemPickupExecutions))).toMatchObject([
      { request, outcome: { _tag: 'Failed', error: { _tag: 'ReplicatedOwnerUnknown' } } },
    ])
  })

  it('keeps dropped-item pickup typed when its host owner is not registered', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null }))
    const request = {
      actor: EntityId('test:player'),
      tick: 1,
      position: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    await Effect.runPromise(requestDroppedItemPickup(harness.state, request))
    const { droppedItemsOwnerId: omittedOwner, ...commitWithoutDroppedOwner } = harness.context.commit!
    void omittedOwner
    const context: GameplayStageContext = {
      ...harness.context,
      commit: commitWithoutDroppedOwner,
    }

    await Effect.runPromise(makeEntitiesStage(context).run(0 as DeltaTimeSecs).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(Ref.get(harness.state.droppedItemPickupExecutions))).toMatchObject([
      { request, outcome: { _tag: 'Unsupported', reason: 'OwnerRegistrationUnavailable' } },
    ])
  })

  it('keeps queued pickup and XP requests typed when the host has no commit coordinator', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null }))
    const pickupRequest = {
      actor: EntityId('test:player'),
      tick: 11,
      position: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const absorptionRequest = {
      actor: EntityId('test:player'),
      orb: EntityId('test:xp-orb-without-coordinator'),
      tick: 12,
      position: { dimension: INITIAL_DIMENSION, x: 0, y: 64, z: 0 },
    }
    await Effect.runPromise(requestDroppedItemPickup(harness.state, pickupRequest))
    await Effect.runPromise(requestExperienceOrbAbsorption(harness.state, absorptionRequest))
    const context: GameplayStageContext = { ...harness.context, commit: undefined }

    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(Ref.get(harness.state.droppedItemPickupExecutions))).toMatchObject([
      { request: pickupRequest, outcome: { _tag: 'Unsupported', reason: 'WorldCommitCoordinatorUnavailable' } },
    ])
    expect(await Effect.runPromise(Ref.get(harness.state.experienceOrbAbsorptionExecutions))).toMatchObject([
      { request: absorptionRequest, outcome: { _tag: 'Unsupported', reason: 'WorldCommitCoordinatorUnavailable' } },
    ])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingDroppedItemPickups))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingExperienceOrbAbsorptions))).toStrictEqual([])
  })

  it('completes a registered dropped-item pickup with no nearby eligible item without committing', async () => {
    const droppedItem = {
      id: EntityId('test:dropped-item-out-of-range'),
      feetPosition: position(PositionAxis(10), PositionAxis(64), PositionAxis(0)),
      behaviour: {
        _tag: 'DroppedItem' as const,
        item: 'gunpowder' as const,
        count: StackCount(2),
        durability: null,
      },
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      droppedItems: { items: [droppedItem] },
    }))
    const request = {
      actor: EntityId('test:player'),
      tick: 4,
      position: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    await Effect.runPromise(requestDroppedItemPickup(harness.state, request))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const droppedBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))

    await harness.run(0 as DeltaTimeSecs)

    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))).toStrictEqual(droppedBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.droppedItemPickupExecutions))).toMatchObject([
      { request, outcome: { _tag: 'Completed', result: [] } },
    ])
  })

  it('requeues the complete dropped-item pickup after commit rejection without changing owners or output', async () => {
    const droppedItem = {
      id: EntityId('test:dropped-item-retry'),
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      behaviour: {
        _tag: 'DroppedItem' as const,
        item: 'gunpowder' as const,
        count: StackCount(2),
        durability: null,
      },
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      rejectCommit: true,
      droppedItems: { items: [droppedItem] },
    }))
    const request = {
      actor: EntityId('test:player'),
      tick: 2,
      position: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    await Effect.runPromise(requestDroppedItemPickup(harness.state, request))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const droppedBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)

    await harness.run(0 as DeltaTimeSecs)

    const storageAfterFailure = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const droppedAfterFailure = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))
    expect(harness.commits()).toBe(1)
    expect(storageAfterFailure).toStrictEqual(storageBefore)
    expect(droppedAfterFailure).toStrictEqual(droppedBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingDroppedItemPickups))).toHaveLength(1)
    expect((await Effect.runPromise(Ref.get(harness.state.pendingDroppedItemPickups)))[0]).toBe(request)
    expect(await Effect.runPromise(Ref.get(harness.state.droppedItemPickupExecutions))).toStrictEqual([])

    harness.rejectCommits(false)
    await harness.run(0 as DeltaTimeSecs)

    expect(harness.commits()).toBe(2)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingDroppedItemPickups))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.droppedItemPickupExecutions))).toMatchObject([
      { request, outcome: { _tag: 'Completed' } },
    ])
  })

  it('requeues dropped-item pickup after a valid snapshot revision mismatch', async () => {
    const droppedItem = {
      id: EntityId('test:dropped-item-revision-mismatch'),
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      behaviour: {
        _tag: 'DroppedItem' as const,
        item: 'gunpowder' as const,
        count: StackCount(2),
        durability: null,
      },
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      droppedItems: { items: [droppedItem] },
    }))
    const request = {
      actor: EntityId('test:player'),
      tick: 8,
      position: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    await Effect.runPromise(requestDroppedItemPickup(harness.state, request))
    const storageBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const droppedBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    harness.mismatchNextSnapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID)

    await harness.run(0 as DeltaTimeSecs)

    expect(harness.mismatchedSnapshots()).toBe(1)
    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))).toStrictEqual(storageBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      DroppedItemOwnerSnapshotSchema,
    ))).toStrictEqual(droppedBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingDroppedItemPickups))).toStrictEqual([request])
    expect(await Effect.runPromise(Ref.get(harness.state.droppedItemPickupExecutions))).toStrictEqual([])
  })

  it('removes an expired XP orb through the registered entities stage', async () => {
    const orbId = EntityId('test:expired-unpositioned-xp-orb')
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      experienceOrbs: {
        orbs: [{
          id: orbId,
          value: Result.getOrThrow(createExperienceOrbValue(2)),
          spawnedAt: SimulationTick(0),
        }],
      },
    }))
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(6001)))

    await harness.run(0 as DeltaTimeSecs)

    expect(harness.commits()).toBe(1)
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))).state.orbs).toStrictEqual([])
  })

  it('keeps an in-range XP orb stationary and uncollected during its pickup cooldown', async () => {
    const orbId = EntityId('test:cooldown-stationary-xp-orb')
    const orb = {
      id: orbId,
      value: Result.getOrThrow(createExperienceOrbValue(2)),
      position: Schema.decodeUnknownSync(WorldPositionSchema)({
        dimension: INITIAL_DIMENSION,
        ...position(PositionAxis(0.5), PositionAxis(64), PositionAxis(0)),
      }),
      spawnedAt: SimulationTick(0),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      },
      experienceOrbs: { orbs: [orb] },
    }))
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(1)))
    await Effect.runPromise(Ref.set(harness.state.lastExperienceOrbPickupTick, SimulationTick(1)))

    await harness.run(0 as DeltaTimeSecs)

    expect(harness.commits()).toBe(0)
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))).state.orbs).toStrictEqual([orb])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingExperienceOrbAbsorptions))).toStrictEqual([])
  })

  it('leaves a positioned XP orb outside the attraction radius untouched', async () => {
    const orb = {
      id: EntityId('test:out-of-range-xp-orb'),
      value: Result.getOrThrow(createExperienceOrbValue(2)),
      position: Schema.decodeUnknownSync(WorldPositionSchema)({
        dimension: INITIAL_DIMENSION,
        ...position(PositionAxis(12), PositionAxis(64), PositionAxis(0)),
      }),
      spawnedAt: SimulationTick(0),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      },
      experienceOrbs: { orbs: [orb] },
    }))
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(1)))

    await harness.run(makeDeltaTimeSecs(0.05))

    expect(harness.commits()).toBe(0)
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))).state.orbs).toStrictEqual([orb])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingExperienceOrbAbsorptions))).toStrictEqual([])
  })

  it('records a rejected owner commit when moving an attracted XP orb', async () => {
    const orb = {
      id: EntityId('test:xp-orb-movement-commit-rejected'),
      value: Result.getOrThrow(createExperienceOrbValue(2)),
      position: Schema.decodeUnknownSync(WorldPositionSchema)({
        dimension: INITIAL_DIMENSION,
        ...position(PositionAxis(5), PositionAxis(64), PositionAxis(0)),
      }),
      spawnedAt: SimulationTick(0),
    }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      rejectCommit: true,
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      },
      experienceOrbs: { orbs: [orb] },
    }))
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(1)))

    await harness.run(makeDeltaTimeSecs(0.05))

    expect(harness.commits()).toBe(1)
    expect((await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))).state.orbs).toStrictEqual([orb])
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toMatchObject([{
      _tag: 'Failed',
      operation: 'WorldCommit',
      subject: 'ExperienceOrb',
      error: { _tag: 'WorldRevisionConflict' },
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingExperienceOrbAbsorptions))).toStrictEqual([])
  })

  it('attracts and automatically picks up an XP orb, mending an equipped helmet before crediting leftover XP', async () => {
    // Java Edition 26.3 Mending repairs 2 durability per XP: https://minecraft.wiki/w/Mending
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const orbId = EntityId('test:mending-xp-orb')
    const orbValue = Result.getOrThrow(createExperienceOrbValue(5))
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      playerPose,
      playerStorage: mendingIronHelmetStorage(),
      vitals: SPAWN_VITALS,
      experienceOrbs: {
        orbs: [{
          id: EntityId('test:legacy-unpositioned-experience-orb'),
          value: Result.getOrThrow(createExperienceOrbValue(1)),
        }, {
          id: orbId,
          value: orbValue,
          position: Schema.decodeUnknownSync(WorldPositionSchema)({
            dimension: INITIAL_DIMENSION,
            ...position(PositionAxis(1.02), PositionAxis(64), PositionAxis(0)),
          }),
          spawnedAt: SimulationTick(0),
        }],
      },
    }))
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(1)))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)

    await harness.run(makeDeltaTimeSecs(0.05))

    const storageAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const vitalsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const orbsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))
    const executions = await Effect.runPromise(Ref.get(harness.state.experienceOrbAbsorptionExecutions))
    const helmet = storageAfter.state.equipment.slots.head

    expect(harness.commits()).toBe(2)
    expect(storageAfter.revision).toBe(revisionBefore + 2)
    expect(vitalsAfter.revision).toBe(revisionBefore + 2)
    expect(orbsAfter.revision).toBe(revisionBefore + 2)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toContain(GAMEPLAY_PLAYER_STORAGE_OWNER_ID)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toContain(GAMEPLAY_VITALS_OWNER_ID)
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toContain(GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID)
    expect(helmet?.durability).toStrictEqual({ current: 165, max: 165 })
    expect(vitalsAfter.state.vitals.totalExperience).toBe(4)
    expect(orbsAfter.state.orbs).toStrictEqual([{
      id: EntityId('test:legacy-unpositioned-experience-orb'),
      value: Result.getOrThrow(createExperienceOrbValue(1)),
    }])
    expect(await Effect.runPromise(Ref.get(harness.state.lastExperienceOrbPickupTick))).toBe(SimulationTick(1))
    expect(await Effect.runPromise(Ref.get(harness.state.pendingExperienceOrbAbsorptions))).toStrictEqual([])
    expect(executions).toMatchObject([{
      request: {
        actor: EntityId('mx-gameplay:player-avatar'),
        orb: orbId,
        tick: SimulationTick(1),
      },
      outcome: { _tag: 'Completed' },
    }])
  })

  it('consumes an XP orb completely when Mending repairs exactly its full durability value', async () => {
    // Java Edition 26.3 Mending repairs 2 durability per XP; a 5-XP orb repairs
    // this helmet's 10 missing durability and leaves no XP to credit.
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const orbId = EntityId('test:mending-full-consumption-orb')
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      playerPose,
      playerStorage: mendingIronHelmetStorage(155),
      vitals: SPAWN_VITALS,
      experienceOrbs: {
        orbs: [{
          id: orbId,
          value: Result.getOrThrow(createExperienceOrbValue(5)),
          position: Schema.decodeUnknownSync(WorldPositionSchema)({
            dimension: INITIAL_DIMENSION,
            ...position(PositionAxis(1.02), PositionAxis(64), PositionAxis(0)),
          }),
          spawnedAt: SimulationTick(0),
        }],
      },
    }))
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(1)))

    await harness.run(makeDeltaTimeSecs(0.05))

    const storageAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const vitalsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const orbsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))

    expect(storageAfter.state.equipment.slots.head?.durability).toStrictEqual({ current: 165, max: 165 })
    expect(vitalsAfter.state.vitals.totalExperience).toBe(0)
    expect(orbsAfter.state.orbs).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.experienceOrbAbsorptionExecutions))).toMatchObject([{
      request: { orb: orbId },
      outcome: { _tag: 'Completed', result: [{ _tag: 'ExperienceCollected', amount: 5, orb: orbId }] },
    }])
  })

  it('automatically absorbs the nearest XP orb among multiple nearby orbs', async () => {
    const firstOrbId = EntityId('test:nearest-owner-pickup-first')
    const secondOrbId = EntityId('test:nearest-owner-pickup-second')
    const nearestOrbId = EntityId('test:nearest-owner-pickup-last')
    const orbValue = Result.getOrThrow(createExperienceOrbValue(2))
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      },
      vitals: SPAWN_VITALS,
      experienceOrbs: {
        orbs: [
          {
            id: firstOrbId,
            value: orbValue,
            position: Schema.decodeUnknownSync(WorldPositionSchema)({
              dimension: INITIAL_DIMENSION,
              ...position(PositionAxis(0.5), PositionAxis(64), PositionAxis(0)),
            }),
          },
          {
            id: secondOrbId,
            value: orbValue,
            position: Schema.decodeUnknownSync(WorldPositionSchema)({
              dimension: INITIAL_DIMENSION,
              ...position(PositionAxis(0.8), PositionAxis(64), PositionAxis(0)),
            }),
          },
          {
            id: nearestOrbId,
            value: orbValue,
            position: Schema.decodeUnknownSync(WorldPositionSchema)({
              dimension: INITIAL_DIMENSION,
              ...position(PositionAxis(0.2), PositionAxis(64), PositionAxis(0)),
            }),
          },
        ],
      },
    }))
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(8)))

    await Effect.runPromise(makeEntitiesStage(harness.context).run(makeDeltaTimeSecs(0)).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    const vitalsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const orbsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))
    expect(harness.commits()).toBe(1)
    expect(vitalsAfter.state.vitals.totalExperience).toBe(2)
    expect(orbsAfter.state.orbs.map(({ id }) => id)).toStrictEqual([firstOrbId, secondOrbId])
    expect(harness.lastRequest()?.changes.map(({ ownerId }) => ownerId)).toStrictEqual([
      GAMEPLAY_VITALS_OWNER_ID,
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
    ])
    expect(await Effect.runPromise(Ref.get(harness.state.lastExperienceOrbPickupTick)))
      .toBe(SimulationTick(8))
    expect(await Effect.runPromise(Ref.get(harness.state.experienceOrbAbsorptionExecutions))).toMatchObject([{
      request: { orb: nearestOrbId, tick: SimulationTick(8) },
      outcome: { _tag: 'Completed', result: [{ _tag: 'ExperienceCollected', amount: 2, orb: nearestOrbId }] },
    }])
  })

  it('absorbs one orb from a stacked XP orb and keeps the remaining count', async () => {
    const orbId = EntityId('test:stacked-xp-orb')
    const orbValue = Result.getOrThrow(createExperienceOrbValue(5))
    const orbCount = Result.getOrThrow(Schema.decodeUnknownResult(ExperienceOrbCountSchema)(2))
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      experienceOrbs: { orbs: [{ id: orbId, value: orbValue, count: orbCount }] },
    }))
    const request = {
      actor: EntityId('test:player'),
      orb: orbId,
      tick: 4,
      position: { dimension: INITIAL_DIMENSION, x: 0, y: 64, z: 0 },
    }
    await Effect.runPromise(requestExperienceOrbAbsorption(harness.state, request))

    await harness.run(0 as DeltaTimeSecs)

    const orbsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))
    const vitalsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    expect(orbsAfter.state.orbs).toStrictEqual([{ id: orbId, value: orbValue, count: 1 }])
    expect(vitalsAfter.state.vitals.totalExperience).toBe(5)
    expect(await Effect.runPromise(Ref.get(harness.state.experienceOrbAbsorptionExecutions))).toMatchObject([{
      request,
      outcome: { _tag: 'Completed', result: [{ _tag: 'ExperienceCollected', amount: 5, orb: orbId }] },
    }])
  })

  it('commits registered XP-orb absorption once and requeues after an atomic rejection', async () => {
    const orbId = EntityId('test:xp-orb')
    const orbValue = Result.getOrThrow(createExperienceOrbValue(5))
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      rejectCommit: true,
      experienceOrbs: { orbs: [{ id: orbId, value: orbValue }] },
    }))
    const request = {
      actor: EntityId('test:player'),
      orb: orbId,
      tick: 3,
      position: { dimension: INITIAL_DIMENSION, x: 0, y: 64, z: 0 },
    }
    await Effect.runPromise(requestExperienceOrbAbsorption(harness.state, request))
    const vitalsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const orbsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)

    await harness.run(0 as DeltaTimeSecs)

    expect(harness.commits()).toBe(1)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))).toStrictEqual(vitalsBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))).toStrictEqual(orbsBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingExperienceOrbAbsorptions))).toEqual([request])
    expect(await Effect.runPromise(Ref.get(harness.state.experienceOrbAbsorptionExecutions))).toStrictEqual([])

    harness.rejectCommits(false)
    await harness.run(0 as DeltaTimeSecs)

    const vitalsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const orbsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))
    const executions = await Effect.runPromise(Ref.get(harness.state.experienceOrbAbsorptionExecutions))
    expect(harness.commits()).toBe(2)
    expect(vitalsAfter.state.vitals.totalExperience).toBe(5)
    expect(orbsAfter.state.orbs).toStrictEqual([])
    expect(vitalsAfter.revision).toBe(revisionBefore + 1)
    expect(orbsAfter.revision).toBe(revisionBefore + 1)
    expect(executions).toMatchObject([{
      request,
      outcome: {
        _tag: 'Completed',
        result: [{ _tag: 'ExperienceCollected', amount: 5, orb: orbId }],
      },
    }])
  })

  it('requeues XP-orb absorption after a valid snapshot revision mismatch', async () => {
    const orbId = EntityId('test:xp-orb-revision-mismatch')
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      experienceOrbs: { orbs: [{ id: orbId, value: Result.getOrThrow(createExperienceOrbValue(4)) }] },
    }))
    const request = {
      actor: EntityId('test:player'),
      orb: orbId,
      tick: 9,
      position: { dimension: INITIAL_DIMENSION, x: 0, y: 64, z: 0 },
    }
    await Effect.runPromise(requestExperienceOrbAbsorption(harness.state, request))
    const vitalsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const orbsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    harness.mismatchNextSnapshot(GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID)

    await harness.run(0 as DeltaTimeSecs)

    expect(harness.mismatchedSnapshots()).toBe(1)
    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))).toStrictEqual(vitalsBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))).toStrictEqual(orbsBefore)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingExperienceOrbAbsorptions))).toStrictEqual([request])
    expect(await Effect.runPromise(Ref.get(harness.state.experienceOrbAbsorptionExecutions))).toStrictEqual([])
  })

  it('requeues XP-orb absorption when the player-storage snapshot races, then retries successfully', async () => {
    const orbId = EntityId('test:xp-orb-storage-revision-mismatch')
    const orbValue = Result.getOrThrow(createExperienceOrbValue(4))
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      experienceOrbs: { orbs: [{ id: orbId, value: orbValue }] },
    }))
    const request = {
      actor: EntityId('test:player'),
      orb: orbId,
      tick: 10,
      position: { dimension: INITIAL_DIMENSION, x: 0, y: 64, z: 0 },
    }
    await Effect.runPromise(requestExperienceOrbAbsorption(harness.state, request))
    const revisionBefore = await Effect.runPromise(harness.coordinator.revision)
    harness.mismatchNextSnapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID)

    await harness.run(0 as DeltaTimeSecs)

    expect(harness.mismatchedSnapshots()).toBe(1)
    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.revision)).toBe(revisionBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingExperienceOrbAbsorptions))).toStrictEqual([request])
    expect(await Effect.runPromise(Ref.get(harness.state.experienceOrbAbsorptionExecutions))).toStrictEqual([])

    await harness.run(0 as DeltaTimeSecs)

    const vitalsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const orbsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))
    expect(harness.commits()).toBe(1)
    expect(vitalsAfter.state.vitals.totalExperience).toBe(4)
    expect(orbsAfter.state.orbs).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.pendingExperienceOrbAbsorptions))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.experienceOrbAbsorptionExecutions))).toMatchObject([{
      request,
      outcome: { _tag: 'Completed', result: [{ _tag: 'ExperienceCollected', amount: 4, orb: orbId }] },
    }])
  })

  it('keeps XP-orb absorption typed when its owner is not registered', async () => {
    const orbId = EntityId('test:xp-orb-unregistered')
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      experienceOrbs: { orbs: [{ id: orbId, value: Result.getOrThrow(createExperienceOrbValue(3)) }] },
    }))
    const request = {
      actor: EntityId('test:player'),
      orb: orbId,
      tick: 5,
      position: { dimension: INITIAL_DIMENSION, x: 0, y: 64, z: 0 },
    }
    await Effect.runPromise(requestExperienceOrbAbsorption(harness.state, request))
    const { experienceOrbsOwnerId: _omittedOwner, ...commitWithoutOrbOwner } = harness.context.commit!
    const context: GameplayStageContext = {
      ...harness.context,
      commit: commitWithoutOrbOwner,
    }

    await Effect.runPromise(makeEntitiesStage(context).run(0 as DeltaTimeSecs).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(Ref.get(harness.state.experienceOrbAbsorptionExecutions))).toMatchObject([
      { request, outcome: { _tag: 'Unsupported', reason: 'OwnerRegistrationUnavailable' } },
    ])
  })

  it.each([0, 27, 35] as const)('uses Mending on the damaged pickaxe selected in slot %i before crediting the remaining XP', async (heldSlot) => {
    const playerPose = {
      ...INITIAL_PLAYER_POSE,
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    }
    const orbId = EntityId('test:mending-main-hand-xp-orb')
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      playerPose,
      playerStorage: mendingIronPickaxeStorage([heldSlot]),
      vitals: SPAWN_VITALS,
      experienceOrbs: {
        orbs: [{
          id: orbId,
          value: Result.getOrThrow(createExperienceOrbValue(3)),
          position: Schema.decodeUnknownSync(WorldPositionSchema)({
            dimension: INITIAL_DIMENSION,
            ...position(PositionAxis(1.02), PositionAxis(64), PositionAxis(0)),
          }),
          spawnedAt: SimulationTick(0),
        }],
      },
    }))
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(1)))
    await Effect.runPromise(Ref.set(harness.state.selectedHotbarSlot, heldSlot))

    await harness.run(makeDeltaTimeSecs(0.05))

    const storageAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const vitalsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const orbsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))

    expect(storageAfter.state.inventoryDurability[heldSlot]).toStrictEqual({ current: 250, max: 250 })
    expect(vitalsAfter.state.vitals.totalExperience).toBe(0)
    expect(orbsAfter.state.orbs).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.experienceOrbAbsorptionExecutions))).toMatchObject([{
      request: { orb: orbId },
      outcome: { _tag: 'Completed', result: [{ _tag: 'ExperienceCollected', amount: 3, orb: orbId }] },
    }])
  })

  it.each([
    { held: 'another item', selectedSlot: 28 },
    { held: 'an empty slot', selectedSlot: 29 },
    { held: 'nothing selected', selectedSlot: undefined },
  ] as const)('leaves unselected Mending tools damaged and credits all XP with $held', async ({ selectedSlot }) => {
    const orbId = EntityId('test:mending-unselected-xp-orb')
    const damaged = mendingIronPickaxeStorage([0, 27])
    const slots = [...damaged.inventory.slots]
    slots[28] = Result.getOrThrow(itemStack('wheat', StackCount(1)))
    const playerStorage = { ...damaged, inventory: { ...damaged.inventory, slots } }
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      },
      playerStorage,
      vitals: SPAWN_VITALS,
      experienceOrbs: {
        orbs: [{
          id: orbId,
          value: Result.getOrThrow(createExperienceOrbValue(3)),
          position: Schema.decodeUnknownSync(WorldPositionSchema)({
            dimension: INITIAL_DIMENSION,
            ...position(PositionAxis(1.02), PositionAxis(64), PositionAxis(0)),
          }),
          spawnedAt: SimulationTick(0),
        }],
      },
    }))
    await Effect.runPromise(Ref.set(harness.state.tickCount, SimulationTick(1)))
    await Effect.runPromise(Ref.set(harness.state.selectedHotbarSlot, selectedSlot))

    await harness.run(makeDeltaTimeSecs(0.05))

    const storageAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    ))
    const vitalsAfter = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    expect(storageAfter.state.inventoryDurability).toStrictEqual(playerStorage.inventoryDurability)
    expect(vitalsAfter.state.vitals.totalExperience).toBe(3)
  })

  it('records an unknown registered-orb snapshot as a typed failure without consuming the request', async () => {
    const orbId = EntityId('test:xp-orb-missing-owner')
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      experienceOrbs: { orbs: [{ id: orbId, value: Result.getOrThrow(createExperienceOrbValue(3)) }] },
    }))
    const request = {
      actor: EntityId('test:player'),
      orb: orbId,
      tick: 6,
      position: { dimension: INITIAL_DIMENSION, x: 0, y: 64, z: 0 },
    }
    await Effect.runPromise(requestExperienceOrbAbsorption(harness.state, request))
    const context: GameplayStageContext = {
      ...harness.context,
      commit: {
        ...harness.context.commit!,
        experienceOrbsOwnerId: makeReplicatedOwnerId('test:unknown-experience-orbs-owner'),
      },
    }

    await Effect.runPromise(makeEntitiesStage(context).run(0 as DeltaTimeSecs).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingExperienceOrbAbsorptions))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.experienceOrbAbsorptionExecutions))).toMatchObject([
      { request, outcome: { _tag: 'Failed', error: { _tag: 'ReplicatedOwnerUnknown' } } },
    ])
  })

  it('records player-storage snapshot failure for a registered XP-orb absorption', async () => {
    const orbId = EntityId('test:xp-orb-storage-snapshot-failure')
    const harness = await Effect.runPromise(makeHarness({
      entity: null,
      experienceOrbs: { orbs: [{ id: orbId, value: Result.getOrThrow(createExperienceOrbValue(3)) }] },
    }))
    const request = {
      actor: EntityId('test:player'),
      orb: orbId,
      tick: 11,
      position: { dimension: INITIAL_DIMENSION, x: 0, y: 64, z: 0 },
    }
    await Effect.runPromise(requestExperienceOrbAbsorption(harness.state, request))
    const context: GameplayStageContext = {
      ...harness.context,
      commit: {
        ...harness.context.commit!,
        playerStorageOwnerId: makeReplicatedOwnerId('test:unregistered-player-storage-owner'),
      },
    }

    await Effect.runPromise(makeEntitiesStage(context).run(0 as DeltaTimeSecs).pipe(
      Effect.provide(FrameServicesLayer),
    ))

    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(Ref.get(harness.state.pendingExperienceOrbAbsorptions))).toStrictEqual([])
    expect(await Effect.runPromise(Ref.get(harness.state.experienceOrbAbsorptionExecutions))).toMatchObject([{
      request,
      outcome: { _tag: 'Failed', error: { _tag: 'ReplicatedOwnerUnknown' } },
    }])
  })

  it('reports a requested XP orb missing from the registered owner without committing', async () => {
    const orbId = EntityId('test:xp-orb-not-in-owner')
    const harness = await Effect.runPromise(makeHarness({ entity: null }))
    const request = {
      actor: EntityId('test:player'),
      orb: orbId,
      tick: 7,
      position: { dimension: INITIAL_DIMENSION, x: 0, y: 64, z: 0 },
    }
    await Effect.runPromise(requestExperienceOrbAbsorption(harness.state, request))
    const vitalsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    const orbsBefore = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))

    await harness.run(0 as DeltaTimeSecs)

    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID,
      ExperienceOrbVitalsOwnerSnapshotSchema,
    ))).toStrictEqual(vitalsBefore)
    expect(await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      ExperienceOrbOwnerSnapshotSchema,
    ))).toStrictEqual(orbsBefore)
    expect(await Effect.runPromise(Ref.get(harness.state.experienceOrbAbsorptionExecutions))).toMatchObject([
      { request, outcome: { _tag: 'Failed', error: { _tag: 'ExperienceOrbUnavailable', reason: 'missing-orb', orb: orbId } } },
    ])
  })
})

describe('entities stage arithmetic fault boundaries', () => {
  it('preserves an overflowing-distance mob while a neighbouring zombie advances', async () => {
    const distant: MobEntity = {
      id: EntityId('fault:distance-overflow'), kind: EntityKind('unruled'),
      feetPosition: position(PositionAxis(Number.MAX_VALUE), PositionAxis(Number.MAX_VALUE), PositionAxis(0)),
      healthPoints: EntityHealthPoints(20), behaviour: undefined,
    }
    const zombie = zombieAt(1, 64)
    const harness = await Effect.runPromise(makeHarness({
      entities: [distant, zombie],
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)) },
    }))
    await harness.run(makeDeltaTimeSecs(0))
    const after = (await Effect.runPromise(strictRoster(harness.coordinator))).state.entities
    expect(after.find(({ id }) => id === distant.id)?.feetPosition).toStrictEqual(distant.feetPosition)
    expect(after.find(({ id }) => id === distant.id)?.healthPoints).toBe(20)
    expect(after.find(({ id }) => id === zombie.id)?.behaviour).toMatchObject({ _tag: 'HostileMob', ageTicks: 1 })
    expect((await Effect.runPromise(Ref.get(harness.state.entityStageFaults))).pending).toContainEqual({
      _tag: 'MobFrameRuleFault', entityId: distant.id,
      failure: { _tag: 'InvalidDespawnCandidate', field: 'distanceToPlayerBlocks' },
    })
  })

  it('records blast-distance overflow for a legacy TNT roster entry while committing the creeper detonation', async () => {
    const creeper: MobEntity = {
      ...creeperAt(0, 64),
      behaviour: { _tag: 'Lit', burnedSecs: 1.49 },
    }
    const distant: MobEntity = {
      id: EntityId('fault:blast-distance-overflow'), kind: PRIMED_TNT_KIND,
      feetPosition: position(PositionAxis(Number.MAX_VALUE), PositionAxis(64), PositionAxis(Number.MAX_VALUE)),
      healthPoints: EntityHealthPoints(20), behaviour: FRESH_PRIMED_TNT,
    }
    const harness = await Effect.runPromise(makeHarness({
      entities: [creeper, distant],
      playerPose: {
        ...INITIAL_PLAYER_POSE,
        feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      },
    }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const after = (await Effect.runPromise(strictRoster(harness.coordinator))).state.entities
    expect(after.map(({ id }) => id)).toStrictEqual([distant.id])
    expect(after[0]?.healthPoints).toBe(20)
    expect(after[0]?.feetPosition).toStrictEqual(distant.feetPosition)
    expect((await Effect.runPromise(Ref.get(harness.state.entityStageFaults))).pending).toContainEqual({
      _tag: 'MobRosterDamageFault', entityId: distant.id,
      failure: { _tag: 'InvalidExplosionInput', field: 'distanceToCentre' },
    })
    expect(harness.commits()).toBe(1)
  })

  it('records a malformed offered spawn position before committing its roster candidate', async () => {
    const harness = await Effect.runPromise(makeHarness({ entity: null }))
    const before = await Effect.runPromise(strictRoster(harness.coordinator))
    await Effect.runPromise(requestMobSpawn(harness.state, {
      candidate: {
        groundBlock: STONE, footBlock: AIR_BLOCK_ID, headBlock: AIR_BLOCK_ID,
        blockLight: 0, skyLight: SkyLightLevel(0), biome: 'PLAINS', timeOfDay: 0.9,
        distanceToPlayerBlocksXZ: 30,
      },
      kind: CREEPER_KIND,
      feetPosition: { x: Number.NaN, y: 64, z: 0 } as Parameters<typeof requestMobSpawn>[1]['feetPosition'],
    }))
    await harness.run(makeDeltaTimeSecs(0))
    expect(await Effect.runPromise(strictRoster(harness.coordinator))).toStrictEqual(before)
    expect(harness.commits()).toBe(0)
    expect(await Effect.runPromise(Ref.get(harness.state.operationFailures))).toContainEqual({
      _tag: 'Failed', operation: 'PlanBuild', subject: 'Entities',
      error: { _tag: 'InvalidSpawnCandidate', field: 'feetPosition' },
    })
  })

})

describe('creeper line of sight and blast exposure', () => {
  const GLASS = Option.getOrThrow(blockIdOf('glass'))
  const at = (x: number, y: number, z: number) => position(PositionAxis(x), PositionAxis(y), PositionAxis(z))
  const wall = (x: number, height: number) => Array.from({ length: height }, (_, dy) =>
    [1, 2, 3].map((z) => [blockPosition(BlockAxis(x), BlockAxis(64 + dy), BlockAxis(z)), GLASS] as const),
  ).flat()
  const scene = async (
    fuse: Readonly<{ _tag: 'Dormant' }> | Readonly<{ _tag: 'Lit'; burnedSecs: number }>,
    blocks: ReadonlyArray<readonly [ReturnType<typeof blockPosition>, BlockId]>,
    bystanders: ReadonlyArray<MobEntity> = [],
    { creeperFeet = at(2.5, 64, 2.5), playerFeet = at(0.5, 64, 2.5) } = {},
  ) => {
    const harness = await Effect.runPromise(makeHarness({
      entities: [{ ...creeperAt(0, 64), feetPosition: creeperFeet, behaviour: fuse }, ...bystanders],
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: playerFeet },
      blocks,
    }))
    await harness.run(makeDeltaTimeSecs(0.02))
    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    const vitals = await Effect.runPromise(harness.coordinator.snapshot(
      GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema,
    ))
    return {
      entity: (id: string) => roster.state.entities.find((entity) => entity.id === id),
      playerHealth: vitals.state.vitals.healthPoints,
      faults: await Effect.runPromise(drainGameplayEntityStageFaults(harness.state)),
    }
  }
  const fuseOf = (entity: MobEntity | undefined) =>
    isHostileMobSnapshot(entity?.behaviour) ? entity.behaviour.behaviour : entity?.behaviour
  const zombie = { ...zombieAt(0, 64), feetPosition: at(4.5, 64, 2.5) }

  it('lights a creeper that can see the player', async () => {
    const open = await scene({ _tag: 'Dormant' }, [])
    expect(fuseOf(open.entity('test:creeper'))).toStrictEqual({ _tag: 'Lit', burnedSecs: 0.05 })
  })

  it('keeps a creeper unlit and records the fault when its sight ray reads a corrupt chunk', async () => {
    const harness = await Effect.runPromise(makeHarness({
      entities: [{ ...creeperAt(0, 64), feetPosition: at(2.5, 64, 2.5), behaviour: { _tag: 'Dormant' } }],
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: at(0.5, 64, 2.5) },
      shortChunkBuffer: true,
    }))
    await harness.run(makeDeltaTimeSecs(0.02))
    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(fuseOf(roster.state.entities[0])).toStrictEqual({ _tag: 'Dormant' })
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(
      expect.objectContaining({
        _tag: 'EntityWorldDataFault', source: 'CreeperSight',
        failure: expect.objectContaining({ _tag: 'EntityWorldCorruptBuffer' }),
      }),
    )
  })

  it('does not light a creeper behind glass', async () => {
    const behindGlass = await scene({ _tag: 'Dormant' }, wall(1, 2))
    expect(fuseOf(behindGlass.entity('test:creeper'))).toStrictEqual({ _tag: 'Dormant' })
  })

  it('puts a lit fuse out when glass comes between the creeper and the player', async () => {
    const behindGlass = await scene({ _tag: 'Lit', burnedSecs: 1.49 }, wall(1, 2))
    expect(fuseOf(behindGlass.entity('test:creeper'))).toStrictEqual({ _tag: 'Dormant' })
    expect(behindGlass.playerHealth).toBe(20)
  })

  it('does not light a creeper whose eye is in an unloaded cell', async () => {
    const harness = await Effect.runPromise(makeHarness({
      entities: [{ ...creeperAt(0, 64), feetPosition: at(16.5, 64, 2.5), behaviour: { _tag: 'Dormant' } }],
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: at(15.5, 64, 2.5) },
    }))
    await harness.run(makeDeltaTimeSecs(0.02))
    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(fuseOf(roster.state.entities[0])).toStrictEqual({ _tag: 'Dormant' })
  })

  it('leaves one point of damage for a mob sampled only from unloaded cells', async () => {
    const harness = await Effect.runPromise(makeHarness({
      entities: [
        { ...creeperAt(0, 64), feetPosition: at(14.5, 64, 2.5), behaviour: { _tag: 'Lit', burnedSecs: 1.49 } },
        { ...zombie, feetPosition: at(16.5, 64, 2.5) },
      ],
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: at(12.5, 64, 2.5) },
    }))
    await harness.run(makeDeltaTimeSecs(0.02))
    const roster = await Effect.runPromise(strictRoster(harness.coordinator))
    expect(roster.state.entities.find((entity) => entity.id === 'test:zombie')?.healthPoints).toBe(19)
  })

  it('leaves one point of damage for a mob completely behind glass', async () => {
    const open = await scene({ _tag: 'Lit', burnedSecs: 1.49 }, [], [zombie])
    const shielded = await scene({ _tag: 'Lit', burnedSecs: 1.49 }, wall(3, 3), [zombie])
    expect(open.entity('test:zombie')).toBeUndefined()
    expect(shielded.entity('test:zombie')?.healthPoints).toBe(19)
  })

  const SLAB = Option.getOrThrow(blockIdOf('stone_slab'))
  const slabAt = (x: number, y: number, z: number) =>
    [blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)), SLAB] as const

  it('shields a mob standing on a slab floor from a blast below it', async () => {
    const floor = [0, 1, 2, 3, 4, 5, 6].flatMap((x) => [0, 1, 2, 3, 4].map((z) => slabAt(x, 66, z)))
    const above = { ...zombie, feetPosition: at(4.5, 66.5, 2.5) }
    const shielded = await scene({ _tag: 'Lit', burnedSecs: 1.49 }, floor, [above])
    expect(shielded.entity('test:zombie')?.healthPoints).toBe(19)
  })

  it('shields the part of a body inside a slab from a level blast', async () => {
    const sunk = { creeperFeet: at(2.5, 64.25, 2.5), playerFeet: at(0.5, 64.25, 2.5) }
    const open = await scene({ _tag: 'Lit', burnedSecs: 1.49 }, [], [], sunk)
    const covered = await scene({ _tag: 'Lit', burnedSecs: 1.49 }, [slabAt(0, 64, 2)], [], sunk)
    expect(covered.playerHealth).toBeGreaterThan(open.playerHealth)
  })

  it('does not let the slab underfoot shield the player from a blast above it', async () => {
    const raised = { creeperFeet: at(2.5, 65.5, 2.5), playerFeet: at(0.5, 64.5, 2.5) }
    const open = await scene({ _tag: 'Lit', burnedSecs: 1.49 }, [], [], raised)
    const standing = await scene({ _tag: 'Lit', burnedSecs: 1.49 }, [slabAt(0, 64, 2)], [], raised)
    expect(open.playerHealth).toBeLessThan(20)
    expect(standing.playerHealth).toBe(open.playerHealth)
  })

  it('records the fault when a blast exposure ray reads a corrupt chunk', async () => {
    const harness = await Effect.runPromise(makeHarness({
      entity: null, projectileService: true, shortChunkBuffer: true,
      playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: at(9.5, 64, 8) },
    }))
    await seedPendingMobProjectileImpact(harness.coordinator, { kind: GHAST_KIND, point: at(8, 64, 8) })
    await harness.run(makeDeltaTimeSecs(0.05))
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(
      expect.objectContaining({
        _tag: 'EntityWorldDataFault', source: 'BlastExposure',
        failure: expect.objectContaining({ _tag: 'EntityWorldCorruptBuffer' }),
      }),
    )
  })

  it('leaves a mob outside the radius unread and unharmed', async () => {
    const distant = { ...zombieAt(0, 64), feetPosition: at(40.5, 64, 2.5) }
    const blasted = await scene({ _tag: 'Lit', burnedSecs: 1.49 }, [], [distant])
    expect(blasted.entity('test:zombie')?.healthPoints).toBe(20)
    expect(blasted.faults).toStrictEqual([])
  })

  it('scales player damage by the part of the body the blast can reach', async () => {
    const open = await scene({ _tag: 'Lit', burnedSecs: 1.49 }, [])
    const covered = await scene({ _tag: 'Lit', burnedSecs: 1.49 }, wall(1, 1))
    expect(covered.playerHealth).toBeGreaterThan(open.playerHealth)
    expect(covered.playerHealth).toBeLessThan(20)
  })
})

describe('playerInvulnerable', () => {
  const playerPose = {
    ...INITIAL_PLAYER_POSE,
    feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
  }
  type Harness = Awaited<ReturnType<typeof runMakeHarness>>
  const runMakeHarness = (options: NonNullable<Parameters<typeof makeHarness>[0]>) =>
    Effect.runPromise(makeHarness(options))
  const playerState = (harness: Harness) => Effect.runPromise(Effect.all({
    vitals: harness.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
    storage: harness.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
    damages: Ref.get(harness.state.playerDamages),
    fire: Ref.get(harness.state.fireLifecycle),
  }))
  const expectDamagedUnless = (
    playerInvulnerable: boolean,
    before: Awaited<ReturnType<typeof playerState>>,
    after: Awaited<ReturnType<typeof playerState>>,
  ) => {
    if (playerInvulnerable) {
      expect(after.vitals.state).toStrictEqual(before.vitals.state)
      expect(after.storage.state).toStrictEqual(before.storage.state)
      expect(after.damages).toStrictEqual([])
    } else {
      expect(after.vitals.state.vitals.healthPoints).toBeLessThan(before.vitals.state.vitals.healthPoints)
      expect(after.damages.length).toBeGreaterThan(0)
    }
  }

  it.each([false, true])('mob contact, invulnerable=%s', async (playerInvulnerable) => {
    const harness = await runMakeHarness({
      entity: zombieAt(1, 64), playerPose, playerStorage: equippedIronHelmetStorage(), playerInvulnerable,
    })
    const before = await playerState(harness)

    await harness.run(makeDeltaTimeSecs(0.25))

    expectDamagedUnless(playerInvulnerable, before, await playerState(harness))
  })

  it.each([
    [SKELETON_KIND, false], [SKELETON_KIND, true], [BLAZE_KIND, false], [BLAZE_KIND, true],
  ] as const)('%s projectile impact, invulnerable=%s', async (kind, playerInvulnerable) => {
    const harness = await runMakeHarness({
      entity: null, projectileService: true, playerPose, playerStorage: equippedIronHelmetStorage(), playerInvulnerable,
    })
    const id = await seedPendingMobProjectileImpact(harness.coordinator, { kind })
    const before = await playerState(harness)

    await harness.run(makeDeltaTimeSecs(0.05))

    const after = await playerState(harness)
    expectDamagedUnless(playerInvulnerable, before, after)
    expect((await Effect.runPromise(strictRoster(harness.coordinator))).state.pendingMobProjectileImpacts ?? [])
      .not.toContainEqual(expect.objectContaining({ id }))
    expect(after.fire.burningActors ?? []).toHaveLength(kind === BLAZE_KIND && !playerInvulnerable ? 1 : 0)
  })

  it.each([false, true])('witch potion, invulnerable=%s', async (playerInvulnerable) => {
    const harness = await runMakeHarness({
      entity: null, projectileService: true, statusEffects: true, playerPose, playerInvulnerable,
    })
    await seedPendingMobProjectileImpact(harness.coordinator, { kind: WITCH_KIND })

    await harness.run(makeDeltaTimeSecs(0.05))

    const status = await Effect.runPromise(
      harness.coordinator.snapshot(GAMEPLAY_STATUS_EFFECTS_OWNER_ID, StatusEffectStateSchema),
    )
    expect(status.state.effects.map(({ type }) => type)).toStrictEqual(playerInvulnerable ? [] : ['poison'])
  })

  it.each([false, true])('creeper explosion, invulnerable=%s', async (playerInvulnerable) => {
    const { harness } = await makeMobBlastHarness([], playerInvulnerable)
    const before = await playerState(harness)

    await harness.run(makeDeltaTimeSecs(0.02))

    expectDamagedUnless(playerInvulnerable, before, await playerState(harness))
  })

  it.each([false, true])('TNT explosion, invulnerable=%s', async (playerInvulnerable) => {
    const harness = await runMakeHarness({
      entity: null,
      playerPose,
      playerStorage: equippedIronHelmetStorage(),
      playerInvulnerable,
      tnt: {
        tnts: [{
          id: EntityId('test:tnt-invulnerable'),
          dimension: INITIAL_DIMENSION,
          center: { x: 0, y: 64, z: 0 },
          state: { kind: 'primed', remainingFuseSecs: 0 },
        }],
      },
    })
    const before = await playerState(harness)

    await harness.run(makeDeltaTimeSecs(0.05))

    expect(harness.tntCommits()).toBe(1)
    expectDamagedUnless(playerInvulnerable, before, await playerState(harness))
  })

  it.each([false, true])('burning, invulnerable=%s', async (playerInvulnerable) => {
    const harness = await runMakeHarness({ entity: null, playerPose, playerInvulnerable })
    await Effect.runPromise(Ref.update(harness.state.fireLifecycle, (current) => ({
      ...current,
      burningActors: [{
        id: 'player', kind: 'player' as const, position: { x: 0, y: 64, z: 0 },
        remainingTicks: 100, damageCooldownTicks: 0,
      }],
    })))
    const before = await playerState(harness)

    await Effect.runPromise(makeFireStage(harness.context).run(makeDeltaTimeSecs(FIRE_TICK_INTERVAL_SECS))
      .pipe(Effect.provide(FrameServicesLayer)))

    expectDamagedUnless(playerInvulnerable, before, await playerState(harness))
  })
})

describe('mobs that read their surroundings', () => {
  const floor = () => Array.from({ length: 96 * 96 }, (_, index) =>
    [blockPosition(BlockAxis(index % 96 - 48), BlockAxis(63), BlockAxis(Math.floor(index / 96) - 48)), STONE] as const)
  const chunks = Array.from({ length: 36 }, (_, index) => `${index % 6 - 3},${Math.floor(index / 6) - 3}`)

  it('drowned water sensing stops on unsafe player coordinates', async () => {
    const target = position(PositionAxis(unsafeMovementX), PositionAxis(64), PositionAxis(0))
    const drowned: MobEntity = { id: EntityId('test:unsafe-drowned'), kind: EntityKind('drowned'), dimension: 'overworld',
      feetPosition: position(PositionAxis(1), PositionAxis(64), PositionAxis(0)), healthPoints: EntityHealthPoints(20),
      behaviour: hostileMobSnapshot(initialEcosystemMobState()) }
    const harness = await Effect.runPromise(makeHarness({ entity: drowned, playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: target } }))
    await Effect.runPromise(harness.time.setTimeOfDay(InterpolationFraction(0.5)))
    const exit = await Effect.runPromiseExit(harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)))
    expect(exit._tag).toBe('Success')
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(expect.objectContaining({
      _tag: 'EntityWorldDataFault', source: 'MobMovement', failure: expect.objectContaining({ _tag: 'EntityWorldInvalidCell' }),
    }))
  })

  it('drowned water sensing records an unreadable player cell', async () => {
    const drowned: MobEntity = { id: EntityId('test:unknown-water'), kind: EntityKind('drowned'), dimension: 'overworld',
      feetPosition: position(PositionAxis(1), PositionAxis(64), PositionAxis(0)), healthPoints: EntityHealthPoints(20),
      behaviour: hostileMobSnapshot(initialEcosystemMobState()) }
    const cell = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
    const blocks = [...floor(), [cell, STONE] as const]
    const harness = await Effect.runPromise(makeHarness({ entity: drowned, blocks, loadedChunks: chunks }))
    await Effect.runPromise(injectRawBlockId(harness.context.store, cell, BlockId(65_535)))
    await Effect.runPromise(harness.time.setTimeOfDay(InterpolationFraction(0.5)))
    await Effect.runPromise(harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)))
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(expect.objectContaining({
      _tag: 'EntityWorldDataFault', source: 'MobMovement', failure: expect.objectContaining({ _tag: 'EntityWorldUnregisteredBlockId' }),
    }))
  })

  it('drowned water sensing keeps a confirmed water contact when another cell is unreadable', async () => {
    const drowned: MobEntity = { id: EntityId('test:partial-water'), kind: EntityKind('drowned'), dimension: 'overworld',
      feetPosition: position(PositionAxis(1), PositionAxis(64), PositionAxis(0)), healthPoints: EntityHealthPoints(20),
      behaviour: hostileMobSnapshot(initialEcosystemMobState()) }
    const unreadable = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0))
    const water = blockPosition(BlockAxis(-1), BlockAxis(64), BlockAxis(0))
    const blocks = [...floor(), [unreadable, STONE] as const, [water, Option.getOrThrow(blockIdOf('water'))] as const]
    const harness = await Effect.runPromise(makeHarness({ entity: drowned, blocks, loadedChunks: chunks }))
    await Effect.runPromise(injectRawBlockId(harness.context.store, unreadable, BlockId(65_535)))
    await Effect.runPromise(harness.time.setTimeOfDay(InterpolationFraction(0.5)))
    await Effect.runPromise(harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)))
    expect((await Effect.runPromise(Ref.get(harness.state.playerDamages))).length).toBe(1)
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(expect.objectContaining({
      _tag: 'EntityWorldDataFault', source: 'MobMovement', failure: expect.objectContaining({ _tag: 'EntityWorldUnregisteredBlockId' }),
    }))
  })

  it('drowned water sensing records a block-state definition failure', async () => {
    const drowned: MobEntity = { id: EntityId('test:invalid-state-water'), kind: EntityKind('drowned'), dimension: 'overworld',
      feetPosition: position(PositionAxis(1), PositionAxis(64), PositionAxis(0)), healthPoints: EntityHealthPoints(20),
      behaviour: hostileMobSnapshot(initialEcosystemMobState()) }
    const harness = await Effect.runPromise(makeHarness({ entity: drowned, blocks: floor(), loadedChunks: chunks }))
    await Effect.runPromise(harness.time.setTimeOfDay(InterpolationFraction(0.5)))
    blockStateFaultInjection.enabled = true
    try {
      await Effect.runPromise(harness.stage.run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)))
    } finally {
      blockStateFaultInjection.enabled = false
    }
    expect(await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))).toContainEqual(expect.objectContaining({
      _tag: 'WorldDataFailure', source: 'MobMovement', operation: 'ReadBlockState',
    }))
  })

  it.each(['kelp', 'seagrass'] as const)('drowned targeting: %s counts as water', async (plant) => {
    const drowned: MobEntity = {
      id: EntityId('test:drowned-water-plant'), kind: EntityKind('drowned'), dimension: 'overworld',
      feetPosition: position(PositionAxis(1), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(initialEcosystemMobState()),
    }
    const block = Option.getOrThrow(blockIdOf(plant))
    const blocks = [...floor(), [blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0)), block] as const]
    const harness = await Effect.runPromise(makeHarness({ entity: drowned, blocks, loadedChunks: chunks }))
    await Effect.runPromise(harness.time.setTimeOfDay(InterpolationFraction(0.5)))
    await Effect.runPromise(makeEntitiesStage(harness.context).run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)))
    expect(await Effect.runPromise(Ref.get(harness.state.playerDamages))).toHaveLength(1)
  })

  it('drowned targeting: waterlogged stairs count as water', async () => {
    const drowned: MobEntity = {
      id: EntityId('test:drowned-waterlogged'), kind: EntityKind('drowned'), dimension: 'overworld',
      feetPosition: position(PositionAxis(1), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(initialEcosystemMobState()),
    }
    const stairs = Option.getOrThrow(blockIdOf('oak_stairs'))
    const blocks = [...floor(), [blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0)), stairs] as const]
    const harness = await Effect.runPromise(makeHarness({ entity: drowned, blocks, loadedChunks: chunks }))
    await Effect.runPromise(harness.time.setTimeOfDay(InterpolationFraction(0.5)))
    const context: GameplayStageContext = { ...harness.context, store: { ...harness.context.store,
      getBlockWithState: () => Effect.succeed({ _tag: 'Block' as const, block: stairs,
        state: { waterlogged: true }, dimensionRevision: Schema.decodeUnknownSync(DimensionRevisionSchema)(0) }),
    } }
    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)))
    expect((await Effect.runPromise(Ref.get(harness.state.playerDamages))).length).toBe(1)
  })

  it.each(['failure', 'unloaded', 'different', 'dry'] as const)('drowned water sensing handles %s block state', async (mode) => {
    const drowned: MobEntity = { id: EntityId('test:water-state'), kind: EntityKind('drowned'), dimension: 'overworld',
      feetPosition: position(PositionAxis(1), PositionAxis(64), PositionAxis(0)), healthPoints: EntityHealthPoints(20),
      behaviour: hostileMobSnapshot(initialEcosystemMobState()) }
    const stairs = Option.getOrThrow(blockIdOf('oak_stairs'))
    const blocks = [...floor(), [blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0)), stairs] as const]
    const harness = await Effect.runPromise(makeHarness({ entity: drowned, blocks, loadedChunks: chunks }))
    await Effect.runPromise(harness.time.setTimeOfDay(InterpolationFraction(0.5)))
    const revision = Schema.decodeUnknownSync(DimensionRevisionSchema)(0)
    const context: GameplayStageContext = { ...harness.context, store: { ...harness.context.store,
      getBlockWithState: () => mode === 'failure'
        ? Effect.fail({ _tag: 'BlockStateCodecFailure' as const, reason: 'invalid-encoded-value' as const })
        : Effect.succeed(mode === 'unloaded'
          ? { _tag: 'ChunkNotLoaded' as const, dimensionRevision: revision }
          : { _tag: 'Block' as const, block: mode === 'different' ? STONE : stairs,
              state: { waterlogged: mode !== 'dry' }, dimensionRevision: revision }),
    } }
    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)))
    expect(await Effect.runPromise(Ref.get(harness.state.playerDamages))).toHaveLength(0)
    const faults = await Effect.runPromise(drainGameplayEntityStageFaults(harness.state))
    if (mode === 'failure') expect(faults).toContainEqual(expect.objectContaining({
      _tag: 'WorldDataFailure', source: 'MobMovement', operation: 'ReadBlockState',
    }))
  })

  it.each([
    ['day on land', 0.5, false, false, 0],
    ['day in water', 0.5, true, false, 1],
    ['night on land', 0.9, false, false, 1],
    ['thunderstorm on land', 0.5, false, true, 1],
  ] as const)('drowned targeting: %s', async (_name, timeOfDay, inWater, thunderstorm, attacks) => {
    const drowned: MobEntity = {
      id: EntityId('test:drowned'), kind: EntityKind('drowned'), dimension: 'overworld',
      feetPosition: position(PositionAxis(1), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(initialEcosystemMobState()),
    }
    const water = Option.getOrThrow(blockIdOf('water'))
    const blocks = inWater ? [...floor(), [blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(0)), water] as const] : floor()
    const harness = await Effect.runPromise(makeHarness({ entity: drowned, blocks, loadedChunks: chunks }))
    await Effect.runPromise(harness.time.setTimeOfDay(InterpolationFraction(timeOfDay)))
    if (thunderstorm) await Effect.runPromise(Ref.set(harness.state.weather, { weather: 'thunder' as const, remainingSecs: 100 }))
    await Effect.runPromise(makeEntitiesStage(harness.context).run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)))
    expect((await Effect.runPromise(Ref.get(harness.state.playerDamages))).length).toBe(attacks)
  })

  const spiderHits = async (timeOfDay: number, sky: number) => {
    const spider: MobEntity = {
      id: EntityId('test:spider'), kind: SPIDER_KIND, dimension: 'overworld',
      feetPosition: position(PositionAxis(1), PositionAxis(64), PositionAxis(0)),
      healthPoints: EntityHealthPoints(16), behaviour: hostileMobSnapshot(initialEcosystemMobState()),
    }
    const harness = await Effect.runPromise(makeHarness({ entity: spider, blocks: floor(), loadedChunks: chunks }))
    await Effect.runPromise(harness.time.setTimeOfDay(InterpolationFraction(timeOfDay)))
    const context: GameplayStageContext = {
      ...harness.context,
      store: { ...harness.context.store, getLight: () => Effect.succeed({ _tag: 'Light' as const, sky, block: 0 }) },
    }
    await Effect.runPromise(makeEntitiesStage(context).run(makeDeltaTimeSecs(0.05)).pipe(Effect.provide(FrameServicesLayer)))
    return (await Effect.runPromise(Ref.get(harness.state.playerDamages))).length
  }

  it('a spider leaves the player alone in daylight and attacks in the dark', async () => {
    expect(await spiderHits(0.5, 15)).toBe(0)
    expect(await spiderHits(0.9, 15)).toBe(1)
    expect(await spiderHits(0.5, 0)).toBe(1)
  })

  it.each([
    { name: 'water', timeOfDay: 0.9, ticks: 1, extra: [[blockPosition(BlockAxis(8), BlockAxis(64), BlockAxis(0)), Option.getOrThrow(blockIdOf('water'))] as const] },
    // Daylight moves it on 4% of ticks, water on every one.
    { name: 'daylight', timeOfDay: 0.5, ticks: 200, extra: [] },
  ])('an idle enderman teleports out of $name', async ({ timeOfDay, ticks, extra }) => {
    const enderman: MobEntity = {
      id: EntityId('test:enderman'), kind: ENDERMAN_KIND, dimension: 'overworld',
      feetPosition: position(PositionAxis(8.5), PositionAxis(64), PositionAxis(0.5)),
      healthPoints: EntityHealthPoints(40), behaviour: STEADY_ENDERMAN,
    }
    const harness = await Effect.runPromise(makeHarness({ entity: enderman, blocks: [...floor(), ...extra], loadedChunks: chunks }))
    await Effect.runPromise(harness.time.setTimeOfDay(InterpolationFraction(timeOfDay)))
    const context: GameplayStageContext = {
      ...harness.context,
      store: { ...harness.context.store, getLight: () => Effect.succeed({ _tag: 'Light' as const, sky: 15, block: 0 }) },
    }
    const stage = makeEntitiesStage(context)
    const distance = await Effect.runPromise(Effect.gen(function* () {
      let moved = 0
      for (let tick = 0; tick < ticks && moved <= 4; tick += 1) {
        yield* stage.run(makeDeltaTimeSecs(0.05))
        const [current] = (yield* strictRoster(harness.coordinator)).state.entities
        moved = Math.hypot(current!.feetPosition.x - 8.5, current!.feetPosition.z - 0.5)
      }
      return moved
    }).pipe(Effect.provide(FrameServicesLayer)))

    expect(distance).toBeGreaterThan(4)
  })

  it('an enderman outside the block grid senses nothing and stays', async () => {
    const feetPosition = position(PositionAxis(Number.MAX_VALUE), PositionAxis(64), PositionAxis(0))
    const harness = await Effect.runPromise(makeHarness({
      entity: {
        id: EntityId('test:distant-enderman'), kind: ENDERMAN_KIND, dimension: 'overworld', feetPosition,
        healthPoints: EntityHealthPoints(40), behaviour: STEADY_ENDERMAN,
      },
    }))
    await harness.run(makeDeltaTimeSecs(0.05))
    const [after] = (await Effect.runPromise(strictRoster(harness.coordinator))).state.entities

    expect(after!.feetPosition).toStrictEqual(feetPosition)
  })
})
