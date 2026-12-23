import { describe, expect, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import { EntityHealthPoints, PositionAxis, RandomSeed, blockIdOf, position } from '@nerima-games/mc-kernel'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import { hostileMobSnapshot, type MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { ZOMBIE_KIND } from '../src/domain/mob/hostile-combat.js'
import { makeHeadlessRuntime } from '../src/headless/runtime.js'
import { exploreForFirstLog, observeNight } from '../scripts/balance/observation.js'
import type { Trial } from '../scripts/balance/progression.js'
import { aggregatePolicyShards, type PolicyShard } from '../scripts/balance/shards.js'

const stone = Option.getOrThrow(blockIdOf('stone'))
const log = Option.getOrThrow(blockIdOf('oak_log'))

describe('balance observation', () => {
  it.effect('requires observing dusk before reporting zero damage', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof stone>([['2,63,4', stone]])
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(PositionAxis(2.5), PositionAxis(64), PositionAxis(4.5)), yawRadians: 0, pitchRadians: 0 } })
    yield* world.time.restore({ ticks: 16799, dayLengthTicks: 24000 })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const result = yield* observeNight(runtime, 3)
    expect(result.damageBeforeDusk).toEqual({ status: 'observed', value: 0 })
    expect(result.nightDeath.status).toBe('unobserved')
  }))

  it.effect('distinguishes hostile damage before and at dusk', () => Effect.gen(function* () {
    for (const [initialTick, expected] of [[16799, 1], [16800, 0]] as const) {
      const blocks = new Map<string, typeof stone>([['2,63,4', stone], ['3,63,4', stone]])
      const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(PositionAxis(2.5), PositionAxis(64), PositionAxis(4.5)), yawRadians: 0, pitchRadians: 0 } })
      yield* world.time.restore({ ticks: initialTick, dayLengthTicks: 24000 })
      yield* world.entities.spawn({ kind: ZOMBIE_KIND, feetPosition: position(PositionAxis(3.25), PositionAxis(64), PositionAxis(4.5)), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
      const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
      const result = yield* observeNight(runtime, 3)
      expect(result.damageBeforeDusk).toEqual({ status: 'observed', value: expected })
    }
  }))

  it.effect('checkpoints known hostile damage before the observation completes', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof stone>([['2,63,4', stone], ['3,63,4', stone]])
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(PositionAxis(2.5), PositionAxis(64), PositionAxis(4.5)), yawRadians: 0, pitchRadians: 0 } })
    yield* world.time.restore({ ticks: 16799, dayLengthTicks: 24000 })
    yield* world.entities.spawn({ kind: ZOMBIE_KIND, feetPosition: position(PositionAxis(3.25), PositionAxis(64), PositionAxis(4.5)), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const checkpoints: number[] = []
    yield* observeNight(runtime, 3, undefined, (count) => { checkpoints.push(count) })
    expect(checkpoints).toContain(1)
  }))

  it.effect('records the actual first-night transition and leaves an interrupted night unknown', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof stone>([['2,63,4', stone]])
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(PositionAxis(2.5), PositionAxis(64), PositionAxis(4.5)), yawRadians: 0, pitchRadians: 0 } })
    yield* world.time.restore({ ticks: 17999, dayLengthTicks: 24000 })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const result = yield* observeNight(runtime, 3)
    expect(result.firstNight).toEqual({ status: 'observed', value: 2 })
    expect(result.nightEnd.status).toBe('unobserved')
  }))

  it.effect('does not acquire a log behind a collision wall', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof stone>()
    for (let x = 0; x < 16; x += 1) {
      for (let z = 0; z < 7; z += 1) blocks.set(`${x},63,${z}`, stone)
      for (let y = 64; y < 68; y += 1) blocks.set(`${x},${y},3`, stone)
    }
    blocks.set('2,65,1', log)
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(PositionAxis(2.5), PositionAxis(64), PositionAxis(4.5)), yawRadians: 0, pitchRadians: 0 } })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const result = yield* exploreForFirstLog(runtime, world.chunkStore, 40)
    expect(result.firstLog.status).toBe('exploration-failed')
    expect(result.operations.some((entry) => entry.result === 'blocked')).toBe(true)
    expect(result.operations.every((entry) => entry.position.z >= 4.299)).toBe(true)
  }))

  it.effect('moves through the runtime and acquires a visible nearby log', () => Effect.gen(function* () {
    const blocks = new Map<string, typeof stone>()
    for (let x = 0; x < 6; x += 1) for (let z = 0; z < 7; z += 1) blocks.set(`${x},63,${z}`, stone)
    blocks.set('2,65,1', log)
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(PositionAxis(2.5), PositionAxis(64), PositionAxis(4.5)), yawRadians: 0, pitchRadians: 0 } })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    const result = yield* exploreForFirstLog(runtime, world.chunkStore, 160)
    expect(result.firstLog.status).toBe('observed')
    expect(result.operations.some((entry) => entry.intent === 'move')).toBe(true)
  }))
})

