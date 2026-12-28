/**
 * THE JOIN: `domain/mob/`'s rules, run over mc-sim's roster.
 *
 * ---------------------------------------------------------------------------
 * What changed, and what did not
 * ---------------------------------------------------------------------------
 *
 * `stages/registration.ts` used to carry a headed paragraph beginning "THE
 * CREEPER IS NOT RUN HERE, AND THE REASON IS THE POINT", whose argument was that
 * running the rules needs 「a roster of mobs with positions and health」 and that
 * a roster is saved state, therefore mc-sim's. mc-sim has now built it —
 * `domain/entity.ts` and `application/entity-manager.ts`, documented in that
 * repository's `docs/public-api.md` §7, which quotes the paragraph back.
 *
 * NOT ONE FILE IN `domain/mob/` CHANGED to make this work, which was the claim
 * that paragraph was making. Every rule is still a total function from a value to
 * a value with no id, no `Ref` and no way to enumerate anything; this file is the
 * loop it said the stage would grow, and it is the only place in the repository
 * that knows both a `CreeperFuse` and an `EntityId`.
 *
 * It is a sibling of `./falling-block-move` on purpose: that file is the stage's
 * other half — the rules that move blocks, given a store — and this is the rules
 * that move mobs, given a roster. The stage registration itself stays a list of
 * `after` edges and a handful of `Ref` reads.
 *
 * ---------------------------------------------------------------------------
 * `S` IS THIS REPOSITORY'S TO NAME, AND IT IS NAMED HERE
 * ---------------------------------------------------------------------------
 *
 * mc-sim carries the per-mob rule state on a TYPE PARAMETER so that it can store
 * a `CreeperFuse` without knowing what one is (`docs/public-api.md` §7-1). The
 * parameter has to be instantiated somewhere, and `EntityManagerLayer<S>()`
 * returns `Layer.Layer<EntityManager>` — `S` appears nowhere in the result — so
 * a host that picks the wrong one gets a Layer that satisfies every requirement
 * and a roster whose `behaviour` field is not what any static type says.
 *
 * The defence is that exactly one repository names it. `MobBehaviour` below is
 * that name, it is exported from `index.ts` for that reason, and a host writes
 *
 *     Layer.merge(simModule.layers, EntityManagerLayer<MobBehaviour>(undefined, repairMobBehaviour))
 *
 * with both arguments coming from here. See `@nerima-games/mc-sim`'s header for
 * why no compiler can check that line, and `docs/public-api.md` for why
 * `simModule` should NOT grow a type parameter to try.
 *
 * ---------------------------------------------------------------------------
 * NON-CREEPER MOBS MUST COST NOTHING, AND THE STEP RECORD IS AN ALLOCATION
 * ---------------------------------------------------------------------------
 *
 * mc-sim's `sweepRoster` is built so that a frame in which nothing changed
 * returns the argument roster and allocates no array, and it shares `UNCHANGED`
 * and `DESPAWNED` so that the transitions cost nothing either. That leaves
 * exactly one allocation the SWEEP CANNOT REMOVE and only this file can: the
 * `{ transition, emit }` record the step function returns, once per entity per
 * frame. Returning a fresh one for a mob nothing happened to would hand back
 * per-mob-per-frame garbage on the frame path — undoing, one level up, precisely
 * what mc-sim's design is for, and repeating DN-GP-1's mistake with objects
 * instead of block reads.
 *
 * So `IGNORED` and `SWEPT` are shared frozen values, the two scratch records the
 * rules are asked their questions through are allocated ONCE PER SWEEP rather
 * than once per entity, and `test/vertical-slice.test.ts` asserts the property
 * directly: on an idle frame every entity receives the SAME step object, by
 * reference.
 *
 * The scratch records are safe because the rules they are handed to are in this
 * repository, are pure, and do not retain their arguments — `despawnVerdict` and
 * `stepCreeperFuse` each read their fields and return. That is a property of
 * those files rather than of this one, so it is stated here and pinned there by
 * `test/mob.test.ts`'s enumeration.
 *
 * ---------------------------------------------------------------------------
 * The mob's death cause is computed and then thrown away
 * ---------------------------------------------------------------------------
 *
 * `explosionDamageAt` returns a `Damage` and never a bare number, which is
 * DN-GP-3: the cause has to reach the death message. `applyMobDamage` below is given
 * one and records it — and then mc-sim's `EntityState` has nowhere to put it,
 * because it holds a position, a health number and a behaviour, and nothing else.
 *
 * That is stated rather than worked around. Writing a bare `healthPoints - amount`
 * here instead would be the reference's `(amount: number) => …` helper reappearing
 * at the one call site it was invented for; keeping the `Damage` costs nothing and
 * means the day a mob gets a death message (a kill feed, an advancement) the cause
 * is already being carried and only needs somewhere to land — on `behaviour`, or
 * on a field mc-sim adds. Inventing that field from this side would be this
 * repository designing mc-sim's roster entry.
 *
 * ---------------------------------------------------------------------------
 * ENDERMAN AND SHULKER BEHAVIOURS
 * ---------------------------------------------------------------------------
 *
 * Enderman teleports update roster position. Shulker shell state and its attack
 * cooldown are stored on the roster, and projectile events reach the stage.
 *
 * ---------------------------------------------------------------------------
 * A BLOW IS A FACT ABOUT THE PREVIOUS FRAME, AND THAT IS WHY IT IS STORED
 * ---------------------------------------------------------------------------
 *
 * `endermanTeleportUrge` wants `damagedThisStep`, and mc-sim's `EntityState` has
 * no such flag — three fields, and none of them is a combat lane. `ARENA_MISSING`
 * read 「mc-sim's entity has neither field」 and stopped there, which is the wrong
 * conclusion from the right observation: mc-sim stores per-entity rule state on a
 * TYPE PARAMETER, this repository instantiates it, and a flag about a mob is
 * exactly what `behaviour` is for. `EndermanFlinch` below is that flag, and
 * adding it needed no change in mc-sim at all — which is the claim
 * `@nerima-games/mc-sim`'s header makes for the parameter's existence.
 *
 * IT IS A FRAME LATE, AND DELIBERATELY. The only blow this repository can measure
 * is a blast, and a blast is resolved in `resolveBlasts` — AFTER `sweepMobs`, for
 * the reason that function's header gives (one pass over the roster for every
 * blast in the frame, not one pass per blast). So an enderman caught in an
 * explosion is marked `Struck` on the frame it is hurt and answers on the next.
 * The alternative is a third sweep between the two, which is the shape the
 * 「ONE sweep and not three」 paragraph above refuses; one frame at 20 Hz is 50 ms,
 * and the reference's own flinch is a lane that runs on a later tick anyway.
 *
 * THE FLINCH IS CONSUMED WHATEVER IT DECIDES: a `Struck` enderman that fails its
 * roll goes back to `Steady` rather than re-rolling the same blow on every later
 * frame. A blow belongs to one frame — the preview's `ArenaShulker.hitThisFrame`
 * carries that note for the same reason — and an enderman that kept it would
 * eventually roll under 0.3 and teleport for a hit it took ten seconds ago.
 *
 * ---------------------------------------------------------------------------
 * THE ANCHOR IS HONOURED HERE, WHICH IS THE HALF THE REFERENCE LOST
 * ---------------------------------------------------------------------------
 *
 * `../mob/enderman-teleport`'s header shows that the reference's teleport
 * function IGNORES the enderman's own position — every candidate is built from
 * the target and measured back against the target, so the position cancels — and
 * that the reference then passes a DIFFERENT anchor from each of its two call
 * sites without recording anywhere that they differ. The rule was ported with the
 * cancellation kept (it is sound: what is left really is a displacement) and the
 * anchor promoted to a field of the verdict.
 *
 * This is the call site that field was for. `anchor: 'self'` adds the offset to
 * the enderman's own feet — a hurt mob jumping 8 to 32 blocks from where it was
 * standing, an escape — and `anchor: 'target'` adds it to the player's, which is
 * an approach to within 8 to 32 blocks of you from any distance whatsoever.
 * Rename a parameter in the reference and those two silently swap; here they are
 * two readable branches of one expression.
 *
 * THE ALTITUDE IS THE ENDERMAN'S OWN, and that is a divergence rather than an
 * omission. The reference copies the ANCHOR's y (`enderman-teleport.ts:39`), so
 * an enderman approaching a player arrives at the PLAYER's altitude 8 to 32
 * blocks away — on any terrain at all, usually inside rock or in mid-air. The
 * rule deliberately returns no `y` and says so. Keeping the mob's own altitude is
 * the only choice available that invents nothing: it is a purely horizontal move
 * in world terms, which is what a horizontal offset means. It is still not a
 * GROUND check, and that one is not fixable from here — see the call site.
 *
 * ---------------------------------------------------------------------------
 * The seed is threaded THROUGH the sweep, and the window that opens is not new
 * ---------------------------------------------------------------------------
 *
 * The creeper needed no randomness, so `sweepMobs` used to be a pure function of
 * a roster and a delta. The enderman consults a roll, so the seed has to reach
 * inside the step function — and `../frame-rolls` is a whole file about the one
 * way that may happen.
 *
 * It is a LOCAL CURSOR, advanced by `nextRoll` and `drawRolls` and handed back
 * beside the blasts. It is not a `Ref`: writing a Ref inside `roster.sweep` would
 * be a side effect inside an atomic update, which is the shape mc-sim's `emit`
 * channel exists to avoid. Mutating a local allocated one line up is the same
 * thing the two scratch records above already do, and it is safe for the same
 * reason plus one more — `Ref.modify` runs its function EXACTLY ONCE
 * (`effect/internal/ref.ts`: `self.modify(f)`, a synchronous read-compute-write),
 * so there is no retry that could draw one frame's rolls twice.
 *
 * What the caller loses is the atomic `Ref.modify` that `rollCasualtyDrops` gets:
 * the stage must read the seed, run an Effect, and write the seed back. That
 * window is real and it is not a NEW hazard — two frames overlapping here would
 * be two frames sweeping one roster, which is incoherent long before the
 * generator is reached. The seed is not the thing that breaks first.
 *
 * ROLLS ARE DRAWN ONLY WHEN A RULE ASKS FOR ONE. An enderman with nothing to
 * chase and no blow to answer draws nothing, and a roster with no enderman on it
 * leaves the seed exactly where it found it — which is `../frame-rolls`' rule
 * that the sequence must depend on what happened rather than on how many mobs
 * existed.
 */
import {
  DeltaTimeSecs,
  SimulationTickSchema,
  SimulationTick,
  NonNegativeTickCount,
  isItemType,
  isTextComponent,
  itemStackFromUnknown,
  isEntityKind,
  type ItemType,
  type RandomSeed,
  type SimulationTick as SimulationTickValue,
  type DeltaTimeSecs as DeltaTimeSecsValue,
} from '@nerima-games/mc-kernel'
import { EnchantmentLevel } from '@nerima-games/mc-kernel/domain/quantities'
import { BlockLength, CentreY } from '@nerima-games/mc-physics'
import { entityMovementDimensionsOf } from './entity-dimensions.js'
import {
  DEFAULT_MOB_MOVEMENT_SETTINGS,
  durabilityForItem,
  isDamageableItemType,
  isValidDurabilityForItem,
  stepMobMovementsForTick,
  type MobMovementFailure,
  type MobMovementState,
  type Durability,
} from '@nerima-games/mc-sim'
import { Brand, Effect, Equal, Result, Schema } from 'effect'
import type { MobMovementReadFootprint, MobMovementWorldAdapter, MobMovementWorldFailure } from './mob-movement-world.js'
import {
  AIR_BLOCK_ID,
  BlockAxis,
  EntityIdSchema,
  EntityHealthPoints,
  PositionAxis,
  blockPosition,
  blockPositionKeyOf,
  blockTypeOfId,
  position as kernelPosition,
  type Position,
  type Dimension,
  type ProjectileId,
  type WorldPosition,
} from '@nerima-games/mc-kernel'
import {
  DEATH_MESSAGES,
  isDead,
  type Damage,
  type DamageApplicationFailure,
  type Vitals,
} from '../death-cause.js'
import { decodeEnchantedItem, type Enchantment } from '../enchantment.js'
import {
  changed,
  DESPAWNED,
  EntityKind,
  type EntitySerialExhausted,
  UNCHANGED,
  type Entity,
  type EntityId,
  type EntityManagerApi,
  type EntityRoster,
  type EntityStep,
  countOfKind,
  planExplosion,
  spawnEntity,
  sweepRoster,
} from '@nerima-games/mc-sim'
import type {
  BlockStateCodecFailure,
  ChunkStoreApi,
  LightQueueUnderflowError,
} from '@nerima-games/mc-worldgen'
import type { BlockPosition } from '@nerima-games/mc-kernel'
import { entityWorldBlockDataAt, type EntityWorldQueryFailure } from './entity-world-cell.js'
import { drawRolls, nextRoll, type FrameRollFailure } from '../frame-rolls.js'
import type { KnockbackDirection } from '../interactions/knockback.js'
import { explosionBlockReader, explosionReadPositions } from '../interactions/blast-blocks.js'
import type { BlockPositionKey, ExplosionExposure } from '@nerima-games/mc-kernel'
import { CREEPER_FUSE_SECS, DORMANT_FUSE, stepCreeperFuse, type CreeperFuse, type CreeperSenses } from '../mob/creeper-fuse.js'
import {
  ENDERMAN_TELEPORT_ATTEMPTS,
  endermanTeleportCandidateCells,
  endermanTeleportUrge,
  ENDERMAN_STARE_TELEPORT_DISTANCE_BLOCKS,
  resolveSafeEndermanTeleport,
  type EndermanSenses,
  type EndermanTeleportCell,
  type EndermanTeleportPosition,
} from '../mob/enderman-teleport.js'
import { explosionDamageAt, type Explosion, type ExplosionInputFailure } from '../mob/explosion.js'
import { CLOSED_SHELL, SHULKER_OPENING_TICKS, shulkerShellArmorPoints, stepShulkerShell, type ShulkerShell } from '../mob/shulker-shell.js'
import { applyArmorPointsToDamage, type ArmorPoints } from '../combat/armor-mitigation.js'
import { FRESH_PRIMED_TNT, isPrimedTnt, type PrimedTnt } from '../mob/primed-tnt.js'
import {
  DESPAWN_DISTANCE_BLOCKS,
  despawnVerdict,
  RANDOM_DESPAWN_MIN_AGE_TICKS,
  RANDOM_DESPAWN_MIN_DISTANCE_BLOCKS,
  type DespawnCandidate,
  type DespawnVerdictFailure,
  type HostileDifficulty,
} from '../mob/hostile-despawn.js'
import {
  CREEPER_KIND,
  ZOMBIE_KIND,
} from '../mob/hostile-combat.js'
import {
  canMobSpawnAt,
  HOSTILE_SPAWN_SETTINGS,
  type SpawnCandidate,
  type SpawnRefusal,
  type HostileSpawnInputFailure,
} from '../mob/hostile-spawn.js'
import {
  ENDERMAN_KIND,
  ENDERMITE_KIND,
  ECOSYSTEM_MOB_KINDS,
  initialEcosystemMobState,
  MOB_MOVEMENT_POLICIES,
  NETHER_ECOSYSTEM_HOSTILE_KINDS,
  OVERWORLD_ECOSYSTEM_HOSTILE_KINDS,
  PASSIVE_MOB_KINDS,
  SKELETON_KIND,
  SHULKER_KIND,
  SHULKER_ATTACK_RANGE_BLOCKS,
  SHULKER_ATTACK_INTERVAL_TICKS,
  SHULKER_ATTACK_DAMAGE,
  movementGoalForEcosystemMob,
  repairEcosystemMobState,
  repairMobMovementState,
  stepEcosystemMob,
  propagatedPiglinProvocation,
  ZOMBIFIED_PIGLIN_KIND,
  SPIDER_KIND,
  BEE_KIND,
  PERSISTENT_MOB_KINDS,
  stepMobMeleeAttack,
  wanderHeadings,
  type EcosystemAttack,
  type EcosystemMobState,
  type MobStateRepairFailure,
} from '../mob/mob-ecosystem.js'
import {
  initialMobMovementState,
  mobCanStandAt,
  movementFeetPosition,
  pushMobMovement,
  mobMovementCell,
  mobMovementReadTracker,
  movementStateForGoal,
  stepMobWithoutPath,
  stepSpiderWithoutPath,
  swimmingMobState,
  stepVolumetricMobMovement,
} from './mob-movement-world.js'
import {
  mobXpReward,
  dropRollsNeededForTable,
  mobDropRulesOfKind,
  mobDropTableOfKind,
  mobExperienceRuleOfKind,
  rollMobTable,
  type MobDropRollSequence,
  type MobDrop,
  type MobDropRule,
  type MobKill,
  type MobAge,
  type MobSize,
} from '../mob/mob-drop.js'

/** Java's daytime EnderMan roll at full brightness: `nextFloat() * 30 < (1 - 0.4) * 2` per tick. */
const ENDERMAN_DAYLIGHT_TELEPORT_CHANCE = 0.04

const makeMobDropRollSequence = Brand.nominal<MobDropRollSequence>()

// ---------------------------------------------------------------------------
// The vocabulary this repository contributes to the roster
// ---------------------------------------------------------------------------

/**
 * The enderman's pending hit response, stored beside its persistent anger.
 *
 * TWO TAGS AND NO FIELDS, which is the whole design. `endermanTeleportUrge` asks
 * for three facts and exactly one of them survives a frame: a roll is drawn where
 * it is used, `stuckTicks` has no measurement here (see `sweepMobs`), and whether
 * a blow landed is a fact about a moment that has passed by the time the next
 * sweep asks. So the state is that one bit, spelled as a union rather than as a
 * boolean field for the reason `../mob/creeper-fuse`'s header gives about the
 * reference's `{ fuseSecs, ignited }`: two shared frozen values cannot disagree
 * with each other, and neither of them is a number a save file can corrupt.
 *
 * The tags are disjoint from `CreeperFuse`'s `Dormant` / `Lit` / `Detonated` on
 * purpose — `MobBehaviour` is one union over the whole roster, so a tag collision
 * would make a creeper and an enderman indistinguishable to `repairMobBehaviour`
 * on the load path, where the kind is the only other thing to go on.
 *
 * NO COOLDOWN, and that is a refusal rather than an oversight. A 5% chance per
 * frame is a teleport a second at 20 Hz, which is frantic — and it is the
 * reference's number, whose lane also runs once per frame
 * (`../mob/enderman-teleport`'s note on `ENDERMAN_STUCK_TELEPORT_TICKS` records
 * frame-rate dependence as the known divergence). Adding a countdown to calm it
 * down would be inventing both ends of a rule, which is exactly what
 * `../mob/shulker-shell` declines to do with `SHULKER_FORCED_CLOSED_TICKS`.
 */
export type EndermanFlinch =
  /** Nothing has hit it since its last step. The state a fresh enderman is in. */
  | { readonly _tag: 'Steady' }
  /**
   * A blow landed after its last step and has not been answered yet.
   *
   * Set by `resolveBlasts` and cleared by the very next `sweepMobs`, whatever the
   * urge decides. See the module header on why it is a frame late and why it is
   * spent rather than kept.
   */
  | { readonly _tag: 'Struck' }

/** The state a freshly spawned enderman is in, and the one a repair falls back to. */
export const STEADY_ENDERMAN: EndermanFlinch = { _tag: 'Steady' }

/** What a blast leaves on an enderman that survived it. Shared: a blow allocates nothing. */
export const STRUCK_ENDERMAN: EndermanFlinch = { _tag: 'Struck' }

/**
 * What mx-gameplay stores on every entity — mc-sim's `S`.
 *
 * A UNION, and the interesting member is `undefined`. mc-sim's roster carries one
 * behaviour type for every entity in the world, so a mob this repository has no
 * per-mob state for still has to name a member of it, and "nothing" is the honest
 * one: an `undefined` behaviour is a mob no rule here ticks. The alternative — an
 * invented `{ _tag: 'Inert' }` — would be a value that exists only to satisfy a
 * type parameter, and the first reader to see it in a save file would reasonably
 * ask which rule produces it.
 */
export type DroppedItemBehaviour = {
  readonly _tag: 'DroppedItem'
  readonly item: ItemType
  readonly count: number
  readonly durability: Durability | null
  readonly eligibleFromFrame?: number
  /** An anvil-renamed stack keeps its name after it hits the ground; see `../enchantment.js`. */
  readonly customName?: import('@nerima-games/mc-kernel').TextComponent
  readonly itemComponents?: Omit<import('@nerima-games/mc-kernel').ItemComponents, 'customName' | 'enchantments'>
  /** Empty and absent are the same fact (no enchantments); `../enchantment.js` owns the shape. */
  readonly enchantments?: ReadonlyArray<Enchantment>
}

