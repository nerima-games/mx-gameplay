import { describe, expect, it } from '@effect/vitest'
import { durabilityForItem, enchantmentTableRuleFor, type EnchantmentTableRuleId } from '@nerima-games/mc-sim'
import {
  ExperienceAmountSchema,
  RandomSeed,
  type ExperienceAmount,
} from '@nerima-games/mc-kernel'
import {
  InterpolationFraction,
  EnchantmentLevel,
  type InterpolationFraction as InterpolationFractionValue,
} from '@nerima-games/mc-kernel/domain/quantities'
import {
  SUPPORTED_VANILLA_ENCHANTMENT_IDS,
  SUPPORTED_VANILLA_ENCHANTMENT_RULES,
} from '@nerima-games/mc-kernel/domain/enchantment'
import { ArmorPointsSchema } from '../src/domain/combat/armor-mitigation'
import {
  isEnchantmentsComponent,
  type EnchantmentsComponent,
} from '@nerima-games/mc-kernel/domain/item-enchantments'
import { Result, Schema } from 'effect'
import * as FastCheck from 'fast-check'

import {
  ENCHANTMENT_IDS,
  ENCHANTMENT_REGISTRY,
  EnchantmentChanceSchema,
  EnchantmentDamageMultiplierSchema,
  FrostWalkerFreezeRadiusSchema,
  MendingDurabilityRepairPointsSchema,
  MendingExperiencePointsSchema,
  SweepingEdgeDamageMultiplierSchema,
  applyEnchantmentOffer,
  armorDamageWithEnchantments,
  aquaAffinityEnabled,
  bindingCurseBlocksRemoval,
  bowDamageWithEnchantments,
  decodeEnchantedItem,
  decodeEnchantedItemSnapshot,
  depthStriderLevel,
  durabilityWearWithEnchantments,
  enchantmentComponentOf,
  enchantmentAppliesTo,
  enchantmentLevel,
  enchantmentOffer,
  enchantmentOffers,
  enchantmentProtectionFactor,
  enchantmentTableResultItemOf,
  enchantmentsConflict,
  encodeEnchantedItem,
  fireAspectDurationTicks,
  flameDurationTicks,
  fortuneDropCountWithEnchantments,
  frostWalkerFreezeRadius,
  EnchantmentBookshelfCountSchema,
  generateEnchantmentTableOffersForItem,
  infinityPreventsArrowConsumption,
  lootingLevel,
  luckOfTheSeaLevel,
  lureWaitReductionTicks,
  mendOneItemFromExperience,
  mendingDurabilityRepairPoints,
  meleeDamageWithEnchantments,
  miningSpeedWithEnchantments,
  knockbackLevel,
  punchKnockbackBonus,
  respirationAirConsumptionChance,
  respirationBonusAirTicks,
  rerollEnchantmentSeed,
  silkTouchEnabled,
  snapshotEnchantedItem,
  sweepingEdgeDamageMultiplier,
  EnchantmentTableShelfCountSchema,
  soulSpeedLevel,
  swiftSneakLevel,
  thornsRetaliationChance,
  vanishingCurseRemovesOnDeath,
  validateEnchantedItem,
  type EnchantedItem,
  type EnchantmentId,
  type EnchantmentOffer,
  type MendingRepairCandidate,
} from '../src/domain/enchantment'

const enchantedItem = (
  item: EnchantedItem['item'],
  id?: EnchantmentId,
  level = 1,
): EnchantedItem => ({
  item,
  durability: durabilityForItem(item),
  enchantments: id === undefined ? [] : [{ id, level: EnchantmentLevel(level) }],
})

const experienceAmount = (value: number) =>
  Result.getOrThrow(Schema.decodeUnknownResult(ExperienceAmountSchema)(value))
const ENCHANTMENTS_WITHOUT_GAMEPLAY_PATH = [
  'binding_curse', 'frost_walker', 'soul_speed', 'sweeping_edge', 'swift_sneak',
  'breach', 'channeling', 'density', 'impaling', 'loyalty', 'lunge', 'multishot',
  'piercing', 'quick_charge', 'riptide', 'wind_burst',
] as const satisfies ReadonlyArray<EnchantmentId>
const armorPoints = (value: number) =>
  Result.getOrThrow(Schema.decodeUnknownResult(ArmorPointsSchema)(value))
const mendOneItem = (...args: Parameters<typeof mendOneItemFromExperience>) =>
  Result.getOrThrow(mendOneItemFromExperience(...args))

const mendingExperiencePoints = (value: number) =>
  Result.getOrThrow(Schema.decodeUnknownResult(MendingExperiencePointsSchema)(value))

const interpolationFraction = (value: number) =>
  Result.getOrThrow(InterpolationFraction.result(value))

const uncheckedInterpolationFraction = (value: number): InterpolationFractionValue =>
  value as InterpolationFractionValue

const component = (
  entries: ReadonlyArray<readonly [EnchantmentId, number]>,
): EnchantmentsComponent =>
  Object.fromEntries(entries.map(([id, level]) => [`minecraft:${id}`, level])) as unknown as EnchantmentsComponent

const expectSuccess = <A, E>(result: Result.Result<A, E>): A => {
  if (Result.isFailure(result)) throw result.failure
  return result.success
}

const compatibleOffer = (item: EnchantedItem['item']): EnchantmentOffer => {
  for (let seed = 0; seed < 10_000; seed += 1) {
    for (const offer of expectSuccess(enchantmentOffers(seed, 15))) {
      if (enchantmentAppliesTo(offer.enchantment.id, item)) return offer
    }
  }
  throw new Error(`no compatible offer for ${item}`)
}

const compatibleOfferExcluding = (
  item: EnchantedItem['item'],
  excludedId: EnchantmentId,
): EnchantmentOffer => {
  for (let seed = 0; seed < 10_000; seed += 1) {
    for (const offer of expectSuccess(enchantmentOffers(seed, 15))) {
      if (offer.enchantment.id !== excludedId && enchantmentAppliesTo(offer.enchantment.id, item)) {
        return offer
      }
    }
  }
  throw new Error(`no compatible offer for ${item} excluding ${excludedId}`)
}

const conflictingOfferFor = (
  item: EnchantedItem['item'],
  existingId: EnchantmentId,
): EnchantmentOffer => {
  for (let seed = 0; seed < 10_000; seed += 1) {
    for (const offer of expectSuccess(enchantmentOffers(seed, 15))) {
      if (
        enchantmentAppliesTo(offer.enchantment.id, item) &&
        enchantmentsConflict(offer.enchantment.id, existingId)
      ) {
        return offer
      }
    }
  }
  throw new Error(`no conflicting offer for ${item} and ${existingId}`)
}

