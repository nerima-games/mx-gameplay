import { describe, expect, it } from '@effect/vitest'
import { EntityHealthPoints, RandomSeed, blockIdOf } from '@nerima-games/mc-kernel'
import { EntityKind, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option } from 'effect'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { executeHeadless, makeExecutorState } from '../../apps/progression-bot/headless-executor.js'
import { hostileMobSnapshot, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'

describe('animal actions', () => {
  it.effect('obtains meat from an animal in the initial world', () => Effect.gen(function* () {
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['2,63,4', stone], ['2,63,3', stone]]), loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    const cow = yield* world.entities.spawn({ kind: EntityKind('cow'), feetPosition: position(2.5, 64, 3.3), healthPoints: EntityHealthPoints(10), behaviour: hostileMobSnapshot(undefined) })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
    const start = (yield* runtime.observe).pose.feetPosition
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('raw-meat'), end: GoalStageId('raw-meat') }, RandomSeed(42))
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    expect((yield* runtime.observe).pose.feetPosition).toEqual(start)
    const roster = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    expect(roster.state.entities.some((entity) => entity.id === cow.id)).toBe(false)
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(storage.state.inventory.slots.some((slot) => slot?.item === 'beef')).toBe(true)
  }))
  it.effect('cooks meat obtained from an animal using the furnace', () => Effect.gen(function* () {
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const furnace = Option.getOrThrow(blockIdOf('furnace'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['2,63,4', stone], ['2,63,3', stone], ['3,64,3', furnace]]), loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    yield* world.inventory.add('coal', 1)
    yield* world.entities.spawn({ kind: EntityKind('cow'), feetPosition: position(2.5, 64, 3.3), healthPoints: EntityHealthPoints(10), behaviour: hostileMobSnapshot(undefined) })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('cook-meat'), end: GoalStageId('cook-meat') }, RandomSeed(42))
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(storage.state.inventory.slots.some((slot) => slot?.item === 'cooked_beef')).toBe(true)
    expect(storage.state.inventory.slots.some((slot) => slot?.item === 'coal')).toBe(false)
  }))
  it.effect('crafts and places a furnace and cooks meat from the initial world', () => Effect.gen(function* () {
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const log = Option.getOrThrow(blockIdOf('oak_log'))
    const blocks = new Map<string, typeof stone>([['2,65,2', log], ['2,65,1', log], ['2,65,0', log], ['2,63,2', stone], ['2,63,4', stone], ['2,63,3', stone], ['1,63,2', stone]])
    for (const x of [1, 3]) for (const z of [3, 4, 5]) for (const y of [64, 65]) blocks.set(`${x},${y},${z}`, stone)
    for (const y of [64, 65]) blocks.set(`2,${y},5`, stone)
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    const cow = yield* world.entities.spawn({ kind: EntityKind('cow'), feetPosition: position(2.5, 64, 3.3), healthPoints: EntityHealthPoints(10), behaviour: hostileMobSnapshot(undefined) })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
    const start = (yield* runtime.observe).pose.feetPosition
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('cook-meat') }, RandomSeed(42))
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    expect((yield* runtime.observe).pose.feetPosition).toEqual(start)
    const roster = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    expect(roster.state.entities.some((entity) => entity.id === cow.id)).toBe(false)
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(storage.state.inventory.slots.some((slot) => slot?.item === 'cooked_beef')).toBe(true)
    expect((yield* runtime.observe).furnaces).toHaveLength(1)
  }))
  it.effect('prepares and eats cooked meat from the initial world', () => Effect.gen(function* () {
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const log = Option.getOrThrow(blockIdOf('oak_log'))
    const blocks = new Map<string, typeof stone>([['2,65,2', log], ['2,65,1', log], ['2,65,0', log], ['2,63,2', stone], ['2,63,4', stone], ['2,63,3', stone], ['1,63,2', stone], ['2,63,5', stone], ['3,63,4', stone], ['1,63,4', stone]])
    for (const x of [1, 3]) for (const z of [3, 4, 5]) for (const y of [64, 65]) blocks.set(`${x},${y},${z}`, stone)
    for (const y of [64, 65]) blocks.set(`2,${y},5`, stone)
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    const cow = yield* world.entities.spawn({ kind: EntityKind('cow'), feetPosition: position(2.5, 64, 3.3), healthPoints: EntityHealthPoints(10), behaviour: hostileMobSnapshot(undefined) })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('eat-meat') }, RandomSeed(42))
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    const roster = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    expect(roster.state.entities.some((entity) => entity.id === cow.id)).toBe(false)
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(storage.state.inventory.slots.some((slot) => slot?.item === 'cooked_beef')).toBe(false)
    expect((yield* runtime.observe).furnaces).toHaveLength(1)
    expect((yield* runtime.state.survivalHunger.snapshot).vitals.hungerPoints).toBe(20)
  }))
  it.effect('attacks with a sword selected from inventory', () => Effect.gen(function* () {
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['2,63,4', stone], ['2,63,3', stone]]), loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    yield* world.inventory.add('stone_sword', 1)
    const cow = yield* world.entities.spawn({ kind: EntityKind('cow'), feetPosition: position(2.5, 64, 3.3), healthPoints: EntityHealthPoints(10), behaviour: hostileMobSnapshot(undefined) })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
    const state = makeExecutorState()
    const selected = yield* executeHeadless(runtime, stores, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: 0 } }, state)
    expect(selected).toMatchObject({ _tag: 'Completed' })
    const attack = yield* executeHeadless(runtime, stores, { _tag: 'Attack', target: cow.id }, state)
    expect(attack, JSON.stringify(attack)).toEqual({ _tag: 'Completed' })
    const roster = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    expect(roster.state.entities.find((entity) => entity.id === cow.id)?.healthPoints).toBeLessThan(10)
  }))
})
