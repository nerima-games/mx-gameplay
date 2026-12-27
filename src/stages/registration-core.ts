/**
 * mx-gameplay's contribution to the frame (plan.md §4.1).
 *
 * Shared gameplay frame state and request APIs used by the public
 * stage-registration facade. The facade exposes these APIs alongside stage
 * registration. This package publishes no service for another repository to
 * call, because a rule is not a service — anything another repository would
 * want to ask mx-gameplay is really a question about state, and state lives in
 * mc-sim or mc-worldgen (plan.md §2.3-1). See docs/public-api.md.
 *
 * ---------------------------------------------------------------------------
 * The stages read and write the world through mc-worldgen's `ChunkStore`
 * ---------------------------------------------------------------------------
 *
 * The store is acquired ONCE, in `makeGameplayStages` — that is, in
 * `GameModule.frameStages`, whose `RRegister` parameter exists for exactly this
 * (kernel's `domain/frame.ts`). It is not acquired in `run`, because
 * `StageRegistration.run` has `FrameServices` as its context and `FrameServices`
 * is kernel's, not this repository's: a stage that demanded `ChunkStore` there
 * would be asking kernel to name mc-worldgen's services, which the tier model
 * (plan.md §2.2) forbids. `RIn` stays `never`; this repository BUILDS nothing
 * that another has to supply, it CALLS what mc-worldgen supplies.
 *
 * The tag comes from `@nerima-games/mc-worldgen` directly; the provisional local
 * mirror this repository carried before worldgen published (`domain/chunk-store-port.ts`,
 * kept honest by `test/chunk-store-mirror.test.ts`) is gone.
 *
 * ---------------------------------------------------------------------------
 * ...and the mobs through mc-sim's `EntityManager`
 * ---------------------------------------------------------------------------
 *
 * The second service, acquired at the same moment and for the same reason. It is
 * the roster this file spent a headed paragraph explaining why it could not
 * invent, and mc-sim has now built it; `@nerima-games/mc-sim` is the
 * mirror, `test/entity-manager-mirror.test.ts` keeps it honest, and
 * `domain/entities/mob-frame.ts` is the loop.
 *
 * ---------------------------------------------------------------------------
 * State ownership in this file
 * ---------------------------------------------------------------------------
 *
 * `GameplayFrameState` owns stage-runtime refs: work queues, inboxes,
 * outboxes, runtime cursors, and transient combat state. They are NOT save-game state. The blocks
 * that fall, the fluid that flows, the items in the inventory, the mobs that
 * exist and the time of day are all mc-sim's and mc-worldgen's to hold; a
 * frontier is a note about what to look at next, and it is legitimately private
 * to the stage that consumes it.
 *
 * The distinction is worth policing, because "just one more Ref" is how the
 * reference implementation ended up with 13k LOC of rules in its composition
 * layer (plan.md §3.15). The test for whether a Ref belongs here: would a save
 * file need it? If yes, it belongs to mc-save via mc-sim.
 *
 * That test had already been failed once, and the failure is instructive. This
 * file used to hold `timeOfDaySecs` and `dayLengthSecs` `Ref`s and advance them
 * in the `gameplay:time-weather` stage, with a `DEFAULT_DAY_LENGTH_SECS` of
 * 1200 against mc-sim's 400. A save file certainly needs the time of day, so by
 * the rule stated two paragraphs above it was never this repository's — and
 * mc-sim already owned it, in `domain/time-of-day.ts` behind
 * `application/time-service.ts`, ordering hazard and all. Two owners of one
 * noun is two answers to "what time is it", and only one of them gets saved.
 * The rule that remains here — what the world DOES about the hour — is
 * `domain/day-night.ts`, and it holds nothing.
 *
 * Note what the block writes did NOT add: a copy of the world. The stages below
 * hold no blocks. Every read and every write goes to the store, and the only
 * thing kept between ticks is which POSITIONS are worth looking at again.
 *
 * ---------------------------------------------------------------------------
 * Why a factory rather than a constant
 * ---------------------------------------------------------------------------
 *
 * `makeGameplayFrameState` is an Effect, so two playgrounds, or a test and the
 * game, can each hold their own. plan.md §3.8 records that app-scope singletons
 * were among the reference's worst bug sources: a second world load inherited
 * the first world's fibers and refs and deadlocked. Re-entrant initialisation
 * from the start is cheaper than retrofitting it.
 */
import {
  adjacentBlockPosition,
  AIR_BLOCK_ID,
  BlockAxis,
  BlockAddressSchema,
  BlockId,
  EnchantmentLevel,
  BlockPositionSchema,
  DimensionIdSchema,
  EntityIdSchema,
  blockIdOf,
  SimulationTickSchema,
  NonNegativeTickCount,
  WorldWriteBatchSchema,
  type WorldWriteBatch,
  blockPosition as kernelBlockPosition,
  blockPositionKeyOf,
  blockPositionOfKey,
  blockOfPlaceableItem,
  blockTypeOfId,
  capabilityOfBlockId,
  decodeBlockPositionKey,
  horizontalBlockNeighbours,
  PositionAxis,
  position as kernelPosition,
  type BlockPosition,
  type BlockFace,
  type BlockPositionKey,
  type BlockAddress,
  DeltaTimeSecs,
  type GameModule,
  FoodNutrition,
  type ItemType,
  type StackCount,
  MAX_STACK_COUNT,
  type PlaceableItemType,
  type Position,
  type ProjectileId,
  type SimulationTick,
  type StageRegistration,
} from '@nerima-games/mc-kernel'
import {
  EYE_LEVEL_OFFSET,
  HOTBAR_SIZE,
  HOTBAR_START,
  InventoryService,
  TimeService,
  addItem as addInventoryItem,
  forwardVector,
  removeItem as removeInventoryItem,
  targetBlockFromPlayerPose,
  type BlockTarget,
  type BlockTargetInputError,
  type CameraPoseError,
  type EquipmentItem,
  type FurnaceFailure,
  type FurnaceState,
  type InventoryServiceApi,
  PlayerServiceSnapshotSchema,
  FishingServiceReelSuccessSchema,
  FishingStateSchema,
  FishingProgressOutcomeSchema,
  FishingCancelOutcomeSchema,
  FishingElapsedTicksSchema,
  FishingWaitTicksSchema,
  FishingApproachTicksSchema,
  FishingBiteWindowTicksSchema,
  type BrewingServiceApi,
  type MapServiceApi,
  PotionDrinkSlotIndexSchema,
  PotionDrinkOutcomeSchema,
  PotionDrinkFailureSchema,
  type FishingServiceApi,
  type FishingRodState,
  type DomainEventBusApi,
  type ProjectileServiceApi,
  type TntServiceApi,
  type ProjectileProfile,
  type ProjectileLaunch,
  type FishingProgressOutcome,
  type FishingCancelOutcome,
  type FishingReelOutcome,
  type FishingServiceError,
  type WorldCommitPlanConflict,
  type BrewingServiceError,
  type EnchantmentTableBookshelfFailure,
  type EnchantmentTableFailure,
  type PotionDrinkOutcome,
  type PrimedTntValidationFailure,
  DamageAmount,
  DamageCause,
  HealthAmount,
  ExhaustionAmount,
  WorldRevisionConflict,
  addExhaustion as addVitalsExhaustion,
  applyDamage as applyVitalsDamage,
  eat as eatVitals,
  heal as healVitals,
  SaturationModifier,
  type TimeServiceApi,
  type VehicleServiceApi,
  type Vehicle,
  type OccupantId,
  type VehicleOperationError,
  CropSnapshotSchema,
  isMatureCrop,
} from '@nerima-games/mc-sim'
import { Brand, Effect, Equal, Option, Ref, Result, Schema, SchemaParser, Semaphore } from 'effect'
import { GameplayPickBlockTargetSchema } from '../domain/interactions/pick-block-item.js'
import { initialSpyglassUse, type SpyglassUseState } from '../domain/interactions/spyglass-use.js'
import {
  type GameplayStageBlockTypeDecodeFailure,
  type GameplayStageWorldFaultReason,
  type GameplayStageItemUseWorldFailure,
} from './gameplay-stage-faults.js'
import {
  type EntityKind,
  PlayerStorageSnapshotSchema,
  damageAt as damagePlayerStorageAt,
  withInventory,
  type DamageAtResult,
  type PlayerStorage,
  type PlayerPose,
  type ReplicatedOwnerCandidate,
  type ReplicatedOwnerId,
  type ReplicatedWorldDelta,
  type ReplicatedOwnerChange,
  type StorageLocation,
  type ReplicatedSnapshot,
  type WorldCommitCoordinatorApi,
  type WorldCommitCoordinatorError,
  type Vitals,
} from '@nerima-games/mc-sim'
export {
  GAMEPLAY_BREWING_OWNER_ID,
  GAMEPLAY_CROPS_OWNER_ID,
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_FISHING_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
  GAMEPLAY_TNT_SOURCES_OWNER_ID,
  GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
} from './gameplay-owner-registrations.js'
import { GAMEPLAY_STATUS_EFFECTS_OWNER_ID } from './gameplay-owner-registrations.js'
import { useVillagerOffer } from '../domain/villager-trade.js'
import {
  PLAYER_MAXIMUM_HEALTH_POINTS,
  POISON_DAMAGE_POINTS,
  REGENERATION_HEAL_POINTS,
  SPEED_MOVEMENT_MULTIPLIER,
  absorbStatusEffectDamage,
  nextStatusEffectEventSecs,
  applyStatusEffectToValidatedState,
  statusEffectModifiers,
  emptyStatusEffectState,
  validateStatusEffectApplication,
  StatusEffectStateSchema,
  ValidatedStatusEffectStateSchema,
  tickStatusEffects,
  type StatusEffectInstantEffect,
  type StatusEffectModifiers,
  type PlayerHealingEvent,
  type StatusEffectApplication,
  type ValidatedStatusEffectApplication,
  type StatusEffectApplicationError,
  type InvalidStatusEffectTick,
  type StatusEffectState,
} from '../domain/status-effect.js'
import type {
  DamageImmunityState,
  ShieldBlockingIntent,
  ShieldBlockingPreparationError,
  ShieldBlockingState,
} from '../domain/mob/hostile-combat.js'
import { SHIELD_BLOCKING_DELAY_TICKS } from '../domain/mob/hostile-combat.js'
import { targetabilityFromStore } from '../domain/in-memory-world.js'
import {
  BREWING_INGREDIENTS,
  BrewingBottleCollectionResultSchema,
  POTION_TYPES,
  type BrewingBottle,
  type BrewingBottleCollectionResult,
  type BrewingIngredient,
} from '../domain/brewing.js'
import {
  CHUNK_HEIGHT,
  ChunkStore,
  type BlockReading,
  type BlockStateCodecFailure,
  type ChunkStoreApi,
  type LightQueueUnderflowError,
} from '@nerima-games/mc-worldgen'
import {
  chunkCoordsAround,
  openChunkWindow,
  UNREADABLE_BLOCK,
} from '../domain/chunk-window.js'
import {
  advanceFireLifecycle,
  FIRE_FRAME_TICK_BUDGET,
  FIRE_TICK_INTERVAL_SECS,
  FIRE_UNAVAILABLE_BLOCK,
  FIRE_WORK_BUDGET,
  extinguishFire,
  makeFireLifecycleSnapshot,
  restoreFireLifecycleSnapshot,
  type FireActorContact,
  type FireCell,
  type FireLifecycleFailure,
  type FireLifecycleSnapshot,
  type FireLifecycleState,
  type FirePosition,
} from '../domain/fire-lifecycle.js'
import { applyFallingBlocks } from '../domain/entities/falling-block-move.js'
import {
  applySpawnAttempts,
  experienceOfCasualties,
  planMobDamageRoster,
  resolveBlasts,
  resolveBowHits,
  resolveEndermanTeleportProbes,
  resolveMeleeHits,
  rollCasualtyDrops,
  rollSelfDestructDrops,
  sweepMobs,
  ENDERMITE_KIND,
  ENDERMITE_MAX_HEALTH,
  PRIMED_TNT_KIND,
  isHostileMobSnapshot,
  type BowHit,
  type MobDropEvent,
  type MobCasualty,
  type MobExperienceRoll,
  type MobExperienceEvent,
  type MobFrameRuleFault,
  type MobKnockback,
  type MobRosterDamageFault,
  MOB_EXPERIENCE_CREDIT_WINDOW_TICKS,
  type MobBehaviour,
  type MobSpawnAttempt,
} from '../domain/entities/mob-frame.js'
import { FRESH_PRIMED_TNT } from '../domain/mob/primed-tnt.js'
import {
  DROPPED_ITEM_PICKUP_RADIUS,
  pickupDroppedItems,
  spawnDroppedItems,
  appendDroppedItemSpawns,
  DroppedItemOwnerSnapshotSchema,
  type DroppedItemPickupFailure,
  type DroppedItemPickupRequest,
  type DroppedItemPickupResult,
  type DroppedItemSpawnError,
  type DroppedItemSpawn,
} from '../domain/entities/dropped-item.js'
import { DROPPED_ITEM_PICKUP_DELAY_TICKS } from '../domain/entities/dropped-item-merge.js'
import {
  GameplayEntityRosterSchema,
  restoreGameplayEntityMetadata,
  type GameplayEntityMetadataFailure,
} from './gameplay-owner-registrations.js'
import {
  ExperienceOrbVitalsOwnerSnapshotSchema,
  type ExperienceOrbAbsorption,
  type ExperienceOrbAbsorptionContext,
  type ExperienceOrbAbsorptionError,
} from '../domain/entities/xp-orb.js'
import { searchSpawnCandidates, type MobSpawnSearchFailure } from '../domain/entities/mob-spawn-search.js'
import { hostileSpawnsAllowed, type DayNightInputFailure } from '../domain/day-night.js'
import { HOSTILE_SPAWN_SETTINGS, type HostileSpawnInputFailure } from '../domain/mob/hostile-spawn.js'
import {
  entityManagerTag,
  EntityId,
  type EntityManager,
  type EntityManagerApi,
  type MobMovementFailure,
} from '@nerima-games/mc-sim'
import { entityWorldBlockTypeAt } from '../domain/entities/entity-world-cell.js'
import type { EntityWorldCellPosition, EntityWorldQueryFailure } from '../domain/entities/entity-world-cell.js'
import type { MobStateRepairFailure } from '../domain/mob/mob-ecosystem.js'
import type { Damage, DamageApplicationFailure } from '../domain/death-cause.js'
import { enchantmentSourcesForEquipment, prepareArmorHit } from '../domain/combat/armor.js'
import { enchantmentProtectionFactor } from '../domain/enchantment.js'
import { damageArmorWithUnbreaking } from '../domain/combat/equipment-wear.js'
import {
  resolveHostileContacts,
  resolvePlayerBlastDamage,
  type HostileContactResolutionError,
  type PlayerBlastDamageFailure,
  type PlayerDamageEvent,
} from '../domain/mob/hostile-combat.js'
import type { ExplosionInputFailure } from '../domain/mob/explosion.js'
import {
  disturb,
  emptyFallingBlockQueue,
  settled,
  takeBatch,
  type FallingBlockQueue,
} from '../domain/falling-block.js'
import {
  carryOver,
  enqueueFluidDisturbance,
  fluidLevelOf,
  fluidLevelStep,
  isFluidSource,
  maximumFluidLevel,
  MAX_FLUID_DEFERRED_ATTEMPTS,
  splitBudget,
  transitionFluidCell,
  type FluidCell,
  type FluidKind,
  type FluidProbe,
  type FluidWorkItem,
} from '../domain/fluid-frontier.js'
import { DEFAULT_ROLL_SEED, drawRolls, rollAt, type FrameRollFailure } from '../domain/frame-rolls.js'
import { mobExperienceRuleOfKind, mobXpReward, type MobKill } from '../domain/mob/mob-drop.js'
import {
  endArrivalDescriptor,
  resolveNetherTravel,
  type Dimension,
  type PortalTravelPlan,
} from '@nerima-games/mc-worldgen'
import { OUTSIDE_PORTAL, PORTAL_ACTIVATION_SECS, PORTAL_COOLDOWN, type PortalDwell, stepPortalDwell } from '../domain/portal-dwell.js'
import { PlayerService, type PlayerServiceApi } from '@nerima-games/mc-sim'
import type { GameplayBlockStateWorldApi } from './gameplay-block-state-world.js'
import {
  END_ARRIVAL_ORIGIN,
  OVERWORLD_RETURN_POSITION,
  isEndPortalBlock,
  type EndPortalTravelEvent,
} from '../domain/end-portal-travel.js'
import { breakBlock } from '../domain/interactions/break-block.js'
import { TNT_BLOCK_ID } from '../domain/interactions/ignite-tnt.js'
import type { BreakTransactionFailure } from '../domain/interactions/break-block.js'
import {
  miningProgressFraction,
  miningView,
  type MiningProgressFraction,
  type MiningProgressState,
} from '../domain/interactions/mining-progress.js'
import { doorUpperBreakCell } from '../domain/interactions/place-door-upper.js'
import {
  BLOCK_LOOT_ROLLS,
  blockLoot,
  NO_TOOL,
  type BlockLootContext,
  type BlockLootFailure,
} from '../domain/interactions/block-loot.js'
import { blocksFluidReplacement, type PlaceOutcome } from '../domain/interactions/place-block.js'
import {
  StairHitHeightSchema,
  type BlockStateRuleRequest,
  type BlockStateRuleResult,
  type BlockStateRuleOutcome,
  type HorizontalBlockStateFacing,
  type StairHitHeight,
} from '../domain/interactions/block-state-rules.js'
import { cropDrops, type CropDropOutcome } from '../domain/interactions/crop-drops.js'
import { applyBoneMeal, type BoneMealOutcome } from '../domain/interactions/bone-meal.js'
import {
  resolveFoodUse,
  type InvalidFoodItemId,
  type FoodUseOutcome,
  type FoodUseRequest,
} from '../domain/interactions/eat-food.js'
import {
  makeSurvivalHungerRuntime,
  makeReplicatedSurvivalHungerRuntime,
  type SurvivalHungerError,
  type SurvivalHungerRuntimeApi,
} from '../domain/survival-hunger.js'
import {
  furnaceAdvanceChanged,
  planFurnaceAdvance,
  type FurnaceAdvancePlan,
} from '../domain/interactions/advance-furnace.js'
import { cropCellAbove, plantCrop, plantingVerdict, type PlantOutcome } from '../domain/interactions/plant-crop.js'
import { tillSoil, type TillOutcome } from '../domain/interactions/till-soil.js'
import {
  isBlockStateUse,
  isSuccessfulBlockUse,
  resolveBlockUse,
  type BlockUseOutcome,
} from '../domain/interactions/use-block.js'
import {
  bowCharge,
  bowDamage,
  canFireBow,
  BOW_MAX_RANGE,
} from '../domain/interactions/draw-bow.js'
import { shotBlockedByTerrain, shotTarget, type ShotHit } from '../domain/interactions/bow-shot.js'
import {
  knockbackDirection,
  type KnockbackPreparationError,
} from '../domain/interactions/knockback.js'
import {
  DEFAULT_MELEE_DAMAGE,
  DEFAULT_MELEE_REACH,
  meleeTarget,
  meleeTargetBeforeBlock,
  type MeleeAttackRequest,
  type MeleeTargetInputFailure,
  type MeleeAttackResult as ResolvedMeleeAttackResult,
} from '../domain/interactions/melee-attack.js'
import { DEFAULT_BLOCK_REACH, type BlockReach } from '../domain/interactions/block-reach.js'
import {
  enderPearlDisplacement,
  shouldSpawnEndermite,
  ENDER_PEARL_DAMAGE,
  ENDER_PEARL_DEATH_CAUSE,
  type EnderPearlDisplacement,
} from '../domain/interactions/throw-ender-pearl.js'
import {
  useFlintAndSteel,
  type IgnitionOutcome,
  type IgnitionItemType,
} from '../domain/interactions/use-flint-and-steel.js'
import {
  useBucket,
  type BucketItemType,
  type BucketUseOutcome,
} from '../domain/interactions/use-bucket.js'
import {
  advanceFishing,
  cancelFishing,
  castFishing,
  reelFishing,
  type FishingEnvironment,
} from '../domain/interactions/fishing.js'
import {
  advanceWeather,
  INITIAL_WEATHER,
  LOWEST_WEATHER_ROLLS,
  weatherExpires,
  WEATHER_TRANSITION_ROLLS,
  type WeatherInputFailure,
  type WeatherState,
} from '../domain/weather.js'
import {
  advanceWeatherGameplay,
  makeWeatherGameplayState,
  type WeatherGameplayEvent,
  type WeatherGameplayInput,
  type WeatherGameplayState,
} from '../domain/weather-gameplay.js'
import {
  makeEnderDragonEncounterRuntime,
  makeReplicatedEnderDragonEncounterRuntime,
  type EnderDragonEncounterStageApi,
} from './ender-dragon-encounter-stage.js'
import { GAMEPLAY_STAGE_IDS, UPSTREAM_STAGE_IDS } from './stage-ids.js'
import { advanceVehicles, type VehicleFrameEnvironment } from '../domain/vehicle/vehicle-frame.js'
import type { VehicleMotionFailure } from '../domain/vehicle/vehicle-motion.js'

const makeMobExperienceRoll = Brand.nominal<MobExperienceRoll>()
const NO_MOB_EXPERIENCE: ReadonlyArray<never> = []
const SLAIN_WITHOUT_LOOTING: MobKill = { _tag: 'Slain', lootingLevel: EnchantmentLevel(0) }

const hasRecentPlayerCredit = (casualty: MobCasualty): boolean =>
  casualty.killCredit === 'player-triggered-tnt' ||
  (
    (casualty.killCredit === 'player' || casualty.killCredit === 'tamed-wolf') &&
    casualty.lastHitTick !== undefined &&
    casualty.deathTick !== undefined &&
    casualty.deathTick >= casualty.lastHitTick &&
    casualty.deathTick - casualty.lastHitTick <= MOB_EXPERIENCE_CREDIT_WINDOW_TICKS
  )

const experienceContextOfCasualty = (casualty: MobCasualty) => ({
  ...(casualty.age === undefined ? {} : { age: casualty.age }),
  ...(casualty.size === undefined ? {} : { size: casualty.size }),
  ...(casualty.undroppedEquipmentCount === undefined
    ? {}
    : { undroppedEquipmentCount: casualty.undroppedEquipmentCount }),
  ...(casualty.equipmentXpRolls === undefined
    ? {}
    : { equipmentRolls: casualty.equipmentXpRolls }),
  ...(casualty.firstDragonDeath === undefined
    ? {}
    : { firstDragonDeath: casualty.firstDragonDeath }),
})

/** Draw variable experience rolls from the frame seed after the loot rolls. */
type CasualtyExperienceRoll =
  | Readonly<{
      readonly _tag: 'Resolved'
      readonly experience: ReadonlyArray<MobExperienceEvent>
      readonly seed: number
    }>
  | Readonly<{
      readonly _tag: 'Unsupported'
      readonly experience: ReadonlyArray<MobExperienceEvent>
      readonly seed: number
      readonly issues: ReadonlyArray<{ readonly _tag: 'UnknownMobKind'; readonly kind: EntityKind }>
    }>

const rollCasualtyExperience = (
  casualties: ReadonlyArray<MobCasualty>,
  seed: number,
): Result.Result<CasualtyExperienceRoll, FrameRollFailure> => Result.gen(function* () {
  if (casualties.length === 0) {
    return { _tag: 'Resolved', experience: NO_MOB_EXPERIENCE, seed }
  }

  let current = seed
  const experience: Array<MobExperienceEvent> = []
  const issues: Array<{ readonly _tag: 'UnknownMobKind'; readonly kind: EntityKind }> = []
  for (const casualty of casualties) {
    const result = mobExperienceRuleOfKind(casualty.kind)
    if (Result.isFailure(result)) {
      issues.push(result.failure)
      continue
    }
    const rule = result.success
    if (rule.playerKillRequired !== false && !hasRecentPlayerCredit(casualty)) continue

    const context = experienceContextOfCasualty(casualty)
    const baseContext = { ...context, undroppedEquipmentCount: 0, equipmentRolls: [] }
    const variableBase = mobXpReward(SLAIN_WITHOUT_LOOTING, rule, 0, baseContext) !==
      mobXpReward(SLAIN_WITHOUT_LOOTING, rule, 0.999, baseContext)
    const baseRollCount = casualty.experienceRoll === undefined && variableBase ? 1 : 0
    const existingEquipmentRolls = casualty.equipmentXpRolls ?? []
    const equipmentBonus = rule.equipmentBonus
    const equipmentCount = equipmentBonus === undefined
      ? 0
      : Math.max(0, Math.floor(casualty.undroppedEquipmentCount ?? 0))
    const equipmentRollCount = equipmentBonus !== undefined && equipmentBonus.min < equipmentBonus.max
      ? Math.max(0, equipmentCount - existingEquipmentRolls.length)
      : 0
    const batch = yield* drawRolls(current, baseRollCount + equipmentRollCount)
    current = batch.seed

    let cursor = 0
    let experienceRoll = casualty.experienceRoll
    if (experienceRoll === undefined && baseRollCount > 0) {
      const roll = yield* rollAt(batch, cursor++)
      experienceRoll = makeMobExperienceRoll(roll)
    }
    const equipmentXpRolls = [...existingEquipmentRolls]
    for (let index = 0; index < equipmentRollCount; index += 1) {
      const roll = yield* rollAt(batch, cursor++)
      equipmentXpRolls.push(makeMobExperienceRoll(roll))
    }

    const rolledCasualty = {
      ...casualty,
      ...(experienceRoll === undefined ? {} : { experienceRoll }),
      ...(equipmentXpRolls.length === 0 ? {} : { equipmentXpRolls }),
    }
    const amount = mobXpReward(
      SLAIN_WITHOUT_LOOTING,
      rule,
      rolledCasualty.experienceRoll ?? 0,
      experienceContextOfCasualty(rolledCasualty),
    )
    if (amount > 0) {
      experience.push({
        source: casualty.id,
        kind: casualty.kind,
        at: casualty.at,
        ...(casualty.dimension === undefined ? {} : { dimension: casualty.dimension }),
        amount,
      })
    }
  }
  return issues.length === 0
    ? { _tag: 'Resolved', experience, seed: current }
    : { _tag: 'Unsupported', experience, seed: current, issues }
})

/**
 * Historically a lift from `domain/chunk-store-port.ts`'s local, unbranded
 * `BlockPosition` into kernel's branded one, for the coordinate-vocabulary
 * calls below. Now that the mirror is deleted and `BlockPosition` throughout
 * this file IS kernel's branded type, the lift is the identity — kept as a
 * named function rather than removed, so the ~20 call sites below need no
 * change.
 */
const toKernelPosition = (position: BlockPosition): BlockPosition => position

// Stage algorithms use plain numbers; kernel requires each coordinate to pass BlockAxis validation.
const blockPosition = (x: number, y: number, z: number): BlockPosition =>
  kernelBlockPosition(BlockAxis(x + 0), BlockAxis(y + 0), BlockAxis(z + 0))

export const blockPositionForKey = (
  key: BlockPositionKey,
): ReturnType<typeof blockPositionOfKey> => blockPositionOfKey(key)

export const resolveArmoredPlayerDamages = (
  inventory: InventoryServiceApi,
  damages: ReadonlyArray<PlayerDamageEvent>,
): Effect.Effect<ReadonlyArray<PlayerDamageEvent>, 'invalid-damage' | 'invalid-armor'> =>
  Effect.forEach(damages, (event) =>
    Effect.gen(function* () {
      if (event.damage.amount === 0) return event
      const resolved = yield* Effect.fromResult(prepareArmorHit(yield* inventory.equipmentSnapshot, event.damage))
      yield* Effect.forEach(resolved.wornSlots, (slot) =>
        inventory.damageAt({ _tag: 'Equipment', slot }, resolved.durabilityWear),
      )
      return { ...event, damage: resolved.damage }
    }),
  )

type PreparedFirePlayerDamage = Readonly<{
  readonly damages: ReadonlyArray<PlayerDamageEvent>
  readonly changes: ReadonlyArray<ReplicatedOwnerCandidate>
  readonly seed: number
}>

type FirePlayerDamagePreparationFailure =
  | Readonly<{
      _tag: 'OwnerSnapshotFailed'
      error: WorldCommitCoordinatorError | Schema.SchemaError
    }>
  | Readonly<{
      _tag: 'OwnerRevisionChanged'
      expectedRevision: WorldWriteBatch['expectedWorldRevision']
      observedRevision: WorldWriteBatch['expectedWorldRevision']
    }>
const prepareFirePlayerDamage = (
  coordinator: WorldCommitCoordinatorApi,
  ownerId: ReplicatedOwnerId,
  expectedRevision: WorldWriteBatch['expectedWorldRevision'],
  damages: ReadonlyArray<PlayerDamageEvent>,
  damageMultiplier: number,
  seed: number,
): Effect.Effect<Result.Result<PreparedFirePlayerDamage, FirePlayerDamagePreparationFailure>> => Effect.gen(function* () {
  const observed = yield* Effect.result(coordinator.snapshot(ownerId, PlayerStorageSnapshotSchema))
  if (Result.isFailure(observed)) {
    return Result.fail({ _tag: 'OwnerSnapshotFailed', error: observed.failure })
  }
  if (observed.success.revision !== expectedRevision) {
    return Result.fail({
      _tag: 'OwnerRevisionChanged',
      expectedRevision,
      observedRevision: observed.success.revision,
    })
  }

  let storage = observed.success.state
  let nextSeed = seed
  const resolvedDamages: PlayerDamageEvent[] = []
  for (const event of damages) {
    // Fire produces fixed positive damage, callers skip a zero damage multiplier, and the owner
    // snapshot validates equipment.
    const resolved = Result.getOrThrow(prepareArmorHit(storage.equipment, event.damage, damageMultiplier))
    resolvedDamages.push({ ...event, damage: resolved.damage })

    // Armour wear is a non-negative integer, and the frame seed is the literal default or an earlier roll result.
    const worn = Result.getOrThrow(
      damageArmorWithUnbreaking({ storage, seed: nextSeed }, resolved),
    )
    storage = worn.storage
    nextSeed = worn.seed
  }

  return Result.succeed({
    damages: resolvedDamages,
    seed: nextSeed,
    changes: Equal.equals(observed.success.state, storage)
      ? []
      : [{ ownerId, state: storage }],
  })
})

/**
 * How many gameplay ticks pass between two active lava ticks.
 *
 * Vanilla lava spreads several times more slowly than water. Provisional: the
 * shipped value comes out of the fluid preview, not out of a guess made here.
 */
export const LAVA_TICK_INTERVAL = 4

/** Normal hostile search interval, expressed in the domain's tick unit. */
export const HOSTILE_SPAWN_INTERVAL_TICKS: number = HOSTILE_SPAWN_SETTINGS.normal.intervalTicks

