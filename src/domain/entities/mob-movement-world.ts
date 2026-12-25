import {
  BlockAxis,
  ChunkAxis,
  CHUNK_SIZE_XZ,
  PositionAxis,
  chunkCoord,
  position,
  type ChunkCoord,
  type Position,
} from '@nerima-games/mc-kernel'
import { BlockLength, BlocksPerSecond, BlocksPerSecondSquared, COLLISION_SHAPE_AABBS, HalfHeight, stepBody } from '@nerima-games/mc-physics'
import { DeltaTimeSecs, NonNegativeTickCount } from '@nerima-games/mc-kernel'
import {
  MobMovementStateSchema,
  MobPathCellSchema,
  MobPathProfileSchema,
  type EntityId,
  type EntityKind,
  type MobMovementState,
  type MobMovementWorldPort,
  type MobPathCell,
  type MobPathProfile,
} from '@nerima-games/mc-sim'
import { Equal, Result, Schema } from 'effect'
import { entityMovementDimensionsOf } from './entity-dimensions.js'
import { chunkWindowChunkLookup, type ChunkWindow } from '../chunk-window.js'
import type { ReadonlyChunk } from '@nerima-games/mc-worldgen'
import type { KnockbackDirection } from '../interactions/knockback.js'
import {
  entityWorldAirBlockDataAt,
  entityWorldCellAt,
  type EntityWorldCell,
  type EntityWorldQueryFailure,
} from './entity-world-cell.js'
import {
  PASSIVE_MOB_KINDS,
  SPIDER_KIND,
} from '../mob/mob-ecosystem.js'

export type MobMovementWorldFailure = EntityWorldQueryFailure

export type MobMovementWorldCell = EntityWorldCell

export type MobMovementWorldAdapter = MobMovementWorldPort & Readonly<{
  readonly cellAt: (cell: MobPathCell) => Result.Result<MobMovementWorldCell, MobMovementWorldFailure>
  readonly queryFailure: () => MobMovementWorldFailure | undefined
  readonly resetQueryFailure: () => void
  readonly bodyOverlapsUnloadedCell: (state: MobMovementState) => Result.Result<boolean, MobMovementWorldFailure>
}>

export type MobMovementReadFootprint = ReadonlyArray<Readonly<{ coord: ChunkCoord; chunk: ReadonlyChunk | undefined }>>

export type MobMovementReadTracker = Readonly<{
  /** Forget the cells read so far. */
  restart: () => void
  /** Every chunk column in the rectangle around the cells read since `restart`. */
  footprint: () => MobMovementReadFootprint
  /** Whether this adapter's window still holds exactly those chunk objects. */
  unchanged: (footprint: MobMovementReadFootprint) => boolean
}>

const readTrackers = new WeakMap<MobMovementWorldAdapter, MobMovementReadTracker>()

/** `undefined` for an adapter that cannot say which chunks its answers came from. */
export const mobMovementReadTracker = (world: MobMovementWorldAdapter): MobMovementReadTracker | undefined =>
  readTrackers.get(world)

type MovementPhysicsBlock = ReturnType<MobMovementWorldPort['physics']['environment']['blockAt']>
type LoadedMovementCell = Extract<MobMovementWorldCell, { _tag: 'Loaded' }>
type RegistryCellFailure = Extract<MobMovementWorldFailure, { _tag: 'EntityWorldRegistryFailure' | 'EntityWorldUnregisteredBlockId' }>

export const mobMovementPhysicsSampleForCell = (
  result: Result.Result<MobMovementWorldCell, MobMovementWorldFailure>,
  airAt: () => Result.Result<LoadedMovementCell, RegistryCellFailure>,
): Readonly<{ sample: MovementPhysicsBlock; queryFailure: MobMovementWorldFailure | undefined }> => {
  if (Result.isFailure(result)) {
    return {
      sample: result.failure._tag === 'EntityWorldRegistryFailure'
        ? Result.fail(result.failure.failure)
        : Result.succeed(null),
      queryFailure: result.failure,
    }
  }
  switch (result.success._tag) {
    case 'Loaded':
      return {
        sample: Result.succeed({ properties: result.success.properties, capabilities: result.success.capabilities }),
        queryFailure: undefined,
      }
    case 'Unloaded':
    case 'BelowWorld':
      return { sample: Result.succeed(null), queryFailure: undefined }
    case 'AboveWorld': {
      const air = airAt()
      if (Result.isFailure(air)) {
        return {
          sample: air.failure._tag === 'EntityWorldRegistryFailure'
            ? Result.fail(air.failure.failure)
            : Result.succeed(null),
          queryFailure: air.failure,
        }
      }
      return {
        sample: Result.succeed({ properties: air.success.properties, capabilities: air.success.capabilities }),
        queryFailure: undefined,
      }
    }
    /* v8 ignore start */
    default: {
      const exhaustive: never = result.success
      return exhaustive
    }
    /* v8 ignore stop */
  }
}

