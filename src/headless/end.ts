import { BlockAxis, DimensionIdSchema, EntityId, PositionAxis, blockPosition, chunkCoordOfBlock, position as worldPosition, resolvedBlockOfId, type BlockId, type BlockPosition, type DeltaTimeSecs, type Dimension, type ItemType } from '@nerima-games/mc-kernel'
import { ExperienceDelta, PlayerStorageSnapshotSchema, addExperience, removeItemAt, withInventory, type PlayerServiceApi, type StorageLocation, type WorldCommitCoordinatorApi } from '@nerima-games/mc-sim'
import { CHUNK_HEIGHT, END_PORTAL_BLOCK, END_PORTAL_FRAME_OFFSETS, detectCompletedEndPortal, endPortalCenterForStronghold, nearestStrongholdSite, type ChunkStoreRegistryApi, type NoiseSeed } from '@nerima-games/mc-worldgen'
import { Effect, Option, Ref, Result, Schema } from 'effect'
import { END_ARRIVAL_ORIGIN, OVERWORLD_RETURN_POSITION, applyEndPortalTravel } from '../domain/end-portal-travel.js'
import { GOAL_CATALOG, updateGoalProgress } from '../domain/goal-catalog.js'
import { appendDroppedItemSpawns, DroppedItemOwnerSnapshotSchema } from '../domain/entities/dropped-item.js'
import { ExperienceOrbVitalsOwnerSnapshotSchema } from '../domain/entities/xp-orb.js'
import { nextRoll } from '../domain/frame-rolls.js'
import { EYE_LEVEL_OFFSET } from '../domain/in-memory-player.js'
import { meleeDamageForItem } from '../domain/interactions/melee-attack.js'
import { advanceEyeOfEnder, initialEyeOfEnderRuntimeState, launchEyeOfEnder, type Position3 } from '../domain/interactions/use-eye-of-ender.js'
import { GAMEPLAY_DROPPED_ITEMS_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GAMEPLAY_VITALS_OWNER_ID } from '../stages/gameplay-owner-registrations.js'
import { recordGoalFact } from '../stages/goal-progress-stage.js'
import type { GameplayFrameState } from '../stages/registration-core.js'

export type HeadlessEndFailureReason = 'Unavailable' | 'MissingItems' | 'OutOfReach' | 'Blocked'
export type HeadlessEndResult = { readonly kind: 'Completed' } | { readonly kind: 'Failed'; readonly reason: HeadlessEndFailureReason }
export type HeadlessEndSnapshot = Readonly<{ eyes: ReadonlyArray<Readonly<{ id: EntityId; position: Position3 }>>; dragon: Readonly<{ id: 'ender-dragon'; position: Position3 }> | undefined }>
export type HeadlessEndPort = Readonly<{
  throwEye: (selected: StorageLocation | undefined) => Effect.Effect<HeadlessEndResult>
  insertEye: (target: BlockPosition, selected: StorageLocation | undefined) => Effect.Effect<HeadlessEndResult>
  usePortal: (target: BlockPosition) => Effect.Effect<HeadlessEndResult>
  attackDragon: (selected: StorageLocation | undefined) => Effect.Effect<HeadlessEndResult>
  snapshot: Effect.Effect<HeadlessEndSnapshot>
}>

type Dependencies = Readonly<{ coordinator: WorldCommitCoordinatorApi; stores: ChunkStoreRegistryApi; player: PlayerServiceApi; state: GameplayFrameState; worldSeed: NoiseSeed | undefined }>
const completed: HeadlessEndResult = { kind: 'Completed' }
const failed = (reason: HeadlessEndFailureReason): HeadlessEndResult => ({ kind: 'Failed', reason })
const cell = (x: number, y: number, z: number) => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))
const key = (p: BlockPosition) => `${p.x},${p.y},${p.z}`
const dragonPosition = (phase: string, timer: number): Position3 => {
  const angle = timer * (phase === 'charging' ? 1.4 : 0.35)
  const radius = phase === 'perching' ? 4 : phase === 'charging' ? 8 : 20
  return { x: END_ARRIVAL_ORIGIN.x + Math.cos(angle) * radius, y: END_ARRIVAL_ORIGIN.y + (phase === 'perching' ? 4 : 12), z: END_ARRIVAL_ORIGIN.z + Math.sin(angle) * radius }
}

