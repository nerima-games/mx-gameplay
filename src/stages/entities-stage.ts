import {
  Effect,
  GAMEPLAY_STAGE_IDS,
  HOSTILE_SPAWN_BATCH_SIZE,
  PASSIVE_SPAWN_BATCH_SIZE,
  PASSIVE_SPAWN_INTERVAL_TICKS,
  NO_ATTEMPTS,
  Ref,
  applyFallingBlocks,
  hostileSpawnsAllowed,
  recordGameplayEntityStageExecutionFailure,
  recordGameplayEntityWorldDataFault,
  recordGameplayStageFailure,
  recordGameplayEntityStageFault,
  recordGameplayUnsupportedOperation,
  recordMobRuleIssues,
  rollCasualtyExperience,
  rollAt,
  searchSpawnCandidates,
  shieldCooldownsFor,
  PLAYER_BLAST_ENTITY_ID,
  settled,
  takeBatch,
  drawRolls,
} from './registration-core.js'
import { applyAnimalFollowing, applyCourtshipGoals, completeAnimalBreeding, planAnimalCourtship } from '../domain/mob/animal-breeding.js'
import { GOAL_CATALOG, updateGoalProgress } from '../domain/goal-catalog.js'
import { SHEEP_GRAZING_ODDS } from '../domain/mob/animal-interaction.js'
import { absorbStatusEffectDamage, applyStatusEffectToValidatedState, emptyStatusEffectState, persistentStatusEffectApplicationFromValidatedFields, statusEffectModifiers, validateStatusEffectApplication, ValidatedStatusEffectStateSchema, type ValidatedStatusEffectState } from '../domain/status-effect.js'
import { Brand, Equal, Option, Result, Schema } from 'effect'
import { BlockLength, BlocksPerSecond, COLLISION_SHAPE_AABBS, voxelRaycast } from '@nerima-games/mc-physics'
import type { LightQueueUnderflowError } from '@nerima-games/mc-worldgen'
import {
  AIR_BLOCK_ID,
  AngleRadians,
  BlockAxis,
  BlockBlastResistance,
  InterpolationFraction,
  DeltaTimeSecs,
  DimensionIdSchema,
  DimensionRevisionSchema,
  CHUNK_SIZE_XZ,
  FixedDurationSecs,
  ItemDamage,
  NonNegativeTickCount,
  PositionAxis,
  ProjectileIdSchema,
  RandomSeed,
  SimulationTickSchema,
  WorldPositionSchema,
  WorldWriteBatchSchema,
  blockIdOf,
  blockPosition,
  blockPositionKeyOf,
  defaultBlockState,
  position,
  resistsExplosion,
  type BlockPosition,
  type BlockId,
  type BlockType,
  type InterpolationFraction as InterpolationFractionValue,
  type BlockPositionKey,
  type Dimension,
  type Position,
  type ProjectileId,
  type WorldWriteBatch,
  ExplosionExposure,
} from '@nerima-games/mc-kernel'
import {
  DamageAmount,
  DamageCause,
  ExplosionPower,
  explosionBlockOf,
  explosionBlockReach,
  EntityId,
  EntitySerial,
  PlayerServiceSnapshotSchema,
  PlayerStorageSnapshotSchema,
  ExperienceDelta,
  ProjectileServiceSnapshotSchema,
  stepProjectile,
  TntServiceSnapshotSchema,
  WorldRevisionConflict,
  addExperience,
  applyDamage as applyVitalsDamage,
  emptyPlayerStorage,
  ARROW_PROFILE,
  raycastArrowBlock,
  type ReplicatedOwnerCandidate,
  type PlayerStorage,
  type ProjectileLaunchRequest,
  type ProjectileProfile,
  type ProjectileWorld,
  type ProjectileHit,
} from '@nerima-games/mc-sim'
import type { ExplosionBlock, ExplosionBlockPosition, ExplosionBlockReader } from '@nerima-games/mc-sim'
import { craterCells } from '../domain/interactions/explosion-crater.js'
import { settleNetherPortals } from '../domain/interactions/portal-settlement.js'
import { TNT_BLOCK_ID } from '../domain/interactions/ignite-tnt.js'
import {
  appendDroppedItemSpawns,
  appendPlayerDeathDropSpawns,
  deathDropsFromPlayerStorage,
  DroppedItemOwnerSnapshotSchema,
  planDroppedItemPickup,
  type DroppedItemSpawn,
  type DroppedItemOwnerSnapshot,
  type DroppedItemMotionEvent,
} from '../domain/entities/dropped-item.js'
import { DROPPED_ITEM_PICKUP_DELAY_TICKS, mergeNearbyDroppedItems } from '../domain/entities/dropped-item-merge.js'
import {
  ExperienceOrbOwnerSnapshotSchema,
  ExperienceOrbVitalsOwnerSnapshotSchema,
  canCollectExperienceOrbAtValidatedTick,
  experienceOrbAbsorptionResultAfterCommit,
  hasExperienceOrbExpiredAtValidatedTick,
  mergeSameValueExperienceOrbStacks,
  planExperienceOrbAbsorption,
  splitExperienceOrbReward,
  type ExperienceOrbAbsorptionContext,
  type ExperienceOrbValue,
  type ExperienceOrbRecord,
  type ExperienceOrbVitalsOwnerSnapshot,
} from '../domain/entities/xp-orb.js'
import {
  isExperienceOrbWithinAttractionRangeForPositions,
  pullExperienceOrbTowardPlayerForPositions,
} from '../domain/entities/xp-orb-position.js'
import {
  enchantmentLevel,
  enchantmentProtectionFactor,
  mendOneItemFromValidatedExperience,
  thornsRetaliationChance,
  type MendingExperiencePoints,
  type EnchantmentSource,
} from '../domain/enchantment.js'
import {
  planEndermanTeleportRoster,
  planMobBlastRoster,
  planMobDamageRoster,
  planMobExplosionRoster,
  hasMobMovementCandidates,
  planMobKnockbackRoster,
  planMobMovementRoster,
  clearEndermanAnger,
  planMobRosterSweep,
  planSpawnAttemptsOnRoster,
  rollCasualtyDrops,
  type MobDamageHit,
  type MobExplosionHit,
  type MobAttackEvent,
  type MobMovementRosterFault,
  type FailedMobPathSearches,
  type MobProjectilePendingImpact,
  type ShulkerBulletTracking,
  type MobSpawnAttempt,
  type MobRoster,
  type MobDropEvent,
  type MobExperienceEvent,
  isDroppedItemBehaviour,
  isHostileMobSnapshot,
  isMobBehaviourRepairFault,
  CREEPER_KIND,
} from '../domain/entities/mob-frame.js'
import { chunkCoordsAround, openChunkWindow } from '../domain/chunk-window.js'
import {
  entityWorldBlockDataAt,
  entityWorldCellAt,
  type EntityWorldCell,
  type EntityWorldCellPosition,
  type EntityWorldQueryFailure,
} from '../domain/entities/entity-world-cell.js'
import { mobMovementCell, mobMovementWorldFromChunkWindow } from '../domain/entities/mob-movement-world.js'
import { burnsInDaylight } from '../domain/mob/undead-daylight.js'
import { isLookingAtEnderman } from '../domain/mob/enderman-gaze.js'
import { runFortressSpawners, searchFortressSpawnCandidates } from '../domain/entities/fortress-spawn.js'
import { miningToolForItem } from '../domain/interactions/mining-progress.js'
import { BEE_KIND, BLAZE_KIND, GHAST_KIND, SHULKER_KIND, SHULKER_ATTACK_DAMAGE, SKELETON_KIND, WITCH_KIND, MOB_MOVEMENT_POLICIES, isWithinMobMeleeRange } from '../domain/mob/mob-ecosystem.js'
import { PLAYER_DIMENSIONS, ENDERMAN_DIMENSIONS, entityDimensionsOf } from '../domain/entities/entity-dimensions.js'
import type { BurningActor } from '../domain/fire-lifecycle.js'
import {
  resolveHostileContacts,
  prepareHostileAttackWithShieldCooldown,
  prepareShieldBlocking,
  resolvePlayerBlastDamage,
  type DamageImmunityState,
  type ShieldBlockingState,
  type PlayerDamageEvent,
  type HostileAttackPreparation,
} from '../domain/mob/hostile-combat.js'
import { enchantmentSourcesForEquipment, prepareArmorHit, type ArmorHitResolution } from '../domain/combat/armor.js'
import { damageArmorWithUnbreaking, damageEquipmentWithUnbreaking, type EquipmentWear } from '../domain/combat/equipment-wear.js'
import { disturb } from '../domain/falling-block.js'
import { explosionRadius, TNT_EXPLOSION_POWER, type Explosion } from '../domain/mob/explosion.js'
import { explosionExposure } from '../domain/mob/blast-exposure.js'
import { primeCaughtTnt } from '../domain/mob/caught-tnt.js'
import { CREEPER_IGNITION_RANGE_BLOCKS } from '../domain/mob/creeper-fuse.js'
import { PRIMED_TNT_KIND } from '../domain/entities/mob-frame.js'
import { SkyLightLevel, hostileSpawnSearchDue } from '../domain/mob/hostile-spawn.js'
import {
  GameplayEntityRosterSchema,
  GameplayTntSourcesSnapshotSchema,
  restoreGameplayEntityMetadata,
  type GameplayEntityRoster,
  type GameplayTntSourcesSnapshot,
} from './gameplay-owner-registrations.js'
import type {
  DroppedItemPickupExecution,
  ExperienceOrbAbsorptionExecution,
  EntityWorldDataFaultSource,
  EntityStageFault,
  GameplayStageContext,
  HeldInventorySlotIndex,
  StageRegistration,
} from './registration-core.js'

type PlayerServiceSnapshot = Schema.Schema.Type<typeof PlayerServiceSnapshotSchema>
type ExperienceOrbEncodedPosition = Readonly<{
  dimension: NonNullable<ExperienceOrbRecord['position']>['dimension']
  x: number
  y: number
  z: number
}>
type ExperienceOrbRecordForCommit = Omit<ExperienceOrbRecord, 'position'> & Readonly<{
  position?: ExperienceOrbRecord['position'] | ExperienceOrbEncodedPosition | undefined
}>
type EntityWorldFaultTarget = Extract<EntityStageFault, { _tag: 'EntityWorldDataFault' }>['target']
const mobSpawnPlanFailures = new WeakMap<
  GameplayStageContext['state'],
  Result.Result.Failure<ReturnType<typeof planSpawnAttemptsOnRoster>>
>()

const unsupportedMobSimulation = (
  state: GameplayStageContext['state'],
  reason:
    | 'WorldCommitCoordinatorUnavailable'
    | 'OwnerRegistrationUnavailable'
    | 'EntityRosterOwnerUnavailable'
    | 'TntServiceUnavailable',
) => recordGameplayUnsupportedOperation(state, {
  _tag: 'Unsupported',
  action: 'MobSimulation',
  reason,
})

const entityWorldFaultTarget = (
  failure: EntityWorldQueryFailure,
  entityId: import('@nerima-games/mc-sim').EntityId,
): EntityWorldFaultTarget => {
  if ('cell' in failure) return { _tag: 'Cell', cell: failure.cell }
  return { _tag: 'Entity', entityId }
}

const recordEntityWorldDataFault = (
  state: GameplayStageContext['state'],
  source: EntityWorldDataFaultSource,
  failure: EntityWorldQueryFailure,
  entityId?: import('@nerima-games/mc-sim').EntityId,
): Effect.Effect<void> => recordGameplayEntityWorldDataFault(state, source, failure, entityId)

export const entityStageFaultForMobMovement = (fault: MobMovementRosterFault): EntityStageFault => {
  switch (fault.reason) {
    case 'world-query-failed':
      return {
        _tag: 'EntityWorldDataFault',
        source: 'MobMovement',
        target: entityWorldFaultTarget(fault.worldFailure, fault.entityId),
        failure: fault.worldFailure,
      }
    case 'invalid-state':
      if ('repairFailure' in fault) {
        return {
          _tag: 'MobBehaviourRepairFault',
          entityId: fault.entityId,
          entityKind: fault.entityKind,
          failure: fault.repairFailure,
        }
      }
      return { _tag: 'MobMovementExecutionFault', entityId: fault.entityId, reason: fault.reason }
    case 'invalid-goal':
      return { _tag: 'MobMovementExecutionFault', entityId: fault.entityId, reason: fault.reason }
    case 'simulation-rejected':
    case 'step-failed':
      return {
        _tag: 'MobMovementExecutionFault',
        entityId: fault.entityId,
        reason: fault.reason,
        failure: fault.failure,
      }
    /* v8 ignore start */
    default: {
      const exhaustive: never = fault
      return exhaustive
    }
    /* v8 ignore stop */
  }
}

const recordMobMovementRosterFault = (
  state: GameplayStageContext['state'],
  fault: MobMovementRosterFault,
): Effect.Effect<void> => recordGameplayEntityStageFault(state, entityStageFaultForMobMovement(fault))

const mobMovementChunkCoords = (
  roster: GameplayEntityRoster,
  target: Position,
): ReadonlyArray<ReturnType<typeof chunkCoordsAround>[number]> => {
  const coords = new Map<string, ReturnType<typeof chunkCoordsAround>[number]>()
  const add = (at: Position, radius: number) => {
    if (mobMovementCell(at) === undefined) return
    for (const coord of chunkCoordsAround(at, radius)) coords.set(`${Number(coord.cx)},${Number(coord.cz)}`, coord)
  }
  add(target, 32)
  for (const entity of roster.entities) add(entity.feetPosition, 16)
  return [...coords.values()]
}

const mobHasStoredMovement = (entity: MobRoster['entities'][number]): boolean => {
  const snapshot = isHostileMobSnapshot(entity.behaviour) ? entity.behaviour : undefined
  if (snapshot?.movement !== undefined) return true
  const behaviour = snapshot?.behaviour ?? entity.behaviour
  return behaviour?._tag === 'EcosystemMob' && behaviour.movement !== undefined
}

const burnsByDay = (kind: import('@nerima-games/mc-sim').EntityKind): boolean =>
  kind === 'zombie' || kind === 'skeleton' || kind === 'zombie_villager' || kind === 'drowned'

/** The mobs whose rules read their own water, sky light and block light. */
const sensesSurroundings = (kind: import('@nerima-games/mc-sim').EntityKind): boolean =>
  burnsByDay(kind) || kind === 'spider' || kind === 'enderman' || kind === 'squid'

const SPIDER_EYE_HEIGHT = 0.65
const DROWNED_TARGET_WATER_PLANTS = new Set((['kelp', 'seagrass'] as const).map((name) => Option.getOrThrow(blockIdOf(name))))

const hasUndeadDaylightCandidates = (roster: GameplayEntityRoster, dimension: string): boolean =>
  roster.entities.some((entity) => entity.dimension === dimension && sensesSurroundings(entity.kind))

const undeadDaylightChunkCoords = (
  roster: GameplayEntityRoster,
  dimension: string,
): ReadonlyArray<ReturnType<typeof chunkCoordsAround>[number]> => {
  const coords = new Map<string, ReturnType<typeof chunkCoordsAround>[number]>()
  for (const entity of roster.entities) {
    if (entity.dimension !== dimension || !sensesSurroundings(entity.kind)) continue
    for (const coord of chunkCoordsAround(entity.feetPosition, 0)) {
      coords.set(`${Number(coord.cx)},${Number(coord.cz)}`, coord)
    }
  }
  return [...coords.values()]
}

type UndeadDaylightFault = Readonly<{
  entityId: EntityId
}> & (
  | Readonly<{ failure: EntityWorldQueryFailure }>
  | Readonly<{ operation: 'ReadLight'; position: BlockPosition; reason: LightQueueUnderflowError }>
)

const handleUndeadDaylightFaults = (
  state: GameplayStageContext['state'],
  faults: ReadonlyArray<UndeadDaylightFault>,
  roster: GameplayEntityRoster,
  faultedEntities: Map<EntityId, GameplayEntityRoster['entities'][number]>,
): Effect.Effect<ReadonlySet<EntityId>> => Effect.gen(function* () {
  const ids = new Set(faults.map(({ entityId }) => entityId))
  for (const fault of faults) {
    if ('failure' in fault) yield* recordEntityWorldDataFault(state, 'UndeadDaylight', fault.failure, fault.entityId)
    else yield* recordGameplayEntityStageFault(state, {
      _tag: 'WorldDataFailure', source: 'UndeadDaylight',
      operation: fault.operation, position: fault.position, reason: fault.reason,
    })
  }
  for (const entity of roster.entities) {
    if (ids.has(entity.id)) faultedEntities.set(entity.id, entity)
  }
  return ids
})

const undeadDaylightFacts = (
  roster: MobRoster,
  window: import('../domain/chunk-window.js').ChunkWindow,
  store: GameplayStageContext['store'],
  daytime: boolean,
  dimension: string,
): Effect.Effect<Readonly<{
  facts: ReadonlyMap<import('@nerima-games/mc-sim').EntityId, Readonly<{ exposed: boolean; inWater: boolean; bright?: boolean }>>
  faults: ReadonlyArray<UndeadDaylightFault>
}>> =>
  Effect.gen(function* () {
    const facts = new Map<import('@nerima-games/mc-sim').EntityId, Readonly<{ exposed: boolean; inWater: boolean; bright?: boolean }>>()
    const faults: Array<UndeadDaylightFault> = []
    for (const entity of roster.entities) {
      if (!sensesSurroundings(entity.kind) || entity.dimension !== dimension) continue
      const feetX = BlockAxis.result(Math.floor(entity.feetPosition.x))
      const feetY = BlockAxis.result(Math.floor(entity.feetPosition.y))
      const feetZ = BlockAxis.result(Math.floor(entity.feetPosition.z))
      const headY = BlockAxis.result(Math.floor(entity.feetPosition.y + (entity.kind === 'spider' ? SPIDER_EYE_HEIGHT : PLAYER_DIMENSIONS.eyeHeight)))
      if (Result.isFailure(feetX) || Result.isFailure(feetY) || Result.isFailure(feetZ) || Result.isFailure(headY)) {
        if (entity.kind === 'squid') continue
        // Claiming water stops a burn; any other mob senses nothing in an unreadable cell.
        facts.set(entity.id, { exposed: false, inWater: burnsByDay(entity.kind) })
        continue
      }
      const cellPosition = { x: feetX.success, y: feetY.success, z: feetZ.success }
      const feetCell = entityWorldCellAt(window, cellPosition)
      if (Result.isFailure(feetCell)) {
        faults.push({ entityId: entity.id, failure: feetCell.failure })
        continue
      }
      let inWater: boolean
      switch (feetCell.success._tag) {
        case 'Loaded': {
          inWater = feetCell.success.properties.fluid === 'water'
          break
        }
        case 'Unloaded':
          if (entity.kind === 'squid') continue
          inWater = burnsByDay(entity.kind)
          break
        case 'AboveWorld':
          inWater = false
          break
        case 'BelowWorld':
          inWater = false
          break
        /* v8 ignore start */
        default: {
          const exhaustive: never = feetCell.success
          return exhaustive
        }
        /* v8 ignore stop */
      }
      if (entity.kind === 'squid') {
        facts.set(entity.id, { exposed: false, inWater })
        continue
      }
      const lightPosition = blockPosition(feetX.success, headY.success, feetZ.success)
      const lightResult = yield* Effect.result(store.getLight(lightPosition))
      if (Result.isFailure(lightResult)) {
        faults.push({ entityId: entity.id, operation: 'ReadLight', position: lightPosition, reason: lightResult.failure })
        continue
      }
      const light = lightResult.success
      const skyLight = SkyLightLevel(light._tag === 'Light' ? light.sky : -1)
      const rawBehaviour = isHostileMobSnapshot(entity.behaviour)
        ? entity.behaviour.behaviour
        : entity.behaviour
      const hasHeadProtection = rawBehaviour?._tag === 'EcosystemMob' && rawBehaviour.hasHeadProtection
      facts.set(entity.id, {
        exposed: burnsInDaylight({ daytime, skyLight, inWater, hasHeadProtection }),
        inWater,
        bright: (light._tag === 'Light' && light.block >= 12) || (daytime && Number(skyLight) >= 12),
      })
    }
    return { facts, faults }
  })

const BlocksPerSecondSchema = Schema.Finite.pipe(Schema.brand('BlocksPerSecond'))
const BlocksPerSecondSquaredSchema = Schema.Finite.pipe(Schema.brand('BlocksPerSecondSquared'))
const PROJECTILE_MAX_AXIS_CELL_SPAN = 16
const THORNS_ARMOR_WEAR = ItemDamage(2)
const PROJECTILE_FIXED_STEP_SECONDS = 1 / 20
const PROJECTILE_AGE_TOLERANCE_SECONDS = 1e-9
const BLAZE_FIREBALL_PROFILE: ProjectileProfile = {
  ...ARROW_PROFILE,
  gravity: Schema.decodeUnknownSync(BlocksPerSecondSquaredSchema)(0),
  airDrag: 1,
  waterDrag: 1,
  maxLifetimeSeconds: FixedDurationSecs(3),
}
const SHULKER_BULLET_PROFILE: ProjectileProfile = {
  gravity: Schema.decodeUnknownSync(BlocksPerSecondSquaredSchema)(0),
  airDrag: 1,
  waterDrag: 1,
  maxLifetimeSeconds: ARROW_PROFILE.maxLifetimeSeconds,
  shooterGraceSeconds: FixedDurationSecs(0.25),
}

const shulkerDirection = (from: Position, target: Position, previous?: ShulkerBulletTracking['direction']): ShulkerBulletTracking['direction'] => {
  const dx = target.x - from.x
  const dy = target.y - from.y
  const dz = target.z - from.z
  const x = previous === 'east' || previous === 'west' ? -1 : Math.abs(dx)
  const y = previous === 'up' || previous === 'down' ? -1 : Math.abs(dy)
  const z = previous === 'north' || previous === 'south' ? -1 : Math.abs(dz)
  if (x >= y && x >= z) return dx >= 0 ? 'east' : 'west'
  if (y >= z) return dy >= 0 ? 'up' : 'down'
  return dz >= 0 ? 'south' : 'north'
}

const projectileAxis = (value: number): number & Brand.Brand<'PositionAxis'> =>
  Result.getOrThrow(PositionAxis.result(value))

const projectileAabb = (
  feet: Position,
  widthX: number,
  widthZ: number,
  height: number,
): ProjectileWorld['entities'][number]['bounds'] => {
  // Position coordinates are finite and every dimension below is a finite constant.
  return {
    minX: projectileAxis(feet.x - widthX / 2),
    minY: projectileAxis(feet.y),
    minZ: projectileAxis(feet.z - widthZ / 2),
    maxX: projectileAxis(feet.x + widthX / 2),
    maxY: projectileAxis(feet.y + height),
    maxZ: projectileAxis(feet.z + widthZ / 2),
  }
}

type ProjectileBlockSurface = Readonly<{
  bounds: ReturnType<ProjectileWorld['blockBounds']>[number]
  blockType: BlockType
}>

type ProjectileWorldAdapter = Readonly<{
  readonly world: ProjectileWorld
  readonly queryFailure: () => EntityWorldQueryFailure | undefined
  readonly lineOfSight: (from: Position, to: Position, mode: 'voxel' | 'shape', distance: BlockLength) => Result.Result<boolean, ProjectileLineOfSightFailure>
  readonly resetUnloadedCells: () => void
  readonly unloadedEntryFraction: () => number | undefined
  /** Fraction at which the last sweep leaves the requested chunks, as opposed to reaching one the store lacks. */
  readonly windowExitFraction: () => number | undefined
}>

type ProjectileLineOfSightFailure = EntityWorldQueryFailure | Readonly<{
  _tag: 'ProjectilePathUnavailable'
  cell: EntityWorldCellPosition
}>

type ProjectileBlockShape = (typeof COLLISION_SHAPE_AABBS)[keyof typeof COLLISION_SHAPE_AABBS]
type UnloadedEntityWorldCell = Extract<EntityWorldCell, { _tag: 'Unloaded' }>

const projectileTickMustPauseForCell = (cell: EntityWorldCell): cell is UnloadedEntityWorldCell => cell._tag === 'Unloaded'
const projectileRayMustDeferForCell = projectileTickMustPauseForCell

const segmentEntryFraction = (
  start: Position,
  end: Position,
  cell: Readonly<{ x: number; y: number; z: number }>,
): number | undefined => {
  let entry = 0
  let exit = 1
  const axes: ReadonlyArray<readonly [number, number, number]> = [
    [start.x, end.x, cell.x],
    [start.y, end.y, cell.y],
    [start.z, end.z, cell.z],
  ]
  for (const [from, to, min] of axes) {
    const delta = to - from
    if (delta === 0) {
      // blockBounds only visits the segment's floored AABB, so this axis is in the cell.
      continue
    }
    const first = (min - from) / delta
    const second = (min + 1 - from) / delta
    entry = Math.max(entry, Math.min(first, second))
    exit = Math.min(exit, Math.max(first, second))
    if (entry > exit) return undefined
  }
  if (exit < 0 || entry > 1 || (entry === exit && entry !== 1)) return undefined
  return Math.max(0, entry)
}

const playerBoundsAt = (feet: Position): ProjectileWorld['entities'][number]['bounds'] =>
  projectileAabb(feet, PLAYER_DIMENSIONS.width, PLAYER_DIMENSIONS.width, PLAYER_DIMENSIONS.height)

