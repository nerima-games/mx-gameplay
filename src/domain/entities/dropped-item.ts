import {
  EntityHealthPoints,
  EntityId,
  EntityIdSchema,
  DimensionIdSchema,
  type Dimension,
  DomainEventSchema,
  ITEM_TYPES,
  MAX_STACK_COUNT,
  maxStackCountForItem,
  SimulationTickSchema,
  itemIdOf,
  itemStack,
  type ItemStackFailure,
  type ItemStack,
  type ItemComponents,
  type TextComponent,
  isTextComponent,
  isDamageResistantComponent,
  ResourceLocation,
  TagLocation,
  itemStackFromUnknown,
  type DamageResistantComponent,
  type ItemType,
  type Position,
  type WorldRevision,
} from '@nerima-games/mc-kernel'
import {
  addStoredStack as addStorageStoredStack,
  ContainerStoredStackSchema,
  durabilityForItem,
  DurabilitySchema,
  emptyPlayerStorage,
  EQUIPMENT_SLOTS,
  LegacyItemStackSchema,
  PlayerStorageSnapshotSchema,
  playerStorageOwnerRegistration,
  ReplicatedOwnerIdSchema,
  WorldRevisionConflict,
  type AddStoredStackResult,
  type EntitySerialExhausted,
  type Durability,
  type InventoryServiceApi,
  type PlayerStorage,
  type PlayerStorageFailure,
  type ReplicatedOwnerId,
  type ReplicatedOwnerRegistration,
  type WorldCommitCoordinatorApi,
  type WorldCommitCoordinatorError,
} from '@nerima-games/mc-sim'
import { Brand, Effect, Result, Schema, SchemaIssue, SchemaParser, SchemaTransformation, Semaphore, Struct } from 'effect'
import { changed, DESPAWNED, UNCHANGED, type Entity, type EntityManagerApi } from '@nerima-games/mc-sim'
import { StackCount } from '@nerima-games/mc-kernel'
import {
  decodeEnchantedItem,
  enchantmentComponentOf,
  ENCHANTMENT_IDS,
  vanishingCurseRemovesOnDeath,
  type Enchantment,
  type EnchantedItem,
} from '../enchantment.js'
import {
  DROPPED_ITEM_KIND,
  isDroppedItemBehaviour,
  type DroppedItemBehaviour,
  type MobBehaviour,
  type MobDropEvent,
} from './mob-frame.js'
import { withoutPickupDelays } from './dropped-item-merge.js'

export const DROPPED_ITEM_PICKUP_RADIUS = 1.5

type LavaContactPoint = Readonly<{ x: number; y: number; z: number }>
type LavaContactVolume = Readonly<{ min: LavaContactPoint; max: LavaContactPoint }>
export type DroppedItemLavaProperties = Readonly<{
  item: ItemType
  /** null means the default component was explicitly removed. */
  damageResistant?: DamageResistantComponent | null
  /** Resolved damage-type members, keyed by tag including '#'; the selected tag may not have duplicate vanilla aliases. */
  damageTypeTags?: Readonly<Record<TagLocation, ReadonlyArray<ResourceLocation>>>
}>

const DEFAULT_LAVA_RESISTANT_ITEMS: ReadonlySet<ItemType> = new Set([
  'netherite_axe', 'netherite_boots', 'netherite_chestplate', 'netherite_helmet',
  'netherite_hoe', 'netherite_ingot', 'netherite_leggings', 'netherite_pickaxe',
  'netherite_scrap', 'netherite_shovel', 'netherite_sword',
])

const lavaContactPointSchema = Schema.Struct({ x: Schema.Finite, y: Schema.Finite, z: Schema.Finite })
const lavaContactVolumesSchema = Schema.Array(Schema.Struct({ min: lavaContactPointSchema, max: lavaContactPointSchema }))
const damageTypeTagsSchema = Schema.Record(Schema.String, Schema.Array(Schema.String))
const isLavaDamageType = (type: string): boolean => type === 'lava' || type === 'minecraft:lava'

/** Tests the item hitbox against loaded lava volumes; unknown damage tags never produce a despawn. */
export const droppedItemLavaContact = (
  feetPosition: LavaContactPoint,
  lavaVolumes: ReadonlyArray<LavaContactVolume>,
  properties: DroppedItemLavaProperties,
): Readonly<{ _tag: 'Keep' }> | Readonly<{ _tag: 'Despawn'; reason: 'lava' }> |
  Readonly<{ _tag: 'InvalidInput'; field: 'feetPosition' | 'lavaVolumes' | 'properties' }> |
  Readonly<{ _tag: 'UnresolvedDamageTypeTag'; tag: TagLocation }> => {
  const positionResult = Schema.decodeUnknownResult(lavaContactPointSchema)(feetPosition)
  if (Result.isFailure(positionResult)) return { _tag: 'InvalidInput', field: 'feetPosition' }
  const volumesResult = Schema.decodeUnknownResult(lavaContactVolumesSchema)(lavaVolumes)
  if (Result.isFailure(volumesResult)) return { _tag: 'InvalidInput', field: 'lavaVolumes' }
  const volumes = volumesResult.success
  if (volumes.some(({ min, max }) => min.x >= max.x || min.y >= max.y || min.z >= max.z)) {
    return { _tag: 'InvalidInput', field: 'lavaVolumes' }
  }
  if (typeof properties !== 'object' || properties === null ||
    !ITEM_TYPES.some((item) => item === properties.item) ||
    (properties.damageResistant !== undefined && properties.damageResistant !== null &&
      !isDamageResistantComponent(properties.damageResistant))) {
    return { _tag: 'InvalidInput', field: 'properties' }
  }
  const tagsResult = Schema.decodeUnknownResult(damageTypeTagsSchema)(
    properties.damageTypeTags === undefined ? {} : properties.damageTypeTags,
  )
  if (Result.isFailure(tagsResult)) return { _tag: 'InvalidInput', field: 'properties' }
  if (Object.entries(tagsResult.success).some(([tag, members]) =>
    !TagLocation.is(tag) || members.some((member) => !ResourceLocation.is(member)))) {
    return { _tag: 'InvalidInput', field: 'properties' }
  }
  const at = positionResult.success
  const overlaps = volumes.some(({ min, max }) =>
    at.x + 0.125 > min.x && at.x - 0.125 < max.x &&
    at.y + 0.25 > min.y && at.y < max.y &&
    at.z + 0.125 > min.z && at.z - 0.125 < max.z)
  if (!overlaps) return { _tag: 'Keep' }
  if (properties.damageResistant === null) return { _tag: 'Despawn', reason: 'lava' }
  if (properties.damageResistant === undefined) {
    return DEFAULT_LAVA_RESISTANT_ITEMS.has(properties.item)
      ? { _tag: 'Keep' }
      : { _tag: 'Despawn', reason: 'lava' }
  }
  const types = properties.damageResistant.types
  if (typeof types !== 'string') return types.some(isLavaDamageType)
    ? { _tag: 'Keep' }
    : { _tag: 'Despawn', reason: 'lava' }
  if (isLavaDamageType(types) || types === '#is_fire' || types === '#minecraft:is_fire') return { _tag: 'Keep' }
  if (!TagLocation.is(types)) return { _tag: 'Despawn', reason: 'lava' }
  const alternate = types.startsWith('#minecraft:')
    ? `#${types.slice('#minecraft:'.length)}`
    : types.includes(':') ? undefined : `#minecraft:${types.slice(1)}`
  const directMembers = tagsResult.success[types]
  const alternateMembers = alternate === undefined ? undefined : tagsResult.success[alternate]
  if (directMembers !== undefined && alternateMembers !== undefined) {
    return { _tag: 'InvalidInput', field: 'properties' }
  }
  const members = directMembers === undefined ? alternateMembers : directMembers
  if (members === undefined) return { _tag: 'UnresolvedDamageTypeTag', tag: types }
  return members.some(isLavaDamageType) ? { _tag: 'Keep' } : { _tag: 'Despawn', reason: 'lava' }
}

export type DroppedItemComponentRemainder = Omit<ItemComponents, 'customName' | 'enchantments'>

