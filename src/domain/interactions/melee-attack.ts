import {
  DamageAmountSchema,
  DamageCauseSchema,
  AttackRangeDistance,
  DimensionIdSchema,
  DomainEventSchema,
  ENTITY_TYPES,
  EntityIdSchema,
  isItemType,
  PositionAxis,
  SimulationTickSchema,
  WorldPositionSchema,
  position,
  type Dimension,
  type DomainEvent,
  type ItemType,
  type Position,
  type SimulationTick,
} from '@nerima-games/mc-kernel'
import {
  EYE_LEVEL_OFFSET,
  IntentPayloadSchema,
  type Entity,
  type IntentPayload,
  type PlayerPose,
  type StorageLocation,
} from '@nerima-games/mc-sim'
import { Brand, Result, Schema } from 'effect'
import type { MobBehaviour } from '../entities/mob-frame.js'
import type { AttackDamageBonus } from '../status-effect.js'
import {
  DamageImmunityStateSchema,
  resolveDamageWithInvulnerability,
  type DamageImmunityState,
} from '../mob/hostile-combat.js'
import { playerLookVector } from '../player-look-vector.js'
import { knockbackDirection, KnockbackDirectionSchema, type KnockbackDirection } from './knockback.js'
import { shotTargetWithCandidate, type ShotHit } from './bow-shot.js'

/** Vanilla-style survival melee reach, measured from the player's eye position. */
export const DEFAULT_MELEE_REACH: AttackRangeDistance = AttackRangeDistance(3)

/** Damage dealt by an unarmed primary attack. */
export const DEFAULT_MELEE_DAMAGE = 1

const SWORD_MELEE_DAMAGE: Readonly<Partial<Record<ItemType, number>>> = {
  wooden_sword: 4,
  gold_sword: 4,
  stone_sword: 5,
  iron_sword: 6,
  diamond_sword: 7,
  netherite_sword: 8,
}

const TOOL_MELEE_DAMAGE: Readonly<Partial<Record<ItemType, number>>> = {
  wooden_axe: 7,
  gold_axe: 7,
  stone_axe: 9,
  iron_axe: 9,
  diamond_axe: 9,
  netherite_axe: 10,
  wooden_pickaxe: 2,
  gold_pickaxe: 2,
  stone_pickaxe: 3,
  iron_pickaxe: 4,
  diamond_pickaxe: 5,
  netherite_pickaxe: 6,
  wooden_shovel: 2.5,
  gold_shovel: 2.5,
  stone_shovel: 3.5,
  iron_shovel: 4.5,
  diamond_shovel: 5.5,
  netherite_shovel: 6.5,
  wooden_hoe: 1,
  gold_hoe: 1,
  stone_hoe: 1,
  iron_hoe: 1,
  diamond_hoe: 1,
  netherite_hoe: 1,
}

const TOOL_ATTACK_SPEED: Readonly<Partial<Record<ItemType, number>>> = {
  wooden_axe: 0.8,
  gold_axe: 1,
  stone_axe: 0.8,
  iron_axe: 0.9,
  diamond_axe: 1,
  netherite_axe: 1,
  wooden_pickaxe: 1.2,
  gold_pickaxe: 1.2,
  stone_pickaxe: 1.2,
  iron_pickaxe: 1.2,
  diamond_pickaxe: 1.2,
  netherite_pickaxe: 1.2,
  wooden_shovel: 1,
  gold_shovel: 1,
  stone_shovel: 1,
  iron_shovel: 1,
  diamond_shovel: 1,
  netherite_shovel: 1,
  wooden_hoe: 1,
  gold_hoe: 1,
  stone_hoe: 2,
  iron_hoe: 3,
  diamond_hoe: 4,
  netherite_hoe: 4,
}

export const DEFAULT_MELEE_ATTACK_SPEED = 4
export const MELEE_ATTACK_COOLDOWN_TICKS_PER_SECOND = 20
export const MIN_ATTACK_COOLDOWN_FOR_CRITICAL = 0.848

type MeleeCooldownTicksValue = Brand.Brand<'MeleeCooldownTicks'>
export type MeleeCooldownTicks = number & MeleeCooldownTicksValue

