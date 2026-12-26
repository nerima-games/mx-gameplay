import { BlockAxis, BlockIdSchema, BlockPositionSchema, EntityIdSchema, PositionAxis, SimulationTickSchema, WorldPositionSchema, blockPosition, blockTypeOfId, resolvedBlockOfId } from '@nerima-games/mc-kernel'
import { EntitySchema, type EntityKind, PlayerStorageSnapshotSchema, ReplicatedPlayerPoseSchema, TimeStateSchema, VitalsSchema } from '@nerima-games/mc-sim'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { Effect, Result, Schema } from 'effect'
import { EYE_LEVEL_OFFSET } from '../domain/in-memory-player.js'
import type { GoalObservation } from '../domain/goal-catalog.js'

type VisibleBlock = Readonly<{ position: typeof BlockPositionSchema.Type; block: typeof BlockIdSchema.Type }>
const EntityKindSchema: Schema.Codec<EntityKind, string> = EntitySchema(Schema.Unknown).fields.kind
type VisibleEntity = Readonly<{ id: typeof EntityIdSchema.Type; kind: typeof EntityKindSchema.Type; position: typeof WorldPositionSchema.Type; behaviour?: unknown }>
export type AutopilotObservation = Readonly<{
  tick: typeof SimulationTickSchema.Type
  pose: typeof ReplicatedPlayerPoseSchema.Type
  storage: typeof PlayerStorageSnapshotSchema.Type
  vitals: typeof VitalsSchema.Type
  time: typeof TimeStateSchema.Type
  blocks: ReadonlyArray<VisibleBlock>
  entities: ReadonlyArray<VisibleEntity>
  goals: GoalObservation
  /** What is in sight further off, to choose where to go; never a target to act on. */
  distant?: Readonly<{ blocks: ReadonlyArray<VisibleBlock>; entities: ReadonlyArray<VisibleEntity> }>
}>
const VisibleBlockSchema: Schema.Codec<VisibleBlock, unknown> = Schema.Struct({ position: BlockPositionSchema, block: BlockIdSchema })
const VisibleEntitySchema: Schema.Codec<VisibleEntity, unknown> = Schema.Struct({ id: EntityIdSchema, kind: EntityKindSchema, position: WorldPositionSchema, behaviour: Schema.optionalKey(Schema.Unknown) })
export const AutopilotObservationSchema: Schema.Codec<AutopilotObservation, unknown> = Schema.Struct({
  tick: SimulationTickSchema,
  pose: ReplicatedPlayerPoseSchema,
  storage: PlayerStorageSnapshotSchema,
  vitals: VitalsSchema,
  time: TimeStateSchema,
  blocks: Schema.Array(VisibleBlockSchema),
  entities: Schema.Array(VisibleEntitySchema),
  goals: Schema.Record(Schema.String, Schema.Number),
  distant: Schema.optionalKey(Schema.Struct({ blocks: Schema.Array(VisibleBlockSchema), entities: Schema.Array(VisibleEntitySchema) })),
})

type ObservationInput = Omit<AutopilotObservation, 'blocks' | 'entities'> & Readonly<{
  entities: AutopilotObservation['entities']
  getBlock: ChunkStoreApi['getBlock']
}>

/** Landing can leave the feet this little below the top of the block stood on. */
const GROUND_EPSILON = 0.001

const onLevel = (pose: AutopilotObservation['pose']): AutopilotObservation['pose'] => {
  const { y } = pose.feetPosition
  const level = Math.ceil(y)
  return level - y < GROUND_EPSILON ? { ...pose, feetPosition: { ...pose.feetPosition, y: PositionAxis(level) } } : pose
}

/** Restrict world observations to blocks and entities within sight of the player's eyes. */
export const observeForAutopilot = (input: ObservationInput): Effect.Effect<AutopilotObservation> => Effect.gen(function* () {
  const pose = onLevel(input.pose)
  const { x, y, z, dimension } = pose.feetPosition
  const eye = { x, y: y + EYE_LEVEL_OFFSET, z }
  const cache = new Map<string, Awaited<Effect.Success<ReturnType<ChunkStoreApi['getBlock']>>>>()
  const read = (px: number, py: number, pz: number) => Effect.gen(function* () {
    const ax = Math.floor(px), ay = Math.floor(py), az = Math.floor(pz)
    const key = `${ax},${ay},${az}`
    const found = cache.get(key)
    if (found !== undefined) return found
    const result = yield* input.getBlock(blockPosition(BlockAxis(ax), BlockAxis(ay), BlockAxis(az)))
    cache.set(key, result)
    return result
  })
  const visible = (target: { x: number; y: number; z: number }) => Effect.gen(function* () {
    const dx = target.x - eye.x, dy = target.y - eye.y, dz = target.z - eye.z
    const distance = Math.hypot(dx, dy, dz)
    if (distance > 5) return false
    const steps = Math.ceil(distance * 8)
    for (let step = 1; step < steps; step += 1) {
      const t = step / steps
      const px = eye.x + dx * t, py = eye.y + dy * t, pz = eye.z + dz * t
      if (Math.floor(px) === Math.floor(target.x) && Math.floor(py) === Math.floor(target.y) && Math.floor(pz) === Math.floor(target.z)) break
      const cell = yield* read(px, py, pz)
      if (cell._tag !== 'Block' || cell.block !== 0) return false
    }
    return true
  })
  const blocks: Array<AutopilotObservation['blocks'][number]> = []
  for (let bx = Math.floor(x) - 5; bx <= Math.floor(x) + 5; bx += 1) {
    for (let by = Math.floor(eye.y) - 5; by <= Math.floor(eye.y) + 5; by += 1) {
      for (let bz = Math.floor(z) - 5; bz <= Math.floor(z) + 5; bz += 1) {
        const cell = yield* read(bx, by, bz)
        if (cell._tag === 'Block' && cell.block !== 0 && (yield* visible({ x: bx + 0.5, y: by + 0.5, z: bz + 0.5 }))) {
          blocks.push({ position: blockPosition(BlockAxis(bx), BlockAxis(by), BlockAxis(bz)), block: cell.block })
        }
      }
    }
  }
  const entities: Array<AutopilotObservation['entities'][number]> = []
  for (const entity of input.entities) {
    if (entity.position.dimension === dimension && (yield* visible(entity.position))) entities.push(entity)
  }
  return { tick: input.tick, pose, storage: input.storage, vitals: input.vitals, time: input.time, goals: input.goals, blocks, entities }
})

