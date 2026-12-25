import { BlockAxis, blockPosition, blockTypeOfId, EntityId, resolvedBlockOfId, SimulationTick } from '@nerima-games/mc-kernel'
import { PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, type StorageLocation } from '@nerima-games/mc-sim'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'
import type { AutopilotIntent, AutopilotOutcome } from '../../src/autopilot/intent.js'
import { ENDERMAN_DIMENSIONS, entityDimensionsOf } from '../../src/domain/entities/entity-dimensions.js'
import { ENDERMAN_TELEPORT_MIN_BLOCKS } from '../../src/domain/mob/enderman-teleport.js'
import { EYE_LEVEL_OFFSET } from '../../src/domain/in-memory-player.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { drainMeleeAttackResults, requestDroppedItemPickup, requestTargetedPrimaryAttack, resolveTargetedPrimaryAttack } from '../../src/stages/registration-core.js'
import { watchForBlows } from './blows.js'

const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

/** An enderman stands still while looked in the eyes; it is hit from between these distances, nearer only when another stands in the way. */
const STANCES = [{ near: 2.2, far: 2.6 }, { near: 1.4, far: 1.8 }, { near: 0.6, far: 1 }] as const
type Stance = (typeof STANCES)[number]
const STARE_APPROACH_TICKS = 60
/** Blows closer together than this do less. */
const RECOVERY_TICKS = 20
/** A blow often makes an enderman jump away. It stops again once it is looked at from within 16 blocks, so it is watched and walked up to for this long. */
const CHASE_TICKS = 300
/** What an enderman drops lies out of reach from where it was hit: how near to go for it, and for how long. */
const PICKUP_DISTANCE = 1
const PICKUP_TICKS = 20
/** A drop this deep is still walked down without harm. */
const SAFE_DROP = 3
/** Low enough to meet no other enderman's eyes on the way to what one dropped. */
const PICKUP_PITCH = -Math.PI / 3

/** Where a level step in a direction leads: over a wall one high, onto ground, or nowhere safe. */
const stepAhead = (stores: ChunkStoreRegistryApi, feet: Readonly<{ x: number; y: number; z: number; dimension: Parameters<ChunkStoreRegistryApi['forDimension']>[0] }>, dx: number, dz: number) => Effect.gen(function* () {
  const store = stores.forDimension(feet.dimension)
  const read = (y: number) => Effect.map(store.getBlock(blockPosition(BlockAxis(Math.floor(feet.x + dx * 0.6)), BlockAxis(y), BlockAxis(Math.floor(feet.z + dz * 0.6)))), (reading) => {
    if (reading._tag !== 'Block') return 'unsafe'
    const type = Result.getOrUndefined(blockTypeOfId(reading.block))
    if (type === 'lava' || type === 'fire') return 'unsafe'
    return Result.getOrUndefined(resolvedBlockOfId(reading.block))?.properties.collisionShape === 'full' ? 'full' : 'open'
  })
  const level = Math.floor(feet.y + 0.01)
  const [at, above] = [yield* read(level), yield* read(level + 1)]
  if (at === 'unsafe' || above !== 'open') return 'none'
  if (at === 'full') return (yield* read(level + 2)) === 'open' ? 'up' : 'none'
  for (let drop = 1; drop <= SAFE_DROP; drop += 1) {
    const under = yield* read(level - drop)
    if (under !== 'open') return under === 'full' ? 'level' : 'none'
  }
  return 'none'
})

/** One tick of looking an enderman in the eyes while moving to where it can be hit: whether it can be by now. Undefined once it is gone. */
const stareAt = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, id: EntityId, { near, far }: Stance) => Effect.gen(function* () {
  const { feetPosition: feet } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose
  const target = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state.entities.find((entity) => entity.id === id && entity.dimension === feet.dimension)
  if (target === undefined) return undefined
  const dx = target.feetPosition.x - feet.x, dz = target.feetPosition.z - feet.z
  const dy = target.feetPosition.y + ENDERMAN_DIMENSIONS.eyeHeight - feet.y - EYE_LEVEL_OFFSET
  const distance = Math.hypot(dx, dz)
  if (distance >= near && distance <= far) {
    yield* runtime.tick({ ...idle, viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: Math.atan2(dy, distance) } })
    return true
  }
  const way = distance > far ? 1 : -1
  const length = distance || 1
  const ahead = yield* stepAhead(stores, feet, way * dx / length, way * dz / length)
  yield* runtime.tick({
    ...idle,
    movement: { forward: ahead === 'none' ? 0 : way, strafe: 0 },
    jump: ahead === 'up' && (yield* runtime.observe).grounded,
    viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: Math.atan2(dy, distance) },
  })
  // With no room to back away, too near will have to do.
  return way < 0 && ahead === 'none'
})

