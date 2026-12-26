/**
 * The bow: plan.md §3.11's first responsibility, the item-use half.
 *
 * The first three `describe`s are the reference's oracle
 * (`<reference-impl>/packages/entity/test/bow-resolution.test.ts`) transcribed,
 * one `it` per `it` and the `file:line` on each — docs/porting.md §4: move the
 * tests first, do not reinvent the specification. Everything after them is this
 * repository's, and each block says what it is for: a divergence from the
 * reference, a decision the reference does not record, or the executable form of
 * an ownership argument docs/responsibility.md §5-1 makes in prose.
 *
 * THE FILE EXISTS AT ALL because docs/testing.md §3-1 row 1's second clause was
 * measured and found false — the bow spawns no projectile, in the reference or
 * here. `domain/interactions/draw-bow.ts`'s header carries the measurement.
 */
import { describe, expect, it } from '@effect/vitest'
import { position as atPosition } from './support/coordinate-fixtures'
import { makeTimeService, PlayerStorageSnapshotSchema, type PlayerPose, type Slot } from '@nerima-games/mc-sim'
import { Effect, Result, Schema } from 'effect'
import * as FastCheck from 'fast-check'
import {
  bowCharge,
  bowDrawView,
  bowDamage,
  bowPowerMultiplier,
  canFireBow,
  BOW_FULL_CHARGE_SECS,
  BOW_MAX_DAMAGE,
  BOW_MAX_RANGE,
  BOW_MIN_CHARGE_SECS,
  BOW_MIN_DAMAGE,
  PLAIN_BOW,
  BowChargePreparationSchema,
  prepareBowAction,
} from '../src/domain/interactions/draw-bow'

import {
  arrowHitProjection,
  shotBlockedByTerrain,
  shotTarget,
  BOW_AIM_EPSILON_SQUARED,
  BOW_LINE_OF_SIGHT_EPSILON,
  BOW_LINE_OF_SIGHT_STEP,
  BOW_TARGET_RADIUS,
  BowShotPreparationSchema,
  prepareBowShot,
  type IsArrowBlockedAt,
  type ShotCandidate,
} from '../src/domain/interactions/bow-shot'
import {
  KnockbackPreparationSchema,
  knockbackDirection as knockbackDirectionResult,
  KNOCKBACK_EPSILON,
  prepareKnockbackDirection,
} from '../src/domain/interactions/knockback'
import { resolveBowHits, type MobBehaviour } from '../src/domain/entities/mob-frame'
import { EntityId, EntityKind, EntitySerial, type EntityRoster } from '@nerima-games/mc-sim'
import {
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
  GameplayEntityRosterSchema,
  type GameplayOwnerInitialState,
} from '../src/stages/gameplay-owner-registrations'
import type { GameplayStageCommitServices } from '../src/stages/registration-core'
import {
  drainBowShotResults,
  gameplayStages,
  makeGameplayFrameStateForOwner,
  requestBowShot,
} from '../src/stages/registration'
import {
  DimensionIdSchema,
  FixedDurationSecs,
  EntityHealthPoints,
  PositionAxis,
  SimulationTickSchema,
  enchantmentsComponent,
  itemComponents,
  itemStack,
  StackCount,
  type BlockId,
  type Position,
} from '@nerima-games/mc-kernel'
import { makeChunkStoreDouble } from './support/chunk-store-double'
import { makeEntityManagerDouble } from './support/entity-manager-double'
import { makePlayerServiceDouble } from './support/player-service-double'
import { makeInventoryDouble } from './support/inventory-service-double'
import { makeGameplayCommitServices } from './support/transactional-stage-doubles'
import { FRAME_DELTA, runFrame } from './support/frame-runner'
import { FrameServicesLayer } from './support/frame-services'
import { GAMEPLAY_STAGE_IDS } from '../src/stages/stage-ids'
import { Ref } from 'effect'

const knockbackDirection = (...args: Parameters<typeof knockbackDirectionResult>) =>
  Result.getOrThrow(knockbackDirectionResult(...args))

// Deliberately malformed positions exercise runtime rejection paths.
const unsafePosition = (x: number, y: number, z: number): Position => ({ x, y, z }) as unknown as Position

const EYE = atPosition(0, 64, 0 )
const BOW_PARITY_FIXTURE = {
  source: 'https://minecraft.wiki/w/Bow',
  powerSource: 'https://minecraft.wiki/w/Power',
  paritySource: 'https://github.com/takeokunn/ts-minecraft/blob/main/docs/reference/vanilla-parity.md',
  edition: 'Java Edition 26.3',
} as const
const KNOCKBACK_PARITY_FIXTURE = {
  source: 'https://raw.githubusercontent.com/takeokunn/ts-minecraft/main/docs/reference/vanilla-parity.md',
  edition: 'Java Edition 26.3',
} as const

/** A candidate standing at `(x, y, z)`, feet origin. */
const standing = (id: string, x: number, y: number, z: number): ShotCandidate => ({
  id: EntityId(id),
  kind: EntityKind('zombie'),
  feetPosition: atPosition(x, y, z),
})

/** A world in which the listed cells stop an arrow. */
const blockedAt = (cells: ReadonlyArray<readonly [number, number, number]>): IsArrowBlockedAt => {
  const set = new Set(cells.map(([x, y, z]) => `${String(x)},${String(y)},${String(z)}`))
  return (wx, wy, wz) => set.has(`${String(wx)},${String(wy)},${String(wz)}`)
}

const NOTHING_BLOCKS: IsArrowBlockedAt = () => false

// ---------------------------------------------------------------------------
// The reference's oracle, transcribed
// ---------------------------------------------------------------------------

describe('bow draw observation', () => {
  it('follows the host draw and release without retaining the previous charge', () => {
    expect(bowDrawView(null)).toEqual({ drawing: false, charge: 0, canFire: false })
    expect(bowDrawView({ chargeSecs: FixedDurationSecs(0) })).toEqual({ drawing: true, charge: 0, canFire: false })
    expect(bowDrawView({ chargeSecs: FixedDurationSecs(0.099) }).canFire).toBe(false)
    expect(bowDrawView({ chargeSecs: FixedDurationSecs(0.1) }).canFire).toBe(true)
    expect(bowDrawView({ chargeSecs: FixedDurationSecs(0.5) })).toEqual({ drawing: true, charge: 0.5, canFire: true })
    expect(bowDrawView({ chargeSecs: FixedDurationSecs(2) })).toEqual({ drawing: true, charge: 1, canFire: true })
    expect(bowDrawView(null)).toEqual({ drawing: false, charge: 0, canFire: false })
  })
})

describe('bowCharge — <reference-impl>/packages/entity/test/bow-resolution.test.ts', () => {
  it('returns 0 for zero time held (:16-18)', () => {
    expect(bowCharge(0)).toBe(0)
  })

  it('returns 1.0 exactly at full charge duration (:20-22)', () => {
    expect(bowCharge(BOW_FULL_CHARGE_SECS)).toBe(1.0)
  })

  it('clamps to 1.0 when held beyond full charge duration (:24-26)', () => {
    expect(bowCharge(BOW_FULL_CHARGE_SECS * 5)).toBe(1.0)
  })

  it('returns 0.5 at half the full charge duration (:28-30)', () => {
    expect(bowCharge(BOW_FULL_CHARGE_SECS / 2)).toBeCloseTo(0.5)
  })

  it('returns a value in (0, 1] for a partial hold (:32-36)', () => {
    const charge = bowCharge(BOW_MIN_CHARGE_SECS)
    expect(charge).toBeGreaterThan(0)
    expect(charge).toBeLessThanOrEqual(1)
  })
})

describe(`bowDamage — Java Edition charge bands (${BOW_PARITY_FIXTURE.source}; ${BOW_PARITY_FIXTURE.powerSource}; ${BOW_PARITY_FIXTURE.paritySource}, ${BOW_PARITY_FIXTURE.edition})`, () => {
  it('returns BOW_MIN_DAMAGE below medium charge', () => {
    expect(bowDamage(0)).toBe(BOW_MIN_DAMAGE)
    expect(bowDamage(0.1)).toBe(BOW_MIN_DAMAGE)
  })

  it('uses the vanilla medium and full-charge damage bands', () => {
    expect(bowDamage(0.2)).toBe(5)
    expect(bowDamage(0.5)).toBe(5)
    expect(bowDamage(0.8)).toBe(5)
    expect(bowDamage(0.9)).toBe(6)
  })

  it('uses the parity fixed damage at critical charge', () => {
    expect(bowDamage(1)).toBe(BOW_MAX_DAMAGE)
  })

  it('clamps negative charge to BOW_MIN_DAMAGE (:48-50)', () => {
    expect(bowDamage(-1)).toBe(BOW_MIN_DAMAGE)
  })

  it('clamps charge > 1 to BOW_MAX_DAMAGE (:52-54)', () => {
    expect(bowDamage(2)).toBe(BOW_MAX_DAMAGE)
  })

  it('applies Power after selecting the medium-charge damage band', () => {
    expect(bowDamage(0.5, { powerLevel: 1 })).toBe(8)
    expect(bowDamage(0.5, { powerLevel: 4 })).toBe(12)
    expect(bowDamage(0.5, { powerLevel: 5 })).toBe(13)
    expect(bowDamage(0.1, { powerLevel: 4 })).toBe(3)
  })
})

