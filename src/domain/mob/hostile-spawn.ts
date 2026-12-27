/**
 * ONE RULE, ONE FILE (DN-GP-9): may a hostile mob spawn on this cell, right now?
 *
 * plan.md §7 gives mx-gameplay the mob row's 「AI・スポーン条件・ドロップ」, and this
 * is the spawn condition. It answers about ONE candidate cell. Choosing which
 * cells to offer — the reference's ring of sixteen angles by four radii
 * (`packages/entity/application/mob/mob-spawner-helpers.ts:9-18`), the
 * difficulty-based tick cadence, and the population caps — is a SEARCH over the
 * entity roster, and the roster is mc-sim's. A rule that iterated candidates
 * would need to know how many mobs already exist, which is the question
 * `EntityManager` answers.
 *
 * So the shape is the one this repository uses everywhere: a total function from
 * facts to a decision, with the facts named in the argument type and gathered by
 * somebody else.
 *
 * ---------------------------------------------------------------------------
 * The surface test is kernel's capability, NOT a block list
 * ---------------------------------------------------------------------------
 *
 * `capabilityOfBlockId(id, 'validSpawnSurface')` comes from kernel's registry
 * directly. This matters more than it looks, and it is the one place
 * this file deliberately does BETTER than the reference rather than porting it:
 *
 *  - The reference's mob spawner had no surface test at all. `terrain-spawn.ts`
 *    takes "the first non-air block from the top" and spawns on it, so leaves
 *    and glass were legal mob ground.
 *  - It DID have a surface blacklist — `NON_SPAWN_SURFACE_BLOCK_IDS`,
 *    `packages/app/application/main/spawn-selection-search.ts:41-86` — but it
 *    was used for choosing the PLAYER's world spawn, and a near-duplicate list
 *    in `village-placement-surface.ts:6-12` disagreed with it. Two lists, three
 *    consumers, no agreement.
 *  - kernel's capability audit §4.8/§4.9 promoted it to a flag and warned that
 *    it must not be collapsed into a general `solid`: glass and leaves are solid
 *    for collision and are still not ground.
 *
 * Naming blocks here would recreate exactly the scatter plan.md §3.1 measured
 * (`blockTypeToIndex('SAND')` in 229 places across 51 files) and docs/porting.md
 * §6 forbids bringing over. Adding a block that mobs cannot stand on should be
 * one row in kernel's table and no edit in this repository — the same property
 * `test/vertical-slice.test.ts` demonstrates for falling blocks by running the
 * rule over gravel without naming it.
 *
 * ---------------------------------------------------------------------------
 * The night gate is `../day-night`'s, and is not re-derived
 * ---------------------------------------------------------------------------
 *
 * `hostileSpawnsAllowed` provides the configured night window, while raw sky
 * light distinguishes exposed daytime surfaces from dark caves. `ChunkStoreApi`
 * reports sky light before time-of-day reduction, so the threshold is an
 * approximation until the host exposes adjusted sky light.
 *
 * This rule requires block light zero in every hostile dimension; surface
 * Overworld hostiles also require the night window or low raw sky light.
 *
 * ---------------------------------------------------------------------------
 * What this rule does NOT decide
 * ---------------------------------------------------------------------------
 *
 * HOW MANY is difficulty-configured; the search and frame own the roster census
 * and cadence. Exact biome ids use the nearest existing coarse policy; this
 * still does not encode structure-only spawn locations.
 */
import { Brand, Result, Schema } from 'effect'
import { AIR_BLOCK_ID, blockTypeOfId, capabilityOfBlockId, type BlockId, type InterpolationFraction, type PositionAxis, type SimulationTick } from '@nerima-games/mc-kernel'
import { hostileSpawnsAllowed } from '../day-night.js'
import type { DayNightInputFailure } from '../day-night.js'
import type { EntityKind } from '@nerima-games/mc-sim'
import type { ChunkBiomeType, Dimension } from '@nerima-games/mc-worldgen'
import type { HostileDifficulty } from './hostile-despawn.js'
import {
  ecosystemDimensionAllows,
  PASSIVE_MOB_KINDS,
} from './mob-ecosystem.js'

/**
 * Brightest block light a hostile may spawn in.
 *
 * Vanilla Java Edition requires block light zero. Tests cover zero and the
 * adjacent level-one boundary.
 */
