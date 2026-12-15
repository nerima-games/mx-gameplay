import { expect } from '@effect/vitest'
import { Effect } from 'effect'
import { GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema, restoreGameplayEntityMetadata } from '../../src/stages/gameplay-owner-registrations.js'
import { openPlainsWorld } from './plains-flat-source.js'

export const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }
export type World = Effect.Success<ReturnType<typeof openPlainsWorld>>
export const spawn = (world: World, input: Parameters<World['world']['entities']['spawn']>[0]): Effect.Effect<Effect.Success<ReturnType<World['world']['entities']['spawn']>>, unknown> => Effect.gen(function* () {
  const entity = yield* world.world.entities.spawn(input)
  const owner = yield* world.runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
  const roster = yield* world.world.entities.snapshot
  const state = yield* Effect.fromResult(restoreGameplayEntityMetadata(roster, owner.state, 'overworld'))
  yield* world.runtime.coordinator.commit({ expectedRevision: owner.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state }] })
  const updated = yield* world.runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
  expect(updated.state.entities.some((entry) => entry.id === entity.id)).toBe(true)
  return entity
})