const mobBoundsOf = (entity: MobRoster['entities'][number]): ProjectileWorld['entities'][number]['bounds'] => {
  const dimensions = entityDimensionsOf(entity.kind)
  const snapshot = isHostileMobSnapshot(entity.behaviour) ? entity.behaviour : undefined
  const behaviour = snapshot?.behaviour ?? entity.behaviour
  const scale = behaviour?._tag === 'EcosystemMob' && (behaviour.animal?.growthTicks ?? 0) > 0 ? 0.5 : 1
  const width = BlockLength(dimensions.width * scale)
  return projectileAabb(entity.feetPosition, width, width, BlockLength(dimensions.height * scale))
}

// Whether a ray passes through a cell-local box for a positive length, so that leaving a face it starts on does not count.
const rayPassesThrough = (
  from: Position,
  to: Position,
  distance: BlockLength,
  cell: Readonly<{ x: number; y: number; z: number }>,
  shape: NonNullable<ProjectileBlockShape>,
): boolean => {
  const length = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z)
  let near = 0
  let far: number = distance
  for (const [origin, delta, min, max] of [
    [from.x, to.x - from.x, cell.x + shape.minX, cell.x + shape.maxX],
    [from.y, to.y - from.y, cell.y + shape.minY, cell.y + shape.maxY],
    [from.z, to.z - from.z, cell.z + shape.minZ, cell.z + shape.maxZ],
  ] as const) {
    if (delta === 0) {
      if (origin <= min || origin >= max) return false
      continue
    }
    const toMin = (min - origin) * length / delta
    const toMax = (max - origin) * length / delta
    near = Math.max(near, Math.min(toMin, toMax))
    far = Math.min(far, Math.max(toMin, toMax))
  }
  return near < far
}

const projectileWorldFor = (
  roster: MobRoster,
  player: Position,
  dimension: Dimension,
  window: import('../domain/chunk-window.js').ChunkWindow,
  coords: ReadonlyArray<ReturnType<typeof chunkCoordsAround>[number]>,
  onBlockSurfaces?: (surfaces: ReadonlyArray<ProjectileBlockSurface>) => void,
): ProjectileWorldAdapter => {
  const chunksX = coords.map(({ cx }) => Number(cx))
  const chunksZ = coords.map(({ cz }) => Number(cz))
  const bounds: ProjectileWorld['entities'][number]['bounds'] = {
    minX: projectileAxis(Math.min(...chunksX) * CHUNK_SIZE_XZ),
    minY: projectileAxis(0),
    minZ: projectileAxis(Math.min(...chunksZ) * CHUNK_SIZE_XZ),
    maxX: projectileAxis((Math.max(...chunksX) + 1) * CHUNK_SIZE_XZ),
    maxY: projectileAxis(256),
    maxZ: projectileAxis((Math.max(...chunksZ) + 1) * CHUNK_SIZE_XZ),
  }
  const entities: ProjectileWorld['entities'][number][] = []
  entities.push({ id: PLAYER_BLAST_ENTITY_ID, bounds: playerBoundsAt(player) })
  for (const entity of roster.entities) {
    if (entity.dimension !== undefined && entity.dimension !== dimension) continue
    if (isMobBehaviourRepairFault(entity.behaviour)) continue
    if (isDroppedItemBehaviour(entity.behaviour)) continue
    entities.push({ id: entity.id, bounds: mobBoundsOf(entity) })
  }

  let firstFailure: EntityWorldQueryFailure | undefined
  let firstUnloadedEntryFraction: number | undefined
  let firstWindowExitFraction: number | undefined
  const windowChunks = new Set(coords.map(({ cx, cz }) => `${Number(cx)},${Number(cz)}`))
  const rememberFailure = (failure: EntityWorldQueryFailure): void => {
    firstFailure ??= failure
  }
  const cellAt = (at: Position) => {
    const bx = BlockAxis.result(Math.floor(at.x))
    const by = BlockAxis.result(Math.floor(at.y))
    const bz = BlockAxis.result(Math.floor(at.z))
    if (Result.isFailure(bx) || Result.isFailure(by) || Result.isFailure(bz)) {
      return Result.fail({ _tag: 'EntityWorldInvalidCell', reason: 'not-block-coordinate', position: at } as const)
    }
    const cellPosition = { x: bx.success, y: by.success, z: bz.success }
    return Result.map(entityWorldCellAt(window, cellPosition), (cell) => ({ position: cellPosition, cell }))
  }
  const collisionSurfaceAtCell = (cell: Exclude<EntityWorldCell, UnloadedEntityWorldCell>): Readonly<{
    shape: NonNullable<ProjectileBlockShape>
    blockType: BlockType
  }> | null => {
    switch (cell._tag) {
      case 'Loaded': {
        const shape = COLLISION_SHAPE_AABBS[cell.properties.collisionShape]
        return shape === null ? null : { shape, blockType: cell.block.type }
      }
      case 'AboveWorld':
        return null
      case 'BelowWorld':
        return null
      /* v8 ignore start */
      default: {
        const exhaustive: never = cell
        return exhaustive
      }
      /* v8 ignore stop */
    }
  }
  const lineOfSight: ProjectileWorldAdapter['lineOfSight'] = (from, to, mode, distance) => {
    // mc-sim's private MAX_ARROW_RAYCAST_DISTANCE is a visibility limit, not a world fault.
    if (mode === 'voxel' && Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) > 64) {
      return Result.succeed(false)
    }
    const rayFailure: { value: EntityWorldQueryFailure | undefined } = { value: undefined }
    let rayUnavailable: Extract<ProjectileLineOfSightFailure, { _tag: 'ProjectilePathUnavailable' }> | undefined
    const shapes = new Map<string, NonNullable<ProjectileBlockShape>>()
    const isBlocking: Parameters<typeof raycastArrowBlock>[2] = (x, y, z) => {
      const result = cellAt(position(PositionAxis(x), PositionAxis(y), PositionAxis(z)))
      if (Result.isFailure(result)) {
        rayFailure.value ??= result.failure
        return true
      }
      if (projectileRayMustDeferForCell(result.success.cell) ||
        (mode === 'shape' && result.success.cell._tag === 'BelowWorld')) {
        rayUnavailable ??= { _tag: 'ProjectilePathUnavailable', cell: result.success.position }
        return true
      }
      const surface = collisionSurfaceAtCell(result.success.cell)
      if (surface === null) return false
      shapes.set(`${x},${y},${z}`, surface.shape)
      return true
    }
    // voxelRaycast never tests its origin cell, so a shape ray tests it here.
    const obstructedAtOrigin = (): boolean => {
      const cell = { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z) }
      // voxelRaycast reports an origin that is no block coordinate.
      if (Object.values(cell).some((axis) => Result.isFailure(BlockAxis.result(axis)))) return false
      if (!isBlocking(cell.x, cell.y, cell.z)) return false
      const shape = shapes.get(`${cell.x},${cell.y},${cell.z}`)
      // No shape means the read failed, which is reported below.
      return shape === undefined || rayPassesThrough(from, to, distance, cell, shape)
    }
    if (mode === 'shape' && obstructedAtOrigin()) {
      if (rayFailure.value === undefined && rayUnavailable === undefined) return Result.succeed(false)
    }
    const ray = mode === 'voxel'
      ? raycastArrowBlock(from, to, isBlocking)
      : voxelRaycast(from,
        position(PositionAxis(to.x - from.x), PositionAxis(to.y - from.y), PositionAxis(to.z - from.z)),
        distance, isBlocking, (x, y, z) => {
          const shape = shapes.get(`${x},${y},${z}`)
          // Unavailable reads have no shape; their typed failure takes precedence below.
          return shape === undefined ? [] : [shape]
        })
    if (rayFailure.value !== undefined) {
      rememberFailure(rayFailure.value)
      return Result.fail(rayFailure.value)
    }
    if (rayUnavailable !== undefined) return Result.fail(rayUnavailable)
    if (Result.isFailure(ray)) {
      const failure: EntityWorldQueryFailure = { _tag: 'EntityWorldRaycastFailure', position: from, failure: ray.failure }
      return Result.fail(failure)
    }
    return Result.succeed(Option.isNone(ray.success))
  }
  const world: ProjectileWorld = {
    bounds,
    entities,
    isInWater: (at) => {
      const result = cellAt(at)
      if (Result.isFailure(result)) {
        rememberFailure(result.failure)
        return false
      }
      const { cell } = result.success
      switch (cell._tag) {
        case 'Loaded': return cell.properties.fluid === 'water'
        case 'Unloaded': return false
        case 'AboveWorld':
          return false
        case 'BelowWorld':
          return false
        /* v8 ignore start */
        default: {
          const exhaustive: never = cell
          return exhaustive
        }
        /* v8 ignore stop */
      }
    },
    blockBounds: (start, end) => {
      onBlockSurfaces?.([])
      const minX = Math.floor(Math.min(start.x, end.x))
      const minY = Math.floor(Math.min(start.y, end.y))
      const minZ = Math.floor(Math.min(start.z, end.z))
      const maxX = Math.floor(Math.max(start.x, end.x))
      const maxY = Math.floor(Math.max(start.y, end.y))
      const maxZ = Math.floor(Math.max(start.z, end.z))
      if ([minX, minY, minZ, maxX, maxY, maxZ].some((value) => !Number.isSafeInteger(value))) return [bounds]
      if (maxX - minX > PROJECTILE_MAX_AXIS_CELL_SPAN ||
        maxY - minY > PROJECTILE_MAX_AXIS_CELL_SPAN ||
        maxZ - minZ > PROJECTILE_MAX_AXIS_CELL_SPAN) return [bounds]
      const boxes: Array<ReturnType<ProjectileWorld['blockBounds']>[number]> = []
      const surfaces: Array<ProjectileBlockSurface> = []
      for (let x = minX; x <= maxX; x += 1) {
        for (let y = minY; y <= maxY; y += 1) {
          for (let z = minZ; z <= maxZ; z += 1) {
            const result = cellAt(position(PositionAxis(x), PositionAxis(y), PositionAxis(z)))
            if (Result.isFailure(result)) {
              rememberFailure(result.failure)
              continue
            }
            const { cell } = result.success
            if (projectileTickMustPauseForCell(cell)) {
              const entry = segmentEntryFraction(start, end, { x, y, z })
              if (entry !== undefined && (firstUnloadedEntryFraction === undefined || entry < firstUnloadedEntryFraction)) {
                firstUnloadedEntryFraction = entry
              }
              if (entry !== undefined && !windowChunks.has(`${Math.floor(x / CHUNK_SIZE_XZ)},${Math.floor(z / CHUNK_SIZE_XZ)}`) &&
                (firstWindowExitFraction === undefined || entry < firstWindowExitFraction)) {
                firstWindowExitFraction = entry
              }
              continue
            }
            const surface = collisionSurfaceAtCell(cell)
            if (surface === null) continue
            const { shape } = surface
            const boxBounds = {
              minX: projectileAxis(x + shape.minX),
              minY: projectileAxis(y + shape.minY),
              minZ: projectileAxis(z + shape.minZ),
              maxX: projectileAxis(x + shape.maxX),
              maxY: projectileAxis(y + shape.maxY),
              maxZ: projectileAxis(z + shape.maxZ),
            }
            boxes.push(boxBounds)
            if (onBlockSurfaces !== undefined) surfaces.push({ bounds: boxBounds, blockType: surface.blockType })
          }
        }
      }
      onBlockSurfaces?.(surfaces)
      return boxes
    },
  }
  return {
    world,
    queryFailure: () => firstFailure,
    lineOfSight,
    resetUnloadedCells: () => {
      firstUnloadedEntryFraction = undefined
      firstWindowExitFraction = undefined
    },
    unloadedEntryFraction: () => firstUnloadedEntryFraction,
    windowExitFraction: () => firstWindowExitFraction,
  }
}

// Rays stop short of their end so a blast centre lying on a block face is not hidden by that block.
const RAY_END_EPSILON = 1e-6

const clearPath = (
  world: ProjectileWorldAdapter,
  from: Position,
  to: Position,
): Result.Result<boolean, ProjectileLineOfSightFailure> => {
  const length = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z)
  return length <= RAY_END_EPSILON
    ? Result.succeed(true)
    : world.lineOfSight(from, to, 'shape', BlockLength(length - RAY_END_EPSILON))
}

// Widest body half-width (the ghast's two blocks) plus the cell holding it.
const BLAST_TARGET_REACH_BLOCKS = 3

const mobProjectileId = (source: string, tick: number, kind: 'fireball' | 'ghast-fireball' | 'arrow' | 'potion' | 'shulker-bullet-guided'): string =>
  `mx-gameplay:mob:${kind}:${source}:${tick}`

type MobProjectileStep = Readonly<{
  readonly impacts: ReadonlyArray<MobProjectilePendingImpact>
  readonly retiredIds: ReadonlyArray<ProjectileId>
}>

const noMobProjectileStep: MobProjectileStep = { impacts: [], retiredIds: [] }

const projectileLaunchTick = (id: string): number | undefined => {
  const launchTick = Number(id.slice(id.lastIndexOf(':') + 1))
  return Number.isSafeInteger(launchTick) && launchTick >= 0 ? launchTick : undefined
}

const pendingMobProjectileImpact = (
  id: ProjectileId,
  source: import('@nerima-games/mc-sim').EntityId,
  hit: ProjectileHit,
  dimension: Dimension,
): MobProjectilePendingImpact => {
  const point = Schema.decodeUnknownSync(WorldPositionSchema)({ dimension, ...hit.point })
  return {
    id,
    source,
    kind: String(id).startsWith('mx-gameplay:mob:shulker-bullet:') || String(id).startsWith('mx-gameplay:mob:shulker-bullet-guided:') ? SHULKER_KIND : String(id).split(':')[2] === 'ghast-fireball' ? GHAST_KIND : String(id).split(':')[2] === 'fireball' ? BLAZE_KIND : String(id).split(':')[2] === 'potion' ? WITCH_KIND : SKELETON_KIND,
    hit: hit.kind === 'entity'
      ? { kind: 'entity', entityId: hit.entityId, point }
      : { kind: 'block', point },
  }
}

const launchAndStepMobProjectiles = (
  context: GameplayStageContext,
  attacks: ReadonlyArray<MobAttackEvent>,
  roster: GameplayEntityRoster,
  playerPosition: Position,
  dimension: Dimension,
  tick: import('@nerima-games/mc-kernel').SimulationTick,
  window: import('../domain/chunk-window.js').ChunkWindow | undefined,
  store: GameplayStageContext['store'],
  coords: ReadonlyArray<ReturnType<typeof chunkCoordsAround>[number]>,
): Effect.Effect<MobProjectileStep, unknown> => Effect.gen(function* () {
  // runMobSimulation returns before this helper when no coordinator is available.
  const commit = context.commit!
  const ranged = attacks.filter(({ mode }) => mode === 'projectile')
  const service = commit.projectileService
  if (service === undefined || commit.projectileOwnerId === undefined) {
    let hasMobProjectiles = false
    if (commit.projectileOwnerId !== undefined) {
      const outstanding = yield* Effect.result(commit.coordinator.snapshot(
        commit.projectileOwnerId,
        ProjectileServiceSnapshotSchema,
      ))
      if (Result.isFailure(outstanding)) {
        if (outstanding.failure._tag === 'ReplicatedOwnerUnknown') {
          yield* unsupportedMobSimulation(context.state, 'OwnerRegistrationUnavailable')
          return noMobProjectileStep
        }
        return yield* Effect.fail(outstanding.failure)
      }
      const resolvedProjectileIds = new Set(roster.resolvedMobProjectileIds ?? [])
      hasMobProjectiles = outstanding.success.state.projectiles.some(({ id, dimension: projectileDimension }) =>
        projectileDimension === dimension && String(id).startsWith('mx-gameplay:mob:') && !resolvedProjectileIds.has(id))
    }
    if (ranged.length > 0 || hasMobProjectiles || (roster.pendingMobProjectileImpacts?.length ?? 0) > 0) {
      yield* unsupportedMobSimulation(context.state, 'OwnerRegistrationUnavailable')
    }
    return noMobProjectileStep
  }
  const currentTick = Number(tick)
  const resolvedProjectileIds = new Set((roster.resolvedMobProjectileIds ?? [])
    .filter((id) => projectileLaunchTick(String(id)) === currentTick))
  const initial = yield* service.snapshot
  const existingIds = new Set(initial.state.projectiles.map(({ id }) => String(id)))
  const unresolvedMobProjectiles = initial.state.projectiles.filter(({ id, dimension: recordDimension }) =>
    recordDimension === dimension && String(id).startsWith('mx-gameplay:mob:') && !resolvedProjectileIds.has(id))
  const hasUnresolvedMobProjectiles = unresolvedMobProjectiles.length > 0
  const pendingForDimension = (roster.pendingMobProjectileImpacts ?? [])
    .filter(({ hit }) => hit.point.dimension === dimension)
  let playerAlive = true
  if (commit.statusEffectsOwnerId === undefined && (
    ranged.some(({ attackerKind }) => attackerKind === WITCH_KIND || attackerKind === SHULKER_KIND) ||
    unresolvedMobProjectiles.some(({ id }) => String(id).split(':')[2] === 'potion' ||
      (String(id).split(':')[2] === 'shulker-bullet-guided' || roster.shulkerBulletTracking?.[id] !== undefined)) ||
    pendingForDimension.some(({ kind, id }) => kind === WITCH_KIND ||
      (kind === SHULKER_KIND && String(id).split(':')[2] === 'shulker-bullet-guided'))
  )) {
    yield* unsupportedMobSimulation(context.state, 'OwnerRegistrationUnavailable')
    return noMobProjectileStep
  }
  if (ranged.length > 0 || hasUnresolvedMobProjectiles || pendingForDimension.length > 0) {
    if (commit.entitiesOwnerId === undefined || commit.playerOwnerId === undefined ||
      commit.playerStorageOwnerId === undefined || commit.vitalsOwnerId === undefined ||
      commit.droppedItemsOwnerId === undefined) {
      yield* unsupportedMobSimulation(context.state, 'OwnerRegistrationUnavailable')
      return noMobProjectileStep
    }
    const preflight = yield* Effect.result(Effect.all([
      commit.coordinator.snapshot(commit.entitiesOwnerId, GameplayEntityRosterSchema),
      commit.coordinator.snapshot(commit.playerOwnerId, PlayerServiceSnapshotSchema),
      commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema),
      commit.coordinator.snapshot(commit.vitalsOwnerId, ExperienceOrbVitalsOwnerSnapshotSchema),
      commit.coordinator.snapshot(commit.droppedItemsOwnerId, DroppedItemOwnerSnapshotSchema),
    ]))
    if (Result.isFailure(preflight)) {
      if (preflight.failure._tag === 'ReplicatedOwnerUnknown') {
        yield* unsupportedMobSimulation(context.state, 'OwnerRegistrationUnavailable')
        return noMobProjectileStep
      }
      return yield* Effect.fail(preflight.failure)
    }
    playerAlive = preflight.success[3].state.vitals.healthPoints > 0
  }
  let projectileWindow = window
  let world: ProjectileWorldAdapter | undefined = undefined
  if (ranged.length > 0) {
    // A ranged attack comes from a valid in-dimension mob, which contributes its chunk to `coords`.
    if (projectileWindow === undefined) projectileWindow = yield* openChunkWindow(store, coords)
    world = projectileWorldFor(roster, playerPosition, dimension, projectileWindow, coords)
  } else if (hasUnresolvedMobProjectiles && coords.length > 0) {
    if (projectileWindow === undefined) projectileWindow = yield* openChunkWindow(store, coords)
    world = projectileWorldFor(roster, playerPosition, dimension, projectileWindow, coords)
  }
  const sourceById = new Map(roster.entities.map((entity) => [entity.id, entity]))
  const newlyLaunchedIds = new Set<string>()
  for (const attack of ranged) {
    const source = sourceById.get(attack.source)
    if (source === undefined) continue
    const eyeY = projectileAxis(source.feetPosition.y + (source.kind === BLAZE_KIND ? 1.5 : PLAYER_DIMENSIONS.eyeHeight))
    const targetY = projectileAxis(playerPosition.y + PLAYER_DIMENSIONS.eyeHeight)
    const from = position(PositionAxis(source.feetPosition.x), eyeY, PositionAxis(source.feetPosition.z))
    const to = position(PositionAxis(playerPosition.x), targetY, PositionAxis(playerPosition.z))
    // A non-empty `ranged` list opened this window above.
    const lineOfSight = world!.lineOfSight(from, to, 'voxel', BlockLength(Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z)))
    if (Result.isFailure(lineOfSight)) {
      if (lineOfSight.failure._tag === 'ProjectilePathUnavailable') continue
      yield* recordEntityWorldDataFault(context.state, 'ProjectileLineOfSight', lineOfSight.failure, source.id)
      continue
    }
    if (!lineOfSight.success) continue
    const dx = to.x - from.x
    const dy = to.y - from.y
    const dz = to.z - from.z
    const horizontal = Math.hypot(dx, dz)
    const fireball = source.kind === BLAZE_KIND || source.kind === GHAST_KIND
    const rawId = mobProjectileId(String(source.id), Number(tick), source.kind === SHULKER_KIND ? 'shulker-bullet-guided' : source.kind === GHAST_KIND ? 'ghast-fireball' : fireball ? 'fireball' : source.kind === WITCH_KIND ? 'potion' : 'arrow')
    const projectileId = Schema.decodeUnknownSync(ProjectileIdSchema)(rawId)
    if (existingIds.has(rawId) || resolvedProjectileIds.has(projectileId)) continue
    const request: ProjectileLaunchRequest = {
      projectileId,
      dimension,
      shooter: source.id,
      tick,
      expectedRevision: yield* commit.coordinator.revision,
      expectedDimensionRevision: yield* commit.coordinator.dimensionRevision(dimension),
      kind: 'projectile',
      position: from,
      yawRadians: AngleRadians(Math.atan2(-dx, -dz)),
      pitchRadians: AngleRadians(-Math.atan2(dy, horizontal)),
      speed: Schema.decodeUnknownSync(BlocksPerSecondSchema)(source.kind === SHULKER_KIND ? 3 : fireball ? 20 : 60),
      profile: source.kind === SHULKER_KIND ? SHULKER_BULLET_PROFILE : fireball ? BLAZE_FIREBALL_PROFILE : ARROW_PROFILE,
    }
    yield* service.launch(request)
    existingIds.add(rawId)
    newlyLaunchedIds.add(rawId)
  }

  const projectileSnapshot = yield* service.snapshot
  const mobRecords = projectileSnapshot.state.projectiles.filter(({ id, dimension: recordDimension }) => {
    const value = String(id)
    return value.startsWith('mx-gameplay:mob:') && recordDimension === dimension && !resolvedProjectileIds.has(id)
  })
  if (mobRecords.length === 0 && pendingForDimension.length === 0) return noMobProjectileStep
  const projectileAdapter = world
  const entitiesOwnerId = commit.entitiesOwnerId!
  const entitySnapshot = yield* commit.coordinator.snapshot(entitiesOwnerId, GameplayEntityRosterSchema)
  if (projectileSnapshot.revision !== entitySnapshot.revision) {
    return yield* Effect.fail(new WorldRevisionConflict({
      expected: projectileSnapshot.revision,
      actual: entitySnapshot.revision,
    }))
  }
  let dimensionRevision = yield* commit.coordinator.dimensionRevision(dimension)
  let expectedRevision = entitySnapshot.revision
  const tracking = { ...entitySnapshot.state.shulkerBulletTracking }
  const projectileIds = new Set(projectileSnapshot.state.projectiles.map(({ id }) => String(id)))
  if (Object.keys(tracking).some((id) => !projectileIds.has(id))) {
    return yield* Effect.fail({ _tag: 'InvalidShulkerBulletTracking', reason: 'unknown-projectile' })
  }
  const updatedProjectiles = new Map<string, typeof mobRecords[number]>()
  const currentPending = entitySnapshot.state.pendingMobProjectileImpacts ?? []
  const pendingById = new Map(currentPending.map((impact) => [impact.id, impact]))
  const newPending: MobProjectilePendingImpact[] = []
  const toStep: Array<Readonly<{
    id: ProjectileId
    record: typeof mobRecords[number]
    previewHit: boolean
    world: ProjectileWorld
  }>> = []
  const retiredIds: ProjectileId[] = []

  for (const record of mobRecords) {
    if (pendingById.has(record.id)) continue
    if (record.projectile.state === 'stuck') {
      newPending.push(pendingMobProjectileImpact(record.id, record.shooter, record.projectile.hit, record.dimension))
      continue
    }
    if (record.projectile.state === 'despawned') {
      if (record.projectile.reason === 'entity-hit') {
        return yield* Effect.fail({ _tag: 'MobProjectileImpactOutcomeUnavailable', projectileId: record.id })
      }
      retiredIds.push(record.id)
      continue
    }
    const id = record.id
    const launchTick = projectileLaunchTick(id)
    if (launchTick === undefined) continue
    const guided = id.split(':')[2] === 'shulker-bullet-guided'
    const previousGuidance = tracking[id]
    if (guided && previousGuidance?.lastSteeredTick === currentTick) continue
    if (launchTick === currentTick && !newlyLaunchedIds.has(id) && !guided) continue
    if (!guided) {
      const expectedAge = Math.max(0, (currentTick - launchTick) * PROJECTILE_FIXED_STEP_SECONDS)
      if (record.projectile.ageSeconds + PROJECTILE_AGE_TOLERANCE_SECONDS >= expectedAge + PROJECTILE_FIXED_STEP_SECONDS) continue
    }
    if (projectileAdapter === undefined) {
      if (coords.length === 0) {
        const invalidPosition = mobMovementCell(record.projectile.position) === undefined
          ? record.projectile.position
          : playerPosition
        yield* recordEntityWorldDataFault(context.state, 'ProjectileStep', {
          _tag: 'EntityWorldInvalidCell',
          reason: 'not-block-coordinate',
          position: invalidPosition,
        }, record.shooter)
        continue
      }
      return yield* Effect.fail({ _tag: 'ProjectileWorldUnavailable' })
    }
    let guidedRecord = record
    let updatedGuidance = tracking[id]
    if (guided && updatedGuidance === undefined) {
      updatedGuidance = { target: PLAYER_BLAST_ENTITY_ID, steps: NonNegativeTickCount(10),
        direction: shulkerDirection(record.projectile.position, playerPosition), lastSteeredTick: Schema.decodeUnknownSync(SimulationTickSchema)(currentTick) }
    }
    if (updatedGuidance !== undefined && updatedGuidance.steps > 0 && !playerAlive) {
      guidedRecord = { ...record, profile: { ...record.profile, gravity: Schema.decodeUnknownSync(BlocksPerSecondSquaredSchema)(16) } }
      updatedGuidance = { ...updatedGuidance, steps: NonNegativeTickCount(0), lastSteeredTick: Schema.decodeUnknownSync(SimulationTickSchema)(currentTick) }
    } else if (updatedGuidance !== undefined && updatedGuidance.steps > 0) {
      const bulletPosition = record.projectile.position
      const aim = { ...playerPosition, y: PositionAxis(playerPosition.y + PLAYER_DIMENSIONS.eyeHeight / 2) }
      const passedTarget = updatedGuidance.direction === 'east' ? bulletPosition.x >= aim.x
        : updatedGuidance.direction === 'west' ? bulletPosition.x <= aim.x
          : updatedGuidance.direction === 'up' ? bulletPosition.y >= aim.y
            : updatedGuidance.direction === 'down' ? bulletPosition.y <= aim.y
              : updatedGuidance.direction === 'south' ? bulletPosition.z >= aim.z : bulletPosition.z <= aim.z
      const direction = updatedGuidance.steps === 1 || passedTarget ? shulkerDirection(bulletPosition, aim, updatedGuidance.direction) : updatedGuidance.direction
      const components = {
        x: direction === 'east' ? 3 : direction === 'west' ? -3 : 0,
        y: direction === 'up' ? 3 : direction === 'down' ? -3 : 0,
        z: direction === 'south' ? 3 : direction === 'north' ? -3 : 0,
      }
      const velocity = record.projectile.velocity
      guidedRecord = { ...record, projectile: { ...record.projectile, velocity: {
        x: BlocksPerSecond(velocity.x + (components.x - velocity.x) * 0.2),
        y: BlocksPerSecond(velocity.y + (components.y - velocity.y) * 0.2),
        z: BlocksPerSecond(velocity.z + (components.z - velocity.z) * 0.2),
      } } }
      updatedGuidance = { ...updatedGuidance, direction, steps: NonNegativeTickCount(updatedGuidance.steps === 1 || passedTarget ? 10 : updatedGuidance.steps - 1), lastSteeredTick: Schema.decodeUnknownSync(SimulationTickSchema)(currentTick) }
    }
    if (guided && updatedGuidance !== undefined) updatedGuidance = { ...updatedGuidance, lastSteeredTick: Schema.decodeUnknownSync(SimulationTickSchema)(currentTick) }
    projectileAdapter.resetUnloadedCells()
    const preview = stepProjectile(
      guidedRecord.projectile,
      DeltaTimeSecs(PROJECTILE_FIXED_STEP_SECONDS),
      projectileAdapter.world,
      guidedRecord.profile,
    )
    const queryFailure = projectileAdapter.queryFailure()
    if (queryFailure !== undefined) {
      yield* recordEntityWorldDataFault(context.state, 'ProjectileStep', queryFailure, record.shooter)
      continue
    }
    const unloadedEntry = projectileAdapter.unloadedEntryFraction()
    const hitElapsed = preview.hit === undefined
      ? PROJECTILE_FIXED_STEP_SECONDS
      : Number(preview.hit.flightTimeSeconds) - Number(record.projectile.ageSeconds)
    if (unloadedEntry !== undefined && unloadedEntry * PROJECTILE_FIXED_STEP_SECONDS <= hitElapsed) {
      // A chunk the store has not loaded yet is worth waiting for; one outside the window may never be read.
      if (projectileAdapter.windowExitFraction() === unloadedEntry) retiredIds.push(record.id)
      continue
    }
    if (guided && updatedGuidance !== undefined) {
      tracking[id] = updatedGuidance
      updatedProjectiles.set(id, guidedRecord)
    }
    toStep.push({ id: record.id, record: guidedRecord, previewHit: preview.hit !== undefined, world: projectileAdapter.world })
    if (preview.hit !== undefined) {
      newPending.push(pendingMobProjectileImpact(record.id, record.shooter, preview.hit, record.dimension))
    }
  }

  const mergedPending = new Map(pendingById)
  for (const impact of newPending) mergedPending.set(impact.id, impact)
  const pendingCandidate = [...mergedPending.values()]
  if (!Equal.equals(currentPending, pendingCandidate) || updatedProjectiles.size > 0) {
    const delta = yield* commit.coordinator.commit({
      expectedRevision,
      expectedDimensions: [],
      changes: [{
        ownerId: entitiesOwnerId,
        state: { ...entitySnapshot.state, pendingMobProjectileImpacts: pendingCandidate,
          ...(updatedProjectiles.size === 0 ? {} : { shulkerBulletTracking: tracking }) },
      }, ...(updatedProjectiles.size === 0 ? [] : [{
        ownerId: commit.projectileOwnerId,
        state: { projectiles: projectileSnapshot.state.projectiles.map((record) => updatedProjectiles.get(String(record.id)) ?? record) },
      }])],
    })
    expectedRevision = delta.revision
  }

  for (const candidate of toStep) {
    const outcome = yield* service.step({
      projectileId: candidate.id,
      tick,
      expectedRevision,
      expectedDimensionRevision: dimensionRevision,
      deltaTime: DeltaTimeSecs(PROJECTILE_FIXED_STEP_SECONDS),
      world: candidate.world,
      blockAddressOfHit: (hit) => {
        return {
          dimension: Schema.decodeUnknownSync(DimensionIdSchema)(candidate.record.dimension),
          // Block hits come only from AABBs built from validated BlockAxis cells.
          position: blockPosition(
            BlockAxis(Math.floor(hit.point.x)),
            BlockAxis(Math.floor(hit.point.y)),
            BlockAxis(Math.floor(hit.point.z)),
          ),
        }
      },
    })
    if (candidate.previewHit !== (outcome.hit !== undefined)) {
      return yield* Effect.fail({ _tag: 'MobProjectilePreviewMismatch', projectileId: candidate.id })
    }
    expectedRevision = outcome.revision
    dimensionRevision = Schema.decodeUnknownSync(DimensionRevisionSchema)(Number(dimensionRevision) + 1)
  }

  const impacts = [...mergedPending.values()].filter(({ hit }) => hit.point.dimension === dimension)
  return { impacts, retiredIds }
})