export type DroppedItemSpawn = {
  readonly item: ItemType
  readonly count: number
  readonly at: Position
  readonly dimension?: Dimension
  readonly durability?: Durability | null
  readonly eligibleFromFrame?: number
  readonly customName?: TextComponent
  readonly itemComponents?: DroppedItemComponentRemainder
  readonly enchantments?: ReadonlyArray<Enchantment>
}

export type PlayerDeathDropSpawn = Omit<DroppedItemSpawn, 'count'> & Readonly<{ count: StackCount }>

export type DroppedItemSpawnError = Extract<
  AddStoredStackResult,
  { readonly _tag: 'InvalidStack' | 'ItemStackFailure' }
> | EntitySerialExhausted | Schema.SchemaError | Readonly<{
  _tag: 'InvalidDroppedItemSpawnField'
  field: 'durability' | 'eligibleFromFrame' | 'customName' | 'enchantments' | 'itemComponents'
}>

const copyDurability = (durability: Durability | null): Durability | null =>
  durability === null ? null : { ...durability }

export const spawnDroppedItem = (
  roster: EntityManagerApi<MobBehaviour>,
  drop: DroppedItemSpawn,
): Effect.Effect<Entity<MobBehaviour>, DroppedItemSpawnError> => {
  const details = resolveDroppedItemSpawn(drop)
  if (Result.isFailure(details)) return Effect.fail(details.failure)
  const count = Result.getOrUndefined(StackCount.result(drop.count))
  if (count === undefined) return Effect.fail({ _tag: 'InvalidStack' })
  const limit = details.success.itemComponents === undefined ? maxStackCountForItem(drop.item) : details.success.itemComponents.maxStackSize
  if (count > limit) return Effect.fail({ _tag: 'InvalidStack' })
  const stackItem = droppedItemStackFromBehaviour({
    _tag: 'DroppedItem', item: drop.item, count, ...details.success,
  })
  return Effect.flatMap(Effect.fromResult(stackItem), (item): Effect.Effect<Entity<MobBehaviour>, DroppedItemSpawnError> => {
    const stack = { ...item, durability: copyDurability(details.success.durability) }
    const validation = addStorageStoredStack(emptyPlayerStorage(), stack).result
    if (validation._tag !== 'Added') return Effect.fail(validation)

    const behaviour = Schema.decodeUnknownResult(DroppedItemBehaviourSnapshotSchema)({
      _tag: 'DroppedItem',
      item: stack.item,
      count: stack.count,
      durability: stack.durability,
      ...(details.success.eligibleFromFrame === undefined
        ? {}
        : { eligibleFromFrame: details.success.eligibleFromFrame }),
      ...(details.success.customName === undefined ? {} : { customName: details.success.customName }),
      ...(details.success.itemComponents === undefined ? {} : { itemComponents: details.success.itemComponents }),
      ...(details.success.enchantments === undefined
        ? {}
        : { enchantments: details.success.enchantments }),
    })
    if (Result.isFailure(behaviour)) return Effect.fail(behaviour.failure)
    const resolvedBehaviour: DroppedItemBehaviour = {
      _tag: 'DroppedItem',
      item: behaviour.success.item,
      count: behaviour.success.count,
      durability: behaviour.success.durability,
      ...(behaviour.success.eligibleFromFrame === undefined
        ? {}
        : { eligibleFromFrame: behaviour.success.eligibleFromFrame }),
      ...(behaviour.success.customName === undefined ? {} : { customName: behaviour.success.customName }),
      ...(behaviour.success.itemComponents === undefined ? {} : { itemComponents: behaviour.success.itemComponents }),
      ...(behaviour.success.enchantments === undefined
        ? {}
        : { enchantments: behaviour.success.enchantments }),
    }

    return roster.spawn({
      kind: DROPPED_ITEM_KIND,
      feetPosition: drop.at,
      healthPoints: EntityHealthPoints(1),
      behaviour: resolvedBehaviour,
    })
  })
}

export const spawnDroppedItems = (
  roster: EntityManagerApi<MobBehaviour>,
  drops: ReadonlyArray<DroppedItemSpawn>,
): Effect.Effect<ReadonlyArray<Entity<MobBehaviour>>, DroppedItemSpawnError> =>
  Effect.forEach(drops, (drop) => spawnDroppedItem(roster, drop))

export const spawnMobDrop = (
  roster: EntityManagerApi<MobBehaviour>,
  drop: MobDropEvent,
): Effect.Effect<Entity<MobBehaviour>, DroppedItemSpawnError> => spawnDroppedItem(roster, drop)

export const spawnMobDrops = (
  roster: EntityManagerApi<MobBehaviour>,
  drops: ReadonlyArray<MobDropEvent>,
): Effect.Effect<ReadonlyArray<Entity<MobBehaviour>>, DroppedItemSpawnError> =>
  spawnDroppedItems(roster, drops)

type PickupCoordinates = Readonly<{ x: number; y: number; z: number }>

const distanceSquared = (left: PickupCoordinates, right: PickupCoordinates): number => {
  const dx = left.x - right.x
  const dy = left.y - right.y
  const dz = left.z - right.z
  return dx * dx + dy * dy + dz * dz
}

const pickupLocks = new WeakMap<
  EntityManagerApi<MobBehaviour>,
  Semaphore.Semaphore
>()

const pickupLockFor = (roster: EntityManagerApi<MobBehaviour>): Semaphore.Semaphore => {
  const existing = pickupLocks.get(roster)
  if (existing !== undefined) return existing
  const created = Semaphore.makeUnsafe(1)
  pickupLocks.set(roster, created)
  return created
}

/** Has an item that landed on frame `eligibleFromFrame` sat long enough to be picked up on `currentFrame`? */
export const isDroppedItemPickupEligible = (
  currentFrame: number,
  eligibleFromFrame: number | undefined,
): boolean => eligibleFromFrame === undefined || currentFrame >= eligibleFromFrame

export type DroppedItemPickupRadiusFailure = Readonly<{ _tag: 'InvalidDroppedItemPickupRadius' }>

export function pickupDroppedItems(
  roster: EntityManagerApi<MobBehaviour>,
  inventory: InventoryServiceApi,
  playerPosition: Position | undefined,
): Effect.Effect<void, DroppedItemPickupRadiusFailure>
export function pickupDroppedItems(
  roster: EntityManagerApi<MobBehaviour>,
  inventory: InventoryServiceApi,
  playerPosition: Position | undefined,
  radius: number,
  currentFrame?: number,
): Effect.Effect<void, DroppedItemPickupRadiusFailure>
export function pickupDroppedItems(
  roster: EntityManagerApi<MobBehaviour>,
  inventory: InventoryServiceApi,
  playerPosition: Position | undefined,
  radius?: number,
  currentFrame?: number,
): Effect.Effect<void, DroppedItemPickupRadiusFailure> {
  const pickupRadius = arguments.length < 4 ? DROPPED_ITEM_PICKUP_RADIUS : radius
  return pickupLockFor(roster).withPermits(1)(
    Effect.gen(function* () {
      if (pickupRadius === undefined || !Number.isFinite(pickupRadius) || pickupRadius < 0) {
        return yield* Effect.fail({ _tag: 'InvalidDroppedItemPickupRadius' } satisfies DroppedItemPickupRadiusFailure)
      }
      if (playerPosition === undefined) return yield* Effect.void

      const leftovers = new Map<
        string,
        { readonly count: number; readonly durability: Durability | null } | null
      >()
      const radiusSquared = pickupRadius * pickupRadius
      for (const entity of yield* roster.entities) {
        if (
          entity.kind !== DROPPED_ITEM_KIND ||
          !isDroppedItemBehaviour(entity.behaviour) ||
          (currentFrame !== undefined &&
            !isDroppedItemPickupEligible(currentFrame, entity.behaviour.eligibleFromFrame)) ||
          distanceSquared(entity.feetPosition, playerPosition) > radiusSquared
        ) continue

        const count = Result.getOrUndefined(StackCount.result(entity.behaviour.count))
        if (count === undefined) continue
        const built = droppedItemStackFromBehaviour({ ...entity.behaviour, count })
        if (Result.isFailure(built)) continue
        const stack = built.success
        // The prefilter and constructors validate the same item/count/durability
        // shape as mc-sim storage. If that validation diverges, leave the entity
        // unchanged so an unexpected result cannot silently consume the dropped stack.
        const result = yield* inventory.addStoredStack({
          ...stack,
          durability: copyDurability(entity.behaviour.durability),
        })
        if (result._tag === 'Added') leftovers.set(entity.id, result.leftover)
      }

      if (leftovers.size === 0) return
      yield* roster.sweep<never>((entity) => {
        const leftover = leftovers.get(entity.id)
        if (leftover === undefined) return { transition: UNCHANGED, emit: undefined }
        if (leftover === null) return { transition: DESPAWNED, emit: undefined }
        const behaviour = entity.behaviour
        // Inventory storage is effectful, so a roster restore can replace this
        // entity between enumeration and this sweep. Do not apply a stale pickup
        // result to a restored entity whose behaviour is no longer a dropped item.
        if (!isDroppedItemBehaviour(behaviour)) return { transition: UNCHANGED, emit: undefined }
        return {
          transition: changed({
            feetPosition: entity.feetPosition,
            healthPoints: entity.healthPoints,
            behaviour: {
              ...behaviour,
              count: leftover.count,
              durability: copyDurability(leftover.durability),
            },
          }),
          emit: undefined,
        }
      })
    })
  )
}

