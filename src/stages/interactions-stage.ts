import { Brand } from 'effect'
import { EYE_LEVEL_OFFSET, forwardVector, HOTBAR_SIZE, HOTBAR_START, itemStack as makeHotbarStack } from '@nerima-games/mc-sim'
import { BlockLength } from '@nerima-games/mc-physics'
import { entityMovementDimensionsOf } from '../domain/entities/entity-dimensions.js'
import { itemStackEqualsIgnoringCount } from '@nerima-games/mc-kernel'
import { itemForPickedBlock } from '../domain/interactions/pick-block-item.js'
import { planAnimalInteraction } from '../domain/mob/animal-interaction.js'
import { nextRoll } from '../domain/frame-rolls.js'
import { advanceSpyglassUse } from '../domain/interactions/spyglass-use.js'
import {
  GameplayBrewingBottleItemUseResultSchema,
  GameplayBrewingItemUseResultSchema,
  GameplayFishingItemUseResultSchema,
  HeldInventorySlotIndexSchema,
  PLAYER_BLAST_ENTITY_ID,
  BLOCK_LOOT_ROLLS,
  Effect,
  GAMEPLAY_STAGE_IDS,
  Ref,
  UPSTREAM_STAGE_IDS,
  addInventoryItem,
  blockLoot,
  blockPositionKeyOf,
  blockPositionForKey,
  breakRequestQueueFor,
  requeueBlockBreak,
  rollCasualtyExperience,
  requestBlockBreak,
  requestBlockStateRule,
  requestMobKnockback,
  candidateForPlayerStorageItemUse,
  applyStatusEffectInstantEffects,
  EnderPearlOutcomeSchema,
  disturb,
  drawRolls,
  firePositionKey,
  furnaceAdvanceChanged,
  gameplayPlayerStateForStage,
  recordGameplayStageFailure,
  recordGameplayRequestFault,
  recordGameplayEntityWorldDataFault,
  recordGameplayEntityStageFault,
  recordGameplayUnsupportedOperation,
  validateBlockPlacementCommand,
  recordMobRuleIssues,
  rollAt,
  isSuccessfulBlockUse,
  planFurnaceAdvance,
  processBlockPlacementCommand,
  isRetryableWorldCommitFailure,
  resolveBlockUse,
  isBlockStateUse,
  stepPortalTravel,
  stepStatusEffects,
  useBucket,
} from './registration-core.js'
import {
  AttackRangeDistance,
  EnchantmentLevel,
  EntityHealthPoints,
  BlockAxis,
  BlockId,
  EntityId,
  PositionAxis,
  useRemainderComponentOf,
  RandomSeed,
  blockPosition,
  weaponComponent,
  type EnchantmentLevel as EnchantmentLevelValue,
} from '@nerima-games/mc-kernel'
import { position as kernelPosition } from '@nerima-games/mc-kernel'
import type { BlockType, ItemType } from '@nerima-games/mc-kernel'
import { Equal, Option, Result, Schema } from 'effect'
import {
  DamageAmount,
  DamageCause,
  PlayerServiceSnapshotSchema,
  DurabilitySchema,
  applyDamage as applyVitalsDamage,
  damageAt as damagePlayerStorageAt,
  removeItemAt,
  removeItem as removeInventoryItem,
  withInventory,
  type PlayerStorage,
  type StorageLocation,
  type EquipmentItem,
  type WorldBlockRead,
} from '@nerima-games/mc-sim'
import type { BlockPosition, DeltaTimeSecs, Dimension, ProjectileId, WorldRevision } from '@nerima-games/mc-kernel'
import { planBreakBlock } from '../domain/interactions/break-block.js'
import { settleNetherPortals } from '../domain/interactions/portal-settlement.js'
import { TNT_BLOCK_ID } from '../domain/interactions/ignite-tnt.js'
import { igniteFire } from '../domain/interactions/ignite-fire.js'
import { ignitePortal } from '../domain/interactions/ignite-portal.js'
import type { IgnitionOutcome } from '../domain/interactions/use-flint-and-steel.js'
import {
  DroppedItemOwnerSnapshotSchema,
  appendDroppedItemSpawns,
  droppedItemSpawnMetadataFromStack,
} from '../domain/entities/dropped-item.js'
import { DROPPED_ITEM_PICKUP_DELAY_TICKS } from '../domain/entities/dropped-item-merge.js'
import type {
  BlockPositionKey,
  BlockUseRequest,
  BlockLootContext,
  BlockUseResult,
  CollectBrewingBottleRequest,
  BrewingItemUseRequest,
  GameplayFrameState,
  BowShotRequest,
  DroppedItemSpawn,
  GameplayStageContext,
  BrewingItemUseResult,
  IgnitionItemType,
  ItemUseRequest,
  MapItemUseRequest,
  ItemUseResult,
  HotbarItemUseResult,
  PickBlockResult,
  ItemUseWorldReadRefusal,
  FishingItemUseRequest,
  MeleeAttackRequest,
  PendingBlockBreakRequest,
  PlacementRequest,
  StageRegistration,
  VillagerTradeRequest,
  EnderPearlThrowRequest,
  BlockPlacementCommand,
} from './registration-core.js'
import type {
  GameplayStageBlockTypeDecodeFailure,
  GameplayStageItemUseWorldFailure,
} from './gameplay-stage-faults.js'
import { enchantmentTableRandomForSeed } from '../domain/enchantment-seed.js'

import {
  AIR_BLOCK_ID,
  BlockPositionSchema,
  adjacentBlockPosition,
  EntityIdSchema,
  DomainEventSchema,
  SimulationTickSchema,
  WorldPositionSchema,
  StackCount,
  itemStack,
  type WorldWriteBatch,
  itemIdOf,
  WorldWriteBatchSchema,
  FoodNutrition,
  blockIdOf,
  blockTypeOfId,
} from '@nerima-games/mc-kernel'
import {
  PlayerStorageSnapshotSchema,
  MapLedgerSchema,
  TntServiceSnapshotSchema,
  BrewingServiceStateSchema,
  BrewingBottleIndexSchema,
  PotionDrinkFailureSchema,
  PotionDrinkSlotIndexSchema,
  BREWING_FUEL_ITEM,
  BREWING_MAX_FUEL_CHARGES,
  FishingStateSchema,
  FishingLootSampleSchema,
  FishingWaitTicksSchema,
  EnchantmentTableInventorySlotSchema,
  EnchantmentTableOfferSchema as SimEnchantmentTableOfferSchema,
  ItemStackSchema,
  ProjectileServiceSnapshotSchema,
  PROJECTILE_REPLICATED_OWNER_ID,
  launchProjectile,
  mergeWorldCommitPlans,
  addStoredStack,
  type WorldCommitPlanFragment,
  CropSnapshotSchema,
  advanceCrop,
  advanceCropByBoneMeal,
  maturitySecsFor,
  isMatureCrop,
  isCropType,
  SaturationModifier,
  WorldRevisionConflict,
  eat as eatVitals,
  type ReplicatedOwnerCandidate,
  type CropSnapshot,
  type CropState,
  primeTnt,
  spawnEntity,
  type EnchantmentTableApplyFailure,
  type EnchantmentTableApplyResult,
  type EnchantmentTableBookshelfFailure,
  type EnchantmentTableFailure,
  type EnchantmentTableServiceError,
  type EnchantmentTableBlockIdAt,
  type EnchantmentTableBookshelfCount,
  type EnchantmentTableGenerateOffersResult,
  type EnchantmentTableInventorySlot,
  type ItemStack,
  type EnchantmentTableServiceApi,
} from '@nerima-games/mc-sim'
import { blockIndex, CHUNK_HEIGHT, CHUNK_SIZE_XZ, type BlockReading, type ReadonlyChunk } from '@nerima-games/mc-worldgen'
import {
  absorbStatusEffectDamage,
  emptyStatusEffectState,
  applyStatusEffectToValidatedState,
  persistentStatusEffectApplicationFromValidatedFields,
  statusEffectModifiers,
  ValidatedStatusEffectStateSchema,
  type AttackDamageBonus,
  type ValidatedStatusEffectState,
} from '../domain/status-effect.js'
import { potionItem } from '../domain/brewing.js'
import { applyBoneMeal, type BoneMealOutcome } from '../domain/interactions/bone-meal.js'
import { openChunkWindow } from '../domain/chunk-window.js'
import { farmlandMoistureUnder } from '../domain/interactions/farmland-moisture.js'
import { mushroomLightObjection } from '../domain/interactions/place-mushroom-light.js'
import { isRandomlyGrowingPlant, plantGrowthEdits } from '../domain/interactions/plant-growth.js'
import {
  BlockStateRandomRollSchema,
  BoneMealCropStagesSchema,
  CropGrowthSpeedLevelSchema,
  applyBlockStateRule,
  type BlockStateRuleRequest,
  type BlockStateRuleOutcome,
  type SaplingTreeSpaceResult,
  isRedstoneComponentType,
  playerFacingState,
  redstonePlacementFacing,
} from '../domain/interactions/block-state-rules.js'
import { enchantmentSourcesForEquipment } from '../domain/combat/armor.js'
import { cropDrops } from '../domain/interactions/crop-drops.js'
import { useVillagerOffer } from '../domain/villager-trade.js'
import {
  resolveFoodUse,
  type InvalidFoodItemId,
  type FoodUseOutcome,
} from '../domain/interactions/eat-food.js'
import { plantingVerdict, cropCellAbove, type PlantOutcome } from '../domain/interactions/plant-crop.js'
import { TILLED_BLOCK, tillingVerdict, cellAbove } from '../domain/interactions/till-soil.js'
import { ExperienceOrbVitalsOwnerSnapshotSchema } from '../domain/entities/xp-orb.js'
import {
  GAMEPLAY_FISHING_ENCHANTMENTS_OWNER_ID,
  GameplayEntityRosterSchema,
  GameplayFishingEnchantmentsSnapshotSchema,
  GameplayTntSourcesSnapshotSchema,
  GameplayVillagerTradeSnapshotSchema,
  restoreGameplayEntityMetadata,
} from './gameplay-owner-registrations.js'
import { placedBlockType, planPlaceBlock, requiresPlacementState, resolveWallPlacement } from '../domain/interactions/place-block.js'
import {
  shotBlockedByTerrain,
  shotTargetWithCandidate,
} from '../domain/interactions/bow-shot.js'
import { bowCharge, bowDamage, canFireBow } from '../domain/interactions/draw-bow.js'
import {
  aquaAffinityEnabled,
  bowDamageWithEnchantments,
  durabilityWearWithEnchantments,
  enchantmentLevel,
  enchantmentProtectionFactor,
  fireAspectDurationTicks,
  flameDurationTicks,
  infinityPreventsArrowConsumption,
  lootingLevel,
  meleeDamageWithEnchantments,
  knockbackLevel,
  punchKnockbackBonus,
  silkTouchEnabled,
  type EnchantmentSource,
} from '../domain/enchantment.js'
import {
  advanceMiningProgress,
  miningLootContextForItem,
} from '../domain/interactions/mining-progress.js'
import {
  FISHING_MAX_ENCHANTMENT_LEVEL,
  fishingLootSampleWithLuckOfTheSea,
  fishingWaitTicksWithLure,
} from '../domain/interactions/fishing-enchantment.js'
import {
  fishingOpenWaterAt,
} from '../domain/interactions/fishing-open-water.js'
import {
  MeleeCooldownTicksSchema,
  DEFAULT_MELEE_REACH,
  meleeCriticalMotion,
  prepareMeleeAttack,
  type MeleeTargetInputFailure,
  type MeleeAttackIntent,
} from '../domain/interactions/melee-attack.js'
import { knockbackDirection, type KnockbackDirection } from '../domain/interactions/knockback.js'
import { directionComponent, normalizeDirection3 } from '../domain/math/direction.js'
import {
  ENDER_PEARL_DAMAGE,
  enderPearlDisplacement,
  shouldSpawnEndermite,
} from '../domain/interactions/throw-ender-pearl.js'
import {
  ENDERMITE_KIND,
  ENDERMITE_MAX_HEALTH,
  isHostileMobSnapshot,
  initialBehaviourOfKind,
  planMobDamageRoster,
  rollCasualtyDrops,
  DROPPED_ITEM_KIND,
  PRIMED_TNT_KIND,
  type MobKillCredit,
} from '../domain/entities/mob-frame.js'
import type { Damage } from '../domain/death-cause.js'
import { solidityFromStore } from '../domain/in-memory-world.js'
import type { EntityWorldQueryFailure } from '../domain/entities/entity-world-cell.js'

const blockPositionForRequest = (
  state: GameplayStageContext['state'],
  key: BlockPositionKey,
  source: 'Mining' | 'BlockUse' | 'ItemUse' | 'Tnt',
  requestId?: string,
): Effect.Effect<BlockPosition | undefined> => Effect.gen(function* () {
  const result = blockPositionForKey(key)
  if (Result.isFailure(result)) {
    yield* recordGameplayRequestFault(state, source, requestId, 'InvalidBlockPositionKey', key)
    return undefined
  }
  return result.success
})

const invalidBlockLootContextReason = (
  context: unknown,
): 'InvalidBlockLootContext' | 'InvalidBlockLootFortuneLevel' | undefined => {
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

const cropAt = (
  snapshot: CropSnapshot,
  dimension: string,
  position: BlockPosition,
): CropState | undefined =>
  snapshot.crops.find((crop) =>
    crop.dimension === dimension &&
    crop.position.x === position.x &&
    crop.position.y === position.y &&
    crop.position.z === position.z,
  )

const cropCandidate = (
  ownerId: import('@nerima-games/mc-sim').ReplicatedOwnerId,
  crops: ReadonlyArray<CropState>,
): ReplicatedOwnerCandidate => ({ ownerId, state: { crops } })

const applyGameplayBlockStateRule = (
  state: GameplayStageContext['state'],
  world: GameplayStageContext['blockStateWorld'],
  dimension: Dimension,
  request: BlockStateRuleRequest,
  ownerChanges?: ReadonlyArray<ReplicatedOwnerCandidate>,
  expectedWorldRevision?: WorldRevision,
): Effect.Effect<BlockStateRuleOutcome> =>
  Effect.gen(function* () {
    const port = world?.forDimension(dimension, ownerChanges, expectedWorldRevision)
    const outcome = port === undefined
      ? { _tag: 'PortUnavailable' as const, position: request.position }
      : yield* applyBlockStateRule(port, request)
    yield* Ref.update(state.blockStateRuleResults, (results) => [...results, {
      requestId: request.requestId,
      outcome,
    }])
    return outcome
  })

const UNUSED_CROP_STAGES = Schema.decodeUnknownSync(BoneMealCropStagesSchema)(2)

/** Bone meal on a sapling or grass. The bone meal is spent in the commit that changes the world, and only then. */
const boneMealPlant = (
  state: GameplayStageContext['state'],
  world: GameplayStageContext['blockStateWorld'],
  dimension: Dimension,
  requestId: string,
  at: BlockPosition,
  block: BlockType,
  spent: ReplicatedOwnerCandidate,
  revision: WorldRevision,
): Effect.Effect<BoneMealOutcome> =>
  Effect.gen(function* () {
    const draw = Result.getOrThrow(nextRoll(yield* Ref.get(state.rollSeed)))
    yield* Ref.set(state.rollSeed, draw.seed)
    const outcome = yield* applyGameplayBlockStateRule(state, world, dimension, {
      requestId,
      position: at,
      operation: {
        _tag: 'BoneMeal',
        cropStages: UNUSED_CROP_STAGES,
        saplingRoll: Schema.decodeUnknownSync(BlockStateRandomRollSchema)(draw.roll),
        treeSpaceAvailable: true,
      },
    }, [spent], revision)
    if (outcome._tag === 'Applied') return { _tag: 'applied', at }
    if (outcome._tag === 'NoChange') return { _tag: 'noGrowth', at, block }
    if (outcome._tag === 'Unavailable') return { _tag: 'stateUnavailable', at, reason: outcome.reason }
    const operation = outcome._tag === 'Unsupported' && outcome.operation === 'writeState' ? 'writeState' : 'readState'
    return { _tag: 'stateUnsupported', at, block, operation }
  })

// Projecting CropOwner progress advances one age per request, so each request
// uses the fastest speed level and a roll that always grows.
const CROP_PROJECTION_TICK: BlockStateRuleRequest['operation'] = {
  _tag: 'CropRandomTick',
  speedLevel: Schema.decodeUnknownSync(CropGrowthSpeedLevelSchema)(10),
  roll: Schema.decodeUnknownSync(BlockStateRandomRollSchema)(0),
}

const cropTargetAge = (crop: CropState): number => {
  const maximumAge = crop.crop === 'nether_wart_crop' ? 3 : 7
  return Math.min(maximumAge, Math.floor((crop.growthSecs / maturitySecsFor(crop.crop)) * maximumAge))
}

// CropOwner remains the clock; the block state's age only projects its progress.
const projectCropAge = (
  state: GameplayStageContext['state'],
  world: GameplayStageContext['blockStateWorld'],
  crop: CropState,
  onOwnerApplied: () => void,
  ownerChanges?: ReadonlyArray<ReplicatedOwnerCandidate>,
  expectedWorldRevision?: WorldRevision,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const targetAge = cropTargetAge(crop)
    if (targetAge === 0) return
    const requestId = `crop-growth:${crop.dimension}:${crop.position.x}:${crop.position.y}:${crop.position.z}:${targetAge}`
    const port = world?.forDimension(crop.dimension)
    if (port === undefined) {
      yield* applyGameplayBlockStateRule(state, world, crop.dimension, {
        requestId,
        position: crop.position,
        operation: CROP_PROJECTION_TICK,
      })
      return
    }

    const current = yield* port.read(crop.position)
    if (current._tag !== 'Found') {
      const outcome = yield* applyGameplayBlockStateRule(state, world, crop.dimension, {
        requestId,
        position: crop.position,
        operation: CROP_PROJECTION_TICK,
      }, ownerChanges, expectedWorldRevision)
      if (outcome._tag === 'Applied') onOwnerApplied()
      return
    }
    if (current.cell.state.age !== undefined && current.cell.state.age >= targetAge) {
      return
    }

    let ownerWritePending = ownerChanges
    for (let age = current.cell.state.age ?? -1; age < targetAge; age += 1) {
      const outcome = yield* applyGameplayBlockStateRule(state, world, crop.dimension, {
        requestId,
        position: crop.position,
        operation: CROP_PROJECTION_TICK,
      }, ownerWritePending, ownerWritePending === undefined ? undefined : expectedWorldRevision)
      if (outcome._tag !== 'Applied') return
      if (ownerWritePending !== undefined) {
        ownerWritePending = undefined
        onOwnerApplied()
      }
    }
  })

type IndexedPlantChunk = Readonly<{
  blocks: ReadonlyChunk['blocks']
  saplings: ReadonlyArray<BlockPosition>
  growing: ReadonlyArray<BlockPosition>
}>

const SAPLING_TICK_INTERVAL_SECS = 1
const SAPLING_TICK_FRAME_BUDGET = 8
const SAPLING_BLOCK_ID = Option.getOrThrow(blockIdOf('sapling'))
const GROWING_PLANT_BLOCK_IDS = Uint8Array.from({ length: 256 }, (_, id) => isRandomlyGrowingPlant(BlockId(id)) ? 1 : 0)

// ChunkStore publishes replacement block buffers, so unchanged chunks need no
// full scan on each interactions-stage tick.
const indexPlantsInChunk = (
  coord: Readonly<{ cx: number; cz: number }>,
  chunk: ReadonlyChunk,
): IndexedPlantChunk => {
  const saplings: Array<BlockPosition> = []
  const growing: Array<BlockPosition> = []
  for (let x = 0; x < CHUNK_SIZE_XZ; x += 1) {
    for (let z = 0; z < CHUNK_SIZE_XZ; z += 1) {
      for (let y = 0; y < CHUNK_HEIGHT; y += 1) {
        const block = chunk.blocks[blockIndex(x, y, z)]
        const found = block === SAPLING_BLOCK_ID
          ? saplings
          : GROWING_PLANT_BLOCK_IDS[Number(block)] === 1 ? growing : undefined
        found?.push(blockPosition(
          BlockAxis(coord.cx * CHUNK_SIZE_XZ + x),
          BlockAxis(y),
          BlockAxis(coord.cz * CHUNK_SIZE_XZ + z),
        ))
      }
    }
  }
  return { blocks: chunk.blocks, saplings, growing }
}

const saplingTreeSpaceForBlock = (
  position: BlockPosition,
  reading: BlockReading,
): SaplingTreeSpaceResult => {
  if (reading._tag === 'ChunkNotLoaded') return { _tag: 'ChunkNotLoaded' }
  if (reading._tag === 'OutOfWorld') return { _tag: 'OutOfWorld' }

  // The store returns validated BlockIds; blockTypeOfId fails only when the fixed
  // registry itself cannot be built, which would fail every id alike.
  const type = Result.getOrThrow(blockTypeOfId(reading.block))
  if (type === undefined) {
    return {
      _tag: 'BlockTypeDecodeFailed',
      position,
      block: reading.block,
      failure: { _tag: 'UnregisteredBlockId' },
    }
  }
  return type === 'air' ? { _tag: 'Available' } : { _tag: 'Blocked' }
}

const treeSpaceAt = (
  store: GameplayStageContext['store'],
  position: BlockPosition,
): Effect.Effect<SaplingTreeSpaceResult> =>
  Effect.gen(function* () {
    // Sapling positions are indexed from the world's 0..CHUNK_HEIGHT Y range.
    // BlockPosition neighbours remain numerically valid above the world, so the
    // store's OutOfWorld result is the authoritative boundary check.
    const first = blockPosition(position.x, BlockAxis(position.y + 1), position.z)
    const second = blockPosition(position.x, BlockAxis(position.y + 2), position.z)
    const firstResult = saplingTreeSpaceForBlock(first, yield* store.getBlock(first))
    if (firstResult._tag !== 'Available') return firstResult
    return saplingTreeSpaceForBlock(second, yield* store.getBlock(second))
  })

const makeSaplingGrowthTick = (
  state: GameplayStageContext['state'],
  store: GameplayStageContext['store'],
  blockStateWorld: GameplayStageContext['blockStateWorld'],
): ((dimension: Dimension, dt: number) => Effect.Effect<void>) => {
  const indexedChunks = new Map<string, IndexedPlantChunk>()
  let elapsedSecs = 0
  let plantSeed: number | undefined

  const candidates = (): Effect.Effect<Pick<IndexedPlantChunk, 'saplings' | 'growing'>> =>
    Effect.gen(function* () {
      const loaded = yield* store.loadedCoords
      const loadedKeys = new Set<string>()
      const saplings: Array<BlockPosition> = []
      const growing: Array<BlockPosition> = []
      for (const coord of loaded) {
        const key = `${coord.cx},${coord.cz}`
        loadedKeys.add(key)
        const chunk = yield* store.peek(coord)
        if (chunk === undefined) {
          indexedChunks.delete(key)
          continue
        }
        const cached = indexedChunks.get(key)
        const indexed = cached?.blocks === chunk.blocks ? cached : indexPlantsInChunk(coord, chunk)
        indexedChunks.set(key, indexed)
        saplings.push(...indexed.saplings)
        growing.push(...indexed.growing)
      }
      for (const key of indexedChunks.keys()) {
        if (!loadedKeys.has(key)) indexedChunks.delete(key)
      }
      return { saplings, growing }
    })

  // Plants draw from their own seed, so a field of cane does not move the rolls of anything else.
  const growPlants = (
    world: NonNullable<GameplayStageContext['blockStateWorld']>,
    dimension: Dimension,
    plants: ReadonlyArray<BlockPosition>,
    ticks: number,
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      const port = world.forDimension(dimension)
      for (let tick = 0; tick < ticks; tick += 1) {
        const batch = Result.getOrThrow(drawRolls(plantSeed ?? (yield* Ref.get(state.rollSeed)), plants.length))
        plantSeed = batch.seed
        for (const [index, position] of plants.entries()) {
          const roll = Schema.decodeUnknownSync(BlockStateRandomRollSchema)(Result.getOrThrow(rollAt(batch, index)))
          const edits = yield* plantGrowthEdits(port, position, roll)
          const [grown] = edits
          if (grown === undefined) continue
          const objection = yield* Effect.result(mushroomLightObjection(store, grown.block, grown.position))
          if (Result.isFailure(objection)) {
            yield* recordGameplayEntityStageFault(state, {
              _tag: 'WorldDataFailure',
              source: 'SaplingGrowth',
              operation: 'ReadLight',
              position: grown.position,
              reason: objection.failure,
            })
            continue
          }
          if (objection.success !== undefined) continue
          const written = yield* port.write(edits)
          yield* Ref.update(state.blockStateRuleResults, (results) => [...results, {
            requestId: `plant-growth:${position.x}:${position.y}:${position.z}:${tick}`,
            outcome: written._tag === 'Written'
              ? { _tag: 'Applied' as const, edits }
              : { _tag: 'Unsupported' as const, operation: written.operation, position },
          }])
        }
      }
    })

  return (dimension, dt) =>
    Effect.gen(function* () {
      if (blockStateWorld === undefined) return
      // Frame rate only affects the remainder; saplings get at most one attempt
      // per accumulated gameplay second.
      const elapsed = Math.min(
        SAPLING_TICK_INTERVAL_SECS * SAPLING_TICK_FRAME_BUDGET,
        elapsedSecs + Math.max(0, dt),
      )
      const ticks = Math.floor(elapsed / SAPLING_TICK_INTERVAL_SECS)
      elapsedSecs = elapsed - ticks * SAPLING_TICK_INTERVAL_SECS
      if (ticks === 0) return

      const { saplings, growing } = yield* candidates()
      if (growing.length > 0) yield* growPlants(blockStateWorld, dimension, growing, ticks)
      if (saplings.length === 0) return
      let seed = yield* Ref.get(state.rollSeed)
      for (let tick = 0; tick < ticks; tick += 1) {
        // state.rollSeed holds a normalised seed and saplings.length is a valid count.
        const batch = Result.getOrThrow(drawRolls(seed, saplings.length))
        seed = batch.seed
        for (const [index, position] of saplings.entries()) {
          const lightResult = yield* Effect.result(store.getLight(position))
          if (Result.isFailure(lightResult)) {
            yield* recordGameplayEntityStageFault(state, {
              _tag: 'WorldDataFailure',
              source: 'SaplingGrowth',
              operation: 'ReadLight',
              position,
              reason: lightResult.failure,
            })
            continue
          }
          const light = lightResult.success
          if (light._tag !== 'Light' || Math.max(light.sky, light.block) < 9) continue
          const treeSpace = yield* treeSpaceAt(store, position)
          yield* applyGameplayBlockStateRule(state, blockStateWorld, dimension, {
            requestId: `sapling-growth:${position.x}:${position.y}:${position.z}:${tick}`,
            position,
            operation: {
              _tag: 'SaplingGrowthAttempt',
              // index enumerates saplings, which is the batch length, and frame
              // rolls lie in [0, 1).
              roll: Schema.decodeUnknownSync(BlockStateRandomRollSchema)(Result.getOrThrow(rollAt(batch, index))),
              treeSpace,
            },
          })
        }
      }
      yield* Ref.set(state.rollSeed, seed)
    })
}

// Callers hold schema-decoded item types, and every registered item admits a stack of one.
const singleItemStack = (item: Parameters<typeof itemStack>[0]) =>
  Result.getOrThrow(itemStack(item, StackCount(1)))

const DEFAULT_WEAPON_ITEM_DAMAGE = Result.getOrThrow(weaponComponent()).itemDamagePerAttack
const FISHING_ROD_REEL_WEAR = 1
const VALIDATED_FISHING_ROD_LOCATION = Symbol('ValidatedFishingRodLocation')

type FishingEnchantments = Readonly<{
  lureLevel: EnchantmentLevelValue
  luckOfTheSeaLevel: EnchantmentLevelValue
  openWater: boolean
}>

const fishingEnchantmentsForRod = (
  rod: Pick<EquipmentItem, 'components'> | null,
  openWater: boolean,
): FishingEnchantments => {
  const enchantments = rod?.components.enchantments ?? []
  return {
    lureLevel: Result.getOrThrow(EnchantmentLevel.result(
      Math.min(FISHING_MAX_ENCHANTMENT_LEVEL, enchantmentLevel(enchantments, 'lure')),
    )),
    luckOfTheSeaLevel: Result.getOrThrow(EnchantmentLevel.result(
      Math.min(
        FISHING_MAX_ENCHANTMENT_LEVEL,
        enchantmentLevel(enchantments, 'luck_of_the_sea'),
      ),
    )),
    openWater,
  }
}

type ValidatedFishingRodLocation = Readonly<{
  storage: PlayerStorage
  location: StorageLocation
  rod: Pick<EquipmentItem, 'components'>
  [VALIDATED_FISHING_ROD_LOCATION]: true
}>

const validatedFishingRodAt = (
  storage: PlayerStorage,
  location: StorageLocation,
): ValidatedFishingRodLocation | undefined => {
  const heldStack = location._tag === 'Inventory'
    ? storage.inventory.slots[location.slotIndex]
    : storage.equipment.slots[location.slot]
  return heldStack?.item === 'fishing_rod'
    ? { storage, location, rod: heldStack, [VALIDATED_FISHING_ROD_LOCATION]: true }
    : undefined
}

// Kernel and docs/responsibility.md define no reel wear amount; mirror `wearRod` from src/domain/interactions/fishing.ts.
const damageValidatedFishingRodAt = (rod: ValidatedFishingRodLocation): PlayerStorage =>
  damagePlayerStorageAt(rod.storage, rod.location, FISHING_ROD_REEL_WEAR).storage

/**
 * Recovers cast-time modifiers for an active cast that has no record, e.g. one
 * restored from a save written before the record owner existed or cast through
 * `castFishingWithService`. Enchantments come from the rod the request holds and
 * open water from the world around the bobber, in the bobber's dimension, now;
 * nothing is assumed. Returns undefined after recording why the rebuild failed.
 */
