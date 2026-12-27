import {
  blockPositionKeyOf,
  FixedDurationSecs,
  satisfiesHarvestTier,
  type BlockId,
  propertyOfBlockId,
  type BlockPosition,
  type DeltaTimeSecs as DeltaTimeSecsValue,
  type HarvestToolCategory,
  type HarvestToolRequirement,
  type HarvestTier,
  type ItemType,
} from '@nerima-games/mc-kernel'
import { Brand, Result, Schema } from 'effect'
import { EnchantmentLevel, type EnchantmentLevel as EnchantmentLevelValue } from '@nerima-games/mc-kernel/domain/quantities'
import { NO_TOOL, type BlockLootContext } from './block-loot.js'
import { miningSpeedWithEnchantments } from '../enchantment.js'
import {
  MiningSpeedMultiplierSchema,
  type MiningSpeedMultiplier as MiningSpeedMultiplierValue,
} from '../status-effect.js'

export const MINING_TICKS_PER_SECOND = 20
const NO_EFFICIENCY_LEVEL = Result.getOrThrow(EnchantmentLevel.result(0))
const AQUA_AFFINITY_LEVEL = Result.getOrThrow(EnchantmentLevel.result(1))

export type MiningProgressFraction = number & Brand.Brand<'MiningProgressFraction'>

export const MiningProgressFractionSchema: Schema.Codec<MiningProgressFraction, number> = Schema.Finite
  .check(Schema.isBetween({ minimum: 0, maximum: 1 }))
  .pipe(Schema.brand('MiningProgressFraction'))

const DEFAULT_MINING_SPEED_MULTIPLIER: MiningSpeedMultiplierValue = Result.getOrThrow(
  Schema.decodeUnknownResult(MiningSpeedMultiplierSchema)(1),
)

const miningProgressFractionOf = (fraction: number): MiningProgressFraction => Result.getOrThrow(
  Schema.decodeUnknownResult(MiningProgressFractionSchema)(fraction),
)

export type MiningToolProfile = {
  readonly category: HarvestToolCategory
  readonly tier: HarvestTier
  readonly speedMultiplier: number
  readonly efficiencyLevel?: EnchantmentLevelValue
}

export type EffectiveMiningSpeedError = 'invalid-speed-multiplier'

export const HAND_MINING_TOOL: MiningToolProfile = {
  category: 'none',
  tier: 'none',
  speedMultiplier: 1,
}

export const WOODEN_PICKAXE_MINING_TOOL: MiningToolProfile = {
  category: 'pickaxe',
  tier: 'wooden',
  speedMultiplier: 2,
}

export const STONE_PICKAXE_MINING_TOOL: MiningToolProfile = {
  category: 'pickaxe',
  tier: 'stone',
  speedMultiplier: 4,
}

export const IRON_PICKAXE_MINING_TOOL: MiningToolProfile = {
  category: 'pickaxe',
  tier: 'iron',
  speedMultiplier: 6,
}

export const DIAMOND_PICKAXE_MINING_TOOL: MiningToolProfile = {
  category: 'pickaxe',
  tier: 'diamond',
  speedMultiplier: 8,
}

export const GOLD_PICKAXE_MINING_TOOL: MiningToolProfile = {
  category: 'pickaxe',
  tier: 'wooden',
  speedMultiplier: 12,
}

export const NETHERITE_PICKAXE_MINING_TOOL: MiningToolProfile = {
  category: 'pickaxe',
  tier: 'netherite',
  speedMultiplier: 9,
}

export type MiningProgressState = {
  readonly blockKey: string
  readonly blockId: BlockId
  readonly elapsedSecs: number
  readonly requiredSecs: number
  readonly accumulatedWork: number
  readonly completed: boolean
}

export type MiningTarget = {
  readonly position: BlockPosition
  readonly blockId: BlockId
}

export type AdvanceMiningProgressInput = {
  readonly current: MiningProgressState | null
  readonly target: MiningTarget | null
  readonly isMining: boolean
  readonly selectedItem: ItemType | null
  readonly efficiencyLevel?: EnchantmentLevelValue
  readonly miningSpeedMultiplier?: MiningSpeedMultiplierValue
  readonly underwater?: boolean
  readonly aquaAffinity?: boolean
  readonly deltaSecs: DeltaTimeSecsValue
}

