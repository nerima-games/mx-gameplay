import { describe, expect, it } from '@effect/vitest'
import { droppedItemLavaContact } from '../src/index'

describe('dropped item lava contact', () => {
  it('reports the lava loss when the item overlaps a lava volume', () => {
    expect(droppedItemLavaContact(
      { x: 0.5, y: 1, z: 0.5 },
      [{ min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1.1, z: 1 } }],
    )).toStrictEqual({ _tag: 'Despawn', reason: 'lava' })
  })

  it('keeps an item outside lava and one touching only the boundary', () => {
    const lava = [{ min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }]
    expect(droppedItemLavaContact({ x: 2, y: 0, z: 0 }, lava)).toStrictEqual({ _tag: 'Keep' })
    expect(droppedItemLavaContact({ x: 1.125, y: 0, z: 0.5 }, lava)).toStrictEqual({ _tag: 'Keep' })
    expect(droppedItemLavaContact({ x: 0.5, y: 1, z: 0.5 }, lava)).toStrictEqual({ _tag: 'Keep' })
    expect(droppedItemLavaContact({ x: 0.5, y: 0, z: 0.5 }, [])).toStrictEqual({ _tag: 'Keep' })
  })
})
