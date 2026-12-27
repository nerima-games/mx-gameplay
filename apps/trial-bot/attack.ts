import { BlockAxis, blockPosition, blockTypeOfId, EntityId, resolvedBlockOfId, SimulationTick, WorldPositionSchema, type Position } from '@nerima-games/mc-kernel'
import { PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, type StorageLocation } from '@nerima-games/mc-sim'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Result, Schema } from 'effect'
import type { AutopilotIntent, AutopilotOutcome } from '../../src/trial-autopilot/intent.js'
import { observeDistant } from '../../src/trial-autopilot/observation.js'
import { ENDERMAN_DIMENSIONS, entityDimensionsOf } from '../../src/domain/entities/entity-dimensions.js'
import { isHostileMobSnapshot } from '../../src/domain/entities/mob-frame.js'
import { meleeAttackCooldownForItem } from '../../src/domain/interactions/melee-attack.js'
import { DAMAGE_IMMUNITY_TICKS } from '../../src/domain/mob/hostile-combat.js'
import { ENDERMAN_STARE_TELEPORT_DISTANCE_BLOCKS, ENDERMAN_TELEPORT_MIN_BLOCKS } from '../../src/domain/mob/enderman-teleport.js'
import { EYE_LEVEL_OFFSET } from '../../src/domain/in-memory-player.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { drainMeleeAttackResults, requestDroppedItemPickup, requestTargetedPrimaryAttack, resolveTargetedPrimaryAttack } from '../../src/stages/registration-core.js'
import { watchForHeavyBlows } from './blows.js'
import { trace } from './main.js'

const worldPosition = Schema.decodeUnknownSync(WorldPositionSchema)
const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

/** An enderman is hit from between these distances, nearer only when another stands in the way. */
const STANCES = [{ near: 2.2, far: 2.6 }, { near: 1.4, far: 1.8 }, { near: 0.6, far: 1 }] as const
type Stance = (typeof STANCES)[number]
const STARE_APPROACH_TICKS = 60
/** These hurt only by touch, from nearer than they are struck from, and come on slower than the player backs away. */
const TOUCHING: ReadonlyArray<string> = ['zombie', 'zombie_villager', 'drowned', 'spider']
/** The eyes leave an angry enderman's before it is near enough to jump away from them: the gaze is judged after the step, which this more than covers. */
const EYES_OFF_DISTANCE = ENDERMAN_STARE_TELEPORT_DISTANCE_BLOCKS + 0.5
/** Whatever is held, blows this far apart do their all. */
const RECOVERY_TICKS = 20
/** A blow often makes an enderman jump away. It stops again once it is looked at from within 16 blocks, so it is watched and walked up to for this long. */
const CHASE_TICKS = 300
/** One that jumps out of sight is looked for from where it was last seen for no longer than this. */
const SEARCH_TICKS = 60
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

type Feet = Parameters<typeof stepAhead>[1]

/** Whether there is any way left to go to a place, and ground to go on. */
const wayTo = (stores: ChunkStoreRegistryApi, feet: Feet, place: Readonly<{ x: number; z: number }>) => Effect.gen(function* () {
  const dx = place.x - feet.x, dz = place.z - feet.z
  const distance = Math.hypot(dx, dz)
  const ahead = distance <= PICKUP_DISTANCE ? 'none' : yield* stepAhead(stores, feet, dx / distance, dz / distance)
  return { yawRadians: Math.atan2(-dx, -dz), open: ahead !== 'none', up: ahead === 'up' }
})

/** One tick towards a place with the eyes on the ground, or of standing still where the way ends: whether there was any. */
const stepTowards = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, feet: Feet, place: Readonly<{ x: number; z: number }>) => Effect.gen(function* () {
  const { yawRadians, open, up } = yield* wayTo(stores, feet, place)
  yield* runtime.tick({ ...idle, movement: { forward: open ? 1 : 0, strafe: 0 }, jump: up && (yield* runtime.observe).grounded, viewpoint: { yawRadians, pitchRadians: PICKUP_PITCH } })
  return open
})

/** `Gone` when it vanished before the player's eyes, which only its death does; one that is out of them is `Unseen`, whatever became of it. */
type Sight = 'Seen' | 'Unseen' | 'Gone'

/** Follow a mob by sight alone, but for the anger read while it is seen: where it was last seen, and whether its legs or its head are seen now. It was in sight when it was chosen, at `from`. */
const watchTarget = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, id: EntityId, from: Position) => {
  let place = from
  let sight: Sight = 'Seen'
  let angry = false
  const look = Effect.gen(function* () {
    const { pose } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state
    const { dimension } = pose.feetPosition
    const entity = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state.entities.find((candidate) => candidate.id === id && candidate.dimension === dimension)
    if (entity === undefined) {
      if (sight === 'Seen') sight = 'Gone'
      return sight
    }
    const { x, y, z } = entity.feetPosition
    const { entities: seen } = yield* observeDistant({
      pose,
      entities: [y, y + entityDimensionsOf(entity.kind).height - 1].map((level) => ({ id, kind: entity.kind, position: worldPosition({ x, y: level, z, dimension }) })),
      getBlock: stores.forDimension(dimension).getBlock,
      blocks: [],
    })
    if (seen.length > 0) {
      place = entity.feetPosition
      angry = isHostileMobSnapshot(entity.behaviour) && entity.behaviour.endermanAnger?.stareTicks === 5
    }
    sight = seen.length > 0 ? 'Seen' : 'Unseen'
    return sight
  })
  return { look, place: () => place, angry: () => angry }
}

