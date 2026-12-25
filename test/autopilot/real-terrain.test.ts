import { describe, expect, it } from '@effect/vitest'
import { RandomSeed } from '@nerima-games/mc-kernel'
import { ChunkCapacity, NoiseSeed } from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'
import { runFullRun } from '../../apps/progression-bot/full-run.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeGeneratedWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { ChunkRadius, loadTerrainAround, withTerrainStreaming } from '../../src/headless/streaming.js'

const RADIUS = ChunkRadius(3)

describe('a full run on generated terrain', () => {
  // The same world as `run-seed --seed 206`, which reaches the stone pickaxe after 254 ticks.
  it.effect('makes a stone pickaxe from nothing within 600 ticks', () => Effect.gen(function* () {
    const world = yield* makeGeneratedWorld<MobBehaviour>({ seed: 206, chunkCapacity: ChunkCapacity(4096) })
    const stores = { forDimension: () => world.chunkStore }
    yield* loadTerrainAround(world.chunkStore, (yield* world.player.pose).feetPosition, RADIUS)
    const runtime = withTerrainStreaming(
      yield* makeHeadlessRuntime(world, RandomSeed(206), stores, { worldSeed: Result.getOrThrow(NoiseSeed.result(206)) }),
      stores,
      { radius: RADIUS },
    )
    expect(yield* runFullRun(runtime, stores, RandomSeed(206), { through: GoalStageId('stone-pickaxe') })).toEqual({ _tag: 'Finished' })
    expect((yield* runtime.observe).tick).toBeLessThanOrEqual(600)
    expect((yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints).toBeGreaterThan(0)
  }), 60_000)
})