/** Compatibility value for callers that display the normal cadence in seconds. */
export const HOSTILE_SPAWN_INTERVAL_SECS: number = HOSTILE_SPAWN_INTERVAL_TICKS / 20

/** Passive search interval in stage passes until the host supplies service ticks. */
export const PASSIVE_SPAWN_INTERVAL_TICKS = 400

/** One initial/periodic animal batch is bounded to a small group. */
export const PASSIVE_SPAWN_BATCH_SIZE = 4

/** One hostile is tried per cadence interval. */
export const HOSTILE_SPAWN_BATCH_SIZE = 1

/** Shared empty list, so a frame that searches nothing allocates nothing. */
const NO_ATTEMPTS: ReadonlyArray<never> = []

/**
 * Frame-local scratch, and nothing else.
 *
 * Every `Ref` here fails the save-file test in the module header. Two of them
 * are QUEUES of work (disturbed columns, fluid cells still to evaluate) and one
 * is the tick counter that paces lava; losing all three on a reload costs
 * nothing but a frame of catch-up.
 *
 * The remaining two are a stand-in for services that are not published yet, and
 * they are the ones to watch:
 *
 *   - `pendingBreaks` is an INBOX. Input belongs to mc-render (plan.md §4.2's
 *     `input` slot) and reaches the rules as a request to act on a position.
 *     Nothing needs it after the frame that services it, so it is scratch by
 *     the save-file test — a save file records that a block is gone, never that
 *     a mouse button was down.
 *   - `pendingPlacements` is `pendingBreaks`' twin and arrived with
 *     `domain/interactions/place-block.ts`. It carries one more field than the
 *     break inbox — WHICH ITEM — and that field is the reason it is a second
 *     inbox rather than a tagged union inside the first: the held item is read
 *     from mc-sim's `InventoryService` by whoever fills the inbox, and a break
 *     request that had to carry an item field it never uses would invite one.
 *
 *   - Mining overflow is not frame state. Each successful break carries its
 *     source position through the inventory deposit, and only the remainder
 *     returned by `InventoryService.add` is spawned as a dropped-item entity at
 *     that position. The entity stage's pickup rule retries it on later frames.
 *
 *   - `consumedItems` is the OUTBOX POINTING THE OTHER WAY: one entry per block
 *     successfully placed, which is one item to take off the stack.
 *
 *     IT IS STILL AN OUTBOX ALTHOUGH THE SERVICE IS NOW IN HAND, and that is a
 *     deliberate stop rather than an oversight. `InventoryService.remove`
 *     answers with the number ACTUALLY TAKEN, so calling it here would mean
 *     asking to be charged for a block that is ALREADY IN THE WORLD:
 *     `placeBlock` has written the cell by the time this list is appended to,
 *     and a `remove` that came back `0` would leave the player a block they
 *     never had. Doing it correctly means consulting the inventory BEFORE the
 *     write — a placement rule that reads what the player is carrying — and
 *     that is a change to `domain/interactions/place-block.ts`'s contract, not
 *     a call added here. The mining direction has no such asymmetry, which is
 *     why it went first: `add` cannot fail, it can only report a remainder.
 *
 *     It was never folded into the mining list as a negative count either, and
 *     the reason survives: mc-sim's `InventoryService` has TWO verbs —
 *     `add(item, count)` and `remove(item, count)`
 *     (`mc-sim/application/inventory-service.ts:49,51`) — so a signed list would
 *     make the host decide which verb each entry means, from a convention this
 *     file invented. Two lists name the two calls.
 *
 *     IT CARRIES NO COUNT, because one placement consumes exactly one item and
 *     there is no rule in this repository that consumes two. A count field would
 *     be a number that is always 1, which is the kind of member kernel's
 *     `./block-definition` warns is the cheapest way to get a freeze wrong.
 *
 *   - `pendingItemUses` is an INBOX. Ignition retains `usedItems` as its legacy
 *     durability/consumption outbox, while every use also emits a correlated
 *     `itemUseResults` entry. Farming adds discriminated requests for tilling,
 *     planting, harvesting, and eating without changing the tagless ignition
 *     request shape.
 *
 *     The ignition member remains `pendingPlacements`' twin down to its shape:
 *     a cell and the item in hand. Farming members carry only the host-owned
 *     facts their rule needs; crop age remains in mc-sim rather than this frame
 *     state.
 *
 *     The outbox is NOT `consumedItems`, and that distinction is the one worth
 *     stating: a placement takes the item off the stack, while lighting a portal
 *     DAMAGES a flint and steel by one point and consumes a fire charge whole.
 *     Those are two different `InventoryService` verbs — `damageSlot` against
 *     `remove` (`use-flint-and-steel.ts`) — and a host draining one merged list
 *     could not tell which to call. It stays an outbox for `consumedItems`'
 *     reason and one of its own: mc-sim's published api has no `damageSlot` at
 *     all, so half of this list has no method to become a call to.
 *
 * The inboxes disappear when their service exists: they become mc-render's input
 * events. The outboxes become calls inside the interactions stage. None of them
 * grows a query, a lookup or a second reader in the meantime.
 *
 * FOUR MORE ARRIVED WITH THE MOB WIRING, and each is one of the same two shapes.
 *
 *   - `targetPosition` is a compatibility inbox retained for hosts that still
 *     write or inspect it. Gameplay stages never consume it: player position is
 *     authoritative in mc-sim and is read from `PlayerService.pose` after the
 *     simulation physics stage has completed.
 *
 *   - `spawnAttempts` is an INBOX of candidate cells. It used to be the ONLY way
 *     a candidate could arrive, because 「the SEARCH that produces them is not
 *     here and cannot be」. The search is here now
 *     (`domain/entities/mob-spawn-search.ts`), and the inbox stays: a host, a
 *     preview or a test may still offer a cell directly, exactly as
 *     `pendingBreaks` lets one offer a break. What changed is that an empty
 *     inbox no longer means no spawns.
 *
 *   - `timeOfDay` is the matching compatibility inbox. Gameplay stages never
 *     consume it: hostile-spawn decisions read `TimeService.timeOfDay`, whose
 *     value has already been advanced by mc-sim's time stage in the same frame.
 *
 *   - `mobDrops` is an OUTBOX because mob death and dropped-item spawning are
 *     separate frame seams. Mining overflow does not use it: its source cell is
 *     known in the interactions stage and is spawned directly.
 *
 *   - `rollSeed` is neither. It is the frame's source of randomness, and
 *     `domain/frame-rolls.ts` is a whole file about why it is a seed here rather
 *     than a `Math.random()` in the rules, an `Effect.Random` in `run`'s context,
 *     or a generator on mc-sim's entity.
 *
 * THREE MORE ARRIVED WITH PLACEMENT, LOOT AND WEATHER, and two of the three are
 * the shapes above with nothing new to argue.
 *
 *   - `heldTool` is an INBOX and `timeOfDay`'s twin in every respect. What the
 *     player is swinging is mc-sim's `InventoryService` — the selected hotbar
 *     slot and its enchantments — and this Ref does not advance, answers no
 *     question, is overwritten rather than accumulated, and is read within the
 *     frame that wrote it. It exists because without it kernel's tool gate is
 *     unreachable: every swing would be bare-handed, and the whole
 *     `harvestTool` column would be a table nothing consults.
 *
 *     IT DEFAULTS TO BARE HANDS, which is the RESTRICTIVE direction and the
 *     opposite of `timeOfDay`'s choice. The reasoning is the same and the answer
 *     differs because the failure looks different: a host that forgets to write
 *     the hour gets a world that spawns mobs, visible in the first minute,
 *     whereas a host that forgets to write the tool and got `diamond` would get
 *     a world where a wooden pickaxe is never needed — invisible, and it makes
 *     the gate look implemented when nothing is testing it.
 *
 *   - `weather` is an INBOX and `weatherAdvanced` is its OUTBOX, and this PAIR is
 *     the one new shape. `domain/weather.ts`'s header argues it at length and the
 *     short version is that weather fails the save-file test AND has no owner:
 *     mc-sim has a `TimeService` and no weather service at all, so a `Ref` here
 *     would not be a duplicate of somebody's state, it would be the FIRST copy of
 *     it, in the repository plan.md §2.3-1 says holds no state. A duplicate
 *     announces itself the day the two disagree; a sole owner in the wrong
 *     repository never does.
 *
 *     So the stage READS this frame's weather and WRITES what it should become,
 *     and the host does the round trip — exactly what a host already does for
 *     `minedItems`, which is why this needed no new machinery. Neither Ref
 *     advances by itself: nothing in this file writes `weather`, and
 *     `weatherAdvanced` is overwritten rather than accumulated because a
 *     countdown's last value subsumes every earlier one.
 *
 * ---------------------------------------------------------------------------
 * ...and the inventory through mc-sim's `InventoryService`
 * ---------------------------------------------------------------------------
 *
 * THE THIRD SERVICE, acquired in `makeGameplayStages` beside the other two and
 * for the same reason. The service now comes directly from mc-sim, and it closes
 * plan.md §2.3-1's worked example — 「mining a block puts an item in your
 * inventory」 — which was the last of this repository's three verbs whose
 * effect stopped at a `Ref`.
 *
 * Note what it did NOT add: an inventory. Nothing in `GameplayFrameState` holds
 * a slot, a count or an item the player owns, and `test/stage-registration.test.ts`
 * asserts that there is no key called `inventory`. The stage ASKS; mc-sim
 * answers and remembers.
 */
export type BlockBreakRequestContext = Readonly<{
  /** Dimension captured when the mining action is requested. */
  readonly dimension: Dimension
  /** Exact storage slot captured when the mining action is requested. */
  readonly toolLocation: StorageLocation | undefined
}>

export type BlockMiningAttempt = Readonly<{
  readonly position: BlockPosition
  readonly dimension: Dimension
  readonly toolLocation?: StorageLocation
}>

type PendingBlockBreakRequest = {
  readonly requestId: number
  readonly publicQueueIndex: number
  readonly positionKey: BlockPositionKey
  readonly lootContext: BlockLootContext | undefined
  readonly dimension: Dimension | undefined
  readonly toolLocation: StorageLocation | undefined
}

type PendingBlockBreakRequestState = {
  readonly nextRequestId: number
  readonly requests: ReadonlyArray<PendingBlockBreakRequest>
}

type PendingBlockBreakRequestQueue = {
  readonly state: Ref.Ref<PendingBlockBreakRequestState>
  readonly mutex: Semaphore.Semaphore
}

type FluidRuntimeState = {
  readonly frontier: ReadonlyArray<FluidWorkItem>
  readonly updates: ReadonlyArray<FluidWorkItem>
}

const makeFluidStateRef = (
  state: Ref.Ref<FluidRuntimeState>,
  field: 'frontier' | 'updates',
): Ref.Ref<ReadonlyArray<FluidWorkItem>> => {
  const ref = Ref.makeUnsafe(state.ref.current[field])
  // `Ref.makeUnsafe` supplies the Effect 4 identity and variance witness. The
  // accessor keeps both projections backed by the same runtime state.
  // The factory keeps state and field in a closure rather than parameter
  // properties, which would emit assignments under `erasableSyntaxOnly`.
  Object.defineProperty(ref.ref, 'current', {
    configurable: true,
    enumerable: true,
    get: () => state.ref.current[field],
    set: (value: ReadonlyArray<FluidWorkItem>) => {
      state.ref.current = { ...state.ref.current, [field]: value }
    },
  })
  return ref
}

const fluidRuntimeStates = new WeakMap<
  Ref.Ref<ReadonlyArray<FluidWorkItem>>,
  Ref.Ref<FluidRuntimeState>
>()

const fluidRuntimeSemaphores = new WeakMap<
  Ref.Ref<ReadonlyArray<FluidWorkItem>>,
  Semaphore.Semaphore
>()

/**
 * The block that the portal step read at the player's feet in this frame.
 *
 * The fire step asks about the same cell later in the frame, so it takes this
 * reading and does not read the store a second time.
 */
type PlayerCellReading = Readonly<{ dimension: Dimension; cell: BlockPosition; reading: BlockReading }>
const playerCellReadings = new WeakMap<GameplayFrameState, PlayerCellReading>()

const fireTickAccumulators = new WeakMap<Ref.Ref<FireLifecycleState>, Ref.Ref<number>>()

const fireTickAccumulatorFor = (
  fireLifecycle: Ref.Ref<FireLifecycleState>,
): Effect.Effect<Ref.Ref<number>> => {
  const accumulator = fireTickAccumulators.get(fireLifecycle)
  if (accumulator === undefined) {
    return Effect.die(new Error('fire lifecycle is not owned by a gameplay frame state'))
  }
  return Effect.succeed(accumulator)
}

const fluidRuntimeStateFor = (
  frontier: Ref.Ref<ReadonlyArray<FluidWorkItem>>,
): Effect.Effect<Ref.Ref<FluidRuntimeState>> => {
  const state = fluidRuntimeStates.get(frontier)
  if (state === undefined) {
    return Effect.die(new Error('fluid frontier is not owned by a gameplay frame state'))
  }
  return Effect.succeed(state)
}

const fluidRuntimeSemaphoreFor = (
  frontier: Ref.Ref<ReadonlyArray<FluidWorkItem>>,
): Effect.Effect<Semaphore.Semaphore> => {
  const semaphore = fluidRuntimeSemaphores.get(frontier)
  /* v8 ignore start -- `fluidRuntimeStates` and `fluidRuntimeSemaphores` are
   * populated together, in the same synchronous step of `makeGameplayFrameState`
   * (see below), for every `fluidFrontier` ref that exists. The one call site
   * that reaches this function — the fluids stage's `run` — always calls
   * `fluidRuntimeStateFor` on the same ref FIRST, and that dies before this
   * function is ever reached whenever the ref is foreign. Test coverage of the
   * "foreign ref" case lives on `fluidRuntimeStateFor`, in
   * `test/stage-registration.test.ts`; there is no path that reaches this guard
   * with it unregistered while `fluidRuntimeStateFor`'s twin registration is not
   * also missing. */
  if (semaphore === undefined) {
    return Effect.die(new Error('fluid frontier is not owned by a gameplay frame state'))
  }
  /* v8 ignore stop */
  return Effect.succeed(semaphore)
}

/** Narrow decoded fluid work positions to values accepted by kernel's BlockAxis. */
const validFluidPosition = (
  position: { readonly x: number; readonly y: number; readonly z: number },
): position is BlockPosition =>
  Number.isSafeInteger(position.x) &&
  Number.isSafeInteger(position.y) &&
  Number.isSafeInteger(position.z)

/** Read one cell as `kind` sees it. A failed read is recorded and yields nothing. */
const fluidProbeAt = (
  state: GameplayFrameState,
  store: ChunkStoreApi,
  position: BlockPosition,
  kind: FluidKind,
): Effect.Effect<FluidProbe | undefined> =>
  Effect.gen(function* () {
    const key = blockPositionKeyOf(toKernelPosition(position))
    const reading = yield* store.getBlock(position)
    if (reading._tag === 'ChunkNotLoaded') return { key, state: 'unloaded' } satisfies FluidProbe
    if (reading._tag === 'OutOfWorld') return { key, state: 'out-of-world' } satisfies FluidProbe

    const block = entityWorldBlockTypeAt(position, reading.block)
    if (Result.isFailure(block)) {
      yield* recordGameplayEntityWorldDataFault(state, 'Fluid', block.failure)
      return undefined
    }
    if (block.success === 'air') return { key, state: 'air' } satisfies FluidProbe
    if (block.success !== 'water' && block.success !== 'lava') {
      // The type lookup above already proved the id is registered.
      return Result.getOrThrow(capabilityOfBlockId(reading.block, 'brokenByWaterFlow'))
        ? { key, state: 'washable', block: reading.block } satisfies FluidProbe
        : { key, state: 'blocked' } satisfies FluidProbe
    }

    const stateful = yield* Effect.result(store.getBlockWithState(position))
    if (Result.isFailure(stateful)) {
      yield* recordGameplayEntityStageFault(state, {
        _tag: 'WorldDataFailure', source: 'Fluid', operation: 'ReadBlockState', position, reason: stateful.failure,
      })
      return undefined
    }
    if (stateful.success._tag !== 'Block') return { key, state: 'unloaded' } satisfies FluidProbe
    return {
      key,
      state: block.success === kind ? 'same-fluid' : 'opposite-fluid',
      level: fluidLevelOf(stateful.success.state),
    } satisfies FluidProbe
  })

type GameplayBlockWriteBatchFailure = Readonly<{
  _tag: 'InvalidGameplayBlockWriteBatch'
  error: Schema.SchemaError
}>

type GameplayBlockCommitResult = Result.Result<
  ReplicatedWorldDelta<ReplicatedOwnerChange>,
  WorldCommitCoordinatorError | GameplayBlockWriteBatchFailure
>

const commitBlockEdits: (
  context: Readonly<{
    coordinator: WorldCommitCoordinatorApi
    dimension: Dimension
    changes: ReadonlyArray<ReplicatedOwnerCandidate>
  }>,
  expectedRevision: WorldWriteBatch['expectedWorldRevision'],
  expectedDimensionRevision: WorldWriteBatch['expectedDimensionRevision'],
  edits: ReadonlyArray<Readonly<{ position: FirePosition; block: BlockId }>>,
) => Effect.Effect<GameplayBlockCommitResult> = (
  context,
  expectedRevision,
  expectedDimensionRevision,
  edits,
) => Effect.gen(function* () {
    const blockWrite = yield* Effect.result(Schema.decodeUnknownEffect(WorldWriteBatchSchema)({
      world: context.coordinator.worldId,
      expectedWorldRevision: expectedRevision,
      dimension: context.dimension,
      expectedDimensionRevision,
      edits,
    }))
    if (Result.isFailure(blockWrite)) {
      return Result.fail({ _tag: 'InvalidGameplayBlockWriteBatch', error: blockWrite.failure })
    }
    return yield* Effect.result(context.coordinator.commit({
      expectedRevision,
      expectedDimensions: [{ dimension: context.dimension, expectedRevision: expectedDimensionRevision }],
      changes: context.changes,
      blockWrite: blockWrite.success,
    }))
  })

type FluidPropagationContext = Readonly<{
  coordinator: WorldCommitCoordinatorApi
  dimension: Dimension
  cropOwnerId: ReplicatedOwnerId | undefined
  droppedItemsOwnerId: ReplicatedOwnerId | undefined
}>

type WashedCell = Readonly<{ position: BlockPosition; block: BlockId }>

/**
 * What a flow leaves behind when it breaks `washed`: water drops their items and
 * lava destroys them. Either way a broken crop's growth record goes with it.
 */
const planWashedCells = (
  state: GameplayFrameState,
  context: FluidPropagationContext,
  kind: FluidKind,
  washed: ReadonlyArray<WashedCell>,
) => Effect.gen(function* () {
  let seed = yield* Ref.get(state.rollSeed)
  const changes: Array<ReplicatedOwnerCandidate> = []
  if (washed.length === 0) return { changes, seed }

  const crops = context.cropOwnerId === undefined
    ? []
    : (yield* context.coordinator.snapshot(context.cropOwnerId, CropSnapshotSchema)).state.crops
  const cropByKey = new Map(crops
    .filter((crop) => crop.dimension === context.dimension)
    .map((crop) => [blockPositionKeyOf(toKernelPosition(crop.position)), crop]))
  const broken = new Set<(typeof crops)[number]>()
  const drops: Array<DroppedItemSpawn> = []
  const eligibleFromFrame = (yield* Ref.get(state.tickCount)) + DROPPED_ITEM_PICKUP_DELAY_TICKS
  for (const { position, block } of washed) {
    const crop = cropByKey.get(blockPositionKeyOf(toKernelPosition(position)))
    if (crop !== undefined) broken.add(crop)
    if (kind === 'lava') continue
    // The frame seed and the loot-roll count are internal validated values.
    const batch = Result.getOrThrow(drawRolls(seed, BLOCK_LOOT_ROLLS))
    seed = batch.seed
    const items = crop === undefined
      ? Result.getOrThrow(blockLoot(block, NO_TOOL, batch.rolls))
      : cropDrops(crop.crop, isMatureCrop(crop), Result.getOrThrow(rollAt(batch, 0))).drops
    drops.push(...items.map(({ item, count }) => ({
      item,
      count,
      at: {
        x: PositionAxis(position.x + 0.5),
        y: PositionAxis(position.y + 0.5),
        z: PositionAxis(position.z + 0.5),
      },
      dimension: context.dimension,
      eligibleFromFrame,
    })))
  }
  if (context.cropOwnerId !== undefined && broken.size > 0) {
    changes.push({ ownerId: context.cropOwnerId, state: { crops: crops.filter((crop) => !broken.has(crop)) } })
  }
  if (drops.length === 0) return { changes, seed }
  if (context.droppedItemsOwnerId === undefined) {
    yield* recordGameplayUnsupportedOperation(state, {
      _tag: 'Unsupported', action: 'WashBlock', reason: 'OwnerRegistrationUnavailable',
    })
    return { changes, seed }
  }
  const dropped = yield* context.coordinator.snapshot(context.droppedItemsOwnerId, DroppedItemOwnerSnapshotSchema)
  changes.push({
    ownerId: context.droppedItemsOwnerId,
    state: yield* Effect.fromResult(appendDroppedItemSpawns(dropped.state, drops, dropped.revision)),
  })
  return { changes, seed }
})

const runFluidPropagation = (
  state: GameplayFrameState,
  store: ChunkStoreApi,
  runtime: Ref.Ref<FluidRuntimeState>,
  work: ReadonlyArray<FluidWorkItem>,
  context: FluidPropagationContext,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    let generated: ReadonlyArray<FluidWorkItem> = []

    const enqueue = (item: FluidWorkItem): void => {
      generated = enqueueFluidDisturbance(generated, item)
    }
    // A cell that stopped holding `kind` may have fed the flows below and beside
    // it. Sources are never woken: that would refill a collected lake cell.
    const wakeFlows = (position: BlockPosition, kind: FluidKind) =>
      Effect.gen(function* () {
        // Every caller passes an evaluated cell or one of its probed neighbours.
        const cell = toKernelPosition(position)
        for (const neighbour of [
          Result.getOrThrow(adjacentBlockPosition(cell, 'down')),
          ...Result.getOrThrow(horizontalBlockNeighbours(cell)),
        ]) {
          const probe = yield* fluidProbeAt(state, store, neighbour, kind)
          // An unloaded neighbour may hold a flow, so it is revisited rather than skipped.
          if (probe?.state === 'unloaded' || (probe?.state === 'same-fluid' && !isFluidSource(probe.level))) {
            enqueue({ key: probe.key, kind })
          }
        }
      })

    for (const item of work) {
      // Legacy callers have historically used opaque diagnostic keys. Decode
      // through the non-throwing API so malformed work is still recorded as
      // evaluated without turning an invalid position into world IO.
      const position: { readonly x: number; readonly y: number; readonly z: number } =
        decodeBlockPositionKey(item.key) ?? { x: Number.NaN, y: Number.NaN, z: Number.NaN }
      if (!validFluidPosition(position)) continue

      const expectedRevision = yield* context.coordinator.revision
      const expectedDimensionRevision = yield* context.coordinator.dimensionRevision(context.dimension)
      const retryCurrent = () => {
        const deferred = item.deferred ?? 0
        if (deferred < MAX_FLUID_DEFERRED_ATTEMPTS) {
          enqueue({ key: item.key, kind: item.kind, deferred: deferred + 1 })
        }
      }
      const current = yield* fluidProbeAt(state, store, position, item.kind)
      if (current === undefined) {
        retryCurrent()
        continue
      }
      const belowResult = adjacentBlockPosition(toKernelPosition(position), 'down')
      if (Result.isFailure(belowResult)) {
        yield* recordGameplayEntityStageFault(state, {
          _tag: 'FluidNeighbourPositionFault', cell: toKernelPosition(position), reason: belowResult.failure.reason,
        })
        retryCurrent()
        continue
      }
      const horizontalResult = horizontalBlockNeighbours(toKernelPosition(position))
      if (Result.isFailure(horizontalResult)) {
        yield* recordGameplayEntityStageFault(state, {
          _tag: 'FluidNeighbourPositionFault', cell: toKernelPosition(position), reason: horizontalResult.failure.reason,
        })
        retryCurrent()
        continue
      }
      const aboveResult = adjacentBlockPosition(toKernelPosition(position), 'up')
      if (Result.isFailure(aboveResult)) {
        yield* recordGameplayEntityStageFault(state, {
          _tag: 'FluidNeighbourPositionFault', cell: toKernelPosition(position), reason: aboveResult.failure.reason,
        })
        retryCurrent()
        continue
      }
      let aboveProbe: FluidProbe = { key: blockPositionKeyOf(toKernelPosition(aboveResult.success)), state: 'blocked' }
      let belowProbe: FluidProbe = { key: blockPositionKeyOf(toKernelPosition(belowResult.success)), state: 'blocked' }
      const horizontalProbes: Array<FluidProbe> = []

      if (current.state === 'same-fluid') {
        const above = yield* fluidProbeAt(state, store, aboveResult.success, item.kind)
        const below = yield* fluidProbeAt(state, store, belowResult.success, item.kind)
        for (const candidate of horizontalResult.success) {
          const probe = yield* fluidProbeAt(state, store, candidate, item.kind)
          if (probe !== undefined) horizontalProbes.push(probe)
        }
        if (above === undefined || below === undefined || horizontalProbes.length < horizontalResult.success.length) {
          retryCurrent()
          continue
        }
        aboveProbe = above
        belowProbe = below
      }

      const cell: FluidCell = {
        key: item.key,
        kind: item.kind,
        level: current.state === 'same-fluid' ? current.level : 0,
      }
      const transition = transitionFluidCell({
        cell,
        current,
        above: aboveProbe,
        below: belowProbe,
        horizontal: horizontalProbes,
        levelStep: fluidLevelStep(cell.kind, context.dimension),
        maximumHorizontalLevel: maximumFluidLevel(cell.kind, context.dimension),
      })
      let deferCurrent = transition.defer
      let currentReplaced = false
      const pending = new Map<string, {
        readonly change: Exclude<(typeof transition.changes)[number], { readonly _tag: 'ForgetFluid' }>
        readonly position: BlockPosition
        readonly block: BlockId
      }>()

      for (const change of transition.changes) {
        if (change._tag === 'ForgetFluid') {
          yield* wakeFlows(position, item.kind)
          continue
        }

        // Transitions retain only the validated current cell or adjacent probe keys.
        const changePosition = Result.getOrThrow(blockPositionOfKey(change._tag === 'PlaceFluid' ? change.cell.key : change.key))

        const block = change._tag === 'PlaceFluid'
          ? Option.getOrThrow(blockIdOf(change.cell.kind))
          : change._tag === 'RemoveFluid'
            ? AIR_BLOCK_ID
            : Option.getOrThrow(blockIdOf(change.block))
        const key = blockPositionKeyOf(toKernelPosition(changePosition))
        pending.set(key, { change, position: changePosition, block })
      }

      if (pending.size > 0) {
        const operations = [...pending.values()]
        const washed = [belowProbe, ...horizontalProbes].flatMap((probe): ReadonlyArray<WashedCell> => {
          const operation = pending.get(probe.key)
          return probe.state === 'washable' && operation !== undefined
            ? [{ position: operation.position, block: probe.block }]
            : []
        })
        const plan = yield* Effect.result(planWashedCells(state, context, cell.kind, washed))
        if (Result.isFailure(plan)) {
          yield* recordGameplayStageFailure(state, {
            _tag: 'Failed', operation: 'CandidateBuild', subject: 'Fluid', error: plan.failure,
          })
          retryCurrent()
          continue
        }
        const blockWrite: WorldWriteBatch = {
          world: context.coordinator.worldId,
          expectedWorldRevision: expectedRevision,
          dimension: Schema.decodeUnknownSync(DimensionIdSchema)(context.dimension),
          expectedDimensionRevision,
          edits: operations.map(({ change, position: operationPosition, block }) => ({
            position: operationPosition,
            block,
            ...(change._tag === 'PlaceFluid' ? { state: { level: change.cell.level } } : {}),
          })),
        }
        const committed = yield* Effect.result(context.coordinator.commit({
          expectedRevision,
          expectedDimensions: [{ dimension: context.dimension, expectedRevision: expectedDimensionRevision }],
          changes: plan.success.changes,
          blockWrite,
        }))
        if (Result.isFailure(committed)) {
          const tag = committed.failure._tag
          if (tag === 'WorldWriteChunkUnavailable' ||
            tag === 'WorldWriteStale' || tag === 'WorldRevisionConflict' ||
            tag === 'DimensionRevisionConflict' || tag === 'WorldCommitChunkStoreUnavailable') {
            deferCurrent = true
          } else {
            yield* recordGameplayStageFailure(state, {
              _tag: 'Failed', operation: 'WorldCommit', subject: 'Fluid', error: committed.failure,
            })
          }
        } else {
          yield* Ref.set(state.rollSeed, plan.success.seed)
          for (const { change, position: changed } of operations) {
            if (change._tag === 'PlaceFluid') {
              enqueue({ key: change.cell.key, kind: change.cell.kind })
              continue
            }
            if (change.key === item.key) currentReplaced = true
            // Only lava ever solidifies, whichever fluid was being evaluated.
            yield* wakeFlows(changed, change._tag === 'Solidify' ? 'lava' : item.kind)
          }
        }
      }

      const deferred = item.deferred ?? 0
      if (deferCurrent && deferred < MAX_FLUID_DEFERRED_ATTEMPTS && !currentReplaced) {
        enqueue({ key: item.key, kind: item.kind, deferred: deferred + 1 })
      }
    }

    yield* Ref.update(runtime, (current) => {
      let frontier = current.frontier
      for (const item of generated) frontier = enqueueFluidDisturbance(frontier, item)
      return {
        frontier,
        updates: [...current.updates, ...work],
      }
    })
  })

type GameplayEntityStageFaultKey = string & Brand.Brand<'GameplayEntityStageFaultKey'>
const gameplayEntityStageFaultKey = Brand.nominal<GameplayEntityStageFaultKey>()

