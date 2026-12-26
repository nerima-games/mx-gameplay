import { NonNegativeTickCount, PositionAxis, position, tickDuration, type Position } from '@nerima-games/mc-kernel'
import { EntityKind, MobMovementStateSchema, type Entity, type EntityId, type MobMovementState } from '@nerima-games/mc-sim'
import type { Dimension } from '@nerima-games/mc-worldgen'
import { Brand, Result, Schema } from 'effect'
import { CREEPER_KIND, ZOMBIE_KIND } from './hostile-combat.js'

export const SKELETON_KIND: EntityKind = EntityKind('skeleton')
export const SPIDER_KIND: EntityKind = EntityKind('spider')
export const COW_KIND: EntityKind = EntityKind('cow')
export const PIG_KIND: EntityKind = EntityKind('pig')
export const SHEEP_KIND: EntityKind = EntityKind('sheep')
export const CHICKEN_KIND: EntityKind = EntityKind('chicken')
export const ZOMBIFIED_PIGLIN_KIND: EntityKind = EntityKind('zombified_piglin')
export const BLAZE_KIND: EntityKind = EntityKind('blaze')
export const WITHER_SKELETON_KIND: EntityKind = EntityKind('wither_skeleton')
export const ENDERMAN_KIND: EntityKind = EntityKind('enderman')
export const ENDERMITE_KIND: EntityKind = EntityKind('endermite')
export const VILLAGER_KIND: EntityKind = EntityKind('villager')
export const WITCH_KIND: EntityKind = EntityKind('witch')
export const ZOMBIE_VILLAGER_KIND: EntityKind = EntityKind('zombie_villager')
export const SQUID_KIND: EntityKind = EntityKind('squid')
export const BAT_KIND: EntityKind = EntityKind('bat')
export const BEE_KIND: EntityKind = EntityKind('bee')
export const GHAST_KIND: EntityKind = EntityKind('ghast')
export const DROWNED_KIND: EntityKind = EntityKind('drowned')
export const SHULKER_KIND: EntityKind = EntityKind('shulker')

export const SKELETON_ATTACK_INTERVAL_TICKS = 60
export const SKELETON_ATTACK_DAMAGE = 3
export const SPIDER_ATTACK_DAMAGE = 2
export const SHULKER_ATTACK_RANGE_BLOCKS = 16
export const SHULKER_ATTACK_INTERVAL_TICKS = 60
export const SHULKER_ATTACK_DAMAGE = 4

export type MobMovementDistance = number & Brand.Brand<'MobMovementDistance'>
const mobMovementDistance = Brand.nominal<MobMovementDistance>()

const LEGACY_TICKS_PER_SECOND = 1 / Number(tickDuration)
const BLAZE_ATTACK_INTERVAL_TICKS = 60
const MELEE_ATTACK_INTERVAL_TICKS = 20
const motionPhaseTicks = (phase: number): number => Math.ceil(phase)

export type MobStateRepairFailure =
  | Readonly<{ _tag: 'MobMovementStateRepairFailure' }>
  | Readonly<{ _tag: 'MobBehaviourStateRepairFailure'; kind: EntityKind | 'creeper' | 'enderman' | 'zombie' | 'primed-tnt' | 'dropped-item' }>
  | Readonly<{
      _tag: 'EcosystemMobStateRepairFailure'
      field: '_tag' | 'attackCooldownTicks' | 'attackCooldownSecs' | 'motionPhase' | 'provoked' | 'movementGoal' | 'movement' | 'hasHeadProtection' | 'burningTicks' | 'beeStingTicks' | 'squidDryTicks' | 'animal'
    }>