export type HostileMobSnapshot = {
  readonly _tag: 'HostileMob'
  readonly behaviour?: CreeperFuse | EndermanFlinch | EcosystemMobState
  readonly movement?: MobMovementState
  readonly endermanAnger?: EndermanAnger
  readonly ecosystem?: EcosystemMobState
  readonly shulker?: ShulkerBehaviourState
  /** The item in the mob's hand. An axe lets its melee attack disable the player's shield. */
  readonly heldItem?: ItemType
  readonly ageTicks: number
  readonly persistent: boolean
  readonly named: boolean
  readonly tamed: boolean
}

export type ShulkerBehaviourState = Readonly<{
  shell: ShulkerShell
  cooldownTicks: ReturnType<typeof NonNegativeTickCount>
  damaged: boolean
}>

const initialShulkerState = (): ShulkerBehaviourState => ({
  shell: CLOSED_SHELL, cooldownTicks: NonNegativeTickCount(0), damaged: false,
})

const isShulkerState = (value: unknown): value is ShulkerBehaviourState => {
  if (typeof value !== 'object' || value === null) return false
  const state = value as Record<string, unknown>
  if (Object.keys(state).some((key) => !['shell', 'cooldownTicks', 'damaged'].includes(key))) return false
  if (!Number.isSafeInteger(state['cooldownTicks']) || (state['cooldownTicks'] as number) < 0 || typeof state['damaged'] !== 'boolean') return false
  if (typeof state['shell'] !== 'object' || state['shell'] === null) return false
  const shell = state['shell'] as Record<string, unknown>
  if (shell['_tag'] === 'Closed' || shell['_tag'] === 'Open') return Object.keys(shell).length === 1
  return shell['_tag'] === 'Opening' && Object.keys(shell).length === 2 &&
    Number.isSafeInteger(shell['openedTicks']) && (shell['openedTicks'] as number) >= 0 && (shell['openedTicks'] as number) < SHULKER_OPENING_TICKS
}

const PendingEndermanAngerSchema: Schema.Struct<{
  readonly target: typeof EntityIdSchema
  readonly stareTicks: Schema.Literals<readonly [1, 2, 3, 4]>
}> = Schema.Struct({
  target: EntityIdSchema,
  stareTicks: Schema.Literals([1, 2, 3, 4]),
})
const AngryEndermanSchema: Schema.Struct<{
  readonly target: typeof EntityIdSchema
  readonly stareTicks: Schema.Literal<5>
  readonly expiresAt: typeof SimulationTickSchema
}> = Schema.Struct({
  target: EntityIdSchema,
  stareTicks: Schema.Literal(5),
  expiresAt: SimulationTickSchema,
})
const EndermanAngerSchema: Schema.Union<readonly [typeof PendingEndermanAngerSchema, typeof AngryEndermanSchema]> =
  Schema.Union([PendingEndermanAngerSchema, AngryEndermanSchema])
export type EndermanAnger = Schema.Schema.Type<typeof EndermanAngerSchema>

export const clearEndermanAnger = (snapshot: HostileMobSnapshot): HostileMobSnapshot => {
  if (snapshot.endermanAnger === undefined) return snapshot
  const next = { ...snapshot }
  delete next.endermanAnger
  if (snapshot.ecosystem !== undefined) next.ecosystem = {
    ...snapshot.ecosystem, provoked: false, attackCooldownTicks: 0,
  }
  return next
}

export type MobBehaviour =
  | HostileMobSnapshot
  | MobBehaviourRepairFault
  | CreeperFuse
  | PrimedTnt
  | EndermanFlinch
  | EcosystemMobState
  | DroppedItemBehaviour
  | undefined

export type MobBehaviourRepairFault = Readonly<{
  _tag: 'MobBehaviourRepairFault'
  failure: MobStateRepairFailure
}>

export const isMobBehaviourRepairFault = (value: unknown): value is MobBehaviourRepairFault => {
  if (typeof value !== 'object' || value === null ||
    (value as { readonly _tag?: unknown })._tag !== 'MobBehaviourRepairFault') return false
  const failure = (value as { readonly failure?: unknown }).failure
  if (typeof failure !== 'object' || failure === null) return false
  const tag = (failure as { readonly _tag?: unknown })._tag
  if (tag === 'MobMovementStateRepairFailure') return true
  if (tag === 'MobBehaviourStateRepairFailure') {
    const kind = (failure as { readonly kind?: unknown }).kind
    // These two serialized repair labels predate the underscore-separated entity kinds.
    return kind === 'primed-tnt' || kind === 'dropped-item' ||
      (isEntityKind(kind) && (HOSTILE_KINDS.includes(kind) || ECOSYSTEM_MOB_KINDS.includes(kind)))
  }
  if (tag !== 'EcosystemMobStateRepairFailure') return false
  const field = (failure as { readonly field?: unknown }).field
  return field === '_tag' || field === 'attackCooldownTicks' || field === 'attackCooldownSecs' ||
    field === 'motionPhase' || field === 'provoked' || field === 'beeStingTicks' || field === 'squidDryTicks' || field === 'animal' || field === 'movementGoal' ||
    field === 'movement' || field === 'hasHeadProtection' || field === 'burningTicks'
}

export const hostileMobSnapshot = (
  behaviour: HostileMobSnapshot['behaviour'],
  options: Partial<Omit<HostileMobSnapshot, '_tag' | 'behaviour' | 'movement'>> & Readonly<{ movement?: MobMovementState }> = {},
): HostileMobSnapshot => ({
  _tag: 'HostileMob',
  ...(behaviour === undefined ? {} : { behaviour }),
  ...(options.movement === undefined ? {} : { movement: options.movement }),
  ...(options.endermanAnger === undefined ? {} : { endermanAnger: options.endermanAnger }),
  ...(options.ecosystem === undefined ? {} : { ecosystem: options.ecosystem }),
  ...(options.shulker === undefined ? {} : { shulker: options.shulker }),
  ...(options.heldItem === undefined ? {} : { heldItem: options.heldItem }),
  ageTicks: options.ageTicks ?? 0,
  persistent: options.persistent ?? false,
  named: options.named ?? false,
  tamed: options.tamed ?? false,
})

/**
 * The three entity kinds this repository names.
 *
 * mc-sim's `EntityKind` is deliberately OPEN and mc-sim never branches on one —
 * `countOfKind` compares two strings the caller supplied and that is the whole of
 * its interest (mc-sim DN-11). Which means the spelling is checked by nobody, and
 * so it is written down exactly once at its defining module, and every
 * comparison in the repository goes through its constant. The reference's failure in the other
 * direction is the one plan.md §3.1 measured: `blockTypeToIndex('SAND')` in 229
 * places across 51 files.
 *
 * When mc-kernel publishes an `EntityType` roster this becomes a reference to a
 * member of it, and mc-sim's `EntityKind` becomes an alias of it — mc-sim's
 * §7-6 already records that repoint as one line.
 */
export { CREEPER_KIND }
export const DROPPED_ITEM_KIND: EntityKind = EntityKind('dropped_item')
export const PRIMED_TNT_KIND: EntityKind = EntityKind('primed_tnt')
export { ENDERMAN_KIND }

/**
 * The third, and the only one that is NOT in `HOSTILE_KINDS` below.
 *
 * An endermite exists because a player threw an ender pearl and lost a 5% roll
 * (`../interactions/throw-ender-pearl.ts`), which is the only way vanilla makes
 * one and the only way this repository does. `../../stages/registration.ts`
 * performs the spawn.
 *
 * ---------------------------------------------------------------------------
 * IT HAS A MOVEMENT POLICY, AND STAYS OUTSIDE THE NATURAL SPAWN ROSTER
 * ---------------------------------------------------------------------------
 *
 * It is spawned with ecosystem state and follows the repository's 16-block
 * approach policy. Attack resolution remains separate because the shared
 * ecosystem step currently resolves attacks only for the kinds named in that rule.
 *
 * Its 16-block follow distance comes from the documented player attack range.
 * The approach policy matches the repository's other melee hostiles; attack
 * resolution can be added with the corresponding combat rule.
 *
 * ---------------------------------------------------------------------------
 * WHY IT IS OUTSIDE `HOSTILE_KINDS`, AND WHAT THAT COSTS
 * ---------------------------------------------------------------------------
 *
 * That list is the SPAWNER's roster and the population cap's, and its header says
 * 「THIS IS THE ONE LIST [...] a kind cannot be spawnable without being counted」.
 * An endermite must not be in it, because `./mob-spawn-search` would then produce
 * endermites from the night sky, which is neither vanilla nor the reference: the
 * reference's spawner rotates eight hostiles and the endermite is not among the
 * ones it picks — its only producer is the pearl.
 *
 * THE COST IS STATED BECAUSE IT IS REAL: an endermite is a hostile mob that
 * `MAX_HOSTILE_COUNT` does not count, so a player throwing pearls can raise the
 * hostile population past 16. That is a DIVERGENCE from a cap this repository
 * argued for at length, and it is the correct half of the trade — the alternative
 * makes the natural spawner produce a mob that only a pearl should. If a cap over
 * pearl-spawned endermites is wanted, it is a rule of its own with its own number,
 * and it does not exist in the reference either. `test/ender-pearl.test.ts` pins
 * the exclusion so that adding this kind to `HOSTILE_KINDS` fails a named test
 * rather than quietly changing what spawns at night.
 */
export { ENDERMITE_KIND }

/**
 * An endermite's health at spawn.
 *
 * `<reference-impl>/packages/entity/domain/mob/mobs/endermite.ts:9` (`maxHealth: 8`),
 * which its comment attributes to vanilla. On this side of the line for
 * `CREEPER_MAX_HEALTH`'s reason: mc-sim's §7-6 puts per-kind constants in the
 * rules layer.
 *
 * It is NOT reachable through `maxHealthOfKind`, whose fallback is the creeper's
 * 20 and whose only caller picks from `HOSTILE_KINDS`. The pearl's spawn passes
 * this constant directly, because an endermite is not something the hostile
 * spawner produces and routing it through that function would mean adding a row
 * for a kind that function's callers can never be handed.
 */
export const ENDERMITE_MAX_HEALTH = 8

/**
 * Every kind this repository considers HOSTILE, and therefore every kind the
 * population cap counts and the spawner may produce.
 *
 * TWO ROWS, and the reference has eight. `ARENA_MISSING` recorded the gap as
 * 「the reference rotates 8 hostiles; which mob spawns is a table this repository
 * has no second row for」 — it has a second row now, and it still does not have
 * eight, because a third row would need a third `domain/mob/` rule behind it.
 * Listing a zombie here without one would be a claim that this build has
 * zombies, which is the direction `dropRulesOfKind` already refuses for the
 * ghast and the blaze.
 *
 * THIS IS THE ONE LIST. `./mob-spawn-search` picks from it and
 * `hostilePopulation` sums over it, so a kind cannot be spawnable without being
 * counted — which is the failure a separate spawn-roster and cap-roster would
 * eventually produce, and it is the same 「two lists, three consumers, no
 * agreement」 shape `../mob/hostile-spawn`'s header measures in the reference's
 * surface tables.
 */
// NON-EMPTY IN THE TYPE, not merely in the literal. `./mob-spawn-search` seeds
// its reduction from the first member, so an empty roster cannot reach it and no
// lookup fallback is needed. A build with no hostiles is a decision, not an
// accident to be absorbed three files away.
export const HOSTILE_KINDS: readonly [EntityKind, ...ReadonlyArray<EntityKind>] = [
  CREEPER_KIND,
  ENDERMAN_KIND,
  ZOMBIE_KIND,
  ...OVERWORLD_ECOSYSTEM_HOSTILE_KINDS,
  ...NETHER_ECOSYSTEM_HOSTILE_KINDS,
  SHULKER_KIND,
]

/**
 * A creeper's health at spawn.
 *
 * A PER-KIND CONSTANT, which mc-sim's §7-6 puts on this side of the line in as
 * many words: 「kind ごとの定数はルール層のもので、表をミラーすれば mc-sim が
 * 「クリーパーとは何か」を知る商売に戻る」. Twenty is vanilla's and the reference's,
 * and it is deliberately NOT `../death-cause`'s `MAX_HEALTH_POINTS` even though
 * both are 20: that one is the PLAYER's, and two constants that happen to agree
 * are not one constant.
 */
export const CREEPER_MAX_HEALTH = 20

/** A zombie's health at spawn. */
const ZOMBIE_MAX_HEALTH = 20

/**
 * An enderman's health at spawn.
 *
 * Vanilla's 40, and on this side of the line for `CREEPER_MAX_HEALTH`'s reason:
 * mc-sim's §7-6 puts per-kind constants in the rules layer, because a table of
 * them mirrored into mc-sim 「が「クリーパーとは何か」を知る商売に戻る」.
 *
 * It exists now because the spawner produces endermen. Before that, every
 * enderman on the roster came from a host's `spawn`, which supplies its own
 * health — so there was no place in this repository that had to know the number
 * and inventing one would have been a constant with no caller.
 */
export const ENDERMAN_MAX_HEALTH = 40

/**
 * How much health a freshly spawned hostile has.
 *
 * Total, and the fallback is the interesting part: a kind with no row gets the
 * creeper's 20 rather than a throw, because `applySpawnAttempts` runs inside a
 * frame with no error channel. It is unreachable today — the only caller picks
 * from `HOSTILE_KINDS`, and every member has a row — and it is written as a
 * total function anyway so that adding a kind to that list produces a mob with
 * plausible health rather than a `NaN`-healthed one that is instantly dead.
 */
export const maxHealthOfKind = (kind: EntityKind): EntityHealthPoints => {
  if (kind === SHULKER_KIND) return EntityHealthPoints(30)
  if (kind === ENDERMAN_KIND) return EntityHealthPoints(ENDERMAN_MAX_HEALTH)
  if (kind === EntityKind('witch')) return EntityHealthPoints(26)
  if (kind === EntityKind('bat')) return EntityHealthPoints(6)
  if (kind === EntityKind('squid') || kind === EntityKind('bee') || kind === EntityKind('ghast')) return EntityHealthPoints(10)
  if (kind === EntityKind('drowned')) return EntityHealthPoints(20)
  if (kind === ZOMBIE_KIND) return EntityHealthPoints(ZOMBIE_MAX_HEALTH)
  if (kind === EntityKind('wither_skeleton')) return EntityHealthPoints(20)
  if (kind === EntityKind('spider')) return EntityHealthPoints(16)
  if (kind === EntityKind('cow') || kind === EntityKind('pig')) return EntityHealthPoints(10)
  if (kind === EntityKind('sheep')) return EntityHealthPoints(8)
  if (kind === EntityKind('chicken')) return EntityHealthPoints(4)
  return EntityHealthPoints(CREEPER_MAX_HEALTH)
}

/**
 * The behaviour a freshly spawned mob carries when its kind has a rule.
 *
 * Creepers start with `DORMANT_FUSE`, endermen with `STEADY_ENDERMAN`, and
 * zombies carry no state because their pursuit rule is stateless.
 *
 * It agrees with `repairMobBehaviour` by construction: both send a creeper to a
 * fuse and an enderman to a flinch, and `sweepMobs` picks its rule by the tag
 * and guards on the kind. A spawner that handed a creeper a flinch would produce
 * a mob that ticks nothing, which is exactly the mismatch that function's last
 * paragraph is about. Endermites carry ecosystem state for their pearl-spawned
 * approach policy; kinds without a rule carry no behaviour state.
 */
export const initialBehaviourOfKind = (kind: EntityKind): MobBehaviour => {
  if (kind === SHULKER_KIND) return hostileMobSnapshot(undefined, { shulker: initialShulkerState() })
  if (ECOSYSTEM_MOB_KINDS.includes(kind as (typeof ECOSYSTEM_MOB_KINDS)[number])) return hostileMobSnapshot(initialEcosystemMobState())
  if (kind === ENDERMAN_KIND) return hostileMobSnapshot(STEADY_ENDERMAN)
  if (kind === ZOMBIE_KIND) return hostileMobSnapshot(undefined)
  if (kind === CREEPER_KIND) return hostileMobSnapshot(DORMANT_FUSE)
  return undefined
}

/**
 * How many hostiles may exist at once.
 *
 * `../mob/hostile-spawn.ts` supplies the difficulty table; this value exposes
 * the normal cap for callers that need the default.
 *
 * THE DIVERGENCE THIS NOTE USED TO RECORD IS GONE. It read: 「the reference's cap
 * is over ALL hostiles and this one is per kind, because `countOfKind` is the
 * census mc-sim publishes and a total-hostiles count would need this repository
 * to enumerate which kinds are hostile — a roster it does not have. With exactly
 * one hostile kind the two agree; the day a second arrives, the cap has to become
 * a sum and this comment is where that is recorded.」
 *
 * The day arrived with `./mob-spawn-search`. The roster is `HOSTILE_KINDS` and
 * the cap is a sum over it — see `hostilePopulation`. The cost is one
 * `countOfKind` call per hostile kind per accepted candidate instead of one,
 * which is two calls today and is the correct shape however long the list grows:
 * mc-sim's census answers about ONE kind (mc-sim DN-11 — `countOfKind` 「compares
 * two strings the caller supplied and that is the whole of its interest」), so a
 * total is this repository's to add up.
 */
export const MAX_HOSTILE_COUNT: number = HOSTILE_SPAWN_SETTINGS.normal.maxPopulation

/**
 * How many hostiles are on the roster right now.
 *
 * A SUM over `HOSTILE_KINDS` rather than a single count, and re-read per
 * accepted candidate rather than hoisted — see `applySpawnAttempts` on why
 * hoisting it breaks the cap in the only frame where the cap is what is being
 * tested.
 */
export const hostilePopulation = <S>(roster: EntityManagerApi<S>): Effect.Effect<number> =>
  Effect.reduce(HOSTILE_KINDS, () => 0, (total, kind) =>
    Effect.map(roster.countOfKind(kind), (count) => total + count),
  )

export const MAX_PASSIVE_COUNT = 16

export const passiveCensusKinds = (kind: EntityKind): ReadonlyArray<EntityKind> =>
  kind === EntityKind('bat') || kind === EntityKind('squid')
    ? [kind]
    : PASSIVE_MOB_KINDS.filter((entry) => entry !== EntityKind('bat') && entry !== EntityKind('squid'))

/** Total across all seven passive kinds; spawn caps use separate censuses. */
export const passivePopulation = <S>(roster: EntityManagerApi<S>): Effect.Effect<number> =>
  Effect.reduce(PASSIVE_MOB_KINDS, () => 0, (total, kind) =>
    Effect.map(roster.countOfKind(kind), (count) => total + count),
  )

/**
 * A player-caused casualty with no Looting context.
 *
 * Bow and melee hits carry the attacker's Looting level, and drop resolution
 * uses it; hits that omit it, such as non-player damage, resolve at level
 * zero. Experience resolution always uses level zero.
 */
const NO_LOOTING_LEVEL = Result.getOrThrow(EnchantmentLevel.result(0))
const SLAIN_WITHOUT_LOOTING: MobKill = { _tag: 'Slain', lootingLevel: NO_LOOTING_LEVEL }

/** Resolve table-backed drops for a kernel entity kind. */
export const dropRulesOfKind = (kind: EntityKind): Result.Result<ReadonlyArray<MobDropRule>, { readonly _tag: 'UnknownMobKind'; readonly kind: EntityKind }> =>
  mobDropRulesOfKind(kind)

/** The adult base XP value; variable rules are resolved with casualty context. */
export const xpRewardOfKind = (kind: EntityKind): Result.Result<number, { readonly _tag: 'UnknownMobKind'; readonly kind: EntityKind }> => {
  const rule = mobExperienceRuleOfKind(kind)
  return Result.isFailure(rule) ? Result.fail(rule.failure) : Result.succeed(rule.success.adult.min)
}

export const dropRollsNeeded = (kind: EntityKind): Result.Result<number, { readonly _tag: 'UnknownMobKind'; readonly kind: EntityKind }> => {
  const table = mobDropTableOfKind(kind)
  return Result.isFailure(table)
    ? Result.fail(table.failure)
    : Result.succeed(dropRollsNeededForTable(table.success))
}

/**
 * Roll a kind's loot from a flat array of rolls.
 *
 * `rolls[2n]` is line `n`'s chance roll and `rolls[2n + 1]` its count roll, which
 * is the same two-at-a-time convention `../mob/enderman-teleport`'s
 * `endermanTeleportOffset` reads its array with. The `?? 0` is a total-function
 * formality rather than a fallback — the caller draws exactly
 * `dropRollsNeeded(kind)` — and it lands on `LOWEST_ROLLS`, which
 * `../mob/mob-drop` documents as the every-"always"-branch, smallest-count
 * answer.
 */
