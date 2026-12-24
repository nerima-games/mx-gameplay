import { describe, expect, it } from '@effect/vitest'
import { blockIdOf, BlockIdSchema, RandomSeed } from '@nerima-games/mc-kernel'
import { Effect, Option } from 'effect'
import { walkHeadless } from '../../apps/progression-bot/walk.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { position } from '../support/coordinate-fixtures.js'

const stone = Option.getOrThrow(blockIdOf('stone'))

/** Stone up to y=63, changed by `edit`; walk from (3.5, 64, 8.5) and report how it ended and where. */
const walk = (edit: (blocks: Map<string, typeof BlockIdSchema.Type>) => void, destination: ReturnType<typeof position>) => Effect.gen(function* () {
  const blocks = new Map<string, typeof BlockIdSchema.Type>()
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 60; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, stone)
  edit(blocks)
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(3.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
  const stores = { forDimension: () => world.chunkStore }
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
  yield* runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false })
  const outcome = yield* walkHeadless(runtime, stores, { _tag: 'Walk', destination })
  return { outcome: outcome._tag, feet: (yield* runtime.observe).pose.feetPosition }
})

describe('walking down', () => {
  for (const x of [5.1, 5.5, 5.9]) {
    it.effect(`drops into a one block hole and reaches x=${x} in it`, () => Effect.gen(function* () {
      const { outcome, feet } = yield* walk((blocks) => { blocks.delete('5,63,8') }, position(x, 63, 8.5))
      expect(outcome).toBe('Completed')
      expect(Math.round(feet.y)).toBe(63)
      expect(Math.floor(feet.x)).toBe(5)
    }))

    it.effect(`comes back down past a bump to x=${x}`, () => Effect.gen(function* () {
      const { outcome, feet } = yield* walk((blocks) => { blocks.set('4,64,8', stone) }, position(x, 64, 8.5))
      expect(outcome).toBe('Completed')
      expect(Math.round(feet.y)).toBe(64)
      expect(Math.floor(feet.x)).toBe(5)
    }))
  }
})
