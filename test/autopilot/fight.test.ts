import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, EntityHealthPoints, RandomSeed, SimulationTick, StackCount, blockIdOf, blockPosition, type BlockId, type ItemType } from '@nerima-games/mc-kernel'
import { EntityKind, itemStack } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { attackHeadless } from '../../apps/progression-bot/attack.js'
import { countBlows } from '../../apps/progression-bot/blows.js'
import { executeHeadless } from '../../apps/progression-bot/headless-executor.js'
import { fleeFrom } from '../../apps/progression-bot/full-run.js'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { walkHeadless } from '../../apps/progression-bot/walk.js'
import { decideLeaveNether, decideTakeCover, type Chore } from '../../src/autopilot/chores.js'
import { startAutopilot } from '../../src/autopilot/decide.js'
import { ExplorationCount, ExplorationKey, startExploration } from '../../src/autopilot/explore.js'
import { hostileMobSnapshot, initialBehaviourOfKind, STEADY_ENDERMAN, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { DroppedItemOwnerSnapshotSchema } from '../../src/domain/entities/dropped-item.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_DROPPED_ITEMS_OWNER_ID, GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { PLAYER_BLAST_ENTITY_ID } from '../../src/stages/registration-core.js'
import { PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { position } from '../support/coordinate-fixtures.js'
import { emptySlots } from '../support/inventory-service-double.js'

const pearls = { start: GoalStageId('ender-pearls'), end: GoalStageId('ender-pearls') }

describe('fighting an enderman', () => {
  const fight = (seed: number) => Effect.gen(function* () {
    const blocks = new Map<string, BlockId>()
    const floor = Option.getOrThrow(blockIdOf('netherrack'))
    for (let x = -16; x < 16; x += 1) for (let z = -16; z < 16; z += 1) blocks.set(`${x},63,${z}`, floor)
    const slots = [...emptySlots()]
    const items: ReadonlyArray<readonly [ItemType, number]> = [['stone_sword', 1], ['stone_sword', 1]]
    items.forEach(([item, count], index) => { slots[index] = Result.getOrThrow(itemStack(item, StackCount(count))) })
    const world = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'nether', world: { blocks, loaded: ['0,0', '-1,0', '0,-1', '-1,-1'] }, inventory: slots, spawnPose: { feetPosition: position(0.5, 64, 6.5), yawRadians: 0, pitchRadians: 0 } })
    const enderman = yield* world.entities.spawn({ kind: EntityKind('enderman'), feetPosition: position(0.5, 64, -2.5), healthPoints: EntityHealthPoints(40), behaviour: hostileMobSnapshot(STEADY_ENDERMAN) })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(seed), stores)
    const start = { pose: (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose, tick: (yield* runtime.observe).tick }
    let last: Readonly<{ x: number; z: number }> | undefined
    let nearest = Number.POSITIVE_INFINITY
    let health = 20
    yield* runProgressionBot(runtime, stores, pearls, RandomSeed(seed), (seen) => {
      health = Math.min(health, seen.vitals.healthPoints)
      const alive = [...seen.entities, ...(seen.distant?.entities ?? [])].find((entity) => entity.id === enderman.id)
      if (alive !== undefined) last = alive.position
      else if (last !== undefined) nearest = Math.min(nearest, Math.hypot(last.x - seen.pose.feetPosition.x, last.z - seen.pose.feetPosition.z))
      return nearest < 1 || seen.tick > 1500
    }, { memory: { ...startAutopilot(pearls, RandomSeed(seed)), exploration: startExploration(start) } })
    expect((yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state.entities.some((entity) => entity.id === enderman.id)).toBe(false)
    expect(health).toBe(20)
    expect(nearest).toBeLessThan(1)
    expect((yield* runtime.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)).state.items).toEqual([])
    const { slots: held } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory
    return held.reduce((sum, slot) => sum + (slot?.item === 'ender_pearl' ? slot.count : 0), 0)
  })

  // The drop is a matter of luck, so several are fought for one that leaves a pearl to pick up.
  it.effect.each([[[1, 2, 4]], [[3, 5, 6]]] as const)('kills one on flat ground unhurt, goes to where it fell and picks up what it left, with seeds %j', ([seeds]) => Effect.gen(function* () {
    const picked = yield* Effect.forEach(seeds, fight)
    expect(picked.reduce((sum, found) => sum + found, 0)).toBeGreaterThan(0)
  }))

  const field = (spawn: readonly [number, number, number], endermen: ReadonlyArray<Readonly<{ x: number; z: number; angryUntil?: number; healthPoints?: number }>>, wall?: number) => Effect.gen(function* () {
    const blocks = new Map<string, BlockId>()
    const rock = Option.getOrThrow(blockIdOf('netherrack'))
    for (let x = -16; x < 16; x += 1) for (let z = -16; z < 16; z += 1) for (let y = 63; y < (x < -9 || z === wall ? 69 : 64); y += 1) blocks.set(`${x},${y},${z}`, rock)
    const slots = [...emptySlots()]
    const items: ReadonlyArray<readonly [ItemType, number]> = [['stone_pickaxe', 1], ['cobblestone', 8], ['cooked_beef', 4]]
    items.forEach(([item, count], index) => { slots[index] = Result.getOrThrow(itemStack(item, StackCount(count))) })
    const world = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'nether', world: { blocks, loaded: ['0,0', '-1,0', '0,-1', '-1,-1'] }, inventory: slots, spawnPose: { feetPosition: position(...spawn), yawRadians: 0, pitchRadians: 0 } })
    for (const { x, z, angryUntil, healthPoints } of endermen) {
      const anger = angryUntil === undefined ? {} : { endermanAnger: { target: PLAYER_BLAST_ENTITY_ID, stareTicks: 5 as const, expiresAt: SimulationTick(angryUntil) } }
      yield* world.entities.spawn({ kind: EntityKind('enderman'), feetPosition: position(x, 64, z), healthPoints: EntityHealthPoints(healthPoints ?? 40), behaviour: hostileMobSnapshot(STEADY_ENDERMAN, anger) })
    }
    const stores = { forDimension: () => world.chunkStore }
    return { stores, runtime: yield* makeHeadlessRuntime(world, RandomSeed(1), stores) }
  })

  // Angry ones jump about at random and may both be gone from sight after one walk, so the wall is no further than that.
  it.effect('gets away from two angry ones into a wall, and comes out once they have calmed down', () => Effect.gen(function* () {
    const { runtime, stores } = yield* field([-5.5, 64, 0.5], [{ x: -3.1, z: 0.5, angryUntil: 600 }, { x: 2.5, z: 3.5, angryUntil: 600 }])
    let health = 20
    let deepest = 0
    const result = yield* runProgressionBot(runtime, stores, pearls, RandomSeed(1), (seen) => {
      health = Math.min(health, seen.vitals.healthPoints)
      deepest = Math.min(deepest, seen.pose.feetPosition.x)
      return seen.tick > 3000
    }, { decide: decideTakeCover(), distant: true })
    expect(result._tag).toBe('Finished')
    expect(deepest).toBeLessThan(-10)
    expect(health).toBeGreaterThanOrEqual(13)
  }))

  const healthOf = (runtime: Effect.Success<ReturnType<typeof makeHeadlessRuntime>>) => Effect.map(runtime.state.survivalHunger.snapshot, ({ vitals }) => vitals.healthPoints)

  it.effect('counts every heavy blow, even one that falls in a tick that heals', () => Effect.gen(function* () {
    const { runtime, stores } = yield* field([0.5, 64, 0.5], [])
    const real = yield* runtime.state.survivalHunger.snapshot
    const healths = [20, 13, 14, 8, 8, 4, 11, 4]
    let asked = 0
    const snapshot = Effect.sync(() => ({ ...real, vitals: { ...real.vitals, healthPoints: healths[asked++] } }) as typeof real)
    const survivalHunger: typeof runtime.state.survivalHunger = Object.create(runtime.state.survivalHunger, { snapshot: { value: snapshot, enumerable: true } })
    const counted = yield* countBlows({ ...runtime, state: { ...runtime.state, survivalHunger }, tick: () => Effect.void }, stores)
    const counts = yield* Effect.forEach(healths.slice(1), () => Effect.map(counted.runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }), counted.blows))
    expect(counts).toEqual([1, 1, 2, 2, 2, 2, 3])
  }))

  it.effect('ends a walk at the first blow of an enderman', () => Effect.gen(function* () {
    const { runtime, stores } = yield* field([0.5, 64, 14.5], [{ x: 1.5, z: 14.5, angryUntil: 600 }, { x: -0.5, z: 11.5, angryUntil: 600 }, { x: 1.5, z: 8.5, angryUntil: 600 }, { x: -0.5, z: 5.5, angryUntil: 600 }])
    const outcome = yield* walkHeadless(runtime, stores, { _tag: 'Walk', destination: position(0.5, 64, -14.5) })
    expect(outcome).toEqual({ _tag: 'TimedOut' })
    expect(yield* healthOf(runtime)).toBe(13)
  }))

  it.effect.each([['resting after its own', 6], ['going for the drop', 23]] as const)('stops %s once another enderman strikes', ([, arrival]) => Effect.gen(function* () {
    const { runtime, stores } = yield* field([0.5, 64, 0.5], [{ x: 0.5, z: -1.9, healthPoints: 1 }, { x: 1.1, z: 0.9 }])
    const [target, other] = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state.entities
    const provokeOther = Effect.gen(function* () {
      const { revision, state } = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      const behaviour = hostileMobSnapshot(STEADY_ENDERMAN, { endermanAnger: { target: PLAYER_BLAST_ENTITY_ID, stareTicks: 5, expiresAt: SimulationTick(600) } })
      const entities = state.entities.map((entity) => entity.id === other!.id ? { ...entity, behaviour } : entity)
      yield* runtime.coordinator.commit({ expectedRevision: revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: { ...state, entities } }] })
    })
    let ticks = 0
    let struckAt: number | undefined
    const tick: typeof runtime.tick = (input) => Effect.gen(function* () {
      yield* runtime.tick(input)
      ticks += 1
      if (struckAt === undefined && (yield* healthOf(runtime)) === 13) struckAt = ticks
      if (ticks === arrival) yield* Effect.orDie(provokeOther)
    })
    const timed: typeof runtime = Object.create(runtime, { tick: { value: tick, enumerable: true } })
    expect(yield* attackHeadless(timed, stores, { _tag: 'Attack', target: target!.id }, undefined)).toEqual({ _tag: 'Completed', killed: true })
    expect(struckAt).toBeGreaterThan(arrival)
    // One more tick picks up what lies near.
    expect(ticks - struckAt!).toBe(1)
  }))

  it.effect('counts the one it kills even when another strikes in the same tick', () => Effect.gen(function* () {
    const { runtime, stores } = yield* field([0.5, 64, 0.5], [{ x: 0.5, z: -1.9, healthPoints: 1 }])
    const [target] = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state.entities
    let ticks = 0
    let fellAt: number | undefined
    const tick: typeof runtime.tick = (input) => Effect.gen(function* () {
      yield* runtime.tick(input)
      ticks += 1
      const { entities } = (yield* Effect.orDie(runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))).state
      if (!entities.some((entity) => entity.id === target!.id)) fellAt ??= ticks
    })
    const snapshot = Effect.map(runtime.state.survivalHunger.snapshot, (real) => (fellAt === undefined ? real : { ...real, vitals: { ...real.vitals, healthPoints: 13 } }) as typeof real)
    const survivalHunger: typeof runtime.state.survivalHunger = Object.create(runtime.state.survivalHunger, { snapshot: { value: snapshot, enumerable: true } })
    const struck: typeof runtime = Object.create(runtime, { tick: { value: tick, enumerable: true }, state: { value: { ...runtime.state, survivalHunger }, enumerable: true } })
    expect(yield* attackHeadless(struck, stores, { _tag: 'Attack', target: target!.id }, undefined)).toEqual({ _tag: 'Completed', killed: true })
    expect(ticks - fellAt!).toBe(1)
  }))

  it.effect('keeps its eyes on one that jumps away and walks up to it again', () => Effect.gen(function* () {
    const { runtime, stores } = yield* field([0.5, 64, 0.5], [{ x: 0.5, z: -1.9 }])
    const [target] = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state.entities
    const jump = Effect.gen(function* () {
      const { revision, state } = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      const behaviour = hostileMobSnapshot(STEADY_ENDERMAN, { endermanAnger: { target: PLAYER_BLAST_ENTITY_ID, stareTicks: 5, expiresAt: SimulationTick(600) } })
      const entities = state.entities.map((entity) => ({ ...entity, behaviour, feetPosition: position(0.5, 64, 14.5) }))
      yield* runtime.coordinator.commit({ expectedRevision: revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: { ...state, entities } }] })
    })
    let ticks = 0
    const tick: typeof runtime.tick = (input) => Effect.gen(function* () {
      yield* runtime.tick(input)
      ticks += 1
      if (ticks === 15) yield* Effect.orDie(jump)
    })
    const timed: typeof runtime = Object.create(runtime, { tick: { value: tick, enumerable: true } })
    expect(yield* attackHeadless(timed, stores, { _tag: 'Attack', target: target!.id }, undefined)).toEqual({ _tag: 'Completed' })
    const { feetPosition: feet } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose
    const [chased] = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state.entities
    expect(Math.hypot(chased!.feetPosition.x - feet.x, chased!.feetPosition.z - feet.z)).toBeLessThan(3)
    expect(chased!.feetPosition.z).toBeGreaterThan(5)
    expect(yield* healthOf(runtime)).toBe(20)
  }))

  it.effect.each([['stays there', true], ['is gone from there', false]] as const)('looks for one that jumps behind a wall only where it last saw it, whether it %s', ([, stays]) => Effect.gen(function* () {
    const { runtime, stores } = yield* field([0.5, 64, 0.5], [{ x: 0.5, z: -1.9 }], 4)
    const [target] = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state.entities
    const hide = Effect.gen(function* () {
      const { revision, state } = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      if (hidden === 0 && state.entities.every((entity) => entity.healthPoints === 40)) return
      hidden += 1
      const entities = !stays && hidden > 3 ? [] : state.entities.map((entity) => ({ ...entity, behaviour: hostileMobSnapshot(STEADY_ENDERMAN), feetPosition: position(0.5, 64, 12.5) }))
      yield* runtime.coordinator.commit({ expectedRevision: revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: { ...state, entities } }] })
    })
    let ticks = 0
    // From the blow on, whether or not that made it jump by itself.
    let hidden = 0
    let nearest = Number.POSITIVE_INFINITY
    const tick: typeof runtime.tick = (input) => Effect.gen(function* () {
      yield* runtime.tick(input)
      ticks += 1
      yield* Effect.orDie(hide)
      if (hidden === 0) return
      const { x, z } = (yield* runtime.observe).pose.feetPosition
      expect(z).toBeLessThan(1)
      nearest = Math.min(nearest, Math.hypot(x - 0.5, z + 1.9))
    })
    const timed: typeof runtime = Object.create(runtime, { tick: { value: tick, enumerable: true } })
    expect(yield* attackHeadless(timed, stores, { _tag: 'Attack', target: target!.id }, undefined)).toEqual({ _tag: 'Completed' })
    expect(nearest).toBeLessThan(1.5)
    expect(ticks).toBeLessThan(90)
  }))

  it.effect('goes nearer to one that another stands in front of', () => Effect.gen(function* () {
    const { runtime, stores } = yield* field([0.5, 64, 0.5], [{ x: 0.5, z: -1.9 }, { x: 0.5, z: 0.1 }])
    const { entities: standing } = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state
    const [target] = standing
    const hold = Effect.gen(function* () {
      const { revision, state } = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
      if (state.entities.some((entity) => entity.healthPoints < 40)) return
      yield* runtime.coordinator.commit({ expectedRevision: revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: { ...state, entities: standing } }] })
    })
    const tick: typeof runtime.tick = (input) => Effect.andThen(runtime.tick(input), Effect.orDie(hold))
    const held: typeof runtime = Object.create(runtime, { tick: { value: tick, enumerable: true } })
    expect(yield* attackHeadless(held, stores, { _tag: 'Attack', target: target!.id }, undefined)).toEqual({ _tag: 'Completed' })
    const { entities: left } = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state
    expect(left.map(({ healthPoints }) => healthPoints < 40)).toEqual([true, false])
  }))

  it.effect('does not take a blow that an enderman lives through for its end', () => Effect.gen(function* () {
    const { runtime, stores } = yield* field([0.5, 64, 0.5], [{ x: 0.5, z: -1.9 }])
    const [target] = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state.entities
    expect(yield* attackHeadless(runtime, stores, { _tag: 'Attack', target: target!.id }, undefined)).toEqual({ _tag: 'Completed' })
    const [struck] = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state.entities
    expect(struck!.healthPoints).toBeLessThan(40)
  }))

  it.effect('walks through the nether with its eyes down, so that one far ahead stays where it is', () => Effect.gen(function* () {
    const { runtime, stores } = yield* field([0.5, 64, 15.5], [{ x: 0.5, z: -15.5 }])
    const outcome = yield* walkHeadless(runtime, stores, { _tag: 'Walk', destination: position(0.5, 64, 7.5) })
    expect(outcome).toEqual({ _tag: 'Completed' })
    const [enderman] = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state.entities
    expect(enderman?.feetPosition).toMatchObject({ x: 0.5, z: -15.5 })
    expect(enderman?.behaviour).not.toHaveProperty('endermanAnger')
  }))
})

