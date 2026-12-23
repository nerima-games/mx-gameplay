import { CHUNK_SIZE_XZ, type Position } from '@nerima-games/mc-kernel'
import { PlayerServiceSnapshotSchema } from '@nerima-games/mc-sim'
import type { ChunkStoreApi, ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Brand, Effect, Option, Ref } from 'effect'
import { chunkCoordsAround } from '../domain/chunk-window.js'
import { resolveFallDamage } from '../domain/fall-damage.js'
import { GAMEPLAY_PLAYER_OWNER_ID } from '../stages/gameplay-owner-registrations.js'
import type { HeadlessRuntime } from './runtime.js'

export type ChunkRadius = number & Brand.Brand<'ChunkRadius'>
export const ChunkRadius: Brand.Constructor<ChunkRadius> = Brand.nominal<ChunkRadius>()

/** Load the square of chunks reaching `radius` chunks out from the chunk holding `centre`. */
export const loadTerrainAround = (
  store: ChunkStoreApi,
  centre: Position,
  radius: ChunkRadius,
): Effect.Effect<void> =>
  Effect.forEach(chunkCoordsAround(centre, radius * CHUNK_SIZE_XZ), (coord) => Effect.orDie(store.load(coord)), { discard: true })

/**
 * Keep the terrain around the player resident and apply fall damage on landing.
 * `runtime.bed` keeps the unwrapped tick: a sleeping player neither moves nor falls.
 */
/** The physics sums each tick's descent, which can put an exact three block drop a hair over three. */
const FALL_DISTANCE_PRECISION = 1e9

export const withTerrainStreaming = (
  runtime: HeadlessRuntime,
  stores: ChunkStoreRegistryApi,
  options: Readonly<{ radius: ChunkRadius }>,
): HeadlessRuntime => {
  let loadedAround: string | undefined
  const feetPosition = Effect.map(
    Effect.orDie(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)),
    ({ state }) => state.pose.feetPosition,
  )
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    const feet = yield* feetPosition
    const around = `${feet.dimension}:${Math.floor(feet.x / CHUNK_SIZE_XZ)}:${Math.floor(feet.z / CHUNK_SIZE_XZ)}`
    if (around !== loadedAround) {
      yield* loadTerrainAround(stores.forDimension(feet.dimension), feet, options.radius)
      loadedAround = around
    }
    yield* runtime.tick(input)
    const impact = yield* Ref.get(runtime.sim.landingImpact)
    if (Option.isNone(impact)) return
    const damage = yield* Effect.orDie(Effect.fromResult(resolveFallDamage(Math.round(impact.value.fallDistance * FALL_DISTANCE_PRECISION) / FALL_DISTANCE_PRECISION)))
    if (damage !== undefined) yield* runtime.state.survivalHunger.damage(damage)
  })
  // A spread copy would freeze the `physics` getter at its current value.
  return Object.create(runtime, { tick: { value: tick, enumerable: true } })
}
