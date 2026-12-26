import { describe, expect, it } from '@effect/vitest'
import { blockIdOf, BlockIdSchema, RandomSeed } from '@nerima-games/mc-kernel'
import { ExhaustionAmount, FoodSaturation, HungerPoints } from '@nerima-games/mc-sim'
import { Effect, Option } from 'effect'
import { walkHeadless } from '../../apps/progression-bot/walk.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { position } from '../support/coordinate-fixtures.js'

const stone = Option.getOrThrow(blockIdOf('stone'))

/** Stone up to y=63, changed by `edit`; walk from (3.5, 64, 8.5) and report how it ended and where. */
const walk = (edit: (blocks: Map<string, typeof BlockIdSchema.Type>) => void, destination: ReturnType<typeof position>, hungerPoints = 20, exhausted = 0) => Effect.gen(function* () {
  const blocks = new Map<string, typeof BlockIdSchema.Type>()
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 60; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, stone)
  edit(blocks)
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(3.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
  const stores = { forDimension: () => world.chunkStore }
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
  yield* runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false })
  const { survivalHunger } = runtime.state
  const before = yield* survivalHunger.snapshot
  yield* survivalHunger.restore({ ...before, vitals: { ...before.vitals, hungerPoints: HungerPoints(hungerPoints), saturation: FoodSaturation(0), exhaustion: ExhaustionAmount(exhausted) } })
  const outcome = yield* walkHeadless(runtime, stores, { _tag: 'Walk', destination })
  return { outcome: outcome._tag, feet: (yield* runtime.observe).pose.feetPosition, vitals: (yield* survivalHunger.snapshot).vitals }
})

describe('walking while hungry', () => {
  for (const [hungerPoints, sprints] of [[20, true], [15, true], [14, false], [1, false]] as const) {
    it.effect(`${sprints ? 'sprints' : 'saves its strength'} with ${hungerPoints} hunger points left`, () => Effect.gen(function* () {
      const { outcome, feet, vitals: { exhaustion } } = yield* walk(() => undefined, position(12.5, 64, 8.5), hungerPoints)
      expect(outcome).toBe('Completed')
      expect(Math.floor(feet.x)).toBe(12)
      expect(exhaustion > 0).toBe(sprints)
    }))
  }

  it.effect('stops sprinting on the way once it has grown hungry', () => Effect.gen(function* () {
    const { outcome, vitals } = yield* walk(() => undefined, position(12.5, 64, 8.5), 15, 3.9)
    expect(outcome).toBe('Completed')
    expect(vitals.hungerPoints).toBe(14)
    // Nine blocks at a sprint are worth 0.9, and the first of them took the last of the point.
    expect(vitals.exhaustion).toBeLessThan(0.1)
  }))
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
