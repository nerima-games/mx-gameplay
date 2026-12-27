import { BlockAxis, blockPosition, blockOfPlaceableItem, blockTypeOfId, isPlaceableItem } from '@nerima-games/mc-kernel'
import { PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, type StorageLocation } from '@nerima-games/mc-sim'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Option, Result } from 'effect'
import type { AutopilotIntent, AutopilotOutcome } from '../../src/trial-autopilot/intent.js'
import { EYE_LEVEL_OFFSET } from '../../src/domain/in-memory-player.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { requestTargetedBlockPlacement, resolveTargetedBlock } from '../../src/stages/registration-core.js'

/** On the roof of a fortress, how far short of the middle of a cell inside to stop and look again: first just before the edge, then just past it, where a body is still held up. Anywhere else one that slides too far falls. */
const LEAN_DISTANCES = [0.6, 0.35] as const
/** Further off than this, the edge in between is not the player's own. */
const LEAN_RANGE = 1.6
const LEAN_TICK_LIMIT = 10
/** To lay the floor beside its own, a player sneaks out past the edge, which it does not fall off then. */
const SNEAK_DISTANCES = [0.35] as const
const SNEAK_TICK_LIMIT = 40
const WALK_BLOCKS_PER_TICK = 0.2
const SNEAK_BLOCKS_PER_TICK = 0.06
/** This near the middle of its cell, the 0.6 wide body hits its head on nothing beside it. */
const CLEAR_DISTANCE = 0.15
const CENTRE_TICK_LIMIT = 10
/** Nearer the middle of another cell than this both ways, the 0.6 wide body is partly in it. */
const BODY_CLEARANCE = 0.8
/** More than one jump takes. */
const JUMP_TICK_LIMIT = 20
const STRAIGHT_DOWN = -Math.PI / 2

const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

