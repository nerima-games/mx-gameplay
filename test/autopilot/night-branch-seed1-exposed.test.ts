import { describe, expect, it } from '@effect/vitest'
import { RandomSeed } from '@nerima-games/mc-kernel'
import { Effect } from 'effect'
import { runNightBranch } from '../../apps/progression-bot/night-branches.js'
import { nightBranchObjective as objective, openSeed1EveningWorld, seed1Origin } from '../support/night-branch-fixtures.js'

describe('night branches', () => {
  it.effect('measures seed 1 exposed in its own world', () => Effect.gen(function* () {
    const result = yield* runNightBranch(openSeed1EveningWorld, objective, RandomSeed(1), 'exposed')
    console.log('RESULT', JSON.stringify({ death: result.death, hostileDamages: result.hostileDamages, result: result.operations.at(-1)?.result,
      tick: result.operations.at(-1)?.tick, forkTick: result.forkTick, origin: result.origin, closedAtEnd: result.shelter?.closedAtEnd }))
    expect(result.death).toEqual({ status: 'observed', value: true })
    expect(result.hostileDamages).toBe(9)
    expect(result.operations.at(-1)?.result).toBe('dead')
    expect(result.forkTick).toBe(180)
    expect(result.operations.at(-1)?.tick).toBe(6641)
    expect(result.origin).toBe(seed1Origin)
  }), 900_000)
})
