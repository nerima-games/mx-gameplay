import { describe, expect, it } from '@effect/vitest'
import * as FastCheck from 'fast-check'
import { Result } from 'effect'
import {
  applyDamage as applyDamageResult,
  deathMessage as deathMessageResult,
  MAX_HEALTH_POINTS,
  type DeathCause,
  type Vitals,
} from '../../src/domain/death-cause'
import { applyArmorToDamage } from '../../src/domain/combat/armor'
import { resolveFallDamage as resolveFallDamageResult } from '../../src/domain/fall-damage'
import {
  INITIAL_ENVIRONMENTAL_CONTACT_DAMAGE_STATE,
  resolveEnvironmentalContactDamage as resolveEnvironmentalContactDamageResult,
  type EnvironmentalContact,
} from '../../src/domain/environmental-contact-damage'

const deathCauses: ReadonlyArray<DeathCause> = [
  'fall',
  'lava',
  'cactus',
  'in_fire',
  'on_fire',
  'drowning',
  'suffocation',
  'starvation',
  'mob',
  'projectile',
  'explosion',
  'void',
  'ender_pearl',
  'poison',
  'wither',
  'generic',
]

const validContacts: ReadonlyArray<EnvironmentalContact> = [
  { block: 'cactus', contactDamage: 1 },
  { block: 'lava', contactDamage: 4 },
]

const applyDamage = (...args: Parameters<typeof applyDamageResult>) => Result.getOrThrow(applyDamageResult(...args))
const resolveEnvironmentalContactDamage = (
  ...args: Parameters<typeof resolveEnvironmentalContactDamageResult>
) => Result.getOrThrow(resolveEnvironmentalContactDamageResult(...args))