it.effect('attributes a death after entering night to the night', () => Effect.gen(function* () {
  const blocks = new Map<string, typeof stone>([['2,63,4', stone]])
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(PositionAxis(2.5), PositionAxis(64), PositionAxis(4.5)), yawRadians: 0, pitchRadians: 0 } })
  yield* world.time.restore({ ticks: 17999, dayLengthTicks: 24000 })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
  let ticks = 0
  const controlled = { ...runtime, tick: (input: Parameters<typeof runtime.tick>[0]) => Effect.gen(function* () {
    yield* runtime.tick(input)
    ticks += 1
    if (ticks === 3) yield* runtime.state.survivalHunger.damage({ amount: 20, cause: 'generic' })
  }) }
  const result = yield* observeNight(controlled, 4)
  expect(result.firstNight).toEqual({ status: 'observed', value: 2 })
  expect(result.nightDeath).toEqual({ status: 'observed', value: true })
}))

it.effect('does not attribute a dusk death to the night', () => Effect.gen(function* () {
  const blocks = new Map<string, typeof stone>([['2,63,4', stone]])
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(PositionAxis(2.5), PositionAxis(64), PositionAxis(4.5)), yawRadians: 0, pitchRadians: 0 } })
  yield* world.time.restore({ ticks: 16801, dayLengthTicks: 24000 })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
  yield* runtime.state.survivalHunger.damage({ amount: 20, cause: 'generic' })
  const result = yield* observeNight(runtime, 1)
  expect(result.died).toBe(true)
  expect(result.nightDeath).toEqual({ status: 'unobserved', reason: 'player died before night' })
}))

it.effect('reports death when exploration reaches zero health', () => Effect.gen(function* () {
  const blocks = new Map<string, typeof stone>([['2,63,4', stone]])
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(PositionAxis(2.5), PositionAxis(64), PositionAxis(4.5)), yawRadians: 0, pitchRadians: 0 } })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
  yield* runtime.state.survivalHunger.damage({ amount: 20, cause: 'generic' })
  const result = yield* exploreForFirstLog(runtime, world.chunkStore, 1)
  expect((yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints).toBe(0)
  expect(result.firstLog.status).toBe('death')
}))

it.effect('follows the clock past a death at night to the end of the night, and counts nothing else', () => Effect.gen(function* () {
  const blocks = new Map<string, typeof stone>([['2,63,4', stone]])
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(PositionAxis(2.5), PositionAxis(64), PositionAxis(4.5)), yawRadians: 0, pitchRadians: 0 } })
  yield* world.time.restore({ ticks: 17999, dayLengthTicks: 24000 })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
  let ticks = 0
  const controlled = { ...runtime, tick: (input: Parameters<typeof runtime.tick>[0]) => Effect.gen(function* () {
    yield* runtime.tick(input)
    ticks += 1
    if (ticks === 3) yield* runtime.state.survivalHunger.damage({ amount: 20, cause: 'generic' })
    if (ticks === 4) yield* Effect.orDie(world.time.restore({ ticks: 29998, dayLengthTicks: 24000 }))
  }) }
  const result = yield* observeNight(controlled, 100, undefined, undefined, true)
  expect(result.nightDeath).toEqual({ status: 'observed', value: true })
  expect(result.nightEnd.status).toBe('observed')
  expect(result.operations).toHaveLength(3)
  expect(ticks).toBeLessThan(10)
}))

it.effect('judges bed when a shelter trial died at night but its night end was observed', () => Effect.sync(() => {
  const observed = <T>(value: T) => ({ status: 'observed' as const, value })
  const sample: Trial = {
    seed: 0, trialId: 'seed-0', complete: true,
    goals: { 'first-log': observed(1), 'wooden-pickaxe': observed(1), 'stone-tools': observed(1), 'first-cooked-food': observed(1), 'first-night': observed(10000), 'first-iron': observed(1), bed: observed(1) },
    nightEndTick: observed(20000), damageBeforeDusk: observed(0), shelterDeath: observed(false), exposedDeath: observed(false), shelterOrigin: 'initial', exposedOrigin: 'initial', operations: [],
  }
  const bed = (nightEndTick: Trial['nightEndTick']) => {
    const shards = (['shelter', 'exposed'] as const).map((policy): PolicyShard => ({
      schemaVersion: 1, policy, start: 0, end: 10000, complete: true,
      trials: Array.from({ length: 10000 }, (_, seed) => {
        const died = policy === 'shelter' && seed === 0
        return { seed, status: died ? 'dead' as const : 'measured' as const, observation: { ...sample, seed, trialId: `seed-${seed}`, ...(died ? { shelterDeath: observed(true), nightEndTick } : {}) } }
      }),
    }))
    const bots = Array.from({ length: 20 }, (_, seed) => ({ ...sample, seed, trialId: `bot-${seed}` }))
    const result = aggregatePolicyShards(0, 10000, shards, bots)
    return result.ok ? result.results.bed.verdict : result.error
  }
  expect(bed(observed(20000))).toBe('pass')
  expect(bed({ status: 'unobserved', reason: 'night did not end' })).toBe('unmeasurable')
}))