/** Close in on an enderman without ever looking away from its eyes. */
const closeIn = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, id: EntityId, stance: Stance) => Effect.gen(function* () {
  const healthPoints = Effect.map(runtime.state.survivalHunger.snapshot, ({ vitals }) => vitals.healthPoints)
  const unhurt = yield* healthPoints
  for (let tick = 0; tick < STARE_APPROACH_TICKS; tick += 1) {
    // The one stared at cannot strike, so another has.
    if ((yield* healthPoints) < unhurt) return 'Struck' as const
    const ready = yield* stareAt(runtime, stores, id, stance)
    if (ready === undefined) return 'Unavailable' as const
    if (ready) return undefined
  }
  return 'OutOfReach' as const
})

/** Walk to where an enderman fell, as far as there is ground and until a blow falls. */
const goTo = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, place: Readonly<{ x: number; z: number }>, struck: Effect.Effect<boolean>) => Effect.gen(function* () {
  for (let tick = 0; tick < PICKUP_TICKS; tick += 1) {
    const { feetPosition: feet } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose
    const dx = place.x - feet.x, dz = place.z - feet.z
    const distance = Math.hypot(dx, dz)
    if (distance <= PICKUP_DISTANCE) return
    const ahead = yield* stepAhead(stores, feet, dx / distance, dz / distance)
    if (ahead === 'none') return
    yield* runtime.tick({ ...idle, movement: { forward: 1, strafe: 0 }, jump: ahead === 'up' && (yield* runtime.observe).grounded, viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: PICKUP_PITCH } })
    if (yield* struck) return
  }
})