describe('player damage properties', () => {
  it('keeps the fall threshold and whole-point damage boundary', () => {
    // Fails if damage begins at the threshold, fractional falls round down, or the fall cause is lost.
    FastCheck.assert(
      FastCheck.property(FastCheck.integer({ min: 0, max: 4000 }), (quarterSteps) => {
        const fallDistance = quarterSteps / 4
        const result = resolveFallDamageResult(fallDistance)
        if (Result.isFailure(result)) return false
        const damage = result.success
        const threshold = resolveFallDamageResult(3)

        return Result.isSuccess(threshold) && threshold.success === undefined && (fallDistance <= 3
          ? damage === undefined
          : damage !== undefined &&
            damage.cause === 'fall' &&
            Number.isInteger(damage.amount) &&
            damage.amount >= fallDistance - 3 &&
            damage.amount < fallDistance - 2)
      }),
    )
  })

  it('returns typed failures across invalid numeric inputs for damage boundaries', () => {
    const anyNumber = FastCheck.double({ noNaN: false, noDefaultInfinity: false })
    FastCheck.assert(FastCheck.property(anyNumber, (fallDistance) => {
      const result = resolveFallDamageResult(fallDistance)
      return Result.isFailure(result) === (!Number.isFinite(fallDistance) || fallDistance < 0)
    }))
    FastCheck.assert(FastCheck.property(anyNumber, (amount) => {
      const result = applyDamageResult({ healthPoints: 20, lastDeathCause: undefined }, { amount, cause: 'fall' })
      return Result.isFailure(result) === (!Number.isFinite(amount) || amount < 0)
    }))
    FastCheck.assert(FastCheck.property(anyNumber, (healthPoints) => {
      const result = deathMessageResult({ healthPoints, lastDeathCause: undefined })
      return Result.isFailure(result) === (
        !Number.isFinite(healthPoints) || healthPoints < 0 || healthPoints > MAX_HEALTH_POINTS || healthPoints === 0
      )
    }))
    for (const healthPoints of [
      -Number.MIN_VALUE,
      0,
      Number.MIN_VALUE,
      MAX_HEALTH_POINTS,
      MAX_HEALTH_POINTS + Number.EPSILON * MAX_HEALTH_POINTS,
    ]) {
      const result = deathMessageResult({ healthPoints, lastDeathCause: undefined })
      expect(Result.isFailure(result)).toBe(
        healthPoints < 0 || healthPoints === 0 || healthPoints > MAX_HEALTH_POINTS,
      )
    }
    FastCheck.assert(FastCheck.property(anyNumber, (simulationElapsedSecs) => {
      const result = resolveEnvironmentalContactDamageResult(
        INITIAL_ENVIRONMENTAL_CONTACT_DAMAGE_STATE,
        validContacts,
        simulationElapsedSecs,
      )
      return Result.isFailure(result) === (!Number.isFinite(simulationElapsedSecs) || simulationElapsedSecs < 0)
    }))
  })

  it('caps armor mitigation at eighty percent without increasing damage', () => {
    // Fails if armor is ignored, increases damage, or reduces a hit by more than eighty percent.
    FastCheck.assert(
      FastCheck.property(
        FastCheck.integer({ min: 1, max: 200 }),
        FastCheck.integer({ min: 0, max: 80 }),
        FastCheck.integer({ min: 0, max: 80 }),
        (amount, armorPoints, toughness) => {
          const damage = { amount, cause: 'mob' as const }
          const mitigated = applyArmorToDamage(damage, armorPoints, toughness)

          return mitigated.cause === damage.cause &&
            mitigated.amount <= amount &&
            mitigated.amount / amount >= 0.2 - Number.EPSILON &&
            (armorPoints === 0 || mitigated.amount < amount)
        },
      ),
    )
  })

  it('records only the cause that reduces health to zero and preserves it afterward', () => {
    // Fails if a nonlethal hit records a cause, a fatal hit loses it, or a later hit rewrites it.
    FastCheck.assert(
      FastCheck.property(
        FastCheck.integer({ min: 1, max: 20 }),
        FastCheck.integer({ min: 0, max: deathCauses.length - 1 }),
        FastCheck.integer({ min: 0, max: deathCauses.length - 1 }),
        (startingHealth, lethalIndex, laterIndex) => {
          const lethalCause = deathCauses[lethalIndex]
          const laterCause = deathCauses[laterIndex]
          if (lethalCause === undefined || laterCause === undefined) return false

          const alive: Vitals = { healthPoints: startingHealth, lastDeathCause: undefined }
          const nonlethal = applyDamage(alive, {
            amount: startingHealth - 1,
            cause: 'lava',
          })
          const dead = applyDamage(nonlethal, {
            amount: nonlethal.healthPoints,
            cause: lethalCause,
          })
          const afterCorpseHit = applyDamage(dead, { amount: 1, cause: laterCause })

          return nonlethal.healthPoints > 0 &&
            nonlethal.lastDeathCause === undefined &&
            dead.healthPoints === 0 &&
            dead.lastDeathCause === lethalCause &&
            afterCorpseHit.healthPoints === dead.healthPoints &&
            afterCorpseHit.lastDeathCause === dead.lastDeathCause
        },
      ),
    )
  })

  it('emits one damage using the strongest valid contacted block', () => {
    // Fails if overlapping damaging cells stack hits or a weaker cell wins over the stronger one.
    FastCheck.assert(
      FastCheck.property(
        FastCheck.array(FastCheck.constantFrom(...validContacts), { minLength: 1, maxLength: 12 }),
        (contacts) => {
          const strongestDamage = Math.max(...contacts.map((contact) => contact.contactDamage))
          const expectedBlock =
            contacts.find(
              (contact) => contact.contactDamage === strongestDamage && contact.block === 'lava',
            )?.block ??
            contacts.find((contact) => contact.contactDamage === strongestDamage)?.block
          if (expectedBlock === undefined) return false

          const result = resolveEnvironmentalContactDamage(
            INITIAL_ENVIRONMENTAL_CONTACT_DAMAGE_STATE,
            contacts,
            0,
          )
          const [damage] = result.damages

          return result.damages.length === 1 &&
            damage?.amount === strongestDamage &&
            damage.cause === expectedBlock
        },
      ),
    )
  })
})
