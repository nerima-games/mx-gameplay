import { describe, expect, it } from '@effect/vitest'
import { Effect, Option, Ref, Result, Schema } from 'effect'
import {
  BlockAxis,
  blockIdOf,
  blockPosition,
  BlockStateIndex,
  BlockStateLength,
  ChunkAxis,
  chunkCoord,
  DimensionIdSchema,
  EntityHealthPoints,
  EntitySerial,
  NonNegativeTickCount,
  position,
  PositionAxis,
  SimulationTick,
  type BlockId,
  type BlockType,
} from '@nerima-games/mc-kernel'
import { BlockLength } from '@nerima-games/mc-physics'
import { EntityId, EntityKind, INITIAL_PLAYER_POSE, makeTimeService, type EntityRoster } from '@nerima-games/mc-sim'
import { openChunkWindow } from '../src/domain/chunk-window'
import {
  hostileMobSnapshot,
  initialBehaviourOfKind,
  planMobKnockbackRoster,
  planMobMovementRoster,
  type MobBehaviour,
  type MobKnockback,
  type MobRoster,
} from '../src/domain/entities/mob-frame'
import { mobMovementWorldFromChunkWindow } from '../src/domain/entities/mob-movement-world'
import { initialEcosystemMobState } from '../src/domain/mob/mob-ecosystem'
import { FRESH_PRIMED_TNT } from '../src/domain/mob/primed-tnt'
import {
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
  GameplayEntityRosterSchema,
} from '../src/stages/gameplay-owner-registrations'
import {
  gameplayStages,
  makeGameplayFrameStateForOwner,
  requestMeleeAttack,
  requestMobKnockback,
} from '../src/stages/registration'
import { makeChunkStoreDouble, world, STONE } from './support/chunk-store-double'
import { makeEntityManagerDouble } from './support/entity-manager-double'
import { runFrame } from './support/frame-runner'
import { makeInventoryDouble } from './support/inventory-service-double'
import { makePlayerServiceDouble } from './support/player-service-double'
import { makeGameplayCommitServices } from './support/transactional-stage-doubles'

const block = (x: number, y: number, z: number) => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))
const at = (x: number, y: number, z: number) => position(PositionAxis(x), PositionAxis(y), PositionAxis(z))
const blockId = (type: BlockType) => Option.getOrThrow(blockIdOf(type))
const OVERWORLD = Schema.decodeUnknownSync(DimensionIdSchema)('overworld')
const PLAYER = EntityId('mx-gameplay:player-avatar')
const NO_GAZE = { target: undefined, looking: new Set<EntityId>(), visible: new Set<EntityId>() }

type Blocks = ReadonlyArray<readonly [ReturnType<typeof block>, BlockId]>
type Mob = MobRoster['entities'][number]

const FLOOR: Blocks = Array.from({ length: 256 }, (_, index) => [block(index % 16, 63, Math.floor(index / 16)), STONE])

const portOver = (blocks: Blocks, loaded = true) => Effect.gen(function* () {
  const store = yield* makeChunkStoreDouble(world(blocks), loaded ? ['0,0'] : [])
  return mobMovementWorldFromChunkWindow(yield* openChunkWindow(store.api, [chunkCoord(ChunkAxis(0), ChunkAxis(0))]))
})

const mobOf = (kind: string, feet: ReturnType<typeof at>, behaviour: MobBehaviour): Mob => ({
  id: EntityId('mob'), kind: EntityKind(kind), feetPosition: feet, healthPoints: EntityHealthPoints(20), behaviour, dimension: OVERWORLD,
})
const rosterOf = (...entities: ReadonlyArray<Mob>): MobRoster => ({ entities, nextSerial: EntitySerial(entities.length) })

const push = (distance: number, direction: MobKnockback['direction'] = { _tag: 'Away', x: 0, z: 1 }): MobKnockback => ({
  id: EntityId('mob'), direction, distance: BlockLength(distance),
})

type Port = Effect.Success<ReturnType<typeof portOver>>
const step = (roster: MobRoster, port: Port, tick: number, target?: ReturnType<typeof at>, gaze: Parameters<typeof planMobMovementRoster>[5] = NO_GAZE) => {
  const planned = Result.getOrThrow(planMobMovementRoster(roster, target, port, SimulationTick(tick), 'overworld', gaze))
  expect(planned.faults).toStrictEqual([])
  return planned.roster
}
const feetOf = (roster: MobRoster) => roster.entities[0]!.feetPosition

