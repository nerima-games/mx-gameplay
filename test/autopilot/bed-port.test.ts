import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, EntityHealthPoints, InterpolationFraction, RandomSeed, blockIdOf, blockPosition, type BlockId } from '@nerima-games/mc-kernel'
import { EntityKind } from '@nerima-games/mc-sim'
import { Effect, Option, Ref } from 'effect'
import { executeHeadless } from '../../apps/progression-bot/headless-executor.js'
import { DAWN_FRACTION, DUSK_FRACTION } from '../../src/domain/day-night.js'
import { hostileMobSnapshot, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessBedPort } from '../../src/headless/bed.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { position } from '../support/coordinate-fixtures.js'

const NIGHT = 0.8
const near = blockPosition(BlockAxis(3), BlockAxis(64), BlockAxis(4))
const far = blockPosition(BlockAxis(14), BlockAxis(64), BlockAxis(14))

/** A flat floor with a bed beside the player and another out of reach; the clock starts at the given fraction of the day. */
const makeBedroom = (timeOfDay: number, zombies: ReadonlyArray<readonly [number, number]> = [], animals: ReadonlyArray<readonly [string, number, number]> = [], options: Readonly<{ blocked?: boolean; dimension?: 'overworld' | 'nether' | 'end' }> = {}) => Effect.gen(function* () {
  const id = (name: 'stone' | 'bed') => Option.getOrThrow(blockIdOf(name))
  const blocks = new Map<string, BlockId>()
  for (let x = 0; x <= 15; x += 1) for (let z = 0; z <= 15; z += 1) blocks.set(`${x},63,${z}`, id('stone'))
  for (const cell of [near, far]) blocks.set(`${cell.x},${cell.y},${cell.z}`, id('bed'))
  if (options.blocked === true) blocks.set(`${near.x},${near.y + 1},${near.z}`, id('stone'))
  const world = yield* makeInMemoryWorld<MobBehaviour>({ dimension: options.dimension ?? 'overworld', world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(2.5, 64, 4.5), yawRadians: 0, pitchRadians: 0 } })
  yield* world.time.setTimeOfDay(InterpolationFraction(timeOfDay))
  for (const [x, z] of zombies) yield* world.entities.spawn({ kind: EntityKind('zombie'), feetPosition: position(x, 64, z), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
  for (const [kind, x, z] of animals) yield* world.entities.spawn({ kind: EntityKind(kind), feetPosition: position(x, 64, z), healthPoints: EntityHealthPoints(10), behaviour: hostileMobSnapshot(undefined) })
  const stores = { forDimension: () => world.chunkStore }
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(7), stores)
  return { world, stores, runtime }
})

