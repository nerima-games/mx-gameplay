import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, RandomSeed, StackCount, blockIdOf, blockPosition, blockTypeOfId, type BlockId, type ItemType } from '@nerima-games/mc-kernel'
import { PlayerStorageSnapshotSchema, itemStack } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { executeHeadless, makeExecutorState } from '../../apps/progression-bot/headless-executor.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'
import { emptySlots } from '../support/inventory-service-double.js'

type BlockName = Parameters<typeof blockIdOf>[0]
type Cell = readonly [number, number, number]

const cell = ([x, y, z]: Cell) => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))
const WATER: Cell = [3, 64, 3]
const LAVA: Cell = [4, 64, 6]
const BESIDE_LAVA: Cell = [4, 64, 5]
const FAR_WATER: Cell = [9, 64, 3]

/** A flat floor, one water source and one lava source in reach, another water source out of reach, and the given items held. */
const makeShore = (held: ReadonlyArray<readonly [ItemType, number]>) => Effect.gen(function* () {
  const id = (name: BlockName) => Option.getOrThrow(blockIdOf(name))
  const blocks = new Map<string, BlockId>()
  for (let x = 0; x <= 12; x += 1) for (let z = 0; z <= 8; z += 1) blocks.set(`${x},63,${z}`, id('stone'))
  blocks.set(WATER.join(','), id('water'))
  blocks.set(FAR_WATER.join(','), id('water'))
  blocks.set(LAVA.join(','), id('lava'))
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
  for (const [item, count] of held) yield* world.inventory.add(item, count)
  const stores = { forDimension: () => world.chunkStore }
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(5), stores)
  const state = makeExecutorState()
  const storage = Effect.map(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema), (snapshot) => snapshot.state)
  const slotOf = (item: string) => Effect.map(storage, (found) => found.inventory.slots.findIndex((slot) => slot?.item === item))
  const select = (item: string) => Effect.flatMap(slotOf(item), (slotIndex) => executeHeadless(runtime, stores, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex } }, state))
  const use = (target: Cell) => executeHeadless(runtime, stores, { _tag: 'UseBlock', target: cell(target) }, state)
  const typeAt = (target: Cell) => Effect.map(world.chunkStore.getBlock(cell(target)), (found) => found._tag === 'Block' ? Result.getOrUndefined(blockTypeOfId(found.block)) : undefined)
  const has = (item: string) => Effect.map(storage, (found) => found.inventory.slots.some((slot) => slot?.item === item))
  return { runtime, stores, state, select, use, typeAt, has }
})

