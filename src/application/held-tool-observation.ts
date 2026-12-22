import {
  AngleRadians,
  InterpolationFraction,
  type Dimension,
  type MapId,
  type Position,
} from '@nerima-games/mc-kernel'
import {
  timeOfDay,
  type InventoryCarriedSlot,
  type MapError,
  type MapView,
  type PlayerPose,
  type SpawnUnavailable,
  type TimeState,
  type WorldSpawn,
} from '@nerima-games/mc-sim'
import { Effect, Result } from 'effect'
import type { SpyglassUseState } from '../domain/interactions/spyglass-use.js'
import type { HeldInventorySlotIndex } from '../stages/registration-core.js'

export type CompassView =
  | Readonly<{ kind: 'target'; target: Position; bearingRadians: AngleRadians }>
  | Readonly<{ kind: 'spinning' }>

export type ClockView =
  | Readonly<{ kind: 'time'; dayFraction: InterpolationFraction }>
  | Readonly<{ kind: 'spinning' }>

export type HeldToolView =
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'map'; map: MapView; player: Position }>
  | Readonly<{ kind: 'compass'; compass: CompassView }>
  | Readonly<{ kind: 'clock'; clock: ClockView }>
  | Readonly<{ kind: 'spyglass'; active: boolean }>

export type HeldToolError =
  | Readonly<{ kind: 'map-id-missing' }>
  | Readonly<{ kind: 'map-unavailable'; error: MapError }>
  | Readonly<{ kind: 'world-spawn-unavailable'; error: SpawnUnavailable }>

export type HeldToolPlayerSnapshot = Readonly<{
  dimension: Dimension
  position: Position
  yawRadians: PlayerPose['yawRadians']
}>

/**
 * Everything one observation is allowed to see. The caller captures it from a
 * single simulation tick: the player fields share one committed snapshot, and
 * the clock, selected slot, inventory and spyglass input describe that tick.
 */
export type HeldToolSnapshot = Readonly<{
  player: HeldToolPlayerSnapshot
  /** Player storage index of the held stack; the host chooses the layout. */
  heldSlotIndex: HeldInventorySlotIndex
  /** The player-inventory slots in the host's storage layout. */
  inventorySlots: ReadonlyArray<InventoryCarriedSlot>
  time: TimeState
  spyglass: SpyglassUseState
}>

export type HeldToolObservationPort = Readonly<{
  /** Capture the whole snapshot once; the observation never re-reads live state. */
  snapshot: Effect.Effect<HeldToolSnapshot>
  getMap: (id: MapId) => Effect.Effect<MapView, MapError>
  getWorldSpawn: () => Effect.Effect<WorldSpawn, SpawnUnavailable>
}>

// Below half a block, the player and the spawn share a block column and there is no horizontal bearing.
const COMPASS_MIN_HORIZONTAL_DISTANCE = 0.5

/**
 * Resolve the compass needle for one captured player snapshot.
 *
 * The bearing is the yaw rotation from the player to the world spawn. `yaw 0`
 * faces north (-z) and `yaw +pi/2` faces west (-x)
 * (`src/domain/player-look-vector.ts:13-15`), so the yaw facing a target is
 * `atan2(-dx, -dz)` (`src/stages/entities-stage.ts:904`). A positive bearing
 * therefore turns the same way as increasing yaw. The result is wrapped to
 * `(-pi, pi]`.
 *
 * The needle spins outside the overworld and needs no spawn there. A missing
 * spawn, or one recorded in another dimension, leaves the direction unknown
 * rather than inventing a target. A target within half a block also spins.
 */
export const getCompassView = (
  player: HeldToolPlayerSnapshot,
  worldSpawn: WorldSpawn | undefined,
): Result.Result<CompassView, SpawnUnavailable> => {
  if (player.dimension !== 'overworld') return Result.succeed({ kind: 'spinning' })
  if (worldSpawn === undefined || worldSpawn.dimension !== player.dimension) {
    return Result.fail({ kind: 'unknown' })
  }
  const dx = worldSpawn.position.x - player.position.x
  const dz = worldSpawn.position.z - player.position.z
  if (Math.hypot(dx, dz) < COMPASS_MIN_HORIZONTAL_DISTANCE) return Result.succeed({ kind: 'spinning' })
  const targetYawRadians = Math.atan2(-dx, -dz)
  const relative = targetYawRadians - player.yawRadians
  return Result.succeed({
    kind: 'target',
    target: worldSpawn.position,
    bearingRadians: AngleRadians(Math.atan2(Math.sin(relative), Math.cos(relative))),
  })
}

export const getHeldToolView = (
  port: HeldToolObservationPort,
): Effect.Effect<HeldToolView, HeldToolError> =>
  Effect.gen(function* () {
    const snapshot = yield* port.snapshot
    const { player, heldSlotIndex, inventorySlots, time, spyglass } = snapshot
    const held = inventorySlots[heldSlotIndex]
    if (held === undefined) return { kind: 'none' }

    switch (held.item) {
      case 'filled_map': {
        const mapId = held.components.mapId
        if (mapId === undefined) {
          return yield* Effect.fail<HeldToolError>({ kind: 'map-id-missing' })
        }
        const map = yield* Effect.result(port.getMap(mapId))
        if (Result.isFailure(map)) {
          return yield* Effect.fail<HeldToolError>({ kind: 'map-unavailable', error: map.failure })
        }
        return { kind: 'map', map: map.success, player: player.position }
      }
      case 'compass': {
        if (player.dimension !== 'overworld') {
          return { kind: 'compass', compass: { kind: 'spinning' } }
        }
        const spawn = yield* Effect.result(port.getWorldSpawn())
        if (Result.isFailure(spawn)) {
          return yield* Effect.fail<HeldToolError>({
            kind: 'world-spawn-unavailable',
            error: spawn.failure,
          })
        }
        const compass = getCompassView(player, spawn.success)
        if (Result.isFailure(compass)) {
          return yield* Effect.fail<HeldToolError>({
            kind: 'world-spawn-unavailable',
            error: compass.failure,
          })
        }
        return { kind: 'compass', compass: compass.success }
      }
      case 'clock':
        return {
          kind: 'clock',
          clock: player.dimension === 'overworld'
            ? { kind: 'time', dayFraction: InterpolationFraction(timeOfDay(time)) }
            : { kind: 'spinning' },
        }
      case 'spyglass':
        return { kind: 'spyglass', active: spyglass.active }
      default:
        return { kind: 'none' }
    }
  })
