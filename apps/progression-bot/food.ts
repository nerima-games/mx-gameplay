import { PlayerStorageSnapshotSchema, type StorageLocation } from '@nerima-games/mc-sim'
import { Effect, Result } from 'effect'
import type { AutopilotOutcome } from '../../src/autopilot/intent.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { drainItemUseResults, requestFoodUse } from '../../src/stages/registration-core.js'

const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

export const eatHeadless = (runtime: HeadlessRuntime, selected: StorageLocation | undefined): Effect.Effect<AutopilotOutcome> => Effect.gen(function* () {
  if (selected?._tag !== 'Inventory') return { _tag: 'Failed', reason: 'MissingItems' }
  const storage = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
  if (Result.isFailure(storage)) return { _tag: 'Failed', reason: 'Unavailable', cause: storage.failure }
  const item = storage.success.state.inventory.slots[selected.slotIndex]?.item
  if (item === undefined) return { _tag: 'Failed', reason: 'MissingItems' }
  const vitals = yield* Effect.result(runtime.state.survivalHunger.snapshot)
  if (Result.isFailure(vitals)) return { _tag: 'Failed', reason: 'Unavailable', cause: vitals.failure }
  const requestId = 'autopilot-food'
  yield* requestFoodUse(runtime.state, requestId, item, vitals.success.vitals, selected.slotIndex)
  const tick = yield* Effect.result(runtime.tick(idle))
  if (Result.isFailure(tick)) return { _tag: 'Failed', reason: 'Blocked', cause: tick.failure }
  const results = yield* drainItemUseResults(runtime.state)
  const result = results.find((entry) => entry.requestId === requestId)
  if (result === undefined || !('action' in result) || result.action !== 'EatFood' || !result.success || result.consumedCount !== 1) return { _tag: 'Failed', reason: 'Blocked', cause: result }
  return { _tag: 'Completed' }
})