const profileForKind = (kind: EntityKind, mode?: 'ground' | 'swimmer'): MobPathProfile => {
  const { width, height } = entityMovementDimensionsOf(kind)
  const raw = kind === SPIDER_KIND
    ? { kind: 'spider', width, height }
    : kind === 'squid' || (kind === 'drowned' && mode === 'swimmer') ? { kind: 'swimmer', width, height }
      : kind === 'bat' || kind === 'bee' || kind === 'ghast' ? { kind: 'flyer', width, height }
        : { kind: 'ground', width, height, canJump: true }
  return Schema.decodeUnknownSync(MobPathProfileSchema)(raw)
}

const pathCellAt = (value: Position): MobPathCell | undefined => {
  const decoded = Schema.decodeUnknownResult(MobPathCellSchema)({
    x: Math.floor(value.x),
    y: Math.floor(value.y),
    z: Math.floor(value.z),
  })
  return Result.isSuccess(decoded) ? decoded.success : undefined
}

export const initialMobMovementState = (
  id: EntityId,
  kind: EntityKind,
  feet: Position,
  goal: Position,
  mode?: 'ground' | 'swimmer',
): MobMovementState | undefined => {
  const profile = profileForKind(kind, mode)
  const goalCell = pathCellAt(goal)
  if (goalCell === undefined) return undefined
  const speed = kind === SPIDER_KIND
    ? 3
    : PASSIVE_MOB_KINDS.some((passiveKind) => passiveKind === kind)
      ? 1.25
      : 2.5
  return Schema.decodeUnknownSync(MobMovementStateSchema)({
    id,
    body: {
      kind: 'dynamic',
      x: feet.x,
      y: feet.y + profile.height / 2,
      z: feet.z,
      vx: 0,
      vy: 0,
      vz: 0,
    },
    profile,
    goal: goalCell,
    path: [],
    pathIndex: 0,
    stuckTicks: 0,
    isGrounded: false,
    movementSpeed: speed,
  })
}

const feetOutOfWater = (
  state: MobMovementState,
  world: MobMovementWorldAdapter,
): Result.Result<boolean, MobMovementWorldFailure> => {
  const feet = movementFeetPosition(state)
  const cell = { x: BlockAxis(Math.floor(feet.x)), y: BlockAxis(Math.floor(feet.y)), z: BlockAxis(Math.floor(feet.z)) }
  return Result.map(world.cellAt(cell), (sample) => sample._tag !== 'Loaded' || sample.properties.fluid !== 'water')
}

export const stepVolumetricMobMovement = (
  state: MobMovementState,
  world: MobMovementWorldAdapter,
  amphibious = false,
): Result.Result<MobMovementState, MobMovementWorldFailure | Readonly<{ _tag: 'VolumetricPhysicsFailure' }>> => {
  const target = {
    x: state.goal.x + 0.5,
    y: state.goal.y + state.profile.height / 2,
    z: state.goal.z + 0.5,
  }
  const dx = target.x - state.body.x
  const dy = target.y - state.body.y
  const dz = target.z - state.body.z
  const distance = Math.hypot(dx, dy, dz)
  const speed = Math.min(state.movementSpeed ?? 2, distance / 0.05)
  const factor = distance === 0 ? 0 : speed / distance
  const body = {
    ...state.body,
    vx: BlocksPerSecond(dx * factor),
    vy: BlocksPerSecond(dy * factor),
    vz: BlocksPerSecond(dz * factor),
  }
  const stepped = stepBody(body, DeltaTimeSecs(0.05), {
    ...world.physics,
    halfWidth: BlockLength(state.profile.width / 2),
    halfHeight: HalfHeight(state.profile.height / 2),
  }, { gravityY: BlocksPerSecondSquared(0) })
  if (Result.isFailure(stepped)) return Result.fail({ _tag: 'VolumetricPhysicsFailure' })
  const next = { ...state, body: stepped.success.body, isGrounded: stepped.success.isGrounded, stuckTicks: NonNegativeTickCount(0) }
  if (state.profile.kind === 'swimmer' && !amphibious) {
    const dry = feetOutOfWater(next, world)
    if (Result.isFailure(dry)) return Result.fail(dry.failure)
    if (dry.success) return Result.succeed(state)
  }
  return Result.succeed(next)
}

