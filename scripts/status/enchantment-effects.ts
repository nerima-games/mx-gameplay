import { writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { parseArgs } from 'node:util'
import * as enchantmentModule from '../../src/domain/enchantment.js'

// DoD-2 asks for at least 24 effect-bearing enchantments (mc-compose
// docs/execution/completion-criteria.md). The kernel lists the enchantment IDs
// and where each applies; the effect of each one is implemented here, in
// src/domain/enchantment.ts. This table names, per enchantment ID, the function
// that applies its effect. An ID counts only when the table lists it, the ID is
// in the kernel vocabulary, the named function is exported by the module,
// and the function's result changes when that enchantment is applied, so a
// stale row lowers the count and never raises it.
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

type AppliedEnchantment = { readonly id: string; readonly level: number }

/**
 * Builds the argument list for one effect function, given the enchantments
 * applied to the item. The same inputs are used with and without the
 * enchantment, so only the enchantment can change the result.
 */
export type EffectInputs = (id: string, applied: ReadonlyArray<AppliedEnchantment>) => ReadonlyArray<unknown>

const sourceOnly: EffectInputs = (_id, applied) => [applied]

const MELEE_TARGETS: Readonly<Record<string, string>> = { smite: 'undead', bane_of_arthropods: 'arthropod' }
const PROTECTION_CATEGORIES: Readonly<Record<string, string>> = {
  fire_protection: 'fire',
  blast_protection: 'explosion',
  projectile_protection: 'projectile',
  feather_falling: 'fall',
}

/**
 * One input builder per effect function named in ENCHANTMENT_EFFECTS. A
 * function without an entry is never counted.
 */
export const EFFECT_INPUTS: Readonly<Record<string, EffectInputs>> = {
  meleeDamageWithEnchantments: (id, applied) => [10, applied, MELEE_TARGETS[id] ?? 'other'],
  bowDamageWithEnchantments: (_id, applied) => [10, applied],
  enchantmentProtectionFactor: (id, applied) => [[applied], PROTECTION_CATEGORIES[id] ?? 'generic'],
  miningSpeedWithEnchantments: (_id, applied) => [10, applied, true, false],
  durabilityWearWithEnchantments: (_id, applied) => [1, applied, [0], 'tool'],
  fortuneDropCountWithEnchantments: (_id, applied) => [1, applied, 0.99],
  mendOneItemFromExperience: (_id, applied) => [
    [{ slot: 'main_hand', durability: { current: 0, max: 100 }, enchantments: applied }],
    10,
    0,
  ],
  aquaAffinityEnabled: sourceOnly,
  fireAspectDurationTicks: sourceOnly,
  lootingLevel: sourceOnly,
  luckOfTheSeaLevel: sourceOnly,
  silkTouchEnabled: sourceOnly,
  infinityPreventsArrowConsumption: sourceOnly,
  flameDurationTicks: sourceOnly,
  knockbackLevel: sourceOnly,
  punchKnockbackBonus: sourceOnly,
  sweepingEdgeDamageMultiplier: sourceOnly,
  respirationBonusAirTicks: sourceOnly,
  depthStriderLevel: sourceOnly,
  soulSpeedLevel: sourceOnly,
  swiftSneakLevel: sourceOnly,
  thornsRetaliationChance: sourceOnly,
  bindingCurseBlocksRemoval: sourceOnly,
  vanishingCurseRemovesOnDeath: sourceOnly,
  lureWaitReductionTicks: sourceOnly,
  frostWalkerFreezeRadius: sourceOnly,
}

/** True when applying `id` at level 1 changes what the exported `effect` function returns. */
export const effectChangesResult = (
  { id, effect }: EnchantmentEffect,
  exports: Readonly<Record<string, unknown>>,
  inputs: Readonly<Record<string, EffectInputs>> = EFFECT_INPUTS,
): boolean => {
  const fn = exports[effect]
  const buildInputs = inputs[effect]
  if (typeof fn !== 'function' || buildInputs === undefined) {
    return false
  }
  const without: unknown = Reflect.apply(fn, undefined, buildInputs(id, []))
  const applied: unknown = Reflect.apply(fn, undefined, buildInputs(id, [{ id, level: 1 }]))
  return !isDeepStrictEqual(without, applied)
}

/** Rows whose ID is in the vocabulary and whose exported function reacts to that ID. */
export const effectBearingEnchantments = (
  effects: ReadonlyArray<EnchantmentEffect>,
  vocabulary: ReadonlyArray<string>,
  exports: Readonly<Record<string, unknown>>,
  inputs: Readonly<Record<string, EffectInputs>> = EFFECT_INPUTS,
): ReadonlyArray<string> => [
  ...new Set(
    effects
      .filter((row) => vocabulary.includes(row.id) && effectChangesResult(row, exports, inputs))
      .map(({ id }) => id),
  ),
]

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