const strictCodec = <A, I>(schema: Schema.Codec<A, I>): Schema.Codec<A, I> =>
  Schema.declareConstructor<A, I>()([schema], ([inner]) =>
    (input, _ast, options) =>
      SchemaParser.decodeUnknownEffect(inner)(input, {
        ...options,
        onExcessProperty: 'error',
      }),
  )

const NonNegativeIntegerSchema: Schema.Codec<number, number> = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)
const NonNegativeFiniteSchema: Schema.Codec<number, number> = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(0),
)
const DroppedItemStackCountSchema: Schema.Codec<StackCount, number> = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: MAX_STACK_COUNT }),
).pipe(Schema.brand('StackCount'))
type AddedStoredStackResult = Extract<AddStoredStackResult, { readonly _tag: 'Added' }>
const AddedStoredStackResultSchema: Schema.Codec<AddedStoredStackResult, unknown> = strictCodec(
  Schema.Struct({
    _tag: Schema.Literal('Added'),
    added: NonNegativeIntegerSchema,
    leftover: Schema.NullOr(ContainerStoredStackSchema),
  }),
)

type DroppedItemPositionEncoded = Readonly<{ x: number; y: number; z: number }>
const DroppedItemPositionSchema: Schema.Codec<Position, DroppedItemPositionEncoded> = strictCodec(
  Schema.Struct({
    x: Schema.Finite.pipe(Schema.brand('PositionAxis')),
    y: Schema.Finite.pipe(Schema.brand('PositionAxis')),
    z: Schema.Finite.pipe(Schema.brand('PositionAxis')),
  }),
)

type DroppedItemEnchantmentEncoded = Readonly<{ id: Enchantment['id']; level: number }>
const DroppedItemEnchantmentSchema: Schema.Codec<Enchantment, DroppedItemEnchantmentEncoded> = strictCodec(
  Schema.Struct({
    id: Schema.Literals(ENCHANTMENT_IDS),
    level: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 })).pipe(
      Schema.brand('EnchantmentLevel'),
    ),
  }),
)

type DroppedItemSnapshotBehaviour = Readonly<{
  _tag: 'DroppedItem'
  item: ItemType
  count: StackCount
  durability: Durability | null
  eligibleFromFrame?: number | undefined
  customName?: TextComponent | undefined
  itemComponents?: DroppedItemComponentRemainder | undefined
  enchantments?: ReadonlyArray<Enchantment> | undefined
}>
const droppedItemOptionalFieldsAreOmittedOrDefined = (
  behaviour: DroppedItemBehaviour,
): boolean =>
  (!Object.hasOwn(behaviour, 'eligibleFromFrame') || behaviour.eligibleFromFrame !== undefined) &&
  (!Object.hasOwn(behaviour, 'customName') || behaviour.customName !== undefined) &&
  (!Object.hasOwn(behaviour, 'itemComponents') || behaviour.itemComponents !== undefined) &&
  (!Object.hasOwn(behaviour, 'enchantments') || behaviour.enchantments !== undefined)

const TextComponentSchema: Schema.Codec<TextComponent, unknown> = Schema.declare(isTextComponent)

const DroppedItemBehaviourWireSchema = strictCodec(Schema.Struct({
  _tag: Schema.Literal('DroppedItem'),
  item: Schema.Literals(ITEM_TYPES),
  count: DroppedItemStackCountSchema,
  durability: strictCodec(Schema.NullOr(DurabilitySchema)),
  eligibleFromFrame: Schema.optional(NonNegativeIntegerSchema),
  customName: Schema.optional(TextComponentSchema),
  enchantments: Schema.optional(Schema.Array(DroppedItemEnchantmentSchema)),
  itemComponents: Schema.optionalKey(Schema.NullOr(
    Schema.Record(Schema.String, Schema.Unknown).check(Schema.makeFilter((components) =>
      !Object.hasOwn(components, 'customName') && !Object.hasOwn(components, 'enchantments'))),
  )),
}))

const invalidDroppedItemComponents = (value: unknown): Schema.SchemaError =>
  new Schema.SchemaError(new SchemaIssue.InvalidValue({ message: 'Invalid dropped-item components' }, value))

const droppedItemStackFromBehaviour = (
  behaviour: DroppedItemSnapshotBehaviour,
): Result.Result<ItemStack, Schema.SchemaError> => Result.gen(function* () {
  const enchantments = behaviour.enchantments === undefined
    ? undefined
    : yield* Result.mapError(enchantmentComponentOf({
        item: behaviour.item, durability: behaviour.durability, enchantments: behaviour.enchantments,
      }), invalidDroppedItemComponents)
  const base = behaviour.itemComponents === undefined
    ? (yield* Result.mapError(itemStack(behaviour.item, StackCount(1)), invalidDroppedItemComponents)).components
    : behaviour.itemComponents
  return yield* Result.mapError(itemStackFromUnknown(behaviour.item, behaviour.count, {
    components: { ...base, customName: behaviour.customName, enchantments },
  }), invalidDroppedItemComponents)
})

const DroppedItemBehaviourSnapshotSchema: Schema.Codec<DroppedItemSnapshotBehaviour, unknown> =
  Schema.Unknown.pipe(Schema.decodeTo(
    Schema.declare((value): value is DroppedItemSnapshotBehaviour => isDroppedItemBehaviour(value) &&
      droppedItemOptionalFieldsAreOmittedOrDefined(value) &&
      value.count <= (value.itemComponents === undefined ? maxStackCountForItem(value.item) : value.itemComponents.maxStackSize)),

    SchemaTransformation.transformEffect<DroppedItemSnapshotBehaviour, unknown>({
      decode: (value) => Effect.gen(function* () {
        const wire = yield* Schema.decodeUnknownEffect(DroppedItemBehaviourWireSchema)(value)
        const { itemComponents: remainder, ...fields } = wire
        if (remainder === undefined) return fields
        const enchantments = wire.enchantments === undefined ? undefined
          : yield* Effect.fromResult(Result.mapError(enchantmentComponentOf({
              item: wire.item, durability: wire.durability, enchantments: wire.enchantments,
            }), invalidDroppedItemComponents))
        const stack = remainder === null
          ? yield* Effect.fromResult(droppedItemStackFromBehaviour(fields))
          : yield* Schema.decodeUnknownEffect(LegacyItemStackSchema)({
              item: wire.item, count: wire.count,
              components: {
                ...remainder,
                customName: wire.customName === undefined ? null : wire.customName,
                enchantments: enchantments === undefined ? null : enchantments,
              },
            })
        const { customName: _name, enchantments: _enchantments, ...itemComponents } = stack.components
        return { ...fields, itemComponents }
      }).pipe(Effect.mapError(Struct.get('issue'))),
      encode: (value: DroppedItemSnapshotBehaviour) => Effect.gen(function* () {
        const { itemComponents, ...fields } = value
        if (itemComponents === undefined) return fields
        const stack = yield* Effect.fromResult(droppedItemStackFromBehaviour(value))
        const encoded = yield* Schema.encodeUnknownEffect(LegacyItemStackSchema)(stack)
        const wire = yield* Schema.decodeUnknownEffect(Schema.Struct({
          components: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
        }))(encoded)
        if (wire.components === null) return { ...fields, itemComponents: null }
        const { customName: _name, enchantments: _enchantments, ...remainder } = wire.components
        return { ...fields, itemComponents: remainder }
      }).pipe(Effect.mapError(Struct.get('issue'))),
    }),
  ))

