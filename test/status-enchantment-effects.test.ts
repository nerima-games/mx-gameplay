import { describe, expect, it } from 'vitest'
import * as enchantmentModule from '../src/domain/enchantment'
import {
  ENCHANTMENT_EFFECTS,
  EFFECT_BEARING_ENCHANTMENT_THRESHOLD,
  EFFECT_INPUTS,
  effectBearingEnchantments,
  effectChangesResult,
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

  it('has an input builder for every function it names and none for others', () => {
    const named = new Set(ENCHANTMENT_EFFECTS.map(({ effect }) => effect))
    expect(Object.keys(EFFECT_INPUTS).sort()).toEqual([...named].sort())
  })

  it.each(ENCHANTMENT_EFFECTS)('$id changes the result of $effect when applied', (row) => {
    expect(effectChangesResult(row, enchantmentModule)).toBe(true)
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
    { id: 'looting', effect: 'ignoresEnchantment' },
    { id: 'knockback', effect: 'noInputBuilder' },
  ]
  const vocabulary = ['sharpness', 'smite', 'power', 'lure', 'looting', 'knockback', 'unlisted']
  const levelOf = (applied: ReadonlyArray<{ readonly id: string; readonly level: number }>, id: string) =>
    applied.find((entry) => entry.id === id)?.level ?? 0
  const fakeModule = {
    melee: (applied: ReadonlyArray<{ readonly id: string; readonly level: number }>) => 10 + levelOf(applied, 'sharpness'),
    notAFunction: 1,
    ignoresEnchantment: () => 0,
    noInputBuilder: () => 1,
  }
  const inputs = {
    melee: (_id: string, applied: ReadonlyArray<unknown>) => [applied],
    ignoresEnchantment: (_id: string, applied: ReadonlyArray<unknown>) => [applied],
  }

  it('counts a row only when its ID is in the vocabulary and its function reacts to it', () => {
    expect(effectBearingEnchantments(rows, vocabulary, fakeModule, inputs)).toEqual(['sharpness'])
  })

  it('does not count a row whose function ignores the enchantment', () => {
    const sharpnessRow = { id: 'sharpness', effect: 'melee' }
    expect(effectChangesResult(sharpnessRow, { melee: () => 10 }, inputs)).toBe(false)
  })

  it('stops counting the melee enchantments when the real melee function drops them', () => {
    const stale = { ...enchantmentModule, meleeDamageWithEnchantments: (baseDamage: number) => baseDamage }
    const counted = effectBearingEnchantments(ENCHANTMENT_EFFECTS, enchantmentModule.ENCHANTMENT_IDS, stale)
    expect(counted).not.toContain('sharpness')
    expect(counted).not.toContain('smite')
    expect(counted).not.toContain('bane_of_arthropods')
    expect(counted).toHaveLength(ENCHANTMENT_EFFECTS.length - 3)
  })

  it('counts an ID once even when it is listed twice', () => {
    const doubled = [{ id: 'sharpness', effect: 'melee' }, { id: 'sharpness', effect: 'melee' }]
    expect(effectBearingEnchantments(doubled, vocabulary, fakeModule, inputs)).toEqual(['sharpness'])
  })

  it('does not count an ID the table leaves out', () => {
    expect(effectBearingEnchantments([], vocabulary, fakeModule, inputs)).toEqual([])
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