export const HOSTILE_SPAWN_MAX_BLOCK_LIGHT = 0

/** Raw sky light above this level marks an exposed cell outside the night window. */
export const HOSTILE_SPAWN_MAX_DAY_SKY_LIGHT = 7

/**
 * The band of horizontal distances from the player a spawn may land in.
 *
 * Both ends are inclusive. The balance target is 24–40 blocks.
 *
 * The band is HORIZONTAL (XZ) in the reference; the vertical component enters
 * only the 128-block despawn guard, which is not ported (see the module header).
 */
export const MIN_SPAWN_DISTANCE_BLOCKS = 24
export const MAX_SPAWN_DISTANCE_BLOCKS = 40

/** Difficulty-specific hostile population caps and tick-unit search intervals. */
export const HOSTILE_SPAWN_SETTINGS: Readonly<Record<HostileDifficulty, {
  readonly maxPopulation: number
  readonly intervalTicks: number
}>> = {
  peaceful: { maxPopulation: 0, intervalTicks: 40 },
  easy: { maxPopulation: 6, intervalTicks: 40 },
  normal: { maxPopulation: 9, intervalTicks: 30 },
  hard: { maxPopulation: 14, intervalTicks: 20 },
}

export type SpawnTickFailure = { readonly _tag: 'InvalidSpawnTick' }

export type SkyLightLevel = number & Brand.Brand<'SkyLightLevel'>
export const SkyLightLevel: Brand.Constructor<SkyLightLevel> = Brand.nominal<SkyLightLevel>()

export const drownedNaturalSpawnAllowed = (biome: ChunkBiomeType, feetY: PositionAxis, seaLevel: PositionAxis, roll: InterpolationFraction): boolean => {
  const river = biome === 'RIVER' || biome === 'river' || biome === 'frozen_river'
  return (river || feetY < seaLevel - 5) && roll < 1 / (river ? 15 : 40)
}

export const hostileSpawnSearchDue = (
  currentTick: SimulationTick,
  lastSpawnTick: SimulationTick,
  difficulty: HostileDifficulty,
): Result.Result<boolean, SpawnTickFailure> => {
  if (
    !Number.isSafeInteger(currentTick) || currentTick < 0 ||
    !Number.isSafeInteger(lastSpawnTick) || lastSpawnTick < 0 || currentTick < lastSpawnTick
  ) return Result.fail({ _tag: 'InvalidSpawnTick' })

  return Result.succeed(
    currentTick - lastSpawnTick >= HOSTILE_SPAWN_SETTINGS[difficulty].intervalTicks,
  )
}

const OVERWORLD_COMMON_KINDS = ['creeper', 'enderman', 'zombie', 'skeleton', 'spider', 'witch', 'zombie_villager', 'bat'] as const
const FARM_ANIMALS = ['cow', 'pig', 'sheep', 'bee'] as const

/**
 * Coarse biome labels and exact kernel biome ids share the same approximate
 * spawn policy. Every concrete id is listed so a kernel biome addition requires
 * an explicit choice here instead of silently refusing every mob.
 */