export const droppedItemSpawnMetadataFromStack = (
  stack: ItemStack,
  durability: Durability | null,
): Result.Result<Pick<DroppedItemSpawn, 'customName' | 'enchantments' | 'itemComponents'>, Schema.SchemaError> =>
  Result.gen(function* () {
    const { customName, enchantments: componentEnchantments, ...itemComponents } = stack.components
    const enchantments = componentEnchantments === undefined ? undefined
      : yield* Schema.decodeUnknownResult(Schema.Array(DroppedItemEnchantmentSchema))(
          Object.entries(componentEnchantments).map(([id, level]) => ({
            id: id.replace(/^minecraft:/, ''), level,
          })),
        )
    const behaviour = yield* Schema.decodeUnknownResult(DroppedItemBehaviourSnapshotSchema)({
      _tag: 'DroppedItem', item: stack.item, count: stack.count, durability, itemComponents,
      ...(customName === undefined ? {} : { customName }),
      ...(enchantments === undefined ? {} : { enchantments }),
    })
    return {
      ...(behaviour.customName === undefined ? {} : { customName: behaviour.customName }),
      ...(behaviour.enchantments === undefined ? {} : { enchantments: behaviour.enchantments }),
      itemComponents,
    }
  })

export type DroppedItemMotionEvent = Readonly<{
  _tag: 'DroppedItemDespawned'
  entityId: Schema.Schema.Type<typeof EntityIdSchema>
  dimension: Dimension
  reason: 'Void'
}>

export const DroppedItemMotionEventSchema: Schema.Codec<DroppedItemMotionEvent, unknown> =
  strictCodec(Schema.Struct({
    _tag: Schema.Literal('DroppedItemDespawned'),
    entityId: EntityIdSchema,
    dimension: DimensionIdSchema,
    reason: Schema.Literal('Void'),
  }))

type ResolvedDroppedItemSpawn = Readonly<{
  dimension?: Dimension
  durability: Durability | null
  eligibleFromFrame?: number
  customName?: TextComponent
  itemComponents?: DroppedItemComponentRemainder
  enchantments?: ReadonlyArray<Enchantment>
}>

const resolveDroppedItemSpawn = (
  drop: DroppedItemSpawn,
): Result.Result<ResolvedDroppedItemSpawn, DroppedItemSpawnError> => {
  if (Object.hasOwn(drop, 'eligibleFromFrame') && drop.eligibleFromFrame === undefined) {
    return Result.fail({ _tag: 'InvalidDroppedItemSpawnField', field: 'eligibleFromFrame' })
  }
  if (Object.hasOwn(drop, 'customName') && drop.customName === undefined) {
    return Result.fail({ _tag: 'InvalidDroppedItemSpawnField', field: 'customName' })
  }
  if (Object.hasOwn(drop, 'enchantments') && drop.enchantments === undefined) {
    return Result.fail({ _tag: 'InvalidDroppedItemSpawnField', field: 'enchantments' })
  }

  if (Object.hasOwn(drop, 'itemComponents') && drop.itemComponents === undefined) {
    return Result.fail({ _tag: 'InvalidDroppedItemSpawnField', field: 'itemComponents' })
  }
  if (drop.itemComponents !== undefined) {
    if (Object.hasOwn(drop.itemComponents, 'customName') || Object.hasOwn(drop.itemComponents, 'enchantments')) {
      return Result.fail(invalidDroppedItemComponents(drop.itemComponents))
    }
    const validated = itemStackFromUnknown(drop.item, StackCount(1), {
      components: { ...drop.itemComponents, customName: drop.customName, enchantments: undefined },
    })
    if (Result.isFailure(validated)) return Result.fail(invalidDroppedItemComponents(validated.failure))
  }

  const durability = Object.hasOwn(drop, 'durability')
    ? drop.durability
    : durabilityForItem(drop.item)
  if (durability === undefined) {
    return Result.fail({ _tag: 'InvalidDroppedItemSpawnField', field: 'durability' })
  }
  const decodedDurability = Schema.decodeUnknownResult(Schema.NullOr(DurabilitySchema))(durability)
  if (Result.isFailure(decodedDurability)) return Result.fail(decodedDurability.failure)

  if (Object.hasOwn(drop, 'eligibleFromFrame')) {
    const decoded = Schema.decodeUnknownResult(NonNegativeIntegerSchema)(drop.eligibleFromFrame)
    if (Result.isFailure(decoded)) return Result.fail(decoded.failure)
  }
  if (Object.hasOwn(drop, 'customName')) {
    const decoded = Schema.decodeUnknownResult(TextComponentSchema)(drop.customName)
    if (Result.isFailure(decoded)) return Result.fail(decoded.failure)
  }
  if (Object.hasOwn(drop, 'enchantments')) {
    const decoded = Schema.decodeUnknownResult(Schema.Array(DroppedItemEnchantmentSchema))(drop.enchantments)
    if (Result.isFailure(decoded)) return Result.fail(decoded.failure)
  }

  return Result.succeed({
    ...(drop.dimension === undefined ? {} : { dimension: drop.dimension }),
    durability: decodedDurability.success,
    ...(Object.hasOwn(drop, 'eligibleFromFrame') && drop.eligibleFromFrame !== undefined
      ? { eligibleFromFrame: drop.eligibleFromFrame }
      : {}),
    ...(Object.hasOwn(drop, 'customName') && drop.customName !== undefined
      ? { customName: drop.customName }
      : {}),
    ...(drop.itemComponents === undefined ? {} : { itemComponents: drop.itemComponents }),
    ...(Object.hasOwn(drop, 'enchantments') && drop.enchantments !== undefined
      ? { enchantments: drop.enchantments.map((enchantment) => ({ ...enchantment })) }
      : {}),
  })
}

type DroppedItemRecord = Readonly<{
  id: Schema.Schema.Type<typeof EntityIdSchema>
  feetPosition: Position
  velocity?: Readonly<{ x: number; y: number; z: number }>
  dimension?: Dimension
  behaviour: DroppedItemSnapshotBehaviour
}>
const DroppedItemRecordSchema: Schema.Codec<DroppedItemRecord, unknown> = strictCodec(
  Schema.Struct({
    id: EntityIdSchema,
    feetPosition: DroppedItemPositionSchema,
    velocity: Schema.optionalKey(Schema.Struct({ x: Schema.Finite, y: Schema.Finite, z: Schema.Finite })),
    dimension: Schema.optionalKey(DimensionIdSchema),
    behaviour: DroppedItemBehaviourSnapshotSchema,
  }).check(Schema.makeFilter(({ velocity, dimension }) =>
    velocity === undefined || dimension !== undefined)),

)

const DroppedItemOwnerSnapshotFields: {
  readonly items: Schema.$Array<typeof DroppedItemRecordSchema>
} = {
  items: Schema.Array(DroppedItemRecordSchema),
}
export type DroppedItemOwnerSnapshot = Schema.Struct.Type<
  typeof DroppedItemOwnerSnapshotFields
>
export const DroppedItemOwnerSnapshotSchema: Schema.Codec<
  DroppedItemOwnerSnapshot,
  unknown
> = strictCodec(Schema.Struct(DroppedItemOwnerSnapshotFields)).check(
  Schema.makeFilter(({ items }) => {
    const ids = new Set(items.map(({ id }) => id))
    return ids.size === items.length
  }),
)

export type DroppedItemPickupOwners = Readonly<{
  playerStorage: ReplicatedOwnerId
  droppedItems: ReplicatedOwnerId
}>

export type DroppedItemOwnerRegistrationFailure =
  | Readonly<{ _tag: 'ExplicitUndefinedDroppedItemOwnerInitialState' }>
  | Readonly<{ _tag: 'InvalidDroppedItemOwnerInitialState'; error: Schema.SchemaError }>

const makeDroppedItemOwnerRegistration = (
  ownerId: ReplicatedOwnerId,
  initialState: DroppedItemOwnerSnapshot,
): ReplicatedOwnerRegistration<typeof DroppedItemOwnerSnapshotSchema> => ({
  ownerId,
  schema: DroppedItemOwnerSnapshotSchema,
  initialState,
})

