import { describe, expect, it } from '@effect/vitest'
import { EntityHealthPoints, RandomSeed, StackCount, blockIdOf, type BlockId, type ItemType } from '@nerima-games/mc-kernel'
import { EntityKind, itemStack, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { getGoalProgressView, inventoryGoals } from '../../src/stages/goal-observation.js'
import { hostileMobSnapshot, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'
import { emptySlots } from '../support/inventory-service-double.js'

const setup = (items: ReadonlyArray<readonly [ItemType, number]>) => Effect.gen(function* () {
  const blocks = new Map<string, BlockId>()
  const floor = Option.getOrThrow(blockIdOf('netherrack'))
  for (let x = 0; x < 10; x += 1) for (let z = 0; z < 10; z += 1) blocks.set(`${x},63,${z}`, floor)
  blocks.set('3,64,4', Option.getOrThrow(blockIdOf('nether_brick')))
  const slots = [...emptySlots()]
  items.forEach(([item, count], i) => { slots[i] = Result.getOrThrow(itemStack(item, StackCount(count))) })
  const world = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'nether', world: { blocks, loaded: ['0,0'] }, inventory: slots, spawnPose: { feetPosition: position(5.5, 64, 6.5), yawRadians: 0, pitchRadians: 0 } })
  const stores = { forDimension: () => world.chunkStore }
  return { world, stores }
})

const spawn = (world: Effect.Success<ReturnType<typeof setup>>['world'], kind: 'blaze' | 'enderman', x: number, z: number) =>
  world.entities.spawn({ kind: EntityKind(kind), feetPosition: position(x, 64, z), healthPoints: EntityHealthPoints(kind === 'blaze' ? 20 : 40), behaviour: hostileMobSnapshot(undefined) })

const MAX_REPLACEMENT_BLAZES = 32

// Rod drops are random, so seven blazes can yield fewer than the three rods still needed.
const replaceLastBlaze = (world: Effect.Success<ReturnType<typeof setup>>['world'], runtime: HeadlessRuntime) => Effect.gen(function* () {
  const roster = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
  if (roster.state.entities.length > 0) return false
  const { x, z } = (yield* runtime.observe).pose.feetPosition
  const blaze = yield* spawn(world, 'blaze', x < 5 ? x + 2 : x - 2, z)
  const { nextSerial } = yield* world.entities.snapshot
  yield* runtime.coordinator.commit({ expectedRevision: roster.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: { ...roster.state, entities: [{ ...blaze, dimension: 'nether' }], nextSerial } }] })
  return true
})

describe('Nether progression', () => {
  it.effect('continues fighting when the first blaze drops no rod', () => Effect.gen(function* () {
    const { world, stores } = yield* setup([['stone_sword', 1]])
    const first = yield* spawn(world, 'blaze', 5.5, 3.5)
    const second = yield* spawn(world, 'blaze', 8.5, 5.5)
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(3), stores)
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('defeat-blaze'), end: GoalStageId('defeat-blaze') }, RandomSeed(3))
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    expect((yield* getGoalProgressView(runtime.state, 'goal.8')).completed).toContain('defeat-blaze')
    const roster = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state
    expect(roster.entities.some((entity) => entity.id === first.id || entity.id === second.id)).toBe(false)
    const storage = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state
    expect(inventoryGoals(storage).blazeRods).toBeGreaterThanOrEqual(1)
  }))
  it.effect('approaches blazes and collects seven rods', () => Effect.gen(function* () {
    const { world, stores } = yield* setup([['stone_sword', 1], ['blaze_rod', 4]])
    for (const [x, z] of [[2, 4], [5, 3], [8, 4], [2, 7], [8, 7], [3, 9], [7, 9]] as const) yield* spawn(world, 'blaze', x + 0.5, z + 0.5)
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const fight = () => runProgressionBot(runtime, stores, { start: GoalStageId('blaze-rods'), end: GoalStageId('blaze-rods') }, RandomSeed(1))
    let result = yield* fight()
    for (let replaced = 0; replaced < MAX_REPLACEMENT_BLAZES && result._tag === 'GaveUp' && result.reason === 'NoVisibleMob'; replaced += 1) {
      if (!(yield* replaceLastBlaze(world, runtime))) break
      result = yield* fight()
    }
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    const storage = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state
    expect(inventoryGoals(storage).blazeRods).toBeGreaterThanOrEqual(7)
    const roster = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state
    expect(roster.entities.length).toBeLessThanOrEqual(4)
  }))
  it.effect('collects pearls without attacking a blaze', () => Effect.gen(function* () {
    const { world, stores } = yield* setup([['stone_sword', 1], ['ender_pearl', 9]])
    const blaze = yield* spawn(world, 'blaze', 5.5, 3.5)
    for (const [x, z] of [[2, 4], [8, 4], [2, 7], [8, 7], [3, 9], [7, 9], [1, 2], [5, 2], [9, 2], [1, 5], [5, 9], [9, 5]] as const) yield* spawn(world, 'enderman', x + 0.5, z + 0.5)
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('ender-pearls'), end: GoalStageId('ender-pearls') }, RandomSeed(1))
    const roster = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state
    expect(roster.entities.some((entity) => entity.id === blaze.id)).toBe(true)
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    const storage = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state
    expect(inventoryGoals(storage).enderPearls).toBeGreaterThanOrEqual(13)
  }))
  it.effect('finds a fortress and crafts blaze powder', () => Effect.gen(function* () {
    const { world, stores } = yield* setup([['blaze_rod', 1]])
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    for (const end of ['nether-fortress', 'blaze-powder']) {
      const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId(end), end: GoalStageId(end) }, RandomSeed(1))
      expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    }
    const storage = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state
    expect(inventoryGoals(storage).blazePowder).toBe(2)
  }))
})
