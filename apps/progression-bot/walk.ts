import { BlockAxis, blockPosition, blockTypeOfId, type BlockId, type BlockPosition, type BlockPositionKey, EntityId, EntityKind, SimulationTick } from '@nerima-games/mc-kernel'
import { PlayerServiceSnapshotSchema } from '@nerima-games/mc-sim'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'
import { EAT_HUNGER } from '../../src/autopilot/chores.js'
import { ExplorationDistance } from '../../src/autopilot/explore.js'
import type { AutopilotIntent, AutopilotOutcome } from '../../src/autopilot/intent.js'
import { nextStep, seeFooting } from '../../src/autopilot/navigate.js'
import { PLAYER_HALF_WIDTH } from '../../src/domain/interactions/place-block.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { getPlayerMovementSpeedMultiplier, requestDroppedItemPickup } from '../../src/stages/registration-core.js'
import { GAMEPLAY_PLAYER_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { mobsInSight, watchForBlows } from './blows.js'

const ARRIVAL_DISTANCE = 0.35
/** Within this of the middle of a one block hole, the 0.6 wide body rests on no neighbour. */
const DROP_DISTANCE = 0.15
const WALK_BLOCKS_PER_TICK = 0.2
/** Absorbs the float error of a player resting on a block. */
const GROUND_EPSILON = 0.001
const WALK_TICK_LIMIT = 100
/** An enderman looked in the eyes from afar comes for the player, so the way through the nether is gone with the eyes down. */
const NETHER_PITCH = -Math.PI / 3
/** Extra ticks to finish a fall that is under way when the walk's ticks run out. */
const LANDING_TICK_LIMIT = 200

/** A creeper is kept further off than it can light its fuse from, however healthy the player. */
export const CREEPER_DISTANCE: ExplorationDistance = ExplorationDistance(8)
/** In this time a creeper and a walker come less than two blocks nearer each other. */
const LOOKOUT_TICKS = 5
const CREEPERS = [EntityKind('creeper')]

export type WalkTimeoutReason = 'creeper' | 'damage' | 'walk-limit' | 'landing-limit'
export type WalkTrace = Readonly<{
  tick: number
  position: { readonly x: number; readonly y: number; readonly z: number }
  velocity: { readonly x: number; readonly y: number; readonly z: number }
  speedMultiplier: number
  grounded: boolean
  swimming: boolean
  supported: boolean
  target: BlockPosition | undefined
  aim: { readonly x: number; readonly z: number }
  input: { readonly forward: number; readonly jump: boolean; readonly sprint: boolean }
  seen?: ReadonlyArray<readonly [BlockPositionKey, BlockId]>
}>

/** Walk to the destination one seen cell at a time, and report completion only once standing or swimming there. */
const approach = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, intent: Extract<AutopilotIntent, { readonly _tag: 'Walk' }>, onTimeout?: (reason: WalkTimeoutReason) => void, onTrace?: (trace: WalkTrace) => void): Effect.Effect<AutopilotOutcome> => Effect.gen(function* () {
  const known = new Map<BlockPositionKey, BlockId>()
  const walked: Array<BlockPosition> = []
  const { destination } = intent
  const goal = { x: Math.floor(destination.x), z: Math.floor(destination.z) }
  let target: BlockPosition | undefined
  let company: ReadonlyArray<EntityId> | undefined
  const struck = yield* watchForBlows(runtime, stores)
  let hurt = false
  let timeoutReason: WalkTimeoutReason = 'landing-limit'
  for (let tick = 0; tick < WALK_TICK_LIMIT + LANDING_TICK_LIMIT; tick += 1) {
    const frame = yield* runtime.observe
    const before = frame.pose.feetPosition
    const player = yield* Effect.result(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema))
    if (Result.isFailure(player)) return { _tag: 'Failed', reason: 'Unavailable', cause: player.failure }
    const store = stores.forDimension(player.success.state.pose.feetPosition.dimension)
    const here = blockPosition(BlockAxis(Math.floor(before.x)), BlockAxis(Math.floor(before.y + GROUND_EPSILON)), BlockAxis(Math.floor(before.z)))
    const feet = yield* store.getBlock(here)
    const swimming = feet._tag === 'Block' && Result.getOrUndefined(blockTypeOfId(feet.block)) === 'water'
    const supported = frame.grounded || swimming
    // Over a hole it is to go down, the body still rests on a neighbour, and at full speed it would cross.
    const below = yield* store.getBlock(blockPosition(BlockAxis(goal.x), BlockAxis(here.y - 1), BlockAxis(goal.z)))
    const dropping = Math.floor(destination.y) < here.y && below._tag === 'Block' && below.block === 0
    if (!dropping && supported && Math.hypot(destination.x - before.x, destination.z - before.z) < ARRIVAL_DISTANCE) return { _tag: 'Completed' }
    if (supported && tick % LOOKOUT_TICKS === 0) {
      const creepers = yield* Effect.result(mobsInSight(runtime, stores, CREEPERS, CREEPER_DISTANCE))
      if (Result.isFailure(creepers)) return { _tag: 'Failed', reason: 'Unavailable', cause: creepers.failure }
      const met = company ?? creepers.success
      company = met
      // One that has come near since the walk began is to be seen to first.
      if (creepers.success.some((id) => !met.includes(id))) {
        onTimeout?.('creeper')
        return { _tag: 'TimedOut' }
      }
    }
    // Stopping in mid-air would leave the next walk with no cell to steer the fall into.
    if (supported && (hurt || tick >= WALK_TICK_LIMIT)) {
      timeoutReason = hurt ? 'damage' : 'walk-limit'
      break
    }

    let seen: ReadonlyArray<readonly [BlockPositionKey, BlockId]> | undefined
    const reached = target !== undefined && supported && here.y === target.y && Math.hypot(target.x + 0.5 - before.x, target.z + 0.5 - before.z) < ARRIVAL_DISTANCE
    const strayed = target !== undefined && supported && Math.abs(target.x - here.x) + Math.abs(target.z - here.z) > 1
    if (supported && (target === undefined || reached || strayed)) {
      if (here.x === goal.x && here.z === goal.z) target = here
      else {
        const footing = yield* seeFooting(store.getBlock, before)
        if (onTrace !== undefined) seen = [...footing]
        for (const [key, block] of footing) known.set(key, block)
        walked.push(here)
        target = nextStep(known, here, destination, walked)
        if (target === undefined) {
          onTrace?.({ tick: frame.tick, position: before, velocity: frame.velocity, speedMultiplier: (yield* getPlayerMovementSpeedMultiplier(runtime.state)), grounded: frame.grounded, swimming, supported, target, aim: { x: destination.x, z: destination.z }, input: { forward: 0, jump: false, sprint: false }, ...(seen === undefined ? {} : { seen }) })
          return { _tag: 'Failed', reason: 'Blocked' }
        }
      }
    }

    // In the destination's column, steer to the exact point; otherwise to the middle of the next cell.
    // Until the body has dropped there, the middle: nearer an edge it stays up on the neighbour.
    const alignX = swimming && target !== undefined && target.y > here.y && target.x === here.x && (before.x - here.x < PLAYER_HALF_WIDTH || before.x - here.x > 1 - PLAYER_HALF_WIDTH)
    const alignZ = swimming && target !== undefined && target.y > here.y && target.z === here.z && (before.z - here.z < PLAYER_HALF_WIDTH || before.z - here.z > 1 - PLAYER_HALF_WIDTH)
    const aim = alignX ? { x: here.x + 0.5, z: before.z } : alignZ ? { x: before.x, z: here.z + 0.5 }
      : target !== undefined && (target.x !== goal.x || target.z !== goal.z) ? { x: target.x + 0.5, z: target.z + 0.5 }
      : dropping ? { x: goal.x + 0.5, z: goal.z + 0.5 }
        : destination
    const dx = aim.x - before.x, dz = aim.z - before.z
    const rising = target !== undefined && target.y > here.y
    const hunger = yield* Effect.result(runtime.state.survivalHunger.snapshot)
    if (Result.isFailure(hunger)) return { _tag: 'Failed', reason: 'Unavailable', cause: hunger.failure }
    // Sprinting costs hunger and walking does not: once hungry, what is left of it is kept.
    const fed = hunger.success.vitals.hungerPoints > EAT_HUNGER
    // A sprint off a ledge carries past the landing cell.
    const sprint = fed && !dropping && (target === undefined || target.y >= here.y)
    const forward = target === undefined ? 0 : alignX || alignZ ? 1 : Math.hypot(dx, dz) < (dropping ? DROP_DISTANCE : ARRIVAL_DISTANCE) ? 0 : dropping ? Math.min(1, Math.hypot(dx, dz) / WALK_BLOCKS_PER_TICK) : 1
    onTrace?.({ tick: frame.tick, position: before, velocity: frame.velocity, speedMultiplier: (yield* getPlayerMovementSpeedMultiplier(runtime.state)), grounded: frame.grounded, swimming, supported, target, aim, input: { forward, jump: swimming || (frame.grounded && rising), sprint }, ...(seen === undefined ? {} : { seen }) })
    const stepped = yield* Effect.result(runtime.tick({
      movement: { forward, strafe: 0 },
      jump: swimming || (frame.grounded && rising),
      sneak: false,
      sprint,
      viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: player.success.state.pose.feetPosition.dimension === 'nether' ? NETHER_PITCH : 0 },
    }))
    if (Result.isFailure(stepped)) return { _tag: 'Failed', reason: 'Blocked', cause: stepped.failure }
    hurt ||= yield* struck
    const after = (yield* runtime.observe).pose.feetPosition
    const distance = Math.hypot(after.x - before.x, after.z - before.z)
    if (distance > 0) {
      const activity = yield* Effect.result(runtime.state.survivalHunger.submit({ _tag: sprint ? 'sprint' : 'walk', distance }))
      if (Result.isFailure(activity)) return { _tag: 'Failed', reason: 'Unavailable', cause: activity.failure }
    }
  }
  onTimeout?.(timeoutReason)
  return { _tag: 'TimedOut' }
})

/** Walk, then ask once for whatever was dropped nearby, however the walk ended. */
export const walkHeadless = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, intent: Extract<AutopilotIntent, { readonly _tag: 'Walk' }>, onTimeout?: (reason: WalkTimeoutReason) => void, onTrace?: (trace: WalkTrace) => void): Effect.Effect<AutopilotOutcome> => Effect.gen(function* () {
  const outcome = yield* approach(runtime, stores, intent, onTimeout, onTrace)
  const frame = yield* runtime.observe
  yield* requestDroppedItemPickup(runtime.state, { actor: EntityId('autopilot'), tick: SimulationTick(frame.tick), position: frame.pose.feetPosition })
  const pickup = yield* Effect.result(runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }))
  return Result.isFailure(pickup) ? { _tag: 'Failed', reason: 'Blocked', cause: pickup.failure } : outcome
})
