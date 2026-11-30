import { ITEM_TYPES, type DeltaTimeSecs, type ItemType } from '@nerima-games/mc-kernel'
import { Effect, Schema } from 'effect'
import {
  addStoredStack,
  BrewingServiceStateSchema,
  durabilityForItem,
  PlayerStorageSnapshotSchema,
  ReplicatedOwnerIdSchema,
  setBrewingBottle,
  WorldCommitCoordinator,
  type ReplicatedOwnerId,
  type BrewingServiceError,
} from '@nerima-games/mc-sim'
import type { StatusEffectApplication } from './status-effect.js'

const BrewingBottleIndexSchema: Schema.Codec<number, number> = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 2 }),
)
const PositiveStackCountSchema: Schema.Codec<number, number> = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
)
const NonNegativeStackCountSchema: Schema.Codec<number, number> = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
)

export type BrewingBottleCollectionRequest = Readonly<{
  brewingOwnerId: ReplicatedOwnerId
  playerStorageOwnerId: ReplicatedOwnerId
  bottleIndex: Schema.Schema.Type<typeof BrewingBottleIndexSchema>
}>

export const BrewingBottleCollectionRequestSchema: Schema.ConstraintDecoder<
  BrewingBottleCollectionRequest
> = Schema.Struct({
  brewingOwnerId: ReplicatedOwnerIdSchema,
  playerStorageOwnerId: ReplicatedOwnerIdSchema,
  bottleIndex: BrewingBottleIndexSchema,
})

export type BrewingBottleCollectionResult =
  | {
      readonly _tag: 'Collected'
      readonly item: ItemType
      readonly count: Schema.Schema.Type<typeof PositiveStackCountSchema>
      readonly remainingCount: Schema.Schema.Type<typeof NonNegativeStackCountSchema>
    }
  | { readonly _tag: 'Empty' }
  | { readonly _tag: 'InvalidOwners' }
  | { readonly _tag: 'InvalidSlot' }
  | { readonly _tag: 'StaleSnapshot' }
  | {
      readonly _tag: 'InventoryFull'
      readonly item: ItemType
      readonly count: Schema.Schema.Type<typeof PositiveStackCountSchema>
    }
  | { readonly _tag: 'InvalidStack' }

export const BrewingBottleCollectionResultSchema: Schema.ConstraintDecoder<
  BrewingBottleCollectionResult
> = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal('Collected'),
    item: Schema.Literals(ITEM_TYPES),
    count: PositiveStackCountSchema,
    remainingCount: NonNegativeStackCountSchema,
  }),
  Schema.Struct({ _tag: Schema.Literal('Empty') }),
  Schema.Struct({ _tag: Schema.Literal('InvalidOwners') }),
  Schema.Struct({ _tag: Schema.Literal('InvalidSlot') }),
  Schema.Struct({ _tag: Schema.Literal('StaleSnapshot') }),
  Schema.Struct({
    _tag: Schema.Literal('InventoryFull'),
    item: Schema.Literals(ITEM_TYPES),
    count: PositiveStackCountSchema,
  }),
  Schema.Struct({ _tag: Schema.Literal('InvalidStack') }),
])

export const BREWING_INGREDIENTS = ['nether_wart', 'sugar', 'spider_eye', 'ghast_tear', 'glistering_melon_slice', 'glowstone_dust', 'redstone_dust'] as const
export type BrewingIngredient = (typeof BREWING_INGREDIENTS)[number]

export const POTION_TYPES = ['awkward', 'speed', 'speed_ii', 'speed_long', 'poison', 'regeneration', 'healing', 'healing_ii'] as const
export type PotionType = (typeof POTION_TYPES)[number]
export type BrewingBottle = 'water_bottle' | { readonly potion: PotionType }

export type BrewingItem = Extract<
  ItemType,
  | 'blaze_powder'
  | BrewingIngredient
  | 'water_bottle'
  | 'awkward_potion'
  | 'potion_of_swiftness'
  | 'potion_of_swiftness_ii'
  | 'potion_of_swiftness_long'
  | 'potion_of_poison'
  | 'potion_of_regeneration'
  | 'potion_of_healing'
  | 'potion_of_healing_ii'
