import { describe, expect, it } from '@effect/vitest'
import { Effect, Result, Schema } from 'effect'
import * as FastCheck from 'fast-check'
import { DeltaTimeSecs } from '@nerima-games/mc-kernel'
import { EnchantmentLevel } from '@nerima-games/mc-kernel/domain/quantities'
import type { EnchantmentSource } from '../src/domain/enchantment'
import {
  advancePlayerSwimming,
  applyPlayerSwimming,
  DROWNING_DAMAGE_INTERVAL_SECS,
  DROWNING_DAMAGE_POINTS,
  initialPlayerSwimmingState,
  MAX_SWIMMING_OXYGEN_SECS,
  SWIMMING_BUOYANCY_BLOCKS_PER_S2,
  SWIMMING_DRAG_PER_SECOND,
  SWIMMING_HORIZONTAL_ACCELERATION_BLOCKS_PER_S2,
  SWIMMING_OXYGEN_RECOVERY_PER_SEC,
  SWIMMING_VERTICAL_ACCELERATION_BLOCKS_PER_S2,
  type AdvancePlayerSwimmingInput,
  type PlayerSwimmingInput,
} from '../src/domain/player-swimming'

const advanceInput = (
  overrides: Partial<AdvancePlayerSwimmingInput> = {},
): AdvancePlayerSwimmingInput => ({
  feetInWater: true,
  eyesInWater: true,
  dead: false,
  horizontalInput: { x: 0, z: 0 },
  verticalInput: 0,
  deltaSecs: 1,
  ...overrides,
})

const respirationSource = (level: number): EnchantmentSource =>
  [{ id: 'respiration', level: EnchantmentLevel(level) }]

const input = (overrides: Partial<PlayerSwimmingInput> = {}): PlayerSwimmingInput => ({
  velocity: { x: 0, y: 0, z: 0 },
  verticalInput: 0,
  horizontalInput: { x: 0, z: 0 },
  isInWater: true,
  deltaSeconds: 0.1,
  ...overrides,
})

const NonNegativeFiniteSchema = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))