describe('planMobKnockbackRoster', () => {
  it.effect('keeps the push after the next steps of a zombie that chases the player', () => Effect.gen(function* () {
    const port = yield* portOver(FLOOR)
    const player = at(8.5, 64, 2.5)
    let roster = rosterOf(mobOf('zombie', at(8.5, 64, 6.5), hostileMobSnapshot(initialEcosystemMobState())))
    for (let tick = 1; tick <= 5; tick += 1) roster = step(roster, port, tick, player)
    const struck = feetOf(roster)
    const free = feetOf(step(roster, port, 6, player))
    const pushed = feetOf(step(planMobKnockbackRoster(roster, [push(0.35)], port), port, 6, player))

    expect(free.z).toBeLessThan(struck.z)
    expect(pushed.z - free.z).toBeCloseTo(0.35, 1)
    expect(pushed.z).toBeGreaterThan(struck.z)
  }))

  it.effect('leaves an enderman that stands still where it was pushed', () => Effect.gen(function* () {
    const port = yield* portOver(FLOOR)
    let roster = planMobKnockbackRoster(
      rosterOf(mobOf('enderman', at(8.5, 64, 6.5), hostileMobSnapshot(initialEcosystemMobState()))), [push(0.35)], port,
    )
    for (let tick = 1; tick <= 20; tick += 1) roster = step(roster, port, tick)

    expect(feetOf(roster).z).toBeCloseTo(6.85)
    expect(feetOf(roster).y).toBeCloseTo(64)
  }))

  it.effect('keeps the push after the next steps of an animal that wanders', () => Effect.gen(function* () {
    const port = yield* portOver(FLOOR)
    const cow = rosterOf(mobOf('cow', at(8.5, 64, 6.5), initialEcosystemMobState()))
    let free = cow
    let pushed = planMobKnockbackRoster(cow, [push(0.7)], port)
    for (let tick = 1; tick <= 3; tick += 1) {
      free = step(free, port, tick)
      pushed = step(pushed, port, tick)
    }

    expect(feetOf(pushed).z - feetOf(free).z).toBeGreaterThan(0.5)
  }))

  it.effect('drops a mob that is pushed off an edge', () => Effect.gen(function* () {
    const port = yield* portOver([[block(8, 63, 6), STONE]])
    let roster = planMobKnockbackRoster(
      rosterOf(mobOf('zombie', at(8.5, 64, 6.9), hostileMobSnapshot(initialEcosystemMobState()))), [push(0.7)], port,
    )
    for (let tick = 1; tick <= 5; tick += 1) roster = step(roster, port, tick)

    expect(feetOf(roster).y).toBeLessThan(64)
  }))

  it.effect.each([
    ['an enderman that is not angry', 'enderman', initialBehaviourOfKind(EntityKind('enderman')), NO_GAZE],
    ['an angry enderman that is watched', 'enderman', hostileMobSnapshot({ _tag: 'Steady' }, {
      ecosystem: { ...initialEcosystemMobState(), provoked: true },
      endermanAnger: { target: PLAYER, stareTicks: 5, expiresAt: SimulationTick(400) },
    }), { target: PLAYER, looking: new Set([EntityId('mob')]), visible: new Set([EntityId('mob')]) }],
    ['a villager, which has no behaviour', 'villager', undefined, NO_GAZE],
  ] as const)('drops %s to the ground below the edge it is pushed off', ([, kind, behaviour, gaze]) => Effect.gen(function* () {
    const port = yield* portOver([...FLOOR.map(([cell, id]) => [block(cell.x, 60, cell.z), id] as const), [block(8, 63, 6), STONE]])
    const player = at(8.5, 64, 2.5)
    let roster = planMobKnockbackRoster(rosterOf(mobOf(kind, at(8.5, 64, 6.9), behaviour)), [push(0.7)], port)
    for (let tick = 1; tick <= 40; tick += 1) roster = step(roster, port, tick, player, gaze)

    expect(feetOf(roster).x).toBe(8.5)
    expect(feetOf(roster).y).toBeCloseTo(61)
    expect(feetOf(roster).z).toBeCloseTo(7.6)
    expect(step(roster, port, 41, player, gaze).entities[0]).toBe(roster.entities[0])
  }))

  it.effect('leaves a falling mob where it is while its fall cannot be read', () => Effect.gen(function* () {
    const port = yield* portOver([[block(8, 63, 6), STONE]])
    const roster = planMobKnockbackRoster(rosterOf(mobOf('villager', at(8.5, 64, 6.9), undefined)), [push(0.7)], port)
    const failure = { _tag: 'EntityWorldCorruptBuffer' as const, cell: block(8, 64, 7), index: BlockStateIndex(1), length: BlockStateLength(0) }
    const plan = (view: Port) => Result.getOrThrow(
      planMobMovementRoster(roster, undefined, view, SimulationTick(1), 'overworld', NO_GAZE),
    )

    for (const view of [
      { ...port, queryFailure: () => failure },
      { ...port, bodyOverlapsUnloadedCell: () => Result.fail(failure) },
    ]) {
      const planned = plan(view)
      expect(planned.faults).toMatchObject([{ reason: 'world-query-failed', entityId: EntityId('mob'), worldFailure: failure }])
      expect(planned.roster.entities[0]).toBe(roster.entities[0])
    }
    const unloaded = plan({ ...port, bodyOverlapsUnloadedCell: () => Result.succeed(true) })
    expect(unloaded.faults).toStrictEqual([])
    expect(unloaded.roster.entities[0]).toBe(roster.entities[0])
  }))

  it.effect('does not drop a flyer or a swimmer without a behaviour', () => Effect.gen(function* () {
    const port = yield* portOver([[block(8, 64, 6), blockId('water')], [block(8, 64, 7), blockId('water')]])
    for (const kind of ['bat', 'squid', 'parrot', 'cod']) {
      const roster = planMobKnockbackRoster(rosterOf(mobOf(kind, at(8.5, 64, 6.5), undefined)), [push(0.35)], port)

      expect(feetOf(roster).z).toBeCloseTo(6.85)
      expect(step(roster, port, 1).entities[0]).toBe(roster.entities[0])
    }
  }))

  it.effect.each([
    ['zombie', 0.3, 0.1, 0.35],
    ['cow', 0.45, 0.1, 0.35],
    ['spider', 0.7, 0.1, 0.35],
    ['zombie', 0.3, 0, 0.7875],
    ['zombie', 0.3, 0.1, 0.7875],
    ['zombie', 0.3, 0.5, 1.6625],
    ['zombie', 0.3, 0.1, 1],
    ['chicken', 0.2, 0.2, 0.7875],
    ['zombie', 0.3, 0.1, 3],
  ] as const)('stops the body of a %s (half width %d, %d from the wall, push %d) at a wall', ([kind, halfWidth, gap, distance]) => Effect.gen(function* () {
    const wall: Blocks = Array.from({ length: 48 }, (_, index) => [block(index % 16, 64 + Math.floor(index / 16), 8), STONE])
    const port = yield* portOver([...FLOOR, ...wall])
    const start = 8 - halfWidth - gap
    const pushed = planMobKnockbackRoster(
      rosterOf(mobOf(kind, at(8.5, 64, start), initialEcosystemMobState())), [push(distance)], port,
    )

    expect(feetOf(pushed).z).toBeCloseTo(Math.min(start + distance, 8 - halfWidth), 5)
    expect(feetOf(pushed).x).toBe(8.5)
  }))

  it.effect('stops a young animal, narrower than its push, at a wall', () => Effect.gen(function* () {
    const wall: Blocks = Array.from({ length: 48 }, (_, index) => [block(index % 16, 64 + Math.floor(index / 16), 8), STONE])
    const port = yield* portOver([...FLOOR, ...wall])
    const chick = mobOf('chicken', at(8.5, 64, 7.85), { ...initialEcosystemMobState(), animal: {
      growthTicks: NonNegativeTickCount(10), loveTicks: NonNegativeTickCount(0),
      breedingCooldownTicks: NonNegativeTickCount(0), sheared: false,
    } })

    expect(feetOf(planMobKnockbackRoster(rosterOf(chick), [push(0.35)], port)).z).toBeCloseTo(7.9, 5)
  }))

  it.effect('stops a mob that is thrown up at a ceiling', () => Effect.gen(function* () {
    const ceiling: Blocks = Array.from({ length: 256 }, (_, index) => [block(index % 16, 66, Math.floor(index / 16)), STONE])
    const port = yield* portOver([...FLOOR, ...ceiling])
    const pushed = planMobKnockbackRoster(
      rosterOf(mobOf('chicken', at(8.5, 64, 6.5), initialEcosystemMobState())), [push(2.5, { _tag: 'StraightUp' })], port,
    )

    expect(feetOf(pushed).y).toBeGreaterThan(65)
    expect(feetOf(pushed).y).toBeLessThan(66)
  }))

  it.effect('lifts a mob hit from straight above or below', () => Effect.gen(function* () {
    const port = yield* portOver(FLOOR)
    const pushed = planMobKnockbackRoster(
      rosterOf(mobOf('cow', at(8.5, 64, 6.5), initialEcosystemMobState())), [push(0.35, { _tag: 'StraightUp' })], port,
    )

    expect(feetOf(pushed).x).toBe(8.5)
    expect(feetOf(pushed).y).toBeCloseTo(64.35)
    expect(feetOf(pushed).z).toBe(6.5)
  }))

  it.effect('adds up two hits on one mob and leaves the others alone', () => Effect.gen(function* () {
    const port = yield* portOver(FLOOR)
    const other = { ...mobOf('cow', at(2.5, 64, 2.5), initialEcosystemMobState()), id: EntityId('other') }
    const pushed = planMobKnockbackRoster(
      rosterOf(mobOf('cow', at(8.5, 64, 6.5), initialEcosystemMobState()), other), [push(0.35), push(0.35)], port,
    )

    expect(feetOf(pushed).z).toBeCloseTo(7.2)
    expect(pushed.entities[1]).toBe(other)
  }))

  it.effect('gives a young animal its own body size', () => Effect.gen(function* () {
    const port = yield* portOver(FLOOR)
    const calf = mobOf('cow', at(8.5, 64, 6.5), { ...initialEcosystemMobState(), animal: {
      growthTicks: NonNegativeTickCount(10), loveTicks: NonNegativeTickCount(0),
      breedingCooldownTicks: NonNegativeTickCount(0), sheared: false,
    } })
    const pushed = planMobKnockbackRoster(rosterOf(calf), [push(0.35)], port)

    expect(feetOf(pushed).y).toBeCloseTo(64)
    expect(feetOf(pushed).z).toBeCloseTo(6.85)
    expect(pushed.entities[0]?.behaviour).toMatchObject({ movement: { profile: { width: 0.45, height: 0.7 } } })
  }))

  it.effect('pushes a flyer, and a swimmer only inside its water', () => Effect.gen(function* () {
    const water = blockId('water')
    const port = yield* portOver([[block(8, 64, 6), water], [block(8, 64, 7), water]])
    const pushedFrom = (kind: string, z: number) => feetOf(planMobKnockbackRoster(
      rosterOf(mobOf(kind, at(8.5, 64, z), initialEcosystemMobState())), [push(0.35)], port,
    )).z

    expect(pushedFrom('bat', 6.5)).toBeCloseTo(6.85)
    expect(pushedFrom('squid', 6.5)).toBeCloseTo(6.85)
    expect(pushedFrom('squid', 7.8)).toBe(7.8)
    expect(pushedFrom('drowned', 7.8)).toBeCloseTo(8.15)
  }))

  it.effect('moves a mob that has no movement of its own', () => Effect.gen(function* () {
    const port = yield* portOver(FLOOR)
    let roster = planMobKnockbackRoster(rosterOf(mobOf('villager', at(8.5, 64, 6.5), undefined)), [push(0.35)], port)
    for (let tick = 1; tick <= 20; tick += 1) roster = step(roster, port, tick)

    expect(feetOf(roster).z).toBeCloseTo(6.85)
    expect(feetOf(roster).y).toBeCloseTo(64)
  }))

  it.effect('keeps the state of an entity that is not a mob', () => Effect.gen(function* () {
    const port = yield* portOver(FLOOR)
    const pushed = planMobKnockbackRoster(rosterOf(mobOf('primed_tnt', at(8.5, 64, 6.5), FRESH_PRIMED_TNT)), [push(0.35)], port)

    expect(feetOf(pushed).z).toBeCloseTo(6.85)
    expect(pushed.entities[0]?.behaviour).toBe(FRESH_PRIMED_TNT)
  }))

  it.effect('leaves a shulker, a broken state and an unreadable place where they are', () => Effect.gen(function* () {
    const port = yield* portOver(FLOOR)
    const unloaded = yield* portOver(FLOOR, false)
    const cow = mobOf('cow', at(8.5, 64, 6.5), initialEcosystemMobState())
    const shulker = rosterOf(mobOf('shulker', at(8.5, 64, 6.5), hostileMobSnapshot(undefined)))
    const broken = rosterOf({ ...cow, behaviour: { _tag: 'Broken' } as unknown as MobBehaviour })
    const outside = rosterOf({ ...cow, feetPosition: at(Number.MAX_VALUE, 64, 6.5) })

    expect(feetOf(planMobKnockbackRoster(shulker, [push(0.35)], port))).toBe(feetOf(shulker))
    expect(feetOf(planMobKnockbackRoster(broken, [push(0.35)], port))).toBe(feetOf(broken))
    expect(feetOf(planMobKnockbackRoster(outside, [push(0.35)], port))).toBe(feetOf(outside))
    expect(feetOf(planMobKnockbackRoster(rosterOf(cow), [push(0.35)], unloaded))).toBe(cow.feetPosition)
    expect(feetOf(planMobKnockbackRoster(rosterOf(cow), [push(0)], port))).toStrictEqual(cow.feetPosition)
    expect(planMobKnockbackRoster(shulker, [], port)).toBe(shulker)
    const unreadable = { ...port, physics: { ...port.physics, stepHeight: BlockLength(-1) } }
    expect(feetOf(planMobKnockbackRoster(rosterOf(cow), [push(0.35)], unreadable))).toBe(cow.feetPosition)
  }))
})