const rebuildFishingEnchantments = (
  state: GameplayStageContext['state'],
  context: NonNullable<GameplayStageContext['commit']>,
  request: FishingItemUseRequest,
  bobber: ProjectileId,
  heldRod: Pick<EquipmentItem, 'components'> | undefined,
): Effect.Effect<FishingEnchantments | undefined> =>
  Effect.gen(function* () {
    if (heldRod === undefined) {
      yield* recordGameplayRequestFault(state, 'ItemUse', request.requestId, 'FishingRodNotHeld')
      return undefined
    }
    const projectileOwnerId = context.projectileOwnerId ?? PROJECTILE_REPLICATED_OWNER_ID
    const projectiles = yield* Effect.result(context.coordinator.observe(
      projectileOwnerId,
      ProjectileServiceSnapshotSchema,
      [],
    ))
    if (Result.isFailure(projectiles)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Fishing', error: projectiles.failure,
      })
      return undefined
    }
    const record = projectiles.success.state.projectiles.find((projectile) => projectile.id === bobber)
    if (record === undefined) {
      yield* recordGameplayEntityStageFault(state, { _tag: 'FishingBobberUnavailable', actor: request.actor, bobber })
      return undefined
    }
    const openWater = yield* Effect.result(fishingOpenWaterAt(
      (positions) => Effect.map(
        context.coordinator.observe(
          projectileOwnerId,
          ProjectileServiceSnapshotSchema,
          positions.map((position) => ({ dimension: record.dimension, position })),
        ),
        (observed) => observed.blocks.map(({ reading }) => reading),
      ),
      record.projectile.position,
    ))
    if (Result.isSuccess(openWater)) return fishingEnchantmentsForRod(heldRod, openWater.success)
    const failure = openWater.failure
    if (failure._tag !== 'FishingOpenWaterReadFailure') {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Fishing', error: failure,
      })
    } else if (failure.reason === 'InvalidPosition') {
      yield* recordGameplayEntityWorldDataFault(state, 'Fishing', {
        _tag: 'EntityWorldInvalidCell',
        reason: 'not-block-coordinate',
        position: kernelPosition(
          PositionAxis(failure.position.x),
          PositionAxis(failure.position.y),
          PositionAxis(failure.position.z),
        ),
      })
    } else {
      yield* recordGameplayEntityStageFault(state, {
        _tag: 'WorldDataFailure',
        source: 'Fishing',
        operation: 'ReadBlock',
        position: failure.position,
        reason: { _tag: failure.reason, position: failure.position },
      })
    }
    return undefined
  })

type PlayerStorageCommitSnapshot = Readonly<{
  world: WorldCommitPlanFragment<unknown>['world']
  expectedRevision: WorldCommitPlanFragment<unknown>['expectedRevision']
  expectedDimensions: WorldCommitPlanFragment<unknown>['expectedDimensions']
  state: PlayerStorage
}>

const isMeleeWeaponItem = (item: ItemType): boolean =>
  item.endsWith('_sword') || item.endsWith('_axe') || item.endsWith('_pickaxe') ||
  item.endsWith('_shovel') || item.endsWith('_hoe')

const VALIDATED_MELEE_WEAPON_LOCATION = Symbol('ValidatedMeleeWeaponLocation')

type ValidatedMeleeWeaponLocation = Readonly<{
  storage: PlayerStorage
  location: StorageLocation
  item: ItemType | null
  wear: number
  [VALIDATED_MELEE_WEAPON_LOCATION]: true
}>

const isMeleeToolLocation = (location: unknown): location is Extract<StorageLocation, { _tag: 'Inventory' }> =>
  typeof location === 'object' && location !== null &&
    '_tag' in location && location._tag === 'Inventory' &&
    'slotIndex' in location && Schema.is(HeldInventorySlotIndexSchema)(location.slotIndex)

const validatedMeleeWeaponAt = (
  storage: PlayerStorage,
  location: Extract<StorageLocation, { readonly _tag: 'Inventory' }>,
): ValidatedMeleeWeaponLocation => {
  const heldStack = storage.inventory.slots[location.slotIndex]
  const item = heldStack !== undefined && heldStack !== null && isMeleeWeaponItem(heldStack.item)
    ? heldStack.item
    : null
  return {
    storage,
    location,
    item,
    wear: item === null ? 0 : heldStack?.components?.weapon?.itemDamagePerAttack ?? DEFAULT_WEAPON_ITEM_DAMAGE,
    [VALIDATED_MELEE_WEAPON_LOCATION]: true,
  }
}

const damageValidatedMeleeWeaponAt = (
  weapon: ValidatedMeleeWeaponLocation,
  wear = weapon.wear,
): PlayerStorage => damagePlayerStorageAt(weapon.storage, weapon.location, wear).storage

const UNDEAD_MOB_KINDS = new Set([
  'bogged', 'drowned', 'husk', 'phantom', 'skeleton', 'skeleton_horse', 'stray', 'wither',
  'wither_skeleton', 'zoglin', 'zombie', 'zombie_horse', 'zombie_villager', 'zombified_piglin',
])
const ARTHROPOD_MOB_KINDS = new Set(['bee', 'cave_spider', 'endermite', 'silverfish', 'spider'])

const meleeEnchantmentTarget = (kind: string): 'undead' | 'arthropod' | 'other' =>
  UNDEAD_MOB_KINDS.has(kind) ? 'undead' : ARTHROPOD_MOB_KINDS.has(kind) ? 'arthropod' : 'other'

/** Whether the mob is still there after the hit, counting its armour. */
const mobSurvivesHit = (
  state: GameplayStageContext['state'],
  roster: Parameters<typeof planMobDamageRoster>[0],
  hit: Readonly<{ id: import('@nerima-games/mc-kernel').EntityId; damage: Damage }>,
): Effect.Effect<boolean> =>
  Effect.map(Ref.get(state.tickCount), (count) =>
    planMobDamageRoster(roster, [hit], Schema.decodeUnknownSync(SimulationTickSchema)(count))
      .roster.entities.some((entity) => entity.id === hit.id))

const igniteMobAfterCommit = (
  state: GameplayStageContext['state'],
  id: import('@nerima-games/mc-kernel').EntityId,
  position: Readonly<{ x: number; y: number; z: number }>,
  durationTicks: number,
): Effect.Effect<void> =>
  Ref.update(state.fireLifecycle, (current) => {
    const actors = current.burningActors ?? []
    const existing = actors.find((actor) => actor.id === id)
    return {
      ...current,
      burningActors: [
        ...actors.filter((actor) => actor.id !== id),
        {
          id,
          kind: 'entity' as const,
          position,
          remainingTicks: Math.max(existing?.remainingTicks ?? 0, durationTicks),
          damageCooldownTicks: existing?.damageCooldownTicks ?? 0,
        },
      ],
    }
  })

const commitMobDamage = (
  state: GameplayStageContext['state'],
  context: NonNullable<GameplayStageContext['commit']>,
  entitySnapshot: Readonly<{
    revision: WorldWriteBatch['expectedWorldRevision']
    state: Schema.Schema.Type<typeof GameplayEntityRosterSchema>
  }>,
  dimension: Dimension,
  hit: Readonly<{
    id: import('@nerima-games/mc-kernel').EntityId
    damage: Damage
    killCredit: Exclude<MobKillCredit, 'player-triggered-tnt'>
    lootingLevel: EnchantmentLevelValue
    burning?: boolean
  }> | undefined,
  storageCandidate?: Schema.Schema.Type<typeof PlayerStorageSnapshotSchema>,
  event?: Schema.Schema.Type<typeof DomainEventSchema>,
  rollSeedOverride?: number,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const ownerId = Option.getOrThrow(Option.fromNullishOr(context.entitiesOwnerId))
    const tick = Schema.decodeUnknownSync(SimulationTickSchema)(yield* Ref.get(state.tickCount))
    const damage = planMobDamageRoster(
      entitySnapshot.state,
      hit === undefined ? [] : [{
        id: hit.id,
        damage: hit.damage,
        killCredit: hit.killCredit,
        lastHitTick: tick,
        lootingLevel: hit.lootingLevel,
        ...(hit.burning === undefined ? {} : { burning: hit.burning }),
      }],
      tick,
    )
    // Damage planning preserves the validated roster and adds only validated hit metadata.
    const roster = Result.getOrThrow(restoreGameplayEntityMetadata(
      damage.roster,
      entitySnapshot.state,
      dimension,
    ))

    const seed = rollSeedOverride ?? (yield* Ref.get(state.rollSeed))
    // The frame seed, the wear-roll seed override, and generated casualties contain no external roll counts.
    const drops = damage.casualties.length === 0
      ? undefined
      : Result.getOrThrow(rollCasualtyDrops(damage.casualties, seed))
    const casualtyExperience = drops === undefined
      ? undefined
      : Result.getOrThrow(rollCasualtyExperience(damage.casualties, drops.seed))
    const nextRollSeed = casualtyExperience?.seed
    const changes: Array<ReplicatedOwnerCandidate> = []
    if (damage.roster !== entitySnapshot.state) {
      changes.push({ ownerId, state: roster })
    }
    if (storageCandidate !== undefined && context.playerStorageOwnerId !== undefined) {
      changes.push({ ownerId: context.playerStorageOwnerId, state: storageCandidate })
    }
    if ((drops?.drops.length ?? 0) > 0) {
      const droppedItemsOwnerId = context.droppedItemsOwnerId
      if (droppedItemsOwnerId === undefined) {
        yield* recordGameplayUnsupportedOperation(state, {
          _tag: 'Unsupported', action: 'MobDrop', reason: 'OwnerRegistrationUnavailable',
        })
        return false
      }
      const droppedSnapshot = yield* Effect.result(context.coordinator.snapshot(
        droppedItemsOwnerId,
        DroppedItemOwnerSnapshotSchema,
      ))
      if (Result.isFailure(droppedSnapshot)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse', error: droppedSnapshot.failure,
        })
        return false
      }
      if (droppedSnapshot.success.revision !== entitySnapshot.revision) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse',
          error: new WorldRevisionConflict({
            expected: entitySnapshot.revision,
            actual: droppedSnapshot.success.revision,
          }),
        })
        return false
      }
      const appended = Result.getOrThrow(appendDroppedItemSpawns(
        droppedSnapshot.success.state,
        drops!.drops.map(({ item, count, at }) => ({
          item, count, at, dimension, eligibleFromFrame: tick + DROPPED_ITEM_PICKUP_DELAY_TICKS,
        })),
        entitySnapshot.revision,
      ))
      changes.push({ ownerId: droppedItemsOwnerId, state: appended })
    }
    if (changes.length === 0) return true

    const committed = yield* Effect.result(context.coordinator.commit({
      expectedRevision: entitySnapshot.revision,
      expectedDimensions: [],
      changes,
    }))
    if (Result.isFailure(committed)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'WorldCommit', subject: 'Player', error: committed.failure,
      })
      return false
    }
    if (drops?._tag === 'Unsupported') {
      yield* recordMobRuleIssues(state, 'MobDrop', drops.issues)
    }
    if (casualtyExperience?._tag === 'Unsupported') {
      yield* recordMobRuleIssues(state, 'MobExperience', casualtyExperience.issues)
    }
    if (damage.casualties.length > 0 && nextRollSeed !== undefined) yield* Ref.set(state.rollSeed, nextRollSeed)
    else if (rollSeedOverride !== undefined) yield* Ref.set(state.rollSeed, rollSeedOverride)
    if ((drops?.drops.length ?? 0) > 0) {
      yield* Ref.update(state.mobDrops, (pending) => [...pending, ...drops!.drops])
    }
    if ((casualtyExperience?.experience.length ?? 0) > 0) {
      yield* Ref.update(state.mobExperience, (pending) => [...pending, ...casualtyExperience!.experience])
    }
    if (event !== undefined && context.eventBus !== undefined) {
      const published = yield* Effect.result(context.eventBus.publish(event))
      if (Result.isFailure(published)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'EventPublish', subject: 'Player', error: published.failure,
        })
      }
    }
    return true
  })

const processBowShot = (
  state: GameplayStageContext['state'],
  context: GameplayStageContext['commit'],
  store: GameplayStageContext['store'],
  request: BowShotRequest,
  playerDead: boolean,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (!Number.isFinite(request.chargeSecs) || request.chargeSecs < 0) {
      yield* recordGameplayRequestFault(state, 'ItemUse', request.requestId, 'InvalidBowChargeSecs')
      return
    }
    let powerLevel: EnchantmentLevelValue | undefined
    if (Object.hasOwn(request, 'powerLevel')) {
      const decoded = Schema.decodeUnknownResult(
        Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 })).pipe(Schema.brand('EnchantmentLevel')),
      )(request.powerLevel)
      if (Result.isFailure(decoded)) {
        yield* recordGameplayRequestFault(state, 'ItemUse', request.requestId, 'InvalidBowPowerLevel')
        return
      }
      powerLevel = decoded.success
    }
    const result = (outcome: 'Fired' | 'Undercharged' | 'DuplicateRequest' | 'PlayerDead' | 'InventoryUnavailable') => {
      if (request.requestId === undefined) return Effect.void
      const entry: import('./registration-core.js').BowShotResult = outcome === 'Fired'
        ? { requestId: request.requestId, success: true, outcome }
        : { requestId: request.requestId, success: false, outcome }
      return Ref.update(state.bowShotResults, (results) => [...results, entry])
    }
    if (request.requestId !== undefined) {
      const handled = yield* Ref.get(state.handledBowShotRequestIds)
      if (handled.has(request.requestId)) {
        yield* result('DuplicateRequest')
        return
      }
    }
    if (!canFireBow(request.chargeSecs)) {
      yield* result('Undercharged')
      return
    }
    if (playerDead) {
      yield* result('PlayerDead')
      return
    }
    if (context === undefined) {
      yield* recordGameplayUnsupportedOperation(state, {
        _tag: 'Unsupported', action: 'BowShot',
        ...(request.requestId === undefined ? {} : { requestId: request.requestId }),
        reason: 'WorldCommitCoordinatorUnavailable',
      })
      yield* Ref.update(state.pendingBowShots, (pending) => [request, ...pending])
      return
    }
    if (
      context.entitiesOwnerId === undefined || context.playerOwnerId === undefined ||
      context.playerStorageOwnerId === undefined
    ) {
      yield* recordGameplayUnsupportedOperation(state, {
        _tag: 'Unsupported', action: 'BowShot',
        ...(request.requestId === undefined ? {} : { requestId: request.requestId }),
        reason: 'OwnerRegistrationUnavailable',
      })
      yield* Ref.update(state.pendingBowShots, (pending) => [request, ...pending])
      return
    }
    const player = yield* Effect.result(context.coordinator.snapshot(context.playerOwnerId, PlayerServiceSnapshotSchema))
    if (Result.isFailure(player)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player', error: player.failure,
      })
      yield* Ref.update(state.pendingBowShots, (pending) => [request, ...pending])
      return
    }
    const entities = yield* Effect.result(context.coordinator.snapshot(context.entitiesOwnerId, GameplayEntityRosterSchema))
    if (Result.isFailure(entities)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player', error: entities.failure,
      })
      yield* Ref.update(state.pendingBowShots, (pending) => [request, ...pending])
      return
    }
    if (player.success.revision !== entities.success.revision) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player',
        error: new WorldRevisionConflict({ expected: player.success.revision, actual: entities.success.revision }),
      })
      yield* Ref.update(state.pendingBowShots, (pending) => [request, ...pending])
      return
    }

    const storage = yield* Effect.result(context.coordinator.snapshot(
      context.playerStorageOwnerId,
      PlayerStorageSnapshotSchema,
    ))
    if (Result.isFailure(storage)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player', error: storage.failure,
      })
      yield* Ref.update(state.pendingBowShots, (pending) => [request, ...pending])
      return
    }
    if (storage.success.revision !== entities.success.revision) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player',
        error: new WorldRevisionConflict({ expected: entities.success.revision, actual: storage.success.revision }),
      })
      yield* Ref.update(state.pendingBowShots, (pending) => [request, ...pending])
      return
    }
    const heldBow = storage.success.state.inventory.slots[request.inventory.slotIndex]
    if (heldBow?.item !== 'bow') {
      yield* result('InventoryUnavailable')
      return
    }
    const bowEnchantments: EnchantmentSource = heldBow.components?.enchantments ?? []
    const infinity = infinityPreventsArrowConsumption(bowEnchantments)
    let storageCandidate: Schema.Schema.Type<typeof PlayerStorageSnapshotSchema> | undefined
    let seedAfterWear: number | undefined
    if (request.inventory.mode === 'survival') {
      const arrows = removeInventoryItem(storage.success.state.inventory, 'arrow', 1)
      if (Result.isFailure(arrows) || arrows.success.removed !== 1) {
        yield* result('InventoryUnavailable')
        return
      }
      const inventory = infinity
        ? storage.success.state
        : Result.getOrThrow(withInventory(storage.success.state, arrows.success.inventory))
      const currentSeed = yield* Ref.get(state.rollSeed)
      const unbreaking = enchantmentLevel(bowEnchantments, 'unbreaking')
      // The internal frame seed and fixed one-roll batch are valid roll inputs.
      const wearRolls = unbreaking > 0 ? Result.getOrThrow(drawRolls(currentSeed, 1)) : undefined
      const appliedWear = durabilityWearWithEnchantments(
        1,
        bowEnchantments,
        wearRolls?.rolls ?? [],
        'tool',
      )
      storageCandidate = appliedWear === 0
        ? inventory
        : damagePlayerStorageAt(inventory, {
          _tag: 'Inventory', slotIndex: request.inventory.slotIndex,
        }, appliedWear).storage
      if (wearRolls !== undefined) seedAfterWear = wearRolls.seed
    }

    const target = shotTargetWithCandidate(
      entities.success.state.entities,
      request.origin,
      {
        x: request.dirX,
        y: request.dirY,
        z: request.dirZ,
      },
    )
    let hit: Readonly<{
      id: import('@nerima-games/mc-kernel').EntityId
      damage: Damage
    lootingLevel: EnchantmentLevelValue
      burning?: boolean
    }> | undefined
    let knockback: KnockbackDirection | undefined
    if (target !== undefined) {
      const unitAim = { x: directionComponent(0), y: directionComponent(0), z: directionComponent(0) }
      normalizeDirection3(
        directionComponent(request.dirX),
        directionComponent(request.dirY),
        directionComponent(request.dirZ),
        unitAim,
      )
      const end = kernelPosition(
        PositionAxis(request.origin.x + unitAim.x * target.hit.distance),
        PositionAxis(request.origin.y + unitAim.y * target.hit.distance),
        PositionAxis(request.origin.z + unitAim.z * target.hit.distance),
      )
      const isBlockedAt = solidityFromStore(store)
      let terrainFailure: EntityWorldQueryFailure | undefined
      const blocked = shotBlockedByTerrain((x, y, z) => {
        const blockResult = isBlockedAt({ x, y, z })
        if (Result.isFailure(blockResult)) {
          terrainFailure ??= blockResult.failure
          return true
        }
        return blockResult.success
      }, request.origin, end)
      if (terrainFailure !== undefined) {
        yield* recordGameplayEntityWorldDataFault(state, 'ProjectileLineOfSight', terrainFailure)
        yield* Ref.update(state.pendingBowShots, (pending) => [request, ...pending])
        return
      }
      if (!blocked) {
        const damageEnchantments: EnchantmentSource = powerLevel === undefined
          ? bowEnchantments
          : [{ id: 'power', level: powerLevel }]
        // The request decoder bounds charge and enchantment levels before this finite calculation.
        const amount = DamageAmount(bowDamageWithEnchantments(
          bowDamage(bowCharge(request.chargeSecs)),
          damageEnchantments,
        ))
        const flame = flameDurationTicks(bowEnchantments) > 0
        const pose = player.success.state.pose.feetPosition
        const direction = knockbackDirection(
          target.candidate.feetPosition.x - pose.x,
          target.candidate.feetPosition.z - pose.z,
        )
        if (Result.isFailure(direction)) {
          yield* recordGameplayStageFailure(state, {
            _tag: 'Failed', operation: 'CandidateBuild', subject: 'Entities', error: direction.failure,
          })
        } else {
          hit = {
            id: target.hit.id,
            damage: { amount, cause: 'projectile' },
            lootingLevel: lootingLevel(bowEnchantments),
            ...(flame ? { burning: true } : {}),
          }
          knockback = direction.success
        }
      }
    }

    let damageEvent: Schema.Schema.Type<typeof DomainEventSchema> | undefined
    if (hit !== undefined && target !== undefined) {
      const tick = yield* Ref.get(state.tickCount)
      const position = Schema.decodeUnknownSync(WorldPositionSchema)({
        dimension: player.success.state.pose.feetPosition.dimension,
        x: target.candidate.feetPosition.x,
        y: target.candidate.feetPosition.y,
        z: target.candidate.feetPosition.z,
      })
      const event = Schema.decodeUnknownSync(DomainEventSchema)({
        _tag: 'EntityDamaged', tick, entity: hit.id,
        position, amount: hit.damage.amount, cause: 'projectile',
      })
      damageEvent = event
    }

    const committed = yield* commitMobDamage(
      state,
      context,
      entities.success,
      player.success.state.pose.feetPosition.dimension,
      hit === undefined ? undefined : { ...hit, killCredit: 'player' },
      storageCandidate,
      damageEvent,
      seedAfterWear,
    )
    if (!committed) {
      yield* Ref.update(state.pendingBowShots, (pending) => [request, ...pending])
      return
    }
    if (hit !== undefined && knockback !== undefined) {
      yield* requestMobKnockback(state, {
        id: hit.id,
        direction: knockback,
        distance: knockbackDistance(BASE_KNOCKBACK + punchKnockbackBonus(bowEnchantments)),
      })
      if (flameDurationTicks(bowEnchantments) > 0 && target !== undefined &&
        (yield* mobSurvivesHit(state, entities.success.state, hit))) {
        yield* igniteMobAfterCommit(
          state,
          hit.id,
          target.candidate.feetPosition,
          flameDurationTicks(bowEnchantments),
        )
      }
    }
    if (request.requestId !== undefined) {
      yield* Ref.update(state.handledBowShotRequestIds, (handled) => new Set(handled).add(request.requestId!))
    }
    yield* result('Fired')
  })

const processMeleeAttack = (
  state: GameplayStageContext['state'],
  context: GameplayStageContext['commit'],
  request: MeleeAttackRequest,
  playerDead: boolean,
): Effect.Effect<void> => Effect.gen(function* () {
    const recordFailure = (outcome?: 'InvalidToolLocation') => {
      const requestId = request.requestId
      if (requestId === undefined) return Effect.void
      const failure: import('./registration-core.js').GameplayMeleeAttackResult = {
        requestId,
        success: false,
        ...(outcome === undefined ? {} : { outcome }),
      }
      return Ref.update(state.meleeAttackResults, (results) => [...results, failure])
    }
    if (playerDead) {
      if (request.requestId !== undefined) {
        const result: import('./registration-core.js').GameplayMeleeAttackResult = {
          requestId: request.requestId,
          success: false,
          outcome: 'PlayerDead',
        }
        yield* Ref.update(state.meleeAttackResults, (results) => [...results, result])
      }
      return
    }
    let blockDistance: AttackRangeDistance | undefined
    if (Object.hasOwn(request, 'hitDistance')) {
      const rawDistance = request.hitDistance
      const validatedDistance = typeof rawDistance === 'number'
        ? AttackRangeDistance.result(rawDistance)
        : undefined
      if (validatedDistance === undefined || Result.isFailure(validatedDistance)) {
        const failure: MeleeTargetInputFailure = { _tag: 'InvalidMeleeTargetInput', field: 'hitDistance' }
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'PlanBuild', subject: 'Entities', error: failure,
        })
        yield* recordFailure()
        return
      }
      blockDistance = validatedDistance.success
    }
    const statusModifiers = yield* Ref.get(state.playerStatusEffectModifiers)
    const criticalMotion = meleeCriticalMotion(request, statusModifiers.blindness)
    if (Result.isFailure(criticalMotion)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'PlanBuild', subject: 'Entities', error: criticalMotion.failure,
      })
      yield* recordFailure()
      return
    }
    const storageOwnerId = context?.playerStorageOwnerId
    if (
      context === undefined || context.entitiesOwnerId === undefined || context.playerOwnerId === undefined ||
      (request.toolLocation !== undefined && storageOwnerId === undefined)
    ) {
      yield* recordGameplayUnsupportedOperation(state, {
        _tag: 'Unsupported', action: 'MeleeAttack',
        ...(request.requestId === undefined ? {} : { requestId: request.requestId }),
        reason: context === undefined ? 'WorldCommitCoordinatorUnavailable' : 'OwnerRegistrationUnavailable',
      })
      yield* Ref.update(state.pendingMeleeAttacks, (pending) => [request, ...pending])
      return
    }
    const toolLocation = request.toolLocation
    if (toolLocation !== undefined && !isMeleeToolLocation(toolLocation)) {
      yield* recordFailure('InvalidToolLocation')
      return
    }
    const entities = yield* Effect.result(context.coordinator.snapshot(context.entitiesOwnerId, GameplayEntityRosterSchema))
    if (Result.isFailure(entities)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player', error: entities.failure,
      })
      yield* Ref.update(state.pendingMeleeAttacks, (pending) => [request, ...pending])
      return
    }
    const player = yield* Effect.result(context.coordinator.snapshot(context.playerOwnerId, PlayerServiceSnapshotSchema))
    if (Result.isFailure(player)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player', error: player.failure,
      })
      yield* Ref.update(state.pendingMeleeAttacks, (pending) => [request, ...pending])
      return
    }
    if (player.success.revision !== entities.success.revision) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player',
        error: new WorldRevisionConflict({ expected: entities.success.revision, actual: player.success.revision }),
      })
      yield* Ref.update(state.pendingMeleeAttacks, (pending) => [request, ...pending])
      return
    }
    const decodedTick = Schema.decodeUnknownResult(SimulationTickSchema)(yield* Ref.get(state.tickCount))
    if (Result.isFailure(decodedTick)) {
      yield* recordFailure()
      return
    }
    const tick = decodedTick.success
    const lastAttackTick = yield* Ref.get(state.meleeLastAttackTick)
    const ticksSinceLastAttack = Schema.decodeUnknownResult(MeleeCooldownTicksSchema)(
      lastAttackTick === null ? 25 : tick - lastAttackTick,
    )
    if (Result.isFailure(ticksSinceLastAttack)) {
      yield* recordFailure()
      return
    }
    let heldItem: ItemType | null = null
    let heldEnchantments: EnchantmentSource = []
    let storageCandidate: Schema.Schema.Type<typeof PlayerStorageSnapshotSchema> | undefined
    let seedAfterWear: number | undefined
    if (toolLocation !== undefined) {
      const storage = yield* Effect.result(context.coordinator.snapshot(
        storageOwnerId!,
        PlayerStorageSnapshotSchema,
      ))
      if (Result.isFailure(storage)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player', error: storage.failure,
        })
        yield* Ref.update(state.pendingMeleeAttacks, (pending) => [request, ...pending])
        return
      }
      if (storage.success.revision !== entities.success.revision) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player',
          error: new WorldRevisionConflict({ expected: entities.success.revision, actual: storage.success.revision }),
        })
        yield* Ref.update(state.pendingMeleeAttacks, (pending) => [request, ...pending])
        return
      }
      const weapon = validatedMeleeWeaponAt(storage.success.state, toolLocation)
      heldItem = weapon.item
      const heldStack = storage.success.state.inventory.slots[toolLocation.slotIndex]
      heldEnchantments = heldStack?.components?.enchantments ?? []
      if (weapon.wear > 0) {
        const unbreaking = enchantmentLevel(heldEnchantments, 'unbreaking')
        const currentSeed = yield* Ref.get(state.rollSeed)
        // The internal frame seed and the snapshot's branded ItemDamage wear are valid roll inputs.
        const wearRolls = unbreaking > 0 ? Result.getOrThrow(drawRolls(currentSeed, weapon.wear)) : undefined
        const appliedWear = durabilityWearWithEnchantments(
          weapon.wear,
          heldEnchantments,
          wearRolls?.rolls ?? [],
          'tool',
        )
        storageCandidate = appliedWear === 0
          ? storage.success.state
          : damageValidatedMeleeWeaponAt(weapon, appliedWear)
        if (wearRolls !== undefined) seedAfterWear = wearRolls.seed
      }
    }
    const intent: MeleeAttackIntent = {
      _tag: 'MeleeAttack',
      actor: EntityId('mx-gameplay:player-avatar'),
    }
    const preparationInput = {
      tick,
      dimension: player.success.state.pose.feetPosition.dimension,
      pose: player.success.state.pose,
      entities: entities.success.state.entities,
      heldItem,
      critical: criticalMotion.success,
      ticksSinceLastAttack: ticksSinceLastAttack.success,
      targetDamageState: null,
      ...(blockDistance === undefined ? {} : { blockDistance }),
    }
    const targetDamageStates = yield* Ref.get(state.meleeTargetDamageStates)
    const initialPreparation = prepareMeleeAttack(intent, preparationInput)
    if (Result.isFailure(initialPreparation)) {
      yield* recordFailure()
      return
    }
    // `prepareMeleeAttack` selected this ID from the same unchanged roster.
    const targetEntity = entities.success.state.entities.find(
      (entity) => entity.id === initialPreparation.success.target.id,
    )!
    // Both operands are finite: enchantment levels come from decoded storage,
    // and status modifiers are computed from validated effect state.
    const damageBonus = Brand.nominal<AttackDamageBonus>()(
      meleeDamageWithEnchantments(
        0,
        heldEnchantments,
        meleeEnchantmentTarget(targetEntity.kind),
      ) + statusModifiers.attackDamageBonus,
    )
    const previousTargetDamageState = targetDamageStates.get(initialPreparation.success.target.id) ?? null
    const preparation = prepareMeleeAttack(intent, {
      ...preparationInput,
      damageBonus,
      targetDamageState: previousTargetDamageState,
    })
    if (Result.isFailure(preparation)) {
      if (preparation.failure === 'target-invulnerable') {
        yield* Ref.set(state.meleeLastAttackTick, tick)
      }
      yield* recordFailure()
      return
    }
    const committed = yield* commitMobDamage(
      state,
      context,
      entities.success,
      player.success.state.pose.feetPosition.dimension,
      {
        id: preparation.success.target.id,
        damage: { amount: preparation.success.event.amount, cause: 'mob' },
        killCredit: 'player',
        lootingLevel: lootingLevel(heldEnchantments),
        ...(fireAspectDurationTicks(heldEnchantments) > 0 ? { burning: true } : {}),
      },
      storageCandidate,
      preparation.success.event,
      seedAfterWear,
    )
    if (!committed) {
      yield* Ref.update(state.pendingMeleeAttacks, (pending) => [request, ...pending])
      return
    }
    yield* Ref.set(state.meleeLastAttackTick, tick)
    yield* Ref.set(state.meleeTargetDamageStates, new Map(targetDamageStates).set(
      preparation.success.target.id,
      preparation.success.targetDamageState,
    ))
    yield* requestMobKnockback(state, {
      id: preparation.success.target.id,
      direction: preparation.success.knockback,
      distance: meleeKnockbackDistance(heldEnchantments, request.motion?.sprinting === true),
    })
    const fireDuration = fireAspectDurationTicks(heldEnchantments)
    if (fireDuration > 0 && targetEntity !== undefined &&
      (yield* mobSurvivesHit(state, entities.success.state, {
        id: preparation.success.target.id,
        damage: { amount: preparation.success.event.amount, cause: 'mob' },
      }))) {
      yield* igniteMobAfterCommit(
        state,
        preparation.success.target.id,
        targetEntity.feetPosition,
        fireDuration,
      )
    }
    if (request.requestId !== undefined) {
      const result: import('./registration-core.js').GameplayMeleeAttackResult = {
        requestId: request.requestId,
        success: true,
        target: preparation.success.target,
      }
      yield* Ref.update(state.meleeAttackResults, (results) => [...results, result])
    }
  })

