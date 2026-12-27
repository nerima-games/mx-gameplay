import { PlayerServiceSnapshotSchema, type StorageLocation } from '@nerima-games/mc-sim'
import { Effect, Ref } from 'effect'
import type { AutopilotOutcome } from '../../src/trial-autopilot/intent.js'
import { selectHeadless } from '../../src/headless/inventory-move.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { drainItemUseResults, requestDropSelectedItem } from '../../src/stages/registration-core.js'

const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

/** Turn round, throw the whole stack that way and turn back: what lies ahead would be picked up again on the way. */
export const dropHeadless = (runtime: HeadlessRuntime, location: StorageLocation): Effect.Effect<AutopilotOutcome> => Effect.gen(function* () {
  const selection = yield* selectHeadless(runtime, location)
  if (selection._tag === 'Failed') return { _tag: 'Failed', reason: 'Unavailable', cause: selection.cause } as const
  if (selection._tag !== 'Selected') return { _tag: 'Failed', reason: selection._tag } as const
  if (selection.location._tag !== 'Inventory') return { _tag: 'Failed', reason: 'Unavailable' } as const
  const { yawRadians, pitchRadians } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose
  yield* runtime.tick({ ...idle, viewpoint: { yawRadians: yawRadians + Math.PI, pitchRadians: 0 } })
  const requestId = `autopilot-drop-${yield* Ref.get(runtime.state.tickCount)}`
  yield* requestDropSelectedItem(runtime.state, requestId, 'stack', { mode: 'survival', slotIndex: selection.location.slotIndex })
  yield* runtime.tick(idle)
  const result = (yield* drainItemUseResults(runtime.state)).find((entry) => entry.requestId === requestId)
  yield* runtime.tick({ ...idle, viewpoint: { yawRadians, pitchRadians } })
  if (result === undefined || !('action' in result) || result.action !== 'DropSelectedItem' || !result.success) return { _tag: 'Failed', reason: 'Blocked', cause: result } as const
  return { _tag: 'Completed', selected: selection.location } as const
}).pipe(Effect.catch((cause) => Effect.succeed({ _tag: 'Failed', reason: 'Blocked', cause } as const)))
