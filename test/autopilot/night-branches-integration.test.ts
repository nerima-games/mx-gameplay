import { describe, expect, it } from '@effect/vitest'
import { InterpolationFraction, RandomSeed } from '@nerima-games/mc-kernel'
import { Effect } from 'effect'
import { runNightBranches } from '../../apps/progression-bot/night-branches.js'
import { nightBranchObjective as objective } from '../support/night-branch-fixtures.js'
import { openPlainsWorld } from '../support/plains-flat-source.js'

describe('night branches', () => {
  it.effect('opens independent worlds and copies each branch into the trial', () => Effect.gen(function* () {
    const worlds: Array<Effect.Success<ReturnType<typeof openPlainsWorld>>> = []
    const open = () => Effect.gen(function* () {
      const world = yield* openPlainsWorld(1)
      if (worlds.length === 1) yield* world.world.time.setTimeOfDay(InterpolationFraction(0.8))
      worlds.push(world)
      return world
    })
    const result = yield* runNightBranches(open, objective, RandomSeed(1))
    expect(worlds).toHaveLength(2)
    expect(worlds[0]).not.toBe(worlds[1])
    expect(worlds[0]?.runtime).not.toBe(worlds[1]?.runtime)
    expect(result.shelter.death).not.toEqual(result.exposed.death)
    expect(result.trial.shelterDeath).toEqual(result.shelter.death)
    expect(result.trial.exposedDeath).toEqual(result.exposed.death)
    expect(result.trial.shelterOrigin).toBe(result.shelter.origin)
    expect(result.trial.exposedOrigin).toBe(result.exposed.origin)
  }), 900_000)
})
