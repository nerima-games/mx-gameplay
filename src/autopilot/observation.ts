import { BlockAxis, BlockIdSchema, BlockPositionSchema, EntityIdSchema, SimulationTickSchema, WorldPositionSchema, blockPosition } from '@nerima-games/mc-kernel'
import { EntitySchema, type EntityKind, PlayerStorageSnapshotSchema, ReplicatedPlayerPoseSchema, TimeStateSchema, VitalsSchema } from '@nerima-games/mc-sim'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { Effect, Schema } from 'effect'
import { EYE_LEVEL_OFFSET } from '../domain/in-memory-player.js'
import type { GoalObservation } from '../domain/goal-catalog.js'

type VisibleBlock = Readonly<{ position: typeof BlockPositionSchema.Type; block: typeof BlockIdSchema.Type }>
const EntityKindSchema: Schema.Codec<EntityKind, string> = EntitySchema(Schema.Unknown).fields.kind
type VisibleEntity = Readonly<{ id: typeof EntityIdSchema.Type; kind: typeof EntityKindSchema.Type; position: typeof WorldPositionSchema.Type }>
export type AutopilotObservation = Readonly<{
  tick: typeof SimulationTickSchema.Type
  pose: typeof ReplicatedPlayerPoseSchema.Type
  storage: typeof PlayerStorageSnapshotSchema.Type
  vitals: typeof VitalsSchema.Type
  time: typeof TimeStateSchema.Type
  blocks: ReadonlyArray<VisibleBlock>
  entities: ReadonlyArray<VisibleEntity>
  goals: GoalObservation
}>
const VisibleBlockSchema: Schema.Codec<VisibleBlock, unknown> = Schema.Struct({ position: BlockPositionSchema, block: BlockIdSchema })
const VisibleEntitySchema: Schema.Codec<VisibleEntity, unknown> = Schema.Struct({ id: EntityIdSchema, kind: EntityKindSchema, position: WorldPositionSchema })
export const AutopilotObservationSchema: Schema.Codec<AutopilotObservation, unknown> = Schema.Struct({
  tick: SimulationTickSchema,
  pose: ReplicatedPlayerPoseSchema,
  storage: PlayerStorageSnapshotSchema,
  vitals: VitalsSchema,
  time: TimeStateSchema,
  blocks: Schema.Array(VisibleBlockSchema),
  entities: Schema.Array(VisibleEntitySchema),
  goals: Schema.Record(Schema.String, Schema.Number),
})

type ObservationInput = Omit<AutopilotObservation, 'blocks' | 'entities'> & Readonly<{
  entities: AutopilotObservation['entities']
  getBlock: ChunkStoreApi['getBlock']
}>

/** Restrict world observations to blocks and entities within sight of the player's eyes. */
export const observeForAutopilot = (input: ObservationInput): Effect.Effect<AutopilotObservation> => Effect.gen(function* () {
  const { x, y, z, dimension } = input.pose.feetPosition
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
  return { tick: input.tick, pose: input.pose, storage: input.storage, vitals: input.vitals, time: input.time, goals: input.goals, blocks, entities }
})