describe('player swimming', () => {
  it.effect('increases horizontal swimming speed at each Depth Strider level up to walking speed', () =>
    Effect.sync(() => {
      const speeds = [0, 1, 2, 3, 5].map((level) => {
        const depthStrider: EnchantmentSource = level === 0 ? [] : [{ id: 'depth_strider', level: EnchantmentLevel(level) }]
        let velocity = { x: 0, y: 0, z: 0 }
        for (let tick = 0; tick < 300; tick += 1) {
          velocity = applyPlayerSwimming(input({ velocity, horizontalInput: { x: 1, z: 0 }, deltaSeconds: 0.05, depthStrider }))
        }
        expect(velocity.z).toBe(0)
        return velocity.x
      })
      expect(speeds[0]).toBeCloseTo(2.15, 9)
      expect(speeds[1]).toBeCloseTo(2.8666666666666667, 9)
      expect(speeds[2]).toBeCloseTo(3.5833333333333335, 9)
      expect(speeds[3]).toBeCloseTo(4.3, 9)
      expect(speeds[4]).toBeCloseTo(4.3, 9)
      expect(speeds[0]!).toBeLessThan(speeds[1]!)
      expect(speeds[1]!).toBeLessThan(speeds[2]!)
      expect(speeds[2]!).toBeLessThan(speeds[3]!)
    }),
  )

  it.effect('leaves velocity unchanged outside water', () =>
    Effect.sync(() => {
      const velocity = { x: Number.NaN, y: -2, z: 3 }
      expect(applyPlayerSwimming(input({ velocity, isInWater: false }))).toBe(velocity)
    }),
  )

  it.effect('combines buoyancy, controls, and drag in water', () =>
    Effect.sync(() => {
      const deltaSeconds = 0.1
      const drag = 1 - SWIMMING_DRAG_PER_SECOND * deltaSeconds
      const result = applyPlayerSwimming(
        input({
          velocity: { x: 1, y: -1, z: 0 },
          verticalInput: 1,
          horizontalInput: { x: -1, z: 0.5 },
          deltaSeconds,
        }),
      )

      expect(result.x).toBeCloseTo(
        (1 - SWIMMING_HORIZONTAL_ACCELERATION_BLOCKS_PER_S2 * deltaSeconds) * drag,
        9,
      )
      expect(result.y).toBeCloseTo(
        (-1 +
          (SWIMMING_BUOYANCY_BLOCKS_PER_S2 + SWIMMING_VERTICAL_ACCELERATION_BLOCKS_PER_S2) *
            deltaSeconds) *
          drag,
        9,
      )
      expect(result.z).toBeCloseTo(
        0.5 * SWIMMING_HORIZONTAL_ACCELERATION_BLOCKS_PER_S2 * deltaSeconds * drag,
        9,
      )
    }),
  )

  it.effect('clamps controls and safely handles invalid numeric inputs', () =>
    Effect.sync(() => {
      const invalidDelta = applyPlayerSwimming(
        input({
          velocity: { x: Number.NaN, y: Number.POSITIVE_INFINITY, z: 2 },
          verticalInput: Number.NaN,
          horizontalInput: { x: Number.POSITIVE_INFINITY, z: -20 },
          deltaSeconds: Number.NaN,
        }),
      )
      expect(invalidDelta).toEqual({ x: 0, y: 0, z: 2 })

      const negativeDelta = applyPlayerSwimming(input({ velocity: { x: 1, y: 2, z: 3 }, deltaSeconds: -1 }))
      expect(negativeDelta).toEqual({ x: 1, y: 2, z: 3 })

      const clamped = applyPlayerSwimming(
        input({ verticalInput: 20, horizontalInput: { x: -20, z: 20 } }),
      )
      expect(Object.values(clamped).every(Number.isFinite)).toBe(true)
      expect(clamped.x).toBeCloseTo(-SWIMMING_HORIZONTAL_ACCELERATION_BLOCKS_PER_S2 * 0.1 * 0.8, 9)
      expect(clamped.z).toBeCloseTo(SWIMMING_HORIZONTAL_ACCELERATION_BLOCKS_PER_S2 * 0.1 * 0.8, 9)
    }),
  )
})