export const rollDropsOfKind = (
  kind: EntityKind,
  kill: MobKill,
  rolls: ReadonlyArray<number>,
): Result.Result<ReadonlyArray<MobDrop>, { readonly _tag: 'UnknownMobKind'; readonly kind: EntityKind }> => {
  const table = mobDropTableOfKind(kind)
  return Result.isFailure(table)
    ? Result.fail(table.failure)
    : Result.succeed(rollMobTable(table.success, kill, makeMobDropRollSequence(rolls)))
}

/** Validate persisted state; only explicitly omitted legacy fields are migrated. */
export const repairMobBehaviour = (kind: EntityKind, behaviour: unknown): MobBehaviour => {
  if (isMobBehaviourRepairFault(behaviour)) return behaviour
  if (
    hasHostileMobSnapshotMetadata(behaviour) &&
    (HOSTILE_KINDS.includes(kind) || ECOSYSTEM_MOB_KINDS.includes(kind as (typeof ECOSYSTEM_MOB_KINDS)[number]))
  ) {
    const inner = repairHostileInner(kind, behaviour.behaviour, Object.hasOwn(behaviour, 'behaviour'))
    if (Result.isFailure(inner)) return { _tag: 'MobBehaviourRepairFault', failure: inner.failure }
    const movementPresent = Object.hasOwn(behaviour, 'movement')
    const movement = repairMobMovementState(behaviour.movement)
    if (Result.isFailure(movement) || (movementPresent && movement.success === undefined)) {
      return { _tag: 'MobBehaviourRepairFault', failure: { _tag: 'MobMovementStateRepairFailure' } }
    }
    if ((kind !== ENDERMAN_KIND && (Object.hasOwn(behaviour, 'endermanAnger') || Object.hasOwn(behaviour, 'ecosystem'))) ||
      (kind !== SHULKER_KIND && Object.hasOwn(behaviour, 'shulker'))) {
      return { _tag: 'MobBehaviourRepairFault', failure: { _tag: 'MobBehaviourStateRepairFailure', kind } }
    }
    if (!isHostileMobSnapshot(behaviour)) {
      return { _tag: 'MobBehaviourRepairFault', failure: { _tag: 'MobBehaviourStateRepairFailure', kind } }
    }
    return inner.success === behaviour.behaviour && Object.hasOwn(behaviour, 'behaviour')
      ? behaviour
      : hostileMobSnapshot(inner.success, {
          ageTicks: behaviour.ageTicks,
          persistent: behaviour.persistent,
          named: behaviour.named,
          tamed: behaviour.tamed,
          ...(movement.success === undefined ? {} : { movement: movement.success }),
          ...(behaviour.endermanAnger === undefined ? {} : { endermanAnger: behaviour.endermanAnger }),
          ...(behaviour.ecosystem === undefined ? {} : { ecosystem: behaviour.ecosystem }),
          ...(behaviour.shulker === undefined ? {} : { shulker: behaviour.shulker }),
          ...(behaviour.heldItem === undefined ? {} : { heldItem: behaviour.heldItem }),
        })
  }

  if (kind === CREEPER_KIND) {
    const fuse = repairCreeperFuse(behaviour, behaviour !== undefined)
    return Result.isFailure(fuse)
      ? { _tag: 'MobBehaviourRepairFault', failure: fuse.failure }
      : hostileMobSnapshot(fuse.success)
  }

  if (kind === ENDERMAN_KIND) {
    const flinch = repairEndermanFlinch(behaviour, behaviour !== undefined)
    return Result.isFailure(flinch)
      ? { _tag: 'MobBehaviourRepairFault', failure: flinch.failure }
      : hostileMobSnapshot(flinch.success)
  }

  if (kind === ZOMBIE_KIND) {
    const inner = repairHostileInner(kind, behaviour, behaviour !== undefined)
    return Result.isFailure(inner)
      ? { _tag: 'MobBehaviourRepairFault', failure: inner.failure }
      : hostileMobSnapshot(inner.success)
  }

  if (kind === SHULKER_KIND) {
    return behaviour === undefined
      ? hostileMobSnapshot(undefined, { shulker: initialShulkerState() })
      : { _tag: 'MobBehaviourRepairFault', failure: { _tag: 'MobBehaviourStateRepairFailure', kind } }
  }

  if (ECOSYSTEM_MOB_KINDS.includes(kind as (typeof ECOSYSTEM_MOB_KINDS)[number])) {
    const ecosystem = repairEcosystemMobState(behaviour, behaviour !== undefined)
    return Result.isFailure(ecosystem)
      ? { _tag: 'MobBehaviourRepairFault', failure: ecosystem.failure }
      : hostileMobSnapshot(ecosystem.success ?? migrateLegacyMissingEcosystemMobState())
  }

  if (kind === PRIMED_TNT_KIND) {
    const tnt = repairPrimedTnt(behaviour, behaviour !== undefined)
    return Result.isFailure(tnt)
      ? { _tag: 'MobBehaviourRepairFault', failure: tnt.failure }
      : tnt.success
  }

  if (kind === DROPPED_ITEM_KIND) {
    if (isDroppedItemBehaviour(behaviour)) return behaviour
    if (!isLegacyDroppedItemBehaviour(behaviour)) {
      return { _tag: 'MobBehaviourRepairFault', failure: { _tag: 'MobBehaviourStateRepairFailure', kind: 'dropped-item' } }
    }
    return { ...behaviour, durability: durabilityForItem(behaviour.item) }
  }

  return undefined
}

const repairCreeperFuse = (
  value: unknown,
  fieldPresent: boolean,
): Result.Result<CreeperFuse, MobStateRepairFailure> => {
  if (!fieldPresent) return Result.succeed(migrateLegacyMissingCreeperFuse())
  return isCreeperFuse(value)
    ? Result.succeed(value)
    : Result.fail({ _tag: 'MobBehaviourStateRepairFailure', kind: CREEPER_KIND })
}

const migrateLegacyMissingCreeperFuse = (): CreeperFuse => DORMANT_FUSE

const repairEndermanFlinch = (
  value: unknown,
  fieldPresent: boolean,
): Result.Result<EndermanFlinch, MobStateRepairFailure> => {
  if (!fieldPresent) return Result.succeed(migrateLegacyMissingEndermanFlinch())
  return isEndermanFlinch(value)
    ? Result.succeed(value)
    : Result.fail({ _tag: 'MobBehaviourStateRepairFailure', kind: ENDERMAN_KIND })
}

const migrateLegacyMissingEndermanFlinch = (): EndermanFlinch => STEADY_ENDERMAN

const repairPrimedTnt = (
  value: unknown,
  fieldPresent: boolean,
): Result.Result<PrimedTnt, MobStateRepairFailure> => {
  if (!fieldPresent) return Result.succeed(migrateLegacyMissingPrimedTntFuse())
  return isPrimedTnt(value)
    ? Result.succeed(value)
    : Result.fail({ _tag: 'MobBehaviourStateRepairFailure', kind: 'primed-tnt' })
}

const migrateLegacyMissingPrimedTntFuse = (): PrimedTnt => FRESH_PRIMED_TNT

const repairHostileInner = (
  kind: EntityKind,
  behaviour: unknown,
  fieldPresent: boolean,
): Result.Result<HostileMobSnapshot['behaviour'], MobStateRepairFailure> => {
  if (kind === CREEPER_KIND) return repairCreeperFuse(behaviour, fieldPresent)
  if (kind === ENDERMAN_KIND) return repairEndermanFlinch(behaviour, fieldPresent)
  if (kind === ZOMBIE_KIND) return repairEcosystemMobState(behaviour, fieldPresent)
  if (kind === SHULKER_KIND) return fieldPresent
    ? Result.fail({ _tag: 'MobBehaviourStateRepairFailure', kind })
    : Result.succeed(undefined)
  // The caller admits only hostile or ecosystem kinds; the three special hostiles returned above.
  return Result.map(repairEcosystemMobState(behaviour, fieldPresent), (ecosystem) =>
    ecosystem ?? migrateLegacyMissingEcosystemMobState(),
  )
}

const migrateLegacyMissingEcosystemMobState = (): EcosystemMobState => initialEcosystemMobState()

type HostileMobSnapshotEnvelope = Readonly<{
  _tag: 'HostileMob'
  behaviour?: unknown
  movement?: unknown
  endermanAnger?: unknown
  ecosystem?: unknown
  shulker?: unknown
  heldItem?: unknown
  ageTicks: number
  persistent: boolean
  named: boolean
  tamed: boolean
}>

const hasHostileMobSnapshotMetadata = (value: unknown): value is HostileMobSnapshotEnvelope => {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<HostileMobSnapshotEnvelope>
  return (
    candidate._tag === 'HostileMob' &&
    typeof candidate.ageTicks === 'number' &&
    Number.isFinite(candidate.ageTicks) &&
    candidate.ageTicks >= 0 &&
    typeof candidate.persistent === 'boolean' &&
    typeof candidate.named === 'boolean' &&
    typeof candidate.tamed === 'boolean'
  )
}

export const isHostileMobSnapshot = (value: unknown): value is HostileMobSnapshot => {
  if (!hasHostileMobSnapshotMetadata(value)) return false
  if (Object.hasOwn(value, 'endermanAnger') &&
    Result.isFailure(Schema.decodeUnknownResult(EndermanAngerSchema, { onExcessProperty: 'error' })(value.endermanAnger))) return false
  if (Object.hasOwn(value, 'ecosystem')) {
    const ecosystem = repairEcosystemMobState(value.ecosystem, true)
    if (Result.isFailure(ecosystem) || !Equal.equals(ecosystem.success, value.ecosystem)) return false
  }
  if (Object.hasOwn(value, 'shulker') && !isShulkerState(value.shulker)) return false
  if (Object.hasOwn(value, 'heldItem') && !(typeof value.heldItem === 'string' && isItemType(value.heldItem))) return false
  return Result.isSuccess(repairMobMovementState(value.movement))
}

export const isDroppedItemBehaviour = (value: unknown): value is DroppedItemBehaviour => {
  if (!hasDroppedItemFields(value)) return false
  const durabilityValid = isDamageableItemType(value.item)
    ? value.count === 1 && isValidDurabilityForItem(value.item, value.durability)
    : value.durability === null
  if (!durabilityValid) return false
  if (typeof value.customName === 'string' && value.customName.trim().length === 0) return false
  if (value.itemComponents !== undefined && (
    Object.hasOwn(value.itemComponents, 'customName') || Object.hasOwn(value.itemComponents, 'enchantments') ||
    Result.isFailure(itemStackFromUnknown(value.item, value.count, {
      components: { ...value.itemComponents, customName: value.customName, enchantments: undefined },
    }))
  )) return false
  if (value.enchantments === undefined) return true
  return decodeEnchantedItem({
    item: value.item,
    durability: value.durability,
    enchantments: value.enchantments,
  }).ok
}

const hasDroppedItemFields = (
  value: unknown,
): value is {
  readonly _tag: 'DroppedItem'
  readonly item: ItemType
  readonly count: number
  readonly durability?: unknown
  readonly eligibleFromFrame?: number
  readonly customName?: import('@nerima-games/mc-kernel').TextComponent
  readonly itemComponents?: Omit<import('@nerima-games/mc-kernel').ItemComponents, 'customName' | 'enchantments'>
  readonly enchantments?: ReadonlyArray<Enchantment>
} => {
  if (typeof value !== 'object' || value === null) return false
  return '_tag' in value && value._tag === 'DroppedItem' &&
    'item' in value && typeof value.item === 'string' && isItemType(value.item) &&
    'count' in value && typeof value.count === 'number' &&
    Number.isInteger(value.count) && value.count > 0 &&
    (!('eligibleFromFrame' in value) || value.eligibleFromFrame === undefined ||
      (typeof value.eligibleFromFrame === 'number' && Number.isInteger(value.eligibleFromFrame) && value.eligibleFromFrame >= 0)) &&
    (!('customName' in value) || value.customName === undefined || isTextComponent(value.customName)) &&
    (!('itemComponents' in value) || value.itemComponents === undefined ||
      (typeof value.itemComponents === 'object' && value.itemComponents !== null && !Array.isArray(value.itemComponents))) &&
    (!('enchantments' in value) || value.enchantments === undefined || Array.isArray(value.enchantments))
}

const isLegacyDroppedItemBehaviour = (
  value: unknown,
): value is Omit<DroppedItemBehaviour, 'durability'> =>
  hasDroppedItemFields(value) &&
  !Object.hasOwn(value, 'durability') &&
  (!isDamageableItemType(value.item) || value.count === 1)

/**
 * Is this actually a `CreeperFuse`?
 *
 * Written against `unknown` rather than against the declared type, because on the
 * load path the declared type is a CLAIM: the value is JSON that mc-save parsed
 * and mc-sim handed straight back, and mc-sim cannot check it (that is the whole
 * reason `BehaviourRepair` exists). So every field is tested on the value before
 * any property access or comparison can coerce it into looking deliberate — the
 * discipline `normaliseRoster` states one layer down.
 *
 * A burn time that is not a number would make the fuse neither advance nor end —
 * `../mob/creeper-fuse`'s header calls that 「a mob that hisses forever」 — and a
 * negative one would buy the player time no rule granted, so `Lit` is the one tag
 * that has to look inside.
 */
const isCreeperFuse = (value: unknown): value is CreeperFuse => {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const tag = (value as { readonly _tag?: unknown })._tag
  if (tag === 'Dormant' || tag === 'Detonated') {
    return true
  }

  const burnedSecs = (value as { readonly burnedSecs?: unknown }).burnedSecs
  return tag === 'Lit' && typeof burnedSecs === 'number' && Number.isFinite(burnedSecs) &&
    burnedSecs >= 0 && burnedSecs < CREEPER_FUSE_SECS
}

/**
 * Is this actually an `EndermanFlinch`?
 *
 * Against `unknown` for `isCreeperFuse`'s reason, and SHORTER than it for a
 * reason worth stating rather than leaving as an apparent asymmetry: the flinch
 * carries no fields, so there is no number a save file can put out of range and
 * nothing to test but the tag. That is the second dividend of spelling one bit as
 * a union — `../mob/creeper-fuse`'s 「a mob that hisses forever」 has no analogue
 * here, because there is no counter to be `NaN`.
 */
const isEndermanFlinch = (value: unknown): value is EndermanFlinch => {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const tag = (value as { readonly _tag?: unknown })._tag
  return tag === 'Steady' || tag === 'Struck'
}

/**
 * The frame path's two tag tests, which are NOT the load path's above.
 *
 * The load path is handed JSON and must not believe a field until it has looked
 * at it. These are handed a value that came out of `spawn` or out of
 * `repairMobBehaviour`, so its FIELDS are already trusted and only its TAG is in
 * question — a host may legally spawn a creeper holding a flinch, and `sweepMobs`
 * has to answer that without ticking the wrong rule. Reusing `isCreeperFuse` here
 * would run four extra checks per creeper per frame to re-learn something the
 * load path already established.
 */
const isFuse = (behaviour: MobBehaviour): behaviour is CreeperFuse =>
  behaviour !== undefined &&
  (behaviour._tag === 'Dormant' || behaviour._tag === 'Lit' || behaviour._tag === 'Detonated')

const isFlinch = (behaviour: MobBehaviour): behaviour is EndermanFlinch =>
  behaviour !== undefined && (behaviour._tag === 'Steady' || behaviour._tag === 'Struck')

const innerBehaviour = (behaviour: MobBehaviour): HostileMobSnapshot['behaviour'] =>
  isHostileMobSnapshot(behaviour) ? behaviour.behaviour : behaviour as HostileMobSnapshot['behaviour']

/** What a creeper hands the rest of the frame on the one step it detonates. */
export type Blast = {
  /** The entity that produced it. It is already off the roster by the time this is read. */
  readonly source: EntityId
  readonly kind: EntityKind
  /**
   * Where it went off.
   *
   * `../mob/explosion.ts`'s `Explosion` deliberately carries no position — 「the
   * host already has it」 — and this is the host putting it back. The rule stays
   * free of a coordinate vocabulary it does not own; the frame, which does the
   * measuring, supplies the measurement.
   */
  readonly at: Position
  readonly explosion: Explosion
}

/** The causes that permit experience for a mob casualty. */
export type MobKillCredit = 'player' | 'player-triggered-tnt' | 'tamed-wolf'

/** WCC metadata carried beside the behavior that mc-sim owns. */
export type MobEntity = Entity<MobBehaviour> & Readonly<{
  dimension?: Dimension
  killCredit?: MobKillCredit
  lastHitTick?: SimulationTickValue
}>

export type MobRoster = Omit<EntityRoster<MobBehaviour>, 'entities'> & Readonly<{
  entities: ReadonlyArray<MobEntity>
  resolvedMobProjectileIds?: ReadonlyArray<ProjectileId>
  pendingMobProjectileImpacts?: ReadonlyArray<MobProjectilePendingImpact>
  shulkerBulletTracking?: ShulkerBulletTrackingMap
}>

export type ShulkerBulletTrackingMap = Readonly<Record<ProjectileId, ShulkerBulletTracking>>

export type ShulkerBulletTracking = Readonly<{
  target: EntityId
  steps: ReturnType<typeof NonNegativeTickCount>
  direction: 'east' | 'west' | 'up' | 'down' | 'north' | 'south'
  lastSteeredTick: SimulationTickValue
}>

export type MobProjectilePendingImpact = Readonly<{
  id: ProjectileId
  source: EntityId
  kind: import('@nerima-games/mc-sim').EntityKind
  hit:
    | Readonly<{ kind: 'entity'; entityId: EntityId; point: WorldPosition }>
    | Readonly<{ kind: 'block'; point: WorldPosition }>
}>

/** A mob that died to a blow, for drop and experience resolution outside the sweep. */
export type MobCasualty = Readonly<{
  id: EntityId
  kind: EntityKind
  at: Position
  dimension?: Dimension
  killCredit?: MobKillCredit
  lootingLevel?: EnchantmentLevel
  lastHitTick?: SimulationTickValue
  deathTick?: SimulationTickValue
  age?: MobAge
  sheared?: boolean
  size?: MobSize
  burning?: boolean
  killedByChargedCreeper?: boolean
  experienceRoll?: MobExperienceRoll
  undroppedEquipmentCount?: MobUndroppedEquipmentCount
  equipmentXpRolls?: ReadonlyArray<MobExperienceRoll>
  firstDragonDeath?: boolean
}>

export type MobExperienceRoll = number & Brand.Brand<'MobExperienceRoll'>
export type MobUndroppedEquipmentCount = number & Brand.Brand<'MobUndroppedEquipmentCount'>

export const MOB_EXPERIENCE_CREDIT_WINDOW_TICKS = 100

const hasRecentPlayerCredit = (
  casualty: Pick<MobCasualty, 'killCredit' | 'lastHitTick' | 'deathTick'>,
): boolean =>
  casualty.killCredit === 'player-triggered-tnt' ||
  (
    (casualty.killCredit === 'player' || casualty.killCredit === 'tamed-wolf') &&
    casualty.lastHitTick !== undefined &&
    casualty.deathTick !== undefined &&
    casualty.deathTick >= casualty.lastHitTick &&
    casualty.deathTick - casualty.lastHitTick <= MOB_EXPERIENCE_CREDIT_WINDOW_TICKS
  )

type RecentMobHit = Readonly<{
  killCredit: Exclude<MobKillCredit, 'player-triggered-tnt'>
  lastHitTick: SimulationTickValue
}>

const recentMobHit = (
  killCredit: Exclude<MobKillCredit, 'player-triggered-tnt'> | undefined,
  lastHitTick: SimulationTickValue | undefined,
): RecentMobHit | undefined =>
  killCredit === undefined || lastHitTick === undefined
    ? undefined
    : { killCredit, lastHitTick }

const latestMobHit = (
  previous: RecentMobHit | undefined,
  next: RecentMobHit | undefined,
): RecentMobHit | undefined =>
  next === undefined || (previous !== undefined && next.lastHitTick < previous.lastHitTick)
    ? previous
    : next

const mobCasualty = (
  entity: MobEntity,
  deathTick: SimulationTickValue | undefined,
  latestHit?: RecentMobHit,
  killCredit = latestHit?.killCredit ?? entity.killCredit,
  lastHitTick = latestHit?.lastHitTick ?? entity.lastHitTick,
  burning = false,
  lootingLevel?: EnchantmentLevel,
): MobCasualty => {
  const snapshot = isHostileMobSnapshot(entity.behaviour) ? entity.behaviour : undefined
  const behaviour = snapshot?.behaviour ?? entity.behaviour
  const animal = behaviour?._tag === 'EcosystemMob' ? behaviour.animal : undefined
  return {
    id: entity.id,
    kind: entity.kind,
    at: entity.feetPosition,
    ...(entity.dimension === undefined ? {} : { dimension: entity.dimension }),
    ...(killCredit === undefined ? {} : { killCredit }),
    ...(lastHitTick === undefined ? {} : { lastHitTick }),
    ...(lootingLevel === undefined ? {} : { lootingLevel }),
    ...(deathTick === undefined ? {} : { deathTick }),
    ...(burning ? { burning: true } : {}),
    ...(animal === undefined ? {} : { age: animal.growthTicks > 0 ? 'baby' as const : 'adult' as const, sheared: animal.sheared }),
  }
}