/** `Ready` once the target can be hit; `Stuck` with nowhere to go on to, where waiting brings it no nearer: one stared at stands still. */
type Closing = 'Ready' | 'Closing' | 'Stuck'

/** One tick of moving to where an enderman can be hit, looking at it, or at the ground while it is out of sight. A calm one stands still, and being looked in the eyes angers it, so the eyes stay on its body; an angry one stands still while looked in the eyes, but jumps away from that look near by. */
const stareAt = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, place: Position, angry: boolean, seen: boolean, { near, far }: Stance) => Effect.gen(function* (): Effect.fn.Return<Closing, Effect.Error<ReturnType<typeof stepTowards>>> {
  const { feetPosition: feet } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose
  if (!seen) {
    return (yield* stepTowards(runtime, stores, feet, place)) ? 'Closing' : 'Stuck'
  }
  const dx = place.x - feet.x, dz = place.z - feet.z
  const distance = Math.hypot(dx, dz)
  const stare = angry && Math.hypot(distance, place.y - feet.y) >= EYES_OFF_DISTANCE
  const dy = place.y + (stare ? ENDERMAN_DIMENSIONS.eyeHeight : ENDERMAN_DIMENSIONS.height / 2) - feet.y - EYE_LEVEL_OFFSET
  if (distance >= near && distance <= far) {
    yield* runtime.tick({ ...idle, viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: Math.atan2(dy, distance) } })
    return 'Ready'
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
  return ahead !== 'none' ? 'Closing' : way < 0 ? 'Ready' : 'Stuck'
})

/** Close in on an enderman without ever losing sight of it. */
const closeIn = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, target: ReturnType<typeof watchTarget>, stance: Stance) => Effect.gen(function* () {
  const healthPoints = Effect.map(runtime.state.survivalHunger.snapshot, ({ vitals }) => vitals.healthPoints)
  const unhurt = yield* healthPoints
  for (let tick = 0; tick < STARE_APPROACH_TICKS; tick += 1) {
    // Another has struck, or this one has with the eyes off it.
    if ((yield* healthPoints) < unhurt) return 'Struck' as const
    const sight = yield* target.look
    if (sight === 'Gone') return 'Unavailable' as const
    if ((yield* stareAt(runtime, stores, target.place(), target.angry(), sight === 'Seen', stance)) === 'Ready') return undefined
  }
  return 'OutOfReach' as const
})

/** Back away with the eyes on the target, no further than it can be struck from, until the next blow is ready or it is dead. */
const backAway = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, target: ReturnType<typeof watchTarget>, ready: (ticks: number) => boolean) => Effect.gen(function* () {
  for (let tick = 0; tick < RECOVERY_TICKS && !ready(tick); tick += 1) {
    if ((yield* target.look) === 'Gone') return
    const { feetPosition: feet } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose
    const place = target.place()
    const dx = place.x - feet.x, dz = place.z - feet.z
    const distance = Math.hypot(dx, dz)
    const length = distance || 1
    const back = distance < STANCES[0].near && (yield* stepAhead(stores, feet, -dx / length, -dz / length)) === 'level'
    yield* runtime.tick({ ...idle, movement: { forward: back ? -1 : 0, strafe: 0 }, viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: 0 } })
  }
})

/** Walk to where an enderman fell, as far as there is ground and until a blow falls. */
const goTo = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, place: Readonly<{ x: number; z: number }>, struck: Effect.Effect<boolean>) => Effect.gen(function* () {
  for (let tick = 0; tick < PICKUP_TICKS; tick += 1) {
    const { feetPosition: feet } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose
    if (!(yield* wayTo(stores, feet, place)).open) return
    yield* stepTowards(runtime, stores, feet, place)
    if (yield* struck) return
  }
})