/** One blow. An enderman is walked up to first and stared down afterwards; anything else has to be in reach already. */
export const attackHeadless = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, intent: Extract<AutopilotIntent, { readonly _tag: 'Attack' }>, selected: StorageLocation | undefined): Effect.Effect<AutopilotOutcome> => Effect.gen(function* () {
  const player = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema))
  if (Result.isFailure(player)) return { _tag: 'Failed', reason: 'Unavailable', cause: player.failure }
  if (intent.target === 'ender-dragon') {
    const dragon = (yield* runtime.end.snapshot).dragon
    if (dragon === undefined) return { _tag: 'Failed', reason: 'Unavailable' }
    const before = yield* runtime.state.enderDragonEncounter.snapshot
    const feet = player.success.state.pose.feetPosition
    const dx = dragon.position.x - feet.x, dy = dragon.position.y - feet.y - EYE_LEVEL_OFFSET, dz = dragon.position.z - feet.z
    if (Math.hypot(dx, dy, dz) > 5) return { _tag: 'Failed', reason: 'Unavailable' }
    const aimed = yield* Effect.result(runtime.tick({ ...idle, viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: Math.atan2(dy, Math.hypot(dx, dz)) } }))
    if (Result.isFailure(aimed)) return { _tag: 'Failed', reason: 'Blocked', cause: aimed.failure }
    const attacked = yield* runtime.end.attackDragon(selected)
    if (attacked.kind === 'Failed') {
      const after = yield* runtime.state.enderDragonEncounter.snapshot
      if (attacked.reason !== 'OutOfReach' || before.phase !== 'perching' || after.phase === 'perching') return { _tag: 'Failed', reason: attacked.reason }
    }
    for (let tick = 0; tick < 20; tick += 1) {
      const waited = yield* Effect.result(runtime.tick(idle))
      if (Result.isFailure(waited)) return { _tag: 'Failed', reason: 'Blocked', cause: waited.failure }
    }
    return { _tag: 'Completed' }
  }
  const roster = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))
  if (Result.isFailure(roster)) return { _tag: 'Failed', reason: 'Unavailable', cause: roster.failure }
  const found = roster.success.state.entities.find((entity) => entity.id === intent.target && entity.dimension === player.success.state.pose.feetPosition.dimension)
  if (found === undefined) return { _tag: 'Failed', reason: 'Unavailable' }
  const staring = found.kind === 'enderman'
  const store = stores.forDimension(player.success.state.pose.feetPosition.dimension)
  const context = { coordinator: runtime.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID }
  let fell = found.feetPosition
  /** Turn to the middle of the target: whether a blow would land on it from here. */
  const aim = Effect.gen(function* () {
    const { feetPosition: feet } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose
    const target = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state.entities.find((entity) => entity.id === intent.target) ?? found
    fell = target.feetPosition
    const dx = target.feetPosition.x - feet.x, dy = target.feetPosition.y + entityDimensionsOf(target.kind).height / 2 - feet.y - EYE_LEVEL_OFFSET, dz = target.feetPosition.z - feet.z
    yield* runtime.tick({ ...idle, viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: Math.atan2(dy, Math.hypot(dx, dz)) } })
    const resolution = yield* resolveTargetedPrimaryAttack(store, context)
    return resolution._tag === 'Melee' && resolution.target.id === intent.target
  })
  const struck = yield* watchForBlows(runtime)
  let stance: Stance = STANCES[0]
  let aimed = false
  for (const next of staring ? STANCES : STANCES.slice(0, 1)) {
    stance = next
    const closed = staring ? yield* Effect.result(closeIn(runtime, stores, intent.target, stance)) : Result.succeed(undefined)
    if (Result.isFailure(closed)) return { _tag: 'Failed', reason: 'Blocked', cause: closed.failure }
    if (closed.success === 'Unavailable') return { _tag: 'Failed', reason: 'Unavailable' }
    if (closed.success === 'Struck') return { _tag: 'Failed', reason: 'OutOfReach' }
    if (closed.success === 'OutOfReach') continue
    const hit = yield* Effect.result(aim)
    if (Result.isFailure(hit)) return { _tag: 'Failed', reason: 'Blocked', cause: hit.failure }
    aimed = hit.success
    if (aimed) break
  }
  if (!aimed) return { _tag: 'Failed', reason: 'OutOfReach' }
  const storage = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
  if (Result.isFailure(storage)) return { _tag: 'Failed', reason: 'Unavailable', cause: storage.failure }
  const held = selected?._tag === 'Inventory' ? storage.success.state.inventory.slots[selected.slotIndex] : undefined
  if (selected !== undefined && held === undefined) return { _tag: 'Failed', reason: 'Unavailable' }
  const activity = yield* Effect.result(runtime.state.survivalHunger.submit({ _tag: 'attack', count: 1 }))
  if (Result.isFailure(activity)) return { _tag: 'Failed', reason: 'Unavailable', cause: activity.failure }
  const queued = yield* Effect.result(requestTargetedPrimaryAttack(runtime.state, store, context, selected === undefined ? {} : { toolLocation: selected }))
  if (Result.isFailure(queued)) return { _tag: 'Failed', reason: 'Unavailable', cause: queued.failure }
  if (queued.success._tag !== 'Melee' || queued.success.target.id !== intent.target) return { _tag: 'Failed', reason: 'Blocked' }
  const requestId = queued.success.requestId
  const attackTick = yield* Effect.result(runtime.tick(idle))
  if (Result.isFailure(attackTick)) return { _tag: 'Failed', reason: 'Blocked', cause: attackTick.failure }
  const results = yield* drainMeleeAttackResults(runtime.state)
  if (!results.some((result) => result.requestId === requestId && result.success)) return { _tag: 'Failed', reason: 'Blocked', cause: results }
  let gone = !staring
  let hurt = yield* struck
  let jumped = false
  let ready = false
  // Whichever enderman struck is to be seen to first.
  for (let tick = 0; !hurt && (tick < RECOVERY_TICKS || (jumped && !ready && !gone && tick < CHASE_TICKS)); tick += 1) {
    const standing = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))
    if (Result.isFailure(standing)) return { _tag: 'Failed', reason: 'Unavailable', cause: standing.failure }
    const place = standing.success.state.entities.find((entity) => entity.id === intent.target)?.feetPosition ?? fell
    jumped ||= Math.hypot(place.x - fell.x, place.z - fell.z) >= ENDERMAN_TELEPORT_MIN_BLOCKS
    fell = place
    const waited = yield* Effect.result(gone ? Effect.as(runtime.tick(idle), undefined) : stareAt(runtime, stores, intent.target, stance))
    if (Result.isFailure(waited)) return { _tag: 'Failed', reason: 'Blocked', cause: waited.failure }
    ready = waited.success === true
    gone ||= waited.success === undefined
    hurt = yield* struck
  }
  if (staring && !gone) {
    const left = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))
    if (Result.isFailure(left)) return { _tag: 'Failed', reason: 'Unavailable', cause: left.failure }
    gone = !left.success.state.entities.some((entity) => entity.id === intent.target)
  }
  if (staring && gone && !hurt) {
    const collected = yield* Effect.result(goTo(runtime, stores, fell, struck))
    if (Result.isFailure(collected)) return { _tag: 'Failed', reason: 'Blocked', cause: collected.failure }
  }
  const frame = yield* runtime.observe
  yield* requestDroppedItemPickup(runtime.state, { actor: EntityId('autopilot'), tick: SimulationTick(frame.tick), position: frame.pose.feetPosition })
  const pickup = yield* Effect.result(runtime.tick(idle))
  if (Result.isFailure(pickup)) return { _tag: 'Failed', reason: 'Blocked', cause: pickup.failure }
  return staring && gone ? { _tag: 'Completed', killed: true } : { _tag: 'Completed' }
})
