import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, RandomSeed, StackCount, blockIdOf, blockPosition, blockTypeOfId, type BlockId, type ItemType } from '@nerima-games/mc-kernel'
import { itemStack, PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { executeHeadless, makeExecutorState } from '../../apps/progression-bot/headless-executor.js'
import { inventoryGoals } from '../../src/stages/goal-observation.js'
import { decideAutopilot, startAutopilot } from '../../src/autopilot/decide.js'
import { observeForAutopilot } from '../../src/autopilot/observation.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'
import { emptySlots } from '../support/inventory-service-double.js'

type BlockName = Parameters<typeof blockIdOf>[0]
const id = (name: BlockName) => Option.getOrThrow(blockIdOf(name))
const cell = (x: number, y: number, z: number) => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))

describe('portal progression', () => {
  it.effect('smelts iron, crafts a lighter, builds and enters a portal', () => Effect.gen(function* () {
    const blocks = new Map<string, BlockId>()
    for (let x = 0; x <= 8; x += 1) for (let z = 0; z <= 9; z += 1) for (const y of [62, 63]) blocks.set(`${x},${y},${z}`, id('stone'))
    for (let x = 0; x <= 5; x += 1) for (let y = 63; y <= 68; y += 1) blocks.set(`${x},${y},3`, id('stone'))
    blocks.set('5,64,6', id('gravel'))
    blocks.set('1,64,7', id('iron_ore'))
    blocks.set('3,64,7', id('furnace'))
    const slots = [...emptySlots()]
    const items: ReadonlyArray<readonly [ItemType, number]> = [['obsidian', 10], ['diamond_pickaxe', 1], ['iron_pickaxe', 1], ['stone_sword', 1], ['bucket', 1], ['coal', 1]]
    items.forEach(([item, count], index) => { slots[index] = Result.getOrThrow(itemStack(item, StackCount(count))) })
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, inventory: slots, spawnPose: { feetPosition: position(2.5, 64, 6.5), yawRadians: 0, pitchRadians: 0 } })
    const netherBlocks = new Map<string, BlockId>()
    for (let x = -4; x <= 8; x += 1) for (let z = -4; z <= 8; z += 1) netherBlocks.set(`${x},63,${z}`, id('netherrack'))
    const nether = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: netherBlocks, loaded: ['0,0', '-1,0', '0,-1', '-1,-1'] } })
    const stores = { forDimension: (dimension: string) => dimension === 'nether' ? nether.chunkStore : world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('enter-nether'), end: GoalStageId('enter-nether') }, RandomSeed(1))
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    expect((yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose.feetPosition.dimension).toBe('nether')
    expect(inventoryGoals((yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state).flintAndSteel).toBe(1)
    const read = (x: number, y: number, z: number) => Effect.map(world.chunkStore.getBlock(cell(x, y, z)), (b) => b._tag === 'Block' ? Result.getOrUndefined(blockTypeOfId(b.block)) : undefined)
    expect(yield* read(5, 64, 6)).toBe('air')
    const locations = Array.from({ length: 9 }, (_a, x) => Array.from({ length: 6 }, (_b, z) => Array.from({ length: 5 }, (_c, dy) => [x, 63 + dy, 3 + z] as const)).flat()).flat()
    const resultBlocks = yield* Effect.forEach(locations, ([x, y, z]) => read(x, y, z))
    expect(resultBlocks.filter((b) => b === 'obsidian')).toHaveLength(10)
    expect(resultBlocks.filter((b) => b === 'nether_portal')).toHaveLength(6)
    expect(locations.filter(([, y], index) => y === 63 && resultBlocks[index] === 'obsidian')).toHaveLength(2)
  }))
})