/**
 * One tick of physics for a walker that has nowhere to step: it keeps its
 * vertical speed and drops the horizontal one. Returns `state` itself at rest.
 */
export const stepMobWithoutPath = (
  state: MobMovementState,
  world: MobMovementWorldAdapter,
): Result.Result<MobMovementState, Readonly<{ _tag: 'PathlessPhysicsFailure' }>> => {
  const stepped = stepBody({ ...state.body, vx: BlocksPerSecond(0), vz: BlocksPerSecond(0) }, DeltaTimeSecs(0.05), {
    ...world.physics,
    halfWidth: BlockLength(state.profile.width / 2),
    halfHeight: HalfHeight(state.profile.height / 2),
    stepHeight: BlockLength(1),
  })
  if (Result.isFailure(stepped)) return Result.fail({ _tag: 'PathlessPhysicsFailure' })
  const { body, isGrounded } = stepped.success
  return Result.succeed(isGrounded === state.isGrounded && Equal.equals(body, state.body) ? state : { ...state, body, isGrounded })
}

/**
 * The body moved `distance` along `direction`, stopping at the first solid block.
 * `undefined` when the way cannot be read, or when it leads a swimmer that cannot
 * walk out of the water.
 */
export const pushMobMovement = (
  state: MobMovementState,
  direction: KnockbackDirection,
  distance: BlockLength,
  world: MobMovementWorldAdapter,
  amphibious = false,
): MobMovementState | undefined => {
  const { width, height } = state.profile
  // mc-physics misses a block that one step carries the body past, so no step is longer than half the body.
  const steps = Math.max(1, Math.ceil(distance / (Math.min(width, height) / 2)))
  const speed = distance / steps / 0.05
  const velocity = direction._tag === 'Away'
    ? { vx: BlocksPerSecond(direction.x * speed), vy: BlocksPerSecond(0), vz: BlocksPerSecond(direction.z * speed) }
    : { vx: BlocksPerSecond(0), vy: BlocksPerSecond(speed), vz: BlocksPerSecond(0) }
  let { x, y, z } = state.body
  for (let step = 0; step < steps; step += 1) {
    const stepped = stepBody({ ...state.body, x, y, z, ...velocity }, DeltaTimeSecs(0.05), {
      ...world.physics,
      halfWidth: BlockLength(width / 2),
      halfHeight: HalfHeight(height / 2),
    }, { gravityY: BlocksPerSecondSquared(0) })
    if (Result.isFailure(stepped)) return undefined
    ;({ x, y, z } = stepped.success.body)
  }
  // Not grounded, so that a mob pushed off an edge falls even when it wants to stay where it is.
  const pushed: MobMovementState = {
    ...state,
    body: { ...state.body, x, y, z },
    path: [],
    pathIndex: NonNegativeTickCount(0),
    stuckTicks: NonNegativeTickCount(0),
    isGrounded: false,
  }
  const stranded = Result.flatMap(world.bodyOverlapsUnloadedCell(pushed), (unloaded) =>
    !unloaded && state.profile.kind === 'swimmer' && !amphibious ? feetOutOfWater(pushed, world) : Result.succeed(unloaded))
  return Result.isSuccess(stranded) && !stranded.success && world.queryFailure() === undefined ? pushed : undefined
}

/** Whether a walker of this size can end a path at `cell`, by mc-sim's rule. */
export const mobCanStandAt = (
  world: MobMovementWorldAdapter,
  cell: MobPathCell,
  { width, height }: Readonly<{ width: BlockLength; height: BlockLength }>,
): boolean => {
  const first = (axis: number) => Math.floor(axis + 0.5 - width / 2 + 1e-10)
  const last = (axis: number) => Math.floor(axis + 0.5 + width / 2 - 1e-10)
  const safe = (at: MobPathCell) => world.hazardAt(at) === null
  for (let x = first(cell.x); x <= last(cell.x); x += 1) {
    for (let z = first(cell.z); z <= last(cell.z); z += 1) {
      const at = (y: number): MobPathCell => ({ x: BlockAxis(x), y: BlockAxis(y), z: BlockAxis(z) })
      for (let y: number = cell.y; y < cell.y + Math.ceil(height); y += 1) {
        if (!world.isPassable(at(y)) || !safe(at(y))) return false
      }
      if (!world.hasSupport(at(cell.y - 1)) || !safe(at(cell.y - 1))) return false
    }
  }
  return true
}