const migrateLegacyEcosystemMobFields = (state: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => ({
  ...state,
  ...(!Object.hasOwn(state, 'hasHeadProtection') ? { hasHeadProtection: false } : {}),
  ...(!Object.hasOwn(state, 'burningTicks') ? { burningTicks: 0 } : {}),
})

const cooldownTicksFromPersisted = (
  state: Readonly<Record<string, unknown>>,
): Result.Result<number, MobStateRepairFailure> => {
  const hasTicks = Object.hasOwn(state, 'attackCooldownTicks')
  if (hasTicks) {
    const ticks = state['attackCooldownTicks']
    if (typeof ticks !== 'number' || !Number.isFinite(ticks) || ticks < 0 || ticks > Number.MAX_SAFE_INTEGER) {
      return Result.fail({ _tag: 'EcosystemMobStateRepairFailure', field: 'attackCooldownTicks' })
    }
    if (Object.hasOwn(state, 'attackCooldownSecs')) {
      const seconds = state['attackCooldownSecs']
      if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
        return Result.fail({ _tag: 'EcosystemMobStateRepairFailure', field: 'attackCooldownSecs' })
      }
    }
    return Result.succeed(Math.ceil(ticks))
  }
  if (!Object.hasOwn(state, 'attackCooldownSecs')) {
    return Result.fail({ _tag: 'EcosystemMobStateRepairFailure', field: 'attackCooldownTicks' })
  }
  const seconds = state['attackCooldownSecs']
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return Result.fail({ _tag: 'EcosystemMobStateRepairFailure', field: 'attackCooldownSecs' })
  }
  const ticks = Math.ceil(seconds * LEGACY_TICKS_PER_SECOND)
  return Number.isSafeInteger(ticks)
    ? Result.succeed(ticks)
    : Result.fail({ _tag: 'EcosystemMobStateRepairFailure', field: 'attackCooldownSecs' })
}

// Explicit fixed-length tuple annotations (not `ReadonlyArray<EntityKind>`) are
// deliberate on the spawn-kind tuples: `./entities/mob-frame`'s `HOSTILE_KINDS` and
// `./entities/mob-spawn-search` both need the non-empty TUPLE type these
// produce, not a widened array — see `HOSTILE_KINDS`' own explicit
// `readonly [EntityKind, ...]` annotation, which a plain array-typed source
// would no longer satisfy at its direct (non-spread) use in the ternary in
// `searchSpawnCandidates`.
export const PASSIVE_MOB_KINDS: readonly [EntityKind, EntityKind, EntityKind, EntityKind, EntityKind, EntityKind, EntityKind] = [
  COW_KIND,
  PIG_KIND,
  SHEEP_KIND,
  CHICKEN_KIND,
  SQUID_KIND,
  BAT_KIND,
  BEE_KIND,
]
/** The animals Java never removes for being far from the player. Bats and squid are not among them. */
export const PERSISTENT_MOB_KINDS: ReadonlyArray<EntityKind> = [COW_KIND, PIG_KIND, SHEEP_KIND, CHICKEN_KIND, BEE_KIND]
export const OVERWORLD_ECOSYSTEM_HOSTILE_KINDS: readonly [EntityKind, EntityKind, EntityKind, EntityKind, EntityKind] = [SKELETON_KIND, SPIDER_KIND, WITCH_KIND, ZOMBIE_VILLAGER_KIND, DROWNED_KIND]
export const NETHER_ECOSYSTEM_HOSTILE_KINDS: readonly [EntityKind, EntityKind, EntityKind, EntityKind] = [
  ZOMBIFIED_PIGLIN_KIND,
  BLAZE_KIND,
  GHAST_KIND,
  WITHER_SKELETON_KIND,
]
/** Kinds that spawn naturally only inside a Nether fortress. */
export const FORTRESS_MOB_KINDS: ReadonlyArray<EntityKind> = [BLAZE_KIND, WITHER_SKELETON_KIND]
export const NETHER_HOSTILE_KINDS: readonly [EntityKind, EntityKind, EntityKind, EntityKind, EntityKind] = [
  ENDERMAN_KIND,
  ...NETHER_ECOSYSTEM_HOSTILE_KINDS,
]
export const ECOSYSTEM_MOB_KINDS: ReadonlyArray<EntityKind> = [
  ...OVERWORLD_ECOSYSTEM_HOSTILE_KINDS,
  ...PASSIVE_MOB_KINDS,
  ...NETHER_ECOSYSTEM_HOSTILE_KINDS,
  ENDERMITE_KIND,
]