type MobProjectileResolution = Readonly<{
  readonly playerDamages: ReadonlyArray<PlayerDamageEvent>
  readonly drops: ReadonlyArray<MobDropEvent>
  readonly experience: ReadonlyArray<MobExperienceEvent>
  readonly seed: number
  readonly shield: ShieldBlockingState | null
  readonly immunity: DamageImmunityState | null
  readonly ignitions: ReadonlyArray<BurningActor>
}>

const resolveMobProjectileImpactsOnce = (
  context: GameplayStageContext,
  impacts: ReadonlyArray<MobProjectilePendingImpact>,
  retiredIds: ReadonlyArray<ProjectileId>,
  dimension: Dimension,
  tick: import('@nerima-games/mc-kernel').SimulationTick,
  difficulty: import('../domain/survival-hunger.js').SurvivalDifficulty,
  seed: number,
  currentShield: ShieldBlockingState | null,
  currentImmunity: DamageImmunityState | null,
  disabledUntil: import('@nerima-games/mc-kernel').SimulationTick | null,
): Effect.Effect<MobProjectileResolution, unknown> => Effect.gen(function* () {
  const { commit } = context
  const noChange: MobProjectileResolution = {
    playerDamages: [],
    drops: [],
    experience: [],
    seed,
    shield: currentShield,
    immunity: currentImmunity,
    ignitions: [],
  }
  if (impacts.length === 0 && retiredIds.length === 0) return noChange
  // The only caller supplies outcomes from launchAndStepMobProjectiles, which
  // returns no outcomes when the stage has no commit coordinator.
  const projectileCommit = commit!
  const entitiesOwnerId = projectileCommit.entitiesOwnerId!
  const projectileOwnerId = projectileCommit.projectileOwnerId!

  const entitySnapshot = yield* projectileCommit.coordinator.snapshot(entitiesOwnerId, GameplayEntityRosterSchema)
  const expectedRevision = entitySnapshot.revision
  const resolved = new Set(entitySnapshot.state.resolvedMobProjectileIds ?? [])
  const pendingImpacts = impacts.filter(({ id }) => !resolved.has(id))
  const consumedIds = new Set(impacts.map(({ id }) => id))
  const projectileSnapshot = yield* projectileCommit.coordinator.snapshot(projectileOwnerId, ProjectileServiceSnapshotSchema)
  if (projectileSnapshot.revision !== expectedRevision) {
    return yield* Effect.fail(new WorldRevisionConflict({
      expected: expectedRevision,
      actual: projectileSnapshot.revision,
    }))
  }
  const playerImpacts = context.options.playerInvulnerable === true
    ? []
    : pendingImpacts.filter(({ kind, hit }) => kind === WITCH_KIND || (hit.kind === 'entity' && hit.entityId === PLAYER_BLAST_ENTITY_ID))
  const entityById = new Map(entitySnapshot.state.entities.map((entity) => [entity.id, entity]))
  const mobHits: MobDamageHit[] = pendingImpacts.flatMap((impact) => {
    if (impact.kind === WITCH_KIND || impact.hit.kind !== 'entity' || !entityById.has(impact.hit.entityId)) return []
    return [{
      id: impact.hit.entityId,
      damage: { amount: impact.kind === BLAZE_KIND ? 6 : impact.kind === SHULKER_KIND ? SHULKER_ATTACK_DAMAGE : 3, cause: impact.kind === BLAZE_KIND ? 'in_fire' : 'projectile' },
      burning: impact.kind === BLAZE_KIND,
    }]
  })
  const damagePlan = planMobDamageRoster(entitySnapshot.state, mobHits, tick)
  // The frame seed and generated casualties contain no external roll counts or overrides.
  const casualtyDrops = Result.getOrThrow(rollCasualtyDrops(damagePlan.casualties, seed))
  const casualtyExperience = Result.getOrThrow(rollCasualtyExperience(damagePlan.casualties, casualtyDrops.seed))
  let nextRewardSeed = casualtyExperience.seed
  const entityCandidate = Result.getOrThrow(restoreGameplayEntityMetadata(
    damagePlan.roster,
    entitySnapshot.state,
    dimension,
  ))
  const currentTick = Number(tick)
  const resolvedMobProjectileIds = new Set(
    [...resolved].filter((id) => projectileLaunchTick(String(id)) === currentTick),
  )
  for (const impact of impacts) resolvedMobProjectileIds.add(impact.id)
  const removedTrackingIds = new Set([...consumedIds, ...retiredIds].map(String))
  const remainingTracking = Object.fromEntries(Object.entries(entityCandidate.shulkerBulletTracking ?? {})
    .filter(([id]) => !removedTrackingIds.has(id)))
  const entityCandidateWithProjectileMarkers = {
    ...entityCandidate,
    resolvedMobProjectileIds: [...resolvedMobProjectileIds],
    pendingMobProjectileImpacts: (entitySnapshot.state.pendingMobProjectileImpacts ?? [])
      .filter(({ id }) => !consumedIds.has(id)),
    ...(entityCandidate.shulkerBulletTracking === undefined ? {} : { shulkerBulletTracking: remainingTracking }),
  }
  const projectileCandidate = {
    projectiles: projectileSnapshot.state.projectiles.filter(({ id }) =>
      !consumedIds.has(id) && !retiredIds.includes(id)),
  }

  let storageSnapshot: Readonly<{ revision: number; state: PlayerStorage }> | undefined
  let vitalsSnapshot: Readonly<{ revision: number; state: { readonly vitals: import('@nerima-games/mc-sim').Vitals } }> | undefined
  let storage: PlayerStorage | undefined
  let vitals: import('@nerima-games/mc-sim').Vitals | undefined
  let projectileStatus: ValidatedStatusEffectState | undefined
  let projectileStatusOriginal: ValidatedStatusEffectState | undefined
  let shield = currentShield
  let immunity = currentImmunity
  const playerDamages: PlayerDamageEvent[] = []
  const ignitedPlayers = new Set<string>()
  if (playerImpacts.length > 0) {
    const [playerSnapshot, readStorage, readVitals] = yield* Effect.all([
      projectileCommit.coordinator.snapshot(projectileCommit.playerOwnerId!, PlayerServiceSnapshotSchema),
      projectileCommit.coordinator.snapshot(projectileCommit.playerStorageOwnerId!, PlayerStorageSnapshotSchema),
      projectileCommit.coordinator.snapshot(projectileCommit.vitalsOwnerId!, ExperienceOrbVitalsOwnerSnapshotSchema),
    ])
    if (playerSnapshot.revision !== expectedRevision || readStorage.revision !== expectedRevision || readVitals.revision !== expectedRevision) {
      return yield* Effect.fail(new WorldRevisionConflict({
        expected: expectedRevision,
        actual: playerSnapshot.revision !== expectedRevision
          ? playerSnapshot.revision
          : readStorage.revision !== expectedRevision
            ? readStorage.revision
            : readVitals.revision,
      }))
    }
    if (projectileCommit.statusEffectsOwnerId !== undefined) {
      const readStatus = yield* projectileCommit.coordinator.snapshot(projectileCommit.statusEffectsOwnerId, ValidatedStatusEffectStateSchema)
      if (readStatus.revision !== expectedRevision) {
        return yield* Effect.fail(new WorldRevisionConflict({ expected: expectedRevision, actual: readStatus.revision }))
      }
      projectileStatus = readStatus.state
      projectileStatusOriginal = readStatus.state
    }
    storageSnapshot = readStorage
    vitalsSnapshot = readVitals
    storage = readStorage.state
    vitals = readVitals.state.vitals
    const playerPose = playerSnapshot.state.pose
    const pose = {
      feetPosition: {
        x: playerPose.feetPosition.x,
        y: playerPose.feetPosition.y,
        z: playerPose.feetPosition.z,
      },
      yawRadians: playerPose.yawRadians,
      pitchRadians: playerPose.pitchRadians,
    }
    for (const impact of playerImpacts) {
      const attacker = entityById.get(impact.source)
      const attackerAt = attacker?.feetPosition ?? impact.hit.point
      if (impact.kind === WITCH_KIND) {
        const direct = impact.hit.kind === 'entity' && impact.hit.entityId === PLAYER_BLAST_ENTITY_ID
        const impactDistance = Math.hypot(impact.hit.point.x - playerPose.feetPosition.x, impact.hit.point.y - playerPose.feetPosition.y, impact.hit.point.z - playerPose.feetPosition.z)
        const intensity = direct ? 1 : Math.max(0, 1 - impactDistance / 4)
        if (intensity === 0 || vitals.healthPoints <= 0) continue
        const status = projectileStatus!
        const has = (type: 'poison' | 'slowness' | 'weakness') => status.effects.some((effect) => effect.type === type)
        const targetDistance = Math.hypot(attackerAt.x - playerPose.feetPosition.x, attackerAt.y - playerPose.feetPosition.y, attackerAt.z - playerPose.feetPosition.z)
        let potion: 'poison' | 'slowness' | 'weakness' | 'instant_damage'
        if (vitals.healthPoints > 8 && !has('poison')) potion = 'poison'
        else if (targetDistance >= 3 && !has('slowness')) potion = 'slowness'
        else if (vitals.healthPoints >= 8 && !has('weakness')) {
          const batch = yield* Effect.fromResult(drawRolls(nextRewardSeed, 1))
          nextRewardSeed = batch.seed
          potion = (yield* Effect.fromResult(rollAt(batch, 0))) < 0.25 ? 'weakness' : 'instant_damage'
        } else potion = 'instant_damage'
        if (potion === 'instant_damage') {
          const application = yield* Effect.fromResult(validateStatusEffectApplication({ type: potion, durationSecs: 0 }))
          const outcome = applyStatusEffectToValidatedState(status, application)
          projectileStatus = outcome.state
          const protection = enchantmentProtectionFactor(enchantmentSourcesForEquipment(storage.equipment), 'generic')
          for (const instant of outcome.instantEffects) {
            const modifiers = statusEffectModifiers(projectileStatus)
            const absorbed = absorbStatusEffectDamage(projectileStatus, 6 * 2 ** instant.amplifier * intensity * modifiers.damageTakenMultiplier * protection)
            projectileStatus = absorbed.state
            if (absorbed.damage > 0) {
              vitals = applyVitalsDamage(vitals, {
                amount: yield* Effect.fromResult(DamageAmount.result(absorbed.damage)),
                cause: yield* Effect.fromResult(DamageCause.result('generic')),
              })
            }
          }
        } else {
          projectileStatus = applyStatusEffectToValidatedState(status, persistentStatusEffectApplicationFromValidatedFields({
            type: potion, durationSecs: FixedDurationSecs((potion === 'poison' ? 45 : 90) * intensity),
          })).state
        }
        continue
      }
      const burning = impact.kind === BLAZE_KIND
      const incoming = {
        attacker: impact.source,
        attackerPosition: Schema.decodeUnknownSync(WorldPositionSchema)({ dimension, ...attackerAt }),
        kind: 'projectile' as const,
        amount: burning ? 6 : impact.kind === SHULKER_KIND ? SHULKER_ATTACK_DAMAGE : 3,
      }
      const intent = {
        _tag: 'SetShieldBlocking' as const,
        actor: PLAYER_BLAST_ENTITY_ID,
        blocking: shield !== null,
      }
      const prepared: HostileAttackPreparation = (yield* Effect.fromResult(prepareHostileAttackWithShieldCooldown(intent, {
        tick,
        dimension,
        pose,
        hasShield: storage.equipment.slots.offhand?.item === 'shield',
        currentShield: shield,
        incoming,
        difficulty,
        damageState: immunity,
      }, disabledUntil, false))).attack
      shield = prepared.shield.blocking && prepared.shield.raisedAt !== null
        ? { actor: prepared.shield.actor, raisedAt: prepared.shield.raisedAt }
        : null
      immunity = prepared.damageState
      if (impact.kind === SHULKER_KIND && projectileStatus !== undefined && !prepared.shield.blocked && vitals.healthPoints > 0) {
        projectileStatus = applyStatusEffectToValidatedState(projectileStatus, persistentStatusEffectApplicationFromValidatedFields({
          type: 'levitation', durationSecs: FixedDurationSecs(10),
        })).state
      }
      if (prepared.shield.durabilityDamage > 0) {
        const wear: EquipmentWear = yield* Effect.fromResult(damageEquipmentWithUnbreaking(
          { storage, seed: nextRewardSeed },
          'offhand',
          yield* Effect.fromResult(ItemDamage.result(prepared.shield.durabilityDamage)),
          'tool',
        ))
        storage = wear.storage
        nextRewardSeed = wear.seed
        if (storage.equipment.slots.offhand?.item !== 'shield') shield = null
      }
      const projectileModifiers = statusEffectModifiers(projectileStatus ?? emptyStatusEffectState())
      if (prepared.appliedAmount === 0 || projectileModifiers.damageTakenMultiplier === 0 ||
        (impact.kind === BLAZE_KIND && projectileModifiers.fireResistance)) continue
      const armor: ArmorHitResolution = yield* Effect.fromResult(prepareArmorHit(storage.equipment, {
        amount: prepared.appliedAmount,
        cause: impact.kind === BLAZE_KIND ? 'in_fire' : 'projectile',
      }, projectileModifiers.damageTakenMultiplier))
      const absorbed = absorbStatusEffectDamage(projectileStatus ?? emptyStatusEffectState(), vitals.healthPoints > 0 ? armor.damage.amount : 0)
      if (projectileStatus !== undefined) projectileStatus = absorbed.state
      if (absorbed.damage > 0) {
        const amount = yield* Effect.fromResult(DamageAmount.result(absorbed.damage))
        const cause = yield* Effect.fromResult(DamageCause.result(armor.damage.cause))
        vitals = applyVitalsDamage(vitals, { amount, cause })
      }
      const worn: EquipmentWear = yield* Effect.fromResult(
        damageArmorWithUnbreaking({ storage, seed: nextRewardSeed }, armor),
      )
      storage = worn.storage
      nextRewardSeed = worn.seed
      playerDamages.push({
        _tag: 'HostileContact',
        source: impact.source,
        kind: impact.kind,
        at: impact.hit.point,
        damage: armor.damage,
      })
      if (impact.kind === BLAZE_KIND && !prepared.shield.blocked) ignitedPlayers.add(impact.id)
    }
  }

  let droppedCandidate: DroppedItemOwnerSnapshot | undefined
  if (casualtyDrops.drops.length > 0) {
    const droppedItemsOwnerId = projectileCommit.droppedItemsOwnerId!
    const snapshot = yield* projectileCommit.coordinator.snapshot(droppedItemsOwnerId, DroppedItemOwnerSnapshotSchema)
    if (snapshot.revision !== expectedRevision) {
      return yield* Effect.fail(new WorldRevisionConflict({ expected: expectedRevision, actual: snapshot.revision }))
    }
    // `tick` is the frame being resolved (tickCount + 1); pickup compares against tickCount itself.
    const eligibleFromFrame = (yield* Ref.get(context.state.tickCount)) + DROPPED_ITEM_PICKUP_DELAY_TICKS
    droppedCandidate = yield* Effect.fromResult(appendDroppedItemSpawns(
      snapshot.state,
      casualtyDrops.drops.map(({ item, count, at }) => ({ item, count, at, dimension, eligibleFromFrame })),
      expectedRevision,
    ))
  }

  const changes: ReplicatedOwnerCandidate[] = []
  if (!Equal.equals(entitySnapshot.state, entityCandidateWithProjectileMarkers)) {
    changes.push({ ownerId: entitiesOwnerId, state: entityCandidateWithProjectileMarkers })
  }
  if (!Equal.equals(projectileSnapshot.state, projectileCandidate)) {
    changes.push({ ownerId: projectileOwnerId, state: projectileCandidate })
  }
  if (storageSnapshot !== undefined && storage !== undefined && !Equal.equals(storageSnapshot.state, storage)) {
    changes.push({ ownerId: projectileCommit.playerStorageOwnerId!, state: storage })
  }
  if (vitalsSnapshot !== undefined && vitals !== undefined && !Equal.equals(vitalsSnapshot.state.vitals, vitals)) {
    changes.push({ ownerId: projectileCommit.vitalsOwnerId!, state: { vitals } })
  }
  if (projectileStatus !== undefined && !Equal.equals(projectileStatusOriginal, projectileStatus)) {
    changes.push({ ownerId: projectileCommit.statusEffectsOwnerId!, state: projectileStatus })
  }
  if (droppedCandidate !== undefined) {
    changes.push({ ownerId: projectileCommit.droppedItemsOwnerId!, state: droppedCandidate })
  }
  // Non-empty impacts consume a pending roster entry, and retired IDs remove
  // a projectile record; this function only runs when one of those sets exists.
  yield* projectileCommit.coordinator.commit({ expectedRevision, expectedDimensions: [], changes })
  if (projectileStatus !== undefined) {
    yield* Ref.set(context.state.playerStatusEffectModifiers, statusEffectModifiers(projectileStatus))
  }

  const livingEntityIds = new Set(damagePlan.roster.entities.map(({ id }) => id))
  const ignitions: BurningActor[] = pendingImpacts.flatMap((impact): ReadonlyArray<BurningActor> => {
    const hit = impact.hit
    if (impact.kind !== BLAZE_KIND || hit.kind !== 'entity') return []
    if (hit.entityId === PLAYER_BLAST_ENTITY_ID) {
      if (!ignitedPlayers.has(impact.id)) return []
      return [{
        id: 'player',
        kind: 'player',
        position: { x: Math.floor(hit.point.x), y: Math.floor(hit.point.y), z: Math.floor(hit.point.z) },
        remainingTicks: 100,
        damageCooldownTicks: 20,
      }]
    }
    if (!livingEntityIds.has(hit.entityId)) return []
    const target = damagePlan.roster.entities.find(({ id }) => id === hit.entityId)!
    return [{
      id: String(target.id),
      kind: 'entity',
      position: { x: Math.floor(target.feetPosition.x), y: Math.floor(target.feetPosition.y), z: Math.floor(target.feetPosition.z) },
      remainingTicks: 100,
      damageCooldownTicks: 20,
    }]
  })
  return {
    playerDamages,
    drops: casualtyDrops.drops,
    experience: casualtyExperience.experience,
    seed: nextRewardSeed,
    shield,
    immunity,
    ignitions,
  }
})

const resolveMobProjectileImpacts = (
  context: GameplayStageContext,
  impacts: ReadonlyArray<MobProjectilePendingImpact>,
  retiredIds: ReadonlyArray<ProjectileId>,
  dimension: Dimension,
  tick: import('@nerima-games/mc-kernel').SimulationTick,
  difficulty: import('../domain/survival-hunger.js').SurvivalDifficulty,
  seed: number,
  currentShield: ShieldBlockingState | null,
  currentImmunity: DamageImmunityState | null,
  disabledUntil: import('@nerima-games/mc-kernel').SimulationTick | null,
): Effect.Effect<MobProjectileResolution, unknown> => {
  const retryRevisionConflict = (retriesRemaining: number): Effect.Effect<MobProjectileResolution, unknown> =>
    resolveMobProjectileImpactsOnce(
      context,
      impacts,
      retiredIds,
      dimension,
      tick,
      difficulty,
      seed,
      currentShield,
      currentImmunity,
      disabledUntil,
    ).pipe(Effect.catchIf(
      (error): error is WorldRevisionConflict => error instanceof WorldRevisionConflict,
      (error) => retriesRemaining > 0
        ? retryRevisionConflict(retriesRemaining - 1)
        : Effect.fail(error),
    ))
  return retryRevisionConflict(2)
}

