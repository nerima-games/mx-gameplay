/**
 * Choose the next cell to stand on from the blocks that have been seen.
 *
 * A cell is the block the player's feet are in. Blocks that were never seen are
 * taken to be empty, so only a seen floor or seen water makes a cell standable.
 */
import { BlockAxis, blockPosition, blockPositionKeyOf, blockTypeOfId, resolvedBlockOfId, type BlockId, type BlockPosition, type BlockPositionKey, type Position } from '@nerima-games/mc-kernel'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'
import { EYE_LEVEL_OFFSET } from '../domain/in-memory-player.js'

export type KnownBlocks = ReadonlyMap<BlockPositionKey, BlockId>

const DIRECTIONS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const
/** Climb one block, stay level, or drop up to three, which never hurts. Highest first. */
const RISES = [1, 0, -1, -2, -3] as const
const DEEPEST_STEP = -Math.min(...RISES) + 1
/** Swimming covers about a twelfth of the distance walking does. */
const WATER_COST = 12
/** Added per earlier visit, so a dead end stops looking closer than the way around it. */
const VISIT_COST = 4

/** The same range and occlusion as the autopilot's observation. */
const SIGHT_RANGE = 5
/** Just inside the top of a block, so the point still belongs to it. */
const TOP_FACE = 0.999

const cellAt = (x: number, y: number, z: number): BlockPosition => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))

/** Sight for footing passes what a body passes through, except fluids; otherwise a plant or a portal hides the floor it stands on. */
const seeThrough = (block: BlockId | undefined): boolean => {
  if (block === undefined) return false
  if (block === 0) return true
  const properties = Result.getOrUndefined(resolvedBlockOfId(block))?.properties
  return properties?.collisionShape === 'none' && properties.fluid === 'none'
}

/**
 * The blocks within sight whose centre or top face the eyes can reach. The top face
 * counts because a floor is walked on from above: its centre is hidden by the nearer
 * floor on flat ground and is out of range three blocks down.
 */
export const seeFooting = (getBlock: ChunkStoreApi['getBlock'], feet: Position): Effect.Effect<KnownBlocks> => Effect.gen(function* () {
  const eye = { x: feet.x, y: feet.y + EYE_LEVEL_OFFSET, z: feet.z }
  const center = cellAt(Math.floor(eye.x), Math.floor(eye.y), Math.floor(eye.z))
  const width = SIGHT_RANGE * 2 + 1
  const indexOf = (x: number, y: number, z: number): number | undefined => {
    const dx = x - center.x + SIGHT_RANGE, dy = y - center.y + SIGHT_RANGE, dz = z - center.z + SIGHT_RANGE
    return dx < 0 || dy < 0 || dz < 0 || dx >= width || dy >= width || dz >= width ? undefined : (dx * width + dy) * width + dz
  }
  const readings = new Map<number, BlockId>()
  const occupied: Array<BlockPosition> = []
  for (let x = center.x - SIGHT_RANGE; x <= center.x + SIGHT_RANGE; x += 1) {
    for (let y = center.y - SIGHT_RANGE; y <= center.y + SIGHT_RANGE; y += 1) {
      for (let z = center.z - SIGHT_RANGE; z <= center.z + SIGHT_RANGE; z += 1) {
        const cell = cellAt(x, y, z)
        const reading = yield* getBlock(cell)
        if (reading._tag !== 'Block') continue
        readings.set(indexOf(x, y, z)!, reading.block)
        if (reading.block !== 0) occupied.push(cell)
      }
    }
  }
  const blockAt = (x: number, y: number, z: number) => {
    const index = indexOf(x, y, z)
    return index === undefined ? undefined : readings.get(index)
  }
  const reaches = (cell: BlockPosition, height: number): boolean => {
    const dx = cell.x + 0.5 - eye.x, dy = cell.y + height - eye.y, dz = cell.z + 0.5 - eye.z
    const distance = Math.hypot(dx, dy, dz)
    if (distance > SIGHT_RANGE) return false
    const steps = Math.ceil(distance * 8)
    for (let step = 1; step < steps; step += 1) {
      const t = step / steps
      const x = Math.floor(eye.x + dx * t), y = Math.floor(eye.y + dy * t), z = Math.floor(eye.z + dz * t)
      if (x === cell.x && y === cell.y && z === cell.z) break
      if (!seeThrough(blockAt(x, y, z))) return false
    }
    return true
  }
  // A block with nothing to see through beside it cannot be seen, so it needs no ray.
  const exposed = ({ x, y, z }: BlockPosition) => seeThrough(blockAt(x, y + 1, z)) || seeThrough(blockAt(x, y - 1, z))
    || DIRECTIONS.some(([dx, dz]) => seeThrough(blockAt(x + dx, y, z + dz)))
  const seen = new Map<BlockPositionKey, BlockId>()
  for (const cell of occupied) {
    if (exposed(cell) && (reaches(cell, TOP_FACE) || reaches(cell, 0.5))) seen.set(blockPositionKeyOf(cell), blockAt(cell.x, cell.y, cell.z)!)
  }
  // Lean over each edge: the floor straight below a neighbour is hidden from the middle of this cell.
  const x = Math.floor(feet.x), y = Math.floor(feet.y), z = Math.floor(feet.z)
  for (const [dx, dz] of DIRECTIONS) {
    for (let below = 0; below <= DEEPEST_STEP; below += 1) {
      const block = blockAt(x + dx, y - below, z + dz)
      if (block === undefined) break
      if (block !== 0) seen.set(blockPositionKeyOf(cellAt(x + dx, y - below, z + dz)), block)
      if (!seeThrough(block)) break
    }
  }
  return seen
})

type Kind = 'open' | 'solid' | 'water' | 'hazard'