export const makeHeadlessEndPort = ({ coordinator, stores, player, state, worldSeed }: Dependencies): Readonly<{ port: HeadlessEndPort; apply: (dt: DeltaTimeSecs) => Effect.Effect<void> }> => {
  let eyes = initialEyeOfEnderRuntimeState()
  let exitReady = false
  let lastDragonPosition: Position3 | undefined
  const write = (dimension: Dimension, edits: ReadonlyArray<{ position: BlockPosition; block: BlockId }>, changes: Parameters<WorldCommitCoordinatorApi['commit']>[0]['changes'] = []) => Effect.gen(function* () {
    const store = stores.forDimension(dimension)
    for (const edit of edits) yield* Effect.orDie(store.load(chunkCoordOfBlock(edit.position)))
    const revision = yield* coordinator.revision
    const dimensionRevision = yield* coordinator.dimensionRevision(dimension)
    yield* Effect.orDie(coordinator.commit({ expectedRevision: revision, expectedDimensions: [{ dimension, expectedRevision: dimensionRevision }], changes, blockWrite: { world: coordinator.worldId, expectedWorldRevision: revision, dimension: Schema.decodeUnknownSync(DimensionIdSchema)(dimension), expectedDimensionRevision: dimensionRevision, edits } }))
  })
  const storage = (selected: StorageLocation | undefined) => Effect.gen(function* () {
    const snapshot = yield* Effect.orDie(coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
    const stack = selected?._tag === 'Inventory' ? snapshot.state.inventory.slots[selected.slotIndex] : undefined
    return { snapshot, stack }
  })
  const consume = (snapshot: Effect.Success<ReturnType<typeof storage>>['snapshot'], selected: Extract<StorageLocation, { _tag: 'Inventory' }>) => {
    const removed = Result.getOrThrow(removeItemAt(snapshot.state.inventory, selected.slotIndex, 'eye_of_ender', 1))
    return Result.getOrThrow(withInventory(snapshot.state, removed.inventory))
  }
  const drop = (item: ItemType, at: Position3, dimension: Dimension) => Effect.gen(function* () {
    const snapshot = yield* Effect.orDie(coordinator.snapshot(GAMEPLAY_DROPPED_ITEMS_OWNER_ID, DroppedItemOwnerSnapshotSchema))
    const updated = yield* Effect.orDie(Effect.fromResult(appendDroppedItemSpawns(snapshot.state, [{ item, count: 1, dimension, at: worldPosition(PositionAxis(at.x), PositionAxis(at.y), PositionAxis(at.z)) }], snapshot.revision)))
    yield* Effect.orDie(coordinator.commit({ expectedRevision: snapshot.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID, state: updated }] }))
  })
  const snapshot: HeadlessEndPort['snapshot'] = Effect.gen(function* () {
    const dimension = yield* player.dimension
    const encounter = yield* state.enderDragonEncounter.snapshot
    return { eyes: eyes.eyes.filter((eye) => eye.dimension === dimension).map(({ id, position }) => ({ id: EntityId(id), position })), dragon: dimension === 'end' && encounter.phase !== 'dead' ? { id: 'ender-dragon' as const, position: dragonPosition(encounter.phase, encounter.phaseTimerSecs) } : undefined }
  })
  const throwEye: HeadlessEndPort['throwEye'] = (selected) => Effect.gen(function* () {
    if (worldSeed === undefined || (yield* player.dimension) !== 'overworld') return failed('Unavailable')
    const { snapshot: inventory, stack } = yield* storage(selected)
    if (selected?._tag !== 'Inventory' || stack?.item !== 'eye_of_ender') return failed('MissingItems')
    const pose = yield* player.pose
    const site = nearestStrongholdSite(worldSeed, BlockAxis(Math.floor(pose.feetPosition.x)), BlockAxis(Math.floor(pose.feetPosition.z)))
    if (Option.isNone(site)) return failed('Unavailable')
    const updated = consume(inventory, selected)
    yield* Effect.orDie(coordinator.commit({ expectedRevision: inventory.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: updated }] }))
    const roll = yield* Effect.orDie(Effect.fromResult(nextRoll(yield* Ref.get(state.rollSeed))))
    yield* Ref.set(state.rollSeed, roll.seed)
    eyes = launchEyeOfEnder(eyes, { dimension: 'overworld', position: { ...pose.feetPosition, y: pose.feetPosition.y + EYE_LEVEL_OFFSET }, target: { x: site.value.x, y: pose.feetPosition.y, z: site.value.z }, breaks: roll.roll < 0.2 })
    yield* recordGoalFact(state, 'EyeThrown')
    return completed
  })
  const insertEye: HeadlessEndPort['insertEye'] = (target, selected) => Effect.gen(function* () {
    if (worldSeed === undefined || (yield* player.dimension) !== 'overworld') return failed('Unavailable')
    const { snapshot: inventory, stack } = yield* storage(selected)
    if (selected?._tag !== 'Inventory' || stack?.item !== 'eye_of_ender') return failed('MissingItems')
    const store = stores.forDimension('overworld')
    const reading = yield* store.getBlock(target)
    if (reading._tag !== 'Block' || reading.block !== END_PORTAL_BLOCK.FRAME_EMPTY) return failed('Blocked')
    const site = nearestStrongholdSite(worldSeed, target.x, target.z)
    if (Option.isNone(site)) return failed('Unavailable')
    const center = endPortalCenterForStronghold(site.value)
    const pose = yield* player.pose
    if (Math.hypot(center.x - pose.feetPosition.x, center.y - pose.feetPosition.y, center.z - pose.feetPosition.z) > 9) return failed('OutOfReach')
    if (target.y !== center.y || !END_PORTAL_FRAME_OFFSETS.some((offset) => target.x === center.x + offset.dx && target.z === center.z + offset.dz)) return failed('Blocked')
    const updated = consume(inventory, selected)
    const frames = new Map<string, BlockId>()
    for (const offset of END_PORTAL_FRAME_OFFSETS) {
      const p = cell(center.x + offset.dx, center.y, center.z + offset.dz)
      const block = yield* store.getBlock(p)
      if (block._tag === 'Block') frames.set(key(p), p.x === target.x && p.z === target.z ? END_PORTAL_BLOCK.FRAME_FILLED : block.block)
    }
    const portal = detectCompletedEndPortal((x, y, z) => {
      const p = cell(x, y, z)
      const block = frames.get(key(p))
      const facing = END_PORTAL_FRAME_OFFSETS.find((offset) => x === center.x + offset.dx && z === center.z + offset.dz)?.facing
      return block === undefined || facing === undefined ? undefined : { block, facing }
    }, 'overworld', center)
    const edits = [{ position: target, block: END_PORTAL_BLOCK.FRAME_FILLED }, ...(Option.isSome(portal) ? portal.value.materialization.map(({ at, block }) => ({ position: at, block })) : [])]
    yield* write('overworld', edits, [{ ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: updated }])
    yield* recordGoalFact(state, 'EyeInserted')
    return completed
  })
  /** On top of the return column: over its highest block that is solid or fluid, where nothing is left above. */
  const returnPosition = Effect.gen(function* () {
    const { x, y, z } = OVERWORLD_RETURN_POSITION
    const store = stores.forDimension('overworld')
    yield* Effect.orDie(store.load(chunkCoordOfBlock(OVERWORLD_RETURN_POSITION)))
    let ground: number = y - 1
    for (let level = CHUNK_HEIGHT - 1; level >= 0; level -= 1) {
      const reading = yield* store.getBlock(cell(x, level, z))
      const properties = reading._tag === 'Block' ? Result.getOrThrow(resolvedBlockOfId(reading.block))?.properties : undefined
      if (properties === undefined || (properties.collisionShape === 'none' && properties.fluid === 'none')) continue
      ground = level
      break
    }
    return worldPosition(PositionAxis(x + 0.5), PositionAxis(ground + 1), PositionAxis(z + 0.5))
  })
  const usePortal: HeadlessEndPort['usePortal'] = (target) => Effect.gen(function* () {
    const dimension = yield* player.dimension
    if (dimension !== 'overworld' && dimension !== 'end') return failed('Unavailable')
    const reading = yield* stores.forDimension(dimension).getBlock(target)
    if (reading._tag !== 'Block' || reading.block !== END_PORTAL_BLOCK.PORTAL || (dimension === 'end' && !exitReady)) return failed('Blocked')
    const travel = yield* Effect.orDie(applyEndPortalTravel(player, target))
    if (travel.toDimension === 'overworld') yield* Effect.orDie(player.moveTo(yield* returnPosition))
    yield* Ref.update(state.goalProgress, (progress) => updateGoalProgress(GOAL_CATALOG, progress, dimension === 'end' ? { returnedFromEnd: 1 } : { arrivedInEnd: 1 }))
    if (travel.arrival !== undefined) yield* write('end', [...travel.arrival.platform.map(({ at, block }) => ({ position: at, block })), ...travel.arrival.clear.map((position) => ({ position, block: 0 as BlockId }))])
    return completed
  })
  const attackDragon: HeadlessEndPort['attackDragon'] = (selected) => Effect.gen(function* () {
    if ((yield* player.dimension) !== 'end') return failed('Unavailable')
    const encounter = yield* state.enderDragonEncounter.snapshot
    if (encounter.phase === 'dead') return failed('Unavailable')
    const target = dragonPosition(encounter.phase, encounter.phaseTimerSecs)
    const pose = yield* player.pose
    const dx = target.x - pose.feetPosition.x, dy = target.y - (pose.feetPosition.y + EYE_LEVEL_OFFSET), dz = target.z - pose.feetPosition.z
    const distance = Math.hypot(dx, dy, dz)
    if (!Number.isFinite(distance) || distance <= 0 || distance > 8) return failed('OutOfReach')
    const dot = (-Math.sin(pose.yawRadians) * Math.cos(pose.pitchRadians) * dx + Math.sin(pose.pitchRadians) * dy - Math.cos(pose.yawRadians) * Math.cos(pose.pitchRadians) * dz) / distance
    if (!(dot >= 0.8)) return failed('OutOfReach')
    const { stack } = yield* storage(selected)
    lastDragonPosition = target
    yield* state.enderDragonEncounter.damageByPlayer(Math.max(1, Result.getOrThrow(meleeDamageForItem(stack?.item))))
    return completed
  })
  const apply = (dt: number) => Effect.gen(function* () {
    const dimension = yield* player.dimension
    const advanced = advanceEyeOfEnder(eyes, dimension, dt)
    eyes = advanced.state
    for (const settled of advanced.settlements) if (!settled.breaks) yield* drop('eye_of_ender', settled.position, dimension)
    const events = yield* state.enderDragonEncounter.drainEvents
    if (events.length === 0) return
    const encounter = yield* state.enderDragonEncounter.snapshot
    const dragon = encounter.phase === 'dead' ? lastDragonPosition ?? dragonPosition(encounter.phase, encounter.phaseTimerSecs) : dragonPosition(encounter.phase, encounter.phaseTimerSecs)
    for (const event of events) {
      if (event._tag === 'PlayerDamaged' && dimension === 'end') {
        const pose = yield* player.pose
        if (Math.hypot(pose.feetPosition.x - dragon.x, pose.feetPosition.y - dragon.y, pose.feetPosition.z - dragon.z) <= 6) yield* Effect.orDie(state.survivalHunger.damage({ amount: event.amount, cause: 'generic' }))
      } else if (event._tag === 'ExitPortalMaterializationRequested') {
        const edits = []
        for (let x = -1; x <= 1; x += 1) for (let z = -1; z <= 1; z += 1) edits.push({ position: cell(x, END_ARRIVAL_ORIGIN.y, z), block: END_PORTAL_BLOCK.PORTAL })
        yield* write('end', edits)
        exitReady = true
      } else if (event._tag === 'DragonEggRewarded') yield* drop('dragon_egg', dragon, 'end')
      else if (event._tag === 'ExperienceRewarded') {
        const vitals = yield* Effect.orDie(coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema))
        yield* Effect.orDie(coordinator.commit({ expectedRevision: vitals.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_VITALS_OWNER_ID, state: { vitals: addExperience(vitals.state.vitals, ExperienceDelta(event.amount)) } }] }))
      }
    }
  })
  return { port: { throwEye, insertEye, usePortal, attackDragon, snapshot } satisfies HeadlessEndPort, apply }
}
