import { RandomSeed } from '@nerima-games/mc-kernel'
import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { END_ARRIVAL_ORIGIN } from '../src/domain/end-portal-travel.js'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { enderDragonPositionAt, type EnderDragonEncounterSnapshot } from '../src/domain/mob/ender-dragon-encounter.js'
import { makeHeadlessRuntime } from '../src/headless/runtime.js'

const at = (phase: EnderDragonEncounterSnapshot['phase'], phaseTimerSecs: number): EnderDragonEncounterSnapshot =>
  phase === 'dead'
    ? { phase, phaseTimerSecs, health: 0, rewardEmitted: true }
    : { phase, phaseTimerSecs, health: 200, rewardEmitted: false }

describe('Ender dragon position', () => {
  // The values mc-host-web computes today with its origin at (0, 64, 0).
  it.each([
    ['circling', 5, 20, 1.75, 76],
    ['perching', 3, 4, 1.05, 68],
    ['charging', 1.5, 8, 2.1, 76],
    ['dead', 0, 20, 0, 76],
  ] as const)('matches the host while %s', (phase, timer, radius, angle, y) => {
    const position = enderDragonPositionAt(at(phase, timer), { x: 0, y: 64, z: 0 })
    expect(position.x).toBeCloseTo(Math.cos(angle) * radius, 12)
    expect(position.y).toBe(y)
    expect(position.z).toBeCloseTo(Math.sin(angle) * radius, 12)
  })

  it('moves with every axis of the origin', () => {
    expect(enderDragonPositionAt(at('circling', 0), { x: 10, y: 30, z: -5 })).toEqual({ x: 30, y: 42, z: -5 })
  })

  it.effect.each([
    ['circling', 0], ['circling', 5], ['perching', 0], ['perching', 3], ['charging', 0], ['charging', 1.5],
  ] as const)('matches the headless runtime while %s at %s seconds', ([phase, timer]) => Effect.gen(function* () {
    const world = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'end' })
    const runtime = yield* makeHeadlessRuntime(world, RandomSeed(42), { forDimension: () => world.chunkStore })
    expect(yield* runtime.state.enderDragonEncounter.restore(at(phase, timer))).toBe(true)
    expect((yield* runtime.end.snapshot).dragon?.position).toEqual(enderDragonPositionAt(at(phase, timer), END_ARRIVAL_ORIGIN))
  }))
})
