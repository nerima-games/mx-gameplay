/**
 * Choose the next cell to stand on from the blocks that have been seen.
 *
 * A cell is the block the player's feet are in. Blocks that were never seen are
 * taken to be empty, so only a seen floor or seen water makes a cell standable.
 */
import { BlockAxis, blockPosition, blockTypeOfId, resolvedBlockOfId, type BlockId, type Position } from '@nerima-games/mc-kernel'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'
import { EYE_LEVEL_OFFSET } from '../domain/in-memory-player.js'

export type Cell = Readonly<{ x: number; y: number; z: number }>
export type KnownBlocks = ReadonlyMap<string, BlockId>

export const cellKey = ({ x, y, z }: Cell): string => `${x},${y},${z}`

const DIRECTIONS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const
/** Climb one block, stay level, or drop up to three, which never hurts. Highest first. */
const RISES = [1, 0, -1, -2, -3] as const
/** Swimming covers about a twelfth of the distance walking does. */
const WATER_COST = 12
/** Added per earlier visit, so a dead end stops looking closer than the way around it. */
const VISIT_COST = 4

/** The same range and occlusion as the autopilot's observation. */
const SIGHT_RANGE = 5
/** Just inside the top of a block, so the point still belongs to it. */
const TOP_FACE = 0.999

/**
 * The blocks within sight whose centre or top face the eyes can reach. The top face
 * counts because a floor is walked on from above: its centre is hidden by the nearer
 * floor on flat ground and is out of range three blocks down.
 */
export const seeFooting = (getBlock: ChunkStoreApi['getBlock'], feet: Position): Effect.Effect<KnownBlocks> => Effect.gen(function* () {
  const eye = { x: feet.x, y: feet.y + EYE_LEVEL_OFFSET, z: feet.z }
  const cache = new Map<string, Effect.Success<ReturnType<ChunkStoreApi['getBlock']>>>()
  const read = (cell: Cell) => Effect.gen(function* () {
    const key = cellKey(cell)
    const found = cache.get(key)
    if (found !== undefined) return found
    const reading = yield* getBlock(blockPosition(BlockAxis(cell.x), BlockAxis(cell.y), BlockAxis(cell.z)))
    cache.set(key, reading)
    return reading
  })
  const reaches = (cell: Cell, height: number) => Effect.gen(function* () {
    const dx = cell.x + 0.5 - eye.x, dy = cell.y + height - eye.y, dz = cell.z + 0.5 - eye.z
    const distance = Math.hypot(dx, dy, dz)
    if (distance > SIGHT_RANGE) return false
    const steps = Math.ceil(distance * 8)
    for (let step = 1; step < steps; step += 1) {
      const t = step / steps
      const sample = { x: Math.floor(eye.x + dx * t), y: Math.floor(eye.y + dy * t), z: Math.floor(eye.z + dz * t) }
      if (sample.x === cell.x && sample.y === cell.y && sample.z === cell.z) break
      const reading = yield* read(sample)
      if (reading._tag !== 'Block' || reading.block !== 0) return false
    }
    return true
  })
  const seen = new Map<string, BlockId>()
  for (let x = Math.floor(eye.x) - SIGHT_RANGE; x <= Math.floor(eye.x) + SIGHT_RANGE; x += 1) {
    for (let y = Math.floor(eye.y) - SIGHT_RANGE; y <= Math.floor(eye.y) + SIGHT_RANGE; y += 1) {
      for (let z = Math.floor(eye.z) - SIGHT_RANGE; z <= Math.floor(eye.z) + SIGHT_RANGE; z += 1) {
        const cell = { x, y, z }
        const reading = yield* read(cell)
        if (reading._tag === 'Block' && reading.block !== 0 && ((yield* reaches(cell, TOP_FACE)) || (yield* reaches(cell, 0.5)))) seen.set(cellKey(cell), reading.block)
      }
    }
  }
  // Lean over each edge: the floor straight below a neighbour is hidden from the middle of this cell.
  const x = Math.floor(feet.x), y = Math.floor(feet.y), z = Math.floor(feet.z)
  for (const [dx, dz] of DIRECTIONS) {
    for (let below = 0; below <= 1 - Math.min(...RISES); below += 1) {
      const cell = { x: x + dx, y: y - below, z: z + dz }
      const reading = yield* read(cell)
      if (reading._tag !== 'Block') break
      if (reading.block !== 0) {
        seen.set(cellKey(cell), reading.block)
        break
      }
    }
  }
  return seen
})

