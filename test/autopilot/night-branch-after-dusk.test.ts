import { expect, it } from '@effect/vitest'
import { InterpolationFraction, RandomSeed, StackCount, blockIdOf, type BlockId } from '@nerima-games/mc-kernel'
import { itemStack } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { runShelterPolicy } from '../../apps/progression-bot/night-branches.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../../src/headless/runtime.js'
import { position } from '../support/coordinate-fixtures.js'

it.effect('records survival when shelter construction finishes after night begins', () => Effect.gen(function* () {
  const blocks = new Map<string, BlockId>()
  const dirt = Option.getOrThrow(blockIdOf('dirt'))
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 56; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, dirt)
  const world = yield* makeInMemoryWorld<MobBehaviour>({
    world: { blocks, loaded: ['0,0'] },
    inventory: [Result.getOrThrow(itemStack('stone_pickaxe', StackCount(1))), Result.getOrThrow(itemStack('dirt', StackCount(16)))],
    spawnPose: { feetPosition: position(6.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 },
  })
  yield* world.time.setTimeOfDay(InterpolationFraction(0.749))
  const stores = { forDimension: () => world.chunkStore }
  const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
  let ticks = 0
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    yield* real.tick(input)
    ticks += 1
    if (ticks === 1) yield* Effect.orDie(world.time.setTimeOfDay(InterpolationFraction(0.751)))
    if (ticks === 250) yield* Effect.orDie(world.time.setTimeOfDay(InterpolationFraction(0.249)))
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
  const result = yield* runShelterPolicy({ runtime, stores, store: world.chunkStore }, true)
  expect(result.shelter?.closedAtEnd).toBe(true)
  expect(result.nightEnd?.status).toBe('observed')
  expect(result.death).toEqual({ status: 'observed', value: false })
}))

it.effect('does not count a death at night when no shelter was built', () => Effect.gen(function* () {
  const world = yield* makeInMemoryWorld<MobBehaviour>({ spawnPose: { feetPosition: position(6.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
  yield* world.time.setTimeOfDay(InterpolationFraction(0.749))
  const stores = { forDimension: () => world.chunkStore }
  const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
  let ticks = 0
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    yield* real.tick(input)
    ticks += 1
    if (ticks === 1) yield* Effect.orDie(world.time.setTimeOfDay(InterpolationFraction(0.751)))
    if (ticks === 2) yield* real.state.survivalHunger.damage({ amount: 20, cause: 'generic' })
    if (ticks === 3) yield* Effect.orDie(world.time.setTimeOfDay(InterpolationFraction(0.249)))
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
  const result = yield* runShelterPolicy({ runtime, stores, store: world.chunkStore })
  expect(result.shelter).toBeUndefined()
  expect(result.death.status).toBe('unmeasurable')
}))