>

export type BrewingStack = {
  readonly item: BrewingItem
  readonly count: 1
}

export type BrewingRecipe = {
  readonly bottle: BrewingBottle
  readonly ingredient: BrewingIngredient
  readonly output: PotionType
}

export type BrewingStandState = {
  readonly fuelUnits: number
  readonly bottle: BrewingBottle | undefined
  readonly ingredient: BrewingIngredient | undefined
  readonly brewing: { readonly output: PotionType; readonly remainingSecs: number } | undefined
}

export type BrewingTransferResult =
  | { readonly _tag: 'Accepted'; readonly consumed: BrewingStack }
  | { readonly _tag: 'Rejected'; readonly reason: 'Occupied' | 'Empty' | 'Brewing' | 'InvalidRecipe' }

export type BrewingCollectionResult =
  | { readonly _tag: 'Collected'; readonly returned: BrewingStack }
  | { readonly _tag: 'Rejected'; readonly reason: 'Empty' | 'Brewing' }

export type BrewingDrinkResult =
  | { readonly _tag: 'Consumed'; readonly consumed: BrewingStack; readonly effect: StatusEffectApplication }
  | { readonly _tag: 'Rejected'; readonly reason: 'Empty' | 'Brewing' | 'NoEffect' }

export const BREWING_DURATION_SECS = 20
export const POTION_EFFECT_DURATION_SECS: Readonly<Record<'speed' | 'poison' | 'regeneration', number>> = {
  speed: 180,
  poison: 45,
  regeneration: 45,
}

export const potionItem: Readonly<Record<PotionType, BrewingItem>> = {
  awkward: 'awkward_potion',
  speed: 'potion_of_swiftness',
  speed_ii: 'potion_of_swiftness_ii',
  speed_long: 'potion_of_swiftness_long',
  poison: 'potion_of_poison',
  regeneration: 'potion_of_regeneration',
  healing: 'potion_of_healing',
  healing_ii: 'potion_of_healing_ii',
}

export const emptyBrewingStandState = (): BrewingStandState => ({
  fuelUnits: 0,
  bottle: undefined,
  ingredient: undefined,
  brewing: undefined,
})

export const copyBrewingStandState = (state: BrewingStandState): BrewingStandState => ({
  fuelUnits: Math.max(0, Math.floor(state.fuelUnits)),
  bottle: typeof state.bottle === 'object' ? { ...state.bottle } : state.bottle,
  ingredient: state.ingredient,
  brewing: state.brewing === undefined ? undefined : { ...state.brewing },
})