export const MOB_BIOME_SPAWN_TABLE: Readonly<Record<ChunkBiomeType, ReadonlyArray<string>>> = {
  // Coarse worldgen labels retained for existing callers.
  PLAINS: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  DESERT: [...OVERWORLD_COMMON_KINDS],
  FOREST: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  FLOWER_FOREST: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  OCEAN: [...OVERWORLD_COMMON_KINDS, 'squid', 'drowned'],
  MOUNTAINS: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  SNOW: [...OVERWORLD_COMMON_KINDS],
  SWAMP: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  JUNGLE: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  BEACH: [...OVERWORLD_COMMON_KINDS],
  RIVER: [...OVERWORLD_COMMON_KINDS, 'squid', 'drowned'],
  TAIGA: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  SAVANNA: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  NETHER: ['enderman', 'zombified_piglin', 'blaze', 'wither_skeleton', 'ghast'],
  END: ['shulker'],

  // Exact kernel biome ids grouped by the nearest existing coarse policy.
  badlands: [...OVERWORLD_COMMON_KINDS],
  bamboo_jungle: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  basalt_deltas: ['enderman', 'zombified_piglin', 'blaze', 'wither_skeleton', 'ghast'],
  beach: [...OVERWORLD_COMMON_KINDS],
  birch_forest: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  cherry_grove: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  cold_ocean: [...OVERWORLD_COMMON_KINDS, 'squid', 'drowned'],
  crimson_forest: ['enderman', 'zombified_piglin', 'blaze', 'wither_skeleton'],
  dappled_forest: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  dark_forest: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  deep_cold_ocean: [...OVERWORLD_COMMON_KINDS, 'squid', 'drowned'],
  deep_dark: [],
  deep_frozen_ocean: [...OVERWORLD_COMMON_KINDS, 'squid', 'drowned'],
  deep_lukewarm_ocean: [...OVERWORLD_COMMON_KINDS, 'squid', 'drowned'],
  deep_ocean: [...OVERWORLD_COMMON_KINDS, 'squid', 'drowned'],
  desert: [...OVERWORLD_COMMON_KINDS],
  dripstone_caves: [...OVERWORLD_COMMON_KINDS],
  end_barrens: ['shulker'],
  end_highlands: ['shulker'],
  end_midlands: ['shulker'],
  eroded_badlands: [...OVERWORLD_COMMON_KINDS],
  flower_forest: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  forest: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  frozen_ocean: [...OVERWORLD_COMMON_KINDS, 'squid', 'drowned'],
  frozen_peaks: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  frozen_river: [...OVERWORLD_COMMON_KINDS, 'squid', 'drowned'],
  grove: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  ice_spikes: [...OVERWORLD_COMMON_KINDS],
  jagged_peaks: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  jungle: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  lukewarm_ocean: [...OVERWORLD_COMMON_KINDS, 'squid', 'drowned'],
  lush_caves: [...OVERWORLD_COMMON_KINDS],
  mangrove_swamp: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  meadow: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  mushroom_fields: [],
  nether_wastes: ['enderman', 'zombified_piglin', 'blaze', 'wither_skeleton', 'ghast'],
  ocean: [...OVERWORLD_COMMON_KINDS, 'squid', 'drowned'],
  old_growth_birch_forest: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  old_growth_pine_taiga: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  old_growth_spruce_taiga: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  pale_garden: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  plains: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  river: [...OVERWORLD_COMMON_KINDS, 'squid', 'drowned'],
  savanna_plateau: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  savanna: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  small_end_islands: ['shulker'],
  snowy_beach: [...OVERWORLD_COMMON_KINDS],
  snowy_plains: [...OVERWORLD_COMMON_KINDS],
  snowy_slopes: [...OVERWORLD_COMMON_KINDS],
  snowy_taiga: [...OVERWORLD_COMMON_KINDS],
  soul_sand_valley: ['enderman', 'zombified_piglin', 'blaze', 'wither_skeleton', 'ghast'],
  sparse_jungle: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  stony_peaks: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  stony_shore: [...OVERWORLD_COMMON_KINDS],
  sulfur_caves: [...OVERWORLD_COMMON_KINDS],
  sunflower_plains: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  swamp: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  taiga: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  the_end: ['shulker'],
  the_void: [],
  warm_ocean: [...OVERWORLD_COMMON_KINDS, 'squid', 'drowned'],
  warped_forest: ['enderman', 'zombified_piglin', 'blaze', 'wither_skeleton'],
  windswept_forest: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  windswept_gravelly_hills: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  windswept_hills: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  windswept_savanna: [...OVERWORLD_COMMON_KINDS, ...FARM_ANIMALS, 'chicken'],
  wooded_badlands: [...OVERWORLD_COMMON_KINDS],
}

export const biomeAllowsMob = (kind: EntityKind, biome: ChunkBiomeType): boolean =>
  MOB_BIOME_SPAWN_TABLE[biome].includes(kind)

/**
 * Everything the rule needs to know, and nothing it does not.
 *
 * Every field is somebody else's fact: three blocks and a light level from
 * mc-worldgen, the hour from mc-sim, the distance from mc-sim. That this type is
 * six lines long is the point — it is the bill the spawn rule presents to its
 * host, once per candidate cell.
 */
export type GhastBodySpace = 'clear'
export const GhastBodySpaceSchema: Schema.Codec<GhastBodySpace, unknown> = Schema.Literal('clear')