describe('enchantment registry', () => {
  it('keeps the exact set of enchantments with a production effect path', () => {
    const source = (id: EnchantmentId) => component([[id, 1]])
    const mendingCandidate: MendingRepairCandidate = {
      slot: 'inventory:0',
      durability: { ...durabilityForItem('diamond_pickaxe'), current: 1 },
      enchantments: source('mending'),
    }
    const effectiveEffects: ReadonlyArray<readonly [EnchantmentId, boolean]> = [
      ['protection', armorDamageWithEnchantments(
        { amount: 10, cause: 'mob' }, armorPoints(0), [source('protection')],
      ).amount < 10],
      ['fire_protection', armorDamageWithEnchantments(
        { amount: 10, cause: 'in_fire' }, armorPoints(0), [source('fire_protection')],
      ).amount < 10],
      ['blast_protection', armorDamageWithEnchantments(
        { amount: 10, cause: 'explosion' }, armorPoints(0), [source('blast_protection')],
      ).amount < 10],
      ['projectile_protection', armorDamageWithEnchantments(
        { amount: 10, cause: 'projectile' }, armorPoints(0), [source('projectile_protection')],
      ).amount < 10],
      ['feather_falling', armorDamageWithEnchantments(
        { amount: 10, cause: 'fall' }, armorPoints(0), [source('feather_falling')],
      ).amount < 10],
      ['respiration', respirationBonusAirTicks(source('respiration')) > 0],
      ['aqua_affinity', miningSpeedWithEnchantments(1, source('aqua_affinity'), true, true) > miningSpeedWithEnchantments(1, [], true, true)],
      ['depth_strider', depthStriderLevel(source('depth_strider')) > 0],
      ['sharpness', meleeDamageWithEnchantments(0, source('sharpness')) > 0],
      ['smite', meleeDamageWithEnchantments(0, source('smite'), 'undead') > 0],
      ['bane_of_arthropods', meleeDamageWithEnchantments(0, source('bane_of_arthropods'), 'arthropod') > 0],
      ['power', bowDamageWithEnchantments(5, source('power')) > 5],
      ['infinity', infinityPreventsArrowConsumption(source('infinity'))],
      ['flame', flameDurationTicks(source('flame')) > 0],
      ['looting', lootingLevel(source('looting')) > 0],
      ['punch', punchKnockbackBonus(source('punch')) > 0],
      ['fire_aspect', fireAspectDurationTicks(source('fire_aspect')) > 0],
      ['knockback', knockbackLevel(source('knockback')) > 0],
      ['luck_of_the_sea', luckOfTheSeaLevel(source('luck_of_the_sea')) > 0],
      ['lure', lureWaitReductionTicks(source('lure')) > 0],
      ['efficiency', miningSpeedWithEnchantments(1, source('efficiency')) > 1],
      ['fortune', fortuneDropCountWithEnchantments(1, source('fortune'), 0.8) > 1],
      ['silk_touch', silkTouchEnabled(source('silk_touch'))],
      ['unbreaking', durabilityWearWithEnchantments(1, source('unbreaking'), [0]) === 0],
      ['thorns', thornsRetaliationChance(source('thorns')) > 0],
      ['mending', mendOneItem([mendingCandidate], experienceAmount(1), interpolationFraction(0)).repairedCandidate !== undefined],
      ['vanishing_curse', vanishingCurseRemovesOnDeath(source('vanishing_curse'))],
    ]
    const expectedProductionEffects: ReadonlyArray<EnchantmentId> = [
      'aqua_affinity',
      'bane_of_arthropods',
      'blast_protection',
      'depth_strider',
      'efficiency',
      'feather_falling',
      'fire_aspect',
      'fire_protection',
      'flame',
      'fortune',
      'infinity',
      'knockback',
      'looting',
      'luck_of_the_sea',
      'lure',
      'mending',
      'power',
      'projectile_protection',
      'protection',
      'respiration',
      'punch',
      'sharpness',
      'silk_touch',
      'smite',
      'thorns',
      'unbreaking',
      'vanishing_curse',
    ]

    expect(effectiveEffects.filter(([, active]) => active).map(([id]) => id).sort())
      .toStrictEqual([...expectedProductionEffects].sort())
    expect([...expectedProductionEffects, ...ENCHANTMENTS_WITHOUT_GAMEPLAY_PATH].sort())
      .toStrictEqual([...ENCHANTMENT_IDS].sort())
  })

  it.each(ENCHANTMENTS_WITHOUT_GAMEPLAY_PATH)('keeps %s inert in the available gameplay effect channels', (id) => {
    const effects = (source: ReturnType<typeof component>) => [
      armorDamageWithEnchantments({ amount: 10, cause: 'mob' }, armorPoints(0), [source]).amount,
      armorDamageWithEnchantments({ amount: 10, cause: 'fall' }, armorPoints(0), [source]).amount,
      armorDamageWithEnchantments({ amount: 10, cause: 'in_fire' }, armorPoints(0), [source]).amount,
      armorDamageWithEnchantments({ amount: 10, cause: 'explosion' }, armorPoints(0), [source]).amount,
      armorDamageWithEnchantments({ amount: 10, cause: 'projectile' }, armorPoints(0), [source]).amount,
      meleeDamageWithEnchantments(5, source), meleeDamageWithEnchantments(5, source, 'undead'),
      meleeDamageWithEnchantments(5, source, 'arthropod'), bowDamageWithEnchantments(5, source),
      miningSpeedWithEnchantments(1, source, true, true), fortuneDropCountWithEnchantments(1, source, 0.8),
      durabilityWearWithEnchantments(1, source, [0]), respirationBonusAirTicks(source), respirationAirConsumptionChance(source), depthStriderLevel(source),
      fireAspectDurationTicks(source), flameDurationTicks(source), lootingLevel(source), luckOfTheSeaLevel(source),
      silkTouchEnabled(source), infinityPreventsArrowConsumption(source), knockbackLevel(source),
      punchKnockbackBonus(source), thornsRetaliationChance(source), vanishingCurseRemovesOnDeath(source),
      lureWaitReductionTicks(source),
      mendOneItem([{ slot: 'inventory:0', durability: { ...durabilityForItem('diamond_pickaxe'), current: 1 },
        enchantments: source }], experienceAmount(1), interpolationFraction(0)).repairedCandidate,
    ]
    expect(effects(component([[id, 1]]))).toEqual(effects(component([])))
    const source = component([[id, 1]])
    expect(sweepingEdgeDamageMultiplier(source)).toBe(id === 'sweeping_edge' ? 0.5 : 0)
    expect(soulSpeedLevel(source)).toBe(id === 'soul_speed' ? 1 : 0)
    expect(swiftSneakLevel(source)).toBe(id === 'swift_sneak' ? 1 : 0)
    expect(bindingCurseBlocksRemoval(source)).toBe(id === 'binding_curse')
    expect(frostWalkerFreezeRadius(source)).toBe(id === 'frost_walker' ? 3 : 0)
  })

  it('represents every shared 26.3 enchantment rule and preserves exact applicability', () => {
    expect(ENCHANTMENT_IDS).toHaveLength(43)
    expect(Object.keys(ENCHANTMENT_REGISTRY).sort()).toEqual([...SUPPORTED_VANILLA_ENCHANTMENT_IDS].sort())
    expect(
      SUPPORTED_VANILLA_ENCHANTMENT_RULES.every(
        (rule) => ENCHANTMENT_REGISTRY[rule.id].maxLevel === rule.maxLevel,
      ),
    ).toBe(true)
    for (const rule of SUPPORTED_VANILLA_ENCHANTMENT_RULES) {
      for (const item of rule.applicableItems) expect(enchantmentAppliesTo(rule.id, item)).toBe(true)
    }
    expect(ENCHANTMENT_REGISTRY.breach.applicableItems).toEqual([])
    expect(enchantmentAppliesTo('breach', 'iron_sword')).toBe(false)
    expect(ENCHANTMENT_REGISTRY.impaling.applicableItems).toEqual([])
    expect(enchantmentAppliesTo('impaling', 'iron_sword')).toBe(false)
    expect(
      decodeEnchantedItem({
        item: 'iron_sword',
        durability: durabilityForItem('iron_sword'),
        enchantments: [{ id: 'breach', level: 1 }],
      }),
    ).toEqual({
      ok: false,
      issues: [{ path: 'enchantments.0.id', reason: 'does not apply to this item' }],
    })
    expect(enchantmentAppliesTo('protection', 'iron_chestplate')).toBe(true)
    expect(enchantmentAppliesTo('sharpness', 'diamond_sword')).toBe(true)
    expect(enchantmentAppliesTo('efficiency', 'iron_pickaxe')).toBe(true)
    expect(enchantmentAppliesTo('fortune', 'diamond_hoe')).toBe(true)
    expect(enchantmentAppliesTo('power', 'bow')).toBe(true)
    expect(enchantmentAppliesTo('unbreaking', 'flint_and_steel')).toBe(true)
    expect(enchantmentAppliesTo('power', 'iron_sword')).toBe(false)
    expect(enchantmentsConflict('protection', 'fire_protection')).toBe(true)
    expect(enchantmentsConflict('sharpness', 'smite')).toBe(true)
    expect(enchantmentsConflict('fortune', 'silk_touch')).toBe(true)
    expect(enchantmentsConflict('efficiency', 'fortune')).toBe(false)
    expect(enchantmentsConflict('protection', 'protection')).toBe(false)
    expect(enchantmentsConflict('fire_protection', 'protection')).toBe(true)
    expect(enchantmentsConflict('mending', 'infinity')).toBe(true)
    expect(enchantmentsConflict('depth_strider', 'frost_walker')).toBe(true)
  })
})

