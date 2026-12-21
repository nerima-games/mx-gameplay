import { NonNegativeTickCount, type ItemType, type Position } from '@nerima-games/mc-kernel'
import { spawnEntity, type EntitySerialExhausted } from '@nerima-games/mc-sim'
import { Result } from 'effect'
import {
  hostileMobSnapshot,
  isHostileMobSnapshot,
  maxHealthOfKind,
  type MobEntity,
  type MobRoster,
} from '../entities/mob-frame.js'
import { initialAnimalState, initialEcosystemMobState, type EcosystemMobState } from './mob-ecosystem.js'
import { stepAnimalCourtship, type Courtship } from './animal-courtship.js'
import { isAnimalFood } from './animal-interaction.js'

const BREEDABLE = new Set(['cow', 'pig', 'sheep', 'chicken'])

const ecosystemOf = (entity: MobEntity): EcosystemMobState | undefined => {
  const behaviour = isHostileMobSnapshot(entity.behaviour) ? entity.behaviour.behaviour : entity.behaviour
  return behaviour?._tag === 'EcosystemMob' ? behaviour : undefined
}

const withEcosystem = (entity: MobEntity, ecosystem: EcosystemMobState): MobEntity => ({
  ...entity,
  behaviour: isHostileMobSnapshot(entity.behaviour)
    ? { ...entity.behaviour, behaviour: ecosystem }
    : ecosystem,
})

export const applyAnimalFollowing = (roster: MobRoster, player: Position, held: ItemType | undefined): MobRoster => ({
  ...roster,
  entities: roster.entities.map((entity) => {
    const ecosystem = ecosystemOf(entity)
    if (entity.healthPoints <= 0 || ecosystem === undefined || !isAnimalFood(entity.kind, held) ||
      Math.hypot(entity.feetPosition.x - player.x, entity.feetPosition.y - player.y, entity.feetPosition.z - player.z) > 10) return entity
    return withEcosystem(entity, { ...ecosystem, movementGoal: player })
  }),
})

export const planAnimalCourtship = (roster: MobRoster, previous: ReadonlyArray<Courtship>, advance = true): ReturnType<typeof stepAnimalCourtship> => {
  const candidates = roster.entities.map((entity) => {
    const animal = ecosystemOf(entity)?.animal
    return {
      id: entity.id, kind: entity.kind, position: entity.feetPosition,
      eligible: BREEDABLE.has(entity.kind) && entity.healthPoints > 0 && animal !== undefined &&
        animal.loveTicks > 0 && animal.growthTicks === 0 && animal.breedingCooldownTicks === 0,
    }
  })
  return stepAnimalCourtship(candidates, previous, advance)
}

export const applyCourtshipGoals = (roster: MobRoster, pairs: ReadonlyArray<Courtship>): MobRoster => {
  const byId = new Map(roster.entities.map((entity) => [entity.id, entity]))
  const goals = new Map(pairs.flatMap(({ first, second }) => {
    const a = byId.get(first)
    const b = byId.get(second)
    return a === undefined || b === undefined ? [] : [[a.id, b.feetPosition], [b.id, a.feetPosition]] as const
  }))
  return { ...roster, entities: roster.entities.map((entity) => {
    const goal = goals.get(entity.id)
    const ecosystem = ecosystemOf(entity)
    return goal === undefined || ecosystem === undefined ? entity : withEcosystem(entity, { ...ecosystem, movementGoal: goal })
  }) }
}

export const completeAnimalBreeding = (roster: MobRoster, pairs: ReadonlyArray<Courtship>): Result.Result<MobRoster, EntitySerialExhausted> => {
  let next = roster
  for (const pair of pairs) {
    const { first, second } = pair
    if (planAnimalCourtship(next, [pair]).completed.length === 0) continue
    const a = next.entities.find((entity) => entity.id === first)!
    const spawned = spawnEntity(next, {
      kind: a.kind,
      feetPosition: a.feetPosition,
      healthPoints: maxHealthOfKind(a.kind),
      behaviour: hostileMobSnapshot({ ...initialEcosystemMobState(), animal: {
        ...initialAnimalState(), growthTicks: NonNegativeTickCount(24000),
      } }),
    })
    if (Result.isFailure(spawned)) return Result.fail(spawned.failure)
    const entities = spawned.success.roster.entities.map((entity) => {
      if (entity.id !== first && entity.id !== second) return entity
      const state = ecosystemOf(entity)!
      return withEcosystem(entity, { ...state, animal: {
        ...state.animal!, loveTicks: NonNegativeTickCount(0), breedingCooldownTicks: NonNegativeTickCount(6000),
      } })
    })
    next = { ...next, entities, nextSerial: spawned.success.roster.nextSerial }
  }
  return Result.succeed(next)
}
