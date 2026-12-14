import { blockTypeOfId } from '@nerima-games/mc-kernel'
import { PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { Effect, Option, Result } from 'effect'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { resolveTargetedBlock } from '../../src/stages/registration-core.js'
import { countPlayerStorageItem } from './gameplay-harness.js'
import type { Observation, OperationRecord } from './progression.js'

export const exploreForFirstLog = (runtime: HeadlessRuntime, store: ChunkStoreApi, maxTicks: number) => Effect.gen(function* () {
  const context = { coordinator: runtime.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID }
  const operations: OperationRecord[] = []
  let firstLog: Observation<number> = { status: 'exploration-failed', reason: 'no log acquired within exploration limit' }
  for (let step = 0; step < maxTicks; step += 1) {
    const before = yield* runtime.observe
    const target = yield* resolveTargetedBlock(store, context)
    let mining = false
    if (step > 0 && Option.isSome(target)) {
      const reading = yield* store.getBlock(target.value.position)
      mining = reading._tag === 'Block' && Result.getOrThrow(blockTypeOfId(reading.block)) === 'oak_log'
    }
    const yaw = mining || step === 0 || step % 20 !== 0 ? before.pose.yawRadians : before.pose.yawRadians + Math.PI / 4
    yield* runtime.tick({ movement: { forward: mining ? 0 : 1, strafe: 0 }, jump: false, sneak: false, sprint: false, mine: mining, viewpoint: { yawRadians: yaw, pitchRadians: 0 } })
    const after = yield* runtime.observe
    const health = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
    const moved = Math.hypot(after.pose.feetPosition.x - before.pose.feetPosition.x, after.pose.feetPosition.z - before.pose.feetPosition.z) > 0.000001
    operations.push({ tick: after.tick, intent: mining ? 'mine' : 'move', result: health <= 0 ? 'dead' : mining ? 'mining' : moved ? 'moved' : 'blocked', position: after.pose.feetPosition, health })
    if (health <= 0) {
      firstLog = { status: 'death', reason: 'player died during exploration' }
      break
    }
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    if (countPlayerStorageItem(storage.state, 'oak_log') > 0) {
      firstLog = { status: 'observed', value: after.tick }
      break
    }
  }
  return { firstLog, operations }
})
