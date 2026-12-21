import { describe, expect, it } from 'vitest'
import { EntityHealthPoints, EntitySerial, NonNegativeTickCount } from '@nerima-games/mc-kernel'
import { EntityId, EntityKind } from '@nerima-games/mc-sim'
import { Result, Schema } from 'effect'
import { position } from './support/coordinate-fixtures'
import { hostileMobSnapshot, type MobRoster } from '../src/domain/entities/mob-frame'
import { initialAnimalState, initialEcosystemMobState } from '../src/domain/mob/mob-ecosystem'
import { applyAnimalFollowing, applyCourtshipGoals, completeAnimalBreeding, planAnimalCourtship } from '../src/domain/mob/animal-breeding'
import type { Courtship } from '../src/domain/mob/animal-courtship'
import { GameplayEntityRosterSchema, gameplayOwnerRegistrations, restoreGameplayEntityMetadata } from '../src/stages/gameplay-owner-registrations'

const cow = (id: string, x: number) => ({
  id: EntityId(id), kind: EntityKind('cow'), feetPosition: position(x, 64, 0), healthPoints: EntityHealthPoints(10),
  behaviour: hostileMobSnapshot({ ...initialEcosystemMobState(), animal: {
    ...initialAnimalState(), loveTicks: NonNegativeTickCount(600),
  } }),
})

