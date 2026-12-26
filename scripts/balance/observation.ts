import { BlockAxis, blockPosition, blockTypeOfId } from '@nerima-games/mc-kernel'
import { PlayerStorageSnapshotSchema, isNight, timeOfDay } from '@nerima-games/mc-sim'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { Effect, Option, Ref, Result } from 'effect'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { isLog, LOG_TYPES } from '../../src/autopilot/logs.js'
import { dayPhase } from '../../src/domain/day-night.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { drainGameplayEntityStageFaults, resolveTargetedBlock } from '../../src/stages/registration-core.js'
import { countPlayerStorageItem } from './gameplay-harness.js'
import type { Observation, OperationRecord, Trial } from './progression.js'
import { isShelterClosed } from './shelter.js'
import { takeMined } from './take-mined.js'

export const exploreForFirstLog = (runtime: HeadlessRuntime, store: ChunkStoreApi, maxTicks: number, targetCount: number = 1): Effect.Effect<{ firstLog: Observation<number>, operations: OperationRecord[] }, unknown> => Effect.gen(function* () {
  const context = { coordinator: runtime.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID }
  const operations: OperationRecord[] = []
  let firstLog: Observation<number> = { status: 'exploration-failed', reason: 'no log acquired within exploration limit' }
  for (let step = 0; step < maxTicks; step += 1) {
    const before = yield* runtime.observe
    const target = yield* resolveTargetedBlock(store, context)
    let mining = false
    if (step > 0 && Option.isSome(target)) {
      const reading = yield* store.getBlock(blockPosition(BlockAxis(target.value.position.x), BlockAxis(target.value.position.y), BlockAxis(target.value.position.z)))
      mining = reading._tag === 'Block' && isLog(Result.getOrThrow(blockTypeOfId(reading.block)))
      if (mining) yield* takeMined(runtime, target.value.position)
    }
    const yaw = mining || step === 0 || step % 20 !== 0 ? before.pose.yawRadians : before.pose.yawRadians + Math.PI / 4
    yield* runtime.tick({ movement: { forward: mining ? 0 : 1, strafe: 0 }, jump: false, sneak: false, sprint: false, mine: mining, viewpoint: { yawRadians: yaw, pitchRadians: 0 } })
    const faults = yield* drainGameplayEntityStageFaults(runtime.state)
    if (faults.length > 0) return yield* Effect.fail(new Error('entity stage fault'))
    const after = yield* runtime.observe
    const health = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
    const moved = Math.hypot(after.pose.feetPosition.x - before.pose.feetPosition.x, after.pose.feetPosition.z - before.pose.feetPosition.z) > 0.000001
    operations.push({ tick: after.tick, intent: mining ? 'mine' : 'move', result: health <= 0 ? 'dead' : mining ? 'mining' : moved ? 'moved' : 'blocked', position: after.pose.feetPosition, health })
    if (health <= 0) {
      firstLog = { status: 'death', reason: 'player died during exploration' }
      break
    }
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    if (LOG_TYPES.reduce((sum, log) => sum + countPlayerStorageItem(storage.state, log), 0) >= targetCount) {
      firstLog = { status: 'observed', value: after.tick }
      break
    }
  }
  return { firstLog, operations }
})

export const observeNight = (runtime: HeadlessRuntime, maxTicks: number, shelter?: { store: ChunkStoreApi, position: { x: number, y: number, z: number } }, onDamage?: (count: number) => void, runToDawn = false): Effect.Effect<{ firstNight: Observation<number>, nightEnd: Observation<number>, nightDeath: Observation<boolean>, damageBeforeDusk: Trial['damageBeforeDusk'], died: boolean, operations: OperationRecord[] }, unknown> => Effect.gen(function* () {
  let firstNight: Observation<number> = { status: 'unobserved', reason: 'night did not begin' }
  let nightEnd: Observation<number> = { status: 'unobserved', reason: 'night did not end' }
  const initial = yield* runtime.observe
  let previousNight = isNight(initial.time)
  const initialPhase = Result.getOrThrow(dayPhase(timeOfDay(initial.time)))
  let duskSeen = initialPhase === 'dusk' || initialPhase === 'night'
  const initialDamage = yield* Ref.get(runtime.state.playerDamages)
  let damageIndex = initialDamage.length
  let preDuskDamage = duskSeen ? 0 : initialDamage.filter((event) => (event._tag === 'HostileContact' || event._tag === 'Explosion') && event.damage.amount > 0).length
  if (preDuskDamage > 0) onDamage?.(preDuskDamage)
  let died = false
  let diedAtNight = false
  const operations: OperationRecord[] = []
  for (let step = 0; step < maxTicks; step += 1) {
    yield* runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false })
    const faults = yield* drainGameplayEntityStageFaults(runtime.state)
    if (faults.length > 0) return yield* Effect.fail(new Error('entity stage fault'))

    const current = yield* runtime.observe
    const night = isNight(current.time)
    const nightBefore = previousNight
    if (previousNight && !night) nightEnd = { status: 'observed', value: current.tick }
    previousNight = night
    // Past a death only the clock is followed, to the end of the night.
    if (died) {
      if (nightEnd.status === 'observed') break
      continue
    }
    const phase = Result.getOrThrow(dayPhase(timeOfDay(current.time)))
    const duskNow = phase === 'dusk' || phase === 'night'
    const damage = yield* Ref.get(runtime.state.playerDamages)
    const beforeDamage = preDuskDamage
    if (!duskSeen && !duskNow) preDuskDamage += damage.slice(damageIndex).filter((event) => (event._tag === 'HostileContact' || event._tag === 'Explosion') && event.damage.amount > 0).length
    if (preDuskDamage > beforeDamage) onDamage?.(preDuskDamage)
    damageIndex = damage.length
    duskSeen ||= duskNow
    const health = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
    operations.push({ tick: current.tick, intent: 'wait', result: health <= 0 ? 'dead' : 'advanced', position: current.pose.feetPosition, health })
    if (!nightBefore && night && firstNight.status !== 'observed') firstNight = { status: 'observed', value: current.tick }
    if (health <= 0) {
      died = true
      diedAtNight = night && firstNight.status === 'observed'
      if (!runToDawn || nightEnd.status === 'observed') break
      continue
    }
    if (shelter && !(yield* isShelterClosed(shelter.store, shelter.position.x, shelter.position.y, shelter.position.z))) break
    if (nightEnd.status === 'observed') break
  }
  const damageBeforeDusk = initialPhase === 'dusk' || initialPhase === 'night'
    ? { status: 'unobserved' as const, reason: 'observation started after dusk' }
    : duskSeen
      ? { status: 'observed' as const, value: preDuskDamage }
      : { status: 'partial' as const, value: preDuskDamage, reason: 'observation ended before dusk' }
  const nightDeath: Observation<boolean> = diedAtNight
    ? { status: 'observed', value: true }
    : !died && firstNight.status === 'observed' && nightEnd.status === 'observed'
      ? { status: 'observed', value: false }
      : { status: 'unobserved', reason: died ? 'player died before night' : 'night observation incomplete' }
  return { firstNight, nightEnd, nightDeath, damageBeforeDusk, died, operations }
})
