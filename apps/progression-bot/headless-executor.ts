import { EntityId, SimulationTick } from '@nerima-games/mc-kernel'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'
import type { AutopilotIntent, AutopilotOutcome } from '../../src/autopilot/intent.js'
import { DroppedItemOwnerSnapshotSchema } from '../../src/domain/entities/dropped-item.js'
import { EYE_LEVEL_OFFSET } from '../../src/domain/in-memory-player.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_DROPPED_ITEMS_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { PlayerServiceSnapshotSchema } from '@nerima-games/mc-sim'
import { requestDroppedItemPickup } from '../../src/stages/registration-core.js'

const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

export const executeHeadless = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, intent: AutopilotIntent): Effect.Effect<AutopilotOutcome> => Effect.gen(function* () {
  if (intent._tag !== 'Break') return { _tag: 'Failed', reason: 'Unavailable' } as const
  const player = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema))
  if (Result.isFailure(player)) return { _tag: 'Failed', reason: 'Unavailable', cause: player.failure } as const
  const feet = player.success.state.pose.feetPosition
  const target = intent.target
  const dx = target.x + 0.5 - feet.x, dy = target.y + 0.5 - (feet.y + EYE_LEVEL_OFFSET), dz = target.z + 0.5 - feet.z
  const viewpoint = { yawRadians: Math.atan2(-dx, -dz), pitchRadians: -Math.atan2(dy, Math.hypot(dx, dz)) }
  const store = stores.forDimension(feet.dimension)
  const initial = yield* store.getBlock(target)
  if (initial._tag !== 'Block' || initial.block === 0) return { _tag: 'Failed', reason: 'Unavailable' } as const
  for (let tick = 0; tick < 200; tick += 1) {
    const result = yield* Effect.result(runtime.tick({ ...idle, mine: true, viewpoint }))
    if (Result.isFailure(result)) return { _tag: 'Failed', reason: 'Blocked', cause: result.failure } as const
    const current = yield* store.getBlock(target)
    if (current._tag === 'Block' && current.block !== initial.block) {
      const observation = yield* runtime.observe
      const drops = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema))
      if (Result.isFailure(drops)) return { _tag: 'Failed', reason: 'Unavailable', cause: drops.failure } as const
      if (drops.success.state.items.some((item) => item.dimension === feet.dimension && Math.hypot(item.feetPosition.x - observation.pose.feetPosition.x, item.feetPosition.y - observation.pose.feetPosition.y, item.feetPosition.z - observation.pose.feetPosition.z) <= 2)) {
        yield* requestDroppedItemPickup(runtime.state, { actor: EntityId('autopilot'), tick: SimulationTick(observation.tick), position: observation.pose.feetPosition })
        const pickup = yield* Effect.result(runtime.tick({ ...idle, mine: false }))
        if (Result.isFailure(pickup)) return { _tag: 'Failed', reason: 'Blocked', cause: pickup.failure } as const
      }
      return { _tag: 'Completed' } as const
    }
  }
  return { _tag: 'TimedOut' } as const
})