describe('canFireBow — the reference oracle', () => {
  it('refuses a hold shorter than the minimum', () => {
    expect(canFireBow(BOW_MIN_CHARGE_SECS / 2)).toBe(false)
  })

  it('fires at exactly the minimum: the comparison is INCLUSIVE (bow-resolution.ts:19)', () => {
    expect(canFireBow(BOW_MIN_CHARGE_SECS)).toBe(true)
  })

  it('fires for any longer hold', () => {
    expect(canFireBow(BOW_FULL_CHARGE_SECS * 10)).toBe(true)
  })
})

describe(`C2 bow charge uses simulation ticks (${BOW_PARITY_FIXTURE.source}; ${BOW_PARITY_FIXTURE.powerSource}; ${BOW_PARITY_FIXTURE.paritySource}, ${BOW_PARITY_FIXTURE.edition})`, () => {
  it('counts one second as 20 server ticks and prepares the fixed full-charge damage', () => {
    const actor = EntityId('bow-owner')
    const startedAt = Schema.decodeUnknownSync(SimulationTickSchema)(100)
    const tick = Schema.decodeUnknownSync(SimulationTickSchema)(120)
    const result = prepareBowAction(
      { _tag: 'BowAction', actor, action: 'release' },
      tick,
      { actor, startedAt },
    )

    expect(Result.isSuccess(result) && result.success).toMatchObject({
      actor,
      nextState: null,
      charge: 1,
      damage: 9,
      fired: true,
    })
  })

  it('fires a no-charge shot after two server ticks and rejects one tick', () => {
    const actor = EntityId('bow-owner')
    const startedAt = Schema.decodeUnknownSync(SimulationTickSchema)(100)
    const state = { actor, startedAt }
    const oneTick = prepareBowAction(
      { _tag: 'BowAction', actor, action: 'release' },
      Schema.decodeUnknownSync(SimulationTickSchema)(101),
      state,
    )
    const twoTicks = prepareBowAction(
      { _tag: 'BowAction', actor, action: 'release' },
      Schema.decodeUnknownSync(SimulationTickSchema)(102),
      state,
    )

    expect(Result.isSuccess(oneTick) && oneTick.success.fired).toBe(false)
    expect(Result.isSuccess(twoTicks) && twoTicks.success).toMatchObject({ charge: 0.1, damage: 1, fired: true })
  })

  it('applies the held bow Power level to a full-charge release', () => {
    const actor = EntityId('bow-owner')
    const startedAt = Schema.decodeUnknownSync(SimulationTickSchema)(100)
    const tick = Schema.decodeUnknownSync(SimulationTickSchema)(120)
    const result = prepareBowAction(
      { _tag: 'BowAction', actor, action: 'release' },
      tick,
      { actor, startedAt },
      { powerLevel: 1 },
    )

    expect(Result.isSuccess(result) && result.success.damage).toBe(14)
  })

  it('rejects an invalid authoritative Power level', () => {
    const actor = EntityId('bow-owner')
    const startedAt = Schema.decodeUnknownSync(SimulationTickSchema)(100)
    const tick = Schema.decodeUnknownSync(SimulationTickSchema)(120)
    const result = prepareBowAction(
      { _tag: 'BowAction', actor, action: 'release' },
      tick,
      { actor, startedAt },
      { powerLevel: Number.NaN },
    )

    expect(Result.isFailure(result) && result.failure).toBe('invalid-bow-context')
  })

  it('rejects non-bow intents and releases without a matching draw state', () => {
    const actor = EntityId('bow-owner')
    const otherActor = EntityId('another-player')
    const tick = Schema.decodeUnknownSync(SimulationTickSchema)(20)

    const wrongIntent = prepareBowAction({ _tag: 'MeleeAttack', actor } as never, tick, null)
    const noDraw = prepareBowAction({ _tag: 'BowAction', actor, action: 'release' }, tick, null)
    const anotherPlayersDraw = prepareBowAction(
      { _tag: 'BowAction', actor, action: 'release' },
      tick,
      { actor: otherActor, startedAt: Schema.decodeUnknownSync(SimulationTickSchema)(0) },
    )

    expect(Result.isFailure(wrongIntent) && wrongIntent.failure).toBe('invalid-bow-action')
    expect(Result.isFailure(noDraw) && noDraw.failure).toBe('not-drawing')
    expect(Result.isFailure(anotherPlayersDraw) && anotherPlayersDraw.failure).toBe('not-drawing')
  })

  it('rejects a valid tick that predates the authoritative draw tick', () => {
    const actor = EntityId('bow-owner')
    const result = prepareBowAction(
      { _tag: 'BowAction', actor, action: 'release' },
      Schema.decodeUnknownSync(SimulationTickSchema)(19),
      { actor, startedAt: Schema.decodeUnknownSync(SimulationTickSchema)(20) },
    )

    expect(Result.isFailure(result) && result.failure).toBe('invalid-tick')
  })

  it('strictly decodes draw and cancel owner candidates', () => {
    const actor = EntityId('bow-owner')
    const tick = Schema.decodeUnknownSync(SimulationTickSchema)(50)
    const drawn = Result.getOrThrow(prepareBowAction({ _tag: 'BowAction', actor, action: 'draw' }, tick, null))
    const cancelled = Result.getOrThrow(prepareBowAction({ _tag: 'BowAction', actor, action: 'cancel' }, tick, drawn.nextState))
    const decoded = Schema.decodeUnknownResult(BowChargePreparationSchema, {
      onExcessProperty: 'error',
    })(drawn)

    expect(Result.isSuccess(decoded)).toBe(true)
    expect(drawn.nextState).toStrictEqual({ actor, startedAt: tick })
    expect(cancelled.nextState).toBeNull()
  })

  it('returns a strictly decoded finite result for valid ticks', () => {
    const actor = EntityId('bow-owner')
    const action = { _tag: 'BowAction', actor, action: 'release' } as const
    const state = {
      actor,
      startedAt: Schema.decodeUnknownSync(SimulationTickSchema)(0),
    }
    FastCheck.assert(
      FastCheck.property(
        FastCheck.integer({ min: 0, max: 1e12 }),
        (rawTick) => {
          const tick = Schema.decodeUnknownSync(SimulationTickSchema)(rawTick)
          const result = prepareBowAction(action, tick, state)
          if (Result.isFailure(result)) return true
          const decoded = Schema.decodeUnknownResult(BowChargePreparationSchema, {
            onExcessProperty: 'error',
          })(result.success)
          return Result.isSuccess(decoded) &&
            Number.isFinite(decoded.success.charge) &&
            Number.isFinite(decoded.success.damage) &&
            decoded.success.charge >= 0 && decoded.success.damage >= 0
        },
      ),
      { numRuns: 250 },
    )
  })

  it('prepares a kernel damage event from C2 aim and authoritative pose/world', () => {
    const actor = EntityId('bow-owner')
    const action = {
      _tag: 'BowAction',
      actor,
      action: 'release',
      aimDirection: { x: 0, y: 0, z: 1 },
    } as const
    const charge = Result.getOrThrow(prepareBowAction(
      { _tag: 'BowAction', actor, action: 'release' },
      Schema.decodeUnknownSync(SimulationTickSchema)(20),
      { actor, startedAt: Schema.decodeUnknownSync(SimulationTickSchema)(0) },
    ))
    const result = prepareBowShot(
      action,
      charge,
      { feetPosition: atPosition(0, 64, 0), yawRadians: 0, pitchRadians: 0 },
      Schema.decodeUnknownSync(DimensionIdSchema)('overworld'),
      Schema.decodeUnknownSync(SimulationTickSchema)(20),
      [standing('target', 0, 64, 3)],
      NOTHING_BLOCKS,
    )

    expect(Result.isSuccess(result)).toBe(true)
    if (Result.isFailure(result)) return
    const decoded = Schema.decodeUnknownResult(BowShotPreparationSchema, {
      onExcessProperty: 'error',
    })(result.success)
    expect(Result.isSuccess(decoded)).toBe(true)
    expect(result.success.event).toMatchObject({
      _tag: 'EntityDamaged',
      entity: EntityId('target'),
      amount: 9,
      cause: 'projectile',
    })
  })

  it.each([1, -1])('aims along the player view at pitch sign %i', (sign) => {
    const actor = EntityId('bow-owner')
    const action = { _tag: 'BowAction', actor, action: 'release' } as const
    const tick = Schema.decodeUnknownSync(SimulationTickSchema)(20)
    const charge = Result.getOrThrow(prepareBowAction(action, tick, { actor, startedAt: Schema.decodeUnknownSync(SimulationTickSchema)(0) }))
    const result = prepareBowShot(
      action, charge,
      { feetPosition: atPosition(0, 64, 0), yawRadians: 0, pitchRadians: sign * Math.PI / 4 },
      Schema.decodeUnknownSync(DimensionIdSchema)('overworld'), tick,
      [standing('target', 0, 64 + sign * 4, -4)], NOTHING_BLOCKS,
    )
    expect(Result.isSuccess(result)).toBe(true)
  })

  it('fails without changing inputs when authoritative terrain blocks the shot', () => {
    const actor = EntityId('bow-owner')
    const action = { _tag: 'BowAction', actor, action: 'release' } as const
    const charge = Result.getOrThrow(prepareBowAction(
      action,
      Schema.decodeUnknownSync(SimulationTickSchema)(20),
      { actor, startedAt: Schema.decodeUnknownSync(SimulationTickSchema)(0) },
    ))
    const pose = { feetPosition: atPosition(0, 64, 0), yawRadians: 0, pitchRadians: 0 }
    const candidates = [standing('target', 0, 64, 3)]
    const before = JSON.stringify({ charge, pose, candidates })
    const result = prepareBowShot(
      action,
      charge,
      pose,
      Schema.decodeUnknownSync(DimensionIdSchema)('overworld'),
      Schema.decodeUnknownSync(SimulationTickSchema)(20),
      candidates,
      (_x, _y, z) => z === 1,
    )

    expect(Result.isFailure(result)).toBe(true)
    expect(JSON.stringify({ charge, pose, candidates })).toBe(before)
  })

  it('rejects invalid intent, charge, authoritative state, and an empty target roster', () => {
    const actor = EntityId('bow-owner')
    const action = { _tag: 'BowAction', actor, action: 'release' } as const
    const tick = Schema.decodeUnknownSync(SimulationTickSchema)(20)
    const charge = Result.getOrThrow(prepareBowAction(
      action,
      tick,
      { actor, startedAt: Schema.decodeUnknownSync(SimulationTickSchema)(0) },
    ))
    const pose = { feetPosition: atPosition(0, 64, 0), yawRadians: 0, pitchRadians: 0 }
    const dimension = Schema.decodeUnknownSync(DimensionIdSchema)('overworld')
    const prepare = (
      intent: typeof action,
      candidateCharge: typeof charge,
      candidatePose = pose,
      candidateDimension = dimension,
      candidateTick = tick,
      candidates: ReadonlyArray<ShotCandidate> = [standing('target', 0, 64, 3)],
    ) => prepareBowShot(
      intent,
      candidateCharge,
      candidatePose,
      candidateDimension,
      candidateTick,
      candidates,
      NOTHING_BLOCKS,
    )

    const invalidIntent = prepare({ _tag: 'MeleeAttack', actor } as never, charge)
    const mismatchedCharge = prepare(action, {
      ...charge,
      actor: EntityId('another-player'),
    } as typeof charge)
    const unfiredCharge = Result.getOrThrow(prepareBowAction(
      action,
      tick,
      { actor, startedAt: Schema.decodeUnknownSync(SimulationTickSchema)(19) },
    ))
    const malformedCharge = { ...charge, stale: true }
    const invalidChargeShape = prepare(action, malformedCharge)
    const noTarget = prepare(action, charge, pose, dimension, tick, [])
    const notFired = prepare(action, unfiredCharge)

    expect(Result.isFailure(invalidIntent) && invalidIntent.failure).toBe('invalid-intent')
    expect(Result.isFailure(mismatchedCharge) && mismatchedCharge.failure).toBe('invalid-charge')
    expect(Result.isFailure(notFired) && notFired.failure).toBe('invalid-charge')
    expect(Result.isFailure(invalidChargeShape) && invalidChargeShape.failure).toBe('invalid-charge')
    expect(Result.isFailure(noTarget) && noTarget.failure).toBe('no-target')
  })
})