describe('fighting what comes up to the player', () => {
  /** A cave with a floor of 32 by 32 blocks, a rock wall from `wall` on, and one of the kind given two blocks away. */
  const cave = (kind: string, wall = 16) => Effect.gen(function* () {
    const blocks = new Map<string, BlockId>()
    const rock = Option.getOrThrow(blockIdOf('stone')), hard = Option.getOrThrow(blockIdOf('obsidian'))
    for (let x = -16; x < 16; x += 1) for (let z = -16; z < 16; z += 1) for (let y = 63; y <= 68; y += 1) if (y === 63 || y === 68 || z >= wall) blocks.set(`${x},${y},${z}`, rock)
    blocks.set('2,65,0', hard)
    const slots = [...emptySlots()]
    const items: ReadonlyArray<readonly [ItemType, number]> = [['stone_sword', 1], ['diamond_pickaxe', 1]]
    items.forEach(([item, count], index) => { slots[index] = Result.getOrThrow(itemStack(item, StackCount(count))) })
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0', '-1,0', '0,-1', '-1,-1'] }, inventory: slots, spawnPose: { feetPosition: position(0.5, 64, 0.5), yawRadians: 0, pitchRadians: 0 } })
    const mob = yield* world.entities.spawn({ kind: EntityKind(kind), feetPosition: position(0.5, 64, -1.5), healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind(kind)) })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const health = Effect.map(runtime.state.survivalHunger.snapshot, ({ vitals }) => vitals.healthPoints)
    const alive = Effect.map(runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema), ({ state }) => state.entities.some((entity) => entity.id === mob.id))
    return { runtime, stores, mob, health, alive }
  })

  it.effect.each([['zombie', 16, 17], ['zombie_villager', 16, 17], ['zombie', 1, 11]] as const)('strikes a %s down before it does much harm, with a wall from %d on', ([kind, wall, least]) => Effect.gen(function* () {
    const { runtime, stores, mob, health, alive } = yield* cave(kind, wall)
    for (let blow = 0; blow < 8 && (yield* alive); blow += 1) yield* attackHeadless(runtime, stores, { _tag: 'Attack', target: mob.id }, { _tag: 'Inventory', slotIndex: 0 })
    expect(yield* alive).toBe(false)
    expect(yield* health).toBeGreaterThanOrEqual(least)
  }))

  it.effect.each([
    ['a walk', { _tag: 'Walk', destination: position(0.5, 64, 0.9) }, 'TimedOut'],
    ['digging', { _tag: 'Break', target: blockPosition(BlockAxis(2), BlockAxis(65), BlockAxis(0)) }, 'TimedOut'],
    ['waiting', { _tag: 'Wait', ticks: 200 }, 'TimedOut'],
  ] as const)('ends %s once it is struck', ([name, intent, ended]) => Effect.gen(function* () {
    const { runtime, stores, health } = yield* cave('zombie', name === 'a walk' ? 2 : 16)
    // Held up on the way, so that the walk is still going on when the blow falls.
    const slowed: typeof runtime = Object.create(runtime, { tick: { value: (input: Parameters<typeof runtime.tick>[0]) => runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } }), enumerable: true } })
    const state = { selected: () => name === 'digging' ? { _tag: 'Inventory' as const, slotIndex: 1 } : undefined, select: () => undefined }
    expect((yield* executeHeadless(slowed, stores, intent as Parameters<typeof executeHeadless>[2], state))._tag).toBe(ended)
    expect(yield* health).toBe(17)
  }))
})