const retainMobMetadata = (
  candidate: MobRoster,
  previous: MobRoster,
  recentHits: ReadonlyMap<EntityId, RecentMobHit> = new Map(),
): MobRoster => {
  if (candidate === previous && recentHits.size === 0) return previous
  const previousById = new Map(previous.entities.map((entity) => [entity.id, entity]))
  const resolvedMobProjectileIds = candidate.resolvedMobProjectileIds ?? previous.resolvedMobProjectileIds
  const pendingMobProjectileImpacts = candidate.pendingMobProjectileImpacts ?? previous.pendingMobProjectileImpacts
  const shulkerBulletTracking = candidate.shulkerBulletTracking ?? previous.shulkerBulletTracking
  return {
    ...candidate,
    ...(resolvedMobProjectileIds === undefined ? {} : { resolvedMobProjectileIds }),
    ...(pendingMobProjectileImpacts === undefined ? {} : { pendingMobProjectileImpacts }),
    ...(shulkerBulletTracking === undefined ? {} : { shulkerBulletTracking }),
    entities: candidate.entities.map((entity) => {
      const prior = previousById.get(entity.id)
      const recent = recentHits.get(entity.id)
      const dimension = entity.dimension ?? prior?.dimension
      const killCredit = recent?.killCredit ?? entity.killCredit ?? prior?.killCredit
      const lastHitTick = recent?.lastHitTick ?? entity.lastHitTick ?? prior?.lastHitTick
      if (
        dimension === entity.dimension &&
        killCredit === entity.killCredit &&
        lastHitTick === entity.lastHitTick
      ) return entity
      return {
        ...entity,
        ...(dimension === undefined ? {} : { dimension }),
        ...(killCredit === undefined ? {} : { killCredit }),
        ...(lastHitTick === undefined ? {} : { lastHitTick }),
      }
    }),
  }
}


/** One entity, and what a shot took off it. See `resolveBowHits`. */
export type BowHit = {
  readonly id: EntityId
  /** Health points, already scaled by charge and Power (`../interactions/draw-bow.ts`). */
  readonly damage: number
  readonly killCredit?: Exclude<MobKillCredit, 'player-triggered-tnt'>
  readonly lastHitTick?: SimulationTickValue
}

// ---------------------------------------------------------------------------
// Measurement
// ---------------------------------------------------------------------------

/**
 * Blocks between two points, in THREE dimensions.
 *
 * 3D for both consumers, and the two are different rules that happen to agree:
 * `../mob/hostile-despawn` documents its distance as 3D explicitly (the
 * reference's `distanceToPlayerSq` over x, y and z), and the creeper's ignition
 * range is a radius around a mob rather than a footprint. `../mob/hostile-spawn`'s
 * band is the one that is HORIZONTAL, and it never reaches this function — the
 * spawn rule takes its own `distanceToPlayerBlocksXZ` from the candidate, which
 * is measured by whoever proposed the cell.
 *
 * TOTAL: a coordinate that is not a number yields `NaN`, which `despawnVerdict`
 * answers with `Despawn` and `stepCreeperFuse` answers with "nobody in range".
 * Both are the inert direction, and both are the rules' decisions rather than
 * this function's.
 */
export const distanceBetween = (from: Position, to: Position): number =>
  Math.hypot(from.x - to.x, from.y - to.y, from.z - to.z)

/**
 * The cell a continuous point is standing in.
 *
 * `Math.floor` and not `Math.round`, which is why `Position` and
 * `BlockPosition` are distinct types:
 * a mob at `y = 64.0` is at the BOTTOM of cell 64, and rounding would put a
 * creeper standing on the floor of a room one cell above it and blow the roof
 * off instead of the floor.
 */
export const cellOf = (position: Position): BlockPosition | undefined => {
  const x = Result.getOrUndefined(BlockAxis.result(Math.floor(position.x)))
  const y = Result.getOrUndefined(BlockAxis.result(Math.floor(position.y)))
  const z = Result.getOrUndefined(BlockAxis.result(Math.floor(position.z)))
  return x === undefined || y === undefined || z === undefined ? undefined : blockPosition(x, y, z)
}

const teleportCellOf = (position: EndermanTeleportPosition): BlockPosition | undefined => {
  const x = Result.getOrUndefined(BlockAxis.result(position.x))
  const y = Result.getOrUndefined(BlockAxis.result(position.y))
  const z = Result.getOrUndefined(BlockAxis.result(position.z))
  return x === undefined || y === undefined || z === undefined ? undefined : blockPosition(x, y, z)
}

const teleportPositionOf = (value: EndermanTeleportPosition): Position =>
  kernelPosition(
    Result.getOrThrow(PositionAxis.result(value.x)),
    Result.getOrThrow(PositionAxis.result(value.y)),
    Result.getOrThrow(PositionAxis.result(value.z)),
  )

// ---------------------------------------------------------------------------
// The sweep
// ---------------------------------------------------------------------------

/**
 * The shared steps. See the module header — these are the allocation the sweep
 * cannot remove and this file can.
 *
 * `EntityStep<S, never>` is assignable to `EntityStep<S, A>` for every `A`
 * (`emit` is `never | undefined`, i.e. `undefined`), so one value serves every
 * sweep in this file whatever it emits — which is the same trick mc-sim plays
 * with `EntityTransition<never>` one level down.
 */
const IGNORED: EntityStep<MobBehaviour, never> = { transition: UNCHANGED, emit: undefined }
const SWEPT: EntityStep<MobBehaviour, never> = { transition: DESPAWNED, emit: undefined }

/** The scratch records, mutable so that they can be refilled rather than rebuilt. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/** What the frame knows that the rules need. */
export type MobFrameSenses = {
  readonly simulationTick: SimulationTickValue
  readonly endermanGaze: Readonly<{ target: EntityId | undefined; looking: ReadonlySet<EntityId>; visible: ReadonlySet<EntityId> }>
  /**
   * Where the mobs' target is, or `undefined` for no target at all.
   *
   * NOT a large distance — `../mob/creeper-fuse` and `../mob/hostile-despawn`
   * both take `undefined` to mean "there is no player", and both answer it
   * differently on purpose (a fuse stays out; a mob is KEPT, because a world with
   * nobody in it has nobody to be far from). Collapsing the two into a big number
   * would silently pick one of those answers for both.
   */
  readonly target: Position | undefined
  readonly dt: DeltaTimeSecsValue
  /** Additive until the world host supplies its difficulty; omitted means normal. */
  readonly difficulty?: HostileDifficulty
  readonly drownedTarget?: Readonly<{ daytime: boolean; playerInWater: boolean; thunderstorm: boolean }>
  /**
   * Stage-computed surroundings of the undead, spiders and endermen. Absence fails
   * closed: the burn timer is preserved, a spider stays hostile and an enderman
   * senses no water or daylight.
   */
  readonly undeadDaylight?: ReadonlyMap<EntityId, Readonly<{ exposed: boolean; inWater: boolean; bright?: boolean }>>
  /** Creepers with no clear sight of `target`; to their fuse it is as good as absent. */
  readonly obscuredCreepers?: ReadonlySet<EntityId>
}

/**
 * How many rolls one teleport search may consume: two per attempt, sixteen
 * attempts, and the search reads them `rolls[2n]` / `rolls[2n + 1]`.
 *
 * THE WHOLE BUDGET IS DRAWN EVEN THOUGH THE SEARCH USUALLY STOPS EARLY, and the
 * over-draw is the point rather than the cost. `endermanTeleportOffset` returns
 * the FIRST offset that lands in the 8..32 band, so a lucky first attempt reads
 * two rolls and an unlucky run reads all thirty-two; advancing the seed by
 * whichever it happened to need would make the next mob's loot depend on which
 * attempt this mob's teleport succeeded on. Drawing a fixed budget makes the
 * sequence depend only on WHETHER an enderman teleported, which is the property
 * `../frame-rolls` asks for — and it keeps the seed stable under a change to the
 * band, which would otherwise silently reshuffle every later draw.
 *
 * The alternative — handing the rule a generator so it could draw lazily — would
 * put the shape of randomness inside `domain/mob/`, where `../mob/mob-drop` and
 * `../mob/enderman-teleport` both deliberately take a flat array instead.
 */
export const ENDERMAN_TELEPORT_ROLLS: number = ENDERMAN_TELEPORT_ATTEMPTS * 2

/** A frame's mob sweep: what blew up, and where the generator ended. */
export type MobSweep = {
  readonly blasts: ReadonlyArray<Blast>
  readonly attacks: ReadonlyArray<MobAttackEvent>
  readonly teleports: ReadonlyArray<EndermanTeleportProbe>
  readonly faults: ReadonlyArray<MobFrameRuleFault>
  /**
   * The seed to keep. Advanced by exactly the rolls the rules asked for and by no
   * more — see the module header, and `ENDERMAN_TELEPORT_ROLLS` for the one place
   * a budget is drawn rather than a single roll.
   */
  readonly seed: number
}

export type MobAttackEvent = EcosystemAttack & {
  readonly source: EntityId
  readonly at: Position
}

/** A deterministic teleport decision awaiting world-backed landing validation. */
export type EndermanTeleportProbe = {
  readonly _tag: 'EndermanTeleport'
  readonly entityId: EntityId
  readonly current: EndermanTeleportPosition
  readonly anchor: EndermanTeleportPosition
  readonly rolls: ReadonlyArray<number>
}

export type EndermanTeleportRosterFault = Readonly<{
  _tag: 'EndermanTeleportWorldQueryFailure'
  entityId: EntityId
  failure: EntityWorldQueryFailure
}>

type EndermanTeleportProbeResolution = Readonly<{
  destinations: ReadonlyMap<EntityId, Position>
  faults: ReadonlyArray<EndermanTeleportRosterFault>
}>

/**
 * One frame of every mob: sweep for despawns, burn every creeper's fuse, move
 * every enderman that wants to move, and collect the blasts.
 *
 * ONE sweep and not four. mc-sim's `sweep` is a single `Ref.modify` over the
 * whole roster, so four passes would be four atomic updates with four windows
 * between them — and a mob that despawned in the first would still be ticked by
 * the second in whatever the frame loop forked in between. It is also four
 * closure calls per mob where one will do. The enderman was added INSIDE this
 * closure for that reason and not as a sibling of it; a second pass would also
 * have cost the idle frame a second `distinctStepObjects` count, which is the
 * number `test/vertical-slice.test.ts` reads to prove the frame allocates
 * nothing.
 *
 * THE ORDER INSIDE THE STEP IS A DECISION. The despawn sweep runs FIRST, so a
 * creeper 200 blocks away is removed rather than having its fuse evaluated
 * against a distance that already decided its fate. The reference reaches the
 * same order by accident — its maintenance lane despawns before its AI lane ticks
 * — and the visible difference is a creeper at the edge of the world that would
 * otherwise be dormant, ticked, and then removed on the same frame. An enderman
 * gets the same treatment for the sharper version of the same reason: a mob about
 * to be swept must not draw a roll, because a roll it consumed would move every
 * later mob's loot.
 *
 * THE RULE IS CHOSEN BY THE BEHAVIOUR'S TAG AND GUARDED BY THE KIND. Neither
 * alone is enough. The tag is what makes the union discriminable — `sweepMobs`
 * cannot ask mc-sim what kind of state it is holding, because mc-sim is built not
 * to know — and the kind is what stops a host's `spawn({ kind: pig, behaviour:
 * DORMANT_FUSE })` from producing an exploding pig. `repairMobBehaviour` enforces
 * the same agreement on the load path; this is the frame path's half of it.
 */
export type MobFrameRuleFault = Readonly<{
  _tag: 'MobFrameRuleFault'
  entityId: EntityId
  failure: FrameRollFailure | DespawnVerdictFailure | Readonly<{ _tag: 'EndermanAngerTimeFailure'; field: 'expiresAt' }>
}>

type MobFrameEvent = Blast | MobAttackEvent | EndermanTeleportProbe | MobFrameRuleFault

const MOB_TICK_DELTA_SECS = DeltaTimeSecs(1 / 20)

const advanceUndeadBurn = (
  kind: EntityKind,
  id: EntityId,
  state: EcosystemMobState,
  senses: MobFrameSenses,
): EcosystemMobState => {
  if (kind === EntityKind('squid')) {
    const exposure = senses.undeadDaylight?.get(id)
    if (exposure === undefined) return state
    const previous = state.squidDryTicks ?? 0
    const ticks = exposure.inWater ? 0 : previous === Number.MAX_SAFE_INTEGER ? previous - 19 : previous + 1
    return { ...state, squidDryTicks: NonNegativeTickCount(ticks) }
  }
  if (kind !== ZOMBIE_KIND && kind !== SKELETON_KIND && kind !== EntityKind('zombie_villager') && kind !== EntityKind('drowned')) return state
  const exposure = senses.undeadDaylight?.get(id)
  if (exposure === undefined) return state
  if (exposure.inWater) return { ...state, burningTicks: NonNegativeTickCount(0) }
  const activeTicks = state.burningTicks > 0 ? state.burningTicks : exposure.exposed ? 160 : 0
  return { ...state, burningTicks: NonNegativeTickCount(Math.max(0, activeTicks - 1)) }
}

type MobFrameSweep = Readonly<{
  step: (entity: Entity<MobBehaviour>) => EntityStep<MobBehaviour, MobFrameEvent>
  finish: (events: ReadonlyArray<MobFrameEvent>) => MobSweep
}>