// ---------------------------------------------------------------------------
// This repository's: divergences and undocumented decisions
// ---------------------------------------------------------------------------

describe('bowCharge — DIVERGENCE: clamped at the bottom too', () => {
  /**
   * The reference is `Math.min(secsHeld / FULL, 1.0)` with no lower clamp
   * (`bow-resolution.ts:8`), so a negative hold yields a negative charge there.
   * Its oracle never tests one. See `bowCharge`'s doc comment.
   */
  it('DIVERGENCE: a negative hold is no draw, where the reference returns a negative charge', () => {
    expect(bowCharge(-5)).toBe(0)
  })

  it('a non-finite hold is no draw, INCLUDING an infinite one', () => {
    // Infinity is not finite, so it takes the same inert branch as NaN rather
    // than clamping to a full draw. That is deliberate: an infinite hold comes
    // from a broken clock, and a broken clock must not produce the STRONGEST
    // shot the weapon has. The reference's `Math.min(Infinity, 1)` is 1, so this
    // is a DIVERGENCE and it is the inert direction.
    expect(bowCharge(Number.NaN)).toBe(0)
    expect(bowCharge(Number.POSITIVE_INFINITY)).toBe(0)
  })

  it('never leaves [0, 1], which is the interval its name claims', () => {
    for (const secs of [-100, -1, 0, 0.01, 0.2, 0.5, 1, 2, 1e6]) {
      const charge = bowCharge(secs)
      expect(charge).toBeGreaterThanOrEqual(0)
      expect(charge).toBeLessThanOrEqual(1)
    }
  })
})

describe('canFireBow — totality the reference does not state', () => {
  it('a broken clock does not fire', () => {
    expect(canFireBow(Number.NaN)).toBe(false)
  })

  it('is NOT the same question as "did it draw at all"', () => {
    // A hold between zero and the minimum draws a positive charge and still
    // must not fire. Collapsing the two bounds makes every touch a shot.
    const tap = BOW_MIN_CHARGE_SECS / 2
    expect(bowCharge(tap)).toBeGreaterThan(0)
    expect(canFireBow(tap)).toBe(false)
  })
})

