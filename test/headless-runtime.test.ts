import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, blockIdOf, blockPosition } from '@nerima-games/mc-kernel'
import { Effect, Option, Result } from 'effect'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { makeHeadlessRuntime } from '../src/index.js'
import { position } from './support/coordinate-fixtures.js'
import hostMovement from './fixtures/headless/host-movement.json'

const stone = Option.getOrThrow(blockIdOf('stone'))
const spawnPose = { feetPosition: position(2.5, 66, 4.5), yawRadians: 0, pitchRadians: 0 }
const contents = () => {
  const blocks = new Map<string, typeof stone>()
  for (let x = 0; x < 8; x += 1) {
    for (let z = 0; z < 8; z += 1) blocks.set(`${x},63,${z}`, stone)
  }
  for (let x = 0; x < 8; x += 1) {
    for (let y = 64; y < 68; y += 1) blocks.set(`${x},${y},1`, stone)
  }
  return { blocks, loaded: ['0,0'] }
}
const input = { movement: { forward: 1, strafe: 0 }, jump: false, sneak: false, sprint: false }

describe('headless runtime', () => {
  it.effect('falls onto the floor, collides with a wall and replays the same seed', () => Effect.gen(function* () {
    const run = Effect.gen(function* () {
      const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
      const runtime = yield* makeHeadlessRuntime(world, 42)
      const trace = []
      for (let i = 0; i < 80; i += 1) {
        yield* runtime.tick(input)
        trace.push(yield* runtime.observe)
      }
      return trace
    })
    const first = yield* run
    const second = yield* run
    expect(first).toEqual(second)
    expect(hostMovement.trace).toHaveLength(80)
    expect(first.map(({ pose, time, velocity, grounded }) => ({ pose, time, velocity, grounded }))).toEqual(hostMovement.trace)
    expect(first.map(({ tick }) => tick)).toEqual(Array.from({ length: 80 }, (_, index) => index + 1))
    const last = first.at(-1)
    expect(last).toBeDefined()
    expect(last?.tick).toBe(80)
    expect(last?.grounded).toBe(true)
    expect(last?.pose.feetPosition.y).toBeCloseTo(64)
    expect(last?.pose.feetPosition.z).toBeGreaterThanOrEqual(2.3 - 0.00001)
    expect(last?.pose.feetPosition.z).toBeLessThan(2.4)
  }))

  it.effect('stops at an unloaded chunk boundary', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof stone>()
    for (let x = 0; x < 16; x += 1) {
      for (let z = 0; z < 16; z += 1) blocks.set(`${x},63,${z}`, stone)
    }
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0'] },
      spawnPose: { feetPosition: position(14.5, 64, 8.5), yawRadians: -Math.PI / 2, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, 42)
    for (let i = 0; i < 40; i += 1) yield* runtime.tick(input)
    const result = yield* runtime.observe
    expect(result.pose.feetPosition.x).toBeGreaterThan(15)
    expect(result.pose.feetPosition.x).toBeLessThanOrEqual(15.70001)
    expect(result.grounded).toBe(true)
    expect(result.tick).toBe(40)
  }))

  it.effect('swims with upward input', () => Effect.gen(function* () {
    const water = Option.getOrThrow(blockIdOf('water'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,64,4', water], ['2,65,4', water]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, 42)
    yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 }, jump: true })
    const result = yield* runtime.observe
    expect(result.pose.feetPosition.y).toBe(64.027)
    expect(result.velocity).toEqual({ x: 0, y: 0.5400000000000001, z: 0 })
    expect(result.tick).toBe(1)
  }))

  it.effect('retains a physics window until the next tick', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, 42)
    const x = BlockAxis(2)
    const y = BlockAxis(65)
    const z = BlockAxis(4)
    const before = runtime.physics
    expect(before.resolve.blockPropertiesAt(x, y, z)).toEqual(Result.succeed(null))
    yield* world.chunkStore.setBlock(blockPosition(x, y, z), stone)
    expect(before.resolve.blockPropertiesAt(x, y, z)).toEqual(Result.succeed(null))
    yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
    const after = runtime.physics.resolve.blockPropertiesAt(x, y, z)
    expect(Result.isSuccess(after)).toBe(true)
    if (Result.isSuccess(after)) expect(after.success?.collisionShape).toBe('full')
    expect(before.resolve.blockPropertiesAt(x, y, z)).toEqual(Result.succeed(null))
  }))

  it.effect('treats unloaded cells as solid for collision and empty for environment sampling', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, 42)
    const x = BlockAxis(16)
    const y = BlockAxis(64)
    const z = BlockAxis(0)
    const collision = runtime.physics.resolve.blockPropertiesAt(x, y, z)
    expect(Result.isSuccess(collision)).toBe(true)
    if (Result.isSuccess(collision)) expect(collision.success?.collisionShape).toBe('full')
    expect(runtime.physics.resolve.environment.blockAt(x, y, z)).toEqual(Result.succeed(null))
  }))
})
