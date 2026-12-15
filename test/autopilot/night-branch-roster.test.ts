import { describe, expect, it } from '@effect/vitest'
import { RandomSeed } from '@nerima-games/mc-kernel'
import { Effect } from 'effect'
import { nightBranchObjective as objective } from '../support/night-branch-fixtures.js'
import { openPlainsWorld } from '../support/plains-flat-source.js'
import { readForkState } from '../../apps/progression-bot/night-branches.js'
import { startAutopilot } from '../../src/autopilot/decide.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'

describe('night branch prefix', () => {
  it.effect('reads the complete roster and memory', () => Effect.gen(function* () {
    const world = yield* openPlainsWorld(1, { logs: true })
    const memory = startAutopilot(objective, RandomSeed(1))
    while ((yield* world.runtime.observe).time.ticks < 12600) yield* world.runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false })
    const state = yield* readForkState(world.runtime, memory)
    const roster = yield* world.runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    expect(state.roster).toEqual(roster.state.entities)
    expect(state.roster.length).toBeGreaterThan(0)
    expect(state.memory).toEqual(memory)
  }), 900_000)
})