const explosionReadPositions = (
  center: Readonly<{ x: number; y: number; z: number }>,
): Effect.Effect<ReadonlyArray<BlockPosition>, unknown> => Effect.gen(function* () {
  const reach = explosionBlockReach(ExplosionPower(TNT_EXPLOSION_POWER))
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
  const [xs, ys, zs] = yield* Effect.all([
    axisRange(center.x),
    axisRange(center.y),
    axisRange(center.z),
  ])
  const positions: BlockPosition[] = []
  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) positions.push(blockPosition(x, y, z))
    }
  }
  return positions
})

const explosionBlockReader = (
  blocks: ReadonlyArray<Readonly<{
    position: BlockPosition
    reading: Readonly<{ _tag: 'Block'; block: import('@nerima-games/mc-kernel').BlockId }>
      | Readonly<{ _tag: 'ChunkNotLoaded' }>
      | Readonly<{ _tag: 'OutOfWorld' }>
  }>>,
): Result.Result<ExplosionBlockReader, EntityWorldQueryFailure> => {
  const resolved = Result.all(blocks.map(({ position: cell, reading }) => reading._tag === 'Block'
    ? Result.map(
        Result.mapError(explosionBlockOf(reading.block, { blueSkull: false }), (failure): EntityWorldQueryFailure =>
          failure._tag === 'ExplosionValidationFailure'
            ? { _tag: 'EntityWorldUnregisteredBlockId', cell, blockId: reading.block }
            : { _tag: 'EntityWorldRegistryFailure', cell, failure }),
        (block) => ({ cell, block }),
      )
    : Result.succeed(undefined)))
  return Result.map(resolved, (entries) => {
    const byPosition = new Map<string, ExplosionBlock>()
    for (const entry of entries) {
      if (entry === undefined) continue
      const { cell, block } = entry
      byPosition.set(blockPositionKeyOf(cell), block)
    }
    return ({ x, y, z }) => byPosition.get(`${String(x)},${String(y)},${String(z)}`)
  })
}

const EMPTY_EXPLOSION_BLOCKS: ReadonlyMap<ExplosionBlockPosition, ExplosionBlock> = new Map()

const runTntSimulation = (
  context: GameplayStageContext,
  dt: DeltaTimeSecs,
): Effect.Effect<undefined, unknown> => Effect.gen(function* () {
  if (context.options.mobSimulation === false) return
  const { commit, state } = context
  if (commit === undefined) return

  if (commit.tntService === undefined) {
    if (commit.tntOwnerId === undefined) return
    const tntSnapshot = yield* Effect.result(commit.coordinator.snapshot(
      commit.tntOwnerId,
      TntServiceSnapshotSchema,
    ))
    if (Result.isFailure(tntSnapshot)) {
      if (tntSnapshot.failure._tag === 'ReplicatedOwnerUnknown') {
        yield* unsupportedMobSimulation(state, 'OwnerRegistrationUnavailable')
        return
      }
      return yield* Effect.fail(tntSnapshot.failure)
    }
    if (tntSnapshot.success.state.tnts.some(({ state: tntState }) => tntState.kind === 'primed')) {
      yield* unsupportedMobSimulation(state, 'TntServiceUnavailable')
    }
    return
  }

  const initial = yield* Effect.result(commit.tntService.snapshot)
  if (Result.isFailure(initial)) {
    if (initial.failure._tag === 'ReplicatedOwnerUnknown') {
      yield* unsupportedMobSimulation(state, 'OwnerRegistrationUnavailable')
      return
    }
    return yield* Effect.fail(initial.failure)
  }
  const primedIds = initial.success.state.tnts
    .filter(({ state: tntState }) => tntState.kind === 'primed')
    .map(({ id }) => id)
  if (primedIds.length === 0) return
  if (commit.tntOwnerId === undefined) {
    yield* unsupportedMobSimulation(state, 'OwnerRegistrationUnavailable')
    return
  }
  const entityOwnerId = commit.entitiesOwnerId

  // A blast that catches TNT queues its own id again; each repeat has removed at least one TNT block.
  for (const id of primedIds) {
    const current = yield* commit.tntService.snapshot
    const record = current.state.tnts.find((candidate) => candidate.id === id)
    if (record === undefined || record.state.kind !== 'primed') continue
    const expectedDimensionRevision = yield* commit.coordinator.dimensionRevision(record.dimension)
    const willDetonate = record.state.remainingFuseSecs <= dt
    const seed = yield* Ref.get(state.rollSeed)
    let entityRoster: GameplayEntityRoster | undefined
    let playerState: PlayerServiceSnapshot | undefined
    let tntSourcesSnapshot: GameplayTntSourcesSnapshot | undefined
    let tntCells: ReadonlyArray<BlockPosition> = []
    // The TNT service does not consult this reader until the fuse is due.
    let blocks: ExplosionBlockReader = EMPTY_EXPLOSION_BLOCKS.get.bind(EMPTY_EXPLOSION_BLOCKS)
    let explosionEntities: ReadonlyArray<{ readonly id: import('@nerima-games/mc-kernel').EntityId; readonly feetPosition: Position }> = []

    if (willDetonate) {
      const tntSourcesOwnerId = commit.tntSourcesOwnerId
      if (tntSourcesOwnerId === undefined) {
        yield* unsupportedMobSimulation(state, 'OwnerRegistrationUnavailable')
        return
      }
      const tntSourcesSnapshotResult = yield* commit.coordinator.snapshot(
        tntSourcesOwnerId,
        GameplayTntSourcesSnapshotSchema,
      )
      if (tntSourcesSnapshotResult.revision !== current.revision) {
        return yield* Effect.fail(new WorldRevisionConflict({
          expected: current.revision,
          actual: tntSourcesSnapshotResult.revision,
        }))
      }
      tntSourcesSnapshot = tntSourcesSnapshotResult.state
      if (entityOwnerId === undefined) {
        yield* unsupportedMobSimulation(state, 'EntityRosterOwnerUnavailable')
        return
      }
      const readPositions = yield* Effect.result(explosionReadPositions(record.center))
      if (Result.isFailure(readPositions)) {
        yield* recordEntityWorldDataFault(state, 'TntExplosion', {
          _tag: 'EntityWorldInvalidCell',
          reason: 'not-block-coordinate',
          position: position(
            PositionAxis(record.center.x),
            PositionAxis(record.center.y),
            PositionAxis(record.center.z),
          ),
        }, id)
        continue
      }
      const reads = readPositions.success
      const observed = yield* commit.coordinator.observe(
        entityOwnerId,
        GameplayEntityRosterSchema,
        reads.map((readPosition) => ({ dimension: record.dimension, position: readPosition })),
      )
      const player = yield* commit.coordinator.snapshot(commit.playerOwnerId, PlayerServiceSnapshotSchema)
      if (observed.revision !== current.revision || player.revision !== current.revision) {
        return yield* Effect.fail(new WorldRevisionConflict({
          expected: current.revision,
          actual: observed.revision !== current.revision ? observed.revision : player.revision,
        }))
      }
      entityRoster = observed.state
      playerState = player.state
      const explosionBlocks = explosionBlockReader(observed.blocks)
      if (Result.isFailure(explosionBlocks)) {
        yield* recordEntityWorldDataFault(state, 'TntExplosion', explosionBlocks.failure)
        continue
      }
      blocks = explosionBlocks.success
      tntCells = observed.blocks.flatMap(({ position: cell, reading }) =>
        reading._tag === 'Block' && reading.block === TNT_BLOCK_ID ? [cell] : [])
      const mobEntities = observed.state.entities
        .filter(({ dimension }) => dimension === record.dimension)
        .map(({ id: entityId, feetPosition }) => ({
          id: entityId,
          feetPosition,
        }))
      const playerPosition = player.state.pose.feetPosition
      explosionEntities = playerPosition.dimension === record.dimension
        ? [...mobEntities, {
            id: PLAYER_BLAST_ENTITY_ID,
            feetPosition: position(
              PositionAxis(playerPosition.x),
              PositionAxis(playerPosition.y),
              PositionAxis(playerPosition.z),
            ),
          }]
        : mobEntities
    }

    const outcome = yield* commit.tntService.advance({
      id,
      deltaTimeSecs: dt,
      expectedRevision: current.revision,
      expectedDimensionRevision,
      radius: TNT_EXPLOSION_POWER,
      seed,
      blocks,
      entities: explosionEntities,
    })
    if (outcome._tag !== 'DetonationPlanned') continue
    // The TNT service can plan detonation only after the fuse-due snapshot path above.
    const roster = Option.getOrThrow(Option.fromNullishOr(entityRoster))
    const player = Option.getOrThrow(Option.fromNullishOr(playerState))
    const effects = outcome.explosion.entityEffects
    const sources = Option.getOrThrow(Option.fromNullishOr(tntSourcesSnapshot))
    const playerTriggeredTnt = sources.sources.some((source) => source.tntId === id)
    const destroyed = new Set(outcome.explosion.destroyedBlocks.map(({ x, y, z }) => `${String(x)},${String(y)},${String(z)}`))
    const caughtCells = tntCells.filter((cell) => destroyed.has(blockPositionKeyOf(cell)))
    if (caughtCells.length > 0) {
      const fuses = yield* Effect.fromResult(drawRolls(seed, caughtCells.length))
      const caught = yield* Effect.fromResult(primeCaughtTnt(current.state.tnts, record.dimension, caughtCells, fuses))
      yield* commit.coordinator.commit({
        expectedRevision: outcome.expectedRevision,
        expectedDimensions: [{ dimension: record.dimension, expectedRevision: outcome.expectedDimensionRevision }],
        changes: [
          { ownerId: commit.tntOwnerId, state: { tnts: [...current.state.tnts, ...caught] } },
          ...(playerTriggeredTnt && commit.tntSourcesOwnerId !== undefined ? [{
            ownerId: commit.tntSourcesOwnerId,
            state: {
              sources: [
                ...sources.sources,
                ...caught.map(({ id: tntId }) => ({ tntId, killCredit: 'player-triggered-tnt' as const })),
              ],
            },
          }] : []),
        ],
        blockWrite: Schema.decodeUnknownSync(WorldWriteBatchSchema)({
          world: commit.coordinator.worldId,
          expectedWorldRevision: outcome.expectedRevision,
          dimension: record.dimension,
          expectedDimensionRevision: outcome.expectedDimensionRevision,
          edits: caughtCells.map((cell) => ({ position: cell, block: AIR_BLOCK_ID })),
        }),
      })
      yield* Ref.set(state.rollSeed, fuses.seed)
      primedIds.push(id)
      continue
    }
    const mobHits = effects.flatMap((effect): ReadonlyArray<MobExplosionHit> => {
      if (!roster.entities.some(({ id: entityId, dimension }) =>
        entityId === effect.id && dimension === record.dimension)) return []
      const hit: MobExplosionHit = {
        id: effect.id,
        damage: { amount: effect.damage, cause: 'explosion' },
        knockback: effect.knockback,
        ...(playerTriggeredTnt ? { killCredit: 'player-triggered-tnt' } : {}),
      }
      return [hit]
    })
    const deathTick = Schema.decodeUnknownSync(SimulationTickSchema)(yield* Ref.get(state.tickCount))
    const mobBlast = planMobExplosionRoster(roster, mobHits, deathTick)
    const mobBlastRoster = mobBlast.roster
    const loot = Result.getOrThrow(rollCasualtyDrops(mobBlast.casualties, seed))
    const casualtyExperience = Result.getOrThrow(rollCasualtyExperience(mobBlast.casualties, loot.seed))
    let nextRollSeed = casualtyExperience.seed
    const explosion: Explosion = { source: 'tnt', power: TNT_EXPLOSION_POWER }
    const playerEffect = player.pose.feetPosition.dimension === record.dimension
      ? effects.find(({ id: effectId }) => effectId === PLAYER_BLAST_ENTITY_ID)
      : undefined
    // Only set when armor and Resistance mitigation runs. At Resistance V
    // (`damageTakenMultiplier` 0) the blast emits no event, like melee,
    // projectile and fire.
    let playerDamage: PlayerDamageEvent | undefined

    let playerCandidate: PlayerServiceSnapshot | undefined
    let blastStatusCandidate: ValidatedStatusEffectState | undefined
    let storageCandidate: PlayerStorage | undefined
    let vitalsCandidate: { readonly vitals: import('@nerima-games/mc-sim').Vitals } | undefined
    if (playerEffect !== undefined) {
      // TntService emits effects only for positive exposure; its damage formula adds one.
      const damageEvent: PlayerDamageEvent = {
        _tag: 'Explosion',
        source: id,
        kind: PRIMED_TNT_KIND,
        at: outcome.explosion.center,
        explosion,
        damage: { amount: playerEffect.damage, cause: 'explosion' },
      }
      const playerOwnerId = commit.playerOwnerId
      const playerStorageOwnerId = commit.playerStorageOwnerId
      const vitalsOwnerId = commit.vitalsOwnerId
      if (playerOwnerId === undefined || playerStorageOwnerId === undefined || vitalsOwnerId === undefined) {
        yield* unsupportedMobSimulation(state, 'OwnerRegistrationUnavailable')
        return
      }
      const [storageSnapshot, vitalsSnapshot] = yield* Effect.all([
        commit.coordinator.snapshot(playerStorageOwnerId, PlayerStorageSnapshotSchema),
        commit.coordinator.snapshot(vitalsOwnerId, ExperienceOrbVitalsOwnerSnapshotSchema),
      ])
      if (storageSnapshot.revision !== outcome.expectedRevision || vitalsSnapshot.revision !== outcome.expectedRevision) {
        return yield* Effect.fail(new WorldRevisionConflict({
          expected: outcome.expectedRevision,
          actual: storageSnapshot.revision !== outcome.expectedRevision
            ? storageSnapshot.revision
            : vitalsSnapshot.revision,
        }))
      }
      const statusSnapshot = commit.statusEffectsOwnerId === undefined
        ? undefined
        : yield* commit.coordinator.snapshot(commit.statusEffectsOwnerId, ValidatedStatusEffectStateSchema)
      if (statusSnapshot !== undefined && statusSnapshot.revision !== outcome.expectedRevision) {
        return yield* Effect.fail(new WorldRevisionConflict({ expected: outcome.expectedRevision, actual: statusSnapshot.revision }))
      }
      let storage = storageSnapshot.state
      let vitals = vitalsSnapshot.state.vitals
      const modifiers = yield* Ref.get(state.playerStatusEffectModifiers)
      if (context.options.playerInvulnerable !== true && modifiers.damageTakenMultiplier > 0) {
        const armor = yield* Effect.fromResult(prepareArmorHit(
          storage.equipment,
          damageEvent.damage,
          modifiers.damageTakenMultiplier,
        ))
        playerDamage = { ...damageEvent, damage: armor.damage }
        const absorbed = absorbStatusEffectDamage(statusSnapshot?.state ?? emptyStatusEffectState(), vitals.healthPoints > 0 ? armor.damage.amount : 0)
        if (statusSnapshot !== undefined && !Equal.equals(statusSnapshot.state, absorbed.state)) blastStatusCandidate = absorbed.state
        if (absorbed.damage > 0) {
          const amount = yield* Effect.fromResult(DamageAmount.result(absorbed.damage))
          const cause = yield* Effect.fromResult(DamageCause.result(armor.damage.cause))
          vitals = applyVitalsDamage(vitals, { amount, cause })
        }
        const wear = yield* Effect.fromResult(
          damageArmorWithUnbreaking({ storage, seed: nextRollSeed }, armor),
        )
        storage = wear.storage
        nextRollSeed = wear.seed
      }
      if (!Equal.equals(storageSnapshot.state, storage)) storageCandidate = storage
      if (!Equal.equals(vitalsSnapshot.state.vitals, vitals)) vitalsCandidate = { vitals }
      const moved = playerEffect.knockback
      const positionAfterBlast = {
        ...player.pose.feetPosition,
        x: player.pose.feetPosition.x + moved.x,
        y: player.pose.feetPosition.y + moved.y,
        z: player.pose.feetPosition.z + moved.z,
      }
      if (
        positionAfterBlast.x !== player.pose.feetPosition.x ||
        positionAfterBlast.y !== player.pose.feetPosition.y ||
        positionAfterBlast.z !== player.pose.feetPosition.z
      ) {
        playerCandidate = yield* Schema.decodeUnknownEffect(PlayerServiceSnapshotSchema)({
          ...player,
          pose: { ...player.pose, feetPosition: positionAfterBlast },
        })
      }
    }

    const tntSourcesOwnerId = commit.tntSourcesOwnerId
    const tntSourcesCandidate = sources.sources.some((source) => source.tntId === id)
      ? Schema.decodeUnknownSync(GameplayTntSourcesSnapshotSchema)({
          sources: sources.sources.filter((source) => source.tntId !== id),
        })
      : undefined

    let droppedCandidate: DroppedItemOwnerSnapshot | undefined
    if (loot.drops.length > 0) {
      const droppedItemsOwnerId = commit.droppedItemsOwnerId
      if (droppedItemsOwnerId === undefined) {
        yield* unsupportedMobSimulation(state, 'OwnerRegistrationUnavailable')
        return
      }
      const droppedSnapshot = yield* commit.coordinator.snapshot(
        droppedItemsOwnerId,
        DroppedItemOwnerSnapshotSchema,
      )
      if (droppedSnapshot.revision !== outcome.expectedRevision) {
        return yield* Effect.fail(new WorldRevisionConflict({
          expected: outcome.expectedRevision,
          actual: droppedSnapshot.revision,
        }))
      }
      const drops: ReadonlyArray<DroppedItemSpawn> = loot.drops.map(({ item, count, at }) => ({
        item, count, at, dimension: record.dimension, eligibleFromFrame: deathTick + DROPPED_ITEM_PICKUP_DELAY_TICKS,
      }))
      droppedCandidate = yield* Effect.fromResult(
        appendDroppedItemSpawns(droppedSnapshot.state, drops, outcome.expectedRevision),
      )
    }

    const changes: ReplicatedOwnerCandidate[] = []
    if (!Equal.equals(roster, mobBlastRoster)) {
      changes.push({
        ownerId: Option.getOrThrow(Option.fromNullishOr(entityOwnerId)),
        state: mobBlastRoster,
      })
    }
    if (playerCandidate !== undefined) changes.push({ ownerId: commit.playerOwnerId, state: playerCandidate })
    if (storageCandidate !== undefined && commit.playerStorageOwnerId !== undefined) {
      changes.push({ ownerId: commit.playerStorageOwnerId, state: storageCandidate })
    }
    if (vitalsCandidate !== undefined && commit.vitalsOwnerId !== undefined) {
      changes.push({ ownerId: commit.vitalsOwnerId, state: vitalsCandidate })
    }
    if (blastStatusCandidate !== undefined && commit.statusEffectsOwnerId !== undefined) {
      changes.push({ ownerId: commit.statusEffectsOwnerId, state: blastStatusCandidate })
    }
    if (droppedCandidate !== undefined && commit.droppedItemsOwnerId !== undefined) {
      changes.push({ ownerId: commit.droppedItemsOwnerId, state: droppedCandidate })
    }
    if (tntSourcesCandidate !== undefined && tntSourcesOwnerId !== undefined) {
      changes.push({ ownerId: tntSourcesOwnerId, state: tntSourcesCandidate })
    }

    yield* commit.tntService.commitDetonation({ id: outcome.id, planRevision: outcome.planRevision }, changes)
    if (blastStatusCandidate !== undefined) {
      yield* Ref.set(state.playerStatusEffectModifiers, statusEffectModifiers(blastStatusCandidate))
    }

    if (loot._tag === 'Unsupported') yield* recordMobRuleIssues(state, 'MobDrop', loot.issues)
    if (casualtyExperience._tag === 'Unsupported') {
      yield* recordMobRuleIssues(state, 'MobExperience', casualtyExperience.issues)
    }
    yield* Ref.set(state.rollSeed, nextRollSeed)
    if (loot.drops.length > 0) yield* Ref.update(state.mobDrops, (pending) => [...pending, ...loot.drops])
    if (casualtyExperience.experience.length > 0) {
      yield* Ref.update(state.mobExperience, (pending) => [...pending, ...casualtyExperience.experience])
    }
    if (playerDamage !== undefined) yield* Ref.update(state.playerDamages, (pending) => [...pending, playerDamage])
    const destroyedPositions = outcome.explosion.destroyedBlocks.map(({ x, y, z }) => blockPosition(
      Result.getOrThrow(BlockAxis.result(x)),
      Result.getOrThrow(BlockAxis.result(y)),
      Result.getOrThrow(BlockAxis.result(z)),
    ))
    const settlement = yield* Effect.result(settleNetherPortals(commit.coordinator, commit.playerStorageOwnerId, state.portalCandidates, record.dimension, destroyedPositions))
    if (Result.isFailure(settlement)) yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'WorldCommit', subject: 'Tnt', error: settlement.failure })
    const disturbed = destroyedPositions.map(blockPositionKeyOf)
    if (disturbed.length > 0) yield* Ref.update(state.fallingBlocks, (queue) => disturb(queue, disturbed))
  }
})

