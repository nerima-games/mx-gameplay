/**
 * Spawning inside a generated Nether fortress.
 *
 * The fortress is found through the `spawner` marker that worldgen keeps on the
 * chunk holding the fortress centre. No block stands for that spawner, so the
 * marker is the only record of it and it cannot be broken.
 */
import { Brand, Effect, Result } from 'effect'
import {
  CHUNK_HEIGHT,
  FORTRESS_LAYOUT,
  biomeAt,
  blockIndex,
  type AppliedNaturalStructureMarker,
  type ChunkStoreApi,
  type LightQueueUnderflowError,
  type ReadonlyChunk,
} from '@nerima-games/mc-worldgen'
import {
  AIR_BLOCK_ID,
  BlockAxis,
  BlockId,
  PositionAxis,
  blockPosition,
  ChunkAxis,
  chunkCoord,
  chunkCoordOfBlock,
  localCoordOfBlock,
  position,
  type InterpolationFraction,
  type Position,
  type SimulationTick,
  RandomSeed,
} from '@nerima-games/mc-kernel'
import type { EntityRoster, EntitySerialExhausted } from '@nerima-games/mc-sim'
import { drawRolls } from '../frame-rolls.js'
import {
  MAX_SPAWN_DISTANCE_BLOCKS,
  MIN_SPAWN_DISTANCE_BLOCKS,
  SkyLightLevel,
  canMobSpawnAt,
  type SpawnCandidate,
} from '../mob/hostile-spawn.js'
import type { HostileDifficulty } from '../mob/hostile-despawn.js'
import { BLAZE_KIND, FORTRESS_MOB_KINDS } from '../mob/mob-ecosystem.js'
import { entityWorldBlockDataAt, type EntityWorldQueryFailure } from './entity-world-cell.js'
import { planSpawnerSpawnsOnRoster, type MobBehaviour, type MobSpawnAttempt } from './mob-frame.js'

export const SPAWNER_ACTIVATION_DISTANCE_BLOCKS = 16
export const SPAWNER_INTERVAL_TICKS = 400
export const SPAWNER_SPAWN_COUNT = 4
export const SPAWNER_SPAWN_RANGE_BLOCKS = 4
export const SPAWNER_MAX_NEARBY = 6

/** The marker stands two blocks above the corridor floor. */
const SPAWNER_MARKER_HEIGHT = 2
const CHUNK_SIZE = 16

export type FortressSpawner = Readonly<{ x: BlockAxis; floorY: BlockAxis; z: BlockAxis }>

export type SpawnerReachBlocks = number & Brand.Brand<'SpawnerReachBlocks'>
export const SpawnerReachBlocks: Brand.Constructor<SpawnerReachBlocks> = Brand.nominal<SpawnerReachBlocks>()

type CorridorCell = Readonly<{ x: number; z: number }>

type StandingCell = Readonly<{
  chunk: ReadonlyChunk
  groundBlock: BlockId
  feetPosition: Position
}>

export type FortressSpawnSearch = Readonly<{
  attempts: ReadonlyArray<MobSpawnAttempt>
  worldFaults: ReadonlyArray<EntityWorldQueryFailure>
  faults: ReadonlyArray<Readonly<{
    operation: 'ReadLight'
    position: ReturnType<typeof blockPosition>
    reason: LightQueueUnderflowError
  }>>
  seed: RandomSeed
}>

const spawnersOf = (chunk: ReadonlyChunk): ReadonlyArray<FortressSpawner> => {
  if (!('naturalStructureMarkers' in chunk) || !Array.isArray(chunk.naturalStructureMarkers)) return []
  const markers: ReadonlyArray<AppliedNaturalStructureMarker> = chunk.naturalStructureMarkers
  return markers.flatMap((marker) => marker.structureKind === 'nether-fortress' && marker.kind === 'spawner'
    ? [{ x: marker.x, floorY: BlockAxis(marker.y - SPAWNER_MARKER_HEIGHT), z: marker.z }]
    : [])
}

/** Fortress spawners recorded on resident chunks within `reach` blocks of the target. */
export const residentFortressSpawners = (
  store: ChunkStoreApi,
  target: Position,
  reach: SpawnerReachBlocks,
): Effect.Effect<ReadonlyArray<FortressSpawner>> =>
  Effect.gen(function* () {
    const centreX = Math.floor(target.x / CHUNK_SIZE)
    const centreZ = Math.floor(target.z / CHUNK_SIZE)
    const radius = Math.ceil(reach / CHUNK_SIZE)
    const spawners: Array<FortressSpawner> = []
    for (let cx = centreX - radius; cx <= centreX + radius; cx += 1) {
      for (let cz = centreZ - radius; cz <= centreZ + radius; cz += 1) {
        const chunk = yield* store.peek(chunkCoord(ChunkAxis(cx), ChunkAxis(cz)))
        if (chunk !== undefined) spawners.push(...spawnersOf(chunk))
      }
    }
    return spawners
  })