export type GameplayFrameState = {
  readonly goalProgress: Ref.Ref<import('../domain/goal-catalog.js').GoalProgress>
  readonly goalFacts: Ref.Ref<ReadonlySet<import('./goal-progress-stage.js').GoalFact>>
  readonly enderDragonEncounter: EnderDragonEncounterStageApi
  readonly survivalHunger: SurvivalHungerRuntimeApi
  readonly operationFailures: Ref.Ref<ReadonlyArray<GameplayStageOperationFailure>>
  readonly entityStageFaults: Ref.Ref<Readonly<{
    pending: ReadonlyArray<EntityStageFault>
    seen: ReadonlySet<GameplayEntityStageFaultKey>
  }>>
  readonly pendingBreaks: Ref.Ref<ReadonlyArray<BlockPositionKey>>
  readonly pendingBlockMiningAttempt: Ref.Ref<BlockMiningAttempt | null>
  readonly miningProgress: Ref.Ref<MiningProgressState | null>
  readonly pendingPlacements: Ref.Ref<ReadonlyArray<PlacementRequest | BlockPlacementCommand>>
  readonly pendingBlockUses: Ref.Ref<ReadonlyArray<BlockUseRequest>>
  readonly pendingBlockStateRules: Ref.Ref<ReadonlyArray<PendingBlockStateRuleRequest>>
  readonly pendingItemUses: Ref.Ref<ReadonlyArray<ItemUseRequest>>
  readonly pendingBowShots: Ref.Ref<ReadonlyArray<BowShotRequest>>
  readonly pendingMeleeAttacks: Ref.Ref<ReadonlyArray<MeleeAttackRequest>>
  readonly nextTargetedMeleeRequestId: Ref.Ref<number>
  readonly pendingPearlThrows: Ref.Ref<ReadonlyArray<EnderPearlThrowRequest>>
  readonly pendingDroppedItemPickups: Ref.Ref<ReadonlyArray<DroppedItemPickupRequest>>
  readonly droppedItemPickupExecutions: Ref.Ref<ReadonlyArray<DroppedItemPickupExecution>>
  readonly droppedItemMotionEvents: Ref.Ref<ReadonlyArray<import('../domain/entities/dropped-item.js').DroppedItemMotionEvent>>
  readonly droppedItemMergeEvents: Ref.Ref<ReadonlyArray<import('../domain/entities/dropped-item-merge.js').DroppedItemMerge>>
  readonly pendingExperienceOrbAbsorptions: Ref.Ref<ReadonlyArray<ExperienceOrbAbsorptionContext>>
  readonly experienceOrbAbsorptionExecutions: Ref.Ref<ReadonlyArray<ExperienceOrbAbsorptionExecution>>
  readonly lastExperienceOrbPickupTick: Ref.Ref<SimulationTick | null>
  readonly unsupportedOperations: Ref.Ref<ReadonlyArray<GameplayUnsupportedOperation>>
  readonly pendingVillagerTrades: Ref.Ref<ReadonlyArray<VillagerTradeRequest>>
  readonly pendingStatusEffects: Ref.Ref<ReadonlyArray<ValidatedStatusEffectApplication>>
  readonly consumedItems: Ref.Ref<ReadonlyArray<PlaceableItemType>>
  readonly usedItems: Ref.Ref<ReadonlyArray<IgnitionItemType>>
  readonly blockUseResults: Ref.Ref<ReadonlyArray<BlockUseResult>>
  readonly blockStateRuleResults: Ref.Ref<ReadonlyArray<BlockStateRuleResult>>
  readonly itemUseResults: Ref.Ref<ReadonlyArray<ItemUseResult>>
  readonly bowShotResults: Ref.Ref<ReadonlyArray<BowShotResult>>
  readonly meleeAttackResults: Ref.Ref<ReadonlyArray<GameplayMeleeAttackResult>>
  readonly handledBowShotRequestIds: Ref.Ref<ReadonlySet<BowShotRequestId>>
  readonly pendingMobKnockbacks: Ref.Ref<ReadonlyArray<MobKnockback>>
  readonly enderPearlOutcomes: Ref.Ref<ReadonlyArray<EnderPearlOutcome>>
  readonly playerDamages: Ref.Ref<ReadonlyArray<PlayerDamageEvent>>
  readonly pendingShieldBlocking: Ref.Ref<ReadonlyArray<ShieldBlockingIntent>>
  readonly shieldBlocking: Ref.Ref<ShieldBlockingState | null>
  readonly useRaisedShield: Ref.Ref<boolean>
  readonly damageImmunity: Ref.Ref<DamageImmunityState | null>
  readonly playerHeals: Ref.Ref<ReadonlyArray<PlayerHealingEvent>>
  readonly playerMovementSpeedMultiplier: Ref.Ref<number>
  readonly playerStatusEffectModifiers: Ref.Ref<StatusEffectModifiers>
  readonly fireLifecycle: Ref.Ref<FireLifecycleState>
  readonly hostileContactCooldowns: Ref.Ref<ReadonlyMap<EntityId, SimulationTick>>
  readonly animalCourtship: Ref.Ref<Readonly<{ tick: SimulationTick | null; pairs: ReadonlyArray<import('../domain/mob/animal-courtship.js').Courtship> }>>
  readonly failedPathSearches: Ref.Ref<import('../domain/entities/mob-frame.js').FailedMobPathSearches>
  readonly meleeLastAttackTick: Ref.Ref<SimulationTick | null>
  readonly meleeTargetDamageStates: Ref.Ref<ReadonlyMap<EntityId, DamageImmunityState>>
  readonly playerDeathDrops: Ref.Ref<ReadonlyArray<PlayerDeathDropsEvent>>
  readonly mobDrops: Ref.Ref<ReadonlyArray<MobDropEvent>>
  readonly mobExperience: Ref.Ref<ReadonlyArray<MobExperienceEvent>>
  readonly villagerTradeResults: Ref.Ref<ReadonlyArray<VillagerTradeResult>>
  readonly spawnAttempts: Ref.Ref<ReadonlyArray<MobSpawnAttempt>>
  readonly targetPosition: Ref.Ref<Position | undefined>
  readonly timeOfDay: Ref.Ref<number>
  readonly heldTool: Ref.Ref<BlockLootContext>
  readonly selectedHotbarSlot: Ref.Ref<HeldInventorySlotIndex | undefined>
  readonly pendingUseHeld: Ref.Ref<ReadonlyArray<boolean>>
  readonly spyglassUse: Ref.Ref<SpyglassUseState>
  readonly spyglassSlot: Ref.Ref<HeldInventorySlotIndex | undefined>
  readonly weather: Ref.Ref<WeatherState>
  readonly weatherAdvanced: Ref.Ref<WeatherState | undefined>
  readonly weatherGameplayInput: Ref.Ref<WeatherGameplayInput>
  readonly weatherGameplay: Ref.Ref<WeatherGameplayState>
  readonly weatherGameplayEvents: Ref.Ref<ReadonlyArray<WeatherGameplayEvent>>
  /** Simulation tick of the last hostile search. */
  readonly lastHostileSpawnTick: Ref.Ref<SimulationTick>
  /** Simulation tick of the last fortress spawner round; undefined before the first. */
  readonly lastSpawnerTick: Ref.Ref<SimulationTick | undefined>
  /** Simulation tick of the last passive respawn search. */
  readonly lastPassiveSpawnTick: Ref.Ref<number>
  /** Initial chunk-generation-style animal batch has not yet run. */
  readonly passiveInitialSpawnPending: Ref.Ref<boolean>
  readonly rollSeed: Ref.Ref<number>
  readonly fallingBlocks: Ref.Ref<FallingBlockQueue>
  readonly fluidFrontier: Ref.Ref<ReadonlyArray<FluidWorkItem>>
  readonly fluidUpdates: Ref.Ref<ReadonlyArray<FluidWorkItem>>
  readonly tickCount: Ref.Ref<number>
  /** Destination-dimension portal snapshots supplied by the host. */
  readonly portalCandidates: Ref.Ref<ReadonlyMap<Dimension, ReadonlyArray<BlockPosition>>>
  /** Completed dimension crossings waiting for host-side world generation. */
  readonly portalTravels: Ref.Ref<ReadonlyArray<PortalTravelEvent>>
  /** Completed End crossings waiting for destination-world materialization. */
  readonly endPortalTravels: Ref.Ref<ReadonlyArray<EndPortalTravelEvent>>
  /**
   * How long the player has stood in a portal block, whether they have yet to
   * leave the one they arrived in, or how long until one may fire again.
   *
   * STATE, AND IT IS THIS REPOSITORY'S rather than mc-sim's, which is the
   * distinction `domain/portal-dwell.ts` draws: the four-second timer is a RULE
   * about when a transition fires, and it does not survive a save. The thing
   * that does survive — which dimension the player ended up in — is mc-sim's and
   * is reached through `PlayerServiceApi.setDimension`.
   */
  readonly portalDwell: Ref.Ref<PortalDwell>
}

type ShieldCooldownMap = ReadonlyMap<Schema.Schema.Type<typeof EntityIdSchema>, SimulationTick>
const shieldCooldowns = new WeakMap<Ref.Ref<ShieldBlockingState | null>, Ref.Ref<ShieldCooldownMap>>()

export const shieldCooldownsFor = (state: GameplayFrameState): Ref.Ref<ShieldCooldownMap> => shieldCooldowns.get(state.shieldBlocking)!

export const getShieldView = (state: GameplayFrameState, actor: Schema.Schema.Type<typeof EntityIdSchema>): Effect.Effect<Readonly<{
  raised: boolean
  blocking: boolean
  disabledRemainingTicks: ReturnType<typeof NonNegativeTickCount>
}>> =>
  Effect.gen(function* () {
    const raised = yield* Ref.get(state.shieldBlocking)
    const tick = yield* Ref.get(state.tickCount)
    const cooldowns = yield* Ref.get(shieldCooldownsFor(state))
    const disabledRemainingTicks = NonNegativeTickCount(Math.max(0, (cooldowns.get(actor) ?? tick) - tick))
    const isRaised = raised !== null && raised.actor === actor
    return {
      raised: isRaised,
      blocking: isRaised && disabledRemainingTicks === 0 && tick - raised.raisedAt >= SHIELD_BLOCKING_DELAY_TICKS,
      disabledRemainingTicks,
    }
  })

/** A completed crossing and the source context needed to apply its world changes. */
export type PortalTravelEvent = {
  readonly sourceDimension: Dimension
  readonly sourcePosition: BlockPosition
  readonly plan: PortalTravelPlan
}

export type VillagerTradeRequest = {
  readonly requestId: string
  readonly villagerId: string
  readonly offerId: string
}

export type VillagerTradeResult =
  | (VillagerTradeRequest & { readonly _tag: 'Traded' })
  | (VillagerTradeRequest & {
      readonly _tag: 'Rejected'
      readonly reason:
        | 'UnknownOffer'
        | 'OutOfStock'
        | 'InsufficientItems'
        | 'InventoryFull'
        | 'PlayerDead'
    })

const pendingBlockBreakRequests = new WeakMap<GameplayFrameState, PendingBlockBreakRequestQueue>()
const blockPlacementRuntimes = new WeakMap<GameplayFrameState, BlockPlacementRuntime>()

const breakRequestQueueFor = (state: GameplayFrameState): PendingBlockBreakRequestQueue => {
  const existing = pendingBlockBreakRequests.get(state)
  if (existing !== undefined) {
    return existing
  }

  // Compatibility for structurally-created frame states. WeakMap creation is
  // synchronous, so concurrent callers cannot observe two different queues.
  const created: PendingBlockBreakRequestQueue = {
    state: Ref.makeUnsafe<PendingBlockBreakRequestState>({ nextRequestId: 0, requests: [] }),
    mutex: Semaphore.makeUnsafe(1),
  }
  pendingBlockBreakRequests.set(state, created)
  return created
}

const blockPlacementRuntimeFor = (state: GameplayFrameState): BlockPlacementRuntime => {
  const existing = blockPlacementRuntimes.get(state)
  if (existing !== undefined) {
    return existing
  }

  const created: BlockPlacementRuntime = {
    state: Ref.makeUnsafe<BlockPlacementRuntimeState>({ handled: new Map(), results: [] }),
    mutex: Semaphore.makeUnsafe(1),
  }
  blockPlacementRuntimes.set(state, created)
  return created
}

/**
 * One request to put a block down.
 *
 * The position is a `BlockPositionKey` rather than a `BlockPosition` so that the
 * inbox matches `pendingBreaks` exactly — one encoding, one place
 * (kernel's `domain/coordinate-keys.ts`), and a host that can queue a break can queue
 * a placement the same way.
 *
 * `heldItem` is a `PlaceableItemType`, so "you cannot place a stick" is a type
 * error where the request is BUILT rather than a refusal where it is serviced.
 * The proof obligation is kernel's `isPlaceableItem` and it
 * belongs to whoever reads the hotbar, which is the same repository that would
 * have had to read it anyway.
 */
export type PlacementRequest = {
  readonly positionKey: BlockPositionKey
  readonly heldItem: PlaceableItemType
  readonly targeting?: Readonly<{
    facing: HorizontalBlockStateFacing
    hitFace: BlockFace
    hitY: StairHitHeight
    fluidRay?: true
    /** Set when the player looks more than 45 degrees up or down. */
    verticalLook?: 'up' | 'down'
  }>
}

export type PendingBlockStateRuleRequest = BlockStateRuleRequest & Readonly<{ dimension: Dimension }>

export type BlockPlacementRequestId = string

export type BlockPlacementMode = 'survival' | 'creative'

/** A correlated placement command. Omitted mode preserves survival semantics. */
export type BlockPlacementCommand = PlacementRequest & {
  readonly requestId: BlockPlacementRequestId
  readonly mode?: BlockPlacementMode
}

export type BlockPlacementCommandFailure = Readonly<{
  _tag: 'InvalidBlockPlacementCommand'
  field: 'requestId' | 'mode'
}>

export const validateBlockPlacementCommand = (
  command: unknown,
): Result.Result<BlockPlacementCommand, BlockPlacementCommandFailure> => {
  if (typeof command !== 'object' || command === null) {
    return Result.fail({ _tag: 'InvalidBlockPlacementCommand', field: 'requestId' })
  }
  const candidate = command as Record<string, unknown>
  if (!Object.hasOwn(candidate, 'requestId') || typeof candidate['requestId'] !== 'string') {
    return Result.fail({ _tag: 'InvalidBlockPlacementCommand', field: 'requestId' })
  }
  if (Object.hasOwn(candidate, 'mode') && candidate['mode'] !== 'survival' && candidate['mode'] !== 'creative') {
    return Result.fail({ _tag: 'InvalidBlockPlacementCommand', field: 'mode' })
  }
  return Result.succeed(candidate as BlockPlacementCommand)
}

export type BlockPlacementCommandOutcome =
  | PlaceOutcome
  | { readonly _tag: 'WorldDataFailed'; readonly reason: BlockStateCodecFailure | LightQueueUnderflowError }
  | { readonly _tag: 'InventoryUnavailable' }
  | { readonly _tag: 'InvalidPosition' }
  | { readonly _tag: 'RequestIdConflict' }
  | { readonly _tag: 'PlayerDead' }
  | { readonly _tag: 'StateRuleUnavailable' }
  | { readonly _tag: 'StateRuleTargetingUnavailable' }
  | { readonly _tag: 'StateRuleFailed'; readonly outcome: BlockStateRuleOutcome }
  | { readonly _tag: 'CommitFailed'; readonly error: WorldCommitCoordinatorError | Schema.SchemaError }
  | {
      readonly _tag: 'Unsupported'
      readonly reason: 'WorldCommitCoordinatorUnavailable' | 'OwnerRegistrationUnavailable'
    }

/** One drainable answer for a correlated placement command. */
export type BlockPlacementResult = {
  readonly requestId: BlockPlacementRequestId
  readonly success: boolean
  readonly consumed: boolean
  readonly replayed: boolean
  readonly outcome: BlockPlacementCommandOutcome
}

type NormalizedBlockPlacementCommand = PlacementRequest & {
  readonly requestId: BlockPlacementRequestId
  readonly mode: BlockPlacementMode
}

type HandledBlockPlacementCommand = {
  readonly command: NormalizedBlockPlacementCommand
  readonly result: BlockPlacementResult
}

type BlockPlacementRuntimeState = {
  readonly handled: ReadonlyMap<BlockPlacementRequestId, HandledBlockPlacementCommand>
  readonly results: ReadonlyArray<BlockPlacementResult>
}

type BlockPlacementRuntime = {
  readonly state: Ref.Ref<BlockPlacementRuntimeState>
  readonly mutex: Semaphore.Semaphore
}

/** Host-provided correlation key for one targeted block-use request. */
export type BlockUseRequestId = string

/** A request to use the block in a cell without transferring its state here. */
export type BlockUseRequest = {
  readonly requestId: BlockUseRequestId
  readonly positionKey: BlockPositionKey
}

/** The drainable answer that tells the host whether to toggle its lever state. */
export type BlockUseResult =
  | {
      readonly requestId: BlockUseRequestId
      readonly success: boolean
      readonly outcome: BlockUseOutcome
    }
  | {
      readonly requestId: BlockUseRequestId
      readonly success: false
      readonly outcome: 'PlayerDead'
    }
  | {
      readonly requestId: BlockUseRequestId
      readonly success: false
      readonly outcome: 'PlayerStateUnavailable'
    }

/**
 * One use of an igniting item on a cell.
 *
 * `PlacementRequest`'s twin, and deliberately identical in shape: the position
 * is a `BlockPositionKey` so that a host which can queue a break can queue a
 * placement and an item use the same way, through one encoding
 * (kernel's `domain/coordinate-keys.ts`).
 *
 * `heldItem` is an `IgnitionItemType`, so "you cannot light a portal with a
 * stick" is a type error where the request is BUILT rather than a refusal where
 * it is serviced. The proof obligation is
 * `domain/interactions/use-flint-and-steel.ts`'s `isIgnitionItem` and it belongs
 * to whoever reads the hotbar — the same division `PlacementRequest` makes with
 * `isPlaceableItem`.
 *
 * THE CELL IS THE ONE TO LIGHT, not the one that was clicked. `adjacentToHit`
 * turns a raycast hit and a face normal into the cell one step along the normal,
 * and that is mc-render's raycast and mc-sim's pose; every rule in this
 * repository is handed a cell.
 */
export type IgnitionItemUseRequest = {
  readonly requestId: ItemUseRequestId
  readonly positionKey: BlockPositionKey
  readonly heldItem: IgnitionItemType
}

/** Hoe names supplied by mc-kernel 0.2.4. Tilling behaviour is tier-independent. */
export const HOE_ITEM_TYPES = ['wooden_hoe', 'stone_hoe', 'iron_hoe', 'diamond_hoe'] as const
// Compile-time-only validation, kept off the declaration above: `HoeItemType`
// below reads `(typeof HOE_ITEM_TYPES)[number]` for its narrow 4-member union,
// and an explicit `: ReadonlyArray<ItemType>` annotation would widen it to
// `ItemType` instead.
HOE_ITEM_TYPES satisfies ReadonlyArray<ItemType>

export type HoeItemType = (typeof HOE_ITEM_TYPES)[number]

export const isHoeItem = (item: ItemType): item is HoeItemType =>
  (HOE_ITEM_TYPES as ReadonlyArray<ItemType>).includes(item)

export type FarmingItemUseRequest =
  | {
      readonly action: 'TillSoil'
      readonly requestId: ItemUseRequestId
      readonly positionKey: BlockPositionKey
      readonly heldItem: HoeItemType
    }
  | {
      readonly action: 'ApplyBoneMeal'
      readonly requestId: ItemUseRequestId
      readonly positionKey: BlockPositionKey
      readonly heldItem: 'bone_meal'
    }
  | {
      readonly action: 'PlantPotato'
      readonly requestId: ItemUseRequestId
      readonly positionKey: BlockPositionKey
      readonly heldItem: 'potato'
    }
  | {
      readonly action: 'PlantCrop'
      readonly requestId: ItemUseRequestId
      readonly positionKey: BlockPositionKey
      readonly heldItem: ItemType
    }
  | {
      readonly action: 'HarvestPotato'
      readonly requestId: ItemUseRequestId
      readonly positionKey: BlockPositionKey
      readonly roll: number
    }
  | {
      readonly action: 'EatFood'
      readonly requestId: ItemUseRequestId
      readonly heldItem: ItemType
      readonly vitals: FoodUseRequest['vitals']
      readonly effectRoll: number
      readonly slot: Extract<StorageLocation, { readonly _tag: 'Inventory' }>
    }

export type FurnaceItemUseRequest = {
  readonly action: 'AdvanceFurnace'
  readonly requestId: ItemUseRequestId
  readonly state: FurnaceState
  readonly deltaTimeSecs: number
}

export type BucketItemUseRequest = {
  readonly action: 'UseBucket'
  readonly requestId: ItemUseRequestId
  readonly positionKey: BlockPositionKey
  readonly heldItem: BucketItemType
  readonly activeDimension: Dimension
  readonly targetDimension: Dimension
}

export type FishingItemUseRequest =
  | {
      readonly action: 'CastFishing'
      readonly requestId: ItemUseRequestId
      readonly actor: EntityId
      readonly bobber: ProjectileId
      readonly tick: SimulationTick
      readonly dimension: Dimension
      readonly launch: ProjectileLaunch
      readonly profile: ProjectileProfile
      readonly rod: EquipmentItem | null
      readonly environment: FishingEnvironment
    }
  | {
      readonly action: 'AdvanceFishing'
      readonly requestId: ItemUseRequestId
      readonly actor: EntityId
      readonly elapsedTicks: Schema.Schema.Type<typeof FishingElapsedTicksSchema>
      readonly waitTicks: Schema.Schema.Type<typeof FishingWaitTicksSchema>
      readonly approachTicks: Schema.Schema.Type<typeof FishingApproachTicksSchema>
      readonly biteWindowTicks: Schema.Schema.Type<typeof FishingBiteWindowTicksSchema>
      readonly environment: Pick<FishingEnvironment, 'hasWater'>
    }
  | {
      readonly action: 'CancelFishing'
      readonly requestId: ItemUseRequestId
      readonly actor: EntityId
    }
  | {
      readonly action: 'ReelFishing'
      readonly requestId: ItemUseRequestId
      readonly actor: EntityId
      readonly toolLocation?: StorageLocation
    }

export type CollectBrewingBottleRequest = Readonly<{
  readonly action: 'CollectBrewingBottle'
  readonly requestId: ItemUseRequestId
  readonly actor: EntityId
  readonly tick: SimulationTick
  readonly address: BlockAddress
  readonly bottleIndex: number
}>

export type BrewingItemUseRequest =
  | Readonly<{ action: 'InsertBrewingFuel'; requestId: ItemUseRequestId }>
  | Readonly<{
      action: 'InsertBrewingBottle'
      requestId: ItemUseRequestId
      bottleIndex: number
      bottle: BrewingBottle
    }>
  | Readonly<{
      action: 'InsertBrewingIngredient'
      requestId: ItemUseRequestId
      ingredient: BrewingIngredient
    }>
  | Readonly<{
      action: 'DrinkPotion'
      requestId: ItemUseRequestId
      actor: EntityId
      tick: SimulationTick
      slotIndex: number
    }>

export const CollectBrewingBottleRequestSchema: Schema.ConstraintDecoder<CollectBrewingBottleRequest> = strictCodec(Schema.Struct({
  action: Schema.Literal('CollectBrewingBottle'),
  requestId: Schema.String,
  actor: EntityIdSchema,
  tick: SimulationTickSchema,
  address: BlockAddressSchema,
  bottleIndex: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 })),
}))

/** The stages' actor id for the single player. */
export const PLAYER_BLAST_ENTITY_ID: EntityId = EntityId('mx-gameplay:player-avatar')

/** Player storage index of the held stack; the host chooses the layout. */
export type HeldInventorySlotIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 27 | 28 | 29 | 30 | 31 | 32 | 33 | 34 | 35

export const HeldInventorySlotIndexSchema: Schema.Codec<HeldInventorySlotIndex, unknown> = Schema.declare((value): value is HeldInventorySlotIndex =>
  typeof value === 'number' && Number.isSafeInteger(value) &&
  ((value >= 0 && value < HOTBAR_SIZE) || (value >= HOTBAR_START && value < HOTBAR_START + HOTBAR_SIZE)))

type HotbarInventoryContext = InteractionInventoryContext & Readonly<{
  slotIndex: HeldInventorySlotIndex
}>

const HotbarInventoryContextSchema: Schema.ConstraintDecoder<HotbarInventoryContext> = strictCodec(Schema.Struct({
  mode: Schema.Literals(['survival', 'creative']),
  slotIndex: HeldInventorySlotIndexSchema,
}))

export { GameplayPickBlockTargetSchema }
export type { PickBlockTarget } from '../domain/interactions/pick-block-item.js'

export type DropSelectedItemRequest = Readonly<{
  action: 'DropSelectedItem'
  requestId: ItemUseRequestId
  amount: 'one' | 'stack'
  inventory: HotbarInventoryContext
}>

export type PickBlockRequest = Readonly<{
  action: 'PickBlock'
  requestId: ItemUseRequestId
  target: import('../domain/interactions/pick-block-item.js').PickBlockTarget
  inventory: HotbarInventoryContext
}>

export type DropSelectedItemResult =
  | Readonly<{
      action: 'DropSelectedItem'
      requestId: ItemUseRequestId
      success: true
      outcome: 'Dropped'
      count: StackCount
    }>
  | Readonly<{
      action: 'DropSelectedItem'
      requestId: ItemUseRequestId
      success: false
      failure: 'EmptySlot'
    }>

export type PickBlockResult =
  | Readonly<{
      action: 'PickBlock'
      requestId: ItemUseRequestId
      success: true
      outcome: 'Selected' | 'Swapped' | 'Created'
      selectedSlot: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8
    }>
  | Readonly<{
      action: 'PickBlock'
      requestId: ItemUseRequestId
      success: false
      failure: 'MissingItem' | 'NoItemForm'
    }>

export type HotbarItemUseResult = DropSelectedItemResult | PickBlockResult

export const GameplayDropSelectedItemResultSchema: Schema.ConstraintDecoder<DropSelectedItemResult> = strictCodec(Schema.Union([
  Schema.Struct({
    action: Schema.Literal('DropSelectedItem'),
    requestId: Schema.String,
    success: Schema.Literal(true),
    outcome: Schema.Literal('Dropped'),
    count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_STACK_COUNT })).pipe(Schema.brand('StackCount')),
  }),
  Schema.Struct({
    action: Schema.Literal('DropSelectedItem'),
    requestId: Schema.String,
    success: Schema.Literal(false),
    failure: Schema.Literal('EmptySlot'),
  }),
]))

export const GameplayPickBlockResultSchema: Schema.ConstraintDecoder<PickBlockResult> = strictCodec(Schema.Union([
  Schema.Struct({
    action: Schema.Literal('PickBlock'),
    requestId: Schema.String,
    success: Schema.Literal(true),
    outcome: Schema.Literals(['Selected', 'Swapped', 'Created']),
    selectedSlot: Schema.Literals([0, 1, 2, 3, 4, 5, 6, 7, 8]),
  }),
  Schema.Struct({
    action: Schema.Literal('PickBlock'),
    requestId: Schema.String,
    success: Schema.Literal(false),
    failure: Schema.Literals(['MissingItem', 'NoItemForm']),
  }),
]))

export const GameplayHotbarItemUseResultSchema: Schema.ConstraintDecoder<HotbarItemUseResult> = strictCodec(Schema.Union([
  GameplayDropSelectedItemResultSchema,
  GameplayPickBlockResultSchema,
]))

export type AnimalItemUseRequest = Readonly<{
  requestId: ItemUseRequestId
  target: EntityId
  inventory: HotbarInventoryContext
}> & (Readonly<{ action: 'FeedAnimal' }> | Readonly<{ action: 'ShearAnimal' }> | Readonly<{ action: 'MilkAnimal' }>)

export type AnimalItemUseResult = Readonly<{
  action: AnimalItemUseRequest['action']
  requestId: ItemUseRequestId
  success: boolean
  outcome: 'Fed' | 'Sheared' | 'Milked' | 'InvalidTarget' | 'InvalidItem' | 'InventoryFull' | 'Unavailable'
}>

export type ItemUseRequest =
  | MapItemUseRequest
  | AnimalItemUseRequest
  | DropSelectedItemRequest
  | PickBlockRequest
  | IgnitionItemUseRequest
  | FarmingItemUseRequest
  | FurnaceItemUseRequest
  | BucketItemUseRequest
  | FishingItemUseRequest
  | CollectBrewingBottleRequest
  | BrewingItemUseRequest

/** Host-provided correlation key for one item-use request. */
export type ItemUseRequestId = string

export type MapItemUseRequest = Readonly<{
  action: 'UseEmptyMap'
  requestId: ItemUseRequestId
  slotIndex: HeldInventorySlotIndex
  attempts: 0 | 1 | 2 | 3
}>

export type MapItemUseResult = Readonly<{
  action: 'UseEmptyMap'
  requestId: ItemUseRequestId
  success: boolean
  outcome: 'Created' | 'MissingItem' | 'InventoryFull' | 'Unavailable' | 'CommitFailed' | 'PlayerDead'
}>

/** The complete, drainable answer for one item-use request. */
export type IgnitionItemUseResult = {
  readonly requestId: ItemUseRequestId
  readonly heldItem: IgnitionItemType
  readonly success: boolean
  readonly outcome: IgnitionOutcome
}

export type ItemUseWorldReadRefusal = Readonly<{
  _tag: 'ChunkNotLoaded' | 'OutOfWorld'
  position: BlockPosition
}>

export type FarmingItemUseResult =
  | {
      readonly action: 'TillSoil'
      readonly requestId: ItemUseRequestId
      readonly heldItem: HoeItemType
      readonly success: boolean
      readonly durabilityDamage: 0 | 1
      readonly outcome: TillOutcome | GameplayStageItemUseWorldFailure | ItemUseWorldReadRefusal
    }
  | {
      readonly action: 'ApplyBoneMeal'
      readonly requestId: ItemUseRequestId
      readonly heldItem: 'bone_meal'
      readonly success: boolean
      readonly consumedCount: 0 | 1
      readonly outcome: BoneMealOutcome | GameplayStageItemUseWorldFailure | ItemUseWorldReadRefusal
    }
  | {
      readonly action: 'PlantPotato'
      readonly requestId: ItemUseRequestId
      readonly heldItem: 'potato'
      readonly success: boolean
      readonly consumedCount: 0 | 1
      readonly outcome: PlantOutcome | GameplayStageItemUseWorldFailure | ItemUseWorldReadRefusal
    }
  | {
      readonly action: 'PlantCrop'
      readonly requestId: ItemUseRequestId
      readonly heldItem: ItemType
      readonly success: boolean
      readonly consumedCount: 0 | 1
      readonly outcome: PlantOutcome | GameplayStageItemUseWorldFailure | ItemUseWorldReadRefusal
    }
  | {
      readonly action: 'HarvestPotato'
      readonly requestId: ItemUseRequestId
      readonly positionKey: BlockPositionKey
      readonly success: boolean
      readonly outcome: CropDropOutcome | GameplayStageItemUseWorldFailure | ItemUseWorldReadRefusal
    }
  | {
      readonly action: 'EatFood'
      readonly requestId: ItemUseRequestId
      readonly heldItem: ItemType
      readonly success: boolean
      readonly consumedCount: 0 | 1
      readonly outcome:
        | FoodUseOutcome
        | InvalidFoodItemId
        | { readonly _tag: 'missingItem' }
    }

export type FurnaceItemUseResult =
  | {
      readonly action: 'AdvanceFurnace'
      readonly requestId: ItemUseRequestId
      readonly success: boolean
      readonly plan: FurnaceAdvancePlan
    }
  | {
      readonly action: 'AdvanceFurnace'
      readonly requestId: ItemUseRequestId
      readonly success: false
      readonly failure: FurnaceFailure
    }