export function droppedItemOwnerRegistration(
  ownerId: ReplicatedOwnerId,
): ReplicatedOwnerRegistration<typeof DroppedItemOwnerSnapshotSchema>
export function droppedItemOwnerRegistration(
  ownerId: ReplicatedOwnerId,
  initialState: DroppedItemOwnerSnapshot,
): Result.Result<
  ReplicatedOwnerRegistration<typeof DroppedItemOwnerSnapshotSchema>,
  DroppedItemOwnerRegistrationFailure
>
export function droppedItemOwnerRegistration(
  ownerId: ReplicatedOwnerId,
  initialState?: DroppedItemOwnerSnapshot,
): ReplicatedOwnerRegistration<typeof DroppedItemOwnerSnapshotSchema> | Result.Result<
  ReplicatedOwnerRegistration<typeof DroppedItemOwnerSnapshotSchema>,
  DroppedItemOwnerRegistrationFailure
> {
  if (arguments.length < 2) return makeDroppedItemOwnerRegistration(ownerId, { items: [] })
  if (initialState === undefined) {
    return Result.fail({ _tag: 'ExplicitUndefinedDroppedItemOwnerInitialState' })
  }
  const decoded = Schema.decodeUnknownResult(DroppedItemOwnerSnapshotSchema)(initialState)
  if (Result.isFailure(decoded)) {
    return Result.fail({ _tag: 'InvalidDroppedItemOwnerInitialState', error: decoded.failure })
  }
  return Result.succeed(makeDroppedItemOwnerRegistration(ownerId, withoutPickupDelays(decoded.success)))
}

type ResolvedDroppedItemRecordSpawn = Readonly<{
  item: ItemType
  count: StackCount
  at: Position
  details: ResolvedDroppedItemSpawn
}>

export const appendDroppedItemSpawns = (
  snapshot: DroppedItemOwnerSnapshot,
  drops: ReadonlyArray<DroppedItemSpawn>,
  expectedRevision: WorldRevision,
): Result.Result<DroppedItemOwnerSnapshot, Schema.SchemaError | DroppedItemSpawnError> => {
  const resolvedDrops: Array<ResolvedDroppedItemRecordSpawn> = []
  for (const drop of drops) {
    const details = resolveDroppedItemSpawn(drop)
    if (Result.isFailure(details)) return Result.fail(details.failure)
    const requested = StackCount.result(drop.count)
    if (Result.isFailure(requested)) return Result.fail({ _tag: 'InvalidStack' })
    resolvedDrops.push({ item: drop.item, count: requested.success, at: drop.at, details: details.success })
  }
  const items = appendDroppedItemRecords(snapshot, resolvedDrops, expectedRevision)
  return Schema.decodeUnknownResult(DroppedItemOwnerSnapshotSchema)({ items })
}

const appendDroppedItemRecords = (
  snapshot: DroppedItemOwnerSnapshot,
  drops: ReadonlyArray<ResolvedDroppedItemRecordSpawn>,
  expectedRevision: WorldRevision,
): ReadonlyArray<DroppedItemRecord> => {
  const items = [...snapshot.items]
  const ids = new Set(items.map(({ id }) => id))
  let serial = 0

  for (const { details, ...drop } of drops) {
    let remaining: number = drop.count
    while (remaining > 0) {
      const limit = details.itemComponents === undefined ? maxStackCountForItem(drop.item) : details.itemComponents.maxStackSize
      const count = Math.min(limit, remaining)
      // The resolved component limit has passed the kernel's global stack-count bound.
      const stackCount = StackCount(count)
      const id = EntityId(`mx-gameplay-drop:${String(expectedRevision)}:${String(serial)}`)
      serial += 1
      if (ids.has(id)) continue
      ids.add(id)
      items.push({
        id,
        feetPosition: drop.at,
        // Only records that know their dimension can merge; see `dropped-item-merge.ts`.
        ...(details.dimension === undefined ? {} : { dimension: details.dimension }),
        ...(details.dimension === undefined ? {} : { velocity: { x: 0, y: 0, z: 0 } }),
        behaviour: {
          _tag: 'DroppedItem',
          item: drop.item,
          count: stackCount,
          durability: copyDurability(details.durability),
          ...(details.eligibleFromFrame === undefined
            ? {}
            : { eligibleFromFrame: details.eligibleFromFrame }),
          ...(details.customName === undefined ? {} : { customName: details.customName }),
          ...(details.itemComponents === undefined ? {} : { itemComponents: details.itemComponents }),
          ...(details.enchantments === undefined
            ? {}
            : { enchantments: details.enchantments }),
        },
      })
      remaining -= count
    }
  }

  return items
}

export const appendPlayerDeathDropSpawns = (
  snapshot: DroppedItemOwnerSnapshot,
  drops: ReadonlyArray<PlayerDeathDropSpawn>,
  expectedRevision: WorldRevision,
): Result.Result<DroppedItemOwnerSnapshot, DroppedItemSpawnError> => {
  const resolvedDrops: Array<ResolvedDroppedItemRecordSpawn> = []
  for (const drop of drops) {
    const details = resolveDroppedItemSpawn(drop)
    if (Result.isFailure(details)) return Result.fail(details.failure)
    resolvedDrops.push({ item: drop.item, count: drop.count, at: drop.at, details: details.success })
  }
  return Result.succeed({ items: appendDroppedItemRecords(snapshot, resolvedDrops, expectedRevision) })
}

type DroppedItemPickupOwnerRegistrations = readonly [
  ReplicatedOwnerRegistration<typeof PlayerStorageSnapshotSchema>,
  ReplicatedOwnerRegistration<typeof DroppedItemOwnerSnapshotSchema>,
]

export function droppedItemPickupOwnerRegistrations(
  owners: DroppedItemPickupOwners,
  playerStorage: PlayerStorage,
): DroppedItemPickupOwnerRegistrations
export function droppedItemPickupOwnerRegistrations(
  owners: DroppedItemPickupOwners,
  playerStorage: PlayerStorage,
  droppedItems: DroppedItemOwnerSnapshot,
): Result.Result<DroppedItemPickupOwnerRegistrations, DroppedItemOwnerRegistrationFailure>
export function droppedItemPickupOwnerRegistrations(
  owners: DroppedItemPickupOwners,
  playerStorage: PlayerStorage,
  droppedItems?: DroppedItemOwnerSnapshot,
): DroppedItemPickupOwnerRegistrations | Result.Result<
  DroppedItemPickupOwnerRegistrations,
  DroppedItemOwnerRegistrationFailure
> {
  const storage = playerStorageOwnerRegistration(owners.playerStorage, playerStorage)
  if (arguments.length < 3) {
    return [storage, makeDroppedItemOwnerRegistration(owners.droppedItems, { items: [] })]
  }
  if (droppedItems === undefined) {
    return Result.fail({ _tag: 'ExplicitUndefinedDroppedItemOwnerInitialState' })
  }
  const droppedItemsOwner = droppedItemOwnerRegistration(owners.droppedItems, droppedItems)
  if (Result.isFailure(droppedItemsOwner)) return Result.fail(droppedItemsOwner.failure)
  return Result.succeed([storage, droppedItemsOwner.success])
}

const DroppedItemPickupRequestFields: {
  readonly actor: typeof EntityIdSchema
  readonly tick: typeof SimulationTickSchema
  readonly position: Schema.optional<typeof DroppedItemPositionSchema>
  readonly radius: Schema.optional<typeof NonNegativeFiniteSchema>
  readonly currentFrame: Schema.optional<typeof NonNegativeIntegerSchema>
} = {
  actor: EntityIdSchema,
  tick: SimulationTickSchema,
  position: Schema.optional(DroppedItemPositionSchema),
  radius: Schema.optional(NonNegativeFiniteSchema),
  currentFrame: Schema.optional(NonNegativeIntegerSchema),
}
export const DroppedItemPickupRequestSchema: Schema.Codec<
  Schema.Struct.Type<typeof DroppedItemPickupRequestFields>,
  unknown
> = strictCodec(Schema.Struct(DroppedItemPickupRequestFields))