export const brewingOutput = (
  bottle: BrewingBottle,
  ingredient: BrewingIngredient,
): PotionType | undefined => {
  if (bottle === 'water_bottle') return ingredient === 'nether_wart' ? 'awkward' : undefined
  if (bottle.potion === 'awkward') {
    if (ingredient === 'sugar') return 'speed'
    if (ingredient === 'spider_eye') return 'poison'
    if (ingredient === 'ghast_tear') return 'regeneration'
    if (ingredient === 'glistering_melon_slice') return 'healing'
    if (ingredient === 'glowstone_dust') return 'healing'
    return undefined
  }
  if (bottle.potion === 'speed') {
    if (ingredient === 'glowstone_dust') return 'speed_ii'
    if (ingredient === 'redstone_dust') return 'speed_long'
    return undefined
  }
  if (bottle.potion === 'healing') {
    return ingredient === 'glowstone_dust' ? 'healing_ii' : undefined
  }
  return undefined
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isPotionType = (value: unknown): value is PotionType =>
  typeof value === 'string' && POTION_TYPES.includes(value as PotionType)

const isBrewingIngredient = (value: unknown): value is BrewingIngredient =>
  typeof value === 'string' && BREWING_INGREDIENTS.includes(value as BrewingIngredient)

const isBrewingBottle = (value: unknown): value is BrewingBottle =>
  value === 'water_bottle' || (isRecord(value) && isPotionType(value['potion']))

export const isValidBrewingStandState = (
  value: unknown,
): value is BrewingStandState => {
  const fuelUnits = isRecord(value) ? value['fuelUnits'] : undefined
  const bottle = isRecord(value) ? value['bottle'] : undefined
  const ingredient = isRecord(value) ? value['ingredient'] : undefined
  const brewing = isRecord(value) ? value['brewing'] : undefined
  if (
    !isRecord(value) ||
    typeof fuelUnits !== 'number' ||
    !Number.isSafeInteger(fuelUnits) ||
    fuelUnits < 0 ||
    !(bottle === undefined || isBrewingBottle(bottle)) ||
    !(ingredient === undefined || isBrewingIngredient(ingredient))
  ) {
    return false
  }

  if (brewing === undefined) {
    return (
      bottle === undefined ||
      ingredient === undefined ||
      brewingOutput(bottle, ingredient) !== undefined
    )
  }

  if (
    !isRecord(brewing) ||
    !isPotionType(brewing['output']) ||
    typeof brewing['remainingSecs'] !== 'number' ||
    !Number.isFinite(brewing['remainingSecs']) ||
    brewing['remainingSecs'] <= 0 ||
    bottle === undefined ||
    ingredient !== undefined
  ) {
    return false
  }

  return true
}

export const acceptBrewingFuel = (
  state: BrewingStandState,
): readonly [BrewingStandState, BrewingTransferResult] => [
  { ...state, fuelUnits: state.fuelUnits + 1 },
  { _tag: 'Accepted', consumed: { item: 'blaze_powder', count: 1 } },
]

export const acceptBrewingBottle = (
  state: BrewingStandState,
  bottle: BrewingBottle,
): readonly [BrewingStandState, BrewingTransferResult] => {
  if (state.bottle !== undefined) return [state, { _tag: 'Rejected', reason: 'Occupied' }]
  if (state.ingredient !== undefined && brewingOutput(bottle, state.ingredient) === undefined) {
    return [state, { _tag: 'Rejected', reason: 'InvalidRecipe' }]
  }
  const item = bottle === 'water_bottle' ? bottle : potionItem[bottle.potion]
  return [{ ...state, bottle }, { _tag: 'Accepted', consumed: { item, count: 1 } }]
}

export const acceptBrewingIngredient = (
  state: BrewingStandState,
  ingredient: BrewingIngredient,
): readonly [BrewingStandState, BrewingTransferResult] => {
  if (state.brewing !== undefined) return [state, { _tag: 'Rejected', reason: 'Brewing' }]
  if (state.ingredient !== undefined) return [state, { _tag: 'Rejected', reason: 'Occupied' }]
  if (state.bottle !== undefined && brewingOutput(state.bottle, ingredient) === undefined) {
    return [state, { _tag: 'Rejected', reason: 'InvalidRecipe' }]
  }
  return [
    { ...state, ingredient },
    { _tag: 'Accepted', consumed: { item: ingredient, count: 1 } },
  ]
}

export const collectBrewingBottle = (
  state: BrewingStandState,
): readonly [BrewingStandState, BrewingCollectionResult] => {
  if (state.brewing !== undefined) return [state, { _tag: 'Rejected', reason: 'Brewing' }]
  if (state.bottle === undefined) return [state, { _tag: 'Rejected', reason: 'Empty' }]
  const item = state.bottle === 'water_bottle' ? state.bottle : potionItem[state.bottle.potion]
  return [{ ...state, bottle: undefined }, { _tag: 'Collected', returned: { item, count: 1 } }]
}

export const collectBrewingBottleWithStorage = (
  request: BrewingBottleCollectionRequest,
): Effect.Effect<
  BrewingBottleCollectionResult,
  BrewingServiceError,
  WorldCommitCoordinator
> =>
  Effect.gen(function* () {
    const coordinator = yield* WorldCommitCoordinator
    if (request.brewingOwnerId === request.playerStorageOwnerId) {
      return { _tag: 'InvalidOwners' as const }
    }
    if (
      !Number.isSafeInteger(request.bottleIndex) ||
      request.bottleIndex < 0 ||
      request.bottleIndex > 2
    ) {
      return { _tag: 'InvalidSlot' as const }
    }

    const brewingSnapshot = yield* coordinator.snapshot(
      request.brewingOwnerId,
      BrewingServiceStateSchema,
    )
    const storageSnapshot = yield* coordinator.snapshot(
      request.playerStorageOwnerId,
      PlayerStorageSnapshotSchema,
    )
    if (brewingSnapshot.revision !== storageSnapshot.revision) {
      return { _tag: 'StaleSnapshot' as const }
    }

    const bottle = brewingSnapshot.state.bottles[request.bottleIndex]
    if (bottle === undefined) return { _tag: 'Empty' as const }

    const storageCandidate = addStoredStack(storageSnapshot.state, {
      ...bottle,
      durability: durabilityForItem(bottle.item),
    })
    if (storageCandidate.result._tag !== 'Added') {
      return { _tag: 'InvalidStack' as const }
    }
    if (storageCandidate.result.added === 0) {
      return {
        _tag: 'InventoryFull' as const,
        item: bottle.item,
        count: bottle.count,
      }
    }

    // Brewing bottles have a stack limit of one, so any accepted amount consumes the slot.
    const brewingCandidate = yield* Effect.fromResult(
      setBrewingBottle(brewingSnapshot.state, request.bottleIndex, undefined),
    )

    yield* coordinator.commit({
      expectedRevision: brewingSnapshot.revision,
      expectedDimensions: [],
      changes: [
        { ownerId: request.brewingOwnerId, state: brewingCandidate },
        { ownerId: request.playerStorageOwnerId, state: storageCandidate.storage },
      ],
    })

    return {
      _tag: 'Collected' as const,
      item: bottle.item,
      count: storageCandidate.result.added,
      remainingCount: 0,
    }
  })

export const tickBrewingStand = (
  state: BrewingStandState,
  dt: DeltaTimeSecs,
): BrewingStandState => {
  const elapsedSecs = Number.isFinite(dt) ? Math.max(0, dt) : 0
  let current = state
  if (current.brewing === undefined && current.fuelUnits > 0 && current.bottle !== undefined && current.ingredient !== undefined) {
    const output = brewingOutput(current.bottle, current.ingredient)
    if (output !== undefined) {
      current = {
        ...current,
        fuelUnits: current.fuelUnits - 1,
        ingredient: undefined,
        brewing: { output, remainingSecs: BREWING_DURATION_SECS },
      }
    }
  }
  if (current.brewing === undefined) return current

  const remainingSecs = Math.max(0, current.brewing.remainingSecs - elapsedSecs)
  if (remainingSecs > 0) return { ...current, brewing: { ...current.brewing, remainingSecs } }
  return { ...current, bottle: { potion: current.brewing.output }, brewing: undefined }
}

export const statusEffectOfPotion = (potion: PotionType): StatusEffectApplication | undefined => {
  if (potion === 'speed') return { type: 'speed', durationSecs: POTION_EFFECT_DURATION_SECS.speed }
  if (potion === 'poison') return { type: 'poison', durationSecs: POTION_EFFECT_DURATION_SECS.poison }
  if (potion === 'regeneration') return { type: 'regeneration', durationSecs: POTION_EFFECT_DURATION_SECS.regeneration }
  return undefined
}

export const drinkBrewingPotion = (
  state: BrewingStandState,
): readonly [BrewingStandState, BrewingDrinkResult] => {
  if (state.brewing !== undefined) return [state, { _tag: 'Rejected', reason: 'Brewing' }]
  if (state.bottle === undefined) return [state, { _tag: 'Rejected', reason: 'Empty' }]
  if (state.bottle === 'water_bottle') return [state, { _tag: 'Rejected', reason: 'NoEffect' }]
  const effect = statusEffectOfPotion(state.bottle.potion)
  if (effect === undefined) return [state, { _tag: 'Rejected', reason: 'NoEffect' }]
  return [
    { ...state, bottle: undefined },
    {
      _tag: 'Consumed',
      consumed: { item: potionItem[state.bottle.potion], count: 1 },
      effect,
    },
  ]
}