const kindOf = (block: BlockId): Kind => {
  const properties = Result.getOrUndefined(resolvedBlockOfId(block))?.properties
  if (properties === undefined) return 'open'
  if (properties.fluid === 'water') return 'water'
  if (properties.fluid === 'lava' || Result.getOrUndefined(blockTypeOfId(block)) === 'fire') return 'hazard'
  return properties.collisionShape === 'none' ? 'open' : 'solid'
}

type Point = Readonly<{ x: number; y: number; z: number }>
type Terrain = ReadonlyMap<BlockPositionKey, Kind>

const pointKey = (x: number, y: number, z: number): BlockPositionKey => blockPositionKeyOf(cellAt(x, y, z))

const standable = (terrain: Terrain, x: number, y: number, z: number): 'land' | 'water' | undefined => {
  const at = (dx: number, dy: number, dz: number) => terrain.get(pointKey(x + dx, y + dy, z + dz)) ?? 'open'
  const feet = at(0, 0, 0), head = at(0, 1, 0)
  const land = feet === 'open' && head === 'open' && at(0, -1, 0) === 'solid'
  if (!land && (feet !== 'water' || head === 'solid')) return undefined
  for (const [dx, dz] of [[0, 0], ...DIRECTIONS] as const) {
    for (const dy of [-1, 0, 1]) if (at(dx, dy, dz) === 'hazard') return undefined
  }
  return land ? 'land' : 'water'
}

const neighbours = (terrain: Terrain, from: Point): ReadonlyArray<Readonly<{ cell: Point; cost: number }>> => {
  const open = (x: number, y: number, z: number) => (terrain.get(pointKey(x, y, z)) ?? 'open') === 'open'
  return DIRECTIONS.flatMap(([dx, dz]) => {
    const x = from.x + dx, z = from.z + dz
    for (const rise of RISES) {
      const cell = { x, y: from.y + rise, z }
      const footing = standable(terrain, x, cell.y, z)
      if (footing === undefined) continue
      if (rise > 0 && !open(from.x, from.y + 2, from.z)) continue
      // Walking off a ledge passes through the column above the landing.
      let blocked = false
      for (let y = cell.y + 2; rise < 0 && y <= from.y + 1; y += 1) blocked ||= !open(x, y, z)
      if (blocked) return []
      return [{ cell, cost: footing === 'water' ? WATER_COST : 1 }]
    }
    return []
  })
}

/** A cell next to a column in which no block has been seen: walking there shows more. */
const bordersUnseen = (terrain: Terrain, { x, y, z }: Point): boolean =>
  DIRECTIONS.some(([dx, dz]) => {
    for (let dy = -DEEPEST_STEP; dy <= 1; dy += 1) if (terrain.has(pointKey(x + dx, y + dy, z + dz))) return false
    return true
  })

/**
 * The first step of the path over seen cells: the cheapest path to the destination's
 * column when one is known, otherwise towards the edge of what has been seen that looks
 * closest to it. An edge nearer the destination than any cell stood on comes first, or
 * land never seen behind would keep winning over water that has to be crossed. `walked` holds the cells stood on so far, which are worth less each time.
 * Returns undefined when no neighbouring cell can be stood on.
 */
export const nextStep = (
  known: KnownBlocks,
  from: BlockPosition,
  destination: Position,
  walked: ReadonlyArray<BlockPosition>,
): BlockPosition | undefined => {
  // Classify each seen block once; the search asks about the same cells many times.
  const terrain = new Map([...known].map(([key, block]) => [key, kindOf(block)] as const))
  const visits = new Map<BlockPositionKey, number>()
  for (const { x, y, z } of walked) visits.set(pointKey(x, y, z), (visits.get(pointKey(x, y, z)) ?? 0) + 1)
  const remaining = ({ x, z }: Point) => Math.hypot(destination.x - (x + 0.5), destination.z - (z + 0.5))
  const closest = Math.min(...[from, ...walked].map(remaining))
  const costs = new Map<string, number>([[pointKey(from.x, from.y, from.z), 0]])
  const queue: Array<Readonly<{ cell: Point; cost: number; first: Point | undefined }>> = [{ cell: from, cost: 0, first: undefined }]
  let edge: Readonly<{ step: Point; score: number; gains: boolean }> | undefined
  let nearest: Readonly<{ step: Point; score: number }> | undefined
  // Entering a cell costs the same from every side and cells leave the queue cheapest first, so no queued cost is ever beaten.
  while (queue.length > 0) {
    queue.sort((a, b) => b.cost - a.cost)
    const { cell, cost, first } = queue.pop()!
    const key = pointKey(cell.x, cell.y, cell.z)
    if (first !== undefined) {
      if (cell.x === Math.floor(destination.x) && cell.z === Math.floor(destination.z)) return cellAt(first.x, first.y, first.z)
      const score = cost + remaining(cell) + VISIT_COST * (visits.get(key) ?? 0)
      if (nearest === undefined || score < nearest.score) nearest = { step: first, score }
      const gains = remaining(cell) < closest
      const better = edge === undefined || (gains === edge.gains ? score < edge.score : gains)
      if (better && bordersUnseen(terrain, cell)) edge = { step: first, score, gains }
    }
    for (const next of neighbours(terrain, cell)) {
      const total = cost + next.cost
      const nextKey = pointKey(next.cell.x, next.cell.y, next.cell.z)
      if (total >= (costs.get(nextKey) ?? Number.POSITIVE_INFINITY)) continue
      costs.set(nextKey, total)
      queue.push({ cell: next.cell, cost: total, first: first ?? next.cell })
    }
  }
  const step = (edge ?? nearest)?.step
  return step === undefined ? undefined : cellAt(step.x, step.y, step.z)
}
