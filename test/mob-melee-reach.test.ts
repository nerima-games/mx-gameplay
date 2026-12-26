import { describe, expect, it } from '@effect/vitest'
import { EntityHealthPoints, EntitySerial, SimulationTick } from '@nerima-games/mc-kernel'
import { EntityId, EntityKind } from '@nerima-games/mc-sim'
import { Effect, Result } from 'effect'
import { openChunkWindow } from '../src/domain/chunk-window'
import { planMobMovementRoster, type MobBehaviour, type MobRoster } from '../src/domain/entities/mob-frame'
import { mobMovementWorldFromChunkWindow } from '../src/domain/entities/mob-movement-world'
import { makeInMemoryWorld } from '../src/domain/in-memory-world'
import { initialEcosystemMobState, isWithinMobMeleeRange, repairEcosystemMobState, stepEcosystemMob, type EcosystemMobState } from '../src/domain/mob/mob-ecosystem'
import { chunkCoord, position } from './support/coordinate-fixtures'
import { STONE_ID } from './support/failed-path-search'

const MELEE_KINDS = [
  'zombie', 'zombie_villager', 'drowned', 'spider', 'bee', 'zombified_piglin', 'wither_skeleton', 'enderman',
] as const
const MOB = position(0, 64, 0)
const provoked = (): EcosystemMobState => ({ ...initialEcosystemMobState(), provoked: true })
const NO_GAZE = { target: undefined, looking: new Set<EntityId>(), visible: new Set<EntityId>() }

it('lets an endermite strike for two damage within reach and observes its cooldown', () => {
  const kind = EntityKind('endermite')
  const target = position(1.5, 64, 0)
  const first = stepEcosystemMob(kind, initialEcosystemMobState(), MOB, target, 0.05)
  expect(first.attack).toMatchObject({ attackerKind: kind, mode: 'melee', damage: 2 })
  expect(stepEcosystemMob(kind, first.state, MOB, target, 0.05).attack).toBeUndefined()
  expect(stepEcosystemMob(kind, initialEcosystemMobState(), MOB, position(1.6, 64, 0), 0.05).attack).toBeUndefined()
})

describe.each(MELEE_KINDS)('%s melee reach', (name) => {
  const kind = EntityKind(name)

  it.each([
    ['beside it', 1.5, 0, 0],
    ['one block higher', 1.1, 1, 0],
    ['one block lower', 0, -1, 1.1],
    ['right above, at the limit', 0, 1.5, 0],
  ])('hits a player %s', (_, x, y, z) => {
    expect(isWithinMobMeleeRange(kind, MOB, position(x, 64 + y, z))).toBe(true)
    expect(stepEcosystemMob(kind, provoked(), MOB, position(x, 64 + y, z), 0.05).attack)
      .toMatchObject({ attackerKind: kind, mode: 'melee' })
  })

  it.each([
    ['behind a wall one block thick', 1.6, 0, 0],
    ['on the other side of a floor one block thick', 0, 3, 0],
    ['three blocks below', 0, -3, 0],
    ['in a shelter 2.4 blocks away', 1.2, 2.08, 0],
    ['one block higher, past the limit', 1.2, 1, 0],
  ])('does not hit a player %s', (_, x, y, z) => {
    expect(isWithinMobMeleeRange(kind, MOB, position(x, 64 + y, z))).toBe(false)
    expect(stepEcosystemMob(kind, provoked(), MOB, position(x, 64 + y, z), 0.05).attack).toBeUndefined()
  })

  it.each([
    ['above', 1.4, 1],
    ['below', 1.4, -1],
  ])('keeps closing in on a player %s who is out of reach', (_, x, y) => {
    const player = position(x, 64 + y, 0)
    expect(stepEcosystemMob(kind, provoked(), MOB, player, 0.05).state.movementGoal).toEqual(player)
  })

  it('stops where it can hit a player one block lower', () => {
    expect(stepEcosystemMob(kind, provoked(), MOB, position(1.1, 63, 0), 0.05).state.movementGoal).toEqual(MOB)
  })
})

type Cell = readonly [x: number, y: number, z: number]