// Vanilla knockback in units of 3 per 0.5 blocks/tick: 0.4 for any hit, 0.5 for each
// Knockback level and 0.5 for a sprinting hit (https://minecraft.wiki/w/Knockback_(mechanic)).
const MELEE_KNOCKBACK_PER_LEVEL = 3
const BASE_KNOCKBACK = 2.4
const BASE_KNOCKBACK_BLOCKS = 0.35

const knockbackDistance = (strength: number): BlockLength =>
  BlockLength(strength / BASE_KNOCKBACK * BASE_KNOCKBACK_BLOCKS)

const meleeKnockbackDistance = (enchantments: EnchantmentSource, sprinting: boolean): BlockLength =>
  knockbackDistance(BASE_KNOCKBACK + MELEE_KNOCKBACK_PER_LEVEL * (knockbackLevel(enchantments) + (sprinting ? 1 : 0)))

const blockCentre = (position: BlockPosition): DroppedItemSpawn['at'] => ({
  x: PositionAxis(position.x + 0.5),
  y: PositionAxis(position.y + 0.5),
  z: PositionAxis(position.z + 0.5),
})

// Vanilla grows a lone crop at 1/7 of its random ticks on wet farmland and at 1/13 on dry farmland
// (https://minecraft.wiki/w/Tutorials/Crop_farming#Growth_rate).
const HYDRATED_CROP_RATE = 13 / 7
const CROP_MOISTURE_INTERVAL_SECS = 1
const CROP_MOISTURE_SHARES = 5

const cropKey = ({ dimension, position }: CropState): string =>
  `${dimension}:${position.x}:${position.y}:${position.z}`

type CropGrowthRates = (
  crops: ReadonlyArray<CropState>,
  dimension: Dimension | undefined,
  dt: number,
) => Effect.Effect<(crop: CropState) => number>

/** `store` holds the player's dimension; crops elsewhere, or beside unloaded chunks, keep the rate they had. */
const makeCropGrowthRates = (store: GameplayStageContext['store']): CropGrowthRates => {
  let hydrated: ReadonlyMap<string, boolean> = new Map()
  let elapsedSecs = CROP_MOISTURE_INTERVAL_SECS
  let refreshes = 0
  return (crops, dimension, dt) => Effect.gen(function* () {
    elapsedSecs += dt
    if (crops.length > 0 && elapsedSecs >= CROP_MOISTURE_INTERVAL_SECS) {
      elapsedSecs = 0
      refreshes += 1
      const window = yield* openChunkWindow(store, yield* store.loadedCoords)
      const next = new Map<string, boolean>()
      for (const [index, crop] of crops.entries()) {
        const key = cropKey(crop)
        const known = hydrated.get(key)
        const due = known === undefined || (index + refreshes) % CROP_MOISTURE_SHARES === 0
        const moisture = due && crop.dimension === dimension ? farmlandMoistureUnder(window, crop.position) : 'unknown'
        const current = moisture === 'unknown' ? known : moisture === 'hydrated'
        if (current !== undefined) next.set(key, current)
      }
      hydrated = next
    }
    return (crop) => hydrated.get(cropKey(crop)) === true ? HYDRATED_CROP_RATE : 1
  })
}

const advanceCropLifecycle = (
  state: GameplayStageContext['state'],
  commit: GameplayStageContext['commit'],
  blockStateWorld: GameplayStageContext['blockStateWorld'],
  growthRates: CropGrowthRates,
  dimension: Dimension | undefined,
  dt: number,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (dt === 0 || commit === undefined || commit.cropOwnerId === undefined) return
    const snapshot = yield* Effect.result(commit.coordinator.snapshot(commit.cropOwnerId, CropSnapshotSchema))
    if (Result.isFailure(snapshot)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'ItemUse',
        error: snapshot.failure,
      })
      return
    }
    const previousCrops = snapshot.success.state.crops
    const rateOf = yield* growthRates(previousCrops, dimension, dt)
    const progress = previousCrops.map((previous) => ({ previous, next: advanceCrop(previous, dt * rateOf(previous)) }))
    const crops = progress.map(({ next }) => next)
    const changed = progress.some(({ previous, next }) => next.growthSecs !== previous.growthSecs)
    const stageAdvanced = progress.some(({ previous, next }) => cropTargetAge(next) > cropTargetAge(previous))
    const candidate = cropCandidate(commit.cropOwnerId, crops)
    let ownerWritePending = changed && stageAdvanced
    const commitOwner = () => Effect.result(commit.coordinator.commit({
      expectedRevision: snapshot.success.revision,
      expectedDimensions: [],
      changes: [candidate],
    }))
    const onOwnerApplied = () => {
      ownerWritePending = false
    }
    if (changed && !stageAdvanced) {
      const committed = yield* commitOwner()
      if (Result.isFailure(committed)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed',
          operation: 'WorldCommit',
          subject: 'ItemUse',
          error: committed.failure,
        })
        return
      }
    }
    for (const crop of crops) {
      yield* projectCropAge(
        state,
        blockStateWorld,
        crop,
        onOwnerApplied,
        ownerWritePending ? [candidate] : undefined,
        ownerWritePending ? snapshot.success.revision : undefined,
      )
    }
    if (ownerWritePending) {
      const committed = yield* commitOwner()
      if (Result.isFailure(committed)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed',
          operation: 'WorldCommit',
          subject: 'ItemUse',
          error: committed.failure,
        })
      }
    }
  })

const commitPlanFragments = (
  state: GameplayStageContext['state'],
  context: NonNullable<GameplayStageContext['commit']>,
  subject: 'Fishing' | 'Brewing',
  action: 'Fishing' | 'Brewing' | 'CollectBrewingBottle',
  requestId: string,
  plans: ReadonlyArray<WorldCommitPlanFragment<unknown>>,
  onCommitted: () => Effect.Effect<void>,
  onRetry: () => Effect.Effect<void>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const merged = mergeWorldCommitPlans(plans)
    if (Result.isFailure(merged)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed',
        operation: 'PlanBuild',
        subject,
        error: merged.failure,
      })
      yield* onRetry()
      return
    }
    const events = plans.flatMap((plan) => plan.postCommitEvents)
    if (events.length > 0 && context.eventBus === undefined) {
      yield* recordGameplayUnsupportedOperation(state, {
        _tag: 'Unsupported',
        action,
        requestId,
        reason: 'OwnerRegistrationUnavailable',
      })
      return
    }
    const committed = yield* Effect.result(context.coordinator.commit(merged.success))
    if (Result.isFailure(committed)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed',
        operation: 'WorldCommit',
        subject,
        error: committed.failure,
      })
      yield* onRetry()
      return
    }
    if (context.eventBus !== undefined) {
      for (const event of events) {
        const published = yield* Effect.result(context.eventBus.publish(event))
        if (Result.isFailure(published)) {
          yield* recordGameplayStageFailure(state, {
            _tag: 'Failed',
            operation: 'EventPublish',
            subject,
            error: published.failure,
          })
        }
      }
    }
    yield* onCommitted()
  })

const processFishingItemUse = (
  state: GameplayStageContext['state'],
  context: GameplayStageContext['commit'],
  request: FishingItemUseRequest,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (context === undefined) {
      yield* recordGameplayUnsupportedOperation(state, {
        _tag: 'Unsupported', action: 'Fishing', requestId: request.requestId,
        reason: 'WorldCommitCoordinatorUnavailable',
      })
      return
    }
    if (
      context.fishingOwnerId === undefined ||
      context.fishingService === undefined ||
      context.playerStorageOwnerId === undefined
    ) {
      yield* recordGameplayUnsupportedOperation(state, {
        _tag: 'Unsupported', action: 'Fishing', requestId: request.requestId,
        reason: 'OwnerRegistrationUnavailable',
      })
      return
    }
    const observed = yield* Effect.result(context.coordinator.observe(
      context.fishingOwnerId,
      FishingStateSchema,
      [],
    ))
    if (Result.isFailure(observed)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Fishing', error: observed.failure,
      })
      return
    }
    const snapshot = {
      world: observed.success.world,
      expectedRevision: observed.success.revision,
      expectedDimensions: [],
      state: observed.success.state,
    }
    const enchantmentsOwnerId = context.fishingEnchantmentsOwnerId ?? GAMEPLAY_FISHING_ENCHANTMENTS_OWNER_ID
    const enchantmentsObserved = yield* Effect.result(context.coordinator.observe(
      enchantmentsOwnerId,
      GameplayFishingEnchantmentsSnapshotSchema,
      [],
    ))
    if (Result.isFailure(enchantmentsObserved)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Fishing', error: enchantmentsObserved.failure,
      })
      return
    }
    const enchantmentRecords = enchantmentsObserved.success.state.records
    const recordedEnchantments = enchantmentRecords.find((record) => record.actor === request.actor)
    const enchantmentsPlan = (
      records: typeof enchantmentRecords,
    ): WorldCommitPlanFragment<unknown> => ({
      world: enchantmentsObserved.success.world,
      expectedRevision: enchantmentsObserved.success.revision,
      expectedDimensions: [],
      changes: [{ ownerId: enchantmentsOwnerId, state: { records } }],
      result: undefined,
      postCommitEvents: [],
    })

    let plans: Array<WorldCommitPlanFragment<unknown>> = []
    let outcome: import('@nerima-games/mc-sim').FishingProgressOutcome |
      import('@nerima-games/mc-sim').FishingCancelOutcome |
      import('@nerima-games/mc-sim').FishingReelOutcome |
      undefined
    let nextSeed: number | undefined
    let projectilePlan: WorldCommitPlanFragment<unknown> | undefined
    let heldRod: Pick<EquipmentItem, 'components'> | undefined
    const activeRod = snapshot.state.rods.find((rod) => rod.actor === request.actor)
    let removeBobber: import('@nerima-games/mc-kernel').ProjectileId | undefined
    let playerStoragePlan: PlayerStorageCommitSnapshot | undefined
    if (request.action === 'ReelFishing' && request.toolLocation !== undefined) {
      const storageObserved = yield* Effect.result(context.coordinator.observe(
        context.playerStorageOwnerId,
        PlayerStorageSnapshotSchema,
        [],
      ))
      if (Result.isFailure(storageObserved)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Fishing', error: storageObserved.failure,
        })
        return
      }
      const rod = validatedFishingRodAt(storageObserved.success.state, request.toolLocation)
      if (rod === undefined) {
        const result = Schema.decodeUnknownSync(GameplayFishingItemUseResultSchema)({
          action: 'ReelFishing',
          requestId: request.requestId,
          success: false,
          failure: 'InvalidHeldItem',
        })
        yield* Ref.update(state.itemUseResults, (results) => [...results, result])
        return
      }
      heldRod = rod.rod
      playerStoragePlan = {
        world: storageObserved.success.world,
        expectedRevision: storageObserved.success.revision,
        expectedDimensions: [],
        state: damageValidatedFishingRodAt(rod),
      }
    }
    let enchantments: FishingEnchantments | undefined = recordedEnchantments
    if (
      enchantments === undefined &&
      activeRod !== undefined &&
      (request.action === 'AdvanceFishing' || request.action === 'ReelFishing')
    ) {
      const rebuilt = yield* rebuildFishingEnchantments(state, context, request, activeRod.bobber, heldRod)
      if (rebuilt === undefined) return
      enchantments = rebuilt
    }
    if (request.action === 'CastFishing') {
        const cast = yield* Effect.result(context.fishingService.planCast(snapshot, {
          actor: request.actor,
          bobber: request.bobber,
        }))
        if (Result.isFailure(cast)) {
          yield* recordGameplayStageFailure(state, {
            _tag: 'Failed', operation: 'PlanBuild', subject: 'Fishing', error: cast.failure,
          })
          return
        }
        plans = [cast.success]
        outcome = undefined

        const projectileOwnerId = context.projectileOwnerId ?? PROJECTILE_REPLICATED_OWNER_ID
        const projectileObserved = yield* Effect.result(context.coordinator.observe(
          projectileOwnerId,
          ProjectileServiceSnapshotSchema,
          [],
        ))
        if (Result.isFailure(projectileObserved)) {
          yield* recordGameplayStageFailure(state, {
            _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Fishing', error: projectileObserved.failure,
          })
          return
        }
        const projectile = launchProjectile({ ...request.launch, shooterId: request.actor })
        const projectileCandidate = Schema.decodeUnknownResult(ProjectileServiceSnapshotSchema.check(
          Schema.makeFilter((candidate) => {
            const ids = candidate.projectiles.map((entry) => entry.id)
            return new Set(ids).size === ids.length
          }),
        ))({
          projectiles: [...projectileObserved.success.state.projectiles, {
            id: request.bobber,
            dimension: request.dimension,
            shooter: request.actor,
            kind: 'projectile',
            profile: request.profile,
            projectile,
          }],
        })
        if (Result.isFailure(projectileCandidate)) {
          yield* recordGameplayStageFailure(state, {
            _tag: 'Failed', operation: 'CandidateBuild', subject: 'Fishing', error: projectileCandidate.failure,
          })
          return
        }
        const projectileSnapshot = {
          world: projectileObserved.success.world,
          expectedRevision: projectileObserved.success.revision,
          expectedDimensions: [],
          state: projectileObserved.success.state,
        }
        const projectileFragment = {
          world: projectileSnapshot.world,
          expectedRevision: projectileSnapshot.expectedRevision,
          expectedDimensions: projectileSnapshot.expectedDimensions,
          changes: [{ ownerId: projectileOwnerId, state: projectileCandidate.success }],
          result: undefined,
          postCommitEvents: [],
        }
        projectilePlan = projectileFragment
        plans.push(projectilePlan)
        plans.push(enchantmentsPlan([
          ...enchantmentRecords.filter((record) => record.actor !== request.actor),
          { actor: request.actor, ...fishingEnchantmentsForRod(request.rod, request.environment.isOpenWater) },
        ]))
    } else if (request.action === 'AdvanceFishing') {
        const requestedWaitTicks = Schema.decodeUnknownResult(FishingWaitTicksSchema)(request.waitTicks)
        if (Result.isFailure(requestedWaitTicks)) {
          yield* recordGameplayStageFailure(state, {
            _tag: 'Failed', operation: 'PlanBuild', subject: 'Fishing', error: requestedWaitTicks.failure,
          })
          return
        }
        // Without an active cast planAdvance rejects the request, so there is no wait to adjust.
        const adjustedWaitTicks = enchantments === undefined
          ? requestedWaitTicks.success
          : fishingWaitTicksWithLure(requestedWaitTicks.success, enchantments.lureLevel)
        const intent = {
          actor: request.actor,
          elapsedTicks: request.elapsedTicks,
          waitTicks: adjustedWaitTicks,
          approachTicks: request.approachTicks,
          biteWindowTicks: request.biteWindowTicks,
          hasWater: request.environment.hasWater,
        }
        const advance = yield* Effect.result(context.fishingService.planAdvance(snapshot, intent))
        if (Result.isFailure(advance)) {
          yield* recordGameplayStageFailure(state, {
            _tag: 'Failed', operation: 'PlanBuild', subject: 'Fishing', error: advance.failure,
          })
          return
        }
        plans = [advance.success]
        outcome = advance.success.result
        if (outcome._tag === 'Cancelled') removeBobber = outcome.bobber
    } else if (request.action === 'CancelFishing') {
        const cancel = yield* Effect.result(context.fishingService.planCancel(snapshot, { actor: request.actor }))
        if (Result.isFailure(cancel)) {
          yield* recordGameplayStageFailure(state, {
            _tag: 'Failed', operation: 'PlanBuild', subject: 'Fishing', error: cancel.failure,
          })
          return
        }
        plans = [cancel.success]
        outcome = cancel.success.result
        removeBobber = cancel.success.result.bobber
    } else {
        const tick = Schema.decodeUnknownSync(SimulationTickSchema)(yield* Ref.get(state.tickCount))
        const seed = yield* Ref.get(state.rollSeed)
        // The internal frame seed and fixed one-roll batch guarantee an existing sample.
        const sampled = Result.getOrThrow(Result.flatMap(drawRolls(seed, 1), (batch) =>
          Result.map(rollAt(batch, 0), (roll) => ({ seed: batch.seed, roll })),
        ))
        const baseSample = Schema.decodeUnknownSync(FishingLootSampleSchema)(sampled.roll)
        // Without an active cast planReel rejects the request, so there is no sample to adjust.
        const sample = enchantments === undefined
          ? baseSample
          : Schema.decodeUnknownSync(FishingLootSampleSchema)(
            fishingLootSampleWithLuckOfTheSea(
              baseSample,
              enchantments.luckOfTheSeaLevel,
              enchantments.openWater,
            ),
          )
        const intent = {
          actor: request.actor,
          tick,
          sample,
        }
        const reel = yield* Effect.result(context.fishingService.planReel(snapshot, intent))
        if (Result.isFailure(reel)) {
          yield* recordGameplayStageFailure(state, {
            _tag: 'Failed', operation: 'PlanBuild', subject: 'Fishing', error: reel.failure,
          })
          return
        }
        plans = [reel.success]
        outcome = reel.success.result
        removeBobber = activeRod?.bobber
        if (request.toolLocation !== undefined || reel.success.result._tag === 'Caught') {
          if (playerStoragePlan === undefined) {
            const storageObserved = yield* Effect.result(context.coordinator.observe(
              context.playerStorageOwnerId,
              PlayerStorageSnapshotSchema,
              [],
            ))
            if (Result.isFailure(storageObserved)) {
              yield* recordGameplayStageFailure(state, {
                _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Fishing', error: storageObserved.failure,
              })
              return
            }
            playerStoragePlan = {
              world: storageObserved.success.world,
              expectedRevision: storageObserved.success.revision,
              expectedDimensions: [],
              state: storageObserved.success.state,
            }
          }
          let playerStorage = playerStoragePlan.state

          if (reel.success.result._tag === 'Caught') {
            const caughtStack = singleItemStack(reel.success.result.item)
            const stored = addStoredStack(playerStorage, {
              ...caughtStack,
              durability: null,
            })
            if (stored.result._tag !== 'Added' || stored.result.added !== 1) {
              yield* Ref.update(state.pendingItemUses, (pending) => [request, ...pending])
              return
            }
            playerStorage = stored.storage
          }

          const storagePlan = {
            world: playerStoragePlan.world,
            expectedRevision: playerStoragePlan.expectedRevision,
            expectedDimensions: playerStoragePlan.expectedDimensions,
            changes: [{ ownerId: context.playerStorageOwnerId, state: playerStorage }],
            result: undefined,
            postCommitEvents: [],
          }
          plans.push(storagePlan)
        }
        nextSeed = sampled.seed
    }

    const castEnds = request.action === 'CancelFishing' ||
      request.action === 'ReelFishing' ||
      (request.action === 'AdvanceFishing' && outcome?._tag === 'Cancelled')
    if (castEnds && recordedEnchantments !== undefined) {
      plans.push(enchantmentsPlan(enchantmentRecords.filter((record) => record.actor !== request.actor)))
    }

    if (removeBobber !== undefined) {
      const projectileOwnerId = context.projectileOwnerId ?? PROJECTILE_REPLICATED_OWNER_ID
      const projectiles = yield* Effect.result(context.coordinator.observe(
        projectileOwnerId,
        ProjectileServiceSnapshotSchema,
        [],
      ))
      if (Result.isFailure(projectiles)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Fishing', error: projectiles.failure,
        })
        return
      }
      const before = projectiles.success.state.projectiles
      const after = before.filter((projectile) => projectile.id !== removeBobber)
      if (before.length === after.length) {
        yield* Ref.update(state.pendingItemUses, (pending) => [request, ...pending])
        return
      }
      const candidate = { projectiles: after }
      const projectileSnapshot = {
        world: projectiles.success.world,
        expectedRevision: projectiles.success.revision,
        expectedDimensions: [],
        state: projectiles.success.state,
      }
      const fragment = {
        world: projectileSnapshot.world,
        expectedRevision: projectileSnapshot.expectedRevision,
        expectedDimensions: projectileSnapshot.expectedDimensions,
        changes: [{ ownerId: projectileOwnerId, state: candidate }],
        result: undefined,
        postCommitEvents: [],
      }
      plans.push(fragment)
    }

    const result = Schema.decodeUnknownSync(GameplayFishingItemUseResultSchema)({
      action: request.action,
      requestId: request.requestId,
      success: true,
      outcome,
    })
    yield* commitPlanFragments(
      state,
      context,
      'Fishing',
      'Fishing',
      request.requestId,
      plans,
      () => Effect.gen(function* () {
        if (nextSeed !== undefined) yield* Ref.set(state.rollSeed, nextSeed)
        yield* Ref.update(state.itemUseResults, (results) => [...results, result])
      }),
      () => Ref.update(state.pendingItemUses, (pending) => [request, ...pending]),
    )
  })

const processBrewingBottleCollection = (
  state: GameplayStageContext['state'],
  context: GameplayStageContext['commit'],
  request: CollectBrewingBottleRequest,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (context === undefined) {
      yield* recordGameplayUnsupportedOperation(state, {
        _tag: 'Unsupported', action: 'CollectBrewingBottle', requestId: request.requestId,
        reason: 'WorldCommitCoordinatorUnavailable',
      })
      return
    }
    if (
      context.brewingOwnerId === undefined ||
      context.playerStorageOwnerId === undefined ||
      context.brewingService === undefined
    ) {
      yield* recordGameplayUnsupportedOperation(state, {
        _tag: 'Unsupported', action: 'CollectBrewingBottle', requestId: request.requestId,
        reason: 'OwnerRegistrationUnavailable',
      })
      return
    }
    const brewingObserved = yield* Effect.result(context.coordinator.observe(
      context.brewingOwnerId,
      BrewingServiceStateSchema,
      [],
    ))
    if (Result.isFailure(brewingObserved)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Brewing', error: brewingObserved.failure,
      })
      return
    }
    const storageObserved = yield* Effect.result(context.coordinator.observe(
      context.playerStorageOwnerId,
      PlayerStorageSnapshotSchema,
      [],
    ))
    if (Result.isFailure(storageObserved)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Brewing', error: storageObserved.failure,
      })
      return
    }
    const brewingSnapshot = {
      world: brewingObserved.success.world,
      expectedRevision: brewingObserved.success.revision,
      expectedDimensions: [],
      state: brewingObserved.success.state,
    }
    const bottleIndex = Schema.decodeUnknownSync(BrewingBottleIndexSchema)(request.bottleIndex)
    const bottle = brewingSnapshot.state.bottles[bottleIndex]
    if (bottle === undefined) {
      const emptyResult = Schema.decodeUnknownSync(GameplayBrewingBottleItemUseResultSchema)({
        action: 'CollectBrewingBottle', requestId: request.requestId, success: false,
        outcome: { _tag: 'Empty' },
      })
      yield* Ref.update(state.itemUseResults, (results) => [...results, emptyResult])
      return
    }
    const inserted = addStoredStack(storageObserved.success.state, {
      ...bottle,
      durability: null,
    })
    if (inserted.result._tag === 'InvalidStack' || inserted.result._tag === 'ItemStackFailure') {
      const invalidResult = Schema.decodeUnknownSync(GameplayBrewingBottleItemUseResultSchema)({
        action: 'CollectBrewingBottle', requestId: request.requestId, success: false,
        outcome: { _tag: 'InvalidStack' },
      })
      yield* Ref.update(state.itemUseResults, (results) => [...results, invalidResult])
      return
    }
    if (inserted.result.added === 0) {
      const fullResult = Schema.decodeUnknownSync(GameplayBrewingBottleItemUseResultSchema)({
        action: 'CollectBrewingBottle', requestId: request.requestId, success: false,
        outcome: { _tag: 'InventoryFull', item: bottle.item, count: bottle.count },
      })
      yield* Ref.update(state.itemUseResults, (results) => [...results, fullResult])
      return
    }
    const pickupCount = Result.getOrThrow(StackCount.result(inserted.result.added))
    const event = Schema.decodeUnknownSync(DomainEventSchema)({
      _tag: 'ItemPickedUp',
      tick: request.tick,
      actor: request.actor,
      source: { _tag: 'BrewingStand', address: request.address },
      item: itemIdOf(bottle.item),
      count: pickupCount,
    })
    const remaining = inserted.result.leftover
    const bottlePlan = yield* Effect.result(context.brewingService.planSetBottle(
      brewingSnapshot,
      bottleIndex,
      remaining ?? undefined,
    ))
    if (Result.isFailure(bottlePlan)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'PlanBuild', subject: 'Brewing', error: bottlePlan.failure,
      })
      return
    }
    const storagePlan = {
      world: storageObserved.success.world,
      expectedRevision: storageObserved.success.revision,
      expectedDimensions: [],
      changes: [{ ownerId: context.playerStorageOwnerId, state: inserted.storage }],
      result: undefined,
      postCommitEvents: [event],
    }
    const result = Schema.decodeUnknownSync(GameplayBrewingBottleItemUseResultSchema)({
      action: 'CollectBrewingBottle', requestId: request.requestId, success: true,
      outcome: {
        _tag: 'Collected',
        item: bottle.item,
        count: inserted.result.added,
        remainingCount: remaining?.count ?? 0,
      },
    })
    yield* commitPlanFragments(
      state,
      context,
      'Brewing',
      'CollectBrewingBottle',
      request.requestId,
      [bottlePlan.success, storagePlan],
      () => Ref.update(state.itemUseResults, (results) => [...results, result]),
      () => Ref.update(state.pendingItemUses, (pending) => [request, ...pending]),
    )
  })

const recordBrewingItemUseResult = (
  state: GameplayStageContext['state'],
  result: BrewingItemUseResult,
): Effect.Effect<void> =>
  Ref.update(state.itemUseResults, (results) => [...results, result])

const nextMapAttempt = (attempt: MapItemUseRequest['attempts']): 1 | 2 | 3 | undefined =>
  attempt === 0 ? 1 : attempt === 1 ? 2 : attempt === 2 ? 3 : undefined

const processEmptyMapUse = (
  state: GameplayFrameState,
  mapContext: Readonly<{ context: NonNullable<GameplayStageContext['commit']>; player: Schema.Schema.Type<typeof PlayerServiceSnapshotSchema> }> | undefined,
  request: MapItemUseRequest,
): Effect.Effect<void> => Effect.gen(function* () {
  const finish = (success: boolean, outcome: import('./registration-core.js').MapItemUseResult['outcome']) =>
    Ref.update(state.itemUseResults, (results) => [...results, { action: 'UseEmptyMap' as const, requestId: request.requestId, success, outcome }])
  if (mapContext === undefined) {
    yield* recordGameplayUnsupportedOperation(state, { _tag: 'Unsupported', action: 'UseEmptyMap', requestId: request.requestId,
      reason: 'WorldCommitCoordinatorUnavailable' })
    yield* finish(false, 'Unavailable')
    return
  }
  const { context, player } = mapContext
  if (context.mapService === undefined || context.mapsOwnerId === undefined) {
    yield* recordGameplayUnsupportedOperation(state, { _tag: 'Unsupported', action: 'UseEmptyMap', requestId: request.requestId,
      reason: 'OwnerRegistrationUnavailable' })
    yield* finish(false, 'Unavailable')
    return
  }
  const storage = yield* Effect.result(context.coordinator.snapshot(context.playerStorageOwnerId, PlayerStorageSnapshotSchema))
  if (Result.isFailure(storage)) {
    yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse', error: storage.failure, requestId: request.requestId })
    yield* finish(false, 'Unavailable')
    return
  }
  const held = storage.success.state.inventory.slots[request.slotIndex]
  if (held?.item !== 'map') {
    yield* finish(false, 'MissingItem')
    return
  }
  const ledger = yield* Effect.result(context.coordinator.snapshot(context.mapsOwnerId, MapLedgerSchema))
  if (Result.isFailure(ledger)) {
    if (ledger.failure._tag === 'ReplicatedOwnerUnknown') {
      yield* recordGameplayUnsupportedOperation(state, { _tag: 'Unsupported', action: 'UseEmptyMap', requestId: request.requestId,
        reason: 'OwnerRegistrationUnavailable' })
    } else yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse', error: ledger.failure, requestId: request.requestId })
    yield* finish(false, 'Unavailable')
    return
  }
  if (ledger.success.revision !== storage.success.revision) {
    const error = new WorldRevisionConflict({ expected: storage.success.revision, actual: ledger.success.revision })
    yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse', error, requestId: request.requestId })
    const nextAttempt = nextMapAttempt(request.attempts)
    if (nextAttempt !== undefined) {
      yield* Ref.update(state.pendingItemUses, (pending) => [{ ...request, attempts: nextAttempt }, ...pending])
    } else yield* finish(false, 'CommitFailed')
    return
  }
  const position = player.pose.feetPosition
  const mapPlan = yield* Effect.result(context.mapService.planCreate({ world: ledger.success.world,
    expectedRevision: ledger.success.revision, expectedDimensions: [], state: ledger.success.state },
  { dimension: position.dimension, position }))
  if (Result.isFailure(mapPlan)) {
    yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'PlanBuild', subject: 'ItemUse', error: { _tag: 'MapServiceFailure', error: mapPlan.failure }, requestId: request.requestId })
    yield* finish(false, 'Unavailable')
    return
  }
  const removed = Result.getOrThrow(removeItemAt(storage.success.state.inventory, request.slotIndex, 'map', 1))
  const candidate = Result.getOrThrow(withInventory(storage.success.state, removed.inventory))
  const emptyMap = Result.getOrThrow(makeHotbarStack('filled_map', 1))
  const inserted = addStoredStack(candidate, { ...emptyMap, components: { ...emptyMap.components, mapId: mapPlan.success.result }, durability: null })
  if (inserted.result._tag !== 'Added' || inserted.result.added !== 1) {
    yield* finish(false, 'InventoryFull')
    return
  }
  const storagePlan: WorldCommitPlanFragment<void> = { world: storage.success.world, expectedRevision: storage.success.revision,
    expectedDimensions: [], changes: [{ ownerId: context.playerStorageOwnerId, state: inserted.storage }], result: undefined, postCommitEvents: [] }
  const merged = mergeWorldCommitPlans([storagePlan, mapPlan.success])
  if (Result.isFailure(merged)) {
    yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'PlanBuild', subject: 'ItemUse', error: merged.failure, requestId: request.requestId })
    yield* finish(false, 'CommitFailed')
    return
  }
  const committed = yield* Effect.result(context.coordinator.commit(merged.success))
  if (Result.isFailure(committed)) {
    yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'WorldCommit', subject: 'ItemUse', error: committed.failure, requestId: request.requestId })
    const nextAttempt = nextMapAttempt(request.attempts)
    if (nextAttempt !== undefined && isRetryableWorldCommitFailure(committed.failure)) {
      yield* Ref.update(state.pendingItemUses, (pending) => [{ ...request, attempts: nextAttempt }, ...pending])
    } else yield* finish(false, 'CommitFailed')
    return
  }
  yield* finish(true, 'Created')
})