type SuccessfulBucketUseOutcome = Extract<BucketUseOutcome, { readonly _tag: 'Collected' | 'Placed' }>
type FailedBucketUseOutcome = Exclude<BucketUseOutcome, SuccessfulBucketUseOutcome>

export type BucketItemUseResult =
  | {
      readonly action: 'UseBucket'
      readonly requestId: ItemUseRequestId
      readonly heldItem: BucketItemType
      readonly success: true
      readonly outcome: SuccessfulBucketUseOutcome
    }
  | {
      readonly action: 'UseBucket'
      readonly requestId: ItemUseRequestId
      readonly heldItem: BucketItemType
      readonly success: false
      readonly outcome: FailedBucketUseOutcome
    }

/** Correlated owner-plan outcome; the owner snapshot is authoritative between frames. */
export type FishingItemUseResult =
  | { readonly action: 'CastFishing'; readonly requestId: ItemUseRequestId; readonly success: true; readonly outcome: undefined }
  | { readonly action: 'AdvanceFishing'; readonly requestId: ItemUseRequestId; readonly success: true; readonly outcome: FishingProgressOutcome }
  | { readonly action: 'CancelFishing'; readonly requestId: ItemUseRequestId; readonly success: true; readonly outcome: FishingCancelOutcome }
  | { readonly action: 'ReelFishing'; readonly requestId: ItemUseRequestId; readonly success: true; readonly outcome: FishingReelOutcome }
  | { readonly action: 'ReelFishing'; readonly requestId: ItemUseRequestId; readonly success: false; readonly failure: 'InvalidHeldItem' }

function strictCodec<A>(schema: Schema.ConstraintDecoder<A>): Schema.ConstraintDecoder<A> {
  return Schema.declareConstructor<A, unknown>()([schema], ([inner]) =>
    (input, _ast, options) => SchemaParser.decodeUnknownEffect(inner)(input, {
      ...options,
      onExcessProperty: 'error',
    }),
  )
}

export const GameplayBrewingItemUseRequestSchema: Schema.ConstraintDecoder<BrewingItemUseRequest> = strictCodec(Schema.Union([
  Schema.Struct({
    action: Schema.Literal('InsertBrewingFuel'),
    requestId: Schema.String,
  }),
  Schema.Struct({
    action: Schema.Literal('InsertBrewingBottle'),
    requestId: Schema.String,
    bottleIndex: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 })),
    bottle: Schema.Union([
      Schema.Literal('water_bottle'),
      Schema.Struct({ potion: Schema.Literals(POTION_TYPES) }),
    ]),
  }),
  Schema.Struct({
    action: Schema.Literal('InsertBrewingIngredient'),
    requestId: Schema.String,
    ingredient: Schema.Literals(BREWING_INGREDIENTS),
  }),
  Schema.Struct({
    action: Schema.Literal('DrinkPotion'),
    requestId: Schema.String,
    actor: EntityIdSchema,
    tick: SimulationTickSchema,
    slotIndex: PotionDrinkSlotIndexSchema,
  }),
]))

export type BrewingItemUseResult =
  | Readonly<{
      action: 'InsertBrewingFuel' | 'InsertBrewingBottle' | 'InsertBrewingIngredient'
      requestId: ItemUseRequestId
      success: true
      outcome: undefined
    }>
  | Readonly<{
      action: 'InsertBrewingFuel' | 'InsertBrewingBottle' | 'InsertBrewingIngredient'
      requestId: ItemUseRequestId
      success: false
      failure: 'MissingItem' | 'Occupied' | 'InvalidRecipe' | 'Brewing' | 'FuelFull'
    }>
  | Readonly<{
      action: 'DrinkPotion'
      requestId: ItemUseRequestId
      success: true
      outcome: PotionDrinkOutcome
    }>
  | Readonly<{
      action: 'DrinkPotion'
      requestId: ItemUseRequestId
      success: false
      failure: Schema.Schema.Type<typeof PotionDrinkFailureSchema>
    }>

export const GameplayBrewingItemUseResultSchema: Schema.ConstraintDecoder<BrewingItemUseResult> = strictCodec(Schema.Union([
  Schema.Struct({
    action: Schema.Literals(['InsertBrewingFuel', 'InsertBrewingBottle', 'InsertBrewingIngredient']),
    requestId: Schema.String,
    success: Schema.Literal(true),
    outcome: Schema.Undefined,
  }),
  Schema.Struct({
    action: Schema.Literals(['InsertBrewingFuel', 'InsertBrewingBottle', 'InsertBrewingIngredient']),
    requestId: Schema.String,
    success: Schema.Literal(false),
    failure: Schema.Literals(['MissingItem', 'Occupied', 'InvalidRecipe', 'Brewing', 'FuelFull']),
  }),
  Schema.Struct({
    action: Schema.Literal('DrinkPotion'),
    requestId: Schema.String,
    success: Schema.Literal(true),
    outcome: PotionDrinkOutcomeSchema,
  }),
  Schema.Struct({
    action: Schema.Literal('DrinkPotion'),
    requestId: Schema.String,
    success: Schema.Literal(false),
    failure: PotionDrinkFailureSchema,
  }),
]))

export const GameplayFishingItemUseResultSchema: Schema.ConstraintDecoder<FishingItemUseResult> = strictCodec(Schema.Union([
  Schema.Struct({
    action: Schema.Literal('CastFishing'),
    requestId: Schema.String,
    success: Schema.Literal(true),
    outcome: Schema.Undefined,
  }),
  Schema.Struct({
    action: Schema.Literal('AdvanceFishing'),
    requestId: Schema.String,
    success: Schema.Literal(true),
    outcome: FishingProgressOutcomeSchema,
  }),
  Schema.Struct({
    action: Schema.Literal('CancelFishing'),
    requestId: Schema.String,
    success: Schema.Literal(true),
    outcome: FishingCancelOutcomeSchema,
  }),
  Schema.Struct({
    action: Schema.Literal('ReelFishing'),
    requestId: Schema.String,
    success: Schema.Literal(true),
    outcome: FishingServiceReelSuccessSchema,
  }),
  Schema.Struct({
    action: Schema.Literal('ReelFishing'),
    requestId: Schema.String,
    success: Schema.Literal(false),
    failure: Schema.Literal('InvalidHeldItem'),
  }),
]))

export type BrewingBottleItemUseResult = Readonly<{
  action: 'CollectBrewingBottle'
  requestId: ItemUseRequestId
  success: boolean
  outcome: BrewingBottleCollectionResult
}>

export const GameplayBrewingBottleItemUseResultSchema: Schema.ConstraintDecoder<BrewingBottleItemUseResult> = strictCodec(Schema.Struct({
  action: Schema.Literal('CollectBrewingBottle'),
  requestId: Schema.String,
  success: Schema.Boolean,
  outcome: BrewingBottleCollectionResultSchema,
}))

export type PlayerDeadItemUseResult = {
  readonly requestId: ItemUseRequestId
  readonly success: false
  readonly outcome: 'PlayerDead'
}

export type ItemUseResult =
  | MapItemUseResult
  | AnimalItemUseResult
  | HotbarItemUseResult
  | IgnitionItemUseResult
  | FarmingItemUseResult
  | FurnaceItemUseResult
  | BucketItemUseResult
  | FishingItemUseResult
  | BrewingBottleItemUseResult
  | BrewingItemUseResult
  | PlayerDeadItemUseResult

/**
 * One shot from a drawn bow. The host supplies the held slot and game mode;
 * survival settlement consumes one arrow and damages the bow atomically before
 * combat, while creative settlement is skipped.
 *
 * `origin` is the EYE and not the feet, which is why it is not read from
 * `targetPosition`: that Ref holds where the player stands, the shot leaves from
 * where they look, and the offset between them is a pose mc-sim owns.
 */
export type BowShotRequest = {
  /** Host correlation key. Legacy uncorrelated requests remain supported. */
  readonly requestId?: BowShotRequestId
  /** Where the shot starts. The eye, in world space. */
  readonly origin: Position
  /** Where it is aimed. NEED NOT BE A UNIT VECTOR — see `shotTarget`. */
  readonly dirX: number
  readonly dirY: number
  readonly dirZ: number
  /** How long the bow was drawn, in seconds. */
  readonly chargeSecs: number
  /** Level of Power on the bow. Absent = none. See `BowDrawContext`. */
  readonly powerLevel?: number
  /** The held slot and game mode used for the atomic bow settlement. */
  readonly inventory: InteractionInventoryContext
}

/** Inventory context supplied by the host for an item interaction. */
export type InteractionInventoryContext = {
  readonly mode: BlockPlacementMode
  readonly slotIndex: number
}

/** Host-provided correlation key for one bow release. */
export type BowShotRequestId = string

/** Whether a correlated release crossed the draw gate and therefore spent an arrow. */
export type BowShotResult =
  | {
      readonly requestId: BowShotRequestId
      readonly success: true
      readonly outcome: 'Fired'
    }
  | {
      readonly requestId: BowShotRequestId
      readonly success: false
      readonly outcome:
        | 'Undercharged'
        | 'DuplicateRequest'
        | 'PlayerDead'
        | 'InventoryUnavailable'
    }

export type GameplayMeleeAttackResult =
  | ResolvedMeleeAttackResult
  | {
      readonly requestId: string
      readonly success: false
      readonly outcome: 'InvalidToolLocation' | 'PlayerDead'
    }

/**
 * One ender pearl thrown.
 *
 * The host supplies the held slot and game mode. Survival throws consume one
 * ender pearl; creative throws do not.
 *
 * `hitDistance` is how far along the aim a raycast struck something, and
 * `undefined` means it struck nothing within its range. THE RAYCAST IS THE HOST'S
 * — it is the same hit that decides which cell a block is placed against, which
 * is why `ItemUseRequest`'s comment can say 「every rule in this repository is
 * handed a cell」 — and the reference takes it the same way, as a `TargetRayHit`
 * parameter (`ender-pearl.ts:8,45`).
 */
export type EnderPearlThrowRequest = {
  /** Host correlation key for this throw. */
  readonly requestId: ItemUseRequestId
  readonly dirX: number
  readonly dirY: number
  readonly dirZ: number
  /** Distance to what the aim ray struck, in blocks. Absent = it struck nothing. */
  readonly hitDistance?: number
  /** The held slot and game mode used for pearl consumption. */
  readonly inventory: InteractionInventoryContext
}

