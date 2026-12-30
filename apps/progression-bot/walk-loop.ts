import { BlockAxis, blockPosition, blockTypeOfId, EntityKind, type EntityId } from '@nerima-games/mc-kernel'
import { PlayerServiceSnapshotSchema, type ReplicatedOwnerUnknown } from '@nerima-games/mc-sim'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Result, type Schema } from 'effect'
import { ExplorationDistance } from '../../src/autopilot/explore.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { mobPositionsInSight } from './blows.js'

export const CREEPER_DISTANCE: ExplorationDistance = ExplorationDistance(8)
const CREEPERS = [EntityKind('creeper')]
const LOOKOUT_TICKS = 5

type WalkResult<A> = { readonly _tag: 'Done'; readonly value: A } | { readonly _tag: 'Creeper' } | { readonly _tag: 'Limit' }

export const walkLoop = <A, E>(runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, limit: number, step: (tick: number) => Effect.Effect<A | undefined, E>, shouldWatch: () => boolean = () => true): Effect.Effect<WalkResult<A>, E | Schema.SchemaError | ReplicatedOwnerUnknown> => Effect.gen(function* () {
  let company: ReadonlyMap<EntityId, number> | undefined
  const lookout = Effect.gen(function* () {
    const frame = yield* runtime.observe
    const feet = frame.pose.feetPosition
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    const store = stores.forDimension(player.state.pose.feetPosition.dimension)
    const block = yield* store.getBlock(blockPosition(BlockAxis(Math.floor(feet.x)), BlockAxis(Math.floor(feet.y + 0.001)), BlockAxis(Math.floor(feet.z))))
    const swimming = block._tag === 'Block' && Result.getOrUndefined(blockTypeOfId(block.block)) === 'water'
    if (!frame.grounded && !swimming) return false
    const creepers = yield* mobPositionsInSight(runtime, stores, CREEPERS, CREEPER_DISTANCE)
    const distance = ({ position }: (typeof creepers)[number]) => Math.hypot(position.x - feet.x, position.z - feet.z)
    const met = company ?? new Map(creepers.map((creeper) => [creeper.id, distance(creeper)]))
    company = met
    return creepers.some((creeper) => { const initial = met.get(creeper.id); return initial === undefined || distance(creeper) <= initial - 1 })
  })
  for (let tick = 0; tick < limit; tick += 1) {
    if (shouldWatch() && tick % LOOKOUT_TICKS === 0 && (yield* lookout)) return { _tag: 'Creeper' }
    const value = yield* step(tick)
    if (value !== undefined) {
      if (shouldWatch() && tick % LOOKOUT_TICKS !== 0 && (yield* lookout)) return { _tag: 'Creeper' }
      return { _tag: 'Done', value }
    }
  }
  return { _tag: 'Limit' }
})
