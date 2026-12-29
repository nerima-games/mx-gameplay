import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, EntityId, RandomSeed, SimulationTick, StackCount, WorldPositionSchema, blockIdOf, blockPosition, type ItemType } from '@nerima-games/mc-kernel'
import { EntityKind, PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, itemStack, storageFromInventory } from '@nerima-games/mc-sim'
import { Effect, Option, Result, Schema } from 'effect'
import { startAutopilot, type AutopilotMemory } from '../../src/autopilot/decide.js'
import { observeForAutopilot, type AutopilotObservation } from '../../src/autopilot/observation.js'
import { betterWeapon } from '../../src/autopilot/stages/a.js'
import { decideGroupB } from '../../src/autopilot/stages/b.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { emptySlots } from '../support/inventory-service-double.js'
import { position } from '../support/coordinate-fixtures.js'

type BlockName = 'iron_ore' | 'diamond_ore' | 'furnace' | 'lava' | 'water' | 'obsidian' | 'stone' | 'crafting_table'
type Stock = ReadonlyArray<readonly [string, number]>

const setup = Effect.gen(function* () {
  const world = yield* makeInMemoryWorld<MobBehaviour>({ spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), { forDimension: () => world.chunkStore })
  const frame = yield* runtime.observe
  const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
  const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
  const vitals = (yield* runtime.state.survivalHunger.snapshot).vitals
  return yield* observeForAutopilot({ tick: frame.tick, pose: player.state.pose, storage: storage.state, vitals, time: frame.time, goals: {}, entities: [], getBlock: world.chunkStore.getBlock })
})

const block = (name: BlockName, x: number, y: number, z: number) => ({ position: blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)), block: Option.getOrThrow(blockIdOf(name)) })

