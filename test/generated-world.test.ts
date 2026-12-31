import { describe, expect, it } from '@effect/vitest'
import { InventoryService, craftGrid } from '@nerima-games/mc-sim'
import {
  BLOCK,
  CHUNK_HEIGHT,
  CHUNK_SIZE_XZ,
  ChunkCapacity,
  NoiseSeed,
  SEA_LEVEL,
  blockIndex,
  readBlock,
  surfaceHeightAt,
  type ChunkSource,
} from '@nerima-games/mc-worldgen'
import { emptyBlocks } from '@nerima-games/mc-worldgen/testing'
import { Effect, Option, Result } from 'effect'
import { BlockAxis, BlockId, blockIdOf, capabilityOfBlockId, propertyOfBlockId } from '@nerima-games/mc-kernel'
import { blockPosition, chunkCoord } from './support/coordinate-fixtures'
import { makeGeneratedWorld, solidityFromStore, type GeneratedWorld } from '../src/domain/in-memory-world'
import type { MobBehaviour } from '../src/domain/entities/mob-frame'

const SEED = NoiseSeed(424242)
const GLASS = Option.getOrThrow(blockIdOf('glass'))

const blockAt = (world: GeneratedWorld<MobBehaviour>, x: number, y: number, z: number) =>
  Effect.gen(function* () {
    yield* world.chunkStore.load(chunkCoord(Math.floor(x / CHUNK_SIZE_XZ), Math.floor(z / CHUNK_SIZE_XZ)))
    const reading = yield* world.chunkStore.getBlock(blockPosition(x, y, z))
    if (reading._tag !== 'Block') throw new Error(`expected a block at ${x},${y},${z}`)
    return reading.block
  })

const expectSolidSpawnSurface = (block: BlockId) => {
  expect(Result.getOrThrow(capabilityOfBlockId(block, 'validSpawnSurface'))).toBe(true)
  expect(Result.getOrThrow(capabilityOfBlockId(block, 'passable'))).toBe(false)
}

const expectDryPassable = (block: BlockId) => {
  expect(Result.getOrThrow(capabilityOfBlockId(block, 'passable'))).toBe(true)
  expect(Result.getOrThrow(propertyOfBlockId(block, 'fluid'))).toBe('none')
}