type ExploredMapPixel = { id: number; dimension: string; x: number; z: number }

const exploreHeldMap = (
  state: GameplayFrameState,
  context: GameplayStageContext['commit'],
  player: Schema.Schema.Type<typeof PlayerServiceSnapshotSchema> | undefined,
  missingOwner: () => Effect.Effect<void>,
  lastExplored: { value: ExploredMapPixel | undefined },
): Effect.Effect<void> => Effect.gen(function* () {
  const slot = yield* Ref.get(state.selectedHotbarSlot)
  if (slot === undefined || context === undefined || player === undefined) return
  for (let attempt = 0; attempt < 4; attempt++) {
    const storage = yield* Effect.result(context.coordinator.snapshot(context.playerStorageOwnerId, PlayerStorageSnapshotSchema))
    if (Result.isFailure(storage)) {
      yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse', error: storage.failure })
      return
    }
    const held = storage.success.state.inventory.slots[slot]
    const id = held?.item === 'filled_map' ? held.components.mapId : undefined
    if (id === undefined) return
    if (context.mapService === undefined || context.mapsOwnerId === undefined) {
      yield* missingOwner()
      return
    }
    const ledger = yield* Effect.result(context.coordinator.snapshot(context.mapsOwnerId, MapLedgerSchema))
    if (Result.isFailure(ledger)) {
      if (ledger.failure._tag === 'ReplicatedOwnerUnknown') yield* missingOwner()
      else yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse', error: ledger.failure })
      return
    }
    if (storage.success.revision !== ledger.success.revision) {
      yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse',
        error: new WorldRevisionConflict({ expected: storage.success.revision, actual: ledger.success.revision }) })
      continue
    }
    const map = ledger.success.state.maps.find((entry) => entry.id === id)
    if (map === undefined) {
      yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'PlanBuild', subject: 'ItemUse', error: { _tag: 'MapServiceFailure', error: { kind: 'not-found' } } })
      return
    }
    if (map.dimension !== player.pose.feetPosition.dimension) return
    const location = player.pose.feetPosition
    const width = 2 ** map.scale
    const pixel = { id, dimension: location.dimension, x: Math.floor((location.x - map.center.x) / width) + 64,
      z: Math.floor((location.z - map.center.z) / width) + 64 }
    const previous = lastExplored.value
    if (previous?.id === pixel.id && previous.dimension === pixel.dimension && previous.x === pixel.x && previous.z === pixel.z) return
    const planned = yield* Effect.result(context.mapService.planExplore({ world: ledger.success.world,
      expectedRevision: ledger.success.revision, expectedDimensions: [], state: ledger.success.state }, id,
    { dimension: location.dimension, position: location }))
    if (Result.isFailure(planned)) {
      yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'PlanBuild', subject: 'ItemUse', error: { _tag: 'MapServiceFailure', error: planned.failure } })
      return
    }
    if (planned.success.changes.length === 0) {
      lastExplored.value = pixel
      return
    }
    const committed = yield* Effect.result(context.coordinator.commit(planned.success))
    if (Result.isSuccess(committed)) {
      lastExplored.value = pixel
      return
    }
    yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'WorldCommit', subject: 'ItemUse', error: committed.failure })
    if (!isRetryableWorldCommitFailure(committed.failure)) return
  }
})

const processSpyglassUse = (
  state: GameplayFrameState,
  commit: GameplayStageContext['commit'],
  playerDead: boolean,
  inputs: ReadonlyArray<boolean>,
): Effect.Effect<boolean> => Effect.gen(function* () {
  let use = yield* Ref.get(state.spyglassUse)
  let activeSlot = yield* Ref.get(state.spyglassSlot)
  const slot = yield* Ref.get(state.selectedHotbarSlot)
  let holdingSpyglass = false
  let storageFailed = false
  if (!playerDead && slot !== undefined && commit !== undefined && (use.active || inputs.includes(true))) {
    const storage = yield* Effect.result(commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema))
    if (Result.isSuccess(storage)) {
      holdingSpyglass = storage.success.state.inventory.slots[slot]?.item === 'spyglass'
    } else {
      storageFailed = true
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse', error: storage.failure,
      })
    }
  }
  if (playerDead) {
    use = advanceSpyglassUse(use, { kind: 'death' })
  } else {
    if (use.active && (slot !== activeSlot || !holdingSpyglass)) {
      use = advanceSpyglassUse(use, { kind: 'change-item' })
    }
    for (const pressed of inputs) {
      use = advanceSpyglassUse(use, pressed ? { kind: 'press', holdingSpyglass } : { kind: 'release' })
      activeSlot = use.active ? slot : undefined
    }
  }
  yield* Ref.set(state.spyglassUse, use)
  yield* Ref.set(state.spyglassSlot, use.active ? activeSlot : undefined)
  return storageFailed
})

// Holding the use button raises an offhand shield, unless the held spyglass takes that press.
// Releasing it or dying lowers that shield, never one raised by request.
const processShieldUse = (
  state: GameplayFrameState,
  commit: GameplayStageContext['commit'],
  playerDead: boolean,
  inputs: ReadonlyArray<boolean>,
): Effect.Effect<void> => Effect.gen(function* () {
  if (commit === undefined) return
  const intent = (blocking: boolean) => Ref.update(state.pendingShieldBlocking, (pending) => [
    ...pending, { _tag: 'SetShieldBlocking' as const, actor: PLAYER_BLAST_ENTITY_ID, blocking },
  ])
  for (const pressed of playerDead ? [false] : inputs) {
    if (!pressed) {
      if (yield* Ref.getAndSet(state.useRaisedShield, false)) yield* intent(false)
      continue
    }
    const storage = yield* Effect.result(commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema))
    if (Result.isFailure(storage)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse', error: storage.failure,
      })
      continue
    }
    const { equipment, inventory } = storage.success.state
    if (equipment.slots.offhand?.item !== 'shield') continue
    const selected = yield* Ref.get(state.selectedHotbarSlot)
    if (selected !== undefined && inventory.slots[selected]?.item === 'spyglass') continue
    const latest = (yield* Ref.get(state.pendingShieldBlocking)).at(-1)
    if (latest?.blocking ?? (yield* Ref.get(state.shieldBlocking)) !== null) continue
    yield* intent(true)
    yield* Ref.set(state.useRaisedShield, true)
  }
})

const processBrewingItemUse = (
  state: GameplayStageContext['state'],
  context: GameplayStageContext['commit'],
  request: BrewingItemUseRequest,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (context === undefined) {
      yield* recordGameplayUnsupportedOperation(state, {
        _tag: 'Unsupported', action: 'Brewing', requestId: request.requestId,
        reason: 'WorldCommitCoordinatorUnavailable',
      })
      return
    }
    if (context.brewingService === undefined || context.playerStorageOwnerId === undefined) {
      yield* recordGameplayUnsupportedOperation(state, {
        _tag: 'Unsupported', action: 'Brewing', requestId: request.requestId,
        reason: 'OwnerRegistrationUnavailable',
      })
      return
    }

    const retry = () => Ref.update(state.pendingItemUses, (pending) => [request, ...pending])

    if (request.action === 'DrinkPotion') {
      const storageOwnerId = context.playerStorageOwnerId
      const storage = yield* Effect.result(context.coordinator.observe(
        storageOwnerId,
        PlayerStorageSnapshotSchema,
        [],
      ))
      if (Result.isFailure(storage)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Brewing', error: storage.failure,
        })
        return
      }
      const planSnapshot = {
        world: storage.success.world,
        expectedRevision: storage.success.revision,
        expectedDimensions: [],
        state: storage.success.state,
      }
      const slotIndex = Schema.decodeUnknownSync(PotionDrinkSlotIndexSchema)(request.slotIndex)
      const intent = {
        inventoryOwnerId: storageOwnerId,
        actor: request.actor,
        slotIndex,
        tick: request.tick,
      }
      const planned = yield* Effect.result(context.brewingService.planDrinkPotion(
        planSnapshot,
        intent,
      ))
      if (Result.isFailure(planned)) {
        const drinkFailure = Schema.decodeUnknownResult(PotionDrinkFailureSchema)(planned.failure)
        if (Result.isSuccess(drinkFailure)) {
          yield* recordBrewingItemUseResult(state, {
            action: 'DrinkPotion', requestId: request.requestId,
            success: false, failure: drinkFailure.success,
          })
        } else {
          yield* recordGameplayStageFailure(state, {
            _tag: 'Failed', operation: 'PlanBuild', subject: 'Brewing', error: planned.failure,
          })
        }
        return
      }
      const drinkPlan = planned.success
      const plans: Array<WorldCommitPlanFragment<unknown>> = [drinkPlan]
      let statusCandidate: Schema.Schema.Type<typeof ValidatedStatusEffectStateSchema> | undefined
      if (drinkPlan.result._tag === 'Consumed') {
        if (context.statusEffectsOwnerId === undefined) {
          yield* recordGameplayUnsupportedOperation(state, {
            _tag: 'Unsupported', action: 'Brewing', requestId: request.requestId,
            reason: 'OwnerRegistrationUnavailable',
          })
          return
        }
        const observedEffects = yield* Effect.result(context.coordinator.observe(
          context.statusEffectsOwnerId,
          ValidatedStatusEffectStateSchema,
          [],
        ))
        if (Result.isFailure(observedEffects)) {
          yield* recordGameplayStageFailure(state, {
            _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Brewing', error: observedEffects.failure,
            requestId: request.requestId,
          })
          return
        }
        const validatedApplication = persistentStatusEffectApplicationFromValidatedFields(
          drinkPlan.result.effect,
        )
        const applied = applyStatusEffectToValidatedState(
          observedEffects.success.state,
          validatedApplication,
        )
        const healing = applied.instantEffects.filter((effect) => effect.type === 'instant_health')
        if (healing.length > 0) {
          if (context.vitalsOwnerId === undefined) {
            yield* recordGameplayUnsupportedOperation(state, {
              _tag: 'Unsupported', action: 'Brewing', requestId: request.requestId,
              reason: 'OwnerRegistrationUnavailable',
            })
            return
          }
          const observedVitals = yield* Effect.result(context.coordinator.observe(
            context.vitalsOwnerId, ExperienceOrbVitalsOwnerSnapshotSchema, [],
          ))
          if (Result.isFailure(observedVitals)) {
            yield* recordGameplayStageFailure(state, {
              _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Vitals',
              error: observedVitals.failure, requestId: request.requestId,
            })
            return
          }
          if (observedVitals.success.revision !== storage.success.revision) {
            yield* recordGameplayStageFailure(state, {
              _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Vitals', requestId: request.requestId,
              error: new WorldRevisionConflict({
                expected: storage.success.revision, actual: observedVitals.success.revision,
              }),
            })
            yield* retry()
            return
          }
          const vitals = Result.getOrThrow(applyStatusEffectInstantEffects(observedVitals.success.state.vitals, healing))
          plans.push({
            world: observedVitals.success.world,
            expectedRevision: observedVitals.success.revision,
            expectedDimensions: [],
            changes: [{ ownerId: context.vitalsOwnerId, state: { vitals } }],
            result: undefined,
            postCommitEvents: [],
          })
        }
        const nextEffects = applied.state
        const effectSnapshot = {
          world: observedEffects.success.world,
          expectedRevision: observedEffects.success.revision,
          expectedDimensions: [],
          state: observedEffects.success.state,
        }
        const effectPlan = {
          world: effectSnapshot.world,
          expectedRevision: effectSnapshot.expectedRevision,
          expectedDimensions: effectSnapshot.expectedDimensions,
          changes: [{ ownerId: context.statusEffectsOwnerId, state: nextEffects }],
          result: undefined,
          postCommitEvents: [],
        }
        statusCandidate = nextEffects
        plans.push(effectPlan)
      }
      const result = Schema.decodeUnknownSync(GameplayBrewingItemUseResultSchema)({
        action: 'DrinkPotion', requestId: request.requestId,
        success: true, outcome: drinkPlan.result,
      })
      yield* commitPlanFragments(
        state,
        context,
        'Brewing',
        'Brewing',
        request.requestId,
        plans,
        () => Effect.gen(function* () {
          if (statusCandidate !== undefined) {
            const modifiers = statusEffectModifiers(statusCandidate)
            yield* Ref.set(state.playerMovementSpeedMultiplier, modifiers.movementSpeedMultiplier)
            yield* Ref.set(state.playerStatusEffectModifiers, modifiers)
          }
          yield* Ref.update(state.itemUseResults, (results) => [...results, result])
        }),
        retry,
      )
      return
    }

    if (context.brewingOwnerId === undefined) {
      yield* recordGameplayUnsupportedOperation(state, {
        _tag: 'Unsupported', action: 'Brewing', requestId: request.requestId,
        reason: 'OwnerRegistrationUnavailable',
      })
      return
    }
    const brewingOwnerId = context.brewingOwnerId
    const [brewing, storage] = yield* Effect.all([
      Effect.result(context.coordinator.observe(brewingOwnerId, BrewingServiceStateSchema, [])),
      Effect.result(context.coordinator.observe(context.playerStorageOwnerId, PlayerStorageSnapshotSchema, [])),
    ])
    if (Result.isFailure(brewing)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Brewing', error: brewing.failure,
      })
      return
    }
    if (Result.isFailure(storage)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Brewing', error: storage.failure,
      })
      return
    }
    if (brewing.success.revision !== storage.success.revision) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Brewing',
        error: new WorldRevisionConflict({
          expected: brewing.success.revision,
          actual: storage.success.revision,
        }),
      })
      yield* retry()
      return
    }
    const brewingSnapshot = {
      world: brewing.success.world,
      expectedRevision: brewing.success.revision,
      expectedDimensions: [],
      state: brewing.success.state,
    }

    const recordRejected = (failure: 'MissingItem' | 'Occupied' | 'InvalidRecipe' | 'Brewing' | 'FuelFull') =>
      recordBrewingItemUseResult(state, {
        action: request.action,
        requestId: request.requestId,
        success: false,
        failure,
      })

    let requestedItem: import('@nerima-games/mc-kernel').ItemType
    let fragments: Array<WorldCommitPlanFragment<unknown>> = []
    if (request.action === 'InsertBrewingFuel') {
      if (brewing.success.state.fuelCharges >= BREWING_MAX_FUEL_CHARGES) {
        yield* recordRejected('FuelFull')
        return
      }
      if (brewing.success.state.fuel !== undefined && brewing.success.state.fuel.item !== BREWING_FUEL_ITEM) {
        yield* recordRejected('Occupied')
        return
      }
      requestedItem = BREWING_FUEL_ITEM
      const fuelCount = (brewing.success.state.fuel?.count ?? 0) + 1
      const fuel = itemStack(BREWING_FUEL_ITEM, StackCount(fuelCount))
      if (Result.isFailure(fuel)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'CandidateBuild', subject: 'Brewing', error: fuel.failure,
        })
        return
      }
      const setFuel = yield* Effect.result(context.brewingService.planSetFuel(brewingSnapshot, fuel.success))
      if (Result.isFailure(setFuel)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'PlanBuild', subject: 'Brewing', error: setFuel.failure,
        })
        return
      }
      const intermediate = {
        world: setFuel.success.world,
        expectedRevision: setFuel.success.expectedRevision,
        expectedDimensions: setFuel.success.expectedDimensions,
        state: setFuel.success.result,
      }
      const addFuel = yield* Effect.result(context.brewingService.planAddFuel(intermediate))
      if (Result.isFailure(addFuel)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'PlanBuild', subject: 'Brewing', error: addFuel.failure,
        })
        return
      }
      fragments.push(addFuel.success)
    } else if (request.action === 'InsertBrewingBottle') {
      const bottleIndex = Schema.decodeUnknownSync(BrewingBottleIndexSchema)(request.bottleIndex)
      if (brewing.success.state.bottles[bottleIndex] !== undefined) {
        yield* recordRejected('Occupied')
        return
      }
      requestedItem = request.bottle === 'water_bottle'
        ? request.bottle
        : potionItem[request.bottle.potion]
      const bottle = singleItemStack(requestedItem)
      const plan = yield* Effect.result(context.brewingService.planSetBottle(
        brewingSnapshot,
        bottleIndex,
        bottle,
      ))
      if (Result.isFailure(plan)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'PlanBuild', subject: 'Brewing', error: plan.failure,
        })
        return
      }
      fragments.push(plan.success)
    } else {
      if (brewing.success.state.ingredient !== undefined) {
        yield* recordRejected('Occupied')
        return
      }
      if (brewing.success.state.brewProgressSecs > 0) {
        yield* recordRejected('Brewing')
        return
      }
      requestedItem = request.ingredient
      const ingredient = singleItemStack(requestedItem)
      const plan = yield* Effect.result(context.brewingService.planSetIngredient(
        brewingSnapshot,
        ingredient,
      ))
      if (Result.isFailure(plan)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'PlanBuild', subject: 'Brewing', error: plan.failure,
        })
        return
      }
      fragments.push(plan.success)
    }

    const storageCandidate = candidateForPlayerStorageItemUse(
      context.playerStorageOwnerId,
      storage.success.state,
      requestedItem,
      'consume',
    )
    if (storageCandidate === undefined) {
      yield* recordRejected('MissingItem')
      return
    }
    const storagePlan = {
      world: storage.success.world,
      expectedRevision: storage.success.revision,
      expectedDimensions: [],
      changes: [storageCandidate],
      result: undefined,
      postCommitEvents: [],
    }
    fragments.push(storagePlan)
    const result = Schema.decodeUnknownSync(GameplayBrewingItemUseResultSchema)({
      action: request.action, requestId: request.requestId, success: true, outcome: undefined,
    })
    yield* commitPlanFragments(
      state,
      context,
      'Brewing',
      'Brewing',
      request.requestId,
      fragments,
      () => Ref.update(state.itemUseResults, (results) => [...results, result]),
      retry,
    )
  })

const entityBodyOf = ({ kind, behaviour }: Schema.Schema.Type<typeof GameplayEntityRosterSchema>['entities'][number]) => {
  const snapshot = isHostileMobSnapshot(behaviour) ? behaviour.behaviour : behaviour
  const scale = snapshot?._tag === 'EcosystemMob' && (snapshot.animal?.growthTicks ?? 0) > 0 ? 0.5 : 1
  const { width, height } = entityMovementDimensionsOf(kind)
  return { halfWidth: width * scale / 2, height: height * scale }
}

const processPlacement = (
  state: GameplayStageContext['state'],
  context: GameplayStageContext['commit'],
  blockStateWorld: GameplayStageContext['blockStateWorld'],
  store: GameplayStageContext['store'],
  playerState: Schema.Schema.Type<typeof PlayerServiceSnapshotSchema> | undefined,
  playerDead: boolean,
  request: PlacementRequest | BlockPlacementCommand,
  disturbed: Array<BlockPositionKey>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const command = 'requestId' in request ? request : undefined
    if (command !== undefined) {
      const validated = validateBlockPlacementCommand(command)
      if (Result.isFailure(validated)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'PlanBuild', subject: 'ItemUse', error: validated.failure,
        })
        return
      }
    }
    const responseRequestId = command === undefined ? '' : command.requestId
    const execute = (): Effect.Effect<import('./registration-core.js').BlockPlacementResult> =>
      Effect.gen(function* () {
        const unsupported = (
          reason: 'WorldCommitCoordinatorUnavailable' | 'OwnerRegistrationUnavailable',
        ): import('./registration-core.js').BlockPlacementResult => ({
          requestId: responseRequestId,
          success: false,
          consumed: false,
          replayed: false,
          outcome: { _tag: 'Unsupported', reason },
        })
        if (playerDead) {
          return {
            requestId: responseRequestId,
            success: false,
            consumed: false,
            replayed: false,
            outcome: { _tag: 'PlayerDead' },
          }
        }
        if (context === undefined) return unsupported('WorldCommitCoordinatorUnavailable')
        if (playerState === undefined) {
          return unsupported('OwnerRegistrationUnavailable')
        }
        const position = yield* blockPositionForRequest(
          state,
          request.positionKey,
          'ItemUse',
          command === undefined ? undefined : responseRequestId,
        )
        if (position === undefined) {
          return {
            requestId: responseRequestId,
            success: false,
            consumed: false,
            replayed: false,
            outcome: { _tag: 'InvalidPosition' },
          }
        }
        const dimension = playerState.pose.feetPosition.dimension
        const reads = yield* Effect.result(Effect.all({
          observed: context.coordinator.observe(
            context.playerStorageOwnerId,
            PlayerStorageSnapshotSchema,
            [{ dimension, position }],
          ),
          roster: context.entitiesOwnerId === undefined
            ? Effect.succeed(undefined)
            : context.coordinator.snapshot(context.entitiesOwnerId, GameplayEntityRosterSchema),
        }))
        if (Result.isFailure(reads)) {
          yield* recordGameplayStageFailure(state, {
            _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse', error: reads.failure,
          })
          return {
            requestId: responseRequestId, success: false, consumed: false, replayed: false,
            outcome: { _tag: 'CommitFailed', error: reads.failure },
          }
        }
        const { observed, roster } = reads.success
        const entities = roster === undefined ? [] : roster.state.entities

        const hitFace = request.targeting?.hitFace
        const placeRequest = yield* resolveWallPlacement(store, {
          position,
          heldItem: request.heldItem,
          ...(hitFace === undefined || hitFace === 'up' || hitFace === 'down' ? {} : { wallFacing: hitFace }),
        })
        const blockType = placedBlockType(placeRequest)
        const otherHalfDirection = blockType === 'door' ? 'up' : blockType === 'bed' ? request.targeting?.facing : undefined
        const plannedResult = yield* Effect.result(planPlaceBlock(store, {
          ...placeRequest,
          targetedPlacement: request.targeting?.fluidRay === true,
          alsoFills: Option.toArray(Option.flatMap(
            Option.fromNullishOr(otherHalfDirection),
            (direction) => Result.getSuccess(adjacentBlockPosition(position, direction)),
          )),
          playerFeet: kernelPosition(
            PositionAxis(playerState.pose.feetPosition.x),
            PositionAxis(playerState.pose.feetPosition.y),
            PositionAxis(playerState.pose.feetPosition.z),
          ),
          bodies: entities
            .filter((entity) => entity.dimension === dimension && entity.kind !== DROPPED_ITEM_KIND && entity.kind !== PRIMED_TNT_KIND)
            .map((entity) => {
              const { halfWidth, height } = entityBodyOf(entity)
              return { feetPosition: entity.feetPosition, halfWidth: BlockLength(halfWidth), halfHeight: BlockLength(height / 2) }
            }),
        }))
        if (Result.isFailure(plannedResult)) {
          const reason = plannedResult.failure
          yield* recordGameplayEntityStageFault(state, {
            _tag: 'WorldDataFailure',
            source: 'ItemUse',
            operation: reason._tag === 'BlockStateCodecFailure' ? 'ReadBlockState' : 'ReadLight',
            position,
            reason,
          })
          return {
            requestId: command?.requestId ?? '',
            success: false,
            consumed: false,
            replayed: false,
            outcome: { _tag: 'WorldDataFailed', reason },
          }
        }
        const planned = plannedResult.success
        if (planned.outcome._tag === 'WorldDataFault') {
          yield* recordGameplayEntityWorldDataFault(state, 'ItemUse', planned.outcome.failure)
        }
        if (planned.outcome._tag !== 'Placed') {
          return {
            requestId: responseRequestId,
            success: false,
            consumed: false,
            replayed: false,
            outcome: planned.outcome,
          }
        }

        const mode = command === undefined || !Object.hasOwn(command, 'mode')
          ? 'survival'
          : command.mode as 'survival' | 'creative'
        let storageCandidate: ReplicatedOwnerCandidate | undefined
        if (mode === 'survival') {
          const slotIndex = observed.state.inventory.slots.findIndex(
            (slot) => slot?.item === request.heldItem,
          )
          if (slotIndex < 0) {
            return {
              requestId: responseRequestId,
              success: false,
              consumed: false,
              replayed: false,
              outcome: { _tag: 'InventoryUnavailable' },
            }
          }
          const removed = Result.getOrThrow(removeItemAt(observed.state.inventory, slotIndex, request.heldItem, 1))
          const updated = Result.getOrThrow(withInventory(observed.state, removed.inventory))
          storageCandidate = { ownerId: context.playerStorageOwnerId, state: updated }
        }

        const targeting = request.targeting
        const requiresStateRule = requiresPlacementState(blockType)
        if (requiresStateRule && request.targeting === undefined) {
          return {
            requestId: responseRequestId,
            success: false,
            consumed: false,
            replayed: false,
            outcome: { _tag: 'StateRuleTargetingUnavailable' },
          }
        }
        if (requiresStateRule && blockStateWorld === undefined) {
          return {
            requestId: responseRequestId,
            success: false,
            consumed: false,
            replayed: false,
            outcome: { _tag: 'StateRuleUnavailable' },
          }
        }
        const ruleOperation: BlockStateRuleRequest['operation'] | undefined =
          blockType === 'door' && targeting !== undefined
            ? {
                _tag: 'PlaceDoor',
                facing: targeting.facing,
                hinge: 'left',
              }
            : blockType === 'bed' && targeting !== undefined
              ? { _tag: 'PlaceBed', facing: targeting.facing }
            : (blockType === 'oak_stairs' || blockType === 'purpur_stairs') && targeting !== undefined
              ? {
                  _tag: 'PlaceStairs',
                  block: blockType,
                  facing: targeting.facing,
                  hitFace: targeting.hitFace,
                  hitY: targeting.hitY,
                }
              : isRedstoneComponentType(blockType) && targeting !== undefined
                ? {
                    _tag: 'PlaceRedstoneComponent',
                    block: blockType,
                    facing: redstonePlacementFacing(blockType, targeting),
                  }
                : undefined

        let committedEdits: ReadonlyArray<Readonly<{ position: BlockPosition; block: BlockId }>> = planned.edits
        let placementOutcome: typeof planned.outcome = planned.outcome
        if (ruleOperation !== undefined) {
          const ruleOutcome = yield* applyGameplayBlockStateRule(
            state,
            blockStateWorld,
            dimension,
            {
              requestId: command?.requestId ?? `placement:${dimension}:${position.x}:${position.y}:${position.z}`,
              position,
              operation: ruleOperation,
            },
            storageCandidate === undefined ? undefined : [storageCandidate],
            observed.revision,
          )
          if (ruleOutcome._tag !== 'Applied') {
            return {
              requestId: responseRequestId,
              success: false,
              consumed: false,
              replayed: false,
              outcome: { _tag: 'StateRuleFailed', outcome: ruleOutcome },
            }
          }
          committedEdits = ruleOutcome.edits
          placementOutcome = {
            ...planned.outcome,
            alsoPlaced: ruleOperation._tag === 'PlaceDoor' || ruleOperation._tag === 'PlaceBed'
              ? ruleOutcome.edits.filter((edit) =>
                  edit.position.x !== position.x ||
                  edit.position.y !== position.y ||
                  edit.position.z !== position.z,
                ).map((edit) => edit.position)
              : [],
          }
        } else {
          const expectedDimensionRevision = yield* context.coordinator.dimensionRevision(dimension)
          const facingState = targeting === undefined ? undefined : playerFacingState(blockType, targeting.facing)
          const blockWrite: WorldWriteBatch = {
            world: observed.world,
            expectedWorldRevision: observed.revision,
            dimension,
            expectedDimensionRevision,
            edits: facingState === undefined
              ? planned.edits
              : planned.edits.map((edit) => ({ ...edit, state: facingState })),
          }
          const committed = yield* Effect.result(context.coordinator.commit({
            expectedRevision: observed.revision,
            expectedDimensions: [{ dimension, expectedRevision: expectedDimensionRevision }],
            changes: storageCandidate === undefined ? [] : [storageCandidate],
            blockWrite,
          }))
          if (Result.isFailure(committed)) {
            yield* recordGameplayStageFailure(state, {
              _tag: 'Failed', operation: 'WorldCommit', subject: 'ItemUse', error: committed.failure,
            })
            return {
              requestId: responseRequestId,
              success: false,
              consumed: false,
              replayed: false,
              outcome: { _tag: 'CommitFailed', error: committed.failure },
            }
          }
        }
        for (const edit of committedEdits) {
          // Successful placement edits are loaded world cells, so y - 1 is representable.
          const below = Result.getOrThrow(adjacentBlockPosition(edit.position, 'down'))
          disturbed.push(blockPositionKeyOf(below))
        }
        if (storageCandidate !== undefined) {
          yield* Ref.update(state.consumedItems, (items) => [...items, request.heldItem])
        }
        return {
          requestId: responseRequestId,
          success: true,
          consumed: storageCandidate !== undefined,
          replayed: false,
          outcome: placementOutcome,
        }
      })

    if (command === undefined) {
      const result = yield* execute()
      if (result.outcome._tag === 'CommitFailed' && isRetryableWorldCommitFailure(result.outcome.error)) {
        yield* Ref.update(state.pendingPlacements, (pending) => [request, ...pending])
      }
      if (!result.success && result.outcome._tag === 'Unsupported' && 'reason' in result.outcome) {
        yield* recordGameplayUnsupportedOperation(state, {
          _tag: 'Unsupported',
          action: 'PlaceBlock',
          reason: result.outcome.reason,
        })
      }
      if (!result.success && result.outcome._tag === 'StateRuleUnavailable') {
        yield* recordGameplayUnsupportedOperation(state, {
          _tag: 'Unsupported',
          action: 'PlaceBlock',
          reason: 'StateRuleUnavailable',
        })
      }
      if (!result.success && result.outcome._tag === 'StateRuleTargetingUnavailable') {
        yield* recordGameplayUnsupportedOperation(state, {
          _tag: 'Unsupported',
          action: 'PlaceBlock',
          reason: 'StateRuleTargetingUnavailable',
        })
      }
      if (!result.success && result.outcome._tag === 'StateRuleFailed') {
        yield* recordGameplayUnsupportedOperation(state, {
          _tag: 'Unsupported',
          action: 'PlaceBlock',
          reason: 'StateRuleFailed',
          stateRuleOutcome: result.outcome.outcome,
        })
      }
      return
    }
    const result = yield* processBlockPlacementCommand(state, command, execute)
    if (result.outcome._tag === 'CommitFailed' && isRetryableWorldCommitFailure(result.outcome.error)) {
      yield* Ref.update(state.pendingPlacements, (pending) => [request, ...pending])
    }
  })