/** The walkable cells of both corridors, the crossing counted once. */
const corridorCells = (spawner: FortressSpawner): ReadonlyArray<CorridorCell> => {
  const half = FORTRESS_LAYOUT.corridorHalfLength
  const inner = FORTRESS_LAYOUT.corridorHalfWidth - 1
  const cells: Array<CorridorCell> = []
  for (let along = -half; along <= half; along += 1) {
    for (let across = -inner; across <= inner; across += 1) {
      cells.push({ x: spawner.x + along, z: spawner.z + across })
      if (Math.abs(along) > inner) cells.push({ x: spawner.x + across, z: spawner.z + along })
    }
  }
  return cells
}

/** A cell a mob can stand in: a spawn surface below two cells of air. */
const standingCellAt = (
  store: ChunkStoreApi,
  cell: CorridorCell,
  floorY: number,
  worldFaults: Array<EntityWorldQueryFailure>,
): Effect.Effect<StandingCell | undefined> =>
  Effect.gen(function* () {
    if (floorY < 0 || floorY + 2 >= CHUNK_HEIGHT) return undefined
    const probe = blockPosition(BlockAxis(cell.x), BlockAxis(floorY), BlockAxis(cell.z))
    const chunk = yield* store.peek(chunkCoordOfBlock(probe))
    if (chunk === undefined) return undefined
    const local = localCoordOfBlock(probe)
    const blockAt = (y: number): number | undefined => chunk.blocks[blockIndex(local.lx, y, local.lz)]
    const ground = blockAt(floorY)
    if (ground === undefined || blockAt(floorY + 1) !== AIR_BLOCK_ID || blockAt(floorY + 2) !== AIR_BLOCK_ID) return undefined
    const groundData = entityWorldBlockDataAt({ x: probe.x, y: BlockAxis(floorY), z: probe.z }, BlockId(ground))
    if (Result.isFailure(groundData)) {
      worldFaults.push(groundData.failure)
      return undefined
    }
    if (!groundData.success.capabilities.validSpawnSurface) return undefined
    return {
      chunk,
      groundBlock: BlockId(ground),
      feetPosition: position(PositionAxis(cell.x), PositionAxis(floorY + 1), PositionAxis(cell.z)),
    }
  })

/**
 * Offer at most one natural spawn on a fortress corridor in the spawn band.
 *
 * The ring search takes the first floor from the top of a column, which inside
 * a fortress is its roof, so the corridors are sampled from their own geometry.
 * Cells are tried once each from a rolled start until one passes the rule.
 */
export const searchFortressSpawnCandidates = (
  store: ChunkStoreApi,
  target: Position,
  timeOfDay: InterpolationFraction,
  seed: RandomSeed,
): Effect.Effect<FortressSpawnSearch> =>
  Effect.gen(function* () {
    // A RandomSeed and a fixed positive count are always valid roll inputs.
    const batch = Result.getOrThrow(drawRolls(seed, 2))
    const [cellRoll, kindRoll] = [batch.rolls[0]!, batch.rolls[1]!]
    const worldFaults: Array<EntityWorldQueryFailure> = []
    const faults: Array<FortressSpawnSearch['faults'][number]> = []
    const found = (attempts: ReadonlyArray<MobSpawnAttempt>): FortressSpawnSearch =>
      ({ attempts, worldFaults, faults, seed: RandomSeed(batch.seed) })

    const spawners = yield* residentFortressSpawners(
      store, target, SpawnerReachBlocks(MAX_SPAWN_DISTANCE_BLOCKS + FORTRESS_LAYOUT.corridorHalfLength),
    )
    const cells = spawners.flatMap((spawner) => corridorCells(spawner).flatMap((cell) => {
      const distance = Math.hypot(cell.x - target.x, cell.z - target.z)
      return distance >= MIN_SPAWN_DISTANCE_BLOCKS && distance <= MAX_SPAWN_DISTANCE_BLOCKS
        ? [{ ...cell, floorY: spawner.floorY, distance }]
        : []
    }))
    const kind = FORTRESS_MOB_KINDS[Math.min(FORTRESS_MOB_KINDS.length - 1, Math.floor(kindRoll * FORTRESS_MOB_KINDS.length))]!
    const start = Math.floor(cellRoll * cells.length)
    for (let offset = 0; offset < cells.length; offset += 1) {
      const cell = cells[(start + offset) % cells.length]!
      const standing = yield* standingCellAt(store, cell, cell.floorY, worldFaults)
      if (standing === undefined) continue
      const footAt = blockPosition(BlockAxis(cell.x), BlockAxis(cell.floorY + 1), BlockAxis(cell.z))
      const light = yield* Effect.result(store.getLight(footAt))
      if (light._tag === 'Failure') {
        faults.push({ operation: 'ReadLight', position: footAt, reason: light.failure })
        continue
      }
      if (light.success._tag !== 'Light') continue
      const local = localCoordOfBlock(footAt)
      const candidate: SpawnCandidate = {
        groundBlock: standing.groundBlock,
        footBlock: AIR_BLOCK_ID,
        headBlock: AIR_BLOCK_ID,
        blockLight: light.success.block,
        skyLight: SkyLightLevel(light.success.sky),
        biome: biomeAt(standing.chunk, local.lx, local.lz),
        timeOfDay,
        distanceToPlayerBlocksXZ: cell.distance,
        dimension: 'nether',
      }
      if (canMobSpawnAt(kind, candidate)._tag === 'Spawn') {
        return found([{ candidate, kind, feetPosition: standing.feetPosition }])
      }
    }
    return found([])
  })