export type AdvanceMiningProgressResult = {
  readonly nextProgress: MiningProgressState | null
  readonly shouldBreak: boolean
}

const toolProfile = (
  category: HarvestToolCategory,
  tier: HarvestTier,
  speedMultiplier: number,
): MiningToolProfile => ({ category, tier, speedMultiplier })

// Per-material speeds are shared by pickaxes, axes and shovels (Java Edition tool-speed
// table); gold keeps the wooden harvest tier. Shears have no tier and use their leaves speed.
const MINING_TOOLS: Readonly<Partial<Record<ItemType, MiningToolProfile>>> = {
  wooden_pickaxe: WOODEN_PICKAXE_MINING_TOOL,
  stone_pickaxe: STONE_PICKAXE_MINING_TOOL,
  iron_pickaxe: IRON_PICKAXE_MINING_TOOL,
  diamond_pickaxe: DIAMOND_PICKAXE_MINING_TOOL,
  gold_pickaxe: GOLD_PICKAXE_MINING_TOOL,
  netherite_pickaxe: NETHERITE_PICKAXE_MINING_TOOL,
  wooden_axe: toolProfile('axe', 'wooden', 2),
  stone_axe: toolProfile('axe', 'stone', 4),
  iron_axe: toolProfile('axe', 'iron', 6),
  diamond_axe: toolProfile('axe', 'diamond', 8),
  gold_axe: toolProfile('axe', 'wooden', 12),
  netherite_axe: toolProfile('axe', 'netherite', 9),
  wooden_shovel: toolProfile('shovel', 'wooden', 2),
  stone_shovel: toolProfile('shovel', 'stone', 4),
  iron_shovel: toolProfile('shovel', 'iron', 6),
  diamond_shovel: toolProfile('shovel', 'diamond', 8),
  gold_shovel: toolProfile('shovel', 'wooden', 12),
  netherite_shovel: toolProfile('shovel', 'netherite', 9),
  shears: toolProfile('shears', 'none', 15),
}

export const miningToolForItem = (
  item: ItemType | null,
  efficiencyLevel: EnchantmentLevelValue = NO_EFFICIENCY_LEVEL,
): MiningToolProfile => {
  const tool = item === null ? undefined : MINING_TOOLS[item]
  if (tool === undefined) return HAND_MINING_TOOL
  return efficiencyLevel === NO_EFFICIENCY_LEVEL ? tool : { ...tool, efficiencyLevel }
}

export const miningLootContextForItem = (item: ItemType | null): BlockLootContext => {
  if (item === 'wooden_pickaxe' || item === 'gold_pickaxe') return { heldTier: 'wooden' }
  if (item === 'stone_pickaxe') return { heldTier: 'stone' }
  if (item === 'iron_pickaxe') return { heldTier: 'iron' }
  if (item === 'diamond_pickaxe') return { heldTier: 'diamond' }
  if (item === 'netherite_pickaxe') return { heldTier: 'netherite' }
  return NO_TOOL
}

/** Java Edition's slower hardness divisor applies when the held tool cannot harvest. */
export const effectiveMiningSpeed = (
  tool: MiningToolProfile,
  requirement: HarvestToolRequirement,
  underwater = false,
  aquaAffinity = false,
): Result.Result<number, EffectiveMiningSpeedError> => {
  if (!Number.isFinite(tool.speedMultiplier) || tool.speedMultiplier <= 0) {
    return Result.fail('invalid-speed-multiplier')
  }
  const matchingToolCategory = requirement.category !== 'none' && tool.category === requirement.category
  const enchantments: ReadonlyArray<{ id: 'efficiency' | 'aqua_affinity'; level: EnchantmentLevelValue }> = [
    ...(tool.efficiencyLevel === undefined
      ? []
      : [{ id: 'efficiency' as const, level: tool.efficiencyLevel }]),
    ...(aquaAffinity ? [{ id: 'aqua_affinity' as const, level: AQUA_AFFINITY_LEVEL }] : []),
  ]
  return Result.succeed(miningSpeedWithEnchantments(
    matchingToolCategory ? tool.speedMultiplier : HAND_MINING_TOOL.speedMultiplier,
    enchantments,
    matchingToolCategory,
    underwater,
  ))
}

