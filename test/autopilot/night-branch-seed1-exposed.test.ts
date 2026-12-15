import { describe, expect, it } from '@effect/vitest'
import { RandomSeed } from '@nerima-games/mc-kernel'
import { Effect } from 'effect'
import { runNightBranch } from '../../apps/progression-bot/night-branches.js'
import { nightBranchObjective as objective, seed1Origin } from '../support/night-branch-fixtures.js'
import { openPlainsWorld } from '../support/plains-flat-source.js'

describe('night branches', () => {
  it.effect('measures seed 1 exposed in its own world', () => Effect.gen(function* () {
    const result = yield* runNightBranch(() => openPlainsWorld(1, { logs: true }), objective, RandomSeed(1), 'exposed')
    expect(result.death).toEqual({ status: 'unobserved', reason: 'player died before night' })
    expect(result.hostileDamages).toBe(9)
    expect(result.operations.at(-1)?.result).toBe('dead')
    expect(result.forkTick).toBe(180)
    expect(result.origin).toBe(seed1Origin)
  }), 900_000)
})
