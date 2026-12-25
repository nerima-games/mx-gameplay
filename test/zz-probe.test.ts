import { describe, it } from '@effect/vitest'
import { InterpolationFraction, RandomSeed } from '@nerima-games/mc-kernel'
import { Effect } from 'effect'
import { runNightBranch } from '../apps/progression-bot/night-branches.js'
import { nightBranchObjective } from './support/night-branch-fixtures.js'
import { openPlainsWorld } from './support/plains-flat-source.js'

const openWithRollSeed = (runtimeSeed: number) => () => Effect.gen(function* () {
  const world = yield* openPlainsWorld(1, { logs: true, runtimeSeed })
  yield* world.world.time.setTimeOfDay(InterpolationFraction(0.49))
  return world
})

describe('probe', () => {
  it.effect('finds a roll seed with a contrast between the night branches', () => Effect.gen(function* () {
    const measure = (runtimeSeed: number, branch: 'exposed' | 'shelter') => Effect.gen(function* () {
      const { operations, ...rest } = yield* runNightBranch(openWithRollSeed(runtimeSeed), nightBranchObjective, RandomSeed(1), branch)
      console.log('PROBE', JSON.stringify({ runtimeSeed, ...rest, lastTick: operations.at(-1)?.tick, lastResult: operations.at(-1)?.result }))
      return rest
    })
    for (let runtimeSeed = 2; runtimeSeed <= 20; runtimeSeed += 1) {
      const exposed = yield* measure(runtimeSeed, 'exposed')
      if (!(exposed.death.status === 'observed' && exposed.death.value)) continue
      const shelter = yield* measure(runtimeSeed, 'shelter')
      if (shelter.death.status === 'observed' && !shelter.death.value && shelter.hostileDamages === 0) break
    }
  }), 2_400_000)
})