const hardnessOfBlockId = (blockId: BlockId): number =>
  Result.getOrThrow(propertyOfBlockId(blockId, 'hardness'))

const harvestToolRequirementOfBlockId = (blockId: BlockId): HarvestToolRequirement =>
  Result.getOrThrow(propertyOfBlockId(blockId, 'harvestTool'))

const canHarvestWithTool = (
  tool: MiningToolProfile,
  requirement: HarvestToolRequirement,
): boolean => requirement.minTier === 'none' || (
  tool.category === requirement.category && satisfiesHarvestTier(requirement, tool.tier)
)

export const miningView = (
  progress: MiningProgressState | null,
  selectedItem: ItemType | null,
): Readonly<{
  remainingSecs: FixedDurationSecs | null
  requirement: HarvestToolRequirement
  canHarvest: boolean
}> | null => {
  if (progress === null || progress.completed) return null
  const requirement = harvestToolRequirementOfBlockId(progress.blockId)
  return {
    remainingSecs: Number.isFinite(progress.requiredSecs)
      ? FixedDurationSecs(Math.max(0, progress.requiredSecs - progress.elapsedSecs))
      : null,
    requirement,
    canHarvest: canHarvestWithTool(miningToolForItem(selectedItem), requirement),
  }
}

export const miningDurationSecsForBlock = (
  blockId: BlockId,
  item: ItemType | null,
  efficiencyLevel: EnchantmentLevelValue = NO_EFFICIENCY_LEVEL,
  miningSpeedMultiplier: MiningSpeedMultiplierValue = DEFAULT_MINING_SPEED_MULTIPLIER,
): number => {
  const hardness = hardnessOfBlockId(blockId)
  if (hardness === 0) return 0
  if (hardness < 0) return Number.POSITIVE_INFINITY
  const requirement = harvestToolRequirementOfBlockId(blockId)
  const tool = miningToolForItem(item, efficiencyLevel)
  const speed = Result.getOrThrow(effectiveMiningSpeed(tool, requirement)) *
    miningSpeedMultiplier
  const divisor = canHarvestWithTool(tool, requirement) ? 30 : 100
  return Math.ceil((hardness * divisor) / speed) / MINING_TICKS_PER_SECOND
}

const miningSpeedForBlock = (
  blockId: BlockId,
  item: ItemType | null,
  efficiencyLevel: EnchantmentLevelValue,
  miningSpeedMultiplier: MiningSpeedMultiplierValue,
  underwater = false,
  aquaAffinity = false,
): Readonly<{ hardness: number; speed: number; divisor: number }> => {
  const tool = miningToolForItem(item, efficiencyLevel)
  const requirement = harvestToolRequirementOfBlockId(blockId)
  return {
    hardness: hardnessOfBlockId(blockId),
    speed: Result.getOrThrow(effectiveMiningSpeed(tool, requirement, underwater, aquaAffinity)) *
      miningSpeedMultiplier,
    divisor: canHarvestWithTool(tool, requirement) ? 30 : 100,
  }
}

const normaliseAccumulatedWork = (accumulatedWork: number, requiredWork: number): number =>
  Number.isFinite(accumulatedWork)
    ? Math.max(0, Math.min(requiredWork, accumulatedWork))
    : 0

const normaliseElapsedSecs = (elapsedSecs: number): number =>
  Number.isFinite(elapsedSecs) && elapsedSecs > 0 ? elapsedSecs : 0