const makeMobFrameSweep = (senses: MobFrameSenses, seed: number): MobFrameSweep => {
    // Allocated once per sweep, refilled once per entity. See the module header
    // for why that is worth the mutation, and why it is safe.
    const despawnScratch: Mutable<DespawnCandidate> = {
      distanceToPlayerBlocks: undefined,
      // Refilled per entity from the kind and the stored behaviour.
      persistent: false,
    }
    const creeperScratch: Mutable<CreeperSenses> = { distanceToTargetBlocks: undefined }
    const endermanScratch: Mutable<EndermanSenses> = {
      damagedThisStep: false,
      // ALWAYS ZERO, AND THE MISSING MEASUREMENT IS A LANE RATHER THAN A FIELD.
      // `stuckTicks` is 「consecutive host frames it has failed to move」, which
      // needs somebody whose job it was to move it: the reference's counter is
      // written by its pathfinding lane
      // (`entity-manager-ai-enderman-teleport.ts:25,52`) and means "the path made
      // no progress". Nothing in this repository writes a mob's `feetPosition`
      // except the teleport four lines below, so deriving the count from position
      // equality would make it a plain FRAME COUNTER — true for every mob on
      // every frame — and every enderman in the world would teleport once every
      // 41 frames forever, on a measurement that carries no information.
      //
      // Storing it on `EndermanFlinch` would not help: the flag is the honest
      // shape of a fact the frame HAS, and this is a fact the frame does not.
      // What it wants is `ARENA_MISSING`'s 「AI / pathfinding」 row — a movement
      // lane reporting whether a mob made progress towards a goal, which is
      // mc-physics' write and mc-sim's goal. Until one exists the stuck branch of
      // `endermanTeleportUrge` cannot fire, and the rule keeps it because
      // `test/mob.test.ts` pins its boundary against the reference's oracle.
      stuckTicks: 0,
      roll: 0,
    }

    // The local cursor. See the module header: not a `Ref`, advanced only where a
    // rule asks for a roll, and handed back beside the blasts.
    let cursor = seed

    const step = (entity: Entity<MobBehaviour>): EntityStep<MobBehaviour, MobFrameEvent> => {
        if (entity.kind === DROPPED_ITEM_KIND && isDroppedItemBehaviour(entity.behaviour)) {
          return IGNORED
        }

        // Primed TNT is advanced through mc-sim's TntService owner. Keeping a
        // second fuse lane here would let the roster and TNT owner diverge.
        if (entity.kind === PRIMED_TNT_KIND && isPrimedTnt(entity.behaviour)) return IGNORED

        const distance =
          senses.target === undefined ? undefined : distanceBetween(entity.feetPosition, senses.target)

        const snapshot = isHostileMobSnapshot(entity.behaviour) ? entity.behaviour : undefined
        const ageTicks = snapshot === undefined ? undefined : snapshot.ageTicks + 1
        despawnScratch.distanceToPlayerBlocks = distance
        if (ageTicks === undefined) delete despawnScratch.ageTicks
        else despawnScratch.ageTicks = ageTicks
        despawnScratch.persistent = PERSISTENT_MOB_KINDS.includes(entity.kind) || (snapshot?.persistent ?? false)
        if (snapshot === undefined) {
          delete despawnScratch.named
          delete despawnScratch.tamed
        } else {
          despawnScratch.named = snapshot.named
          despawnScratch.tamed = snapshot.tamed
        }
        despawnScratch.difficulty = senses.difficulty ?? 'normal'
        delete despawnScratch.randomRoll
        if (
          distance !== undefined &&
          distance > RANDOM_DESPAWN_MIN_DISTANCE_BLOCKS &&
          distance <= DESPAWN_DISTANCE_BLOCKS &&
          ageTicks !== undefined &&
          ageTicks > RANDOM_DESPAWN_MIN_AGE_TICKS &&
          !despawnScratch.persistent &&
          !despawnScratch.named &&
          !despawnScratch.tamed &&
          despawnScratch.difficulty !== 'peaceful'
        ) {
          const draw = nextRoll(cursor)
          if (Result.isFailure(draw)) {
            return {
              transition: UNCHANGED,
              emit: { _tag: 'MobFrameRuleFault', entityId: entity.id, failure: draw.failure },
            }
          }
          cursor = draw.success.seed
          despawnScratch.randomRoll = draw.success.roll
        }
        const despawn = despawnVerdict(despawnScratch)
        if (Result.isFailure(despawn)) {
          return {
            transition: UNCHANGED,
            emit: { _tag: 'MobFrameRuleFault', entityId: entity.id, failure: despawn.failure },
          }
        }
        if (despawn.success._tag === 'Despawn') {
          // NO DROPS. A despawn is not a death: nobody killed it, nobody is there
          // to pick anything up, and `../mob/mob-drop`'s `MobKill` has no case for
          // it because there is nothing to decide.
          return SWEPT
        }

        const behaviour = innerBehaviour(entity.behaviour)
        let endermanAnger = snapshot?.endermanAnger
        let endermanEcosystem = snapshot?.ecosystem
        if (entity.kind === ENDERMAN_KIND && isFlinch(behaviour)) {
          const previous = endermanAnger
          const gaze = senses.endermanGaze
          const validTarget = senses.target !== undefined && gaze.target !== undefined &&
            distance !== undefined && distance <= 64
          if (previous !== undefined && (!validTarget ||
            (previous.stareTicks === 5 && senses.simulationTick >= previous.expiresAt))) {
            endermanAnger = undefined
          } else if (previous !== undefined && previous.target !== gaze.target) {
            endermanAnger = gaze.target !== undefined && gaze.looking.has(entity.id)
              ? { target: gaze.target, stareTicks: 1 } : undefined
          } else if (previous?.stareTicks !== 5) {
            if (!validTarget || !gaze.looking.has(entity.id) || gaze.target === undefined) {
              endermanAnger = undefined
            } else if (previous?.stareTicks === 4) {
              const draw = nextRoll(cursor)
              if (Result.isFailure(draw)) return {
                transition: UNCHANGED,
                emit: { _tag: 'MobFrameRuleFault', entityId: entity.id, failure: draw.failure },
              }
              cursor = draw.success.seed
              // Uniform 400–780 ticks inclusive, sampled once at acquisition.
              // https://github.com/mahtomedi/minecraft/blob/main/src/main/java/net/minecraft/world/entity/monster/EnderMan.java#L85
              // https://github.com/mahtomedi/minecraft/blob/main/src/main/java/net/minecraft/util/TimeUtil.java#L11-L12
              const deadline = senses.simulationTick + 400 + Math.floor(draw.success.roll * 381)
              if (!Number.isSafeInteger(deadline)) return {
                transition: UNCHANGED,
                emit: { _tag: 'MobFrameRuleFault', entityId: entity.id,
                  failure: { _tag: 'EndermanAngerTimeFailure', field: 'expiresAt' } },
              }
              endermanAnger = { target: gaze.target, stareTicks: 5, expiresAt: SimulationTick(deadline) }
            } else {
              endermanAnger = { target: gaze.target,
                stareTicks: previous === undefined ? 1 : previous.stareTicks === 1 ? 2 : previous.stareTicks === 2 ? 3 : 4 }
            }
          }
          if (endermanAnger !== undefined && endermanEcosystem === undefined) {
            endermanEcosystem = initialEcosystemMobState()
          }
          const provoked = endermanAnger?.stareTicks === 5
          if (endermanEcosystem !== undefined && endermanEcosystem.provoked !== provoked) {
            endermanEcosystem = { ...endermanEcosystem, provoked }
          }
        }
        const storedBehaviour = (
          next: Exclude<HostileMobSnapshot['behaviour'], undefined>,
        ): MobBehaviour => {
          if (snapshot === undefined && endermanAnger === undefined && endermanEcosystem === undefined) return next
          const stored = snapshot === undefined
            ? { ...hostileMobSnapshot(next) }
            : { ...snapshot, behaviour: next, ageTicks: snapshot.ageTicks + 1 }
          if (entity.kind === ENDERMAN_KIND) {
            if (endermanAnger === undefined) delete stored.endermanAnger
            else stored.endermanAnger = endermanAnger
            if (endermanEcosystem !== undefined) stored.ecosystem = endermanEcosystem
          }
          return stored
        }
        if (entity.kind === SHULKER_KIND &&
          (entity.behaviour === undefined || (snapshot !== undefined && behaviour === undefined))) {
          const current = snapshot?.shulker ?? initialShulkerState()
          const shell = stepShulkerShell(current.shell, {
            hasTarget: distance !== undefined && distance <= SHULKER_ATTACK_RANGE_BLOCKS,
            damageTakenThisTick: current.damaged ? 1 : 0,
            healthPoints: entity.healthPoints,
            maxHealthPoints: maxHealthOfKind(entity.kind),
          })
          const fire = shell.canFire && current.cooldownTicks === 0
          const shulker: ShulkerBehaviourState = {
            shell: shell.shell,
            cooldownTicks: NonNegativeTickCount(fire ? SHULKER_ATTACK_INTERVAL_TICKS : Math.max(0, current.cooldownTicks - 1)),
            damaged: false,
          }
          return {
            transition: changed({ feetPosition: entity.feetPosition, healthPoints: entity.healthPoints,
              behaviour: { ...(snapshot ?? hostileMobSnapshot(undefined)), shulker, ageTicks: ageTicks ?? 1 } }),
            emit: fire ? { _tag: 'MobAttack', attackerKind: SHULKER_KIND, mode: 'projectile', damage: SHULKER_ATTACK_DAMAGE,
              source: entity.id, at: entity.feetPosition } : undefined,
          }
        }
        if (entity.kind === ZOMBIE_KIND) {
          const zombieState = behaviour?._tag === 'EcosystemMob' ? behaviour : initialEcosystemMobState()
          const ecosystemStep = stepEcosystemMob(
            entity.kind,
            zombieState,
            entity.feetPosition,
            senses.target,
            MOB_TICK_DELTA_SECS,
          )
          const state = advanceUndeadBurn(entity.kind, entity.id, ecosystemStep.state, senses)
          return {
            transition: changed({
              feetPosition: entity.feetPosition,
              healthPoints: entity.healthPoints,
              behaviour: storedBehaviour(state),
            }),
            emit: undefined,
          }
        }


        if (ECOSYSTEM_MOB_KINDS.includes(entity.kind) && behaviour?._tag === 'EcosystemMob') {
          // A spider nobody has hit leaves the player alone while it stands in the light.
          const calm = !behaviour.provoked && ((entity.kind === SPIDER_KIND &&
            senses.undeadDaylight?.get(entity.id)?.bright === true) ||
            (entity.kind === 'drowned' && senses.drownedTarget?.daytime === true &&
              !senses.drownedTarget.playerInWater && !senses.drownedTarget.thunderstorm))
          const ecosystemStep = stepEcosystemMob(
            entity.kind,
            behaviour,
            entity.feetPosition,
            calm ? undefined : senses.target,
            MOB_TICK_DELTA_SECS,
          )
          const state = advanceUndeadBurn(entity.kind, entity.id, ecosystemStep.state, senses)
          return {
            transition: changed({
              feetPosition: entity.feetPosition,
              healthPoints: entity.healthPoints,
              behaviour: storedBehaviour(state),
            }),
            emit: ecosystemStep.attack === undefined
              ? undefined
              : { ...ecosystemStep.attack, source: entity.id, at: entity.feetPosition },
          }
        }

        if (behaviour === undefined) {
          // The whole cost of a mob this repository has no rule for: one closure
          // call, one distance, and a shared object.
          return IGNORED
        }

        if (entity.kind === CREEPER_KIND && isFuse(behaviour)) {
          creeperScratch.distanceToTargetBlocks = senses.obscuredCreepers?.has(entity.id) === true ? undefined : distance
          const fuseStep = stepCreeperFuse(behaviour, creeperScratch, MOB_TICK_DELTA_SECS)

          if (fuseStep.explosion !== undefined) {
            // DESPAWNED rather than stored as `Detonated`, and the two are not the
            // same frame's difference. `../mob/mob-drop`'s `MobKill` records that
            // the reference's detonating creeper drops nothing only because a
            // `return` in one file happens to precede the drop path in another —
            // 「the behaviour is right and the mechanism is an accident」. Removing
            // it here, on the step that produced the blast, makes the ordering a
            // property of this loop instead: the creeper is off the roster before
            // the blast is resolved, so it cannot be damaged by its own explosion
            // and cannot be counted as slain by it.
            return {
              transition: DESPAWNED,
              emit: {
                source: entity.id,
                kind: entity.kind,
                at: entity.feetPosition,
                explosion: fuseStep.explosion,
              },
            }
          }

          // Reference identity, not deep equality. `stepCreeperFuse` returns the
          // ARGUMENT fuse when nothing happened (a dormant creeper out of range, a
          // detonated one), so `===` is exact here and costs nothing — and it is
          // what lets an idle frame reach mc-sim's zero-allocation path.
          return fuseStep.fuse === behaviour && snapshot === undefined
            ? IGNORED
            : {
                transition: changed({
                  feetPosition: entity.feetPosition,
                  healthPoints: entity.healthPoints,
                  behaviour: storedBehaviour(fuseStep.fuse),
                }),
                emit: undefined,
              }
        }

        if (entity.kind === ENDERMAN_KIND && isFlinch(behaviour)) {
          const struck = behaviour._tag === 'Struck'
          const anger = endermanAnger
          const staring = distance !== undefined && distance <= 16 &&
            senses.endermanGaze.looking.has(entity.id)
          const target = anger?.stareTicks === 5 &&
            senses.endermanGaze.target === anger.target ? senses.target : undefined
          const melee = endermanEcosystem === undefined ? undefined : stepMobMeleeAttack(entity.kind,
            endermanEcosystem, entity.feetPosition, target,
            !struck && !staring && senses.endermanGaze.visible.has(entity.id))
          if (melee !== undefined) endermanEcosystem = melee.state
          if (melee?.attack !== undefined) {
            return {
              transition: changed({
                feetPosition: entity.feetPosition,
                healthPoints: entity.healthPoints,
                behaviour: storedBehaviour(STEADY_ENDERMAN),
              }),
              emit: { ...melee.attack, source: entity.id, at: entity.feetPosition },
            }
          }

          // THE CHASE LANE ONLY RUNS WHEN THERE IS SOMETHING TO CHASE, and this
          // is the one gate the frame adds rather than the rule.
          // `ENDERMAN_CHASE_TELEPORT_CHANCE` is documented as 「a CHASING
          // enderman」 and both of the branches it can reach anchor on `target`,
          // so an enderman with no target has nothing to measure a destination
          // from — and drawing a roll to decide something unactionable would move
          // every later mob's loot for nothing. The flinch is checked first
          // because the damage branch anchors on `self` and needs no target at
          // all: a mob hit in an empty world can still flee.
          //
          // A chase requires the stored angry target to match this player.
          // Looking at the enderman pauses pursuit without clearing that target.
          const surroundings = senses.undeadDaylight?.get(entity.id)
          const inWater = surroundings?.inWater === true
          let exposedToDaylight = false
          if (surroundings?.exposed === true && !inWater && !struck) {
            const daylight = nextRoll(cursor)
            if (Result.isFailure(daylight)) {
              return {
                transition: UNCHANGED,
                emit: { _tag: 'MobFrameRuleFault', entityId: entity.id, failure: daylight.failure },
              }
            }
            cursor = daylight.success.seed
            exposedToDaylight = daylight.success.roll < ENDERMAN_DAYLIGHT_TELEPORT_CHANCE
          }
          const staredAtClose = staring && anger?.stareTicks === 5 &&
            distance < ENDERMAN_STARE_TELEPORT_DISTANCE_BLOCKS
          if (!struck && !inWater && !exposedToDaylight && !staredAtClose && (target === undefined || staring)) {
            return snapshot === undefined && endermanAnger === undefined && endermanEcosystem === undefined
              ? IGNORED
              : {
                  transition: changed({
                    feetPosition: entity.feetPosition,
                    healthPoints: entity.healthPoints,
                    behaviour: storedBehaviour(behaviour),
                  }),
                  emit: undefined,
                }
          }

          endermanScratch.damagedThisStep = struck
          endermanScratch.inWater = inWater
          endermanScratch.exposedToDaylight = exposedToDaylight
          endermanScratch.staredAtClose = staredAtClose
          const draw = nextRoll(cursor)
          if (Result.isFailure(draw)) {
            return {
              transition: UNCHANGED,
              emit: { _tag: 'MobFrameRuleFault', entityId: entity.id, failure: draw.failure },
            }
          }
          cursor = draw.success.seed
          endermanScratch.roll = draw.success.roll

          const urge = endermanTeleportUrge(endermanScratch)
          // The verdict picks its own anchor and the frame supplies the position
          // for it. See the module header on why the reference lost this.
          const anchor =
            urge._tag === 'Stay'
              ? undefined
              : urge.anchor === 'self'
                ? entity.feetPosition
                : target

          let teleport: EndermanTeleportProbe | undefined
          if (anchor !== undefined) {
            // The successful urge draw supplies a legal seed; the probe budget is fixed.
            const batch = Result.getOrThrow(drawRolls(cursor, ENDERMAN_TELEPORT_ROLLS))
            cursor = batch.seed
            // NO `endermanTeleportCandidates(...).length > 0` GATE: it is
            // exhaustively proven always true for every roll this call site can
            // actually produce, so it is not a correctness gate here, only dead
            // weight. `endermanTeleportCandidates` (enderman-teleport.ts) walks
            // exactly `ENDERMAN_TELEPORT_ATTEMPTS` (16) roll pairs and returns
            // empty only when every pair misses `withinTeleportBand`
            // (distance in [8, 32] blocks of a 64x64 offset square) — and
            // `batch.rolls` here is always the output of `drawRolls(cursor, 32)`
            // chained from `nextRoll`'s Park-Miller MINSTD generator
            // (frame-rolls.ts), whose modulus (2^31 - 1) and multiplier (16807,
            // a primitive root of the modulus) give it a full 2,147,483,646-state
            // period. An exhaustive search over every state in that period as
            // the pre-flinch-roll starting cursor (four full periods, ~9.16e9
            // trials, /tmp/find-enderman-miss-seed2.mjs mirroring
            // normaliseSeed/nextRoll/offsetFromRoll/withinTeleportBand exactly)
            // found zero seeds where all 16 attempts miss the band. The gate
            // this replaces was also non-load-bearing even if the proof were
            // ever invalidated by a future constant change: `resolveEndermanTeleportProbes`
            // re-derives and validates candidates against the loaded chunk
            // snapshot downstream, and an inert probe with no safe destination
            // resolves to no teleport (`resolveSafeEndermanTeleport`'s
            // identity-return contract) rather than a wrong one.
            teleport = {
              _tag: 'EndermanTeleport',
              entityId: entity.id,
              current: entity.feetPosition,
              anchor,
              rolls: batch.rolls,
            }
          }

          // An unstruck chase has stored anger and therefore always has a snapshot.
          // A blow is spent whether or not it moved the mob. `STEADY_ENDERMAN` is
          // shared, so clearing the flinch allocates nothing beyond the state
          // record every `Changed` transition needs.
          return {
            transition: changed({
              feetPosition: entity.feetPosition,
              healthPoints: entity.healthPoints,
              behaviour: storedBehaviour(STEADY_ENDERMAN),
            }),
            emit: teleport,
          }
        }

        // A behaviour whose tag does not match its kind. `repairMobBehaviour`
        // replaces these on the load path; a host that spawns one directly gets
        // the same answer as a pig, which is the inert one.
        return IGNORED
      }
    const finish = (events: ReadonlyArray<MobFrameEvent>): MobSweep => {
        const blasts: Blast[] = []
        const attacks: MobAttackEvent[] = []
        const teleports: EndermanTeleportProbe[] = []
        const faults: MobFrameRuleFault[] = []

        for (const event of events) {
          if (!('_tag' in event)) blasts.push(event)
          else if (event._tag === 'EndermanTeleport') teleports.push(event)
          else if (event._tag === 'MobFrameRuleFault') faults.push(event)
          else attacks.push(event)
        }

        return { blasts, attacks, teleports, faults, seed: cursor }
      }
    return { step, finish }
}

export type MobRosterSweep = MobSweep & Readonly<{ roster: MobRoster }>

/** Calculate one mob frame over an owner snapshot without writing through a service. */
export const planMobRosterSweep = (
  roster: MobRoster,
  senses: MobFrameSenses,
  seed: RandomSeed,
): MobRosterSweep => {
  const frame = makeMobFrameSweep(senses, seed)
  const swept = sweepRoster(roster, frame.step)
  return { roster: retainMobMetadata(swept.roster, roster), ...frame.finish(swept.emitted) }
}

export type MobMovementRosterFault =
  | Readonly<{
      _tag: 'MobMovementRosterFailure'
      reason: 'invalid-state'
      entityId: EntityId
      entityKind: EntityKind
      repairFailure: MobStateRepairFailure
    }>
  | Readonly<{
      _tag: 'MobMovementRosterFailure'
      reason: 'invalid-state'
      entityId: EntityId
    }>
  | Readonly<{
      _tag: 'MobMovementRosterFailure'
      reason: 'invalid-goal'
      entityId: EntityId
    }>
  | Readonly<{
      _tag: 'MobMovementRosterFailure'
      reason: 'simulation-rejected'
      entityId: EntityId
      failure: MobMovementFailure
    }>
  | Readonly<{
      _tag: 'MobMovementRosterFailure'
      reason: 'step-failed'
      entityId: EntityId
      failure: MobMovementFailure
    }>
  | Readonly<{
      _tag: 'MobMovementRosterFailure'
      reason: 'world-query-failed'
      entityId: EntityId
      worldFailure: MobMovementWorldFailure
    }>

const ecosystemStateForMovement = (
  entity: MobEntity,
): Result.Result<EcosystemMobState | undefined, MobStateRepairFailure> => {
  if (!MOB_MOVEMENT_POLICIES.has(entity.kind)) return Result.succeed(undefined)
  const snapshot = isHostileMobSnapshot(entity.behaviour) ? entity.behaviour : undefined
  const behaviour = snapshot === undefined ? entity.behaviour : snapshot.behaviour
  if (behaviour === undefined) return Result.succeed(undefined)
  if (entity.kind === ENDERMAN_KIND && isFlinch(behaviour)) {
    const ecosystem = snapshot?.ecosystem === undefined ? initialEcosystemMobState() : snapshot.ecosystem
    const provoked = snapshot?.endermanAnger?.stareTicks === 5
    return Result.succeed(ecosystem.provoked === provoked ? ecosystem : { ...ecosystem, provoked })
  }
  if (entity.kind === CREEPER_KIND && isFuse(behaviour)) {
    // A creeper stores a fuse, not a wander phase, so its age turns its heading.
    return Result.succeed({ ...initialEcosystemMobState(), motionPhase: snapshot?.ageTicks ?? 0 })
  }
  const ecosystem = repairEcosystemMobState(behaviour)
  if (Result.isFailure(ecosystem)) return ecosystem
  return ecosystem
}

const movementHasMomentum = (movement: MobMovementState | undefined): boolean =>
  movement !== undefined && (
    !movement.isGrounded ||
    movement.body.vx !== 0 ||
    movement.body.vy !== 0 ||
    movement.body.vz !== 0
  )

/** Flying and swimming kinds that have no behaviour here, so their movement profile says they walk. */
const FLOATING_KINDS_WITHOUT_BEHAVIOUR: ReadonlySet<string> = new Set([
  'allay', 'ender_dragon', 'parrot', 'phantom', 'vex', 'wither',
  'axolotl', 'cod', 'dolphin', 'elder_guardian', 'glow_squid', 'guardian', 'pufferfish', 'salmon', 'tadpole', 'tropical_fish',
])

/** The interrupted fall of a mob that has no goal to walk to. */
const unfinishedFallOf = (kind: EntityKind, snapshot: HostileMobSnapshot | undefined): MobMovementState | undefined => {
  const movement = snapshot?.movement
  if (movement === undefined || !movementHasMomentum(movement) || FLOATING_KINDS_WITHOUT_BEHAVIOUR.has(kind)) return undefined
  return movement.profile.kind === 'swimmer' || movement.profile.kind === 'flyer' ? undefined : movement
}

const movementGoalFor = (
  entity: MobEntity,
  ecosystem: EcosystemMobState,
  target: Position | undefined,
): Position => ecosystem.movementGoal ?? movementGoalForEcosystemMob(
  entity.kind,
  ecosystem,
  entity.feetPosition,
  target,
)

const movementGoalDiffers = (entity: MobEntity, goal: Position): boolean =>
  goal.x !== entity.feetPosition.x || goal.y !== entity.feetPosition.y || goal.z !== entity.feetPosition.z

export const hasMobMovementCandidates = (
  roster: MobRoster,
  dimension: Dimension,
  target?: Position,
): boolean => roster.entities.some((entity) => {
  if (entity.dimension !== undefined && entity.dimension !== dimension) return false
  const ecosystemResult = ecosystemStateForMovement(entity)
  if (Result.isFailure(ecosystemResult)) return false
  const ecosystem = ecosystemResult.success
  const snapshot = isHostileMobSnapshot(entity.behaviour) ? entity.behaviour : undefined
  if (ecosystem === undefined) return unfinishedFallOf(entity.kind, snapshot) !== undefined
  const previous = snapshot?.movement ?? ecosystem.movement
  return entity.kind === 'squid' || movementGoalDiffers(entity, movementGoalFor(entity, ecosystem, target)) || movementHasMomentum(previous)
})

/** mc-sim's default of 256 is too small for hostiles that spawn up to 40 blocks away on uneven ground. */
const MOB_PATH_NODE_BUDGET = NonNegativeTickCount(1024)

const WANDER_HEIGHT_OFFSETS = [0, 1, -1, 2, -2, 3, -3, 4, -4] as const

/** `goal` moved to a height a walker can stand at, turning away from columns that have none. */
const standingGoalFor = (
  entity: MobEntity,
  ecosystem: EcosystemMobState,
  goal: Position,
  world: MobMovementWorldAdapter,
): Position => {
  const { width, height } = entityMovementDimensionsOf(entity.kind)
  const scale = ecosystem.animal !== undefined && ecosystem.animal.growthTicks > 0 ? 0.5 : 1
  const size = { width: BlockLength(width * scale), height: BlockLength(height * scale) }
  for (const heading of wanderHeadings(entity.kind, ecosystem, entity.feetPosition, goal)) {
    const column = mobMovementCell(heading)
    if (column === undefined) continue
    for (const offset of WANDER_HEIGHT_OFFSETS) {
      if (!mobCanStandAt(world, { ...column, y: BlockAxis(column.y + offset) }, size)) continue
      return offset === 0 ? heading : kernelPosition(heading.x, PositionAxis(column.y + offset), heading.z)
    }
  }
  return goal
}

/** `movement` with the body of an animal of this age, or `movement` itself when the size already fits. */
const movementAtGrownSize = (
  entity: MobEntity,
  ecosystem: EcosystemMobState,
  movement: MobMovementState,
): MobMovementState => {
  if (ecosystem.animal === undefined) return movement
  const dimensions = entityMovementDimensionsOf(entity.kind)
  const scale = ecosystem.animal.growthTicks > 0 ? 0.5 : 1
  const width = BlockLength(dimensions.width * scale)
  const height = BlockLength(dimensions.height * scale)
  if (movement.profile.width === width && movement.profile.height === height) return movement
  return {
    ...movement,
    profile: { ...movement.profile, width, height },
    body: { ...movement.body, y: CentreY(entity.feetPosition.y + height / 2) },
    path: [],
    pathIndex: NonNegativeTickCount(0),
    stuckTicks: NonNegativeTickCount(0),
  }
}

const mobWithMovement = (
  entity: MobEntity,
  ecosystem: EcosystemMobState,
  movement: MobMovementState,
  feetPosition: Position,
): MobEntity => {
  const behaviour: MobBehaviour = isHostileMobSnapshot(entity.behaviour)
    ? { ...entity.behaviour, movement }
    : isFuse(entity.behaviour)
      ? hostileMobSnapshot(entity.behaviour, { movement })
      : { ...ecosystem, movement }
  return { ...entity, feetPosition, behaviour }
}