describe('enchanted item codec', () => {
  it.each([-1, 0.5, 256, Number.NaN, Number.POSITIVE_INFINITY, '2'])(
    'rejects explicit invalid level %s without replacing it',
    (level) => {
      expect(decodeEnchantedItem({
        item: 'bow', durability: durabilityForItem('bow'), enchantments: [{ id: 'power', level }],
      })).toEqual({
        ok: false, issues: [{ path: 'enchantments.0.level', reason: 'must be within the level cap' }],
      })
    },
  )

  it('canonicalizes order and round-trips item, durability and enchantments', () => {
    const input = {
      item: 'diamond_pickaxe',
      durability: durabilityForItem('diamond_pickaxe'),
      enchantments: [
        { id: 'fortune', level: EnchantmentLevel(3) },
        { id: 'efficiency', level: EnchantmentLevel(5) },
        { id: 'unbreaking', level: EnchantmentLevel(3) },
      ],
    } as const
    const snapshot = snapshotEnchantedItem(input)
    expect(snapshot).toEqual({
      ok: true,
      value: {
        ...input,
        enchantments: [
          { id: 'efficiency', level: 5 },
          { id: 'fortune', level: 3 },
          { id: 'unbreaking', level: 3 },
        ],
      },
    })
    if (!snapshot.ok) throw new Error('expected valid snapshot')
    const encoded = encodeEnchantedItem(snapshot.value)
    expect(encoded.ok).toBe(true)
    if (!encoded.ok) throw new Error('expected encoded item')
    expect(decodeEnchantedItemSnapshot(encoded.encoded)).toEqual(snapshot)
  })

  it.each([
    [{ item: 'missing', durability: null, enchantments: [] }, 'item'],
    [{ item: 'bow', durability: null, enchantments: [] }, 'durability'],
    [{ item: 'stick', durability: { current: 1, max: 1 }, enchantments: [] }, 'durability'],
    [{ item: 'bow', enchantments: [] }, 'durability'],
    // A durability RECORD whose `current`/`max` are not both numbers — distinct
    // from the case above, where `durability` is absent entirely. `isRecord`
    // passes but the object shape inside it does not.
    [{ item: 'bow', durability: { current: 'x', max: 10 }, enchantments: [] }, 'durability'],
    [{ item: 'bow', durability: durabilityForItem('bow'), enchantments: 'nope' }, 'enchantments'],
    [{ item: 'bow', durability: durabilityForItem('bow'), enchantments: [null] }, 'enchantments.0'],
    [
      { item: 'bow', durability: durabilityForItem('bow'), enchantments: [{ id: 'bogus', level: 1 }] },
      'enchantments.0.id',
    ],
    [
      { item: 'bow', durability: durabilityForItem('bow'), enchantments: [{ id: 'power', level: 6 }] },
      'enchantments.0.level',
    ],
    [
      { item: 'bow', durability: durabilityForItem('bow'), enchantments: [{ id: 'power', level: 0 }] },
      'enchantments.0.level',
    ],
    [
      {
        item: 'bow',
        durability: durabilityForItem('bow'),
        enchantments: [
          { id: 'power', level: 1 },
          { id: 'power', level: 2 },
        ],
      },
      'enchantments.1.id',
    ],
    [
      { item: 'bow', durability: durabilityForItem('bow'), enchantments: [{ id: 'fortune', level: 1 }] },
      'enchantments.0.id',
    ],
    [
      { item: 'iron_sword', durability: durabilityForItem('iron_sword'), enchantments: [{ id: 'breach', level: 1 }] },
      'enchantments.0.id',
    ],
    [
      {
        item: 'bow',
        durability: durabilityForItem('bow'),
        enchantments: [
          { id: 'mending', level: 1 },
          { id: 'infinity', level: 1 },
        ],
      },
      'enchantments.1.id',
    ],
  ])('rejects invalid payload %#', (value, path) => {
    const result = decodeEnchantedItem(value)
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected invalid item')
    expect(result.issues.map((issue) => issue.path)).toContain(path)
  })

  it('rejects malformed snapshot JSON without throwing', () => {
    expect(decodeEnchantedItemSnapshot('{')).toEqual({
      ok: false,
      issues: [{ path: '$', reason: 'must be valid JSON' }],
    })
  })

  it('rejects a non-record top-level value, and validateEnchantedItem mirrors decode as a type guard', () => {
    expect(decodeEnchantedItem(null)).toEqual({
      ok: false,
      issues: [{ path: '$', reason: 'must be an object' }],
    })
    expect(validateEnchantedItem(null)).toBe(false)
    expect(
      validateEnchantedItem({
        item: 'diamond_pickaxe',
        durability: durabilityForItem('diamond_pickaxe'),
        enchantments: [],
      }),
    ).toBe(true)
  })

  it('round-trips a non-damageable item with null durability', () => {
    expect(decodeEnchantedItem({ item: 'stick', durability: null, enchantments: [] })).toEqual({
      ok: true,
      value: { item: 'stick', durability: null, enchantments: [] },
    })
  })

  it('surfaces snapshot issues through encodeEnchantedItem instead of encoding', () => {
    const encoded = encodeEnchantedItem({ item: 'diamond_sword', durability: null, enchantments: [] })
    expect(encoded.ok).toBe(false)
    if (encoded.ok) throw new Error('expected encode failure')
    expect(encoded.issues.map((issue) => issue.path)).toContain('durability')
  })
})