export const movementStateForGoal = (
  state: MobMovementState,
  goal: Position,
): MobMovementState | undefined => {
  const goalCell = pathCellAt(goal)
  if (goalCell === undefined) return undefined
  if (state.goal.x === goalCell.x && state.goal.y === goalCell.y && state.goal.z === goalCell.z) return state
  return Schema.decodeUnknownSync(MobMovementStateSchema)({
    ...state,
    goal: goalCell,
    path: [],
    pathIndex: 0,
    stuckTicks: 0,
  })
}

export const movementFeetPosition = (state: MobMovementState): Position => {
  return position(
    PositionAxis(state.body.x),
    PositionAxis(state.body.y - state.profile.height / 2),
    PositionAxis(state.body.z),
  )
}

export const mobMayEnterMovementCell = (cell: MobMovementWorldCell): boolean => {
  switch (cell._tag) {
    case 'Loaded': return cell.properties.collisionShape === 'none'
    case 'Unloaded': return false
    case 'AboveWorld': return true
    case 'BelowWorld': return true
    /* v8 ignore start */
    default: {
      const exhaustive: never = cell
      return exhaustive
    }
    /* v8 ignore stop */
  }
}

const cellIsSupport = (cell: MobMovementWorldCell): boolean =>
  cell._tag === 'Loaded' && cell.properties.collisionShape !== 'none'

const hazardInCell = (cell: MobMovementWorldCell): 'water' | 'lava' | 'cactus' | 'fire' | null => {
  if (cell._tag !== 'Loaded') return null
  if (cell.properties.fluid === 'water' || cell.properties.fluid === 'lava') return cell.properties.fluid
  if (cell.block?.type === 'cactus') return 'cactus'
  if (cell.block?.type === 'fire') return 'fire'
  return null
}

/**
 * Build an SM3 world from a window opened by `openChunkWindow`.
 *
 * Create one adapter per window snapshot. This adapter caches successful cell
 * lookups and retains the first query failure. A window not opened by
 * `openChunkWindow` yields `EntityWorldWindowUnavailable` on cell lookup; read
 * the failure with `queryFailure()`.
 */