export type MobMovementPolicy =
  | Readonly<{ _tag: 'FleeOrWander'; fleeWithin: MobMovementDistance; fleeDistance: MobMovementDistance; wanderRadius: MobMovementDistance }>
  | Readonly<{ _tag: 'Approach'; attackDistance: MobMovementDistance; followRange: MobMovementDistance }>
  | Readonly<{ _tag: 'RangedSpacing'; minDistance: MobMovementDistance; maxDistance: MobMovementDistance; followRange: MobMovementDistance }>
  | Readonly<{ _tag: 'ProvokedApproach'; attackDistance: MobMovementDistance; followRange: MobMovementDistance }>

const WANDER_RADIUS = mobMovementDistance(4)
const PASSIVE_MOVEMENT_POLICY: MobMovementPolicy = {
  _tag: 'FleeOrWander', fleeWithin: mobMovementDistance(8), fleeDistance: mobMovementDistance(8), wanderRadius: WANDER_RADIUS,
}
const VILLAGER_MOVEMENT_POLICY: MobMovementPolicy = {
  _tag: 'Approach', attackDistance: mobMovementDistance(1.5), followRange: mobMovementDistance(16),
}

/** Per-kind movement decisions; SM3 owns the path and physical step that follows. */
export const MOB_MOVEMENT_POLICIES: ReadonlyMap<EntityKind, MobMovementPolicy> = new Map<EntityKind, MobMovementPolicy>([
  [COW_KIND, PASSIVE_MOVEMENT_POLICY],
  [PIG_KIND, PASSIVE_MOVEMENT_POLICY],
  [SHEEP_KIND, PASSIVE_MOVEMENT_POLICY],
  [CHICKEN_KIND, PASSIVE_MOVEMENT_POLICY],
  [SQUID_KIND, PASSIVE_MOVEMENT_POLICY],
  [BAT_KIND, PASSIVE_MOVEMENT_POLICY],
  [BEE_KIND, { _tag: 'ProvokedApproach', attackDistance: mobMovementDistance(1.5), followRange: mobMovementDistance(16) }],
  [GHAST_KIND, { _tag: 'RangedSpacing', minDistance: mobMovementDistance(8), maxDistance: mobMovementDistance(32), followRange: mobMovementDistance(48) }],
  [DROWNED_KIND, { _tag: 'Approach', attackDistance: mobMovementDistance(1.5), followRange: mobMovementDistance(35) }],
  [ZOMBIE_KIND, { _tag: 'Approach', attackDistance: mobMovementDistance(1.5), followRange: mobMovementDistance(35) }],
  [ZOMBIE_VILLAGER_KIND, { _tag: 'Approach', attackDistance: mobMovementDistance(1.5), followRange: mobMovementDistance(35) }],
  [WITCH_KIND, { _tag: 'RangedSpacing', minDistance: mobMovementDistance(8), maxDistance: mobMovementDistance(16), followRange: mobMovementDistance(16) }],
  [CREEPER_KIND, { _tag: 'Approach', attackDistance: mobMovementDistance(3), followRange: mobMovementDistance(16) }],
  [SPIDER_KIND, { _tag: 'Approach', attackDistance: mobMovementDistance(1.5), followRange: mobMovementDistance(16) }],
  [SKELETON_KIND, { _tag: 'RangedSpacing', minDistance: mobMovementDistance(8), maxDistance: mobMovementDistance(16), followRange: mobMovementDistance(16) }],
  [BLAZE_KIND, { _tag: 'RangedSpacing', minDistance: mobMovementDistance(8), maxDistance: mobMovementDistance(24), followRange: mobMovementDistance(48) }],
  [ZOMBIFIED_PIGLIN_KIND, { _tag: 'ProvokedApproach', attackDistance: mobMovementDistance(1.5), followRange: mobMovementDistance(35) }],
  [WITHER_SKELETON_KIND, { _tag: 'Approach', attackDistance: mobMovementDistance(1.5), followRange: mobMovementDistance(35) }],
  [ENDERMAN_KIND, { _tag: 'ProvokedApproach', attackDistance: mobMovementDistance(1.5), followRange: mobMovementDistance(64) }],
  [ENDERMITE_KIND, { _tag: 'Approach', attackDistance: mobMovementDistance(1.5), followRange: mobMovementDistance(16) }],
  [VILLAGER_KIND, VILLAGER_MOVEMENT_POLICY],
])