describe('portal executor', () => {
  it.effect('places against a wall and rejects unsupported cells', () => Effect.gen(function* () {
    const blocks = new Map<string, BlockId>()
    for (let x = 0; x <= 8; x += 1) for (let z = 0; z <= 9; z += 1) blocks.set(`${x},63,${z}`, id('stone'))
    for (let x = 0; x <= 5; x += 1) for (let y = 64; y <= 68; y += 1) blocks.set(`${x},${y},3`, id('stone'))
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack('obsidian', StackCount(10)))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, inventory: slots, spawnPose: { feetPosition: position(2.5, 64, 6.5), yawRadians: 0, pitchRadians: 0 } })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(5), stores)
    const state = makeExecutorState()
    yield* executeHeadless(runtime, stores, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: 0 } }, state)
    for (const target of [cell(1, 66, 4), cell(2, 67, 4)]) expect(yield* executeHeadless(runtime, stores, { _tag: 'Place', target }, state)).toEqual({ _tag: 'Completed' })
    const failed = yield* executeHeadless(runtime, stores, { _tag: 'Place', target: cell(7, 67, 7) }, state)
    expect(failed).toEqual({ _tag: 'Failed', reason: 'OutOfReach' })
    const unsupported = yield* world.chunkStore.getBlock(cell(7, 67, 7))
    expect(unsupported).toMatchObject({ _tag: 'Block', block: 0 })
    const frame = yield* runtime.observe
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const vitals = (yield* runtime.state.survivalHunger.snapshot).vitals
    const observation = yield* observeForAutopilot({ tick: frame.tick, pose: player.state.pose, storage: storage.state, vitals, time: frame.time, goals: {}, entities: [], getBlock: world.chunkStore.getBlock })
    const memory = startAutopilot({ start: GoalStageId('portal-frame'), end: GoalStageId('portal-frame') }, RandomSeed(5))
    expect(decideAutopilot(memory, observation, failed)).toMatchObject({ _tag: 'GaveUp', reason: 'ActionFailed', outcome: { _tag: 'Failed', reason: 'OutOfReach' } })
  }))
  it.effect('lights a frame and rejects out-of-reach and occupied cells', () => Effect.gen(function* () {
    const blocks = new Map<string, BlockId>()
    for (let x = 0; x <= 8; x += 1) for (let z = 0; z <= 9; z += 1) blocks.set(`${x},63,${z}`, id('stone'))
    for (const x of [1, 4]) for (let y = 64; y <= 66; y += 1) blocks.set(`${x},${y},4`, id('obsidian'))
    for (const x of [2, 3]) for (const y of [63, 67]) blocks.set(`${x},${y},4`, id('obsidian'))
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack('flint_and_steel', StackCount(1)))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, inventory: slots, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(5), stores)
    const state = makeExecutorState()
    yield* executeHeadless(runtime, stores, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: 0 } }, state)
    expect(yield* executeHeadless(runtime, stores, { _tag: 'UseBlock', target: cell(15, 64, 4) }, state)).toMatchObject({ _tag: 'Failed', reason: 'OutOfReach' })
    expect(yield* executeHeadless(runtime, stores, { _tag: 'UseBlock', target: cell(1, 64, 4) }, state)).toMatchObject({ _tag: 'Failed', reason: 'Blocked', cause: expect.anything() })
    expect(yield* executeHeadless(runtime, stores, { _tag: 'UseBlock', target: cell(3, 65, 4) }, state)).toEqual({ _tag: 'Completed' })
    const frame = yield* runtime.observe
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const vitals = (yield* runtime.state.survivalHunger.snapshot).vitals
    const observation = yield* observeForAutopilot({ tick: frame.tick, pose: player.state.pose, storage: storage.state, vitals, time: frame.time, goals: {}, entities: [], getBlock: world.chunkStore.getBlock })
    const memory = startAutopilot({ start: GoalStageId('enter-nether'), end: GoalStageId('enter-nether') }, RandomSeed(5))
    expect(decideAutopilot(memory, observation, undefined)).toMatchObject({ intent: { _tag: 'Wait', ticks: 20 } })
  }))
})
