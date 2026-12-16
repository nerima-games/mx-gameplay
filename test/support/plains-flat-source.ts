import { BlockAxis, ChunkAxis, RandomSeed, blockIdOf, chunkCoord } from '@nerima-games/mc-kernel'
import { CHUNK_VOLUME, NoiseSeed, blockIndex, surfaceHeightAt, type ChunkSource } from '@nerima-games/mc-worldgen'
import { Effect, Option } from 'effect'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeGeneratedWorld, type GeneratedWorld } from '../../src/domain/in-memory-world.js'
import type { NightBranchWorld } from '../../apps/progression-bot/night-branches.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'

const id = (name: string) => Option.getOrThrow(blockIdOf(name as never)) as unknown as number
export const plainsFlatSource = (seed: number, options?: { readonly logs?: boolean; readonly openCorner?: boolean }): { readonly source: ChunkSource; readonly surface: number } => {
  const surface = surfaceHeightAt(NoiseSeed(seed), BlockAxis(0), BlockAxis(0))
  const source: ChunkSource = (coord) => {
    const blocks = new Uint16Array(CHUNK_VOLUME)
    for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) {
      for (let y = 1; y < surface - 3; y += 1) blocks[blockIndex(x, y, z)] = id('stone')
      for (let y = surface - 3; y < surface; y += 1) blocks[blockIndex(x, y, z)] = id('dirt')
      blocks[blockIndex(x, surface, z)] = id('grass_block')
    }
    if (coord.cx === 0 && coord.cz === 0) {
      if (options?.logs) for (let y = surface + 1; y <= surface + 3; y += 1) blocks[blockIndex(2, y, 2)] = id('oak_log')
      if (options?.openCorner) blocks[blockIndex(1, surface - 2, 1)] = id('air')
    }
    return Effect.succeed({ coord, blocks, biomes: Array.from({ length: 256 }, () => 'plains' as const) } as never)
  }
  return { source, surface }
}
export const openPlainsWorld = (seed: number, options?: { readonly logs?: boolean; readonly openCorner?: boolean; readonly runtimeSeed?: number }): Effect.Effect<NightBranchWorld & { readonly world: GeneratedWorld<MobBehaviour> }, Effect.Error<ReturnType<typeof makeGeneratedWorld>> | Effect.Error<ReturnType<GeneratedWorld<MobBehaviour>["chunkStore"]["load"]>> | Effect.Error<ReturnType<typeof makeHeadlessRuntime>>> => Effect.gen(function* () {
  const { source } = plainsFlatSource(seed, options)
  const world = yield* makeGeneratedWorld<MobBehaviour>({ seed, chunkSource: source })
  for (let x = -3; x <= 2; x += 1) for (let z = -3; z <= 2; z += 1) yield* world.chunkStore.load(chunkCoord(ChunkAxis(x), ChunkAxis(z)))
  const stores = { forDimension: () => world.chunkStore }
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(options?.runtimeSeed ?? seed), stores)
  return { world, runtime, stores, store: world.chunkStore }
})
