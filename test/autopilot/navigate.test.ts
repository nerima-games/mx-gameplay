import { describe, expect, it } from '@effect/vitest'
import { blockIdOf, blockPositionKeyOf, RandomSeed, type BlockId, type BlockPositionKey } from '@nerima-games/mc-kernel'
import { Effect, Option } from 'effect'
import { walkHeadless } from '../../apps/progression-bot/walk.js'
import { nextStep } from '../../src/autopilot/navigate.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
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
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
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
    const result = yield* walk((x) => column(x <= 4 ? 66 : 63), [2.5, 67, 4.5], [5.5, 64, 4.5])
    expect(result).toMatchObject({ outcome: 'Completed', grounded: true, health: 20 })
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

  it('takes a drop of three but not of four', () => {
    const ledge = (bottom: number) => terrain((x) => x === 4 ? [[66, stone]] : x === 5 ? [[bottom, stone]] : [])
    const from = blockPosition(4, 67, 4)
    expect(nextStep(ledge(63), from, position(9, 64, 4.5), [])).toEqual({ x: 5, y: 64, z: 4 })
    expect(nextStep(ledge(62), from, position(9, 64, 4.5), [])).not.toMatchObject({ x: 5 })
  })

  it('keeps a block between itself and lava', () => {
    const known = terrain((x, z) => x === 6 && z === 4 ? [[63, lava]] : [[63, stone]])
    const step = nextStep(known, blockPosition(4, 64, 4), position(9.5, 64, 4.5), [])
    expect(step).toBeDefined()
    expect(step).not.toEqual({ x: 5, y: 64, z: 4 })
  })

  it('crosses water only when the way around costs more', () => {
    const channel = terrain((x) => x === 5 ? [[63, water]] : [[63, stone]])
    expect(nextStep(channel, blockPosition(4, 64, 4), position(9.5, 64, 4.5), [])).toEqual({ x: 5, y: 63, z: 4 })
    const puddle = terrain((x, z) => x === 5 && z === 4 ? [[62, stone], [63, water]] : [[63, stone]])
    expect(nextStep(puddle, blockPosition(4, 64, 4), position(9.5, 64, 4.5), [])).not.toMatchObject({ x: 5, z: 4 })
  })
})
