import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, EntityId, RandomSeed, WorldPositionSchema, blockIdOf, blockPosition } from '@nerima-games/mc-kernel'
import { EntityKind, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option, Schema } from 'effect'
import { makeBotSession, runProgressionBot } from '../../apps/progression-bot/main.js'
import { inventoryGoals } from '../../src/stages/goal-observation.js'
import { decideAutopilot, startAutopilot } from '../../src/autopilot/decide.js'
import { observeForAutopilot } from '../../src/autopilot/observation.js'
import { PlayerServiceSnapshotSchema } from '@nerima-games/mc-sim'
import { GAMEPLAY_PLAYER_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'

describe('progression bot', () => {
  it.effect('refreshes distant blocks after a successful break', () => Effect.gen(function* () {
    const log = Option.getOrThrow(blockIdOf('oak_log'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const target = blockPosition(BlockAxis(2), BlockAxis(65), BlockAxis(2))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,65,2', log], ['2,63,4', stone]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
    const observations: Array<{ hasLog: boolean; tick: number; x: number; z: number; outcome: string | undefined }> = []
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('logs') }, RandomSeed(42), undefined, {
      distant: true,
      decide: (memory, seen, outcome) => {
        observations.push({
          hasLog: seen.distant?.blocks.some(({ position: observed }) => observed.x === target.x && observed.y === target.y && observed.z === target.z) ?? false,
          tick: seen.tick,
          x: seen.pose.feetPosition.x,
          z: seen.pose.feetPosition.z,
          outcome: outcome?._tag,
        })
        return outcome === undefined
          ? { _tag: 'Continue', memory, intent: { _tag: 'Break', target } }
          : { _tag: 'Finished', memory }
      },
    })
    expect(result._tag).toBe('Finished')
    expect(observations.map(({ hasLog, outcome }) => ({ hasLog, outcome }))).toEqual([
      { hasLog: true, outcome: undefined }, { hasLog: false, outcome: 'Completed' },
    ])
    const [before, after] = observations
    if (before === undefined || after === undefined) throw new Error('expected two observations')
    expect(after.tick - before.tick).toBeLessThan(200)
    expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeLessThan(8)
    expect(yield* world.chunkStore.getBlock(target)).toMatchObject({ _tag: 'Block', block: 0 })
  }))

  it.effect('retains distant blocks after a failed break', () => Effect.gen(function* () {
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,63,4', stone]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
    const session = makeBotSession()
    let initial: typeof session.distant
    let lastOutcome: string | undefined
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('logs') }, RandomSeed(42), undefined, {
      distant: true,
      session,
      decide: (memory, _seen, outcome) => {
        if (outcome === undefined) {
          initial = session.distant
          return { _tag: 'Continue', memory, intent: { _tag: 'Break', target: blockPosition(BlockAxis(100), BlockAxis(65), BlockAxis(100)) } }
        }
        lastOutcome = outcome._tag
        return { _tag: 'Finished', memory }
      },
    })
    expect(result._tag).toBe('Finished')
    expect(lastOutcome).toBe('Failed')
    expect(initial).toBeDefined()
    expect(session.distant).toBe(initial)
  }))

  it.effect('observes and mines three logs without item grants or position replacement', () => Effect.gen(function* () {
    const log = Option.getOrThrow(blockIdOf('oak_log'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,65,2', log], ['2,65,1', log], ['2,65,0', log], ['2,63,4', stone]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
    const start = (yield* runtime.observe).pose.feetPosition
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('logs') }, RandomSeed(42))
    expect(result._tag).toBe('Finished')
    expect((yield* runtime.observe).pose.feetPosition).toEqual(start)
    for (const z of [2, 1, 0]) expect(yield* world.chunkStore.getBlock(blockPosition(BlockAxis(2), BlockAxis(65), BlockAxis(z)))).toMatchObject({ _tag: 'Block', block: 0 })
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(storage.state.inventory.slots.filter((slot) => slot?.item === 'oak_log').reduce((sum, slot) => sum + (slot?.count ?? 0), 0)).toBe(3)
    expect(inventoryGoals(storage.state)).toMatchObject({ logs: 3, planks: 0 })
    expect(inventoryGoals(storage.state).animalSeen).toBeUndefined()
  }))
  it.effect('maps a stone sword to the stoneSword signal', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>()
    yield* world.inventory.add('stone_sword', 1)
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(inventoryGoals(storage.state)).toMatchObject({ stoneSword: 1, stonePickaxe: 0, furnace: 0 })
  }))

  it.effect('crafts a table from logs mined from the initial world', () => Effect.gen(function* () {
    const log = Option.getOrThrow(blockIdOf('oak_log'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['2,65,2', log], ['2,65,1', log], ['2,65,0', log], ['2,63,4', stone]]), loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
    const start = (yield* runtime.observe).pose.feetPosition
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('crafting-table') }, RandomSeed(42))
    expect(result._tag).toBe('Finished')
    expect((yield* runtime.observe).pose.feetPosition).toEqual(start)
    for (const z of [2, 1, 0]) expect(yield* world.chunkStore.getBlock(blockPosition(BlockAxis(2), BlockAxis(65), BlockAxis(z)))).toMatchObject({ _tag: 'Block', block: 0 })
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(storage.state.inventory.slots.some((slot) => slot?.item === 'crafting_table')).toBe(true)
  }))

  it.effect('crafts a wooden pickaxe from the initial world', () => Effect.gen(function* () {
    const log = Option.getOrThrow(blockIdOf('oak_log'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const table = Option.getOrThrow(blockIdOf('crafting_table'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['2,65,2', log], ['2,65,1', log], ['2,65,0', log], ['2,63,2', stone], ['2,63,4', stone]]), loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
    const start = (yield* runtime.observe).pose.feetPosition
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('wooden-pickaxe') }, RandomSeed(42))
    expect(result._tag).toBe('Finished')
    expect((yield* runtime.observe).pose.feetPosition).toEqual(start)
    expect(yield* world.chunkStore.getBlock(blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(2)))).toMatchObject({ _tag: 'Block', block: table })
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(storage.state.inventory.slots.some((slot) => slot?.item === 'wooden_pickaxe')).toBe(true)
  }))

  it.effect('mines cobblestone with a pickaxe crafted from the initial world', () => Effect.gen(function* () {
    const log = Option.getOrThrow(blockIdOf('oak_log'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['2,65,2', log], ['2,65,1', log], ['2,65,0', log], ['2,63,2', stone], ['2,63,4', stone], ['1,65,3', stone], ['3,65,3', stone], ['3,65,4', stone]]), loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
    const start = (yield* runtime.observe).pose.feetPosition
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('cobblestone') }, RandomSeed(42))
    expect(result._tag).toBe('Finished')
    expect((yield* runtime.observe).pose.feetPosition).toEqual(start)
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(storage.state.inventory.slots.filter((slot) => slot?.item === 'cobblestone').reduce((sum, slot) => sum + (slot?.count ?? 0), 0)).toBe(3)
    for (const [x, z] of [[1, 3], [3, 3], [3, 4]] as const) expect(yield* world.chunkStore.getBlock(blockPosition(BlockAxis(x), BlockAxis(65), BlockAxis(z)))).toMatchObject({ _tag: 'Block', block: 0 })
  }))

  it.effect('crafts a stone pickaxe from the initial world', () => Effect.gen(function* () {
    const log = Option.getOrThrow(blockIdOf('oak_log'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map([['2,65,2', log], ['2,65,1', log], ['2,65,0', log], ['2,63,2', stone], ['2,63,4', stone], ['1,65,3', stone], ['3,65,3', stone], ['3,65,4', stone]]), loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
    const start = (yield* runtime.observe).pose.feetPosition
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('stone-pickaxe') }, RandomSeed(42))
    expect(result._tag).toBe('Finished')
    expect((yield* runtime.observe).pose.feetPosition).toEqual(start)
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(storage.state.inventory.slots.some((slot) => slot?.item === 'stone_pickaxe')).toBe(true)
    for (const [x, z] of [[1, 3], [3, 3], [3, 4]] as const) expect(yield* world.chunkStore.getBlock(blockPosition(BlockAxis(x), BlockAxis(65), BlockAxis(z)))).toMatchObject({ _tag: 'Block', block: 0 })
  }))

  it.effect('crafts stone tools and a furnace from the initial world', () => Effect.gen(function* () {
    const log = Option.getOrThrow(blockIdOf('oak_log'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const stoneCells = [1, 3].flatMap((x) => [3, 4, 5].flatMap((z) => [64, 65].map((y) => [x, y, z] as const))).concat([[2, 64, 5], [2, 65, 5]])
    const blocks = new Map<string, typeof stone>([['2,65,2', log], ['2,65,1', log], ['2,65,0', log], ['2,63,2', stone], ['2,63,4', stone]])
    for (const [x, y, z] of stoneCells) blocks.set(`${x},${y},${z}`, stone)
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
    const start = (yield* runtime.observe).pose.feetPosition
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: GoalStageId('furnace') }, RandomSeed(42))
    expect(result._tag).toBe('Finished')
    expect((yield* runtime.observe).pose.feetPosition).toEqual(start)
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    for (const item of ['stone_pickaxe', 'stone_sword', 'furnace']) expect(storage.state.inventory.slots.some((slot) => slot?.item === item)).toBe(true)
    const remaining = yield* Effect.forEach(stoneCells, ([x, y, z]) => world.chunkStore.getBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))))
    expect(remaining.filter((block) => block._tag === 'Block' && block.block === 0)).toHaveLength(13)
  }))

  it.effect('takes feet a rounding error below the ground as standing on it', () => Effect.gen(function* () {
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,63,4', stone]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const { pose } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const frame = yield* runtime.observe
    const vitals = (yield* runtime.state.survivalHunger.snapshot).vitals
    const heightSeen = (y: number) => Effect.map(observeForAutopilot({
      tick: frame.tick, pose: { ...pose, feetPosition: Schema.decodeUnknownSync(WorldPositionSchema)({ ...pose.feetPosition, y }) }, storage: storage.state, vitals, time: frame.time, goals: {}, entities: [], getBlock: world.chunkStore.getBlock,
    }), (observation) => observation.pose.feetPosition.y)
    expect(yield* heightSeen(63.99999999999999)).toBe(64)
    expect(yield* heightSeen(64)).toBe(64)
    expect(yield* heightSeen(63.99)).toBe(63.99)
  }))

  it.effect('does not observe a log hidden behind a wall and retains action failure', () => Effect.gen(function* () {
    const log = Option.getOrThrow(blockIdOf('oak_log'))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,65,1', log], ['2,65,2', stone], ['2,63,4', stone]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const frame = yield* runtime.observe
    const vitals = (yield* runtime.state.survivalHunger.snapshot).vitals
    const observation = yield* observeForAutopilot({ tick: frame.tick, pose: player.state.pose, storage: storage.state, vitals, time: frame.time, goals: {}, entities: [], getBlock: world.chunkStore.getBlock })
    expect(observation.blocks.some((block) => block.block === log)).toBe(false)
    const entity = (id: string, x: number, z: number, dimension: 'overworld' | 'nether', y = 65) => ({ id: EntityId(id), kind: EntityKind('cow'), position: Schema.decodeUnknownSync(WorldPositionSchema)({ x, y, z, dimension }) })
    const entities = [entity('visible', 3, 4, 'overworld'), entity('hidden', 2.5, 1, 'overworld'), entity('far', 15, 4, 'overworld'), entity('other', 3, 4, 'nether'), entity('near-boundary', 7.4, 4.5, 'overworld', 65.62), entity('outside-boundary', 7.6, 4.5, 'overworld', 65.62)]
    const withEntities = yield* observeForAutopilot({ tick: frame.tick, pose: player.state.pose, storage: storage.state, vitals, time: frame.time, goals: {}, entities, getBlock: world.chunkStore.getBlock })
    expect(withEntities.entities.map((item) => item.id)).toEqual([EntityId('visible'), EntityId('near-boundary')])
    expect(withEntities.entities.map((item) => item.kind)).toEqual([EntityKind('cow'), EntityKind('cow')])
    const memory = startAutopilot({ start: GoalStageId('logs'), end: GoalStageId('logs') }, RandomSeed(42))
    const prey = entity('same', 3, 4, 'overworld')
    const hostile = { ...prey, kind: EntityKind('zombie') }
    const hunting = startAutopilot({ start: GoalStageId('raw-meat'), end: GoalStageId('raw-meat') }, RandomSeed(42))
    expect(decideAutopilot(hunting, { ...observation, entities: [hostile] }, undefined)).toMatchObject({ _tag: 'GaveUp' })
    expect(decideAutopilot(hunting, { ...observation, entities: [hostile, prey] }, undefined)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Attack', target: prey.id } })
    const cause = { kind: 'original failure' }
    expect(decideAutopilot(memory, observation, { _tag: 'Failed', reason: 'Blocked', cause })).toMatchObject({ _tag: 'GaveUp', reason: 'ActionFailed', outcome: { _tag: 'Failed', reason: 'Blocked', cause } })
    expect(decideAutopilot(memory, observation, undefined)).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleLog' })
    const near = blockPosition(BlockAxis(2), BlockAxis(65), BlockAxis(3))
    const far = blockPosition(BlockAxis(2), BlockAxis(65), BlockAxis(0))
    expect(decideAutopilot(memory, { ...observation, blocks: [{ position: far, block: log }, { position: near, block: log }] }, undefined)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Break', target: near } })
    const unsupported = startAutopilot({ start: GoalStageId('planks'), end: GoalStageId('planks') }, RandomSeed(42))
    expect(decideAutopilot(unsupported, observation, undefined)).toMatchObject({ _tag: 'GaveUp', reason: 'UnsupportedObjective' })
  }))
})