/** One hit's push: which mob, which way, and how far when nothing is in the way. */
export type MobKnockback = Readonly<{
  id: EntityId
  direction: KnockbackDirection
  distance: BlockLength
}>

/**
 * Push each struck mob along its knockback, up to the first solid block. The mob's
 * stored movement goes with it, so its next step starts from where it was pushed.
 * A mob whose surroundings cannot be read stays where it is.
 */
export const planMobKnockbackRoster = (
  roster: MobRoster,
  knockbacks: ReadonlyArray<MobKnockback>,
  world: MobMovementWorldAdapter,
): MobRoster => {
  if (knockbacks.length === 0) return roster
  const entities = roster.entities.map((entity) => knockbacks.reduce(
    (pushed, knockback) => knockback.id === entity.id ? pushedMob(pushed, knockback, world) : pushed,
    entity,
  ))
  return retainMobMetadata({ ...roster, entities }, roster)
}

const pushedMob = (entity: MobEntity, knockback: MobKnockback, world: MobMovementWorldAdapter): MobEntity => {
  // A shulker is fixed to its block.
  if (entity.kind === SHULKER_KIND) return entity
  const ecosystemResult = ecosystemStateForMovement(entity)
  if (Result.isFailure(ecosystemResult)) return entity
  const ecosystem = ecosystemResult.success
  const stored = isHostileMobSnapshot(entity.behaviour) && entity.behaviour.movement !== undefined
    ? entity.behaviour.movement
    : ecosystem?.movement
  const current = stored ?? initialMobMovementState(entity.id, entity.kind, entity.feetPosition, entity.feetPosition)
  if (current === undefined) return entity
  world.resetQueryFailure()
  const moved = pushMobMovement(
    ecosystem === undefined ? current : movementAtGrownSize(entity, ecosystem, current),
    knockback.direction,
    knockback.distance,
    world,
    entity.kind === 'drowned',
  )
  if (moved === undefined) return entity
  const feet = movementFeetPosition(moved)
  if (ecosystem !== undefined) return mobWithMovement(entity, ecosystem, moved, feet)
  const snapshot = entity.behaviour === undefined ? hostileMobSnapshot(undefined) : entity.behaviour
  return { ...entity, feetPosition: feet, behaviour: isHostileMobSnapshot(snapshot) ? { ...snapshot, movement: moved } : snapshot }
}

/** A path search that failed, with everything its result depended on. */
export type FailedMobPathSearch = Readonly<{
  movement: MobMovementState
  footprint: MobMovementReadFootprint
  step: ReturnType<typeof stepMobMovementsForTick>
}>

export type FailedMobPathSearches = ReadonlyMap<EntityId, FailedMobPathSearch>

const standsOnUnloadedCell = (world: MobMovementWorldAdapter, feetPosition: Position): boolean => {
  const cell = mobMovementCell(feetPosition)
  return cell !== undefined && Result.getOrElse(Result.map(world.cellAt(cell), ({ _tag }) => _tag === 'Unloaded'), () => false)
}

export const planMobMovementRoster = (
  roster: MobRoster,
  target: Position | undefined,
  world: MobMovementWorldAdapter,
  simulationTick: SimulationTickValue,
  dimension: Dimension,
  endermanGaze: MobFrameSenses['endermanGaze'],
  previousFailedSearches: FailedMobPathSearches = new Map(),
  drownedTarget?: MobFrameSenses['drownedTarget'],
): Result.Result<Readonly<{
  roster: MobRoster
  faults: ReadonlyArray<MobMovementRosterFault>
  failedSearches: FailedMobPathSearches
}>, never> => {
  const entries: Array<Readonly<{ entity: MobEntity; movement: MobMovementState; snapshot?: HostileMobSnapshot; ecosystem: EcosystemMobState }>> = []
  const falls: Array<Readonly<{ entity: MobEntity; snapshot: HostileMobSnapshot; movement: MobMovementState }>> = []
  const faults: MobMovementRosterFault[] = []
  for (const entity of roster.entities) {
    if (entity.dimension !== undefined && entity.dimension !== dimension) continue
    const snapshot = isHostileMobSnapshot(entity.behaviour) ? entity.behaviour : undefined
    const standsStill = entity.kind === ENDERMAN_KIND && (
      endermanGaze.target === undefined ||
      (snapshot?.endermanAnger?.stareTicks === 5 && simulationTick >= snapshot.endermanAnger.expiresAt) ||
      (endermanGaze.looking.has(entity.id) && target !== undefined && distanceBetween(entity.feetPosition, target) <= 16) ||
      snapshot?.endermanAnger?.target !== endermanGaze.target)
    const ecosystemResult: ReturnType<typeof ecosystemStateForMovement> = standsStill
      ? Result.succeed(undefined)
      : ecosystemStateForMovement(entity)
    if (Result.isFailure(ecosystemResult)) {
      faults.push({
        _tag: 'MobMovementRosterFailure',
        reason: 'invalid-state',
        entityId: entity.id,
        entityKind: entity.kind,
        repairFailure: ecosystemResult.failure,
      })
      continue
    }
    const ecosystem = ecosystemResult.success
    if (ecosystem === undefined) {
      const movement = unfinishedFallOf(entity.kind, snapshot)
      if (snapshot !== undefined && movement !== undefined) falls.push({ entity, snapshot, movement })
      continue
    }
    const previous = snapshot?.movement ?? ecosystem.movement
    const drownedCalm = entity.kind === 'drowned' && !ecosystem.provoked && drownedTarget?.daytime === true &&
      !drownedTarget.playerInWater && !drownedTarget.thunderstorm
    const wanted = drownedCalm ? entity.feetPosition : movementGoalFor(entity, ecosystem, target)
    if (entity.kind !== 'squid' && !movementGoalDiffers(entity, wanted) && !movementHasMomentum(previous)) continue
    world.resetQueryFailure()
    // A world that throws here is left to mc-sim, which rejects it and names the failure.
    const goal = Result.getOrElse(Result.try(() => standingGoalFor(entity, ecosystem, wanted, world)), () => wanted)
    const goalFailure = world.queryFailure()
    if (goalFailure !== undefined) {
      faults.push({ _tag: 'MobMovementRosterFailure', reason: 'world-query-failed', entityId: entity.id, worldFailure: goalFailure })
      continue
    }
    let mode: 'ground' | 'swimmer' | undefined
    if (entity.kind === 'drowned') {
      const cell = mobMovementCell(entity.feetPosition)
      if (cell === undefined) {
        faults.push({ _tag: 'MobMovementRosterFailure', reason: 'invalid-state', entityId: entity.id })
        continue
      }
      const sample = world.cellAt(cell)
      if (Result.isFailure(sample)) {
        faults.push({ _tag: 'MobMovementRosterFailure', reason: 'world-query-failed', entityId: entity.id, worldFailure: sample.failure })
        continue
      }
      mode = sample.success._tag === 'Loaded' && sample.success.properties.fluid === 'water' ? 'swimmer' : 'ground'
    }
    let movement = previous === undefined || (mode !== undefined && previous.profile.kind !== mode)
      ? initialMobMovementState(entity.id, entity.kind, entity.feetPosition, goal, mode)
      : movementStateForGoal(previous, goal)
    if (movement !== undefined) movement = movementAtGrownSize(entity, ecosystem, movement)
    if (movement === undefined) {
      faults.push(previous === undefined
        ? { _tag: 'MobMovementRosterFailure', reason: 'invalid-state', entityId: entity.id }
        : { _tag: 'MobMovementRosterFailure', reason: 'invalid-goal', entityId: entity.id })
      continue
    }
    // Its search could only fail, and it would still take one of the tick's few searches.
    if (standsOnUnloadedCell(world, entity.feetPosition)) continue
    entries.push({ entity, movement, ...(snapshot === undefined ? {} : { snapshot }), ecosystem })
  }
  const fallStep = (
    entityId: EntityId,
    movement: MobMovementState,
    step: typeof stepMobWithoutPath = stepMobWithoutPath,
  ): MobMovementState | undefined => {
    const fallen = step(movement, world)
    if (Result.isFailure(fallen)) {
      faults.push({ _tag: 'MobMovementRosterFailure', reason: 'step-failed', entityId,
        failure: { _tag: 'MobMovementPhysicsFailure', index: NonNegativeTickCount(0), reason: 'step-body-failed' } })
      return undefined
    }
    const worldFailure = world.queryFailure()
    if (worldFailure !== undefined) {
      faults.push({ _tag: 'MobMovementRosterFailure', reason: 'world-query-failed', entityId, worldFailure })
      return undefined
    }
    return fallen.success
  }
  const dropped = new Map<MobEntity, MobEntity>()
  for (const { entity, snapshot, movement } of falls) {
    world.resetQueryFailure()
    const next = fallStep(entity.id, movement)
    if (next === undefined) continue
    const overlapsUnloaded = world.bodyOverlapsUnloadedCell(next)
    if (Result.isFailure(overlapsUnloaded)) {
      faults.push({ _tag: 'MobMovementRosterFailure', reason: 'world-query-failed', entityId: entity.id,
        worldFailure: overlapsUnloaded.failure })
      continue
    }
    if (overlapsUnloaded.success) continue
    dropped.set(entity, { ...entity, feetPosition: movementFeetPosition(next), behaviour: { ...snapshot, movement: next } })
  }
  const updated = new Map<MobEntity, Readonly<{
    entry: (typeof entries)[number]
    movement: MobMovementState
    feet: Position
  }>>()
  const searchCursor = entries.length === 0 ? 0 : Number(simulationTick) % entries.length
  const orderedEntries = [
    ...entries.slice(searchCursor),
    ...entries.slice(0, searchCursor),
  ]
  let searchesRemaining = Number(DEFAULT_MOB_MOVEMENT_SETTINGS.maxSearchesPerTick)
  const failedSearches = new Map<EntityId, FailedMobPathSearch>()
  for (const { id } of roster.entities) {
    const failed = previousFailedSearches.get(id)
    if (failed !== undefined) failedSearches.set(id, failed)
  }
  const tracker = mobMovementReadTracker(world)
  for (const entry of orderedEntries) {
    world.resetQueryFailure()
    if (entry.movement.profile.kind === 'swimmer' || entry.movement.profile.kind === 'flyer') {
      const moved = stepVolumetricMobMovement(entry.movement, world, entry.entity.kind === 'drowned', entry.entity.kind === 'squid')
      if (Result.isFailure(moved)) {
        if (moved.failure._tag === 'VolumetricPhysicsFailure') {
          faults.push({ _tag: 'MobMovementRosterFailure', reason: 'step-failed', entityId: entry.entity.id,
            failure: { _tag: 'MobMovementPhysicsFailure', index: NonNegativeTickCount(0), reason: 'step-body-failed' } })
        } else {
          faults.push({ _tag: 'MobMovementRosterFailure', reason: 'world-query-failed', entityId: entry.entity.id,
            worldFailure: moved.failure })
        }
        continue
      }
      const worldFailure = world.queryFailure()
      if (worldFailure !== undefined) {
        faults.push({ _tag: 'MobMovementRosterFailure', reason: 'world-query-failed', entityId: entry.entity.id, worldFailure })
        continue
      }
      const overlap = world.bodyOverlapsUnloadedCell(moved.success)
      if (Result.isFailure(overlap)) {
        faults.push({ _tag: 'MobMovementRosterFailure', reason: 'world-query-failed', entityId: entry.entity.id, worldFailure: overlap.failure })
        continue
      }
      updated.set(entry.entity, overlap.success
        ? { entry, movement: entry.movement, feet: entry.entity.feetPosition }
        : { entry, movement: moved.success, feet: movementFeetPosition(moved.success) })
      continue
    }
    // With the budget spent, a one-node search lets mc-sim tell which walkers need none; the others wait.
    const spent = searchesRemaining === 0
    const failed = spent ? undefined : failedSearches.get(entry.entity.id)
    // The same movement over the same chunk objects fails the same way, so the search is not repeated.
    // It still counts against this tick's budget, or mobs the budget used to stop would start moving.
    const swimming = swimmingMobState(entry.movement, world)
    const restoreSpeed = (moved: MobMovementState): MobMovementState => swimming === entry.movement
      ? moved
      : { ...moved, movementSpeed: entry.movement.movementSpeed ?? DEFAULT_MOB_MOVEMENT_SETTINGS.movementSpeed }
    const replayed = failed !== undefined && tracker !== undefined &&
      Equal.equals(failed.movement, entry.movement) && tracker.unchanged(failed.footprint)
      ? failed.step
      : undefined
    if (replayed === undefined && !spent) {
      failedSearches.delete(entry.entity.id)
      tracker?.restart()
    }
    const simResult = replayed ?? stepMobMovementsForTick({
      mobs: [swimming],
      world,
      searchCursor: NonNegativeTickCount(0),
      settings: spent
        ? { maxNodesPerSearch: NonNegativeTickCount(1), maxSearchesPerTick: NonNegativeTickCount(1) }
        : { maxNodesPerSearch: MOB_PATH_NODE_BUDGET, maxSearchesPerTick: NonNegativeTickCount(searchesRemaining) },
    })
    if (simResult._tag === 'MobMovementRejected') {
      faults.push({
        _tag: 'MobMovementRosterFailure',
        reason: 'simulation-rejected',
        entityId: entry.entity.id,
        failure: simResult.failure,
      })
      continue
    }
    if (spent && Number(simResult.searchesPerformed) > 0) {
      updated.set(entry.entity, { entry, movement: entry.movement, feet: entry.entity.feetPosition })
      continue
    }
    if (Number(simResult.searchesPerformed) > 0) searchesRemaining -= Number(simResult.searchesPerformed)
    const worldFailure = world.queryFailure()
    if (worldFailure !== undefined) {
      faults.push({
        _tag: 'MobMovementRosterFailure',
        reason: 'world-query-failed',
        entityId: entry.entity.id,
        worldFailure,
      })
      continue
    }
    const outcome = simResult.outcomes[0]!
    let next: MobMovementState
    if (outcome._tag === 'MobStepFailed') {
      const pathFailure = outcome.failure._tag === 'MobMovementPathFailure' &&
        (outcome.failure.failure._tag === 'NoPath' ||
          outcome.failure.failure._tag === 'NodeBudgetExhausted')
      if (!pathFailure) {
        faults.push({ _tag: 'MobMovementRosterFailure', reason: 'step-failed', entityId: entry.entity.id, failure: outcome.failure })
        continue
      }
      if (replayed === undefined && tracker !== undefined) {
        failedSearches.set(entry.entity.id, { movement: entry.movement, footprint: tracker.footprint(), step: simResult })
      }
      const pathless = entry.entity.kind === SPIDER_KIND ? stepSpiderWithoutPath : stepMobWithoutPath
      const fallen = fallStep(entry.entity.id, swimming, pathless)
      if (fallen === undefined) continue
      if (fallen === entry.movement) {
        updated.set(entry.entity, { entry, movement: entry.movement, feet: entry.entity.feetPosition })
        continue
      }
      next = restoreSpeed(fallen)
    } else {
      next = restoreSpeed(outcome.state)
    }
    const feet = movementFeetPosition(next)
    const overlapsUnloaded = world.bodyOverlapsUnloadedCell(next)
    if (Result.isFailure(overlapsUnloaded)) {
      faults.push({
        _tag: 'MobMovementRosterFailure',
        reason: 'world-query-failed',
        entityId: entry.entity.id,
        worldFailure: overlapsUnloaded.failure,
      })
      continue
    }
    if (overlapsUnloaded.success) {
      updated.set(entry.entity, { entry, movement: entry.movement, feet: entry.entity.feetPosition })
      continue
    }
    updated.set(entry.entity, { entry, movement: next, feet })
  }

  const entities = roster.entities.map((entity) => {
    const next = updated.get(entity)
    if (next === undefined) return dropped.get(entity) ?? entity
    return mobWithMovement(entity, next.entry.ecosystem, next.movement, next.feet)
  })
  return Result.succeed({ roster: retainMobMetadata({ ...roster, entities }, roster), faults, failedSearches })
}

/** Compatibility adapter for callers which still use the local EntityManager. */
export const sweepMobs = (
  roster: EntityManagerApi<MobBehaviour>,
  senses: MobFrameSenses,
  seed: number,
): Effect.Effect<MobSweep> => Effect.suspend(() => {
  const frame = makeMobFrameSweep(senses, seed)
  return Effect.map(roster.sweep(frame.step), frame.finish)
})

/** The stored body still stands where the mob left, so its next step would take the mob back there. */
const withoutStoredMovement = (behaviour: MobBehaviour): MobBehaviour => {
  if (!isHostileMobSnapshot(behaviour)) return behaviour
  const { movement: _, ...rest } = behaviour
  return rest
}

/** Resolves planned teleports against loaded terrain, then applies only safe landings. */
export const resolveEndermanTeleportProbes = (
  roster: EntityManagerApi<MobBehaviour>,
  store: ChunkStoreApi,
  probes: ReadonlyArray<EndermanTeleportProbe>,
): Effect.Effect<ReadonlyArray<EndermanTeleportRosterFault>> =>
  Effect.gen(function* () {
    const resolved = yield* resolveEndermanTeleportProbeDestinations(store, probes)
    if (resolved.destinations.size === 0) return resolved.faults

    yield* roster.sweep<never>((entity) => {
      const destination = resolved.destinations.get(entity.id)
      return destination === undefined
        ? IGNORED
        : {
            transition: changed({
              feetPosition: destination,
              healthPoints: entity.healthPoints,
              behaviour: withoutStoredMovement(entity.behaviour),
            }),
            emit: undefined,
          }
    })
    return resolved.faults
  })

/** Resolve teleport probes against the world, then return a roster candidate. */
export const planEndermanTeleportRoster = (
  roster: MobRoster,
  store: ChunkStoreApi,
  probes: ReadonlyArray<EndermanTeleportProbe>,
): Effect.Effect<Readonly<{ roster: MobRoster; faults: ReadonlyArray<EndermanTeleportRosterFault> }>> => Effect.gen(function* () {
  if (probes.length === 0) return { roster, faults: [] }
  const resolved = yield* resolveEndermanTeleportProbeDestinations(store, probes)
  if (resolved.destinations.size === 0) return { roster, faults: resolved.faults }
  const destinations = new Map<EntityId, Position>()
  for (const [entityId, destination] of resolved.destinations) {
    destinations.set(entityId, destination)
  }
  const swept = sweepRoster(roster, (entity) => {
    const destination = destinations.get(entity.id)
    return destination === undefined
      ? IGNORED
      : {
          transition: changed({
            feetPosition: destination,
            healthPoints: entity.healthPoints,
            behaviour: withoutStoredMovement(entity.behaviour),
          }),
          emit: undefined,
        }
  })
  return { roster: retainMobMetadata(swept.roster, roster), faults: resolved.faults }
})

const resolveEndermanTeleportProbeDestinations = (
  store: ChunkStoreApi,
  probes: ReadonlyArray<EndermanTeleportProbe>,
): Effect.Effect<EndermanTeleportProbeResolution> => Effect.gen(function* () {
  const destinations = new Map<EntityId, Position>()
  const faults: EndermanTeleportRosterFault[] = []
  for (const probe of probes) {
    const cells: EndermanTeleportCell[] = []
    let fault: EndermanTeleportRosterFault | undefined
    for (const position of endermanTeleportCandidateCells(probe.current, probe.anchor, probe.rolls)) {
      const cell = teleportCellOf(position)
      if (cell === undefined) continue
      const reading = yield* store.getBlock(cell)
      if (reading._tag !== 'Block') continue
      const blockData = entityWorldBlockDataAt(cell, reading.block)
      if (Result.isFailure(blockData)) {
        fault = { _tag: 'EndermanTeleportWorldQueryFailure', entityId: probe.entityId, failure: blockData.failure }
        break
      }
      const blockType = blockTypeOfId(reading.block)
      if (Result.isFailure(blockType)) {
        fault = {
          _tag: 'EndermanTeleportWorldQueryFailure',
          entityId: probe.entityId,
          failure: { _tag: 'EntityWorldRegistryFailure', cell, failure: blockType.failure },
        }
        break
      }
      if (blockType.success === undefined) {
        fault = {
          _tag: 'EndermanTeleportWorldQueryFailure',
          entityId: probe.entityId,
          failure: { _tag: 'EntityWorldUnregisteredBlockId', cell, blockId: reading.block },
        }
        break
      }
      cells.push({
        position,
        block: blockType.success,
        solid: blockData.success.capabilities.validSpawnSurface,
      })
    }
    if (fault !== undefined) {
      destinations.delete(probe.entityId)
      faults.push(fault)
      continue
    }
    const destination = resolveSafeEndermanTeleport(probe.current, probe.anchor, probe.rolls, cells)
    if (destination !== probe.current) destinations.set(probe.entityId, teleportPositionOf(destination))
  }
  return { destinations, faults }
})

