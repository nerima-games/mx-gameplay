import { describe, expect, it } from '@effect/vitest'
import { blockIdOf, BlockIdSchema, blockPositionKeyOf, RandomSeed, type BlockId, type BlockPositionKey } from '@nerima-games/mc-kernel'
import { itemStack, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { ChunkCapacity, NoiseSeed } from '@nerima-games/mc-worldgen'
import { Effect, Option, Result, Schema } from 'effect'
import { walkHeadless } from '../../apps/progression-bot/walk.js'
import { nextStep, seeFooting } from '../../src/autopilot/navigate.js'
import { appendDroppedItemSpawns, DroppedItemOwnerSnapshotSchema, droppedItemSpawnMetadataFromStack } from '../../src/domain/entities/dropped-item.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeGeneratedWorld, makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { ChunkRadius, loadTerrainAround, withTerrainStreaming } from '../../src/headless/streaming.js'
import { GAMEPLAY_DROPPED_ITEMS_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { blockPosition, position } from '../support/coordinate-fixtures.js'

const id = (name: Parameters<typeof blockIdOf>[0]) => Option.getOrThrow(blockIdOf(name))
const stone = id('stone'), water = id('water'), lava = id('lava')

type Fill = (x: number, z: number) => ReadonlyArray<readonly [y: number, block: BlockId]>

const terrain = (fill: Fill): Map<BlockPositionKey, BlockId> => {
  const blocks = new Map<BlockPositionKey, BlockId>()
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) {
    for (const [y, block] of fill(x, z)) blocks.set(blockPositionKeyOf(blockPosition(x, y, z)), block)
  }
  return blocks
}

const column = (top: number): ReadonlyArray<readonly [number, BlockId]> =>
  Array.from({ length: top - 59 }, (_, index) => [60 + index, stone] as const)

/** Walk from the first point towards the second, again after each time out, and report the last outcome with where the player ended. */
const walk = (fill: Fill, from: readonly [number, number, number], to: readonly [number, number, number], walks = 1) => Effect.gen(function* () {
  const world = yield* makeInMemoryWorld<MobBehaviour>({
    world: { blocks: terrain(fill), loaded: ['0,0'] },
    spawnPose: { feetPosition: position(...from), yawRadians: 0, pitchRadians: 0 },
  })
  const stores = { forDimension: () => world.chunkStore }
  // Streaming is what applies fall damage.
  const runtime = withTerrainStreaming(yield* makeHeadlessRuntime(world, RandomSeed(1), stores), stores, { radius: ChunkRadius(1) })
  const intent = { _tag: 'Walk', destination: position(...to) } as const
  let outcome = yield* walkHeadless(runtime, stores, intent)
  for (let done = 1; done < walks && outcome._tag === 'TimedOut'; done += 1) outcome = yield* walkHeadless(runtime, stores, intent)
  const after = yield* runtime.observe
  const health = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
  return { outcome: outcome._tag, feet: after.pose.feetPosition, grounded: after.grounded, health }
})

describe('local path', () => {
  it.effect('leaves a lake for a reachable shore', () => Effect.gen(function* () {
    const from = position(-10.136656399976186, 63.890699999999605, 7.499753255935112)
    const destination = position(-12.00752108339532, 63.890699999999605, 9.16864479439538)
    const world = yield* makeGeneratedWorld<MobBehaviour>({ seed: 121, chunkCapacity: ChunkCapacity(4096) })
    yield* world.player.moveTo(from)
    yield* loadTerrainAround(world.chunkStore, from, ChunkRadius(3))
    const stores = { forDimension: () => world.chunkStore }
    const runtime = withTerrainStreaming(yield* makeHeadlessRuntime(world, RandomSeed(121), stores, { worldSeed: NoiseSeed(121) }), stores, { radius: ChunkRadius(3) })
    const result = yield* walkHeadless(runtime, stores, { _tag: 'Walk', destination })
    expect(result).toEqual({ _tag: 'Completed' })
  }))

  it.effect('jumps up a one block step', () => Effect.gen(function* () {
    const result = yield* walk((x) => column(x >= 5 ? 64 : 63), [2.5, 64, 4.5], [7.5, 65, 4.5])
    expect(result).toMatchObject({ outcome: 'Completed', grounded: true, health: 20 })
    expect(result.feet.y).toBeCloseTo(65)
  }))

  it.effect('walks on a floor whose height the physics rounds just below a whole number', () => Effect.gen(function* () {
    // The top of a floor at y = 15 comes out as 15.999999999999998.
    const result = yield* walk(() => [[15, stone]], [2.5, 16, 4.5], [7.5, 16, 4.5])
    expect(result).toMatchObject({ outcome: 'Completed', grounded: true })
  }))

  it.effect('drops three blocks without damage and completes only after landing', () => Effect.gen(function* () {
    // Falling from 65 to 62 sums to a hair over three blocks.
    const result = yield* walk((x) => column(x <= 4 ? 64 : 61), [2.5, 65, 4.5], [5.5, 62, 4.5])
    expect(result).toMatchObject({ outcome: 'Completed', grounded: true, health: 20 })
    expect(result.feet.y).toBeCloseTo(62)
  }))

  it.effect('lands before giving up a walk whose ticks run out in the air', () => Effect.gen(function* () {
    const result = yield* walk(() => column(63), [4.5, 200, 4.5], [7.5, 64, 4.5])
    expect(result).toMatchObject({ outcome: 'TimedOut', grounded: true })
    expect(result.feet.y).toBeCloseTo(64)
  }))

  it.effect('goes around a wall', () => Effect.gen(function* () {
    const result = yield* walk((x, z) => column(x === 5 && z >= 2 && z <= 6 ? 66 : 63), [3.5, 64, 4.5], [7.5, 64, 4.5])
    expect(result).toMatchObject({ outcome: 'Completed', grounded: true })
  }))

  it.effect('goes around water two blocks wide', () => Effect.gen(function* () {
    const result = yield* walk((x, z) => x >= 4 && x <= 5 && z >= 3 && z <= 5 ? [[62, stone], [63, water]] : column(63), [2.5, 64, 4.5], [7.5, 64, 4.5])
    expect(result).toMatchObject({ outcome: 'Completed', grounded: true })
  }))

  it.effect('stays on top of a four block cliff', () => Effect.gen(function* () {
    const result = yield* walk((x) => column(x <= 4 ? 67 : 63), [2.5, 68, 4.5], [8.5, 64, 4.5])
    expect(result.outcome).not.toBe('Completed')
    expect(result.feet.y).toBeCloseTo(68)
  }))

  it.effect('does not step where no floor is seen', () => Effect.gen(function* () {
    const result = yield* walk((x) => x <= 4 ? column(63) : [], [2.5, 64, 4.5], [8.5, 64, 4.5])
    expect(result.outcome).not.toBe('Completed')
    expect(result.feet.y).toBeCloseTo(64)
  }))

  it.effect('sees no footing in a neighbouring column that is not loaded', () => Effect.gen(function* () {
    const blocks = terrain(() => column(63)).set(blockPositionKeyOf(blockPosition(16, 63, 4)), stone)
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] } })
    const seen = yield* seeFooting(world.chunkStore.getBlock, position(15.5, 64, 4.5))
    expect(seen.has(blockPositionKeyOf(blockPosition(14, 63, 4)))).toBe(true)
    expect(seen.has(blockPositionKeyOf(blockPosition(16, 63, 4)))).toBe(false)
  }))

  it.effect('walks over a meadow to a cell that holds a plant', () => Effect.gen(function* () {
    // What grows on the floor hides it from a ray that stops at anything but air.
    for (const plant of ['tall_grass', 'poppy'] as const) {
      const result = yield* walk(() => [...column(63), [64, id(plant)]], [2.5, 64, 4.5], [9.5, 64, 4.5])
      expect(result, plant).toMatchObject({ outcome: 'Completed', grounded: true })
    }
  }))

  it.effect('sees floor under plants far off and below a ledge', () => Effect.gen(function* () {
    const blocks = terrain((x) => x <= 4 ? column(66) : [...column(63), [64, id('poppy')]])
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] } })
    const onLedge = yield* seeFooting(world.chunkStore.getBlock, position(4.5, 67, 4.5))
    expect(onLedge.has(blockPositionKeyOf(blockPosition(5, 63, 4)))).toBe(true)
    const inMeadow = yield* seeFooting(world.chunkStore.getBlock, position(8.5, 64, 4.5))
    expect(inMeadow.has(blockPositionKeyOf(blockPosition(11, 63, 4)))).toBe(true)
  }))

  it.effect('walks into a lit portal whose floor lies under it', () => Effect.gen(function* () {
    const portal = id('nether_portal'), obsidian = id('obsidian')
    const result = yield* walk((x, z) => {
      if (z !== 4 || x < 6 || x > 9) return column(63)
      const frame = x === 6 || x === 9
      return [...column(62), [63, obsidian], ...[64, 65, 66].map((y) => [y, frame ? obsidian : portal] as const), [67, obsidian]]
    }, [7.5, 64, 8.5], [7.5, 64, 4.5])
    expect(result).toMatchObject({ outcome: 'Completed', grounded: true })
  }))

  it.effect('crosses a river although unexplored land lies behind', () => Effect.gen(function* () {
    const result = yield* walk((x) => x >= 8 && x <= 9 ? [[62, stone], [63, water]] : column(63), [6.5, 64, 8.5], [14.5, 64, 8.5], 3)
    expect(result).toMatchObject({ outcome: 'Completed', grounded: true })
  }))

  it.effect('picks up what lies where the walk ends', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: terrain(() => column(63)), loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const drops = yield* runtime.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema)
    const stack = Result.getOrThrow(itemStack('oak_log', 1))
    const metadata = Result.getOrThrow(droppedItemSpawnMetadataFromStack(stack, null))
    const state = Result.getOrThrow(appendDroppedItemSpawns(drops.state, [{ item: stack.item, count: stack.count, at: position(9.5, 64, 4.5), dimension: 'overworld', ...metadata }], drops.revision))
    yield* runtime.coordinator.commit({ expectedRevision: drops.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, state }] })
    expect(yield* walkHeadless(runtime, stores, { _tag: 'Walk', destination: position(9.5, 64, 4.5) })).toEqual({ _tag: 'Completed' })
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    expect(storage.state.inventory.slots.some((slot) => slot?.item === 'oak_log')).toBe(true)
  }))

  it.effect('holds jump in deep water and surfaces within one walk', () => Effect.gen(function* () {
    // Buoyancy alone lifts about ten blocks in the ticks of a walk, and this is nineteen.
    const deep: ReadonlyArray<readonly [number, BlockId]> = [[43, stone], ...Array.from({ length: 20 }, (_, index) => [44 + index, water] as const)]
    const result = yield* walk((x, z) => z !== 4 ? [] : x >= 4 && x <= 5 ? deep : column(63), [4.5, 44, 4.5], [7.5, 64, 4.5])
    expect(result.feet.y).toBeGreaterThan(63)
  }))

  it.effect('takes two drops of three in a row without turning back over the edge', () => Effect.gen(function* () {
    const result = yield* walk((x, z) => z !== 4 ? [] : column(x <= 4 ? 66 : x === 5 ? 63 : 60), [2.6, 67, 4.5], [8.5, 61, 4.5])
    expect(result).toMatchObject({ outcome: 'Completed', grounded: true, health: 20 })
  }))

  it('takes a drop of three but not of four', () => {
    const ledge = (bottom: number) => terrain((x) => x === 4 ? [[66, stone]] : x === 5 ? [[bottom, stone]] : [])
    const from = blockPosition(4, 67, 4)
    expect(nextStep(ledge(63), from, position(9, 64, 4.5), [])).toEqual({ x: 5, y: 64, z: 4 })
    expect(nextStep(ledge(62), from, position(9, 64, 4.5), [])).not.toMatchObject({ x: 5 })
  })

  /** A floor one block wide along z = 4, so the only choices are on or back. */
  const corridor = (floor: (x: number) => number = () => 63, extra: ReadonlyArray<readonly [number, number, number, BlockId]> = []) => {
    const blocks = terrain((x, z) => z === 4 ? [[floor(x), stone]] : [])
    for (const [x, y, z, block] of extra) blocks.set(blockPositionKeyOf(blockPosition(x, y, z)), block)
    return blocks
  }
  const stepOn = (known: Map<BlockPositionKey, BlockId>, from: readonly [number, number, number]) => nextStep(known, blockPosition(...from), position(9.5, 64, 4.5), [])

  it('walks through blocks that nothing collides with', () => {
    for (const block of [id('torch'), Schema.decodeSync(BlockIdSchema)(65535)]) {
      expect(stepOn(corridor(undefined, [[5, 64, 4, block]]), [4, 64, 4])).toEqual({ x: 5, y: 64, z: 4 })
    }
  })

  it('does not jump under a low ceiling', () => {
    const rise = (x: number) => x === 5 ? 64 : 63
    expect(stepOn(corridor(rise), [4, 64, 4])).toEqual({ x: 5, y: 65, z: 4 })
    expect(stepOn(corridor(rise, [[4, 66, 4, stone]]), [4, 64, 4])).toEqual({ x: 3, y: 64, z: 4 })
  })

  it('does not walk off a ledge into a block above the landing', () => {
    const ledge = (x: number) => x <= 4 ? 65 : 63
    expect(stepOn(corridor(ledge), [4, 66, 4])).toEqual({ x: 5, y: 64, z: 4 })
    expect(stepOn(corridor(ledge, [[5, 67, 4, stone]]), [4, 66, 4])).toEqual({ x: 3, y: 66, z: 4 })
  })

  it('does not stand beside lava or fire', () => {
    expect(stepOn(corridor(), [5, 64, 4])).toEqual({ x: 6, y: 64, z: 4 })
    expect(stepOn(corridor(undefined, [[6, 63, 5, lava]]), [5, 64, 4])).toEqual({ x: 4, y: 64, z: 4 })
    expect(stepOn(corridor(undefined, [[6, 64, 5, id('fire')]]), [5, 64, 4])).toEqual({ x: 4, y: 64, z: 4 })
  })

  it('turns back from a cell already stood on', () => {
    const pen = terrain((x, z) => x >= 3 && x <= 5 && z === 4 ? [[63, stone]] : x >= 2 && x <= 6 && z >= 3 && z <= 5 ? column(66).slice(3) : [])
    expect(nextStep(pen, blockPosition(4, 64, 4), position(9.5, 64, 4.5), [blockPosition(5, 64, 4)])).toEqual({ x: 3, y: 64, z: 4 })
  })

  it('heads for unseen ground before a closer cell that shows nothing more', () => {
    // Walled on the east, open to unseen columns on the west.
    const alley = terrain((x, z) => z === 4 && x >= 1 && x <= 5 ? [[63, stone]] : x >= 1 && x <= 6 && z >= 3 && z <= 5 ? column(66).slice(3) : [])
    expect(stepOn(alley, [4, 64, 4])).toEqual({ x: 3, y: 64, z: 4 })
  })

  it('closes in on the destination inside a walled pen, and reports no step without a neighbour', () => {
    const pen = terrain((x, z) => x >= 3 && x <= 5 && z === 4 ? [[63, stone]] : x >= 2 && x <= 6 && z >= 3 && z <= 5 ? column(66).slice(3) : [])
    expect(stepOn(pen, [4, 64, 4])).toEqual({ x: 5, y: 64, z: 4 })
    expect(stepOn(terrain((x, z) => x === 4 && z === 4 ? [[63, stone]] : []), [4, 64, 4])).toBeUndefined()
  })

  it('crosses water only when the way around costs more', () => {
    const channel = terrain((x) => x === 5 ? [[63, water]] : [[63, stone]])
    expect(nextStep(channel, blockPosition(4, 64, 4), position(9.5, 64, 4.5), [])).toEqual({ x: 5, y: 63, z: 4 })
    const puddle = terrain((x, z) => x === 5 && z === 4 ? [[62, stone], [63, water]] : [[63, stone]])
    expect(nextStep(puddle, blockPosition(4, 64, 4), position(9.5, 64, 4.5), [])).not.toMatchObject({ x: 5, z: 4 })
  })
})