describe('UseBlock with a bucket', () => {
  it.effect('scoops a water source into a water bucket', () => Effect.gen(function* () {
    const shore = yield* makeShore([['bucket', 1]])
    expect(yield* shore.select('bucket')).toMatchObject({ _tag: 'Completed' })
    expect(yield* shore.use(WATER)).toEqual({ _tag: 'Completed' })
    expect(yield* shore.typeAt(WATER)).toBe('air')
    expect(yield* shore.has('water_bucket')).toBe(true)
    expect(yield* shore.has('bucket')).toBe(false)
  }))

  it.effect('pours water at the target and turns the lava beside it into obsidian', () => Effect.gen(function* () {
    const shore = yield* makeShore([['water_bucket', 1]])
    yield* shore.select('water_bucket')
    expect(yield* shore.use(BESIDE_LAVA)).toEqual({ _tag: 'Completed' })
    expect(yield* shore.typeAt(BESIDE_LAVA)).toBe('water')
    expect(yield* shore.typeAt(LAVA)).toBe('obsidian')
    expect(yield* shore.has('bucket')).toBe(true)
    expect(yield* shore.has('water_bucket')).toBe(false)
  }))

  it.effect('refuses a target beyond reach without touching the world', () => Effect.gen(function* () {
    const shore = yield* makeShore([['bucket', 1]])
    yield* shore.select('bucket')
    expect(yield* shore.use(FAR_WATER)).toEqual({ _tag: 'Failed', reason: 'OutOfReach' })
    expect(yield* shore.typeAt(FAR_WATER)).toBe('water')
    expect(yield* shore.has('bucket')).toBe(true)
  }))

  it.effect('reports MissingItems when the selected item is not a bucket and the target is a fluid or air', () => Effect.gen(function* () {
    const shore = yield* makeShore([['stick', 1]])
    yield* shore.select('stick')
    expect(yield* shore.use(WATER)).toEqual({ _tag: 'Failed', reason: 'MissingItems' })
    expect(yield* shore.use(LAVA)).toEqual({ _tag: 'Failed', reason: 'MissingItems' })
    expect(yield* shore.use(BESIDE_LAVA)).toEqual({ _tag: 'Failed', reason: 'MissingItems' })
    expect(yield* shore.typeAt(WATER)).toBe('water')
  }))

  it.effect('reports MissingItems for a bucket target when nothing is selected', () => Effect.gen(function* () {
    const shore = yield* makeShore([['bucket', 1]])
    expect(yield* shore.use(WATER)).toEqual({ _tag: 'Failed', reason: 'MissingItems' })
  }))

  it.effect('reports Unavailable for a solid block when the selected item is not a bucket', () => Effect.gen(function* () {
    const shore = yield* makeShore([['stick', 1]])
    yield* shore.select('stick')
    expect(yield* shore.use([2, 63, 4])).toEqual({ _tag: 'Failed', reason: 'Unavailable' })
  }))

  it.effect('reports Blocked with the refusal as its cause when a bucket meets a solid block', () => Effect.gen(function* () {
    const shore = yield* makeShore([['water_bucket', 1]])
    yield* shore.select('water_bucket')
    expect(yield* shore.use([2, 63, 4])).toMatchObject({ _tag: 'Failed', reason: 'Blocked', cause: { _tag: 'Occupied' } })
    expect(yield* shore.has('water_bucket')).toBe(true)
    const empty = yield* makeShore([['bucket', 1]])
    yield* empty.select('bucket')
    expect(yield* empty.use([2, 63, 4])).toMatchObject({ _tag: 'Failed', reason: 'Blocked', cause: { _tag: 'WrongTarget' } })
  }))
})

describe('Break with a diamond pickaxe', () => {
  it.effect('mines obsidian to completion inside the executor tick limit', () => Effect.gen(function* () {
    const id = (name: BlockName) => Option.getOrThrow(blockIdOf(name))
    const blocks = new Map<string, BlockId>()
    for (let x = 0; x <= 8; x += 1) for (let z = 0; z <= 8; z += 1) blocks.set(`${x},63,${z}`, id('stone'))
    blocks.set('2,64,2', id('obsidian'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    yield* world.inventory.add('diamond_pickaxe', 1)
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(5), stores)
    const state = makeExecutorState()
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: 0 } }, state)).toMatchObject({ _tag: 'Completed' })
    expect(yield* executeHeadless(runtime, stores, { _tag: 'Break', target: cell([2, 64, 2]) }, state)).toEqual({ _tag: 'Completed' })
    expect(Result.getOrUndefined(blockTypeOfId(((yield* world.chunkStore.getBlock(cell([2, 64, 2]))) as { block: BlockId }).block))).toBe('air')
    const storage = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state
    expect(storage.inventory.slots.some((slot) => slot?.item === 'obsidian')).toBe(true)
  }))
})

describe('UseBlock with a full inventory', () => {
  it.effect('reports NoRoom when scooping with two stacked buckets', () => Effect.gen(function* () {
    const id = (name: BlockName) => Option.getOrThrow(blockIdOf(name))
    const blocks = new Map<string, BlockId>()
    for (let x = 0; x <= 6; x += 1) for (let z = 0; z <= 6; z += 1) blocks.set(`${x},63,${z}`, id('stone'))
    blocks.set(WATER.join(','), id('water'))
    const slots = emptySlots().map(() => Result.getOrThrow(itemStack('stone_sword', StackCount(1))))
    slots[0] = Result.getOrThrow(itemStack('bucket', StackCount(2)))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, inventory: slots, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(5), stores)
    const state = makeExecutorState()
    yield* executeHeadless(runtime, stores, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: 0 } }, state)
    expect(yield* executeHeadless(runtime, stores, { _tag: 'UseBlock', target: cell(WATER) }, state)).toMatchObject({ _tag: 'Failed', reason: 'NoRoom', cause: { _tag: 'InventoryFull' } })
  }))
})
