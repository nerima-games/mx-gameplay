import { describe, expect, it } from '@effect/vitest'
import { AIR_BLOCK_ID, DeltaTimeSecs, EntityHealthPoints, EntitySerial, NonNegativeTickCount, PositionAxis, RandomSeed, SimulationTick, blockIdOf, type BlockType } from '@nerima-games/mc-kernel'
import { EntityId, EntityKind } from '@nerima-games/mc-sim'
import { BlocksPerSecond } from '@nerima-games/mc-physics'
import { Effect, Option, Result } from 'effect'
import { openChunkWindow } from '../src/domain/chunk-window.js'
import {
  hostileMobSnapshot,
  planEndermanTeleportRoster,
  planMobDamageRoster,
  planMobMovementRoster,
  planMobRosterSweep,
  MAX_PASSIVE_COUNT,
  planSpawnAttemptsOnRoster,
  STEADY_ENDERMAN,
  sweepMobs,
  type MobBehaviour,
  type MobEntity,
  type MobRoster,
} from '../src/domain/entities/mob-frame.js'
import { initialMobMovementState, mobMovementWorldFromChunkWindow, stepSpiderWithoutPath, swimmingMobState } from '../src/domain/entities/mob-movement-world.js'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import { DORMANT_FUSE } from '../src/domain/mob/creeper-fuse.js'
import { SkyLightLevel } from '../src/domain/mob/hostile-spawn.js'
import { initialEcosystemMobState, stepEcosystemMob } from '../src/domain/mob/mob-ecosystem.js'
import { chunkCoord, position } from './support/coordinate-fixtures.js'
import { makeEntityManagerDouble } from './support/entity-manager-double.js'

const observation = { target: EntityId('test:player'), looking: new Set<EntityId>(), visible: new Set<EntityId>() }

const mobAt = (id: string, kind: string, x: number, y: number, z: number, behaviour: MobBehaviour = initialEcosystemMobState()): MobEntity => ({
  id: EntityId(id), kind: EntityKind(kind), feetPosition: position(x, y, z),
  healthPoints: EntityHealthPoints(20), dimension: 'overworld', behaviour,
})

const rosterWith = (...entities: ReadonlyArray<MobEntity>): MobRoster => ({ entities, nextSerial: EntitySerial(entities.length) })

const sweep = (roster: MobRoster) => planMobRosterSweep(roster, {
  target: position(0, 64, 0), simulationTick: SimulationTick(1), endermanGaze: observation, dt: DeltaTimeSecs(0.05),
}, RandomSeed(1))

it('counts a squid\'s dry ticks and resets them in water', () => {
  const id = EntityId('test:squid')
  const step = (ticks: number | undefined, inWater: boolean | undefined) => {
    const state = { ...initialEcosystemMobState(), ...(ticks === undefined ? {} : { squidDryTicks: NonNegativeTickCount(ticks) }) }
    const senses = inWater === undefined ? new Map() : new Map([[id, { exposed: false, inWater }]])
    return planMobRosterSweep(rosterWith(mobAt(String(id), 'squid', 8, 64, 0, state)), {
      target: position(0, 64, 0), simulationTick: SimulationTick(1), endermanGaze: observation,
      dt: DeltaTimeSecs(0.05), undeadDaylight: senses,
    }, RandomSeed(1)).roster.entities[0]?.behaviour
  }
  expect(step(undefined, false)).toMatchObject({ squidDryTicks: 1 })
  expect(step(299, false)).toMatchObject({ squidDryTicks: 300 })
  expect(step(Number.MAX_SAFE_INTEGER, false)).toMatchObject({ squidDryTicks: Number.MAX_SAFE_INTEGER - 19 })
  expect(step(123, true)).toMatchObject({ squidDryTicks: 0 })
  expect(step(123, undefined)).toMatchObject({ squidDryTicks: 123 })
})

describe('J-02 despawning', () => {
  it('keeps the animals that never despawn and still removes a far hostile mob', () => {
    const kept = ['cow', 'pig', 'sheep', 'chicken', 'bee']
    const swept = sweep(rosterWith(...['zombie', 'bat', 'squid', ...kept].map((kind) => mobAt(kind, kind, 140, 64, 0))))

    expect(swept.roster.entities.map(({ kind }) => String(kind))).toStrictEqual(kept)
  })
})