// ---------------------------------------------------------------------------
// Resolving a blast
// ---------------------------------------------------------------------------

export type BlastResolution = {
  /** Mobs the blast killed. Their drops are rolled outside the sweep, where the seed lives. */
  readonly casualties: ReadonlyArray<MobCasualty>
  /** Cells the crater emptied, for `disturb`. Empty when nothing was destroyed. */
  readonly disturbed: ReadonlyArray<BlockPositionKey>
  readonly faults: ReadonlyArray<MobRosterDamageFault>
}

const NO_CASUALTIES: ReadonlyArray<never> = []
const NO_DISTURBANCES: ReadonlyArray<never> = []

/**
 * Turn blasts into damage and into a crater.
 *
 * ONE sweep for every blast, not one sweep per blast: 「an explosion damages every
 * entity in a radius, which is one pass, not N atomic updates」 is mc-sim's own
 * argument for why `sweep` is the only write path, and two creepers going off in
 * the same frame is the case that makes it matter — a mob standing between them
 * takes both blows, and taking them in two passes would let it die to the first
 * and never be reached by the second, which is the same answer by luck rather
 * than by design.
 *
 */
export const resolveBlasts = (
  roster: EntityManagerApi<MobBehaviour>,
  store: ChunkStoreApi,
  blasts: ReadonlyArray<Blast>,
  tick?: SimulationTickValue,
): Effect.Effect<BlastResolution, BlockStateCodecFailure | LightQueueUnderflowError> =>
  Effect.gen(function* () {
    if (blasts.length === 0) {
      return { casualties: NO_CASUALTIES, disturbed: NO_DISTURBANCES, faults: [] }
    }

    const faults: MobRosterDamageFault[] = []
    const casualties = yield* roster.sweep<MobCasualty>((entity) => {
      if (entity.kind === DROPPED_ITEM_KIND && isDroppedItemBehaviour(entity.behaviour)) {
        return IGNORED
      }

      const result = damageFrom(blasts, entity)
      if (Result.isFailure(result)) {
        faults.push({ _tag: 'MobRosterDamageFault', entityId: entity.id, failure: result.failure })
        return IGNORED
      }
      const vitals = result.success

      if (vitals === undefined) {
        return IGNORED
      }

      if (isDead(vitals)) {
        return {
          transition: DESPAWNED,
          emit: mobCasualty(entity, undefined),
        }
      }

      return {
        transition: changed({
          feetPosition: entity.feetPosition,
          healthPoints: EntityHealthPoints(vitals.healthPoints),
          behaviour: bruise(entity.behaviour, entity.kind),
        }),
        emit: undefined,
      }
    })

    const disturbed: Array<BlockPositionKey> = []
    for (const blast of blasts) {
      if (!Number.isFinite(blast.explosion.power) || blast.explosion.power <= 0 || blast.explosion.power > 64) continue
      const positions = yield* Effect.result(explosionReadPositions(blast.at, blast.explosion.power))
      if (Result.isFailure(positions)) continue
      const observed = yield* Effect.forEach(positions.success, (cell) =>
        Effect.map(store.getBlock(cell), (reading) => ({ position: cell, reading })))
      const reader = explosionBlockReader(observed)
      if (Result.isFailure(reader)) continue
      let seed = Number(tick ?? 0)
      for (const character of String(blast.source)) seed = Math.imul(seed ^ character.charCodeAt(0), 16_777_619)
      const planned = planExplosion({ center: blast.at, radius: blast.explosion.power, seed, blocks: reader.success, entities: [] })
      if (Result.isFailure(planned)) continue
      for (const cell of planned.success.destroyedBlocks) {
        const at = blockPosition(BlockAxis(cell.x), BlockAxis(cell.y), BlockAxis(cell.z))
        const outcome = yield* store.setBlock(at, AIR_BLOCK_ID)
        if (outcome._tag === 'Written') disturbed.push(blockPositionKeyOf(at))
      }
    }

    return { casualties, disturbed, faults }
  })

export type MobBlastRosterResolution = Readonly<{
  roster: MobRoster
  casualties: ReadonlyArray<MobCasualty>
  faults: ReadonlyArray<MobRosterDamageFault>
}>

export type MobRosterDamageFailure = DamageApplicationFailure | ExplosionInputFailure | Readonly<{
  _tag: 'InvalidMobExplosionHitInput'
  field: 'knockback.x' | 'knockback.y' | 'knockback.z'
}>

export type MobRosterDamageFault = Readonly<{
  _tag: 'MobRosterDamageFault'
  entityId: EntityId
  failure: MobRosterDamageFailure
}>

const isMobDamageCause = (value: unknown): value is Damage['cause'] =>
  typeof value === 'string' && Object.hasOwn(DEATH_MESSAGES, value)

// Mob health can exceed the player-specific cap checked by `applyDamage`.
const applyMobDamage = (
  vitals: Vitals,
  damage: Damage,
): Result.Result<Vitals, DamageApplicationFailure> => {
  // Callers construct vitals locally; the previous cause comes only from this rule.
  if (!Number.isFinite(vitals.healthPoints) || vitals.healthPoints < 0) {
    return Result.fail({ _tag: 'InvalidDamageApplicationInput', field: 'vitals.healthPoints' })
  }
  if (!Number.isFinite(damage.amount) || damage.amount < 0) {
    return Result.fail({ _tag: 'InvalidDamageApplicationInput', field: 'damage.amount' })
  }
  if (!isMobDamageCause(damage.cause)) {
    return Result.fail({ _tag: 'InvalidDamageApplicationInput', field: 'damage.cause' })
  }
  if (isDead(vitals)) return Result.succeed(vitals)

  const healthPoints = Math.max(0, vitals.healthPoints - damage.amount)
  return Result.succeed({
    healthPoints,
    lastDeathCause: healthPoints <= 0 ? damage.cause : vitals.lastDeathCause,
  })
}

/** The fraction, in `[0, 1]`, of a target that a blast can reach. See `../mob/blast-exposure`. */
export type MobBlastExposure = (blast: Blast, target: Entity<MobBehaviour>) => ExplosionExposure

/** Apply blast damage to a roster snapshot without writing through EntityManager. */
export const planMobBlastRoster = (
  roster: MobRoster,
  blasts: ReadonlyArray<Blast>,
  deathTick: SimulationTickValue,
  exposureOf?: MobBlastExposure,
): MobBlastRosterResolution => {
  if (blasts.length === 0) return { roster, casualties: NO_CASUALTIES, faults: [] }

  const faults: MobRosterDamageFault[] = []
  const swept = sweepRoster(roster, (entity) => {
    if (entity.kind === DROPPED_ITEM_KIND && isDroppedItemBehaviour(entity.behaviour)) {
      return IGNORED
    }

    const result = damageFrom(blasts, entity, exposureOf)
    if (Result.isFailure(result)) {
      faults.push({ _tag: 'MobRosterDamageFault', entityId: entity.id, failure: result.failure })
      return IGNORED
    }
    const vitals = result.success
    if (vitals === undefined) return IGNORED
    if (isDead(vitals)) {
      return {
        transition: DESPAWNED,
        emit: mobCasualty(entity, deathTick),
      }
    }
    return {
      transition: changed({
        feetPosition: entity.feetPosition,
        healthPoints: EntityHealthPoints(vitals.healthPoints),
        behaviour: bruise(entity.behaviour, entity.kind),
      }),
      emit: undefined,
    }
  })

  return {
    roster: retainMobMetadata(swept.roster, roster),
    casualties: swept.emitted,
    faults,
  }
}

export type MobDamageHit = Readonly<{
  id: EntityId
  damage: Damage
  killCredit?: Exclude<MobKillCredit, 'player-triggered-tnt'>
  lootingLevel?: EnchantmentLevel
  lastHitTick?: SimulationTickValue
  burning?: boolean
}>

export type MobExplosionHit = Readonly<{
  id: EntityId
  damage: Damage
  knockback: Position
  killCredit?: 'player-triggered-tnt'
}>

/** Apply one explosion's owner-snapshot damage and knockback in a pure pass. */
export const planMobExplosionRoster = (
  roster: MobRoster,
  hits: ReadonlyArray<MobExplosionHit>,
  deathTick: SimulationTickValue,
): MobBlastRosterResolution => {
  if (hits.length === 0) return { roster, casualties: NO_CASUALTIES, faults: [] }

  const faults: MobRosterDamageFault[] = []
  const byEntity = new Map<EntityId, MobExplosionHit>()
  for (const hit of hits) {
    if (!Number.isFinite(hit.damage.amount) || hit.damage.amount < 0) {
      faults.push({
        _tag: 'MobRosterDamageFault',
        entityId: hit.id,
        failure: { _tag: 'InvalidDamageApplicationInput', field: 'damage.amount' },
      })
      continue
    }
    const invalidKnockbackAxis = (['x', 'y', 'z'] as const).find((axis) => !Number.isFinite(hit.knockback[axis]))
    if (invalidKnockbackAxis !== undefined) {
      faults.push({
        _tag: 'MobRosterDamageFault',
        entityId: hit.id,
        failure: { _tag: 'InvalidMobExplosionHitInput', field: `knockback.${invalidKnockbackAxis}` },
      })
      continue
    }
    byEntity.set(hit.id, hit)
  }
  if (byEntity.size === 0) return { roster, casualties: NO_CASUALTIES, faults }

  const entityById = new Map(roster.entities.map((entity) => [entity.id, entity]))
  const swept = sweepRoster(roster, (entity) => {
    if (entity.kind === DROPPED_ITEM_KIND && isDroppedItemBehaviour(entity.behaviour)) return IGNORED
    const hit = byEntity.get(entity.id)
    if (hit === undefined) return IGNORED

    const takesDamage = hit.damage.amount > 0
    const applied = takesDamage
      ? applyMobDamage({ healthPoints: entity.healthPoints, lastDeathCause: undefined }, hit.damage)
      : undefined
    if (applied !== undefined && Result.isFailure(applied)) {
      faults.push({ _tag: 'MobRosterDamageFault', entityId: entity.id, failure: applied.failure })
      return IGNORED
    }
    const vitals = applied === undefined ? undefined : applied.success
    if (vitals !== undefined && isDead(vitals)) {
      return {
        transition: DESPAWNED,
        emit: mobCasualty(
          entity,
          deathTick,
          undefined,
          hit.killCredit ?? entityById.get(entity.id)?.killCredit,
          entityById.get(entity.id)?.lastHitTick,
        ),
      }
    }

    const feetPosition = kernelPosition(
      PositionAxis(entity.feetPosition.x + hit.knockback.x),
      PositionAxis(entity.feetPosition.y + hit.knockback.y),
      PositionAxis(entity.feetPosition.z + hit.knockback.z),
    )
    const behaviour = takesDamage ? bruise(entity.behaviour, entity.kind) : entity.behaviour
    if (
      feetPosition.x === entity.feetPosition.x &&
      feetPosition.y === entity.feetPosition.y &&
      feetPosition.z === entity.feetPosition.z &&
      behaviour === entity.behaviour &&
      (vitals === undefined || vitals.healthPoints === entity.healthPoints)
    ) return IGNORED

    return {
      transition: changed({
        feetPosition,
        healthPoints: vitals === undefined
          ? entity.healthPoints
          : EntityHealthPoints(vitals.healthPoints),
        behaviour,
      }),
      emit: undefined,
    }
  })

  return {
    roster: retainMobMetadata(swept.roster, roster),
    casualties: swept.emitted,
    faults,
  }
}

/** Apply owner-snapshot damage in one pure roster pass. */
export const planMobDamageRoster = (
  roster: MobRoster,
  hits: ReadonlyArray<MobDamageHit>,
  deathTick: SimulationTickValue,
): MobBlastRosterResolution => {
  if (hits.length === 0) return { roster, casualties: NO_CASUALTIES, faults: [] }

  const faults: MobRosterDamageFault[] = []
  type DamageBatch = {
    damages: Array<Damage>
    latestHit?: RecentMobHit
    burning?: boolean
    lootingLevel?: EnchantmentLevel
  }
  const byEntity = new Map<EntityId, DamageBatch>()
  const invalidDamageIds = new Set<EntityId>()
  for (const hit of hits) {
    if (invalidDamageIds.has(hit.id)) continue
    if (!Number.isFinite(hit.damage.amount) || hit.damage.amount < 0) {
      faults.push({
        _tag: 'MobRosterDamageFault',
        entityId: hit.id,
        failure: { _tag: 'InvalidDamageApplicationInput', field: 'damage.amount' },
      })
      invalidDamageIds.add(hit.id)
      continue
    }
    if (hit.damage.amount === 0) continue
    const batch = byEntity.get(hit.id) ?? { damages: [] }
    const total = batch.damages.reduce((sum, damage) => sum + damage.amount, hit.damage.amount)
    if (!Number.isFinite(total)) {
      faults.push({
        _tag: 'MobRosterDamageFault',
        entityId: hit.id,
        failure: { _tag: 'InvalidDamageApplicationInput', field: 'damage.amount' },
      })
      byEntity.delete(hit.id)
      invalidDamageIds.add(hit.id)
      continue
    }
    batch.damages.push(hit.damage)
    const recentHit = recentMobHit(hit.killCredit, hit.lastHitTick)
    if (
      recentHit !== undefined &&
      (batch.latestHit === undefined || recentHit.lastHitTick >= batch.latestHit.lastHitTick)
    ) {
      batch.latestHit = recentHit
      batch.lootingLevel = hit.lootingLevel ?? NO_LOOTING_LEVEL
    }
    if (hit.burning === true) batch.burning = true
    byEntity.set(hit.id, batch)
  }
  if (byEntity.size === 0) return { roster, casualties: NO_CASUALTIES, faults }

  const entityById = new Map(roster.entities.map((entity) => [entity.id, entity]))
  const recentHits = new Map<EntityId, RecentMobHit>()
  for (const [id, batch] of byEntity) {
    const entity = entityById.get(id)
    if (entity === undefined) continue
    const previousHit = entity.killCredit === 'player'
      ? recentMobHit(entity.killCredit, entity.lastHitTick)
      : undefined
    const latestHit = latestMobHit(previousHit, batch.latestHit)
    if (latestHit !== undefined) recentHits.set(id, latestHit)
  }

  // A struck zombified piglin turns its neighbours on the player too, even when the blow kills it.
  const blamed = new Set([...byEntity].filter(([, batch]) => batch.latestHit?.killCredit === 'player').map(([id]) => id))
  // Positions in different dimensions are unrelated, however close their numbers are.
  const blamedDimensions = new Set(roster.entities.filter(({ id }) => blamed.has(id)).map(({ dimension }) => dimension))
  const alarmed = propagatedPiglinProvocation(
    roster.entities.filter(({ dimension }) => blamedDimensions.has(dimension)), blamed)

  const swept = sweepRoster(roster, (entity) => {
    if (entity.kind === DROPPED_ITEM_KIND && isDroppedItemBehaviour(entity.behaviour)) return IGNORED
    const batch = byEntity.get(entity.id)
    if (batch === undefined) {
      const behaviour = alarmed.has(entity.id) ? provoke(entity.kind, entity.behaviour) : entity.behaviour
      return behaviour === entity.behaviour
        ? IGNORED
        : {
            transition: changed({ feetPosition: entity.feetPosition, healthPoints: entity.healthPoints, behaviour }),
            emit: undefined,
          }
    }

    let vitals: Vitals = { healthPoints: entity.healthPoints, lastDeathCause: undefined }
    for (const damage of batch.damages) {
      const applied = applyMobDamage(vitals, armoredDamage(entity, damage))
      if (Result.isFailure(applied)) {
        faults.push({ _tag: 'MobRosterDamageFault', entityId: entity.id, failure: applied.failure })
        return IGNORED
      }
      vitals = applied.success
    }
    if (isDead(vitals)) {
      return {
        transition: DESPAWNED,
        emit: mobCasualty(
          entity,
          deathTick,
          recentHits.get(entity.id),
          undefined,
          undefined,
          batch.burning,
          batch.lootingLevel,
        ),
      }
    }
    return {
      transition: changed({
        feetPosition: entity.feetPosition,
        healthPoints: EntityHealthPoints(vitals.healthPoints),
        behaviour: batch.latestHit?.killCredit === 'player' || alarmed.has(entity.id)
          ? provoke(entity.kind, bruise(entity.behaviour, entity.kind))
          : bruise(entity.behaviour, entity.kind),
      }),
      emit: undefined,
    }
  })

  return {
    roster: retainMobMetadata(swept.roster, roster, recentHits),
    casualties: swept.emitted,
    faults,
  }
}

/**
 * Turn bow hits into damage.
 *
 * `resolveBlasts`' sibling, and deliberately the same shape: ONE sweep for every
 * hit rather than one sweep per hit, because `sweep` is mc-sim's only write path
 * and two arrows reaching one mob in a frame must both land — the second would
 * otherwise be applied to a mob the first had already removed.
 *
 * THE DAMAGE PER ENTITY IS SUMMED BY THE CALLER, not here, and the parameter is a
 * list rather than a map for that reason: two shots at one mob are two hits, and
 * whether they add up is a question about a frame rather than about a sweep. The
 * interactions stage sums them.
 *
 * NO CRATER, NO STORE, AND NO SECOND PASS. A blast reshapes the world and this
 * does not, which is why this function takes no `ChunkStoreApi` and why it is much
 * the shorter of the two.
 *
 * ---------------------------------------------------------------------------
 * IT ARMS THE ENDERMAN'S FLINCH, AND THAT PARAGRAPH IS NOW OUT OF DATE
 * ---------------------------------------------------------------------------
 *
 * `resolveBlasts` carries a long note ending 「melee belongs in a `domain/combat/`
 * that does not exist [...] and A PROJECTILE HAS NO PRODUCER. A blast is the one
 * hit the frame both delivers and knows about, so it is the one that arms the
 * flinch」.
 *
 * The bow is that producer. It is not a projectile in the sense that sentence
 * assumed — nothing flies (`../interactions/draw-bow.ts`'s header) — but it is
 * exactly the thing the sentence was waiting for: a hit this frame delivers and
 * knows about, from a weapon rather than from an explosion. So `bruise` is applied
 * here too, and an enderman shot with a bow can now teleport away from it, which
 * is `../mob/enderman-teleport.ts`'s `damaged` branch reached for the second time
 * and the first time from a weapon.
 *
 * Melee is still absent and still for that note's reason.
 */
export const resolveBowHits = (
  roster: EntityManagerApi<MobBehaviour>,
  hits: ReadonlyArray<BowHit>,
): Effect.Effect<ReadonlyArray<MobCasualty>, DamageApplicationFailure> =>
  Effect.gen(function* () {
    if (hits.length === 0) {
      return NO_CASUALTIES
    }

    // Summed here rather than by the caller after all — see above, the LIST is
    // the contract and the summing is this function's reading of it. A map keyed
    // by id costs one allocation per frame in which anything was shot at all.
    const totals = new Map<EntityId, number>()
    for (const hit of hits) {
      if (!Number.isFinite(hit.damage) || hit.damage <= 0) {
        continue
      }
      totals.set(hit.id, (totals.get(hit.id) ?? 0) + hit.damage)
    }

    if (totals.size === 0) {
      return NO_CASUALTIES
    }

    let damageFailure: DamageApplicationFailure | undefined
    const casualties = yield* roster.sweep<MobCasualty>((entity) => {
      if (entity.kind === DROPPED_ITEM_KIND && isDroppedItemBehaviour(entity.behaviour)) {
        return IGNORED
      }

      const amount = totals.get(entity.id)
      if (amount === undefined) {
        return IGNORED
      }

      // The mob rule rather than a bare subtraction, for the reason
      // this file's header gives: 「Writing a bare `healthPoints - amount`」 is how
      // the floor at zero gets forgotten in one of the two places that need it.
      // The cause is `projectile`, which is what the reference calls an arrow
      // (`player-damage-cause.ts:5`) — it is discarded for a mob, whose death
      // needs no message, and it is passed anyway because `Damage` requires one
      // and inventing a second damage type without a cause is how the field
      // becomes optional.
      const vitals = applyMobDamage(
        { healthPoints: entity.healthPoints, lastDeathCause: undefined },
        armoredDamage(entity, { amount, cause: 'projectile' }),
      )
      if (Result.isFailure(vitals)) {
        damageFailure = vitals.failure
        return IGNORED
      }

      if (isDead(vitals.success)) {
        return {
          transition: DESPAWNED,
          emit: mobCasualty(entity, undefined),
        }
      }

      return {
        transition: changed({
          feetPosition: entity.feetPosition,
          healthPoints: EntityHealthPoints(vitals.success.healthPoints),
          behaviour: bruise(entity.behaviour, entity.kind),
        }),
        emit: undefined,
      }
    })
    return damageFailure === undefined ? casualties : yield* Effect.fail(damageFailure)
  })

