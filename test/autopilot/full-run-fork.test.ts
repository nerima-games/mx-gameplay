import { expect, it } from '@effect/vitest'
import { InterpolationFraction, RandomSeed, StackCount, blockIdOf, type BlockId } from '@nerima-games/mc-kernel'
import { itemStack } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { runFullRun } from '../../apps/progression-bot/full-run.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { position } from '../support/coordinate-fixtures.js'

it.effect('stops before night preparation or the first dusk, whichever comes first', () => Effect.gen(function* () {
  for (const startsAt of [0.5, 0.701]) {
    const blocks = new Map<string, BlockId>()
    const dirt = Option.getOrThrow(blockIdOf('dirt'))
    for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 56; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, dirt)
    const world = yield* makeInMemoryWorld<MobBehaviour>({
      world: { blocks, loaded: ['0,0'] },
      inventory: (['stone_pickaxe', 'stone_sword', 'cooked_beef', 'dirt', 'oak_log', 'crafting_table', 'bed'] as const).map((item) => Result.getOrThrow(itemStack(item, StackCount(item === 'oak_log' ? 16 : item === 'cooked_beef' || item === 'dirt' ? 8 : 1)))),
      spawnPose: { feetPosition: position(6.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 },
    })
    yield* world.time.setTimeOfDay(InterpolationFraction(startsAt))
    const stores = { forDimension: () => world.chunkStore }
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const notes: string[] = []
    const result = yield* runFullRun(runtime, stores, RandomSeed(1), { through: 'first-night', stopAtNightFork: true, note: ({ type }) => { if (typeof type === 'string') notes.push(type) } })
    expect(result._tag).toBe('Forked')
    expect(notes).not.toContain('shelter')
  }
}))