/** Hostile walkers that roam while nobody is theirs to chase, instead of standing where they spawned. */
const IDLE_WANDERER_KINDS: ReadonlySet<EntityKind> = new Set([
  ZOMBIE_KIND, ZOMBIE_VILLAGER_KIND, SKELETON_KIND, WITHER_SKELETON_KIND, CREEPER_KIND, SPIDER_KIND, WITCH_KIND,
  ZOMBIFIED_PIGLIN_KIND, ENDERMITE_KIND,
])

/** Mobs that keep shooting while they back away from a target nearer than their spacing band. */
const CLOSE_RANGE_SHOOTER_KINDS: ReadonlySet<EntityKind> = new Set([WITCH_KIND, SKELETON_KIND])

const movementPolicyFor = (kind: EntityKind): MobMovementPolicy | undefined => MOB_MOVEMENT_POLICIES.get(kind)

const validPosition = (value: unknown): value is Position => {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<Position>
  const validAxis = (axis: unknown): axis is number =>
    typeof axis === 'number' && Number.isFinite(axis) && Number.isSafeInteger(Math.floor(axis))
  return validAxis(candidate.x) && validAxis(candidate.y) && validAxis(candidate.z)
}

/**
 * Successful validations by input object. Failures are never kept, so this is
 * sound only while a movement state that passed is not mutated in place.
 */
const validatedMovementStates = new WeakMap<object, Result.Result<MobMovementState, MobStateRepairFailure>>()

export const repairMobMovementState = (
  value: unknown,
): Result.Result<MobMovementState | undefined, MobStateRepairFailure> => {
  if (value === undefined) return Result.succeed(undefined)
  const known = validatedMovementStates.get(value as object)
  if (known !== undefined) return known
  const decoded = Schema.decodeUnknownResult(MobMovementStateSchema)(value)
  if (decoded._tag !== 'Success') return Result.fail({ _tag: 'MobMovementStateRepairFailure' })
  const validated = Result.succeed(decoded.success)
  validatedMovementStates.set(value as object, validated)
  return validated
}

export type EcosystemMobState = {
  readonly _tag: 'EcosystemMob'
  readonly attackCooldownTicks: number
  readonly motionPhase: number
  readonly provoked: boolean
  readonly movementGoal?: Position
  readonly movement?: MobMovementState
  readonly hasHeadProtection: boolean
  readonly burningTicks: NonNegativeTickCount
  readonly beeStingTicks?: NonNegativeTickCount
  readonly squidDryTicks?: NonNegativeTickCount
  readonly animal?: AnimalState
}

export type AnimalState = Readonly<{
  growthTicks: NonNegativeTickCount
  loveTicks: NonNegativeTickCount
  breedingCooldownTicks: NonNegativeTickCount
  sheared: boolean
}>

export const initialAnimalState = (): AnimalState => ({
  growthTicks: NonNegativeTickCount(0),
  loveTicks: NonNegativeTickCount(0),
  breedingCooldownTicks: NonNegativeTickCount(0),
  sheared: false,
})

const isAnimalRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const repairAnimalState = (value: unknown): AnimalState | undefined => {
  if (!isAnimalRecord(value)) return undefined
  const state = value
  if (Object.keys(state).some((key) => !['growthTicks', 'loveTicks', 'breedingCooldownTicks', 'sheared'].includes(key))) return undefined
  const { growthTicks, loveTicks, breedingCooldownTicks, sheared } = state
  if (typeof growthTicks !== 'number' || !Number.isSafeInteger(growthTicks) || growthTicks < 0 || growthTicks > 24000 ||
    typeof loveTicks !== 'number' || !Number.isSafeInteger(loveTicks) || loveTicks < 0 || loveTicks > 600 ||
    typeof breedingCooldownTicks !== 'number' || !Number.isSafeInteger(breedingCooldownTicks) || breedingCooldownTicks < 0 || breedingCooldownTicks > 6000 ||
    typeof sheared !== 'boolean') return undefined
  return { growthTicks: NonNegativeTickCount(growthTicks), loveTicks: NonNegativeTickCount(loveTicks),
    breedingCooldownTicks: NonNegativeTickCount(breedingCooldownTicks), sheared }
}