export const MeleeCooldownTicksSchema: Schema.Codec<MeleeCooldownTicks, number> = Schema.Int
  .check(Schema.isGreaterThanOrEqualTo(0))
  .pipe(Schema.brand('MeleeCooldownTicks'))

const MeleeAttackCooldownInputSchema: Schema.ConstraintDecoder<{
  attackSpeed: number
  ticksSinceLastAttack: MeleeCooldownTicks
}> = Schema.Struct({
  attackSpeed: Schema.Finite.check(Schema.isGreaterThan(0)),
  ticksSinceLastAttack: MeleeCooldownTicksSchema,
})

export const MeleeAttackCooldownSchema: Schema.ConstraintDecoder<{
  charge: number
  damageMultiplier: number
}> = Schema.Struct({
  charge: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(1)),
  damageMultiplier: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0.2), Schema.isLessThanOrEqualTo(1)),
})

export type MeleeAttackCooldown = Schema.Schema.Type<typeof MeleeAttackCooldownSchema>
export type MeleeAttackCooldownError = 'invalid-input'

const meleeAttackSpeedForItem = (item: ItemType | null | undefined): number =>
  item === null || item === undefined
    ? DEFAULT_MELEE_ATTACK_SPEED
    : item.endsWith('_sword')
      ? 1.6
      : (TOOL_ATTACK_SPEED[item] ?? DEFAULT_MELEE_ATTACK_SPEED)

export const meleeAttackCooldown = (input: unknown): Result.Result<MeleeAttackCooldown, MeleeAttackCooldownError> => {
  const decoded = Schema.decodeUnknownResult(MeleeAttackCooldownInputSchema, {
    onExcessProperty: 'error',
  })(input)
  if (Result.isFailure(decoded)) return Result.fail('invalid-input')

  const cooldownTicks = MELEE_ATTACK_COOLDOWN_TICKS_PER_SECOND / decoded.success.attackSpeed
  const charge = Math.min(1, (decoded.success.ticksSinceLastAttack + 0.5) / cooldownTicks)
  return Result.succeed({
    charge,
    damageMultiplier: 0.2 + 0.8 * charge ** 2,
  })
}

export const meleeAttackCooldownForItem = (
  item: ItemType | null | undefined,
  ticksSinceLastAttack: unknown,
): Result.Result<MeleeAttackCooldown, MeleeAttackCooldownError> => {
  if (item !== null && item !== undefined && !isItemType(item)) return Result.fail('invalid-input')
  return meleeAttackCooldown({
    attackSpeed: meleeAttackSpeedForItem(item),
    ticksSinceLastAttack,
  })
}

/** Damage for the held item; bare hands and non-weapon items use the unarmed value. */
const meleeDamageForKnownItem = (item: ItemType | null | undefined, critical: boolean): number => {
  const base = item === null || item === undefined
    ? DEFAULT_MELEE_DAMAGE
    : (SWORD_MELEE_DAMAGE[item] ?? TOOL_MELEE_DAMAGE[item] ?? DEFAULT_MELEE_DAMAGE)
  return critical ? base * 1.5 : base
}

export const meleeDamageForItem = (
  item: ItemType | null | undefined,
  critical = false,
): Result.Result<number, 'invalid-input'> => {
  if (item !== null && item !== undefined && !isItemType(item)) return Result.fail('invalid-input')
  return Result.succeed(meleeDamageForKnownItem(item, critical))
}

type MeleeFallDistanceValue = Brand.Brand<'MeleeFallDistance'>
export type MeleeFallDistance = number & MeleeFallDistanceValue

/** Blocks fallen since the attacker last touched the ground, as `Entity#fallDistance` reports it. */
export const MeleeFallDistanceSchema: Schema.Codec<MeleeFallDistance, number> = Schema.Finite
  .check(Schema.isGreaterThanOrEqualTo(0))
  .pipe(Schema.brand('MeleeFallDistance'))

/**
 * Attacker motion state the host owns. The stage adds the conditions it can derive itself (blindness);
 * `passenger` is host state because vehicle occupants are host-chosen ids with no link to the player avatar.
 */
export type MeleeAttackMotion = Readonly<{
  onGround: boolean
  fallDistance: MeleeFallDistance
  onClimbable: boolean
  inWater: boolean
  sprinting: boolean
  passenger: boolean
}>