describe('group B ore stages at observation boundaries', () => {
  it.effect('decides each step of the iron, diamond and obsidian chains', () => Effect.gen(function* () {
    const base = yield* setup
    const memory = (end: string, extra: Partial<AutopilotMemory> = {}): AutopilotMemory => ({ ...startAutopilot({ start: GoalStageId('logs'), end: GoalStageId(end) }, RandomSeed(1)), ...extra })
    const slotOf = (stock: Stock, item: string) => stock.findIndex(([name]) => name === item)
    const holdingOf = (stock: Stock, item: string): Partial<AutopilotMemory> => ({ selected: { _tag: 'Inventory', slotIndex: slotOf(stock, item) } })
    const observation = (stock: Stock, blocks: AutopilotObservation['blocks'] = [], tick = 0): AutopilotObservation => {
      const slots = [...emptySlots()]
      stock.forEach(([item, count], index) => { slots[index] = Result.getOrThrow(itemStack(item as ItemType, StackCount(count))) })
      return { ...base, tick: SimulationTick(tick), storage: storageFromInventory({ slots }), blocks }
    }
    const furnace = block('furnace', 3, 64, 3)
    const iron = block('iron_ore', 2, 64, 3)

    // The whole load goes in at once, with fuel for the whole load and one wait as long as the load.
    const loaded: Stock = [['raw_iron', 6], ['stone_pickaxe', 1]]
    expect(decideGroupB(memory('bucket'), observation(loaded, [furnace]))).toMatchObject({ _tag: 'Continue', memory: { smeltPhase: 'fuel' }, intent: { _tag: 'Smelt', station: furnace.position, operation: { _tag: 'InsertInput', item: 'raw_iron', count: 6 } } })
    expect(decideGroupB(memory('bucket'), observation([['raw_iron', 8], ['iron_ingot', 2]], [furnace]))).toMatchObject({ intent: { operation: { _tag: 'InsertInput', count: 4 } } })
    expect(decideGroupB(memory('smelt-iron'), observation([['raw_iron', 4]], [furnace]))).toMatchObject({ intent: { operation: { _tag: 'InsertInput', count: 1 } } })
    expect(decideGroupB(memory('bucket', { smeltPhase: 'fuel' }), observation([['coal', 1]], [furnace]))).toMatchObject({ memory: { smeltPhase: 'wait' }, intent: { operation: { _tag: 'InsertFuel', item: 'coal', count: 1 } } })
    expect(decideGroupB(memory('bucket', { smeltPhase: 'fuel' }), observation([['oak_planks', 5]], [furnace]))).toMatchObject({ intent: { operation: { _tag: 'InsertFuel', item: 'oak_planks', count: 5 } } })
    expect(decideGroupB(memory('bucket', { smeltPhase: 'fuel' }), observation([['oak_planks', 4], ['oak_log', 1]], [furnace]))).toMatchObject({ intent: { _tag: 'Craft', grid: { height: 1 } } })
    expect(decideGroupB(memory('bucket', { smeltPhase: 'wait' }), observation([], [furnace]))).toMatchObject({ memory: { smeltPhase: 'collect' }, intent: { _tag: 'Wait', ticks: 1201 } })
    const collected = decideGroupB(memory('bucket', { smeltPhase: 'collect' }), observation([], [furnace]))
    expect(collected).toMatchObject({ intent: { operation: { _tag: 'CollectOutput' } } })
    expect(collected.memory.smeltPhase).toBeUndefined()

    // Iron is mined with the best pickaxe in hand, and diamond never with a stone one.
    const stoneOnly: Stock = [['stone_pickaxe', 1]]
    expect(decideGroupB(memory('iron-ore'), observation(stoneOnly, [iron]))).toMatchObject({ intent: { _tag: 'Select', location: { slotIndex: 0 } } })
    expect(decideGroupB(memory('iron-ore', holdingOf(stoneOnly, 'stone_pickaxe')), observation(stoneOnly, [iron]))).toMatchObject({ intent: { _tag: 'Break', target: iron.position } })
    expect(decideGroupB(memory('iron-ore', holdingOf(stoneOnly, 'stone_pickaxe')), observation(stoneOnly))).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleOre' })
    const diamond = block('diamond_ore', 4, 64, 1)
    expect(decideGroupB(memory('diamonds', holdingOf(stoneOnly, 'stone_pickaxe')), observation(stoneOnly, [diamond]))).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleOre' })
    const tools: Stock = [['stone_pickaxe', 1], ['iron_pickaxe', 1]]
    expect(decideGroupB(memory('diamonds', holdingOf(tools, 'stone_pickaxe')), observation(tools, [diamond]))).toMatchObject({ intent: { _tag: 'Select', location: { slotIndex: 1 } } })
    expect(decideGroupB(memory('diamonds', holdingOf(tools, 'iron_pickaxe')), observation(tools, [diamond]))).toMatchObject({ intent: { _tag: 'Break', target: diamond.position } })
    expect(decideGroupB(memory('diamonds'), observation([['iron_pickaxe', 1], ['diamond', 3]]))).toMatchObject({ _tag: 'Finished' })
    const needsBucket: Stock = [['iron_pickaxe', 1], ['diamond_pickaxe', 1]]
    expect(decideGroupB(memory('obsidian', holdingOf(needsBucket, 'iron_pickaxe')), observation(needsBucket, [iron]))).toMatchObject({ intent: { _tag: 'Break', target: iron.position } })
    expect(decideGroupB(memory('diamond-pickaxe'), observation([['iron_pickaxe', 1], ['diamond', 3], ['stick', 2]], [block('crafting_table', 3, 64, 3)]))).toMatchObject({ intent: { _tag: 'Craft', grid: { width: 3, height: 3 }, station: { x: 3, y: 64, z: 3 } } })
    expect(decideGroupB(memory('diamond-pickaxe'), observation([['diamond_pickaxe', 1]]))).toMatchObject({ _tag: 'Finished' })
    expect(decideGroupB(memory('obsidian'), observation([['obsidian', 10]]))).toMatchObject({ _tag: 'Finished' })

    // Obsidian: scoop, pour beside lava, wait for the water, scoop it back, mine what formed.
    const empty: Stock = [['iron_pickaxe', 1], ['diamond_pickaxe', 1], ['bucket', 1]]
    const full: Stock = [['iron_pickaxe', 1], ['diamond_pickaxe', 1], ['water_bucket', 1]]
    const water = block('water', 5, 64, 6)
    const lava = block('lava', 2, 64, 7)
    const obsidian = block('obsidian', 4, 64, 6)
    const pour = { cell: blockPosition(BlockAxis(4), BlockAxis(64), BlockAxis(5)), tick: SimulationTick(100) }
    expect(decideGroupB(memory('obsidian'), observation(empty))).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleFluid' })
    expect(decideGroupB(memory('obsidian'), observation(empty, [water]))).toMatchObject({ intent: { _tag: 'Select', location: { slotIndex: 2 } } })
    expect(decideGroupB(memory('obsidian', holdingOf(empty, 'bucket')), observation(empty, [water]))).toMatchObject({ intent: { _tag: 'UseBlock', target: water.position } })
    expect(decideGroupB(memory('obsidian', { ...holdingOf(empty, 'bucket'), pour }), observation(empty, [], 110))).toMatchObject({ intent: { _tag: 'Wait', ticks: 10 } })
    expect(decideGroupB(memory('obsidian', { ...holdingOf(empty, 'bucket'), pour }), observation(empty, [], 120))).toMatchObject({ intent: { _tag: 'UseBlock', target: pour.cell } })
    expect(decideGroupB(memory('obsidian', { pour }), observation(empty, [], 120))).toMatchObject({ intent: { _tag: 'Select', location: { slotIndex: 2 } } })
    expect(decideGroupB(memory('obsidian', { ...holdingOf(full, 'water_bucket'), pour }), observation(full, [lava], 139))).toMatchObject({ intent: { _tag: 'Wait', ticks: 1 } })
    expect(decideGroupB(memory('obsidian', holdingOf(full, 'diamond_pickaxe')), observation(full, [lava]))).toMatchObject({ intent: { _tag: 'Select', location: { slotIndex: 2 } } })
    const poured = decideGroupB(memory('obsidian', holdingOf(full, 'water_bucket')), observation(full, [lava], 500))
    expect(poured).toMatchObject({ intent: { _tag: 'UseBlock', target: { x: 2, y: 64, z: 6 } }, memory: { pour: { cell: { x: 2, y: 64, z: 6 }, tick: 500 } } })
    expect(decideGroupB(memory('obsidian', holdingOf(full, 'water_bucket')), observation(full, [lava, block('stone', 2, 64, 6), block('stone', 1, 64, 7), block('stone', 3, 64, 7), block('stone', 2, 64, 8)], 500))).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleFluid' })
    expect(decideGroupB(memory('obsidian', holdingOf(full, 'water_bucket')), observation(full, [obsidian], 500))).toMatchObject({ intent: { _tag: 'Select', location: { slotIndex: 1 } } })
    expect(decideGroupB(memory('obsidian', holdingOf(full, 'diamond_pickaxe')), observation(full, [obsidian], 500))).toMatchObject({ intent: { _tag: 'Break', target: obsidian.position } })

    // Lava whose one open side is out of reach is left alone, and what has already formed is mined.
    const behindReach = [block('lava', 2, 64, 8), block('stone', 2, 64, 7), block('stone', 1, 64, 8), block('stone', 3, 64, 8)]
    expect(decideGroupB(memory('obsidian', holdingOf(full, 'water_bucket')), observation(full, behindReach, 500))).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleFluid' })
    expect(decideGroupB(memory('obsidian', holdingOf(full, 'diamond_pickaxe')), observation(full, [...behindReach, obsidian], 500))).toMatchObject({ intent: { _tag: 'Break', target: obsidian.position } })

    // Water in sight shortly after a pour is still draining; with no pour, or long after one, it is a dead end.
    expect(decideGroupB(memory('obsidian', { ...holdingOf(full, 'water_bucket'), pour }), observation(full, [water], 699))).toMatchObject({ intent: { _tag: 'Wait', ticks: 20 } })
    expect(decideGroupB(memory('obsidian', { ...holdingOf(full, 'water_bucket'), pour }), observation(full, [water], 700))).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleFluid' })
    expect(decideGroupB(memory('obsidian', { ...holdingOf(full, 'water_bucket'), pour }), observation(full, [], 300))).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleFluid' })
    expect(decideGroupB(memory('obsidian', holdingOf(full, 'water_bucket')), observation(full, [water], 300))).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleFluid' })
  }))
})

