// Parity against the reference vocabulary in takeokunn/ts-minecraft at commit
// 1133a55, file packages/inventory/domain/enchantment.config.ts, MAX_LEVEL
// record. That record lists exactly 24 enchantments; mx-gameplay's registry is
// a superset, so this asserts every reference id is present rather than that
// the two sets have equal length.
import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { ENCHANTMENT_IDS, ENCHANTMENT_REGISTRY } from '../src/domain/enchantment'

const REFERENCE_ENCHANTMENT_IDS = [
  'sharpness',
  'smite',
  'bane_of_arthropods',
  'knockback',
  'fire_aspect',
  'protection',
  'projectile_protection',
  'fire_protection',
  'blast_protection',
  'feather_falling',
  'respiration',
  'aqua_affinity',
  'depth_strider',
  'efficiency',
  'fortune',
  'silk_touch',
  'unbreaking',
  'mending',
  'looting',
  'infinity',
  'power',
  'punch',
  'lure',
  'luck_of_the_sea',
] as const

describe('enchantment reference parity', () => {
  it.effect('lists every reference enchantment id in the vocabulary', () =>
    Effect.sync(() => {
      expect(REFERENCE_ENCHANTMENT_IDS.every((id) => ENCHANTMENT_IDS.includes(id))).toBe(true)
    }),
  )

  it.effect('registers a definition for every reference enchantment id', () =>
    Effect.sync(() => {
      expect(
        REFERENCE_ENCHANTMENT_IDS.every((id) => ENCHANTMENT_REGISTRY[id] !== undefined),
      ).toBe(true)
    }),
  )
})
