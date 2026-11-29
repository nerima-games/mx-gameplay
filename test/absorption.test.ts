import { describe, expect, it } from '@effect/vitest'
import { DeltaTimeSecs } from '@nerima-games/mc-kernel'
import { Result } from 'effect'
import {
  absorbStatusEffectDamage,
  applyStatusEffect,
  copyStatusEffectState,
  isValidStatusEffectState,
  emptyStatusEffectState,
  statusEffectModifiers,
  tickStatusEffects,
} from '../src/domain/status-effect'

describe('absorption damage', () => {
  it.each([
    { damage: 2, pool: 2, healthDamage: 0 },
    { damage: 4, pool: 0, healthDamage: 0 },
    { damage: 6, pool: 0, healthDamage: 2 },
  ])('uses absorption before health for $damage damage', ({ damage, pool, healthDamage }) => {
    const applied = Result.getOrThrow(applyStatusEffect(emptyStatusEffectState(), {
      type: 'absorption', durationSecs: 10, amplifier: 0,
    }))
    const result = absorbStatusEffectDamage(applied.state, damage)
    expect(statusEffectModifiers(result.state).absorptionHealthPoints).toBe(pool)
    expect(result.damage).toBe(healthDamage)
    expect(result.state.effects.map(({ type }) => type)).toContain('absorption')
  })

  it('keeps the effect at zero and passes the next hit through', () => {
    const applied = Result.getOrThrow(applyStatusEffect(emptyStatusEffectState(), {
      type: 'absorption', durationSecs: 10, amplifier: 1,
    }))
    const depleted = absorbStatusEffectDamage(applied.state, 8)
    const next = absorbStatusEffectDamage(depleted.state, 3)
    expect(next.damage).toBe(3)
    expect(statusEffectModifiers(next.state).absorptionHealthPoints).toBe(0)
    expect(next.state.effects).toHaveLength(1)
  })

  it('refills to the applied level without discarding a larger remaining pool', () => {
    const first = Result.getOrThrow(applyStatusEffect(emptyStatusEffectState(), {
      type: 'absorption', durationSecs: 10, amplifier: 1,
    })).state
    const depleted = absorbStatusEffectDamage(first, 5.5).state
    const renewed = Result.getOrThrow(applyStatusEffect(depleted, {
      type: 'absorption', durationSecs: 10, amplifier: 0,
    })).state
    expect(statusEffectModifiers(renewed).absorptionHealthPoints).toBe(4)
    const stronger = Result.getOrThrow(applyStatusEffect(renewed, {
      type: 'absorption', durationSecs: 10, amplifier: 1,
    })).state
    expect(statusEffectModifiers(stronger).absorptionHealthPoints).toBe(8)
  })

  it('treats a legacy snapshot without a pool as its full active capacity', () => {
    const current = Result.getOrThrow(applyStatusEffect(emptyStatusEffectState(), {
      type: 'absorption', durationSecs: 10, amplifier: 1,
    })).state
    const legacy = { effects: current.effects }
    const reapplied = Result.getOrThrow(applyStatusEffect(legacy, {
      type: 'absorption', durationSecs: 10, amplifier: 0,
    })).state
    expect(statusEffectModifiers(reapplied).absorptionHealthPoints).toBe(8)
  })

  it('validates and preserves the pool when another effect is removed', () => {
    const absorption = Result.getOrThrow(applyStatusEffect(emptyStatusEffectState(), {
      type: 'absorption', durationSecs: 10, amplifier: 1,
    })).state
    const legacy = { effects: absorption.effects }
    const hit = absorbStatusEffectDamage(Result.getOrThrow(applyStatusEffect(legacy, {
      type: 'speed', durationSecs: 10,
    })).state, 3)
    expect(hit.damage).toBe(0)
    expect(hit.state.absorptionHealthPoints).toBe(5)
    expect(copyStatusEffectState(hit.state).absorptionHealthPoints).toBe(5)
    const removed = Result.getOrThrow(applyStatusEffect(hit.state, { type: 'speed', durationSecs: 0 })).state
    expect(removed.absorptionHealthPoints).toBe(5)
    expect(isValidStatusEffectState({ effects: [], absorptionHealthPoints: 1 })).toBe(false)
    expect(isValidStatusEffectState({ effects: [], absorptionHealthPoints: 0 })).toBe(true)
    expect(isValidStatusEffectState({ effects: [{}], absorptionHealthPoints: 1 })).toBe(false)
  })

  it('clears remaining absorption when the effect expires', () => {
    const applied = Result.getOrThrow(applyStatusEffect(emptyStatusEffectState(), {
      type: 'absorption', durationSecs: 1, amplifier: 0,
    }))
    const expired = Result.getOrThrow(tickStatusEffects(applied.state, DeltaTimeSecs(1)))
    expect(expired.state.effects).toEqual([])
    expect(expired.modifiers.absorptionHealthPoints).toBe(0)
    expect(absorbStatusEffectDamage(expired.state, 2).damage).toBe(2)
  })
})