const runMobSimulation = (
  context: GameplayStageContext,
  dt: DeltaTimeSecs,
): Effect.Effect<undefined, unknown> => Effect.gen(function* () {
  const { state, store, commit } = context
  if (context.options.mobSimulation === false) {
    yield* Ref.set(state.pendingMobKnockbacks, [])
    return
  }
  if (commit === undefined) {
    yield* unsupportedMobSimulation(state, 'WorldCommitCoordinatorUnavailable')
    return
  }
  if (commit.entitiesOwnerId === undefined) {
    yield* unsupportedMobSimulation(state, 'EntityRosterOwnerUnavailable')
    return
  }

  const entitySnapshot = yield* commit.coordinator.snapshot(
    commit.entitiesOwnerId,
    GameplayEntityRosterSchema,
  )
  const faultedEntities = new Map<
    GameplayEntityRoster['entities'][number]['id'],
    GameplayEntityRoster['entities'][number]
  >()
  for (const entity of entitySnapshot.state.entities) {
    if (!isMobBehaviourRepairFault(entity.behaviour)) continue
    faultedEntities.set(entity.id, entity)
    yield* recordGameplayEntityStageFault(state, {
      _tag: 'MobBehaviourRepairFault',
      entityId: entity.id,
      entityKind: entity.kind,
      failure: entity.behaviour.failure,
    })
  }
  let tickRoster: GameplayEntityRoster = {
    ...entitySnapshot.state,
    entities: entitySnapshot.state.entities.filter(({ behaviour }) => !isMobBehaviourRepairFault(behaviour)),
  }
  const playerSnapshot = yield* commit.coordinator.snapshot(
    commit.playerOwnerId,
    PlayerServiceSnapshotSchema,
  )
  if (entitySnapshot.revision !== playerSnapshot.revision) {
    return yield* Effect.fail(new WorldRevisionConflict({
      expected: entitySnapshot.revision,
      actual: playerSnapshot.revision,
    }))
  }
  const expectedRevision = entitySnapshot.revision
  const playerPosition = position(
    PositionAxis(playerSnapshot.state.pose.feetPosition.x),
    PositionAxis(playerSnapshot.state.pose.feetPosition.y),
    PositionAxis(playerSnapshot.state.pose.feetPosition.z),
  )
  const seed = yield* Ref.get(state.rollSeed)
  // Spawn cadence assumes the host runs `entities` once per simulation tick.
  // W5 HW7 adds the fixed-step loop; count this stage pass, never frame dt.
  // `entities` runs before `fluids`, which advances this counter later in the pass.
  const currentTick = (yield* Ref.get(state.tickCount)) + 1
  const stageTick = Schema.decodeUnknownSync(SimulationTickSchema)(currentTick)
  const dimension = playerSnapshot.state.pose.feetPosition.dimension
  const otherDimensionEntities = tickRoster.entities.filter((entity) =>
    entity.dimension !== undefined && entity.dimension !== dimension,
  ).map((entity) => {
    if (entity.kind !== 'enderman' || !isHostileMobSnapshot(entity.behaviour)) return entity
    const behaviour = clearEndermanAnger(entity.behaviour)
    return behaviour === entity.behaviour ? entity : { ...entity, behaviour }
  })
  tickRoster = {
    ...tickRoster,
    entities: tickRoster.entities.filter((entity) =>
      entity.dimension === undefined || entity.dimension === dimension,
    ),
  }
  const timeOfDay = yield* context.time.timeOfDay
  const daytime = dimension === 'overworld' && !(yield* context.time.isNight)
  const thunderstorm = (yield* Ref.get(state.weather)).weather === 'thunder'
  let playerInWater = false
  if (daytime && !thunderstorm && tickRoster.entities.some(({ kind }) => kind === 'drowned')) {
    const halfWidth = PLAYER_DIMENSIONS.width / 2
    const minX = Math.floor(playerPosition.x - halfWidth)
    const maxX = Math.floor(playerPosition.x + halfWidth - 1e-7)
    const minY = Math.floor(playerPosition.y)
    const maxY = Math.floor(playerPosition.y + PLAYER_DIMENSIONS.height - 1e-7)
    const minZ = Math.floor(playerPosition.z - halfWidth)
    const maxZ = Math.floor(playerPosition.z + halfWidth - 1e-7)
    if (![minX, maxX, minY, maxY, minZ, maxZ].every(Number.isSafeInteger)) {
      yield* recordEntityWorldDataFault(state, 'MobMovement', {
        _tag: 'EntityWorldInvalidCell', reason: 'not-block-coordinate', position: playerPosition,
      })
    } else {
      const window = yield* openChunkWindow(store, chunkCoordsAround(playerPosition, 1))
      for (let x = minX; x <= maxX; x += 1) {
        for (let y = minY; y <= maxY; y += 1) {
          for (let z = minZ; z <= maxZ; z += 1) {
            const cell = blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))
            const sampled = entityWorldCellAt(window, cell)
            if (Result.isFailure(sampled)) {
              yield* recordEntityWorldDataFault(state, 'MobMovement', sampled.failure)
            } else if (sampled.success._tag === 'Loaded' &&
              (sampled.success.properties.fluid === 'water' || DROWNED_TARGET_WATER_PLANTS.has(sampled.success.blockId))) {
              playerInWater = true
            } else if (sampled.success._tag === 'Loaded') {
              const defaults = defaultBlockState(sampled.success.blockId)
              if (Result.isFailure(defaults)) {
                yield* recordGameplayEntityStageFault(state, {
                  _tag: 'WorldDataFailure', source: 'MobMovement', operation: 'ReadBlockState', position: cell, reason: defaults.failure,
                })
              } else if (defaults.success.waterlogged !== undefined) {
                const reading = yield* Effect.result(store.getBlockWithState(cell))
                if (Result.isFailure(reading)) {
                  yield* recordGameplayEntityStageFault(state, {
                    _tag: 'WorldDataFailure', source: 'MobMovement', operation: 'ReadBlockState', position: cell, reason: reading.failure,
                  })
                } else if (reading.success._tag === 'Block' && reading.success.block === sampled.success.blockId &&
                  reading.success.state?.waterlogged === true) {
                  playerInWater = true
                }
              }
            }
          }
        }
      }
    }
  }
  const drownedTarget = { daytime, playerInWater, thunderstorm }
  const invalidMovementEntities = tickRoster.entities.filter((entity) =>
    (entity.dimension === undefined || entity.dimension === dimension) &&
    MOB_MOVEMENT_POLICIES.has(entity.kind) &&
    mobMovementCell(entity.feetPosition) === undefined,
  )
  const invalidMovementEntityIds = new Set(invalidMovementEntities.map(({ id }) => id))
  for (const entity of invalidMovementEntities) {
    yield* recordGameplayEntityStageFault(state, {
      _tag: 'MobMovementExecutionFault',
      entityId: entity.id,
      reason: mobHasStoredMovement(entity) ? 'invalid-goal' : 'invalid-state',
    })
  }
  for (const entity of invalidMovementEntities) faultedEntities.set(entity.id, entity)
  tickRoster = {
    ...tickRoster,
    entities: tickRoster.entities.filter(({ id }) => !invalidMovementEntityIds.has(id)),
  }
  const hasMovableMobBeforeFiltering = invalidMovementEntities.length > 0 ||
    hasMobMovementCandidates(tickRoster, dimension, playerPosition)
  if (hasMovableMobBeforeFiltering && mobMovementCell(playerPosition) === undefined) {
    yield* recordEntityWorldDataFault(state, 'MobMovement', {
      _tag: 'EntityWorldInvalidCell',
      reason: 'not-block-coordinate',
      position: playerPosition,
    })
  }
  const endermanLooking = new Set<ReturnType<typeof EntityId>>()
  const endermanVisible = new Set<ReturnType<typeof EntityId>>()
  let endermanTarget: ReturnType<typeof EntityId> | undefined
  const endermen = tickRoster.entities.filter(({ kind }) => kind === 'enderman')
  if (endermen.length > 0) {
    if (commit.vitalsOwnerId === undefined) {
      yield* unsupportedMobSimulation(state, 'OwnerRegistrationUnavailable')
      for (const entity of endermen) faultedEntities.set(entity.id, entity)
      tickRoster = { ...tickRoster, entities: tickRoster.entities.filter(({ id }) => !faultedEntities.has(id)) }
    } else {
      const vitals = yield* commit.coordinator.snapshot(commit.vitalsOwnerId, ExperienceOrbVitalsOwnerSnapshotSchema)
      if (vitals.revision !== expectedRevision) {
        return yield* Effect.fail(new WorldRevisionConflict({ expected: expectedRevision, actual: vitals.revision }))
      }
      if (vitals.state.vitals.healthPoints > 0) endermanTarget = PLAYER_BLAST_ENTITY_ID
    }
  }
  let endermanWorld: ProjectileWorldAdapter | undefined
  for (const entity of endermen) {
    if (endermanTarget === undefined) break
    const gaze = isLookingAtEnderman(playerPosition, playerSnapshot.state.pose.yawRadians,
      playerSnapshot.state.pose.pitchRadians, entity.feetPosition)
    const anger = isHostileMobSnapshot(entity.behaviour) ? entity.behaviour.endermanAnger : undefined
    const closeAngry = anger?.stareTicks === 5 && anger.target === PLAYER_BLAST_ENTITY_ID &&
      isWithinMobMeleeRange(entity.kind, entity.feetPosition, playerPosition)
    if (!gaze && !closeAngry) continue
    if (endermanWorld === undefined) {
      // Every acquisition segment is inside the 64-block feet range; include the eye-cell margin.
      const coords = chunkCoordsAround(playerPosition, 65)
      const window = yield* openChunkWindow(store, coords)
      endermanWorld = projectileWorldFor(tickRoster, playerPosition, dimension, window, coords)
    }
    const from = position(PositionAxis(playerPosition.x), PositionAxis(playerPosition.y + PLAYER_DIMENSIONS.eyeHeight), PositionAxis(playerPosition.z))
    const to = position(PositionAxis(entity.feetPosition.x), PositionAxis(entity.feetPosition.y + ENDERMAN_DIMENSIONS.eyeHeight), PositionAxis(entity.feetPosition.z))
    const visible = endermanWorld.lineOfSight(from, to, 'shape', BlockLength(Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z)))
    if (Result.isFailure(visible)) {
      if (visible.failure._tag === 'ProjectilePathUnavailable') continue
      yield* recordEntityWorldDataFault(state, 'EndermanGaze', visible.failure, entity.id)
      faultedEntities.set(entity.id, entity)
      continue
    }
    if (visible.success) {
      endermanVisible.add(entity.id)
      if (gaze) endermanLooking.add(entity.id)
    }
  }
  const eyeOf = (feet: Position): Position => position(
    PositionAxis(feet.x), PositionAxis(feet.y + PLAYER_DIMENSIONS.eyeHeight), PositionAxis(feet.z),
  )
  const obscuredCreepers = new Set<import('@nerima-games/mc-sim').EntityId>()
  const nearbyCreepers = tickRoster.entities.filter((entity) =>
    entity.kind === CREEPER_KIND &&
    (entity.dimension === undefined || entity.dimension === dimension) &&
    Math.hypot(
      entity.feetPosition.x - playerPosition.x,
      entity.feetPosition.y - playerPosition.y,
      entity.feetPosition.z - playerPosition.z,
    ) <= CREEPER_IGNITION_RANGE_BLOCKS)
  if (nearbyCreepers.length > 0) {
    const coords = chunkCoordsAround(playerPosition, CREEPER_IGNITION_RANGE_BLOCKS + 1)
    const window = yield* openChunkWindow(store, coords)
    const sightWorld = projectileWorldFor(tickRoster, playerPosition, dimension, window, coords)
    for (const entity of nearbyCreepers) {
      const sight = clearPath(sightWorld, eyeOf(entity.feetPosition), eyeOf(playerPosition))
      if (Result.isSuccess(sight)) {
        if (!sight.success) obscuredCreepers.add(entity.id)
      } else if (sight.failure._tag === 'ProjectilePathUnavailable') {
        obscuredCreepers.add(entity.id)
      } else {
        yield* recordEntityWorldDataFault(state, 'CreeperSight', sight.failure, entity.id)
        faultedEntities.set(entity.id, entity)
      }
    }
  }
  tickRoster = { ...tickRoster, entities: tickRoster.entities.filter(({ id }) => !faultedEntities.has(id)) }
  const knockbacks = yield* Ref.get(state.pendingMobKnockbacks)
  const hasMovableMob = hasMobMovementCandidates(tickRoster, dimension, playerPosition) ||
    endermanLooking.size > 0 ||
    tickRoster.entities.some(({ id }) => knockbacks.some((knockback) => knockback.id === id))
  const movementCoords = mobMovementChunkCoords(tickRoster, playerPosition)
  const hasUndeadForDaylight = hasUndeadDaylightCandidates(tickRoster, dimension)
  let movementWindow: import('../domain/chunk-window.js').ChunkWindow | undefined = undefined
  let movementWorld: ReturnType<typeof mobMovementWorldFromChunkWindow> | undefined = undefined
  let daylightFacts: ReadonlyMap<import('@nerima-games/mc-sim').EntityId, Readonly<{ exposed: boolean; inWater: boolean; bright?: boolean }>> = new Map()
  if (hasMovableMob || hasUndeadForDaylight) {
    const coords = hasMovableMob
      ? movementCoords
      : undeadDaylightChunkCoords(tickRoster, dimension)
    movementWindow = yield* openChunkWindow(store, coords)
    if (hasMovableMob) {
      movementWorld = mobMovementWorldFromChunkWindow(movementWindow)
    }
    if (hasUndeadForDaylight) {
      // A stopped undead still burns or extinguishes when SM3 has no movement work.
      const daylight = yield* undeadDaylightFacts(
        tickRoster,
        movementWindow,
        store,
        daytime,
        dimension,
      )
      daylightFacts = daylight.facts
      const daylightFaultEntityIds = yield* handleUndeadDaylightFaults(state, daylight.faults, tickRoster, faultedEntities)
      tickRoster = {
        ...tickRoster,
        entities: tickRoster.entities.filter(({ id }) => !daylightFaultEntityIds.has(id)),
      }
    }
  }
  const sweep = planMobRosterSweep(tickRoster, {
    target: playerPosition,
    simulationTick: stageTick,
    endermanGaze: { target: endermanTarget, looking: endermanLooking, visible: endermanVisible },
    dt,
    drownedTarget,
    undeadDaylight: daylightFacts,
    obscuredCreepers,
  }, RandomSeed(seed))
  const sweepFaultEntityIds = new Set(sweep.faults.map(({ entityId }) => entityId))
  for (const fault of sweep.faults) {
    yield* recordGameplayEntityStageFault(state, fault)
  }
  for (const entity of tickRoster.entities) {
    if (sweepFaultEntityIds.has(entity.id)) faultedEntities.set(entity.id, entity)
  }
  const sweepRoster = {
    ...sweep.roster,
    entities: sweep.roster.entities.filter(({ id }) => !sweepFaultEntityIds.has(id)),
  }
  const teleport = yield* planEndermanTeleportRoster(
    sweepRoster,
    store,
    sweep.teleports,
  )
  const teleportFaultEntityIds = new Set(teleport.faults.map(({ entityId }) => entityId))
  for (const fault of teleport.faults) {
    yield* recordEntityWorldDataFault(state, 'EndermanTeleport', fault.failure, fault.entityId)
  }
  for (const entity of tickRoster.entities) {
    if (teleportFaultEntityIds.has(entity.id)) faultedEntities.set(entity.id, entity)
  }
  const teleportRoster = {
    ...teleport.roster,
    entities: teleport.roster.entities.filter(({ id }) => !teleportFaultEntityIds.has(id)),
  }
  const previousCourtship = yield* Ref.get(state.animalCourtship)
  const courtship = planAnimalCourtship(teleportRoster, previousCourtship.pairs, previousCourtship.tick !== currentTick)
  const selectedSlot = yield* Ref.get(state.selectedHotbarSlot)
  const heldStorage = selectedSlot === undefined ? undefined : yield* commit.coordinator.snapshot(
    commit.playerStorageOwnerId, PlayerStorageSnapshotSchema,
  )
  if (heldStorage !== undefined && heldStorage.revision !== expectedRevision) {
    return yield* Effect.fail(new WorldRevisionConflict({ expected: expectedRevision, actual: heldStorage.revision }))
  }
  const followingRoster = applyAnimalFollowing(teleportRoster, playerPosition,
    selectedSlot === undefined ? undefined : heldStorage?.state.inventory.slots[selectedSlot]?.item)
  const courtshipRoster = applyCourtshipGoals(followingRoster, courtship.ongoing)
  const failedPathSearches = yield* Ref.get(state.failedPathSearches)
  const movement = movementWorld === undefined
    ? {
        roster: courtshipRoster,
        faults: [] as ReadonlyArray<MobMovementRosterFault>,
        failedSearches: new Map() as FailedMobPathSearches,
      }
    : Result.getOrThrow(planMobMovementRoster(
      planMobKnockbackRoster(courtshipRoster, knockbacks, movementWorld),
      playerPosition, movementWorld, stageTick, dimension,
      { target: endermanTarget, looking: endermanLooking, visible: endermanVisible }, failedPathSearches, drownedTarget))
  // No rollback if the commit below fails: every record is re-checked against the world before use.
  yield* Ref.set(state.failedPathSearches, movement.failedSearches)
  const movementFaultEntityIds = new Set(movement.faults.map(({ entityId }) => entityId))
  for (const fault of movement.faults) {
    yield* recordMobMovementRosterFault(state, fault)
  }
  for (const entity of tickRoster.entities) {
    if (movementFaultEntityIds.has(entity.id)) faultedEntities.set(entity.id, entity)
  }
  const movementRoster = {
    ...movement.roster,
    entities: movement.roster.entities.filter(({ id }) => !movementFaultEntityIds.has(id)),
  }
  const stageFaultEntityIds = new Set([...sweepFaultEntityIds, ...teleportFaultEntityIds, ...movementFaultEntityIds])
  const pendingMobImpacts = entitySnapshot.state.pendingMobProjectileImpacts ?? []
  const ghastImpacts = pendingMobImpacts.filter((impact) =>
    impact.kind === GHAST_KIND && impact.hit.point.dimension === dimension,
  )
  if (ghastImpacts.length > 0 && commit.projectileOwnerId === undefined) {
    yield* unsupportedMobSimulation(state, 'OwnerRegistrationUnavailable')
    return
  }
  const ghastImpactIds = new Set(ghastImpacts.map(({ id }) => id))
  const activeBlastEvents = [
    ...sweep.blasts.filter(({ source }) => !stageFaultEntityIds.has(source)),
    ...ghastImpacts.map((impact) => ({
      source: impact.source, kind: GHAST_KIND,
      at: position(PositionAxis(impact.hit.point.x), PositionAxis(impact.hit.point.y), PositionAxis(impact.hit.point.z)),
      explosion: { source: 'ghast' as const, power: 1 },
    })),
  ]
  const activeAttacks = sweep.attacks.filter(({ source }) => !stageFaultEntityIds.has(source))
  if (activeAttacks.some(({ attackerKind }) => attackerKind === BEE_KIND) && commit.statusEffectsOwnerId === undefined) {
    yield* unsupportedMobSimulation(state, 'OwnerRegistrationUnavailable')
    return
  }
  const exposureFailures: EntityWorldQueryFailure[] = []
  let blastExposure: ((at: Position, bounds: ProjectileWorld['entities'][number]['bounds']) => ExplosionExposure) | undefined
  if (activeBlastEvents.length > 0) {
    const coords = [...new Map(activeBlastEvents.flatMap(({ at, explosion }) =>
      chunkCoordsAround(at, Result.getOrThrow(explosionRadius(explosion.power)) + BLAST_TARGET_REACH_BLOCKS),
    ).map((coord) => [`${coord.cx},${coord.cz}`, coord])).values()]
    const window = yield* openChunkWindow(store, coords)
    const blastWorld = projectileWorldFor(movementRoster, playerPosition, dimension, window, coords)
    blastExposure = (at, bounds) => explosionExposure(bounds, (sample) => {
      const path = clearPath(blastWorld, sample, at)
      if (Result.isSuccess(path)) return path.success
      if (path.failure._tag !== 'ProjectilePathUnavailable') exposureFailures.push(path.failure)
      return false
    })
  }
  const blast = planMobBlastRoster(movementRoster, activeBlastEvents, stageTick,
    blastExposure && (({ at }, target) => blastExposure(at, mobBoundsOf(target))))
  const blastFaultEntityIds = new Set(blast.faults.map(({ entityId }) => entityId))
  for (const fault of blast.faults) yield* recordGameplayEntityStageFault(state, fault)
  for (const entity of tickRoster.entities) {
    if (blastFaultEntityIds.has(entity.id)) faultedEntities.set(entity.id, entity)
  }
  let blastRoster = {
    ...blast.roster,
    entities: blast.roster.entities.filter(({ id }) => !blastFaultEntityIds.has(id)),
  }
  let squidFacts = daylightFacts
  if (movementWindow !== undefined && blastRoster.entities.some(({ kind }) => kind === 'squid')) {
    const sensed = yield* undeadDaylightFacts(
      { ...blastRoster, entities: blastRoster.entities.filter(({ kind }) => kind === 'squid') },
      movementWindow, store, daytime, dimension,
    )
    squidFacts = sensed.facts
    const faultIds = yield* handleUndeadDaylightFaults(state, sensed.faults, tickRoster, faultedEntities)
    blastRoster = { ...blastRoster, entities: blastRoster.entities.filter(({ id }) => !faultIds.has(id)).map((entity) => {
      if (entity.kind !== 'squid') return entity
      const snapshot = isHostileMobSnapshot(entity.behaviour) ? entity.behaviour : undefined
      const behaviour = snapshot?.behaviour ?? entity.behaviour
      if (behaviour?._tag !== 'EcosystemMob') return entity
      const after = squidFacts.get(entity.id)
      if (after?.inWater !== true) return entity
      const updated = { ...behaviour, squidDryTicks: NonNegativeTickCount(0) }
      return { ...entity, behaviour: snapshot === undefined ? updated : { ...snapshot, behaviour: updated } }
    }) }
  }
  const undeadBurnHits: ReadonlyArray<MobDamageHit> = blastRoster.entities.flatMap<MobDamageHit>((entity) => {
    const behaviour = isHostileMobSnapshot(entity.behaviour) ? entity.behaviour.behaviour : entity.behaviour
    if (entity.kind === 'bee' && behaviour?._tag === 'EcosystemMob' && behaviour.beeStingTicks === 0) {
      return [{ id: entity.id, damage: { amount: Number(entity.healthPoints), cause: 'generic' } }]
    }
    if (entity.kind === 'squid' && behaviour?._tag === 'EcosystemMob') {
      const dryTicks = behaviour.squidDryTicks ?? 0
      if (dryTicks >= 320 && dryTicks % 20 === 0 && squidFacts.get(entity.id)?.inWater === false) {
        return [{ id: entity.id, damage: { amount: 2, cause: 'generic' } }]
      }
    }
    if (entity.kind !== 'zombie' && entity.kind !== 'skeleton' && entity.kind !== 'zombie_villager' && entity.kind !== 'drowned') return []
    if (behaviour?._tag !== 'EcosystemMob' || behaviour.burningTicks === 0 || behaviour.burningTicks % 20 !== 0) return []
    return [{ id: entity.id, damage: { amount: 1, cause: 'on_fire' }, burning: true }]
  })
  const undeadBurning = planMobDamageRoster(blastRoster, undeadBurnHits, stageTick)
  const mobCasualties = [...blast.casualties, ...undeadBurning.casualties]
  const offeredAttempts = yield* Ref.get(state.spawnAttempts)
  const difficulty = (yield* state.survivalHunger.snapshot).difficulty
  const lastHostileSpawnTick = yield* Ref.get(state.lastHostileSpawnTick)
  const intervalElapsed = yield* Effect.fromResult(
    hostileSpawnSearchDue(stageTick, lastHostileSpawnTick, difficulty),
  )
  const hostileSearchDue = difficulty !== 'peaceful' && intervalElapsed
  const casualtyDrops = Result.getOrThrow(rollCasualtyDrops(mobCasualties, sweep.seed))
  const casualtyExperience = Result.getOrThrow(rollCasualtyExperience(mobCasualties, casualtyDrops.seed))
  let searchedAttempts: ReadonlyArray<MobSpawnAttempt> = NO_ATTEMPTS
  let nextRollSeed = casualtyExperience.seed
  const passiveInitialSpawnPending = yield* Ref.get(state.passiveInitialSpawnPending)
  const lastPassiveSpawnTick = yield* Ref.get(state.lastPassiveSpawnTick)
  const hostileWindow = Result.getOrThrow(hostileSpawnsAllowed(timeOfDay))
  const passiveSearchDue = dimension === 'overworld' && !hostileWindow &&
    (passiveInitialSpawnPending || currentTick - lastPassiveSpawnTick >= PASSIVE_SPAWN_INTERVAL_TICKS)
  let hostileSearchCompleted = false
  let passiveSearchCompleted = false
  if (hostileSearchDue) {
    const ring = yield* searchSpawnCandidates(
      store,
      playerPosition,
      timeOfDay,
      RandomSeed(nextRollSeed),
      dimension,
      'hostile',
    )
    const fortress = dimension === 'nether'
      ? yield* searchFortressSpawnCandidates(store, playerPosition, timeOfDay, RandomSeed(ring.seed))
      : undefined
    for (const fault of [...ring.faults ?? [], ...fortress?.faults ?? []]) {
      yield* recordGameplayEntityStageFault(state, { _tag: 'WorldDataFailure', source: 'MobSpawnSearch', ...fault })
    }
    for (const failure of [...ring.worldFaults, ...fortress?.worldFaults ?? []]) {
      yield* recordGameplayEntityWorldDataFault(state, 'MobSpawnSearch', failure)
    }
    // Fortress candidates go first so that they get the free population slots.
    searchedAttempts = [...fortress?.attempts ?? [], ...ring.attempts.slice(0, HOSTILE_SPAWN_BATCH_SIZE)]
    nextRollSeed = (fortress ?? ring).seed
    hostileSearchCompleted = true
  }
  if (passiveSearchDue) {
    const found = yield* searchSpawnCandidates(
      store,
      playerPosition,
      timeOfDay,
      RandomSeed(nextRollSeed),
      dimension,
      'passive',
    )
    for (const fault of found.faults ?? []) {
      yield* recordGameplayEntityStageFault(state, { _tag: 'WorldDataFailure', source: 'MobSpawnSearch', ...fault })
    }
    for (const failure of found.worldFaults) {
      yield* recordGameplayEntityWorldDataFault(state, 'MobSpawnSearch', failure)
    }
    nextRollSeed = found.seed
    searchedAttempts = searchedAttempts.length === 0
      ? found.attempts.slice(0, PASSIVE_SPAWN_BATCH_SIZE)
      : [...searchedAttempts, ...found.attempts.slice(0, PASSIVE_SPAWN_BATCH_SIZE)]
    passiveSearchCompleted = true
  }
  const attempts = offeredAttempts.length === 0
    ? searchedAttempts
    : searchedAttempts.length === 0
      ? offeredAttempts
      : [...offeredAttempts, ...searchedAttempts]
  const spawned = planSpawnAttemptsOnRoster(undeadBurning.roster, attempts, difficulty,
    { centre: playerPosition, dimension })
  if (Result.isFailure(spawned)) {
    if (!Equal.equals(mobSpawnPlanFailures.get(state), spawned.failure)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'PlanBuild', subject: 'Entities', error: spawned.failure,
      })
      mobSpawnPlanFailures.set(state, spawned.failure)
    }
  } else {
    mobSpawnPlanFailures.delete(state)
  }
  // A tick whose spawn plan already failed has been reported; spawners wait for the next one.
  const spawners = dimension === 'nether' && Result.isSuccess(spawned)
    ? yield* runFortressSpawners(store, {
        roster: spawned.success.roster,
        target: playerPosition,
        tick: stageTick,
        lastRunTick: yield* Ref.get(state.lastSpawnerTick),
        difficulty,
        seed: RandomSeed(nextRollSeed),
      })
    : undefined
  for (const failure of spawners?.worldFaults ?? []) {
    yield* recordGameplayEntityWorldDataFault(state, 'MobSpawnSearch', failure)
  }
  if (spawners !== undefined) nextRollSeed = spawners.seed
  const spawnedRoster = spawners?.roster ?? (Result.isFailure(spawned) ? undeadBurning.roster : spawned.success.roster)

  const damageTick = Schema.decodeUnknownSync(SimulationTickSchema)(yield* Ref.get(state.tickCount))
  // Survival validates difficulty, and the tick above is decoded. Cooldowns start
  // empty, store only current ticks, and have no restore path; the counter only advances.
  const contactResolution = Result.getOrThrow(resolveHostileContacts(
    spawnedRoster.entities,
    playerPosition,
    damageTick,
    yield* Ref.get(state.hostileContactCooldowns),
    difficulty,
  ))
  // A contact whose damage attempt fails below drops its cooldown so it can retry.
  const contact = { damages: contactResolution.damages, cooldowns: new Map(contactResolution.cooldowns) }
  const playerBlasts = Result.getOrThrow(resolvePlayerBlastDamage(
    activeBlastEvents, playerPosition, difficulty,
    blastExposure && (({ at }) => blastExposure(at, playerBoundsAt(playerPosition))),
  ))
  for (const failure of exposureFailures) yield* recordEntityWorldDataFault(state, 'BlastExposure', failure)
  type HostileDamageEvent = Extract<PlayerDamageEvent, { readonly _tag: 'HostileContact' | 'Explosion' }>
  type HostileDamageInput = Readonly<{
    event: HostileDamageEvent
    attackKind: 'melee' | 'projectile' | 'explosion'
    difficulty: typeof difficulty
    disablesShield?: boolean
  }>
  const axeHolders = new Set(spawnedRoster.entities.flatMap(({ id, behaviour }) =>
    isHostileMobSnapshot(behaviour) && behaviour.heldItem !== undefined &&
    miningToolForItem(behaviour.heldItem)?.category === 'axe' ? [id] : []))
  const damageInputs: ReadonlyArray<HostileDamageInput> = context.options.playerInvulnerable === true ? [] : [
    ...activeAttacks.filter(({ mode }) => mode === 'melee').map((attack) => ({
      event: {
        _tag: 'HostileContact' as const,
        source: attack.source,
        kind: attack.attackerKind,
        at: attack.at,
        damage: { amount: attack.damage, cause: 'mob' as const },
      },
      attackKind: attack.mode,
      difficulty,
      disablesShield: axeHolders.has(attack.source),
    })),
    // Contact and blast resolvers already apply the selected difficulty. Their
    // events still pass through shield and hurt resistance without scaling twice.
    ...contact.damages.map((event) => ({
      event,
      attackKind: 'melee' as const,
      difficulty: 'normal' as const,
      disablesShield: axeHolders.has(event.source),
    })),
    ...playerBlasts.map((event) => ({
      event,
      attackKind: 'explosion' as const,
      difficulty: 'normal' as const,
    })),
  ]
  const damages = damageInputs.map(({ event }) => event)
  const pendingShieldBlocking = yield* Ref.get(state.pendingShieldBlocking)
  let shieldState = yield* Ref.get(state.shieldBlocking)
  const shieldCooldowns = new Map(yield* Ref.get(shieldCooldownsFor(state)))
  for (const [actor, until] of shieldCooldowns) {
    if (until <= damageTick) shieldCooldowns.delete(actor)
  }
  let damageImmunityState = yield* Ref.get(state.damageImmunity)
  const combatPose = {
    feetPosition: {
      x: playerSnapshot.state.pose.feetPosition.x,
      y: playerSnapshot.state.pose.feetPosition.y,
      z: playerSnapshot.state.pose.feetPosition.z,
    },
    yawRadians: playerSnapshot.state.pose.yawRadians,
    pitchRadians: playerSnapshot.state.pose.pitchRadians,
  }
  let storage: PlayerStorage | undefined
  let storageSnapshot: Readonly<{ revision: number; state: PlayerStorage }> | undefined
  let storageCandidate: PlayerStorage | undefined
  let vitalsCandidate: { readonly vitals: import('@nerima-games/mc-sim').Vitals } | undefined
  let resolvedDamages: ReadonlyArray<PlayerDamageEvent> = []
  let statusCandidate: ValidatedStatusEffectState | undefined
  const thornsDamageHits: MobDamageHit[] = []
  const stungBeeIds = new Set<ReturnType<typeof EntityId>>()
  if (damages.length > 0 || pendingShieldBlocking.length > 0) {
    if (
      commit.playerStorageOwnerId === undefined ||
      (damages.length > 0 && commit.vitalsOwnerId === undefined)
    ) {
      yield* unsupportedMobSimulation(state, 'OwnerRegistrationUnavailable')
      return
    }
    storageSnapshot = yield* commit.coordinator.snapshot(
      commit.playerStorageOwnerId,
      PlayerStorageSnapshotSchema,
    )
    if (storageSnapshot.revision !== expectedRevision) {
      return yield* Effect.fail(new WorldRevisionConflict({
        expected: expectedRevision,
        actual: storageSnapshot.revision,
      }))
    }
    storage = storageSnapshot.state

    const hasShield = () => storage?.equipment.slots.offhand?.item === 'shield'
    if (!hasShield()) shieldState = null
    for (const intent of pendingShieldBlocking) {
      if (intent.actor !== PLAYER_BLAST_ENTITY_ID) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'CandidateBuild', subject: 'Player',
          requestId: String(intent.actor),
          error: { _tag: 'ShieldBlockingPreparation', reason: 'invalid-authoritative-state' },
        })
        continue
      }
      const prepared = prepareShieldBlocking(intent, {
        tick: damageTick,
        dimension: playerSnapshot.state.pose.feetPosition.dimension,
        pose: combatPose,
        hasShield: hasShield(),
        current: shieldState,
      })
      if (Result.isFailure(prepared)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'CandidateBuild', subject: 'Player',
          requestId: String(intent.actor),
          error: { _tag: 'ShieldBlockingPreparation', reason: prepared.failure },
        })
        continue
      }
      shieldState = prepared.success.blocking && prepared.success.raisedAt !== null
        ? { actor: prepared.success.actor, raisedAt: prepared.success.raisedAt }
        : null
    }

    const vitalsSnapshot = damages.length === 0
      ? undefined
      : yield* commit.coordinator.snapshot(
        commit.vitalsOwnerId!,
        ExperienceOrbVitalsOwnerSnapshotSchema,
      )
    if (vitalsSnapshot !== undefined && vitalsSnapshot.revision !== expectedRevision) {
      return yield* Effect.fail(new WorldRevisionConflict({
        expected: expectedRevision,
        actual: vitalsSnapshot.revision,
      }))
    }
    const statusSnapshot = damages.length === 0 || commit.statusEffectsOwnerId === undefined
      ? undefined
      : yield* commit.coordinator.snapshot(commit.statusEffectsOwnerId, ValidatedStatusEffectStateSchema)
    if (statusSnapshot !== undefined && statusSnapshot.revision !== expectedRevision) {
      return yield* Effect.fail(new WorldRevisionConflict({ expected: expectedRevision, actual: statusSnapshot.revision }))
    }
    let status = statusSnapshot?.state ?? emptyStatusEffectState()
    let vitals = vitalsSnapshot?.state.vitals
    const applied: PlayerDamageEvent[] = []
    if (storage !== undefined) {
      const modifiers = yield* Ref.get(state.playerStatusEffectModifiers)
      const attemptDamage = (input: HostileDamageInput) => Effect.gen(function* () {
          const { event, attackKind, difficulty: attackDifficulty } = input
          let eventStorage = storage!
          let eventSeed = nextRollSeed
          let eventShieldState = shieldState
          let eventDamageImmunityState = damageImmunityState
          let eventVitals = vitals!
          let eventStatus = status
          const eventThornsDamageHits: MobDamageHit[] = []
          let appliedEvent: PlayerDamageEvent | undefined
          const hasEventShield = () => eventStorage.equipment.slots.offhand?.item === 'shield'
          const hasEquippedShield = hasEventShield()
          if (!hasEquippedShield) eventShieldState = null
          const intent = {
            _tag: 'SetShieldBlocking' as const,
            actor: PLAYER_BLAST_ENTITY_ID,
            blocking: eventShieldState !== null,
          }
          const attackerPosition = yield* Effect.fromResult(Schema.decodeUnknownResult(WorldPositionSchema)({
            dimension: playerSnapshot.state.pose.feetPosition.dimension,
            ...event.at,
          }))
          const hostileAttackInput = {
            tick: damageTick,
            dimension: playerSnapshot.state.pose.feetPosition.dimension,
            pose: combatPose,
            hasShield: hasEquippedShield,
            currentShield: eventShieldState,
            incoming: {
              attacker: event.source,
              attackerPosition,
              kind: attackKind,
              amount: event.damage.amount,
            },
            difficulty: attackDifficulty,
            damageState: eventDamageImmunityState,
          }
          const resolved = yield* Effect.fromResult(prepareHostileAttackWithShieldCooldown(
            intent, hostileAttackInput, shieldCooldowns.get(PLAYER_BLAST_ENTITY_ID) ?? null, input.disablesShield ?? false,
          ))
          const prepared = resolved.attack
          eventShieldState = prepared.shield.blocking && prepared.shield.raisedAt !== null
            ? { actor: prepared.shield.actor, raisedAt: prepared.shield.raisedAt }
            : null
          eventDamageImmunityState = prepared.damageState

          if (prepared.shield.durabilityDamage > 0) {
            const wear = yield* Effect.fromResult(damageEquipmentWithUnbreaking(
              { storage: eventStorage, seed: eventSeed },
              'offhand',
              yield* Effect.fromResult(ItemDamage.result(prepared.shield.durabilityDamage)),
              'tool',
            ))
            eventSeed = wear.seed
            eventStorage = wear.storage
            if (!hasEventShield()) eventShieldState = null
          }
          if (prepared.appliedAmount === 0 || modifiers.damageTakenMultiplier === 0) {
            return {
              storage: eventStorage,
              seed: eventSeed,
              shieldState: eventShieldState,
              disabledUntil: resolved.disabledUntil,
              damageImmunityState: eventDamageImmunityState,
              vitals: eventVitals,
              status: eventStatus,
              appliedEvent,
              thornsDamageHits: eventThornsDamageHits,
            }
          }

          const storageBeforeHit = eventStorage
          const thornsPieces = event._tag === 'HostileContact' &&
            spawnedRoster.entities.some(({ id }) => id === event.source)
            ? (['head', 'chest', 'legs', 'feet'] as const).flatMap((slot) => {
                const equipped = storageBeforeHit.equipment.slots[slot]
                if (equipped === null) return []
                const enchantments: EnchantmentSource = equipped.components?.enchantments ?? {}
                const chance = thornsRetaliationChance(enchantments)
                return chance > 0 ? [{ slot, chance }] : []
              })
            : []
          const armor = yield* Effect.fromResult(prepareArmorHit(eventStorage.equipment, {
            ...event.damage,
            amount: prepared.appliedAmount,
          }, modifiers.damageTakenMultiplier))
          const absorbed = absorbStatusEffectDamage(eventStatus, eventVitals.healthPoints > 0 ? armor.damage.amount : 0)
          eventStatus = absorbed.state
          if (absorbed.damage > 0) {
            const amount = yield* Effect.fromResult(DamageAmount.result(absorbed.damage))
            const cause = yield* Effect.fromResult(DamageCause.result(armor.damage.cause))
            eventVitals = applyVitalsDamage(eventVitals, { amount, cause })
          }
          const wear = yield* Effect.fromResult(
            damageArmorWithUnbreaking({ storage: eventStorage, seed: eventSeed }, armor),
          )
          eventStorage = wear.storage
          eventSeed = wear.seed
          appliedEvent = { ...event, damage: armor.damage }

          if (thornsPieces.length > 0) {
            let retaliationDamage: number | undefined
            const triggeredSlots: Array<'head' | 'chest' | 'legs' | 'feet'> = []
            for (const piece of thornsPieces) {
              const chance = yield* Effect.fromResult(drawRolls(eventSeed, 1))
              eventSeed = chance.seed
              if ((yield* Effect.fromResult(rollAt(chance, 0))) >= piece.chance) continue
              const damage = yield* Effect.fromResult(drawRolls(eventSeed, 1))
              eventSeed = damage.seed
              retaliationDamage = Math.max(retaliationDamage ?? 0, 1 + (yield* Effect.fromResult(rollAt(damage, 0))) * 4)
              triggeredSlots.push(piece.slot)
            }
            for (const slot of triggeredSlots) {
              const wearResult = yield* Effect.fromResult(
                damageEquipmentWithUnbreaking({ storage: eventStorage, seed: eventSeed }, slot, THORNS_ARMOR_WEAR, 'armor'),
              )
              eventStorage = wearResult.storage
              eventSeed = wearResult.seed
            }
            if (retaliationDamage !== undefined) {
              eventThornsDamageHits.push({
                id: event.source,
                damage: { amount: retaliationDamage, cause: 'generic' },
                killCredit: 'player',
                lastHitTick: damageTick,
              })
            }
          }
          return {
            storage: eventStorage,
            seed: eventSeed,
            shieldState: eventShieldState,
            disabledUntil: resolved.disabledUntil,
            damageImmunityState: eventDamageImmunityState,
            vitals: eventVitals,
            status: eventStatus,
            appliedEvent,
            thornsDamageHits: eventThornsDamageHits,
          }
        })
      for (const input of damageInputs) {
        const { event } = input
        const attempted = yield* Effect.result(attemptDamage(input))
        if (Result.isFailure(attempted)) {
          if (event._tag === 'HostileContact') contact.cooldowns.delete(event.source)
          yield* recordGameplayEntityStageExecutionFailure(state, attempted.failure)
          continue
        }
        storage = attempted.success.storage
        nextRollSeed = attempted.success.seed
        shieldState = attempted.success.shieldState
        if (attempted.success.disabledUntil !== null) shieldCooldowns.set(PLAYER_BLAST_ENTITY_ID, attempted.success.disabledUntil)
        damageImmunityState = attempted.success.damageImmunityState
        vitals = attempted.success.vitals
        status = attempted.success.status
        if (attempted.success.appliedEvent !== undefined) {
          applied.push(attempted.success.appliedEvent)
          if (event.kind === BEE_KIND) {
            stungBeeIds.add(event.source)
            if (difficulty === 'normal' || difficulty === 'hard') {
              status = applyStatusEffectToValidatedState(status, persistentStatusEffectApplicationFromValidatedFields({
                type: 'poison', durationSecs: FixedDurationSecs(difficulty === 'normal' ? 10 : 18),
              })).state
            }
          }
        }
        thornsDamageHits.push(...attempted.success.thornsDamageHits)
      }
    }
    resolvedDamages = applied
    if (statusSnapshot !== undefined && !Equal.equals(statusSnapshot.state, status)) statusCandidate = status
    if (storageSnapshot !== undefined && storage !== undefined && !Equal.equals(storageSnapshot.state, storage)) {
      storageCandidate = storage
    }
    if (vitalsSnapshot !== undefined && vitals !== undefined && !Equal.equals(vitalsSnapshot.state.vitals, vitals)) {
      vitalsCandidate = { vitals }
    }
  }

  // Thorns hits are finite 'generic' damage in [1, 5) on schema-decoded mobs, so the plan has no
  // faults to record; undead burning relies on the same invariant.
  const thornsRetaliations = planMobDamageRoster(spawnedRoster, thornsDamageHits, damageTick)
  const thornsDrops = Result.getOrThrow(rollCasualtyDrops(thornsRetaliations.casualties, nextRollSeed))
  const thornsExperience = Result.getOrThrow(rollCasualtyExperience(thornsRetaliations.casualties, thornsDrops.seed))
  nextRollSeed = thornsExperience.seed
  const allMobDrops = [...casualtyDrops.drops, ...thornsDrops.drops]
  const committedMobDrops: Array<(typeof allMobDrops)[number]> = []
  const allMobExperience = [...casualtyExperience.experience, ...thornsExperience.experience]

  let droppedCandidate: DroppedItemOwnerSnapshot | undefined
  if (allMobDrops.length > 0) {
    if (commit.droppedItemsOwnerId === undefined) {
      yield* unsupportedMobSimulation(state, 'OwnerRegistrationUnavailable')
      return
    }
    const droppedSnapshot = yield* commit.coordinator.snapshot(
      commit.droppedItemsOwnerId,
      DroppedItemOwnerSnapshotSchema,
    )
    if (droppedSnapshot.revision !== expectedRevision) {
      return yield* Effect.fail(new WorldRevisionConflict({
        expected: expectedRevision,
        actual: droppedSnapshot.revision,
      }))
    }
    let candidate = droppedSnapshot.state
    for (const drop of allMobDrops) {
      const appended = appendDroppedItemSpawns(candidate, [{
        item: drop.item,
        count: drop.count,
        at: drop.at,
        dimension: playerSnapshot.state.pose.feetPosition.dimension,
        eligibleFromFrame: damageTick + DROPPED_ITEM_PICKUP_DELAY_TICKS,
      }], expectedRevision)
      if (Result.isFailure(appended)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed',
          operation: 'CandidateBuild',
          subject: 'DroppedItem',
          requestId: String(drop.source),
          error: appended.failure,
        })
        continue
      }
      candidate = appended.success
      committedMobDrops.push(drop)
    }
    if (!Equal.equals(candidate, droppedSnapshot.state)) droppedCandidate = candidate
  }

  const blockEdits = new Map<string, { readonly position: ReturnType<typeof blockPosition>; readonly block: BlockId }>()
  const disturbedKeys: BlockPositionKey[] = []
  const disturbedPositions: BlockPosition[] = []
  const caughtTntCells: BlockPosition[] = []
  for (const blastEvent of activeBlastEvents) {
    // Only validated, in-dimension creepers reach this sweep; their cell and fixed blast power are valid.
    const power = Result.getOrThrow(BlockBlastResistance.result(blastEvent.explosion.power))
    const blastPosition = blockPosition(
      Result.getOrThrow(BlockAxis.result(Math.floor(blastEvent.at.x))),
      Result.getOrThrow(BlockAxis.result(Math.floor(blastEvent.at.y))),
      Result.getOrThrow(BlockAxis.result(Math.floor(blastEvent.at.z))),
    )
    for (const cell of craterCells(blastPosition, blastEvent.explosion.power)) {
      const reading = yield* store.getBlock(cell)
      if (reading._tag !== 'Block' || reading.block === AIR_BLOCK_ID) continue
      const worldCell = { x: cell.x, y: cell.y, z: cell.z }
      const blockData = entityWorldBlockDataAt(worldCell, reading.block)
      if (Result.isFailure(blockData)) {
        yield* recordEntityWorldDataFault(state, 'TntExplosion', blockData.failure)
        continue
      }
      const resistance = resistsExplosion(reading.block, power)
      if (Result.isFailure(resistance)) {
        yield* recordEntityWorldDataFault(state, 'TntExplosion', {
          _tag: 'EntityWorldRegistryFailure',
          cell: worldCell,
          failure: resistance.failure,
        })
        continue
      }
      if (resistance.success) continue
      const key = blockPositionKeyOf(cell)
      if (blockEdits.has(key)) continue
      blockEdits.set(key, { position: cell, block: AIR_BLOCK_ID })
      disturbedKeys.push(key)
      disturbedPositions.push(cell)
      if (reading.block === TNT_BLOCK_ID) caughtTntCells.push(cell)
    }
  }
  const grass = Option.getOrThrow(blockIdOf('grass_block'))
  const dirt = Option.getOrThrow(blockIdOf('dirt'))
  const grazed = new Map<MobRoster['entities'][number]['id'], MobRoster['entities'][number]>()
  for (const entity of previousCourtship.tick === currentTick ? [] : thornsRetaliations.roster.entities) {
    const snapshot = isHostileMobSnapshot(entity.behaviour) ? entity.behaviour : undefined
    const behaviour = snapshot?.behaviour ?? entity.behaviour
    if (entity.kind !== 'sheep' || entity.healthPoints <= 0 || behaviour?._tag !== 'EcosystemMob' || !behaviour.animal?.sheared) continue
    const cell = blockPosition(
      Result.getOrThrow(BlockAxis.result(Math.floor(entity.feetPosition.x))),
      Result.getOrThrow(BlockAxis.result(Math.floor(entity.feetPosition.y - 0.001))),
      Result.getOrThrow(BlockAxis.result(Math.floor(entity.feetPosition.z))),
    )
    const key = blockPositionKeyOf(cell)
    if (blockEdits.has(key)) continue
    const reading = yield* store.getBlock(cell)
    if (reading._tag !== 'Block' || reading.block !== grass) continue
    const draw = yield* Effect.fromResult(drawRolls(nextRollSeed, 1))
    nextRollSeed = draw.seed
    const roll = yield* Effect.fromResult(rollAt(draw, 0))
    const odds = behaviour.animal.growthTicks > 0 ? SHEEP_GRAZING_ODDS.baby : SHEEP_GRAZING_ODDS.adult
    if (roll >= 1 / odds) continue
    blockEdits.set(key, { position: cell, block: dirt })
    const next = { ...behaviour, animal: { ...behaviour.animal, sheared: false } }
    grazed.set(entity.id, { ...entity, behaviour: snapshot === undefined ? next : { ...snapshot, behaviour: next } })
  }
  const edits = [...blockEdits.values()]
  const dimensionRevision = yield* commit.coordinator.dimensionRevision(dimension)
  const expectedDimensions = edits.length === 0
    ? []
    : [{ dimension, expectedRevision: dimensionRevision }]
  const grazedRoster = { ...thornsRetaliations.roster, entities: thornsRetaliations.roster.entities.map((entity) => grazed.get(entity.id) ?? entity) }
  const breedingUnavailable = courtship.completed.length > 0 && commit.experienceOrbsOwnerId === undefined
  if (breedingUnavailable) yield* unsupportedMobSimulation(state, 'OwnerRegistrationUnavailable')
  const breedingRoster = yield* Effect.fromResult(completeAnimalBreeding(grazedRoster, breedingUnavailable ? [] : courtship.completed))
  const previousEntityIds = new Set(grazedRoster.entities.map(({ id }) => id))
  const newborns = breedingRoster.entities.filter(({ id }) => !previousEntityIds.has(id))
  let breedingOrbs: ReadonlyArray<ExperienceOrbRecord> | undefined
  if (newborns.length > 0) {
    const orbOwnerId = Option.getOrThrow(Option.fromNullishOr(commit.experienceOrbsOwnerId))
    const orbs = yield* commit.coordinator.snapshot(orbOwnerId, ExperienceOrbOwnerSnapshotSchema)
    if (orbs.revision !== expectedRevision) {
      return yield* Effect.fail(new WorldRevisionConflict({ expected: expectedRevision, actual: orbs.revision }))
    }
    let nextBreedingOrbs: ReadonlyArray<ExperienceOrbRecord> = orbs.state.orbs
    for (const [index, newborn] of newborns.entries()) {
      const draw = yield* Effect.fromResult(drawRolls(nextRollSeed, 1))
      nextRollSeed = draw.seed
      const roll = yield* Effect.fromResult(rollAt(draw, 0))
      const values = yield* Effect.fromResult(splitExperienceOrbReward(1 + Math.floor(roll * 7)))
      const at = yield* Schema.decodeUnknownEffect(WorldPositionSchema)({ ...newborn.feetPosition, dimension })
      const result: Readonly<{ records: ReadonlyArray<ExperienceOrbRecord>; changed: boolean }> = yield* Effect.fromResult(
        experienceOrbRecordsForReward(nextBreedingOrbs, newborn.id, index, values, at, stageTick),
      )
      nextBreedingOrbs = result.records
    }
    breedingOrbs = nextBreedingOrbs
  }
  const entityCandidate = Result.getOrThrow(restoreGameplayEntityMetadata(
    {
      ...breedingRoster,
      ...(ghastImpacts.length === 0 ? {} : {
        pendingMobProjectileImpacts: pendingMobImpacts.filter(({ id }) => !ghastImpactIds.has(id)),
      }),
      entities: [
        ...breedingRoster.entities.filter(({ id }) => !faultedEntities.has(id)).map((entity) => {
          const snapshot = isHostileMobSnapshot(entity.behaviour) ? entity.behaviour : undefined
          const behaviour = snapshot?.behaviour ?? entity.behaviour
          if (!stungBeeIds.has(entity.id) || behaviour?._tag !== 'EcosystemMob') return entity
          const stung = { ...behaviour, provoked: false, beeStingTicks: NonNegativeTickCount(1100) }
          return { ...entity, behaviour: snapshot === undefined ? stung : { ...snapshot, behaviour: stung } }
        }),
        ...faultedEntities.values(),
        ...otherDimensionEntities,
      ],
    },
    entitySnapshot.state,
    playerSnapshot.state.pose.feetPosition.dimension,
  ))
  const changes: ReplicatedOwnerCandidate[] = []
  if (breedingOrbs !== undefined) {
    changes.push({ ownerId: Option.getOrThrow(Option.fromNullishOr(commit.experienceOrbsOwnerId)), state: { orbs: breedingOrbs } })
  }
  if (ghastImpacts.length > 0) {
    const projectileOwnerId = commit.projectileOwnerId!
    const projectiles = yield* commit.coordinator.snapshot(projectileOwnerId, ProjectileServiceSnapshotSchema)
    if (projectiles.revision !== expectedRevision) {
      return yield* Effect.fail(new WorldRevisionConflict({ expected: expectedRevision, actual: projectiles.revision }))
    }
    changes.push({ ownerId: projectileOwnerId, state: {
      ...projectiles.state,
      projectiles: projectiles.state.projectiles.filter(({ id }) => !ghastImpactIds.has(id)),
    } })
  }
  if (!Equal.equals(entitySnapshot.state, entityCandidate)) {
    changes.push({
      ownerId: Option.getOrThrow(Option.fromNullishOr(commit.entitiesOwnerId)),
      state: entityCandidate,
    })
  }
  if (droppedCandidate !== undefined) {
    const droppedItemsOwnerId = commit.droppedItemsOwnerId
    changes.push({
      ownerId: Option.getOrThrow(Option.fromNullishOr(droppedItemsOwnerId)),
      state: droppedCandidate,
    })
  }
  if (storageCandidate !== undefined) {
    changes.push({ ownerId: commit.playerStorageOwnerId, state: storageCandidate })
  }
  if (statusCandidate !== undefined && commit.statusEffectsOwnerId !== undefined) {
    changes.push({ ownerId: commit.statusEffectsOwnerId, state: statusCandidate })
  }
  if (vitalsCandidate !== undefined) {
    const vitalsOwnerId = commit.vitalsOwnerId
    changes.push({
      ownerId: Option.getOrThrow(Option.fromNullishOr(vitalsOwnerId)),
      state: vitalsCandidate,
    })
  }
  if (caughtTntCells.length > 0 && commit.tntOwnerId !== undefined) {
    const { state: { tnts } } = yield* commit.coordinator.snapshot(commit.tntOwnerId, TntServiceSnapshotSchema)
    const fuses = yield* Effect.fromResult(drawRolls(nextRollSeed, caughtTntCells.length))
    const caught = yield* Effect.fromResult(primeCaughtTnt(tnts, dimension, caughtTntCells, fuses))
    nextRollSeed = fuses.seed
    changes.push({ ownerId: commit.tntOwnerId, state: { tnts: [...tnts, ...caught] } })
  }
  let blockWrite: WorldWriteBatch | undefined
  if (edits.length > 0) {
    blockWrite = yield* Schema.decodeUnknownEffect(WorldWriteBatchSchema)({
      world: commit.coordinator.worldId,
      expectedWorldRevision: expectedRevision,
      dimension,
      expectedDimensionRevision: dimensionRevision,
      edits,
    })
  }
  if (changes.length > 0 || blockWrite !== undefined) {
    const request = {
      expectedRevision,
      expectedDimensions,
      changes,
      ...(blockWrite === undefined ? {} : { blockWrite }),
    }
    yield* commit.coordinator.commit(request)
  }
  const settlement = yield* Effect.result(settleNetherPortals(commit.coordinator, commit.playerStorageOwnerId, state.portalCandidates, dimension, disturbedPositions))
  if (Result.isFailure(settlement)) yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'WorldCommit', subject: 'Entities', error: settlement.failure })
  yield* Ref.update(state.pendingMobKnockbacks, (pending) => pending.slice(knockbacks.length))
  yield* Ref.set(state.rollSeed, nextRollSeed)
  yield* Ref.set(state.animalCourtship, { tick: stageTick, pairs: breedingUnavailable
    ? [...courtship.ongoing, ...courtship.completed.map((pair) => ({ ...pair, ticks: NonNegativeTickCount(59) }))]
    : courtship.ongoing })
  if (statusCandidate !== undefined) {
    yield* Ref.set(state.playerStatusEffectModifiers, statusEffectModifiers(statusCandidate))
  }

  // Daylight-only undead work can use a radius-zero window; projectile rays use movementCoords instead.
  const projectileWindow = hasMovableMob ? movementWindow : undefined
  const projectileStep = yield* launchAndStepMobProjectiles(
    context,
    activeAttacks,
    entityCandidate,
    playerPosition,
    dimension,
    stageTick,
    projectileWindow,
    store,
    movementCoords,
  )
  const projectileResolution = yield* resolveMobProjectileImpacts(
    context,
    projectileStep.impacts.filter(({ kind }) => kind !== GHAST_KIND),
    projectileStep.retiredIds,
    dimension,
    stageTick,
    difficulty,
    nextRollSeed,
    shieldState,
    damageImmunityState,
    shieldCooldowns.get(PLAYER_BLAST_ENTITY_ID) ?? null,
  )
  resolvedDamages = [...resolvedDamages, ...projectileResolution.playerDamages]
  shieldState = projectileResolution.shield
  damageImmunityState = projectileResolution.immunity
  nextRollSeed = projectileResolution.seed
  if (projectileResolution.ignitions.length > 0) {
    yield* Ref.update(state.fireLifecycle, (current) => {
      const actors = new Map((current.burningActors ?? []).map((actor) => [actor.id, actor]))
      for (const ignition of projectileResolution.ignitions) {
        const previous = actors.get(ignition.id)
        actors.set(ignition.id, {
          ...ignition,
          remainingTicks: Math.max(previous?.remainingTicks ?? 0, ignition.remainingTicks),
          damageCooldownTicks: previous?.damageCooldownTicks ?? ignition.damageCooldownTicks,
        })
      }
      return { ...current, burningActors: [...actors.values()].sort((a, b) => a.id.localeCompare(b.id)) }
    })
  }

  if (casualtyDrops._tag === 'Unsupported') {
    yield* recordMobRuleIssues(state, 'MobDrop', casualtyDrops.issues)
  }
  if (casualtyExperience._tag === 'Unsupported') {
    yield* recordMobRuleIssues(state, 'MobExperience', casualtyExperience.issues)
  }
  if (thornsDrops._tag === 'Unsupported') yield* recordMobRuleIssues(state, 'MobDrop', thornsDrops.issues)

  // Local cursors and output queues move only after the replicated candidate
  // has committed. Ref updates are synchronous and append to any newly queued work.
  yield* Ref.set(state.rollSeed, nextRollSeed)
  if (hostileSearchCompleted) yield* Ref.set(state.lastHostileSpawnTick, stageTick)
  if (spawners?.ran === true) yield* Ref.set(state.lastSpawnerTick, stageTick)
  if (passiveSearchCompleted) {
    yield* Ref.set(state.lastPassiveSpawnTick, currentTick)
    yield* Ref.set(state.passiveInitialSpawnPending, false)
  }
  yield* Ref.set(state.hostileContactCooldowns, contact.cooldowns)
  yield* Ref.set(state.shieldBlocking, shieldState)
  yield* Ref.set(shieldCooldownsFor(state), shieldCooldowns)
  yield* Ref.set(state.damageImmunity, damageImmunityState)
  if (pendingShieldBlocking.length > 0) {
    yield* Ref.update(state.pendingShieldBlocking, (pending) => pending.slice(pendingShieldBlocking.length))
  }
  if (offeredAttempts.length > 0 &&
    (Result.isSuccess(spawned) || spawned.failure._tag !== 'EntitySerialExhausted')) {
    yield* Ref.update(state.spawnAttempts, (pending) => pending.slice(offeredAttempts.length))
  }
  if (committedMobDrops.length > 0) {
    yield* Ref.update(state.mobDrops, (pending) => [...pending, ...committedMobDrops])
  }
  if (projectileResolution.drops.length > 0) {
    yield* Ref.update(state.mobDrops, (pending) => [...pending, ...projectileResolution.drops])
  }
  if (allMobExperience.length > 0 || projectileResolution.experience.length > 0) {
    yield* Ref.update(state.mobExperience, (pending) => [
      ...pending,
      ...allMobExperience,
      ...projectileResolution.experience,
    ])
  }
  if (resolvedDamages.length > 0) {
    yield* Ref.update(state.playerDamages, (pending) => [...pending, ...resolvedDamages])
  }
  if (disturbedKeys.length > 0) {
    yield* Ref.update(state.fallingBlocks, (queue) => disturb(queue, disturbedKeys))
  }
})