const rock = (minY: number, maxY: number, open: (...cell: Cell) => boolean) => {
  const blocks = new Map<string, typeof STONE_ID>()
  for (let x = 0; x < 16; x += 1) {
    for (let y = minY; y <= maxY; y += 1) {
      for (let z = 0; z < 16; z += 1) if (!open(x, y, z)) blocks.set(`${x},${y},${z}`, STONE_ID)
    }
  }
  return blocks
}

/** Lets one mob hunt a player who stands still for 200 ticks, and counts its hits. */
const hitsOn = (name: string, player: Cell, start: Cell, blocks: Map<string, typeof STONE_ID>) => Effect.gen(function* () {
  const kind = EntityKind(name)
  const target = position(...player)
  const { chunkStore } = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] } })
  const port = mobMovementWorldFromChunkWindow(yield* openChunkWindow(chunkStore, [chunkCoord(0, 0)]))
  let state = provoked()
  let roster: MobRoster = {
    entities: [{ id: EntityId('mob'), kind, feetPosition: position(...start), healthPoints: EntityHealthPoints(20), behaviour: state }],
    nextSerial: EntitySerial(1),
  }
  let hits = 0
  for (let tick = 1; tick <= 200; tick += 1) {
    const entity = roster.entities[0]!
    const decided = stepEcosystemMob(kind, state, entity.feetPosition, target, 0.05)
    if (decided.attack !== undefined) hits += 1
    const planned = Result.getOrThrow(planMobMovementRoster(
      { ...roster, entities: [{ ...entity, behaviour: decided.state }] }, target, port, SimulationTick(tick), 'overworld', NO_GAZE))
    expect(planned.faults).toStrictEqual([])
    roster = planned.roster
    state = Result.getOrThrow(repairEcosystemMobState(roster.entities[0]!.behaviour))!
  }
  return hits
})

const WALKERS = ['zombie', 'zombie_villager', 'drowned', 'zombified_piglin', 'wither_skeleton'] as const

it.effect('lets a spider reach a player standing near the back wall', () => Effect.gen(function* () {
  const room = rock(63, 68, (x, y, z) => x >= 7 && x <= 9 && z >= 3 && z <= 7 && y >= 64 && y <= 67)
  expect(yield* hitsOn('spider', [8.5, 64, 4.5], [8.5, 64, 6.5], room)).toBeGreaterThan(0)
}))

describe('mobs that hunt a player at another height', () => {
  it.effect.each(WALKERS)('lets a %s climb one block and hit', (name) => Effect.gen(function* () {
    const ledge = rock(62, 64, (x, y) => y === 64 && x < 8)
    expect(yield* hitsOn(name, [8.5, 65, 8.5], [3.5, 64, 8.5], ledge)).toBeGreaterThan(1)
  }))

  it.effect.each(WALKERS)('lets a %s hit a player one block down', (name) => Effect.gen(function* () {
    const drop = rock(62, 63, (x, y) => y === 63 && x >= 8)
    expect(yield* hitsOn(name, [8.5, 63, 8.5], [3.5, 64, 8.5], drop)).toBeGreaterThan(1)
  }))

  const shelter = (x: number, y: number, z: number) => x === 8 && z === 8 && (y === 60 || y === 61)

  it.effect.each([...WALKERS, 'spider'])('keeps a %s on the roof from hitting into a closed shelter', (name) => Effect.gen(function* () {
    expect(yield* hitsOn(name, [8.5, 60, 8.5], [8.5, 63, 8.5], rock(58, 62, shelter))).toBe(0)
  }))

  it.effect.each([...WALKERS, 'spider'])('keeps a %s in a cave below from hitting into a closed shelter', (name) => Effect.gen(function* () {
    const cave = rock(56, 62, (x, y, z) => shelter(x, y, z) || y === 57 || y === 58)
    expect(yield* hitsOn(name, [8.5, 60, 8.5], [8.5, 57, 8.5], cave)).toBe(0)
  }))

  it.effect.each([...WALKERS, 'spider'])('keeps a %s behind the wall from hitting into a closed shelter', (name) => Effect.gen(function* () {
    const tunnel = rock(58, 62, (x, y, z) => shelter(x, y, z) || (x < 7 && (y === 60 || y === 61)))
    expect(yield* hitsOn(name, [8.5, 60, 8.5], [3.5, 60, 8.5], tunnel)).toBe(0)
  }))
})