export const initialEcosystemMobState = (): EcosystemMobState => ({
  _tag: 'EcosystemMob',
  attackCooldownTicks: 0,
  motionPhase: 0,
  provoked: false,
  hasHeadProtection: false,
  burningTicks: NonNegativeTickCount(0),
})

export const repairEcosystemMobState = (
  value: unknown,
  fieldPresent: boolean = value !== undefined,
): Result.Result<EcosystemMobState | undefined, MobStateRepairFailure> => {
  if (value === undefined) {
    return fieldPresent
      ? Result.fail({ _tag: 'EcosystemMobStateRepairFailure', field: '_tag' })
      : Result.succeed(undefined)
  }
  if (typeof value !== 'object' || value === null || (value as { _tag?: unknown })._tag !== 'EcosystemMob') {
    return Result.fail({ _tag: 'EcosystemMobStateRepairFailure', field: '_tag' })
  }
  const state = migrateLegacyEcosystemMobFields(value as Readonly<Record<string, unknown>>)
  const cooldownTicks = cooldownTicksFromPersisted(state)
  if (Result.isFailure(cooldownTicks)) return Result.fail(cooldownTicks.failure)
  const motionPhase = state['motionPhase']
  if (typeof motionPhase !== 'number' || !Number.isFinite(motionPhase) || motionPhase < 0 ||
    Math.ceil(motionPhase) > Number.MAX_SAFE_INTEGER) {
    return Result.fail({ _tag: 'EcosystemMobStateRepairFailure', field: 'motionPhase' })
  }
  const provoked = state['provoked']
  if (typeof provoked !== 'boolean') {
    return Result.fail({ _tag: 'EcosystemMobStateRepairFailure', field: 'provoked' })
  }
  const hasHeadProtection = state['hasHeadProtection']
  if (typeof hasHeadProtection !== 'boolean') {
    return Result.fail({ _tag: 'EcosystemMobStateRepairFailure', field: 'hasHeadProtection' })
  }
  const burningTicks = state['burningTicks']
  if (typeof burningTicks !== 'number' || !Number.isSafeInteger(burningTicks) || burningTicks < 0 || burningTicks > 160) {
    return Result.fail({ _tag: 'EcosystemMobStateRepairFailure', field: 'burningTicks' })
  }
  const beeStingTicks = state['beeStingTicks']
  if (Object.hasOwn(state, 'beeStingTicks') &&
    (typeof beeStingTicks !== 'number' || !Number.isSafeInteger(beeStingTicks) || beeStingTicks < 0 || beeStingTicks > 1200)) {
    return Result.fail({ _tag: 'EcosystemMobStateRepairFailure', field: 'beeStingTicks' })
  }
  const squidDryTicks = state['squidDryTicks']
  if (Object.hasOwn(state, 'squidDryTicks') &&
    (typeof squidDryTicks !== 'number' || !Number.isSafeInteger(squidDryTicks) || squidDryTicks < 0)) {
    return Result.fail({ _tag: 'EcosystemMobStateRepairFailure', field: 'squidDryTicks' })
  }
  const animal = Object.hasOwn(state, 'animal') ? repairAnimalState(state['animal']) : undefined
  if (Object.hasOwn(state, 'animal') && animal === undefined) {
    return Result.fail({ _tag: 'EcosystemMobStateRepairFailure', field: 'animal' })
  }
  let goal: Position | undefined
  if (Object.hasOwn(state, 'movementGoal')) {
    if (!validPosition(state['movementGoal'])) {
      return Result.fail({ _tag: 'EcosystemMobStateRepairFailure', field: 'movementGoal' })
    }
    const movementGoal = state['movementGoal']
    goal = position(
      PositionAxis(movementGoal.x),
      PositionAxis(movementGoal.y),
      PositionAxis(movementGoal.z),
    )
  }
  const movementResult = repairMobMovementState(state['movement'])
  if (Result.isFailure(movementResult)) {
    return Result.fail({ _tag: 'EcosystemMobStateRepairFailure', field: 'movement' })
  }
  if (Object.hasOwn(state, 'movement') && movementResult.success === undefined) {
    return Result.fail({ _tag: 'EcosystemMobStateRepairFailure', field: 'movement' })
  }
  return Result.succeed({
    _tag: 'EcosystemMob',
    attackCooldownTicks: cooldownTicks.success,
    motionPhase: motionPhaseTicks(motionPhase),
    provoked,
    ...(goal === undefined ? {} : { movementGoal: goal }),
    ...(movementResult.success === undefined ? {} : { movement: movementResult.success }),
    hasHeadProtection,
    burningTicks: NonNegativeTickCount(burningTicks),
    ...(typeof beeStingTicks === 'number' ? { beeStingTicks: NonNegativeTickCount(beeStingTicks) } : {}),
    ...(typeof squidDryTicks === 'number' ? { squidDryTicks: NonNegativeTickCount(squidDryTicks) } : {}),
    ...(animal === undefined ? {} : { animal }),
  })
}