export const advanceMiningProgress = ({
  current,
  target,
  isMining,
  selectedItem,
  efficiencyLevel = NO_EFFICIENCY_LEVEL,
  miningSpeedMultiplier = DEFAULT_MINING_SPEED_MULTIPLIER,
  underwater = false,
  aquaAffinity = false,
  deltaSecs,
}: AdvanceMiningProgressInput): AdvanceMiningProgressResult => {
  if (!isMining || target === null) {
    return { nextProgress: null, shouldBreak: false }
  }

  const blockKey = blockPositionKeyOf(target.position)
  const sameTarget = current?.blockKey === blockKey && current.blockId === target.blockId
  const mining = miningSpeedForBlock(
    target.blockId,
    selectedItem,
    efficiencyLevel,
    miningSpeedMultiplier,
    underwater,
    aquaAffinity,
  )
  if (sameTarget && current.completed) {
    const elapsedSecs = normaliseElapsedSecs(current.elapsedSecs)
    return {
      nextProgress: {
        ...current,
        elapsedSecs,
        requiredSecs: elapsedSecs,
        accumulatedWork: 1,
      },
      shouldBreak: false,
    }
  }

  const hardness = mining.hardness
  if (hardness < 0) {
    const elapsedSecs = sameTarget ? normaliseElapsedSecs(current.elapsedSecs) : 0
    return {
      nextProgress: {
        blockKey,
        blockId: target.blockId,
        elapsedSecs,
        requiredSecs: Number.POSITIVE_INFINITY,
        accumulatedWork: 0,
        completed: false,
      },
      shouldBreak: false,
    }
  }
  if (hardness === 0) {
    return {
      nextProgress: {
        blockKey,
        blockId: target.blockId,
        elapsedSecs: 0,
        requiredSecs: 0,
        accumulatedWork: 1,
        completed: true,
      },
      shouldBreak: true,
    }
  }
  const previousWork = sameTarget
    ? normaliseAccumulatedWork(current.accumulatedWork, 1)
    : 0
  const previousElapsedSecs = sameTarget ? normaliseElapsedSecs(current.elapsedSecs) : 0
  const availableSecs = deltaSecs
  const totalElapsedSecs = previousElapsedSecs + availableSecs
  const previousTicks = Math.floor(previousElapsedSecs * MINING_TICKS_PER_SECOND + 1e-9)
  const totalTicks = Math.floor(totalElapsedSecs * MINING_TICKS_PER_SECOND + 1e-9)
  const availableTicks = Math.max(0, totalTicks - previousTicks)
  const damagePerTick = mining.speed / (hardness * mining.divisor)
  const remainingWork = Math.max(0, 1 - previousWork)
  const roundoff = Math.min(damagePerTick / 2, Number.EPSILON * Math.max(1, previousTicks))
  const ticksToFinish = Math.max(1, Math.ceil((remainingWork - roundoff) / damagePerTick - 1e-12))
  const consumedTicks = Math.min(availableTicks, ticksToFinish)
  const accumulatedWork = Math.min(1, previousWork + consumedTicks * damagePerTick)
  const completed = consumedTicks >= ticksToFinish
  const elapsedSecs = completed
    ? (previousTicks + consumedTicks) / MINING_TICKS_PER_SECOND
    : totalElapsedSecs
  const remainingSecs = (1 - accumulatedWork) / (damagePerTick * MINING_TICKS_PER_SECOND)
  const requiredSecs = completed
    ? elapsedSecs
    : Math.ceil((elapsedSecs + remainingSecs) * MINING_TICKS_PER_SECOND - 1e-9) /
      MINING_TICKS_PER_SECOND
  const nextProgress: MiningProgressState = {
    blockKey,
    blockId: target.blockId,
    elapsedSecs,
    requiredSecs,
    accumulatedWork,
    completed,
  }

  return { nextProgress, shouldBreak: completed }
}

export const miningProgressFraction = (
  progress: MiningProgressState | null,
): MiningProgressFraction => {
  if (progress === null) {
    return miningProgressFractionOf(0)
  }
  if (progress.completed) {
    return miningProgressFractionOf(1)
  }
  const hardness = hardnessOfBlockId(progress.blockId)
  if (hardness === 0) {
    return miningProgressFractionOf(1)
  }
  if (hardness < 0) return miningProgressFractionOf(0)
  return miningProgressFractionOf(normaliseAccumulatedWork(progress.accumulatedWork, 1))
}
