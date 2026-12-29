import { ChunkAxis, blockIdOf, chunkCoord } from '@nerima-games/mc-kernel'
import { CHUNK_HEIGHT, CHUNK_SIZE_XZ, NoiseSeed, blockIndex, generatedChunkSource, readBlock } from '@nerima-games/mc-worldgen'
import { Effect, Option } from 'effect'
import { makeGeneratedWorld } from '../../src/domain/in-memory-world.js'

const LIMIT = 157
const start = Number(process.argv[2])
const count = Number(process.argv[3])
if (!Number.isInteger(start) || !Number.isInteger(count) || start < 0 || count < 1 || start + count > 200) throw new Error('invalid seed range')
const logIds = new Set(['oak_log', 'spruce_log', 'jungle_log', 'acacia_log'].map((type) => Option.getOrThrow(blockIdOf(type as 'oak_log' | 'spruce_log' | 'jungle_log' | 'acacia_log'))))

for (let seed = start; seed < start + count; seed += 1) {
  const world = await Effect.runPromise(makeGeneratedWorld({ seed }))
  const position = (await Effect.runPromise(world.player.pose)).feetPosition
  const minX = Math.floor((position.x - LIMIT) / CHUNK_SIZE_XZ)
  const maxX = Math.floor((position.x + LIMIT) / CHUNK_SIZE_XZ)
  const minZ = Math.floor((position.z - LIMIT) / CHUNK_SIZE_XZ)
  const maxZ = Math.floor((position.z + LIMIT) / CHUNK_SIZE_XZ)
  const chunks: Array<{ x: number; z: number; lower: number }> = []
  for (let x = minX; x <= maxX; x += 1) for (let z = minZ; z <= maxZ; z += 1) {
    const dx = Math.max(x * CHUNK_SIZE_XZ + 0.5 - position.x, 0, position.x - ((x + 1) * CHUNK_SIZE_XZ - 0.5))
    const dz = Math.max(z * CHUNK_SIZE_XZ + 0.5 - position.z, 0, position.z - ((z + 1) * CHUNK_SIZE_XZ - 0.5))
    const lower = Math.hypot(dx, dz)
    if (lower <= LIMIT) chunks.push({ x, z, lower })
  }
  chunks.sort((a, b) => a.lower - b.lower)
  const source = generatedChunkSource(NoiseSeed(seed))
  let nearest = Infinity
  let generated = 0
  for (const { x, z, lower } of chunks) {
    if (lower > nearest) break
    const chunk = await Effect.runPromise(source(chunkCoord(ChunkAxis(x), ChunkAxis(z))))
    generated += 1
    for (let lx = 0; lx < CHUNK_SIZE_XZ; lx += 1) for (let lz = 0; lz < CHUNK_SIZE_XZ; lz += 1) {
      const distance = Math.hypot(x * CHUNK_SIZE_XZ + lx + 0.5 - position.x, z * CHUNK_SIZE_XZ + lz + 0.5 - position.z)
      if (distance > LIMIT || distance >= nearest) continue
      for (let y = 0; y < CHUNK_HEIGHT; y += 1) {
        if (logIds.has(readBlock(chunk.blocks, blockIndex(lx, y, lz)))) { nearest = distance; break }
      }
    }
  }
  console.log(JSON.stringify({ seed, spawn: { x: position.x, y: position.y, z: position.z }, threshold: LIMIT, nearestWithinLimit: Number.isFinite(nearest) ? nearest : null, beyondLimit: !Number.isFinite(nearest), chunksGenerated: generated }))
}