export const ecosystemDimensionAllows = (kind: EntityKind, dimension: Dimension): boolean => {
  if (kind === SHULKER_KIND) return dimension === 'end'
  if (kind === ENDERMITE_KIND) return true
  if (kind === ENDERMAN_KIND) return dimension === 'overworld' || dimension === 'nether'
  return NETHER_HOSTILE_KINDS.includes(kind as (typeof NETHER_HOSTILE_KINDS)[number])
    ? dimension === 'nether'
    : dimension === 'overworld'
}

export type EcosystemAttack = {
  readonly _tag: 'MobAttack'
  readonly attackerKind: EntityKind
  readonly mode: 'melee' | 'projectile'
  readonly damage: number
}

export type EcosystemMobStep = {
  readonly state: EcosystemMobState
  readonly feetPosition: Position
  readonly attack?: EcosystemAttack
  readonly jumping: boolean
}

const distanceXZ = (a: Position, b: Position): number => Math.hypot(a.x - b.x, a.z - b.z)
const distanceXYZ = (a: Position, b: Position): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const distanceForMob = (kind: EntityKind, a: Position, b: Position): number =>
  kind === DROWNED_KIND || kind === BEE_KIND || kind === GHAST_KIND ? distanceXYZ(a, b) : distanceXZ(a, b)

const positionAt = (self: Position, x: number, z: number): Position => {
  return position(PositionAxis(x), self.y, PositionAxis(z))
}

const atDistanceAwayFrom = (self: Position, target: Position, distance: number, phase: number): Position => {
  const dx = self.x - target.x
  const dz = self.z - target.z
  const length = Math.hypot(dx, dz)
  const angle = phase * 2.399963229728653
  const directionX = length === 0 ? Math.cos(angle) : dx / length
  const directionZ = length === 0 ? Math.sin(angle) : dz / length
  return positionAt(self, self.x + directionX * distance, self.z + directionZ * distance)
}

const WANDER_TURN_INTERVAL_TICKS = 60
const wanderGoal = (kind: EntityKind, self: Position, phase: number, radius: number): Position => {
  const direction = Math.floor(phase / WANDER_TURN_INTERVAL_TICKS) * 2.399963229728653
  const volumetric = kind === SQUID_KIND || kind === BAT_KIND || kind === BEE_KIND
  const y = volumetric ? self.y + 2 * Math.sin(direction + 1) : self.y
  return position(PositionAxis(self.x + Math.cos(direction) * radius), PositionAxis(y), PositionAxis(self.z + Math.sin(direction) * radius))
}

const WANDER_HEADINGS = 8

/**
 * Where a wandering walker may head, starting with `goal` itself. Empty when
 * `goal` is not this tick's wander goal or the kind does not walk.
 */
