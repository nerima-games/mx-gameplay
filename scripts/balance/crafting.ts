import { BlockAxis, blockPosition, blockTypeOfId } from '@nerima-games/mc-kernel'
import { PlayerStorageSnapshotSchema, craftGrid } from '@nerima-games/mc-sim'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { Effect, Option, Result } from 'effect'
import { craftHeadless } from '../../src/headless/crafting.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { LOG_TYPES, plankGrid } from '../../src/autopilot/logs.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { drainGameplayEntityStageFaults, requestTargetedBlockPlacement, resolveTargetedBlock } from '../../src/stages/registration-core.js'
import { countPlayerStorageItem } from './gameplay-harness.js'
import type { Observation, OperationRecord } from './progression.js'

export const craftWoodenPickaxe = (runtime: HeadlessRuntime, store: ChunkStoreApi): Effect.Effect<{ goal: Observation<number>, operations: OperationRecord[] }, unknown> => Effect.gen(function* () {
  const operations: OperationRecord[] = []
  const fail = (reason: string) => ({ goal: { status: 'unmeasurable' as const, reason }, operations })
  const stores = { forDimension: () => store }
  const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
  const logs = LOG_TYPES.flatMap((log) => Array.from({ length: countPlayerStorageItem(storage.state, log) }, () => log)).slice(0, 3)
  if (logs.length < 3) return fail('木材の探索・取得が不足')
  const tableGrid = Result.getOrThrow(craftGrid(2, 2, ['oak_planks', 'oak_planks', 'oak_planks', 'oak_planks']))
  const stickGrid = Result.getOrThrow(craftGrid(1, 2, ['oak_planks', 'oak_planks']))
  const pickGrid = Result.getOrThrow(craftGrid(3, 3, ['oak_planks', 'oak_planks', 'oak_planks', undefined, 'stick', undefined, undefined, 'stick', undefined]))
  for (const grid of [...logs.map(plankGrid), tableGrid, stickGrid]) {
    const outcome = yield* craftHeadless(runtime, stores, { _tag: 'Craft', grid })
    const current = yield* runtime.observe
    const health = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
    operations.push({ tick: current.tick, intent: 'craft', result: outcome._tag, position: current.pose.feetPosition, health })
    if (outcome._tag === 'Failed') return yield* Effect.fail(outcome.cause)
    if (outcome._tag !== 'Crafted') return fail(`製作失敗: ${outcome._tag}`)
  }
  const context = { coordinator: runtime.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID }
  for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    yield* runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false, viewpoint: { yawRadians: yaw, pitchRadians: -1 } })
    if ((yield* drainGameplayEntityStageFaults(runtime.state)).length > 0) return yield* Effect.fail(new Error('entity stage fault'))

    const health = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
    if (health <= 0) return { goal: { status: 'death' as const, reason: 'player died while placing crafting table' }, operations }
    const target = yield* resolveTargetedBlock(store, context)
    if (Option.isNone(target)) continue
    const adjacent = target.value.adjacentPosition
    const station = blockPosition(BlockAxis(adjacent.x), BlockAxis(adjacent.y), BlockAxis(adjacent.z))
    yield* requestTargetedBlockPlacement(runtime.state, store, context, 'crafting_table')
    yield* runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false })
    if ((yield* drainGameplayEntityStageFaults(runtime.state)).length > 0) return yield* Effect.fail(new Error('entity stage fault'))
    const after = yield* runtime.observe
    const afterHealth = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
    operations.push({ tick: after.tick, intent: 'place', result: 'requested', position: after.pose.feetPosition, health: afterHealth })
    if (afterHealth <= 0) return { goal: { status: 'death' as const, reason: 'player died while placing crafting table' }, operations }
    const reading = yield* store.getBlock(station)
    if (reading._tag !== 'Block' || Result.getOrUndefined(blockTypeOfId(reading.block)) !== 'crafting_table') continue
    const outcome = yield* craftHeadless(runtime, stores, { _tag: 'Craft', grid: pickGrid, station })
    const finished = yield* runtime.observe
    operations.push({ tick: finished.tick, intent: 'craft', result: outcome._tag, position: finished.pose.feetPosition, health: afterHealth })
    if (outcome._tag === 'Failed') return yield* Effect.fail(outcome.cause)
    if (outcome._tag !== 'Crafted') return fail(`木のツルハシの製作失敗: ${outcome._tag}`)
    const afterStorage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    if (countPlayerStorageItem(afterStorage.state, 'wooden_pickaxe') < 1) return fail('木のツルハシの所持を確認できない')
    return { goal: { status: 'observed' as const, value: finished.tick }, operations }
  }
  return fail('作業台を到達可能な位置に設置できない')
})