type Kind = 'open' | 'solid' | 'water' | 'hazard'

const kindOf = (block: BlockId | undefined): Kind => {
  if (block === undefined) return 'open'
  const properties = Result.getOrUndefined(resolvedBlockOfId(block))?.properties
  if (properties === undefined) return 'open'
  if (properties.fluid === 'water') return 'water'
  if (properties.fluid === 'lava' || Result.getOrUndefined(blockTypeOfId(block)) === 'fire') return 'hazard'
  return properties.collisionShape === 'none' ? 'open' : 'solid'
}

const standable = (known: KnownBlocks, { x, y, z }: Cell): 'land' | 'water' | undefined => {
  const at = (dx: number, dy: number, dz: number) => kindOf(known.get(cellKey({ x: x + dx, y: y + dy, z: z + dz })))
  for (const [dx, dz] of [[0, 0], ...DIRECTIONS] as const) {
    for (const dy of [-1, 0, 1]) if (at(dx, dy, dz) === 'hazard') return undefined
  }
  const feet = at(0, 0, 0), head = at(0, 1, 0)
  if (feet === 'water') return head === 'solid' ? undefined : 'water'
  return feet === 'open' && head === 'open' && at(0, -1, 0) === 'solid' ? 'land' : undefined
}

const neighbours = (known: KnownBlocks, from: Cell): ReadonlyArray<Readonly<{ cell: Cell; cost: number }>> => {
  const open = (x: number, y: number, z: number) => kindOf(known.get(cellKey({ x, y, z }))) === 'open'
  return DIRECTIONS.flatMap(([dx, dz]) => {
    const x = from.x + dx, z = from.z + dz
    for (const rise of RISES) {
      const cell = { x, y: from.y + rise, z }
      const footing = standable(known, cell)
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

/**
 * The first step of the path, over seen cells, to the cell that looks closest to the destination.
 * Returns undefined when no neighbouring cell can be stood on.
 */
export const nextStep = (
  known: KnownBlocks,
  from: Cell,
  destination: Readonly<{ x: number; z: number }>,
  visits: ReadonlyMap<string, number>,
): Cell | undefined => {
  const costs = new Map<string, number>([[cellKey(from), 0]])
  const queue: Array<Readonly<{ cell: Cell; cost: number; first: Cell | undefined }>> = [{ cell: from, cost: 0, first: undefined }]
  let best: Readonly<{ step: Cell; score: number }> | undefined
  while (queue.length > 0) {
    queue.sort((a, b) => b.cost - a.cost)
    const { cell, cost, first } = queue.pop()!
    if (cost > costs.get(cellKey(cell))!) continue
    if (first !== undefined) {
      const score = cost + Math.hypot(destination.x - (cell.x + 0.5), destination.z - (cell.z + 0.5)) + VISIT_COST * (visits.get(cellKey(cell)) ?? 0)
      if (best === undefined || score < best.score) best = { step: first, score }
    }
    for (const next of neighbours(known, cell)) {
      const total = cost + next.cost
      if (total >= (costs.get(cellKey(next.cell)) ?? Number.POSITIVE_INFINITY)) continue
      costs.set(cellKey(next.cell), total)
      queue.push({ cell: next.cell, cost: total, first: first ?? next.cell })
    }
  }
  return best?.step
}