export const wanderHeadings = (kind: EntityKind, state: EcosystemMobState, self: Position, goal: Position): ReadonlyArray<Position> => {
  const policy = movementPolicyFor(kind)
  const radius = policy?._tag === 'FleeOrWander'
    ? kind === SQUID_KIND || kind === BAT_KIND ? undefined : policy.wanderRadius
    : IDLE_WANDERER_KINDS.has(kind) ? WANDER_RADIUS : undefined
  if (radius === undefined) return []
  const phase = motionPhaseTicks(state.motionPhase)
  const headings = Array.from({ length: WANDER_HEADINGS }, (_, turn) =>
    wanderGoal(kind, self, phase + turn * WANDER_TURN_INTERVAL_TICKS, radius))
  const current = headings[0]!
  return current.x === goal.x && current.y === goal.y && current.z === goal.z ? headings : []
}

export const movementGoalForEcosystemMob = (
  kind: EntityKind,
  state: EcosystemMobState,
  self: Position,
  target: Position | undefined,
  phase: NonNegativeTickCount = NonNegativeTickCount(state.motionPhase),
): Position => {
  const policy = movementPolicyFor(kind)
  if (policy === undefined) return self
  const distance = target === undefined ? Number.POSITIVE_INFINITY : distanceForMob(kind, self, target)
  const idleGoal = (): Position => IDLE_WANDERER_KINDS.has(kind) ? wanderGoal(kind, self, phase, WANDER_RADIUS) : self
  switch (policy._tag) {
    case 'FleeOrWander':
      return target !== undefined && distance < policy.fleeWithin
        ? atDistanceAwayFrom(self, target, policy.fleeDistance, phase)
        : wanderGoal(kind, self, phase, policy.wanderRadius)
    case 'Approach':
      if (target === undefined || distance > policy.followRange) return idleGoal()
      return (distanceXYZ(self, target) > policy.attackDistance || (kind === SPIDER_KIND && target.y > self.y))
        ? target
        : self
    case 'RangedSpacing':
      if (target === undefined || distance > policy.followRange) return idleGoal()
      if (distance < policy.minDistance) return atDistanceAwayFrom(self, target, policy.minDistance, phase)
      return distance > policy.maxDistance ? target : self
    case 'ProvokedApproach':
      if (kind === BEE_KIND && !state.provoked) return wanderGoal(kind, self, phase, 4)
      if (!state.provoked || target === undefined || distance > policy.followRange) return idleGoal()
      return distanceXYZ(self, target) > policy.attackDistance ? target : self
    /* v8 ignore start */
    default: {
      const exhaustive: never = policy
      return exhaustive
    }
    /* v8 ignore stop */
  }
}

const MOB_MELEE_DAMAGE: ReadonlyMap<EntityKind, number> = new Map([
  [SPIDER_KIND, SPIDER_ATTACK_DAMAGE],
  [ENDERMITE_KIND, 2],
  [ZOMBIE_KIND, 3],
  [ZOMBIE_VILLAGER_KIND, 3],
  [DROWNED_KIND, 3],
  [BEE_KIND, 2],
  [ZOMBIFIED_PIGLIN_KIND, 5],
  [WITHER_SKELETON_KIND, 8],
  [ENDERMAN_KIND, 7],
])

export const isWithinMobMeleeRange = (kind: EntityKind, self: Position, target: Position): boolean => {
  const policy = movementPolicyFor(kind)
  return MOB_MELEE_DAMAGE.has(kind) && policy !== undefined &&
    (policy._tag === 'Approach' || policy._tag === 'ProvokedApproach') &&
    distanceXYZ(self, target) <= policy.attackDistance
}

export const stepMobMeleeAttack = (
  kind: EntityKind,
  state: EcosystemMobState,
  self: Position,
  target: Position | undefined,
  canAttack: boolean,
): Readonly<{ state: EcosystemMobState; attack: EcosystemAttack | undefined }> => {
  const cooldown = Math.max(0, state.attackCooldownTicks - 1)
  const next = cooldown === state.attackCooldownTicks ? state : { ...state, attackCooldownTicks: cooldown }
  const damage = MOB_MELEE_DAMAGE.get(kind)
  if (!canAttack || cooldown !== 0 || target === undefined || damage === undefined ||
    !isWithinMobMeleeRange(kind, self, target)) return { state: next, attack: undefined }
  return {
    state: { ...next, attackCooldownTicks: MELEE_ATTACK_INTERVAL_TICKS },
    attack: { _tag: 'MobAttack', attackerKind: kind, mode: 'melee', damage },
  }
}