describe('enchantment table offers and transaction', () => {
  it('generates offers throughout the validated shelf range and rejects adjacent counts', () => {
    const seed = RandomSeed(1234)
    FastCheck.assert(
      FastCheck.property(FastCheck.integer({ min: 0, max: 15 }), (bookshelfCount) => {
        const decoded = Schema.decodeUnknownResult(EnchantmentTableShelfCountSchema)(bookshelfCount)
        expect(Result.isSuccess(decoded)).toBe(true)
        if (Result.isFailure(decoded)) return

        const generated = generateEnchantmentTableOffersForItem('diamond_sword', seed, decoded.success)
        expect(Result.isSuccess(generated)).toBe(true)
        if (Result.isFailure(generated)) return
        expect(generated.success).toHaveLength(3)
        expect(generated.success.map((offer) => offer?.lapisCost)).toEqual([1, 2, 3])
      }),
    )
    for (const bookshelfCount of [0, 15]) {
      expect(Result.isSuccess(
        Schema.decodeUnknownResult(EnchantmentTableShelfCountSchema)(bookshelfCount),
      )).toBe(true)
    }
    for (const bookshelfCount of [-1, 16]) {
      expect(Result.isFailure(
        Schema.decodeUnknownResult(EnchantmentTableShelfCountSchema)(bookshelfCount),
      )).toBe(true)
    }
  })

  it('uses mc-sim enchantment-table rules with a repeatable gameplay seed', () => {
    const seed = RandomSeed(1234)
    const bookshelfCount = Schema.decodeUnknownSync(EnchantmentBookshelfCountSchema)(15)
    const offers = generateEnchantmentTableOffersForItem('diamond_pickaxe', seed, bookshelfCount)
    const repeated = generateEnchantmentTableOffersForItem('diamond_pickaxe', seed, bookshelfCount)

    expect(offers._tag).toBe('Success')
    expect(repeated).toEqual(offers)
    if (offers._tag !== 'Success') return

    expect(offers.success.map((offer) => offer?.lapisCost)).toEqual([1, 2, 3])
    expect(offers.success.every((offer) => offer !== undefined)).toBe(true)
    expect(enchantmentTableResultItemOf('book')).toBe('enchanted_book')
  })

  describe('with a filter on the enchantments the table may offer', () => {
    const allowed = new Set<string>(['protection', 'unbreaking', 'sharpness', 'efficiency'])
    const allows = (id: string): boolean => allowed.has(id)
    const shelves = Schema.decodeUnknownSync(EnchantmentTableShelfCountSchema)(15)

    it('uses the modified selection power when rerolling a filtered offer', () => {
      const rule = enchantmentTableRuleFor('sharpness')
      const levelAt = (power: number) => {
        for (let level = rule.maxLevel; level >= 1; level -= 1) {
          const minimum = rule.minCost.base + rule.minCost.perLevelAboveFirst * (level - 1)
          const maximum = rule.maxCost.base + rule.maxCost.perLevelAboveFirst * (level - 1)
          if (power >= minimum && power <= maximum) return level
        }
        return undefined
      }
      let checked = false
      for (let seed = 0; seed < 1_000 && !checked; seed += 1) {
        const plain = expectSuccess(generateEnchantmentTableOffersForItem('diamond_sword', RandomSeed(seed), shelves))
        const index = plain.findIndex((offer) => offer !== undefined &&
          offer.selectionPower !== offer.levelCost &&
          levelAt(offer.selectionPower) !== undefined &&
          levelAt(offer.selectionPower) !== levelAt(offer.levelCost) &&
          offer.enchantments.some(({ id }) => id !== 'sharpness'))
        if (index < 0) continue
        const offer = plain[index]
        if (offer === undefined) throw new Error('Selected offer must exist')
        const filtered = expectSuccess(generateEnchantmentTableOffersForItem(
          'diamond_sword', RandomSeed(seed), shelves, (id) => id === 'sharpness',
        ))[index]
        expect(filtered?.enchantments).toEqual([{ id: 'sharpness', level: levelAt(offer.selectionPower) }])
        checked = true
      }
      expect(checked).toBe(true)
    })

    it('never offers a rejected enchantment for any of 1000 seeds', () => {
      const offered = new Set<string>()
      for (const item of ['diamond_sword', 'diamond_pickaxe', 'iron_helmet', 'book'] as const) {
        for (let seed = 0; seed < 1_000; seed += 1) {
          const plain = expectSuccess(generateEnchantmentTableOffersForItem(item, RandomSeed(seed), shelves))
          const filtered = expectSuccess(generateEnchantmentTableOffersForItem(item, RandomSeed(seed), shelves, allows))
          expect(filtered.map((offer) => [offer?.levelCost, offer?.lapisCost]))
            .toEqual(plain.map((offer) => [offer?.levelCost, offer?.lapisCost]))
          for (const offer of filtered) {
            for (const { id, level } of offer?.enchantments ?? []) {
              const rule = enchantmentTableRuleFor(id as EnchantmentTableRuleId)
              const minimum = rule.minCost.base + rule.minCost.perLevelAboveFirst * (level - 1)
              const maximum = rule.maxCost.base + rule.maxCost.perLevelAboveFirst * (level - 1)
              expect(offer!.selectionPower).toBeGreaterThanOrEqual(minimum)
              expect(offer!.selectionPower).toBeLessThanOrEqual(maximum)
              offered.add(id)
            }
            const ids = offer?.enchantments.map(({ id }) => id) ?? []
            expect(new Set(ids).size).toBe(ids.length)
          }
        }
      }
      expect([...offered].sort()).toEqual([...allowed].sort())
    })

    it('keeps an offer whose enchantments are all accepted', () => {
      const seed = RandomSeed(1234)
      expect(generateEnchantmentTableOffersForItem('diamond_sword', seed, shelves, () => true))
        .toEqual(generateEnchantmentTableOffersForItem('diamond_sword', seed, shelves))
    })

    it('leaves an offer empty when the filter rejects every candidate', () => {
      const offers = expectSuccess(generateEnchantmentTableOffersForItem('diamond_sword', RandomSeed(1234), shelves, () => false))
      expect(offers.map((offer) => offer?.enchantments)).toEqual([[], [], []])
    })

    it('passes the item to the filter and keeps items without offers unchanged', () => {
      const items = new Set<string>()
      expectSuccess(generateEnchantmentTableOffersForItem('book', RandomSeed(1), shelves, (_id, item) => {
        items.add(item)
        return true
      }))
      expect([...items]).toEqual(['book'])
      expect(generateEnchantmentTableOffersForItem('stone', RandomSeed(1), shelves, () => false))
        .toEqual(generateEnchantmentTableOffersForItem('stone', RandomSeed(1), shelves))
    })

    it('reselects compatible enchantments only', () => {
      for (let seed = 0; seed < 1_000; seed += 1) {
        const offers = expectSuccess(generateEnchantmentTableOffersForItem(
          'diamond_sword', RandomSeed(seed), shelves, (id) => id !== 'unbreaking',
        ))
        for (const offer of offers) {
          const ids = (offer?.enchantments ?? []).map(({ id }) => id as (typeof ENCHANTMENT_IDS)[number])
          expect(ids.some((id, index) => ids.slice(index + 1).some((next) => enchantmentsConflict(id, next)))).toBe(false)
        }
      }
    })

    it('applies a filtered offer only when the same filter is supplied', () => {
      const seed = Array.from({ length: 1_000 }, (_, index) => index).find((candidate) => {
        const plain = expectSuccess(generateEnchantmentTableOffersForItem('diamond_sword', RandomSeed(candidate), shelves))[2]
        return plain?.enchantments.some(({ id }) => !allows(id))
      })!
      const state = { seed, bookshelfCount: 15, playerLevel: 30, lapis: 3, item: enchantedItem('diamond_sword') }
      const plain = expectSuccess(generateEnchantmentTableOffersForItem('diamond_sword', RandomSeed(seed), shelves))[2]
      const filtered = expectSuccess(generateEnchantmentTableOffersForItem('diamond_sword', RandomSeed(seed), shelves, allows))[2]

      const applied = applyEnchantmentOffer(state, filtered, allows)
      expect(applied.ok).toBe(true)
      expect(applied.state.item?.enchantments.every(({ id }) => allows(id))).toBe(true)
      expect(applyEnchantmentOffer(state, plain, allows)).toEqual({ ok: false, state, reason: 'invalid_offer' })
      expect(applyEnchantmentOffer(state, filtered)).toEqual({ ok: false, state, reason: 'invalid_offer' })
    })

    it('rejects a legacy offer the filter does not accept', () => {
      const offer = compatibleOffer('diamond_sword')
      const state = {
        seed: offer.seed, bookshelfCount: offer.bookshelfCount, playerLevel: 30, lapis: 3, item: enchantedItem('diamond_sword'),
      }
      expect(applyEnchantmentOffer(state, offer, () => true).ok).toBe(true)
      expect(applyEnchantmentOffer(state, offer, () => false)).toEqual({ ok: false, state, reason: 'invalid_offer' })
    })
  })

  it('rejects a forged non-finite random seed at the enchantment-table boundary', () => {
    const seed = Number.NaN as ReturnType<typeof RandomSeed>
    const invalidSeed = RandomSeed.result(seed)
    expect(Result.isFailure(invalidSeed)).toBe(true)
    if (Result.isFailure(invalidSeed)) {
      const bookshelfCount = Schema.decodeUnknownSync(EnchantmentBookshelfCountSchema)(15)
      expect(generateEnchantmentTableOffersForItem('diamond_pickaxe', seed, bookshelfCount))
        .toEqual(Result.fail(invalidSeed.failure))
    }
  })

  it('derives deterministic offers from normalized seed, shelves and slot', () => {
    expect(enchantmentOffers(1234, 15)).toEqual(enchantmentOffers(1234, 15))
    expect(enchantmentOffer(1234, 99, 2)).toEqual(enchantmentOffer(1234, 15, 2))
    expect(enchantmentOffer(1234, -1, 0)).toEqual(enchantmentOffer(1234, 0, 0))
    expect(expectSuccess(enchantmentOffers(1234, 15)).map((offer) => offer.lapisCost)).toEqual([1, 2, 3])
    expect(expectSuccess(enchantmentOffers(1234, 15)).map((offer) => offer.slot)).toEqual([0, 1, 2])
    expect(rerollEnchantmentSeed(1234)).toEqual(rerollEnchantmentSeed(1234))
    expect(expectSuccess(rerollEnchantmentSeed(1234))).not.toBe(1234)
    expect(enchantmentOffer(Number.NaN, 15, 0)).toEqual(Result.fail({
      _tag: 'InvalidEnchantmentOfferInput', field: 'seed',
    }))
    expect(enchantmentOffer(1234, Number.NaN, 0)).toEqual(Result.fail({
      _tag: 'InvalidEnchantmentOfferInput', field: 'bookshelfCount',
    }))
  })

  it('property: arbitrary offer seeds and bookshelf counts return a valid offer or typed failure', () => {
    FastCheck.assert(
      FastCheck.property(FastCheck.anything(), FastCheck.anything(), (seed, shelves) => {
        const result = enchantmentOffer(seed, shelves, 0)
        return Result.isFailure(result)
          ? result.failure._tag === 'InvalidEnchantmentOfferInput'
          : Number.isFinite(result.success.seed) &&
            Number.isFinite(result.success.bookshelfCount) &&
            result.success.slot === 0
      }),
    )
  })

  it('atomically consumes levels and lapis, enchants the item and rerolls the seed', () => {
    const offer = compatibleOffer('diamond_sword')
    const state = {
      seed: offer.seed,
      bookshelfCount: offer.bookshelfCount,
      playerLevel: 30,
      lapis: 3,
      item: enchantedItem('diamond_sword'),
    } as const
    const result = applyEnchantmentOffer(state, offer)
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('expected successful transaction')
    expect(result.state.playerLevel).toBe(30 - offer.lapisCost)
    expect(result.state.lapis).toBe(3 - offer.lapisCost)
    expect(result.state.seed).toBe(expectSuccess(rerollEnchantmentSeed(offer.seed)))
    expect(result.state.item?.enchantments).toContainEqual(offer.enchantment)
    expect(state.item.enchantments).toEqual([])
  })

  it.each(['legacy', 'item-specific'] as const)('applies %s offers to books and round-trips the result', (kind) => {
    const seed = 1
    const shelves = 15
    const offer = kind === 'legacy'
      ? expectSuccess(enchantmentOffer(seed, shelves, 2))
      : expectSuccess(generateEnchantmentTableOffersForItem('book', RandomSeed(seed),
        Result.getOrThrow(Schema.decodeUnknownResult(EnchantmentTableShelfCountSchema)(shelves))))[2]
    const state = { seed, bookshelfCount: shelves, playerLevel: 30, lapis: 3, item: enchantedItem('book') }
    const result = applyEnchantmentOffer(state, offer)
    expect(result.ok).toBe(true)
    if (!result.ok || result.state.item === null) throw new Error('expected enchanted book')
    expect(result.state.item.item).toBe('enchanted_book')
    expect(result.state.item.durability).toBeNull()
    expect(result.state.item.enchantments.length).toBeGreaterThan(0)
    expect(decodeEnchantedItem(result.state.item)).toEqual({ ok: true, value: result.state.item })
    const encoded = encodeEnchantedItem(result.state.item)
    if (!encoded.ok) throw new Error('expected encoded book')
    expect(decodeEnchantedItemSnapshot(encoded.encoded)).toEqual({ ok: true, value: result.state.item })
    expect(applyEnchantmentOffer({ ...state, item: result.state.item }, offer).ok).toBe(false)
  })

  it('validates stored enchantments without changing effective item applicability', () => {
    for (const id of ENCHANTMENT_IDS) {
      expect(enchantmentAppliesTo(id, 'book')).toBe(false)
      expect(enchantmentAppliesTo(id, 'enchanted_book')).toBe(false)
      expect(decodeEnchantedItem({ item: 'enchanted_book', durability: null, enchantments: [{ id, level: 1 }] }).ok).toBe(true)
    }
    expect(decodeEnchantedItem({ item: 'book', durability: null, enchantments: [{ id: 'protection', level: 1 }] }).ok).toBe(false)
    for (const enchantments of [
      [{ id: 'protection', level: 5 }],
      [{ id: 'protection', level: 1 }, { id: 'protection', level: 1 }],
      [{ id: 'protection', level: 1 }, { id: 'fire_protection', level: 1 }],
    ]) {
      expect(decodeEnchantedItem({ item: 'enchanted_book', durability: null, enchantments }).ok).toBe(false)
    }
  })

  it('validates and applies a fixed multi-enchantment mc-sim table offer', () => {
    const offer = {
      levelCost: 30,
      selectionPower: 30,
      lapisCost: 3,
      enchantments: [{ id: 'unbreaking', level: 3 }, { id: 'smite', level: 4 }],
    } as const
    const state = {
      seed: 1,
      bookshelfCount: 15,
      playerLevel: 30,
      lapis: 3,
      item: enchantedItem('diamond_sword'),
    }

    const result = applyEnchantmentOffer(state, offer)

    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('expected fixed table offer to apply')
    expect(result.state.playerLevel).toBe(27)
    expect(result.state.lapis).toBe(0)
    expect(result.state.seed).toBe(expectSuccess(rerollEnchantmentSeed(1)))
    expect(result.state.item?.enchantments).toEqual([
      { id: 'smite', level: 4 },
      { id: 'unbreaking', level: 3 },
    ])
    expect(state.item.enchantments).toEqual([])
  })

  it('rejects a modern offer whose cost or enchantment list differs from the generated table vector', () => {
    const offer = {
      levelCost: 30,
      selectionPower: 30,
      lapisCost: 3,
      enchantments: [{ id: 'unbreaking', level: 3 }, { id: 'smite', level: 4 }],
    } as const
    const state = {
      seed: 1,
      bookshelfCount: 15,
      playerLevel: 30,
      lapis: 3,
      item: enchantedItem('diamond_sword'),
    }
    const invalidOffers = [
      { ...offer, levelCost: 29 },
      { ...offer, enchantments: [{ id: 'unbreaking', level: 3 }] },
      { ...offer, enchantments: [{ id: 'unbreaking', level: 3 }, { id: 'smite', level: 3 }] },
      { ...offer, enchantments: [{ id: 'sharpness', level: 3 }, { id: 'smite', level: 4 }] },
    ] as const

    for (const forgedOffer of invalidOffers) {
      const result = applyEnchantmentOffer(state, forgedOffer)
      expect(result).toEqual({ ok: false, state, reason: 'invalid_offer' })
      expect(state.item.enchantments).toEqual([])
      expect(state.playerLevel).toBe(30)
      expect(state.lapis).toBe(3)
    }
  })

  it('rejects a modern offer for an unenchantable item without mutation', () => {
    const state = {
      seed: 1,
      bookshelfCount: 15,
      playerLevel: 30,
      lapis: 3,
      item: enchantedItem('apple'),
    }
    const offer = {
      levelCost: 1,
      selectionPower: 1,
      lapisCost: 1,
      enchantments: [{ id: 'unbreaking', level: 1 }],
    } as const
    const snapshot = snapshotEnchantedItem(state.item)
    expect(snapshot.ok).toBe(true)
    if (!snapshot.ok) throw new Error('A valid apple snapshot must succeed')

    const bookshelfCount = Result.getOrThrow(
      Schema.decodeUnknownResult(EnchantmentTableShelfCountSchema)(state.bookshelfCount),
    )
    const generatedOffers = Result.getOrThrow(generateEnchantmentTableOffersForItem(
      snapshot.value.item,
      RandomSeed(state.seed),
      bookshelfCount,
    ))
    expect(generatedOffers).toStrictEqual([undefined, undefined, undefined])

    const before = JSON.stringify(state)
    const result = applyEnchantmentOffer(state, offer)

    expect(result).toEqual({ ok: false, state, reason: 'invalid_offer' })
    expect(result.state).toBe(state)
    expect(JSON.stringify(state)).toBe(before)
  })

  it('rejects modern offers when their seeded table state is invalid or resources are insufficient', () => {
    const offer = {
      levelCost: 30,
      selectionPower: 30,
      lapisCost: 3,
      enchantments: [{ id: 'unbreaking', level: 3 }, { id: 'smite', level: 4 }],
    } as const
    const state = {
      seed: 1,
      bookshelfCount: 15,
      playerLevel: 30,
      lapis: 3,
      item: enchantedItem('diamond_sword'),
    }
    const invalidSeed = { ...state, seed: Number.NaN }
    const invalidShelves = { ...state, bookshelfCount: 16 }
    const insufficientLevel = { ...state, playerLevel: 29 }
    const insufficientLapis = { ...state, lapis: 2 }

    expect(applyEnchantmentOffer(invalidSeed, offer)).toEqual({
      ok: false, state: invalidSeed, reason: 'invalid_state',
    })
    expect(applyEnchantmentOffer(invalidShelves, offer)).toEqual({
      ok: false, state: invalidShelves, reason: 'invalid_state',
    })
    expect(applyEnchantmentOffer(insufficientLevel, offer)).toEqual({
      ok: false, state: insufficientLevel, reason: 'insufficient_level',
    })
    expect(applyEnchantmentOffer(insufficientLapis, offer)).toEqual({
      ok: false, state: insufficientLapis, reason: 'insufficient_lapis',
    })
  })

  it('rejects a generated multi-enchantment offer that conflicts with an existing sword enchantment', () => {
    const offer = {
      levelCost: 30,
      selectionPower: 30,
      lapisCost: 3,
      enchantments: [{ id: 'unbreaking', level: 3 }, { id: 'smite', level: 4 }],
    } as const
    const state = {
      seed: 1,
      bookshelfCount: 15,
      playerLevel: 30,
      lapis: 3,
      item: enchantedItem('diamond_sword', 'sharpness', 1),
    }

    expect(applyEnchantmentOffer(state, offer)).toEqual({
      ok: false,
      state,
      reason: 'conflicting_enchantment',
    })
  })

  it.each([-1, 256])('rejects legacy offer level %s before looking for an item', (level) => {
    const offer = compatibleOffer('diamond_sword')
    const state = {
      seed: offer.seed,
      bookshelfCount: offer.bookshelfCount,
      playerLevel: 30,
      lapis: 3,
      item: null,
    }
    expect(applyEnchantmentOffer(state, offer)).toEqual({ ok: false, state, reason: 'no_item' })
    const rejected = applyEnchantmentOffer(state, {
      ...offer,
      enchantment: { ...offer.enchantment, level },
    })
    expect(rejected).toEqual({ ok: false, state, reason: 'invalid_offer' })
    expect(rejected.state).toBe(state)
  })

  it('rejects no item, forged offers, incompatible items and insufficient resources without mutation', () => {
    const swordOffer = compatibleOffer('diamond_sword')
    const base = {
      seed: swordOffer.seed,
      bookshelfCount: swordOffer.bookshelfCount,
      playerLevel: 30,
      lapis: 3,
      item: enchantedItem('diamond_sword'),
    }
    const cases = [
      [{ ...base, item: null }, swordOffer, 'no_item'],
      [base, { ...swordOffer, requiredPlayerLevel: swordOffer.requiredPlayerLevel + 1 }, 'invalid_offer'],
      [{ ...base, item: enchantedItem('bow') }, swordOffer, 'incompatible_item'],
      [{ ...base, playerLevel: swordOffer.requiredPlayerLevel - 1 }, swordOffer, 'insufficient_level'],
      [{ ...base, lapis: swordOffer.lapisCost - 1 }, swordOffer, 'insufficient_lapis'],
    ] as const
    for (const [state, offer, reason] of cases) {
      const before = JSON.stringify(state)
      const result = applyEnchantmentOffer(state, offer)
      expect(result).toEqual({ ok: false, state, reason })
      expect(result.state).toBe(state)
      expect(JSON.stringify(state)).toBe(before)
    }
  })

  it('rejects invalid resources and invalid item payloads without mutation', () => {
    const offer = compatibleOffer('diamond_sword')
    const invalidState = {
      seed: offer.seed,
      bookshelfCount: 15,
      playerLevel: Number.NaN,
      lapis: 3,
      item: enchantedItem('diamond_sword'),
    }
    expect(applyEnchantmentOffer(invalidState, offer)).toEqual({
      ok: false,
      state: invalidState,
      reason: 'invalid_state',
    })
    for (const invalidPersistedState of [
      { ...invalidState, playerLevel: 30, seed: Number.NaN },
      { ...invalidState, playerLevel: 30, bookshelfCount: Number.POSITIVE_INFINITY },
    ]) {
      expect(applyEnchantmentOffer(invalidPersistedState, offer)).toEqual({
        ok: false,
        state: invalidPersistedState,
        reason: 'invalid_state',
      })
    }
    const invalidItemState = {
      ...invalidState,
      playerLevel: 30,
      item: { ...enchantedItem('diamond_sword'), durability: null },
    }
    expect(applyEnchantmentOffer(invalidItemState, offer)).toEqual({
      ok: false,
      state: invalidItemState,
      reason: 'invalid_item',
    })
  })

  it('rejects an offer forged with an out-of-range slot without regenerating the expected offer', () => {
    const swordOffer = compatibleOffer('diamond_sword')
    const base = {
      seed: swordOffer.seed,
      bookshelfCount: swordOffer.bookshelfCount,
      playerLevel: 30,
      lapis: 3,
      item: enchantedItem('diamond_sword'),
    }
    const forgedSlotOffer = { ...swordOffer, slot: 5 } as unknown as EnchantmentOffer
    expect(applyEnchantmentOffer(base, forgedSlotOffer)).toEqual({
      ok: false,
      state: base,
      reason: 'invalid_offer',
    })
  })

  it('adds a second compatible enchantment to an item that already carries one', () => {
    const offer = compatibleOfferExcluding('diamond_sword', 'unbreaking')
    const state = {
      seed: offer.seed,
      bookshelfCount: offer.bookshelfCount,
      playerLevel: 30,
      lapis: 3,
      item: enchantedItem('diamond_sword', 'unbreaking', 3),
    }
    const result = applyEnchantmentOffer(state, offer)
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('expected successful transaction')
    expect(result.state.item?.enchantments).toContainEqual({ id: 'unbreaking', level: 3 })
    expect(result.state.item?.enchantments).toContainEqual(offer.enchantment)
  })

  it('rejects a mutually exclusive offer without changing the item or resources', () => {
    const offer = conflictingOfferFor('diamond_sword', 'sharpness')
    const state = {
      seed: offer.seed,
      bookshelfCount: offer.bookshelfCount,
      playerLevel: 30,
      lapis: 3,
      item: enchantedItem('diamond_sword', 'sharpness', 1),
    }
    expect(applyEnchantmentOffer(state, offer)).toEqual({
      ok: false,
      state,
      reason: 'conflicting_enchantment',
    })
  })
})