const hasJumped = (from: Position, to: Position) => Math.hypot(to.x - from.x, to.z - from.z) >= ENDERMAN_TELEPORT_MIN_BLOCKS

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
  const target = watchTarget(runtime, stores, intent.target, found.feetPosition)
  /** Turn to the middle of the target: whether a blow would land on it from here. */
  const aim = Effect.gen(function* () {
    const { feetPosition: feet } = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose
    yield* target.look
    const place = target.place()
    const dx = place.x - feet.x, dy = place.y + entityDimensionsOf(found.kind).height / 2 - feet.y - EYE_LEVEL_OFFSET, dz = place.z - feet.z
    yield* runtime.tick({ ...idle, viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: Math.atan2(dy, Math.hypot(dx, dz)) } })
    const resolution = yield* resolveTargetedPrimaryAttack(store, context)
    if (resolution._tag !== 'Melee' || resolution.target.id !== intent.target) {
      // Measurement only: what the blow would have landed on instead.
      const now = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose.feetPosition
      const about = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state.entities.filter((entity) => entity.dimension === now.dimension && Math.hypot(entity.feetPosition.x - now.x, entity.feetPosition.z - now.z) < 6)
      trace(`missed ${(yield* runtime.observe).tick} target=${intent.target} at ${now.x.toFixed(2)},${now.y.toFixed(2)},${now.z.toFixed(2)} aimed=${place.x.toFixed(2)},${place.y.toFixed(2)},${place.z.toFixed(2)} got=${JSON.stringify(resolution)} about=${about.map(({ id, kind, feetPosition: p }) => `${id}:${kind}:${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)}`).join(' ')}`)
    }
    return resolution._tag === 'Melee' && resolution.target.id === intent.target
  })
  const struck = yield* watchForHeavyBlows(runtime)
  let stance: Stance = STANCES[0]
  let aimed = false
  let blocked = 0
  for (let attempt = 0; attempt < (staring ? STANCES.length : 1); attempt += 1) {
    stance = STANCES[blocked] ?? stance
    const closed = staring ? yield* Effect.result(closeIn(runtime, stores, target, stance)) : Result.succeed(undefined)
    if (Result.isFailure(closed)) return { _tag: 'Failed', reason: 'Blocked', cause: closed.failure }
    if (closed.success === 'Unavailable') return { _tag: 'Failed', reason: 'Unavailable' }
    if (closed.success === 'Struck') return { _tag: 'Failed', reason: 'OutOfReach' }
    if (closed.success === 'OutOfReach') continue
    const hit = yield* Effect.result(aim)
    if (Result.isFailure(hit)) return { _tag: 'Failed', reason: 'Blocked', cause: hit.failure }
    aimed = hit.success
    if (aimed) break
    const before = target.place()
    const sight = yield* Effect.result(target.look)
    if (Result.isFailure(sight)) return { _tag: 'Failed', reason: 'Unavailable', cause: sight.failure }
    // One that jumped away as the eyes left its own was missed for that, and is to be hit from as far as before.
    if (sight.success === 'Seen' && !hasJumped(before, target.place())) blocked += 1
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
  /** Whether the next blow would do its all by now, and land. */
  const recovered = (ticks: number) => ticks >= DAMAGE_IMMUNITY_TICKS && Result.getOrThrow(meleeAttackCooldownForItem(held?.item, ticks)).charge >= 1
  const touching = TOUCHING.includes(found.kind)
  if (touching) {
    const backed = yield* Effect.result(backAway(runtime, stores, target, recovered))
    if (Result.isFailure(backed)) return { _tag: 'Failed', reason: 'Blocked', cause: backed.failure }
  }
  let gone = !staring
  let hurt = yield* struck
  let jumped = false
  let closing: Closing = 'Closing'
  let unseen = 0
  // Whichever enderman struck is to be seen to first.
  for (let tick = 0; !touching && !hurt && ((tick < RECOVERY_TICKS && (gone || !recovered(tick))) || (jumped && closing === 'Closing' && !gone && unseen < SEARCH_TICKS && tick < CHASE_TICKS)); tick += 1) {
    const before = target.place()
    const sight = yield* Effect.result(target.look)
    if (Result.isFailure(sight)) return { _tag: 'Failed', reason: 'Unavailable', cause: sight.failure }
    const place = target.place()
    unseen = sight.success === 'Unseen' ? unseen + 1 : 0
    jumped ||= unseen > 0 || hasJumped(before, place)
    const over = gone
    gone ||= sight.success === 'Gone'
    const waited = yield* Effect.result(over ? Effect.as(runtime.tick(idle), 'Closing' as const) : gone ? Effect.succeed('Closing' as const) : stareAt(runtime, stores, place, target.angry(), unseen === 0, stance))
    if (Result.isFailure(waited)) return { _tag: 'Failed', reason: 'Blocked', cause: waited.failure }
    closing = waited.success
    hurt = yield* struck
  }
  if (staring && !gone) {
    const left = yield* Effect.result(target.look)
    if (Result.isFailure(left)) return { _tag: 'Failed', reason: 'Unavailable', cause: left.failure }
    gone = left.success === 'Gone'
  }
  if (staring && gone && !hurt) {
    const collected = yield* Effect.result(goTo(runtime, stores, target.place(), struck))
    if (Result.isFailure(collected)) return { _tag: 'Failed', reason: 'Blocked', cause: collected.failure }
  }
  const frame = yield* runtime.observe
  yield* requestDroppedItemPickup(runtime.state, { actor: EntityId('autopilot'), tick: SimulationTick(frame.tick), position: frame.pose.feetPosition })
  const pickup = yield* Effect.result(runtime.tick(idle))
  if (Result.isFailure(pickup)) return { _tag: 'Failed', reason: 'Blocked', cause: pickup.failure }
  return staring && gone ? { _tag: 'Completed', killed: true } : { _tag: 'Completed' }
})