const MeleeAttackMotionSchema: Schema.ConstraintDecoder<MeleeAttackMotion> = Schema.Struct({
  onGround: Schema.Boolean,
  fallDistance: MeleeFallDistanceSchema,
  onClimbable: Schema.Boolean,
  inWater: Schema.Boolean,
  sprinting: Schema.Boolean,
  passenger: Schema.Boolean,
})

export type MeleeAttackRequest = {
  /** Correlates host-facing completion results. Legacy callers may omit it. */
  readonly requestId?: string
  readonly origin: Position
  readonly direction: Position
  readonly reach: AttackRangeDistance
  readonly damage: number
  /** Selected weapon slot used for atomic durability wear by the interactions stage. */
  readonly toolLocation?: StorageLocation
  /** Host raycast distance to terrain. A target at or beyond it is blocked. */
  readonly hitDistance?: number
  /**
   * Attacker motion for the vanilla critical-hit conditions. Omitting it means the swing is never critical;
   * an invalid value fails the request with `InvalidMeleeTargetInput`.
   */
  readonly motion?: MeleeAttackMotion
}

export type MeleeAttackResult =
  | { readonly requestId: string; readonly success: true; readonly target: ShotHit }
  | { readonly requestId: string; readonly success: false }

type MeleeTargetMatch = Readonly<{ entity: Entity<MobBehaviour>; target: ShotHit }>

export type MeleeTargetInputFailure = Readonly<{
  _tag: 'InvalidMeleeTargetInput'
  field: 'hitDistance' | 'motion'
}>

/**
 * Kernel groups all 81 mob IDs from `allay` through `wither` before projectiles.
 * Players, projectiles, vehicles, display/marker, and miscellaneous entities
 * are not mob casualties and must not enter the mob death, drop, or XP path.
 */
const FIRST_MOB_KIND_INDEX = ENTITY_TYPES.indexOf('allay')
const FIRST_PROJECTILE_KIND_INDEX = ENTITY_TYPES.indexOf('arrow')
const MELEE_TARGET_MOB_KINDS = new Set<string>(
  ENTITY_TYPES.slice(FIRST_MOB_KIND_INDEX, FIRST_PROJECTILE_KIND_INDEX),
)

/**
 * Whether the host-reported motion allows a critical hit: vanilla `Player#attack` requires falling in the
 * air, not climbing, swimming, blinded, riding or sprinting. The target kind and attack charge are checked
 * by `prepareMeleeAttack`.
 */
export const meleeCriticalMotion = (
  request: MeleeAttackRequest,
  blinded: boolean,
): Result.Result<boolean, MeleeTargetInputFailure> => {
  if (!Object.hasOwn(request, 'motion')) return Result.succeed(false)
  const decoded = Schema.decodeUnknownResult(MeleeAttackMotionSchema, { onExcessProperty: 'error' })(request.motion)
  if (Result.isFailure(decoded)) return Result.fail({ _tag: 'InvalidMeleeTargetInput', field: 'motion' })
  const motion = decoded.success
  return Result.succeed(
    motion.fallDistance > 0 && !motion.onGround && !motion.onClimbable && !motion.inWater &&
      !blinded && !motion.passenger && !motion.sprinting,
  )
}

/** Vanilla melee hits the dragon through an `EnderDragonPart`, which is not a living entity and never crits. */
const NON_LIVING_MELEE_HIT_KINDS = new Set<string>(['ender_dragon'])

const meleeTargetMatch = (
  candidates: ReadonlyArray<Entity<MobBehaviour>>,
  request: MeleeAttackRequest,
): Result.Result<MeleeTargetMatch | undefined, MeleeTargetInputFailure> => {
  const hasHitDistance = Object.hasOwn(request, 'hitDistance')
  const hitDistance = hasHitDistance ? request.hitDistance : undefined
  if (hasHitDistance && (typeof hitDistance !== 'number' || !Number.isFinite(hitDistance) || hitDistance < 0)) {
    return Result.fail({ _tag: 'InvalidMeleeTargetInput', field: 'hitDistance' })
  }

  const match = shotTargetWithCandidate(
    candidates.filter((candidate) => MELEE_TARGET_MOB_KINDS.has(candidate.kind)),
    request.origin,
    request.direction,
    request.reach,
  )
  if (match === undefined) return Result.succeed(undefined)
  if (hitDistance !== undefined && match.hit.distance >= hitDistance) return Result.succeed(undefined)
  return Result.succeed({ entity: match.candidate, target: match.hit })
}

