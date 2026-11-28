import { describe, expect, it } from '@effect/vitest'
import * as FastCheck from 'fast-check'
import { Result, Schema } from 'effect'
import { EnchantmentLevel, itemComponents, itemStack, MaxStackSize, StackCount, type ItemType } from '@nerima-games/mc-kernel'
import { durabilityForItem, EntityId } from '@nerima-games/mc-sim'
import {
  DROPPED_ITEM_MERGE_DISTANCE,
  DROPPED_ITEM_PICKUP_DELAY_TICKS,
  mergeNearbyDroppedItems,
  withoutPickupDelays,
} from '../src/domain/entities/dropped-item-merge'
import type { Enchantment } from '../src/domain/enchantment'
import { DroppedItemOwnerSnapshotSchema, droppedItemSpawnMetadataFromStack, type DroppedItemOwnerSnapshot } from '../src/domain/entities/dropped-item'
import { position } from './support/coordinate-fixtures'

type DroppedRecord = DroppedItemOwnerSnapshot['items'][number]
type Behaviour = DroppedRecord['behaviour']

const record = (
  id: string,
  at: readonly [number, number, number],
  count: number,
  extra: Partial<Omit<Behaviour, '_tag' | 'count'>> & {
    readonly velocity?: DroppedRecord['velocity']
    // Defaults to the overworld; `null` builds a record without a dimension.
    readonly dimension?: DroppedRecord['dimension'] | null
  } = {},
): DroppedRecord => {
  const { velocity, dimension = 'overworld', ...behaviour } = extra
  return {
    id: EntityId(id),
    feetPosition: position(...at),
    ...(velocity === undefined ? {} : { velocity }),
    ...(dimension === null ? {} : { dimension }),
    behaviour: {
      _tag: 'DroppedItem',
      item: 'gunpowder' satisfies ItemType,
      count: StackCount(count),
      durability: null,
      ...behaviour,
    },
  }
}

const ITEMS: ReadonlyArray<ItemType> = ['gunpowder', 'stick', 'stone']

const limited = (maxStackSize: number): NonNullable<Behaviour['itemComponents']> => {
  const components = Result.getOrThrow(itemComponents('gunpowder', { maxStackSize: MaxStackSize(maxStackSize) }))
  const stack = Result.getOrThrow(itemStack('gunpowder', StackCount(1), { components }))
  const { itemComponents: remainder } = Result.getOrThrow(droppedItemSpawnMetadataFromStack(stack, null))
  if (remainder === undefined) throw new Error('stack metadata has no component remainder')
  return remainder
}

const merge = (...items: ReadonlyArray<DroppedRecord>) => mergeNearbyDroppedItems({ items })
const mergedItems = (...items: ReadonlyArray<DroppedRecord>): ReadonlyArray<DroppedRecord> => {
  const result = merge(...items)
  if (result === undefined) throw new Error('expected a merge')
  return result.items
}
const counts = (items: ReadonlyArray<DroppedRecord>) => items.map(({ id, behaviour }) => [id, behaviour.count])

describe('dropped item merge constants', () => {
  it('exposes the ten tick delay and the 0.75 block merge distance', () => {
    expect(DROPPED_ITEM_PICKUP_DELAY_TICKS).toBe(10)
    expect(DROPPED_ITEM_MERGE_DISTANCE).toBe(0.75)
  })
})