/** Melee uses the same batched entity transition as an instantaneous bow hit. */
export const resolveMeleeHits: typeof resolveBowHits = resolveBowHits

/** Kinds that hold a blow from the player against them. */
const PROVOKABLE_KINDS: ReadonlyArray<EntityKind> = [BEE_KIND, SPIDER_KIND, ZOMBIFIED_PIGLIN_KIND, EntityKind('drowned')]

const provoke = (kind: EntityKind, behaviour: MobBehaviour): MobBehaviour => {
  if (!PROVOKABLE_KINDS.includes(kind)) return behaviour
  if (isHostileMobSnapshot(behaviour)) {
    const state = behaviour.behaviour
    if (state?._tag !== 'EcosystemMob' || state.beeStingTicks !== undefined) return behaviour
    return state.provoked ? behaviour : { ...behaviour, behaviour: { ...state, provoked: true } }
  }
  if (behaviour?._tag !== 'EcosystemMob' || behaviour.beeStingTicks !== undefined) return behaviour
  return behaviour.provoked ? behaviour : { ...behaviour, provoked: true }
}

/** A closed shulker shell is armour against arrows and melee. */
const armoredDamage = (entity: Entity<MobBehaviour>, damage: Damage): Damage => {
  if (entity.kind !== SHULKER_KIND || (damage.cause !== 'projectile' && damage.cause !== 'mob')) return damage
  const shulker = isHostileMobSnapshot(entity.behaviour) ? entity.behaviour.shulker : undefined
  return applyArmorPointsToDamage(damage, shulkerShellArmorPoints((shulker ?? initialShulkerState()).shell) as ArmorPoints)
}

/** Record a blow for enderman flinches and shulker shells. */
const bruise = (behaviour: MobBehaviour, kind: EntityKind): MobBehaviour =>
  kind === SHULKER_KIND
    ? { ...(isHostileMobSnapshot(behaviour) ? behaviour : hostileMobSnapshot(undefined)),
        shulker: { ...(isHostileMobSnapshot(behaviour) ? behaviour.shulker ?? initialShulkerState() : initialShulkerState()), damaged: true } }
    :
  isHostileMobSnapshot(behaviour)
    ? isFlinch(behaviour.behaviour)
      ? { ...behaviour, behaviour: STRUCK_ENDERMAN }
      : behaviour
    : isFlinch(behaviour)
      ? STRUCK_ENDERMAN
      : behaviour

/**
 * What every blast in this frame does to one entity, or `undefined` if none of
 * them reached it.
 *
 * `undefined` rather than "unchanged vitals" so that the caller can answer with
 * the shared `IGNORED` step. A mob outside every radius is the common case even
 * on the frame a creeper goes off, and it must cost nothing.
 *
 * The zero-damage guard is deliberate and is not a re-derivation of the radius:
 * `explosionDamageAt` already answers 0 outside the blast, and this only declines
 * to allocate a `Vitals` for a blow
 * that would take nothing off. `../mob/explosion` guarantees the two are the same
 * question — its curve never yields zero anywhere INSIDE the radius, because of
 * the `+ 1`.
 */
const damageFrom = (
  blasts: ReadonlyArray<Blast>,
  entity: Entity<MobBehaviour>,
  exposureOf?: MobBlastExposure,
): Result.Result<Vitals | undefined, DamageApplicationFailure | ExplosionInputFailure> => {
  let vitals: Vitals | undefined

  for (const blast of blasts) {
    const distance = distanceBetween(entity.feetPosition, blast.at)
    const reach = explosionDamageAt(blast.explosion, distance)
    if (Result.isFailure(reach)) return Result.fail(reach.failure)
    if (reach.success.amount <= 0) {
      continue
    }
    // Asked only inside the radius: exposure reads the world, which is loaded no further than that.
    const damage = exposureOf === undefined
      ? reach
      : explosionDamageAt(blast.explosion, distance, exposureOf(blast, entity))

    // The `Damage` carries its cause all the way in, and `applyMobDamage` records it
    // on the killing blow. See the module header on where it then goes.
    const before = vitals ?? { healthPoints: entity.healthPoints, lastDeathCause: undefined }
    const applied = Result.flatMap(damage, (hit) => applyMobDamage(before, hit))
    if (Result.isFailure(applied)) return Result.fail(applied.failure)
    vitals = applied.success
  }

  return Result.succeed(vitals)
}

/** Every drop a blast's casualties leave, and the seed to keep. */
export type CasualtyDrops = Readonly<{
  readonly drops: ReadonlyArray<MobDropEvent>
  readonly seed: number
}> & (
  | { readonly _tag: 'Resolved' }
  | { readonly _tag: 'Unsupported'; readonly issues: ReadonlyArray<MobRuleIssue> }
)

type UnsupportedDropItemId = string & Brand.Brand<'UnsupportedDropItemId'>
type MobRuleIssue =
  | { readonly _tag: 'UnknownMobKind'; readonly kind: EntityKind }
  | {
      readonly _tag: 'UnsupportedDropItemIds'
      readonly kind: EntityKind
      readonly itemIds: ReadonlyArray<UnsupportedDropItemId>
    }

type MobExperienceResolution =
  | { readonly _tag: 'Resolved'; readonly experience: ReadonlyArray<MobExperienceEvent> }
  | {
      readonly _tag: 'Unsupported'
      readonly experience: ReadonlyArray<MobExperienceEvent>
      readonly issues: ReadonlyArray<{ readonly _tag: 'UnknownMobKind'; readonly kind: EntityKind }>
    }

export type MobDropEvent = MobDrop & {
  readonly source: EntityId
  readonly kind: EntityKind
  readonly at: Position
}

/** Experience left by a player-caused mob casualty for the host to award. */
export type MobExperienceEvent = {
  readonly source: EntityId
  readonly kind: EntityKind
  readonly at: Position
  readonly dimension?: Dimension
  readonly amount: number
}

const NO_DROPS: ReadonlyArray<never> = []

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

/** Resolve experience from the rolls already attached to each casualty. */
export const experienceOfCasualties = (
  casualties: ReadonlyArray<MobCasualty>,
): MobExperienceResolution => {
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
    const amount = mobXpReward(
      SLAIN_WITHOUT_LOOTING,
      rule,
      casualty.experienceRoll ?? 0,
      experienceContextOfCasualty(casualty),
    )
    if (amount > 0) experience.push({
      source: casualty.id,
      kind: casualty.kind,
      at: casualty.at,
      ...(casualty.dimension === undefined ? {} : { dimension: casualty.dimension }),
      amount,
    })
  }
  return issues.length === 0
    ? { _tag: 'Resolved', experience }
    : { _tag: 'Unsupported', experience, issues }
}

/**
 * Roll what the dead leave behind.
 *
 * OUTSIDE the sweep, and it has to be: the step function runs inside mc-sim's
 * `Ref.modify`, so drawing from the seed there would be a side effect inside an
 * atomic update — which is the shape mc-sim's `emit` channel exists to avoid
 * (「a side effect in the function an atomic update runs」).
 *
 * The seed advances by exactly the number of rolls the tables need and by no
 * more, so a scenario that spawns an extra mob that nothing kills gets the same
 * loot as one that does not. See `../frame-rolls`.
 */
export const rollCasualtyDrops = (
  casualties: ReadonlyArray<MobCasualty>,
  seed: number,
): Result.Result<CasualtyDrops, FrameRollFailure> => {
  const initial = drawRolls(seed, 0)
  if (Result.isFailure(initial)) return Result.fail(initial.failure)
  if (casualties.length === 0) {
    return Result.succeed({ _tag: 'Resolved', drops: NO_DROPS, seed: initial.success.seed })
  }

  const drops: Array<MobDropEvent> = []
  const issues: Array<MobRuleIssue> = []
  let current = seed

  for (const casualty of casualties) {
    const tableResult = mobDropTableOfKind(casualty.kind)
    if (Result.isFailure(tableResult)) {
      issues.push(tableResult.failure)
      continue
    }
    const table = tableResult.success
    if (table.unsupportedItemIds.length > 0) {
      issues.push({
        _tag: 'UnsupportedDropItemIds',
        kind: casualty.kind,
        itemIds: table.unsupportedItemIds,
      })
    }
    // The initial draw validates the seed; fixed catalog tables provide the budget.
    const batch = Result.getOrThrow(drawRolls(current, dropRollsNeededForTable(table)))
    current = batch.seed
    const playerKill = hasRecentPlayerCredit(casualty)
    const kill: MobKill = {
      ...SLAIN_WITHOUT_LOOTING,
      playerKill,
      lootingLevel: casualty.lootingLevel ?? NO_LOOTING_LEVEL,
      ...(casualty.age === undefined ? {} : { age: casualty.age }),
      ...(casualty.size === undefined ? {} : { size: casualty.size }),
      ...(casualty.burning === undefined ? {} : { burning: casualty.burning }),
      ...(casualty.killedByChargedCreeper === undefined
        ? {}
        : { killedByChargedCreeper: casualty.killedByChargedCreeper }),
    }
    drops.push(
      ...rollMobTable(table, kill, makeMobDropRollSequence(batch.rolls))
        .filter((drop) => casualty.kind !== 'sheep' || !casualty.sheared || drop.item !== 'wool').map((drop) => ({
        ...drop,
        source: casualty.id,
        kind: casualty.kind,
        at: casualty.at,
      })),
    )
  }

  return Result.succeed(issues.length === 0
    ? { _tag: 'Resolved', drops, seed: current }
    : { _tag: 'Unsupported', drops, seed: current, issues })
}

/** A self-destruct casualty never drops an item. */
export const rollSelfDestructDrops = (_blast: Blast): ReadonlyArray<MobDropEvent> => []

// ---------------------------------------------------------------------------
// Spawning
// ---------------------------------------------------------------------------

/**
 * One cell offered to the spawn rule, with the place a mob would stand in it.
 *
 * `candidate` is `canHostileSpawnAt`'s six facts and `feetPosition` is where the
 * mob goes if it says yes. They are separate fields because the rule does not
 * take a position and must not start to: 「every field is somebody else's fact」,
 * and a coordinate is the frame's business rather than the rule's.
 *
 * WHAT PRODUCES THESE IS `./mob-spawn-search`, and this paragraph used to say it
 * did not exist. It named two missing measurements:
 *
 *   BLOCK LIGHT   「`SpawnCandidate.blockLight` is mc-worldgen's light grid, and
 *                 `../chunk-store-port` — a mirror of mc-worldgen's WHOLE
 *                 `ChunkStoreApi` — has no light query at all」. It has one now.
 *                 mc-worldgen built the grid it had been claiming to own since
 *                 `application/chunk-store.ts`'s header was written, and the
 *                 mirror carries `getLight` beside `getBlock`. The warning that
 *                 came with the gap held: the reading is three-valued, so an
 *                 unloaded chunk is still not darkness.
 *
 *   TIME OF DAY   mc-sim's `TimeService.timeOfDay`, and it is STILL not
 *                 mirrorable — kernel's `domain/clock.ts` names restating `ClockPort`
 *                 as 「a far worse failure than a narrower type」 and that has not
 *                 changed. It reaches the search as an inbox `Ref` instead, which
 *                 `stages/registration.ts` argues in the same terms it argues
 *                 `targetPosition`: the frame writes it and the stage reads it
 *                 within one frame, it answers no question, and nothing reads it
 *                 afterwards.
 *
 * THE KIND IS NOW CARRIED, and that is the change this type's shape needed. It
 * used to hold only a candidate and a position, and `applySpawnAttempts` spawned
 * a creeper unconditionally — which was correct exactly as long as the creeper
 * was the only hostile anything could produce. `HOSTILE_KINDS` and the search
 * that picks from it end that; see `ENDERMAN_KIND` for the deferral this
 * discharges.
 */
export type MobSpawnAttempt = {
  readonly candidate: SpawnCandidate
  /**
   * Which hostile this cell would produce.
   *
   * CHOSEN BY WHOEVER OFFERS THE CELL, not by the rule and not by
   * `applySpawnAttempts`. `../mob/hostile-spawn` answers about a cell and knows
   * nothing about mobs; the population cap is about a total and does not care
   * which. Putting the choice on the attempt keeps both of those true and puts
   * it where the randomness already is — `./mob-spawn-search` draws it from
   * `../frame-rolls` beside the roll that rotates its ring.
   *
   * A kind outside `HOSTILE_KINDS` is not rejected here. It would spawn, would
   * count against nothing, and would tick whichever rule its behaviour's tag
   * selects — which is the same latitude a host's `spawn` already has, and
   * narrowing it would mean this function policing a roster mc-sim deliberately
   * leaves open (mc-sim DN-11).
   */
  readonly kind: EntityKind
  readonly feetPosition: Position
}

/** What became of one attempt. Every outcome is named, because `run` has no error channel. */
export type MobSpawnOutcome =
  | { readonly _tag: 'Spawned'; readonly id: EntityId }
  /** The cell said no. `../mob/hostile-spawn` reports WHICH test failed, and it is kept. */
  | { readonly _tag: 'Refused'; readonly reason: SpawnRefusal }
  /** The cell said yes and the world is full. A different answer from a refusal, and a different fix. */
  | { readonly _tag: 'AtCapacity'; readonly population: number }

const validSpawnFeet = (feet: unknown): feet is Position =>
  typeof feet === 'object' && feet !== null
  && 'x' in feet && typeof feet.x === 'number' && Number.isFinite(feet.x)
  && 'y' in feet && typeof feet.y === 'number' && Number.isFinite(feet.y)
  && 'z' in feet && typeof feet.z === 'number' && Number.isFinite(feet.z)

/**
 * Apply the spawn rule to each candidate, and the population cap to each that
 * passes.
 *
 * THE CENSUS IS RE-READ PER ATTEMPT, not hoisted. Two candidates in one frame
 * with one slot left must produce one mob and one `AtCapacity`, and a count taken
 * before the loop would produce two — which is the reference's population cap
 * failing in the only frame where the cap is the thing being tested.
 *
 * The refusals are returned rather than dropped. `../mob/hostile-spawn` answers
 * with a REASON rather than a `false` because 「a spawner that refuses everything
 * and a spawner that refuses everything FOR THE SAME REASON are different bugs,
 * and only the second is findable」; discarding the reason at the one call site
 * would make that design decorative.
 */
export const applySpawnAttempts = (
  roster: EntityManagerApi<MobBehaviour>,
  attempts: ReadonlyArray<MobSpawnAttempt>,
  difficulty: HostileDifficulty = 'normal',
): Effect.Effect<ReadonlyArray<MobSpawnOutcome>, EntitySerialExhausted | HostileSpawnInputFailure> =>
  Effect.gen(function* () {
    const outcomes: Array<MobSpawnOutcome> = []

    for (const attempt of attempts) {
      if (!validSpawnFeet(attempt.feetPosition)) {
        return yield* Effect.fail({ _tag: 'InvalidSpawnCandidate' as const, field: 'feetPosition' as const })
      }
      const verdict = canMobSpawnAt(attempt.kind, attempt.candidate)
      if (verdict._tag === 'InvalidSpawnCandidate' || verdict._tag === 'InvalidDayNightInput') {
        return yield* Effect.fail(verdict)
      }
      if (verdict._tag === 'Refused') {
        outcomes.push({ _tag: 'Refused', reason: verdict.reason })
        continue
      }

      // THE SUM, not `countOfKind(CREEPER_KIND)`. With multiple hostile kinds a
      // per-kind cap would let a mixed hostile roster exceed its difficulty cap.
      const passive = PASSIVE_MOB_KINDS.includes(attempt.kind)
      const population = yield* (passive
        ? Effect.reduce(passiveCensusKinds(attempt.kind), () => 0, (total, kind) => Effect.map(roster.countOfKind(kind), (count) => total + count))
        : hostilePopulation(roster))
      const populationCap = passive ? MAX_PASSIVE_COUNT : HOSTILE_SPAWN_SETTINGS[difficulty].maxPopulation
      if (population >= populationCap) {
        outcomes.push({ _tag: 'AtCapacity', population })
        continue
      }

      const entity = yield* roster.spawn({
        kind: attempt.kind,
        feetPosition: attempt.feetPosition,
        healthPoints: maxHealthOfKind(attempt.kind),
        // Each rule's own type documents its starting state, so the value is
        // looked up rather than restated here.
        behaviour: initialBehaviourOfKind(attempt.kind),
      })
      outcomes.push({ _tag: 'Spawned', id: entity.id })
    }

    return outcomes
  })

export type MobSpawnRosterResolution = Readonly<{
  roster: EntityRoster<MobBehaviour>
  outcomes: ReadonlyArray<MobSpawnOutcome>
}>

const spawnOfKind = (roster: EntityRoster<MobBehaviour>, kind: EntityKind, feetPosition: Position) =>
  spawnEntity(roster, {
    kind,
    feetPosition,
    healthPoints: maxHealthOfKind(kind),
    behaviour: initialBehaviourOfKind(kind),
  })

/** Where the passive census is taken: around the player, in the player's dimension. */
export type PassiveCensusArea = Readonly<{ centre: Position; dimension: Dimension }>

/** Animals that never despawn would otherwise hold their slots from anywhere in the world. */
const passiveCensusRoster = (roster: MobRoster, area: PassiveCensusArea): MobRoster => ({
  ...roster,
  entities: roster.entities.filter((entity) =>
    (entity.dimension === undefined || entity.dimension === area.dimension) &&
    distanceBetween(entity.feetPosition, area.centre) <= DESPAWN_DISTANCE_BLOCKS),
})

/** Spawn one mob unless the population it counts against is already full. */
const spawnWithinCap = (
  roster: EntityRoster<MobBehaviour>,
  kind: EntityKind,
  feetPosition: Position,
  difficulty: HostileDifficulty,
  area: PassiveCensusArea | undefined,
): Result.Result<Readonly<{ roster: EntityRoster<MobBehaviour>; outcome: MobSpawnOutcome }>, EntitySerialExhausted> => {
  const passive = PASSIVE_MOB_KINDS.includes(kind)
  const kinds = passive ? passiveCensusKinds(kind) : HOSTILE_KINDS
  const census = passive && area !== undefined ? passiveCensusRoster(roster, area) : roster
  let population = 0
  for (const counted of kinds) {
    population += countOfKind(census, counted)
  }
  const populationCap = passive ? MAX_PASSIVE_COUNT : HOSTILE_SPAWN_SETTINGS[difficulty].maxPopulation
  if (population >= populationCap) return Result.succeed({ roster, outcome: { _tag: 'AtCapacity', population } })

  const spawned = spawnOfKind(roster, kind, feetPosition)
  if (Result.isFailure(spawned)) return Result.fail(spawned.failure)
  return Result.succeed({ roster: spawned.success.roster, outcome: { _tag: 'Spawned', id: spawned.success.entity.id } })
}

/**
 * Apply a spawner round. A spawner spawns beside the player, so neither the
 * natural spawn rule's distance band nor the population cap applies.
 */
export const planSpawnerSpawnsOnRoster = (
  initial: EntityRoster<MobBehaviour>,
  kind: EntityKind,
  positions: ReadonlyArray<Position>,
): Result.Result<EntityRoster<MobBehaviour>, EntitySerialExhausted> => {
  let roster = initial
  for (const feetPosition of positions) {
    const spawned = spawnOfKind(roster, kind, feetPosition)
    if (Result.isFailure(spawned)) return Result.fail(spawned.failure)
    roster = spawned.success.roster
  }
  return Result.succeed(roster)
}

/**
 * Apply validated spawn attempts to a roster snapshot without a stateful service.
 * With `area`, the passive cap counts only the animals within despawn range of it.
 */
export const planSpawnAttemptsOnRoster = (
  initial: EntityRoster<MobBehaviour>,
  attempts: ReadonlyArray<MobSpawnAttempt>,
  difficulty: HostileDifficulty = 'normal',
  area?: PassiveCensusArea,
): Result.Result<MobSpawnRosterResolution, EntitySerialExhausted | HostileSpawnInputFailure> => {
  let roster = initial
  const outcomes: Array<MobSpawnOutcome> = []

  for (const attempt of attempts) {
    if (!validSpawnFeet(attempt.feetPosition)) {
      return Result.fail({ _tag: 'InvalidSpawnCandidate', field: 'feetPosition' })
    }
    const verdict = canMobSpawnAt(attempt.kind, attempt.candidate)
    if (verdict._tag === 'InvalidSpawnCandidate' || verdict._tag === 'InvalidDayNightInput') {
      return Result.fail(verdict)
    }
    if (verdict._tag === 'Refused') {
      outcomes.push({ _tag: 'Refused', reason: verdict.reason })
      continue
    }

    const spawned = spawnWithinCap(roster, attempt.kind, attempt.feetPosition, difficulty, area)
    if (Result.isFailure(spawned)) return Result.fail(spawned.failure)
    roster = spawned.success.roster
    outcomes.push(spawned.success.outcome)
  }

  return Result.succeed({ roster, outcomes })
}