/**
 * Where one spawner round puts up to `count` mobs: distinct standing cells
 * within the spawner's range.
 */
const spawnerSpawnPositions = (
  store: ChunkStoreApi,
  spawner: FortressSpawner,
  count: number,
  seed: RandomSeed,
): Effect.Effect<
  Readonly<{ positions: ReadonlyArray<Position>; worldFaults: ReadonlyArray<EntityWorldQueryFailure>; seed: RandomSeed }>
> =>
  Effect.gen(function* () {
    const batch = Result.getOrThrow(drawRolls(seed, SPAWNER_SPAWN_COUNT))
    const worldFaults: Array<EntityWorldQueryFailure> = []
    const open: Array<Position> = []
    for (const cell of corridorCells(spawner)) {
      if (Math.abs(cell.x - spawner.x) > SPAWNER_SPAWN_RANGE_BLOCKS || Math.abs(cell.z - spawner.z) > SPAWNER_SPAWN_RANGE_BLOCKS) continue
      const standing = yield* standingCellAt(store, cell, spawner.floorY, worldFaults)
      if (standing !== undefined) open.push(standing.feetPosition)
    }
    const positions: Array<Position> = []
    for (const roll of batch.rolls.slice(0, count)) {
      positions.push(...open.splice(Math.floor(roll * open.length), 1))
    }
    return { positions, worldFaults, seed: RandomSeed(batch.seed) }
  })

export type SpawnerRound = Readonly<{
  roster: EntityRoster<MobBehaviour>
  /** True when a spawner was in reach, which restarts the delay. */
  ran: boolean
  worldFaults: ReadonlyArray<EntityWorldQueryFailure>
  seed: RandomSeed
}>

/**
 * Run the spawners the player is close enough to wake. The delay lives only in
 * the running stage, so a reloaded world wakes its spawner at once.
 */
export const runFortressSpawners = (
  store: ChunkStoreApi,
  input: Readonly<{
    roster: EntityRoster<MobBehaviour>
    target: Position
    tick: SimulationTick
    lastRunTick: SimulationTick | undefined
    difficulty: HostileDifficulty
    seed: RandomSeed
  }>,
): Effect.Effect<SpawnerRound, EntitySerialExhausted> =>
  Effect.gen(function* () {
    const { target, tick, lastRunTick, difficulty } = input
    let { roster, seed } = input
    let ran = false
    const worldFaults: Array<EntityWorldQueryFailure> = []
    const waiting = lastRunTick !== undefined && tick - lastRunTick < SPAWNER_INTERVAL_TICKS
    if (difficulty === 'peaceful' || waiting) return { roster, ran, worldFaults, seed }

    for (const spawner of yield* residentFortressSpawners(store, target, SpawnerReachBlocks(SPAWNER_ACTIVATION_DISTANCE_BLOCKS))) {
      const distance = Math.hypot(
        spawner.x - target.x,
        spawner.floorY + SPAWNER_MARKER_HEIGHT - target.y,
        spawner.z - target.z,
      )
      if (distance > SPAWNER_ACTIVATION_DISTANCE_BLOCKS) continue
      ran = true
      const nearby = roster.entities.filter((entity) => entity.kind === BLAZE_KIND &&
        Math.hypot(entity.feetPosition.x - spawner.x, entity.feetPosition.z - spawner.z) <= SPAWNER_SPAWN_RANGE_BLOCKS * 2).length
      const round = yield* spawnerSpawnPositions(
        store, spawner, Math.max(0, Math.min(SPAWNER_SPAWN_COUNT, SPAWNER_MAX_NEARBY - nearby)), seed,
      )
      seed = round.seed
      worldFaults.push(...round.worldFaults)
      roster = yield* Effect.fromResult(planSpawnerSpawnsOnRoster(roster, BLAZE_KIND, round.positions, difficulty))
    }
    return { roster, ran, worldFaults, seed }
  })
