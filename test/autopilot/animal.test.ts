import { describe, expect, it } from '@effect/vitest'
import { EntityHealthPoints, RandomSeed, blockIdOf, type BlockId } from '@nerima-games/mc-kernel'
import { EntityKind, HOTBAR_SIZE, HOTBAR_START, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option } from 'effect'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { executeHeadless, makeExecutorState } from '../../apps/progression-bot/headless-executor.js'
import { hostileMobSnapshot, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'
import { expectToMoveOnlyAfterPrey, recordDecisions } from '../support/recorded-decisions.js'

/** A floor long enough for an animal to be knocked along it by every bare-handed blow it takes. */
const runway = (stone: BlockId): ReadonlyArray<readonly [string, BlockId]> => Array.from({ length: 7 }, (_, index) => [`2,63,${4 - index}`, stone])

/** Leave a free cell beside the player: the cow fills the only other cells in reach. */
const openAlcove = (blocks: Map<string, BlockId>, stone: BlockId) => {
  blocks.set('3,63,4', stone)
  for (const y of [64, 65]) {
    blocks.delete(`3,${y},4`)
    for (const x of [0, 4]) blocks.set(`${x},${y},4`, stone)
  }
}

describe('animal actions', () => {
  it.effect('obtains meat from an animal in the initial world', () => Effect.gen(function* () {
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map(runway(stone)), loaded: ['0,0', '0,-1'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    const cow = yield* world.entities.spawn({ kind: EntityKind('cow'), feetPosition: position(2.5, 64, 3.3), healthPoints: EntityHealthPoints(10), behaviour: hostileMobSnapshot(undefined) })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
    const { steps, decide } = recordDecisions()
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('raw-meat'), end: GoalStageId('raw-meat') }, RandomSeed(42), undefined, { decide })
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    expectToMoveOnlyAfterPrey(steps)
    const roster = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    expect(roster.state.entities.some((entity) => entity.id === cow.id)).toBe(false)
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(storage.state.inventory.slots.some((slot) => slot?.item === 'beef')).toBe(true)
  }))
  it.effect('cooks meat obtained from an animal using the furnace', () => Effect.gen(function* () {
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const furnace = Option.getOrThrow(blockIdOf('furnace'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([...runway(stone), ['3,64,3', furnace]]), loaded: ['0,0', '0,-1'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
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
    openAlcove(blocks, stone)
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    const cow = yield* world.entities.spawn({ kind: EntityKind('cow'), feetPosition: position(2.5, 64, 3.3), healthPoints: EntityHealthPoints(10), behaviour: hostileMobSnapshot(undefined) })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
    const { steps, decide } = recordDecisions()
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('cook-meat') }, RandomSeed(42), undefined, { decide })
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    expectToMoveOnlyAfterPrey(steps)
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
    openAlcove(blocks, stone)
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
    const swordSlot = storage.state.inventory.slots.findIndex((slot) => slot?.item === 'stone_sword')
    expect(swordSlot).toBeGreaterThanOrEqual(HOTBAR_START)
    expect(swordSlot).toBeLessThan(HOTBAR_START + HOTBAR_SIZE)
    const swordDurability = storage.state.inventoryDurability[swordSlot]
    expect(swordDurability).toBeTruthy()
    expect(swordDurability?.current).toBeLessThan(swordDurability?.max ?? 0)
    expect(swordDurability?.current).toBeGreaterThanOrEqual((swordDurability?.max ?? 0) - 3)
    expect((yield* runtime.observe).furnaces).toHaveLength(1)
    expect((yield* runtime.state.survivalHunger.snapshot).vitals.hungerPoints).toBe(20)
  }))
  it.effect('does not treat a visible hostile as an animal', () => Effect.gen(function* () {
    const stone = Option.getOrThrow(blockIdOf('stone'))
    for (const kind of ['zombie', 'cow'] as const) {
      const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['2,63,4', stone], ['2,63,3', stone]]), loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
      yield* world.entities.spawn({ kind: EntityKind(kind), feetPosition: position(2.5, 64, 3.3), healthPoints: EntityHealthPoints(10), behaviour: hostileMobSnapshot(undefined) })
      const stores = { forDimension: () => world.chunkStore }
      const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
      const decision = yield* runProgressionBot(runtime, stores, { start: GoalStageId('animal'), end: GoalStageId('animal') }, RandomSeed(42))
      expect(decision).toMatchObject(kind === 'zombie' ? { _tag: 'GaveUp', reason: 'NoVisibleAnimal' } : { _tag: 'Finished' })
    }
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
  it.effect('rejects an attack when the selected slot is empty', () => Effect.gen(function* () {
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['2,63,4', stone], ['2,63,3', stone]]), loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    const cow = yield* world.entities.spawn({ kind: EntityKind('cow'), feetPosition: position(2.5, 64, 3.3), healthPoints: EntityHealthPoints(10), behaviour: hostileMobSnapshot(undefined) })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
    const state = makeExecutorState()
    state.select({ _tag: 'Inventory', slotIndex: HOTBAR_START })
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Attack', target: cow.id }, state)).toEqual({ _tag: 'Failed', reason: 'Unavailable' })
    const roster = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    expect(roster.state.entities.find((entity) => entity.id === cow.id)?.healthPoints).toBe(10)
  }))
})