const processEnderPearlThrow = (
  state: GameplayStageContext['state'],
  context: GameplayStageContext['commit'],
  request: EnderPearlThrowRequest,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const unsupported = (reason: 'WorldCommitCoordinatorUnavailable' | 'OwnerRegistrationUnavailable') =>
      recordGameplayUnsupportedOperation(state, {
        _tag: 'Unsupported', action: 'EnderPearl', reason,
      })
    if (context === undefined) {
      yield* unsupported('WorldCommitCoordinatorUnavailable')
      return
    }
    if (
      context.playerOwnerId === undefined ||
      context.playerStorageOwnerId === undefined ||
      context.vitalsOwnerId === undefined
    ) {
      yield* unsupported('OwnerRegistrationUnavailable')
      return
    }

    const displacement = enderPearlDisplacement(
      request.dirX,
      request.dirY,
      request.dirZ,
      request.hitDistance,
    )
    if (displacement === undefined) return

    const seed = yield* Ref.get(state.rollSeed)
    // The internal frame seed and fixed one-roll batch guarantee an existing sample.
    const sampled = Result.getOrThrow(Result.flatMap(drawRolls(seed, 1), (batch) =>
      Result.map(rollAt(batch, 0), (roll) => ({ seed: batch.seed, roll })),
    ))
    const spawnEndermite = shouldSpawnEndermite(sampled.roll)
    const entitiesOwnerId = spawnEndermite ? context.entitiesOwnerId : undefined
    if (spawnEndermite && entitiesOwnerId === undefined) {
      yield* unsupported('OwnerRegistrationUnavailable')
      return
    }

    const playerSnapshot = yield* Effect.result(context.coordinator.snapshot(context.playerOwnerId, PlayerServiceSnapshotSchema))
    if (Result.isFailure(playerSnapshot)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'Player',
        error: playerSnapshot.failure,
      })
      return
    }
    const storageSnapshot = yield* Effect.result(context.coordinator.snapshot(context.playerStorageOwnerId, PlayerStorageSnapshotSchema))
    if (Result.isFailure(storageSnapshot)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player', error: storageSnapshot.failure,
      })
      return
    }
    const vitalsSnapshot = yield* Effect.result(context.coordinator.snapshot(context.vitalsOwnerId, ExperienceOrbVitalsOwnerSnapshotSchema))
    if (Result.isFailure(vitalsSnapshot)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Vitals', error: vitalsSnapshot.failure,
      })
      return
    }
    const revision = playerSnapshot.success.revision
    if (storageSnapshot.success.revision !== revision || vitalsSnapshot.success.revision !== revision) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed',
        operation: 'OwnerSnapshot',
        subject: 'Player',
        error: new WorldRevisionConflict({
          expected: revision,
          actual: storageSnapshot.success.revision !== revision
            ? storageSnapshot.success.revision
            : vitalsSnapshot.success.revision,
        }),
      })
      return
    }

    const statusSnapshot = request.inventory.mode !== 'survival' || context.statusEffectsOwnerId === undefined
      ? undefined
      : yield* Effect.result(context.coordinator.snapshot(context.statusEffectsOwnerId, ValidatedStatusEffectStateSchema))
    if (statusSnapshot !== undefined && Result.isFailure(statusSnapshot)) {
      yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player', error: statusSnapshot.failure })
      return
    }
    if (statusSnapshot !== undefined && statusSnapshot.success.revision !== revision) {
      yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player', error: new WorldRevisionConflict({ expected: revision, actual: statusSnapshot.success.revision }) })
      return
    }
    let changes: Array<ReplicatedOwnerCandidate> = []
    if (request.inventory.mode === 'survival') {
      const removed = removeItemAt(
        storageSnapshot.success.state.inventory,
        request.inventory.slotIndex,
        'ender_pearl',
        1,
      )
      if (
        Result.isFailure(removed) ||
        removed.success.result._tag !== 'Removed' ||
        removed.success.result.removed !== 1
      ) return
      const updated = Result.getOrThrow(withInventory(storageSnapshot.success.state, removed.success.inventory))
      changes.push({ ownerId: context.playerStorageOwnerId, state: updated })
    }

    const currentPose = playerSnapshot.success.state.pose
    const destination = Schema.decodeUnknownSync(WorldPositionSchema)({
      dimension: currentPose.feetPosition.dimension,
      x: currentPose.feetPosition.x + displacement.x,
      y: currentPose.feetPosition.y + displacement.y,
      z: currentPose.feetPosition.z + displacement.z,
    })
    const playerCandidate = Schema.decodeUnknownSync(PlayerServiceSnapshotSchema)({
      pose: { ...currentPose, feetPosition: destination },
    })
    changes.push({ ownerId: context.playerOwnerId, state: playerCandidate })

    let damage: { readonly amount: number; readonly cause: 'ender_pearl' } | undefined
    let pearlStatus: ValidatedStatusEffectState | undefined
    if (request.inventory.mode === 'survival') {
      const status = statusSnapshot?.success.state ?? emptyStatusEffectState()
      const amount = ENDER_PEARL_DAMAGE * statusEffectModifiers(status).damageTakenMultiplier *
        enchantmentProtectionFactor(enchantmentSourcesForEquipment(storageSnapshot.success.state.equipment), 'fall')
      const absorbed = absorbStatusEffectDamage(status, vitalsSnapshot.success.state.vitals.healthPoints > 0 ? amount : 0)
      if (statusSnapshot !== undefined && context.statusEffectsOwnerId !== undefined && !Equal.equals(statusSnapshot.success.state, absorbed.state)) {
        pearlStatus = absorbed.state
        changes.push({ ownerId: context.statusEffectsOwnerId, state: absorbed.state })
      }
      const nextVitals = absorbed.damage === 0 ? vitalsSnapshot.success.state.vitals : applyVitalsDamage(vitalsSnapshot.success.state.vitals, {
        amount: Result.getOrThrow(DamageAmount.result(absorbed.damage)),
        cause: Result.getOrThrow(DamageCause.result('ender_pearl')),
      })
      const decodedVitals = Schema.decodeUnknownSync(ExperienceOrbVitalsOwnerSnapshotSchema)({
        vitals: nextVitals,
      })
      changes.push({ ownerId: context.vitalsOwnerId, state: decodedVitals })
      damage = { amount, cause: 'ender_pearl' }
    } else {
      changes.push({ ownerId: context.vitalsOwnerId, state: vitalsSnapshot.success.state })
    }

    if (entitiesOwnerId !== undefined) {
      const entities = yield* Effect.result(context.coordinator.snapshot(
        entitiesOwnerId,
        GameplayEntityRosterSchema,
      ))
      if (Result.isFailure(entities)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player', error: entities.failure,
        })
        return
      }
      if (entities.success.revision !== revision) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed',
          operation: 'OwnerSnapshot',
          subject: 'Player',
          error: new WorldRevisionConflict({ expected: revision, actual: entities.success.revision }),
        })
        return
      }
      const spawned = spawnEntity(entities.success.state, {
        kind: ENDERMITE_KIND,
        feetPosition: kernelPosition(
          PositionAxis(destination.x),
          PositionAxis(destination.y),
          PositionAxis(destination.z),
        ),
        healthPoints: EntityHealthPoints(ENDERMITE_MAX_HEALTH),
        behaviour: initialBehaviourOfKind(ENDERMITE_KIND),
      })
      if (Result.isFailure(spawned)) {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'CandidateBuild', subject: 'Player', error: spawned.failure,
        })
        return
      }
      // Pearl spawning constructs every new field from validated values.
      const entityCandidate = Result.getOrThrow(restoreGameplayEntityMetadata(
        spawned.success.roster,
        entities.success.state,
        currentPose.feetPosition.dimension,
      ))
      changes.push({
        ownerId: entitiesOwnerId,
        state: entityCandidate,
      })
    }

    const outcome = Schema.decodeUnknownSync(EnderPearlOutcomeSchema)({ displacement, damage })
    const committed = yield* Effect.result(context.coordinator.commit({
      expectedRevision: revision,
      expectedDimensions: [],
      changes,
    }))
    if (Result.isFailure(committed)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'WorldCommit', subject: 'Player', error: committed.failure,
      })
      yield* Ref.update(state.pendingPearlThrows, (pending) => [request, ...pending])
      return
    }
    if (pearlStatus !== undefined) yield* Ref.set(state.playerStatusEffectModifiers, statusEffectModifiers(pearlStatus))
    yield* Ref.set(state.rollSeed, sampled.seed)
    yield* Ref.update(state.enderPearlOutcomes, (outcomes) => [...outcomes, outcome])
  })

const WATER_BLOCK_ID: BlockId = Option.getOrThrow(blockIdOf('water'))

const advanceBlockMiningAttempt = (
  state: GameplayStageContext['state'],
  commit: GameplayStageContext['commit'],
  store: GameplayStageContext['store'],
  dt: DeltaTimeSecs,
  playerDead: boolean,
): Effect.Effect<void> => Effect.gen(function* () {
  const attempt = yield* Ref.getAndSet(state.pendingBlockMiningAttempt, null)
  if (attempt === null || playerDead) {
    yield* Ref.set(state.miningProgress, null)
    return
  }
  if (commit === undefined) {
    yield* Ref.set(state.miningProgress, null)
    yield* recordGameplayUnsupportedOperation(state, {
      _tag: 'Unsupported',
      action: 'MineBlock',
      reason: 'WorldCommitCoordinatorUnavailable',
    })
    return
  }
  const playerState = yield* gameplayPlayerStateForStage(state, commit)
  if (playerState === undefined || playerState.pose.feetPosition.dimension !== attempt.dimension) {
    yield* Ref.set(state.miningProgress, null)
    return
  }
  const reading = yield* store.getBlock(attempt.position)
  if (reading._tag !== 'Block' || reading.block === AIR_BLOCK_ID) {
    yield* Ref.set(state.miningProgress, null)
    return
  }
  const snapshot = yield* Effect.result(commit.coordinator.snapshot(
    commit.playerStorageOwnerId,
    PlayerStorageSnapshotSchema,
  ))
  if (Result.isFailure(snapshot)) {
    yield* Ref.set(state.miningProgress, null)
    yield* recordGameplayStageFailure(state, {
      _tag: 'Failed',
      operation: 'OwnerSnapshot',
      subject: 'Mining',
      error: snapshot.failure,
    })
    return
  }
  const heldStack = attempt.toolLocation?._tag === 'Inventory'
    ? snapshot.success.state.inventory.slots[attempt.toolLocation.slotIndex]
    : undefined
  const item = heldStack?.item ?? null
  const enchantments: EnchantmentSource = heldStack?.components?.enchantments ?? []
  const helmetEnchantments: EnchantmentSource =
    snapshot.success.state.equipment.slots.head?.components?.enchantments ?? []
  const aquaAffinity = aquaAffinityEnabled(helmetEnchantments)
  const pose = playerState.pose
  const eyePosition = blockPosition(
    BlockAxis(Math.floor(pose.feetPosition.x)),
    BlockAxis(Math.floor(pose.feetPosition.y + EYE_LEVEL_OFFSET)),
    BlockAxis(Math.floor(pose.feetPosition.z)),
  )
  const eyeReading = yield* store.getBlock(eyePosition)
  const underwater = eyeReading._tag === 'Block' && eyeReading.block === WATER_BLOCK_ID
  const modifiers = yield* Ref.get(state.playerStatusEffectModifiers)
  const progress = advanceMiningProgress({
    current: yield* Ref.get(state.miningProgress),
    target: { position: attempt.position, blockId: reading.block },
    isMining: true,
    selectedItem: item,
    efficiencyLevel: enchantmentLevel(enchantments, 'efficiency'),
    miningSpeedMultiplier: modifiers.miningSpeedMultiplier,
    underwater,
    aquaAffinity,
    deltaSecs: dt,
  })
  yield* Ref.set(state.miningProgress, progress.nextProgress)
  if (progress.shouldBreak) {
    const lootContext = attempt.toolLocation === undefined
      ? yield* Ref.get(state.heldTool)
      : miningLootContextForItem(item)
    yield* requestBlockBreak(state, attempt.position, lootContext, {
      dimension: attempt.dimension,
      toolLocation: attempt.toolLocation,
    })
  }
})

type GameplayEnchantmentTableRequestId = string
type GameplayEnchantmentTableOffer = Schema.Schema.Type<typeof SimEnchantmentTableOfferSchema>
// mc-sim's offer generation reads only the bookshelf ring, never the table
// block, so the stage owns the check that the position still holds a table.
const ENCHANTING_TABLE_BLOCK_ID: BlockId = Option.getOrThrow(blockIdOf('enchanting_table'))
type GameplayEnchantmentTableOffers = readonly [
  GameplayEnchantmentTableOffer | undefined,
  GameplayEnchantmentTableOffer | undefined,
  GameplayEnchantmentTableOffer | undefined,
]
// Same brand as mc-sim's count, so the service result needs no re-decode.
const EnchantmentTableBookshelfCountSchema: Schema.Codec<EnchantmentTableBookshelfCount, number> = Schema.Int
  .check(Schema.isBetween({ minimum: 0, maximum: 15 }))
  .pipe(Schema.brand('EnchantmentTableBookshelfCount'))
const EnchantmentTableRequestIdSchema: Schema.Codec<GameplayEnchantmentTableRequestId, string> = Schema.String.check(
  Schema.makeFilter((requestId) => requestId.length > 0),
)

export type GameplayEnchantmentTableOffersRequest = Readonly<{
  readonly requestId: GameplayEnchantmentTableRequestId
  readonly itemSlot: EnchantmentTableInventorySlot
  readonly lapisSlot: EnchantmentTableInventorySlot
  readonly tablePosition: BlockPosition
}>
export const GameplayEnchantmentTableOffersRequestSchema: Schema.Codec<
  GameplayEnchantmentTableOffersRequest,
  unknown
> = Schema.Struct({
  requestId: EnchantmentTableRequestIdSchema,
  itemSlot: EnchantmentTableInventorySlotSchema,
  lapisSlot: EnchantmentTableInventorySlotSchema,
  tablePosition: BlockPositionSchema,
}).check(Schema.makeFilter(({ itemSlot, lapisSlot }) => itemSlot !== lapisSlot))

export type GameplayEnchantmentTableApplyRequest = Readonly<{
  readonly requestId: GameplayEnchantmentTableRequestId
  readonly tableSlot: 0 | 1 | 2
}>
export const GameplayEnchantmentTableApplyRequestSchema: Schema.Codec<
  GameplayEnchantmentTableApplyRequest,
  unknown
> = Schema.Struct({
  requestId: EnchantmentTableRequestIdSchema,
  tableSlot: Schema.Literals([0, 1, 2]),
})

type EnchantmentTableOfferEntry = Readonly<{
  readonly slot: 0 | 1 | 2
  readonly offer: GameplayEnchantmentTableOffer
}>
const EnchantmentTableOfferEntrySchema: Schema.Codec<EnchantmentTableOfferEntry, unknown> = Schema.Struct({
  slot: Schema.Literals([0, 1, 2]),
  offer: SimEnchantmentTableOfferSchema,
})
type EnchantmentTableRejectionReason =
  | 'service-unavailable'
  | 'player-dead'
  | 'no-item'
  | 'already-enchanted'
  | 'invalid-seed'
  | 'offer-generation-failed'
  | 'duplicate-session'
  | 'session-not-found'
  | 'item-changed'
  | 'invalid-offer'
  | 'empty-item-slot'
  | 'invalid-item'
  | 'not-enchantable'
  | 'insufficient-level'
  | 'insufficient-lapis'
  | 'invalid-storage'
  | 'item-stack-failure'
  | 'transaction-failed'
  | 'table-missing'
  | 'table-area-unloaded'
const EnchantmentTableRejectionReasonSchema: Schema.Codec<EnchantmentTableRejectionReason, string> = Schema.Literals([
  'service-unavailable', 'player-dead', 'no-item', 'already-enchanted', 'invalid-seed',
  'offer-generation-failed', 'duplicate-session', 'session-not-found', 'item-changed',
  'invalid-offer', 'empty-item-slot', 'invalid-item', 'not-enchantable', 'insufficient-level',
  'insufficient-lapis', 'invalid-storage', 'item-stack-failure', 'transaction-failed', 'table-missing',
  'table-area-unloaded',
])
export type GameplayEnchantmentTableResult =
  | Readonly<{
      readonly _tag: 'OffersGenerated'
      readonly requestId: GameplayEnchantmentTableRequestId
      readonly bookshelfCount: EnchantmentTableBookshelfCount
      readonly offers: ReadonlyArray<EnchantmentTableOfferEntry>
    }>
  | Readonly<{
      readonly _tag: 'Applied'
      readonly requestId: GameplayEnchantmentTableRequestId
      readonly tableSlot: 0 | 1 | 2
      readonly offer: GameplayEnchantmentTableOffer
      readonly item: ItemStack
    }>
  | Readonly<{
      readonly _tag: 'Rejected'
      readonly requestId: GameplayEnchantmentTableRequestId
      readonly reason: EnchantmentTableRejectionReason
    }>
export const GameplayEnchantmentTableResultSchema: Schema.Codec<
  GameplayEnchantmentTableResult,
  unknown
> = Schema.Union([
  Schema.TaggedStruct('OffersGenerated', {
    requestId: EnchantmentTableRequestIdSchema,
    bookshelfCount: EnchantmentTableBookshelfCountSchema,
    offers: Schema.Array(EnchantmentTableOfferEntrySchema),
  }),
  Schema.TaggedStruct('Applied', {
    requestId: EnchantmentTableRequestIdSchema,
    tableSlot: Schema.Literals([0, 1, 2]),
    offer: SimEnchantmentTableOfferSchema,
    item: ItemStackSchema,
  }),
  Schema.TaggedStruct('Rejected', {
    requestId: EnchantmentTableRequestIdSchema,
    reason: EnchantmentTableRejectionReasonSchema,
  }),
])

type EnchantmentTableQueuedRequest =
  | { readonly _tag: 'GenerateOffers'; readonly request: GameplayEnchantmentTableOffersRequest }
  | { readonly _tag: 'ApplyOffer'; readonly request: GameplayEnchantmentTableApplyRequest }

type EnchantmentTableOfferSession = Readonly<{
  readonly itemSlot: EnchantmentTableInventorySlot
  readonly lapisSlot: EnchantmentTableInventorySlot
  readonly tablePosition: BlockPosition
  readonly sourceStack: ItemStack
  readonly offers: GameplayEnchantmentTableOffers
}>

type EnchantmentTableMailbox = {
  readonly requests: Array<EnchantmentTableQueuedRequest>
  readonly results: Array<GameplayEnchantmentTableResult>
  readonly sessions: Map<string, EnchantmentTableOfferSession>
}

const enchantmentTableMailboxes = new WeakMap<GameplayFrameState, EnchantmentTableMailbox>()
const enchantmentTableServices = new WeakMap<GameplayFrameState, EnchantmentTableServiceApi>()

const enchantmentTableMailboxFor = (state: GameplayFrameState): EnchantmentTableMailbox => {
  let mailbox = enchantmentTableMailboxes.get(state)
  if (mailbox === undefined) {
    mailbox = { requests: [], results: [], sessions: new Map() }
    enchantmentTableMailboxes.set(state, mailbox)
  }
  return mailbox
}

/** Internal composition hook; the public module binds the mc-sim service before building stages. */
export const bindEnchantmentTableService = (
  state: GameplayFrameState,
  service: EnchantmentTableServiceApi,
): void => {
  enchantmentTableServices.set(state, service)
}

export const requestEnchantmentTableOffers = (
  state: GameplayFrameState,
  input: unknown,
): Effect.Effect<void, Schema.SchemaError> =>
  Schema.decodeUnknownEffect(GameplayEnchantmentTableOffersRequestSchema)(input).pipe(
    Effect.flatMap((request) => Effect.sync(() => {
      enchantmentTableMailboxFor(state).requests.push({ _tag: 'GenerateOffers', request })
    })),
  )

export const requestEnchantmentTableApply = (
  state: GameplayFrameState,
  input: unknown,
): Effect.Effect<void, Schema.SchemaError> =>
  Schema.decodeUnknownEffect(GameplayEnchantmentTableApplyRequestSchema)(input).pipe(
    Effect.flatMap((request) => Effect.sync(() => {
      enchantmentTableMailboxFor(state).requests.push({ _tag: 'ApplyOffer', request })
    })),
  )

export const drainEnchantmentTableResults = (
  state: GameplayFrameState,
): Effect.Effect<ReadonlyArray<GameplayEnchantmentTableResult>> =>
  Effect.sync(() => enchantmentTableMailboxFor(state).results.splice(0))

const sameItemStack = (left: ItemStack, right: ItemStack): boolean =>
  Equal.equals(left, right)

const publishGeneratedEnchantmentOffers = (
  mailbox: EnchantmentTableMailbox,
  request: GameplayEnchantmentTableOffersRequest,
  sourceStack: ItemStack,
  generated: EnchantmentTableGenerateOffersResult,
): void => {
  mailbox.sessions.set(request.requestId, {
    itemSlot: request.itemSlot,
    lapisSlot: request.lapisSlot,
    tablePosition: request.tablePosition,
    sourceStack,
    offers: generated.offers,
  })
  mailbox.results.push({
    _tag: 'OffersGenerated',
    requestId: request.requestId,
    bookshelfCount: generated.bookshelfCount,
    offers: generated.offers.flatMap((offer, slot) => offer === undefined
      ? []
      : [{ slot: slot as 0 | 1 | 2, offer }]),
  })
}

const isEnchantingTableAt = (
  store: GameplayStageContext['store'],
  position: BlockPosition,
): Effect.Effect<boolean> =>
  Effect.map(store.getBlock(position), (reading) =>
    reading._tag === 'Block' && reading.block === ENCHANTING_TABLE_BLOCK_ID)

const applyEnchantmentTableRequest = (
  state: GameplayFrameState,
  mailbox: EnchantmentTableMailbox,
  store: GameplayStageContext['store'],
  commit: GameplayStageContext['commit'],
  service: EnchantmentTableServiceApi | undefined,
  request: GameplayEnchantmentTableApplyRequest,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (
      commit === undefined ||
      commit.vitalsOwnerId === undefined ||
      service === undefined
    ) {
      mailbox.results.push({ _tag: 'Rejected', requestId: request.requestId, reason: 'service-unavailable' })
      return
    }
    const session = mailbox.sessions.get(request.requestId)
    if (session === undefined) {
      mailbox.results.push({ _tag: 'Rejected', requestId: request.requestId, reason: 'session-not-found' })
      return
    }
    // Vanilla closes the table screen when the table is removed.
    if (!(yield* isEnchantingTableAt(store, session.tablePosition))) {
      mailbox.sessions.delete(request.requestId)
      mailbox.results.push({ _tag: 'Rejected', requestId: request.requestId, reason: 'table-missing' })
      return
    }
    const storage = yield* Effect.result(commit.coordinator.snapshot(
      commit.playerStorageOwnerId,
      PlayerStorageSnapshotSchema,
    ))
    if (Result.isFailure(storage)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse', error: storage.failure,
      })
      mailbox.results.push({ _tag: 'Rejected', requestId: request.requestId, reason: 'transaction-failed' })
      return
    }
    const currentStack = storage.success.state.inventory.slots[session.itemSlot]
    if (currentStack === undefined || !sameItemStack(currentStack, session.sourceStack)) {
      mailbox.sessions.delete(request.requestId)
      mailbox.results.push({ _tag: 'Rejected', requestId: request.requestId, reason: 'item-changed' })
      return
    }
    const offer = session.offers[request.tableSlot]
    if (offer === undefined) {
      mailbox.results.push({ _tag: 'Rejected', requestId: request.requestId, reason: 'invalid-offer' })
      return
    }
    const applied = yield* Effect.result(service.apply({
      playerStorageOwnerId: commit.playerStorageOwnerId,
      vitalsOwnerId: commit.vitalsOwnerId,
      itemSlot: session.itemSlot,
      lapisSlot: session.lapisSlot,
      tableSlot: request.tableSlot,
      offer,
    }))
    if (Result.isFailure(applied)) {
      if ('_tag' in applied.failure && applied.failure._tag === 'EnchantmentTableApplyFailure') {
        mailbox.results.push({
          _tag: 'Rejected', requestId: request.requestId, reason: applied.failure.reason,
        })
      } else {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed', operation: 'WorldCommit', subject: 'ItemUse', error: applied.failure,
        })
        mailbox.results.push({ _tag: 'Rejected', requestId: request.requestId, reason: 'transaction-failed' })
      }
      return
    }
    mailbox.sessions.delete(request.requestId)
    const result: EnchantmentTableApplyResult = applied.success.result
    mailbox.results.push({
      _tag: 'Applied',
      requestId: request.requestId,
      tableSlot: request.tableSlot,
      offer,
      item: result.item,
    })
  })

// mc-sim reads a passage and shelf cell at each height for every outer-ring offset.
const ENCHANTMENT_TABLE_RING_DIRECTIONS: ReadonlyArray<Readonly<{ dx: number; dz: number }>> = [
  { dx: -2, dz: -2 }, { dx: -2, dz: -1 }, { dx: -2, dz: 0 }, { dx: -2, dz: 1 }, { dx: -2, dz: 2 },
  { dx: -1, dz: -2 }, { dx: -1, dz: 2 }, { dx: 0, dz: -2 }, { dx: 0, dz: 2 },
  { dx: 1, dz: -2 }, { dx: 1, dz: 2 },
  { dx: 2, dz: -2 }, { dx: 2, dz: -1 }, { dx: 2, dz: 0 }, { dx: 2, dz: 1 }, { dx: 2, dz: 2 },
]

const ringCell = (x: number, y: number, z: number): Result.Result<BlockPosition, Brand.BrandError> =>
  Result.map(
    Result.all([BlockAxis.result(x), BlockAxis.result(y), BlockAxis.result(z)] as const),
    ([cellX, cellY, cellZ]) => blockPosition(cellX, cellY, cellZ),
  )

const enchantmentTableRingPositions = (
  table: BlockPosition,
): Result.Result<ReadonlyArray<BlockPosition>, Brand.BrandError> =>
  Result.all(ENCHANTMENT_TABLE_RING_DIRECTIONS.flatMap(({ dx, dz }) =>
    [table.y, table.y + 1].flatMap((y) => [
      ringCell(table.x + Math.trunc(dx / 2), y, table.z + Math.trunc(dz / 2)),
      ringCell(table.x + dx, y, table.z + dz),
    ])))

/**
 * Reads every ring position up front because mc-sim's `blockIdAt` is
 * synchronous. An unreadable position is not air: it records a fault and the
 * request is refused, so the result never counts a chunk the stage cannot see.
 */
const readEnchantmentTableRing = (
  state: GameplayFrameState,
  store: GameplayStageContext['store'],
  ring: ReadonlyArray<BlockPosition>,
): Effect.Effect<EnchantmentTableBlockIdAt | undefined> => Effect.gen(function* () {
  const blocks = new Map<BlockPositionKey, BlockId>()
  let unreadable = false
  for (const position of ring) {
    const reading = yield* store.getBlock(position)
    if (reading._tag === 'Block') {
      blocks.set(blockPositionKeyOf(position), reading.block)
    } else {
      unreadable = true
      yield* recordGameplayEntityStageFault(state, {
        _tag: 'WorldDataFailure',
        source: 'EnchantmentTable',
        operation: 'ReadBlock',
        position,
        reason: { _tag: reading._tag, position },
      })
    }
  }
  if (unreadable) return undefined
  // The ring covers every position mc-sim's bookshelf count reads, so a miss is a
  // defect in the ring geometry; it must not fall back to a default block.
  return (position) => Option.getOrThrowWith(
    Option.fromNullishOr(blocks.get(blockPositionKeyOf(position))),
    () => new Error(`Enchanting table ring was not pre-read at ${position.x},${position.y},${position.z}`),
  )
})

type EnchantmentTableDomainFailure =
  | EnchantmentTableFailure
  | EnchantmentTableBookshelfFailure
  | EnchantmentTableApplyFailure
// generateOffers fails with mc-sim's table-rule failures or with Schema/coordinator
// errors; the error union it declares also carries the apply failure, which the
// stage reports the same way as the other rule failures.
const ENCHANTMENT_TABLE_DOMAIN_FAILURE_TAGS: ReadonlySet<EnchantmentTableServiceError['_tag']> = new Set<
  EnchantmentTableDomainFailure['_tag']
>(['EnchantmentTableFailure', 'EnchantmentTableBookshelfFailure', 'EnchantmentTableApplyFailure'])
const isEnchantmentTableDomainFailure = (
  failure: EnchantmentTableServiceError,
): failure is EnchantmentTableDomainFailure => ENCHANTMENT_TABLE_DOMAIN_FAILURE_TAGS.has(failure._tag)

