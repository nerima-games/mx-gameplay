import { Result, Schema } from 'effect'
import type { PositionAxis } from '@nerima-games/mc-kernel'
import { directionComponent, normalizeDirection2 } from '../math/direction.js'

/**
 * ONE RULE, ONE FILE (DN-GP-9): which way a blow shoves what it hit.
 *
 * Ported from `<reference-impl>/packages/entity/domain/combat-resolution.ts:111-119`
 * (`computeKnockback`) — the HALF of it that is a rule. The other half is a
 * velocity and is not here; §2 below is the argument, and it is the argument
 * docs/responsibility.md §5-1 made for `packages/game/domain/rail-shape.ts`,
 * applied a second time to a second file that had two concerns in it.
 *
 * ---------------------------------------------------------------------------
 * 1. WHAT THE REFERENCE'S FUNCTION ACTUALLY DOES
 * ---------------------------------------------------------------------------
 *
 *     export const computeKnockback = (dirX: number, dirZ: number): Vector3 => {
 *       const mag = Math.hypot(dirX, dirZ)
 *       if (mag === 0) return { x: 0, y: KNOCKBACK_VERTICAL_SPEED, z: 0 }
 *       return {
 *         x: (dirX / mag) * KNOCKBACK_HORIZONTAL_SPEED,
 *         y: KNOCKBACK_VERTICAL_SPEED,
 *         z: (dirZ / mag) * KNOCKBACK_HORIZONTAL_SPEED,
 *       }
 *     }
 *
 * Three decisions and two constants. The decisions: knockback is horizontal and
 * away from the attacker, its vertical part does not depend on the geometry at
 * all, and a point-blank hit — attacker and target on one vertical line — pops
 * straight up rather than dividing by zero. The constants are `5` and `4.2`
 * (`combat.config.ts:57-58`), both speeds.
 *
 * ---------------------------------------------------------------------------
 * 2. THE OWNERSHIP TEST, AND WHERE THIS FILE FALLS ON EACH SIDE OF IT
 * ---------------------------------------------------------------------------
 *
 * docs/responsibility.md §5-1 decides a symbol by asking 「速度の『大きさ』が
 * 答えに届くか」 — does the MAGNITUDE of a velocity reach the answer. Run the
 * table's rows against `computeKnockback` and it splits down the middle:
 *
 *   the DIRECTION      Its arguments are a difference of POSITIONS at the only
 *                      call site (`interaction-bow-handler.ts:122-125`,
 *                      `entity.position − camera.position`), not a velocity at
 *                      all — and the magnitude is destroyed on the first line by
 *                      `Math.hypot` and the division that follows. Scale the pair
 *                      by any positive factor and the answer is identical. That
 *                      is `isAscendingAhead`'s row exactly: velocity-SHAPED
 *                      arguments whose size does not reach the answer, so the
 *                      parameter is a heading and the result is a fact about
 *                      geometry. **mx-gameplay's, and written below.**
 *
 *   the two SPEEDS     `KNOCKBACK_HORIZONTAL_SPEED = 5` and
 *                      `KNOCKBACK_VERTICAL_SPEED = 4.2` are velocities outright.
 *                      That is `RAIL_CLIMB_SPEED = 3.5`'s row. **mx-gameplay's by
 *                      ownership, and NOT carried** — see §3.
 *
 * As with the rails, the split is not a split between repositories.
 * docs/responsibility.md §5-2 disposes of 「速度を出す側は mc-physics」 in three
 * ways that all apply here unchanged: mc-physics' own scope table hands combat
 * rules away, mc-physics cannot be imported from here at all (transitive closure),
 * and 「blocks/秒 だから物理」 points the wrong way in this organisation — a
 * tuning value in speed units is evidence for LEAVING mc-physics, not for
 * entering it. The line that exists is not ownership but REACH.
 *
 * ---------------------------------------------------------------------------
 * 3. WHO MOVES THE MOB
 * ---------------------------------------------------------------------------
 *
 * `gameplay:entities` does. A hit queues a `MobKnockback` (this direction and a
 * distance), and `planMobKnockbackRoster` in `../entities/mob-frame.ts` moves the
 * mob's stored movement body and its feet together, just before the mob's next
 * step. A host that writes only `feetPosition` has no effect, because the next
 * step starts from the stored body.
 *
 * The push is a distance and not a velocity: mc-sim's walker sets its horizontal
 * velocity again on every tick, so an added speed would not outlive the next step.
 */

/**
 * Below this, an attacker and its target are on one vertical line.
 *
 * The reference tests `mag === 0` exactly (`combat-resolution.ts:113`), which is
 * true only for a difference of exactly zero and false for a target a
 * ten-thousandth of a block to the north — where the normalisation then produces a
 * full-strength shove in a direction that is pure floating-point noise. A deadband
 * is the same repair `../vehicle/rail-ascent.ts`'s `RAIL_HEADING_EPSILON` makes to
 * the same shape of comparison, and this is a DIVERGENCE FROM THE REFERENCE,
 * stated as one; `test/bow.test.ts` pins the band rather than the exact zero.
 *
 * TRANSCRIBED FROM A SIBLING, NOT MEASURED: it is `RAIL_HEADING_EPSILON`'s value,
 * chosen so that this repository has one deadband rather than two, and it is
 * stated on the resultant because that is what the comparison it replaces used.
 */