export type DroppedItemPickupRequest = Readonly<{
  actor: Schema.Codec.Encoded<typeof EntityIdSchema>
  tick: Schema.Codec.Encoded<typeof SimulationTickSchema>
  position?: Schema.Codec.Encoded<typeof DroppedItemPositionSchema> | undefined
  radius?: Schema.Codec.Encoded<typeof NonNegativeFiniteSchema> | undefined
  currentFrame?: Schema.Codec.Encoded<typeof NonNegativeIntegerSchema> | undefined
}>

const DroppedItemPickupCommitIncompleteFields: {
  readonly _tag: Schema.Literal<'DroppedItemPickupCommitIncomplete'>
  readonly missingOwners: Schema.$Array<typeof ReplicatedOwnerIdSchema>
} = {
  _tag: Schema.Literal('DroppedItemPickupCommitIncomplete'),
  missingOwners: Schema.Array(ReplicatedOwnerIdSchema),
}
export type DroppedItemPickupCommitIncomplete = Schema.Struct.Type<
  typeof DroppedItemPickupCommitIncompleteFields
>
export const DroppedItemPickupCommitIncompleteSchema: Schema.Codec<
  DroppedItemPickupCommitIncomplete,
  unknown
> = strictCodec(Schema.Struct(DroppedItemPickupCommitIncompleteFields))

const DroppedItemPickupFields: {
  readonly actor: typeof EntityIdSchema
  readonly source: typeof EntityIdSchema
  readonly item: Schema.Literals<typeof ITEM_TYPES>
  readonly accepted: typeof DroppedItemStackCountSchema
  readonly event: typeof DomainEventSchema
} = {
  actor: EntityIdSchema,
  source: EntityIdSchema,
  item: Schema.Literals(ITEM_TYPES),
  accepted: DroppedItemStackCountSchema,
  event: DomainEventSchema,
}
export const DroppedItemPickupSchema: Schema.Codec<
  Schema.Struct.Type<typeof DroppedItemPickupFields>,
  unknown
> = strictCodec(Schema.Struct(DroppedItemPickupFields)).check(
  Schema.makeFilter(({ actor, source, item, accepted, event }) =>
    event._tag === 'ItemPickedUp' &&
    event.actor === actor &&
    event.source._tag === 'DroppedItem' &&
    event.source.id === source &&
    event.item === itemIdOf(item) &&
    event.count === accepted,

  ),
)

export type DroppedItemPickup = Schema.Struct.Type<typeof DroppedItemPickupFields>

export type DroppedItemPickupResult = ReadonlyArray<DroppedItemPickup>
export const DroppedItemPickupResultSchema: Schema.Codec<
  DroppedItemPickupResult,
  unknown
> = strictCodec(Schema.Array(DroppedItemPickupSchema))

export type DroppedItemPickupFailure =
  | Brand.BrandError
  | ItemStackFailure
  | Schema.SchemaError
  | WorldCommitCoordinatorError
  | DroppedItemPickupRadiusFailure
  | Readonly<{
      _tag: 'InvalidDroppedItemPickupField'
      field: 'position' | 'currentFrame'
    }>
  | Schema.Schema.Type<typeof DroppedItemPickupCommitIncompleteSchema>

const invalidDroppedItemPickupRequest = (
  input: DroppedItemPickupRequest,
): DroppedItemPickupFailure | undefined => {
  if (Object.hasOwn(input, 'position') && input.position === undefined) {
    return { _tag: 'InvalidDroppedItemPickupField', field: 'position' }
  }
  if (Object.hasOwn(input, 'currentFrame') && input.currentFrame === undefined) {
    return { _tag: 'InvalidDroppedItemPickupField', field: 'currentFrame' }
  }
  if (Object.hasOwn(input, 'radius') && input.radius === undefined) {
    return { _tag: 'InvalidDroppedItemPickupRadius' }
  }
  return undefined
}

export type PlannedDroppedItemPickup = Readonly<{
  source: Schema.Schema.Type<typeof EntityIdSchema>
  item: ItemType
  countBefore: number
}>

export type DroppedItemPickupPlan = Readonly<{
  request: Schema.Schema.Type<typeof DroppedItemPickupRequestSchema>
  playerStorage: PlayerStorage
  droppedItems: DroppedItemOwnerSnapshot
  planned: ReadonlyArray<PlannedDroppedItemPickup>
  result: DroppedItemPickupResult
}>

/**
 * Builds an owner candidate without committing it. The stage owns the snapshot
 * and atomic commit boundary.
 */
export const planDroppedItemPickup = (
  input: DroppedItemPickupRequest,
  playerStorage: PlayerStorage,
  droppedItems: DroppedItemOwnerSnapshot,
): Effect.Effect<DroppedItemPickupPlan, DroppedItemPickupFailure> =>
  Effect.gen(function* () {
    const invalidInput = invalidDroppedItemPickupRequest(input)
    if (invalidInput !== undefined) return yield* Effect.fail(invalidInput)
    const request = yield* Schema.decodeUnknownEffect(DroppedItemPickupRequestSchema)(input)
    if (request.position === undefined) {
      const plan = {
        request,
        playerStorage,
        droppedItems,
        planned: [],
      }
      return { ...plan, result: yield* droppedItemPickupResultAfterCommit(plan, droppedItems) }
    }

    const radius = Object.hasOwn(input, 'radius')
      ? request.radius!
      : DROPPED_ITEM_PICKUP_RADIUS
    const radiusSquared = radius * radius
    let storage = playerStorage
    const nextItems: Array<DroppedItemOwnerSnapshot['items'][number]> = []
    const planned: Array<PlannedDroppedItemPickup> = []

    for (const droppedItem of droppedItems.items) {
      if (
        (request.currentFrame !== undefined &&
          !isDroppedItemPickupEligible(
            request.currentFrame,
            droppedItem.behaviour.eligibleFromFrame,
          )) ||
        distanceSquared(droppedItem.feetPosition, request.position) > radiusSquared
      ) {
        nextItems.push(droppedItem)
        continue
      }

      const stack = yield* Effect.fromResult(droppedItemStackFromBehaviour(droppedItem.behaviour))
      const outcome = addStorageStoredStack(storage, {
        ...stack,
        durability: copyDurability(droppedItem.behaviour.durability),
      })
      const result = yield* Schema.decodeUnknownEffect(AddedStoredStackResultSchema)(outcome.result)
      if (result.added === 0) {
        nextItems.push(droppedItem)
        continue
      }

      storage = outcome.storage
      planned.push({
        source: droppedItem.id,
        item: droppedItem.behaviour.item,
        countBefore: droppedItem.behaviour.count,
      })
      if (result.leftover !== null) {
        nextItems.push({
          ...droppedItem,
          behaviour: {
            ...droppedItem.behaviour,
            count: result.leftover.count,
            durability: copyDurability(result.leftover.durability),
          },
        })
      }
    }

    const candidate = yield* Schema.decodeUnknownEffect(DroppedItemOwnerSnapshotSchema)({
      items: nextItems,
    })
    const decodedStorage = yield* Schema.decodeUnknownEffect(PlayerStorageSnapshotSchema)(storage)
    const plan = {
      request,
      playerStorage: decodedStorage,
      droppedItems: candidate,
      planned,
    }
    return { ...plan, result: yield* droppedItemPickupResultAfterCommit(plan, candidate) }
  })

export const droppedItemPickupResultAfterCommit = (
  plan: Pick<DroppedItemPickupPlan, 'request' | 'planned'>,
  committedDroppedItems: DroppedItemOwnerSnapshot,
): Effect.Effect<DroppedItemPickupResult, DroppedItemPickupFailure> =>
  Effect.gen(function* () {
    const committedCounts = new Map(
      committedDroppedItems.items.map(({ id, behaviour }) => [id, behaviour.count]),
    )
    const pickups: Array<DroppedItemPickup> = []
    for (const pickup of plan.planned) {
      const committedCount = committedCounts.get(pickup.source)
      // A missing committed source means the full stack was consumed.
      const acceptedCount = pickup.countBefore - (committedCount === undefined ? 0 : committedCount)
      if (acceptedCount === 0) continue
      const accepted = yield* Schema.decodeUnknownEffect(DroppedItemStackCountSchema)(acceptedCount)
      const event = yield* Schema.decodeUnknownEffect(DomainEventSchema)({
        _tag: 'ItemPickedUp',
        tick: plan.request.tick,
        actor: plan.request.actor,
        source: { _tag: 'DroppedItem', id: pickup.source },
        item: itemIdOf(pickup.item),
        count: accepted,
      })
      pickups.push({
        actor: plan.request.actor,
        source: pickup.source,
        item: pickup.item,
        accepted,
        event,
      })
    }
    return yield* Schema.decodeUnknownEffect(DroppedItemPickupResultSchema)(pickups)
  })