describe('J-02 the passive cap', () => {
  const cows = (x: number, dimension: 'overworld' | 'nether') => rosterWith(...Array.from({ length: MAX_PASSIVE_COUNT },
    (_, index) => ({ ...mobAt(`cow-${index}`, 'cow', x, 64, 0), dimension })))
  const offer = (roster: MobRoster) => Result.getOrThrow(planSpawnAttemptsOnRoster(roster, [{
    kind: EntityKind('cow'), feetPosition: position(30, 64, 0),
    candidate: {
      dimension: 'overworld', groundBlock: idOf('stone'), footBlock: AIR_BLOCK_ID, headBlock: AIR_BLOCK_ID,
      blockLight: 0, skyLight: SkyLightLevel(15), biome: 'PLAINS', timeOfDay: 0.5, distanceToPlayerBlocksXZ: 30,
    },
  }], 'normal', { centre: position(0, 64, 0), dimension: 'overworld' })).outcomes[0]!._tag

  it('counts only the animals within 128 blocks in the player\'s dimension', () => {
    expect([offer(cows(128, 'overworld')), offer(cows(129, 'overworld')), offer(cows(1, 'nether'))])
      .toStrictEqual(['AtCapacity', 'Spawned', 'Spawned'])
  })
})

const hit = (roster: MobRoster, id: string, amount: number, cause: 'mob' | 'projectile' | 'generic', killCredit?: 'player') =>
  planMobDamageRoster(roster, [{ id: EntityId(id), damage: { amount, cause }, ...(killCredit === undefined ? {} : { killCredit, lastHitTick: SimulationTick(1) }) }],
    SimulationTick(1)).roster

const provokedOf = (roster: MobRoster) => roster.entities.map((entity) =>
  entity.behaviour?._tag === 'EcosystemMob' && entity.behaviour.provoked)

describe('J-07 zombified piglins', () => {
  const herd = () => rosterWith(
    mobAt('struck', 'zombified_piglin', 0, 64, 0),
    mobAt('near', 'zombified_piglin', 16, 64, 0),
    mobAt('far', 'zombified_piglin', 17, 64, 0),
    mobAt('cow', 'cow', 1, 64, 0),
  )

  it('turns the struck piglin and those within 16 blocks on the player', () => {
    expect(provokedOf(hit(herd(), 'struck', 4, 'mob', 'player'))).toStrictEqual([true, true, false, false])
  })

  it('does not carry the anger into another dimension', () => {
    const roster = rosterWith(
      mobAt('struck', 'zombified_piglin', 0, 64, 0),
      { ...mobAt('nether', 'zombified_piglin', 1, 64, 0), dimension: 'nether' },
    )

    expect(provokedOf(hit(roster, 'struck', 4, 'mob', 'player'))).toStrictEqual([true, false])
  })

  it('stays calm when the player did not deal the damage', () => {
    expect(provokedOf(hit(herd(), 'struck', 4, 'generic'))).toStrictEqual([false, false, false, false])
  })
})

describe('J-04 spiders', () => {
  it('remembers a blow from the player', () => {
    expect(provokedOf(hit(rosterWith(mobAt('spider', 'spider', 0, 64, 0)), 'spider', 1, 'mob', 'player'))).toStrictEqual([true])
  })
})

describe('a second blow on a provoked mob', () => {
  const provoked = { ...initialEcosystemMobState(), provoked: true }

  it.each([['bare', provoked], ['snapshot', hostileMobSnapshot(provoked)]] as const)('keeps the %s state', (_name, behaviour) => {
    const [after] = hit(rosterWith(mobAt('spider', 'spider', 0, 64, 0, behaviour)), 'spider', 1, 'mob', 'player').entities

    expect(after!.behaviour).toStrictEqual(behaviour)
  })
})

describe('J-08 shulker shell', () => {
  const shulker = (shell: 'Open' | 'Closed') => rosterWith(mobAt('shulker', 'shulker', 0, 64, 0,
    hostileMobSnapshot(undefined, { shulker: { shell: { _tag: shell }, cooldownTicks: NonNegativeTickCount(0), damaged: false } })))
  const lost = (shell: 'Open' | 'Closed', cause: 'mob' | 'projectile') =>
    20 - Number(hit(shulker(shell), 'shulker', 9, cause, 'player').entities[0]!.healthPoints)

  it.each(['mob', 'projectile'] as const)('armors a closed shell against %s damage', (cause) => {
    expect(lost('Open', cause)).toBe(9)
    // Java's armor formula at 20 points: 9 * (1 - (20 - 4 * 9 / 8) / 25).
    expect(lost('Closed', cause)).toBeCloseTo(3.42, 5)
  })
})