describe('weapon choice compares damage, not item names', () => {
  it.effect('keeps a tool in hand when another item deals the same damage', () => Effect.gen(function* () {
    const base = yield* setup
    const memory = (end: string, slotIndex?: number): AutopilotMemory => ({ ...startAutopilot({ start: GoalStageId('logs'), end: GoalStageId(end) }, RandomSeed(1)), ...(slotIndex === undefined ? {} : { selected: { _tag: 'Inventory' as const, slotIndex } }) })
    const observation = (items: ReadonlyArray<string>, entities: AutopilotObservation['entities'] = []): AutopilotObservation => {
      const slots = [...emptySlots()]
      items.forEach((item, index) => { slots[index] = Result.getOrThrow(itemStack(item as ItemType, StackCount(1))) })
      return { ...base, storage: storageFromInventory({ slots }), entities }
    }
    // stone sword and diamond pickaxe both deal 5; wooden sword and iron pickaxe both deal 4.
    expect(betterWeapon(memory('torch', 0), observation(['diamond_pickaxe', 'stone_sword']))).toBeUndefined()
    expect(betterWeapon(memory('torch', 1), observation(['diamond_pickaxe', 'stone_sword']))).toBeUndefined()
    expect(betterWeapon(memory('torch', 0), observation(['iron_pickaxe', 'wooden_sword']))).toBeUndefined()
    expect(betterWeapon(memory('torch', 0), observation(['wooden_pickaxe', 'stone_sword']))).toEqual({ _tag: 'Inventory', slotIndex: 1 })
    expect(betterWeapon(memory('torch'), observation(['stone_sword']))).toEqual({ _tag: 'Inventory', slotIndex: 0 })
    expect(betterWeapon(memory('torch'), observation(['stick']))).toBeUndefined()
    expect(betterWeapon(memory('torch', 5), observation(['stick']))).toEqual({ _tag: 'Inventory', slotIndex: 0 })

    const sheep = { id: EntityId('sheep'), kind: EntityKind('sheep'), position: Schema.decodeUnknownSync(WorldPositionSchema)({ x: 2.5, y: 64, z: 3.5, dimension: 'overworld' }) }
    const items = ['torch', 'stone_sword', 'diamond_pickaxe']
    expect(decideGroupB(memory('shelter-or-bed', 1), observation(items, [sheep]))).toMatchObject({ intent: { _tag: 'Attack', target: 'sheep' } })
    expect(decideGroupB(memory('shelter-or-bed', 2), observation(items, [sheep]))).toMatchObject({ intent: { _tag: 'Attack', target: 'sheep' } })
  }))
})