describe('headless bed port', () => {
  it.effect('refuses to sleep in daylight and leaves the clock alone', () => Effect.gen(function* () {
    const { runtime, world } = yield* makeBedroom(0.3)
    expect(yield* runtime.bed.sleep(near)).toEqual({ _tag: 'SleepRejected', reason: 'not-night-or-thunder' })
    expect(yield* world.time.timeOfDay).toBeCloseTo(0.3, 6)
  }))

  it.effect('refuses to sleep while a hostile stands within eight blocks', () => Effect.gen(function* () {
    const { runtime } = yield* makeBedroom(NIGHT, [[6.5, 6.5]])
    expect(yield* runtime.bed.sleep(near)).toEqual({ _tag: 'SleepRejected', reason: 'danger-nearby' })
  }))

  it.effect('refuses a bed with a solid block above it', () => Effect.gen(function* () {
    const { runtime } = yield* makeBedroom(NIGHT, [], [], { blocked: true })
    expect(yield* runtime.bed.sleep(near)).toEqual({ _tag: 'SleepRejected', reason: 'obstructed' })
  }))

  it.effect('refuses a bed in the Nether', () => Effect.gen(function* () {
    const { runtime } = yield* makeBedroom(NIGHT, [], [], { dimension: 'nether' })
    expect(yield* runtime.bed.sleep(near)).toEqual({ _tag: 'SleepRejected', reason: 'wrong-dimension' })
  }))

  it.effect('ignores a hostile beyond eight blocks and sleeps until dawn after the two-second wait', () => Effect.gen(function* () {
    const { runtime, world } = yield* makeBedroom(NIGHT, [[14.5, 14.5]])
    const before = yield* Ref.get(runtime.state.tickCount)
    expect(yield* runtime.bed.sleep(near)).toMatchObject({ _tag: 'SleepAccepted' })
    const waited = (yield* Ref.get(runtime.state.tickCount)) - before
    expect(waited).toBeGreaterThanOrEqual(40)
    expect(waited).toBeLessThanOrEqual(42)
    expect(yield* world.time.timeOfDay).toBeCloseTo(DAWN_FRACTION, 6)
  }))

  it.effect('sleeps with a sheep and a cow standing beside the bed', () => Effect.gen(function* () {
    const { runtime, world } = yield* makeBedroom(NIGHT, [], [['sheep', 3.5, 5.5], ['cow', 4.5, 4.5]])
    expect(yield* runtime.bed.sleep(near)).toMatchObject({ _tag: 'SleepAccepted' })
    expect(yield* world.time.timeOfDay).toBeCloseTo(DAWN_FRACTION, 6)
  }))

  it.effect('wakes with Interrupted when a hostile closes in during the wait and keeps the night', () => Effect.gen(function* () {
    const { runtime, world } = yield* makeBedroom(NIGHT, [[12.5, 4.5]])
    const before = yield* Ref.get(runtime.state.tickCount)
    expect(yield* runtime.bed.sleep(near)).toEqual({ _tag: 'Interrupted' })
    expect((yield* Ref.get(runtime.state.tickCount)) - before).toBeLessThan(40)
    expect(yield* world.time.timeOfDay).toBeGreaterThan(DUSK_FRACTION)
  }))

  it.effect('reports NotABed for any other cell and OutOfReach for a bed too far away', () => Effect.gen(function* () {
    const { runtime } = yield* makeBedroom(NIGHT)
    expect(yield* runtime.bed.sleep(blockPosition(BlockAxis(4), BlockAxis(63), BlockAxis(4)))).toEqual({ _tag: 'NotABed' })
    expect(yield* runtime.bed.sleep(far)).toEqual({ _tag: 'SleepRejected', reason: 'too-far' })
  }))

  it.effect('reports an unloaded target as a read failure', () => Effect.gen(function* () {
    const { runtime } = yield* makeBedroom(NIGHT)
    expect(yield* runtime.bed.sleep(blockPosition(BlockAxis(80), BlockAxis(64), BlockAxis(80)))).toMatchObject({ _tag: 'Failed' })
  }))

  it.effect('reports an unavailable cell above the bed as a read failure', () => Effect.gen(function* () {
    const { runtime, world } = yield* makeBedroom(NIGHT)
    const unavailable = yield* world.chunkStore.getBlock(blockPosition(BlockAxis(80), BlockAxis(64), BlockAxis(80)))
    const store = { ...world.chunkStore, getBlock: (at: typeof near) => at.y === near.y + 1
      ? Effect.succeed(unavailable) : world.chunkStore.getBlock(at) }
    const bed = makeHeadlessBedPort({ coordinator: runtime.coordinator, stores: { forDimension: () => store }, time: world.time, weather: runtime.state.weather, tick: runtime.tick })
    expect(yield* bed.sleep(near)).toEqual({ _tag: 'Failed', cause: unavailable })
  }))
})

describe('UseBlock executor', () => {
  it.effect('maps each sleep result to an outcome', () => Effect.gen(function* () {
    const { runtime, stores, world } = yield* makeBedroom(0.3)
    expect(yield* executeHeadless(runtime, stores, { _tag: 'UseBlock', target: near })).toMatchObject({ _tag: 'Failed', reason: 'Blocked', cause: { _tag: 'SleepRejected', reason: 'not-night-or-thunder' } })
    expect(yield* executeHeadless(runtime, stores, { _tag: 'UseBlock', target: far })).toMatchObject({ _tag: 'Failed', reason: 'Blocked', cause: { _tag: 'SleepRejected', reason: 'not-night-or-thunder' } })
    expect(yield* executeHeadless(runtime, stores, { _tag: 'UseBlock', target: blockPosition(BlockAxis(4), BlockAxis(63), BlockAxis(4)) })).toEqual({ _tag: 'Failed', reason: 'Unavailable' })
    yield* world.time.setTimeOfDay(InterpolationFraction(NIGHT))
    expect(yield* executeHeadless(runtime, stores, { _tag: 'UseBlock', target: far })).toEqual({ _tag: 'Failed', reason: 'OutOfReach' })
    expect(yield* executeHeadless(runtime, stores, { _tag: 'UseBlock', target: near })).toEqual({ _tag: 'Completed' })
  }))

  it.effect('maps a hostile closing in during the wait to Failed with reason Blocked', () => Effect.gen(function* () {
    const { runtime, stores } = yield* makeBedroom(NIGHT, [[12.5, 4.5]])
    expect(yield* executeHeadless(runtime, stores, { _tag: 'UseBlock', target: near })).toEqual({ _tag: 'Failed', reason: 'Blocked', cause: { _tag: 'Interrupted' } })
  }))
})

describe('headless bed port failures', () => {
  it.effect('reports a failing tick during the wait as Failed with its cause', () => Effect.gen(function* () {
    const { runtime, world, stores } = yield* makeBedroom(NIGHT)
    const bed = makeHeadlessBedPort({ coordinator: runtime.coordinator, stores, time: world.time, weather: runtime.state.weather, tick: () => Effect.fail('tick refused') })
    expect(yield* bed.sleep(near)).toEqual({ _tag: 'Failed', cause: 'tick refused' })
    expect(yield* world.time.timeOfDay).toBeCloseTo(NIGHT, 6)
  }))
})