describe('J-06 an enderman stared at', () => {
  const stared = (distance: number) => {
    const roster = rosterWith(mobAt('enderman', 'enderman', distance, 64, 0, hostileMobSnapshot(STEADY_ENDERMAN, {
      ecosystem: { ...initialEcosystemMobState(), provoked: true },
      endermanAnger: { target: observation.target, stareTicks: 5, expiresAt: SimulationTick(1000) },
    })))
    return planMobRosterSweep(roster, {
      target: position(0, 64, 0), simulationTick: SimulationTick(1), dt: DeltaTimeSecs(0.05),
      endermanGaze: { target: observation.target, looking: new Set([EntityId('enderman')]), visible: new Set([EntityId('enderman')]) },
    }, RandomSeed(1)).teleports.length
  }

  it('teleports away only when the watcher is within 4 blocks', () => {
    expect([stared(3.9), stared(4)]).toStrictEqual([1, 0])
  })
})

const idOf = (type: BlockType) => Option.getOrThrow(blockIdOf(type))

type Range = readonly [number, number]
const fill = (blocks: Map<string, ReturnType<typeof idOf>>, [minX, maxX]: Range, [minY, maxY]: Range, [minZ, maxZ]: Range, type: BlockType) => {
  for (let x = minX; x <= maxX; x += 1) {
    for (let y = minY; y <= maxY; y += 1) {
      for (let z = minZ; z <= maxZ; z += 1) blocks.set(`${x},${y},${z}`, idOf(type))
    }
  }
}

/** Plans one walker towards a fixed goal and returns every position it took. */
const walk = (blocks: Map<string, ReturnType<typeof idOf>>, mob: MobEntity, goal: ReturnType<typeof position>, ticks: number) =>
  Effect.gen(function* () {
    const chunks = [[0, -1], [0, 0], [0, 1]] as const
    const { chunkStore } = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: chunks.map(([cx, cz]) => `${cx},${cz}`) } })
    let roster = rosterWith({ ...mob, behaviour: { ...initialEcosystemMobState(), movementGoal: goal } })
    const path = [mob.feetPosition]
    for (let tick = 1; tick <= ticks; tick += 1) {
      const window = yield* openChunkWindow(chunkStore, chunks.map(([cx, cz]) => chunkCoord(cx, cz)))
      const planned = Result.getOrThrow(planMobMovementRoster(roster, undefined,
        mobMovementWorldFromChunkWindow(window), SimulationTick(tick), 'overworld', observation))
      expect(planned.faults).toEqual([])
      roster = planned.roster
      path.push(roster.entities[0]!.feetPosition)
    }
    return path
  })

describe('J-04 spider climbing', () => {
  it.effect('climbs a wall of four blocks', () => Effect.gen(function* () {
    const blocks = new Map<string, ReturnType<typeof idOf>>()
    fill(blocks, [0, 15], [63, 63], [-6, 18], 'stone')
    fill(blocks, [6, 10], [64, 67], [6, 10], 'stone')
    const path = yield* walk(blocks, mobAt('spider', 'spider', 8.5, 64, 1.5), position(8.5, 68, 8.5), 200)

    expect(Math.max(...path.map(({ y }) => y))).toBeGreaterThan(67.5)
  }))
})

describe('J-04 and J-11 together', () => {
  it.effect('lets a spider climb a wall out of water', () => Effect.gen(function* () {
    const blocks = channel('water', 1)
    fill(blocks, [6, 10], [64, 66], [8, 8], 'stone')
    const path = yield* walk(blocks, mobAt('spider', 'spider', 8.5, 63, 5.5), position(8.5, 64, 15.5), 400)

    expect(Math.max(...path.map(({ y }) => y))).toBeGreaterThan(66.5)
  }))
})

/** A way five blocks wide between walls, with a pit from z 4 to 7 holding `fluid`. */
const channel = (fluid: BlockType, depth: 1 | 2) => {
  const blocks = new Map<string, ReturnType<typeof idOf>>()
  fill(blocks, [5, 11], [60, 63], [-6, 18], 'stone')
  fill(blocks, [5, 5], [64, 69], [-6, 18], 'stone')
  fill(blocks, [11, 11], [64, 69], [-6, 18], 'stone')
  fill(blocks, [6, 10], [64 - depth, 63], [4, 7], fluid)
  return blocks
}

