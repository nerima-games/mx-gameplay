import { Effect, Result } from 'effect'
import { blockPosition } from '@nerima-games/mc-kernel'
import * as K from '@nerima-games/mc-kernel'
import { ChunkCapacity } from '@nerima-games/mc-worldgen'
import { makeGeneratedWorld } from '../src/domain/in-memory-world.js'
import { ChunkRadius, loadTerrainAround } from '../src/headless/streaming.js'
await Effect.runPromise(Effect.gen(function* () {
  const w = yield* makeGeneratedWorld<any>({ seed: 206, chunkCapacity: ChunkCapacity(4096) })
  yield* loadTerrainAround(w.chunkStore, { ...(yield* w.player.pose).feetPosition, x: -38, z: -189 } as any, ChunkRadius(1))
  const name = (r: any) => r._tag === 'Block' ? (r.block === 0 ? '.' : (Result.getOrUndefined((K as any).blockTypeOfId(r.block)) ?? r.block)) : r._tag
  for (let y = 89; y >= 81; y -= 1) for (let z = -191; z <= -187; z += 1) {
    const row = []
    for (let x = -40; x <= -36; x += 1) row.push(String(name(yield* (w.chunkStore as any).getBlock(blockPosition(x as any, y as any, z as any)))).padEnd(14))
    console.log(y, z, row.join(''))
  }
}) as any)
