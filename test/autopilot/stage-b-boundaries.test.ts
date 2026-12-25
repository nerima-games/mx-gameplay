import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, EntityId, RandomSeed, StackCount, WorldPositionSchema, blockIdOf, blockPosition, type ItemType } from '@nerima-games/mc-kernel'
import { EntityKind, PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, itemStack, storageFromInventory } from '@nerima-games/mc-sim'
import { Effect, Option, Result, Schema } from 'effect'
import { decideAutopilot, startAutopilot } from '../../src/autopilot/decide.js'
import { observeForAutopilot, type AutopilotObservation } from '../../src/autopilot/observation.js'
import { decideGroupB } from '../../src/autopilot/stages/b.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { emptySlots } from '../support/inventory-service-double.js'
import { position } from '../support/coordinate-fixtures.js'

const DAY = 24000

describe('group B decisions at observation boundaries', () => {
  it.effect('reports each missing resource and keeps the objective it was asked for', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), { forDimension: () => world.chunkStore })
    const frame = yield* runtime.observe
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const vitals = (yield* runtime.state.survivalHunger.snapshot).vitals
    const base = yield* observeForAutopilot({ tick: frame.tick, pose: player.state.pose, storage: storage.state, vitals, time: frame.time, goals: {}, entities: [], getBlock: world.chunkStore.getBlock })
    const memory = (end: string) => startAutopilot({ start: GoalStageId('logs'), end: GoalStageId(end) }, RandomSeed(1))
    const observation = (items: ReadonlyArray<ItemType>, blocks: AutopilotObservation['blocks'] = [], ticks = 7200): AutopilotObservation => {
      const slots = [...emptySlots()]
      items.forEach((item, index) => { slots[index] = Result.getOrThrow(itemStack(item, StackCount(1))) })
      return { ...base, storage: storageFromInventory({ slots }), blocks, time: { ticks, dayLengthTicks: DAY } }
    }
    const block = (name: 'stone' | 'oak_log' | 'coal_ore' | 'bed' | 'crafting_table', x: number, y: number, z: number) => ({ position: blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)), block: Option.getOrThrow(blockIdOf(name)) })
    const selected = { _tag: 'Inventory' as const, slotIndex: 0 }
    const wool = ['wool', 'wool', 'wool'] as const
    const stocked = ['torch', ...wool] as const

    expect(decideGroupB(memory('torch'), observation(['torch']))).toMatchObject({ _tag: 'Finished' })
    expect(decideGroupB(memory('torch'), observation(['coal', 'oak_planks', 'oak_planks']))).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Craft', grid: { height: 2 } } })
    expect(decideGroupB(memory('torch'), observation(['coal', 'oak_log']))).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Craft', grid: { height: 1 } } })
    expect(decideGroupB(memory('torch'), observation(['coal']))).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleLog' })
    expect(decideGroupB(memory('torch'), observation(['coal', 'stick']))).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Craft', grid: { height: 2 } } })
    expect(decideGroupB(memory('torch'), observation(['wooden_pickaxe']))).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Select', location: { slotIndex: 0 } } })
    expect(decideGroupB({ ...memory('torch'), selected }, observation(['wooden_pickaxe']))).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleOre' })
    const ore = block('coal_ore', 3, 64, 3)
    expect(decideGroupB({ ...memory('torch'), selected }, observation(['wooden_pickaxe'], [ore]))).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Break', target: ore.position } })
    expect(decideGroupB({ ...memory('torch'), selected }, observation(['wooden_pickaxe'], [block('coal_ore', 5, 64, 1), ore]))).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Break', target: ore.position } })

    expect(decideGroupB(memory('shelter-or-bed'), observation(['bed']))).toMatchObject({ _tag: 'Finished' })
    expect(decideGroupB(memory('shelter-or-bed'), observation([], [block('bed', 3, 64, 3)]))).toMatchObject({ _tag: 'Finished' })
    const noTorch = decideGroupB(memory('shelter-or-bed'), observation([]))
    expect(noTorch).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleLog' })
    expect(noTorch.memory.objective.end).toBe('shelter-or-bed')
    expect(decideGroupB(memory('shelter-or-bed'), observation(['torch']))).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleAnimal' })
    expect(decideGroupB(memory('shelter-or-bed'), observation([...stocked, 'oak_planks', 'oak_planks']))).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleLog' })
    expect(decideGroupB(memory('shelter-or-bed'), observation([...stocked, 'oak_planks', 'oak_planks', 'oak_planks']))).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleLog' })
    const withTable = [...stocked, 'oak_planks', 'oak_planks', 'oak_planks', 'crafting_table'] as const
    expect(decideGroupB(memory('shelter-or-bed'), observation(withTable))).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Select', location: { slotIndex: 7 } } })
    expect(decideGroupB({ ...memory('shelter-or-bed'), selected: { _tag: 'Inventory', slotIndex: 7 } }, observation(withTable))).toMatchObject({ _tag: 'GaveUp', reason: 'NoPlacementSpace' })
    expect(decideGroupB(memory('shelter-or-bed'), observation([...stocked, 'oak_planks', 'oak_planks', 'oak_planks', 'oak_planks']))).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Craft', grid: { width: 2 } } })
    expect(decideGroupB(memory('shelter-or-bed'), observation([...stocked, 'oak_planks', 'oak_planks', 'oak_planks'], [block('crafting_table', 3, 64, 3)]))).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Craft', grid: { width: 3, height: 2 }, station: { x: 3, y: 64, z: 3 } } })

    const bed = block('bed', 3, 64, 3)
    expect(decideGroupB(memory('morning'), observation([], [], 30000))).toMatchObject({ _tag: 'Finished' })
    expect(decideGroupB({ ...memory('morning'), nightSeen: true }, observation([], [bed], 6000))).toMatchObject({ _tag: 'Finished' })
    expect(decideGroupB(memory('morning'), observation([]))).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleLog', memory: { objective: { end: 'morning' } } })
    expect(decideGroupB(memory('morning'), observation(['bed']))).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Select' } })
    expect(decideGroupB({ ...memory('morning'), selected }, observation(['bed']))).toMatchObject({ _tag: 'GaveUp', reason: 'NoPlacementSpace' })
    const floor = [block('stone', 2, 63, 4), block('stone', 3, 63, 4), block('stone', 3, 64, 4), block('stone', 1, 63, 4)]
    expect(decideGroupB({ ...memory('morning'), selected }, observation(['bed'], floor))).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Place', target: { x: 1, y: 64, z: 4 } } })
    expect(decideGroupB(memory('morning'), observation([], [bed]))).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Wait', ticks: 200 } })
    expect(decideGroupB(memory('morning'), observation([], [bed], 17900))).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Wait', ticks: 101 } })
    expect(decideGroupB(memory('morning'), observation([], [bed], 18001))).toMatchObject({ _tag: 'Continue', intent: { _tag: 'UseBlock', target: bed.position }, memory: { nightSeen: true } })
    expect(decideGroupB(memory('morning'), observation([], [bed], 29999))).toMatchObject({ _tag: 'Continue', intent: { _tag: 'UseBlock' } })

    const sheep = (id: string, x: number, z: number) => ({ id: EntityId(id), kind: EntityKind('sheep'), position: Schema.decodeUnknownSync(WorldPositionSchema)({ x, y: 64, z, dimension: 'overworld' }) })
    const flock = { ...observation([...stocked.slice(0, 1), 'stone_sword', 'stone_sword', 'wooden_sword']), entities: [sheep('far', 2.5, 0.5), sheep('near', 2.5, 3.5)] }
    expect(decideGroupB(memory('shelter-or-bed'), flock)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Select', location: { slotIndex: 1 } } })
    expect(decideGroupB({ ...memory('shelter-or-bed'), selected: { _tag: 'Inventory', slotIndex: 1 } }, flock)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Attack', target: 'near' } })
    expect(decideGroupB({ ...memory('shelter-or-bed'), selected: { _tag: 'Inventory', slotIndex: 2 } }, flock)).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Attack', target: 'near' } })
    expect(decideGroupB(memory('shelter-or-bed'), { ...flock, entities: [sheep('far', 2.5, 0.5)] })).toMatchObject({ _tag: 'Continue', intent: { _tag: 'Walk', destination: { x: 2.5, y: 64, z: 1.25 } } })

    expect(decideAutopilot(startAutopilot({ start: GoalStageId('torch'), end: GoalStageId('torch') }, RandomSeed(1)), observation(['torch']), undefined)).toMatchObject({ _tag: 'Finished' })
    expect(decideAutopilot(startAutopilot({ start: GoalStageId('planks'), end: GoalStageId('torch') }, RandomSeed(1)), observation(['torch']), undefined)).toMatchObject({ _tag: 'GaveUp', reason: 'UnsupportedObjective' })
  }))
})
