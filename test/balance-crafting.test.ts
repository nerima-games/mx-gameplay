import { expect, it } from '@effect/vitest'
import { PositionAxis, RandomSeed, blockIdOf, position } from '@nerima-games/mc-kernel'
import { PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option } from 'effect'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { makeHeadlessRuntime } from '../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../src/stages/gameplay-owner-registrations.js'
import { countPlayerStorageItem } from '../scripts/balance/gameplay-harness.js'
import { craftWoodenPickaxe } from '../scripts/balance/crafting.js'
import { exploreForFirstLog } from '../scripts/balance/observation.js'

it.effect('crafts a wooden pickaxe through the headless port using owned materials and a placed table', () => Effect.gen(function* () {
  const stone = Option.getOrThrow(blockIdOf('stone'))
  const blocks = new Map<string, typeof stone>()
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) blocks.set(`${x},63,${z}`, stone)
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(PositionAxis(8.5), PositionAxis(64), PositionAxis(8.5)), yawRadians: 0, pitchRadians: 0 } })
  yield* world.inventory.add('oak_log', 3)
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
  const result = yield* craftWoodenPickaxe(runtime, world.chunkStore)
  expect(result.goal.status, JSON.stringify(result.goal)).toBe('observed')
  const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
  expect(countPlayerStorageItem(storage.state, 'wooden_pickaxe')).toBe(1)
  expect(result.operations.some((operation) => operation.intent === 'place')).toBe(true)
}))

it.effect('does not invent missing ingredients', () => Effect.gen(function* () {
  const world = yield* makeInMemoryWorld<MobBehaviour>()
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
  const result = yield* craftWoodenPickaxe(runtime, world.chunkStore)
  expect(result.goal.status).toBe('unmeasurable')
}))

it.effect('crafts a wooden pickaxe from mixed log species', () => Effect.gen(function* () {
  const stone = Option.getOrThrow(blockIdOf('stone'))
  const blocks = new Map<string, typeof stone>()
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) blocks.set(`${x},63,${z}`, stone)
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(PositionAxis(8.5), PositionAxis(64), PositionAxis(8.5)), yawRadians: 0, pitchRadians: 0 } })
  for (const log of ['spruce_log', 'jungle_log', 'acacia_log'] as const) yield* world.inventory.add(log, 1)
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
  const result = yield* craftWoodenPickaxe(runtime, world.chunkStore)
  expect(result.goal.status, JSON.stringify(result.goal)).toBe('observed')
  const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
  expect(countPlayerStorageItem(storage.state, 'wooden_pickaxe')).toBe(1)
}))

it.effect('requires all requested logs before starting the pickaxe recipe', () => Effect.gen(function* () {
  const world = yield* makeInMemoryWorld<MobBehaviour>()
  yield* world.inventory.add('oak_log', 1)
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
  const result = yield* craftWoodenPickaxe(runtime, world.chunkStore)
  expect(result.goal).toEqual({ status: 'unmeasurable', reason: '木材の探索・取得が不足' })
  const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
  expect(countPlayerStorageItem(storage.state, 'oak_log')).toBe(1)
}))

it.effect('explores and mines the logs before crafting the wooden pickaxe', () => Effect.gen(function* () {
  const stone = Option.getOrThrow(blockIdOf('stone'))
  const log = Option.getOrThrow(blockIdOf('oak_log'))
  const blocks = new Map<string, typeof stone>()
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) blocks.set(`${x},63,${z}`, stone)
  for (const z of [1, 2, 3]) blocks.set(`8,65,${z}`, log)
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(PositionAxis(8.5), PositionAxis(64), PositionAxis(7.5)), yawRadians: 0, pitchRadians: 0 } })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
  const first = yield* exploreForFirstLog(runtime, world.chunkStore, 200)
  expect(first.firstLog.status).toBe('observed')
  const more = yield* exploreForFirstLog(runtime, world.chunkStore, 600, 3)
  expect(more.firstLog.status).toBe('observed')
  const result = yield* craftWoodenPickaxe(runtime, world.chunkStore)
  expect(result.goal.status, JSON.stringify(result.goal)).toBe('observed')
  const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
  expect(countPlayerStorageItem(storage.state, 'wooden_pickaxe')).toBe(1)
}))