describe('mergeNearbyDroppedItems', () => {
  it('merges identical stationary stacks into the earlier record', () => {
    const items = mergedItems(record('a', [0, 64, 0], 3), record('b', [0.5, 64, 0], 5))
    expect(counts(items)).toEqual([[EntityId('a'), 8]])
  })

  it('returns undefined when nothing merged', () => {
    expect(merge()).toBeUndefined()
    expect(merge(record('a', [0, 64, 0], 1))).toBeUndefined()
    expect(merge(record('a', [0, 64, 0], 1), record('b', [5, 64, 0], 1))).toBeUndefined()
  })

  it('keeps the earlier snapshot position as the target regardless of id order', () => {
    const items = mergedItems(record('z', [0, 64, 0], 1), record('a', [0.25, 64, 0], 1))
    expect(items.map(({ id }) => id)).toEqual([EntityId('z')])
  })

  it('moves the target to the count-weighted average position', () => {
    const [merged] = mergedItems(record('a', [0, 64, 0], 1), record('b', [0.6, 64.3, -0.3], 3))
    expect(merged?.feetPosition.x).toBeCloseTo(0.45)
    expect(merged?.feetPosition.y).toBeCloseTo(64.225)
    expect(merged?.feetPosition.z).toBeCloseTo(-0.225)
  })

  describe('distance boundary', () => {
    it('merges at exactly 0.75 blocks along each axis', () => {
      expect(merge(record('a', [0, 64, 0], 1), record('b', [0.75, 64, 0], 1))).toBeDefined()
      expect(merge(record('a', [0, 64, 0], 1), record('b', [0, 64.75, 0], 1))).toBeDefined()
      expect(merge(record('a', [0, 64, 0], 1), record('b', [0, 64, -0.75], 1))).toBeDefined()
    })

    it('does not merge just beyond 0.75 blocks', () => {
      expect(merge(record('a', [0, 64, 0], 1), record('b', [0.7500001, 64, 0], 1))).toBeUndefined()
      expect(merge(record('a', [0, 64, 0], 1), record('b', [0.5, 64, 0.6], 1))).toBeUndefined()
    })

    it('finds neighbours across grid cells, including negative coordinates', () => {
      expect(merge(record('a', [0.7, 64, 0], 1), record('b', [1.45, 64, 0], 1))).toBeDefined()
      expect(merge(record('a', [-0.1, 64, -0.1], 1), record('b', [0.5, 64, 0.3], 1))).toBeDefined()
      expect(merge(record('a', [-0.76, 64, 0], 1), record('b', [-0.01, 64, 0], 1))).toBeDefined()
    })
  })

  describe('identity of the stacks', () => {
    const near = [0.1, 64, 0] as const
    const wooden = durabilityForItem('wooden_pickaxe')

    it('does not merge different items', () => {
      expect(merge(
        record('a', [0, 64, 0], 1),
        record('b', near, 1, { item: 'stick' }),
      )).toBeUndefined()
    })

    it('does not merge different durability', () => {
      expect(merge(record('a', [0, 64, 0], 1), record('b', near, 1, { durability: wooden }))).toBeUndefined()
      expect(merge(
        record('a', [0, 64, 0], 1, { durability: wooden }),
        record('b', near, 1, { durability: wooden === null ? null : { ...wooden, current: 1 } }),
      )).toBeUndefined()
    })

    it('does not merge different custom names or enchantments', () => {
      expect(merge(
        record('a', [0, 64, 0], 1, { customName: 'One' }),
        record('b', near, 1, { customName: 'Two' }),
      )).toBeUndefined()
      expect(merge(record('a', [0, 64, 0], 1, { customName: 'One' }), record('b', near, 1))).toBeUndefined()
      expect(merge(
        record('a', [0, 64, 0], 1, { enchantments: [{ id: 'unbreaking', level: EnchantmentLevel(1) }] }),
        record('b', near, 1, { enchantments: [{ id: 'unbreaking', level: EnchantmentLevel(2) }] }),
      )).toBeUndefined()
    })

    it('does not merge different item components', () => {
      expect(merge(
        record('a', [0, 64, 0], 1, { itemComponents: limited(16) }),
        record('b', near, 1),
      )).toBeUndefined()
      expect(merge(
        record('a', [0, 64, 0], 1, { itemComponents: limited(16) }),
        record('b', near, 1, { itemComponents: limited(32) }),
      )).toBeUndefined()
    })

    it('merges stacks whose metadata is deep-equal regardless of key order', () => {
      const unbreaking: Enchantment['id'] = 'unbreaking'
      const first = { enchantments: [{ id: unbreaking, level: EnchantmentLevel(1) }], customName: 'Same' }
      const second = { customName: 'Same', enchantments: [{ level: EnchantmentLevel(1), id: unbreaking }] }
      expect(merge(record('a', [0, 64, 0], 1, first), record('b', near, 1, second))).toBeDefined()
    })

    it('REGRESSION: identical stacks at the same coordinates in different dimensions do not merge', () => {
      expect(merge(
        record('a', [0, 64, 0], 1, { dimension: 'overworld' }),
        record('b', near, 1, { dimension: 'nether' }),
      )).toBeUndefined()
    })

    it('still merges identical stacks that share a dimension', () => {
      expect(merge(
        record('a', [0, 64, 0], 1, { dimension: 'nether' }),
        record('b', near, 1, { dimension: 'nether' }),
      )).toBeDefined()
    })

    it('REGRESSION: records without a dimension never merge, with each other or with a dimensioned stack', () => {
      expect(merge(record('a', [0, 64, 0], 1, { dimension: null }), record('b', near, 1, { dimension: null }))).toBeUndefined()
      expect(merge(record('a', [0, 64, 0], 1, { dimension: null }), record('b', near, 1))).toBeUndefined()
      expect(merge(record('a', [0, 64, 0], 1), record('b', near, 1, { dimension: null }))).toBeUndefined()
    })

    it('does not merge moving items, even with a stationary neighbour', () => {
      const velocity = { x: 0, y: 0, z: 0 }
      expect(merge(
        record('a', [0, 64, 0], 1, { velocity, dimension: 'overworld' }),
        record('b', near, 1, { dimension: 'overworld' }),
      )).toBeUndefined()
      expect(merge(
        record('a', [0, 64, 0], 1, { velocity, dimension: 'overworld' }),
        record('b', near, 1, { velocity, dimension: 'overworld' }),
      )).toBeUndefined()
    })
  })

  describe('stack limit', () => {
    it('leaves the overflow as its own record at its own position', () => {
      const items = mergedItems(record('a', [0, 64, 0], 60), record('b', [0.5, 64, 0], 10))
      expect(counts(items)).toEqual([[EntityId('a'), 64], [EntityId('b'), 6]])
      expect(items[0]?.feetPosition.x).toBeCloseTo((0 * 60 + 0.5 * 4) / 64)
      expect(items[1]?.feetPosition.x).toBe(0.5)
    })

    it('never merges into a full stack', () => {
      expect(merge(record('a', [0, 64, 0], 64), record('b', [0.1, 64, 0], 1))).toBeUndefined()
    })

    it('lets the remainder become the next target', () => {
      const items = mergedItems(
        record('a', [0, 64, 0], 63),
        record('b', [0.1, 64, 0], 10),
        record('c', [0.2, 64, 0], 10),
      )
      expect(counts(items)).toEqual([[EntityId('a'), 64], [EntityId('b'), 19]])
    })

    it('honours the component stack limit instead of the item default', () => {
      const limit = { itemComponents: limited(99) }
      expect(counts(mergedItems(
        record('a', [0, 64, 0], 64, limit),
        record('b', [0.1, 64, 0], 30, limit),
      ))).toEqual([[EntityId('a'), 94]])
      expect(counts(mergedItems(
        record('a', [0, 64, 0], 90, limit),
        record('b', [0.1, 64, 0], 30, limit),
      ))).toEqual([[EntityId('a'), 99], [EntityId('b'), 21]])
    })
  })

  describe('pickup delay', () => {
    const delayOf = (first: number | undefined, second: number | undefined) => {
      const [merged] = mergedItems(
        record('a', [0, 64, 0], 1, first === undefined ? {} : { eligibleFromFrame: first }),
        record('b', [0.1, 64, 0], 1, second === undefined ? {} : { eligibleFromFrame: second }),
      )
      return merged === undefined ? 'missing' : Object.hasOwn(merged.behaviour, 'eligibleFromFrame')
        ? merged.behaviour.eligibleFromFrame
        : 'absent'
    }

    it('takes the later delay of the two', () => {
      expect(delayOf(10, 25)).toBe(25)
      expect(delayOf(25, 10)).toBe(25)
    })

    it('treats a missing delay as already eligible', () => {
      expect(delayOf(undefined, 40)).toBe(40)
      expect(delayOf(40, undefined)).toBe(40)
    })

    it('leaves the field absent when neither side has a delay', () => {
      expect(delayOf(undefined, undefined)).toBe('absent')
    })
  })

  describe('order and determinism', () => {
    it('folds a chain into the first record and skips records another target absorbed', () => {
      const items = mergedItems(
        record('a', [0, 64, 0], 1),
        record('b', [0.2, 64, 0], 1),
        record('c', [0.4, 64, 0], 1),
      )
      expect(counts(items)).toEqual([[EntityId('a'), 3]])
    })

    it('skips a candidate that an earlier target already took', () => {
      // a (full after taking s) and t are 1.4 apart; s is within range of both.
      const items = mergedItems(
        record('a', [0, 64, 0], 63),
        record('t', [1.4, 64, 0], 5),
        record('s', [0.7, 64, 0], 1),
      )
      expect(counts(items)).toEqual([[EntityId('a'), 64], [EntityId('t'), 5]])
    })

    it('is a pure function of the snapshot', () => {
      const snapshot: DroppedItemOwnerSnapshot = {
        items: [
          record('a', [0, 64, 0], 3),
          record('x', [10, 64, 0], 1, { item: 'stick' }),
          record('b', [0.3, 64, 0.2], 9),
          record('c', [10.2, 64, 0], 4, { item: 'stick' }),
        ],
      }
      const first = mergeNearbyDroppedItems(snapshot)
      expect(mergeNearbyDroppedItems(snapshot)).toEqual(first)
      expect(counts(first?.items ?? [])).toEqual([[EntityId('a'), 12], [EntityId('x'), 5]])
      expect(snapshot.items).toHaveLength(4)
    })

    it('merging the output again changes nothing', () => {
      const once = mergedItems(record('a', [0, 64, 0], 60), record('b', [0.5, 64, 0], 10))
      expect(merge(...once)).toBeUndefined()
    })
  })

  it('conserves counts, respects the stack limit and stays schema-valid for arbitrary stationary drops', () => {
    const drop = FastCheck.record({
      item: FastCheck.constantFrom(...ITEMS),
      count: FastCheck.integer({ min: 1, max: 64 }),
      x: FastCheck.integer({ min: -8, max: 8 }).map((value) => value / 4),
      z: FastCheck.integer({ min: -8, max: 8 }).map((value) => value / 4),
      delay: FastCheck.option(FastCheck.integer({ min: 0, max: 100 }), { nil: undefined }),
    })
    FastCheck.assert(FastCheck.property(FastCheck.array(drop, { maxLength: 40 }), (drops) => {
      const snapshot: DroppedItemOwnerSnapshot = {
        items: drops.map(({ item, count, x, z, delay }, index) =>
          record(`drop-${index}`, [x, 64, z], count, {
            item, ...(delay === undefined ? {} : { eligibleFromFrame: delay }),
          })),
      }
      const result = mergeNearbyDroppedItems(snapshot)
      const after = result?.items ?? snapshot.items
      const total = (items: ReadonlyArray<DroppedRecord>, item: ItemType) =>
        items.filter(({ behaviour }) => behaviour.item === item).reduce((sum, { behaviour }) => sum + behaviour.count, 0)
      for (const item of ITEMS) {
        expect(total(after, item)).toBe(total(snapshot.items, item))
      }
      expect(after.every(({ behaviour }) => behaviour.count >= 1 && behaviour.count <= 64)).toBe(true)
      expect(Result.isSuccess(Schema.decodeUnknownResult(DroppedItemOwnerSnapshotSchema)({ items: after }))).toBe(true)
      expect(after.length).toBeLessThanOrEqual(snapshot.items.length)
    }), { numRuns: 100 })
  })
})

describe('withoutPickupDelays', () => {
  it('drops the stored pickup tick and returns records without one as the same object', () => {
    const delayed = record('delayed', [0, 64, 0], 2, { eligibleFromFrame: 1_000_000 })
    const plain = record('plain', [5, 64, 0], 1)
    const result = withoutPickupDelays({ items: [delayed, plain] })
    expect(Object.hasOwn(result.items[0]?.behaviour ?? delayed.behaviour, 'eligibleFromFrame')).toBe(false)
    expect(result.items[0]?.behaviour.count).toBe(2)
    expect(result.items[1]).toBe(plain)
  })
})
