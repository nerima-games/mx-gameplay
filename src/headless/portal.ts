import { BlockAxis, DimensionIdSchema, PositionAxis, blockIdOf, blockPosition, blockTypeOfId, chunkCoordOfBlock, isEmpty, propertyOfBlockId, type BlockId, type BlockPosition, type Dimension } from '@nerima-games/mc-kernel'
import { aabbOfCollisionShape } from '@nerima-games/mc-physics'
import type { PlayerServiceApi, WorldCommitCoordinatorApi } from '@nerima-games/mc-sim'
import { CHUNK_HEIGHT, type ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Option, Ref, Schema } from 'effect'
import { chunkCoordsAround } from '../domain/chunk-window.js'
import { drainPortalTravels, setPortalCandidates, type GameplayFrameState, type PortalTravelEvent } from '../stages/registration-core.js'

export type HeadlessPortalArrivalFailure = Readonly<{ _tag: 'HeadlessPortalArrivalFailure'; travel: PortalTravelEvent; cause: unknown }>
type Dependencies = Readonly<{ state: GameplayFrameState; stores: ChunkStoreRegistryApi; coordinator: WorldCommitCoordinatorApi; player: PlayerServiceApi }>
type Edit = Readonly<{ position: BlockPosition; block: BlockId }>
const key = (position: BlockPosition) => JSON.stringify([position.x, position.y, position.z])
const block = (name: 'air' | 'stone' | 'obsidian' | 'nether_portal') => Option.getOrThrow(blockIdOf(name))

type HeadlessPortalHandler = Readonly<{ apply: (radius: number) => Effect.Effect<void, HeadlessPortalArrivalFailure> }>

export const makeHeadlessPortalHandler = ({ state, stores, coordinator, player }: Dependencies): HeadlessPortalHandler => {
  let failed: HeadlessPortalArrivalFailure | undefined
  const applyTravel = (travel: PortalTravelEvent, radius: number) => Effect.gen(function* () {
    const { destination, toDimension, portalToCreate } = travel.plan
    const store = stores.forDimension(toDimension)
    const edits = new Map<string, Edit>()
    const add = (position: BlockPosition, id: BlockId) => { edits.set(key(position), { position, block: id }) }
    if (Option.isSome(portalToCreate)) {
      for (const position of portalToCreate.value.frame) add(position, block('obsidian'))
      for (const position of portalToCreate.value.interior) add(position, block('nether_portal'))
    }
    const cell = (y: number) => blockPosition(destination.x, BlockAxis(y), destination.z)
    const inBounds = (position: BlockPosition) => position.y >= 0 && position.y < CHUNK_HEIGHT
    if (![destination, cell(destination.y + 1), ...[...edits.values()].map((edit) => edit.position)].every(inBounds)) return yield* Effect.fail({ reason: 'out-of-world' })
    const chunks = new Map<string, ReturnType<typeof chunkCoordOfBlock>>()
    for (const coord of [...chunkCoordsAround(destination, radius), ...[...edits.values()].map((edit) => chunkCoordOfBlock(edit.position))]) chunks.set(JSON.stringify([coord.cx, coord.cz]), coord)
    for (const coord of chunks.values()) yield* store.load(coord)
    const obstructed = (y: number) => Effect.gen(function* () {
      const at = cell(y)
      if (!inBounds(at)) return yield* Effect.fail({ reason: 'out-of-world', position: at })
      const planned = edits.get(key(at))
      const reading = planned === undefined ? yield* store.getBlock(at) : undefined
      if (planned === undefined && reading?._tag !== 'Block') return yield* Effect.fail({ reason: 'unreadable-block', position: at, reading })
      const id = planned?.block ?? (reading as { _tag: 'Block'; block: BlockId }).block
      if (isEmpty(id)) return false
      if ((yield* Effect.fromResult(blockTypeOfId(id))) === 'nether_portal') return false
      return aabbOfCollisionShape(yield* Effect.fromResult(propertyOfBlockId(id, 'collisionShape'))) !== null
    })
    let landingY = destination.y
    if ((yield* obstructed(destination.y)) || (yield* obstructed(destination.y + 1))) {
      let floorY: number | undefined
      for (let offset = 0; offset <= 32 && floorY === undefined; offset += 1) {
        for (const candidate of offset === 0 ? [destination.y - 1] : [destination.y - 1 + offset, destination.y - 1 - offset]) {
          if ((yield* obstructed(candidate)) && !(yield* obstructed(candidate + 1)) && !(yield* obstructed(candidate + 2))) { floorY = candidate; break }
        }
      }
      if (floorY === undefined) { floorY = destination.y - 1; add(cell(floorY), block('stone')) }
      add(cell(floorY + 1), block('air'))
      add(cell(floorY + 2), block('air'))
      landingY = BlockAxis(floorY + 1)
    }
    if (edits.size > 0) {
      const revision = yield* coordinator.revision
      const dimensionRevision = yield* coordinator.dimensionRevision(toDimension)
      yield* coordinator.commit({ expectedRevision: revision, expectedDimensions: [{ dimension: toDimension, expectedRevision: dimensionRevision }], changes: [], blockWrite: { world: coordinator.worldId, expectedWorldRevision: revision, dimension: Schema.decodeUnknownSync(DimensionIdSchema)(toDimension), expectedDimensionRevision: dimensionRevision, edits: [...edits.values()] } })
    }
    const register = (dimension: Dimension, position: BlockPosition) => Effect.gen(function* () {
      const current = (yield* Ref.get(state.portalCandidates)).get(dimension) ?? []
      if (!current.some((candidate) => key(candidate) === key(position))) yield* setPortalCandidates(state, dimension, [...current, position])
    })
    yield* register(travel.sourceDimension, travel.sourcePosition)
    yield* register(toDimension, destination)
    const pose = yield* player.pose
    yield* player.restore({ ...pose, feetPosition: { x: PositionAxis(destination.x), y: PositionAxis(landingY), z: PositionAxis(destination.z) } }, toDimension)
  })
  const apply = (radius: number): Effect.Effect<void, HeadlessPortalArrivalFailure> => Effect.gen(function* () {
    if (failed !== undefined) return yield* Effect.fail(failed)
    const travels = yield* drainPortalTravels(state)
    const onFailure = (travel: PortalTravelEvent) => (cause: unknown) => {
      failed = { _tag: 'HeadlessPortalArrivalFailure', travel, cause }
      return Effect.fail(failed)
    }
    for (const travel of travels) yield* applyTravel(travel, radius).pipe(Effect.catchCause(onFailure(travel)))
  })
  return { apply }
}