/** Returns the nearest mob target only when it is closer than the aimed block. */
export const meleeTarget = (
  candidates: ReadonlyArray<Entity<MobBehaviour>>,
  request: MeleeAttackRequest,
): Result.Result<ShotHit | undefined, MeleeTargetInputFailure> =>
  Result.map(meleeTargetMatch(candidates, request), (match) => match?.target)

/** Compose helper: returns a melee target only when it is closer than the aimed block. */
export const meleeTargetBeforeBlock = (
  candidates: ReadonlyArray<Entity<MobBehaviour>>,
  request: Omit<MeleeAttackRequest, 'hitDistance'>,
  blockDistance: number | undefined,
): Result.Result<ShotHit | undefined, MeleeTargetInputFailure> =>
  meleeTarget(candidates, {
    ...request,
    ...(blockDistance === undefined ? {} : { hitDistance: blockDistance }),
  })

export type MeleeAttackIntent = Extract<IntentPayload, { readonly _tag: 'MeleeAttack' }>
type MeleeAttackDamageEvent = Extract<DomainEvent, { readonly _tag: 'EntityDamaged' }>

const MeleeAttackDamageEventSchema: Schema.ConstraintDecoder<MeleeAttackDamageEvent> = Schema.TaggedStruct(
  'EntityDamaged',
  {
    tick: SimulationTickSchema,
    entity: EntityIdSchema,
    position: WorldPositionSchema,
    amount: DamageAmountSchema,
    cause: DamageCauseSchema,
  },
)

export type MeleeAttackPreparation = Readonly<{
  target: ShotHit
  event: MeleeAttackDamageEvent
  knockback: KnockbackDirection
  targetDamageState: DamageImmunityState
}>

export const MeleeAttackPreparationSchema: Schema.ConstraintDecoder<MeleeAttackPreparation> = Schema.Struct({
  target: Schema.Struct({ id: EntityIdSchema, distance: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)) }),
  event: MeleeAttackDamageEventSchema,
  knockback: KnockbackDirectionSchema,
  targetDamageState: DamageImmunityStateSchema,
})

export type MeleeAttackPreparationError =
  | 'invalid-intent'
  | 'invalid-authoritative-state'
  | 'invalid-attack-timing'
  | 'target-invulnerable'
  | 'no-target'
  | MeleeTargetInputFailure