export const EnderPearlThrowRequestSchema: Schema.ConstraintDecoder<EnderPearlThrowRequest> = strictCodec(Schema.Struct({
  requestId: Schema.String,
  dirX: Schema.Finite,
  dirY: Schema.Finite,
  dirZ: Schema.Finite,
  hitDistance: Schema.optionalKey(Schema.Finite),
  inventory: Schema.Struct({
    mode: Schema.Literals(['survival', 'creative']),
    slotIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
}))

/**
 * What one ender pearl throw did to the thrower.
 *
 * AN OUTBOX, because both halves are about
 * the PLAYER, and this repository holds no player. The displacement wants
 * mc-sim's `setPlayerPosition` and the damage wants its health service; the
 * `targetPosition` Ref is an INBOX the host writes and reading a teleport back out
 * of it would make two owners of one noun — the failure this file's header
 * records for `timeOfDaySecs`.
 *
 * The damage is a `Damage` and not a bare number, so the CAUSE travels with it.
 * `domain/death-cause.ts`'s `applyDamage` requires one, and a pearl that killed
 * you saying 「You teleported too hard.」 rather than 「You died.」 is the entire
 * point of that type.
 *
 * Creative throws omit damage, matching the same mode gate as consumption.
 */
export type EnderPearlOutcome = {
  /** How far and which way the thrower moves, in blocks, from where they stood. */
  readonly displacement: EnderPearlDisplacement
  /** What the throw costs them. See the note above on creative mode. */
  readonly damage: Damage | undefined
}

export const EnderPearlOutcomeSchema: Schema.ConstraintDecoder<EnderPearlOutcome> = strictCodec(Schema.Struct({
  displacement: Schema.Struct({
    x: Schema.Finite,
    y: Schema.Finite,
    z: Schema.Finite,
  }),
  damage: Schema.Union([
    Schema.Undefined,
    Schema.Struct({
      amount: Schema.Finite,
      cause: Schema.Literal('ender_pearl'),
    }),
  ]),
}))

export type DroppedItemPickupExecution = Readonly<{
  request: DroppedItemPickupRequest
  outcome:
    | Readonly<{ _tag: 'Completed'; result: DroppedItemPickupResult }>
    | Readonly<{ _tag: 'Failed'; error: DroppedItemPickupFailure }>
    | Readonly<{
        _tag: 'Unsupported'
        reason: 'WorldCommitCoordinatorUnavailable'
      }>
    | Readonly<{
        _tag: 'Unsupported'
        reason: 'OwnerRegistrationUnavailable'
      }>
}>

export type ExperienceOrbAbsorptionExecution = Readonly<{
  request: ExperienceOrbAbsorptionContext
  outcome:
    | Readonly<{ _tag: 'Completed'; result: ExperienceOrbAbsorption }>
    | Readonly<{ _tag: 'Failed'; error: ExperienceOrbAbsorptionError }>
    | Readonly<{
        _tag: 'Unsupported'
        reason: 'WorldCommitCoordinatorUnavailable'
      }>
    | Readonly<{
        _tag: 'Unsupported'
        reason: 'OwnerRegistrationUnavailable'
      }>
}>

export type GameplayUnsupportedAction =
  | 'UseEmptyMap'
  | 'ExploreMap'
  | 'DropSelectedItem'
  | 'PickBlock'
  | 'MineBlock'
  | 'PlaceBlock'
  | 'VillagerTrade'
  | 'UseBucket'
  | 'Fishing'
  | 'CollectBrewingBottle'
  | 'ApplyBoneMeal'
  | 'TillSoil'
  | 'PlantPotato'
  | 'PlantCrop'
  | 'HarvestPotato'
  | 'Brewing'
  | 'EnchantItem'
  | 'PlayerDamage'
  | 'MobDrop'
  | 'MobExperience'
  | 'ExperienceOrbCreation'
  | 'PortalTravel'
  | 'MobSimulation'
  | 'FireEntityDamage'
  | 'EatFood'
  | 'BowShot'
  | 'EnderPearl'
  | 'PlaceBlock'
  | 'IgniteTnt'
  | 'MeleeAttack'
  | 'WashBlock'

export type GameplayUnsupportedReason =
  | 'WorldCommitCoordinatorUnavailable'
  | 'OwnerRegistrationUnavailable'
  | 'TntServiceUnavailable'
  | 'EntityRosterOwnerUnavailable'
  | 'UnknownMobKind'
  | 'UnsupportedDropItemIds'
  | 'StateRuleUnavailable'
  | 'StateRuleTargetingUnavailable'
  | 'StateRuleFailed'

type UnsupportedDropItemId = string & Brand.Brand<'UnsupportedDropItemId'>

export type GameplayUnsupportedOperation = Readonly<{
  _tag: 'Unsupported'
  action: GameplayUnsupportedAction
  requestId?: string
  reason: GameplayUnsupportedReason
  mobKind?: EntityKind
  itemIds?: ReadonlyArray<UnsupportedDropItemId>
  stateRuleOutcome?: BlockStateRuleOutcome
}>

export type GameplayFrameStateOptions = Readonly<{
  coordinator: WorldCommitCoordinatorApi
  vitalsOwnerId: ReplicatedOwnerId
  statusEffectsOwnerId?: ReplicatedOwnerId
}>

type EntitiesStageFailureTag = string & Brand.Brand<'EntitiesStageFailureTag'>
const entitiesStageFailureTag = Brand.nominal<EntitiesStageFailureTag>()

export type GameplayStageOperationFailure = Readonly<{
  _tag: 'Failed'
  operation:
    | 'OwnerSnapshot'
    | 'WorldCommit'
    | 'VitalsOperation'
    | 'CandidateBuild'
    | 'PlanBuild'
    | 'EventPublish'
    | 'EntityExecution'
    | 'WeatherTransition'
  subject:
    | 'Player'
    | 'Vitals'
    | 'Mining'
    | 'ItemUse'
    | 'DroppedItem'
    | 'Fire'
    | 'Fluid'
    | 'Fishing'
    | 'Brewing'
    | 'ExperienceOrb'
    | 'Tnt'
    | 'EntityRoster'
    | 'Entities'
    | 'Vehicle'
    | 'Weather'
  requestId?: string
  error:
    | Readonly<{ _tag: 'PortalSettlementIncomplete' | 'PortalSettlementLimitExceeded' }>
    | import('@nerima-games/mc-sim').ItemStackFailure
    | import('@nerima-games/mc-sim').PlayerStorageFailure
    | import('@nerima-games/mc-sim').CameraPoseError
    | Readonly<{
        _tag: 'DroppedItemMotionFailure'
        reason: Extract<import('@nerima-games/mc-sim').Projectile, { state: 'despawned' }>['reason']
          | 'SegmentBudgetExceeded'
      }>
    | WorldCommitCoordinatorError
    | WorldCommitPlanConflict
    | Schema.SchemaError
    | Brand.BrandError
    | SurvivalHungerError
    | DroppedItemSpawnError
    | BreakTransactionFailure
    | FirePlayerDamagePreparationFailure
    | FishingServiceError
    | BrewingServiceError
    | Readonly<{ _tag: 'MapServiceFailure'; error: import('@nerima-games/mc-sim').MapError }>
    | EnchantmentTableFailure
    | EnchantmentTableBookshelfFailure
    | VehicleOperationError
    | VehicleMotionFailure
    | PrimedTntValidationFailure
    | DroppedItemPickupFailure
    | ExperienceOrbAbsorptionError
    | StatusEffectApplicationError
    | InvalidStatusEffectTick
    | DamageAtResult
    | FrameRollFailure
    | DayNightInputFailure
    | HostileSpawnInputFailure
    | ExplosionInputFailure
    | DamageApplicationFailure
    | PlayerBlastDamageFailure
    | FireLifecycleFailure
    | KnockbackPreparationError
    | MobSpawnSearchFailure
    | HostileContactResolutionError
    | WeatherInputFailure
    | GameplayBlockWriteBatchFailure
    | GameplayEntityMetadataFailure
    | BlockLootFailure
    | BlockPlacementCommandFailure
    | MeleeTargetInputFailure
    | Readonly<{ _tag: 'ShieldBlockingPreparation'; reason: ShieldBlockingPreparationError }>
    | Readonly<{ _tag: 'EntitiesStageExecutionFailure'; failureTag: EntitiesStageFailureTag }>
}>

export type EntityWorldDataFaultSource =
  | 'DroppedItemMotion'
  | 'UndeadDaylight'
  | 'MobMovement'
  | 'EndermanTeleport'
  | 'EndermanGaze'
  | 'ProjectileLineOfSight'
  | 'CreeperSight'
  | 'BlastExposure'
  | 'ProjectileStep'
  | 'TntExplosion'
  | 'MobSpawnSearch'
  | 'FallingBlock'
  | 'ItemUse'
  | 'VehicleMovement'
  | 'Mining'
  | 'Portal'
  | 'Fluid'
  | 'Fire'
  | 'Fishing'
  | 'EnchantmentTable'
  | 'SaplingGrowth'

export type EntityStageFault =
  | Readonly<{
      _tag: 'WorldDataFailure'
      source: EntityWorldDataFaultSource
      operation: 'DecodeBlockType' | 'ReadBlock' | 'ReadBlockState' | 'WriteBlock' | 'ReadLight'
      position: BlockPosition
      reason: GameplayStageWorldFaultReason
    }>
  | Readonly<{
      _tag: 'EntityWorldDataFault'
      source: EntityWorldDataFaultSource
      target:
        | Readonly<{ _tag: 'Cell'; cell: EntityWorldCellPosition }>
        | Readonly<{ _tag: 'Entity'; entityId: EntityId }>
        | Readonly<{ _tag: 'Position'; position: Position }>
      failure: EntityWorldQueryFailure
    }>
  | Readonly<{
      _tag: 'GameplayRequestFault'
      source: 'Mining' | 'BlockUse' | 'ItemUse' | 'Tnt' | 'Fluid' | 'VehicleMovement'
      requestId?: string
      positionKey?: BlockPositionKey
      reason:
        | 'InvalidBlockPositionKey'
        | 'NeighbourPositionOverflow'
        | 'InvalidCropRoll'
        | 'InvalidBlockLootContext'
        | 'InvalidBlockLootFortuneLevel'
        | 'InvalidBowChargeSecs'
        | 'InvalidBowPowerLevel'
        | 'InvalidVehicleControlShape'
        | 'InvalidVehicleThrottle'
        | 'InvalidVehicleSteering'
        | 'FishingRodNotHeld'
    }>
  | Readonly<{
      _tag: 'FishingBobberUnavailable'
      actor: EntityId
      bobber: ProjectileId
    }>
  | Readonly<{
      _tag: 'FluidNeighbourPositionFault'
      cell: BlockPosition
      reason: 'coordinate-overflow' | 'unknown-face'
    }>
  | Readonly<{
      _tag: 'MobBehaviourRepairFault'
      entityId: EntityId
      entityKind: EntityKind
      failure: MobStateRepairFailure
    }>
  | Readonly<{
      _tag: 'MobMovementExecutionFault'
      entityId: EntityId
      reason: 'invalid-state' | 'invalid-goal'
    }>
  | Readonly<{
      _tag: 'MobMovementExecutionFault'
      entityId: EntityId
      reason: 'simulation-rejected' | 'step-failed'
      failure: MobMovementFailure
    }>
  | Readonly<{
      _tag: 'MobFrameRuleFault'
      entityId: EntityId
      failure: MobFrameRuleFault['failure']
    }>
  | MobRosterDamageFault

export const recordGameplayStageFailure = (
  state: GameplayFrameState,
  failure: GameplayStageOperationFailure,
): Effect.Effect<void> =>
  Ref.update(state.operationFailures, (failures) => [...failures, failure])

const stageFailureTagFor = (failure: unknown): EntitiesStageFailureTag => {
  if (typeof failure !== 'object' || failure === null) return entitiesStageFailureTag(typeof failure)
  const tagged = failure as Readonly<{ _tag?: unknown; name?: unknown }>
  if (typeof tagged._tag === 'string') return entitiesStageFailureTag(tagged._tag)
  return entitiesStageFailureTag(typeof tagged.name === 'string' ? tagged.name : 'UnknownFailure')
}

export const recordGameplayEntityStageExecutionFailure = (
  state: GameplayFrameState,
  failure: unknown,
): Effect.Effect<void> => recordGameplayStageFailure(state, {
  _tag: 'Failed',
  operation: 'EntityExecution',
  subject: 'Entities',
  error: { _tag: 'EntitiesStageExecutionFailure', failureTag: stageFailureTagFor(failure) },
})

const entityStageFaultKey = (fault: EntityStageFault): GameplayEntityStageFaultKey => {
  switch (fault._tag) {
    case 'WorldDataFailure': {
      const reason = fault.reason._tag === 'BlockStateCodecFailure'
        ? `${fault.reason._tag}:${fault.reason.reason}`
        : fault.reason._tag === 'LightQueueUnderflowError'
          ? `${fault.reason._tag}:${fault.reason.index}`
          : fault.reason._tag === 'BlockTypeDecodeFailed'
            ? `${fault.reason._tag}:${fault.reason.block}:${fault.reason.failure._tag}`
            : fault.reason._tag
      return gameplayEntityStageFaultKey(
        `world:${fault.source}:${fault.operation}:${fault.position.x}:${fault.position.y}:${fault.position.z}:${reason}`,
      )
    }
    case 'EntityWorldDataFault': {
      const target = fault.target._tag === 'Cell'
        ? `cell:${Number(fault.target.cell.x)}:${Number(fault.target.cell.y)}:${Number(fault.target.cell.z)}`
        : fault.target._tag === 'Entity'
          ? `entity:${String(fault.target.entityId)}`
          : `position:${fault.target.position.x}:${fault.target.position.y}:${fault.target.position.z}`
      const reason = fault.failure._tag === 'EntityWorldCorruptBuffer'
        ? `${fault.failure._tag}:${Number(fault.failure.index)}:${Number(fault.failure.length)}`
        : fault.failure._tag === 'EntityWorldUnregisteredBlockId'
          ? `${fault.failure._tag}:${Number(fault.failure.blockId)}`
          : fault.failure._tag === 'EntityWorldRegistryFailure'
            ? `${fault.failure._tag}:${fault.failure.failure._tag}:${'reason' in fault.failure.failure ? fault.failure.failure.reason : ''}`
            : fault.failure._tag === 'EntityWorldRaycastFailure'
              ? `${fault.failure._tag}:${fault.failure.failure.name}:${fault.failure.failure.message}`
            : fault.failure._tag
      return gameplayEntityStageFaultKey(`${target}:${reason}`)
    }
    case 'GameplayRequestFault': {
      if (fault.requestId !== undefined) {
        return gameplayEntityStageFaultKey(`request:${fault.source}:${fault.requestId}:${fault.reason}`)
      }
      if (fault.positionKey !== undefined) {
        return gameplayEntityStageFaultKey(`position:${fault.source}:${fault.positionKey}:${fault.reason}`)
      }
      return gameplayEntityStageFaultKey(`request:${fault.source}:key-only:${fault.reason}`)
    }
    case 'FishingBobberUnavailable':
      return gameplayEntityStageFaultKey(`fishing-bobber:${String(fault.actor)}:${String(fault.bobber)}`)
    case 'FluidNeighbourPositionFault':
      return gameplayEntityStageFaultKey(`fluid:${fault.cell.x}:${fault.cell.y}:${fault.cell.z}:${fault.reason}`)
    case 'MobBehaviourRepairFault': {
      const reason = fault.failure._tag === 'EcosystemMobStateRepairFailure'
        ? `${fault.failure._tag}:${fault.failure.field}`
        : fault.failure._tag === 'MobBehaviourStateRepairFailure'
          ? `${fault.failure._tag}:${fault.failure.kind}`
        : fault.failure._tag
      return gameplayEntityStageFaultKey(`entity:${String(fault.entityId)}:${reason}`)
    }
    case 'MobMovementExecutionFault': {
      const failureTag = fault.reason === 'simulation-rejected' || fault.reason === 'step-failed'
        ? fault.failure._tag
        : ''
      return gameplayEntityStageFaultKey(`entity:${String(fault.entityId)}:${fault.reason}:${failureTag}`)
    }
    case 'MobFrameRuleFault':
      return gameplayEntityStageFaultKey(
        `entity:${String(fault.entityId)}:${fault.failure._tag}:${fault.failure.field}`,
      )
    case 'MobRosterDamageFault':
      return gameplayEntityStageFaultKey(
        `entity:${String(fault.entityId)}:${fault.failure._tag}:${fault.failure.field}`,
      )
    /* v8 ignore start */
    default: {
      const exhaustive: never = fault
      return exhaustive
    }
    /* v8 ignore stop */
  }
}

export const recordGameplayEntityStageFault = (
  state: GameplayFrameState,
  fault: EntityStageFault,
): Effect.Effect<void> => Ref.update(state.entityStageFaults, (current) => {
  const key = entityStageFaultKey(fault)
  if (current.seen.has(key)) return current
  return {
    pending: [...current.pending, fault],
    seen: new Set([...current.seen, key]),
  }
})

export const recordGameplayRequestFault = (
  state: GameplayFrameState,
  source: Extract<EntityStageFault, { _tag: 'GameplayRequestFault' }>['source'],
  requestId?: string,
  reason: Extract<EntityStageFault, { _tag: 'GameplayRequestFault' }>['reason'] = 'InvalidBlockPositionKey',
  positionKey?: BlockPositionKey,
): Effect.Effect<void> => recordGameplayEntityStageFault(state, {
  _tag: 'GameplayRequestFault',
  source,
  ...(requestId === undefined ? {} : { requestId }),
  ...(requestId === undefined && positionKey !== undefined ? { positionKey } : {}),
  reason,
})

const entityWorldFaultTarget = (
  failure: EntityWorldQueryFailure,
  entityId?: EntityId,
): Extract<EntityStageFault, { _tag: 'EntityWorldDataFault' }>['target'] => {
  if ('cell' in failure) return { _tag: 'Cell', cell: failure.cell }
  if (entityId !== undefined) return { _tag: 'Entity', entityId }
  return { _tag: 'Position', position: failure.position }
}

export const recordGameplayEntityWorldDataFault = (
  state: GameplayFrameState,
  source: EntityWorldDataFaultSource,
  failure: EntityWorldQueryFailure,
  entityId?: EntityId,
): Effect.Effect<void> => recordGameplayEntityStageFault(state, {
  _tag: 'EntityWorldDataFault',
  source,
  target: entityWorldFaultTarget(failure, entityId),
  failure,
})

/** Atomically drain entities-stage data faults; each target/reason is recorded once per frame state. */
export const drainGameplayEntityStageFaults = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<EntityStageFault>> =>
  Ref.modify(state.entityStageFaults, (current) => [current.pending, { ...current, pending: [] }])

export const readGameplayPlayer = (
  coordinator: WorldCommitCoordinatorApi,
  ownerId: ReplicatedOwnerId,
): Effect.Effect<
  ReplicatedSnapshot<typeof PlayerServiceSnapshotSchema>,
  WorldCommitCoordinatorError | Schema.SchemaError
> =>
  coordinator.snapshot(ownerId, PlayerServiceSnapshotSchema)

const makeGameplayFrameStateWithOptions = (
  options?: GameplayFrameStateOptions,
): Effect.Effect<GameplayFrameState> => Effect.gen(function* () {
  const enderDragonEncounter = yield* (options === undefined
    ? makeEnderDragonEncounterRuntime
    : makeReplicatedEnderDragonEncounterRuntime(options.coordinator))
  const playerStatusEffectModifiers = yield* Ref.make(statusEffectModifiers(emptyStatusEffectState()))
  const pendingStatusEffects = yield* Ref.make<ReadonlyArray<ValidatedStatusEffectApplication>>([])
  const survivalHungerRuntime = options === undefined
    ? yield* makeSurvivalHungerRuntime()
    : options.statusEffectsOwnerId === undefined
      ? yield* makeReplicatedSurvivalHungerRuntime(options.coordinator, options.vitalsOwnerId)
      : yield* Effect.orDie(makeReplicatedSurvivalHungerRuntime(options.coordinator, options.vitalsOwnerId, 'normal', options.statusEffectsOwnerId, playerStatusEffectModifiers))
  const survivalHunger: SurvivalHungerRuntimeApi = {
    ...survivalHungerRuntime,
    respawn: Effect.tap(survivalHungerRuntime.respawn, () => Ref.set(pendingStatusEffects, [])),
  }
  const operationFailures = yield* Ref.make<ReadonlyArray<GameplayStageOperationFailure>>([])
  const entityStageFaults = yield* Ref.make<Readonly<{
    pending: ReadonlyArray<EntityStageFault>
    seen: ReadonlySet<GameplayEntityStageFaultKey>
  }>>({ pending: [], seen: new Set<GameplayEntityStageFaultKey>() })
  const pendingBreaks = yield* Ref.make<ReadonlyArray<BlockPositionKey>>([])
  const pendingBlockMiningAttempt = yield* Ref.make<BlockMiningAttempt | null>(null)
  const miningProgress = yield* Ref.make<MiningProgressState | null>(null)
  const breakRequests = yield* Ref.make<PendingBlockBreakRequestState>({
    nextRequestId: 0,
    requests: [],
  })
  const breakRequestMutex = yield* Semaphore.make(1)
  const pendingPlacements = yield* Ref.make<ReadonlyArray<PlacementRequest | BlockPlacementCommand>>([])
  const pendingBlockUses = yield* Ref.make<ReadonlyArray<BlockUseRequest>>([])
  const pendingBlockStateRules = yield* Ref.make<ReadonlyArray<PendingBlockStateRuleRequest>>([])
  const pendingItemUses = yield* Ref.make<ReadonlyArray<ItemUseRequest>>([])
  const pendingBowShots = yield* Ref.make<ReadonlyArray<BowShotRequest>>([])
  const pendingMeleeAttacks = yield* Ref.make<ReadonlyArray<MeleeAttackRequest>>([])
  const nextTargetedMeleeRequestId = yield* Ref.make(0)
  const pendingPearlThrows = yield* Ref.make<ReadonlyArray<EnderPearlThrowRequest>>([])
  const pendingDroppedItemPickups = yield* Ref.make<ReadonlyArray<DroppedItemPickupRequest>>([])
  const droppedItemPickupExecutions = yield* Ref.make<ReadonlyArray<DroppedItemPickupExecution>>([])
  const droppedItemMotionEvents = yield* Ref.make<ReadonlyArray<import('../domain/entities/dropped-item.js').DroppedItemMotionEvent>>([])
  const droppedItemMergeEvents = yield* Ref.make<ReadonlyArray<import('../domain/entities/dropped-item-merge.js').DroppedItemMerge>>([])
  const pendingExperienceOrbAbsorptions = yield* Ref.make<ReadonlyArray<ExperienceOrbAbsorptionContext>>([])
  const experienceOrbAbsorptionExecutions = yield* Ref.make<ReadonlyArray<ExperienceOrbAbsorptionExecution>>([])
  const lastExperienceOrbPickupTick = yield* Ref.make<SimulationTick | null>(null)
  const unsupportedOperations = yield* Ref.make<ReadonlyArray<GameplayUnsupportedOperation>>([])
  const pendingVillagerTrades = yield* Ref.make<ReadonlyArray<VillagerTradeRequest>>([])
  const consumedItems = yield* Ref.make<ReadonlyArray<PlaceableItemType>>([])
  const usedItems = yield* Ref.make<ReadonlyArray<IgnitionItemType>>([])
  const blockUseResults = yield* Ref.make<ReadonlyArray<BlockUseResult>>([])
  const blockStateRuleResults = yield* Ref.make<ReadonlyArray<BlockStateRuleResult>>([])
  const itemUseResults = yield* Ref.make<ReadonlyArray<ItemUseResult>>([])
  const bowShotResults = yield* Ref.make<ReadonlyArray<BowShotResult>>([])
  const meleeAttackResults = yield* Ref.make<ReadonlyArray<GameplayMeleeAttackResult>>([])
  const handledBowShotRequestIds = yield* Ref.make<ReadonlySet<BowShotRequestId>>(new Set())
  const pendingMobKnockbacks = yield* Ref.make<ReadonlyArray<MobKnockback>>([])
  const enderPearlOutcomes = yield* Ref.make<ReadonlyArray<EnderPearlOutcome>>([])
  const playerDamages = yield* Ref.make<ReadonlyArray<PlayerDamageEvent>>([])
  const pendingShieldBlocking = yield* Ref.make<ReadonlyArray<ShieldBlockingIntent>>([])
  const shieldBlocking = yield* Ref.make<ShieldBlockingState | null>(null)
  const useRaisedShield = yield* Ref.make(false)
  const damageImmunity = yield* Ref.make<DamageImmunityState | null>(null)
  const playerHeals = yield* Ref.make<ReadonlyArray<PlayerHealingEvent>>([])
  const playerMovementSpeedMultiplier = yield* Ref.make(1)
  const fireLifecycle = yield* Ref.make<FireLifecycleState>({ fires: [], seed: DEFAULT_ROLL_SEED })
  const fireTickAccumulator = yield* Ref.make(0)
  fireTickAccumulators.set(fireLifecycle, fireTickAccumulator)
  const hostileContactCooldowns = yield* Ref.make<ReadonlyMap<EntityId, SimulationTick>>(new Map())
  const animalCourtship = yield* Ref.make<GameplayFrameState['animalCourtship'] extends Ref.Ref<infer A> ? A : never>({ tick: null, pairs: [] })
  const failedPathSearches = yield* Ref.make<import('../domain/entities/mob-frame.js').FailedMobPathSearches>(new Map())
  const meleeLastAttackTick = yield* Ref.make<SimulationTick | null>(null)
  const meleeTargetDamageStates = yield* Ref.make<ReadonlyMap<EntityId, DamageImmunityState>>(new Map())
  const playerDeathDrops = yield* Ref.make<ReadonlyArray<PlayerDeathDropsEvent>>([])
  const mobDrops = yield* Ref.make<ReadonlyArray<MobDropEvent>>([])
  const mobExperience = yield* Ref.make<ReadonlyArray<MobExperienceEvent>>([])
  const villagerTradeResults = yield* Ref.make<ReadonlyArray<VillagerTradeResult>>([])
  const spawnAttempts = yield* Ref.make<ReadonlyArray<MobSpawnAttempt>>([])
  const targetPosition = yield* Ref.make<Position | undefined>(undefined)
  // A placeholder until the host writes it: no stage reads this inbox, and
  // callers that need a specific phase set the TimeService explicitly.
  const timeOfDay = yield* Ref.make(0)
  // Bare hands. The RESTRICTIVE default, unlike the hour's — see the header.
  const heldTool = yield* Ref.make<BlockLootContext>(NO_TOOL)
  const selectedHotbarSlot = yield* Ref.make<HeldInventorySlotIndex | undefined>(undefined)
  const pendingUseHeld = yield* Ref.make<ReadonlyArray<boolean>>([])
  const spyglassUse = yield* Ref.make(initialSpyglassUse())
  const spyglassSlot = yield* Ref.make<HeldInventorySlotIndex | undefined>(undefined)
  // Clear, for the shortest legal stretch, from a LITERAL roll. The reference
  // seeds this with `Math.random()` (`weather-service.ts:13`), so two runs of
  // one scenario disagree about when the first rain arrives.
  const weather = yield* Ref.make<WeatherState>(INITIAL_WEATHER)
  const weatherAdvanced = yield* Ref.make<WeatherState | undefined>(undefined)
  const weatherGameplayInput = yield* Ref.make<WeatherGameplayInput>({
    dimension: 'overworld',
    difficulty: 'normal',
    blocks: [],
    entities: [],
  })
  const weatherGameplay = yield* Ref.make(makeWeatherGameplayState(DEFAULT_ROLL_SEED))
  const weatherGameplayEvents = yield* Ref.make<ReadonlyArray<WeatherGameplayEvent>>([])
  const lastHostileSpawnTick = yield* Ref.make<SimulationTick>(
    Schema.decodeUnknownSync(SimulationTickSchema)(0),
  )
  const lastSpawnerTick = yield* Ref.make<SimulationTick | undefined>(undefined)
  const lastPassiveSpawnTick = yield* Ref.make(0)
  const passiveInitialSpawnPending = yield* Ref.make(true)
  // A LITERAL, not a clock reading: two runs of one scenario must draw the same
  // numbers (plan.md §5.1-3). A world seed is mc-worldgen's noun and this is
  // where it lands when that repository publishes one.
  const rollSeed = yield* Ref.make(DEFAULT_ROLL_SEED)
  const fallingBlocks = yield* Ref.make<FallingBlockQueue>(emptyFallingBlockQueue)
  const fluidState = yield* Ref.make<FluidRuntimeState>({
    frontier: [],
    updates: [],
  })
  const fluidFrontier = makeFluidStateRef(fluidState, 'frontier')
  const fluidUpdates = makeFluidStateRef(fluidState, 'updates')
  fluidRuntimeStates.set(fluidFrontier, fluidState)
  fluidRuntimeSemaphores.set(fluidFrontier, yield* Semaphore.make(1))
  const tickCount = yield* Ref.make(0)
  const portalCandidates = yield* Ref.make<
    ReadonlyMap<Dimension, ReadonlyArray<BlockPosition>>
  >(new Map())
  const portalTravels = yield* Ref.make<ReadonlyArray<PortalTravelEvent>>([])
  const endPortalTravels = yield* Ref.make<ReadonlyArray<EndPortalTravelEvent>>([])
  // OUTSIDE, which is the only honest starting state: a fresh world has nobody
  // standing in a portal, and a `Cooling` default would swallow the first
  // crossing of a session.
  const portalDwell = yield* Ref.make<PortalDwell>(OUTSIDE_PORTAL)

  const goalProgress = yield* Ref.make<import('../domain/goal-catalog.js').GoalProgress>({})
  const goalFacts = yield* Ref.make<ReadonlySet<import('./goal-progress-stage.js').GoalFact>>(new Set())
  const state: GameplayFrameState = {
    goalProgress,
    goalFacts,
    enderDragonEncounter,
    survivalHunger,
    operationFailures,
    entityStageFaults,
    pendingBreaks,
    pendingBlockMiningAttempt,
    miningProgress,
    pendingPlacements,
    pendingBlockUses,
    pendingBlockStateRules,
    pendingItemUses,
    pendingBowShots,
    pendingMeleeAttacks,
    nextTargetedMeleeRequestId,
    pendingPearlThrows,
    pendingDroppedItemPickups,
    droppedItemPickupExecutions,
    droppedItemMotionEvents,
    droppedItemMergeEvents,
    pendingExperienceOrbAbsorptions,
    experienceOrbAbsorptionExecutions,
    lastExperienceOrbPickupTick,
    unsupportedOperations,
    pendingVillagerTrades,
    pendingStatusEffects,
    consumedItems,
    usedItems,
    blockUseResults,
    blockStateRuleResults,
    itemUseResults,
    bowShotResults,
    meleeAttackResults,
    handledBowShotRequestIds,
    pendingMobKnockbacks,
    enderPearlOutcomes,
    playerDamages,
    pendingShieldBlocking,
    shieldBlocking,
    useRaisedShield,
    damageImmunity,
    playerHeals,
    playerMovementSpeedMultiplier,
    playerStatusEffectModifiers,
    fireLifecycle,
    hostileContactCooldowns,
    animalCourtship,
    failedPathSearches,
    meleeLastAttackTick,
    meleeTargetDamageStates,
    playerDeathDrops,
    mobDrops,
    mobExperience,
    villagerTradeResults,
    spawnAttempts,
    targetPosition,
    timeOfDay,
    heldTool,
    selectedHotbarSlot,
    pendingUseHeld,
    spyglassUse,
    spyglassSlot,
    weather,
    weatherAdvanced,
    weatherGameplayInput,
    weatherGameplay,
    weatherGameplayEvents,
    lastHostileSpawnTick,
    lastSpawnerTick,
    lastPassiveSpawnTick,
    passiveInitialSpawnPending,
    rollSeed,
    fallingBlocks,
    fluidFrontier,
    fluidUpdates,
    tickCount,
    portalCandidates,
    portalTravels,
    endPortalTravels,
    portalDwell,
  }
  pendingBlockBreakRequests.set(state, {
    state: breakRequests,
    mutex: breakRequestMutex,
  })
  shieldCooldowns.set(state.shieldBlocking, yield* Ref.make<ShieldCooldownMap>(new Map()))
  return state
})

/** Test and standalone adapter entry point retained as an Effect value. */
export const makeGameplayFrameState: Effect.Effect<GameplayFrameState> = makeGameplayFrameStateWithOptions()

/** Production composition entry point; the supplied owner is the only vitals authority. */
export const makeGameplayFrameStateForOwner = (
  options: GameplayFrameStateOptions,
): Effect.Effect<GameplayFrameState> => makeGameplayFrameStateWithOptions(options)

export const setUseHeld = (state: GameplayFrameState, pressed: boolean): Effect.Effect<void> =>
  Ref.update(state.pendingUseHeld, (pending) => [...pending, pressed])

export const getSpyglassUse = (state: GameplayFrameState): Effect.Effect<SpyglassUseState> =>
  Ref.get(state.spyglassUse)

/** Set death by changing authoritative vitals, without a second frame-owned flag. */
export const setPlayerDead = (
  state: GameplayFrameState,
  playerDead: boolean,
): Effect.Effect<void, SurvivalHungerError> =>
  Effect.gen(function* () {
    if (!playerDead) return
    const vitals = (yield* state.survivalHunger.snapshot).vitals
    if (vitals.healthPoints > 0) {
      const first = yield* state.survivalHunger.damage({ amount: Number.MAX_VALUE, cause: 'generic' })
      if (first.vitals.healthPoints > 0) {
        yield* state.survivalHunger.damage({ amount: first.vitals.healthPoints, cause: 'generic' })
      }
    }
  })

/**
 * The stages mx-gameplay registers.
 *
 * Note what is NOT here: any resolution of a total order. Each registration
 * carries `after` constraints and nothing more; mc-compose topologically sorts
 * the union of every module's registrations (plan.md §2.3-3, §4.2). The array
 * order below is for human reading only — a consumer that relied on it would be
 * relying on a coincidence, and `test/stage-registration.test.ts` asserts that
 * the declared constraints, not the array order, are what carry the meaning.
 *
 * `store` is passed in rather than acquired per stage so that all stages share
 * one service instance and so that `run` keeps kernel's signature exactly; see
 * the module header. `roster` and `inventory` arrived the same way and for the
 * same reason.
 */
/**
 * The join: WHEN (dwell) -> WHERE (mc-worldgen) -> APPLY (mc-sim).
 *
 * Extracted from the stage body rather than inlined because it is the one place
 * in this repository where three repositories' pieces meet, and burying it in a
 * 200-line stage is how it would come to be edited without anyone noticing which
 * of the three they had changed.
 *
 * THE PLAYER'S CELL IS FLOORED, and that is the coordinate convention rather
 * than a rounding preference. `PlayerPose.feetPosition` is a floating-point
 * entity position; `resolveNetherTravel` takes a `BlockPosition`, which is a
 * cell. `Math.floor` is the same conversion mc-worldgen's header says vanished
 * from the reference's `detectNetherPortal` once its parameter was branded, and
 * it has to happen somewhere — here, at the boundary between an entity and a
 * grid, is that somewhere.
 *
 * A CHUNK THAT IS NOT LOADED READS AS "NOT IN A PORTAL", which is the permissive
 * answer and the right one to be wrong with: the alternative is a player who
 * streams into an unloaded chunk being counted as dwelling in a portal they
 * cannot be standing in. `ChunkNotLoaded` and `OutOfWorld` both take that arm.
 */
const stepPortalTravel = (
  state: GameplayFrameState,
  store: ChunkStoreApi,
  playerState: Schema.Schema.Type<typeof PlayerServiceSnapshotSchema>,
  commit: GameplayStageCommitServices,
  dt: DeltaTimeSecs,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const pose = playerState.pose
    const cellResult = Schema.decodeUnknownResult(BlockPositionSchema)({
      x: Math.floor(pose.feetPosition.x),
      y: Math.floor(pose.feetPosition.y),
      z: Math.floor(pose.feetPosition.z),
    })
    if (Result.isFailure(cellResult)) {
      yield* recordGameplayEntityWorldDataFault(state, 'Portal', {
        _tag: 'EntityWorldInvalidCell',
        reason: 'not-block-coordinate',
        position: kernelPosition(pose.feetPosition.x, pose.feetPosition.y, pose.feetPosition.z),
      })
      return
    }
    const cell = cellResult.success

    const reading = yield* store.getBlock(cell)
    playerCellReadings.set(state, { dimension: pose.feetPosition.dimension, cell, reading })
    const blockId = reading._tag === 'Block' ? reading.block : undefined
    // The store supplies branded ids and this build's fixed registry is already resolved.
    const block = blockId === undefined ? undefined : Result.getOrThrow(blockTypeOfId(blockId))
    if (blockId !== undefined && block === undefined) {
      const reason: GameplayStageBlockTypeDecodeFailure = {
        _tag: 'BlockTypeDecodeFailed',
        position: cell,
        block: blockId,
        failure: { _tag: 'UnregisteredBlockId' },
      }
      yield* recordGameplayEntityStageFault(state, {
        _tag: 'WorldDataFailure', source: 'Portal', operation: 'DecodeBlockType', position: cell, reason,
      })
      return
    }
    const inPortal =
      block !== undefined &&
      (block === 'nether_portal' || (blockId !== undefined && isEndPortalBlock(blockId)))

    const step = stepPortalDwell(yield* Ref.get(state.portalDwell), inPortal, dt)

    if (!step.travels) {
      yield* Ref.set(state.portalDwell, step.dwell)
      return
    }

    const snapshot = yield* Effect.result(
      commit.coordinator.snapshot(commit.playerOwnerId, PlayerServiceSnapshotSchema),
    )
    if (Result.isFailure(snapshot)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'Player',
        error: snapshot.failure,
      })
      return
    }

    const currentPose = snapshot.success.state.pose
    const currentCell = kernelBlockPosition(
      BlockAxis(Math.floor(currentPose.feetPosition.x)),
      BlockAxis(Math.floor(currentPose.feetPosition.y)),
      BlockAxis(Math.floor(currentPose.feetPosition.z)),
    )
    const currentLocationMatches = currentPose.feetPosition.dimension === pose.feetPosition.dimension &&
      currentCell.x === cell.x &&
      currentCell.y === cell.y &&
      currentCell.z === cell.z
    if (!currentLocationMatches) {
      yield* Ref.set(state.portalDwell, OUTSIDE_PORTAL)
      return
    }
    const currentReading = yield* store.getBlock(currentCell)
    const currentBlockId = currentReading._tag === 'Block' ? currentReading.block : undefined
    // The recheck uses the same branded-id boundary and fixed registry as the first read.
    const currentBlock = currentBlockId === undefined ? undefined : Result.getOrThrow(blockTypeOfId(currentBlockId))
    if (currentBlockId !== undefined && currentBlock === undefined) {
      const reason: GameplayStageBlockTypeDecodeFailure = {
        _tag: 'BlockTypeDecodeFailed',
        position: currentCell,
        block: currentBlockId,
        failure: { _tag: 'UnregisteredBlockId' },
      }
      yield* recordGameplayEntityStageFault(state, {
        _tag: 'WorldDataFailure', source: 'Portal', operation: 'DecodeBlockType', position: currentCell, reason,
      })
      // A failed recheck did not complete travel; leave the dwell ready to retry next tick.
      yield* Ref.set(state.portalDwell, { _tag: 'Standing', dwelledSecs: PORTAL_ACTIVATION_SECS })
      return
    }
    const stillInPortal = currentBlock === 'nether_portal' ||
      (currentBlockId !== undefined && isEndPortalBlock(currentBlockId))
    if (!stillInPortal) {
      yield* Ref.set(state.portalDwell, OUTSIDE_PORTAL)
      return
    }
    yield* Ref.set(state.portalDwell, PORTAL_COOLDOWN)

    const sourceDimension = currentPose.feetPosition.dimension
    const isEndPortal = currentBlockId !== undefined && isEndPortalBlock(currentBlockId)
    let destinationDimension: Dimension
    let destination: BlockPosition
    let portalPlan: PortalTravelPlan | undefined
    let endPortalEvent: EndPortalTravelEvent | undefined

    if (isEndPortal) {
      if (sourceDimension === 'overworld') {
        const arrival = endArrivalDescriptor(END_ARRIVAL_ORIGIN)
        destinationDimension = 'end'
        destination = arrival.spawn
        endPortalEvent = {
          sourceDimension,
          sourcePosition: currentCell,
          toDimension: destinationDimension,
          destination,
          arrival,
        }
      } else {
        destinationDimension = 'overworld'
        destination = OVERWORLD_RETURN_POSITION
        endPortalEvent = {
          sourceDimension,
          sourcePosition: currentCell,
          toDimension: destinationDimension,
          destination,
          arrival: undefined,
        }
      }
    } else {
      const candidates = yield* Ref.get(state.portalCandidates)
      portalPlan = resolveNetherTravel(
        sourceDimension,
        currentCell,
        candidates.get(sourceDimension === 'overworld' ? 'nether' : 'overworld') ?? [],
      )
      destinationDimension = portalPlan.toDimension
      destination = portalPlan.destination
    }

    const nextPlayer = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)({
      pose: {
        ...currentPose,
        feetPosition: {
          dimension: destinationDimension,
          x: destination.x,
          y: destination.y,
          z: destination.z,
        },
      },
    })

    const committed = yield* Effect.result(commit.coordinator.commit({
      expectedRevision: snapshot.success.revision,
      expectedDimensions: [],
      changes: [{ ownerId: commit.playerOwnerId, state: nextPlayer }],
    }))
    if (Result.isFailure(committed)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed',
        operation: 'WorldCommit',
        subject: 'Player',
        error: committed.failure,
      })
      return
    }

    yield* Ref.set(state.portalDwell, step.dwell)
    if (portalPlan !== undefined) {
      yield* Ref.update(state.portalTravels, (travels) => [
        ...travels,
        { sourceDimension, sourcePosition: currentCell, plan: portalPlan },
      ])
    }
    if (endPortalEvent !== undefined) {
      yield* Ref.update(state.endPortalTravels, (travels) => [...travels, endPortalEvent])
    }
  })

const invalidBlockLootContextReason = (
  context: unknown,
): 'InvalidBlockLootContext' | 'InvalidBlockLootFortuneLevel' | undefined => {
  if (context === undefined) return undefined
  if (typeof context !== 'object' || context === null || Array.isArray(context)) {
    return 'InvalidBlockLootContext'
  }
  const prototype = Object.getPrototypeOf(context)
  if (prototype !== Object.prototype && prototype !== null) return 'InvalidBlockLootContext'
  if (Object.hasOwn(context, 'fortuneLevel')) {
    const fortuneLevel = (context as Record<string, unknown>)['fortuneLevel']
    if (typeof fortuneLevel !== 'number' || Result.isFailure(EnchantmentLevel.result(fortuneLevel))) {
      return 'InvalidBlockLootFortuneLevel'
    }
  }
  return undefined
}

/**
 * Ask for a block to be broken on the next frame.
 *
 * THE INBOX'S ONLY PUBLIC DOOR, and it exists so the key encoding does not
 * leave this repository. `blockPositionKeyOf` is kernel's
 * (`domain/coordinate-keys.ts`), so this repository does no encoding of its
 * own — a host that encoded the key itself would be a second, hand-written
 * copy of kernel's format.
 *
 * A host calls this from its input handler; `gameplay:interactions` drains the
 * inbox next frame. Deliberately NOT a direct `breakBlock` call: the stage
 * services breaks before placements for a stated reason, and a caller that went
 * straight to the rule would get neither that ordering nor the drop/inventory
 * handling around it.
 */
export const requestBlockBreak = (
  state: GameplayFrameState,
  position: BlockPosition,
  lootContext?: BlockLootContext,
  context?: BlockBreakRequestContext,
): Effect.Effect<void> =>
  Effect.suspend(() => {
    const invalidLootContext = invalidBlockLootContextReason(lootContext)
    if (invalidLootContext !== undefined) {
      return recordGameplayRequestFault(
        state,
        'Mining',
        blockPositionKeyOf(toKernelPosition(position)),
        invalidLootContext,
      )
    }
    const queue = breakRequestQueueFor(state)
    return queue.mutex.withPermits(1)(
      Effect.uninterruptible(
        Effect.gen(function* () {
          const positionKey = blockPositionKeyOf(toKernelPosition(position))
          const publicQueueIndex = yield* Ref.modify(state.pendingBreaks, (pending) => [
            pending.length,
            [...pending, positionKey],
          ])
          yield* Ref.update(queue.state, (pending) => ({
            nextRequestId: pending.nextRequestId + 1,
            requests: [
              ...pending.requests,
              {
                requestId: pending.nextRequestId,
                publicQueueIndex,
                positionKey,
                lootContext: lootContext === undefined ? undefined : { ...lootContext },
                dimension: context?.dimension,
                toolLocation: context?.toolLocation === undefined ? undefined : { ...context.toolLocation },
              },
            ],
          }))
        }),
      ),
    )
  })

/** Submit the aimed block once per simulation frame while the player is mining. */
export const requestBlockMining = (
  state: GameplayFrameState,
  attempt: BlockMiningAttempt | null,
): Effect.Effect<void> => Ref.set(state.pendingBlockMiningAttempt, attempt)

export const getMiningProgressFraction = (
  state: GameplayFrameState,
): Effect.Effect<MiningProgressFraction> => Effect.map(
  Ref.get(state.miningProgress),
  miningProgressFraction,
)

export const getMiningView = (state: GameplayFrameState, selectedItem: ItemType | null): Effect.Effect<ReturnType<typeof miningView>> =>
  Effect.map(Ref.get(state.miningProgress), (progress) => miningView(progress, selectedItem))

export const getFishingView = (
  coordinator: WorldCommitCoordinatorApi,
  ownerId: ReplicatedOwnerId,
  actor: Schema.Schema.Type<typeof EntityIdSchema>,
): Effect.Effect<FishingRodState | null, WorldCommitCoordinatorError | Schema.SchemaError> =>
  Effect.map(coordinator.snapshot(ownerId, FishingStateSchema), ({ state }) =>
  state.rods.find((rod) => rod.actor === actor) ?? null)

export const getRidingView = (
  service: VehicleServiceApi,
  occupant: OccupantId,
): Effect.Effect<Vehicle | null> => Effect.map(service.vehicles, (vehicles) =>
  vehicles.find((vehicle) => vehicle.occupant === occupant) ?? null)

/** Put a drained break back without changing its request identity or inputs. */
const requeueBlockBreak = (
  state: GameplayFrameState,
  request: PendingBlockBreakRequest,
): Effect.Effect<void> => {
  const queue = breakRequestQueueFor(state)
  return queue.mutex.withPermits(1)(
    Effect.uninterruptible(
      Effect.gen(function* () {
        const publicQueueIndex = yield* Ref.modify(state.pendingBreaks, (pending) => [
          pending.length,
          [...pending, request.positionKey],
        ])
        yield* Ref.update(queue.state, (pending) => ({
          ...pending,
          requests: [...pending.requests, { ...request, publicQueueIndex }],
        }))
      }),
    ),
  )
}

/** Resolve the block under the crosshair and enqueue its break for the interaction stage. */
/** WCC owners used for host-facing targeting, read from one shared world revision. */
export type GameplayTargetingSnapshotContext = Readonly<{
  coordinator: WorldCommitCoordinatorApi
  playerOwnerId: ReplicatedOwnerId
  entitiesOwnerId: ReplicatedOwnerId
}>

type GameplayTargetingSnapshots = Readonly<{
  player: ReplicatedSnapshot<typeof PlayerServiceSnapshotSchema>
  entities: ReplicatedSnapshot<typeof GameplayEntityRosterSchema>
}>

const TARGETING_SNAPSHOT_ATTEMPT_LIMIT = 3

const readGameplayTargetingSnapshots = (
  context: GameplayTargetingSnapshotContext,
  attemptsRemaining: number = TARGETING_SNAPSHOT_ATTEMPT_LIMIT,
): Effect.Effect<GameplayTargetingSnapshots, WorldCommitCoordinatorError | Schema.SchemaError> =>
  Effect.gen(function* () {
    const player = yield* readGameplayPlayer(context.coordinator, context.playerOwnerId)
    const entities = yield* context.coordinator.snapshot(
      context.entitiesOwnerId,
      GameplayEntityRosterSchema,
    )
    if (player.revision !== entities.revision) {
      if (attemptsRemaining <= 1) {
        return yield* Effect.fail(new WorldRevisionConflict({
          expected: player.revision,
          actual: entities.revision,
        }))
      }
      return yield* Effect.suspend(() =>
        readGameplayTargetingSnapshots(context, attemptsRemaining - 1),
      )
    }
    return { player, entities }
  })

export type AnimalObservationRadius = number & Brand.Brand<'AnimalObservationRadius'>
export type AnimalObservationRadiusEncoded = number
export const AnimalObservationRadiusSchema: Schema.Codec<AnimalObservationRadius, AnimalObservationRadiusEncoded> =
  Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)).pipe(Schema.brand('AnimalObservationRadius'))
const AnimalObservationTickSchema: Schema.Codec<ReturnType<typeof NonNegativeTickCount>, number> =
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 24000 })).pipe(Schema.brand('NonNegativeTickCount'))
export type AnimalObservation = Readonly<{
  kind: 'cow' | 'pig' | 'sheep' | 'chicken' | 'bee'
  age: 'baby' | 'adult'
  loveTicks: ReturnType<typeof NonNegativeTickCount>
  breedCooldownTicks: ReturnType<typeof NonNegativeTickCount>
  sheared?: boolean
}>
export type AnimalObservationEncoded = Readonly<{
  kind: AnimalObservation['kind']
  age: AnimalObservation['age']
  loveTicks: Schema.Codec.Encoded<typeof AnimalObservationTickSchema>
  breedCooldownTicks: Schema.Codec.Encoded<typeof AnimalObservationTickSchema>
  sheared?: boolean
}>
export const AnimalObservationSchema: Schema.Codec<AnimalObservation, AnimalObservationEncoded> = Schema.Struct({
  kind: Schema.Literals(['cow', 'pig', 'sheep', 'chicken', 'bee']),
  age: Schema.Literals(['baby', 'adult']),
  loveTicks: AnimalObservationTickSchema,
  breedCooldownTicks: AnimalObservationTickSchema,
  sheared: Schema.optionalKey(Schema.Boolean),
})

export const getAnimalsView = (
  context: GameplayTargetingSnapshotContext,
  input: unknown,
): Effect.Effect<ReadonlyArray<AnimalObservation>, WorldCommitCoordinatorError | Schema.SchemaError> =>
  Effect.gen(function* () {
    const radius = yield* Schema.decodeUnknownEffect(AnimalObservationRadiusSchema)(input)
    const snapshots = yield* readGameplayTargetingSnapshots(context)
    const player = snapshots.player.state.pose.feetPosition
    const animals: AnimalObservation[] = []
    for (const entity of snapshots.entities.state.entities) {
      if (entity.dimension !== player.dimension || entity.healthPoints <= 0 ||
        Math.hypot(entity.feetPosition.x - player.x, entity.feetPosition.y - player.y, entity.feetPosition.z - player.z) > radius) continue
      if (entity.kind !== 'cow' && entity.kind !== 'pig' && entity.kind !== 'sheep' && entity.kind !== 'chicken' && entity.kind !== 'bee') continue
      const behaviour = isHostileMobSnapshot(entity.behaviour) ? entity.behaviour.behaviour : entity.behaviour
      const animal = behaviour?._tag === 'EcosystemMob' ? behaviour.animal : undefined
      animals.push(yield* Schema.decodeUnknownEffect(AnimalObservationSchema)({
        kind: entity.kind, age: (animal?.growthTicks ?? 0) > 0 ? 'baby' : 'adult',
        loveTicks: animal?.loveTicks ?? 0, breedCooldownTicks: animal?.breedingCooldownTicks ?? 0,
        ...(entity.kind === 'sheep' ? { sheared: animal?.sheared ?? false } : {}),
      }))
    }
    return animals
  })