export type SpawnCandidate = {
  readonly dimension?: Dimension
  /** The block the mob would stand ON. */
  readonly groundBlock: BlockId
  /** The cell the mob's feet would occupy. */
  readonly footBlock: BlockId
  /** The cell above that. Mobs are two blocks tall (`terrain-spawn.ts:69`). */
  readonly headBlock: BlockId
  readonly ghastBodySpace?: GhastBodySpace
  /** Block light at the body cell, 0-15. An unavailable light read refuses the candidate. */
  readonly blockLight: number
  /** Raw sky light at the body cell, before time-of-day reduction. */
  readonly skyLight: SkyLightLevel
  /** Coarse biome read from the candidate's chunk column. */
  readonly biome: ChunkBiomeType
  /** mc-sim's fraction of the day, interpreted by this module's .55-.95 night window. */
  readonly timeOfDay: number
  /** Horizontal distance to the nearest player, in blocks. */
  readonly distanceToPlayerBlocksXZ: number
}

/**
 * Why a candidate was refused.
 *
 * A reason rather than a `false`, because a spawner that refuses everything and
 * a spawner that refuses everything FOR THE SAME REASON are different bugs, and
 * only the second is findable. `apps/preview-mining-site`'s arena screen prints
 * this word.
 *
 * Missing or malformed measurements are typed input failures.
 */
export type SpawnRefusal =
  | 'daylight'
  | 'too-close'
  | 'too-far'
  | 'not-a-surface'
  | 'obstructed'
  | 'too-bright'
  | 'wrong-dimension'
  | 'wrong-biome'

export type SpawnVerdict =
  | { readonly _tag: 'Spawn' }
  | { readonly _tag: 'Refused'; readonly reason: SpawnRefusal }

export type HostileSpawnInputFailure = DayNightInputFailure | Readonly<{
  _tag: 'InvalidSpawnCandidate'
  field: 'dimension' | 'distanceToPlayerBlocksXZ' | 'blockLight' | 'skyLight' | 'feetPosition'
}>

const REFUSED = (reason: SpawnRefusal): SpawnVerdict => ({ _tag: 'Refused', reason })
const isLightLevel = (value: number): boolean => Number.isInteger(value) && value >= 0 && value <= 15
const invalidMeasurement = (
  candidate: SpawnCandidate,
): HostileSpawnInputFailure | undefined => {
  const fields = ['distanceToPlayerBlocksXZ', 'blockLight', 'skyLight'] as const
  for (const field of fields) {
    const value = candidate[field]
    const valid = field === 'distanceToPlayerBlocksXZ'
      ? Number.isFinite(value) && value >= 0
      : isLightLevel(value)
    if (!valid) return { _tag: 'InvalidSpawnCandidate', field }
  }
  return undefined
}

// Valid but unregistered ids retain kernel's default capability values.
const isSpawnSurface = (block: BlockId): boolean =>
  Result.getOrUndefined(capabilityOfBlockId(block, 'validSpawnSurface')) === true

/**
 * May a hostile spawn here?
 *
 * TOTAL, deterministic, and ordered: the FIRST failing test is the reason
 * reported, so a cell that is bright, occupied and too far away answers
 * `too-far`. The order runs from the facts about the world (is it night, is the
 * player at the right distance) to the facts about the cell (ground, room,
 * light), because that is the order in which a spawner can cheaply stop —
 * everything before the first cell fact is decided once per attempt rather than
 * once per candidate.
 *
 * NOT decided here: whether the roster has room for another hostile, and which
 * mob it would be. See the module header.
 */
export const canHostileSpawnAt = (
  candidate: SpawnCandidate,
): SpawnVerdict | HostileSpawnInputFailure => {
  const measurement = invalidMeasurement(candidate)
  if (measurement !== undefined) return measurement

  const nightWindow = hostileSpawnsAllowed(candidate.timeOfDay)
  if (Result.isFailure(nightWindow)) return nightWindow.failure
  if (!nightWindow.success && candidate.skyLight > HOSTILE_SPAWN_MAX_DAY_SKY_LIGHT) {
    return REFUSED('daylight')
  }

  if (candidate.distanceToPlayerBlocksXZ < MIN_SPAWN_DISTANCE_BLOCKS) {
    return REFUSED('too-close')
  }

  if (candidate.distanceToPlayerBlocksXZ > MAX_SPAWN_DISTANCE_BLOCKS) {
    return REFUSED('too-far')
  }

  if (!isSpawnSurface(candidate.groundBlock)) {
    return REFUSED('not-a-surface')
  }

  // Two blocks of room. `isReplaceable` would be the wrong question here even
  // though it is the neighbouring capability: water and lava are both
  // replaceable, and neither is a place to stand. Kernel's `passable` is nearer
  // still and has the same defect for lava, so the conservative subset — air —
  // is what this rule asks for, and an aquatic spawn rule (the reference has
  // one, `terrain-spawn.ts:53-65`) will need its own test rather than a
  // widening of this one.
  if (candidate.footBlock !== AIR_BLOCK_ID || candidate.headBlock !== AIR_BLOCK_ID) {
    return REFUSED('obstructed')
  }

  if (candidate.blockLight !== HOSTILE_SPAWN_MAX_BLOCK_LIGHT) {
    return REFUSED('too-bright')
  }

  return { _tag: 'Spawn' }
}