/** Prepare a C2 melee hit from the server pose, entity roster, inventory item, and world ray. */
export const prepareMeleeAttack = (
  intent: MeleeAttackIntent,
  input: Readonly<{
    tick: SimulationTick
    dimension: Dimension
    pose: PlayerPose
    entities: ReadonlyArray<Entity<MobBehaviour>>
    heldItem: ItemType | null
    critical: boolean
    damageBonus?: AttackDamageBonus
    ticksSinceLastAttack: MeleeCooldownTicks
    targetDamageState: DamageImmunityState | null
    blockDistance?: AttackRangeDistance
  }>,
): Result.Result<MeleeAttackPreparation, MeleeAttackPreparationError> => {
  const decodedIntent = Schema.decodeUnknownResult(IntentPayloadSchema, {
    onExcessProperty: 'error',
  })(intent)
  if (Result.isFailure(decodedIntent) || decodedIntent.success._tag !== 'MeleeAttack') {
    return Result.fail('invalid-intent')
  }
  if (typeof input !== 'object' || input === null || !Array.isArray(input.entities)) {
    return Result.fail('invalid-authoritative-state')
  }
  const tick = Schema.decodeUnknownResult(SimulationTickSchema)(input.tick)
  const dimension = Schema.decodeUnknownResult(DimensionIdSchema)(input.dimension)
  if (Result.isFailure(tick) || Result.isFailure(dimension)) {
    return Result.fail('invalid-authoritative-state')
  }
  const pose = input.pose
  if (
    typeof pose !== 'object' || pose === null ||
    typeof pose.feetPosition !== 'object' || pose.feetPosition === null ||
    !Number.isFinite(pose.feetPosition.x) || !Number.isFinite(pose.feetPosition.y) ||
    !Number.isFinite(pose.feetPosition.z) || !Number.isFinite(pose.yawRadians) ||
    !Number.isFinite(pose.pitchRadians)
  ) return Result.fail('invalid-authoritative-state')
  for (const candidate of input.entities) {
    if (
      typeof candidate !== 'object' || candidate === null || typeof candidate.id !== 'string' ||
      typeof candidate.kind !== 'string' || typeof candidate.feetPosition !== 'object' ||
      candidate.feetPosition === null || !Number.isFinite(candidate.feetPosition.x) ||
      !Number.isFinite(candidate.feetPosition.y) || !Number.isFinite(candidate.feetPosition.z)
    ) return Result.fail('invalid-authoritative-state')
  }
  if (typeof input.critical !== 'boolean') return Result.fail('invalid-authoritative-state')
  if (input.damageBonus !== undefined && !Number.isFinite(input.damageBonus)) {
    return Result.fail('invalid-authoritative-state')
  }
  if (input.heldItem !== null && !isItemType(input.heldItem)) return Result.fail('invalid-authoritative-state')

  const cooldown = meleeAttackCooldownForItem(input.heldItem, input.ticksSinceLastAttack)
  if (Result.isFailure(cooldown)) return Result.fail('invalid-attack-timing')

  const critical = input.critical && cooldown.success.charge >= MIN_ATTACK_COOLDOWN_FOR_CRITICAL
  const damageFor = (hitIsCritical: boolean): number =>
    Math.max(
      0,
      meleeDamageForKnownItem(input.heldItem, hitIsCritical) * cooldown.success.damageMultiplier +
        (input.damageBonus ?? 0),
    )

  const eyeY = pose.feetPosition.y + EYE_LEVEL_OFFSET

  const hasBlockDistance = Object.hasOwn(input, 'blockDistance')
  const blockDistance = input.blockDistance
  if (hasBlockDistance && blockDistance === undefined) {
    return Result.fail({ _tag: 'InvalidMeleeTargetInput', field: 'hitDistance' })
  }

  const origin = position(
    PositionAxis(pose.feetPosition.x),
    PositionAxis(eyeY),
    PositionAxis(pose.feetPosition.z),
  )
  const direction = playerLookVector(pose.yawRadians, pose.pitchRadians)
  const match = meleeTargetMatch(input.entities, {
    origin,
    direction,
    reach: DEFAULT_MELEE_REACH,
    damage: damageFor(critical),
    ...(hasBlockDistance && blockDistance !== undefined ? { hitDistance: blockDistance } : {}),
  })
  if (Result.isFailure(match)) return Result.fail(match.failure)
  if (match.success === undefined) return Result.fail('no-target')
  const attackDamage = damageFor(critical && !NON_LIVING_MELEE_HIT_KINDS.has(match.success.entity.kind))

  const invulnerability = resolveDamageWithInvulnerability({
    tick: tick.success,
    amount: attackDamage,
    previousState: input.targetDamageState,
  })
  if (Result.isFailure(invulnerability)) return Result.fail('invalid-authoritative-state')
  if (invulnerability.success.appliedAmount <= 0) return Result.fail('target-invulnerable')
  const decodedEvent = Schema.decodeUnknownResult(DomainEventSchema)({
    _tag: 'EntityDamaged',
    tick: tick.success,
    entity: match.success.target.id,
    position: {
      dimension: dimension.success,
      x: match.success.entity.feetPosition.x,
      y: match.success.entity.feetPosition.y,
      z: match.success.entity.feetPosition.z,
    },
    amount: invulnerability.success.appliedAmount,
    cause: 'mob',
  })
  if (Result.isFailure(decodedEvent) || decodedEvent.success._tag !== 'EntityDamaged') {
    return Result.fail('invalid-authoritative-state')
  }
  // A matched ray candidate has finite horizontal offsets within the attack reach.
  const knockback = Result.getOrThrow(knockbackDirection(
    match.success.entity.feetPosition.x - pose.feetPosition.x,
    match.success.entity.feetPosition.z - pose.feetPosition.z,
  ))
  return Result.succeed({
    target: match.success.target,
    event: decodedEvent.success,
    knockback,
    targetDamageState: invulnerability.success.state,
  })
}
