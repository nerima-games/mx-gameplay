import { expect, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import { PositionAxis, RandomSeed, blockIdOf, position } from '@nerima-games/mc-kernel'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { makeHeadlessRuntime } from '../src/headless/runtime.js'
import { constructShelter } from '../scripts/balance/shelter.js'

it.effect('builds a closed shelter by mining and placing owned blocks', () => Effect.gen(function* () {
  const dirt = Option.getOrThrow(blockIdOf('dirt'))
  const blocks = new Map<string, typeof dirt>()
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 59; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, dirt)
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(PositionAxis(8.5), PositionAxis(64), PositionAxis(8.5)), yawRadians: 0, pitchRadians: 0 } })
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
  const result = yield* constructShelter(runtime, world.chunkStore)
  expect(result.status, result.reason).toBe('closed')
  expect(result.operations.some((entry) => entry.intent === 'mine')).toBe(true)
  expect(result.operations.some((entry) => entry.intent === 'place')).toBe(true)
}))