export const mobMovementWorldFromChunkWindow = (
  window: ChunkWindow,
): MobMovementWorldAdapter => {
  let firstFailure: MobMovementWorldFailure | undefined
  const rememberFailure = (failure: MobMovementWorldFailure): void => {
    firstFailure ??= failure
  }
  const cells = new Map<string, Result.Result<MobMovementWorldCell, MobMovementWorldFailure>>()
  let readMinX = Infinity
  let readMaxX = -Infinity
  let readMinZ = Infinity
  let readMaxZ = -Infinity
  const cellAt: MobMovementWorldAdapter['cellAt'] = (cell) => {
    // Recorded before the cache lookup: a cell an earlier mob read is still a cell this one depends on.
    readMinX = Math.min(readMinX, cell.x)
    readMaxX = Math.max(readMaxX, cell.x)
    readMinZ = Math.min(readMinZ, cell.z)
    readMaxZ = Math.max(readMaxZ, cell.z)
    const key = `${Number(cell.x)},${Number(cell.y)},${Number(cell.z)}`
    const cached = cells.get(key)
    if (cached !== undefined) return cached
    const result = entityWorldCellAt(window, cell)
    if (Result.isSuccess(result)) cells.set(key, result)
    return result
  }
  const queryAt = (x: BlockAxis, y: BlockAxis, z: BlockAxis) => cellAt({ x, y, z })
  const rememberQueryFailure = <A>(result: Result.Result<A, MobMovementWorldFailure>): A | undefined => {
    if (Result.isFailure(result)) {
      rememberFailure(result.failure)
      return undefined
    }
    return result.success
  }
  const physicsSampleAt = (
    x: BlockAxis,
    y: BlockAxis,
    z: BlockAxis,
  ): ReturnType<MobMovementWorldPort['physics']['environment']['blockAt']> => {
    const cell: MobPathCell = { x, y, z }
    const sample = mobMovementPhysicsSampleForCell(queryAt(x, y, z), () => entityWorldAirBlockDataAt(cell))
    if (sample.queryFailure !== undefined) rememberFailure(sample.queryFailure)
    return sample.sample
  }
  const blockAt: MobMovementWorldPort['physics']['environment']['blockAt'] = (x, y, z) =>
    physicsSampleAt(x, y, z)
  const blockPropertiesAt: MobMovementWorldPort['physics']['blockPropertiesAt'] = (x, y, z) =>
    Result.map(physicsSampleAt(x, y, z), (sample) => sample?.properties ?? null)
  const blockShapeAt: NonNullable<MobMovementWorldPort['physics']['blockShapeAt']> = (x, y, z) => {
    const cell = rememberQueryFailure(queryAt(x, y, z))
    if (cell === undefined) return null
    switch (cell._tag) {
      case 'Loaded': return COLLISION_SHAPE_AABBS[cell.properties.collisionShape]
      case 'Unloaded': return null
      case 'AboveWorld': return null
      case 'BelowWorld': return null
      /* v8 ignore start */
      default: {
        const exhaustive: never = cell
        return exhaustive
      }
      /* v8 ignore stop */
    }
  }
  const movementCellAt = (cell: MobPathCell): MobMovementWorldCell | undefined => rememberQueryFailure(cellAt(cell))
  const bodyOverlapsUnloadedCell: MobMovementWorldAdapter['bodyOverlapsUnloadedCell'] = (state) => {
    const { x, y, z } = state.body
    const halfWidth = state.profile.width / 2
    const halfHeight = state.profile.height / 2
    // Near the safe-integer limit the half extents round away; the body still occupies its lower cell.
    const minX = Math.floor(x - halfWidth)
    const maxX = Math.max(minX, Math.ceil(x + halfWidth) - 1)
    const minY = Math.floor(y - halfHeight)
    const maxY = Math.max(minY, Math.ceil(y + halfHeight) - 1)
    const minZ = Math.floor(z - halfWidth)
    const maxZ = Math.max(minZ, Math.ceil(z + halfWidth) - 1)
    if (![minX, maxX, minY, maxY, minZ, maxZ].every(Number.isSafeInteger)) {
      return Result.fail({
        _tag: 'EntityWorldInvalidCell',
        reason: 'not-block-coordinate',
        position: position(PositionAxis(x), PositionAxis(y), PositionAxis(z)),
      })
    }
    for (let cellX = minX; cellX <= maxX; cellX += 1) {
      for (let cellY = minY; cellY <= maxY; cellY += 1) {
        for (let cellZ = minZ; cellZ <= maxZ; cellZ += 1) {
          const cell = cellAt({ x: BlockAxis(cellX), y: BlockAxis(cellY), z: BlockAxis(cellZ) })
          if (Result.isFailure(cell)) return Result.fail(cell.failure)
          if (cell.success._tag === 'Unloaded') return Result.succeed(true)
        }
      }
    }
    return Result.succeed(false)
  }
  const adapter: MobMovementWorldAdapter = {
    isPassable: (cell) => {
      const worldCell = movementCellAt(cell)
      return worldCell === undefined ? false : mobMayEnterMovementCell(worldCell)
    },
    hasSupport: (cell) => {
      const worldCell = movementCellAt(cell)
      return worldCell === undefined ? false : cellIsSupport(worldCell)
    },
    hazardAt: (cell) => {
      const worldCell = movementCellAt(cell)
      return worldCell === undefined ? null : hazardInCell(worldCell)
    },
    cellAt,
    queryFailure: () => firstFailure,
    resetQueryFailure: () => { firstFailure = undefined },
    bodyOverlapsUnloadedCell,
    physics: {
      environment: { blockAt, blockShapeAt },
      blockPropertiesAt,
      blockShapeAt,
    },
  }
  const chunkAt = chunkWindowChunkLookup(window)
  if (chunkAt !== undefined) {
    readTrackers.set(adapter, {
      restart: () => {
        readMinX = Infinity
        readMaxX = -Infinity
        readMinZ = Infinity
        readMaxZ = -Infinity
      },
      footprint: () => {
        const columns: Array<MobMovementReadFootprint[number]> = []
        for (let cx = Math.floor(readMinX / CHUNK_SIZE_XZ); cx <= Math.floor(readMaxX / CHUNK_SIZE_XZ); cx += 1) {
          for (let cz = Math.floor(readMinZ / CHUNK_SIZE_XZ); cz <= Math.floor(readMaxZ / CHUNK_SIZE_XZ); cz += 1) {
            const coord = chunkCoord(ChunkAxis(cx), ChunkAxis(cz))
            columns.push({ coord, chunk: chunkAt(coord) })
          }
        }
        return columns
      },
      unchanged: (footprint) => footprint.every(({ coord, chunk }) => chunkAt(coord) === chunk),
    })
  }
  return adapter
}

export const mobMovementCell = (value: Position): MobPathCell | undefined => pathCellAt(value)