describe('J-11 water', () => {
  const zombie = () => mobAt('zombie', 'zombie', 8.5, 64, -3.5)

  it.effect.each([1, 2] as const)('lets a zombie cross water %i deep', (depth) => Effect.gen(function* () {
    const path = yield* walk(channel('water', depth), zombie(), position(8.5, 64, 15.5), 600)

    expect(path.at(-1)!.z).toBeGreaterThan(14)
  }))

  it.effect('still refuses lava', () => Effect.gen(function* () {
    const path = yield* walk(channel('lava', 1), zombie(), position(8.5, 64, 15.5), 300)

    expect(Math.max(...path.map(({ z }) => z))).toBeLessThan(4)
  }))
})

describe('J-02 animals left in unloaded chunks', () => {
  it.effect('do not use up the path searches of a zombie nearby', () => Effect.gen(function* () {
    const blocks = new Map<string, ReturnType<typeof idOf>>()
    fill(blocks, [0, 15], [63, 63], [-6, 18], 'stone')
    const chunks = [[0, -1], [0, 0], [0, 1]] as const
    const { chunkStore } = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: chunks.map(([cx, cz]) => `${cx},${cz}`) } })
    const cows = Array.from({ length: 48 }, (_, index) => mobAt(`cow-${index}`, 'cow', 200.5 + index, 64, 1.5,
      { ...initialEcosystemMobState(), movementGoal: position(200.5 + index, 64, 9.5) }))
    let roster = rosterWith(mobAt('zombie', 'zombie', 8.5, 64, -3.5), ...cows)
    let advanced = 0
    for (let tick = 1; tick <= 40; tick += 1) {
      // The goal moves every tick, as a walking player does, so the zombie needs a new path each time.
      // It moves along the way ahead: a sideways move would make the first step of the path sideways too.
      const movementGoal = position(8.5, 64, 15.5 + (tick % 2))
      const [zombie, ...rest] = roster.entities
      const behaviour = zombie!.behaviour
      const window = yield* openChunkWindow(chunkStore, chunks.map(([cx, cz]) => chunkCoord(cx, cz)))
      const planned = Result.getOrThrow(planMobMovementRoster(
        { ...roster, entities: [{ ...zombie!, behaviour: behaviour !== undefined && '_tag' in behaviour && behaviour._tag === 'EcosystemMob'
          ? { ...behaviour, movementGoal }
          : behaviour }, ...rest] },
        undefined, mobMovementWorldFromChunkWindow(window), SimulationTick(tick), 'overworld', observation))
      if (planned.roster.entities[0]!.feetPosition.z > zombie!.feetPosition.z) advanced += 1
      roster = planned.roster
    }

    expect(advanced).toBeGreaterThanOrEqual(36)
  }))
})

describe('a hostile walker with nobody in follow range', () => {
  const self = position(0, 64, 0)
  const goalsOf = (kind: string) => [undefined, position(80, 64, 0)].map((target) =>
    stepEcosystemMob(EntityKind(kind), initialEcosystemMobState(), self, target, 0.05).state.movementGoal)

  it.each(['zombie', 'zombie_villager', 'skeleton', 'wither_skeleton', 'creeper', 'spider', 'witch', 'zombified_piglin',
    'endermite'])('%s wanders', (kind) => {
    for (const goal of goalsOf(kind)) expect(goal).not.toStrictEqual(self)
  })

  it.each(['enderman', 'blaze', 'drowned', 'villager'])('%s stays where it is', (kind) => {
    expect(goalsOf(kind)).toStrictEqual([self, self])
  })
})