describe('enchantment derivations', () => {
  // These independent arithmetic expectations are for Vanilla Java Edition 26.3.
  // Sources: Sharpness/Smite/Bane https://minecraft.wiki/w/Attack_cooldown#Enchanted_values
  // Power https://minecraft.wiki/w/Power; protection EPF https://minecraft.wiki/w/Armor#Protection_enchantments
  // Efficiency https://minecraft.wiki/w/Breaking; Unbreaking https://minecraft.wiki/w/Unbreaking
  // Fortune https://minecraft.wiki/w/Fortune; Mending https://minecraft.wiki/w/Mending
  // Sweeping Edge https://minecraft.wiki/w/Sweeping_Edge; other utility effects:
  // https://minecraft.wiki/w/Fire_Aspect https://minecraft.wiki/w/Respiration
  // https://minecraft.wiki/w/Frost_Walker https://minecraft.wiki/w/Lure
  // https://minecraft.wiki/w/Thorns https://minecraft.wiki/w/Curse_of_Binding
  // https://minecraft.wiki/w/Curse_of_Vanishing https://minecraft.wiki/w/Depth_Strider
  // https://minecraft.wiki/w/Soul_Speed https://minecraft.wiki/w/Swift_Sneak
  it('applies sharpness and power with inert invalid bases', () => {
    expect(meleeDamageWithEnchantments(7, enchantedItem('diamond_sword', 'sharpness', 5))).toBe(
      7 + 0.5 * 5 + 0.5,
    )
    expect(meleeDamageWithEnchantments(Number.NaN, enchantedItem('diamond_sword', 'sharpness', 1))).toBe(1)
    expect(meleeDamageWithEnchantments(5, enchantedItem('diamond_sword'))).toBe(5)
    expect(bowDamageWithEnchantments(9, enchantedItem('bow', 'power', 5))).toBe(
      Math.ceil(9 * (1 + 0.25 * (5 + 1))),
    )
    expect(bowDamageWithEnchantments(-10, enchantedItem('bow', 'power', 5))).toBe(0)
    // An unenchanted bow must agree with the plain base damage — unlike
    // sharpness and efficiency above, this had no test of its own, and a
    // zero level being read as "at least level 1" (e.g. `level || 1`) would
    // give every unenchanted bow shot a silent 1.5x Power I bonus.
    expect(bowDamageWithEnchantments(9, enchantedItem('bow'))).toBe(9)
  })

  it('stacks armor then clamps protection to twenty levels', () => {
    const armor = [
      enchantedItem('iron_helmet', 'protection', 4),
      enchantedItem('iron_chestplate', 'protection', 4),
      enchantedItem('iron_leggings', 'protection', 4),
      enchantedItem('iron_boots', 'protection', 4),
    ]
    // At ten damage, fifteen armor points with zero toughness leave six
    // damage; Protection IV on four pieces then reduces that by 64%.
    expect(armorDamageWithEnchantments({ amount: 10, cause: 'mob' }, armorPoints(15), armor)).toEqual({
      amount: 2.16,
      cause: 'mob',
    })
    expect(
      armorDamageWithEnchantments({ amount: 10, cause: 'mob' }, armorPoints(0), [...armor, ...armor]).amount,
    ).toBeCloseTo(2)
    expect(
      enchantmentProtectionFactor(
        [...armor, enchantedItem('iron_helmet', 'protection', 4)],
        'generic',
      ),
    ).toBe(1 - 20 / 25)
    // Unenchanted armour must contribute zero protection each, not zero
    // total by coincidence — every armour piece above carries protection 4,
    // so a per-item fallback of "no protection reads as level 1" would still
    // pass those two assertions. An unenchanted four-piece set isolates it:
    // any positive contribution per unenchanted piece changes this amount.
    const unenchantedArmor = armor.map((item) => ({ ...item, enchantments: [] }))
    expect(
      armorDamageWithEnchantments({ amount: 10, cause: 'mob' }, armorPoints(15), unenchantedArmor),
    ).toEqual({ amount: 6, cause: 'mob' })
    // Diamond's toughness of 8 keeps 20 - 4 * 10 / 16 = 17.5 of the 20 armor points.
    expect(armorDamageWithEnchantments({ amount: 10, cause: 'mob' }, armorPoints(20), [], 8).amount)
      .toBeCloseTo(10 * (1 - 17.5 / 25), 10)
    expect(enchantmentProtectionFactor(armor, 'generic')).toBe(1 - 16 / 25)
    expect(
      enchantmentProtectionFactor(
        [enchantedItem('iron_chestplate', 'fire_protection', 4)],
        'fire',
      ),
    ).toBe(1 - 8 / 25)
    expect(
      enchantmentProtectionFactor(
        [enchantedItem('iron_chestplate', 'blast_protection', 3)],
        'explosion',
      ),
    ).toBe(1 - 6 / 25)
    expect(
      enchantmentProtectionFactor(
        [enchantedItem('iron_chestplate', 'projectile_protection', 4)],
        'projectile',
      ),
    ).toBe(1 - 8 / 25)
    expect(armorDamageWithEnchantments(
      { amount: 10, cause: 'explosion' },
      armorPoints(0),
      [enchantedItem('iron_chestplate', 'blast_protection', 4)],
    )).toEqual({ amount: 10 * (1 - 8 / 25), cause: 'explosion' })
    expect(armorDamageWithEnchantments(
      { amount: 10, cause: 'projectile' },
      armorPoints(0),
      [enchantedItem('iron_chestplate', 'projectile_protection', 4)],
    )).toEqual({ amount: 10 * (1 - 8 / 25), cause: 'projectile' })
    expect(
      enchantmentProtectionFactor(
        [enchantedItem('iron_boots', 'feather_falling', 4)],
        'fall',
      ),
    ).toBe(1 - 12 / 25)
    expect(
      armorDamageWithEnchantments({ amount: 10, cause: 'fall' }, armorPoints(15), [
        enchantedItem('iron_boots', 'feather_falling', 4),
      ]),
    ).toEqual({ amount: 5.2, cause: 'fall' })
    expect(enchantmentProtectionFactor(armor, 'unprotected')).toBe(1)
    expect(armorDamageWithEnchantments({ amount: 10, cause: 'generic' }, armorPoints(15), armor)).toEqual({
      amount: 10,
      cause: 'generic',
    })
    expect(armorDamageWithEnchantments(
      { amount: 10, cause: 'lava' },
      armorPoints(15),
      [enchantedItem('iron_chestplate', 'fire_protection', 4)],
    ).amount).toBeCloseTo(4.08)
  })

  it('applies efficiency and clamps invalid mining bases', () => {
    const tool = enchantedItem('diamond_pickaxe', 'efficiency', 5)
    expect(miningSpeedWithEnchantments(8, tool)).toBe(34)
    expect(miningSpeedWithEnchantments(Number.NaN, tool)).toBe(27)
    expect(miningSpeedWithEnchantments(8, tool, false)).toBe(8)
    expect(miningSpeedWithEnchantments(8, enchantedItem('diamond_pickaxe'))).toBe(8)
  })

  it('uses one injected roll per durability point and conservatively applies missing or invalid rolls', () => {
    const tool = enchantedItem('diamond_pickaxe', 'unbreaking', 3)
    expect(durabilityWearWithEnchantments(5, tool, [0, 0.74, 0.75, 0.99, Number.NaN])).toBe(3)
    const armor = enchantedItem('iron_chestplate', 'unbreaking', 3)
    expect(durabilityWearWithEnchantments(3, armor, [0, 0.299, 0.3])).toBe(1)
    expect(durabilityWearWithEnchantments(1, tool, [-Number.EPSILON])).toBe(1)
    expect(durabilityWearWithEnchantments(1, tool, [1])).toBe(1)
    expect(durabilityWearWithEnchantments(-1, tool, [])).toBe(0)
    expect(durabilityWearWithEnchantments(3, enchantedItem('diamond_pickaxe'), [])).toBe(3)
    expect(durabilityWearWithEnchantments(Number.NaN, tool, [])).toBe(0)
  })

  it('uses deterministic Fortune rolls and clamps invalid base counts', () => {
    const tool = enchantedItem('diamond_pickaxe', 'fortune', 3)
    expect(fortuneDropCountWithEnchantments(1, tool, 0)).toBe(1)
    expect(fortuneDropCountWithEnchantments(1, tool, 0.399999999)).toBe(1)
    expect(fortuneDropCountWithEnchantments(1, tool, 0.4)).toBe(2)
    expect(fortuneDropCountWithEnchantments(1, tool, 0.6)).toBe(3)
    expect(fortuneDropCountWithEnchantments(1, tool, 0.8)).toBe(4)
    expect(fortuneDropCountWithEnchantments(2, tool, 0.8)).toBe(8)
    expect(fortuneDropCountWithEnchantments(1, tool, -Number.EPSILON)).toBe(1)
    expect(fortuneDropCountWithEnchantments(1, tool, 1)).toBe(1)
    expect(fortuneDropCountWithEnchantments(Number.NaN, tool, 0)).toBe(0)
    expect(fortuneDropCountWithEnchantments(2.9, enchantedItem('diamond_pickaxe'), 0)).toBe(2)
  })

  it('resolves matching damage enchantments and ignores mismatched mob categories', () => {
    const smite = enchantedItem('diamond_sword', 'smite', 3)
    const bane = enchantedItem('diamond_sword', 'bane_of_arthropods', 2)
    expect(meleeDamageWithEnchantments(7, smite, 'undead')).toBe(7 + 2.5 * 3)
    expect(meleeDamageWithEnchantments(7, smite, 'arthropod')).toBe(7)
    expect(meleeDamageWithEnchantments(7, bane, 'arthropod')).toBe(7 + 2.5 * 2)
    expect(meleeDamageWithEnchantments(7, bane, 'undead')).toBe(7)
  })

  it('reads short ids and namespaced kernel component keys', () => {
    const item = enchantedItem('bow', 'power', 2)
    const kernelComponent = Result.getOrThrow(enchantmentComponentOf(item))
    expect(kernelComponent).toEqual({ 'minecraft:power': 2 })
    expect(enchantmentLevel(kernelComponent, 'power')).toBe(2)
    expect(enchantmentLevel(component([['power', 2]]), 'power')).toBe(2)
    expect(enchantmentLevel(component([['power', 0]]), 'power')).toBe(0)
    expect(enchantmentLevel(component([['power', 255]]), 'power')).toBe(255)
  })

  it('builds kernel components through the checked enchantment constructor', () => {
    const componentOfLevel = (level: number) =>
      enchantmentComponentOf({
        item: 'bow',
        durability: durabilityForItem('bow'),
        enchantments: [{ id: 'power', level }],
      })

    FastCheck.assert(
      FastCheck.property(FastCheck.integer({ min: -1, max: 256 }), (level) => {
        const result = componentOfLevel(level)
        const withinKernelRange = level >= 0 && level <= 255
        return Result.isFailure(result)
          ? !withinKernelRange
          : withinKernelRange && isEnchantmentsComponent(result.success)
      }),
    )

    expect(Result.isSuccess(componentOfLevel(0))).toBe(true)
    expect(Result.isSuccess(componentOfLevel(255))).toBe(true)
    expect(Result.isFailure(componentOfLevel(-1))).toBe(true)
    expect(Result.isFailure(componentOfLevel(256))).toBe(true)
  })

  it('provides vanilla effect inputs for weapon, fishing, underwater, and utility consumers', () => {
    const sword = component([
      ['fire_aspect', 2],
      ['looting', 3],
      ['knockback', 2],
      ['sweeping_edge', 2],
    ])
    const bow = component([['flame', 1], ['punch', 2], ['infinity', 1]])
    const helmet = component([['respiration', 3], ['aqua_affinity', 1]])
    const boots = component([['frost_walker', 2]])
    const rod = component([['luck_of_the_sea', 3], ['lure', 2]])
    const silkTool = component([['silk_touch', 1]])
    const leggings = component([['swift_sneak', 3], ['binding_curse', 1]])
    const bootsWithMovement = component([['depth_strider', 3], ['soul_speed', 2]])
    const thornsArmor = component([['thorns', 2], ['vanishing_curse', 1]])

    expect(fireAspectDurationTicks(sword)).toBe(2 * 80)
    expect(lootingLevel(sword)).toBe(3)
    expect(knockbackLevel(sword)).toBe(2)
    expect(sweepingEdgeDamageMultiplier(sword)).toBe(2 / 3)
    expect(flameDurationTicks(bow)).toBe(100)
    expect(flameDurationTicks([])).toBe(0)
    expect(punchKnockbackBonus(bow)).toBe(3 * 2)
    expect(infinityPreventsArrowConsumption(bow)).toBe(true)
    expect(respirationAirConsumptionChance(helmet)).toBe(1 / 4)
    expect(respirationBonusAirTicks(helmet)).toBe(3 * 300)
    expect(aquaAffinityEnabled(helmet)).toBe(true)
    expect(frostWalkerFreezeRadius(boots)).toBe(2 + 2)
    expect(luckOfTheSeaLevel(rod)).toBe(3)
    expect(lureWaitReductionTicks(rod)).toBe(2 * 100)
    expect(silkTouchEnabled(silkTool)).toBe(true)
    expect(depthStriderLevel(bootsWithMovement)).toBe(3)
    expect(soulSpeedLevel(bootsWithMovement)).toBe(2)
    expect(swiftSneakLevel(leggings)).toBe(3)
    expect(thornsRetaliationChance(thornsArmor)).toBe(0.15 * 2)
    expect(bindingCurseBlocksRemoval(leggings)).toBe(true)
    expect(vanishingCurseRemovesOnDeath(thornsArmor)).toBe(true)
  })

  it('selects one Mending candidate, repairs at two durability per XP and returns unused XP', () => {
    const candidates: ReadonlyArray<MendingRepairCandidate> = [
      {
        slot: 'main_hand',
        durability: { current: 90, max: 100 },
        enchantments: component([['mending', 1]]),
      },
      {
        slot: 'chest',
        durability: { current: 96, max: 100 },
        enchantments: component([['mending', 1]]),
      },
      {
        slot: 'feet',
        durability: { current: 50, max: 100 },
        enchantments: component([['unbreaking', 3]]),
      },
    ]
    const result = mendOneItem(
      candidates,
      experienceAmount(3),
      interpolationFraction(0.5),
    )
    expect(result).toEqual({
      repairedCandidate: {
        ...candidates[1],
        durability: { current: 100, max: 100 },
      },
      selectedSlot: 'chest',
      xpConsumed: 2,
      xpRemaining: 1,
    })
    expect(candidates[1]?.durability).toEqual({ current: 96, max: 100 })
    expect(mendingDurabilityRepairPoints(mendingExperiencePoints(3))).toBe(6)

    const fullyConsumed = mendOneItem(
      [candidates[0]!],
      experienceAmount(2),
      interpolationFraction(0),
    )
    expect(fullyConsumed.xpConsumed).toBe(2)
    expect(fullyConsumed.xpRemaining).toBe(0)
    expect(Result.isSuccess(
      Schema.decodeUnknownResult(MendingExperiencePointsSchema)(fullyConsumed.xpRemaining),
    )).toBe(true)
  })

  it('uses finite Mending XP boundaries and keeps invalid runtime values out of the repair total', () => {
    for (const value of [0, 1, Number.MAX_SAFE_INTEGER]) {
      expect(Result.isSuccess(Schema.decodeUnknownResult(MendingExperiencePointsSchema)(value))).toBe(true)
    }
    for (const value of [-1, Number.MAX_SAFE_INTEGER + 1, Number.POSITIVE_INFINITY]) {
      expect(Result.isFailure(Schema.decodeUnknownResult(MendingExperiencePointsSchema)(value))).toBe(true)
    }

    expect(mendingDurabilityRepairPoints(mendingExperiencePoints(0))).toBe(0)
    expect(mendingDurabilityRepairPoints(mendingExperiencePoints(Number.MAX_SAFE_INTEGER))).toBe(
      Number.MAX_SAFE_INTEGER * 2,
    )
    expect(mendingDurabilityRepairPoints(
      Number.POSITIVE_INFINITY as Parameters<typeof mendingDurabilityRepairPoints>[0],
    )).toBe(0)
  })

  it('keeps Mending roll bounds half-open and leaves XP untouched without eligible items', () => {
    const eligible: MendingRepairCandidate = {
      slot: 'main_hand',
      durability: { current: 0, max: 10 },
      enchantments: component([['mending', 1]]),
    }
    expect(mendOneItem([eligible], experienceAmount(3), interpolationFraction(0)).selectedSlot)
      .toBe('main_hand')
    expect(mendOneItem(
      [eligible],
      experienceAmount(3),
      interpolationFraction(1 - Number.EPSILON),
    ).selectedSlot).toBe('main_hand')
    expect(mendOneItem(
      [eligible],
      experienceAmount(3),
      uncheckedInterpolationFraction(-Number.EPSILON),
    )).toEqual({
      repairedCandidate: undefined,
      selectedSlot: undefined,
      xpConsumed: 0,
      xpRemaining: 3,
    })
    expect(mendOneItem(
      [eligible],
      experienceAmount(3),
      uncheckedInterpolationFraction(1),
    )).toEqual({
      repairedCandidate: undefined,
      selectedSlot: undefined,
      xpConsumed: 0,
      xpRemaining: 3,
    })
    expect(mendOneItem([], experienceAmount(3), interpolationFraction(0))).toEqual({
      repairedCandidate: undefined,
      selectedSlot: undefined,
      xpConsumed: 0,
      xpRemaining: 3,
    })

    const unsafeExperience = (Number.MAX_SAFE_INTEGER + 1) as ExperienceAmount
    const invalid = mendOneItemFromExperience([eligible], unsafeExperience, interpolationFraction(0))
    expect(Result.isFailure(invalid)).toBe(true)
    if (Result.isFailure(invalid)) expect(invalid.failure._tag).toBe('BrandError')

    expect(mendOneItemFromExperience(
      [eligible],
      Number.POSITIVE_INFINITY as ExperienceAmount,
      interpolationFraction(0),
    )).toEqual(Result.succeed({
      repairedCandidate: undefined,
      selectedSlot: undefined,
      xpConsumed: 0,
      xpRemaining: 0,
    }))
  })

  it('satisfies independent fast-check properties for public calculations', () => {
    FastCheck.assert(
      FastCheck.property(FastCheck.integer({ min: 0, max: 255 }), (level) => {
        expect(enchantmentLevel(component([['power', level]]), 'power')).toBe(level)
      }),
    )
    FastCheck.assert(
      FastCheck.property(FastCheck.integer({ min: 0, max: 255 }), (level) => {
        const factor = enchantmentProtectionFactor([component([['protection', level]])], 'generic')
        const decoded = Schema.decodeUnknownResult(EnchantmentDamageMultiplierSchema)(factor)
        return Result.isSuccess(decoded) && decoded.success === 1 - Math.min(20, level) / 25
      }),
    )
    FastCheck.assert(
      FastCheck.property(FastCheck.integer({ min: 0, max: 3 }), (level) => {
        const source = component([
          ['respiration', level],
          ['thorns', level],
          ['sweeping_edge', level],
          ['frost_walker', level],
        ])
        const respirationChance = Schema.decodeUnknownResult(EnchantmentChanceSchema)(
          respirationAirConsumptionChance(source),
        )
        const thornsChance = Schema.decodeUnknownResult(EnchantmentChanceSchema)(
          thornsRetaliationChance(source),
        )
        const sweepingFraction = Schema.decodeUnknownResult(SweepingEdgeDamageMultiplierSchema)(
          sweepingEdgeDamageMultiplier(source),
        )
        const freezeRadius = Schema.decodeUnknownResult(FrostWalkerFreezeRadiusSchema)(
          frostWalkerFreezeRadius(source),
        )
        const repairPoints = Schema.decodeUnknownResult(MendingDurabilityRepairPointsSchema)(
          mendingDurabilityRepairPoints(mendingExperiencePoints(level)),
        )
        return Result.isSuccess(respirationChance) &&
          respirationChance.success === 1 / (level + 1) &&
          Result.isSuccess(thornsChance) && thornsChance.success === 0.15 * level &&
          Result.isSuccess(sweepingFraction) &&
          sweepingFraction.success === (level === 0 ? 0 : level / (level + 1)) &&
          Result.isSuccess(freezeRadius) &&
          freezeRadius.success === (level === 0 ? 0 : 2 + level) &&
          Result.isSuccess(repairPoints) && repairPoints.success === level * 2
      }),
    )
    FastCheck.assert(
      FastCheck.property(
        FastCheck.integer({ min: 0, max: 100 }),
        FastCheck.integer({ min: 1, max: 5 }),
        (base, level) => {
          expect(meleeDamageWithEnchantments(base, enchantedItem('diamond_sword', 'sharpness', level))).toBe(
            base + 0.5 * level + 0.5,
          )
        },
      ),
    )
    FastCheck.assert(
      FastCheck.property(
        FastCheck.integer({ min: 0, max: 100 }),
        FastCheck.integer({ min: 0, max: 5 }),
        (base, level) => {
          const expected = level === 0 ? base : Math.ceil(base * (1 + 0.25 * (level + 1)))
          expect(bowDamageWithEnchantments(base, enchantedItem('bow', level === 0 ? undefined : 'power', level))).toBe(
            expected,
          )
        },
      ),
    )
    FastCheck.assert(
      FastCheck.property(
        FastCheck.integer({ min: 0, max: 40 }),
        FastCheck.integer({ min: 1, max: 5 }),
        (base, level) => {
          expect(miningSpeedWithEnchantments(base, enchantedItem('diamond_pickaxe', 'efficiency', level))).toBe(
            (base > 0 ? base : 1) + level * level + 1,
          )
          expect(miningSpeedWithEnchantments(base, enchantedItem('diamond_pickaxe', 'efficiency', level), false)).toBe(
            base > 0 ? base : 1,
          )
        },
      ),
    )
    FastCheck.assert(
      FastCheck.property(
        FastCheck.integer({ min: 1, max: 3 }),
        FastCheck.double({ min: 0, max: 0.999999, noNaN: true }),
        FastCheck.integer({ min: 1, max: 32 }),
        (level, roll, base) => {
          const drops = fortuneDropCountWithEnchantments(
            base,
            enchantedItem('diamond_pickaxe', 'fortune', level),
            roll,
          )
          expect(drops).toBeGreaterThanOrEqual(base)
          expect(drops).toBeLessThanOrEqual(base * (level + 1))
          expect(drops % base).toBe(0)
        },
      ),
    )
    FastCheck.assert(
      FastCheck.property(
        FastCheck.integer({ min: 1, max: 3 }),
        FastCheck.array(FastCheck.double({ min: 0, max: 0.999999, noNaN: true }), {
          minLength: 0,
          maxLength: 20,
        }),
        (level, rolls) => {
          const threshold = 0.4 * (level / (level + 1))
          const expectedWear = rolls.filter((roll) => roll >= threshold).length
          const armor = enchantedItem('iron_chestplate', 'unbreaking', level)
          expect(durabilityWearWithEnchantments(rolls.length, armor, rolls, 'armor')).toBe(expectedWear)
        },
      ),
    )
    FastCheck.assert(
      FastCheck.property(
        FastCheck.integer({ min: 1, max: 80 }),
        FastCheck.integer({ min: 0, max: 100 }),
        FastCheck.integer({ min: 1, max: 40 }),
        (missing, current, xp) => {
          const candidate: MendingRepairCandidate = {
            slot: 'main_hand',
            durability: { current, max: current + missing },
            enchantments: component([['mending', 1]]),
          }
          const repaired = Math.min(missing, xp * 2)
          const used = Math.ceil(repaired / 2)
          const result = mendOneItem(
            [candidate],
            experienceAmount(xp),
            interpolationFraction(0),
          )
          expect(result.repairedCandidate?.durability?.current).toBe(current + repaired)
          expect(result.xpConsumed).toBe(used)
          expect(result.xpRemaining).toBe(xp - used)
          expect(Result.isSuccess(
            Schema.decodeUnknownResult(MendingExperiencePointsSchema)(result.xpConsumed),
          )).toBe(true)
          expect(Result.isSuccess(
            Schema.decodeUnknownResult(MendingExperiencePointsSchema)(result.xpRemaining),
          )).toBe(true)
        },
      ),
    )
  })
})
