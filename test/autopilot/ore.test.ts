import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, RandomSeed, StackCount, blockIdOf, blockPosition, blockTypeOfId, type BlockId, type ItemType } from '@nerima-games/mc-kernel'
import { itemStack, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { inventoryGoals } from '../../src/stages/goal-observation.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'
import { emptySlots } from '../support/inventory-service-double.js'

type BlockName = Parameters<typeof blockIdOf>[0]
type Cell = readonly [number, number, number]
type Layout = Readonly<{ iron?: boolean; diamond?: boolean; water?: boolean; inventory?: ReturnType<typeof slotsOf> }>

const IRON: ReadonlyArray<Cell> = [[2, 64, 3], [2, 64, 4], [2, 64, 5], [2, 64, 6], [2, 65, 4], [2, 65, 5]]
const DIAMOND: ReadonlyArray<Cell> = [[4, 64, 1], [5, 64, 1], [6, 64, 1]]
const LAVA: ReadonlyArray<Cell> = [3, 4, 5, 6, 7].flatMap((x) => [7, 8].map((z): Cell => [x, 64, z]))
const WATER: Cell = [8, 64, 7]

/** What the run to `diamond-pickaxe` leaves in the inventory, by slot. */
const PICKAXE_ITEMS: ReadonlyArray<readonly [number, ItemType, number]> = [
  [0, 'diamond_pickaxe', 1], [2, 'stick', 3], [3, 'stone_sword', 1], [27, 'wooden_pickaxe', 1], [28, 'stone_pickaxe', 1], [29, 'iron_pickaxe', 1],
]

const slotsOf = (items: ReadonlyArray<readonly [number, ItemType, number]>) => {
  const slots = [...emptySlots()]
  for (const [index, item, count] of items) slots[index] = Result.getOrThrow(itemStack(item, StackCount(count)))
  return slots
}

/**
 * A stone floor, eight logs, thirteen-plus stone, six iron ore, three diamond ore, a pool of ten lava sources and one water source,
 * all within five blocks of the player's eye. The inventory starts empty unless the layout names one.
 */
const makeOreWorld = (layout: Layout = {}) => Effect.gen(function* () {
  const id = (name: BlockName) => Option.getOrThrow(blockIdOf(name))
  const blocks = new Map<string, BlockId>()
  const put = (name: BlockName, [x, y, z]: Cell) => blocks.set(`${x},${y},${z}`, id(name))
  for (let x = 0; x <= 11; x += 1) for (let z = 0; z <= 9; z += 1) put('stone', [x, 63, z])
  for (const x of [7, 8]) for (const y of [66, 67]) for (const z of [1, 2]) put('oak_log', [x, y, z])
  for (const x of [8, 9]) for (const y of [64, 65]) for (const z of [2, 3, 4, 5]) put('stone', [x, y, z])
  if (layout.iron !== false) for (const cell of IRON) put('iron_ore', cell)
  if (layout.diamond !== false) for (const cell of DIAMOND) put('diamond_ore', cell)
  for (const cell of LAVA) put('lava', cell)
  if (layout.water !== false) put('water', WATER)
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(5.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 }, ...(layout.inventory === undefined ? {} : { inventory: layout.inventory }) })
  const stores = { forDimension: () => world.chunkStore }
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), stores)
  const typeAt = ([x, y, z]: Cell) => Effect.map(world.chunkStore.getBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))), (found) => found._tag === 'Block' ? Result.getOrUndefined(blockTypeOfId(found.block)) : undefined)
  return { runtime, stores, typeAt }
})

