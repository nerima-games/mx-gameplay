import { BlockId, blockTypeOfId, capabilityOfBlockId } from '@nerima-games/mc-kernel'
import { blockIndex, CHUNK_HEIGHT, ChunkCapacity, generatedDimensionChunkSource, makeChunkStore, NoiseSeed } from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'
import { blockPosition, chunkCoord } from '../../test/support/coordinate-fixtures.js'

const probe = Effect.gen(function* () {
  const store = yield* makeChunkStore(generatedDimensionChunkSource(NoiseSeed(1), 'overworld'), ChunkCapacity(1))
  const chunk = yield* store.load(chunkCoord(0, 0))
  const oldId = BlockId(chunk.blocks[blockIndex(0, 77, 1)]!)
  const newId = BlockId(chunk.blocks[blockIndex(0, 76, 1)]!)
  const candidates = []
  search: for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) for (let y = CHUNK_HEIGHT - 1; y >= 0; y--) {
    const id = BlockId(chunk.blocks[blockIndex(x, y, z)]!)
    if (Result.getOrUndefined(blockTypeOfId(id)) !== 'oak_leaves') continue
    const light = yield* store.getLight(blockPosition(x, y, z))
    if (light._tag === 'Light' && light.sky === 15 && Result.getOrUndefined(capabilityOfBlockId(id, 'flammable')) === true) candidates.push({ x, y, z })
    if (candidates.length === 10) break search
  }
  process.stdout.write(`${JSON.stringify({ type: 'weather_fixture', old: Result.getOrUndefined(blockTypeOfId(oldId)), new: Result.getOrUndefined(blockTypeOfId(newId)), candidates: candidates.slice(0, 10) })}\n`)
})

await Effect.runPromise(probe)