export const placeHeadless = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, intent: Extract<AutopilotIntent, { readonly _tag: 'Place' }>, selected: StorageLocation | undefined): Effect.Effect<AutopilotOutcome> => Effect.gen(function* () {
  if (selected?._tag !== 'Inventory') return { _tag: 'Failed', reason: 'MissingItems' } as const
  const storage = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
  if (Result.isFailure(storage)) return { _tag: 'Failed', reason: 'Unavailable', cause: storage.failure } as const
  const item = storage.success.state.inventory.slots[selected.slotIndex]?.item
  if (item === undefined || !isPlaceableItem(item)) return { _tag: 'Failed', reason: 'MissingItems' } as const
  const player = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema))
  if (Result.isFailure(player)) return { _tag: 'Failed', reason: 'Unavailable', cause: player.failure } as const
  const feet = player.success.state.pose.feetPosition
  const store = stores.forDimension(feet.dimension)
  const before = yield* store.getBlock(intent.target)
  if (before._tag !== 'Block' || before.block !== 0) return { _tag: 'Failed', reason: 'Blocked' } as const
  const context = { coordinator: runtime.coordinator, playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID, entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID }
  const position = Effect.map(runtime.observe, ({ pose }) => pose.feetPosition)
  /** Whether what is looked at is a face a block would go onto to fill the cell. */
  const facing = Effect.map(resolveTargetedBlock(store, context), Option.exists(({ adjacentPosition: at }) => Number(at.x) === intent.target.x && Number(at.y) === intent.target.y && Number(at.z) === intent.target.z))
  const inOwnCell = intent.target.x === Math.floor(feet.x) && intent.target.y === Math.floor(feet.y) && intent.target.z === Math.floor(feet.z)
  const ground = yield* store.getBlock(blockPosition(BlockAxis(Math.floor(feet.x)), BlockAxis(Math.floor(feet.y) - 1), BlockAxis(Math.floor(feet.z))))
  // Whoever has climbed back up through a roof stands on their own block in it.
  const roof = yield* Effect.forEach([[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const, ([dx, dz]) => store.getBlock(blockPosition(BlockAxis(Math.floor(feet.x) + dx), BlockAxis(Math.floor(feet.y) - 1), BlockAxis(Math.floor(feet.z) + dz))))
  const onRoof = intent.target.y < Math.floor(feet.y) - 1 && roof.some((reading) => reading._tag === 'Block' && Result.getOrUndefined(blockTypeOfId(reading.block)) === 'nether_brick')
  const sneak = ground._tag === 'Block' && ground.block !== 0 && intent.target.y === Math.floor(feet.y) - 1 && Math.abs(intent.target.x - Math.floor(feet.x)) + Math.abs(intent.target.z - Math.floor(feet.z)) === 1
  const leans = sneak ? SNEAK_DISTANCES : onRoof ? LEAN_DISTANCES : []
  const [pace, limit] = sneak ? [SNEAK_BLOCKS_PER_TICK, SNEAK_TICK_LIMIT] : [WALK_BLOCKS_PER_TICK, LEAN_TICK_LIMIT]
  let found = false
  const level = intent.target.y - Math.floor(feet.y)
  const inTheWay = (level === 0 || level === 1) && Math.abs(intent.target.x + 0.5 - feet.x) < BODY_CLEARANCE && Math.abs(intent.target.z + 0.5 - feet.z) < BODY_CLEARANCE
  for (let tick = 0; (inOwnCell || inTheWay) && ground._tag === 'Block' && ground.block !== 0 && tick < CENTRE_TICK_LIMIT; tick += 1) {
    const { x, z } = yield* position
    const dx = Math.floor(feet.x) + 0.5 - x, dz = Math.floor(feet.z) + 0.5 - z
    const off = Math.hypot(dx, dz)
    if (off <= CLEAR_DISTANCE) break
    const centred = yield* Effect.result(runtime.tick({ ...idle, movement: { forward: Math.min(1, off / WALK_BLOCKS_PER_TICK), strafe: 0 }, viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: STRAIGHT_DOWN } }))
    if (Result.isFailure(centred)) return { _tag: 'Failed', reason: 'Blocked', cause: centred.failure } as const
  }
  if (inOwnCell) {
    // Jump, and put it underfoot on the way.
    for (let tick = 0; !found && tick < JUMP_TICK_LIMIT; tick += 1) {
      const jumped = yield* Effect.result(runtime.tick({ ...idle, jump: true, viewpoint: { yawRadians: 0, pitchRadians: STRAIGHT_DOWN } }))
      if (Result.isFailure(jumped)) return { _tag: 'Failed', reason: 'Blocked', cause: jumped.failure } as const
      if ((yield* position).y < intent.target.y + 1) continue
      const seen = yield* Effect.result(facing)
      if (Result.isFailure(seen)) return { _tag: 'Failed', reason: 'Unavailable', cause: seen.failure } as const
      found = seen.success
    }
  }
  for (let lean = 0; !inOwnCell && !found && lean <= leans.length; lean += 1) {
    if (lean > 0) {
      // Its own edge hides from the player what is just beyond and below it.
      const { x, z } = yield* position
      const dx = intent.target.x + 0.5 - x, dz = intent.target.z + 0.5 - z
      const sideways = Math.abs(dx) < Math.abs(dz)
      const away = Math.max(Math.abs(dx), Math.abs(dz))
      if (away > LEAN_RANGE) break
      const viewpoint = { yawRadians: sideways ? Math.atan2(0, -dz) : Math.atan2(-dx, 0), pitchRadians: 0 }
      let left = away - leans[lean - 1]!
      for (let tick = 0; left > 0.01 && tick < limit; tick += 1) {
        const leant = yield* Effect.result(runtime.tick({ ...idle, sneak, movement: { forward: Math.min(1, left / pace), strafe: 0 }, viewpoint }))
        if (Result.isFailure(leant)) return { _tag: 'Failed', reason: 'Blocked', cause: leant.failure } as const
        const now = yield* position
        left = Math.abs(sideways ? intent.target.z + 0.5 - now.z : intent.target.x + 0.5 - now.x) - leans[lean - 1]!
      }
    }
    const from = yield* position
    for (const [sx, sy, sz] of [[0, -1, 0], [-1, 0, 0], [1, 0, 0], [0, 0, -1], [0, 0, 1], [0, 1, 0]] as const) {
      const support = blockPosition(BlockAxis(intent.target.x + sx), BlockAxis(intent.target.y + sy), BlockAxis(intent.target.z + sz))
      const reading = yield* store.getBlock(support)
      const type = reading._tag === 'Block' ? Result.getOrUndefined(blockTypeOfId(reading.block)) : undefined
      if (type === undefined || type === 'air' || type === 'water' || type === 'lava') continue
      const dx = support.x + 0.5 - sx * 0.49 - from.x, dy = support.y + 0.5 - sy * 0.49 - (from.y + EYE_LEVEL_OFFSET), dz = support.z + 0.5 - sz * 0.49 - from.z
      const viewpoint = { yawRadians: Math.atan2(-dx, -dz), pitchRadians: Math.atan2(dy, Math.hypot(dx, dz)) }
      const aimed = yield* Effect.result(runtime.tick({ ...idle, viewpoint }))
      if (Result.isFailure(aimed)) return { _tag: 'Failed', reason: 'Blocked', cause: aimed.failure } as const
      const seen = yield* Effect.result(facing)
      if (Result.isFailure(seen)) return { _tag: 'Failed', reason: 'Unavailable', cause: seen.failure } as const
      found = seen.success
      if (found) break
    }
  }
  if (!found) return { _tag: 'Failed', reason: 'OutOfReach' } as const
  const queued = yield* Effect.result(requestTargetedBlockPlacement(runtime.state, store, context, item))
  if (Result.isFailure(queued)) return { _tag: 'Failed', reason: 'Unavailable', cause: queued.failure } as const
  const placed = yield* Effect.result(runtime.tick(idle))
  if (Result.isFailure(placed)) return { _tag: 'Failed', reason: 'Blocked', cause: placed.failure } as const
  const block = yield* store.getBlock(intent.target)
  return block._tag === 'Block' && Result.getOrUndefined(blockTypeOfId(block.block)) === blockOfPlaceableItem(item) ? { _tag: 'Completed' } as const : { _tag: 'Failed', reason: 'Blocked' } as const
})
