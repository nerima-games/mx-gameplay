import { EntityId } from '@nerima-games/mc-kernel'
import { Effect } from 'effect'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import type { InMemoryWorld } from '../../src/domain/in-memory-world.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'

/** Put a mob into a run under way: a headless runtime takes the world's mobs over once, when it is made, and never sees one spawned there later. */
export const enterMob = (world: Pick<InMemoryWorld<MobBehaviour>, 'entities'>, runtime: Pick<HeadlessRuntime, 'coordinator'>, input: Parameters<InMemoryWorld<MobBehaviour>['entities']['spawn']>[0], dimension: 'overworld' | 'nether' = 'overworld'): Effect.Effect<EntityId> => Effect.orDie(Effect.gen(function* () {
  const spawned = yield* world.entities.spawn(input)
  const id = EntityId(`late-${spawned.id}`)
  const { revision, state } = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
  yield* runtime.coordinator.commit({ expectedRevision: revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: { ...state, entities: [...state.entities, { ...spawned, id, dimension }] } }] })
  return id
}))
