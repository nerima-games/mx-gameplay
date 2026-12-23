import { describe, expect, it } from '@effect/vitest'
import { blockIdOf, BlockIdSchema, blockPositionKeyOf, RandomSeed, type BlockId, type BlockPositionKey } from '@nerima-games/mc-kernel'
import { Effect, Option, Schema } from 'effect'
import { walkHeadless } from '../../apps/progression-bot/walk.js'
import { nextStep, seeFooting } from '../../src/autopilot/navigate.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { ChunkRadius, withTerrainStreaming } from '../../src/headless/streaming.js'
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

/** Walk from the first point towards the second, and report every outcome with where the player ended. */
const walk = (fill: Fill, from: readonly [number, number, number], to: readonly [number, number, number]) => Effect.gen(function* () {
  const world = yield* makeInMemoryWorld<MobBehaviour>({
    world: { blocks: terrain(fill), loaded: ['0,0'] },
    spawnPose: { feetPosition: position(...from), yawRadians: 0, pitchRadians: 0 },
  })
  const stores = { forDimension: () => world.chunkStore }
  // Streaming is what applies fall damage.
  const runtime = withTerrainStreaming(yield* makeHeadlessRuntime(world, RandomSeed(1), stores), stores, { radius: ChunkRadius(1) })
  const outcome = yield* walkHeadless(runtime, stores, { _tag: 'Walk', destination: position(...to) })
  const after = yield* runtime.observe
  const health = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
  return { outcome: outcome._tag, feet: after.pose.feetPosition, grounded: after.grounded, health }
})

describe('local path', () => {
  it.effect('jumps up a one block step', () => Effect.gen(function* () {
    const result = yield* walk((x) => column(x >= 5 ? 64 : 63), [2.5, 64, 4.5], [7.5, 65, 4.5])
    expect(result).toMatchObject({ outcome: 'Completed', grounded: true, health: 20 })
    expect(result.feet.y).toBeCloseTo(65)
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

  it('does not stand beside lava', () => {
    expect(stepOn(corridor(), [5, 64, 4])).toEqual({ x: 6, y: 64, z: 4 })
    expect(stepOn(corridor(undefined, [[6, 63, 5, lava]]), [5, 64, 4])).toEqual({ x: 4, y: 64, z: 4 })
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
