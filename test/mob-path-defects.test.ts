import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, BlockStateIndex, BlockStateLength, EntitySerial, SimulationTick, blockPosition, type BlockRegistryResolutionFailure } from '@nerima-games/mc-kernel'
import { EntityId } from '@nerima-games/mc-sim'
import { Effect, Result } from 'effect'
import { openChunkWindow } from '../src/domain/chunk-window.js'
import { planMobMovementRoster, type MobBehaviour, type MobRoster } from '../src/domain/entities/mob-frame.js'
import { mobMovementWorldFromChunkWindow, type MobMovementWorldAdapter } from '../src/domain/entities/mob-movement-world.js'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import { initialEcosystemMobState, movementGoalForEcosystemMob } from '../src/domain/mob/mob-ecosystem.js'
import { chunkCoord, position } from './support/coordinate-fixtures.js'
import { STONE_ID, rosterOf, type Cell } from './support/failed-path-search.js'

type Blocks = Map<string, typeof STONE_ID>

const observation = { target: EntityId('test:player'), looking: new Set<EntityId>(), visible: new Set<EntityId>() }

const slab = (blocks: Blocks, minX: number, maxX: number, minZ: number, maxZ: number, y: number) => {
  for (let x = minX; x <= maxX; x += 1) {
    for (let z = minZ; z <= maxZ; z += 1) blocks.set(`${x},${y},${z}`, STONE_ID)
  }
  return blocks
}

const mob = (kind: string, feet: Cell, goal: Cell) => ({ kind, feet, goal })

/** Recomputes each mob's wander goal from where it now stands, as the entities stage does before planning. */
const wandering = (roster: MobRoster): MobRoster => ({
  ...roster,
  entities: roster.entities.map((entity) => entity.behaviour?._tag !== 'EcosystemMob' ? entity : {
    ...entity,
    behaviour: { ...entity.behaviour, movementGoal: movementGoalForEcosystemMob(entity.kind, entity.behaviour, entity.feetPosition, undefined) },
  }),
})

/** Plans `ticks` ticks over the named chunks and returns every roster, the initial one first. */
const simulate = (blocks: Blocks, chunks: ReadonlyArray<readonly [number, number]>, initial: MobRoster, ticks: number,
  goals: (roster: MobRoster) => MobRoster = (roster) => roster) =>
  Effect.gen(function* () {
    const loaded = chunks.map(([cx, cz]) => `${cx},${cz}`)
    const { chunkStore } = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded } })
    const coords = chunks.map(([cx, cz]) => chunkCoord(cx, cz))
    const rosters: Array<MobRoster> = [initial]
    for (let tick = 1; tick <= ticks; tick += 1) {
      const window = yield* openChunkWindow(chunkStore, coords)
      const planned = Result.getOrThrow(planMobMovementRoster(goals(rosters[tick - 1]!), undefined,
        mobMovementWorldFromChunkWindow(window), SimulationTick(tick), 'overworld', observation))
      expect(planned.faults).toEqual([])
      rosters.push(planned.roster)
    }
    return rosters
  })

const feetOf = (roster: MobRoster, index: number) => roster.entities[index]!.feetPosition

const failure = { _tag: 'EntityWorldCorruptBuffer' as const, cell: blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(2)),
  index: BlockStateIndex(1), length: BlockStateLength(0) }

/** Plans one tick over a stone floor through a world altered by `wrap`. */
const planOnFloor = (roster: MobRoster, wrap: (world: MobMovementWorldAdapter) => MobMovementWorldAdapter) =>
  Effect.gen(function* () {
    const blocks = slab(new Map(), 0, 15, 0, 15, 63)
    const { chunkStore } = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] } })
    const window = yield* openChunkWindow(chunkStore, [chunkCoord(0, 0)])
    return Result.getOrThrow(planMobMovementRoster(roster, undefined, wrap(mobMovementWorldFromChunkWindow(window)),
      SimulationTick(1), 'overworld', observation))
  })

/** A pig on the floor whose goal hangs in the air, so its search finds no path. */
const stranded = () => rosterOf([mob('pig', { x: 2, y: 64, z: 2 }, { x: 8, y: 70, z: 2 })])