const generateEnchantmentTableOffersRequest = (
  state: GameplayFrameState,
  mailbox: EnchantmentTableMailbox,
  store: GameplayStageContext['store'],
  commit: GameplayStageContext['commit'],
  service: EnchantmentTableServiceApi | undefined,
  request: GameplayEnchantmentTableOffersRequest,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (commit === undefined || service === undefined) {
      mailbox.results.push({ _tag: 'Rejected', requestId: request.requestId, reason: 'service-unavailable' })
      return
    }
    if (mailbox.sessions.has(request.requestId)) {
      mailbox.results.push({ _tag: 'Rejected', requestId: request.requestId, reason: 'duplicate-session' })
      return
    }
    if (!(yield* isEnchantingTableAt(store, request.tablePosition))) {
      mailbox.results.push({ _tag: 'Rejected', requestId: request.requestId, reason: 'table-missing' })
      return
    }
    const storage = yield* Effect.result(commit.coordinator.snapshot(
      commit.playerStorageOwnerId,
      PlayerStorageSnapshotSchema,
    ))
    if (Result.isFailure(storage)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse', error: storage.failure,
      })
      mailbox.results.push({ _tag: 'Rejected', requestId: request.requestId, reason: 'transaction-failed' })
      return
    }
    const sourceStack = storage.success.state.inventory.slots[request.itemSlot]
    if (sourceStack === undefined) {
      mailbox.results.push({ _tag: 'Rejected', requestId: request.requestId, reason: 'no-item' })
      return
    }
    if (sourceStack.components.enchantments !== undefined || sourceStack.components.storedEnchantments !== undefined) {
      mailbox.results.push({ _tag: 'Rejected', requestId: request.requestId, reason: 'already-enchanted' })
      return
    }
    const ring = enchantmentTableRingPositions(request.tablePosition)
    if (Result.isFailure(ring)) {
      mailbox.results.push({ _tag: 'Rejected', requestId: request.requestId, reason: 'offer-generation-failed' })
      return
    }
    const blockIdAt = yield* readEnchantmentTableRing(state, store, ring.success)
    if (blockIdAt === undefined) {
      mailbox.results.push({ _tag: 'Rejected', requestId: request.requestId, reason: 'table-area-unloaded' })
      return
    }
    const seedValue = yield* Ref.get(state.rollSeed)
    const seed = RandomSeed.result(seedValue)
    if (Result.isFailure(seed)) {
      mailbox.results.push({ _tag: 'Rejected', requestId: request.requestId, reason: 'invalid-seed' })
      return
    }
    // RandomSeed accepted this frame seed, and the batch is a fixed single roll.
    yield* Ref.set(state.rollSeed, Result.getOrThrow(drawRolls(seedValue, 1)).seed)
    const generated = yield* Effect.result(service.generateOffers({
      item: sourceStack.item,
      tablePosition: request.tablePosition,
      blockIdAt,
      random: enchantmentTableRandomForSeed(seed.success),
    }))
    if (Result.isFailure(generated)) {
      if (isEnchantmentTableDomainFailure(generated.failure)) {
        mailbox.results.push({ _tag: 'Rejected', requestId: request.requestId, reason: 'offer-generation-failed' })
      } else {
        yield* recordGameplayStageFailure(state, {
          _tag: 'Failed',
          operation: 'CandidateBuild',
          subject: 'ItemUse',
          requestId: request.requestId,
          error: generated.failure,
        })
        mailbox.results.push({ _tag: 'Rejected', requestId: request.requestId, reason: 'transaction-failed' })
      }
      return
    }
    publishGeneratedEnchantmentOffers(mailbox, request, sourceStack, generated.success)
  })

const processEnchantmentTableRequests = (
  state: GameplayFrameState,
  mailbox: EnchantmentTableMailbox,
  store: GameplayStageContext['store'],
  commit: GameplayStageContext['commit'],
  service: EnchantmentTableServiceApi | undefined,
  playerDead: boolean,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const requests = yield* Effect.sync(() => mailbox.requests.splice(0))
    for (const queued of requests) {
      if (playerDead) {
        mailbox.results.push({
          _tag: 'Rejected',
          requestId: queued.request.requestId,
          reason: 'player-dead',
        })
        continue
      }
      if (queued._tag === 'GenerateOffers') {
        yield* generateEnchantmentTableOffersRequest(state, mailbox, store, commit, service, queued.request)
      } else {
        yield* applyEnchantmentTableRequest(state, mailbox, store, commit, service, queued.request)
      }
    }
  })

type ItemUseBlockRead =
  | Readonly<{ _tag: 'Block'; blockType: BlockType }>
  | Readonly<{ _tag: 'ChunkNotLoaded' }>
  | Readonly<{ _tag: 'Failure'; failure: GameplayStageItemUseWorldFailure | ItemUseWorldReadRefusal }>

const itemUseBlockTypeAt = (
  state: GameplayStageContext['state'],
  position: BlockPosition,
  blockRead: WorldBlockRead | undefined,
): Effect.Effect<ItemUseBlockRead> => Effect.gen(function* () {
  if (blockRead === undefined) {
    const reason = { _tag: 'MissingBlockReadResult' as const, position }
    yield* recordGameplayEntityStageFault(state, {
      _tag: 'WorldDataFailure',
      source: 'ItemUse',
      operation: 'ReadBlock',
      position,
      reason,
    })
    return { _tag: 'Failure', failure: { _tag: 'WorldDataFailed', reason } }
  }

  if (blockRead.reading._tag === 'ChunkNotLoaded') return { _tag: 'ChunkNotLoaded' }
  if (blockRead.reading._tag === 'OutOfWorld') {
    return {
      _tag: 'Failure',
      failure: {
        _tag: 'OutOfWorld',
        position,
      },
    }
  }

  // Observed blocks carry branded ids and this build's fixed registry is already resolved.
  const decoded = Result.getOrThrow(blockTypeOfId(blockRead.reading.block))
  if (decoded === undefined) {
    const reason: GameplayStageBlockTypeDecodeFailure = {
      _tag: 'BlockTypeDecodeFailed',
      position,
      block: blockRead.reading.block,
      failure: { _tag: 'UnregisteredBlockId' },
    }
    yield* recordGameplayEntityStageFault(state, {
      _tag: 'WorldDataFailure',
      source: 'ItemUse',
      operation: 'DecodeBlockType',
      position,
      reason,
    })
    return { _tag: 'Failure', failure: { _tag: 'WorldDataFailed', reason } }
  }

  return { _tag: 'Block', blockType: decoded }
})

// Vanilla launch and pickup tuning converted from ticks at 20 Hz.
const THROWN_ITEM_SPEED = 6
const THROWN_ITEM_UPWARD_SPEED = 2
const THROWN_ITEM_ORIGIN_HEIGHT = 1.32
const THROWN_ITEM_PICKUP_DELAY_FRAMES = 40
type HotbarSelection = Extract<PickBlockResult, { success: true }>['selectedSlot']
const HOTBAR_SELECTIONS: ReadonlyArray<HotbarSelection> = [0, 1, 2, 3, 4, 5, 6, 7, 8]

type HotbarItemUsePlan =
  | Readonly<{ _tag: 'Immediate'; result: HotbarItemUseResult }>
  | Readonly<{
      _tag: 'Commit'
      result: HotbarItemUseResult
      expectedRevision: WorldRevision
      changes: ReadonlyArray<import('@nerima-games/mc-sim').ReplicatedOwnerCandidate>
    }>

const processHotbarItemUse = (
  state: GameplayStageContext['state'],
  commit: GameplayStageContext['commit'],
  request: Extract<ItemUseRequest, { action: 'DropSelectedItem' | 'PickBlock' }>,
): Effect.Effect<void> => Effect.gen(function* () {
  if (commit === undefined) {
    yield* recordGameplayUnsupportedOperation(state, {
      _tag: 'Unsupported', action: request.action, requestId: request.requestId,
      reason: 'WorldCommitCoordinatorUnavailable',
    })
    return
  }
  const requiredOwner = request.action === 'DropSelectedItem'
    ? commit.droppedItemsOwnerId
    : commit.playerStorageOwnerId
  if (requiredOwner === undefined) {
    yield* recordGameplayUnsupportedOperation(state, {
      _tag: 'Unsupported', action: request.action, requestId: request.requestId,
      reason: 'OwnerRegistrationUnavailable',
    })
    return
  }
  let operation: 'OwnerSnapshot' | 'CandidateBuild' = 'OwnerSnapshot'
  const planned = yield* Effect.result(Effect.gen(function* () {
    const slotIndex = request.inventory.slotIndex
    // The held slot tells which of the two supported layouts the host uses.
    const hotbarStart = slotIndex < HOTBAR_SIZE ? 0 : HOTBAR_START
    const selected = HOTBAR_SELECTIONS[slotIndex - hotbarStart]!
    const isMainSlot = (index: number): boolean => index < hotbarStart || index >= hotbarStart + HOTBAR_SIZE
    const storage = yield* commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema)
    const slots = storage.state.inventory.slots
    const held = slots[slotIndex]
    if (request.action === 'PickBlock') {
      const item = itemForPickedBlock(request.target)
      if (item === undefined) {
        return {
          _tag: 'Immediate',
          result: { requestId: request.requestId, action: 'PickBlock', success: false, failure: 'NoItemForm' },
        } satisfies HotbarItemUsePlan
      }
      operation = 'CandidateBuild'
      const pickedStack = yield* Effect.fromResult(makeHotbarStack(item, 1))
      const matchingHotbar = HOTBAR_SELECTIONS.find((selection) => {
        const stack = slots[hotbarStart + selection]
        return stack !== undefined && itemStackEqualsIgnoringCount(stack, pickedStack)
      })
      if (matchingHotbar !== undefined) {
        return {
          _tag: 'Immediate',
          result: { requestId: request.requestId, action: 'PickBlock', success: true, outcome: 'Selected', selectedSlot: matchingHotbar },
        } satisfies HotbarItemUsePlan
      }
      const matchingMain = slots.findIndex((stack, index) =>
        isMainSlot(index) && stack !== undefined && itemStackEqualsIgnoringCount(stack, pickedStack))
      const orderedSelections = HOTBAR_SELECTIONS.slice(selected).concat(HOTBAR_SELECTIONS.slice(0, selected))
      const emptyHotbar = orderedSelections.find((selection) => slots[hotbarStart + selection] === undefined)
      let targetSelection = selected
      if (emptyHotbar !== undefined) targetSelection = emptyHotbar
      const target = hotbarStart + targetSelection
      let nextStorage: PlayerStorage
      let outcome: 'Swapped' | 'Created'
      if (matchingMain >= 0) {
        const nextSlots = [...slots]
        nextSlots[target] = slots[matchingMain]
        nextSlots[matchingMain] = slots[target]
        const durability = storage.state.inventoryDurability.map((value, index) =>
          index === target ? storage.state.inventoryDurability[matchingMain]
            : index === matchingMain ? storage.state.inventoryDurability[target] : value)
        nextStorage = yield* Schema.decodeUnknownEffect(PlayerStorageSnapshotSchema)({
          ...storage.state, inventory: { slots: nextSlots }, inventoryDurability: durability,
        })
        outcome = 'Swapped'
      } else {
        if (request.inventory.mode === 'survival') {
          return {
            _tag: 'Immediate',
            result: { requestId: request.requestId, action: 'PickBlock', success: false, failure: 'MissingItem' },
          } satisfies HotbarItemUsePlan
        }
        const nextSlots = [...slots]
        nextSlots[target] = pickedStack
        const displaced = slots[target]
        const emptyMain = slots.findIndex((stack, index) => isMainSlot(index) && stack === undefined)
        if (displaced !== undefined && emptyMain >= 0) nextSlots[emptyMain] = displaced
        const inserted = yield* Effect.fromResult(withInventory(storage.state, { slots: nextSlots }))
        nextStorage = displaced !== undefined && emptyMain >= 0
          ? yield* Schema.decodeUnknownEffect(PlayerStorageSnapshotSchema)({
              ...inserted,
              inventoryDurability: inserted.inventoryDurability.map((value, index) =>
                index === emptyMain ? storage.state.inventoryDurability[target] : value),
            })
          : inserted
        outcome = 'Created'
      }
      return {
        _tag: 'Commit',
        result: { requestId: request.requestId, action: 'PickBlock', success: true, outcome, selectedSlot: targetSelection },
        expectedRevision: storage.revision,
        changes: [{ ownerId: commit.playerStorageOwnerId, state: nextStorage }],
      } satisfies HotbarItemUsePlan
    }
    if (held === undefined) {
      return {
        _tag: 'Immediate',
        result: { requestId: request.requestId, action: 'DropSelectedItem', success: false, failure: 'EmptySlot' },
      } satisfies HotbarItemUsePlan
    }
    const [drops, player] = yield* Effect.all([
      commit.coordinator.snapshot(requiredOwner, DroppedItemOwnerSnapshotSchema),
      commit.coordinator.snapshot(commit.playerOwnerId, PlayerServiceSnapshotSchema),
    ])
    if (storage.revision !== drops.revision || storage.revision !== player.revision) {
      return yield* Effect.fail(new WorldRevisionConflict({
        expected: storage.revision,
        actual: drops.revision !== storage.revision ? drops.revision : player.revision,
      }))
    }
    operation = 'CandidateBuild'
    const count = request.amount === 'stack' ? held.count : StackCount(1)
    const removed = yield* Effect.fromResult(removeItemAt(storage.state.inventory, slotIndex, held.item, count))
    const nextStorage = yield* Effect.fromResult(withInventory(storage.state, removed.inventory))
    const direction = yield* Effect.fromResult(forwardVector(player.state.pose))
    const feet = player.state.pose.feetPosition
    const at = kernelPosition(PositionAxis(feet.x), PositionAxis(feet.y + THROWN_ITEM_ORIGIN_HEIGHT), PositionAxis(feet.z))
    const eligibleFromFrame = (yield* Ref.get(state.tickCount)) + THROWN_ITEM_PICKUP_DELAY_FRAMES
    const durability = yield* Schema.decodeUnknownEffect(Schema.NullOr(DurabilitySchema))(
      storage.state.inventoryDurability[slotIndex],
    )
    const metadata = yield* Effect.fromResult(droppedItemSpawnMetadataFromStack(held, durability))
    const appended = yield* Effect.fromResult(appendDroppedItemSpawns(drops.state, [{
      item: held.item, count, at, durability, eligibleFromFrame, ...metadata,
    }], storage.revision))
    const velocity = {
      x: direction.x * THROWN_ITEM_SPEED,
      y: direction.y * THROWN_ITEM_SPEED + THROWN_ITEM_UPWARD_SPEED,
      z: direction.z * THROWN_ITEM_SPEED,
    }
    const items = appended.items.map((drop, index) =>
      index < drops.state.items.length ? drop : { ...drop, velocity, dimension: feet.dimension })
    return {
      _tag: 'Commit',
      result: { requestId: request.requestId, action: 'DropSelectedItem', success: true, outcome: 'Dropped', count },
      expectedRevision: storage.revision,
      changes: [
        { ownerId: commit.playerStorageOwnerId, state: nextStorage },
        { ownerId: requiredOwner, state: { items } },
      ],
    } satisfies HotbarItemUsePlan
  }))
  if (Result.isFailure(planned)) {
    yield* recordGameplayStageFailure(state, {
      _tag: 'Failed', operation, subject: 'ItemUse', requestId: request.requestId, error: planned.failure,
    })
    return
  }
  const plan = planned.success
  if (plan._tag === 'Commit') {
    const committed = yield* Effect.result(commit.coordinator.commit({
      expectedRevision: plan.expectedRevision,
      expectedDimensions: [],
      changes: plan.changes,
    }))
    if (Result.isFailure(committed)) {
      yield* recordGameplayStageFailure(state, {
        _tag: 'Failed', operation: 'WorldCommit', subject: 'ItemUse', requestId: request.requestId, error: committed.failure,
      })
      yield* Ref.update(state.pendingItemUses, (pending) => [request, ...pending])
      return
    }
  }
  yield* Ref.update(state.itemUseResults, (results) => [...results, plan.result])
})

const processAnimalItemUse = (
  state: GameplayStageContext['state'],
  commit: GameplayStageContext['commit'],
  request: import('./registration-core.js').AnimalItemUseRequest,
): Effect.Effect<void> => Effect.gen(function* () {
  const respond = (outcome: import('./registration-core.js').AnimalItemUseResult['outcome']) =>
    Ref.update(state.itemUseResults, (results) => [...results, {
      action: request.action, requestId: request.requestId,
      success: outcome === 'Fed' || outcome === 'Sheared' || outcome === 'Milked', outcome,
    }])
  if (commit?.entitiesOwnerId === undefined || commit.playerStorageOwnerId === undefined ||
    (request.action === 'ShearAnimal' && commit.droppedItemsOwnerId === undefined)) {
    yield* respond('Unavailable')
    return
  }
  const attempted = yield* Effect.result(Effect.gen(function* () {
    const [entities, storage, player] = yield* Effect.all([
      commit.coordinator.snapshot(commit.entitiesOwnerId!, GameplayEntityRosterSchema),
      commit.coordinator.snapshot(commit.playerStorageOwnerId!, PlayerStorageSnapshotSchema),
      commit.coordinator.snapshot(commit.playerOwnerId, PlayerServiceSnapshotSchema),
    ])
    if (entities.revision !== storage.revision) {
      return yield* Effect.fail(new WorldRevisionConflict({ expected: entities.revision, actual: storage.revision }))
    }
    if (entities.revision !== player.revision) {
      return yield* Effect.fail(new WorldRevisionConflict({ expected: entities.revision, actual: player.revision }))
    }
    const target = entities.state.entities.find(({ id }) => id === request.target)
    if (target === undefined) return { outcome: 'InvalidTarget' as const }
    const pose = player.state.pose.feetPosition
    const { halfWidth, height } = entityBodyOf(target)
    const x = Math.max(0, Math.abs(pose.x - target.feetPosition.x) - halfWidth)
    const z = Math.max(0, Math.abs(pose.z - target.feetPosition.z) - halfWidth)
    const eye = pose.y + EYE_LEVEL_OFFSET
    const y = Math.max(target.feetPosition.y - eye, 0, eye - target.feetPosition.y - height)
    if (target.dimension !== pose.dimension || Math.hypot(x, y, z) > DEFAULT_MELEE_REACH) {
      return { outcome: 'InvalidTarget' as const }
    }
    const slot = request.inventory.slotIndex
    const item = storage.state.inventory.slots[slot]?.item
    const interaction = planAnimalInteraction(target, request.action, item)
    if (!('entity' in interaction)) return interaction
    let nextStorage = storage.state
    if (interaction.outcome === 'Milked') {
      const removed = yield* Effect.fromResult(removeItemAt(nextStorage.inventory, slot, 'bucket', 1))
      const added = yield* Effect.fromResult(addInventoryItem(removed.inventory, 'milk_bucket', 1))
      if (added.leftover > 0) return { outcome: 'InventoryFull' as const }
      nextStorage = yield* Effect.fromResult(withInventory(nextStorage, added.inventory))
    } else if (request.inventory.mode === 'survival') {
      if (interaction.outcome === 'Fed') {
        const removed = yield* Effect.fromResult(removeItemAt(nextStorage.inventory, slot, item!, 1))
        nextStorage = yield* Effect.fromResult(withInventory(nextStorage, removed.inventory))
      } else {
        const damaged = damagePlayerStorageAt(nextStorage, { _tag: 'Inventory', slotIndex: slot }, 1)
        nextStorage = damaged.storage
      }
    }
    const changes: ReplicatedOwnerCandidate[] = [
      { ownerId: commit.entitiesOwnerId!, state: { ...entities.state, entities: entities.state.entities.map((entity) =>
        entity.id === target.id ? interaction.entity : entity) } },
      { ownerId: commit.playerStorageOwnerId!, state: nextStorage },
    ]
    let nextSeed: number | undefined
    if (interaction.outcome === 'Sheared') {
      const drops = yield* commit.coordinator.snapshot(commit.droppedItemsOwnerId!, DroppedItemOwnerSnapshotSchema)
      if (drops.revision !== entities.revision) {
        return yield* Effect.fail(new WorldRevisionConflict({ expected: entities.revision, actual: drops.revision }))
      }
      const draw = yield* Effect.fromResult(nextRoll(yield* Ref.get(state.rollSeed)))
      nextSeed = draw.seed
      const items = yield* Effect.fromResult(appendDroppedItemSpawns(drops.state, [{
        item: 'wool', count: StackCount(1 + Math.floor(draw.roll * 3)), at: target.feetPosition,
        dimension: target.dimension, eligibleFromFrame: (yield* Ref.get(state.tickCount)) + DROPPED_ITEM_PICKUP_DELAY_TICKS,
      }], entities.revision))
      changes.push({ ownerId: commit.droppedItemsOwnerId!, state: items })
    }
    yield* commit.coordinator.commit({ expectedRevision: entities.revision, expectedDimensions: [], changes })
    if (nextSeed !== undefined) yield* Ref.set(state.rollSeed, nextSeed)
    return { outcome: interaction.outcome }
  }))
  if (Result.isFailure(attempted)) {
    yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'WorldCommit', subject: 'ItemUse',
      requestId: request.requestId, error: attempted.failure })
    yield* Ref.update(state.pendingItemUses, (pending) => [request, ...pending])
    return
  }
  yield* respond(attempted.success.outcome)
})

