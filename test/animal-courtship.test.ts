import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { NonNegativeTickCount } from '@nerima-games/mc-kernel'
import { EntityId, EntityKind } from '@nerima-games/mc-sim'
import { position } from './support/coordinate-fixtures'
import { stepAnimalCourtship, type Courtship } from '../src/domain/mob/animal-courtship'

const animal = (id: string, x: number, kind = 'cow', eligible = true) => ({
  id: EntityId(id), kind: EntityKind(kind), position: position(x, 64, 0), eligible,
})

describe('animal courtship', () => {
  it('pairs eligible roster entries without reuse across roster sizes', () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 30 }), (count) => {
      const candidates = Array.from({ length: count }, (_, index) => animal(`animal:${index}`, 0))
      const result = stepAnimalCourtship(candidates, [])
      const used = result.ongoing.flatMap(({ first, second }) => [first, second])
      expect(used).toHaveLength(Math.floor(count / 2) * 2)
      expect(new Set(used).size).toBe(used.length)
      expect(stepAnimalCourtship(candidates, [])).toEqual(result)
    }))
  })
  it('selects partners deterministically in roster order without sharing a partner', () => {
    const candidates = [animal('a', 0), animal('b', 1), animal('c', 2), animal('d', 3)]
    const expected = [
      { first: EntityId('a'), second: EntityId('b'), ticks: 1 },
      { first: EntityId('c'), second: EntityId('d'), ticks: 1 },
    ]
    expect(stepAnimalCourtship(candidates, [])).toEqual({ ongoing: expected, completed: [] })
    expect(stepAnimalCourtship(candidates, [])).toEqual({ ongoing: expected, completed: [] })
  })

  it('requires same kind, eligibility, proximity and 60 ticks', () => {
    const first = animal('a', 0)
    expect(stepAnimalCourtship([first, animal('b', 1, 'sheep')], [])).toEqual({ ongoing: [], completed: [] })
    expect(stepAnimalCourtship([first, animal('b', 1, 'cow', false)], [])).toEqual({ ongoing: [], completed: [] })
    expect(stepAnimalCourtship([first, animal('b', 8.01)], [])).toEqual({ ongoing: [], completed: [] })
    let ongoing: ReadonlyArray<Courtship> = []
    for (let tick = 1; tick <= 59; tick++) {
      const result = stepAnimalCourtship([first, animal('b', 1)], ongoing)
      expect(result.completed).toEqual([])
      ongoing = result.ongoing
    }
    expect(ongoing[0]?.ticks).toBe(59)
    expect(stepAnimalCourtship([first, animal('b', 3)], ongoing).completed).toEqual([])
    expect(stepAnimalCourtship([first, animal('b', 2.99)], ongoing).completed).toEqual([
      { first: EntityId('a'), second: EntityId('b'), ticks: 60 },
    ])
  })

  it('releases disappeared or ineligible partners and restarts a new pair', () => {
    const previous = [{ first: EntityId('a'), second: EntityId('b'), ticks: NonNegativeTickCount(59) }]
    const a = animal('a', 0)
    const c = animal('c', 1)
    for (const candidates of [[a, c], [a, animal('b', 1, 'cow', false), c]]) {
      expect(stepAnimalCourtship(candidates, previous)).toEqual({
        ongoing: [{ first: a.id, second: c.id, ticks: 1 }], completed: [],
      })
    }
  })
  it('retains a pair at eight blocks and releases it beyond eight', () => {
    const pair = { first: EntityId('a'), second: EntityId('b'), ticks: NonNegativeTickCount(20) }
    expect(stepAnimalCourtship([animal('a', 0), animal('b', 8)], [pair]).ongoing).toEqual([{ ...pair, ticks: 21 }])
    expect(stepAnimalCourtship([animal('a', 0), animal('b', 8.01)], [pair])).toEqual({ ongoing: [], completed: [] })
  })
})