/** Convenience adapter for domain callers that own the WCC boundary themselves. */
export const pickupDroppedItemsCommitted = (
  coordinator: WorldCommitCoordinatorApi,
  owners: DroppedItemPickupOwners,
  input: DroppedItemPickupRequest,
): Effect.Effect<DroppedItemPickupResult, DroppedItemPickupFailure> =>
  Effect.gen(function* () {
    const invalidInput = invalidDroppedItemPickupRequest(input)
    if (invalidInput !== undefined) return yield* Effect.fail(invalidInput)
    const request = yield* Schema.decodeUnknownEffect(DroppedItemPickupRequestSchema)(input)
    const playerSnapshot = yield* coordinator.snapshot(
      owners.playerStorage,
      PlayerStorageSnapshotSchema,
    )
    const droppedItemsSnapshot = yield* coordinator.snapshot(
      owners.droppedItems,
      DroppedItemOwnerSnapshotSchema,
    )
    if (playerSnapshot.revision !== droppedItemsSnapshot.revision) {
      return yield* Effect.fail(new WorldRevisionConflict({
        expected: playerSnapshot.revision,
        actual: droppedItemsSnapshot.revision,
      }))
    }
    const plan = yield* planDroppedItemPickup(
      request,
      playerSnapshot.state,
      droppedItemsSnapshot.state,
    )
    if (plan.planned.length === 0) {
      return yield* Schema.decodeUnknownEffect(DroppedItemPickupResultSchema)([])
    }
    const delta = yield* coordinator.commit({
      expectedRevision: playerSnapshot.revision,
      expectedDimensions: [],
      changes: [
        { ownerId: owners.playerStorage, state: plan.playerStorage },
        { ownerId: owners.droppedItems, state: plan.droppedItems },
      ],
    })
    const committedPlayerState = delta.changes.find(({ owner }) => owner === owners.playerStorage)
    const committedDroppedItemsState = delta.changes.find(({ owner }) => owner === owners.droppedItems)
    if (committedPlayerState === undefined || committedDroppedItemsState === undefined) {
      const missingOwners = [
        ...(committedPlayerState === undefined ? [owners.playerStorage] : []),
        ...(committedDroppedItemsState === undefined ? [owners.droppedItems] : []),
      ]
      return yield* Effect.fail(yield* Schema.decodeUnknownEffect(
        DroppedItemPickupCommitIncompleteSchema,
      )({
        _tag: 'DroppedItemPickupCommitIncomplete',
        missingOwners,
      }))
    }
    const committedDroppedItems = yield* Schema.decodeUnknownEffect(
      DroppedItemOwnerSnapshotSchema,
    )(committedDroppedItemsState.state)
    return yield* droppedItemPickupResultAfterCommit(plan, committedDroppedItems)
  })

export type DroppedItemMetadata = {
  readonly customName?: TextComponent
  readonly itemComponents?: DroppedItemComponentRemainder
  readonly enchantedItem?: EnchantedItem
}

/**
 * The anvil-rename and enchantment facts an entity's `behaviour` carries once it
 * passes `isDroppedItemBehaviour`. Re-decoded through `decodeEnchantedItem`
 * rather than read off the trusted fields directly, so an item/durability/
 * enchantment combination this repository's own rules could not have produced
 * (a corrupt save, a hand-edited fixture) surfaces as "no enchantment metadata"
 * instead of a value nothing validated. Absent `enchantments` (never dropped
 * with any) and empty `enchantments` (dropped with zero, known) are different
 * facts: only the latter decodes and appears as `enchantedItem`.
 */
export const droppedItemMetadataFromBehaviour = (behaviour: unknown): DroppedItemMetadata => {
  if (!isDroppedItemBehaviour(behaviour)) return {}
  const enchantedItem = decodeEnchantedItem({
    item: behaviour.item,
    durability: behaviour.durability,
    enchantments: behaviour.enchantments,
  })
  return {
    ...(behaviour.customName === undefined ? {} : { customName: behaviour.customName }),
    ...(behaviour.itemComponents === undefined ? {} : { itemComponents: behaviour.itemComponents }),
    ...(enchantedItem.ok ? { enchantedItem: enchantedItem.value } : {}),
  }
}

/** How long a dropped item sits before despawning, absent a beacon or other rule that extends it. */
export const DROPPED_ITEM_LIFETIME_SECS = 300

export type DroppedItemLifetimeTracker = {
  readonly elapsed: (dimension: string, entityId: string) => number
  readonly restore: (
    dimension: string,
    entries: ReadonlyArray<{ readonly entityId: string; readonly elapsedSecs: number }>,
  ) => Result.Result<void, DroppedItemLifetimeFailure>
  readonly advance: (
    dimension: string,
    deltaSecs: number,
    entityIds: ReadonlyArray<string>,
  ) => Result.Result<ReadonlyArray<string>, DroppedItemLifetimeFailure>
}

export type DroppedItemLifetimeFailure = Readonly<{
  _tag: 'InvalidDroppedItemLifetimeInput'
  field: 'lifetimeSecs' | 'elapsedSecs' | 'deltaSecs' | 'entityIds'
}>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Per-dimension elapsed-lifetime bookkeeping for dropped items, keyed by entity
 * id rather than carried on `DroppedItemBehaviour` itself: the roster only ever
 * holds the entities currently alive, so `advance` uses the frame's live id set
 * to both age existing entries and drop stale ones (an id that despawned or was
 * picked up by another path) in the same pass — a fact no per-entity field can
 * express on its own.
 */
export function createDroppedItemLifetimeTracker(): DroppedItemLifetimeTracker
export function createDroppedItemLifetimeTracker(lifetimeSecs: number): Result.Result<
  DroppedItemLifetimeTracker,
  DroppedItemLifetimeFailure
>
export function createDroppedItemLifetimeTracker(
  lifetimeSecs?: number,
): DroppedItemLifetimeTracker | Result.Result<DroppedItemLifetimeTracker, DroppedItemLifetimeFailure> {
  const suppliedLifetime = arguments.length > 0
  const resolvedLifetime = suppliedLifetime ? lifetimeSecs : DROPPED_ITEM_LIFETIME_SECS
  if (
    resolvedLifetime === undefined ||
    !Number.isFinite(resolvedLifetime) ||
    resolvedLifetime < 0
  ) return Result.fail({ _tag: 'InvalidDroppedItemLifetimeInput', field: 'lifetimeSecs' })
  const lifetime = resolvedLifetime

  const elapsedByDimension = new Map<string, Map<string, number>>()

  const tracker: DroppedItemLifetimeTracker = {
    elapsed: (dimension, entityId) => {
      const elapsedByEntity = elapsedByDimension.get(dimension)
      if (elapsedByEntity === undefined) return 0
      const elapsedSecs = elapsedByEntity.get(entityId)
      return elapsedSecs === undefined ? 0 : elapsedSecs
    },
    restore: (dimension, entries) => {
      if (!Array.isArray(entries)) {
        return Result.fail({ _tag: 'InvalidDroppedItemLifetimeInput', field: 'elapsedSecs' })
      }
      const restored = new Map<string, number>()
      for (const entry of entries) {
        if (!isRecord(entry)) {
          return Result.fail({ _tag: 'InvalidDroppedItemLifetimeInput', field: 'elapsedSecs' })
        }
        const entityId = entry['entityId']
        const elapsedSecs = entry['elapsedSecs']
        if (
          typeof entityId !== 'string' ||
          typeof elapsedSecs !== 'number' ||
          !Number.isFinite(elapsedSecs) ||
          elapsedSecs < 0
        ) return Result.fail({ _tag: 'InvalidDroppedItemLifetimeInput', field: 'elapsedSecs' })
        restored.set(entityId, elapsedSecs)
      }
      elapsedByDimension.set(dimension, restored)
      return Result.succeed(undefined)
    },
    advance: (dimension, deltaSecs, entityIds) => {
      if (!Number.isFinite(deltaSecs) || deltaSecs < 0) {
        return Result.fail({ _tag: 'InvalidDroppedItemLifetimeInput', field: 'deltaSecs' })
      }
      if (!Array.isArray(entityIds) || entityIds.some((entityId) => typeof entityId !== 'string')) {
        return Result.fail({ _tag: 'InvalidDroppedItemLifetimeInput', field: 'entityIds' })
      }
      const elapsedByEntity = elapsedByDimension.get(dimension)
      const present = new Set(entityIds)
      const next = new Map<string, number>()
      const expired: string[] = []
      for (const entityId of present) {
        const previous = elapsedByEntity?.get(entityId)
        const elapsedSecs = (previous === undefined ? 0 : previous) + deltaSecs
        if (!Number.isFinite(elapsedSecs)) {
          return Result.fail({ _tag: 'InvalidDroppedItemLifetimeInput', field: 'deltaSecs' })
        }
        if (elapsedSecs >= lifetime) {
          expired.push(entityId)
        } else {
          next.set(entityId, elapsedSecs)
        }
      }
      elapsedByDimension.set(dimension, next)
      return Result.succeed(expired)
    },
  }
  return suppliedLifetime ? Result.succeed(tracker) : tracker
}