export const requestTargetedBlockBreak = (
  state: GameplayFrameState,
  store: ChunkStoreApi,
  context: GameplayTargetingSnapshotContext,
  maxDistance: number = DEFAULT_BLOCK_REACH,
  toolLocation?: StorageLocation,
): Effect.Effect<
  Option.Option<BlockTarget>,
  CameraPoseError | RangeError | BlockTargetInputError | WorldCommitCoordinatorError | Schema.SchemaError
> =>
  Effect.gen(function* () {
    const snapshots = yield* readGameplayTargetingSnapshots(context)
    const pose = snapshots.player.state.pose
    const target = yield* Effect.fromResult(
      targetBlockFromPlayerPose(pose, maxDistance, targetabilityFromStore(store)),
    )
    if (Option.isSome(target)) {
      const lootContext = yield* Ref.get(state.heldTool)
      yield* requestBlockBreak(
        state,
        blockPosition(target.value.position.x, target.value.position.y, target.value.position.z),
        lootContext,
        { dimension: pose.feetPosition.dimension, toolLocation },
      )
    }
    return target
  })

/** The placement twin. Carries WHICH ITEM, which is why it is a second inbox. */
export const requestBlockPlacement = (
  state: GameplayFrameState,
  request: PlacementRequest,
): Effect.Effect<void> =>
  Ref.update(state.pendingPlacements, (pending) => [...pending, request])

/** Enqueue one correlated placement through the same ordered placement inbox. */
export const requestBlockPlacementCommand = (
  state: GameplayFrameState,
  command: BlockPlacementCommand,
): Effect.Effect<void> => Effect.gen(function* () {
  const validated = validateBlockPlacementCommand(command)
  if (Result.isFailure(validated)) {
    yield* recordGameplayStageFailure(state, {
      _tag: 'Failed', operation: 'PlanBuild', subject: 'ItemUse', error: validated.failure,
    })
    return
  }
  yield* Ref.update(state.pendingPlacements, (pending) => [...pending, validated.success])
})

/** Atomically drain correlated placement answers exactly once. */
export const drainBlockPlacementResults = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<BlockPlacementResult>> =>
  Ref.modify(blockPlacementRuntimeFor(state).state, (runtime) => [
    runtime.results,
    { ...runtime, results: [] },
  ])

/** Enqueue one correlated use of the block occupying a cell. */
export const requestBlockUse = (
  state: GameplayFrameState,
  requestId: BlockUseRequestId,
  position: BlockPosition,
): Effect.Effect<void> =>
  Ref.update(state.pendingBlockUses, (pending) => [
    ...pending,
    { requestId, positionKey: blockPositionKeyOf(toKernelPosition(position)) },
  ])

/** Atomically drain completed block-use results exactly once, preserving order. */
export const drainBlockUseResults = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<BlockUseResult>> => Ref.getAndSet(state.blockUseResults, [])

export const requestBlockStateRule = (
  state: GameplayFrameState,
  dimension: Dimension,
  request: BlockStateRuleRequest,
): Effect.Effect<void> =>
  Ref.update(state.pendingBlockStateRules, (pending) => [...pending, { ...request, dimension }])

export const drainBlockStateRuleResults = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<BlockStateRuleResult>> =>
  Ref.getAndSet(state.blockStateRuleResults, [])

export const requestAnimalItemUse = (
  state: GameplayFrameState,
  action: AnimalItemUseRequest['action'],
  requestId: ItemUseRequestId,
  target: EntityId,
  inventory: InteractionInventoryContext,
): Effect.Effect<void, Schema.SchemaError> => Effect.flatMap(
  Schema.decodeUnknownEffect(Schema.Struct({
    action: Schema.Literals(['FeedAnimal', 'ShearAnimal', 'MilkAnimal']), requestId: Schema.String,
    target: EntityIdSchema, inventory: HotbarInventoryContextSchema,
  }))({ action, requestId, target, inventory }),
  (validated) => Ref.update<ReadonlyArray<ItemUseRequest>>(state.pendingItemUses, (pending) => [...pending, validated]),
)

export const requestDropSelectedItem = (
  state: GameplayFrameState,
  requestId: ItemUseRequestId,
  amount: DropSelectedItemRequest['amount'],
  inventory: InteractionInventoryContext,
): Effect.Effect<void, Schema.SchemaError> => Effect.flatMap(
  Schema.decodeUnknownEffect(HotbarInventoryContextSchema)(inventory),
  (validated) => Ref.update<ReadonlyArray<ItemUseRequest>>(state.pendingItemUses, (pending) => [
    ...pending, { action: 'DropSelectedItem', requestId, amount, inventory: validated },
  ]),
)

export const requestPickBlock = (
  state: GameplayFrameState,
  requestId: ItemUseRequestId,
  target: import('../domain/interactions/pick-block-item.js').PickBlockTarget,
  inventory: InteractionInventoryContext,
): Effect.Effect<void, Schema.SchemaError> => Effect.gen(function* () {
  const validatedInventory = yield* Schema.decodeUnknownEffect(HotbarInventoryContextSchema)(inventory)
  const validatedTarget = yield* Schema.decodeUnknownEffect(GameplayPickBlockTargetSchema)(target)
  yield* Ref.update<ReadonlyArray<ItemUseRequest>>(state.pendingItemUses, (pending) => [
    ...pending, { action: 'PickBlock', requestId, target: validatedTarget, inventory: validatedInventory },
  ])
})

/** Enqueue one igniting-item use without exposing the internal position encoding. */
export const requestItemUse = (
  state: GameplayFrameState,
  requestId: ItemUseRequestId,
  position: BlockPosition,
  heldItem: IgnitionItemType,
): Effect.Effect<void> =>
  Ref.update(state.pendingItemUses, (pending) => [
    ...pending,
    { requestId, positionKey: blockPositionKeyOf(toKernelPosition(position)), heldItem },
  ])

/** Enqueue one atomic bucket use with an explicitly declared dimension boundary. */
export const requestBucketUse = (
  state: GameplayFrameState,
  requestId: ItemUseRequestId,
  position: BlockPosition,
  heldItem: BucketItemType,
  activeDimension: Dimension,
  targetDimension: Dimension = activeDimension,
): Effect.Effect<void> => {
  const request: BucketItemUseRequest = {
    action: 'UseBucket',
    requestId,
    positionKey: blockPositionKeyOf(toKernelPosition(position)),
    heldItem,
    activeDimension,
    targetDimension,
  }
  return Ref.update(state.pendingItemUses, (pending) => [...pending, request])
}

/** Queue a fully specified cast intent; actor, bobber and launch state come from the host. */
export const requestFishingCast = (
  state: GameplayFrameState,
  intent: Omit<Extract<FishingItemUseRequest, { readonly action: 'CastFishing' }>, 'action'>,
): Effect.Effect<void> =>
  Ref.update(state.pendingItemUses, (pending) => [
    ...pending,
    { action: 'CastFishing' as const, ...intent, environment: { ...intent.environment } },
  ])

/** Queue explicit progression ticks; the plan API owns Bite, escape and loss-of-water transitions. */
export const requestFishingAdvance = (
  state: GameplayFrameState,
  intent: Omit<Extract<FishingItemUseRequest, { readonly action: 'AdvanceFishing' }>, 'action'>,
): Effect.Effect<void> =>
  Ref.update(state.pendingItemUses, (pending) => [
    ...pending,
    { action: 'AdvanceFishing' as const, ...intent, environment: { ...intent.environment } },
  ])

export const requestFishingCancel = (
  state: GameplayFrameState,
  requestId: ItemUseRequestId,
  actor: EntityId,
): Effect.Effect<void> =>
  Ref.update(state.pendingItemUses, (pending) => [...pending, { action: 'CancelFishing' as const, requestId, actor }])

export const requestFishingReel = (
  state: GameplayFrameState,
  requestId: ItemUseRequestId,
  actor: EntityId,
  toolLocation?: StorageLocation,
): Effect.Effect<void> => {
  const request: Extract<FishingItemUseRequest, { readonly action: 'ReelFishing' }> = {
    action: 'ReelFishing',
    requestId,
    actor,
    ...(toolLocation === undefined ? {} : { toolLocation }),
  }
  return Ref.update(state.pendingItemUses, (pending) => [...pending, request])
}

export const requestCollectBrewingBottle = (
  state: GameplayFrameState,
  request: Omit<CollectBrewingBottleRequest, 'action'>,
): Effect.Effect<void> =>
  Ref.update(state.pendingItemUses, (pending) => [...pending, { action: 'CollectBrewingBottle' as const, ...request }])

/** Queue a validated pearl throw for atomic settlement by the interaction stage. */
export const requestEnderPearlThrow = (
  state: GameplayFrameState,
  request: EnderPearlThrowRequest,
): Effect.Effect<void, Schema.SchemaError> =>
  Effect.gen(function* () {
    const decoded = yield* Effect.fromResult(Schema.decodeUnknownResult(EnderPearlThrowRequestSchema)(request))
    yield* Ref.update(state.pendingPearlThrows, (pending) => [...pending, decoded])
  })

/** Enqueue a hoe use against the targeted ground cell. */
export const requestSoilTill = (
  state: GameplayFrameState,
  requestId: ItemUseRequestId,
  position: BlockPosition,
  heldItem: HoeItemType,
): Effect.Effect<void> => {
  const request: FarmingItemUseRequest = {
    action: 'TillSoil',
    requestId,
    positionKey: blockPositionKeyOf(toKernelPosition(position)),
    heldItem,
  }
  return Ref.update(state.pendingItemUses, (pending) => [...pending, request])
}

/** Enqueue bone meal against the targeted crop cell. */
export const requestBoneMeal = (
  state: GameplayFrameState,
  requestId: ItemUseRequestId,
  position: BlockPosition,
): Effect.Effect<void> => {
  const request: FarmingItemUseRequest = {
    action: 'ApplyBoneMeal',
    requestId,
    positionKey: blockPositionKeyOf(toKernelPosition(position)),
    heldItem: 'bone_meal',
  }
  return Ref.update(state.pendingItemUses, (pending) => [...pending, request])
}

/** Enqueue planting a potato into the soil cell. */
export const requestPotatoPlanting = (
  state: GameplayFrameState,
  requestId: ItemUseRequestId,
  position: BlockPosition,
): Effect.Effect<void> => {
  const request: FarmingItemUseRequest = {
    action: 'PlantPotato',
    requestId,
    positionKey: blockPositionKeyOf(toKernelPosition(position)),
    heldItem: 'potato',
  }
  return Ref.update(state.pendingItemUses, (pending) => [...pending, request])
}

/** Enqueue planting any crop seed into the soil cell. */
export const requestCropPlanting = (
  state: GameplayFrameState,
  requestId: ItemUseRequestId,
  position: BlockPosition,
  heldItem: ItemType,
): Effect.Effect<void> => {
  const request: FarmingItemUseRequest = {
    action: 'PlantCrop',
    requestId,
    positionKey: blockPositionKeyOf(toKernelPosition(position)),
    heldItem,
  }
  return Ref.update(state.pendingItemUses, (pending) => [...pending, request])
}

/** Resolve host-owned crop maturity into drops that the host can add to inventory. */
export const requestPotatoHarvest = (
  state: GameplayFrameState,
  requestId: ItemUseRequestId,
  position: BlockPosition,
  roll: number,
): Effect.Effect<void> => {
  if (!Number.isFinite(roll) || roll < 0 || roll >= 1) {
    return recordGameplayRequestFault(state, 'ItemUse', requestId, 'InvalidCropRoll')
  }
  const request: FarmingItemUseRequest = {
    action: 'HarvestPotato',
    requestId,
    positionKey: blockPositionKeyOf(toKernelPosition(position)),
    roll,
  }
  return Ref.update(state.pendingItemUses, (pending) => [...pending, request])
}

/** Eat one item from the given inventory slot, drawing one deterministic status-effect roll. */
export const requestFoodUse = (
  state: GameplayFrameState,
  requestId: ItemUseRequestId,
  heldItem: ItemType,
  vitals: FoodUseRequest['vitals'],
  slot: Extract<StorageLocation, { readonly _tag: 'Inventory' }>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const seed = yield* Ref.get(state.rollSeed)
    // The internal frame seed and fixed one-roll batch guarantee an existing sample.
    const sampled = Result.getOrThrow(Result.flatMap(drawRolls(seed, 1), (batch) =>
      Result.map(rollAt(batch, 0), (effectRoll) => ({ seed: batch.seed, effectRoll })),
    ))
    yield* Ref.set(state.rollSeed, sampled.seed)

    const request: FarmingItemUseRequest = {
      action: 'EatFood',
      requestId,
      heldItem,
      vitals,
      effectRoll: sampled.effectRoll,
      slot,
    }
    yield* Ref.update(state.pendingItemUses, (pending) => [...pending, request])
  })

/** Plan bounded progress for a host-owned furnace snapshot. */
export const requestFurnaceAdvance = (
  state: GameplayFrameState,
  requestId: ItemUseRequestId,
  furnace: FurnaceState,
  deltaTimeSecs: number,
): Effect.Effect<void> => {
  const request: FurnaceItemUseRequest = {
    action: 'AdvanceFurnace',
    requestId,
    state: furnace,
    deltaTimeSecs,
  }
  return Ref.update(state.pendingItemUses, (pending) => [...pending, request])
}

/** Drain completed item-use results exactly once, preserving request order. */
export const drainItemUseResults = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<ItemUseResult>> => Ref.getAndSet(state.itemUseResults, [])

export const requestUseEmptyMap = (
  state: GameplayFrameState,
  requestId: ItemUseRequestId,
  slotIndex: HeldInventorySlotIndex,
): Effect.Effect<void> => Ref.update(state.pendingItemUses, (pending) => [
  ...pending, { action: 'UseEmptyMap', requestId, slotIndex, attempts: 0 } satisfies MapItemUseRequest,
])

/** Replace one destination dimension's known-portal snapshot for subsequent crossings. */
export const setPortalCandidates = (
  state: GameplayFrameState,
  dimension: Dimension,
  candidates: ReadonlyArray<BlockPosition>,
): Effect.Effect<void> =>
  Ref.update(state.portalCandidates, (current) => {
    const next = new Map(current)
    next.set(dimension, [...candidates])
    return next
  })

/** Atomically drain completed portal crossings exactly once, preserving order. */
export const drainPortalTravels = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<PortalTravelEvent>> => Ref.getAndSet(state.portalTravels, [])

/** Atomically drain completed End crossings exactly once. */
export const drainEndPortalTravels = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<EndPortalTravelEvent>> => Ref.getAndSet(state.endPortalTravels, [])

/**
 * Destructively drain evaluated fluid cells at most once, preserving order.
 *
 * This is not end-to-end exactly-once delivery: entries are removed when this
 * Effect returns them, even if the caller subsequently fails to process them.
 */
export const drainFluidUpdates = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<FluidWorkItem>> => Ref.getAndSet(state.fluidUpdates, [])

/** Enqueue one legacy, uncorrelated bow release for the interaction stage. */
export function requestBowShot(
  state: GameplayFrameState,
  request: BowShotRequest,
): Effect.Effect<void>
/** Enqueue one correlated release whose result tells the host whether to spend an arrow. */
export function requestBowShot(
  state: GameplayFrameState,
  requestId: BowShotRequestId,
  request: Omit<BowShotRequest, 'requestId'>,
): Effect.Effect<void>
export function requestBowShot(
  state: GameplayFrameState,
  requestOrId: BowShotRequest | BowShotRequestId,
  correlatedRequest?: Omit<BowShotRequest, 'requestId'>,
): Effect.Effect<void> {
  if (typeof requestOrId !== 'string') {
    const reason = invalidBowShotInputReason(requestOrId)
    if (reason !== undefined) {
      return recordGameplayRequestFault(state, 'ItemUse', requestOrId.requestId, reason)
    }
    return Ref.update(state.pendingBowShots, (pending) => [...pending, { ...requestOrId }])
  }
  if (correlatedRequest === undefined) {
    return Effect.die(new Error('requestBowShot: a correlated request requires shot geometry'))
  }

  const request: BowShotRequest = { ...correlatedRequest, requestId: requestOrId }
  const reason = invalidBowShotInputReason(request)
  if (reason !== undefined) {
    return recordGameplayRequestFault(state, 'ItemUse', request.requestId, reason)
  }

  return Ref.update(state.pendingBowShots, (pending) => [...pending, request])
}

const invalidBowShotInputReason = (
  request: BowShotRequest,
): 'InvalidBowChargeSecs' | 'InvalidBowPowerLevel' | undefined => {
  if (!Number.isFinite(request.chargeSecs) || request.chargeSecs < 0) {
    return 'InvalidBowChargeSecs'
  }
  if (Object.hasOwn(request, 'powerLevel') &&
    (typeof request.powerLevel !== 'number' || Result.isFailure(EnchantmentLevel.result(request.powerLevel)))) {
    return 'InvalidBowPowerLevel'
  }
  return undefined
}

/** Atomically drain completed bow releases exactly once, preserving request order. */
export const drainBowShotResults = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<BowShotResult>> => Ref.getAndSet(state.bowShotResults, [])

/** Push a mob on the next entity simulation tick, for a hit the host resolved itself. */
export const requestMobKnockback = (
  state: GameplayFrameState,
  knockback: MobKnockback,
): Effect.Effect<void> =>
  Ref.update(state.pendingMobKnockbacks, (pending) => [...pending, knockback])

/** Atomically drain completed correlated melee attacks exactly once, preserving request order. */
export const drainMeleeAttackResults = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<GameplayMeleeAttackResult>> =>
  Ref.getAndSet(state.meleeAttackResults, [])

/** Enqueue one melee swing for the next interaction stage. */
export const requestMeleeAttack = (
  state: GameplayFrameState,
  request: MeleeAttackRequest,
): Effect.Effect<void> =>
  Ref.update(state.pendingMeleeAttacks, (pending) => [...pending, request])

/** Queue the player's shield blocking state for the next entity simulation tick. */
export const requestShieldBlocking = (
  state: GameplayFrameState,
  intent: ShieldBlockingIntent,
): Effect.Effect<void> =>
  Ref.update(state.pendingShieldBlocking, (pending) => [...pending, intent])

export type TargetedPrimaryAttackResult =
  | { readonly _tag: 'Melee'; readonly target: ShotHit; readonly requestId: string }
  | { readonly _tag: 'Block'; readonly target: BlockTarget }
  | { readonly _tag: 'None' }

export type TargetedPrimaryAttackResolution =
  | {
      readonly _tag: 'Melee'
      readonly target: ShotHit
      readonly request: MeleeAttackRequest
    }
  | { readonly _tag: 'Block'; readonly target: BlockTarget }
  | { readonly _tag: 'None' }

export type TargetedPrimaryAttackOptions = {
  readonly meleeReach?: MeleeAttackRequest['reach']
  readonly meleeDamage?: number
  /** Attacker motion forwarded to the melee request; omitting it keeps the swing non-critical. */
  readonly meleeMotion?: MeleeAttackRequest['motion']
  readonly blockReach?: number
  readonly toolLocation?: StorageLocation
}

const TargetedPrimaryAttackNumericOptionsSchema = Schema.Struct({
  blockReach: Schema.optionalKey(Schema.Number),
  meleeReach: Schema.optionalKey(Schema.Number),
  meleeDamage: Schema.optionalKey(Schema.Number),
})

/** Resolve one primary click without mutating either gameplay inbox. */
const resolveTargetedPrimaryAttackWithSnapshots = (
  store: ChunkStoreApi,
  context: GameplayTargetingSnapshotContext,
  options: TargetedPrimaryAttackOptions,
) =>
  Effect.gen(function* () {
    yield* Schema.decodeUnknownEffect(TargetedPrimaryAttackNumericOptionsSchema)(options)
    const snapshots = yield* readGameplayTargetingSnapshots(context)
    const pose = snapshots.player.state.pose
    const blockTarget = yield* Effect.fromResult(
      targetBlockFromPlayerPose(
        pose,
        options.blockReach ?? DEFAULT_BLOCK_REACH,
        targetabilityFromStore(store),
      ),
    )
    const direction = yield* Effect.fromResult(forwardVector(pose))
    const request: MeleeAttackRequest = {
      origin: {
        ...pose.feetPosition,
        y: PositionAxis(pose.feetPosition.y + EYE_LEVEL_OFFSET),
      },
      direction,
      reach: options.meleeReach ?? DEFAULT_MELEE_REACH,
      damage: options.meleeDamage ?? DEFAULT_MELEE_DAMAGE,
      ...(options.meleeMotion === undefined ? {} : { motion: options.meleeMotion }),
      ...(Option.isSome(blockTarget) ? { hitDistance: blockTarget.value.distance } : {}),
    }
    const entitiesInPlayerDimension = snapshots.entities.state.entities.filter(
      (entity) => entity.dimension === pose.feetPosition.dimension,
    )
    const meleeHit = meleeTargetBeforeBlock(
      entitiesInPlayerDimension,
      request,
      Option.isSome(blockTarget) ? blockTarget.value.distance : undefined,
    )
    const target = yield* Effect.fromResult(meleeHit)

    const resolution: TargetedPrimaryAttackResolution = target !== undefined
      ? { _tag: 'Melee', target, request }
      : Option.isSome(blockTarget)
        ? { _tag: 'Block', target: blockTarget.value }
        : { _tag: 'None' }
    return { resolution, dimension: pose.feetPosition.dimension }
  })

export const resolveTargetedPrimaryAttack = (
  store: ChunkStoreApi,
  context: GameplayTargetingSnapshotContext,
  options: TargetedPrimaryAttackOptions = {},
): Effect.Effect<
  TargetedPrimaryAttackResolution,
  CameraPoseError | RangeError | BlockTargetInputError | MeleeTargetInputFailure | WorldCommitCoordinatorError | Schema.SchemaError
> =>
  Effect.map(
    resolveTargetedPrimaryAttackWithSnapshots(store, context, options),
    ({ resolution }) => resolution,
  )

export const requestTargetedAnimalItemUse = (
  state: GameplayFrameState,
  store: ChunkStoreApi,
  context: GameplayTargetingSnapshotContext,
  input: unknown,
): Effect.Effect<void, CameraPoseError | RangeError | BlockTargetInputError | MeleeTargetInputFailure | WorldCommitCoordinatorError | Schema.SchemaError> =>
  Effect.gen(function* () {
    const request = yield* Schema.decodeUnknownEffect(Schema.Struct({
      action: Schema.Literals(['FeedAnimal', 'ShearAnimal', 'MilkAnimal']), requestId: Schema.String,
      inventory: HotbarInventoryContextSchema,
    }))(input)
    const { resolution } = yield* resolveTargetedPrimaryAttackWithSnapshots(store, context, {})
    if (resolution._tag !== 'Melee') return
    yield* requestAnimalItemUse(state, request.action, request.requestId, resolution.target.id, request.inventory)
  })

/** Resolve one primary click and enqueue exactly one kind of interaction, if any. */
export const requestTargetedPrimaryAttack = (
  state: GameplayFrameState,
  store: ChunkStoreApi,
  context: GameplayTargetingSnapshotContext,
  options: TargetedPrimaryAttackOptions = {},
): Effect.Effect<
  TargetedPrimaryAttackResult,
  CameraPoseError | RangeError | BlockTargetInputError | MeleeTargetInputFailure | WorldCommitCoordinatorError | Schema.SchemaError
> =>
  Effect.gen(function* () {
    const { resolution, dimension } = yield* resolveTargetedPrimaryAttackWithSnapshots(
      store,
      context,
      options,
    )

    if (resolution._tag === 'Melee') {
      const requestSequence = yield* Ref.modify(state.nextTargetedMeleeRequestId, (next) => [next, next + 1])
      const requestId = `targeted-melee-${requestSequence}`
      yield* requestMeleeAttack(state, {
        ...resolution.request,
        requestId,
        ...(options.toolLocation === undefined ? {} : { toolLocation: options.toolLocation }),
      })
      return { _tag: 'Melee', target: resolution.target, requestId } satisfies TargetedPrimaryAttackResult
    }
    if (resolution._tag === 'Block') {
      const lootContext = yield* Ref.get(state.heldTool)
      yield* requestBlockBreak(
        state,
        blockPosition(resolution.target.position.x, resolution.target.position.y, resolution.target.position.z),
        lootContext,
        { dimension, toolLocation: options.toolLocation },
      )
      return resolution
    }
    return resolution
  })

/** Enqueue one deterministic mob spawn candidate for the entities stage. */
export const requestMobSpawn = (
  state: GameplayFrameState,
  attempt: MobSpawnAttempt,
): Effect.Effect<void> =>
  Ref.update(state.spawnAttempts, (pending) => [...pending, attempt])

/** Drain player damage computed by hostile contact and explosions. */
export const drainPlayerDamages = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<PlayerDamageEvent>> => Ref.getAndSet(state.playerDamages, [])

export const requestStatusEffect = (
  state: GameplayFrameState,
  application: StatusEffectApplication,
): Effect.Effect<void, StatusEffectApplicationError> =>
  Effect.gen(function* () {
    const validated = yield* Effect.fromResult(validateStatusEffectApplication(application))
    yield* Ref.update(state.pendingStatusEffects, (pending) => [...pending, validated])
  })

export const drainPlayerHeals = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<PlayerHealingEvent>> => Ref.getAndSet(state.playerHeals, [])

export const getPlayerMovementSpeedMultiplier = (
  state: GameplayFrameState,
): Effect.Effect<number> => Ref.get(state.playerMovementSpeedMultiplier)

export const getPlayerStatusEffectModifiers = (
  state: GameplayFrameState,
): Effect.Effect<StatusEffectModifiers> => Ref.get(state.playerStatusEffectModifiers)

export const applyStatusEffectInstantEffects = (
  vitals: Vitals,
  effects: ReadonlyArray<Exclude<StatusEffectInstantEffect, { type: 'instant_damage' }>>,
): Result.Result<Vitals, never> => {
  // Bounded amplifiers keep these quantities finite. Instant Damage is not an
  // input: the status stage applies it through absorption, which owns the
  // damage multiplier.
  let next = vitals
  for (const effect of effects) {
    const level = effect.amplifier + 1
    if (effect.type === 'instant_health') {
      const amount = HealthAmount.result(4 * 2 ** effect.amplifier)
      next = healVitals(next, Result.getOrThrow(amount))
    } else {
      const nutrition = FoodNutrition.result(2 * level)
      const saturation = SaturationModifier.result(1)
      next = eatVitals(next, Result.getOrThrow(nutrition), Result.getOrThrow(saturation))
    }
  }
  return Result.succeed(next)
}

export const snapshotStatusEffects = (
  _state: GameplayFrameState,
  commit: GameplayStageCommitServices,
): Effect.Effect<StatusEffectState, WorldCommitCoordinatorError | Schema.SchemaError> =>
  Effect.map(
    commit.coordinator.snapshot(commit.statusEffectsOwnerId ?? GAMEPLAY_STATUS_EFFECTS_OWNER_ID, StatusEffectStateSchema),
    ({ state }) => state,
  )

export const restoreStatusEffects = (
  state: GameplayFrameState,
  snapshot: StatusEffectState,
  commit: GameplayStageCommitServices,
): Effect.Effect<void, WorldCommitCoordinatorError | Schema.SchemaError> =>
  Effect.gen(function* () {
    const ownerId = commit.statusEffectsOwnerId ?? GAMEPLAY_STATUS_EFFECTS_OWNER_ID
    const decoded = yield* Effect.fromResult(Schema.decodeUnknownResult(ValidatedStatusEffectStateSchema)(snapshot))
    const observed = yield* commit.coordinator.observe(ownerId, StatusEffectStateSchema, [])
    yield* commit.coordinator.commit({
      expectedRevision: observed.revision,
      expectedDimensions: [],
      changes: [{ ownerId, state: decoded }],
    })
    yield* Ref.set(state.playerMovementSpeedMultiplier, decoded.effects.some((effect) => effect.type === 'speed')
      ? SPEED_MOVEMENT_MULTIPLIER
      : 1)
    yield* Ref.set(state.playerStatusEffectModifiers, statusEffectModifiers(decoded))
  })

const enqueueBrewingRequest = (
  state: GameplayFrameState,
  request: BrewingItemUseRequest,
): Effect.Effect<void, Schema.SchemaError> =>
  Effect.gen(function* () {
    const decoded = yield* Effect.fromResult(Schema.decodeUnknownResult(GameplayBrewingItemUseRequestSchema)(request))
    yield* Ref.update(state.pendingItemUses, (pending) => [...pending, decoded])
  })

export const insertBrewingFuel = (
  state: GameplayFrameState,
  requestId: ItemUseRequestId,
): Effect.Effect<void, Schema.SchemaError> => enqueueBrewingRequest(state, {
  action: 'InsertBrewingFuel',
  requestId,
})

export const insertBrewingBottle = (
  state: GameplayFrameState,
  requestId: ItemUseRequestId,
  bottleIndex: number,
  bottle: BrewingBottle,
): Effect.Effect<void, Schema.SchemaError> => enqueueBrewingRequest(state, {
  action: 'InsertBrewingBottle',
  requestId,
  bottleIndex,
  bottle,
})

export const insertBrewingIngredient = (
  state: GameplayFrameState,
  requestId: ItemUseRequestId,
  ingredient: BrewingIngredient,
): Effect.Effect<void, Schema.SchemaError> => enqueueBrewingRequest(state, {
  action: 'InsertBrewingIngredient',
  requestId,
  ingredient,
})

export const collectBrewingPotion = (
  state: GameplayFrameState,
  request: Omit<CollectBrewingBottleRequest, 'action'>,
): Effect.Effect<void, Schema.SchemaError> =>
  Effect.gen(function* () {
    const decoded = yield* Effect.fromResult(Schema.decodeUnknownResult(CollectBrewingBottleRequestSchema)({
      action: 'CollectBrewingBottle',
      ...request,
    }))
    yield* Ref.update(state.pendingItemUses, (pending) => [...pending, decoded])
  })

export const useBrewingPotion = (
  state: GameplayFrameState,
  request: Omit<Extract<BrewingItemUseRequest, { readonly action: 'DrinkPotion' }>, 'action'>,
): Effect.Effect<void, Schema.SchemaError> => enqueueBrewingRequest(state, {
  action: 'DrinkPotion',
  ...request,
})

