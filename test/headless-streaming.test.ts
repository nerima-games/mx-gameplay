import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, RandomSeed, blockIdOf, blockPosition, type BlockId } from '@nerima-games/mc-kernel'
import { resolveNetherTravel } from '@nerima-games/mc-worldgen'
import { Effect, Option, Ref } from 'effect'
import { parseRunSeedArgs } from '../apps/progression-bot/entrypoints/run-seed.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../src/headless/runtime.js'
import { ChunkRadius, withTerrainStreaming } from '../src/headless/streaming.js'
import { position } from './support/coordinate-fixtures.js'

const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

/** A stone floor whose top is y=64, spanning chunks 0 to 2 along x. */
const floor = (): ReadonlyMap<string, BlockId> => {
  const stone = Option.getOrThrow(blockIdOf('stone'))
  const blocks = new Map<string, BlockId>()
  for (let x = 0; x < 48; x += 1) for (let z = 4; z <= 12; z += 1) blocks.set(`${x},63,${z}`, stone)
  return blocks
}

const openFloor = (x: number, y: number) => Effect.gen(function* () {
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: floor(), loaded: [] }, spawnPose: { feetPosition: position(x, y, 8.5), yawRadians: 0, pitchRadians: 0 } })
  const stores = { forDimension: () => world.chunkStore }
  const runtime = withTerrainStreaming(yield* makeHeadlessRuntime(world, RandomSeed(42), stores), stores, { radius: ChunkRadius(3) })
  return { runtime, store: world.chunkStore }
})

describe('terrain streaming', () => {
  it.effect('walks into a neighbouring chunk nobody had loaded', () => Effect.gen(function* () {
    const { runtime } = yield* openFloor(14.5, 64)
    const east = { ...idle, movement: { forward: 1, strafe: 0 }, viewpoint: { yawRadians: -Math.PI / 2, pitchRadians: 0 } }
    for (let tick = 0; tick < 40; tick += 1) yield* runtime.tick(east)
    expect((yield* runtime.observe).pose.feetPosition.x).toBeGreaterThan(18)
  }))

  it.effect('loads the 7x7 chunks of the nether on the tick after travelling there', () => Effect.gen(function* () {
    const overworld = yield* makeInMemoryWorld<MobBehaviour>({ spawnPose: { feetPosition: position(8, 64, 8), yawRadians: 0, pitchRadians: 0 } })
    const nether = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: new Map(), loaded: [] } })
    const stores = { forDimension: (dimension: string) => dimension === 'nether' ? nether.chunkStore : overworld.chunkStore }
    const runtime = withTerrainStreaming(yield* makeHeadlessRuntime(overworld, RandomSeed(42), stores), stores, { radius: ChunkRadius(3) })
    const sourcePosition = blockPosition(BlockAxis(8), BlockAxis(64), BlockAxis(8))
    yield* Ref.set(runtime.state.portalTravels, [{ sourceDimension: 'overworld', sourcePosition, plan: resolveNetherTravel('overworld', sourcePosition, []) }])
    yield* runtime.tick(idle)
    expect((yield* nether.chunkStore.loadedCoords).length).toBeLessThan(49)
    yield* runtime.tick(idle)
    const loaded = new Set((yield* nether.chunkStore.loadedCoords).map((coord) => `${coord.cx},${coord.cz}`))
    for (let cx = -3; cx <= 3; cx += 1) for (let cz = -3; cz <= 3; cz += 1) expect(loaded).toContain(`${cx},${cz}`)
  }))

  it.effect('takes 2 damage once from a 5 block fall and none from a 3 block fall', () => Effect.gen(function* () {
    for (const [height, health] of [[5, 18], [3, 20]] as const) {
      const { runtime } = yield* openFloor(8.5, 64 + height)
      // Read on the landing tick: natural regeneration heals the damage again within a second.
      for (let tick = 0; tick < 40 && !(yield* runtime.observe).grounded; tick += 1) yield* runtime.tick(idle)
      expect((yield* runtime.observe).pose.feetPosition.y).toBeCloseTo(64, 3)
      expect((yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints).toBe(health)
      yield* runtime.tick(idle)
      expect((yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints).toBeGreaterThanOrEqual(health)
    }
  }))
})

describe('seed run arguments', () => {
  it('defaults the objective to the end of the game', () => {
    expect(parseRunSeedArgs(['--seed', '206', '--max-ticks', '144000'])).toEqual({ seed: 206, objective: 'return-portal', maxTicks: 144000 })
  })

  it('refuses a run without a seed, without a tick limit, or toward an unknown goal', () => {
    expect(() => parseRunSeedArgs(['--max-ticks', '10'])).toThrow('--seed')
    expect(() => parseRunSeedArgs(['--seed', '206'])).toThrow('--max-ticks')
    expect(() => parseRunSeedArgs(['--seed', '206', '--max-ticks', '0'])).toThrow('--max-ticks')
    expect(() => parseRunSeedArgs(['--seed', '206', '--max-ticks', '10', '--objective', 'moon'])).toThrow('--objective')
  })
})
