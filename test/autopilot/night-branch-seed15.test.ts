import { describe, expect, it } from '@effect/vitest'
import { RandomSeed } from '@nerima-games/mc-kernel'
import { Effect } from 'effect'
import { nightBranchObjective as objective } from '../support/night-branch-fixtures.js'
import { openPlainsWorld } from '../support/plains-flat-source.js'
import { startAutopilot } from '../../src/autopilot/decide.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { readForkState, runNightBranch, runToFork } from '../../apps/progression-bot/night-branches.js'

describe('night branches', () => {
  it.effect('measures seed 15 surviving outside', () => Effect.gen(function* () {
    const world = yield* openPlainsWorld(15, { logs: true })
    const result = yield* runNightBranch(() => Effect.succeed(world), objective, RandomSeed(15), 'exposed')
    const other = yield* openPlainsWorld(15, { logs: true })
    const fork = yield* runToFork(other, objective, RandomSeed(15))
    expect(result.death).toEqual({ status: 'observed', value: false })
    expect(result.hostileDamages).toBe(0)
    expect(result.origin).toBe(fork.origin)
    const memory = startAutopilot(objective, RandomSeed(15))
    const state = yield* readForkState(world.runtime, memory)
    const roster = yield* world.runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    expect(state.roster).toEqual(roster.state.entities)
    expect(state.roster.length).toBeGreaterThan(0)
    expect(state.memory).toEqual(memory)
  }), 900_000)
})