const stepStatusEffects = (
  state: GameplayFrameState,
  commit: GameplayStageCommitServices | undefined,
  dt: DeltaTimeSecs,
): Effect.Effect<void> => Effect.gen(function* () {
    const applications = yield* Ref.get(state.pendingStatusEffects)
    if (commit === undefined || commit.statusEffectsOwnerId === undefined) {
      if (applications.length > 0) {
        yield* recordGameplayUnsupportedOperation(state, {
          _tag: 'Unsupported', action: 'Brewing', reason: 'OwnerRegistrationUnavailable',
        })
      }
      return
    }
    const observed = yield* Effect.result(commit.coordinator.observe(
      commit.statusEffectsOwnerId,
      ValidatedStatusEffectStateSchema,
      [],
    ))
    if (Result.isFailure(observed)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Brewing', error: observed.failure,
      })
      return
    }
    const current = observed.success.state
    if (applications.length === 0 && current.effects.length === 0) {
      yield* Ref.set(state.playerMovementSpeedMultiplier, 1)
      yield* Ref.set(state.playerStatusEffectModifiers, statusEffectModifiers(emptyStatusEffectState()))
      return
    }
    let applied = current
    const instantEffects: Array<StatusEffectInstantEffect> = []
    for (const application of applications) {
      const outcome = applyStatusEffectToValidatedState(applied, application)
      applied = outcome.state
      instantEffects.push(...outcome.instantEffects)
    }
    const ticked = tickStatusEffects(applied, dt)
    if (Result.isFailure(ticked)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'CandidateBuild', subject: 'Brewing', error: ticked.failure,
      })
      return
    }
    const tick = ticked.success
    let status = applied
    const changes: Array<ReplicatedOwnerCandidate> = []
    let heals: ReadonlyArray<PlayerHealingEvent> = []
    if (
      instantEffects.length > 0 || tick.poisonPulses > 0 || tick.regenerationPulses > 0 ||
      tick.witherPulses > 0 || tick.hungerExhaustion > 0
    ) {
      if (commit.vitalsOwnerId === undefined) {
        yield* recordGameplayUnsupportedOperation(state, {
          _tag: 'Unsupported', action: 'PlayerDamage', reason: 'OwnerRegistrationUnavailable',
        })
        return
      }
      const vitalsObserved = yield* Effect.result(commit.coordinator.observe(
        commit.vitalsOwnerId,
        ExperienceOrbVitalsOwnerSnapshotSchema,
        [],
      ))
      if (Result.isFailure(vitalsObserved)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Vitals', error: vitalsObserved.failure,
        })
        return
      }
      if (vitalsObserved.success.revision !== observed.success.revision) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Vitals',
          error: new WorldRevisionConflict({
            expected: observed.success.revision,
            actual: vitalsObserved.success.revision,
          }),
        })
        return
      }
      let vitals = vitalsObserved.success.state.vitals
      const initialModifiers = statusEffectModifiers(status)
      const hurts = tick.poisonPulses + tick.witherPulses > 0 ||
        instantEffects.some(({ type }) => type === 'instant_damage')
      const storage = hurts
        ? yield* Effect.result(commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema))
        : undefined
      if (storage !== undefined && Result.isFailure(storage)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Vitals', error: storage.failure,
        })
        return
      }
      // Magic and wither damage pass through armour points but not through Protection.
      const protection = storage === undefined
        ? 1
        : enchantmentProtectionFactor(enchantmentSourcesForEquipment(storage.success.state.equipment), 'generic')
      for (const effect of instantEffects) {
        if (effect.type !== 'instant_damage') {
          vitals = Result.getOrThrow(applyStatusEffectInstantEffects(vitals, [effect]))
          continue
        }
        const absorbed = absorbStatusEffectDamage(status, vitals.healthPoints > 0 ? 6 * 2 ** effect.amplifier * initialModifiers.damageTakenMultiplier * protection : 0)
        status = absorbed.state
        if (absorbed.damage > 0) {
          vitals = applyVitalsDamage(vitals, {
            amount: Result.getOrThrow(DamageAmount.result(absorbed.damage)),
            cause: Result.getOrThrow(DamageCause.result('generic')),
          })
        }
      }
      let elapsed = 0
      while (elapsed < dt) {
        const remaining = dt - elapsed
        const nextEvent = nextStatusEffectEventSecs(status, Result.getOrThrow(DeltaTimeSecs.result(remaining)))
        // Roundoff can leave an effect shorter than the next representable elapsed time.
        const slice = elapsed + nextEvent === elapsed
          ? Math.min(remaining, Math.abs(elapsed) * Number.EPSILON)
          : nextEvent
        const step = Result.getOrThrow(tickStatusEffects(status, Result.getOrThrow(DeltaTimeSecs.result(slice))))
        status = step.state
        for (let index = 0; index < step.regenerationPulses; index += 1) {
          const amount = Result.getOrThrow(HealthAmount.result(REGENERATION_HEAL_POINTS))
          vitals = healVitals(vitals, amount)
        }
        const damagePulses = step.poisonPulses + step.witherPulses
        if (step.modifiers.damageTakenMultiplier > 0) {
          for (let index = 0; index < damagePulses; index += 1) {
            const absorbed = absorbStatusEffectDamage(status, vitals.healthPoints > 0 ? POISON_DAMAGE_POINTS * step.modifiers.damageTakenMultiplier * protection : 0)
            status = absorbed.state
            const healthDamage = index < step.poisonPulses
              ? Math.min(absorbed.damage, Math.max(0, vitals.healthPoints - 1))
              : absorbed.damage
            if (healthDamage > 0) {
              const amount = Result.getOrThrow(DamageAmount.result(healthDamage))
              const causeValue = index < step.poisonPulses ? 'poison' : 'wither'
              const cause = Result.getOrThrow(DamageCause.result(causeValue))
              vitals = applyVitalsDamage(vitals, { amount, cause })
            }
          }
        }
        elapsed += slice
      }
      if (tick.hungerExhaustion > 0) {
        const amount = ExhaustionAmount.result(tick.hungerExhaustion)
        if (Result.isFailure(amount)) {
          yield* recordGameplayStageFailure(state, {
            _tag: 'Failed', operation: 'CandidateBuild', subject: 'Vitals', error: amount.failure,
          })
          return
        }
        vitals = addVitalsExhaustion(vitals, amount.success)
      }
      changes.push({ ownerId: commit.vitalsOwnerId, state: { vitals } })
      heals = Array.from({ length: tick.regenerationPulses }, () => ({
        _tag: 'StatusEffect' as const,
        effect: 'regeneration' as const,
        amount: REGENERATION_HEAL_POINTS,
        maximumHealthPoints: PLAYER_MAXIMUM_HEALTH_POINTS,
      }))
    }
    status = Schema.decodeUnknownSync(ValidatedStatusEffectStateSchema)({
      ...tick.state,
      ...(status.absorptionHealthPoints === undefined || !tick.state.effects.some(({ type }) => type === 'absorption')
        ? {} : { absorptionHealthPoints: status.absorptionHealthPoints }),
    })
    changes.push({ ownerId: commit.statusEffectsOwnerId, state: status })
    const committed = yield* Effect.result(commit.coordinator.commit({
      expectedRevision: observed.success.revision,
      expectedDimensions: [],
      changes,
    }))
    if (Result.isFailure(committed)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'WorldCommit', subject: 'Brewing', error: committed.failure,
      })
      return
    }
    if (applications.length > 0) {
      yield* Ref.update(state.pendingStatusEffects, (pending) => pending.slice(applications.length))
    }
    yield* Ref.set(state.playerMovementSpeedMultiplier, tick.movementSpeedMultiplier)
    yield* Ref.set(state.playerStatusEffectModifiers, statusEffectModifiers(status))
    if (heals.length > 0) yield* Ref.update(state.playerHeals, (pending) => [...pending, ...heals])
  })

export const requestVillagerTrade = (
  state: GameplayFrameState,
  request: VillagerTradeRequest,
): Effect.Effect<void> =>
  Ref.update(state.pendingVillagerTrades, (pending) => [...pending, request])

export const drainVillagerTradeResults = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<VillagerTradeResult>> =>
  Ref.getAndSet(state.villagerTradeResults, [])

/** Snapshot the deterministic fire state for host persistence. */
export const snapshotFireLifecycle = (
  state: GameplayFrameState,
): Effect.Effect<FireLifecycleSnapshot, FireLifecycleFailure> =>
  Effect.gen(function* () {
    const current = yield* Ref.get(state.fireLifecycle)
    const accumulatorRef = yield* fireTickAccumulatorFor(state.fireLifecycle)
    const accumulator = yield* Ref.get(accumulatorRef)
    return yield* Effect.fromResult(makeFireLifecycleSnapshot(current, accumulator))
  })

/** Restore a previously persisted fire state without retaining host-owned references. */
export const restoreFireLifecycle = (
  state: GameplayFrameState,
  snapshot: FireLifecycleSnapshot,
): Effect.Effect<void, FireLifecycleFailure> =>
  Effect.gen(function* () {
    const restored = yield* Effect.fromResult(restoreFireLifecycleSnapshot(snapshot))
    yield* Ref.set(state.fireLifecycle, restored.state)
    const accumulatorRef = yield* fireTickAccumulatorFor(state.fireLifecycle)
    yield* Ref.set(
      accumulatorRef,
      restored.tickAccumulatorSecs,
    )
  })

/** Replace the host-observed weather exposure snapshot for the next frame. */
export const submitWeatherGameplayInput = (
  state: GameplayFrameState,
  input: WeatherGameplayInput,
): Effect.Effect<void> => Ref.set(state.weatherGameplayInput, input)

/** Atomically drain weather consequences exactly once in production order. */
export const drainWeatherGameplayEvents = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<WeatherGameplayEvent>> =>
  Ref.getAndSet(state.weatherGameplayEvents, [])

export const snapshotWeatherGameplay = (
  state: GameplayFrameState,
): Effect.Effect<WeatherGameplayState> =>
  Ref.get(state.weatherGameplay).pipe(
    Effect.map((snapshot) => ({
      seed: snapshot.seed,
      lastProcessedTick: snapshot.lastProcessedTick,
      chargedCreepers: [...snapshot.chargedCreepers],
    })),
  )

export const restoreWeatherGameplay = (
  state: GameplayFrameState,
  snapshot: WeatherGameplayState,
): Effect.Effect<void> =>
  Ref.set(state.weatherGameplay, {
    seed: snapshot.seed >>> 0,
    lastProcessedTick: snapshot.lastProcessedTick,
    chargedCreepers: [...snapshot.chargedCreepers],
  })

const firePositionKey = (position: FirePosition): string =>
  `${position.x},${position.y},${position.z}`

const FIRE_SNAPSHOT_OFFSETS = [
  [0, 0, 0],
  [0, -1, 0],
  [0, 1, 0],
  [-1, 0, 0],
  [1, 0, 0],
  [0, 0, -1],
  [0, 0, 1],
] as const

/** Extinguish a loaded fire cell, committing logical state only after the world write succeeds. */
export const requestFireExtinguish = (
  state: GameplayFrameState,
  position: FirePosition,
  context: Readonly<{
    coordinator: WorldCommitCoordinatorApi
    dimension: Dimension
    changes: ReadonlyArray<ReplicatedOwnerCandidate>
  }>,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const current = yield* Ref.get(state.fireLifecycle)
    if (!current.fires.some((active) => firePositionKey(active.position) === firePositionKey(position))) {
      return false
    }
    const air = blockIdOf('air')
    /* v8 ignore start -- `air` is a registered BlockType. */
    if (Option.isNone(air)) return false
    /* v8 ignore stop */

    const [expectedRevision, expectedDimensionRevision] = yield* Effect.all([
      context.coordinator.revision,
      context.coordinator.dimensionRevision(context.dimension),
    ])
    const committed = yield* commitBlockEdits(
      context,
      expectedRevision,
      expectedDimensionRevision,
      [{ position, block: air.value }],
    )
    if (Result.isFailure(committed)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed',
        operation: 'WorldCommit',
        subject: 'Fire',
        error: committed.failure,
      })
      return false
    }

    yield* Ref.set(state.fireLifecycle, extinguishFire(current, position))
    const disturbed = committed.success.blockChanges.map((change) =>
      blockPositionKeyOf(change.position),
    )
    if (disturbed.length > 0) {
      yield* Ref.update(state.fallingBlocks, (queue) => disturb(queue, disturbed))
    }
    return true
  })

const stepFireTick = (
  state: GameplayFrameState,
  store: ChunkStoreApi,
  playerState: Schema.Schema.Type<typeof PlayerServiceSnapshotSchema>,
  context: Readonly<{
    coordinator: WorldCommitCoordinatorApi
    dimension: Dimension
    playerStorageOwnerId: ReplicatedOwnerId
    statusEffectsOwnerId: ReplicatedOwnerId | undefined
    vitalsOwnerId: ReplicatedOwnerId | undefined
    entitiesOwnerId: ReplicatedOwnerId | undefined
    droppedItemsOwnerId: ReplicatedOwnerId | undefined
    playerInvulnerable: boolean
  }>,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const current = yield* Ref.get(state.fireLifecycle)

    const [expectedRevision, expectedDimensionRevision] = yield* Effect.all([
      context.coordinator.revision,
      context.coordinator.dimensionRevision(context.dimension),
    ])
    const activeKeys = new Set(current.fires.map((fire) => firePositionKey(fire.position)))
    const burningIds = new Set((current.burningActors ?? []).map((actor) => actor.id))
    const survivalResult = yield* Effect.result(state.survivalHunger.snapshot)
    if (Result.isFailure(survivalResult)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'Vitals',
        error: survivalResult.failure,
      })
      return false
    }
    const survival = survivalResult.success
    if (context.entitiesOwnerId === undefined) {
      yield* recordGameplayUnsupportedOperation(state, {
        _tag: 'Unsupported',
        action: 'FireEntityDamage',
        reason: 'OwnerRegistrationUnavailable',
      })
      return false
    }
    const entitySnapshotResult = yield* Effect.result(context.coordinator.snapshot(
      context.entitiesOwnerId,
      GameplayEntityRosterSchema,
    ))
    if (Result.isFailure(entitySnapshotResult)) {
      if (entitySnapshotResult.failure._tag === 'ReplicatedOwnerUnknown') {
        yield* recordGameplayUnsupportedOperation(state, {
          _tag: 'Unsupported',
          action: 'FireEntityDamage',
          reason: 'OwnerRegistrationUnavailable',
        })
      } else {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed',
          operation: 'OwnerSnapshot',
          subject: 'Fire',
          error: entitySnapshotResult.failure,
        })
      }
      return false
    }
    if (entitySnapshotResult.success.revision !== expectedRevision) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed',
        operation: 'CandidateBuild',
        subject: 'Fire',
        error: new WorldRevisionConflict({
          expected: expectedRevision,
          actual: entitySnapshotResult.success.revision,
        }),
      })
      return false
    }
    const feet = playerState.pose.feetPosition
    const playerContactPosition = {
      x: Math.floor(feet.x),
      y: Math.floor(feet.y),
      z: Math.floor(feet.z),
    }
    const rosterEntities = entitySnapshotResult.success.state.entities
    const entityById = new Map(rosterEntities.map((entity) => [String(entity.id), entity]))
    const burningEntityContacts = [...burningIds]
      .filter((id) => id !== 'player')
      .sort((a, b) => a.localeCompare(b))
      .map((id): FireActorContact => {
        const entity = entityById.get(id)
        // `id` is drawn from `burningIds`, which is built two lines up from
        // `(current.burningActors ?? []).map(actor => actor.id)` — so by the
        // time this callback runs for a given `id`, `current.burningActors`
        // is proven non-undefined (it produced `id`) and proven to contain an
        // actor whose `.id === id` (the same map produced `id` from it). Both
        // fallbacks below are for a caller who could see `id` without that
        // provenance; none exists.
        /* v8 ignore start */
        const previous = (current.burningActors ?? []).find((actor) => actor.id === id)
        /* v8 ignore stop */
        if (entity === undefined) {
          return {
            id,
            kind: 'entity',
            /* v8 ignore next */
            position: previous?.position ?? { x: 0, y: 0, z: 0 },
            alive: false,
          }
        }
        return {
          id,
          kind: 'entity',
          position: {
            x: Math.floor(entity.feetPosition.x),
            y: Math.floor(entity.feetPosition.y),
            z: Math.floor(entity.feetPosition.z),
          },
          alive: entity.healthPoints > 0,
        }
      })
    const newEntityContacts = rosterEntities
      .filter((entity) => !burningIds.has(String(entity.id)))
      .sort((a, b) => String(a.id).localeCompare(String(b.id)))
      .map((entity): FireActorContact => ({
        id: String(entity.id),
        kind: 'entity',
        position: {
          x: Math.floor(entity.feetPosition.x),
          y: Math.floor(entity.feetPosition.y),
          z: Math.floor(entity.feetPosition.z),
        },
        alive: entity.healthPoints > 0,
      }))
    const contacts: FireActorContact[] = [
      {
        id: 'player',
        kind: 'player',
        position: playerContactPosition,
        alive: survival.vitals.healthPoints > 0,
      },
      ...[...burningEntityContacts, ...newEntityContacts].slice(0, FIRE_WORK_BUDGET),
    ]
    const positions = new Map<string, FirePosition>()
    for (const fire of current.fires) {
      for (const [dx, dy, dz] of FIRE_SNAPSHOT_OFFSETS) {
        const position = {
          x: fire.position.x + dx,
          y: fire.position.y + dy,
          z: fire.position.z + dz,
        }
        positions.set(firePositionKey(position), position)
      }
    }
    for (const contact of contacts) positions.set(firePositionKey(contact.position), contact.position)

    const weather = (yield* Ref.get(state.weather)).weather
    const cells: FireCell[] = []
    const faultyCellKeys = new Set<string>()
    for (const position of positions.values()) {
      const cellResult = Schema.decodeUnknownResult(BlockPositionSchema)(position)
      if (Result.isFailure(cellResult)) {
        faultyCellKeys.add(firePositionKey(position))
        yield* recordGameplayEntityWorldDataFault(state, 'Fire', {
          _tag: 'EntityWorldInvalidCell',
          reason: 'not-block-coordinate',
          position: kernelPosition(PositionAxis(position.x), PositionAxis(position.y), PositionAxis(position.z)),
        })
        continue
      }
      const worldPosition = cellResult.success
      const reading = yield* store.getBlock(worldPosition)
      let block: string
      if (reading._tag === 'Block') {
        // The store supplies branded ids and this build's fixed registry is already resolved.
        const resolved = Result.getOrThrow(blockTypeOfId(reading.block))
        if (resolved === undefined) {
          const reason: GameplayStageBlockTypeDecodeFailure = {
            _tag: 'BlockTypeDecodeFailed',
            position: worldPosition,
            block: reading.block,
            failure: { _tag: 'UnregisteredBlockId' },
          }
          yield* recordGameplayEntityStageFault(state, {
            _tag: 'WorldDataFailure', source: 'Fire', operation: 'DecodeBlockType', position: worldPosition, reason,
          })
          faultyCellKeys.add(firePositionKey(position))
          continue
        }
        block = resolved
      } else if (reading._tag === 'ChunkNotLoaded') {
        block = FIRE_UNAVAILABLE_BLOCK
      } else if (position.y >= CHUNK_HEIGHT) {
        block = 'air'
      } else {
        block = FIRE_UNAVAILABLE_BLOCK
      }
      let exposedToSky = false
      if (weather !== 'clear' &&
        (activeKeys.has(firePositionKey(position)) || contacts.some((contact) =>
          firePositionKey(contact.position) === firePositionKey(position)))) {
        const lightResult = yield* Effect.result(store.getLight(worldPosition))
        if (Result.isFailure(lightResult)) {
          yield* recordGameplayEntityStageFault(state, {
            _tag: 'WorldDataFailure',
            source: 'Fire',
            operation: 'ReadLight',
            position: worldPosition,
            reason: lightResult.failure,
          })
          faultyCellKeys.add(firePositionKey(position))
          continue
        }
        const light = lightResult.success
        exposedToSky = light._tag === 'Light' && light.sky === 15
      }
      cells.push({ position, block, exposedToSky })
    }

    const cellByPosition = new Map(cells.map((cell) => [firePositionKey(cell.position), cell]))
    const hydratedContacts = contacts
      .filter((contact) => !faultyCellKeys.has(firePositionKey(contact.position)))
      .map((contact) => {
        const cell = cellByPosition.get(firePositionKey(contact.position))
        return {
          ...contact,
          inWater: cell?.block === 'water',
          exposedToSky: cell?.exposedToSky === true,
        }
      })
    const faultyFireKeys = new Set(current.fires
      .filter((fire) => FIRE_SNAPSHOT_OFFSETS.some(([dx, dy, dz]) => faultyCellKeys.has(firePositionKey({
        x: fire.position.x + dx,
        y: fire.position.y + dy,
        z: fire.position.z + dz,
      }))))
      .map((fire) => firePositionKey(fire.position)))
    const affectedFires = current.fires.filter((fire) => faultyFireKeys.has(firePositionKey(fire.position)))
    const safeCurrent = {
      ...current,
      fires: current.fires.filter((fire) => !faultyFireKeys.has(firePositionKey(fire.position))),
    }
    const stepResult = advanceFireLifecycle(safeCurrent, cells, weather, hydratedContacts, survival.difficulty)
    if (Result.isFailure(stepResult)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'PlanBuild', subject: 'Fire', error: stepResult.failure,
      })
      return false
    }
    const step = stepResult.success
    const validEntityHits = step.entityDamages.map(({ actorId, damage }) => ({
      id: Schema.decodeUnknownSync(EntityIdSchema)(actorId),
      damage,
      burning: true,
    }))
    const damagePlan = planMobDamageRoster(
      entitySnapshotResult.success.state,
      validEntityHits,
      Schema.decodeUnknownSync(SimulationTickSchema)(yield* Ref.get(state.tickCount)),
    )
    // Damage planning preserves the validated roster and adds only validated hit metadata.
    const entityCandidate = Result.getOrThrow(restoreGameplayEntityMetadata(
      damagePlan.roster,
      entitySnapshotResult.success.state,
      playerState.pose.feetPosition.dimension,
    ))
    const seed = yield* Ref.get(state.rollSeed)
    // The frame seed and generated casualties contain no external roll counts or overrides.
    const casualtyDrops = Result.getOrThrow(rollCasualtyDrops(damagePlan.casualties, seed))
    const casualtyExperience = Result.getOrThrow(rollCasualtyExperience(damagePlan.casualties, casualtyDrops.seed))
    let droppedItemsCandidate: Schema.Schema.Type<typeof DroppedItemOwnerSnapshotSchema> | undefined
    if (casualtyDrops.drops.length > 0) {
      if (context.droppedItemsOwnerId === undefined) {
        yield* recordGameplayUnsupportedOperation(state, {
          _tag: 'Unsupported',
          action: 'FireEntityDamage',
          reason: 'OwnerRegistrationUnavailable',
        })
        return false
      }
      const droppedSnapshot = yield* Effect.result(context.coordinator.snapshot(
        context.droppedItemsOwnerId,
        DroppedItemOwnerSnapshotSchema,
      ))
      if (Result.isFailure(droppedSnapshot)) {
        if (droppedSnapshot.failure._tag === 'ReplicatedOwnerUnknown') {
          yield* recordGameplayUnsupportedOperation(state, {
            _tag: 'Unsupported',
            action: 'FireEntityDamage',
            reason: 'OwnerRegistrationUnavailable',
          })
        } else {
          yield* recordGameplayStageFailure(state, {
            _tag: 'Failed',
            operation: 'OwnerSnapshot',
            subject: 'Fire',
            error: droppedSnapshot.failure,
          })
        }
        return false
      }
      if (droppedSnapshot.success.revision !== expectedRevision) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed',
          operation: 'CandidateBuild',
          subject: 'Fire',
          error: new WorldRevisionConflict({
            expected: expectedRevision,
            actual: droppedSnapshot.success.revision,
          }),
        })
        return false
      }
      const eligibleFromFrame = (yield* Ref.get(state.tickCount)) + DROPPED_ITEM_PICKUP_DELAY_TICKS
      const appended = Result.getOrThrow(appendDroppedItemSpawns(
        droppedSnapshot.success.state,
        casualtyDrops.drops.map(({ item, count, at }) => ({
          item, count, at, dimension: playerState.pose.feetPosition.dimension, eligibleFromFrame,
        })),
        expectedRevision,
      ))
      droppedItemsCandidate = appended
    }
    const air = blockIdOf('air')
    const fire = blockIdOf('fire')
    // Same totality argument as `requestFireExtinguish`'s `air` check above:
    // `'air'` and `'fire'` are both registered BlockTypes, so `blockIdOf`
    // returns `Some` for both registered types.
    /* v8 ignore start */
    if (Option.isNone(air) || Option.isNone(fire)) return true
    /* v8 ignore stop */
    const airBlock = air.value
    const fireBlock = fire.value
    const statusModifiers = yield* Ref.get(state.playerStatusEffectModifiers)
    const playerDamages: ReadonlyArray<PlayerDamageEvent> = step.damages
      .filter(() => !context.playerInvulnerable && !statusModifiers.fireResistance)
      .map((damage) => ({
        ...damage,
        at: kernelPosition(
          PositionAxis(damage.at.x),
          PositionAxis(damage.at.y),
          PositionAxis(damage.at.z),
        ),
      }))
    const fireDamageResult = playerDamages.length === 0 || statusModifiers.damageTakenMultiplier === 0
      ? Result.succeed({
        damages: statusModifiers.damageTakenMultiplier === 0 ? [] : playerDamages,
        changes: [],
        seed: casualtyExperience.seed,
      } satisfies PreparedFirePlayerDamage)
      : yield* prepareFirePlayerDamage(
        context.coordinator,
        context.playerStorageOwnerId,
        expectedRevision,
        playerDamages,
        statusModifiers.damageTakenMultiplier,
        casualtyExperience.seed,
      )
    if (Result.isFailure(fireDamageResult)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed',
        operation: fireDamageResult.failure._tag === 'OwnerSnapshotFailed'
          ? 'OwnerSnapshot'
          : 'CandidateBuild',
        subject: 'Fire',
        error: fireDamageResult.failure,
      })
      return false
    }
    const fireDamage = fireDamageResult.success
    const statusSnapshot = fireDamage.damages.length === 0 || context.statusEffectsOwnerId === undefined
      ? undefined
      : yield* Effect.result(context.coordinator.snapshot(context.statusEffectsOwnerId, ValidatedStatusEffectStateSchema))
    if (statusSnapshot !== undefined && Result.isFailure(statusSnapshot)) {
      yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Fire', error: statusSnapshot.failure })
      return false
    }
    if (statusSnapshot !== undefined && statusSnapshot.success.revision !== expectedRevision) {
      yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Fire', error: new WorldRevisionConflict({ expected: expectedRevision, actual: statusSnapshot.success.revision }) })
      return false
    }
    let fireStatus = statusSnapshot?.success.state ?? emptyStatusEffectState()
    let vitalsCandidate: ReplicatedOwnerCandidate | undefined
    if (fireDamage.damages.length > 0) {
      if (context.vitalsOwnerId === undefined) {
        yield* recordGameplayUnsupportedOperation(state, { _tag: 'Unsupported', action: 'PlayerDamage', reason: 'OwnerRegistrationUnavailable' })
        return false
      }
      const vitalsSnapshot = yield* Effect.result(context.coordinator.snapshot(context.vitalsOwnerId, ExperienceOrbVitalsOwnerSnapshotSchema))
      if (Result.isFailure(vitalsSnapshot)) {
        yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Vitals', error: vitalsSnapshot.failure })
        return false
      }
      if (vitalsSnapshot.success.revision !== expectedRevision) {
        yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Vitals', error: new WorldRevisionConflict({ expected: expectedRevision, actual: vitalsSnapshot.success.revision }) })
        return false
      }
      let vitals = vitalsSnapshot.success.state.vitals
      for (const event of fireDamage.damages) {
        const absorbed = absorbStatusEffectDamage(fireStatus, event.damage.amount)
        fireStatus = absorbed.state
        if (absorbed.damage > 0) {
          vitals = applyVitalsDamage(vitals, {
            amount: Result.getOrThrow(DamageAmount.result(absorbed.damage)),
            cause: Result.getOrThrow(DamageCause.result(event.damage.cause)),
          })
        }
      }
      if (!Equal.equals(vitalsSnapshot.success.state.vitals, vitals)) {
        vitalsCandidate = { ownerId: context.vitalsOwnerId, state: { vitals } }
      }
    }

    const changes: ReadonlyArray<ReplicatedOwnerCandidate> = [
      ...fireDamage.changes,
      ...(vitalsCandidate === undefined ? [] : [vitalsCandidate]),
      ...(statusSnapshot === undefined || context.statusEffectsOwnerId === undefined || Equal.equals(statusSnapshot.success.state, fireStatus)
        ? [] : [{ ownerId: context.statusEffectsOwnerId, state: fireStatus }]),
      ...(!Equal.equals(entitySnapshotResult.success.state, entityCandidate)
        ? [{ ownerId: context.entitiesOwnerId, state: entityCandidate }]
        : []),
      ...(droppedItemsCandidate === undefined || context.droppedItemsOwnerId === undefined
        ? []
        : [{ ownerId: context.droppedItemsOwnerId, state: droppedItemsCandidate }]),
    ]
    const fireCommitContext = { ...context, changes }
    const disturbed: BlockPositionKey[] = []
    let committed: GameplayBlockCommitResult | undefined
    if (step.mutations.length > 0) {
      committed = yield* commitBlockEdits(
        fireCommitContext,
        expectedRevision,
        expectedDimensionRevision,
        step.mutations.map((mutation) => ({
          position: mutation.position,
          block: mutation.block === 'air' ? airBlock : fireBlock,
        })),
      )
    } else if (changes.length > 0) {
      committed = yield* Effect.result(context.coordinator.commit({
        expectedRevision,
        expectedDimensions: [{ dimension: context.dimension, expectedRevision: expectedDimensionRevision }],
        changes,
      }))
    }
    if (committed !== undefined) {
      if (Result.isFailure(committed)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed',
          operation: 'WorldCommit',
          subject: 'Fire',
          error: committed.failure,
        })
        return false
      }
      disturbed.push(...committed.success.blockChanges.map((change) =>
        blockPositionKeyOf(change.position),
      ))
    }

    if (casualtyDrops._tag === 'Unsupported') {
      yield* recordMobRuleIssues(state, 'MobDrop', casualtyDrops.issues)
    }
    if (casualtyExperience._tag === 'Unsupported') {
      yield* recordMobRuleIssues(state, 'MobExperience', casualtyExperience.issues)
    }

    yield* Ref.set(state.fireLifecycle, {
      ...step.state,
      fires: [...step.state.fires, ...affectedFires].sort((a, b) =>
        a.position.x - b.position.x || a.position.y - b.position.y || a.position.z - b.position.z),
      burningActors: step.state.burningActors ?? [],
    })
    yield* Ref.set(state.rollSeed, fireDamage.seed)
    if (casualtyDrops.drops.length > 0) {
      yield* Ref.update(state.mobDrops, (pending) => [...pending, ...casualtyDrops.drops])
    }
    if (casualtyExperience.experience.length > 0) {
      yield* Ref.update(state.mobExperience, (pending) => [...pending, ...casualtyExperience.experience])
    }
    if (statusSnapshot !== undefined) yield* Ref.set(state.playerStatusEffectModifiers, statusEffectModifiers(fireStatus))
    if (fireDamage.damages.length > 0) {
      yield* Ref.update(state.playerDamages, (damages) => [...damages, ...fireDamage.damages])
    }
    if (disturbed.length > 0) {
      yield* Ref.update(state.fallingBlocks, (queue) => disturb(queue, disturbed))
    }
    return true
  })