type PlannedMendingRepair = Readonly<{
  storage: PlayerStorage
  experienceRemaining: ExperienceOrbValue | MendingExperiencePoints
}>

const INVENTORY_MENDING_SLOT_PREFIX = 'inventory:'

const mendingCandidatesForStorage = (
  storage: PlayerStorage,
  heldSlot: HeldInventorySlotIndex | undefined,
): ReadonlyArray<Parameters<typeof mendOneItemFromValidatedExperience>[0][number]> => {
  const candidates: Array<Parameters<typeof mendOneItemFromValidatedExperience>[0][number]> = []
  if (heldSlot !== undefined) {
    const mainHand = storage.inventory.slots[heldSlot]
    if (mainHand !== undefined) {
      candidates.push({
        slot: `${INVENTORY_MENDING_SLOT_PREFIX}${heldSlot}`,
        durability: storage.inventoryDurability[heldSlot] ?? null,
        enchantments: mainHand.components?.enchantments ?? {},
      })
    }
  }
  for (const slot of ['head', 'chest', 'legs', 'feet', 'offhand'] as const) {
    const equipped = storage.equipment.slots[slot]
    if (equipped !== null) {
      candidates.push({
        slot: `equipment:${slot}`,
        durability: equipped.durability,
        enchantments: equipped.components?.enchantments ?? {},
      })
    }
  }
  return candidates
}

