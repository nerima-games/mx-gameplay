import { BlockAxis, blockPosition, blockTypeOfId, resolvedBlockOfId, type BlockPosition, type Position } from '@nerima-games/mc-kernel'
import { CHUNK_HEIGHT, type ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'

type Point = Readonly<{ x: number; y: number; z: number }>
type Kind = 'open' | 'solid' | 'water' | 'hazard' | 'unloaded'
const directions = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const
const rises = [1, 0, -1, -2, -3] as const
const key = (x: number, y: number, z: number) => `${x},${y},${z}`
const candidate: ReadonlyArray<Point> = [
  { x: -5, y: 80, z: -9 }, { x: -4, y: 80, z: -9 }, { x: -3, y: 80, z: -9 },
  { x: -3, y: 81, z: -8 }, { x: -3, y: 81, z: -7 }, { x: -3, y: 81, z: -6 },
  { x: -4, y: 82, z: -6 }, { x: -4, y: 83, z: -7 }, { x: -5, y: 83, z: -7 },
  { x: -6, y: 83, z: -7 }, { x: -6, y: 83, z: -6 }, { x: -6, y: 84, z: -5 },
  { x: -5, y: 85, z: -5 }, { x: -5, y: 84, z: -4 }, { x: -4, y: 84, z: -4 },
  { x: -3, y: 84, z: -4 },
]

export const trueRoute = (getBlock: ChunkStoreApi['getBlock'], from: BlockPosition, destination: Position, tick: number) => Effect.gen(function* () {
  const gx = Math.floor(destination.x), gz = Math.floor(destination.z)
  const lowX = Math.min(from.x, gx) - 16, highX = Math.max(from.x, gx) + 16
  const lowZ = Math.min(from.z, gz) - 16, highZ = Math.max(from.z, gz) + 16
  const lowY = Math.max(0, from.y - 12), highY = Math.min(CHUNK_HEIGHT - 1, from.y + 20)
  const blocks = new Map<string, Kind>()
  for (let x = lowX; x <= highX; x++) for (let z = lowZ; z <= highZ; z++) for (let y = lowY; y <= highY; y++) {
    const reading = yield* getBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)))
    let kind: Kind = 'unloaded'
    if (reading._tag === 'Block') {
      const props = Result.getOrUndefined(resolvedBlockOfId(reading.block))?.properties
      const type = Result.getOrUndefined(blockTypeOfId(reading.block))
      kind = props?.fluid === 'water' ? 'water' : props?.fluid === 'lava' || type === 'fire' ? 'hazard' : props?.collisionShape === 'none' || reading.block === 0 ? 'open' : 'solid'
    }
    blocks.set(key(x, y, z), kind)
  }
  const at = (x: number, y: number, z: number): Kind => blocks.get(key(x, y, z)) ?? 'unloaded'
  const standable = (x: number, y: number, z: number): 'land' | 'water' | undefined => {
    const feet = at(x, y, z), head = at(x, y + 1, z)
    const land = feet === 'open' && head === 'open' && at(x, y - 1, z) === 'solid'
    if (!land && (feet !== 'water' || head === 'solid' || head === 'unloaded')) return undefined
    for (const [dx, dz] of [[0, 0], ...directions] as const) for (const dy of [-1, 0, 1]) if (at(x + dx, y + dy, z + dz) === 'hazard') return undefined
    return land ? 'land' : 'water'
  }
  const neighbours = ({ x, y, z }: Point): Array<Point> => directions.flatMap(([dx, dz]) => {
    const nx = x + dx, nz = z + dz
    for (const rise of rises) {
      const ny = y + rise
      if (standable(nx, ny, nz) === undefined) continue
      if (rise > 0 && at(x, y + 2, z) !== 'open') continue
      if (rise < 0 && Array.from({ length: y - ny }, (_, i) => ny + 2 + i).some((yy) => at(nx, yy, nz) !== 'open')) return []
      return [{ x: nx, y: ny, z: nz }]
    }
    return []
  })
  const points: Array<Point> = [from], parents = new Map<string, string | undefined>([[key(from.x, from.y, from.z), undefined]])
  let edge = false, found: Point | undefined
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!
    if (p.x === gx && p.z === gz) { found = p; break }
    if (p.x <= lowX + 1 || p.x >= highX - 1 || p.z <= lowZ + 1 || p.z >= highZ - 1 || p.y <= lowY + 3 || p.y >= highY - 2) edge = true
    for (const next of neighbours(p)) {
      const id = key(next.x, next.y, next.z)
      if (!parents.has(id)) { parents.set(id, key(p.x, p.y, p.z)); points.push(next) }
    }
  }
  const path: Array<string> = []
  for (let id = found === undefined ? undefined : key(found.x, found.y, found.z); id !== undefined; id = parents.get(id)) path.push(id)
  const candidateChecks = tick !== 437 ? undefined : candidate.slice(1).map((point, i) => {
    const source = candidate[i]!
    return { from: source, to: point, sourceFooting: standable(source.x, source.y, source.z), pass: standable(source.x, source.y, source.z) !== undefined && neighbours(source).some((n) => n.x === point.x && n.y === point.y && n.z === point.z) }
  })
  return { type: 'trace_truth', tick, from, destination, bounds: { lowX, highX, lowY, highY, lowZ, highZ }, visited: points.length, edge, unloaded: [...blocks.values()].filter((kind) => kind === 'unloaded').length, path: path.reverse(), candidateChecks }
})