describe('advancePlayerSwimming: oxygen and drowning boundaries', () => {
  it.effect('feet-only submersion is active but not fully submerged, and does not drain oxygen', () =>
    Effect.sync(() => {
      const { state } = advancePlayerSwimming(
        initialPlayerSwimmingState(),
        advanceInput({ feetInWater: true, eyesInWater: false }),
      )
      expect(state.active).toBe(true)
      expect(state.fullySubmerged).toBe(false)
      expect(state.oxygenSecs).toBe(MAX_SWIMMING_OXYGEN_SECS)
    }),
  )

  it.effect('fully submerged drains oxygen, clamped at zero rather than going negative', () =>
    Effect.sync(() => {
      const almostOut = advancePlayerSwimming(
        initialPlayerSwimmingState(),
        advanceInput({ deltaSecs: MAX_SWIMMING_OXYGEN_SECS - 0.5 }),
      ).state
      expect(almostOut.oxygenSecs).toBe(0.5)
      expect(almostOut.drowningElapsedSecs).toBe(0)

      // A short frame that reaches exactly zero: the frame's own duration
      // (0.5s) is below the damage interval, so reaching zero costs no
      // damage BY ITSELF — it is time spent AT zero that does, pinned by the
      // interval-boundary test below.
      const atZero = advancePlayerSwimming(almostOut, advanceInput({ deltaSecs: 0.5 }))
      expect(atZero.state.oxygenSecs).toBe(0)
      expect(atZero.drowningDamagePoints).toBe(0)

      // A further second past zero: 0 - 1 clamps to 0, not -1.
      const pastZero = advancePlayerSwimming(atZero.state, advanceInput({ deltaSecs: 1 }))
      expect(pastZero.state.oxygenSecs).toBe(0)
    }),
  )

  it.effect('drowning damage begins exactly on the interval boundary, not before', () =>
    Effect.sync(() => {
      const outOfOxygen = advancePlayerSwimming(
        initialPlayerSwimmingState(),
        advanceInput({ deltaSecs: MAX_SWIMMING_OXYGEN_SECS }),
      ).state
      expect(outOfOxygen.oxygenSecs).toBe(0)

      // One tick short of the interval: no damage yet.
      const justShort = advancePlayerSwimming(
        outOfOxygen,
        advanceInput({ deltaSecs: DROWNING_DAMAGE_INTERVAL_SECS - 0.01 }),
      )
      expect(justShort.drowningDamagePoints).toBe(0)

      // Exactly on the interval: one tick of damage, and the elapsed clock
      // resets rather than accumulating past the tick it just paid for.
      const onBoundary = advancePlayerSwimming(justShort.state, advanceInput({ deltaSecs: 0.01 }))
      expect(onBoundary.drowningDamagePoints).toBe(DROWNING_DAMAGE_POINTS)
      expect(onBoundary.state.drowningElapsedSecs).toBeCloseTo(0, 9)
    }),
  )

  it.effect('a single long frame past several intervals pays every tick it crossed, once', () =>
    Effect.sync(() => {
      const outOfOxygen = advancePlayerSwimming(
        initialPlayerSwimmingState(),
        advanceInput({ deltaSecs: MAX_SWIMMING_OXYGEN_SECS }),
      ).state

      // 2.5 intervals in one frame: 2 whole ticks of damage, 0.5s carried over.
      const longFrame = advancePlayerSwimming(
        outOfOxygen,
        advanceInput({ deltaSecs: DROWNING_DAMAGE_INTERVAL_SECS * 2.5 }),
      )
      expect(longFrame.drowningDamagePoints).toBe(DROWNING_DAMAGE_POINTS * 2)
      expect(longFrame.state.drowningElapsedSecs).toBeCloseTo(DROWNING_DAMAGE_INTERVAL_SECS * 0.5, 9)
    }),
  )

  it.effect('surfacing recovers oxygen and clears the drowning clock immediately', () =>
    Effect.sync(() => {
      const drowning = advancePlayerSwimming(
        initialPlayerSwimmingState(),
        advanceInput({ deltaSecs: MAX_SWIMMING_OXYGEN_SECS + DROWNING_DAMAGE_INTERVAL_SECS * 0.5 }),
      ).state
      expect(drowning.oxygenSecs).toBe(0)
      expect(drowning.drowningElapsedSecs).toBeGreaterThan(0)

      const surfaced = advancePlayerSwimming(
        drowning,
        advanceInput({ feetInWater: false, eyesInWater: false, deltaSecs: 1 }),
      )
      expect(surfaced.state.active).toBe(false)
      expect(surfaced.state.oxygenSecs).toBe(Math.min(MAX_SWIMMING_OXYGEN_SECS, SWIMMING_OXYGEN_RECOVERY_PER_SEC))
      expect(surfaced.state.drowningElapsedSecs).toBe(0)
      expect(surfaced.drowningDamagePoints).toBe(0)
      expect(surfaced.state.velocity).toStrictEqual({ x: 0, y: 0, z: 0 })
    }),
  )

  it.effect('respiration does not slow the submerged oxygen drain', () =>
    Effect.sync(() => {
      const deltaSecs = 6
      const withoutRespiration = advancePlayerSwimming(
        initialPlayerSwimmingState(),
        advanceInput({ deltaSecs }),
      ).state
      const withRespiration = advancePlayerSwimming(
        initialPlayerSwimmingState(),
        advanceInput({ deltaSecs, respiration: respirationSource(3) }),
      ).state

      expect(withRespiration.oxygenSecs).toBeCloseTo(withoutRespiration.oxygenSecs, 9)
      expect(withRespiration.oxygenSecs).toBeCloseTo(MAX_SWIMMING_OXYGEN_SECS - deltaSecs, 9)
    }),
  )

  it.effect('respiration extends the recovery ceiling beyond the base maximum', () =>
    Effect.sync(() => {
      const level = 3
      const ceiling = MAX_SWIMMING_OXYGEN_SECS + (300 * level) / 20
      const recovered = advancePlayerSwimming(
        initialPlayerSwimmingState(),
        advanceInput({
          feetInWater: false,
          eyesInWater: false,
          deltaSecs: 30,
          respiration: respirationSource(level),
        }),
      )

      expect(ceiling).toBeGreaterThan(MAX_SWIMMING_OXYGEN_SECS)
      expect(recovered.state.oxygenSecs).toBe(ceiling)
    }),
  )

  it.effect('surfacing never shrinks oxygen below its current value when the ceiling drops', () =>
    Effect.sync(() => {
      const start = { ...initialPlayerSwimmingState(), oxygenSecs: 60 }

      const unequipped = advancePlayerSwimming(
        start,
        advanceInput({ feetInWater: false, eyesInWater: false, deltaSecs: 0 }),
      )
      expect(unequipped.state.oxygenSecs).toBe(60)

      const lowered = advancePlayerSwimming(
        start,
        advanceInput({
          feetInWater: false,
          eyesInWater: false,
          deltaSecs: 0,
          respiration: respirationSource(1),
        }),
      )
      expect(lowered.state.oxygenSecs).toBe(60)
    }),
  )

  it.effect('a non-finite or negative delta is treated as no time passing at all', () =>
    Effect.sync(() => {
      const start = initialPlayerSwimmingState()
      for (const deltaSecs of [Number.NaN, -1, Number.NEGATIVE_INFINITY]) {
        const result = advancePlayerSwimming(start, advanceInput({ deltaSecs }))
        expect(result.state.oxygenSecs).toBe(MAX_SWIMMING_OXYGEN_SECS)
        expect(result.drowningDamagePoints).toBe(0)
      }
    }),
  )

  it.effect('resets a non-finite saved drowning clock before counting a full interval', () =>
    Effect.sync(() => {
      const corruptedState = {
        ...initialPlayerSwimmingState(),
        oxygenSecs: 0,
        drowningElapsedSecs: Number.NaN,
      }

      const result = advancePlayerSwimming(corruptedState, advanceInput({ deltaSecs: DROWNING_DAMAGE_INTERVAL_SECS }))

      expect(result.drowningDamagePoints).toBe(DROWNING_DAMAGE_POINTS)
      expect(result.state.drowningElapsedSecs).toBe(0)
    }),
  )

  it.effect('dying mid-drown resets to the initial state rather than leaving stale oxygen debt', () =>
    Effect.sync(() => {
      const drowning = advancePlayerSwimming(
        initialPlayerSwimmingState(),
        advanceInput({ deltaSecs: MAX_SWIMMING_OXYGEN_SECS + DROWNING_DAMAGE_INTERVAL_SECS }),
      ).state

      const afterDeath = advancePlayerSwimming(drowning, advanceInput({ dead: true }))
      expect(afterDeath).toStrictEqual({
        state: initialPlayerSwimmingState(),
        drowningDamagePoints: 0,
      })
    }),
  )

  it.effect('property: valid branded deltas give finite non-negative drowning damage', () =>
    Effect.sync(() => {
      const deltas = FastCheck.oneof(
        FastCheck.double({ min: -Number.MAX_VALUE, max: Number.MAX_VALUE }),
        FastCheck.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
      )

      const check = (rawDelta: number): boolean => {
        const delta = DeltaTimeSecs.result(rawDelta)
        if (Result.isFailure(delta)) return delta.failure._tag === 'BrandError'

        const outcome = advancePlayerSwimming(
          initialPlayerSwimmingState(),
          advanceInput({ deltaSecs: delta.success }),
        )
        const decodedDamage = Schema.decodeUnknownResult(NonNegativeFiniteSchema)(
          outcome.drowningDamagePoints,
        )

        return Result.isSuccess(decodedDamage) &&
          Number.isFinite(outcome.state.oxygenSecs) &&
          outcome.state.oxygenSecs >= 0 &&
          Number.isFinite(outcome.state.drowningElapsedSecs) &&
          outcome.state.drowningElapsedSecs >= 0
      }

      FastCheck.assert(FastCheck.property(deltas, check), { numRuns: 100 })
      FastCheck.assert(FastCheck.property(FastCheck.constant(Number.MAX_VALUE), check), { numRuns: 1 })
    }),
  )
})