const storageAfterMendingRepair = (
  storage: PlayerStorage,
  selectedSlot: string,
  repairedDurability: NonNullable<Parameters<typeof mendOneItemFromValidatedExperience>[0][number]['durability']>,
): PlayerStorage => {
  if (selectedSlot.startsWith(INVENTORY_MENDING_SLOT_PREFIX)) {
    const inventoryDurability = [...storage.inventoryDurability]
    inventoryDurability[Number(selectedSlot.slice(INVENTORY_MENDING_SLOT_PREFIX.length))] = repairedDurability
    return { ...storage, inventoryDurability }
  }
  const equipmentSlot = selectedSlot.slice('equipment:'.length)
  const slot = equipmentSlot as keyof PlayerStorage['equipment']['slots']
  const equipped = storage.equipment.slots[slot]!
  return {
    ...storage,
    equipment: {
      ...storage.equipment,
      slots: {
        ...storage.equipment.slots,
        [slot]: { ...equipped, durability: repairedDurability },
      },
    },
  }
}

const planMendingRepair = (
  storage: PlayerStorage,
  candidates: ReturnType<typeof mendingCandidatesForStorage>,
  orbExperience: ExperienceOrbValue,
  roll: InterpolationFractionValue,
): PlannedMendingRepair => {
  const repair = mendOneItemFromValidatedExperience(
    candidates,
    orbExperience,
    roll,
  )
  // The caller enters only after finding a damaged Mending candidate in a
  // schema-validated storage snapshot, and its roll comes from drawRolls.
  const repairedCandidate = repair.repairedCandidate!
  const repairedDurability = repairedCandidate.durability!
  return {
    storage: storageAfterMendingRepair(storage, repairedCandidate.slot, repairedDurability),
    experienceRemaining: repair.xpRemaining,
  }
}

const experienceOrbRecordsForReward = (
  existing: ReadonlyArray<ExperienceOrbRecord>,
  source: string,
  eventIndex: number,
  values: ReadonlyArray<ExperienceOrbValue>,
  at: Schema.Schema.Type<typeof WorldPositionSchema>,
  tick: Schema.Schema.Type<typeof SimulationTickSchema>,
): Result.Result<Readonly<{ records: ReadonlyArray<ExperienceOrbRecord>; changed: boolean }>, Schema.SchemaError> => {
  const next = [...existing]
  const ids = new Set(existing.map(({ id }) => id))
  let changed = false
  for (const [valueIndex, value] of values.entries()) {
    const nearbyIndex = next.findIndex((orb) =>
      orb.value === value && orb.position !== undefined &&
      orb.position.dimension === at.dimension && orb.position.x === at.x &&
      orb.position.y === at.y && orb.position.z === at.z,
    )
    if (nearbyIndex >= 0) {
      const existingOrb = next[nearbyIndex]!
      const merged = mergeSameValueExperienceOrbStacks(
        { value: existingOrb.value, count: existingOrb.count },
        { value },
      )
      if (Result.isFailure(merged)) return Result.fail(merged.failure)
      next[nearbyIndex] = { ...existingOrb, count: merged.success!.count }
      changed = true
      continue
    }
    const id = EntityId(`mx-gameplay:experience-orb/${source}/${tick}/${eventIndex}/${valueIndex}`)
    if (ids.has(id)) continue
    ids.add(id)
    next.push({ id, value, position: at, spawnedAt: tick })
    changed = true
  }
  // Existing records were decoded at the owner boundary; additions and merged counts are branded above.
  return Result.succeed({ records: next, changed })
}

const spawnQueuedExperienceOrbs = (context: GameplayStageContext): Effect.Effect<void> =>
  Effect.gen(function* () {
    const { state, commit } = context
    const experiences = yield* Ref.get(state.mobExperience)
    if (experiences.some(({ kind }) => kind === 'blaze')) {
      yield* Ref.update(state.goalProgress, (progress) => updateGoalProgress(GOAL_CATALOG, progress, { blazeDefeated: 1 }))
    }
    if (experiences.length === 0) return
    if (commit === undefined || commit.experienceOrbsOwnerId === undefined) {
      yield* recordGameplayUnsupportedOperation(state, {
        _tag: 'Unsupported', action: 'ExperienceOrbCreation', reason: 'OwnerRegistrationUnavailable',
      })
      return
    }
    const snapshots = yield* Effect.result(Effect.all([
      commit.coordinator.snapshot(commit.playerOwnerId, PlayerServiceSnapshotSchema),
      commit.coordinator.snapshot(commit.experienceOrbsOwnerId, ExperienceOrbOwnerSnapshotSchema),
    ]))
    if (Result.isFailure(snapshots)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ExperienceOrb',
        requestId: String(commit.experienceOrbsOwnerId), error: snapshots.failure,
      })
      return
    }
    const [playerSnapshot, orbSnapshot] = snapshots.success
    if (playerSnapshot.revision !== orbSnapshot.revision) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ExperienceOrb',
        requestId: String(commit.experienceOrbsOwnerId),
        error: new WorldRevisionConflict({ expected: playerSnapshot.revision, actual: orbSnapshot.revision }),
      })
      return
    }
    const tick = Schema.decodeUnknownResult(SimulationTickSchema)(yield* Ref.get(state.tickCount))
    if (Result.isFailure(tick)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'CandidateBuild', subject: 'ExperienceOrb',
        requestId: String(commit.experienceOrbsOwnerId), error: tick.failure,
      })
      return
    }
    let nextOrbs = orbSnapshot.state.orbs
    let orbRecordsChanged = false
    const failedRewards: Array<(typeof experiences)[number]> = []
    for (const [eventIndex, event] of experiences.entries()) {
      const values = splitExperienceOrbReward(event.amount)
      if (Result.isFailure(values)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'CandidateBuild', subject: 'ExperienceOrb',
          requestId: String(event.source), error: values.failure,
        })
        failedRewards.push(event)
        continue
      }
      const at = Schema.decodeUnknownResult(WorldPositionSchema)({
        dimension: event.dimension ?? playerSnapshot.state.pose.feetPosition.dimension,
        x: event.at.x,
        y: event.at.y,
        z: event.at.z,
      })
      if (Result.isFailure(at)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'CandidateBuild', subject: 'ExperienceOrb',
          requestId: String(event.source), error: at.failure,
        })
        failedRewards.push(event)
        continue
      }
      const spawned = experienceOrbRecordsForReward(
        nextOrbs,
        String(event.source),
        eventIndex,
        values.success,
        at.success,
        tick.success,
      )
      if (Result.isFailure(spawned)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'CandidateBuild', subject: 'ExperienceOrb',
          requestId: String(event.source), error: spawned.failure,
        })
        failedRewards.push(event)
        continue
      }
      nextOrbs = spawned.success.records
      orbRecordsChanged ||= spawned.success.changed
    }
    if (orbRecordsChanged) {
      const committed = yield* Effect.result(commit.coordinator.commit({
        expectedRevision: orbSnapshot.revision,
        expectedDimensions: [],
        changes: [{ ownerId: commit.experienceOrbsOwnerId, state: { orbs: nextOrbs } }],
      }))
      if (Result.isFailure(committed)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'WorldCommit', subject: 'ExperienceOrb',
          requestId: String(commit.experienceOrbsOwnerId), error: committed.failure,
        })
        return
      }
    }
    yield* Ref.update(state.mobExperience, (pending) => [
      ...failedRewards,
      ...pending.slice(experiences.length),
    ])
  })

const attractExperienceOrbsAndQueuePickup = (
  state: GameplayStageContext['state'],
  commit: GameplayStageContext['commit'],
  dt: DeltaTimeSecs,
): Effect.Effect<ReadonlyArray<ExperienceOrbAbsorptionContext>> => Effect.gen(function* () {
  if (commit === undefined || commit.experienceOrbsOwnerId === undefined) return []
  const orbSnapshotResult = yield* Effect.result(commit.coordinator.snapshot(
    commit.experienceOrbsOwnerId,
    ExperienceOrbOwnerSnapshotSchema,
  ))
  if (Result.isFailure(orbSnapshotResult)) {
    yield* recordGameplayStageFailure(state, {
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ExperienceOrb',
      requestId: String(commit.experienceOrbsOwnerId), error: orbSnapshotResult.failure,
    })
    return []
  }
  const orbSnapshot = orbSnapshotResult.success
  const tick = Schema.decodeUnknownResult(SimulationTickSchema)(yield* Ref.get(state.tickCount))
  if (Result.isFailure(tick)) {
    yield* recordGameplayStageFailure(state, {
      _tag: 'Failed', operation: 'CandidateBuild', subject: 'ExperienceOrb',
      requestId: String(commit.experienceOrbsOwnerId), error: tick.failure,
    })
    return []
  }
  let changed = false
  const liveOrbs: ExperienceOrbRecord[] = []
  for (const orb of orbSnapshot.state.orbs) {
    const expired = hasExperienceOrbExpiredAtValidatedTick(orb.spawnedAt, tick.success)
    if (expired) changed = true
    else liveOrbs.push(orb)
  }
  if (!liveOrbs.some(({ position: orbPosition }) => orbPosition !== undefined)) {
    if (changed) {
      const committed = yield* Effect.result(commit.coordinator.commit({
        expectedRevision: orbSnapshot.revision,
        expectedDimensions: [],
        changes: [{ ownerId: commit.experienceOrbsOwnerId, state: { orbs: liveOrbs } }],
      }))
      if (Result.isFailure(committed)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'WorldCommit', subject: 'ExperienceOrb',
          requestId: String(commit.experienceOrbsOwnerId), error: committed.failure,
        })
      }
    }
    return []
  }
  const playerSnapshotResult = yield* Effect.result(commit.coordinator.snapshot(
    commit.playerOwnerId,
    PlayerServiceSnapshotSchema,
  ))
  if (Result.isFailure(playerSnapshotResult)) {
    yield* recordGameplayStageFailure(state, {
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ExperienceOrb',
      requestId: String(commit.playerOwnerId), error: playerSnapshotResult.failure,
    })
    return []
  }
  const playerSnapshot = playerSnapshotResult.success
  if (playerSnapshot.revision !== orbSnapshot.revision) {
    yield* recordGameplayStageFailure(state, {
      _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ExperienceOrb',
      requestId: String(commit.experienceOrbsOwnerId),
      error: new WorldRevisionConflict({ expected: playerSnapshot.revision, actual: orbSnapshot.revision }),
    })
    return []
  }
  const playerPosition = playerSnapshot.state.pose.feetPosition
  const lastCollectedTick = yield* Ref.get(state.lastExperienceOrbPickupTick)
  const mayCollect = canCollectExperienceOrbAtValidatedTick(tick.success, lastCollectedTick ?? undefined)
  let closest: Readonly<{ orb: ExperienceOrbRecord; distanceSquared: number }> | undefined
  const nextOrbs: ExperienceOrbRecordForCommit[] = []
  for (const orb of liveOrbs) {
    if (orb.position === undefined) {
      nextOrbs.push(orb)
      continue
    }
    const inRange = isExperienceOrbWithinAttractionRangeForPositions(orb.position, playerPosition)
    if (!inRange) {
      nextOrbs.push(orb)
      continue
    }
    const pulled = pullExperienceOrbTowardPlayerForPositions(orb.position, playerPosition, dt)
    const moved = pulled.position.x !== orb.position.x || pulled.position.y !== orb.position.y ||
      pulled.position.z !== orb.position.z
    if (moved) changed = true
    const nextPosition = moved ? pulled.position : orb.position
    const nextOrb = moved ? { ...orb, position: nextPosition } : orb
    nextOrbs.push(nextOrb)
    if (pulled.withinPickupRange) {
      const distanceSquared = pulled.distanceSquared
      if (closest === undefined || distanceSquared < closest.distanceSquared) {
        closest = { orb, distanceSquared }
      }
    }
  }
  if (changed) {
    const committed = yield* Effect.result(commit.coordinator.commit({
      expectedRevision: orbSnapshot.revision,
      expectedDimensions: [],
      changes: [{ ownerId: commit.experienceOrbsOwnerId, state: { orbs: nextOrbs } }],
    }))
    if (Result.isFailure(committed)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'WorldCommit', subject: 'ExperienceOrb',
        requestId: String(commit.experienceOrbsOwnerId), error: committed.failure,
      })
      return []
    }
  }
  if (!mayCollect || closest === undefined) return []
  return [{
    actor: EntityId('mx-gameplay:player-avatar'),
    orb: closest.orb.id,
    tick: tick.success,
    position: playerPosition,
  }]
})

const runPlayerDeathDrops = (context: GameplayStageContext): Effect.Effect<void> =>
  Effect.gen(function* () {
    const { state, commit } = context
    if (commit === undefined || commit.vitalsOwnerId === undefined) return

    let operation: 'OwnerSnapshot' | 'CandidateBuild' | 'WorldCommit' = 'OwnerSnapshot'
    const observed = yield* Effect.result(Effect.all([
      commit.coordinator.snapshot(commit.playerOwnerId, PlayerServiceSnapshotSchema),
      commit.coordinator.snapshot(commit.vitalsOwnerId, ExperienceOrbVitalsOwnerSnapshotSchema),
      commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema),
    ]))
    if (Result.isFailure(observed)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed',
        operation,
        subject: 'Player',
        requestId: 'player-death-drops',
        error: observed.failure,
      })
      return
    }

    const [playerSnapshot, vitalsSnapshot, storageSnapshot] = observed.success
    if (
      playerSnapshot.revision !== vitalsSnapshot.revision ||
      playerSnapshot.revision !== storageSnapshot.revision
    ) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed',
        operation,
        subject: 'Player',
        requestId: 'player-death-drops',
        error: new WorldRevisionConflict({
          expected: playerSnapshot.revision,
          actual: playerSnapshot.revision !== vitalsSnapshot.revision
            ? vitalsSnapshot.revision
            : storageSnapshot.revision,
        }),
      })
      return
    }

    if (vitalsSnapshot.state.vitals.healthPoints > 0) return
    const storage = storageSnapshot.state
    const hasInventory = storage.inventory.slots.some((stack) => stack !== undefined)
    const hasEquipment = Object.values(storage.equipment.slots).some((stack) => stack !== null)
    if (!hasInventory && !hasEquipment) return

    const feetPosition = playerSnapshot.state.pose.feetPosition
    const at = position(
      PositionAxis(feetPosition.x),
      PositionAxis(feetPosition.y),
      PositionAxis(feetPosition.z),
    )
    const deathDrops = deathDropsFromPlayerStorage(storage, at)
    if (Result.isFailure(deathDrops)) {
      yield* recordGameplayEntityStageExecutionFailure(state, deathDrops.failure)
      return
    }
    const drops = deathDrops.success
    const eligibleFromFrame = (yield* Ref.get(state.tickCount)) + DROPPED_ITEM_PICKUP_DELAY_TICKS
    let createdDrops: DroppedItemOwnerSnapshot['items'] = []
    const changes: ReplicatedOwnerCandidate[] = [{
      ownerId: commit.playerStorageOwnerId,
      state: emptyPlayerStorage(),
    }]
    if (drops.length > 0) {
      if (commit.droppedItemsOwnerId === undefined) {
        yield* recordGameplayUnsupportedOperation(state, {
          _tag: 'Unsupported',
          action: 'MobSimulation',
          reason: 'OwnerRegistrationUnavailable',
        })
        return
      }
      operation = 'OwnerSnapshot'
      const droppedSnapshot = yield* Effect.result(commit.coordinator.snapshot(
        commit.droppedItemsOwnerId,
        DroppedItemOwnerSnapshotSchema,
      ))
      if (Result.isFailure(droppedSnapshot)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed',
          operation,
          subject: 'DroppedItem',
          requestId: 'player-death-drops',
          error: droppedSnapshot.failure,
        })
        return
      }
      if (droppedSnapshot.success.revision !== playerSnapshot.revision) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed',
          operation,
          subject: 'DroppedItem',
          requestId: 'player-death-drops',
          error: new WorldRevisionConflict({
            expected: playerSnapshot.revision,
            actual: droppedSnapshot.success.revision,
          }),
        })
        return
      }
      // Death drops without slot metadata carry no custom name, their enchantments were
      // decoded by the same schema, and their durability comes from the decoded player storage snapshot.
      const appended = Result.getOrThrow(appendPlayerDeathDropSpawns(
        droppedSnapshot.success.state,
        drops.map((drop) => ({ ...drop, dimension: feetPosition.dimension, eligibleFromFrame })),
        playerSnapshot.revision,
      ))
      createdDrops = appended.items.slice(droppedSnapshot.success.state.items.length)
      changes.push({ ownerId: commit.droppedItemsOwnerId, state: appended })
    }

    operation = 'WorldCommit'
    const committed = yield* Effect.result(commit.coordinator.commit({
      expectedRevision: playerSnapshot.revision,
      expectedDimensions: [],
      changes,
    }))
    if (Result.isFailure(committed)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed',
        operation,
        subject: 'Player',
        requestId: 'player-death-drops',
        error: committed.failure,
      })
      return
    }
    yield* Ref.update(state.playerDeathDrops, (events) => [...events, {
      position: feetPosition,
      dimension: feetPosition.dimension,
      drops: createdDrops.map(({ id, feetPosition: dropPosition, behaviour }) => ({
        id,
        at: dropPosition,
        item: behaviour.item,
        count: behaviour.count,
        durability: behaviour.durability,
        eligibleFromFrame,
        ...(behaviour.enchantments === undefined ? {} : { enchantments: behaviour.enchantments }),
      })),
    }])
  })

type DroppedItemMotionFailure = Extract<import('./registration-core.js').GameplayStageOperationFailure['error'], {
  readonly _tag: 'DroppedItemMotionFailure'
}>

const THROWN_ITEM_PROFILE: ProjectileProfile = {
  ...ARROW_PROFILE,
  gravity: Schema.decodeUnknownSync(BlocksPerSecondSquaredSchema)(0),
  airDrag: 1,
  waterDrag: 1,
}

/** Blocks per second squared: vanilla's 0.04 blocks/tick² at 20 Hz. */
const ITEM_GRAVITY = 16
/** Blocks per second squared: against the drag of water, an item rises at vanilla's 0.5 blocks per second. */
const ITEM_BUOYANCY = 2
/** Where an item floats in the topmost cell of water, a tenth of a block below the surface. */
const ITEM_FLOAT_HEIGHT = 0.79