describe('generated world composition', () => {
  it.effect('evicts the oldest chunk when the configured capacity is reached', () =>
    Effect.gen(function* () {
      const chunkSource: ChunkSource = (coord) => Effect.succeed({ coord, blocks: emptyBlocks(), biomes: [] })
      const world = yield* makeGeneratedWorld<MobBehaviour>({
        chunkSource,
        chunkCapacity: ChunkCapacity(2),
        spawnX: 0.5,
        spawnZ: 0.5,
      })
      for (let x = 0; x < 3; x++) yield* world.chunkStore.load(chunkCoord(x, 0))
      expect(yield* world.chunkStore.isLoaded(chunkCoord(0, 0))).toBe(false)
      expect(yield* world.chunkStore.isLoaded(chunkCoord(1, 0))).toBe(true)
      expect(yield* world.chunkStore.isLoaded(chunkCoord(2, 0))).toBe(true)
    }),
  )

  it.effect('defaults to a capacity of 256 chunks', () =>
    Effect.gen(function* () {
      const chunkSource: ChunkSource = (coord) => Effect.succeed({ coord, blocks: emptyBlocks(), biomes: [] })
      const world = yield* makeGeneratedWorld<MobBehaviour>({ chunkSource, spawnX: 0.5, spawnZ: 0.5 })
      for (let x = 0; x < 256; x++) yield* world.chunkStore.load(chunkCoord(x, 0))
      expect(yield* world.chunkStore.isLoaded(chunkCoord(0, 0))).toBe(true)
      yield* world.chunkStore.load(chunkCoord(256, 0))
      expect(yield* world.chunkStore.isLoaded(chunkCoord(0, 0))).toBe(false)
      expect(yield* world.chunkStore.isLoaded(chunkCoord(256, 0))).toBe(true)
    }),
  )

  it.effect('uses generated chunks by default and shares writes and dirty notifications', () =>
    Effect.gen(function* () {
      const world = yield* makeGeneratedWorld<MobBehaviour>({ seed: SEED, spawnX: 0.5, spawnZ: 0.5 })
      const dirty = yield* world.chunkStore.subscribeDirty
      const surfaceY = surfaceHeightAt(SEED, BlockAxis(0), BlockAxis(0))

      expect((yield* world.player.pose).feetPosition).toStrictEqual({ x: 0.5, y: surfaceY + 1, z: 0.5 })

      yield* world.chunkStore.load(chunkCoord(0, 0))
      expect((yield* dirty.drain).changed).toStrictEqual([{
        cx: 0,
        cz: 0,
        min: [0, 0, 0],
        max: [16, 256, 16],
      }])
      expect(yield* world.chunkStore.getBlock(blockPosition(0, surfaceY, 0))).toMatchObject({ _tag: 'Block' })

      const write = yield* world.chunkStore.setBlock(blockPosition(0, surfaceY, 0), BlockId(0))
      expect(write._tag).toBe('Written')
      expect(yield* world.chunkStore.getBlock(blockPosition(0, surfaceY, 0))).toStrictEqual({
        _tag: 'Block',
        block: 0,
      })
      expect((yield* dirty.drain).changed).toStrictEqual([{
        cx: 0,
        cz: 0,
        min: [0, Number(surfaceY), 0],
        max: [1, Number(surfaceY) + 1, 1],
      }])
    }),
  )

  it.effect('generates gravel in the stone far below the surface', () =>
    Effect.gen(function* () {
      const world = yield* makeGeneratedWorld<MobBehaviour>({ seed: 206 })
      const coord = chunkCoord(0, 0)
      yield* world.chunkStore.load(coord)
      const chunk = (yield* world.chunkStore.snapshot(coord))!
      let gravel = 0
      for (let x = 0; x < CHUNK_SIZE_XZ; x += 1) {
        for (let z = 0; z < CHUNK_SIZE_XZ; z += 1) {
          const deep = surfaceHeightAt(NoiseSeed(206), BlockAxis(x), BlockAxis(z)) - 16
          for (let y = 1; y < deep; y += 1) if (readBlock(chunk.blocks, blockIndex(x, y, z)) === BLOCK.GRAVEL) gravel += 1
        }
      }
      expect(gravel).toBeGreaterThan(0)
    }),
  )

  it.effect('uses an injected chunk source instead of generated terrain', () =>
    Effect.gen(function* () {
      const loaded: Array<{ readonly cx: number; readonly cz: number }> = []
      const chunkSource: ChunkSource = (coord) =>
        Effect.sync(() => {
          loaded.push({ cx: coord.cx, cz: coord.cz })
          return {
            coord,
            blocks: emptyBlocks(),
            biomes: Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, () => 'PLAINS' as const),
          }
        })
      const world = yield* makeGeneratedWorld<MobBehaviour>({ seed: SEED, chunkSource, spawnX: 0.5, spawnZ: 0.5 })

      yield* world.chunkStore.load(chunkCoord(0, 0))

      expect(loaded).toStrictEqual([{ cx: 0, cz: 0 }])
      expect(yield* world.chunkStore.getBlock(blockPosition(0, 0, 0))).toStrictEqual({
        _tag: 'Block',
        block: 0,
      })
    }),
  )

  it.effect('uses kernel passability for generated block collision', () =>
    Effect.gen(function* () {
      const world = yield* makeGeneratedWorld<MobBehaviour>({
        seed: NoiseSeed(424242),
        spawnX: 0.5,
        spawnZ: 0.5,
      })
      yield* world.chunkStore.load(chunkCoord(0, 0))
      const isSolid = solidityFromStore(world.chunkStore)

      expect(Result.getOrThrow(isSolid({ x: 0, y: 59, z: 0 }))).toBe(false) // water
      expect(Result.getOrThrow(isSolid({ x: 0, y: 53, z: 0 }))).toBe(true) // sand
    }),
  )

  it.effect('defaults to seed 8675309 when none is provided', () =>
    Effect.gen(function* () {
      const world = yield* makeGeneratedWorld<MobBehaviour>({ spawnX: 0.5, spawnZ: 0.5 })
      const defaultSurfaceY = surfaceHeightAt(NoiseSeed(8675309), BlockAxis(0), BlockAxis(0))

      expect((yield* world.player.pose).feetPosition).toStrictEqual({
        x: 0.5,
        y: defaultSurfaceY + 1,
        z: 0.5,
      })
    }),
  )

  it.effect('treats an unloaded chunk as solid, not as air', () =>
    Effect.gen(function* () {
      const world = yield* makeGeneratedWorld<MobBehaviour>({ seed: SEED, spawnX: 0.5, spawnZ: 0.5 })
      const isSolid = solidityFromStore(world.chunkStore)

      // Chunk (0,0) is never loaded in this test, so the read is ChunkNotLoaded.
      expect(Result.getOrThrow(isSolid({ x: 0, y: 64, z: 0 }))).toBe(true)
    }),
  )

  it.effect('treats a position outside the build height as solid', () =>
    Effect.gen(function* () {
      const world = yield* makeGeneratedWorld<MobBehaviour>({ seed: SEED, spawnX: 0.5, spawnZ: 0.5 })
      yield* world.chunkStore.load(chunkCoord(0, 0))
      const isSolid = solidityFromStore(world.chunkStore)

      expect(Result.getOrThrow(isSolid({ x: 0, y: -1, z: 0 }))).toBe(true) // below bedrock
      expect(Result.getOrThrow(isSolid({ x: 0, y: CHUNK_HEIGHT, z: 0 }))).toBe(true) // above the build limit
    }),
  )

  it.effect('adapts peek, snapshot, isLoaded, neighbours, unload and getLight, coordinate-branded', () =>
    Effect.gen(function* () {
      // The other tests in this file only exercise `load`, `getBlock` and
      // `setBlock` on the generated store — this is the one that reaches every
      // other member of the real `ChunkStoreApi`. The adapter keeps the typed
      // load/unload failures unchanged.
      const world = yield* makeGeneratedWorld<MobBehaviour>({ seed: SEED, spawnX: 0.5, spawnZ: 0.5 })
      const coord = chunkCoord(0, 0)
      const eastCoord = chunkCoord(1, 0)

      expect(yield* world.chunkStore.isLoaded(coord)).toBe(false)
      expect(yield* world.chunkStore.peek(coord)).toBeUndefined()
      expect(yield* world.chunkStore.snapshot(coord)).toBeUndefined()

      yield* world.chunkStore.load(coord)
      yield* world.chunkStore.load(eastCoord)

      expect(yield* world.chunkStore.isLoaded(coord)).toBe(true)
      const peeked = yield* world.chunkStore.peek(coord)
      expect(peeked?.coord).toStrictEqual(coord)
      const snapshotted = yield* world.chunkStore.snapshot(coord)
      expect(snapshotted?.coord).toStrictEqual(coord)

      const neighbours = yield* world.chunkStore.neighbours(coord)
      expect(neighbours.xPos?.coord).toStrictEqual(eastCoord)
      expect(neighbours.xNeg).toBeUndefined()

      const light = yield* world.chunkStore.getLight(blockPosition(0, 100, 0))
      expect(light._tag).toBe('Light')
      const unloadedLight = yield* world.chunkStore.getLight(blockPosition(500, 100, 500))
      expect(unloadedLight).toStrictEqual({ _tag: 'ChunkNotLoaded' })

      expect(yield* world.chunkStore.unload(coord)).toBe(true)
      expect(yield* world.chunkStore.isLoaded(coord)).toBe(false)
    }),
  )

  it.effect('shares recipe-enabled inventory between the world handle and layer', () =>
    Effect.gen(function* () {
      const world = yield* makeGeneratedWorld<MobBehaviour>({ seed: SEED, spawnX: 0.5, spawnZ: 0.5 })
      const inventoryFromLayer = yield* InventoryService.pipe(Effect.provide(world.layer))
      const grid = Result.getOrThrow(craftGrid(1, 1, ['oak_log']))

      expect(inventoryFromLayer).toBe(world.inventory)
      yield* world.inventory.add('oak_log', 1)
      expect((yield* inventoryFromLayer.previewCraft(grid))._tag).toBe('Match')
      expect((yield* inventoryFromLayer.craft(grid))._tag).toBe('Crafted')
      expect(yield* world.inventory.countOf('oak_log')).toBe(0)
      expect(yield* world.inventory.countOf('oak_planks')).toBe(4)
    }),
  )

  it.effect('moves the default spawn from an underwater origin to a land column', () =>
    Effect.gen(function* () {
      for (const seed of [7, 110, 236]) {
        const world = yield* makeGeneratedWorld<MobBehaviour>({ seed })
        const pose = (yield* world.player.pose).feetPosition
        const originY = surfaceHeightAt(NoiseSeed(seed), BlockAxis(0), BlockAxis(0)) + 1

        expect(yield* blockAt(world, 0, originY, 0)).toBe(BLOCK.WATER)

        const x = Math.floor(pose.x)
        const y = Math.floor(pose.y)
        const z = Math.floor(pose.z)
        expect(pose).toMatchObject({ x: x + 0.5, z: z + 0.5 })
        expect(y - 1).toBeGreaterThanOrEqual(SEA_LEVEL)
        expectSolidSpawnSurface(BlockId(yield* blockAt(world, x, y - 1, z)))
        expectDryPassable(BlockId(yield* blockAt(world, x, y, z)))
        expectDryPassable(BlockId(yield* blockAt(world, x, y + 1, z)))
      }
    }),
  )

  for (const seed of [38, 283, 317, 355, 636, 687, 728]) {
    it.effect(`finds dry land for seed ${seed}`, () =>
      Effect.gen(function* () {
        const world = yield* makeGeneratedWorld<MobBehaviour>({ seed })
        const pose = (yield* world.player.pose).feetPosition
        const x = Math.floor(pose.x)
        const y = Math.floor(pose.y)
        const z = Math.floor(pose.z)
        expectSolidSpawnSurface(BlockId(yield* blockAt(world, x, y - 1, z)))
        expectDryPassable(BlockId(yield* blockAt(world, x, y, z)))
        expectDryPassable(BlockId(yield* blockAt(world, x, y + 1, z)))
      }),
    )
  }

  it.effect('leaves the spawn at the origin column when that column is already land', () =>
    Effect.gen(function* () {
      const seed = 206
      const world = yield* makeGeneratedWorld<MobBehaviour>({ seed })
      const surfaceY = surfaceHeightAt(NoiseSeed(seed), BlockAxis(0), BlockAxis(0))

      expect((yield* world.player.pose).feetPosition).toStrictEqual({
        x: 0.5,
        y: surfaceY + 1,
        z: 0.5,
      })
      expectSolidSpawnSurface(BlockId(yield* blockAt(world, 0, surfaceY, 0)))
      expect(yield* blockAt(world, 0, surfaceY + 1, 0)).toBe(BLOCK.AIR)
      expect(yield* blockAt(world, 0, surfaceY + 2, 0)).toBe(BLOCK.AIR)
    }),
  )

  it.effect('leaves the spawn at the origin column when grass or a flower grows there', () =>
    Effect.gen(function* () {
      for (const seed of [75, 262]) {
        const world = yield* makeGeneratedWorld<MobBehaviour>({ seed })
        const surfaceY = surfaceHeightAt(NoiseSeed(seed), BlockAxis(0), BlockAxis(0))

        expect((yield* world.player.pose).feetPosition).toStrictEqual({
          x: 0.5,
          y: surfaceY + 1,
          z: 0.5,
        })
        expectSolidSpawnSurface(BlockId(yield* blockAt(world, 0, surfaceY, 0)))
        expectDryPassable(BlockId(yield* blockAt(world, 0, surfaceY + 1, 0)))
        expectDryPassable(BlockId(yield* blockAt(world, 0, surfaceY + 2, 0)))
      }
    }),
  )

  it.effect('keeps explicit spawn coordinates even when the origin column is underwater', () =>
    Effect.gen(function* () {
      const seed = 7
      const world = yield* makeGeneratedWorld<MobBehaviour>({ seed, spawnX: 0.5, spawnZ: 0.5 })
      const surfaceY = surfaceHeightAt(NoiseSeed(seed), BlockAxis(0), BlockAxis(0))

      expect((yield* world.player.pose).feetPosition).toStrictEqual({
        x: 0.5,
        y: surfaceY + 1,
        z: 0.5,
      })
      expect(yield* blockAt(world, 0, surfaceY + 1, 0)).toBe(BLOCK.WATER)
    }),
  )

  it.effect('finds the same land column for the same seed', () =>
    Effect.gen(function* () {
      const first = yield* makeGeneratedWorld<MobBehaviour>({ seed: 7 })
      const second = yield* makeGeneratedWorld<MobBehaviour>({ seed: 7 })

      expect((yield* first.player.pose).feetPosition).toStrictEqual(
        (yield* second.player.pose).feetPosition,
      )
    }),
  )

  it.effect('falls back to the water surface when the bounded search finds no land', () =>
    Effect.gen(function* () {
      const seed = NoiseSeed(7)
      const blocks = emptyBlocks()
      for (let x = 0; x < CHUNK_SIZE_XZ; x++) {
        for (let z = 0; z < CHUNK_SIZE_XZ; z++) {
          blocks[blockIndex(x, SEA_LEVEL, z)] = BLOCK.WATER
          blocks[blockIndex(x, SEA_LEVEL + 1, z)] = BLOCK.WATER
        }
      }
      const chunkSource: ChunkSource = (coord) =>
        Effect.succeed({ coord, blocks, biomes: [] })
      const world = yield* makeGeneratedWorld<MobBehaviour>({ seed, chunkSource })

      expect((yield* world.player.pose).feetPosition).toStrictEqual({
        x: 0.5,
        y: SEA_LEVEL + 2,
        z: 0.5,
      })
    }),
  )

  it.effect('keeps the legacy spawn when the source contains only air', () =>
    Effect.gen(function* () {
      const blocks = emptyBlocks()
      const chunkSource: ChunkSource = (coord) => Effect.succeed({ coord, blocks, biomes: [] })
      const world = yield* makeGeneratedWorld<MobBehaviour>({ seed: 7, chunkSource })

      expect((yield* world.player.pose).feetPosition).toStrictEqual({
        x: 0.5,
        y: surfaceHeightAt(NoiseSeed(7), BlockAxis(0), BlockAxis(0)) + 1,
        z: 0.5,
      })
    }),
  )

  for (const { name, seed, blocksAt, expectedY } of [
    { name: 'stone below sea level', seed: 7, blocksAt: [[62, BLOCK.STONE]], expectedY: 63 },
    { name: 'high glass floor', seed: 206, blocksAt: [[81, GLASS]], expectedY: 82 },
    { name: 'water below sea level', seed: 7, blocksAt: [[61, BLOCK.WATER]], expectedY: 62 },
    { name: 'water at the build ceiling above a safe glass floor', seed: 206, blocksAt: [[81, GLASS], [CHUNK_HEIGHT - 1, BLOCK.WATER]], expectedY: 82 },
  ] as const) {
    it.effect(`preserves the fallback for ${name}`, () =>
      Effect.gen(function* () {
        const blocks = emptyBlocks()
        for (const [y, block] of blocksAt) blocks[blockIndex(0, y, 0)] = block
        const chunkSource: ChunkSource = (coord) => Effect.succeed({ coord, blocks, biomes: [] })
        const world = yield* makeGeneratedWorld<MobBehaviour>({ seed, chunkSource })
        expect((yield* world.player.pose).feetPosition).toStrictEqual({ x: 0.5, y: expectedY, z: 0.5 })
      }),
    )
  }

  it.effect('accepts a dry passable head above the water surface', () =>
    Effect.gen(function* () {
      const blocks = emptyBlocks()
      const dandelion = Option.getOrThrow(blockIdOf('dandelion'))
      for (let x = 0; x < CHUNK_SIZE_XZ; x++) {
        for (let z = 0; z < CHUNK_SIZE_XZ; z++) {
          blocks[blockIndex(x, 61, z)] = BLOCK.WATER
          blocks[blockIndex(x, 63, z)] = dandelion
          for (let y = 64; y < CHUNK_HEIGHT; y++) blocks[blockIndex(x, y, z)] = BLOCK.STONE
        }
      }
      const chunkSource: ChunkSource = (coord) => Effect.succeed({ coord, blocks, biomes: [] })
      const world = yield* makeGeneratedWorld<MobBehaviour>({ seed: 7, chunkSource })
      expect((yield* world.player.pose).feetPosition).toStrictEqual({ x: 0.5, y: 62, z: 0.5 })
    }),
  )

  it.effect('keeps the legacy spawn when ceiling water leaves no room above it', () =>
    Effect.gen(function* () {
      const blocks = emptyBlocks()
      blocks[blockIndex(0, CHUNK_HEIGHT - 1, 0)] = BLOCK.WATER
      const chunkSource: ChunkSource = (coord) => Effect.succeed({ coord, blocks, biomes: [] })
      const world = yield* makeGeneratedWorld<MobBehaviour>({ seed: 7, chunkSource })
      expect((yield* world.player.pose).feetPosition).toStrictEqual({ x: 0.5, y: 63, z: 0.5 })
    }),
  )

  it.effect('skips a water surface candidate with a blocked head', () =>
    Effect.gen(function* () {
      const blocks = emptyBlocks()
      blocks[blockIndex(0, 61, 0)] = BLOCK.WATER
      blocks[blockIndex(0, 63, 0)] = GLASS
      const chunkSource: ChunkSource = (coord) => Effect.succeed({ coord, blocks, biomes: [] })
      const world = yield* makeGeneratedWorld<MobBehaviour>({ seed: 7, chunkSource })
      expect((yield* world.player.pose).feetPosition).toStrictEqual({ x: 0.5, y: 64, z: 0.5 })
    }),
  )

  it.effect('skips columns whose feet or head cells are blocked while searching', () =>
    Effect.gen(function* () {
      const blocksAt = new Map<string, ReadonlyArray<readonly [number, number, number, BlockId]>>([
        ['0,0', [[0, 64, 0, BLOCK.STONE], [0, 65, 0, BLOCK.LEAVES]]],
        ['-1,0', [[15, 64, 0, BLOCK.STONE], [15, 66, 0, BLOCK.LEAVES]]],
        ['0,-1', [[0, 64, 15, BLOCK.STONE]]],
      ])
      const chunkSource: ChunkSource = (coord) =>
        Effect.sync(() => {
          const blocks = emptyBlocks()
          for (const [x, y, z, block] of blocksAt.get(`${coord.cx},${coord.cz}`) ?? []) {
            blocks[blockIndex(x, y, z)] = block
          }
          return { coord, blocks, biomes: [] }
        })
      const world = yield* makeGeneratedWorld<MobBehaviour>({ seed: 7, chunkSource })

      expect((yield* world.player.pose).feetPosition).toStrictEqual({ x: 0.5, y: 65, z: -0.5 })
    }),
  )

  it.effect('searches when dimension is explicitly overworld and keeps a supplied inventory', () =>
    Effect.gen(function* () {
      const world = yield* makeGeneratedWorld<MobBehaviour>({
        seed: 206,
        dimension: 'overworld',
        inventory: [],
      })

      expect((yield* world.player.pose).feetPosition).toStrictEqual({ x: 0.5, y: 82, z: 0.5 })
      expect(yield* world.inventory.countOf('oak_log')).toBe(0)
    }),
  )

  it.effect('keeps the legacy spawn in non-overworld dimensions', () =>
    Effect.gen(function* () {
      const seed = 7
      const world = yield* makeGeneratedWorld<MobBehaviour>({ seed, dimension: 'nether' })
      const surfaceY = surfaceHeightAt(NoiseSeed(seed), BlockAxis(0), BlockAxis(0))

      expect((yield* world.player.pose).feetPosition).toStrictEqual({
        x: 0.5,
        y: surfaceY + 1,
        z: 0.5,
      })
    }),
  )
})
