import { describe, expect, it } from '@effect/vitest'
import { DAMAGE_TYPE_DEFINITIONS, damageResistantComponent, ResourceLocation, TagLocation, type ItemType } from '@nerima-games/mc-kernel'
import { Result } from 'effect'
import { droppedItemLavaContact } from '../src/index'

const stone = { item: 'stone' as const }

describe('dropped item lava contact', () => {
  it('reports the lava loss when the item overlaps a lava volume', () => {
    expect(droppedItemLavaContact(
      { x: 0.5, y: 1, z: 0.5 },
      [{ min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1.1, z: 1 } }],
      stone,
    )).toStrictEqual({ _tag: 'Despawn', reason: 'lava' })
  })

  it('keeps an item outside lava and one touching only the boundary', () => {
    const lava = [{ min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }]
    expect(droppedItemLavaContact({ x: 2, y: 0, z: 0 }, lava, stone)).toStrictEqual({ _tag: 'Keep' })
    expect(droppedItemLavaContact({ x: 1.125, y: 0, z: 0.5 }, lava, stone)).toStrictEqual({ _tag: 'Keep' })
    expect(droppedItemLavaContact({ x: -0.125, y: 0, z: 0.5 }, lava, stone)).toStrictEqual({ _tag: 'Keep' })
    expect(droppedItemLavaContact({ x: 0.5, y: 1, z: 0.5 }, lava, stone)).toStrictEqual({ _tag: 'Keep' })
    expect(droppedItemLavaContact({ x: 0.5, y: 0, z: -0.125 }, lava, stone)).toStrictEqual({ _tag: 'Keep' })
    expect(droppedItemLavaContact({ x: 0.5, y: 0, z: 1.125 }, lava, stone)).toStrictEqual({ _tag: 'Keep' })
    expect(droppedItemLavaContact({ x: 0.5, y: 0, z: 0.5 }, [], stone)).toStrictEqual({ _tag: 'Keep' })
  })

  it('recognizes an overlap on each edge and ignores a volume below the item', () => {
    const lava = [{ min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }]
    for (const at of [
      { x: 1.124, y: 0, z: 0.5 },
      { x: -0.124, y: 0, z: 0.5 },
      { x: 0.5, y: -0.249, z: 0.5 },
      { x: 0.5, y: 0, z: 1.124 },
      { x: 0.5, y: 0, z: -0.124 },
    ]) expect(droppedItemLavaContact(at, lava, stone)).toStrictEqual({ _tag: 'Despawn', reason: 'lava' })
    expect(droppedItemLavaContact({ x: 0.5, y: -0.25, z: 0.5 }, lava, stone)).toStrictEqual({ _tag: 'Keep' })
  })

  it('rejects invalid input even when another volume overlaps', () => {
    const lava = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }
    expect(droppedItemLavaContact({ x: Number.NaN, y: 0, z: 0 }, [lava], stone))
      .toStrictEqual({ _tag: 'InvalidInput', field: 'feetPosition' })
    expect(droppedItemLavaContact({ x: 0.5, y: 0, z: 0.5 }, [lava, { ...lava, max: lava.min }], stone))
      .toStrictEqual({ _tag: 'InvalidInput', field: 'lavaVolumes' })
    expect(droppedItemLavaContact({ x: 0, y: 0, z: 0 }, null as never, stone))
      .toStrictEqual({ _tag: 'InvalidInput', field: 'lavaVolumes' })
    const position = { x: 0.5, y: 0, z: 0.5 }
    for (const properties of [null, { item: 'unknown' }, { item: 'stone', damageResistant: {} },
      { item: 'stone', damageTypeTags: null },
      { item: 'stone', damageTypeTags: { invalid: ['minecraft:lava'] } },
      { item: 'stone', damageTypeTags: { '#example:protected': ['!invalid'] } },
      { item: 'stone', damageTypeTags: { '#example:protected': ['#example:protected'] } }]) {
      expect(droppedItemLavaContact(position, [lava], properties as never))
        .toStrictEqual({ _tag: 'InvalidInput', field: 'properties' })
    }
    for (const max of [{ x: 1, y: 0, z: 1 }, { x: 1, y: 1, z: 0 }]) {
      expect(droppedItemLavaContact(position, [{ ...lava, max }], stone))
        .toStrictEqual({ _tag: 'InvalidInput', field: 'lavaVolumes' })
    }
  })

  it('uses item defaults and explicit damage resistance', () => {
    const at = { x: 0.5, y: 0, z: 0.5 }
    const lava = [{ min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }]
    const fire = Result.getOrThrow(damageResistantComponent(TagLocation('#minecraft:is_fire')))
    expect(DAMAGE_TYPE_DEFINITIONS.lava.kind).toBe('fire')
    const lavaOnly = Result.getOrThrow(damageResistantComponent([ResourceLocation('minecraft:lava')]))
    const directLava = Result.getOrThrow(damageResistantComponent(ResourceLocation('minecraft:lava')))
    const shortLava = Result.getOrThrow(damageResistantComponent(ResourceLocation('lava')))
    const shortFire = Result.getOrThrow(damageResistantComponent(TagLocation('#is_fire')))
    const otherList = Result.getOrThrow(damageResistantComponent([ResourceLocation('minecraft:fall')]))
    const explosion = Result.getOrThrow(damageResistantComponent(ResourceLocation('minecraft:explosion')))
    expect(droppedItemLavaContact(at, lava, { item: 'netherite_ingot' })).toStrictEqual({ _tag: 'Keep' })
    const resistantItems: ReadonlyArray<ItemType> = [
      'netherite_axe', 'netherite_boots', 'netherite_chestplate', 'netherite_helmet',
      'netherite_hoe', 'netherite_ingot', 'netherite_leggings', 'netherite_pickaxe',
      'netherite_scrap', 'netherite_shovel', 'netherite_sword',
    ]
    for (const item of resistantItems) expect(droppedItemLavaContact(at, lava, { item })).toStrictEqual({ _tag: 'Keep' })
    expect(droppedItemLavaContact(at, lava, { ...stone, damageResistant: fire })).toStrictEqual({ _tag: 'Keep' })
    expect(droppedItemLavaContact(at, lava, { ...stone, damageResistant: lavaOnly })).toStrictEqual({ _tag: 'Keep' })
    expect(droppedItemLavaContact(at, lava, { ...stone, damageResistant: directLava })).toStrictEqual({ _tag: 'Keep' })
    expect(droppedItemLavaContact(at, lava, { ...stone, damageResistant: shortLava })).toStrictEqual({ _tag: 'Keep' })
    expect(droppedItemLavaContact(at, lava, { ...stone, damageResistant: shortFire })).toStrictEqual({ _tag: 'Keep' })
    expect(droppedItemLavaContact(at, lava, { ...stone, damageResistant: otherList }))
      .toStrictEqual({ _tag: 'Despawn', reason: 'lava' })
    expect(droppedItemLavaContact(at, lava, { item: 'netherite_ingot', damageResistant: explosion }))
      .toStrictEqual({ _tag: 'Despawn', reason: 'lava' })
    expect(droppedItemLavaContact(at, lava, { item: 'netherite_ingot', damageResistant: null }))
      .toStrictEqual({ _tag: 'Despawn', reason: 'lava' })
    expect(droppedItemLavaContact(at, lava, { item: 'netherite_upgrade_smithing_template' }))
      .toStrictEqual({ _tag: 'Despawn', reason: 'lava' })
    expect(droppedItemLavaContact(at, lava, { item: 'nether_star' })).toStrictEqual({ _tag: 'Despawn', reason: 'lava' })
  })

  it('requires a membership result for non-vanilla damage tags', () => {
    const at = { x: 0.5, y: 0, z: 0.5 }
    const lava = [{ min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }]
    const resistance = Result.getOrThrow(damageResistantComponent(TagLocation('#example:protected')))
    expect(droppedItemLavaContact(at, lava, { ...stone, damageResistant: resistance }))
      .toStrictEqual({ _tag: 'UnresolvedDamageTypeTag', tag: '#example:protected' })
    expect(droppedItemLavaContact(at, lava, {
      ...stone, damageResistant: resistance,
      damageTypeTags: { [TagLocation('#example:protected')]: [ResourceLocation('minecraft:lava')] },
    })).toStrictEqual({ _tag: 'Keep' })
    expect(droppedItemLavaContact(at, lava, {
      ...stone, damageResistant: resistance,
      damageTypeTags: { [TagLocation('#example:protected')]: [ResourceLocation('lava')] },
    })).toStrictEqual({ _tag: 'Keep' })
    expect(droppedItemLavaContact(at, lava, {
      ...stone, damageResistant: resistance,
      damageTypeTags: { [TagLocation('#example:protected')]: [ResourceLocation('minecraft:fall')] },
    })).toStrictEqual({ _tag: 'Despawn', reason: 'lava' })
    const shortTag = Result.getOrThrow(damageResistantComponent(TagLocation('#protected')))
    const longTag = Result.getOrThrow(damageResistantComponent(TagLocation('#minecraft:protected')))
    expect(droppedItemLavaContact(at, lava, { ...stone, damageResistant: shortTag }))
      .toStrictEqual({ _tag: 'UnresolvedDamageTypeTag', tag: '#protected' })
    expect(droppedItemLavaContact(at, lava, {
      ...stone, damageResistant: shortTag,
      damageTypeTags: { [TagLocation('#minecraft:protected')]: [ResourceLocation('lava')] },
    })).toStrictEqual({ _tag: 'Keep' })
    expect(droppedItemLavaContact(at, lava, {
      ...stone, damageResistant: longTag,
      damageTypeTags: { [TagLocation('#protected')]: [ResourceLocation('lava')] },
    })).toStrictEqual({ _tag: 'Keep' })
    expect(droppedItemLavaContact(at, lava, {
      ...stone, damageResistant: shortTag,
      damageTypeTags: {
        [TagLocation('#protected')]: [ResourceLocation('lava')],
        [TagLocation('#minecraft:protected')]: [ResourceLocation('fall')],
      },
    })).toStrictEqual({ _tag: 'InvalidInput', field: 'properties' })
  })
})