describe('an idle creeper', () => {
  it.effect('turns to a new heading after 60 ticks', () => Effect.gen(function* () {
    const blocks = new Map<string, ReturnType<typeof idOf>>()
    fill(blocks, [-32, 31], [63, 63], [-32, 31], 'stone')
    const chunks = Array.from({ length: 16 }, (_, index) => [index % 4 - 2, Math.floor(index / 4) - 2] as const)
    const { chunkStore } = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: chunks.map(([cx, cz]) => `${cx},${cz}`) },
    })
    let roster = rosterWith(mobAt('creeper', 'creeper', 0.5, 64, 0.5, DORMANT_FUSE))
    const xs: number[] = [0.5]
    for (let tick = 1; tick <= 120; tick += 1) {
      const swept = planMobRosterSweep(roster, {
        target: position(40.5, 64, 0.5), simulationTick: SimulationTick(tick), dt: DeltaTimeSecs(0.05), endermanGaze: observation,
      }, RandomSeed(1))
      const window = yield* openChunkWindow(chunkStore, chunks.map(([cx, cz]) => chunkCoord(cx, cz)))
      roster = Result.getOrThrow(planMobMovementRoster(swept.roster, position(40.5, 64, 0.5),
        mobMovementWorldFromChunkWindow(window), SimulationTick(tick), 'overworld', observation)).roster
      xs.push(roster.entities[0]!.feetPosition.x)
    }

    // East for the first 60 ticks, then the next heading, which points west.
    expect(xs[60]!).toBeGreaterThan(xs[0]!)
    expect(xs[120]!).toBeLessThan(xs[65]!)
  }))
})

const waterWorld = (blocks: Map<string, ReturnType<typeof idOf>>) =>
  Effect.gen(function* () {
    const { chunkStore } = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,-1', '0,0', '0,1'] } })
    const window = yield* openChunkWindow(chunkStore, [chunkCoord(0, -1), chunkCoord(0, 0), chunkCoord(0, 1)])
    return mobMovementWorldFromChunkWindow(window)
  })

const bodyAt = (kind: string, y: number, z: number, goalZ: number) => {
  const state = initialMobMovementState(EntityId(kind), EntityKind(kind), position(8.5, y, z), position(8.5, 64, goalZ))
  if (state === undefined) throw new Error('the fixture goal is in the block grid')
  return state
}

describe('a walker in water', () => {
  it.effect('leaves a jump alone', () => Effect.gen(function* () {
    const world = yield* waterWorld(channel('water', 2))
    const state = bodyAt('zombie', 63, 5.5, 15.5)
    const jumping = { ...state, body: { ...state.body, vy: BlocksPerSecond(5) } }

    expect(swimmingMobState(jumping, world)).toStrictEqual({ ...jumping, movementSpeed: 1.25 })
  }))

  it.effect('rises while its head is under', () => Effect.gen(function* () {
    const world = yield* waterWorld(channel('water', 2))
    const under = bodyAt('zombie', 62, 5.5, 15.5)

    expect(swimmingMobState(under, world).body.vy).toBeGreaterThan(2)
  }))

  it.effect('keeps the default speed of a stored state that has none', () => Effect.gen(function* () {
    const world = yield* waterWorld(channel('water', 1))
    const { movementSpeed: _speed, ...movement } = bodyAt('zombie', 63, 5.5, 15.5)
    const roster = rosterWith(mobAt('zombie', 'zombie', 8.5, 63, 5.5,
      { ...initialEcosystemMobState(), movementGoal: position(8.5, 64, 15.5), movement }))
    const [after] = Result.getOrThrow(planMobMovementRoster(roster, undefined, world, SimulationTick(1), 'overworld',
      observation)).roster.entities

    expect(after!.behaviour).toMatchObject({ movement: { movementSpeed: 2, body: { vz: 1 } } })
  }))
})

describe('a spider without a path', () => {
  const advance = (blocks: Map<string, ReturnType<typeof idOf>>, state: ReturnType<typeof bodyAt>) =>
    Effect.map(waterWorld(blocks), (world) => Result.getOrThrow(stepSpiderWithoutPath(state, world)))

  it.effect('walks on ground but not into lava', () => Effect.gen(function* () {
    const onStone = yield* advance(channel('stone', 1), bodyAt('spider', 64, 2.5, 15.5))
    const beforeLava = yield* advance(channel('lava', 1), bodyAt('spider', 64, 3.2, 15.5))

    expect(onStone.body.z).toBeGreaterThan(2.5)
    expect(beforeLava.body.z).toBe(3.2)
  }))

  it.effect('does not climb into a cactus', () => Effect.gen(function* () {
    const riseAgainst = (wall: BlockType) => {
      const blocks = channel('stone', 1)
      fill(blocks, [5, 11], [64, 65], [6, 6], wall)
      const state = bodyAt('spider', 64, 5.3, 15.5)
      return Effect.map(advance(blocks, state), (after) => after.body.y - state.body.y)
    }

    expect(yield* riseAgainst('stone')).toBeGreaterThan(0)
    expect(yield* riseAgainst('cactus')).toBeLessThanOrEqual(0)
  }))

  it.effect('reports a body the physics step cannot take', () => Effect.gen(function* () {
    const world = yield* waterWorld(channel('stone', 1))
    const state = bodyAt('spider', 64, 2.5, 15.5)
    const outside = { ...state, body: { ...state.body, x: PositionAxis(Number.MAX_SAFE_INTEGER + 1) } }

    expect(Result.isFailure(stepSpiderWithoutPath(outside, world))).toBe(true)
  }))

  it.effect('stays put once over its goal', () => Effect.gen(function* () {
    const state = bodyAt('spider', 64, 2.5, 2.5)
    const { movementSpeed: _speed, ...slowless } = state

    expect((yield* advance(channel('stone', 1), state)).body.z).toBe(2.5)
    expect((yield* advance(channel('stone', 1), { ...slowless, goal: bodyAt('spider', 64, 2.5, 15.5).goal })).body.z)
      .toBeGreaterThan(2.5)
  }))
})

