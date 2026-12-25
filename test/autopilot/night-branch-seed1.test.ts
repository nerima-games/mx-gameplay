import { describe, expect, it } from '@effect/vitest'
import { RandomSeed } from '@nerima-games/mc-kernel'
import { Effect } from 'effect'
import { readForkState, runNightBranch } from '../../apps/progression-bot/night-branches.js'
import { startAutopilot } from '../../src/autopilot/decide.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { nightBranchObjective as objective, openSeed1EveningWorld, seed1Origin } from '../support/night-branch-fixtures.js'

describe('night branches', () => {
  it.effect('measures seed 1 sheltered in its own world', () => Effect.gen(function* () {
    const world = yield* openSeed1EveningWorld()
    const result = yield* runNightBranch(() => Effect.succeed(world), objective, RandomSeed(1), 'shelter')
    console.log('RESULT', JSON.stringify({ death: result.death, hostileDamages: result.hostileDamages, result: result.operations.at(-1)?.result,
      tick: result.operations.at(-1)?.tick, forkTick: result.forkTick, origin: result.origin, closedAtEnd: result.shelter?.closedAtEnd }))
    expect(result.death).toEqual({ status: 'observed', value: false })
    expect(result.shelter?.closedAtEnd).toBe(true)
    expect(result.hostileDamages).toBe(0)
    expect(result.forkTick).toBe(180)
    expect(result.operations.at(-1)?.tick).toBe(18240)
    expect(result.origin).toBe(seed1Origin)
    const memory = startAutopilot(objective, RandomSeed(1))
    const state = yield* readForkState(world.runtime, memory)
    const roster = yield* world.runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    expect(state.roster).toEqual(roster.state.entities)
    expect(state.roster.length).toBeGreaterThan(0)
    expect(state.memory).toEqual(memory)
  }), 900_000)
})
