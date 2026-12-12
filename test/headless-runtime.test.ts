import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, BlockId, RandomSeed, WorldIdSchema, blockIdOf, blockPosition, defaultBlockState } from '@nerima-games/mc-kernel'
import { Effect, Option, Ref, Result, Schema } from 'effect'
import { WorldCommitCoordinator, makeWorldCommitCoordinator } from '@nerima-games/mc-sim'
import { headlessStageRosters } from '../src/headless/runtime.js'
import { GAMEPLAY_OWNER_REGISTRATIONS } from '../src/stages/gameplay-owner-registrations.js'
import { makeOwnerPlayer } from '../src/headless/owner-player.js'
import { runtimeBlockStateWorld } from '../src/headless/world.js'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { makeHeadlessRuntime, requestEnderPearlThrow } from '../src/index.js'
import { position as fixturePosition } from './support/coordinate-fixtures.js'
import { FrameServicesLayer } from './support/frame-services.js'
import { injectRawBlockId } from './support/transactional-stage-doubles.js'
import hostMovement from './fixtures/headless/host-movement.json'

const stone = Option.getOrThrow(blockIdOf('stone'))
const spawnPose = { feetPosition: fixturePosition(2.5, 66, 4.5), yawRadians: 0, pitchRadians: 0 }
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
  it.effect('registers the simulation and gameplay stages in order', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
    expect(headlessStageRosters.get(runtime)?.map((stage) => stage.id)).toEqual([
      'sim:physics', 'gameplay:vehicles', 'gameplay:interactions', 'gameplay:block-state-rules',
      'gameplay:fire', 'gameplay:survival-hunger', 'gameplay:entities', 'gameplay:ender-dragon',
      'gameplay:fluids', 'gameplay:time-weather',
    ])
  }))

  it.effect('falls onto the floor, collides with a wall and replays the same seed', () => Effect.gen(function* () {
    const run = Effect.gen(function* () {
      const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
      const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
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
      spawnPose: { feetPosition: fixturePosition(14.5, 64, 8.5), yawRadians: -Math.PI / 2, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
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
      spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
    yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 }, jump: true })
    const result = yield* runtime.observe
    const expectedVelocity = (4 + 8) * 0.05 * (1 - 2 * 0.05)
    expect(result.pose.feetPosition.y).toBeCloseTo(64 + expectedVelocity * 0.05)
    expect(result.velocity.y).toBeCloseTo(expectedVelocity)
    expect(result.velocity.x).toBe(0)
    expect(result.velocity.z).toBe(0)
    expect(result.tick).toBe(1)
  }))

  it.effect('descends underwater when sneaking and rises without input', () => Effect.gen(function* () {
    const run = (sneak: boolean) => Effect.gen(function* () {
      const water = Option.getOrThrow(blockIdOf('water'))
      const world = yield* makeInMemoryWorld<MobBehaviour>({
        world: { blocks: new Map([['2,63,4', water], ['2,64,4', water], ['2,65,4', water]]), loaded: ['0,0'] },
        spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
      })
      const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
      yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 }, sneak })
      return (yield* runtime.observe).velocity.y
    })
    const rising = yield* run(false)
    const descending = yield* run(true)
    expect(rising).toBeGreaterThan(0)
    expect(descending).toBeLessThan(0)
    expect(rising).toBeCloseTo((4 + 8 * (0 - 0)) * 0.05 * (1 - 2 * 0.05))
    expect(descending).toBeCloseTo((4 + 8 * (0 - 1)) * 0.05 * (1 - 2 * 0.05))
  }))

  it.effect('normalizes forward movement before rotating it underwater', () => Effect.gen(function* () {
    const run = (forward: number) => Effect.gen(function* () {
      const water = Option.getOrThrow(blockIdOf('water'))
      const world = yield* makeInMemoryWorld<MobBehaviour>({
        world: { blocks: new Map([['2,63,4', water], ['2,64,4', water], ['2,65,4', water]]), loaded: ['0,0'] },
        spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: Math.PI / 4, pitchRadians: 0 },
      })
      const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
      yield* runtime.tick({ ...input, movement: { forward, strafe: 0 } })
      return (yield* runtime.observe).velocity
    })
    const normalized = yield* run(1)
    const outOfRange = yield* run(2)
    const expected = -Math.sin(Math.PI / 4) * 10 * 0.05 * (1 - 2 * 0.05)
    expect(outOfRange.x).toBeCloseTo(expected)
    expect(outOfRange.z).toBeCloseTo(expected)
    expect(outOfRange.x).toBeCloseTo(normalized.x)
    expect(outOfRange.z).toBeCloseTo(normalized.z)
  }))

  it.effect('normalizes non-finite and out-of-range movement on both axes', () => Effect.gen(function* () {
    for (const axis of ['forward', 'strafe'] as const) {
      for (const value of [NaN, Infinity, -Infinity, 2, -2]) {
        const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
        const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
        yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0, [axis]: value } })
        const normalized = yield* Ref.get(runtime.sim.movementIntent)
        expect(normalized[axis]).toBe(Number.isFinite(value) ? Math.sign(value) : 0)
        expect(Number.isFinite((yield* runtime.observe).pose.feetPosition.x)).toBe(true)
      }
    }
  }))

  it.effect('crosses the boundary between two loaded chunks', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof stone>()
    for (let x = 0; x < 32; x += 1) {
      for (let z = 0; z < 16; z += 1) blocks.set(`${x},63,${z}`, stone)
    }
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0', '1,0'] },
      spawnPose: { feetPosition: fixturePosition(14.5, 64, 8.5), yawRadians: -Math.PI / 2, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
    for (let i = 0; i < 30; i += 1) yield* runtime.tick(input)
    const crossed = (yield* runtime.observe).pose.feetPosition.x
    expect(crossed).toBeGreaterThan(16)
    for (let i = 0; i < 10; i += 1) yield* runtime.tick(input)
    expect((yield* runtime.observe).pose.feetPosition.x).toBeGreaterThan(crossed)
  }))

  it.effect('preserves distinct random seeds', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const first = yield* makeHeadlessRuntime(world, RandomSeed(42))
    const second = yield* makeHeadlessRuntime(world, RandomSeed(43))
    expect((yield* first.observe).seed).toBe(42)
    expect((yield* second.observe).seed).toBe(43)
  }))

  it.effect('keeps wall clock milliseconds integral at tick 162', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
    for (let i = 0; i < 163; i += 1) yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
    expect((yield* runtime.observe).tick).toBe(163)
  }))

  it.effect('swims when only the feet are in water', () => Effect.gen(function* () {
    const water = Option.getOrThrow(blockIdOf('water'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,64,4', water]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
    yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
    expect((yield* runtime.observe).velocity.y).toBeGreaterThan(0)
  }))

  it.effect('commits advanced weather after a tick', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
    yield* Ref.set(runtime.state.weather, { weather: 'clear' as const, remainingSecs: 10 })
    yield* runtime.tick(input)
    expect((yield* Ref.get(runtime.state.weather)).remainingSecs).toBeCloseTo(10 - 0.05)
  }))

  it.effect('uses the host jump speed with gravity', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose: { ...spawnPose, feetPosition: fixturePosition(2.5, 64, 4.5) } })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
    yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 }, jump: true })
    expect((yield* runtime.observe).velocity.y).toBeCloseTo(5 - 9.82 * 0.05)
  }))

  it.effect('uses the host sprint speed for movement', () => Effect.gen(function* () {
    const run = (sprint: boolean) => Effect.gen(function* () {
      const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose: { ...spawnPose, feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: -Math.PI / 2 } })
      const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
      for (let i = 0; i < 10; i += 1) yield* runtime.tick({ ...input, sprint })
      return Math.abs((yield* runtime.observe).velocity.x)
    })
    const walking = yield* run(false)
    const sprinting = yield* run(true)
    expect(walking).toBeGreaterThan(0)
    expect(sprinting / walking).toBeCloseTo(5.612 / 4.3)
  }))

  it.effect('does not step over a full block at the host step height', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof stone>()
    for (let x = 0; x < 8; x += 1) for (let z = 0; z < 8; z += 1) blocks.set(`${x},63,${z}`, stone)
    blocks.set('4,64,4', stone)
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0'] },
      spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: -Math.PI / 2, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
    for (let i = 0; i < 30; i += 1) yield* runtime.tick(input)
    expect((yield* runtime.observe).pose.feetPosition.x).toBeLessThanOrEqual(3.70001)
  }))

  it.effect('retains a physics window until the next tick', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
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

  it.effect('persists player service operations through the coordinator', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
    const player = makeOwnerPlayer(runtime.coordinator)
    yield* player.look(0.5, 0.25)
    expect((yield* player.pose).yawRadians).toBe(0.5)
    yield* player.setDimension('nether')
    expect(yield* player.dimension).toBe('nether')
    yield* player.restore(spawnPose, 'overworld')
    expect(yield* player.pose).toEqual(spawnPose)
    const camera = yield* Effect.provide(player.cameraPose, FrameServicesLayer)
    expect(camera.position).toEqual(fixturePosition(2.5, 67.62, 4.5))
    expect(camera.yawRadians).toBe(0)
    const expected = { pose: { feetPosition: { dimension: 'overworld', ...spawnPose.feetPosition }, yawRadians: 0, pitchRadians: 0 } }
    const snapshot = yield* Effect.provideService(player.snapshot, WorldCommitCoordinator, runtime.coordinator)
    expect(snapshot.state).toEqual(expected)
    expect(yield* player.replicatedCandidate).toEqual(expected)
    const revision = yield* runtime.coordinator.revision
    const dimensionRevision = yield* runtime.coordinator.dimensionRevision('overworld')
    yield* Effect.provideService(player.submitReplicatedCandidate(revision, dimensionRevision), WorldCommitCoordinator, runtime.coordinator)
    yield* player.reset
    expect(yield* player.dimension).toBe('overworld')
  }))

  it.effect('reads and writes block state and rejects stale or unloaded writes', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
    const position = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(4))
    const unloaded = blockPosition(BlockAxis(16), BlockAxis(64), BlockAxis(4))
    const crop = Option.getOrThrow(blockIdOf('wheat_crop'))
    const state = Result.getOrThrow(defaultBlockState(crop))
    const adapter = runtimeBlockStateWorld(world.chunkStore, runtime.coordinator)
    const revision = yield* runtime.coordinator.revision
    const stale = adapter.forDimension('overworld', [], revision)
    const port = adapter.forDimension('overworld')
    expect((yield* port.read(position))._tag).toBe('Found')
    expect(yield* port.read(unloaded)).toEqual({ _tag: 'Unavailable', reason: 'ChunkNotLoaded' })
    expect(yield* port.write([{ position, block: crop, state }])).toEqual({ _tag: 'Written' })
    expect(yield* stale.write([{ position, block: crop, state }])).toEqual({ _tag: 'Unsupported', operation: 'writeState' })
    expect(yield* port.write([{ position: unloaded, block: crop, state }])).toEqual({ _tag: 'Unsupported', operation: 'writeState' })
    expect((yield* Effect.exit(port.write([])))._tag).toBe('Failure')
    expect((yield* port.read(position))._tag).toBe('Found')
  }))

  it.effect('applies the first drowning damage as two health points', () => Effect.gen(function* () {
    const water = Option.getOrThrow(blockIdOf('water'))
    const blocks = new Map<string, typeof water>()
    for (let y = 0; y < 256; y += 1) blocks.set(`2,${y},4`, water)
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0'] },
      spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
    let health = 20
    for (let i = 0; i < 330 && health === 20; i += 1) {
      yield* runtime.tick({ ...input, movement: { forward: 0, strafe: 0 } })
      health = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
    }
    expect(health).toBe(18)
  }))

  it.effect('resets velocity after leaving water and applies drowning damage', () => Effect.gen(function* () {
    const water = Option.getOrThrow(blockIdOf('water'))
    const blocks = new Map<string, typeof water>()
    for (let y = 0; y < 256; y += 1) blocks.set(`2,${y},4`, water)
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0'] },
      spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
    const still = { ...input, movement: { forward: 0, strafe: 0 } }
    for (let i = 0; i < 340; i += 1) yield* runtime.tick(still)
    expect((yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints).toBeLessThan(20)
    const feetY = Math.floor((yield* runtime.observe).pose.feetPosition.y)
    for (let y = feetY; y <= feetY + 2; y += 1) {
      yield* world.chunkStore.setBlock(blockPosition(BlockAxis(2), BlockAxis(y), BlockAxis(4)), stone)
    }
    yield* runtime.tick(still)
    expect(yield* Ref.get(runtime.sim.velocity)).toEqual({ x: 0, y: 0, z: 0 })
  }))

  it.effect('suppresses swimming movement when a pearl teleports the player', () => Effect.gen(function* () {
    const water = Option.getOrThrow(blockIdOf('water'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks: new Map([['2,64,4', water], ['2,65,4', water]]), loaded: ['0,0'] },
      spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
    yield* requestEnderPearlThrow(runtime.state, { requestId: 'pearl', dirX: 0, dirY: 0, dirZ: 1, hitDistance: 2, inventory: { mode: 'creative', slotIndex: 0 } })
    yield* runtime.tick({ ...input, jump: true })
    const result = yield* runtime.observe
    expect(result.pose.feetPosition).toEqual(fixturePosition(2.5, 64, 6.5))
  }))

  it.effect('disables physics after death and accepts sprint input', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
    yield* runtime.tick({ ...input, sprint: true })
    const before = yield* runtime.observe
    yield* runtime.state.survivalHunger.damage({ amount: 100, cause: 'generic' })
    yield* runtime.tick(input)
    expect((yield* runtime.observe).pose).toEqual(before.pose)
  }))

  it.effect('retains weather when the weather stage rejects its input', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
    const invalid = { weather: 'clear' as const, remainingSecs: -1 }
    yield* Ref.set(runtime.state.weather, invalid)
    yield* runtime.tick(input)
    expect(yield* Ref.get(runtime.state.weather)).toEqual(invalid)
    expect(yield* Ref.get(runtime.state.operationFailures)).toHaveLength(1)
  }))

  it.effect('samples an unregistered block without treating it as solid', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    yield* injectRawBlockId(world.chunkStore, blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(4)), BlockId(65535))
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
    expect(runtime.physics.resolve.blockPropertiesAt(BlockAxis(2), BlockAxis(64), BlockAxis(4))).toEqual(Result.succeed(null))
  }))

  it.effect('rejects a chunk changed between preparation and publication', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const position = blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(4))
    const store = world.chunkStore
    const concurrentStore = {
      ...store,
      publish: (prepared: Parameters<typeof store.publish>[0]) => Effect.gen(function* () {
        yield* Effect.orDie(store.setBlock(position, stone))
        return yield* store.publish(prepared)
      }),
    }
    const coordinator = yield* makeWorldCommitCoordinator({
      world: Schema.decodeUnknownSync(WorldIdSchema)('headless-race'),
      owners: GAMEPLAY_OWNER_REGISTRATIONS,
      chunkStores: { forDimension: () => concurrentStore },
    })
    const crop = Option.getOrThrow(blockIdOf('wheat_crop'))
    const state = Result.getOrThrow(defaultBlockState(crop))
    const port = runtimeBlockStateWorld(store, coordinator).forDimension('overworld')
    const result = yield* Effect.exit(port.write([{ position, block: crop, state }]))
    expect(result._tag).toBe('Failure')
    expect((yield* store.getBlock(position))).toEqual({ _tag: 'Block', block: stone })
  }))

  it.effect('treats unloaded cells as solid for collision and empty for environment sampling', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42))
    const x = BlockAxis(16)
    const y = BlockAxis(64)
    const z = BlockAxis(0)
    const collision = runtime.physics.resolve.blockPropertiesAt(x, y, z)
    expect(Result.isSuccess(collision)).toBe(true)
    if (Result.isSuccess(collision)) expect(collision.success?.collisionShape).toBe('full')
    expect(runtime.physics.resolve.environment.blockAt(x, y, z)).toEqual(Result.succeed(null))
  }))
})
