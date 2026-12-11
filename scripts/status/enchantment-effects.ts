import { writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import * as enchantmentModule from '../../src/domain/enchantment.js'

// DoD-2 asks for at least 24 effect-bearing enchantments (mc-compose
// docs/execution/completion-criteria.md). The kernel lists the enchantment IDs
// and where each applies; the effect of each one is implemented here, in
// src/domain/enchantment.ts. This table names, per enchantment ID, the function
// that applies its effect. An ID counts only when the table lists it, the ID is
// in the kernel vocabulary, and the named function is exported by the module,
// so a stale row lowers the count and never raises it.
//
// The check compares a count only. mc-compose's reference inventory has no
// enchantment ID list yet, so there is no ID-set comparison.

export const EFFECT_BEARING_ENCHANTMENT_THRESHOLD = 24

export type EnchantmentEffect = { readonly id: string; readonly effect: string }

export const ENCHANTMENT_EFFECTS: ReadonlyArray<EnchantmentEffect> = [
  { id: 'sharpness', effect: 'meleeDamageWithEnchantments' },
  { id: 'smite', effect: 'meleeDamageWithEnchantments' },
  { id: 'bane_of_arthropods', effect: 'meleeDamageWithEnchantments' },
  { id: 'power', effect: 'bowDamageWithEnchantments' },
  { id: 'protection', effect: 'enchantmentProtectionFactor' },
  { id: 'fire_protection', effect: 'enchantmentProtectionFactor' },
  { id: 'blast_protection', effect: 'enchantmentProtectionFactor' },
  { id: 'projectile_protection', effect: 'enchantmentProtectionFactor' },
  { id: 'feather_falling', effect: 'enchantmentProtectionFactor' },
  { id: 'efficiency', effect: 'miningSpeedWithEnchantments' },
  { id: 'aqua_affinity', effect: 'aquaAffinityEnabled' },
  { id: 'unbreaking', effect: 'durabilityWearWithEnchantments' },
  { id: 'fortune', effect: 'fortuneDropCountWithEnchantments' },
  { id: 'fire_aspect', effect: 'fireAspectDurationTicks' },
  { id: 'looting', effect: 'lootingLevel' },
  { id: 'luck_of_the_sea', effect: 'luckOfTheSeaLevel' },
  { id: 'silk_touch', effect: 'silkTouchEnabled' },
  { id: 'infinity', effect: 'infinityPreventsArrowConsumption' },
  { id: 'flame', effect: 'flameDurationTicks' },
  { id: 'knockback', effect: 'knockbackLevel' },
  { id: 'punch', effect: 'punchKnockbackBonus' },
  { id: 'sweeping_edge', effect: 'sweepingEdgeDamageMultiplier' },
  { id: 'respiration', effect: 'respirationBonusAirTicks' },
  { id: 'depth_strider', effect: 'depthStriderLevel' },
  { id: 'soul_speed', effect: 'soulSpeedLevel' },
  { id: 'swift_sneak', effect: 'swiftSneakLevel' },
  { id: 'thorns', effect: 'thornsRetaliationChance' },
  { id: 'binding_curse', effect: 'bindingCurseBlocksRemoval' },
  { id: 'vanishing_curse', effect: 'vanishingCurseRemovesOnDeath' },
  { id: 'lure', effect: 'lureWaitReductionTicks' },
  { id: 'frost_walker', effect: 'frostWalkerFreezeRadius' },
  { id: 'mending', effect: 'mendOneItemFromExperience' },
]

/** Rows whose ID is in the vocabulary and whose function the module exports. */
export const effectBearingEnchantments = (
  effects: ReadonlyArray<EnchantmentEffect>,
  vocabulary: ReadonlyArray<string>,
  exports: Readonly<Record<string, unknown>>,
): ReadonlyArray<string> =>
  [...new Set(effects.filter(({ id, effect }) => vocabulary.includes(id) && typeof exports[effect] === 'function').map(({ id }) => id))]

export type EnchantmentCountCheck = {
  readonly id: 'content/enchantments'
  readonly title: string
  readonly group: 'content'
  readonly owner: 'mx-gameplay'
  readonly verdict: 'pass' | 'fail'
  readonly value: number
  readonly threshold: string
  readonly unit: 'enchantments'
  readonly reason: string
  readonly evidence: ReadonlyArray<never>
  readonly testRef: { readonly file: string }
  readonly measuredAt: string
}

export const measureEnchantments = (count: number, measuredAt: string): EnchantmentCountCheck => ({
  id: 'content/enchantments',
  title: '効果つきエンチャントの件数（件数のみ、ID の一覧との照合なし）',
  group: 'content',
  owner: 'mx-gameplay',
  verdict: count >= EFFECT_BEARING_ENCHANTMENT_THRESHOLD ? 'pass' : 'fail',
  value: count,
  threshold: `≥${String(EFFECT_BEARING_ENCHANTMENT_THRESHOLD)}`,
  unit: 'enchantments',
  reason:
    '件数のみ（ID の一覧との照合なし）: 参照データにエンチャントの ID 一覧が無いため、DoD-2 の ID 照合は残っている。効果つきとは、src/domain/enchantment.ts の効果関数に結びつく kernel の ID を指す。',
  evidence: [],
  testRef: { file: 'test/status-enchantment-effects.test.ts' },
  measuredAt,
})

if (import.meta.main) {
  const { values } = parseArgs({ options: { out: { type: 'string', default: 'content-checks.json' } } })
  const out = values.out ?? 'content-checks.json'
  const count = effectBearingEnchantments(ENCHANTMENT_EFFECTS, enchantmentModule.ENCHANTMENT_IDS, enchantmentModule).length
  const check = measureEnchantments(count, new Date().toISOString())
  writeFileSync(out, `${JSON.stringify([check])}\n`, 'utf8')
  process.stdout.write(`${check.id}: ${check.verdict} (${String(check.value)} ${check.threshold})\n`)
}