/**
 * A dying player's custom names and enchantments, keyed the way the caller's
 * own metadata store keys them: an inventory slot by its index (as a string)
 * and an equipment slot by `equipment:<slot>` — this file makes no claim
 * about that store's shape beyond the two lookups it needs, so it takes them
 * as a plain record rather than importing the store itself.
 */
export type PlayerSlotMetadata = {
  readonly customNames: Readonly<Record<string, string>>
  readonly enchantedItems: Readonly<Record<string, EnchantedItem>>
}

const deathDropMetadataForSlot = (
  key: string,
  stack: ItemStack,
  durability: Durability | null,
  metadata: PlayerSlotMetadata | undefined,
): Result.Result<
  Pick<DroppedItemSpawn, 'customName' | 'enchantments'>,
  DeathDropsFromPlayerStorageFailure | Schema.SchemaError
> => {
  const componentEnchantments = stack.components.enchantments
  const enchantmentsFromComponents = componentEnchantments === undefined
    ? Result.succeed(undefined)
    : Schema.decodeUnknownResult(Schema.Array(DroppedItemEnchantmentSchema))(
      Object.entries(componentEnchantments).map(([id, level]) => ({
        id: id.replace(/^minecraft:/, ''),
        level,
      })),
    )
  if (Result.isFailure(enchantmentsFromComponents)) return Result.fail(enchantmentsFromComponents.failure)

  if (componentEnchantments !== undefined) {
    const validBehaviour = Schema.decodeUnknownResult(DroppedItemBehaviourSnapshotSchema)({
      _tag: 'DroppedItem',
      item: stack.item,
      count: stack.count,
      durability,
      enchantments: enchantmentsFromComponents.success,
    })
    if (Result.isFailure(validBehaviour)) return Result.fail(validBehaviour.failure)
  }

  if (metadata === undefined) return Result.succeed({
    ...(enchantmentsFromComponents.success === undefined
      ? {}
      : { enchantments: enchantmentsFromComponents.success.map((enchantment) => ({ ...enchantment })) }),
  })
  if (
    !isRecord(metadata) ||
    !isRecord(metadata.customNames) ||
    !isRecord(metadata.enchantedItems)
  ) return Result.fail({ _tag: 'InvalidPlayerSlotMetadata', field: 'metadata' })

  const hasCustomName = Object.hasOwn(metadata.customNames, key)
  const customName = metadata.customNames[key]
  if (hasCustomName && typeof customName !== 'string') {
    return Result.fail({ _tag: 'InvalidPlayerSlotMetadata', field: 'customName' })
  }
  const hasEnchantedItem = Object.hasOwn(metadata.enchantedItems, key)
  const enchantedItem = metadata.enchantedItems[key]
  if (hasEnchantedItem && enchantedItem === undefined) {
    return Result.fail({ _tag: 'InvalidPlayerSlotMetadata', field: 'enchantedItem' })
  }
  // A metadata entry whose `item` no longer matches is stale (the slot was
  // refilled with something else since the entry was recorded) and is
  // dropped rather than attached to the wrong stack.
  const decodedEnchantedItem = hasEnchantedItem ? decodeEnchantedItem(enchantedItem) : undefined
  if (decodedEnchantedItem !== undefined && !decodedEnchantedItem.ok) {
    return Result.fail({ _tag: 'InvalidPlayerSlotMetadata', field: 'enchantedItem' })
  }
  const enchantments = decodedEnchantedItem?.ok === true && decodedEnchantedItem.value.item === stack.item
    ? decodedEnchantedItem.value.enchantments.map((enchantment) => ({ ...enchantment }))
    : enchantmentsFromComponents.success?.map((enchantment) => ({ ...enchantment }))
  return Result.succeed({
    ...(customName === undefined ? {} : { customName }),
    ...(enchantments === undefined ? {} : { enchantments }),
  })
}

const deathDropHasVanishingCurse = (
  key: string,
  stack: ItemStack,
  metadata: PlayerSlotMetadata | undefined,
): boolean => {
  if (vanishingCurseRemovesOnDeath(stack.components.enchantments ?? [])) return true
  const enchantedItem = metadata?.enchantedItems[key]
  if (enchantedItem === undefined || enchantedItem.item !== stack.item) return false
  return vanishingCurseRemovesOnDeath(enchantedItem.enchantments)
}

/**
 * Everything a dying player's inventory and equipment spill onto the ground,
 * as spawn requests ready for `spawnDroppedItems` — one per occupied slot,
 * empty slots contributing nothing. `keepInventory` (whether to call this at
 * all) is the caller's game-rule decision, not this rule's.
 */
export type DeathDropsFromPlayerStorageFailure = Extract<
  PlayerStorageFailure,
  { readonly _tag: 'InvalidInventoryDurability' }
> | Readonly<{
  _tag: 'InvalidPlayerSlotMetadata'
  field: 'metadata' | 'customName' | 'enchantedItem'
}>

export function deathDropsFromPlayerStorage(
  storage: PlayerStorage,
  at: Position,
  metadata?: PlayerSlotMetadata,
): Result.Result<
  ReadonlyArray<PlayerDeathDropSpawn>,
  DeathDropsFromPlayerStorageFailure | Schema.SchemaError
> {
  if (arguments.length >= 3 && metadata === undefined) {
    return Result.fail({ _tag: 'InvalidPlayerSlotMetadata', field: 'metadata' })
  }
  const drops: Array<PlayerDeathDropSpawn> = []

  const appendDrop = (
    key: string,
    stack: ItemStack,
    durability: Durability | null,
  ): Result.Result<void, DeathDropsFromPlayerStorageFailure | Schema.SchemaError> => {
    // Validate the slot metadata first so the curse check only reads a decoded entry.
    const itemMetadata = deathDropMetadataForSlot(key, stack, durability, metadata)
    if (Result.isFailure(itemMetadata)) return Result.fail(itemMetadata.failure)
    if (deathDropHasVanishingCurse(key, stack, metadata)) return Result.succeed(undefined)
    drops.push({
      item: stack.item,
      count: stack.count,
      at,
      durability: copyDurability(durability),
      ...itemMetadata.success,
    })
    return Result.succeed(undefined)
  }

  for (const [index, stack] of storage.inventory.slots.entries()) {
    if (stack === undefined) continue
    const durability = storage.inventoryDurability[index]
    if (durability === undefined) {
      return Result.fail({ _tag: 'InvalidInventoryDurability', slotIndex: index, item: stack.item })
    }
    const result = appendDrop(String(index), stack, durability)
    if (Result.isFailure(result)) return Result.fail(result.failure)
  }

  for (const slot of EQUIPMENT_SLOTS) {
    const stack = storage.equipment.slots[slot]
    if (stack === null) continue
    const result = appendDrop(`equipment:${slot}`, stack, stack.durability)
    if (Result.isFailure(result)) return Result.fail(result.failure)
  }

  return Result.succeed(drops)
}
