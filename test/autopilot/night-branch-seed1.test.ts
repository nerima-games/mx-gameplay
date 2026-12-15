import { describe, expect, it } from '@effect/vitest'
import { RandomSeed } from '@nerima-games/mc-kernel'
import { Effect } from 'effect'
import { runNightBranch } from '../../apps/progression-bot/night-branches.js'
import { nightBranchObjective as objective, seed1Origin } from '../support/night-branch-fixtures.js'
import { openPlainsWorld } from '../support/plains-flat-source.js'

describe('night branches', () => {
  it.effect('measures seed 1 sheltered in its own world', () => Effect.gen(function* () {
    const result = yield* runNightBranch(() => openPlainsWorld(1, { logs: true }), objective, RandomSeed(1), 'shelter')
    expect(result.death).toEqual({ status: 'observed', value: false })
    expect(result.shelter?.closedAtEnd).toBe(true)
    expect(result.hostileDamages).toBe(0)
    expect(result.forkTick).toBe(180)
    expect(result.origin).toBe(seed1Origin)
  }), 900_000)
})