describe('animal breeding', () => {
  it('follows the favourite food within ten blocks', () => {
    const roster: MobRoster = { entities: [cow('near', 10), cow('far', 10.01)], nextSerial: EntitySerial(0) }
    const player = position(0, 64, 0)
    const following = applyAnimalFollowing(roster, player, 'wheat')
    expect(following.entities[0]?.behaviour).toMatchObject({ behaviour: { movementGoal: player } })
    expect(following.entities[1]).toEqual(roster.entities[1])
    expect(applyAnimalFollowing(roster, player, 'potato')).toEqual(roster)
    expect(applyAnimalFollowing(roster, player, undefined)).toEqual(roster)
    const bee = { ...roster, entities: [{ ...cow('bee', 1), kind: EntityKind('bee') }] }
    expect(applyAnimalFollowing(bee, player, 'poppy')).toEqual(bee)
  })
  it('restarts courtship after restoring a roster saved at tick 59', () => {
    const initial = Schema.decodeUnknownSync(GameplayEntityRosterSchema)({
      entities: [cow('a', 0), cow('b', 1)].map((entity) => ({ ...entity, dimension: 'overworld' })), nextSerial: 0,
    })
    let pairs: ReadonlyArray<Courtship> = []
    for (let tick = 0; tick < 59; tick++) pairs = planAnimalCourtship(initial, pairs).ongoing
    expect(pairs[0]?.ticks).toBe(59)
    const decoded = Schema.decodeUnknownSync(GameplayEntityRosterSchema)(JSON.parse(JSON.stringify(initial)))
    const restored = Result.getOrThrow(restoreGameplayEntityMetadata(decoded, decoded, 'overworld'))
    expect(Result.isSuccess(gameplayOwnerRegistrations({ entities: restored }))).toBe(true)
    pairs = []
    const restarted = planAnimalCourtship(restored, pairs, false)
    expect(restarted.ongoing[0]?.ticks).toBe(0)
    pairs = restarted.ongoing
    for (let tick = 0; tick < 59; tick++) {
      const plan = planAnimalCourtship(restored, pairs)
      expect(plan.completed).toEqual([])
      pairs = plan.ongoing
    }
    const completed = planAnimalCourtship(restored, pairs).completed
    const bred = Result.getOrThrow(completeAnimalBreeding(restored, completed))
    expect(bred.entities).toHaveLength(3)
    for (const parent of bred.entities.slice(0, 2)) {
      expect(parent.behaviour).toMatchObject({ behaviour: { animal: { loveTicks: 0, breedingCooldownTicks: 6000 } } })
    }
    expect(bred.entities[2]?.behaviour).toMatchObject({ behaviour: { animal: { growthTicks: 24000 } } })
  })
  it('round trips animal owner state and rejects invalid animal values', () => {
    const entity = { ...cow('saved', 0), dimension: 'overworld' as const, behaviour: hostileMobSnapshot({
      ...initialEcosystemMobState(), animal: { growthTicks: NonNegativeTickCount(24000), loveTicks: NonNegativeTickCount(600), breedingCooldownTicks: NonNegativeTickCount(6000), sheared: true },
    }) }
    const registrations = Result.getOrThrow(gameplayOwnerRegistrations({ entities: { entities: [entity], nextSerial: EntitySerial(1) } }))
    const owner = registrations.find(({ ownerId }) => ownerId === 'mx-gameplay-entities')
    if (owner === undefined) throw new Error('animal owner registration missing')
    const encoded = Schema.encodeUnknownSync(owner.schema)(owner.initialState)
    const loaded = JSON.parse(JSON.stringify(encoded))
    const decoded = Schema.decodeUnknownSync(GameplayEntityRosterSchema)(loaded)
    expect(decoded.entities[0]?.behaviour).toMatchObject({ behaviour: { animal: { growthTicks: 24000, loveTicks: 600, breedingCooldownTicks: 6000, sheared: true } } })
    expect(Result.isSuccess(gameplayOwnerRegistrations({ entities: decoded }))).toBe(true)
    delete loaded.entities[0].behaviour.behaviour.animal
    expect(Result.isSuccess(Schema.decodeUnknownResult(GameplayEntityRosterSchema)(loaded))).toBe(true)
    const validAnimal = { growthTicks: 0, loveTicks: 0, breedingCooldownTicks: 0, sheared: false }
    for (const animal of [
      { ...validAnimal, growthTicks: -1 },
      { ...validAnimal, loveTicks: -1 },
      { ...validAnimal, breedingCooldownTicks: -1 },
      { ...validAnimal, sheared: 'yes' },
      { ...validAnimal, extra: true },
    ]) {
      loaded.entities[0].behaviour.behaviour.animal = animal
      expect(Result.isFailure(Schema.decodeUnknownResult(GameplayEntityRosterSchema)(loaded))).toBe(true)
    }
  })
  it.each(['cow', 'pig', 'sheep', 'chicken'])('pairs adult %s only after cooldown and growth end', (kind) => {
    const parent = (id: string, growthTicks: number, breedingCooldownTicks: number) => ({
      ...cow(id, id === 'a' ? 0 : 1), kind: EntityKind(kind), behaviour: hostileMobSnapshot({
        ...initialEcosystemMobState(), animal: { ...initialAnimalState(), loveTicks: NonNegativeTickCount(10),
          growthTicks: NonNegativeTickCount(growthTicks), breedingCooldownTicks: NonNegativeTickCount(breedingCooldownTicks) },
      }),
    })
    const roster = (growth: number, cooldown: number): MobRoster => ({
      entities: [parent('a', growth, cooldown), parent('b', 0, 0)], nextSerial: EntitySerial(0),
    })
    expect(planAnimalCourtship(roster(0, 1), []).ongoing).toEqual([])
    expect(planAnimalCourtship(roster(1, 0), []).ongoing).toEqual([])
    expect(planAnimalCourtship({ ...roster(0, 0), entities: [
      { ...parent('a', 0, 0), healthPoints: EntityHealthPoints(0) }, parent('b', 0, 0),
    ] }, []).ongoing).toEqual([])
    expect(planAnimalCourtship(roster(0, 0), []).ongoing).toEqual([{ first: EntityId('a'), second: EntityId('b'), ticks: 1 }])
    const completed = planAnimalCourtship(roster(0, 0), [{ first: EntityId('a'), second: EntityId('b'), ticks: NonNegativeTickCount(59) }]).completed
    const result = Result.getOrThrow(completeAnimalBreeding(roster(0, 0), completed))
    expect(result.entities).toHaveLength(3)
    expect(result.entities[2]).toMatchObject({ kind, behaviour: { behaviour: { animal: { growthTicks: 24000 } } } })
  })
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