describe('walking with a creeper about', () => {
  const meadow = (wall: boolean) => Effect.gen(function* () {
    const blocks = new Map<string, BlockId>()
    const stone = Option.getOrThrow(blockIdOf('stone'))
    for (let x = -16; x < 16; x += 1) for (let z = -16; z < 16; z += 1) blocks.set(`${x},63,${z}`, stone)
    for (let x = -16; wall && x < 16; x += 1) for (let y = 64; y < 68; y += 1) blocks.set(`${x},${y},-3`, stone)
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0', '-1,0', '0,-1', '-1,-1'] }, spawnPose: { feetPosition: position(0.5, 64, 6.5), yawRadians: 0, pitchRadians: 0 } })
    const creeper = yield* world.entities.spawn({ kind: EntityKind('creeper'), feetPosition: position(0.5, 64, -6.5), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const away = Effect.gen(function* () {
      const feet = (yield* runtime.observe).pose.feetPosition
      const other = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state.entities.find(({ id }) => id === creeper.id)!.feetPosition
      return Math.hypot(other.x - feet.x, other.z - feet.z)
    })
    return { walk: (z: number) => walkHeadless(runtime, stores, { _tag: 'Walk', destination: position(0.5, 64, z) }), away }
  })

  it.effect('stops for one that comes near on the way, but not on the way from it', () => Effect.gen(function* () {
    const { walk, away } = yield* meadow(false)
    expect(yield* walk(-5.5)).toEqual({ _tag: 'TimedOut' })
    const met = yield* away
    expect(met).toBeGreaterThan(5)
    expect(met).toBeLessThanOrEqual(8)
    expect(yield* walk(13.5)).toEqual({ _tag: 'Completed' })
    expect(yield* away).toBeGreaterThan(met)
  }))

  it.effect('takes no notice of one it cannot see', () => Effect.gen(function* () {
    const { walk, away } = yield* meadow(true)
    expect(yield* walk(-0.5)).toEqual({ _tag: 'Completed' })
    expect(yield* away).toBeLessThanOrEqual(8)
  }))
})

describe('meeting a creeper on a staircase', () => {
  /** A staircase of nine steps down along x from the surface, with the creeper on it or on the ground above it. */
  const staircase = (step: number, creeperX: number) => Effect.gen(function* () {
    const blocks = new Map<string, BlockId>()
    const stone = Option.getOrThrow(blockIdOf('stone'))
    for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 52; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, stone)
    for (let down = 1; down <= 9; down += 1) for (let up = 0; up < 3; up += 1) blocks.delete(`${5 + down},${64 - down + up},8`)
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack('cobblestone', StackCount(8)))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, inventory: slots, spawnPose: { feetPosition: position(5.5 + step, 64 - step, 8.5), yawRadians: 0, pitchRadians: 0 } })
    const creeper = yield* world.entities.spawn({ kind: EntityKind('creeper'), feetPosition: position(creeperX, 64 - Math.max(0, Math.floor(creeperX) - 5), 8.5), healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind('creeper')) })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const start = { pose: (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose, tick: (yield* runtime.observe).tick }
    const meal = { start: GoalStageId('cook-meat'), end: GoalStageId('cook-meat') }
    const memory = { ...startAutopilot(meal, RandomSeed(1)), exploration: { ...startExploration(start), stairs: { top: BlockAxis(64), heading: 0 as const, refused: ExplorationCount(0) }, lowest: BlockAxis(55) } }
    let chore: Chore | undefined
    const result = yield* runProgressionBot(runtime, stores, meal, RandomSeed(1), (seen) => seen.tick > 600, { memory, distant: true, decide: (current, seen, ...rest) => (chore ??= fleeFrom(seen))(current, seen, ...rest) })
    for (let tick = 0; tick < 100; tick += 1) yield* runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false })
    const { entities } = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state
    return { result, health: (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints, alive: entities.some(({ id }) => id === creeper.id) }
  })

  it.effect.each([['on the way up', 5, 6.5], ['at the top', 0, 3.5]] as const)('shuts it out instead of running down to the end, %s', ([, step, x]) => Effect.gen(function* () {
    expect(yield* staircase(step, x)).toEqual({ result: expect.objectContaining({ _tag: 'Finished' }), health: 20, alive: true })
  }))
})