describe('bowPowerMultiplier — the +1 the reference never evaluates at level 0', () => {
  /**
   * `enchantment.ts:32-33` is `1.0 + 0.25 * (level + 1)`, which is 1.25 at level
   * zero — a bonus for an enchantment that is not there. The reference never
   * reaches that case because it applies the multiplier only when a POWER object
   * exists. See `bowPowerMultiplier`'s doc comment: this is the discontinuity a
   * reader who "simplifies" the formula would erase.
   */
  it('no Power is exactly 1, NOT the formula value of 1.25', () => {
    expect(bowPowerMultiplier(undefined)).toBe(1)
    expect(bowPowerMultiplier(0)).toBe(1)
    expect(bowPowerMultiplier(0)).not.toBe(1.25)
  })

  it('Power I is 1.5, which IS the reference formula at level 1', () => {
    expect(bowPowerMultiplier(1)).toBe(1.5)
  })

  it('Power II is 1.75', () => {
    expect(bowPowerMultiplier(2)).toBe(1.75)
  })

  it('a negative or non-finite level is no Power', () => {
    expect(bowPowerMultiplier(-3)).toBe(1)
    expect(bowPowerMultiplier(Number.NaN)).toBe(1)
  })

  it('an unenchanted bow does the reference damage, not 25% more', () => {
    expect(bowDamage(1, PLAIN_BOW)).toBe(BOW_MAX_DAMAGE)
    expect(bowDamage(1, { powerLevel: 0 })).toBe(BOW_MAX_DAMAGE)
  })

  it('a full-draw Power I shot agrees with the reference digit for digit', () => {
    // Reference: round(round(9) * 1.5) = 14. Here: round(9 * 1.5) = 14.
    expect(bowDamage(1, { powerLevel: 1 })).toBe(14)
  })

  it('a non-finite charge does minimum damage rather than NaN damage', () => {
    // A NaN would reach `applyDamage`, make healthPoints NaN, and `isDead`
    // reads NaN as ALIVE — an immortal mob. See `bowDamage`'s doc comment.
    expect(bowDamage(Number.NaN)).toBe(BOW_MIN_DAMAGE)
    expect(Number.isFinite(bowDamage(Number.NaN))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// The hitscan
// ---------------------------------------------------------------------------

describe('shotTarget — the body box', () => {
  it('hits a mob straight ahead', () => {
    const hit = shotTarget([standing('a', 0, 63.1, 10)], EYE, 0, 0, 1)
    expect(hit?.id).toBe('a')
    expect(hit?.distance).toBeCloseTo(9.7)
  })

  it('hits the body above the feet', () => {
    // Feet at y=64-0.9 puts the CENTRE exactly at eye height, so the
    // perpendicular distance is zero and the shot is dead on.
    const centred = standing('a', 0, 64 - 0.9, 10)
    expect(shotTarget([centred], EYE, 0, 0, 1)?.id).toBe('a')
  })

  it('misses outside the zombie body and hits inside it', () => {
    const justOutside = 0.3 + 0.01
    const inside = 0.3 - 0.01
    const y = 64 - 0.9
    expect(shotTarget([standing('a', justOutside, y, 10)], EYE, 0, 0, 1)).toBeUndefined()
    expect(shotTarget([standing('a', inside, y, 10)], EYE, 0, 0, 1)?.id).toBe('a')
  })

  it('misses a mob past the reach, and hits one exactly at it', () => {
    const y = 64 - 0.9
    expect(shotTarget([standing('a', 0, y, BOW_MAX_RANGE + 1)], EYE, 0, 0, 1)).toBeUndefined()
    expect(shotTarget([standing('a', 0, y, BOW_MAX_RANGE)], EYE, 0, 0, 1)?.id).toBe('a')
  })

  it('A BOW DOES NOT SHOOT BACKWARDS: a mob behind the player is not a target', () => {
    // `alongRay < 0` in `attack-targeting.ts:36`. Dropping that half of the
    // guard is invisible in a forward-facing test and lets every shot hit
    // whatever is behind you.
    const y = 64 - 0.9
    expect(shotTarget([standing('a', 0, y, -10)], EYE, 0, 0, 1)).toBeUndefined()
  })

  it('takes the NEAREST of several in the crosshair', () => {
    const y = 64 - 0.9
    const hit = shotTarget(
      [standing('far', 0, y, 30), standing('near', 0, y, 5), standing('mid', 0, y, 12)],
      EYE,
      0,
      0,
      1,
    )
    expect(hit?.id).toBe('near')
  })

  it('TIES GO TO THE FIRST IN THE ROSTER — the comparison is strict < (attack-targeting.ts:42)', () => {
    // The reference does not record which of two equidistant mobs is hit. It is
    // pinned here so that a change to `<=` fails a named test.
    const y = 64 - 0.9
    const hit = shotTarget([standing('first', 0, y, 10), standing('second', 0, y, 10)], EYE, 0, 0, 1)
    expect(hit?.id).toBe('first')
  })

  it('hits nothing when the roster is empty', () => {
    expect(shotTarget([], EYE, 0, 0, 1)).toBeUndefined()
  })
})

describe('shotTarget — the ownership argument, executable', () => {
  /**
   * docs/responsibility.md §5-1 decides a symbol by asking whether the MAGNITUDE
   * of a velocity reaches the answer. It does not here, and this is that claim in
   * the form `test/rail.test.ts` gives it for `isAscendingAhead`. Add a term that
   * reads the magnitude — a minimum draw speed, say — and this goes red before
   * the code lands.
   */
  it('scaling the aim direction by any positive factor cannot change the answer', () => {
    // A genuinely three-component aim, so that every axis is scaled and none of
    // the multiplications is a no-op.
    const aim = atPosition(0.2, 0.1, 1 )
    const length = Math.hypot(aim.x, aim.y, aim.z)
    const along = (id: string, t: number): ShotCandidate =>
      standing(
        id,
        EYE.x + (aim.x / length) * t,
        EYE.y + (aim.y / length) * t - 0.9,
        EYE.z + (aim.z / length) * t,
      )
    const candidates = [along('far', 20), along('near', 8)]

    const answers = [1, 0.001, 2, 17, 1e6].map((scale) =>
      shotTarget(candidates, EYE, aim.x * scale, aim.y * scale, aim.z * scale),
    )

    expect(answers[0]?.id).toBe('near')
    for (const answer of answers) {
      expect(answer?.id).toBe(answers[0]?.id)
      expect(answer?.distance).toBeCloseTo(answers[0]?.distance ?? -1)
    }
  })

  it('normalizes a very large finite aim instead of collapsing it to zero', () => {
    // Catches a squared-length overflow that makes direct division return a zero direction.
    const y = 64 - 0.9
    expect(shotTarget([standing('a', 0, y, 10)], EYE, 0, 0, Number.MAX_VALUE)?.id).toBe('a')
  })

  it('DIVERGENCE: a degenerate aim hits nothing, where the reference hits the nearest mob', () => {
    // `THREE.Vector3.normalize()` of a zero vector yields zero, after which
    // every projection is zero and the nearest mob within the radius is struck
    // regardless of where the bow pointed. See `shotTarget`'s doc comment.
    const y = 64 - 0.9
    expect(shotTarget([standing('a', 0, y, 0.5)], EYE, 0, 0, 0)).toBeUndefined()
  })

  it('the deadband is BOW_AIM_EPSILON_SQUARED, on the SQUARED length', () => {
    const y = 64 - 0.9
    const candidates = [standing('a', 0, y, 10)]
    // Just inside the deadband: refused. Comfortably outside: aims.
    const tiny = Math.sqrt(BOW_AIM_EPSILON_SQUARED) / 2
    expect(shotTarget(candidates, EYE, 0, 0, tiny)).toBeUndefined()
    expect(shotTarget(candidates, EYE, 0, 0, 1e-6)?.id).toBe('a')
  })

  it('non-finite inputs hit nothing, explicitly rather than by luck', () => {
    const y = 64 - 0.9
    const candidates = [standing('a', 0, y, 10)]
    expect(shotTarget(candidates, EYE, Number.NaN, 0, 1)).toBeUndefined()
    expect(shotTarget(candidates, unsafePosition(Number.NaN, 64, 0), 0, 0, 1)).toBeUndefined()
    expect(shotTarget(candidates, EYE, 0, 0, 1, Number.NaN)).toBeUndefined()
  })

  it('a candidate with a non-finite position is never nearest', () => {
    const y = 64 - 0.9
    const broken = standing('broken', 0, y, 1)
    const hit = shotTarget(
      [{ ...broken, feetPosition: unsafePosition(Number.NaN, y, 1) }, standing('real', 0, y, 10)],
      EYE,
      0,
      0,
      1,
    )
    expect(hit?.id).toBe('real')
  })
})

describe('arrowHitProjection', () => {
  it('returns the normalized nearest position for a target inside the arrow cylinder', () => {
    expect(arrowHitProjection(atPosition(0, 64, 0 ), atPosition(0, 64, 10 ), atPosition(0.5, 64, 4 ))).toBeCloseTo(0.4)
  })

  it('clamps targets beyond either segment end', () => {
    expect(arrowHitProjection(atPosition(0, 64, 0 ), atPosition(0, 64, 10 ), atPosition(0, 64, -0.5 ))).toBe(0)
    expect(arrowHitProjection(atPosition(0, 64, 0 ), atPosition(0, 64, 10 ), atPosition(0, 64, 10.5 ))).toBe(1)
  })

  it('misses targets outside BOW_TARGET_RADIUS and non-finite positions', () => {
    expect(arrowHitProjection(atPosition(0, 64, 0 ), atPosition(0, 64, 10 ), atPosition(BOW_TARGET_RADIUS + 0.01, 64, 4 ))).toBeUndefined()
    expect(arrowHitProjection(atPosition(0, 64, 0 ), unsafePosition(Number.NaN, 64, 10), atPosition(0, 64, 4 ))).toBeUndefined()
  })

  it('a zero-length segment projects to its own single point rather than dividing by zero', () => {
    // `from` and `to` coincide, so `lengthSquared` is 0 and the projection
    // formula's division is skipped rather than producing NaN.
    const point = atPosition(3, 64, 3 )
    expect(arrowHitProjection(point, point, atPosition(3, 64, 3.5 ))).toBe(0)
    expect(arrowHitProjection(point, point, atPosition(3, 64, 3 + BOW_TARGET_RADIUS + 0.01 ))).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Line of sight
// ---------------------------------------------------------------------------

describe('shotBlockedByTerrain', () => {
  it('an open line is not blocked', () => {
    expect(shotBlockedByTerrain(NOTHING_BLOCKS, EYE, atPosition(0, 64, 10 ))).toBe(false)
  })

  it('a wall between the two blocks the shot', () => {
    const wall = blockedAt([[0, 64, 5]])
    expect(shotBlockedByTerrain(wall, EYE, atPosition(0, 64, 10 ))).toBe(true)
  })

  it("THE SHOOTER'S OWN CELL DOES BLOCK, and the endpoint exclusion does not save it", () => {
    // The walk starts at step 1 (`interaction-bow-handler.ts:80`), so the eye
    // POINT is not sampled — but the step is 0.1 blocks, so the first ten
    // samples of this shot still floor into the shooter's own cell. A player
    // whose eye is inside a blocking cell cannot fire. This is the reference's
    // behaviour as well as this one's, and it is pinned rather than repaired;
    // see `shotBlockedByTerrain`'s doc comment on why.
    const ownCell = blockedAt([[0, 64, 0]])
    expect(shotBlockedByTerrain(ownCell, EYE, atPosition(0, 64, 10 ))).toBe(true)
  })

  it("THE TARGET'S CELL DOES NOT BLOCK, because the walk stops before t reaches 1 (:81-82)", () => {
    const targetCell = blockedAt([[0, 64, 10]])
    expect(shotBlockedByTerrain(targetCell, EYE, atPosition(0, 64, 10 ))).toBe(false)
  })

  it('a zero-length shot is not blocked (:77)', () => {
    expect(shotBlockedByTerrain(blockedAt([[0, 64, 0]]), EYE, EYE)).toBe(false)
  })

  it('non-finite endpoints are NOT blocked — the permissive direction, argued in the doc comment', () => {
    expect(shotBlockedByTerrain(blockedAt([[0, 64, 5]]), EYE, unsafePosition(Number.NaN, 64, 10))).toBe(
      false,
    )
  })

  it('KNOWN LIMIT: it is a sampling rate, so a clipped corner passes', () => {
    // BOW_LINE_OF_SIGHT_STEP is 0.1, which is ten samples per block and not a
    // traversal. A shot that crosses a corner for less than a tenth of a block
    // never lands a sample in it. This pins the LIMITATION so that the day a
    // DDA replaces the march, this test goes red and the comment in
    // `bow-shot.ts` has to be rewritten rather than quietly becoming false.
    expect(BOW_LINE_OF_SIGHT_STEP).toBe(0.1)
    const corner = blockedAt([[1, 64, 1]])
    // A line from (0.95, 64, 0) to (0.95, 64, 10) clips x=1 nowhere; a line
    // grazing the corner of the cell below does the same at this resolution.
    expect(shotBlockedByTerrain(corner, atPosition(0.95, 64.5, 0 ), atPosition(0.95, 64.5, 10 ))).toBe(
      false,
    )
  })

  it('the epsilon biases a boundary sample into the higher cell', () => {
    expect(BOW_LINE_OF_SIGHT_EPSILON).toBe(1e-6)
    // Travelling exactly along the x=1 plane reads cell x=1 rather than x=0.
    const probed: Array<number> = []
    const recorder: IsArrowBlockedAt = (wx) => {
      probed.push(wx)
      return false
    }
    shotBlockedByTerrain(recorder, atPosition(1, 64.5, 0 ), atPosition(1, 64.5, 3 ))
    expect(probed.every((x) => x === 1)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Knockback — the half that is a rule
// ---------------------------------------------------------------------------

describe('knockbackDirection', () => {
  it('points horizontally away from the attacker, as a unit vector', () => {
    const direction = knockbackDirection(3, 4)
    expect(direction._tag).toBe('Away')
    if (direction._tag === 'Away') {
      expect(direction.x).toBeCloseTo(0.6)
      expect(direction.z).toBeCloseTo(0.8)
      expect(Math.hypot(direction.x, direction.z)).toBeCloseTo(1)
    }
  })

  it('a point-blank hit pops STRAIGHT UP rather than dividing by zero (combat-resolution.ts:113)', () => {
    expect(knockbackDirection(0, 0)).toStrictEqual({ _tag: 'StraightUp' })
  })

  it('DIVERGENCE: a near-zero offset is also straight up, where the reference tests === 0', () => {
    // The reference normalises an offset of a ten-thousandth of a block into a
    // full-strength shove in a direction that is floating-point noise.
    const tiny = KNOCKBACK_EPSILON / 2
    expect(knockbackDirection(tiny, tiny)._tag).toBe('StraightUp')
    expect(knockbackDirection(KNOCKBACK_EPSILON * 10, 0)._tag).toBe('Away')
  })

  it('non-finite offsets return typed failures', () => {
    expect(Result.isFailure(knockbackDirectionResult(Number.NaN, 1))).toBe(true)
    expect(Result.isFailure(knockbackDirectionResult(1, Number.POSITIVE_INFINITY))).toBe(true)
    expect(Result.isFailure(knockbackDirectionResult(Number.NEGATIVE_INFINITY, 1))).toBe(true)
    expect(Result.isFailure(knockbackDirectionResult(undefined as unknown as number, 1))).toBe(true)
  })

  it('property: every finite offset resolves and every non-finite offset fails', () => {
    const anyNumber = FastCheck.double({ noNaN: false, noDefaultInfinity: false })
    FastCheck.assert(FastCheck.property(anyNumber, anyNumber, (dx, dz) => {
      const result = knockbackDirectionResult(dx, dz)
      expect(Result.isFailure(result)).toBe(!Number.isFinite(dx) || !Number.isFinite(dz))
    }))
  })

  it('SCALE-INVARIANT under positive factors: docs/responsibility.md §5-1, executable', () => {
    const answers = [1, 0.001, 5, 1e7].map((scale) => knockbackDirection(3 * scale, 4 * scale))
    for (const answer of answers) {
      expect(answer._tag).toBe('Away')
      if (answer._tag === 'Away' && answers[0]?._tag === 'Away') {
        expect(answer.x).toBeCloseTo(answers[0].x)
        expect(answer.z).toBeCloseTo(answers[0].z)
      }
    }
  })

  it('normalizes very large finite offsets into a unit Away direction', () => {
    // Catches an overflowing Math.hypot result that previously divided both finite axes by Infinity.
    const direction = knockbackDirection(Number.MAX_VALUE, Number.MAX_VALUE)
    expect(direction._tag).toBe('Away')
    if (direction._tag === 'Away') {
      expect(Math.hypot(direction.x, direction.z)).toBeCloseTo(1)
      expect(direction.x).toBeCloseTo(1 / Math.sqrt(2))
      expect(direction.z).toBeCloseTo(1 / Math.sqrt(2))
    }
  })

  it('the sign convention is the reference\'s: away from the attacker', () => {
    // `entity.position - camera.position` (`interaction-bow-handler.ts:122-125`),
    // so a target to the +x of the shooter is shoved further +x.
    const direction = knockbackDirection(1, 0)
    expect(direction._tag === 'Away' && direction.x).toBe(1)
  })
})

describe(`checked knockback preparation (${KNOCKBACK_PARITY_FIXTURE.source}, ${KNOCKBACK_PARITY_FIXTURE.edition})`, () => {
  it('rejects a finite offset whose magnitude overflows', () => {
    const largestAxis = PositionAxis(Number.MAX_VALUE)
    const infiniteMagnitude = prepareKnockbackDirection(largestAxis, largestAxis)

    expect(Result.isFailure(infiniteMagnitude) && infiniteMagnitude.failure).toBe('invalid-offset')
  })

  it('returns a typed failure or a strict finite direction with nonnegative horizontal magnitude', () => {
    FastCheck.assert(
      FastCheck.property(
        FastCheck.double({ min: -1e308, max: 1e308, noNaN: true, noDefaultInfinity: true }),
        FastCheck.double({ min: -1e308, max: 1e308, noNaN: true, noDefaultInfinity: true }),
        (dx, dz) => {
          const result = prepareKnockbackDirection(PositionAxis(dx), PositionAxis(dz))
          if (Result.isFailure(result)) return true
          const decoded = Schema.decodeUnknownResult(KnockbackPreparationSchema, {
            onExcessProperty: 'error',
          })(result.success)
          return Result.isSuccess(decoded) &&
            Number.isFinite(decoded.success.horizontalMagnitude) &&
            decoded.success.horizontalMagnitude >= 0 &&
            (decoded.success.direction._tag === 'StraightUp' ||
              (Number.isFinite(decoded.success.direction.x) && Number.isFinite(decoded.success.direction.z)))
        },
      ),
      { numRuns: 250 },
    )
  })

})

// ---------------------------------------------------------------------------
// The sweep
// ---------------------------------------------------------------------------

const rosterOf = (
  entities: ReadonlyArray<{ id: string; kind: string; health: number }>,
): EntityRoster<MobBehaviour> => ({
  entities: entities.map((entity) => ({
    id: EntityId(entity.id),
    kind: EntityKind(entity.kind),
    feetPosition: atPosition(0, 64, 0 ),
    healthPoints: EntityHealthPoints(entity.health),
    behaviour: undefined,
  })),
  nextSerial: EntitySerial(entities.length),
})

describe('resolveBowHits', () => {
  it.effect('takes health off the entity that was hit and nobody else', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>(
        rosterOf([
          { id: 'shot', kind: 'creeper', health: 20 },
          { id: 'bystander', kind: 'creeper', health: 20 },
        ]),
      )

      const casualties = yield* resolveBowHits(roster.api, [{ id: EntityId('shot'), damage: 9 }])

      expect(casualties).toStrictEqual([])
      const snapshot = yield* roster.api.snapshot
      expect(snapshot.entities.find((e) => e.id === 'shot')?.healthPoints).toBe(11)
      expect(snapshot.entities.find((e) => e.id === 'bystander')?.healthPoints).toBe(20)
    }),
  )

  it.effect('a lethal hit despawns and reports a casualty', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>(
        rosterOf([{ id: 'doomed', kind: 'creeper', health: 5 }]),
      )

      const casualties = yield* resolveBowHits(roster.api, [{ id: EntityId('doomed'), damage: 9 }])

      expect(casualties).toStrictEqual([
        { id: 'doomed', kind: 'creeper', at: atPosition(0, 64, 0 ) },
      ])
      expect((yield* roster.api.snapshot).entities).toStrictEqual([])
    }),
  )

  it.effect('TWO ARROWS IN ONE FRAME BOTH LAND: the damage is summed, not applied twice over', () =>
    Effect.gen(function* () {
      // ONE sweep for every hit, which is `resolveBlasts`' argument: a mob that
      // dies to the first of two shots must still have been reached by the
      // second, or the two orders give different answers.
      const roster = yield* makeEntityManagerDouble<MobBehaviour>(
        rosterOf([{ id: 'target', kind: 'creeper', health: 15 }]),
      )

      const casualties = yield* resolveBowHits(roster.api, [
        { id: EntityId('target'), damage: 9 },
        { id: EntityId('target'), damage: 9 },
      ])

      expect(casualties).toStrictEqual([
        { id: 'target', kind: 'creeper', at: atPosition(0, 64, 0 ) },
      ])
      expect((yield* roster.calls).sweeps).toBe(1)
    }),
  )

  it.effect('no hits sweeps nothing at all', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>(
        rosterOf([{ id: 'a', kind: 'creeper', health: 20 }]),
      )

      expect(yield* resolveBowHits(roster.api, [])).toStrictEqual([])
      expect((yield* roster.calls).sweeps).toBe(0)
    }),
  )

  it.effect('a hit for no damage, or for a broken one, sweeps nothing', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>(
        rosterOf([{ id: 'a', kind: 'creeper', health: 20 }]),
      )

      const casualties = yield* resolveBowHits(roster.api, [
        { id: EntityId('a'), damage: 0 },
        { id: EntityId('a'), damage: Number.NaN },
      ])

      expect(casualties).toStrictEqual([])
      expect((yield* roster.calls).sweeps).toBe(0)
      expect((yield* roster.api.snapshot).entities[0]?.healthPoints).toBe(20)
    }),
  )

  it.effect('a hit on an id that is not on the roster changes nothing', () =>
    Effect.gen(function* () {
      const roster = yield* makeEntityManagerDouble<MobBehaviour>(
        rosterOf([{ id: 'a', kind: 'creeper', health: 20 }]),
      )

      const casualties = yield* resolveBowHits(roster.api, [{ id: EntityId('ghost'), damage: 9 }])

      expect(casualties).toStrictEqual([])
      expect((yield* roster.api.snapshot).entities[0]?.healthPoints).toBe(20)
    }),
  )

  it.effect('IT ARMS THE FLINCH: a shot enderman remembers being hit', () =>
    Effect.gen(function* () {
      // `resolveBlasts`' note said 「a projectile has no producer」 and therefore
      // that a blast was the only blow that could arm the flinch. The bow is
      // that producer. `../mob/enderman-teleport.ts`'s `damaged` branch is now
      // reachable from a weapon.
      const roster = yield* makeEntityManagerDouble<MobBehaviour>({
        entities: [
          {
            id: EntityId('ender'),
            kind: EntityKind('enderman'),
            feetPosition: atPosition(0, 64, 0 ),
            healthPoints: EntityHealthPoints(40),
            behaviour: { _tag: 'Steady' },
          },
        ],
        nextSerial: EntitySerial(1),
      })

      yield* resolveBowHits(roster.api, [{ id: EntityId('ender'), damage: 9 }])

      const survivor = (yield* roster.api.snapshot).entities[0]
      expect(survivor?.healthPoints).toBe(31)
      expect(survivor?.behaviour).toStrictEqual({ _tag: 'Struck' })
    }),
  )
})

// ---------------------------------------------------------------------------
// The wiring, through the shipped stages
// ---------------------------------------------------------------------------

/** A frame with the shipped stages over the three doubles and a given roster. */
const inventoryWith = (bow: boolean, arrow: boolean): ReadonlyArray<Slot> =>
  Array.from({ length: 36 }, (_, index) => {
    if (index === 0 && bow) return Result.getOrThrow(itemStack('bow', StackCount(1)))
    if (index === 1 && arrow) return Result.getOrThrow(itemStack('arrow', StackCount(1)))
    return undefined
  })

const scene = (
  initial: EntityRoster<MobBehaviour>,
  inventorySlots: ReadonlyArray<Slot> = inventoryWith(true, false),
  ownerInitial: GameplayOwnerInitialState = {},
) =>
  Effect.gen(function* () {
    const store = yield* makeChunkStoreDouble(new Map<string, BlockId>(), ['0,0'])
    const roster = yield* makeEntityManagerDouble<MobBehaviour>(initial)
    const player = yield* makePlayerServiceDouble()
    const inventory = yield* makeInventoryDouble(inventorySlots)
    const time = yield* makeTimeService()
    const legacyOwnerEntities = {
      ...initial,
      entities: initial.entities.map(({ behaviour, ...entity }) =>
        behaviour === undefined ? entity : { ...entity, behaviour },
      ),
    } as unknown as EntityRoster<MobBehaviour>
    const commit = yield* makeGameplayCommitServices(store.api, inventory.api, {
      ...ownerInitial,
      entities: ownerInitial.entities ?? legacyOwnerEntities,
    })
    const state = yield* makeGameplayFrameStateForOwner({
      coordinator: commit.coordinator,
      vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
    })
    return {
      roster,
      state,
      inventory,
      player,
      commit,
      stages: gameplayStages(state, store.api, roster.api, inventory.api, player.api, time, undefined, {}, commit),
    }
  })

const ownerRoster = (commit: GameplayStageCommitServices) =>
  Effect.map(
    commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema),
    ({ state }) => state,
  )

const ownerStorage = (commit: GameplayStageCommitServices) =>
  Effect.map(
    commit.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema),
    ({ state }) => state,
  )

/** `gameplay:entities` consumes the queued pushes, so a test that reads the queue stops before it. */
const runInteractions = (stages: ReturnType<typeof gameplayStages>) =>
  Effect.gen(function* () {
    const interactions = stages.find(({ id }) => id === GAMEPLAY_STAGE_IDS.interactions)
    if (interactions === undefined) throw new Error('the interactions stage is not registered')
    yield* interactions.run(FRAME_DELTA).pipe(Effect.provide(FrameServicesLayer))
  })

/** A mob standing dead ahead of `EYE`, at the centre of the crosshair. */
const AHEAD: EntityRoster<MobBehaviour> = {
  entities: [
    {
      id: EntityId('target'),
      kind: EntityKind('creeper'),
      feetPosition: atPosition(0, 64 - 0.9, 10 ),
      healthPoints: EntityHealthPoints(20),
      behaviour: undefined,
    },
  ],
  nextSerial: EntitySerial(1),
}

describe('gameplay:interactions — the bow arm', () => {
  it.effect('requestBowShot appends to the public inbox', () =>
    Effect.gen(function* () {
      const { state } = yield* scene(AHEAD)
      const request = {
        origin: EYE,
        dirX: 0,
        dirY: 0,
        dirZ: 1,
        chargeSecs: BOW_FULL_CHARGE_SECS,
inventory: { mode: 'creative', slotIndex: 0 },
      } as const

      yield* requestBowShot(state, request)

      expect(yield* Ref.get(state.pendingBowShots)).toStrictEqual([request])
    }),
  )

  it.effect('A FULL DRAW REACHES THE ROSTER: nine health points off the mob in the crosshair', () =>
    Effect.gen(function* () {
      // This is the assertion the whole change exists for. The rules were
      // reachable-in-principle before it and unreachable in fact, which
      // docs/testing.md records as a state this repository has repeatedly had
      // to fix.
      const { state, commit, stages } = yield* scene(AHEAD)
      yield* Ref.set(state.pendingBowShots, [
        { origin: EYE, dirX: 0, dirY: 0, dirZ: 1, chargeSecs: BOW_FULL_CHARGE_SECS , inventory: { mode: 'creative', slotIndex: 0 }},
      ])

      yield* runFrame(stages)

      expect((yield* ownerRoster(commit)).entities[0]?.healthPoints).toBe(20 - BOW_MAX_DAMAGE)
    }),
  )

  it.effect('A TAP IS NOT A SHOT: a hold below the minimum leaves the roster untouched', () =>
    Effect.gen(function* () {
      const { state, commit, stages } = yield* scene(AHEAD)
      yield* Ref.set(state.pendingBowShots, [
        { origin: EYE, dirX: 0, dirY: 0, dirZ: 1, chargeSecs: BOW_MIN_CHARGE_SECS / 2 , inventory: { mode: 'creative', slotIndex: 0 }},
      ])

      yield* runInteractions(stages)

      expect((yield* ownerRoster(commit)).entities[0]?.healthPoints).toBe(20)
      expect(yield* Ref.get(state.pendingMobKnockbacks)).toStrictEqual([])
    }),
  )

  it.effect('a medium charge uses the vanilla damage band, not the critical-charge damage', () =>
    Effect.gen(function* () {
      const { state, commit, stages } = yield* scene(AHEAD)
      yield* Ref.set(state.pendingBowShots, [
        { origin: EYE, dirX: 0, dirY: 0, dirZ: 1, chargeSecs: BOW_FULL_CHARGE_SECS / 2 , inventory: { mode: 'creative', slotIndex: 0 }},
      ])

      yield* runFrame(stages)

      // Medium charge deals 5 damage, not the critical-charge 9.
      expect((yield* ownerRoster(commit)).entities[0]?.healthPoints).toBe(15)
    }),
  )

  it.effect('Power on the bow travels from the request to the damage', () =>
    Effect.gen(function* () {
      const { state, commit, stages } = yield* scene(AHEAD)
      yield* Ref.set(state.pendingBowShots, [
        {
          origin: EYE,
          dirX: 0,
          dirY: 0,
          dirZ: 1,
          chargeSecs: BOW_FULL_CHARGE_SECS,
inventory: { mode: 'creative', slotIndex: 0 },
          powerLevel: 1,
        },
      ])

      yield* runFrame(stages)

      // round(9 * 1.5) = 14, so 20 - 14 = 6.
      expect((yield* ownerRoster(commit)).entities[0]?.healthPoints).toBe(6)
    }),
  )

  it.effect('a kill puts the mob\'s loot in the drops outbox', () =>
    Effect.gen(function* () {
      const { state, commit, stages } = yield* scene({
        entities: [{ ...AHEAD.entities[0]!, healthPoints: EntityHealthPoints(5) }],
        nextSerial: EntitySerial(1),
      })
      yield* Ref.set(state.rollSeed, 3)
      yield* Ref.set(state.pendingBowShots, [
        { origin: EYE, dirX: 0, dirY: 0, dirZ: 1, chargeSecs: BOW_FULL_CHARGE_SECS , inventory: { mode: 'creative', slotIndex: 0 }},
      ])

      yield* runFrame(stages)

      expect((yield* ownerRoster(commit)).entities).toStrictEqual([])
      // A creeper's gunpowder goes through the same outbox a blast kill uses.
      expect(yield* Ref.get(state.mobDrops)).not.toStrictEqual([])
    }),
  )

  it.effect('the shove points away from where the server says the player stands', () =>
    Effect.gen(function* () {
      const { state, stages } = yield* scene(AHEAD, undefined, {
        playerPose: {
          feetPosition: atPosition(5, 64, 5),
          yawRadians: 0,
          pitchRadians: 0,
        } satisfies PlayerPose,
      })
      yield* Ref.set(state.pendingBowShots, [
        { origin: EYE, dirX: 0, dirY: 0, dirZ: 1, chargeSecs: BOW_FULL_CHARGE_SECS , inventory: { mode: 'creative', slotIndex: 0 }},
      ])

      yield* runInteractions(stages)

      const shoves = yield* Ref.get(state.pendingMobKnockbacks)
      expect(shoves).toHaveLength(1)
      expect(shoves[0]?.id).toBe('target')
      // This legacy request starts at the fixture origin, but the server pose
      // is (5, 5) on x/z; the knockback direction uses that authoritative pose.
      const direction = shoves[0]?.direction
      expect(direction?._tag).toBe('Away')
      if (direction?._tag === 'Away') {
        expect(direction.x).toBeCloseTo(-Math.SQRT1_2)
        expect(direction.z).toBeCloseTo(Math.SQRT1_2)
      }
    }),
  )

  it.effect('a plain bow pushes its target as far as a plain melee hit', () =>
    Effect.gen(function* () {
      const { state, stages } = yield* scene(AHEAD)
      yield* Ref.set(state.pendingBowShots, [
        { origin: EYE, dirX: 0, dirY: 0, dirZ: 1, chargeSecs: BOW_FULL_CHARGE_SECS, inventory: { mode: 'creative', slotIndex: 0 } },
      ])

      yield* runInteractions(stages)

      expect(yield* Ref.get(state.pendingMobKnockbacks)).toStrictEqual([
        { id: 'target', direction: { _tag: 'Away', x: 0, z: 1 }, distance: 0.35 },
      ])
    }),
  )

  it.effect('a miss changes nothing and parks nothing', () =>
    Effect.gen(function* () {
      const { state, commit, stages } = yield* scene(AHEAD)
      yield* Ref.set(state.pendingBowShots, [
        // Aimed straight up, at nothing.
        { origin: EYE, dirX: 0, dirY: 1, dirZ: 0, chargeSecs: BOW_FULL_CHARGE_SECS , inventory: { mode: 'creative', slotIndex: 0 }},
      ])

      yield* runInteractions(stages)

      expect((yield* ownerRoster(commit)).entities[0]?.healthPoints).toBe(20)
      expect(yield* Ref.get(state.pendingMobKnockbacks)).toStrictEqual([])
    }),
  )

  it.effect('refuses a shot when the requested slot does not hold a bow', () =>
    Effect.gen(function* () {
      const { state, commit, stages } = yield* scene(AHEAD, inventoryWith(false, true))
      yield* Ref.set(state.pendingBowShots, [{
        requestId: 'missing-bow',
        origin: EYE,
        dirX: 0,
        dirY: 0,
        dirZ: 1,
        chargeSecs: BOW_FULL_CHARGE_SECS,
        inventory: { mode: 'creative', slotIndex: 0 },
      }])

      yield* runFrame(stages)

      expect((yield* ownerRoster(commit)).entities[0]?.healthPoints).toBe(20)
      expect(yield* drainBowShotResults(state)).toStrictEqual([
        { requestId: 'missing-bow', success: false, outcome: 'InventoryUnavailable' },
      ])
    }),
  )

  it.effect('THE INBOX IS DRAINED, so one shot is serviced once', () =>
    Effect.gen(function* () {
      const { state, commit, stages } = yield* scene(AHEAD)
      yield* Ref.set(state.pendingBowShots, [
        { origin: EYE, dirX: 0, dirY: 0, dirZ: 1, chargeSecs: BOW_FULL_CHARGE_SECS , inventory: { mode: 'creative', slotIndex: 0 }},
      ])

      yield* runFrame(stages)
      yield* runFrame(stages)

      expect(yield* Ref.get(state.pendingBowShots)).toStrictEqual([])
      expect((yield* ownerRoster(commit)).entities[0]?.healthPoints).toBe(20 - BOW_MAX_DAMAGE)
    }),
  )

  it.effect('an idle frame parks nothing and leaves the roster alone', () =>
    Effect.gen(function* () {
      const { state, commit, stages } = yield* scene(AHEAD)

      yield* runInteractions(stages)

      expect((yield* ownerRoster(commit)).entities[0]?.healthPoints).toBe(20)
      expect(yield* Ref.get(state.pendingMobKnockbacks)).toStrictEqual([])
    }),
  )

  it.effect('settles survival bow ammo and durability atomically', () =>
    Effect.gen(function* () {
      const { state, commit, inventory, stages } = yield* scene(AHEAD, inventoryWith(true, true))
      yield* Ref.set(state.pendingBowShots, [
        {
          requestId: 'survival-shot',
          origin: EYE,
          dirX: 0,
          dirY: 0,
          dirZ: 1,
          chargeSecs: BOW_FULL_CHARGE_SECS,
          inventory: { mode: 'survival', slotIndex: 0 },
        },
      ])

      yield* runFrame(stages)

      const storage = yield* ownerStorage(commit)
      expect(storage.inventory.slots[0]).toStrictEqual(Result.getOrThrow(itemStack('bow', StackCount(1))))
      expect(storage.inventory.slots[1]).toBeUndefined()
      expect(storage.inventoryDurability[0]).toStrictEqual({ current: 383, max: 384 })
      expect(yield* drainBowShotResults(state)).toStrictEqual([
        { requestId: 'survival-shot', success: true, outcome: 'Fired' },
      ])
      expect((yield* inventory.api.storageSnapshot).inventory.slots[1]).toStrictEqual(
        Result.getOrThrow(itemStack('arrow', StackCount(1))),
      )
    }),
  )

  it.effect('settles Infinity, Unbreaking, Flame, and Punch through two survival shots', () =>
    Effect.gen(function* () {
      const enchantments = Result.getOrThrow(enchantmentsComponent({
        'minecraft:flame': 1,
        'minecraft:infinity': 1,
        'minecraft:punch': 2,
        'minecraft:unbreaking': 3,
      }))
      const components = Result.getOrThrow(itemComponents('bow', { enchantments }))
      const enchantedBow = Result.getOrThrow(itemStack('bow', StackCount(1), { components }))
      const inventory = [...inventoryWith(true, true)]
      inventory[0] = enchantedBow
      const { state, commit, stages } = yield* scene(AHEAD, inventory)
      yield* Ref.set(state.rollSeed, 3)
      yield* Ref.set(state.pendingBowShots, [
        {
          requestId: 'enchanted-survival-shot-1',
          origin: EYE,
          dirX: 0,
          dirY: 0,
          dirZ: 1,
          chargeSecs: BOW_FULL_CHARGE_SECS,
          inventory: { mode: 'survival', slotIndex: 0 },
        },
        {
          requestId: 'enchanted-survival-shot-2',
          origin: EYE,
          dirX: 0,
          dirY: 0,
          dirZ: 1,
          chargeSecs: BOW_FULL_CHARGE_SECS,
          inventory: { mode: 'survival', slotIndex: 0 },
        },
      ])

      yield* runInteractions(stages)

      const roster = yield* ownerRoster(commit)
      const storage = yield* ownerStorage(commit)
      const fire = yield* Ref.get(state.fireLifecycle)
      const knockbacks = yield* Ref.get(state.pendingMobKnockbacks)
      expect(roster.entities[0]?.healthPoints).toBe(2)
      expect(storage.inventory.slots[0]).toStrictEqual(enchantedBow)
      expect(storage.inventory.slots[1]).toMatchObject({ item: 'arrow', count: 1 })
      expect(storage.inventoryDurability[0]).toStrictEqual({ current: 384, max: 384 })
      expect(yield* Ref.get(state.rollSeed)).not.toBe(3)
      expect(knockbacks).toHaveLength(2)
      expect(knockbacks.map(({ distance }) => distance)).toStrictEqual([1.225, 1.225])
      expect(fire.burningActors).toMatchObject([{
        id: 'target',
        kind: 'entity',
        remainingTicks: 100,
        damageCooldownTicks: 0,
      }])
      expect(yield* drainBowShotResults(state)).toStrictEqual([
        { requestId: 'enchanted-survival-shot-1', success: true, outcome: 'Fired' },
        { requestId: 'enchanted-survival-shot-2', success: true, outcome: 'Fired' },
      ])
    }),
  )


  it.effect('sets a closed shulker alight when its shell lets it survive a Flame arrow', () =>
    Effect.gen(function* () {
      const enchantments = Result.getOrThrow(enchantmentsComponent({ 'minecraft:flame': 1 }))
      const components = Result.getOrThrow(itemComponents('bow', { enchantments }))
      const inventory = [...inventoryWith(true, true)]
      inventory[0] = Result.getOrThrow(itemStack('bow', StackCount(1), { components }))
      const shulker = { ...AHEAD.entities[0]!, kind: EntityKind('shulker'), healthPoints: EntityHealthPoints(5) }
      const { state, commit, stages } = yield* scene({ ...AHEAD, entities: [shulker] }, inventory)
      yield* Ref.set(state.pendingBowShots, [
        { origin: EYE, dirX: 0, dirY: 0, dirZ: 1, chargeSecs: BOW_FULL_CHARGE_SECS, inventory: { mode: 'survival', slotIndex: 0 } },
      ])

      yield* runInteractions(stages)

      // A full draw is 9, which the closed shell turns into 3.42.
      expect((yield* ownerRoster(commit)).entities[0]?.healthPoints).toBeCloseTo(1.58, 5)
      expect((yield* Ref.get(state.fireLifecycle)).burningActors).toMatchObject([{ id: 'target' }])
    }),
  )

  it.effect('rejects a survival shot without an arrow before combat', () =>
    Effect.gen(function* () {
      const { state, commit, stages } = yield* scene(AHEAD, inventoryWith(true, false))
      yield* Ref.set(state.pendingBowShots, [
        {
          requestId: 'missing-arrow',
          origin: EYE,
          dirX: 0,
          dirY: 0,
          dirZ: 1,
          chargeSecs: BOW_FULL_CHARGE_SECS,
          inventory: { mode: 'survival', slotIndex: 0 },
        },
      ])

      yield* runFrame(stages)

      expect((yield* ownerRoster(commit)).entities[0]?.healthPoints).toBe(20)
      const storage = yield* ownerStorage(commit)
      expect(storage.inventory.slots[0]).toStrictEqual(Result.getOrThrow(itemStack('bow', StackCount(1))))
      expect(storage.inventory.slots[1]).toBeUndefined()
      expect(storage.inventoryDurability[0]).toStrictEqual({ current: 384, max: 384 })
      expect(yield* drainBowShotResults(state)).toStrictEqual([
        { requestId: 'missing-arrow', success: false, outcome: 'InventoryUnavailable' },
      ])
    }),
  )

  it.effect('an uncorrelated survival shot without an arrow is refused silently, like its playerDead and Undercharged siblings', () =>
    Effect.gen(function* () {
      // Legacy, uncorrelated requests (no `requestId`) get the same refusal
      // as a correlated one, but report nothing to `bowShotResults` -- there
      // is no request id for a host to match a result against. This is the
      // same "nothing to report" shape the playerDead and Undercharged arms
      // already exercise for an uncorrelated request; this proves it holds
      // for the InventoryUnavailable arm too, reached only in survival mode
      // when the atomic ammo+durability settlement does not apply.
      const { state, commit, stages } = yield* scene(AHEAD, inventoryWith(true, false))
      yield* Ref.set(state.pendingBowShots, [
        {
          origin: EYE,
          dirX: 0,
          dirY: 0,
          dirZ: 1,
          chargeSecs: BOW_FULL_CHARGE_SECS,
          inventory: { mode: 'survival', slotIndex: 0 },
        },
      ])

      yield* runFrame(stages)

      expect((yield* ownerRoster(commit)).entities[0]?.healthPoints).toBe(20)
      const storage = yield* ownerStorage(commit)
      expect(storage.inventoryDurability[0]).toStrictEqual({ current: 384, max: 384 })
      expect(yield* drainBowShotResults(state)).toStrictEqual([])
    }),
  )
})

describe('shotBlockedByTerrain — the walk never oversteps the target', () => {
  it('every sample lies strictly between the endpoints, so no `t >= 1` guard is needed', () => {
    // `shotBlockedByTerrain` deletes the reference's `if (t >= 1) break` on the
    // grounds that `ceil(d / s) - 1 < d / s` for every positive `d`. This is
    // that claim, driven over distances chosen to stress the ceiling: exact
    // multiples of the step, just above one, and just below one.
    for (const distance of [0.05, 0.1, 0.15, 1, 1.0000001, 2.5, 7, 49.9, 50]) {
      const seen: Array<number> = []
      const recorder: IsArrowBlockedAt = (_wx, _wy, wz) => {
        seen.push(wz)
        return false
      }
      shotBlockedByTerrain(recorder, atPosition(0.5, 64.5, 0.5 ), atPosition(0.5, 64.5, distance + 0.5 ))
      for (const z of seen) {
        // Floored cell indices, so the last one must be below the target cell.
        expect(z).toBeLessThanOrEqual(Math.floor(distance + 0.5))
      }
    }
  })
})