describe('mobs after a failed path search', () => {
  it.effect('lets a mob with no footing fall to the ground', () => Effect.gen(function* () {
    const blocks = slab(new Map(), 0, 15, 0, 15, 63)
    const rosters = yield* simulate(blocks, [[0, 0]], rosterOf([mob('sheep', { x: 2, y: 70, z: 2 }, { x: 8, y: 70, z: 2 })]), 40)
    expect(feetOf(rosters.at(-1)!, 0).y).toBeCloseTo(64, 5)
    expect(feetOf(rosters.at(-1)!, 0).x).toBe(2.5)
  }))

  it.effect('walks to a wander goal one block above its own height', () => Effect.gen(function* () {
    // At motion phase 0 the wander goal is four blocks towards +x, at the mob's own height: inside the ledge.
    const blocks = slab(slab(new Map(), 0, 15, 0, 15, 63), 5, 15, 0, 15, 64)
    const rosters = yield* simulate(blocks, [[0, 0]], rosterOf([mob('pig', { x: 2, y: 64, z: 8 }, { x: 6, y: 64, z: 8 })]), 60, wandering)
    expect(feetOf(rosters.at(-1)!, 0).x).toBeGreaterThan(5)
    expect(feetOf(rosters.at(-1)!, 0).y).toBeCloseTo(65, 1)
  }))

  it.effect('turns away when the wander column has nowhere to stand', () => Effect.gen(function* () {
    const blocks = slab(new Map(), 0, 4, 0, 15, 63)
    const rosters = yield* simulate(blocks, [[0, 0]], rosterOf([mob('pig', { x: 2, y: 64, z: 8 }, { x: 6, y: 64, z: 8 })]), 20, wandering)
    const end = feetOf(rosters.at(-1)!, 0)
    expect(Math.hypot(end.x - 2.5, end.z - 8.5)).toBeGreaterThan(1)
  }))

  it.effect('keeps walkers with a path and flyers moving once the search budget is spent', () => Effect.gen(function* () {
    const blocks = slab(new Map(), 0, 15, 0, 15, 63)
    const walker = rosterOf([mob('pig', { x: 1, y: 64, z: 12 }, { x: 14, y: 64, z: 12 })])
    const planned = yield* simulate(blocks, [[0, 0]], walker, 1)
    const crowd = rosterOf([
      mob('pig', { x: 1, y: 64, z: 12 }, { x: 14, y: 64, z: 12 }),
      mob('bat', { x: 1, y: 68, z: 14 }, { x: 14, y: 68, z: 14 }),
      ...Array.from({ length: 9 }, (_, index) => mob('pig', { x: index + 1, y: 64, z: 2 }, { x: 8, y: 70, z: 8 })),
    ])
    const entities = crowd.entities.map((entity, index) => index === 0 ? planned[1]!.entities[0]! : entity)
    const rosters = yield* simulate(blocks, [[0, 0]], { ...crowd, entities }, 22)
    for (const index of [0, 1]) {
      for (let tick = 1; tick < rosters.length; tick += 1) {
        expect(feetOf(rosters[tick]!, index).x).toBeGreaterThan(feetOf(rosters[tick - 1]!, index).x)
      }
    }
  }))

  it.effect('finds a way round a long wall that needs more than 256 nodes', () => Effect.gen(function* () {
    const blocks: Blocks = new Map()
    slab(blocks, -16, 31, -16, 31, 63)
    for (const y of [64, 65]) slab(blocks, 10, 10, -16, 14, y)
    const chunks = [-1, 0, 1].flatMap((cx) => [-1, 0, 1].map((cz) => [cx, cz] as const))
    const rosters = yield* simulate(blocks, chunks, rosterOf([mob('zombie', { x: 8, y: 64, z: 0 }, { x: 12, y: 64, z: 0 })]), 20)
    expect(feetOf(rosters.at(-1)!, 0).z).toBeGreaterThan(2)
  }))
})

describe('mob movement failures around a failed path search', () => {
  it.effect('reports a physics failure while dropping a mob with no path', () => Effect.gen(function* () {
    const planned = yield* planOnFloor(stranded(), (world) => {
      const lookupFailure = { _tag: 'BlockPropertyFailure', reason: 'type', message: 'unreadable' } satisfies BlockRegistryResolutionFailure
      const fail = () => Result.fail(lookupFailure)
      return { ...world, physics: { environment: { blockAt: fail }, blockPropertiesAt: fail } }
    })
    expect(planned.faults).toMatchObject([{ reason: 'step-failed', failure: { reason: 'step-body-failed' } }])
  }))

  it.effect('reports a world failure met while dropping a mob with no path', () => Effect.gen(function* () {
    let dropping = false
    const planned = yield* planOnFloor(stranded(), (world) => ({
      ...world,
      physics: { ...world.physics, blockShapeAt: (x, y, z) => {
        dropping = true
        return world.physics.blockShapeAt!(x, y, z)
      } },
      queryFailure: () => dropping ? failure : world.queryFailure(),
    }))
    expect(planned.faults).toMatchObject([{ reason: 'world-query-failed', worldFailure: failure }])
  }))

  it.effect('reports a world failure that first shows up after the standing check', () => Effect.gen(function* () {
    for (const kind of ['pig', 'bat']) {
      let asked = 0
      const roster = rosterOf([mob(kind, { x: 2, y: 64, z: 2 }, { x: 8, y: 64, z: 2 })])
      const planned = yield* planOnFloor(roster, (world) => ({
        ...world,
        queryFailure: () => {
          asked += 1
          return asked === 1 ? undefined : failure
        },
      }))
      expect(planned.faults).toMatchObject([{ reason: 'world-query-failed', worldFailure: failure }])
    }
  }))

  it.effect('passes over a wander heading outside the block coordinates', () => Effect.gen(function* () {
    // At motion phase 60 the goal and the next heading stay in range beside this pig; the third does not.
    const pig = rosterOf([mob('pig', { x: 0, y: 64, z: 2 }, { x: 0, y: 64, z: 2 })]).entities[0]!
    const feetPosition = position(Number.MAX_SAFE_INTEGER - 1, 64, 2.5)
    const behaviour = { ...initialEcosystemMobState(), motionPhase: 60 }
    const roster = wandering({ entities: [{ ...pig, feetPosition, behaviour }], nextSerial: EntitySerial(1) })
    const planned = yield* planOnFloor(roster, (world) => world)
    expect(planned.roster.entities[0]!.feetPosition).toEqual(feetPosition)
  }))
})