describe('going home from a hunt', () => {
  it.effect('walks back to the gate it remembers from out of sight of it, and through', () => Effect.gen(function* () {
    const id = (item: Parameters<typeof blockIdOf>[0]) => Option.getOrThrow(blockIdOf(item))
    const blocks = new Map<string, BlockId>([['1,64,1', id('nether_portal')], ['1,65,1', id('nether_portal')]])
    for (let x = 0; x < 48; x += 1) for (let z = 0; z < 16; z += 1) blocks.set(`${x},63,${z}`, id('netherrack'))
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack('eye_of_ender', StackCount(14)))
    const nether = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'nether', world: { blocks, loaded: ['0,0', '1,0', '2,0'] }, inventory: slots, spawnPose: { feetPosition: position(45.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
    const overworld = yield* makeInMemoryWorld<MobBehaviour>()
    const stores = { forDimension: (dimension: string) => dimension === 'nether' ? nether.chunkStore : overworld.chunkStore }
    const runtime = yield* makeHeadlessRuntime(nether, RandomSeed(1), stores)
    const player = Effect.map(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema), ({ state }) => state.pose)
    const home = { start: GoalStageId('insert-eye'), end: GoalStageId('insert-eye') }
    const exploration = { ...startExploration({ pose: yield* player, tick: (yield* runtime.observe).tick }), places: { [ExplorationKey('nether:nether_portal')]: blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1)) } }
    let gateSeenAtFirst: boolean | undefined
    const result = yield* runProgressionBot(runtime, stores, home, RandomSeed(1), (seen) => {
      gateSeenAtFirst ??= [...seen.blocks, ...(seen.distant?.blocks ?? [])].some(({ block }) => block === id('nether_portal'))
      return seen.tick > 2000
    }, { memory: { ...startAutopilot(home, RandomSeed(1)), exploration }, decide: decideLeaveNether, distant: true })
    expect(gateSeenAtFirst).toBe(false)
    expect(result._tag).toBe('Finished')
    expect((yield* player).feetPosition.dimension).toBe('overworld')
  }))
})
