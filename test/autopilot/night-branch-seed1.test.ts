import { describe, expect, it } from '@effect/vitest'
import { RandomSeed } from '@nerima-games/mc-kernel'
import { Effect } from 'effect'
import { nightBranchObjective as objective } from '../support/night-branch-fixtures.js'
import { openPlainsWorld } from '../support/plains-flat-source.js'
import { runNightBranches } from '../../apps/progression-bot/night-branches.js'

describe('night branches', () => {
  it.effect('measures seed 1 in independent worlds', () => Effect.gen(function* () {
    const result = yield* runNightBranches(() => openPlainsWorld(1, { logs: true }), objective, RandomSeed(1))
    expect(result.shelter.death).toEqual({ status: 'observed', value: false })
    expect(result.shelter.shelter?.closedAtEnd).toBe(true)
    expect(result.shelter.hostileDamages).toBe(0)
    expect(result.exposed.death).toEqual({ status: 'unobserved', reason: 'player died before night' })
    expect(result.exposed.hostileDamages).toBe(9)
    expect(result.exposed.operations.at(-1)?.result).toBe('dead')
    expect(result.shelter.forkTick).toBe(180)
    expect(result.exposed.forkTick).toBe(180)
    expect(result.trial.shelterOrigin).toBe(result.trial.exposedOrigin)
    expect(result.trial.shelterDeath).toEqual({ status: 'observed', value: false })
    expect(result.trial.exposedDeath).toEqual({ status: 'unobserved', reason: 'player died before night' })
  }), 900_000)
})
