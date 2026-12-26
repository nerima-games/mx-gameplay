import { NonNegativeTickCount, type ItemType } from '@nerima-games/mc-kernel'
import type { EntityKind } from '@nerima-games/mc-sim'
import { isHostileMobSnapshot, type MobEntity } from '../entities/mob-frame.js'
import { initialAnimalState, type EcosystemMobState } from './mob-ecosystem.js'

const foodByKind: Readonly<Record<string, ReadonlyArray<ItemType>>> = {
  cow: ['wheat'], sheep: ['wheat'], pig: ['carrot', 'potato', 'beetroot'],
  chicken: ['wheat_seeds'],
}

export const SHEEP_GRAZING_ODDS = { adult: 1000, baby: 50 } as const

export const isAnimalFood = (kind: EntityKind, item: ItemType | undefined): boolean =>
  item !== undefined && (foodByKind[kind]?.includes(item) ?? false)

export const planAnimalInteraction = (
  entity: MobEntity,
  action: 'FeedAnimal' | 'ShearAnimal' | 'MilkAnimal',
  item: ItemType | undefined,
): Readonly<{ outcome: 'Fed' | 'Sheared' | 'Milked'; entity: MobEntity }> | Readonly<{ outcome: 'InvalidTarget' | 'InvalidItem' }> => {
  const snapshot = isHostileMobSnapshot(entity.behaviour) ? entity.behaviour : undefined
  const behaviour = snapshot?.behaviour ?? entity.behaviour
  if (behaviour?._tag !== 'EcosystemMob' || entity.healthPoints <= 0) return { outcome: 'InvalidTarget' }
  const animal = behaviour.animal ?? initialAnimalState()
  if (action === 'MilkAnimal') {
    if (entity.kind !== 'cow' || animal.growthTicks > 0) return { outcome: 'InvalidTarget' }
    return item === 'bucket' ? { outcome: 'Milked', entity } : { outcome: 'InvalidItem' }
  }
  let next: EcosystemMobState
  if (action === 'FeedAnimal') {
    const foods = foodByKind[entity.kind]
    if (foods === undefined) return { outcome: 'InvalidTarget' }
    if (item === undefined || !foods.includes(item)) return { outcome: 'InvalidItem' }
    if (animal.growthTicks === 0 && (animal.loveTicks > 0 || animal.breedingCooldownTicks > 0)) return { outcome: 'InvalidTarget' }
    next = { ...behaviour, animal: animal.growthTicks > 0
      ? { ...animal, growthTicks: NonNegativeTickCount(animal.growthTicks - Math.ceil(animal.growthTicks * 0.1)) }
      : { ...animal, loveTicks: NonNegativeTickCount(600) } }
  } else {
    if (entity.kind !== 'sheep' || animal.growthTicks > 0 || animal.sheared) return { outcome: 'InvalidTarget' }
    if (item !== 'shears') return { outcome: 'InvalidItem' }
    next = { ...behaviour, animal: { ...animal, sheared: true } }
  }
  return { outcome: action === 'FeedAnimal' ? 'Fed' : 'Sheared',
    entity: { ...entity, behaviour: snapshot === undefined ? next : { ...snapshot, behaviour: next } } }
}
