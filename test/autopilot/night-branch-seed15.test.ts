import { describe, expect, it } from '@effect/vitest'
import { RandomSeed } from '@nerima-games/mc-kernel'
import { Effect } from 'effect'
import { nightBranchObjective as objective } from '../support/night-branch-fixtures.js'
import { openPlainsWorld } from '../support/plains-flat-source.js'
import { runNightBranch, runToFork } from '../../apps/progression-bot/night-branches.js'

describe('night branches', () => {
  it.effect('measures seed 15 surviving outside', () => Effect.gen(function* () {
    const result = yield* runNightBranch(() => openPlainsWorld(15, { logs: true }), objective, RandomSeed(15), 'exposed')
    const other = yield* openPlainsWorld(15, { logs: true })
    const fork = yield* runToFork(other, objective, RandomSeed(15))
    expect(result.death).toEqual({ status: 'observed', value: false })
    expect(result.hostileDamages).toBe(0)
    expect(result.origin).toBe(fork.origin)
  }), 900_000)
})
