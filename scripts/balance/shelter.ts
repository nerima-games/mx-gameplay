import { BlockAxis, blockPosition, resolvedBlockOfId } from '@nerima-games/mc-kernel'
import { PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { Effect, Option, Result } from 'effect'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { drainGameplayEntityStageFaults, requestTargetedBlockPlacement, resolveTargetedBlock } from '../../src/stages/registration-core.js'
import { countPlayerStorageItem } from './gameplay-harness.js'
import type { OperationRecord } from './progression.js'

export const isShelterClosed = (store: ChunkStoreApi, x: number, y: number, z: number): Effect.Effect<boolean, unknown> => Effect.gen(function* () {
  const shell = [[x, y - 1, z], [x, y + 2, z], ...[y, y + 1].flatMap((level) => [[x - 1, level, z], [x + 1, level, z], [x, level, z - 1], [x, level, z + 1]])]
  for (const [bx, by, bz] of shell) {
    const reading = yield* store.getBlock(blockPosition(BlockAxis(bx!), BlockAxis(by!), BlockAxis(bz!)))
    if (reading._tag !== 'Block' || Result.getOrThrow(resolvedBlockOfId(reading.block))?.properties.collisionShape !== 'full') return false
  }
  return true
})

export const constructShelter = (runtime: HeadlessRuntime, store: ChunkStoreApi): Effect.Effect<{ status: 'unmeasurable', reason: string, operations: OperationRecord[] } | { status: 'closed', reason: string, operations: OperationRecord[], position: { x: number, y: number, z: number } }, unknown> => Effect.gen(function* () {
  const context = { coordinator: runtime.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID }
  const operations: OperationRecord[] = []
  const initial = yield* runtime.observe
  const fail = (reason: string) => ({ status: 'unmeasurable' as const, reason, operations })
  for (let step = 0; step < 300; step += 1) {
    yield* runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false, mine: true, viewpoint: { yawRadians: 0, pitchRadians: -Math.PI / 2 } })
    if ((yield* drainGameplayEntityStageFaults(runtime.state)).length > 0) return fail('entity stage fault')
    const current = yield* runtime.observe
    const health = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
    operations.push({ tick: current.tick, intent: 'mine', result: health <= 0 ? 'dead' : 'mining', position: current.pose.feetPosition, health })
    if (health <= 0) return fail('player died while constructing shelter')
    if (current.pose.feetPosition.y <= initial.pose.feetPosition.y - 2.99) break
  }
  const dug = yield* runtime.observe
  if (dug.pose.feetPosition.y > initial.pose.feetPosition.y - 2.99) return fail('could not dig shelter')
  const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
  if (countPlayerStorageItem(storage.state, 'dirt') < 1) return fail('no owned dirt for shelter roof')
  const x = Math.floor(dug.pose.feetPosition.x)
  const y = Math.floor(dug.pose.feetPosition.y)
  const z = Math.floor(dug.pose.feetPosition.z)
  let placed = false
  for (const pitch of [0.7, 1, 1.2]) {
    for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      yield* runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false, viewpoint: { yawRadians: yaw, pitchRadians: pitch } })
      const target = yield* resolveTargetedBlock(store, context)
      if (Option.isNone(target) || target.value.adjacentPosition.x !== x || target.value.adjacentPosition.y !== y + 2 || target.value.adjacentPosition.z !== z) continue
      yield* requestTargetedBlockPlacement(runtime.state, store, context, 'dirt')
      yield* runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false })
      const current = yield* runtime.observe
      const health = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
      operations.push({ tick: current.tick, intent: 'place', result: 'requested', position: current.pose.feetPosition, health })
      placed = true
      break
    }
    if (placed) break
  }
  if (!placed) return fail('could not target shelter roof')
  const shell = [[x, y - 1, z], [x, y + 2, z], ...[y, y + 1].flatMap((level) => [[x - 1, level, z], [x + 1, level, z], [x, level, z - 1], [x, level, z + 1]])]
  for (const [bx, by, bz] of shell) {
    const reading = yield* store.getBlock(blockPosition(BlockAxis(bx!), BlockAxis(by!), BlockAxis(bz!)))
    if (reading._tag !== 'Block' || Result.getOrThrow(resolvedBlockOfId(reading.block))?.properties.collisionShape !== 'full') return fail('shelter shell is not closed')
  }
  return { status: 'closed' as const, reason: '', operations, position: { x, y, z } }
})
