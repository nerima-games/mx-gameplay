import { describe, expect, it } from 'vitest'
import { EntityHealthPoints, EntitySerial, NonNegativeTickCount } from '@nerima-games/mc-kernel'
import { EntityId, EntityKind } from '@nerima-games/mc-sim'
import { Result } from 'effect'
import { position } from './support/coordinate-fixtures'
import { hostileMobSnapshot, type MobRoster } from '../src/domain/entities/mob-frame'
import { initialAnimalState, initialEcosystemMobState } from '../src/domain/mob/mob-ecosystem'
import { applyCourtshipGoals, completeAnimalBreeding, planAnimalCourtship } from '../src/domain/mob/animal-breeding'
import type { Courtship } from '../src/domain/mob/animal-courtship'

const cow = (id: string, x: number) => ({
  id: EntityId(id), kind: EntityKind('cow'), feetPosition: position(x, 64, 0), healthPoints: EntityHealthPoints(10),
  behaviour: hostileMobSnapshot({ ...initialEcosystemMobState(), animal: {
    ...initialAnimalState(), loveTicks: NonNegativeTickCount(600),
  } }),
})

describe('animal breeding', () => {
  it('directs both parents, then creates one juvenile and cools both parents after sixty ticks', () => {
    const roster: MobRoster = { entities: [cow('a', 0), cow('b', 1)], nextSerial: EntitySerial(0) }
    let pairs: ReadonlyArray<Courtship> = []
    for (let tick = 0; tick < 59; tick++) {
      const plan = planAnimalCourtship(roster, pairs)
      expect(plan.completed).toEqual([])
      pairs = plan.ongoing
    }
    const directed = applyCourtshipGoals(roster, pairs)
    expect(directed.entities[0]?.behaviour).toMatchObject({ behaviour: { movementGoal: position(1, 64, 0) } })
    expect(directed.entities[1]?.behaviour).toMatchObject({ behaviour: { movementGoal: position(0, 64, 0) } })
    const plan = planAnimalCourtship(roster, pairs)
    const bred = Result.getOrThrow(completeAnimalBreeding(roster, plan.completed))
    expect(bred.entities).toHaveLength(3)
    for (const parent of bred.entities.slice(0, 2)) {
      expect(parent.behaviour).toMatchObject({ behaviour: { animal: { loveTicks: 0, breedingCooldownTicks: 6000 } } })
    }
    expect(bred.entities[2]).toMatchObject({ kind: 'cow', behaviour: { behaviour: { animal: { growthTicks: 24000 } } } })
    expect(planAnimalCourtship(bred, []).ongoing).toEqual([])
  })
  it('ignores invalid pairs and directs animals with unwrapped behaviour', () => {
    const plain = { ...cow('a', 0), behaviour: { ...initialEcosystemMobState(), animal: { ...initialAnimalState(), loveTicks: NonNegativeTickCount(600) } } }
    const roster: MobRoster = { entities: [plain, cow('b', 1)], nextSerial: EntitySerial(0) }
    const pair = { first: plain.id, second: EntityId('b'), ticks: NonNegativeTickCount(59) }
    expect(applyCourtshipGoals(roster, [pair]).entities[0]?.behaviour).toMatchObject({ movementGoal: position(1, 64, 0) })
    expect(applyCourtshipGoals(roster, [{ ...pair, second: EntityId('missing') }])).toEqual(roster)
    expect(Result.getOrThrow(completeAnimalBreeding(roster, [{ ...pair, ticks: NonNegativeTickCount(0) }]))).toEqual(roster)
    const exhausted = { ...roster, nextSerial: EntitySerial(Number.MAX_SAFE_INTEGER) }
    expect(Result.isFailure(completeAnimalBreeding(exhausted, [pair]))).toBe(true)
  })
})
