import { describe, expect, it } from 'vitest'
import * as enchantmentModule from '../src/domain/enchantment'
import {
  ENCHANTMENT_EFFECTS,
  EFFECT_BEARING_ENCHANTMENT_THRESHOLD,
  effectBearingEnchantments,
  measureEnchantments,
} from '../scripts/status/enchantment-effects'

describe('ENCHANTMENT_EFFECTS table', () => {
  it('names only IDs of the kernel enchantment vocabulary', () => {
    const vocabulary = new Set<string>(enchantmentModule.ENCHANTMENT_IDS)
    const unknown = ENCHANTMENT_EFFECTS.filter(({ id }) => !vocabulary.has(id))
    expect(unknown).toEqual([])
  })

  it('names only functions that src/domain/enchantment.ts exports', () => {
    const missing = ENCHANTMENT_EFFECTS.filter(
      ({ effect }) => typeof Reflect.get(enchantmentModule, effect) !== 'function',
    )
    expect(missing).toEqual([])
  })

  it('lists each enchantment once', () => {
    const ids = ENCHANTMENT_EFFECTS.map(({ id }) => id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('reaches the DoD-2 threshold against the real module', () => {
    const counted = effectBearingEnchantments(
      ENCHANTMENT_EFFECTS,
      enchantmentModule.ENCHANTMENT_IDS,
      enchantmentModule,
    )
    expect(counted).toHaveLength(ENCHANTMENT_EFFECTS.length)
    expect(counted.length).toBeGreaterThanOrEqual(EFFECT_BEARING_ENCHANTMENT_THRESHOLD)
  })
})

describe('effectBearingEnchantments', () => {
  const rows = [
    { id: 'sharpness', effect: 'melee' },
    { id: 'smite', effect: 'melee' },
    { id: 'not_in_vocabulary', effect: 'melee' },
    { id: 'power', effect: 'missingFunction' },
    { id: 'lure', effect: 'notAFunction' },
  ]
  const vocabulary = ['sharpness', 'smite', 'power', 'lure', 'unlisted']

  it('counts a row only when its ID is in the vocabulary and its function exists', () => {
    expect(effectBearingEnchantments(rows, vocabulary, { melee: () => 0, notAFunction: 1 })).toEqual(['sharpness', 'smite'])
  })

  it('counts an ID once even when it is listed twice', () => {
    const doubled = [{ id: 'sharpness', effect: 'melee' }, { id: 'sharpness', effect: 'melee' }]
    expect(effectBearingEnchantments(doubled, vocabulary, { melee: () => 0 })).toEqual(['sharpness'])
  })

  it('does not count an ID the table leaves out', () => {
    expect(effectBearingEnchantments([], vocabulary, { melee: () => 0 })).toEqual([])
  })
})

describe('measureEnchantments', () => {
  const measuredAt = '2026-12-11T00:00:00.000Z'

  it('passes at the threshold and fails one below it', () => {
    expect(measureEnchantments(EFFECT_BEARING_ENCHANTMENT_THRESHOLD, measuredAt).verdict).toBe('pass')
    expect(measureEnchantments(EFFECT_BEARING_ENCHANTMENT_THRESHOLD - 1, measuredAt).verdict).toBe('fail')
  })

  it('writes the status/v1 fields and says the comparison is a count only', () => {
    const check = measureEnchantments(32, measuredAt)
    expect(check).toMatchObject({
      id: 'content/enchantments',
      group: 'content',
      owner: 'mx-gameplay',
      value: 32,
      threshold: '≥24',
      unit: 'enchantments',
      evidence: [],
      testRef: { file: 'test/status-enchantment-effects.test.ts' },
      measuredAt,
    })
    expect(check.title).toContain('件数のみ、ID の一覧との照合なし')
    expect(check.reason).toContain('件数のみ（ID の一覧との照合なし）')
  })
})