type ThrownItemStep = Readonly<{
  record: DroppedItemOwnerSnapshot['items'][number] | undefined
  event?: DroppedItemMotionEvent
}>

const EMBEDDED_EXIT_CLEARANCE_BLOCKS = 0.001

/** Finds the closest loaded, collision-free point beside or above the boxes holding `from`, never below them. */
const nearestOpenExit = (
  adapter: ProjectileWorldAdapter,
  from: Position,
  boxes: ReadonlyArray<ProjectileBlockSurface['bounds']>,
): Position | undefined => boxes.flatMap((box) => [
  { x: from.x, y: from.y, z: box.minZ - EMBEDDED_EXIT_CLEARANCE_BLOCKS, distance: from.z - box.minZ },
  { x: from.x, y: from.y, z: box.maxZ + EMBEDDED_EXIT_CLEARANCE_BLOCKS, distance: box.maxZ - from.z },
  { x: box.minX - EMBEDDED_EXIT_CLEARANCE_BLOCKS, y: from.y, z: from.z, distance: from.x - box.minX },
  { x: box.maxX + EMBEDDED_EXIT_CLEARANCE_BLOCKS, y: from.y, z: from.z, distance: box.maxX - from.x },
  { x: from.x, y: box.maxY + EMBEDDED_EXIT_CLEARANCE_BLOCKS, z: from.z, distance: box.maxY - from.y },
]).map(({ x, y, z, distance }) => ({
  at: position(PositionAxis(x), PositionAxis(y), PositionAxis(z)),
  distance,
})).sort((left, right) => left.distance - right.distance).find(({ at }) => {
  adapter.resetUnloadedCells()
  const blocking = adapter.world.blockBounds(at, at)
  return adapter.unloadedEntryFraction() === undefined && adapter.queryFailure() === undefined &&
    !blocking.some((box) => at.x >= box.minX && at.x <= box.maxX &&
      at.y >= box.minY && at.y <= box.maxY && at.z >= box.minZ && at.z <= box.maxZ)
})?.at

const stepThrownItem = (
  context: GameplayStageContext,
  drop: DroppedItemOwnerSnapshot['items'][number],
  dt: DeltaTimeSecs,
  dimension: Dimension,
): Effect.Effect<ThrownItemStep, Schema.SchemaError | DroppedItemMotionFailure> => Effect.gen(function* () {
  if (drop.feetPosition.y < -64) return {
    record: undefined,
    event: { _tag: 'DroppedItemDespawned', entityId: drop.id, dimension, reason: 'Void' },
  }
  const velocity = yield* Schema.decodeUnknownEffect(Schema.Struct({
    x: BlocksPerSecondSchema, y: BlocksPerSecondSchema, z: BlocksPerSecondSchema,
  }))(drop.velocity)
  const dx = velocity.x * dt
  const dz = velocity.z * dt
  const segment = [
    { start: drop.feetPosition.x, end: drop.feetPosition.x + dx },
    { start: drop.feetPosition.y, end: drop.feetPosition.y + (velocity.y - ITEM_GRAVITY * dt) * dt },
    { start: drop.feetPosition.z, end: drop.feetPosition.z + dz },
  ]
  if (!segment.every(({ start, end }) =>
    Number.isSafeInteger(Math.floor(start)) && Number.isSafeInteger(Math.floor(end)) &&
    Math.abs(Math.floor(end) - Math.floor(start)) <= PROJECTILE_MAX_AXIS_CELL_SPAN,
  )) return yield* Effect.fail({
    _tag: 'DroppedItemMotionFailure', reason: 'SegmentBudgetExceeded',
  } satisfies DroppedItemMotionFailure)
  const coords = chunkCoordsAround(drop.feetPosition, Math.hypot(dx, dz) + 1)
  const window = yield* openChunkWindow(context.store, coords)
  let collisionSurfaces: ReadonlyArray<ProjectileBlockSurface> = []
  const adapter = projectileWorldFor(
    { entities: [], nextSerial: EntitySerial(0) }, drop.feetPosition, dimension, window, coords,
    (surfaces) => { collisionSurfaces = surfaces },
  )
  const { isInWater } = adapter.world
  const inWater = isInWater(drop.feetPosition)
  const feetCellY = Math.floor(drop.feetPosition.y)
  const underWater = inWater &&
    isInWater(position(drop.feetPosition.x, PositionAxis(feetCellY + 1), drop.feetPosition.z))
  const floatY = underWater ? Number.POSITIVE_INFINITY : feetCellY + ITEM_FLOAT_HEIGHT
  const buoyant = inWater && drop.feetPosition.y <= floatY
  const moving = {
    ...velocity,
    y: BlocksPerSecond(velocity.y + (buoyant ? ITEM_BUOYANCY : -ITEM_GRAVITY) * dt),
  }
  const dy = moving.y * dt
  const world: ProjectileWorld = {
    ...adapter.world,
    bounds: {
      ...adapter.world.bounds,
      minY: PositionAxis(Math.min(-65, Math.floor(drop.feetPosition.y + dy) - 1, Math.floor(drop.feetPosition.y) - 1)),
      maxY: PositionAxis(Math.max(257, Math.ceil(drop.feetPosition.y + dy) + 1, Math.ceil(drop.feetPosition.y) + 1)),
    },
    entities: [],
  }
  const stepped = stepProjectile({
    state: 'flying', position: drop.feetPosition, velocity: moving, ageSeconds: FixedDurationSecs(0),
  }, dt, world, THROWN_ITEM_PROFILE)
  const failure = adapter.queryFailure()
  if (failure !== undefined) {
    yield* recordGameplayEntityWorldDataFault(context.state, 'DroppedItemMotion', failure, drop.id)
    return { record: drop }
  }
  if (adapter.unloadedEntryFraction() !== undefined) return { record: drop }
  if (stepped.projectile.state === 'despawned') return yield* Effect.fail({
    _tag: 'DroppedItemMotionFailure', reason: stepped.projectile.reason,
  } satisfies DroppedItemMotionFailure)
  let at = stepped.projectile.position
  let nextVelocity: Readonly<{ x: number; y: number; z: number }> = moving
  const fluidDrag = inWater ? 0.8 : 0.98
  let horizontalDrag = fluidDrag
  if (stepped.projectile.state === 'stuck') {
    const { hit } = stepped.projectile
    const touching = collisionSurfaces.filter(({ bounds: box }) =>
      hit.point.x >= box.minX - 1e-9 && hit.point.x <= box.maxX + 1e-9 &&
      hit.point.y >= box.minY - 1e-9 && hit.point.y <= box.maxY + 1e-9 &&
      hit.point.z >= box.minZ - 1e-9 && hit.point.z <= box.maxZ + 1e-9)
    const face = touching.flatMap(({ bounds: box, blockType }) => [
      { point: hit.point.x, bound: box.minX, toward: velocity.x > 0, normal: { x: -1, y: 0, z: 0 }, blockType },
      { point: hit.point.x, bound: box.maxX, toward: velocity.x < 0, normal: { x: 1, y: 0, z: 0 }, blockType },
      { point: hit.point.y, bound: box.minY, toward: moving.y > 0, normal: { x: 0, y: -1, z: 0 }, blockType },
      { point: hit.point.y, bound: box.maxY, toward: moving.y < 0, normal: { x: 0, y: 1, z: 0 }, blockType },
      { point: hit.point.z, bound: box.minZ, toward: velocity.z > 0, normal: { x: 0, y: 0, z: -1 }, blockType },
      { point: hit.point.z, bound: box.maxZ, toward: velocity.z < 0, normal: { x: 0, y: 0, z: 1 }, blockType },
    ]).find((candidate) => candidate.toward && Math.abs(candidate.point - candidate.bound) < 1e-9 &&
      ((hit.normal.x === 0 && hit.normal.y === 0 && hit.normal.z === 0) ||
        (candidate.normal.x === hit.normal.x && candidate.normal.y === hit.normal.y && candidate.normal.z === hit.normal.z)))
    if (face === undefined) {
      const exit = nearestOpenExit(adapter, hit.point, touching.map(({ bounds }) => bounds))
      const exitFailure = adapter.queryFailure()
      if (exitFailure !== undefined) {
        yield* recordGameplayEntityWorldDataFault(context.state, 'DroppedItemMotion', exitFailure, drop.id)
        return { record: drop }
      }
      if (exit === undefined && velocity.x === 0 && velocity.y === 0 && velocity.z === 0) return { record: drop }
      return { record: { ...drop, feetPosition: exit ?? drop.feetPosition, velocity: { x: 0, y: 0, z: 0 } } }
    }
    const normal = face.normal
    nextVelocity = {
      x: normal.x === 0 ? velocity.x : 0,
      y: normal.y === 0 ? moving.y : 0,
      z: normal.z === 0 ? velocity.z : 0,
    }
    at = position(
      PositionAxis(hit.point.x + normal.x * 0.001),
      PositionAxis(hit.point.y + normal.y * 0.001),
      PositionAxis(hit.point.z + normal.z * 0.001),
    )
    if (normal.y > 0) horizontalDrag *= face.blockType === 'ice' ? 0.98 : 0.6
  }
  if (buoyant && at.y > floatY) {
    at = position(at.x, PositionAxis(floatY), at.z)
    nextVelocity = { ...nextVelocity, y: 0 }
  }
  if (at.y < -64) return {
    record: undefined,
    event: { _tag: 'DroppedItemDespawned', entityId: drop.id, dimension, reason: 'Void' },
  }
  const movementSquared = (at.x - drop.feetPosition.x) ** 2 +
    (at.y - drop.feetPosition.y) ** 2 + (at.z - drop.feetPosition.z) ** 2
  if (movementSquared <= 1e-7) at = drop.feetPosition
  const dragTicks = dt * 20
  const finalVelocity = {
    x: nextVelocity.x * horizontalDrag ** dragTicks,
    y: nextVelocity.y * fluidDrag ** dragTicks,
    z: nextVelocity.z * horizontalDrag ** dragTicks,
  }
  const unchanged = at.x === drop.feetPosition.x && at.y === drop.feetPosition.y && at.z === drop.feetPosition.z &&
    finalVelocity.x === velocity.x && finalVelocity.y === velocity.y && finalVelocity.z === velocity.z
  return { record: unchanged ? drop : { ...drop, feetPosition: at, velocity: finalVelocity } }
})

const advanceThrownItems = (
  context: GameplayStageContext,
  dt: DeltaTimeSecs,
): Effect.Effect<void> => Effect.gen(function* () {
  const { state, commit } = context
  if (dt === 0 || commit === undefined || commit.droppedItemsOwnerId === undefined) return
  const owner = commit.droppedItemsOwnerId
  let operation: 'OwnerSnapshot' | 'CandidateBuild' | 'WorldCommit' = 'OwnerSnapshot'
  const attempted = yield* Effect.result(Effect.gen(function* () {
    const snapshot = yield* commit.coordinator.snapshot(owner, DroppedItemOwnerSnapshotSchema)
    if (!snapshot.state.items.some(({ velocity }) => velocity !== undefined)) return
    const player = yield* commit.coordinator.snapshot(commit.playerOwnerId, PlayerServiceSnapshotSchema)
    if (player.revision !== snapshot.revision) return yield* Effect.fail(new WorldRevisionConflict({
      expected: snapshot.revision, actual: player.revision,
    }))
    const dimension = player.state.pose.feetPosition.dimension
    const items: Array<DroppedItemOwnerSnapshot['items'][number]> = []
    const events: Array<DroppedItemMotionEvent> = []
    let changed = false
    for (const drop of snapshot.state.items) {
      if (drop.velocity === undefined || drop.dimension !== dimension) {
        items.push(drop)
        continue
      }
      const result = yield* Effect.result(stepThrownItem(context, drop, dt, dimension))
      if (Result.isFailure(result)) {
        items.push(drop)
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'CandidateBuild', subject: 'DroppedItem', requestId: drop.id, error: result.failure,
        })
        continue
      }
      if (result.success.record !== undefined) items.push(result.success.record)
      if (result.success.event !== undefined) events.push(result.success.event)
      changed ||= result.success.record !== drop
    }
    if (!changed) return
    operation = 'WorldCommit'
    yield* commit.coordinator.commit({
      expectedRevision: snapshot.revision, expectedDimensions: [],
      changes: [{ ownerId: owner, state: { items } }],
    })
    yield* Ref.update(state.droppedItemMotionEvents, (pending) => [...pending, ...events])
  }))
  if (Result.isFailure(attempted)) yield* recordGameplayStageFailure(state, {
    _tag: 'Failed', operation, subject: 'DroppedItem', requestId: String(owner), error: attempted.failure,
  })
})

const mergeDroppedItemStacks = (
  context: GameplayStageContext,
): Effect.Effect<void> => Effect.gen(function* () {
  const { state, commit } = context
  if (commit === undefined || commit.droppedItemsOwnerId === undefined) return
  const owner = commit.droppedItemsOwnerId
  let operation: 'OwnerSnapshot' | 'WorldCommit' = 'OwnerSnapshot'
  const attempted = yield* Effect.result(Effect.gen(function* () {
    const snapshot = yield* commit.coordinator.snapshot(owner, DroppedItemOwnerSnapshotSchema)
    const merged = mergeNearbyDroppedItems(snapshot.state)
    if (merged === undefined) return
    operation = 'WorldCommit'
    yield* commit.coordinator.commit({
      expectedRevision: snapshot.revision, expectedDimensions: [],
      changes: [{ ownerId: owner, state: { items: merged.items } }],
    })
    yield* Ref.update(state.droppedItemMergeEvents, (pending) => [...pending, ...merged.merges])
  }))
  if (Result.isFailure(attempted)) yield* recordGameplayStageFailure(state, {
    _tag: 'Failed', operation, subject: 'DroppedItem', requestId: String(owner), error: attempted.failure,
  })
})

export const makeEntitiesStage = (context: GameplayStageContext): StageRegistration => {
  const { state, store, commit } = context
  return {
    id: GAMEPLAY_STAGE_IDS.entities,
    after: [GAMEPLAY_STAGE_IDS.survivalHunger],
    // Owner-backed pickups, mob simulation, and TNT detonation run before the
    // deferred falling-block work.
    run: (dt) =>
      Effect.catch(Effect.gen(function* () {
        const pickupRequests = yield* Ref.getAndSet(state.pendingDroppedItemPickups, [])
        const pickupExecutions: Array<DroppedItemPickupExecution> = []
        const retryPickups: Array<(typeof pickupRequests)[number]> = []
        for (const request of pickupRequests) {
          if (commit === undefined) {
            pickupExecutions.push({
              request,
              outcome: { _tag: 'Unsupported', reason: 'WorldCommitCoordinatorUnavailable' },
            } as const)
            continue
          }
          if (commit.playerStorageOwnerId === undefined || commit.droppedItemsOwnerId === undefined) {
            pickupExecutions.push({
              request,
              outcome: { _tag: 'Unsupported', reason: 'OwnerRegistrationUnavailable' },
            } as const)
            continue
          }
          const owners = {
            playerStorage: commit.playerStorageOwnerId,
            droppedItems: commit.droppedItemsOwnerId,
          }
          const snapshots = yield* Effect.result(Effect.all([
            commit.coordinator.snapshot(owners.playerStorage, PlayerStorageSnapshotSchema),
            commit.coordinator.snapshot(owners.droppedItems, DroppedItemOwnerSnapshotSchema),
          ]))
          if (Result.isFailure(snapshots)) {
            yield* recordGameplayStageFailure(state, {
              _tag: 'Failed',
              operation: 'OwnerSnapshot',
              subject: 'DroppedItem',
              requestId: String(request.actor),
              error: snapshots.failure,
            })
            pickupExecutions.push({ request, outcome: { _tag: 'Failed', error: snapshots.failure } as const })
            continue
          }
          const [storageSnapshot, droppedItemsSnapshot] = snapshots.success
          if (storageSnapshot.revision !== droppedItemsSnapshot.revision) {
            retryPickups.push(request)
            continue
          }
          const pickupFrame = request.currentFrame === undefined
            ? yield* Ref.get(state.tickCount)
            : request.currentFrame
          const plannedResult = yield* Effect.result(planDroppedItemPickup(
            { ...request, currentFrame: pickupFrame },
            storageSnapshot.state,
            droppedItemsSnapshot.state,
          ))
          if (Result.isFailure(plannedResult)) {
            yield* recordGameplayStageFailure(state, {
              _tag: 'Failed',
              operation: 'PlanBuild',
              subject: 'DroppedItem',
              requestId: String(request.actor),
              error: plannedResult.failure,
            })
            pickupExecutions.push({ request, outcome: { _tag: 'Failed', error: plannedResult.failure } as const })
            continue
          }
          const planned = plannedResult.success
          if (planned.planned.length === 0) {
            pickupExecutions.push({
              request,
              outcome: { _tag: 'Completed', result: [] } as const,
            })
            continue
          }
          const committed = yield* Effect.result(commit.coordinator.commit({
            expectedRevision: storageSnapshot.revision,
            expectedDimensions: [],
            changes: [
              { ownerId: owners.playerStorage, state: planned.playerStorage },
              { ownerId: owners.droppedItems, state: planned.droppedItems },
            ],
          }))
          if (Result.isFailure(committed)) {
            retryPickups.push(request)
            continue
          }
          pickupExecutions.push({ request, outcome: { _tag: 'Completed', result: planned.result } as const })
        }
        if (retryPickups.length > 0) {
          yield* Ref.update(state.pendingDroppedItemPickups, (pending) => [
            ...retryPickups,
            ...pending,
          ])
        }
        if (pickupExecutions.length > 0) {
          yield* Ref.update(state.droppedItemPickupExecutions, (items) => [
            ...items,
            ...pickupExecutions,
          ])
        }

        const queuedAbsorptions = yield* Ref.getAndSet(state.pendingExperienceOrbAbsorptions, [])
        const automaticAbsorptions = queuedAbsorptions.length === 0
          ? yield* attractExperienceOrbsAndQueuePickup(state, commit, dt)
          : []
        const queuedOrbIds = new Set(queuedAbsorptions.map(({ orb }) => orb))
        const absorptionRequests = [
          ...queuedAbsorptions,
          ...automaticAbsorptions.filter(({ orb }) => !queuedOrbIds.has(orb)),
        ]
        const automaticOrbIds = new Set(automaticAbsorptions.map(({ orb }) => orb))
        const absorptionExecutions: Array<ExperienceOrbAbsorptionExecution> = []
        const retryAbsorptions: Array<(typeof absorptionRequests)[number]> = []
        for (const request of absorptionRequests) {
          if (commit === undefined) {
            absorptionExecutions.push({
              request,
              outcome: { _tag: 'Unsupported', reason: 'WorldCommitCoordinatorUnavailable' },
            } as const)
            continue
          }
          if (
            commit.vitalsOwnerId === undefined ||
            commit.experienceOrbsOwnerId === undefined
          ) {
            absorptionExecutions.push({
              request,
              outcome: { _tag: 'Unsupported', reason: 'OwnerRegistrationUnavailable' },
            } as const)
            continue
          }
          const owners = {
            vitals: commit.vitalsOwnerId,
            orbs: commit.experienceOrbsOwnerId,
          }
          let operation: 'OwnerSnapshot' | 'PlanBuild' | 'CandidateBuild' | 'WorldCommit' = 'OwnerSnapshot'
          const attempted = yield* Effect.result(Effect.gen(function* () {
            const [vitalsSnapshot, orbsSnapshot] = yield* Effect.all([
              commit.coordinator.snapshot(owners.vitals, ExperienceOrbVitalsOwnerSnapshotSchema),
              commit.coordinator.snapshot(owners.orbs, ExperienceOrbOwnerSnapshotSchema),
            ])
            if (vitalsSnapshot.revision !== orbsSnapshot.revision) return { _tag: 'Retry' } as const

            const storageSnapshot = yield* commit.coordinator.snapshot(
              commit.playerStorageOwnerId,
              PlayerStorageSnapshotSchema,
            )
            if (storageSnapshot.revision !== vitalsSnapshot.revision) return { _tag: 'Retry' } as const

            operation = 'PlanBuild'
            const planned = yield* planExperienceOrbAbsorption(
              request,
              vitalsSnapshot.state,
              orbsSnapshot.state,
            )
            let experienceRemaining: ExperienceOrbValue | MendingExperiencePoints = planned.experience
            let repairedStorage: PlayerStorage | undefined
            let rollSeed: number | undefined
            const candidates = mendingCandidatesForStorage(
              storageSnapshot.state,
              yield* Ref.get(state.selectedHotbarSlot),
            )
            const eligibleMending = candidates.some(({ durability, enchantments }) =>
              durability !== null &&
              durability.max > durability.current &&
              enchantmentLevel(enchantments, 'mending') > 0,
            )
            if (eligibleMending) {
              const currentSeed = yield* Ref.get(state.rollSeed)
              // The internal frame seed and fixed one-roll batch guarantee an existing sample.
              const rolls = Result.getOrThrow(drawRolls(currentSeed, 1))
              const roll = InterpolationFraction(Result.getOrThrow(rollAt(rolls, 0)))
              operation = 'CandidateBuild'
              const repair = planMendingRepair(storageSnapshot.state, candidates, planned.experience, roll)
              experienceRemaining = repair.experienceRemaining
              repairedStorage = repair.storage
              rollSeed = rolls.seed
            }
            const experienceDelta = ExperienceDelta(experienceRemaining)
            const vitalsCandidate: ExperienceOrbVitalsOwnerSnapshot = {
              vitals: addExperience(vitalsSnapshot.state.vitals, experienceDelta),
            }
            const changes = [
              { ownerId: owners.vitals, state: vitalsCandidate },
              { ownerId: owners.orbs, state: planned.orbs },
              ...(repairedStorage === undefined || commit.playerStorageOwnerId === undefined
                ? []
                : [{ ownerId: commit.playerStorageOwnerId, state: repairedStorage }]),
            ]
            operation = 'WorldCommit'
            const committed = yield* Effect.result(commit.coordinator.commit({
              expectedRevision: vitalsSnapshot.revision,
              expectedDimensions: [],
              changes,
            }))
            if (Result.isFailure(committed)) return { _tag: 'Retry' } as const

            if (rollSeed !== undefined) yield* Ref.set(state.rollSeed, rollSeed)
            operation = 'CandidateBuild'
            const result = yield* experienceOrbAbsorptionResultAfterCommit(
              planned,
              vitalsCandidate,
              planned.orbs,
              owners,
            )
            if (automaticOrbIds.has(request.orb)) {
              yield* Ref.set(state.lastExperienceOrbPickupTick, planned.context.tick)
            }
            return { _tag: 'Completed', result } as const
          }))
          if (Result.isFailure(attempted)) {
            yield* recordGameplayStageFailure(state, {
              _tag: 'Failed',
              operation,
              subject: 'ExperienceOrb',
              requestId: String(request.orb),
              error: attempted.failure,
            })
            absorptionExecutions.push({ request, outcome: { _tag: 'Failed', error: attempted.failure } as const })
            continue
          }
          if (attempted.success._tag === 'Retry') {
            retryAbsorptions.push(request)
            continue
          }
          absorptionExecutions.push({
            request,
            outcome: { _tag: 'Completed', result: attempted.success.result } as const,
          })
        }
        if (retryAbsorptions.length > 0) {
          yield* Ref.update(state.pendingExperienceOrbAbsorptions, (pending) => [
            ...retryAbsorptions,
            ...pending,
          ])
        }
        if (absorptionExecutions.length > 0) {
          yield* Ref.update(state.experienceOrbAbsorptionExecutions, (items) => [
            ...items,
            ...absorptionExecutions,
          ])
        }

        yield* advanceThrownItems(context, dt)
        yield* runTntSimulation(context, dt)
        yield* runMobSimulation(context, dt)
        yield* runPlayerDeathDrops(context)
        yield* spawnQueuedExperienceOrbs(context)
        // Last among the drop passes: this tick's pickups were committed above, so the
        // snapshot already excludes taken stacks, and items that just landed or spawned
        // merge before the next tick's pickup requests can see them.
        yield* mergeDroppedItemStacks(context)

        // ---- falling blocks ------------------------------------------------
        //
        // `Ref.modify` rather than get-then-set: plan.md §3.8 lists TOCTOU on a
        // Ref among the reference's recurring Effect-level mistakes.
        // Read-modify-write as two steps is a race the moment anything else
        // forks — and something else always does, because `disturb` is called
        // by every rule that writes a block, including the crater above.
        const batch = yield* Ref.modify(state.fallingBlocks, (queue) => {
          const { batch: taken, rest } = takeBatch(queue)
          return [taken, rest] as const
        })

        // An idle tick stops HERE, without touching the store. This is the
        // whole of DN-GP-1: the reference implementation read ~7M blocks at
        // this point whether or not anything had moved. The mob half above is
        // held to the same standard by the same test — an idle frame's sweep
        // returns the roster it was given, hands every mob the SAME step object,
        // and makes no store call at all.
        if (batch.length === 0) {
          return
        }

        const moves = yield* applyFallingBlocks(store, batch)
        for (const fault of moves.failures ?? []) {
          yield* recordGameplayEntityStageFault(state, { _tag: 'WorldDataFailure', source: 'FallingBlock', ...fault })
        }
        for (const failure of moves.faults) {
          yield* recordGameplayEntityWorldDataFault(state, 'FallingBlock', failure)
        }

        // `update`, not `set`: the store writes above may have caused other
        // rules to disturb positions while this tick was running, and a `set`
        // would erase them.
        if (moves.destinations.length > 0) {
          yield* Ref.update(state.fallingBlocks, (queue) => settled(queue, moves.destinations))
        }
      }), (failure) => recordGameplayEntityStageExecutionFailure(state, failure)),
  }
}
