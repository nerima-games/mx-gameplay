import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, BlockId, WorldIdSchema, blockIdOf, blockPosition, defaultBlockState } from '@nerima-games/mc-kernel'
import { Effect, Option, Ref, Result, Schema } from 'effect'
import { WorldCommitCoordinator, makeCropService, makeWorldCommitCoordinator, simStages } from '@nerima-games/mc-sim'
import { gameplayStages } from '../src/stages/gameplay-stages.js'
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
    const runtime = yield* makeHeadlessRuntime(world, 42)
    const player = makeOwnerPlayer(runtime.coordinator)
    const crops = yield* makeCropService()
    expect(simStages(runtime.sim, world.time, player, crops).map((stage) => stage.id)).toEqual([
      'sim:physics',
    ])
    expect(gameplayStages(
      runtime.state, world.chunkStore, world.entities, undefined, undefined, world.time,
      undefined, { droppedItemPickup: false, mobSimulation: true },
    ).map((stage) => stage.id)).toEqual([
      'gameplay:vehicles', 'gameplay:interactions', 'gameplay:block-state-rules',
      'gameplay:fire', 'gameplay:survival-hunger', 'gameplay:entities', 'gameplay:ender-dragon',
      'gameplay:fluids', 'gameplay:time-weather',
    ])
  }))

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
      spawnPose: { feetPosition: fixturePosition(14.5, 64, 8.5), yawRadians: -Math.PI / 2, pitchRadians: 0 },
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
      spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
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

  it.effect('persists player service operations through the coordinator', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, 42)
    const player = makeOwnerPlayer(runtime.coordinator)
    yield* player.look(0.5, 0.25)
    expect((yield* player.pose).yawRadians).toBe(0.5)
    yield* player.setDimension('nether')
    expect(yield* player.dimension).toBe('nether')
    yield* player.restore(spawnPose, 'overworld')
    expect(yield* player.pose).toEqual(spawnPose)
    expect(yield* Effect.provide(player.cameraPose, FrameServicesLayer)).toBeDefined()
    const snapshot = yield* Effect.provideService(player.snapshot, WorldCommitCoordinator, runtime.coordinator)
    expect(yield* player.replicatedCandidate).toEqual(snapshot.state)
    const revision = yield* runtime.coordinator.revision
    const dimensionRevision = yield* runtime.coordinator.dimensionRevision('overworld')
    yield* Effect.provideService(player.submitReplicatedCandidate(revision, dimensionRevision), WorldCommitCoordinator, runtime.coordinator)
    yield* player.reset
    expect(yield* player.dimension).toBe('overworld')
  }))

  it.effect('reads and writes block state and rejects stale or unloaded writes', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, 42)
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

  it.effect('resets velocity after leaving water and applies drowning damage', () => Effect.gen(function* () {
    const water = Option.getOrThrow(blockIdOf('water'))
    const blocks = new Map<string, typeof water>()
    for (let y = 0; y < 256; y += 1) blocks.set(`2,${y},4`, water)
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0'] },
      spawnPose: { feetPosition: fixturePosition(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 },
    })
    const runtime = yield* makeHeadlessRuntime(world, 42)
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
    const runtime = yield* makeHeadlessRuntime(world, 42)
    yield* requestEnderPearlThrow(runtime.state, { requestId: 'pearl', dirX: 0, dirY: 0, dirZ: 1, hitDistance: 2, inventory: { mode: 'creative', slotIndex: 0 } })
    yield* runtime.tick({ ...input, jump: true })
    const result = yield* runtime.observe
    expect(result.pose.feetPosition).toEqual(fixturePosition(2.5, 64, 6.5))
  }))

  it.effect('disables physics after death and accepts sprint input', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, 42)
    yield* runtime.tick({ ...input, sprint: true })
    const before = yield* runtime.observe
    yield* runtime.state.survivalHunger.damage({ amount: 100, cause: 'generic' })
    yield* runtime.tick(input)
    expect((yield* runtime.observe).pose).toEqual(before.pose)
  }))

  it.effect('retains weather when the weather stage rejects its input', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    const runtime = yield* makeHeadlessRuntime(world, 42)
    const invalid = { weather: 'clear' as const, remainingSecs: -1 }
    yield* Ref.set(runtime.state.weather, invalid)
    yield* runtime.tick(input)
    expect(yield* Ref.get(runtime.state.weather)).toEqual(invalid)
    expect(yield* Ref.get(runtime.state.operationFailures)).toHaveLength(1)
  }))

  it.effect('samples an unregistered block without treating it as solid', () => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: contents(), spawnPose })
    yield* injectRawBlockId(world.chunkStore, blockPosition(BlockAxis(2), BlockAxis(64), BlockAxis(4)), BlockId(65535))
    const runtime = yield* makeHeadlessRuntime(world, 42)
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