const scene = (mob: Mob, options: Parameters<typeof gameplayStages>[7] = {}) => Effect.gen(function* () {
  const initial = rosterOf(mob) as EntityRoster<MobBehaviour>
  const store = yield* makeChunkStoreDouble(world(FLOOR), ['0,0'])
  const roster = yield* makeEntityManagerDouble<MobBehaviour>(initial)
  const player = yield* makePlayerServiceDouble()
  const inventory = yield* makeInventoryDouble(Array.from({ length: 36 }, () => undefined))
  const time = yield* makeTimeService()
  const commit = yield* makeGameplayCommitServices(store.api, inventory.api, {
    entities: initial,
    playerPose: { ...INITIAL_PLAYER_POSE, feetPosition: at(8.5, 64, 4.5), yawRadians: Math.PI, pitchRadians: 0 },
  })
  const state = yield* makeGameplayFrameStateForOwner({ coordinator: commit.coordinator, vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID })
  const stages = gameplayStages(state, store.api, roster.api, inventory.api, player.api, time, undefined, options, commit)
  const feet = Effect.map(
    commit.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema),
    ({ state: owned }) => owned.entities[0]!.feetPosition,
  )
  return { state, stages, feet }
})

const zombie = (z: number) => mobOf('zombie', at(8.5, 64, z), hostileMobSnapshot(initialEcosystemMobState()))