const FIRE_BLOCK_ID: BlockId = Option.getOrThrow(blockIdOf('fire'))

/** Fire in the world that no gameplay rule lit has no lifecycle entry, but it still burns the player. */
const playerStandsInFire = (
  seen: PlayerCellReading | undefined,
  store: ChunkStoreApi,
  { pose: { feetPosition } }: Schema.Schema.Type<typeof PlayerServiceSnapshotSchema>,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const cell = blockPosition(Math.floor(feetPosition.x), Math.floor(feetPosition.y), Math.floor(feetPosition.z))
    const reading = seen !== undefined && seen.dimension === feetPosition.dimension && Equal.equals(seen.cell, cell)
      ? seen.reading
      : yield* store.getBlock(cell)
    return reading._tag === 'Block' && reading.block === FIRE_BLOCK_ID
  })

const stepFireLifecycle = (
  state: GameplayFrameState,
  store: ChunkStoreApi,
  playerState: Schema.Schema.Type<typeof PlayerServiceSnapshotSchema>,
  dt: DeltaTimeSecs,
  context: Readonly<{
    coordinator: WorldCommitCoordinatorApi
    dimension: Dimension
    playerStorageOwnerId: ReplicatedOwnerId
    statusEffectsOwnerId: ReplicatedOwnerId | undefined
    vitalsOwnerId: ReplicatedOwnerId | undefined
    entitiesOwnerId: ReplicatedOwnerId | undefined
    droppedItemsOwnerId: ReplicatedOwnerId | undefined
    playerInvulnerable: boolean
  }>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const current = yield* Ref.get(state.fireLifecycle)
    const accumulator = yield* fireTickAccumulatorFor(state.fireLifecycle)
    const seen = playerCellReadings.get(state)
    playerCellReadings.delete(state)
    if (
      current.fires.length === 0 && (current.burningActors?.length ?? 0) === 0 &&
      !(yield* playerStandsInFire(seen, store, playerState))
    ) {
      yield* Ref.set(accumulator, 0)
      return
    }

    const elapsed = Math.min(
      (yield* Ref.get(accumulator)) + Math.max(0, dt),
      FIRE_TICK_INTERVAL_SECS * FIRE_FRAME_TICK_BUDGET,
    )
    const ticks = Math.floor((elapsed + 1e-12) / FIRE_TICK_INTERVAL_SECS)
    yield* Ref.set(accumulator, elapsed - ticks * FIRE_TICK_INTERVAL_SECS)

    for (let index = 0; index < ticks; index += 1) {
      const advanced = yield* stepFireTick(state, store, playerState, context)
      if (!advanced) {
        yield* Ref.update(accumulator, (remaining) => Math.min(
          FIRE_TICK_INTERVAL_SECS * FIRE_FRAME_TICK_BUDGET,
          remaining + (ticks - index) * FIRE_TICK_INTERVAL_SECS,
        ))
        return
      }
      const next = yield* Ref.get(state.fireLifecycle)
      // `stepFireTick`'s only early `true` is the proven-dead guard above
      // (pragma'd), so any call that reaches back here ran all the way to
      // `stepFireTick`'s own `Ref.set`, which always writes a defined
      // `burningActors` array (possibly empty, never omitted). `next.burningActors`
      // is therefore never `undefined` at this point, and neither is `?.`'s or
      // `?? 0`'s fallback ever consulted. Asserted (`!`, `next.burningActors!`)
      // rather than kept as a branch a coverage gate cannot reach.
      if (next.fires.length === 0 && next.burningActors!.length === 0) {
        yield* Ref.set(accumulator, 0)
        return
      }
    }
  })

/** Apply death drop events before merge events; read current counts and positions from the owner snapshot. */
export type PlayerDeathDropsEvent = Readonly<{
  position: Position
  dimension: Dimension
  drops: ReadonlyArray<import('../domain/entities/dropped-item.js').PlayerDeathDropSpawn & Readonly<{ id: EntityId }>>
}>

/** Drain player death drops after their world commit succeeds. */
export const drainPlayerDeathDrops = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<PlayerDeathDropsEvent>> => Ref.getAndSet(state.playerDeathDrops, [])

/** Drain mob drops emitted by casualties during the entities stage. */
export const drainMobDrops = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<MobDropEvent>> => Ref.getAndSet(state.mobDrops, [])

/** Atomically drain experience emitted by player-caused mob casualties. */
export const drainMobExperience = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<MobExperienceEvent>> => Ref.getAndSet(state.mobExperience, [])

export const requestDroppedItemPickup = (
  state: GameplayFrameState,
  request: DroppedItemPickupRequest,
): Effect.Effect<void> =>
  Ref.update(state.pendingDroppedItemPickups, (pending) => [...pending, request])

export const drainDroppedItemPickupExecutions = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<DroppedItemPickupExecution>> =>
  Ref.getAndSet(state.droppedItemPickupExecutions, [])

export const drainDroppedItemMotionEvents = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<import('../domain/entities/dropped-item.js').DroppedItemMotionEvent>> =>
  Ref.getAndSet(state.droppedItemMotionEvents, [])

export const drainDroppedItemMergeEvents = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<import('../domain/entities/dropped-item-merge.js').DroppedItemMerge>> =>
  Ref.getAndSet(state.droppedItemMergeEvents, [])

export const requestExperienceOrbAbsorption = (
  state: GameplayFrameState,
  request: ExperienceOrbAbsorptionContext,
): Effect.Effect<void> =>
  Ref.update(state.pendingExperienceOrbAbsorptions, (pending) => [...pending, request])

export const drainExperienceOrbAbsorptionExecutions = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<ExperienceOrbAbsorptionExecution>> =>
  Ref.getAndSet(state.experienceOrbAbsorptionExecutions, [])

export const drainGameplayUnsupportedOperations = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<GameplayUnsupportedOperation>> =>
  Ref.getAndSet(state.unsupportedOperations, [])

export const recordGameplayUnsupportedOperation = (
  state: GameplayFrameState,
  operation: GameplayUnsupportedOperation,
): Effect.Effect<void> =>
  Ref.update(state.unsupportedOperations, (current) => [...current, operation])

export const recordMobRuleIssues = (
  state: GameplayFrameState,
  action: 'MobDrop' | 'MobExperience',
  issues: ReadonlyArray<{
    readonly _tag: 'UnknownMobKind' | 'UnsupportedDropItemIds'
    readonly kind: EntityKind
    readonly itemIds?: ReadonlyArray<UnsupportedDropItemId>
  }>,
): Effect.Effect<void> => Effect.gen(function* () {
  for (const issue of issues) {
    yield* recordGameplayUnsupportedOperation(state, {
      _tag: 'Unsupported',
      action,
      reason: issue._tag,
      mobKind: issue.kind,
      ...(issue.itemIds === undefined ? {} : { itemIds: issue.itemIds }),
    })
  }
})

const BLOCK_FACE_BY_TARGET_OFFSET: Readonly<Record<string, BlockFace>> = {
  '1,0,0': 'east',
  '-1,0,0': 'west',
  '0,1,0': 'up',
  '0,-1,0': 'down',
  '0,0,1': 'south',
  '0,0,-1': 'north',
}

const targetingForPlacement = (
  pose: PlayerPose,
  target: BlockTarget,
): NonNullable<PlacementRequest['targeting']> => {
  // Both callers pass a target from targetBlockFromPlayerPose, whose ray hits are
  // cardinal and lie inside the hit block.
  const direction = Result.getOrThrow(forwardVector(pose))
  const dx = target.adjacentPosition.x - target.position.x
  const dy = target.adjacentPosition.y - target.position.y
  const dz = target.adjacentPosition.z - target.position.z
  const hitFace = Option.getOrThrow(Option.fromNullishOr(BLOCK_FACE_BY_TARGET_OFFSET[`${dx},${dy},${dz}`]))
  // The fractional part of the hit's world Y is its height inside the clicked
  // cell. For finite values x - floor(x) lies in [0, 1]; it reaches 1 only when
  // rounding a value just below an integer, which is the top of the cell.
  const hitWorldY = pose.feetPosition.y + EYE_LEVEL_OFFSET + direction.y * target.distance
  const hitY = Schema.decodeUnknownSync(StairHitHeightSchema)(
    hitWorldY - Math.floor(hitWorldY),
  )

  const sinYaw = Math.sin(pose.yawRadians)
  const cosYaw = Math.cos(pose.yawRadians)
  const facing: HorizontalBlockStateFacing = Math.abs(sinYaw) > Math.abs(cosYaw)
    ? sinYaw > 0 ? 'west' : 'east'
    : cosYaw > 0 ? 'north' : 'south'
  const verticalLook = direction.y > Math.SQRT1_2 ? 'up' as const
    : direction.y < -Math.SQRT1_2 ? 'down' as const
      : undefined
  return { facing, hitFace, hitY, fluidRay: true, ...(verticalLook === undefined ? {} : { verticalLook }) }
}

const canTargetPlacement = (
  store: ChunkStoreApi,
  target: BlockTarget,
  heldItem: PlaceableItemType,
): Effect.Effect<boolean> => Effect.gen(function* () {
  const block = Option.getOrThrow(blockIdOf(blockOfPlaceableItem(heldItem)))
  if (!blocksFluidReplacement(block)) return true
  const adjacent = target.adjacentPosition
  const reading = yield* store.getBlock(blockPosition(adjacent.x, adjacent.y, adjacent.z))
  if (reading._tag !== 'Block') return true
  return reading.block !== Option.getOrThrow(blockIdOf('water'))
    && reading.block !== Option.getOrThrow(blockIdOf('lava'))
})

/** Resolve the block under the crosshair and enqueue placement in its adjacent cell. */
export const requestTargetedBlockPlacement = (
  state: GameplayFrameState,
  store: ChunkStoreApi,
  context: GameplayTargetingSnapshotContext,
  heldItem: PlaceableItemType,
  maxDistance: number = DEFAULT_BLOCK_REACH,
): Effect.Effect<
  Option.Option<BlockTarget>,
  WorldCommitCoordinatorError | Schema.SchemaError | CameraPoseError | RangeError | BlockTargetInputError
> =>
  Effect.gen(function* () {
    const snapshots = yield* readGameplayTargetingSnapshots(context)
    const pose = snapshots.player.state.pose
    const target = yield* Effect.fromResult(
      targetBlockFromPlayerPose(pose, maxDistance, targetabilityFromStore(store, heldItem === 'lily_pad')),
    )
    if (Option.isSome(target)) {
      if (!(yield* canTargetPlacement(store, target.value, heldItem))) return Option.none()
      const targeting = targetingForPlacement(pose, target.value)
      yield* requestBlockPlacement(state, {
        positionKey: blockPositionKeyOf(blockPosition(target.value.adjacentPosition.x, target.value.adjacentPosition.y, target.value.adjacentPosition.z)),
        heldItem,
        targeting,
      })
    }
    return target
  })

/**
 * Prefer using the targeted block over placement. Lever state remains owned by
 * mx-redstone/the host; gameplay only emits a correlated toggle intent.
 */
export const requestTargetedBlockUse = (
  state: GameplayFrameState,
  store: ChunkStoreApi,
  context: GameplayTargetingSnapshotContext,
  requestId: BlockUseRequestId,
  heldItem: PlaceableItemType,
  maxDistance: number = DEFAULT_BLOCK_REACH,
): Effect.Effect<
  Option.Option<BlockTarget>,
  WorldCommitCoordinatorError | Schema.SchemaError | CameraPoseError | RangeError | BlockTargetInputError
> =>
  Effect.gen(function* () {
    const snapshots = yield* readGameplayTargetingSnapshots(context)
    const pose = snapshots.player.state.pose
    const target = yield* Effect.fromResult(
      targetBlockFromPlayerPose(pose, maxDistance, targetabilityFromStore(store, heldItem === 'lily_pad')),
    )
    if (Option.isNone(target)) {
      return target
    }

    const targetPosition = blockPosition(target.value.position.x, target.value.position.y, target.value.position.z)
    const outcome = resolveBlockUse(
      targetPosition,
      yield* store.getBlock(targetPosition),
    )
    switch (outcome._tag) {
      case 'ToggleLever':
      case 'OpenCraftingTable':
        yield* requestBlockUse(state, requestId, targetPosition)
        break
      case 'ToggleDoor':
      case 'CycleRepeaterDelay':
      case 'ToggleComparatorMode':
        yield* requestBlockStateRule(state, pose.feetPosition.dimension, {
          requestId,
          position: targetPosition,
          operation: { _tag: outcome._tag },
        })
        break
      case 'NotLever': {
        if (!(yield* canTargetPlacement(store, target.value, heldItem))) return Option.none()
        const targeting = targetingForPlacement(pose, target.value)
        yield* requestBlockPlacement(state, {
          positionKey: blockPositionKeyOf(blockPosition(target.value.adjacentPosition.x, target.value.adjacentPosition.y, target.value.adjacentPosition.z)),
          heldItem,
          targeting,
        })
        break
      }
      case 'ChunkNotLoaded':
      case 'OutOfWorld':
        break
      // exhaustiveness arm over BlockUseOutcome, a closed eight-tag union.
      /* v8 ignore start */
      default: {
        const exhaustive: never = outcome
        void exhaustive
        break
      }
      /* v8 ignore stop */
    }
    return target
  })

/** Resolve the block currently under the crosshair. */
export const resolveTargetedBlock = (
  store: ChunkStoreApi,
  context: GameplayTargetingSnapshotContext,
  maxDistance: number = DEFAULT_BLOCK_REACH,
): Effect.Effect<
  Option.Option<BlockTarget>,
  WorldCommitCoordinatorError | Schema.SchemaError | CameraPoseError | RangeError | BlockTargetInputError
> =>
  Effect.gen(function* () {
    const snapshots = yield* readGameplayTargetingSnapshots(context)
    return yield* Effect.fromResult(
      targetBlockFromPlayerPose(
        snapshots.player.state.pose,
        maxDistance,
        targetabilityFromStore(store),
      ),
    )
  })

/** Resolve the block under the crosshair and enqueue an item use on it when it is TNT, else in its adjacent cell. */
export const requestTargetedItemUse = (
  state: GameplayFrameState,
  store: ChunkStoreApi,
  context: GameplayTargetingSnapshotContext,
  requestId: ItemUseRequestId,
  heldItem: IgnitionItemType,
  maxDistance: number = DEFAULT_BLOCK_REACH,
): Effect.Effect<
  Option.Option<BlockTarget>,
  WorldCommitCoordinatorError | Schema.SchemaError | CameraPoseError | RangeError | BlockTargetInputError
> =>
  Effect.gen(function* () {
    const target = yield* resolveTargetedBlock(store, context, maxDistance)
    if (Option.isSome(target)) {
      const { position: hit, adjacentPosition: beside } = target.value
      const hitPosition = blockPosition(hit.x, hit.y, hit.z)
      const reading = yield* store.getBlock(hitPosition)
      const at = reading._tag === 'Block' && reading.block === TNT_BLOCK_ID
        ? hitPosition
        : blockPosition(beside.x, beside.y, beside.z)
      yield* requestItemUse(state, requestId, at, heldItem)
    }
    return target
  })

/** Resolve the block under the crosshair and enqueue a hoe use against it. */
export const requestTargetedSoilTill = (
  state: GameplayFrameState,
  store: ChunkStoreApi,
  context: GameplayTargetingSnapshotContext,
  requestId: ItemUseRequestId,
  heldItem: HoeItemType,
  maxDistance: number = DEFAULT_BLOCK_REACH,
): Effect.Effect<
  Option.Option<BlockTarget>,
  WorldCommitCoordinatorError | Schema.SchemaError | CameraPoseError | RangeError | BlockTargetInputError
> =>
  Effect.gen(function* () {
    const snapshots = yield* readGameplayTargetingSnapshots(context)
    const target = yield* Effect.fromResult(
      targetBlockFromPlayerPose(
        snapshots.player.state.pose,
        maxDistance,
        targetabilityFromStore(store),
      ),
    )
    if (Option.isSome(target)) {
      yield* requestSoilTill(state, requestId, blockPosition(target.value.position.x, target.value.position.y, target.value.position.z), heldItem)
    }
    return target
  })

/** Resolve the block under the crosshair and enqueue potato planting on it. */
export const requestTargetedPotatoPlanting = (
  state: GameplayFrameState,
  store: ChunkStoreApi,
  context: GameplayTargetingSnapshotContext,
  requestId: ItemUseRequestId,
  maxDistance: number = DEFAULT_BLOCK_REACH,
): Effect.Effect<
  Option.Option<BlockTarget>,
  WorldCommitCoordinatorError | Schema.SchemaError | CameraPoseError | RangeError | BlockTargetInputError
> =>
  Effect.gen(function* () {
    const snapshots = yield* readGameplayTargetingSnapshots(context)
    const target = yield* Effect.fromResult(
      targetBlockFromPlayerPose(
        snapshots.player.state.pose,
        maxDistance,
        targetabilityFromStore(store),
      ),
    )
    if (Option.isSome(target)) {
      yield* requestPotatoPlanting(state, requestId, blockPosition(target.value.position.x, target.value.position.y, target.value.position.z))
    }
    return target
  })

/**
 * Resolve the block under the crosshair and enqueue planting the held seed on it.
 *
 * Returns none and enqueues nothing when the item cannot be planted there, so
 * the host can give the same input to another use of the item, such as eating.
 */
export const requestTargetedCropPlanting = (
  state: GameplayFrameState,
  store: ChunkStoreApi,
  context: GameplayTargetingSnapshotContext & Readonly<{ cropOwnerId: ReplicatedOwnerId }>,
  requestId: ItemUseRequestId,
  heldItem: ItemType,
  maxDistance: BlockReach = DEFAULT_BLOCK_REACH,
): Effect.Effect<
  Option.Option<BlockTarget>,
  WorldCommitCoordinatorError | Schema.SchemaError | CameraPoseError | RangeError | BlockTargetInputError
> =>
  Effect.gen(function* () {
    const snapshots = yield* readGameplayTargetingSnapshots(context)
    const pose = snapshots.player.state.pose
    const target = yield* Effect.fromResult(
      targetBlockFromPlayerPose(pose, maxDistance, targetabilityFromStore(store)),
    )
    if (Option.isNone(target)) return target
    const soil = blockPosition(target.value.position.x, target.value.position.y, target.value.position.z)
    // A cell within reach of the player always has a representable neighbour above it.
    const above = Result.getOrThrow(cropCellAbove(soil))
    // Observed blocks carry branded ids and this build's fixed registry is already resolved.
    const typeOf = (reading: BlockReading) =>
      reading._tag === 'Block' ? Result.getOrThrow(blockTypeOfId(reading.block)) : undefined
    const soilType = typeOf(yield* store.getBlock(soil))
    const aboveType = typeOf(yield* store.getBlock(above))
    if (soilType === undefined || aboveType === undefined) return Option.none()
    if (plantingVerdict({ held: heldItem, soil }, soilType, aboveType)._tag !== 'planted') return Option.none()
    // A crop destroyed without a harvest leaves its record, and the stage refuses that cell.
    const crops = yield* context.coordinator.snapshot(context.cropOwnerId, CropSnapshotSchema)
    const occupied = crops.state.crops.some((crop) =>
      crop.dimension === pose.feetPosition.dimension &&
      crop.position.x === above.x && crop.position.y === above.y && crop.position.z === above.z)
    if (occupied) return Option.none()
    yield* requestCropPlanting(state, requestId, soil, heldItem)
    return target
  })

const normalizedBlockPlacementCommand = (
  command: BlockPlacementCommand,
): NormalizedBlockPlacementCommand => ({
  ...command,
  mode: Object.hasOwn(command, 'mode') ? command.mode as BlockPlacementMode : 'survival',
})

const sameBlockPlacementCommand = (
  left: NormalizedBlockPlacementCommand,
  right: NormalizedBlockPlacementCommand,
): boolean =>
  left.positionKey === right.positionKey &&
  left.heldItem === right.heldItem &&
  left.mode === right.mode

export const isRetryableWorldCommitFailure = (
  error: WorldCommitCoordinatorError | Schema.SchemaError,
): boolean => {
  switch (error._tag) {
    case 'WorldRevisionConflict':
    case 'DimensionRevisionConflict':
    case 'WorldWriteChunkUnavailable':
    case 'WorldWriteStale':
      return true
    case 'WorldCommitBlockWriteMismatch':
      return error.reason === 'world-revision' || error.reason === 'dimension-revision'
    default:
      return false
  }
}

export const processBlockPlacementCommand = (
  state: GameplayFrameState,
  command: BlockPlacementCommand,
  execute: () => Effect.Effect<BlockPlacementResult>,
): Effect.Effect<BlockPlacementResult> => {
  const runtime = blockPlacementRuntimeFor(state)
  const normalized = normalizedBlockPlacementCommand(command)
  return runtime.mutex.withPermits(1)(
    Effect.gen(function* () {
      const current = yield* Ref.get(runtime.state)
      const previous = current.handled.get(normalized.requestId)
      const result: BlockPlacementResult = previous === undefined
        ? yield* execute()
        : sameBlockPlacementCommand(previous.command, normalized)
          ? { ...previous.result, replayed: true }
          : {
              requestId: normalized.requestId,
              success: false,
              consumed: false,
              replayed: true,
              outcome: { _tag: 'RequestIdConflict' },
            }
      const retryable = result.outcome._tag === 'CommitFailed' &&
        isRetryableWorldCommitFailure(result.outcome.error)
      yield* Ref.update(runtime.state, (latest) => ({
        handled: previous === undefined && !retryable
          ? new Map(latest.handled).set(normalized.requestId, { command: normalized, result })
          : latest.handled,
        results: retryable ? latest.results : [...latest.results, result],
      }))
      return result
    }),
  )
}

export interface GameplayStageOptions {
  /** Whether this frame owns local Mob simulation and spawning. */
  readonly mobSimulation?: boolean
  /**
   * Whether this frame runs its own dropped-item pickup sweep.
   *
   * A consumer that runs a richer pickup loop of its own (preserving
   * metadata, durability or custom names this stage's `pickupDroppedItems`
   * does not carry) sets this `false` to avoid double-consuming the same
   * dropped item. Defaults to `true`, unchanged from every other caller.
   */
  readonly droppedItemPickup?: boolean
  /**
   * Whether the player takes no harm from the world, as in creative mode.
   *
   * Mob contact, mob projectiles, explosions and burning then leave the
   * player's vitals, equipment and projectile status effects unchanged and
   * emit no player damage event. Projectiles and detonations still resolve,
   * and blast knockback still moves the player. Defaults to `false`.
   */
  readonly playerInvulnerable?: boolean
}
export type GameplayStageCommitServices = Readonly<{
  readonly coordinator: WorldCommitCoordinatorApi
  readonly playerOwnerId: ReplicatedOwnerId
  readonly playerStorageOwnerId: ReplicatedOwnerId
  readonly cropOwnerId?: ReplicatedOwnerId
  readonly droppedItemsOwnerId?: ReplicatedOwnerId
  readonly vitalsOwnerId?: ReplicatedOwnerId
  readonly statusEffectsOwnerId?: ReplicatedOwnerId
  readonly experienceOrbsOwnerId?: ReplicatedOwnerId
  readonly villagerTradesOwnerId?: ReplicatedOwnerId
  readonly brewingOwnerId?: ReplicatedOwnerId
  readonly mapsOwnerId?: ReplicatedOwnerId
  readonly fishingOwnerId?: ReplicatedOwnerId
  readonly fishingEnchantmentsOwnerId?: ReplicatedOwnerId
  readonly entitiesOwnerId?: ReplicatedOwnerId
  readonly projectileOwnerId?: ReplicatedOwnerId
  readonly tntOwnerId?: ReplicatedOwnerId
  readonly tntSourcesOwnerId?: ReplicatedOwnerId
  readonly brewingService?: BrewingServiceApi
  readonly mapService?: MapServiceApi
  readonly fishingService?: FishingServiceApi
  readonly projectileService?: ProjectileServiceApi
  readonly tntService?: TntServiceApi
  readonly eventBus?: DomainEventBusApi
}>

export const gameplayPlayerStateForStage = (
  state: GameplayFrameState,
  commit: GameplayStageCommitServices | undefined,
): Effect.Effect<Schema.Schema.Type<typeof PlayerServiceSnapshotSchema> | undefined> =>
  Effect.gen(function* () {
    if (commit === undefined) return undefined
    const observed = yield* Effect.result(readGameplayPlayer(commit.coordinator, commit.playerOwnerId))
    if (Result.isFailure(observed)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'Player',
        error: observed.failure,
      })
      return undefined
    }
    return observed.success.state
  })

export const candidateForPlayerStorageItemUse = (
  ownerId: ReplicatedOwnerId,
  storage: PlayerStorage,
  item: ItemType,
  operation: 'consume' | 'damage',
): ReplicatedOwnerCandidate | undefined => {
  let candidate: PlayerStorage
  if (operation === 'consume') {
    const removed = Result.getOrUndefined(removeInventoryItem(storage.inventory, item, 1))
    if (removed === undefined || removed.removed !== 1) return undefined
    candidate = Result.getOrThrow(withInventory(storage, removed.inventory))
  } else {
    const slotIndex = storage.inventory.slots.findIndex((slot) => slot?.item === item)
    if (slotIndex < 0) return undefined
    const damaged = damagePlayerStorageAt(storage, { _tag: 'Inventory', slotIndex }, 1)
    if (damaged.result._tag !== 'Damaged' && damaged.result._tag !== 'Broken') return undefined
    candidate = damaged.storage
  }

  return { ownerId, state: candidate }
}

export const candidateForItemUse: (
  coordinator: WorldCommitCoordinatorApi,
  ownerId: ReplicatedOwnerId,
  item: ItemType,
  operation: 'consume' | 'damage',
) => Effect.Effect<
  Result.Result<ReplicatedOwnerCandidate | undefined, WorldCommitCoordinatorError | Schema.SchemaError>
> = (
  coordinator,
  ownerId,
  item,
  operation,
) => Effect.gen(function* () {
    const committed = yield* Effect.result(coordinator.snapshot(ownerId, PlayerStorageSnapshotSchema))
    if (Result.isFailure(committed)) return Result.fail(committed.failure)
    return Result.succeed(candidateForPlayerStorageItemUse(ownerId, committed.success.state, item, operation))
  })

export interface GameplayStageContext {
  readonly state: GameplayFrameState
  readonly store: ChunkStoreApi
  readonly roster: EntityManagerApi<MobBehaviour>
  readonly time: TimeServiceApi
  readonly vehicles: Readonly<{
    service: VehicleServiceApi
    environment: VehicleFrameEnvironment
  }> | undefined
  readonly options: GameplayStageOptions
  readonly commit: GameplayStageCommitServices | undefined
  readonly blockStateWorld: GameplayBlockStateWorldApi | undefined
}
// Internal dependencies for the stage adapters. The public facade re-exports only the package API.
export {
  AIR_BLOCK_ID,
  BLOCK_LOOT_ROLLS,
  BOW_MAX_RANGE,
  BlockId,
  ChunkStore,
  DROPPED_ITEM_PICKUP_RADIUS,
  ENDERMITE_KIND,
  ENDERMITE_MAX_HEALTH,
  ENDER_PEARL_DAMAGE,
  ENDER_PEARL_DEATH_CAUSE,
  Effect,
  FRESH_PRIMED_TNT,
  GAMEPLAY_STAGE_IDS,
  InventoryService,
  LOWEST_WEATHER_ROLLS,
  NO_ATTEMPTS,
  NO_TOOL,
  PRIMED_TNT_KIND,
  PlayerService,
  Ref,
  TimeService,
  UNREADABLE_BLOCK,
  UPSTREAM_STAGE_IDS,
  WEATHER_TRANSITION_ROLLS,
  addInventoryItem,
  adjacentBlockPosition,
  advanceFishing,
  advanceVehicles,
  advanceWeather,
  advanceWeatherGameplay,
  applyBoneMeal,
  applyFallingBlocks,
  applySpawnAttempts,
  blockLoot,
  blockPlacementRuntimeFor,
  blockPositionKeyOf,
  blockPositionOfKey,
  blockTypeOfId,
  bowCharge,
  bowDamage,
  breakBlock,
  breakRequestQueueFor,
  requeueBlockBreak,
  canFireBow,
  cancelFishing,
  capabilityOfBlockId,
  carryOver,
  castFishing,
  chunkCoordsAround,
  cropDrops,
  disturb,
  doorUpperBreakCell,
  drawRolls,
  enderPearlDisplacement,
  enqueueFluidDisturbance,
  entityManagerTag,
  experienceOfCasualties,
  rollCasualtyExperience,
  firePositionKey,
  fluidRuntimeSemaphoreFor,
  fluidRuntimeStateFor,
  furnaceAdvanceChanged,
  hostileSpawnsAllowed,
  isBlockStateUse,
  isSuccessfulBlockUse,
  knockbackDirection,
  meleeTarget,
  openChunkWindow,
  pickupDroppedItems,
  planFurnaceAdvance,
  plantCrop,
  reelFishing,
  removeInventoryItem,
  resolveBlasts,
  resolveBlockUse,
  resolveBowHits,
  resolveEndermanTeleportProbes,
  resolveFoodUse,
  resolveHostileContacts,
  resolveMeleeHits,
  resolvePlayerBlastDamage,
  rollAt,
  rollCasualtyDrops,
  rollSelfDestructDrops,
  runFluidPropagation,
  searchSpawnCandidates,
  settled,
  shotBlockedByTerrain,
  shotTarget,
  shouldSpawnEndermite,
  spawnDroppedItems,
  splitBudget,
  stepFireLifecycle,
  stepPortalTravel,
  stepStatusEffects,
  sweepMobs,
  takeBatch,
  tillSoil,
  toKernelPosition,
  useBucket,
  useFlintAndSteel,
  useVillagerOffer,
  weatherExpires,
  type BlockPositionKey,
  type BlockStateRuleRequest,
  type BlockStateRuleResult,
  type BlockLootContext,
  type BowHit,
  type ChunkStoreApi,
  type DroppedItemSpawn,
  type EntityManager,
  type EntityManagerApi,
  type FluidWorkItem,
  type GameModule,
  type IgnitionItemType,
  type InventoryServiceApi,
  type MeleeAttackRequest,
  type MobBehaviour,
  type MobSpawnAttempt,
  type PendingBlockBreakRequest,
  type PlaceableItemType,
  type PlayerServiceApi,
  type Position,
  type StageRegistration,
  type TimeServiceApi,
  type VehicleFrameEnvironment,
  type VehicleServiceApi,
}