describe('J-06 an enderman in daylight', () => {
  // The first roll of these seeds is just below and just at Java's 4% per tick.
  it.each([['below', 168_921_240, 1], ['at', 1_576_598_240, 0]] as const)('%s the chance', (_name, seed, teleports) => {
    const swept = planMobRosterSweep(rosterWith(mobAt('enderman', 'enderman', 0.5, 64, 0.5, hostileMobSnapshot(STEADY_ENDERMAN))), {
      target: position(20, 64, 0), simulationTick: SimulationTick(1), dt: DeltaTimeSecs(0.05), endermanGaze: observation,
      undeadDaylight: new Map([[EntityId('enderman'), { exposed: true, inWater: false }]]),
    }, RandomSeed(seed))

    expect(swept.teleports).toHaveLength(teleports)
  })
})

describe('J-06 an enderman in daylight without a usable roll', () => {
  it.effect('reports the fault and stays', () => Effect.gen(function* () {
    const manager = yield* makeEntityManagerDouble<MobBehaviour>()
    const enderman = yield* manager.api.spawn({ kind: EntityKind('enderman'), feetPosition: position(0.5, 64, 0.5),
      healthPoints: EntityHealthPoints(40), behaviour: hostileMobSnapshot(STEADY_ENDERMAN) })
    const swept = yield* sweepMobs(manager.api, {
      target: position(20, 64, 0), simulationTick: SimulationTick(1), dt: DeltaTimeSecs(0.05), endermanGaze: observation,
      undeadDaylight: new Map([[enderman.id, { exposed: true, inWater: false }]]),
    }, Number.NaN)

    expect(swept.faults).toStrictEqual([{
      _tag: 'MobFrameRuleFault', entityId: enderman.id, failure: { _tag: 'InvalidFrameRollInput', field: 'seed' },
    }])
    expect(swept.teleports).toStrictEqual([])
  }))
})

describe('J-06 an enderman after a teleport', () => {
  it.effect('drops the body it had, so it is not carried back', () => Effect.gen(function* () {
    const blocks = new Map<string, ReturnType<typeof idOf>>()
    fill(blocks, [-48, 47], [63, 63], [-48, 47], 'stone')
    const chunks = Array.from({ length: 36 }, (_, index) => [index % 6 - 3, Math.floor(index / 6) - 3] as const)
    const { chunkStore } = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: chunks.map(([cx, cz]) => `${cx},${cz}`) },
    })
    const roster = rosterWith(mobAt('enderman', 'enderman', 0.5, 64, 0.5,
      hostileMobSnapshot(STEADY_ENDERMAN, { movement: bodyAt('enderman', 64, 0.5, 4.5) })))
    const swept = planMobRosterSweep(roster, {
      target: position(20, 64, 0), simulationTick: SimulationTick(1), dt: DeltaTimeSecs(0.05), endermanGaze: observation,
      undeadDaylight: new Map([[EntityId('enderman'), { exposed: false, inWater: true }]]),
    }, RandomSeed(1))
    const [after] = (yield* planEndermanTeleportRoster(swept.roster, chunkStore, swept.teleports)).roster.entities

    expect(after!.feetPosition).not.toStrictEqual(position(0.5, 64, 0.5))
    expect(after!.behaviour).not.toHaveProperty('movement')
  }))
})
