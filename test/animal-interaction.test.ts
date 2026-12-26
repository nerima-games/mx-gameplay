import { describe, expect, it } from 'vitest'
import { EntityHealthPoints, NonNegativeTickCount } from '@nerima-games/mc-kernel'
import { EntityId, EntityKind } from '@nerima-games/mc-sim'
import { position } from './support/coordinate-fixtures'
import { hostileMobSnapshot } from '../src/domain/entities/mob-frame'
import { initialAnimalState, initialEcosystemMobState } from '../src/domain/mob/mob-ecosystem'
import { planAnimalInteraction } from '../src/domain/mob/animal-interaction'

const mob = (kind: string, growth = 0) => ({
  id: EntityId('test:animal'), kind: EntityKind(kind), feetPosition: position(0, 64, 0), healthPoints: EntityHealthPoints(10),
  behaviour: hostileMobSnapshot({ ...initialEcosystemMobState(), animal: {
    ...initialAnimalState(), growthTicks: NonNegativeTickCount(growth),
  } }),
})

describe('animal interaction', () => {
  it.each([['cow', 'wheat'], ['sheep', 'wheat'], ['pig', 'carrot'], ['pig', 'potato'], ['pig', 'beetroot'], ['chicken', 'wheat_seeds']] as const)(
    'feeds %s with %s', (kind, food) => {
      expect(planAnimalInteraction(mob(kind), 'FeedAnimal', food)).toMatchObject({
        outcome: 'Fed', entity: { behaviour: { behaviour: { animal: { loveTicks: 600 } } } },
      })
      expect(planAnimalInteraction(mob(kind, 100), 'FeedAnimal', food)).toMatchObject({
        outcome: 'Fed', entity: { behaviour: { behaviour: { animal: { growthTicks: 90 } } } },
      })
      expect(planAnimalInteraction(mob(kind), 'FeedAnimal', undefined)).toEqual({ outcome: 'InvalidItem' })
    },
  )
  it.each([['cow', 'carrot'], ['sheep', 'carrot'], ['pig', 'wheat'], ['chicken', 'wheat']] as const)(
    'rejects %s food %s without changing the target', (kind, food) => {
      const animal = mob(kind)
      const before = structuredClone(animal)
      expect(planAnimalInteraction(animal, 'FeedAnimal', food)).toEqual({ outcome: 'InvalidItem' })
      expect(animal).toEqual(before)
    },
  )
  it('does not feed bees', () => {
    expect(planAnimalInteraction(mob('bee'), 'FeedAnimal', 'poppy')).toEqual({ outcome: 'InvalidTarget' })
  })
  it('accepts shears only on an adult unsheared sheep', () => {
    const result = planAnimalInteraction(mob('sheep'), 'ShearAnimal', 'shears')
    expect(result).toMatchObject({ outcome: 'Sheared', entity: { behaviour: { behaviour: { animal: { sheared: true } } } } })
    if (!('entity' in result)) throw new Error('expected sheep')
    expect(planAnimalInteraction(result.entity, 'ShearAnimal', 'shears')).toEqual({ outcome: 'InvalidTarget' })
    expect(planAnimalInteraction(mob('sheep', 1), 'ShearAnimal', 'shears')).toEqual({ outcome: 'InvalidTarget' })
    expect(planAnimalInteraction(mob('cow'), 'ShearAnimal', 'shears')).toEqual({ outcome: 'InvalidTarget' })
    expect(planAnimalInteraction(mob('sheep'), 'ShearAnimal', undefined)).toEqual({ outcome: 'InvalidItem' })
  })
  it('milks only a living adult cow with an empty bucket and leaves it unchanged', () => {
    const cow = mob('cow')
    expect(planAnimalInteraction(cow, 'MilkAnimal', 'bucket')).toStrictEqual({ outcome: 'Milked', entity: cow })
    expect(planAnimalInteraction(mob('cow', 1), 'MilkAnimal', 'bucket')).toEqual({ outcome: 'InvalidTarget' })
    expect(planAnimalInteraction({ ...cow, healthPoints: EntityHealthPoints(0) }, 'MilkAnimal', 'bucket')).toEqual({ outcome: 'InvalidTarget' })
    expect(planAnimalInteraction(mob('sheep'), 'MilkAnimal', 'bucket')).toEqual({ outcome: 'InvalidTarget' })
    for (const item of ['water_bucket', 'milk_bucket', 'wheat', undefined] as const) {
      expect(planAnimalInteraction(cow, 'MilkAnimal', item)).toEqual({ outcome: 'InvalidItem' })
    }
  })
  it('rejects dead, incompatible and already breeding animals', () => {
    expect(planAnimalInteraction({ ...mob('cow'), healthPoints: EntityHealthPoints(0) }, 'FeedAnimal', 'wheat')).toEqual({ outcome: 'InvalidTarget' })
    expect(planAnimalInteraction({ ...mob('cow'), behaviour: undefined }, 'FeedAnimal', 'wheat')).toEqual({ outcome: 'InvalidTarget' })
    for (const animal of [{ ...initialAnimalState(), loveTicks: NonNegativeTickCount(1) }, { ...initialAnimalState(), breedingCooldownTicks: NonNegativeTickCount(1) }]) {
      const entity = { ...mob('cow'), behaviour: { ...initialEcosystemMobState(), animal } }
      expect(planAnimalInteraction(entity, 'FeedAnimal', 'wheat')).toEqual({ outcome: 'InvalidTarget' })
    }
    const plain = { ...mob('cow'), behaviour: initialEcosystemMobState() }
    expect(planAnimalInteraction(plain, 'FeedAnimal', 'wheat')).toMatchObject({ outcome: 'Fed', entity: { behaviour: { animal: { loveTicks: 600 } } } })
  })
})