export const makeInteractionsStage = (context: GameplayStageContext): StageRegistration => {
  const { state, store, commit } = context
  const enchantmentTableMailbox = enchantmentTableMailboxFor(state)
  const enchantmentTableService = enchantmentTableServices.get(state)
  const cropGrowthRates = makeCropGrowthRates(store)
  const runSaplingGrowthTick = makeSaplingGrowthTick(state, store, context.blockStateWorld)
  let reportedMissingMapOwner = false
  const lastExplored: { value: ExploredMapPixel | undefined } = { value: undefined }
  const missingMapOwner = () => Effect.gen(function* () {
    if (reportedMissingMapOwner) return
    reportedMissingMapOwner = true
    yield* recordGameplayUnsupportedOperation(state, { _tag: 'Unsupported', action: 'ExploreMap', reason: 'OwnerRegistrationUnavailable' })
  })
  return {
    id: GAMEPLAY_STAGE_IDS.interactions,
    after: [UPSTREAM_STAGE_IDS.simPhysics],
    // BREAKS ARE SERVICED BEFORE PLACEMENTS, and the order is a decision. A
    // player who breaks a cell and places into it in the same frame gets the
    // sequence they asked for; the other order silently drops the placement,
    // because `place-block` would read the cell as occupied by a block that is
    // about to stop existing. It is the same argument that puts `entities`
    // after `interactions` one stage down.
    run: (dt) =>
      Effect.gen(function* () {
        const useInputs = yield* Ref.getAndSet(state.pendingUseHeld, [])
        const vitalsSnapshot = yield* Effect.result(state.survivalHunger.snapshot)
        if (Result.isFailure(vitalsSnapshot)) {
          yield* processSpyglassUse(state, undefined, true, useInputs)
          yield* processShieldUse(state, commit, true, useInputs)
          yield* recordGameplayStageFailure(state, {
            _tag: 'Failed',
            operation: 'OwnerSnapshot',
            subject: 'Vitals',
            error: vitalsSnapshot.failure,
          })
          return
        }
        const playerDead = vitalsSnapshot.success.vitals.healthPoints <= 0
        const spyglassStorageFailed = yield* processSpyglassUse(state, commit, playerDead, useInputs)
        yield* processShieldUse(state, commit, playerDead, useInputs)
        yield* processEnchantmentTableRequests(
          state,
          enchantmentTableMailbox,
          store,
          commit,
          enchantmentTableService,
          playerDead,
        )
        const playerState = yield* gameplayPlayerStateForStage(state, commit)
        if (!playerDead && !spyglassStorageFailed) yield* exploreHeldMap(state, commit, playerState, missingMapOwner, lastExplored)
        const portalTravel = commit !== undefined && playerState !== undefined
          ? { commit, playerState }
          : undefined
        if (commit !== undefined && playerState === undefined) {
          const placements = yield* Ref.getAndSet<ReadonlyArray<PlacementRequest | BlockPlacementCommand>>(
            state.pendingPlacements,
            [],
          )
          const blockUses = yield* Ref.getAndSet<ReadonlyArray<BlockUseRequest>>(
            state.pendingBlockUses,
            [],
          )
          const disturbed: Array<BlockPositionKey> = []
          for (const request of placements) {
            yield* processPlacement(state, commit, context.blockStateWorld, store, playerState, playerDead, request, disturbed)
          }
          const blockUseResults: Array<BlockUseResult> = []
          for (const request of blockUses) {
            if (playerDead) {
              blockUseResults.push({
                requestId: request.requestId,
                success: false,
                outcome: 'PlayerDead',
              })
              continue
            }
            // requestBlockUse is the only producer of pendingBlockUses and builds every
            // key with blockPositionKeyOf, so the key always parses.
            const position = Result.getOrThrow(blockPositionForKey(request.positionKey))
            const outcome = resolveBlockUse(position, yield* store.getBlock(position))
            blockUseResults.push(isBlockStateUse(outcome)
              ? {
                  requestId: request.requestId,
                  success: false,
                  outcome: 'PlayerStateUnavailable',
                }
              : {
                  requestId: request.requestId,
                  success: isSuccessfulBlockUse(outcome),
                  outcome,
                })
          }
          if (blockUseResults.length > 0) {
            yield* Ref.update(state.blockUseResults, (items) => [...items, ...blockUseResults])
          }
          return
        }

        yield* advanceCropLifecycle(
          state, commit, context.blockStateWorld, cropGrowthRates, playerState?.pose.feetPosition.dimension, dt,
        )
        if (playerState !== undefined) {
          yield* runSaplingGrowthTick(playerState.pose.feetPosition.dimension, dt)
        }

        // Advance portal dwell on idle frames, before the early return below.
        if (portalTravel !== undefined) {
          yield* stepPortalTravel(
            state,
            store,
            portalTravel.playerState,
            portalTravel.commit,
            dt,
          )
        }
        yield* stepStatusEffects(state, commit, dt)
        yield* advanceBlockMiningAttempt(state, commit, store, dt, playerDead)

        // `getAndSet` rather than get-then-set: whoever fills the inboxes is not
        // this fiber, and a request that arrived between the two steps would be
        // dropped without a trace (DN-GP-10). Both are drained UP FRONT, so a
        // placement queued while the breaks are being serviced waits for the
        // next frame rather than being serviced out of order.
        const breakRequestQueue = breakRequestQueueFor(state)
        const { breaks, snapshots } = yield* breakRequestQueue.mutex.withPermits(1)(
          Effect.uninterruptible(
            Effect.gen(function* () {
              const drainedBreaks = yield* Ref.getAndSet<ReadonlyArray<BlockPositionKey>>(
                state.pendingBreaks,
                [],
              )
              const requests = yield* Ref.modify(breakRequestQueue.state, (pending) => [
                pending.requests,
                { ...pending, requests: [] },
              ])
              const requestSnapshots = new Map<number, PendingBlockBreakRequest>()
              for (const request of requests) {
                if (drainedBreaks[request.publicQueueIndex] === request.positionKey) {
                  requestSnapshots.set(request.publicQueueIndex, request)
                }
              }
              return { breaks: drainedBreaks, snapshots: requestSnapshots }
            }),
          ),
        )
        const placements = yield* Ref.getAndSet<ReadonlyArray<PlacementRequest>>(
          state.pendingPlacements,
          [],
        )
        const blockUses = yield* Ref.getAndSet<ReadonlyArray<BlockUseRequest>>(
          state.pendingBlockUses,
          [],
        )
        const itemUses = yield* Ref.getAndSet<ReadonlyArray<ItemUseRequest>>(
          state.pendingItemUses,
          [],
        )
        const requeueItemUsesFrom = (start: number) =>
          Ref.update(state.pendingItemUses, (pending) => [...itemUses.slice(start), ...pending])
        const requeueItemUse = (request: ItemUseRequest) =>
          Ref.update(state.pendingItemUses, (pending) => [request, ...pending])
        const bowShots = yield* Ref.getAndSet<ReadonlyArray<BowShotRequest>>(
          state.pendingBowShots,
          [],
        )
        const meleeAttacks = yield* Ref.getAndSet<ReadonlyArray<MeleeAttackRequest>>(
          state.pendingMeleeAttacks,
          [],
        )
        const pearlThrows = yield* Ref.getAndSet<ReadonlyArray<EnderPearlThrowRequest>>(
          state.pendingPearlThrows,
          [],
        )
        const villagerTrades = yield* Ref.getAndSet<ReadonlyArray<VillagerTradeRequest>>(
          state.pendingVillagerTrades,
          [],
        )
        if (
          breaks.length === 0 &&
          placements.length === 0 &&
          blockUses.length === 0 &&
          itemUses.length === 0 &&
          bowShots.length === 0 &&
          meleeAttacks.length === 0 &&
          pearlThrows.length === 0 &&
          villagerTrades.length === 0
        ) {
          return
        }

        const used: Array<IgnitionItemType> = []
        const blockUseResults: Array<BlockUseResult> = []
        const itemUseResults: Array<ItemUseResult> = []
        const disturbed: Array<BlockPositionKey> = []

        villagerTradeRequests: for (const [index, request] of villagerTrades.entries()) {
          if (playerDead) {
            yield* Ref.update(state.villagerTradeResults, (results) => [
              ...results,
              { ...request, _tag: 'Rejected' as const, reason: 'PlayerDead' as const },
            ])
            continue
          }
          if (commit === undefined) {
            yield* recordGameplayUnsupportedOperation(state, {
              _tag: 'Unsupported',
              action: 'VillagerTrade',
              requestId: request.requestId,
              reason: 'WorldCommitCoordinatorUnavailable',
            })
            continue
          }
          const tradesOwnerId = commit.villagerTradesOwnerId
          if (tradesOwnerId === undefined) {
            yield* recordGameplayUnsupportedOperation(state, {
              _tag: 'Unsupported',
              action: 'VillagerTrade',
              requestId: request.requestId,
              reason: 'OwnerRegistrationUnavailable',
            })
            continue
          }
          const storageSnapshot = yield* Effect.result(commit.coordinator.snapshot(
            commit.playerStorageOwnerId,
            PlayerStorageSnapshotSchema,
          ))
          if (Result.isFailure(storageSnapshot)) {
            yield* recordGameplayStageFailure(state, {
              _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse', error: storageSnapshot.failure,
            })
            continue
          }
          const tradesSnapshot = yield* Effect.result(commit.coordinator.snapshot(
            tradesOwnerId,
            GameplayVillagerTradeSnapshotSchema,
          ))
          if (Result.isFailure(tradesSnapshot)) {
            yield* recordGameplayStageFailure(state, {
              _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse', error: tradesSnapshot.failure,
            })
            continue
          }
          if (storageSnapshot.success.revision !== tradesSnapshot.success.revision) {
            yield* recordGameplayStageFailure(state, {
              _tag: 'Failed',
              operation: 'OwnerSnapshot',
              subject: 'ItemUse',
              error: new WorldRevisionConflict({
                expected: storageSnapshot.success.revision,
                actual: tradesSnapshot.success.revision,
              }),
            })
            yield* Ref.update(state.pendingVillagerTrades, (pending) => [
              ...villagerTrades.slice(index),
              ...pending,
            ])
            break villagerTradeRequests
          }
          const villager = tradesSnapshot.success.state.villagers.find((entry) => entry.id === request.villagerId)
          const offer = villager?.offers.find((entry) => entry.id === request.offerId)
          const reject = (reason: 'UnknownOffer' | 'OutOfStock' | 'InsufficientItems' | 'InventoryFull') =>
            Ref.update(state.villagerTradeResults, (results) => [
              ...results,
              { ...request, _tag: 'Rejected' as const, reason },
            ])
          if (offer === undefined) {
            yield* reject('UnknownOffer')
            continue
          }
          const candidateTrades = useVillagerOffer(tradesSnapshot.success.state, request.villagerId, request.offerId)
          if (candidateTrades === undefined) {
            yield* reject('OutOfStock')
            continue
          }
          const removed = Result.getOrUndefined(removeInventoryItem(
            storageSnapshot.success.state.inventory,
            offer.input.item,
            offer.input.count,
          ))
          if (removed === undefined || removed.removed !== offer.input.count) {
            yield* reject('InsufficientItems')
            continue
          }
          const added = Result.getOrThrow(addInventoryItem(
            removed.inventory,
            offer.output.item,
            offer.output.count,
          ))
          if (added.leftover > 0) {
            yield* reject('InventoryFull')
            continue
          }
          const candidateStorage = Result.getOrThrow(withInventory(
            storageSnapshot.success.state,
            added.inventory,
          ))
          const committed = yield* Effect.result(commit.coordinator.commit({
            expectedRevision: storageSnapshot.success.revision,
            expectedDimensions: [],
            changes: [
              { ownerId: commit.playerStorageOwnerId, state: candidateStorage },
              { ownerId: tradesOwnerId, state: candidateTrades },
            ],
          }))
          if (Result.isFailure(committed)) {
            yield* recordGameplayStageFailure(state, {
              _tag: 'Failed', operation: 'WorldCommit', subject: 'ItemUse', error: committed.failure,
            })
            yield* Ref.update(state.pendingVillagerTrades, (pending) => [
              ...villagerTrades.slice(index),
              ...pending,
            ])
            break villagerTradeRequests
          }
          yield* Ref.update(state.villagerTradeResults, (results) => [
            ...results,
            { ...request, _tag: 'Traded' as const },
          ])
        }

        // Legacy key-only requests have no completion-time snapshot, so they
        // retain the old batch-level fallback. Requests made through the public
        // helper use the context captured when mining completed.
        const plannedDropsForBrokenBlock = (
          seed: number,
          yielded: BlockId,
          tool: BlockLootContext,
          breakPosition: BlockPosition,
        ): Readonly<{ seed: number; drops: ReadonlyArray<DroppedItemSpawn> }> => {
          // The frame seed and loot-roll count are internal validated values.
          const batch = Result.getOrThrow(drawRolls(seed, BLOCK_LOOT_ROLLS))
          // planBreakBlock already validated this id against the same immutable registry.
          const loot = Result.getOrThrow(blockLoot(yielded, tool, batch.rolls))
          return {
            seed: batch.seed,
            drops: loot.map((item) => ({
              ...item,
              at: blockCentre(breakPosition),
            })),
          }
        }

        const batchHeldTool = yield* Ref.get(state.heldTool)
        for (const [index, positionKey] of breaks.entries()) {
          const request = snapshots.get(index)
          const tool = request !== undefined && request.lootContext !== undefined
            ? request.lootContext
            : batchHeldTool
          const invalidLootContext = invalidBlockLootContextReason(tool)
          if (invalidLootContext !== undefined) {
            yield* recordGameplayRequestFault(
              state,
              'Mining',
              request === undefined ? positionKey : String(request.requestId),
              invalidLootContext,
            )
            continue
          }
          if (playerDead) continue
          const breakPosition = yield* blockPositionForRequest(
            state, positionKey, 'Mining', request === undefined ? undefined : String(request.requestId),
          )
          if (breakPosition === undefined) continue
          if (commit === undefined) {
            yield* recordGameplayUnsupportedOperation(state, {
              _tag: 'Unsupported',
              action: 'MineBlock',
              ...(request === undefined ? {} : { requestId: String(request.requestId) }),
              reason: 'WorldCommitCoordinatorUnavailable',
            })
            continue
          }
          const activePlayerState = Option.getOrThrow(Option.fromNullishOr(playerState))
          const miningDimension = request?.dimension ?? activePlayerState.pose.feetPosition.dimension
          {
            const statePort = context.blockStateWorld?.forDimension(miningDimension)
            const plan = yield* planBreakBlock(breakPosition, {
              ...(statePort === undefined ? {} : { readBlockState: statePort.read }),
              coordinator: commit.coordinator,
              dimension: miningDimension,
              ownerId: commit.playerStorageOwnerId,
              toolLocation: request?.toolLocation,
            })
            if (plan._tag === 'PlannedCascade') {
              const toolLocation = request?.toolLocation
              const heldStack = toolLocation?._tag === 'Inventory'
                ? plan.ownerSnapshot.state.inventory.slots[toolLocation.slotIndex]
                : undefined
              const heldEnchantments: EnchantmentSource = heldStack?.components?.enchantments ?? []
              const lootContext = toolLocation === undefined
                ? tool
                : {
                    ...miningLootContextForItem(heldStack?.item ?? null),
                    fortuneLevel: enchantmentLevel(heldEnchantments, 'fortune'),
                    silkTouch: silkTouchEnabled(heldEnchantments),
                  }
              const seed = yield* Ref.get(state.rollSeed)
              const unbreaking = toolLocation === undefined
                ? 0
                : enchantmentLevel(heldEnchantments, 'unbreaking')
              // The internal frame seed and fixed one-roll batch are valid roll inputs.
              const wearRolls = unbreaking > 0 ? Result.getOrThrow(drawRolls(seed, 1)) : undefined
              const wear = toolLocation === undefined
                ? 0
                : durabilityWearWithEnchantments(
                    1,
                    heldEnchantments,
                    wearRolls?.rolls ?? [],
                    'tool',
                  )
              const candidateStorage = toolLocation === undefined || wear === 0
                ? plan.ownerSnapshot.state
                : damagePlayerStorageAt(plan.ownerSnapshot.state, toolLocation, wear).storage
              const lootSeed = wearRolls?.seed ?? seed
              const plannedLoot = plannedDropsForBrokenBlock(lootSeed, plan.yielded, lootContext, breakPosition)
              const drops = plannedLoot.drops
              let changes: Array<ReplicatedOwnerCandidate> = [
                { ownerId: commit.playerStorageOwnerId, state: candidateStorage },
              ]
              if (drops.length > 0) {
                const droppedItemsOwnerId = commit.droppedItemsOwnerId
                if (droppedItemsOwnerId === undefined) {
                  yield* recordGameplayUnsupportedOperation(state, {
                    _tag: 'Unsupported',
                    action: 'MineBlock',
                    ...(request === undefined ? {} : { requestId: String(request.requestId) }),
                    reason: 'OwnerRegistrationUnavailable',
                  })
                  continue
                }
                const droppedSnapshotResult = yield* Effect.result(commit.coordinator.snapshot(
                  droppedItemsOwnerId,
                  DroppedItemOwnerSnapshotSchema,
                ))
                if (Result.isFailure(droppedSnapshotResult)) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'OwnerSnapshot',
                    subject: 'Mining',
                    error: droppedSnapshotResult.failure,
                  })
                  continue
                }
                const droppedSnapshot = droppedSnapshotResult.success
                const eligibleFromFrame = (yield* Ref.get(state.tickCount)) + DROPPED_ITEM_PICKUP_DELAY_TICKS
                const droppedItems = appendDroppedItemSpawns(
                  droppedSnapshot.state,
                  drops.map((item) => ({ ...item, dimension: miningDimension, eligibleFromFrame })),
                  plan.request.expectedRevision,
                )
                if (Result.isFailure(droppedItems)) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'CandidateBuild',
                    subject: 'Mining',
                    error: droppedItems.failure,
                  })
                  continue
                }
                changes = [
                  ...changes,
                  {
                    ownerId: droppedItemsOwnerId,
                    state: droppedItems.success,
                  },
                ]
              }

              const committed = yield* Effect.result(
                commit.coordinator.commit({ ...plan.request, changes }),
              )
              if (Result.isFailure(committed)) {
                yield* recordGameplayStageFailure(state, {
                  _tag: 'Failed',
                  operation: 'WorldCommit',
                  subject: 'Mining',
                  error: committed.failure,
                })
                if (request === undefined) {
                  yield* requestBlockBreak(state, breakPosition, tool, {
                    dimension: miningDimension,
                    toolLocation: undefined,
                  })
                } else {
                  yield* requeueBlockBreak(state, request)
                }
                continue
              }
              const settlement = yield* Effect.result(settleNetherPortals(commit.coordinator, commit.playerStorageOwnerId, state.portalCandidates, miningDimension, plan.removed))
              if (Result.isFailure(settlement)) yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'WorldCommit', subject: 'Mining', error: settlement.failure })
              yield* Ref.set(state.rollSeed, plannedLoot.seed)
              // planBreakBlock already validated this id against the same immutable registry.
              const yieldedType = Result.getOrThrow(blockTypeOfId(plan.yielded))
              if (yieldedType === 'oak_stairs' || yieldedType === 'purpur_stairs') {
                yield* requestBlockStateRule(state, miningDimension, {
                  requestId: `${request?.requestId ?? positionKey}:refresh-stair-shapes`,
                  position: breakPosition,
                  operation: { _tag: 'RefreshStairShapes' },
                })
              }
              for (const removed of plan.removed) {
                disturbed.push(blockPositionKeyOf(removed))
              }
            } else {
              if (plan.failure._tag === 'WorldDataFault') {
                yield* recordGameplayEntityWorldDataFault(state, 'Mining', plan.failure.failure)
              } else {
                yield* recordGameplayStageFailure(state, {
                  _tag: 'Failed',
                  operation: 'CandidateBuild',
                  subject: 'Mining',
                  error: plan.failure,
                })
              }
              if (plan.failure._tag === 'ObservationChanged' || plan.failure._tag === 'WorldDataFault') {
                if (request === undefined) {
                  yield* requestBlockBreak(state, breakPosition, tool, {
                    dimension: miningDimension,
                    toolLocation: undefined,
                  })
                } else {
                  yield* requeueBlockBreak(state, request)
                }
              }
            }
            continue
          }
        }

        for (const request of blockUses) {
          if (playerDead) {
            blockUseResults.push({
              requestId: request.requestId,
              success: false,
              outcome: 'PlayerDead',
            })
            continue
          }
          const position = yield* blockPositionForRequest(state, request.positionKey, 'BlockUse', request.requestId)
          if (position === undefined) continue
          const outcome = resolveBlockUse(position, yield* store.getBlock(position))
          if (isBlockStateUse(outcome)) {
            const dimension = playerState?.pose.feetPosition.dimension
            if (dimension === undefined) {
              blockUseResults.push({
                requestId: request.requestId,
                success: false,
                outcome: 'PlayerStateUnavailable',
              })
              continue
            }
            yield* requestBlockStateRule(state, dimension, {
              requestId: request.requestId,
              position,
              operation: { _tag: outcome._tag },
            })
            continue
          }
          blockUseResults.push({
            requestId: request.requestId,
            success: isSuccessfulBlockUse(outcome),
            outcome,
          })
        }

        for (const request of placements) {
          yield* processPlacement(state, commit, context.blockStateWorld, store, playerState, playerDead, request, disturbed)
        }

        // ITEM USES ARE SERVICED LAST, after breaks and placements, and the
        // order is the same decision the break-before-place one is: a player who
        // builds the last block of an obsidian frame and lights it in the same
        // frame gets the sequence they asked for. The other order asks
        // `detectNetherPortal` about a ring that is one block short.
        itemUseRequests: for (const [itemUseIndex, request] of itemUses.entries()) {
          if (
            'action' in request &&
            request.action === 'HarvestPotato' &&
            (!Number.isFinite(request.roll) || request.roll < 0 || request.roll >= 1)
          ) {
            yield* recordGameplayRequestFault(state, 'ItemUse', request.requestId, 'InvalidCropRoll')
            continue itemUseRequests
          }
          if (playerDead && (!('action' in request) || request.action !== 'AdvanceFurnace')) {
            itemUseResults.push({
              requestId: request.requestId,
              success: false,
              outcome: 'PlayerDead',
            })
            continue
          }
          if ('action' in request && request.action === 'UseEmptyMap') {
            const mapContext = commit === undefined ? undefined : { context: commit, player: Option.getOrThrow(Option.fromNullishOr(playerState)) }
            yield* processEmptyMapUse(state, mapContext, request)
            continue
          }
          if ('action' in request && (request.action === 'FeedAnimal' || request.action === 'ShearAnimal' || request.action === 'MilkAnimal')) {
            yield* processAnimalItemUse(state, commit, request)
            continue
          }
          if ('action' in request && (request.action === 'DropSelectedItem' || request.action === 'PickBlock')) {
            yield* processHotbarItemUse(state, commit, request)
            continue
          }
          if ('action' in request) {
            itemUseAction: {
              if (request.action === 'ApplyBoneMeal') {
                if (commit === undefined || commit.cropOwnerId === undefined) {
                  yield* recordGameplayUnsupportedOperation(state, {
                    _tag: 'Unsupported',
                    action: 'ApplyBoneMeal',
                    requestId: request.requestId,
                    reason: commit === undefined
                      ? 'WorldCommitCoordinatorUnavailable'
                      : 'OwnerRegistrationUnavailable',
                  })
                  break itemUseAction
                }
                const position = yield* blockPositionForRequest(state, request.positionKey, 'ItemUse', request.requestId)
                if (position === undefined) break itemUseAction
                const activePlayerState = Option.getOrThrow(Option.fromNullishOr(playerState))
                const dimension = activePlayerState.pose.feetPosition.dimension
                const observed = yield* Effect.result(commit.coordinator.observe(
                  commit.playerStorageOwnerId,
                  PlayerStorageSnapshotSchema,
                  [{ dimension, position }],
                ))
                if (Result.isFailure(observed)) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'OwnerSnapshot',
                    subject: 'ItemUse',
                    error: observed.failure,
                  })
                  break itemUseAction
                }
                const blockRead = yield* itemUseBlockTypeAt(state, position, observed.success.blocks[0])
                if (blockRead._tag === 'ChunkNotLoaded') {
                  yield* requeueItemUse(request)
                  continue itemUseRequests
                }
                if (blockRead._tag === 'Failure') {
                  itemUseResults.push({
                    action: request.action,
                    requestId: request.requestId,
                    heldItem: request.heldItem,
                    success: false,
                    consumedCount: 0,
                    outcome: blockRead.failure,
                  })
                  break itemUseAction
                }
                if (blockRead.blockType === 'sapling' || blockRead.blockType === 'grass_block') {
                  const candidate = candidateForPlayerStorageItemUse(
                    commit.playerStorageOwnerId,
                    observed.success.state,
                    request.heldItem,
                    'consume',
                  )
                  const outcome: BoneMealOutcome = candidate === undefined
                    ? { _tag: 'noGrowth', at: position, block: blockRead.blockType }
                    : yield* boneMealPlant(
                        state, context.blockStateWorld, dimension, request.requestId, position, blockRead.blockType,
                        candidate, observed.success.revision,
                      )
                  const success = outcome._tag === 'applied'
                  itemUseResults.push({
                    action: request.action,
                    requestId: request.requestId,
                    heldItem: request.heldItem,
                    success,
                    consumedCount: success ? 1 : 0,
                    outcome,
                  })
                  break itemUseAction
                }
                const outcome = yield* applyBoneMeal(
                  () => Effect.succeed(blockRead.blockType),
                  position,
                )
                if (outcome._tag !== 'applied') {
                  itemUseResults.push({
                    action: request.action,
                    requestId: request.requestId,
                    heldItem: request.heldItem,
                    success: false,
                    consumedCount: 0,
                    outcome,
                  })
                  break itemUseAction
                }
                const cropSnapshot = yield* Effect.result(commit.coordinator.snapshot(
                  commit.cropOwnerId,
                  CropSnapshotSchema,
                ))
                if (Result.isFailure(cropSnapshot)) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'OwnerSnapshot',
                    subject: 'ItemUse',
                    error: cropSnapshot.failure,
                  })
                  break itemUseAction
                }
                if (cropSnapshot.success.revision !== observed.success.revision) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'OwnerSnapshot',
                    subject: 'ItemUse',
                    error: new WorldRevisionConflict({
                      expected: observed.success.revision,
                      actual: cropSnapshot.success.revision,
                    }),
                  })
                  yield* requeueItemUsesFrom(itemUseIndex)
                  break itemUseRequests
                }
                const publishBoneMealResult = (
                  success: boolean,
                  boneMealOutcome: BoneMealOutcome,
                ) => itemUseResults.push({
                  action: request.action,
                  requestId: request.requestId,
                  heldItem: request.heldItem,
                  success,
                  consumedCount: success ? 1 : 0,
                  outcome: boneMealOutcome,
                })
                const crop = cropAt(cropSnapshot.success.state, dimension, position)
                if (crop === undefined || crop.crop !== blockRead.blockType) {
                  publishBoneMealResult(false, {
                    _tag: 'cropOwnerMismatch', at: position, block: blockRead.blockType, registeredCrop: crop?.crop,
                  })
                  break itemUseAction
                }
                if (isMatureCrop(crop)) {
                  publishBoneMealResult(false, { _tag: 'mature', at: position })
                  break itemUseAction
                }
                const candidate = candidateForPlayerStorageItemUse(
                  commit.playerStorageOwnerId,
                  observed.success.state,
                  request.heldItem,
                  'consume',
                )
                if (candidate === undefined) {
                  publishBoneMealResult(false, outcome)
                  break itemUseAction
                }
                const grown = advanceCropByBoneMeal(crop)
                const changes = [candidate, cropCandidate(
                  commit.cropOwnerId,
                  cropSnapshot.success.state.crops.map((current) => current === crop ? grown : current),
                )]
                // The first age write carries the owner changes; growth that moves no age commits them alone.
                let ownerWritePending = true
                yield* projectCropAge(state, context.blockStateWorld, grown, () => {
                  ownerWritePending = false
                }, changes, observed.success.revision)
                if (ownerWritePending) {
                  const committed = yield* Effect.result(commit.coordinator.commit({
                    expectedRevision: observed.success.revision,
                    expectedDimensions: [],
                    changes,
                  }))
                  if (Result.isFailure(committed)) {
                    yield* recordGameplayStageFailure(state, {
                      _tag: 'Failed',
                      operation: 'WorldCommit',
                      subject: 'ItemUse',
                      error: committed.failure,
                    })
                    yield* requeueItemUsesFrom(itemUseIndex)
                    break itemUseRequests
                  }
                }
                publishBoneMealResult(true, outcome)
              }
              else if (request.action === 'TillSoil') {
                const ground = yield* blockPositionForRequest(state, request.positionKey, 'ItemUse', request.requestId)
                if (ground === undefined) break itemUseAction
                const aboveResult = cellAbove(ground)
                if (Result.isFailure(aboveResult)) {
                  yield* recordGameplayRequestFault(state, 'ItemUse', request.requestId, 'NeighbourPositionOverflow')
                  break itemUseAction
                }
                const above = aboveResult.success
                if (commit === undefined) {
                  yield* recordGameplayUnsupportedOperation(state, {
                    _tag: 'Unsupported',
                    action: 'TillSoil',
                    requestId: request.requestId,
                    reason: 'WorldCommitCoordinatorUnavailable',
                  })
                  break itemUseAction
                }
                const activePlayerState = Option.getOrThrow(Option.fromNullishOr(playerState))
                const dimension = activePlayerState.pose.feetPosition.dimension
                const observed = yield* Effect.result(commit.coordinator.observe(
                  commit.playerStorageOwnerId,
                  PlayerStorageSnapshotSchema,
                  [{ dimension, position: ground }, { dimension, position: above }],
                ))
                if (Result.isFailure(observed)) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'OwnerSnapshot',
                    subject: 'ItemUse',
                    error: observed.failure,
                  })
                  break itemUseAction
                }
                const groundRead = yield* itemUseBlockTypeAt(state, ground, observed.success.blocks[0])
                const aboveRead = yield* itemUseBlockTypeAt(state, above, observed.success.blocks[1])
                if (groundRead._tag === 'ChunkNotLoaded') {
                  yield* requeueItemUse(request)
                  continue itemUseRequests
                }
                if (groundRead._tag === 'Failure') {
                  itemUseResults.push({
                    action: request.action,
                    requestId: request.requestId,
                    heldItem: request.heldItem,
                    success: false,
                    durabilityDamage: 0,
                    outcome: groundRead.failure,
                  })
                  break itemUseAction
                }
                if (aboveRead._tag === 'ChunkNotLoaded') {
                  yield* requeueItemUse(request)
                  continue itemUseRequests
                }
                if (aboveRead._tag === 'Failure') {
                  itemUseResults.push({
                    action: request.action,
                    requestId: request.requestId,
                    heldItem: request.heldItem,
                    success: false,
                    durabilityDamage: 0,
                    outcome: aboveRead.failure,
                  })
                  break itemUseAction
                }
                const groundBlock = groundRead.blockType
                const aboveBlock = aboveRead.blockType
                const candidate = candidateForPlayerStorageItemUse(
                  commit.playerStorageOwnerId,
                  observed.success.state,
                  request.heldItem,
                  'damage',
                )
                const outcome = tillingVerdict(
                  { tills: candidate !== undefined },
                  ground,
                  groundBlock,
                  aboveBlock,
                )
                const success = outcome._tag === 'tilled' && candidate !== undefined
                if (outcome._tag === 'tilled' && candidate !== undefined) {
                  const candidateChange = candidate
                  const committed = yield* Effect.result(Effect.gen(function* () {
                    const expectedDimensionRevision = yield* commit.coordinator.dimensionRevision(dimension)
                    const farmland = Option.getOrThrow(blockIdOf(TILLED_BLOCK))
                    const blockWrite = yield* Schema.decodeUnknownEffect(WorldWriteBatchSchema)({
                      world: observed.success.world,
                      expectedWorldRevision: observed.success.revision,
                      dimension,
                      expectedDimensionRevision,
                      edits: [{ position: ground, block: farmland }],
                    })
                    return yield* commit.coordinator.commit({
                      expectedRevision: observed.success.revision,
                      expectedDimensions: [{ dimension, expectedRevision: expectedDimensionRevision }],
                      changes: [candidateChange],
                      blockWrite,
                    })
                  }))
                  if (Result.isFailure(committed)) {
                    yield* recordGameplayStageFailure(state, {
                      _tag: 'Failed',
                      operation: 'WorldCommit',
                      subject: 'ItemUse',
                      error: committed.failure,
                    })
                    yield* requeueItemUsesFrom(itemUseIndex)
                    break itemUseRequests
                  }
                  disturbed.push(request.positionKey)
                }
                itemUseResults.push({
                  action: request.action,
                  requestId: request.requestId,
                  heldItem: request.heldItem,
                  success,
                  durabilityDamage: success ? 1 : 0,
                  outcome,
                })
                break itemUseAction
              }
              else if (request.action === 'PlantPotato' || request.action === 'PlantCrop') {
                const soil = yield* blockPositionForRequest(state, request.positionKey, 'ItemUse', request.requestId)
                if (soil === undefined) break itemUseAction
                const publishPlantResult = (
                  success: boolean,
                  consumedCount: 0 | 1,
                  outcome: PlantOutcome | GameplayStageItemUseWorldFailure | ItemUseWorldReadRefusal,
                ) => {
                  const result = { requestId: request.requestId, success, consumedCount, outcome }
                  itemUseResults.push(request.action === 'PlantPotato'
                    ? { ...result, action: 'PlantPotato', heldItem: 'potato' }
                    : { ...result, action: 'PlantCrop', heldItem: request.heldItem })
                }
                const above = Result.getOrUndefined(cropCellAbove(soil))
                if (commit === undefined || commit.cropOwnerId === undefined) {
                  yield* recordGameplayUnsupportedOperation(state, {
                    _tag: 'Unsupported',
                    action: request.action,
                    requestId: request.requestId,
                    reason: commit === undefined
                      ? 'WorldCommitCoordinatorUnavailable'
                      : 'OwnerRegistrationUnavailable',
                  })
                  break itemUseAction
                }
                if (above === undefined) {
                  publishPlantResult(false, 0, { _tag: 'invalidPosition' })
                  break itemUseAction
                }
                const activePlayerState = Option.getOrThrow(Option.fromNullishOr(playerState))
                const dimension = activePlayerState.pose.feetPosition.dimension
                const observed = yield* Effect.result(commit.coordinator.observe(
                  commit.playerStorageOwnerId,
                  PlayerStorageSnapshotSchema,
                  [{ dimension, position: soil }, { dimension, position: above }],
                ))
                if (Result.isFailure(observed)) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'OwnerSnapshot',
                    subject: 'ItemUse',
                    error: observed.failure,
                  })
                  break itemUseAction
                }
                const cropSnapshot = yield* Effect.result(commit.coordinator.snapshot(
                  commit.cropOwnerId,
                  CropSnapshotSchema,
                ))
                if (Result.isFailure(cropSnapshot)) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'OwnerSnapshot',
                    subject: 'ItemUse',
                    error: cropSnapshot.failure,
                  })
                  break itemUseAction
                }
                if (cropSnapshot.success.revision !== observed.success.revision) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'OwnerSnapshot',
                    subject: 'ItemUse',
                    error: new WorldRevisionConflict({
                      expected: observed.success.revision,
                      actual: cropSnapshot.success.revision,
                    }),
                  })
                  yield* requeueItemUsesFrom(itemUseIndex)
                  break itemUseRequests
                }
                const soilRead = yield* itemUseBlockTypeAt(state, soil, observed.success.blocks[0])
                const aboveRead = yield* itemUseBlockTypeAt(state, above, observed.success.blocks[1])
                if (soilRead._tag === 'ChunkNotLoaded') {
                  yield* requeueItemUse(request)
                  continue itemUseRequests
                }
                if (soilRead._tag === 'Failure') {
                  publishPlantResult(false, 0, soilRead.failure)
                  break itemUseAction
                }
                if (aboveRead._tag === 'ChunkNotLoaded') {
                  yield* requeueItemUse(request)
                  continue itemUseRequests
                }
                if (aboveRead._tag === 'Failure') {
                  publishPlantResult(false, 0, aboveRead.failure)
                  break itemUseAction
                }
                const soilBlock = soilRead.blockType
                const aboveBlock = aboveRead.blockType
                const candidate = candidateForPlayerStorageItemUse(
                  commit.playerStorageOwnerId,
                  observed.success.state,
                  request.heldItem,
                  'consume',
                )
                const outcome = candidate === undefined
                  ? { _tag: 'notASeed' as const, held: request.heldItem }
                  : plantingVerdict({ held: request.heldItem, soil }, soilBlock, aboveBlock)
                const success = outcome._tag === 'planted' && candidate !== undefined
                if (outcome._tag === 'planted' && candidate !== undefined) {
                  const existingCrop = cropAt(cropSnapshot.success.state, dimension, outcome.at)
                  if (existingCrop !== undefined) {
                    publishPlantResult(false, 0, {
                        _tag: 'cropOwnerMismatch',
                        crop: outcome.crop,
                        at: outcome.at,
                      })
                    break itemUseAction
                  }
                  const cropChange = cropCandidate(commit.cropOwnerId, [
                    ...cropSnapshot.success.state.crops,
                    { dimension, position: outcome.at, crop: outcome.crop, growthSecs: 0 },
                  ])
                  const candidateChange = candidate
                  const committed = yield* Effect.result(Effect.gen(function* () {
                    const expectedDimensionRevision = yield* commit.coordinator.dimensionRevision(dimension)
                    const crop = Option.getOrThrow(blockIdOf(outcome.crop))
                    const blockWrite = yield* Schema.decodeUnknownEffect(WorldWriteBatchSchema)({
                      world: observed.success.world,
                      expectedWorldRevision: observed.success.revision,
                      dimension,
                      expectedDimensionRevision,
                      edits: [{ position: outcome.at, block: crop }],
                    })
                    return yield* commit.coordinator.commit({
                      expectedRevision: observed.success.revision,
                      expectedDimensions: [{ dimension, expectedRevision: expectedDimensionRevision }],
                      changes: [candidateChange, cropChange],
                      blockWrite,
                    })
                  }))
                  if (Result.isFailure(committed)) {
                    yield* recordGameplayStageFailure(state, {
                      _tag: 'Failed',
                      operation: 'WorldCommit',
                      subject: 'ItemUse',
                      error: committed.failure,
                    })
                    yield* requeueItemUsesFrom(itemUseIndex)
                    break itemUseRequests
                  }
                }
                publishPlantResult(success, success ? 1 : 0, outcome)
                break itemUseAction
              }
              else if (request.action === 'HarvestPotato') {
                if (commit === undefined || commit.cropOwnerId === undefined) {
                  yield* recordGameplayUnsupportedOperation(state, {
                    _tag: 'Unsupported',
                    action: 'HarvestPotato',
                    requestId: request.requestId,
                    reason: commit === undefined
                      ? 'WorldCommitCoordinatorUnavailable'
                      : 'OwnerRegistrationUnavailable',
                  })
                  break itemUseAction
                }
                const position = yield* blockPositionForRequest(state, request.positionKey, 'ItemUse', request.requestId)
                if (position === undefined) break itemUseAction
                const activePlayerState = Option.getOrThrow(Option.fromNullishOr(playerState))
                const dimension = activePlayerState.pose.feetPosition.dimension
                const observed = yield* Effect.result(commit.coordinator.observe(
                  commit.playerStorageOwnerId,
                  PlayerStorageSnapshotSchema,
                  [{ dimension, position }],
                ))
                if (Result.isFailure(observed)) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'OwnerSnapshot',
                    subject: 'ItemUse',
                    error: observed.failure,
                  })
                  break itemUseAction
                }
                const cropSnapshot = yield* Effect.result(commit.coordinator.snapshot(
                  commit.cropOwnerId,
                  CropSnapshotSchema,
                ))
                if (Result.isFailure(cropSnapshot)) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'OwnerSnapshot',
                    subject: 'ItemUse',
                    error: cropSnapshot.failure,
                  })
                  break itemUseAction
                }
                if (cropSnapshot.success.revision !== observed.success.revision) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'OwnerSnapshot',
                    subject: 'ItemUse',
                    error: new WorldRevisionConflict({
                      expected: observed.success.revision,
                      actual: cropSnapshot.success.revision,
                    }),
                  })
                  yield* requeueItemUsesFrom(itemUseIndex)
                  break itemUseRequests
                }
                const crop = cropAt(cropSnapshot.success.state, dimension, position)
                const blockRead = yield* itemUseBlockTypeAt(state, position, observed.success.blocks[0])
                if (blockRead._tag === 'ChunkNotLoaded') {
                  yield* requeueItemUse(request)
                  continue itemUseRequests
                }
                if (blockRead._tag === 'Failure') {
                  itemUseResults.push({
                    action: request.action,
                    requestId: request.requestId,
                    positionKey: request.positionKey,
                    success: false,
                    outcome: blockRead.failure,
                  })
                  break itemUseAction
                }
                const cropType = blockRead.blockType
                if (crop === undefined || crop.crop !== cropType) {
                  const outcome = crop === undefined && !isCropType(cropType)
                    ? cropDrops(cropType, false, request.roll)
                    : {
                        _tag: 'cropOwnerMismatch' as const,
                        block: cropType,
                        registeredCrop: crop?.crop,
                      }
                  itemUseResults.push({
                    action: request.action,
                    requestId: request.requestId,
                    positionKey: request.positionKey,
                    success: false,
                    outcome,
                  })
                  break itemUseAction
                }
                const outcome = cropDrops(crop.crop, isMatureCrop(crop), request.roll)
                const at = blockCentre(position)
                const cropChange = cropCandidate(
                  commit.cropOwnerId,
                  cropSnapshot.success.state.crops.filter((entry) => entry !== crop),
                )
                const droppedItemsOwnerId = commit.droppedItemsOwnerId
                if (droppedItemsOwnerId === undefined) {
                  yield* recordGameplayUnsupportedOperation(state, {
                    _tag: 'Unsupported',
                    action: 'HarvestPotato',
                    requestId: request.requestId,
                    reason: 'OwnerRegistrationUnavailable',
                  })
                  break itemUseAction
                }
                const droppedSnapshot = yield* Effect.result(commit.coordinator.snapshot(
                  droppedItemsOwnerId,
                  DroppedItemOwnerSnapshotSchema,
                ))
                if (Result.isFailure(droppedSnapshot)) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'OwnerSnapshot',
                    subject: 'ItemUse',
                    error: droppedSnapshot.failure,
                  })
                  break itemUseAction
                }
                if (droppedSnapshot.success.revision !== observed.success.revision) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'OwnerSnapshot',
                    subject: 'ItemUse',
                    error: new WorldRevisionConflict({
                      expected: observed.success.revision,
                      actual: droppedSnapshot.success.revision,
                    }),
                  })
                  yield* requeueItemUsesFrom(itemUseIndex)
                  break itemUseRequests
                }
                const eligibleFromFrame = (yield* Ref.get(state.tickCount)) + DROPPED_ITEM_PICKUP_DELAY_TICKS
                const droppedItems = appendDroppedItemSpawns(
                  droppedSnapshot.success.state,
                  outcome.drops.map((drop) => ({ ...drop, at, dimension, eligibleFromFrame })),
                  observed.success.revision,
                )
                if (Result.isFailure(droppedItems)) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'CandidateBuild',
                    subject: 'ItemUse',
                    error: droppedItems.failure,
                  })
                  break itemUseAction
                }
                const changes: Array<ReplicatedOwnerCandidate> = [
                  { ownerId: commit.playerStorageOwnerId, state: observed.success.state },
                  cropChange,
                  { ownerId: droppedItemsOwnerId, state: droppedItems.success },
                ]
                const committed = yield* Effect.result(Effect.gen(function* () {
                  const expectedDimensionRevision = yield* commit.coordinator.dimensionRevision(dimension)
                  const blockWrite = yield* Schema.decodeUnknownEffect(WorldWriteBatchSchema)({
                    world: observed.success.world,
                    expectedWorldRevision: observed.success.revision,
                    dimension,
                    expectedDimensionRevision,
                    edits: [{ position, block: AIR_BLOCK_ID }],
                  })
                  return yield* commit.coordinator.commit({
                    expectedRevision: observed.success.revision,
                    expectedDimensions: [{ dimension, expectedRevision: expectedDimensionRevision }],
                    changes,
                    blockWrite,
                  })
                }))
                if (Result.isFailure(committed)) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'WorldCommit',
                    subject: 'ItemUse',
                    error: committed.failure,
                  })
                  yield* requeueItemUsesFrom(itemUseIndex)
                  break itemUseRequests
                }
                itemUseResults.push({
                  action: request.action,
                  requestId: request.requestId,
                  positionKey: request.positionKey,
                  success: true,
                  outcome,
                })
                disturbed.push(request.positionKey)
                break itemUseAction
              }
              else if (request.action === 'EatFood') {
                if (commit === undefined || commit.vitalsOwnerId === undefined) {
                  yield* recordGameplayUnsupportedOperation(state, {
                    _tag: 'Unsupported',
                    action: 'EatFood',
                    requestId: request.requestId,
                    reason: commit === undefined
                      ? 'WorldCommitCoordinatorUnavailable'
                      : 'OwnerRegistrationUnavailable',
                  })
                  break itemUseAction
                }
                const storageSnapshot = yield* Effect.result(commit.coordinator.snapshot(
                  commit.playerStorageOwnerId,
                  PlayerStorageSnapshotSchema,
                ))
                if (Result.isFailure(storageSnapshot)) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'OwnerSnapshot',
                    subject: 'ItemUse',
                    error: storageSnapshot.failure,
                  })
                  break itemUseAction
                }
                const eatenVitalsSnapshot = yield* Effect.result(commit.coordinator.snapshot(
                  commit.vitalsOwnerId,
                  ExperienceOrbVitalsOwnerSnapshotSchema,
                ))
                if (Result.isFailure(eatenVitalsSnapshot)) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'OwnerSnapshot',
                    subject: 'Vitals',
                    error: eatenVitalsSnapshot.failure,
                  })
                  break itemUseAction
                }
                if (storageSnapshot.success.revision !== eatenVitalsSnapshot.success.revision) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'OwnerSnapshot',
                    subject: 'Vitals',
                    error: new WorldRevisionConflict({
                      expected: storageSnapshot.success.revision,
                      actual: eatenVitalsSnapshot.success.revision,
                    }),
                  })
                  yield* requeueItemUsesFrom(itemUseIndex)
                  break itemUseRequests
                }
                const vitals = eatenVitalsSnapshot.success.state.vitals
                const foodResolution = resolveFoodUse({
                  held: request.heldItem,
                  vitals: {
                    healthPoints: vitals.healthPoints,
                    hungerPoints: vitals.hungerPoints,
                    maxHungerPoints: vitals.maxHungerPoints,
                  },
                  effectRoll: request.effectRoll,
                })
                const publishFoodResult = (
                  success: boolean,
                  consumedCount: 0 | 1,
                  finalOutcome:
                    | FoodUseOutcome
                    | InvalidFoodItemId
                    | { readonly _tag: 'missingItem' },
                ) => {
                  itemUseResults.push({
                    action: 'EatFood',
                    requestId: request.requestId,
                    heldItem: request.heldItem,
                    success,
                    consumedCount,
                    outcome: finalOutcome,
                  })
                }
                if (Result.isFailure(foodResolution)) {
                  publishFoodResult(false, 0, foodResolution.failure)
                  break itemUseAction
                }
                const outcome = foodResolution.success
                if (outcome._tag !== 'consume') {
                  publishFoodResult(false, 0, outcome)
                  break itemUseAction
                }
                const consumedInventory = Result.getOrUndefined(Result.map(
                  removeItemAt(storageSnapshot.success.state.inventory, request.slot.slotIndex, request.heldItem, 1),
                  (removal) => removal.result._tag === 'Removed' ? removal.inventory : undefined,
                ))
                if (consumedInventory === undefined) {
                  publishFoodResult(false, 0, { _tag: 'missingItem' })
                  break itemUseAction
                }
                let storageCandidate: ReplicatedOwnerCandidate = {
                  ownerId: commit.playerStorageOwnerId,
                  state: Result.getOrThrow(withInventory(storageSnapshot.success.state, consumedInventory)),
                }
                let droppedItemsCandidate: ReplicatedOwnerCandidate | undefined
                const remainder = useRemainderComponentOf(request.heldItem)
                if (remainder !== undefined) {
                  const added = Result.getOrThrow(addInventoryItem(consumedInventory, remainder.item, remainder.count))
                  storageCandidate = {
                    ownerId: commit.playerStorageOwnerId,
                    state: Result.getOrThrow(withInventory(storageSnapshot.success.state, added.inventory)),
                  }
                  if (added.leftover > 0) {
                    const droppedItemsOwnerId = commit.droppedItemsOwnerId
                    if (droppedItemsOwnerId === undefined) {
                      yield* recordGameplayUnsupportedOperation(state, {
                        _tag: 'Unsupported',
                        action: 'EatFood',
                        requestId: request.requestId,
                        reason: 'OwnerRegistrationUnavailable',
                      })
                      break itemUseAction
                    }
                    const droppedSnapshot = yield* Effect.result(commit.coordinator.snapshot(
                      droppedItemsOwnerId,
                      DroppedItemOwnerSnapshotSchema,
                    ))
                    if (Result.isFailure(droppedSnapshot)) {
                      yield* recordGameplayStageFailure(state, {
                        _tag: 'Failed',
                        operation: 'OwnerSnapshot',
                        subject: 'ItemUse',
                        requestId: request.requestId,
                        error: droppedSnapshot.failure,
                      })
                      break itemUseAction
                    }
                    if (droppedSnapshot.success.revision !== storageSnapshot.success.revision) {
                      yield* recordGameplayStageFailure(state, {
                        _tag: 'Failed',
                        operation: 'OwnerSnapshot',
                        subject: 'ItemUse',
                        requestId: request.requestId,
                        error: new WorldRevisionConflict({
                          expected: storageSnapshot.success.revision,
                          actual: droppedSnapshot.success.revision,
                        }),
                      })
                      yield* requeueItemUsesFrom(itemUseIndex)
                      break itemUseRequests
                    }
                    // Item uses only run once the player snapshot is available.
                    const feet = Option.getOrThrow(Option.fromNullishOr(playerState)).pose.feetPosition
                    const eligibleFromFrame = (yield* Ref.get(state.tickCount)) + DROPPED_ITEM_PICKUP_DELAY_TICKS
                    // One container always fits into a validated dropped-item state.
                    const droppedItems = Result.getOrThrow(appendDroppedItemSpawns(
                      droppedSnapshot.success.state,
                      [{
                        item: remainder.item,
                        count: added.leftover,
                        at: { x: PositionAxis(feet.x), y: PositionAxis(feet.y), z: PositionAxis(feet.z) },
                        dimension: feet.dimension,
                        eligibleFromFrame,
                      }],
                      storageSnapshot.success.revision,
                    ))
                    droppedItemsCandidate = { ownerId: droppedItemsOwnerId, state: droppedItems }
                  }
                }
                let statusEffectCandidate: ReplicatedOwnerCandidate | undefined
                let nextStatusEffectState: ValidatedStatusEffectState | undefined
                if (outcome.effects.length > 0 || outcome.clearsEffects) {
                  const statusEffectsOwnerId = commit.statusEffectsOwnerId
                  if (statusEffectsOwnerId === undefined) {
                    yield* recordGameplayUnsupportedOperation(state, {
                      _tag: 'Unsupported',
                      action: 'EatFood',
                      requestId: request.requestId,
                      reason: 'OwnerRegistrationUnavailable',
                    })
                    break itemUseAction
                  }
                  const statusEffectsSnapshot = yield* Effect.result(commit.coordinator.snapshot(
                    statusEffectsOwnerId,
                    ValidatedStatusEffectStateSchema,
                  ))
                  if (Result.isFailure(statusEffectsSnapshot)) {
                    yield* recordGameplayStageFailure(state, {
                      _tag: 'Failed',
                      operation: 'OwnerSnapshot',
                      subject: 'ItemUse',
                      requestId: request.requestId,
                      error: statusEffectsSnapshot.failure,
                    })
                    break itemUseAction
                  }
                  if (statusEffectsSnapshot.success.revision !== storageSnapshot.success.revision) {
                    yield* recordGameplayStageFailure(state, {
                      _tag: 'Failed',
                      operation: 'OwnerSnapshot',
                      subject: 'ItemUse',
                      requestId: request.requestId,
                      error: new WorldRevisionConflict({
                        expected: storageSnapshot.success.revision,
                        actual: statusEffectsSnapshot.success.revision,
                      }),
                    })
                    yield* requeueItemUsesFrom(itemUseIndex)
                    break itemUseRequests
                  }
                  let nextStatusEffects = outcome.clearsEffects
                    ? emptyStatusEffectState()
                    : statusEffectsSnapshot.success.state
                  for (const effect of outcome.effects) {
                    const applied = applyStatusEffectToValidatedState(nextStatusEffects, effect)
                    nextStatusEffects = applied.state
                  }
                  statusEffectCandidate = {
                    ownerId: statusEffectsOwnerId,
                    state: nextStatusEffects,
                  }
                  nextStatusEffectState = nextStatusEffects
                }
                const nutrition = Result.getOrThrow(FoodNutrition.result(outcome.foodPoints))
                const saturation = Result.getOrThrow(SaturationModifier.result(outcome.saturationModifier))
                const nextVitals = eatVitals(vitals, nutrition, saturation)
                const committed = yield* Effect.result(commit.coordinator.commit({
                  expectedRevision: storageSnapshot.success.revision,
                  expectedDimensions: [],
                  changes: [
                    storageCandidate,
                    {
                      ownerId: commit.vitalsOwnerId,
                      state: { vitals: nextVitals },
                    },
                    ...(statusEffectCandidate === undefined ? [] : [statusEffectCandidate]),
                    ...(droppedItemsCandidate === undefined ? [] : [droppedItemsCandidate]),
                  ],
                }))
                if (Result.isFailure(committed)) {
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'WorldCommit',
                    subject: 'Vitals',
                    requestId: request.requestId,
                    error: committed.failure,
                  })
                  yield* requeueItemUsesFrom(itemUseIndex)
                  break itemUseRequests
                }
                publishFoodResult(true, 1, outcome)
                if (nextStatusEffectState !== undefined) {
                  const nextModifiers = statusEffectModifiers(nextStatusEffectState)
                  yield* Ref.set(state.playerMovementSpeedMultiplier, nextModifiers.movementSpeedMultiplier)
                  yield* Ref.set(state.playerStatusEffectModifiers, nextModifiers)
                }
                break itemUseAction
              }
              else if (request.action === 'UseBucket') {
                if (commit === undefined) {
                  yield* recordGameplayUnsupportedOperation(state, {
                    _tag: 'Unsupported',
                    action: 'UseBucket',
                    requestId: request.requestId,
                    reason: 'WorldCommitCoordinatorUnavailable',
                  })
                  break itemUseAction
                }
                const position = yield* blockPositionForRequest(state, request.positionKey, 'ItemUse', request.requestId)
                if (position === undefined) break itemUseAction
                const bucketResult = yield* Effect.result(useBucket(
                  commit.coordinator,
                  store,
                  state.fluidFrontier,
                  {
                    activeDimension: request.activeDimension,
                    targetDimension: request.targetDimension,
                    position,
                    heldItem: request.heldItem,
                    playerStorageOwnerId: commit.playerStorageOwnerId,
                  },
                ))
                if (Result.isFailure(bucketResult)) {
                  if (bucketResult.failure._tag === 'BlockStateCodecFailure') {
                    yield* recordGameplayEntityStageFault(state, {
                      _tag: 'WorldDataFailure',
                      source: 'ItemUse',
                      operation: 'ReadBlockState',
                      position,
                      reason: bucketResult.failure,
                    })
                    break itemUseAction
                  }
                  yield* recordGameplayStageFailure(state, {
                    _tag: 'Failed',
                    operation: 'WorldCommit',
                    subject: 'ItemUse',
                    error: bucketResult.failure,
                  })
                  if (isRetryableWorldCommitFailure(bucketResult.failure)) {
                    yield* requeueItemUsesFrom(itemUseIndex)
                    break itemUseRequests
                  }
                  break itemUseAction
                }
                const outcome = bucketResult.success
                if (outcome._tag === 'Collected' || outcome._tag === 'Placed') {
                  itemUseResults.push({
                    action: request.action,
                    requestId: request.requestId,
                    heldItem: request.heldItem,
                    success: true,
                    outcome,
                  })
                } else {
                  itemUseResults.push({
                    action: request.action,
                    requestId: request.requestId,
                    heldItem: request.heldItem,
                    success: false,
                    outcome,
                  })
                }
                break itemUseAction
              }
              else if (request.action === 'CastFishing' || request.action === 'AdvanceFishing' || request.action === 'CancelFishing' || request.action === 'ReelFishing') {
                yield* processFishingItemUse(state, commit, request)
                break itemUseAction
              }
              else if (request.action === 'CollectBrewingBottle') {
                yield* processBrewingBottleCollection(state, commit, request)
                break itemUseAction
              }
              else if (request.action === 'InsertBrewingFuel' || request.action === 'InsertBrewingBottle' || request.action === 'InsertBrewingIngredient' || request.action === 'DrinkPotion') {
                yield* processBrewingItemUse(state, commit, request)
                break itemUseAction
              }
              else {
                const planned = planFurnaceAdvance(request.state, request.deltaTimeSecs)
                if (Result.isFailure(planned)) {
                  itemUseResults.push({
                    action: request.action,
                    requestId: request.requestId,
                    success: false,
                    failure: planned.failure,
                  })
                } else {
                  const plan = planned.success
                  itemUseResults.push({
                    action: request.action,
                    requestId: request.requestId,
                    success: furnaceAdvanceChanged(plan),
                    plan,
                  })
                }
                break itemUseAction
              }
            }
            continue
          }

          if (commit === undefined) {
            yield* recordGameplayUnsupportedOperation(state, {
              _tag: 'Unsupported',
              action: 'IgniteTnt',
              requestId: String(request.requestId),
              reason: 'WorldCommitCoordinatorUnavailable',
            })
            continue
          }
          const activePlayerState = Option.getOrThrow(Option.fromNullishOr(playerState))
          const ignitionPosition = yield* blockPositionForRequest(state, request.positionKey, 'Tnt', String(request.requestId))
          if (ignitionPosition === undefined) continue
          const targetBlock = yield* store.getBlock(ignitionPosition)
          if (targetBlock._tag === 'Block' && targetBlock.block === TNT_BLOCK_ID) {
            const dimension = activePlayerState.pose.feetPosition.dimension
            const tntOwnerId = commit.tntOwnerId
            const tntSourcesOwnerId = commit.tntSourcesOwnerId
            const playerStorageOwnerId = commit.playerStorageOwnerId
            if (tntOwnerId === undefined || tntSourcesOwnerId === undefined) {
              yield* recordGameplayUnsupportedOperation(state, {
                _tag: 'Unsupported',
                action: 'IgniteTnt',
                requestId: String(request.requestId),
                reason: 'OwnerRegistrationUnavailable',
              })
              continue
            }
            const observedTnt = yield* Effect.result(commit.coordinator.observe(
              tntOwnerId,
              TntServiceSnapshotSchema,
              [{ dimension, position: ignitionPosition }],
            ))
            const observedStorage = yield* Effect.result(commit.coordinator.observe(
              playerStorageOwnerId,
              PlayerStorageSnapshotSchema,
              [],
            ))
            const observedTntSources = yield* Effect.result(commit.coordinator.snapshot(
              tntSourcesOwnerId,
              GameplayTntSourcesSnapshotSchema,
            ))
            if (Result.isFailure(observedTnt)) {
              yield* recordGameplayStageFailure(state, {
                _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse', error: observedTnt.failure,
              })
              continue
            }
            if (Result.isFailure(observedStorage)) {
              yield* recordGameplayStageFailure(state, {
                _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse', error: observedStorage.failure,
              })
              continue
            }
            if (Result.isFailure(observedTntSources)) {
              yield* recordGameplayStageFailure(state, {
                _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse', error: observedTntSources.failure,
              })
              continue
            }
            if (observedTnt.success.revision !== observedStorage.success.revision ||
              observedTnt.success.revision !== observedTntSources.success.revision) {
              yield* recordGameplayStageFailure(state, {
                _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'ItemUse',
                error: new WorldRevisionConflict({
                  expected: observedTnt.success.revision,
                  actual: observedStorage.success.revision !== observedTnt.success.revision
                    ? observedStorage.success.revision
                    : observedTntSources.success.revision,
                }),
              })
              yield* requeueItemUsesFrom(itemUseIndex)
              break itemUseRequests
            }
            if (observedTnt.success.blocks[0]?.reading._tag !== 'Block' ||
              observedTnt.success.blocks[0].reading.block !== TNT_BLOCK_ID) {
              continue
            }
            const storageCandidate = candidateForPlayerStorageItemUse(
              playerStorageOwnerId,
              observedStorage.success.state,
              request.heldItem,
              request.heldItem === 'fire_charge' ? 'consume' : 'damage',
            )
            if (storageCandidate === undefined) {
              itemUseResults.push({
                requestId: request.requestId,
                heldItem: request.heldItem,
                success: false,
                outcome: { _tag: 'Tnt', outcome: { _tag: 'NotTnt' } },
              })
              continue
            }
            const tntId = Schema.decodeUnknownSync(EntityIdSchema)(`gameplay:tnt:${request.requestId}`)
            const primed = Result.getOrThrow(primeTnt())
            const tntCandidate = Schema.decodeUnknownSync(TntServiceSnapshotSchema)({
              tnts: [...observedTnt.success.state.tnts, {
                id: tntId,
                dimension,
                center: {
                  x: ignitionPosition.x + 0.5,
                  y: ignitionPosition.y + 0.5,
                  z: ignitionPosition.z + 0.5,
                },
                state: primed,
              }],
            })
            const tntSourcesCandidate = Schema.decodeUnknownSync(GameplayTntSourcesSnapshotSchema)({
              sources: [
                ...observedTntSources.success.state.sources,
                { tntId, killCredit: 'player-triggered-tnt' },
              ],
            })
            const storageChange = storageCandidate
            const tntState = tntCandidate
            const coordinator = commit.coordinator
            const committed = yield* Effect.result(Effect.gen(function* () {
              const expectedDimensionRevision = yield* coordinator.dimensionRevision(dimension)
              const blockWrite = Schema.decodeUnknownSync(WorldWriteBatchSchema)({
                world: observedTnt.success.world,
                expectedWorldRevision: observedTnt.success.revision,
                dimension,
                expectedDimensionRevision,
                edits: [{ position: ignitionPosition, block: AIR_BLOCK_ID }],
              })
              return yield* commit.coordinator.commit({
                expectedRevision: observedTnt.success.revision,
                expectedDimensions: [{ dimension, expectedRevision: expectedDimensionRevision }],
                changes: [
                  { ownerId: tntOwnerId, state: tntState },
                  { ownerId: tntSourcesOwnerId, state: tntSourcesCandidate },
                  storageChange,
                ],
                blockWrite,
              })
            }))
            if (Result.isFailure(committed)) {
              yield* recordGameplayStageFailure(state, {
                _tag: 'Failed', operation: 'WorldCommit', subject: 'ItemUse', error: committed.failure,
              })
              yield* requeueItemUsesFrom(itemUseIndex)
              break itemUseRequests
            }
            used.push(request.heldItem)
            itemUseResults.push({
              requestId: request.requestId,
              heldItem: request.heldItem,
              success: true,
              outcome: { _tag: 'Tnt', outcome: { _tag: 'Lit' } },
            })
            continue
          }
          const ignitionDimension = activePlayerState.pose.feetPosition.dimension
          const storageSnapshot = yield* Effect.result(
            commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema),
          )
          if (Result.isFailure(storageSnapshot)) {
            yield* recordGameplayStageFailure(state, {
              _tag: 'Failed',
              operation: 'OwnerSnapshot',
              subject: 'ItemUse',
              error: storageSnapshot.failure,
            })
            continue
          }
          const ignitionCandidateResult = candidateForPlayerStorageItemUse(
            commit.playerStorageOwnerId,
            storageSnapshot.success.state,
            request.heldItem,
            request.heldItem === 'fire_charge' ? 'consume' : 'damage',
          )
          const ignitionCandidate = ignitionCandidateResult
          if (ignitionCandidate === undefined) {
            yield* recordGameplayUnsupportedOperation(state, {
              _tag: 'Unsupported',
              action: 'IgniteTnt',
              requestId: String(request.requestId),
              reason: 'OwnerRegistrationUnavailable',
            })
            continue
          }
          const expectedDimensionRevision = yield* commit.coordinator.dimensionRevision(ignitionDimension)
          const portal = yield* ignitePortal(store, ignitionPosition)
          let ignition: IgnitionOutcome
          if (portal._tag === 'Ready') {
            const portalBlock = Option.getOrThrow(blockIdOf('nether_portal'))
            const blockWrite = Schema.decodeUnknownSync(WorldWriteBatchSchema)({
              world: commit.coordinator.worldId,
              expectedWorldRevision: storageSnapshot.success.revision,
              dimension: ignitionDimension,
              expectedDimensionRevision,
              edits: portal.cells.map((position) => ({ position, block: portalBlock })),
            })
            const committed = yield* Effect.result(commit.coordinator.commit({
              expectedRevision: storageSnapshot.success.revision,
              expectedDimensions: [{
                dimension: ignitionDimension,
                expectedRevision: expectedDimensionRevision,
              }],
              changes: [ignitionCandidate],
              blockWrite,
            }))
            if (Result.isFailure(committed)) {
              yield* recordGameplayStageFailure(state, {
                _tag: 'Failed',
                operation: 'WorldCommit',
                subject: 'ItemUse',
                error: committed.failure,
              })
              yield* requeueItemUsesFrom(itemUseIndex)
              break itemUseRequests
            } else {
              ignition = {
                _tag: 'Portal',
                outcome: { _tag: 'Lit', frame: portal.frame, cells: portal.cells },
              }
            }
          } else if (portal._tag === 'ChunkNotLoaded') {
            ignition = { _tag: 'Portal', outcome: portal }
          } else {
            ignition = {
              _tag: 'Fire',
              outcome: yield* igniteFire(store, ignitionPosition, {
                coordinator: commit.coordinator,
                dimension: ignitionDimension,
                changes: [ignitionCandidate],
                expectedRevision: storageSnapshot.success.revision,
                expectedDimensionRevision,
              }),
            }
          }
          const success = ignition.outcome._tag === 'Lit'
          if (ignition.outcome._tag === 'CommitFailed') {
            yield* recordGameplayStageFailure(state, {
              _tag: 'Failed',
              operation: 'WorldCommit',
              subject: 'ItemUse',
              error: ignition.outcome.error,
            })
            if (isRetryableWorldCommitFailure(ignition.outcome.error)) {
              yield* requeueItemUsesFrom(itemUseIndex)
              break itemUseRequests
            }
            continue itemUseRequests
          }
          if (ignition._tag === 'Fire' && ignition.outcome._tag === 'Lit') {
            const position = ignition.outcome.position
            yield* Ref.update(state.fireLifecycle, (current) => {
              if (current.fires.some((fire) => firePositionKey(fire.position) === firePositionKey(position))) {
                return current
              }
              return {
                ...current,
                fires: [...current.fires, { position, ageTicks: 0 }],
              }
            })
          }
          itemUseResults.push({
            requestId: request.requestId,
            heldItem: request.heldItem,
            success,
            outcome: ignition,
          })

          // THE ITEM IS SPENT ONLY WHEN SOMETHING LIT, which is the reference's
          // rule (`interaction-flint-steel-handler.ts` damages the held item
          // inside each successful arm, not around the dispatch). A flint and
          // steel clicked at a stone wall loses no durability.
          //
          // ONE TEST FOR BOTH ARMS. `IgnitePortalOutcome` and `IgniteFireOutcome`
          // both spell success `Lit`, deliberately, so this reads the answer
          // without first asking which rule gave it — the `_tag` on the pair is
          // for a caller that wants to REPORT which one ran, which this stage
          // does not.
          if (success) {
            used.push(request.heldItem)
          }

          // NOTHING IS DISTURBED by either arm, and both rules say why: every
          // cell they write was air, and filling a hole cannot start a fall.
        }

        for (const shot of bowShots) {
          yield* processBowShot(state, commit, store, shot, playerDead)
        }
        for (const attack of meleeAttacks) {
          yield* processMeleeAttack(state, commit, attack, playerDead)
        }

        // ---- THE ENDER PEARL -----------------------------------------------
        //
        // ONE ROLL PER THROW, drawn as a BATCH up front rather than one at a time
        // inside the loop, which is `domain/interactions/block-loot.ts`'s
        // convention and `domain/frame-rolls.ts`'s: the budget is a function of
        // how many throws there were and not of what happened to them, so two runs
        // of one scenario draw the same numbers whatever the endermites do.
        for (const thrown of pearlThrows) {
          yield* processEnderPearlThrow(state, commit, thrown)
        }

        if (used.length > 0) {
          yield* Ref.update(state.usedItems, (items) => [...items, ...used])
        }
        if (blockUseResults.length > 0) {
          yield* Ref.update(state.blockUseResults, (items) => [...items, ...blockUseResults])
        }
        if (itemUseResults.length > 0) {
          yield* Ref.update(state.itemUseResults, (items) => [...items, ...itemUseResults])
        }
        // Both are outboxes with no consumer in this repository; the types say
        // which missing noun each is waiting for.
        if (disturbed.length > 0) {
          yield* Ref.update(state.fallingBlocks, (queue) => disturb(queue, disturbed))
        }
      }),
  }
}
