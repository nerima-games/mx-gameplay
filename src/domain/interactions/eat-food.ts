import {
  ITEM_TYPES,
  EffectAmplifier,
  consumableComponentOf,
  foodDefinitionOf,
  VANILLA_FOOD_DEFINITIONS,
  type EffectAmplifier as EffectAmplifierValue,
  type FoodDefinition,
  type FoodStatusEffectName,
  type ItemType,
} from '@nerima-games/mc-kernel'
import { Brand, Result } from 'effect'
import type { PlayerVitals } from '../in-memory-vitals.js'
import {
  persistentStatusEffectApplicationFromValidatedFields,
  type ValidatedPersistentStatusEffectApplication,
} from '../status-effect.js'

/** Nutrition passed to the vitals service after an item has been consumed. */
export type FoodProperties = {
  readonly foodPoints: number
  readonly saturationModifier: number
}

const foodPropertiesOf = (food: FoodDefinition): FoodProperties => ({
  foodPoints: food.nutrition,
  saturationModifier: food.saturation / (2 * food.nutrition),
})

/** Food values follow the kernel's canonical vanilla definitions. */
const foodProperties: Partial<Record<ItemType, FoodProperties>> = {}
for (const definition of VANILLA_FOOD_DEFINITIONS) {
  foodProperties[definition.item] = foodPropertiesOf(definition)
}
export const FOOD_PROPERTIES: Readonly<Partial<Record<ItemType, FoodProperties>>> = foodProperties

type FoodKernel014Override = {
  readonly alwaysEdible?: true
  readonly effectAmplifiers?: Partial<Record<FoodStatusEffectName, EffectAmplifierValue>>
}

// mc-kernel #95 (https://github.com/nerima-games/mc-kernel/pull/95) fixes these
// two vanilla-data errors in 0.16.0. Remove the entries when gameplay upgrades
// to that pin. Pufferfish Nausea I stores
// amplifier 1 (which means Nausea II); honey_bottle is marked not always edible,
// though vanilla allows it at full hunger.
const FOOD_KERNEL_014_OVERRIDES: Readonly<Partial<Record<ItemType, FoodKernel014Override>>> = {
  pufferfish: { effectAmplifiers: { nausea: EffectAmplifier(0) } },
  honey_bottle: { alwaysEdible: true },
}

const foodEffectAmplifierOf = (
  food: FoodDefinition,
  effect: Extract<FoodDefinition['effects'][number], { readonly kind: 'status' }>,
): EffectAmplifierValue => FOOD_KERNEL_014_OVERRIDES[food.item]?.effectAmplifiers?.[effect.name] ?? effect.amplifier

const effectsOfFood = (
  food: FoodDefinition,
  effectRoll: number,
): ReadonlyArray<ValidatedPersistentStatusEffectApplication> => food.effects.flatMap<ValidatedPersistentStatusEffectApplication>((effect) => {
  if (effect.chance < 1 && !(effectRoll < effect.chance)) {
    return []
  }

  if (effect.kind === 'remove') {
    return [persistentStatusEffectApplicationFromValidatedFields({ type: effect.name, durationSecs: 0 })]
  }
  if (effect.kind === 'teleport') {
    return []
  }

  return [persistentStatusEffectApplicationFromValidatedFields({
    type: effect.name,
    amplifier: foodEffectAmplifierOf(food, effect),
    durationSecs: effect.durationSecs,
  })]
})

export type FoodUseRequest = {
  readonly held: ItemType
  readonly vitals: Pick<PlayerVitals, 'healthPoints' | 'hungerPoints' | 'maxHungerPoints'>
  readonly effectRoll?: number
}

/** The host consumes inventory only for the `consume` outcome. */
export type FoodUseOutcome =
  | ({
      readonly _tag: 'consume'
      readonly count: 1
      readonly effects: ReadonlyArray<ValidatedPersistentStatusEffectApplication>
      /** Remove every active status effect before applying `effects`. */
      readonly clearsEffects: boolean
    } & FoodProperties)
  | { readonly _tag: 'notFood' }
  | { readonly _tag: 'full' }
  | { readonly _tag: 'dead' }

type InvalidFoodItemValue = string & Brand.Brand<'InvalidFoodItemValue'>
const makeInvalidFoodItemValue = Brand.nominal<InvalidFoodItemValue>()
export type InvalidFoodItemId = Readonly<{ _tag: 'InvalidFoodItemId'; itemId: InvalidFoodItemValue }>

const KNOWN_ITEM_IDS: ReadonlySet<string> = new Set<string>(ITEM_TYPES)

/** Decide whether normal item use should eat or drink the held item. */
export const resolveFoodUse = ({
  held,
  vitals,
  effectRoll = 1,
}: FoodUseRequest): Result.Result<FoodUseOutcome, InvalidFoodItemId> => {
  if (!KNOWN_ITEM_IDS.has(held)) {
    return Result.fail({ _tag: 'InvalidFoodItemId', itemId: makeInvalidFoodItemValue(String(held)) })
  }

  if (vitals.healthPoints <= 0) {
    return Result.succeed({ _tag: 'dead' })
  }

  const consumable = consumableComponentOf(held)
  if (consumable === undefined) {
    return Result.succeed({ _tag: 'notFood' })
  }
  const clearsEffects = consumable.onConsumeEffects.some(({ type }) => type === 'minecraft:clear_all_effects')

  const definition = foodDefinitionOf(held)
  if (definition === undefined) {
    return Result.succeed({
      _tag: 'consume',
      count: 1,
      effects: [],
      clearsEffects,
      foodPoints: 0,
      saturationModifier: 0,
    })
  }

  if (
    !definition.canAlwaysEat &&
    FOOD_KERNEL_014_OVERRIDES[held]?.alwaysEdible !== true &&
    vitals.hungerPoints >= vitals.maxHungerPoints
  ) {
    return Result.succeed({ _tag: 'full' })
  }

  return Result.succeed({
    _tag: 'consume',
    count: 1,
    effects: effectsOfFood(definition, effectRoll),
    clearsEffects,
    ...foodPropertiesOf(definition),
  })
}