describe('a hit through the shipped stages', () => {
  it.effect('a melee hit leaves the zombie farther away after its next movement tick', () => Effect.gen(function* () {
    const { state, stages, feet } = yield* scene(zombie(7))
    yield* runFrame(stages)
    yield* runFrame(stages)
    const before = yield* feet
    yield* requestMeleeAttack(state, {
      origin: at(8.5, 65.62, 4.5), direction: at(0, 0, 1), reach: 4, damage: 1,
    } as unknown as Parameters<typeof requestMeleeAttack>[1])

    yield* runFrame(stages)
    const struck = yield* feet
    yield* runFrame(stages)
    const next = yield* feet

    expect(before.z).toBeLessThan(7)
    expect(struck.z).toBeGreaterThan(before.z + 0.2)
    expect(next.z).toBeGreaterThan(before.z)
    expect(yield* Ref.get(state.pendingMobKnockbacks)).toStrictEqual([])
  }))

  it.effect('a push the host asks for moves the mob in the same way', () => Effect.gen(function* () {
    const { state, stages, feet } = yield* scene(mobOf('cow', at(8.5, 64, 7.5), initialEcosystemMobState()))
    yield* requestMobKnockback(state, push(1))

    yield* runFrame(stages)
    yield* runFrame(stages)

    expect((yield* feet).z).toBeGreaterThan(8.3)
    expect(yield* Ref.get(state.pendingMobKnockbacks)).toStrictEqual([])
  }))

  it.effect.each(['enderman', 'villager'])('a %s thrown into the air comes down again', (kind) => Effect.gen(function* () {
    const { state, stages, feet } = yield* scene(mobOf(kind, at(8.5, 64, 7.5), initialBehaviourOfKind(EntityKind(kind))))
    yield* requestMobKnockback(state, push(1, { _tag: 'StraightUp' }))

    yield* runFrame(stages)
    yield* runFrame(stages)
    const thrown = yield* feet
    for (let frame = 0; frame < 20; frame += 1) yield* runFrame(stages)

    expect(thrown.y).toBeGreaterThan(64.5)
    expect((yield* feet).y).toBeCloseTo(64)
  }))

  it.effect('forgets the pushes while mobs do not move', () => Effect.gen(function* () {
    const { state, stages, feet } = yield* scene(zombie(7), { mobSimulation: false })
    yield* requestMobKnockback(state, push(1))

    yield* runFrame(stages)

    expect((yield* feet).z).toBe(7)
    expect(yield* Ref.get(state.pendingMobKnockbacks)).toStrictEqual([])
  }))
})