const DISTANT_RANGE = 40
/** Rays across and down the view: 2,304 in all. */
const AZIMUTHS = 96
const ELEVATIONS = 24
/** Looking further up or down than this meets only sky or the ground already seen close by. */
const LOWEST_ELEVATION = -Math.PI / 4
const HIGHEST_ELEVATION = Math.PI / 6
const STEPS_PER_BLOCK = 4

type DistantInput = Readonly<{
  pose: AutopilotObservation['pose']
  entities: AutopilotObservation['entities']
  getBlock: ChunkStoreApi['getBlock']
  /** Blocks looked over earlier; with them only the entities are looked at again. */
  blocks?: NonNullable<AutopilotObservation['distant']>['blocks']
}>

/** Far sight passes water and whatever a body passes through, such as plants. */
const passedBySight = (block: typeof BlockIdSchema.Type): boolean => {
  const properties = Result.getOrUndefined(resolvedBlockOfId(block))?.properties
  return properties?.collisionShape === 'none' || properties?.fluid === 'water'
}

/**
 * The first block each of a fan of rays from the eyes meets, with the water it
 * passes, and the entities in clear sight, both within 40 blocks.
 */
export const observeDistant = (input: DistantInput): Effect.Effect<NonNullable<AutopilotObservation['distant']>> => Effect.gen(function* () {
  const { x, y, z, dimension } = input.pose.feetPosition
  const eye = { x, y: y + EYE_LEVEL_OFFSET, z }
  const cache = new Map<string, typeof BlockIdSchema.Type | undefined>()
  const blocks = new Map<string, VisibleBlock>()
  /** Follow one ray until something stops it. Returns whether nothing did. */
  const follow = (dx: number, dy: number, dz: number, length: number, record: boolean) => Effect.gen(function* () {
    let water = false
    const steps = Math.ceil(length * STEPS_PER_BLOCK)
    for (let step = 1; step < steps; step += 1) {
      const t = step / STEPS_PER_BLOCK
      const bx = Math.floor(eye.x + dx * t), by = Math.floor(eye.y + dy * t), bz = Math.floor(eye.z + dz * t)
      const key = `${bx},${by},${bz}`
      let block = cache.get(key)
      if (block === undefined) {
        const reading = yield* input.getBlock(blockPosition(BlockAxis(bx), BlockAxis(by), BlockAxis(bz)))
        // Nothing is known beyond terrain that is not loaded.
        if (reading._tag !== 'Block') return false
        block = reading.block
        cache.set(key, block)
      }
      if (block === 0) continue
      const passes = passedBySight(block)
      const firstWater: boolean = !water && Result.getOrUndefined(blockTypeOfId(block)) === 'water'
      water ||= firstWater
      if (record && (!passes || firstWater)) blocks.set(key, { position: blockPosition(BlockAxis(bx), BlockAxis(by), BlockAxis(bz)), block })
      if (!passes) return false
    }
    return true
  })
  for (let azimuth = 0; input.blocks === undefined && azimuth < AZIMUTHS; azimuth += 1) {
    const yaw = azimuth / AZIMUTHS * Math.PI * 2
    for (let elevation = 0; elevation < ELEVATIONS; elevation += 1) {
      const pitch = LOWEST_ELEVATION + (HIGHEST_ELEVATION - LOWEST_ELEVATION) * elevation / (ELEVATIONS - 1)
      yield* follow(Math.cos(pitch) * Math.cos(yaw), Math.sin(pitch), Math.cos(pitch) * Math.sin(yaw), DISTANT_RANGE, true)
    }
  }
  const entities: Array<AutopilotObservation['entities'][number]> = []
  for (const entity of input.entities) {
    if (entity.position.dimension !== dimension) continue
    // The middle of the body, since the feet are hidden by the ground in front.
    const dx = entity.position.x - eye.x, dy = entity.position.y + 0.5 - eye.y, dz = entity.position.z - eye.z
    const distance = Math.hypot(dx, dy, dz)
    if (distance > 0 && distance <= DISTANT_RANGE && (yield* follow(dx / distance, dy / distance, dz / distance, distance, false))) entities.push(entity)
  }
  return { blocks: input.blocks ?? [...blocks.values()], entities }
})