const run = (end: string, layout?: Layout) => Effect.gen(function* () {
  const world = yield* makeOreWorld(layout)
  const start = (yield* world.runtime.observe).pose.feetPosition
  const result = yield* runProgressionBot(world.runtime, world.stores, { start: GoalStageId('logs'), end: GoalStageId(end) }, RandomSeed(42))
  const storage = (yield* world.runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state
  return { ...world, result, storage, goals: inventoryGoals(storage), start, end: (yield* world.runtime.observe).pose.feetPosition }
})

describe('iron and diamond tools from logs, with no grants', () => {
  it.effect('mines iron ore and finishes with raw iron', () => Effect.gen(function* () {
    const { result, goals, typeAt, start, end } = yield* run('iron-ore')
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    expect(goals.ironOre).toBeGreaterThan(0)
    expect(yield* Effect.forEach(IRON, typeAt)).toContain('air')
    expect(end).toEqual(start)
  }))

  it.effect('smelts one iron ingot in a furnace it crafted', () => Effect.gen(function* () {
    const { result, storage } = yield* run('smelt-iron')
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    expect(storage.inventory.slots.some((slot) => slot?.item === 'iron_ingot')).toBe(true)
  }))

  it.effect('crafts an iron pickaxe', () => Effect.gen(function* () {
    const { result, goals, end, start } = yield* run('iron-pickaxe')
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    expect(goals.ironPickaxe).toBe(1)
    expect(end).toEqual(start)
  }))

  it.effect('crafts a bucket from three ingots smelted together with the pickaxe\'s', () => Effect.gen(function* () {
    const { result, goals, typeAt, storage } = yield* run('bucket')
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    expect(goals).toMatchObject({ bucket: 1, ironPickaxe: 1 })
    expect(storage.inventory.slots.some((slot) => slot?.item === 'iron_ingot')).toBe(false)
    expect(yield* Effect.forEach(IRON, typeAt)).toEqual(IRON.map(() => 'air'))
  }))

  it.effect('mines three diamonds with the iron pickaxe', () => Effect.gen(function* () {
    const { result, goals, typeAt } = yield* run('diamonds')
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    expect(goals.diamonds).toBe(3)
    expect(yield* Effect.forEach(DIAMOND, typeAt)).toEqual(DIAMOND.map(() => 'air'))
  }))

  it.effect('crafts a diamond pickaxe', () => Effect.gen(function* () {
    const { result, goals, storage } = yield* run('diamond-pickaxe')
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    expect(goals).toMatchObject({ diamondPickaxe: 1, diamonds: 0 })
    expect(storage.inventory.slots).toEqual(slotsOf(PICKAXE_ITEMS))
  }))
})

describe('obsidian from the tools the earlier goals make', () => {
  // The chain from logs is covered above; repeating it here would double the ticks this test runs.
  it.effect('turns ten lava sources into obsidian with water and mines them all', () => Effect.gen(function* () {
    const inventory = slotsOf([...PICKAXE_ITEMS, [1, 'bucket', 1]])
    const { result, goals, typeAt, storage, start, end } = yield* run('obsidian', { iron: false, diamond: false, inventory })
    expect(result, JSON.stringify(result)).toMatchObject({ _tag: 'Finished' })
    expect(goals.obsidian).toBeGreaterThanOrEqual(10)
    expect(yield* Effect.forEach(LAVA, typeAt)).toEqual(LAVA.map(() => 'air'))
    expect(storage.inventory.slots.some((slot) => slot?.item === 'lava_bucket')).toBe(false)
    expect(storage.inventory.slots.some((slot) => slot?.item === 'water_bucket' || slot?.item === 'bucket')).toBe(true)
    expect(end).toEqual(start)
  }))
})

describe('group B ore goals give up with a reason', () => {
  it.effect('reports NoVisibleOre when no iron ore is in sight', () => Effect.gen(function* () {
    expect((yield* run('iron-ore', { iron: false })).result).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleOre' })
  }))

  it.effect('reports NoVisibleOre when no diamond ore is in sight', () => Effect.gen(function* () {
    expect((yield* run('diamonds', { diamond: false })).result).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleOre' })
  }))

  it.effect('reports NoVisibleFluid when there is no water to scoop', () => Effect.gen(function* () {
    expect((yield* run('obsidian', { water: false })).result).toMatchObject({ _tag: 'GaveUp', reason: 'NoVisibleFluid' })
  }))
})