export const KNOCKBACK_EPSILON = 1e-9

/**
 * Which way a hit shoves, as a direction and nothing else.
 *
 * `Away` carries a UNIT horizontal vector: no speed, no `y`. The vertical part of
 * the reference's knockback is a constant that does not depend on the geometry,
 * so there is nothing for this rule to decide about it and it travels with the
 * speeds (see the header, §3).
 *
 * `StraightUp` is the degenerate case, kept as a TAG rather than as a zero vector.
 * A caller handed `{x: 0, z: 0}` has to rediscover that the two zeroes mean "pop
 * upwards" rather than "do not shove", and those are different instructions — the
 * reference's own comment calls it 「a straight-up pop so a point-blank hit still
 * produces feedback」, which is a decision, and a decision that reads as an
 * absence is one nobody will preserve.
 */
export type KnockbackDirection =
  /** Horizontally away from the attacker. `x` and `z` are a unit vector. */
  | { readonly _tag: 'Away'; readonly x: number; readonly z: number }
  /** Attacker and target on one vertical line: the shove is purely upward. */
  | { readonly _tag: 'StraightUp' }

const STRAIGHT_UP: KnockbackDirection = { _tag: 'StraightUp' }

export const KnockbackDirectionSchema: Schema.ConstraintDecoder<KnockbackDirection> = Schema.Union([
  Schema.TaggedStruct('Away', {
    x: Schema.Finite,
    z: Schema.Finite,
  }),
  Schema.TaggedStruct('StraightUp', {}),
])

export type KnockbackPreparation = Readonly<{
  direction: KnockbackDirection
  horizontalMagnitude: number
}>

export const KnockbackPreparationSchema: Schema.ConstraintDecoder<KnockbackPreparation> = Schema.Struct({
  direction: KnockbackDirectionSchema,
  horizontalMagnitude: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
})

export type KnockbackPreparationError = 'invalid-offset'

/**
 * Which way to shove a target that was hit from `(dx, dz)` away.
 *
 * `dx` and `dz` are the horizontal offset FROM the attacker TO the target — the
 * direction the target should travel. At the reference's only call site that is
 * `entity.position − camera.position` (`interaction-bow-handler.ts:122-125`), so
 * the sign convention below is the reference's and not an inversion.
 *
 * PURE, TOTAL and deterministic. SCALE-INVARIANT under positive factors, which is
 * the ownership argument in executable form (docs/responsibility.md §5-1): the
 * magnitude is discarded, so a caller passing metres, blocks or a normalised pair
 * gets one answer. `test/bow.test.ts` runs the same offset at several positive
 * multiples and requires it, the way `test/rail.test.ts` does for
 * `isAscendingAhead`. Add a term that reads the magnitude — knockback resistance
 * scaled by distance, say — and that test goes red before the code lands, which is
 * the point of writing it this way.
 *
 * Non-finite offsets fail before a direction can enter a movement calculation.
 * Finite offsets are normalized by the scale-safe vector helper, including
 * offsets whose raw magnitude exceeds the representable range.
 */
export const knockbackDirection = (
  dx: number,
  dz: number,
): Result.Result<KnockbackDirection, KnockbackPreparationError> => {
  if (!Number.isFinite(dx) || !Number.isFinite(dz)) {
    return Result.fail('invalid-offset')
  }

  const magnitude = Math.hypot(dx, dz)
  if (magnitude < KNOCKBACK_EPSILON) {
    return Result.succeed(STRAIGHT_UP)
  }

  const direction: { _tag: 'Away'; x: ReturnType<typeof directionComponent>; z: ReturnType<typeof directionComponent> } = {
    _tag: 'Away',
    x: directionComponent(0),
    z: directionComponent(0),
  }
  normalizeDirection2(directionComponent(dx), directionComponent(dz), direction)
  return Result.succeed(direction)
}

/** Prepare a finite direction candidate. Velocity and impulse belong to mc-sim's missing velocity owner. */
export const prepareKnockbackDirection = (
  dx: PositionAxis,
  dz: PositionAxis,
): Result.Result<KnockbackPreparation, KnockbackPreparationError> => {
  const magnitude = Math.hypot(dx, dz)
  if (!Number.isFinite(magnitude)) return Result.fail('invalid-offset')
  return Result.map(knockbackDirection(dx, dz), (direction) => ({
    direction,
    horizontalMagnitude: direction._tag === 'Away'
      ? Math.hypot(direction.x, direction.z)
      : 0,
  }))
}