export const canMobSpawnAt = (
  kind: EntityKind,
  candidate: SpawnCandidate,
): SpawnVerdict | HostileSpawnInputFailure => {
  if (Object.hasOwn(candidate, 'dimension') && candidate.dimension === undefined) {
    return { _tag: 'InvalidSpawnCandidate', field: 'dimension' }
  }
  const dimension = Object.hasOwn(candidate, 'dimension') ? candidate.dimension : 'overworld'
  if (
    dimension === undefined ||
    (dimension !== 'overworld' && dimension !== 'nether' && dimension !== 'end')
  ) return { _tag: 'InvalidSpawnCandidate', field: 'dimension' }
  if (!biomeAllowsMob(kind, candidate.biome)) return REFUSED('wrong-biome')
  if (!ecosystemDimensionAllows(kind, dimension)) return REFUSED('wrong-dimension')

  const passive = PASSIVE_MOB_KINDS.includes(kind as (typeof PASSIVE_MOB_KINDS)[number])
  const nether = dimension === 'nether'
  const footIsWater = Result.getOrUndefined(blockTypeOfId(candidate.footBlock)) === 'water'
  if (kind === 'squid' || kind === 'drowned') {
    const measurement = invalidMeasurement(candidate)
    if (measurement !== undefined) return measurement
    if (candidate.distanceToPlayerBlocksXZ < MIN_SPAWN_DISTANCE_BLOCKS) return REFUSED('too-close')
    if (candidate.distanceToPlayerBlocksXZ > MAX_SPAWN_DISTANCE_BLOCKS) return REFUSED('too-far')
    if (!footIsWater || Result.getOrUndefined(blockTypeOfId(candidate.headBlock)) !== 'water') return REFUSED('obstructed')
    if (kind === 'drowned') {
      const night = hostileSpawnsAllowed(candidate.timeOfDay)
      if (Result.isFailure(night)) return night.failure
      if (!night.success && candidate.skyLight > HOSTILE_SPAWN_MAX_DAY_SKY_LIGHT) return REFUSED('daylight')
      if (candidate.blockLight !== HOSTILE_SPAWN_MAX_BLOCK_LIGHT) return REFUSED('too-bright')
    }
    return { _tag: 'Spawn' }
  }
  if (!passive && !nether && kind !== 'shulker') {
    return canHostileSpawnAt(candidate)
  }

  const measurement = invalidMeasurement(candidate)
  if (measurement !== undefined) return measurement
  if (kind === 'bat' && (candidate.blockLight > 3 || candidate.skyLight > 3)) return REFUSED('too-bright')
  if (candidate.distanceToPlayerBlocksXZ < MIN_SPAWN_DISTANCE_BLOCKS) return REFUSED('too-close')
  if (candidate.distanceToPlayerBlocksXZ > MAX_SPAWN_DISTANCE_BLOCKS) return REFUSED('too-far')
  if (!isSpawnSurface(candidate.groundBlock)) return REFUSED('not-a-surface')
  if (candidate.footBlock !== AIR_BLOCK_ID || candidate.headBlock !== AIR_BLOCK_ID) return REFUSED('obstructed')
  if (kind === 'ghast' && candidate.ghastBodySpace !== 'clear') return REFUSED('obstructed')
  if (nether && candidate.blockLight !== HOSTILE_SPAWN_MAX_BLOCK_LIGHT) return REFUSED('too-bright')
  return { _tag: 'Spawn' }
}