export const stepEcosystemMob = (
  kind: EntityKind,
  state: EcosystemMobState,
  self: Position,
  target: Position | undefined,
  _deltaSecs: number,
): EcosystemMobStep => {
  const policy = movementPolicyFor(kind)
  const melee = stepMobMeleeAttack(kind, state, self, target,
    policy?._tag !== 'ProvokedApproach' || state.provoked)
  const cooldown = melee.state.attackCooldownTicks
  const currentPhase = motionPhaseTicks(state.motionPhase)
  const phase = NonNegativeTickCount(currentPhase === Number.MAX_SAFE_INTEGER ? currentPhase : currentPhase + 1)
  const distance = target === undefined ? Number.POSITIVE_INFINITY : distanceForMob(kind, self, target)
  const movementGoal = movementGoalForEcosystemMob(kind, state, self, target, phase)
  const nextState = (attackCooldownTicks = cooldown): EcosystemMobState => ({
    ...state,
    attackCooldownTicks,
    motionPhase: phase,
    movementGoal,
    ...(kind === BEE_KIND && state.beeStingTicks !== undefined
      ? { beeStingTicks: NonNegativeTickCount(Math.max(0, state.beeStingTicks - 1)) }
      : {}),
    ...(state.animal === undefined ? {} : { animal: {
      ...state.animal,
      growthTicks: NonNegativeTickCount(Math.max(0, state.animal.growthTicks - 1)),
      loveTicks: NonNegativeTickCount(Math.max(0, state.animal.loveTicks - 1)),
      breedingCooldownTicks: NonNegativeTickCount(Math.max(0, state.animal.breedingCooldownTicks - 1)),
    } }),
  })
  const attack = (mode: 'melee' | 'projectile', damage: number, resetTicks: number): EcosystemMobStep => ({
    state: nextState(resetTicks), feetPosition: self, jumping: kind === SPIDER_KIND,
    attack: { _tag: 'MobAttack', attackerKind: kind, mode, damage },
  })

  if (PASSIVE_MOB_KINDS.includes(kind as (typeof PASSIVE_MOB_KINDS)[number]) && kind !== BEE_KIND) {
    return { state: nextState(), feetPosition: self, jumping: false }
  }
  if (kind === BEE_KIND && state.beeStingTicks !== undefined) return { state: nextState(), feetPosition: self, jumping: false }
  if (target === undefined) return { state: nextState(), feetPosition: self, jumping: false }
  if (policy === undefined) return { state: nextState(), feetPosition: self, jumping: false }
  if (policy._tag === 'ProvokedApproach' && !state.provoked) return { state: nextState(), feetPosition: self, jumping: false }
  if (policy._tag === 'RangedSpacing' && cooldown === 0 && (CLOSE_RANGE_SHOOTER_KINDS.has(kind) || distance >= policy.minDistance) && distance <= policy.maxDistance)
    return attack(
      'projectile',
      kind === BLAZE_KIND ? 6 : SKELETON_ATTACK_DAMAGE,
      kind === BLAZE_KIND ? BLAZE_ATTACK_INTERVAL_TICKS : SKELETON_ATTACK_INTERVAL_TICKS,
    )
  if (melee.attack !== undefined) return {
    state: nextState(), feetPosition: self, jumping: kind === SPIDER_KIND, attack: melee.attack,
  }
  return { state: nextState(), feetPosition: self, jumping: kind === SPIDER_KIND && distance > 1.5 }
}

export const propagatedPiglinProvocation = <S>(
  entities: ReadonlyArray<Entity<S>>,
  attackedPiglinIds: ReadonlySet<EntityId>,
  radius = 16,
): ReadonlySet<EntityId> => {
  const attacked = entities.filter((entity) => entity.kind === ZOMBIFIED_PIGLIN_KIND && attackedPiglinIds.has(entity.id))
  return new Set(entities.filter((entity) => entity.kind === ZOMBIFIED_PIGLIN_KIND && attacked.some((origin) => distanceXZ(origin.feetPosition, entity.feetPosition) <= radius)).map((entity) => entity.id))
}
