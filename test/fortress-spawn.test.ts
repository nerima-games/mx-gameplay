import { describe, expect, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import { BlockAxis, ChunkAxis, InterpolationFraction, PositionAxis, RandomSeed, SimulationTick, blockIdOf, chunkCoord, position } from '@nerima-games/mc-kernel'
import {
  CHUNK_HEIGHT,
  blockIndex,
  generatedDimensionChunkSource,
  isNearFortressSite,
  makeChunkStore,
  ChunkCapacity,
  type ChunkStoreApi,
} from '@nerima-games/mc-worldgen'
import { EntityKind, EntitySerial, type EntityRoster } from '@nerima-games/mc-sim'
import {
  SPAWNER_INTERVAL_TICKS,
  SpawnerReachBlocks,
  residentFortressSpawners,
  runFortressSpawners,
  searchFortressSpawnCandidates,
} from '../src/domain/entities/fortress-spawn.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'

const NOON = InterpolationFraction(0.5)
const BRICK = Option.getOrThrow(blockIdOf('nether_brick'))
const at = (x: number, y: number, z: number) => position(PositionAxis(x), PositionAxis(y), PositionAxis(z))
const EMPTY_ROSTER: EntityRoster<MobBehaviour> = { entities: [], nextSerial: EntitySerial(0) }

/** One resident chunk holding a flat fortress floor at y=63 and a spawner marker over (8, 8). */
const fortressStore = (options: Readonly<{
  marker?: boolean
  floor?: boolean
  markerY?: number
  ground?: number
  headroom?: number
  light?: ReturnType<ChunkStoreApi['getLight']>
}> = {}): ChunkStoreApi => {
  const blocks = new Uint16Array(CHUNK_HEIGHT * 256)
  if (options.floor !== false) {
    for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) {
      blocks[blockIndex(x, 63, z)] = options.ground ?? BRICK
      blocks[blockIndex(x, 64, z)] = options.headroom ?? 0
    }
  }
  const chunk = {
    coord: { cx: 0, cz: 0 },
    blocks,
    biomes: Array.from({ length: 256 }, () => 'nether_wastes'),
    naturalStructureMarkers: options.marker === false
      ? []
      : [{ kind: 'spawner', entity: 'blaze', structureKind: 'nether-fortress', structureId: 'f', x: 8, y: options.markerY ?? 65, z: 8 }],
  }
  return {
    peek: (coord: { cx: number; cz: number }) => Effect.succeed(coord.cx === 0 && coord.cz === 0 ? chunk : undefined),
    getLight: () => options.light ?? Effect.succeed({ _tag: 'Light', block: 0, sky: 0 }),
  } as unknown as ChunkStoreApi
}

const spawnersInput = (overrides: Partial<Parameters<typeof runFortressSpawners>[1]> = {}) => ({
  roster: EMPTY_ROSTER,
  target: at(8, 64, 2),
  tick: SimulationTick(1000),
  lastRunTick: undefined,
  difficulty: 'normal' as const,
  seed: RandomSeed(1),
  ...overrides,
})

describe('natural spawns in a fortress', () => {
  it.effect('offers a blaze or a wither skeleton on a corridor floor in the spawn band', () => Effect.gen(function* () {
    const kinds = new Set<string>()
    for (let seed = 1; seed <= 40; seed += 1) {
      const found = yield* searchFortressSpawnCandidates(fortressStore(), at(-24, 64, 8), NOON, RandomSeed(seed))
      expect(found.attempts).toHaveLength(1)
      const [attempt] = found.attempts
      kinds.add(String(attempt!.kind))
      expect(attempt!.feetPosition.y).toBe(64)
      expect(attempt!.candidate.distanceToPlayerBlocksXZ).toBeGreaterThanOrEqual(24)
      expect(attempt!.candidate.distanceToPlayerBlocksXZ).toBeLessThanOrEqual(40)
    }
    expect([...kinds].sort()).toEqual(['blaze', 'wither_skeleton'])
  }))

  it.effect('stands a natural spawn at the centre of its block, not the corner', () => Effect.gen(function* () {
    const found = yield* searchFortressSpawnCandidates(fortressStore(), at(-24, 64, 8), NOON, RandomSeed(1))
    const [attempt] = found.attempts
    expect(attempt).toBeDefined()
    expect(attempt!.feetPosition.x - Math.floor(attempt!.feetPosition.x)).toBe(0.5)
    expect(attempt!.feetPosition.z - Math.floor(attempt!.feetPosition.z)).toBe(0.5)
  }))

  it.effect('offers nothing without a marker or without a floor', () => Effect.gen(function* () {
    for (const store of [fortressStore({ marker: false }), fortressStore({ floor: false })]) {
      const found = yield* searchFortressSpawnCandidates(store, at(-24, 64, 8), NOON, RandomSeed(1))
      expect(found.attempts).toEqual([])
    }
  }))

  it.effect('reads the marker a generated Nether chunk carries', () => Effect.gen(function* () {
    const seed = 1
    const store = yield* makeChunkStore(generatedDimensionChunkSource(seed as never, 'nether'), ChunkCapacity(16))
    let checked = 0
    let spawners: ReadonlyArray<Readonly<{ x: number; z: number }>> = []
    for (let cx = -48; cx < 48 && spawners.length === 0; cx += 1) {
      for (let cz = -48; cz < 48 && spawners.length === 0; cz += 1) {
        if (!isNearFortressSite(seed as never, BlockAxis(cx * 16 + 8), BlockAxis(cz * 16 + 8), 8)) continue
        yield* store.load(chunkCoord(ChunkAxis(cx), ChunkAxis(cz)))
        checked += 1
        spawners = yield* residentFortressSpawners(store, at(cx * 16 + 8, 64, cz * 16 + 8), SpawnerReachBlocks(0))
      }
    }
    expect(checked).toBeGreaterThan(0)
    expect(spawners).toHaveLength(1)
  }))
})

describe('fortress spawner', () => {
  it.effect('spawns four blazes around a player within reach', () => Effect.gen(function* () {
    const round = yield* runFortressSpawners(fortressStore(), spawnersInput())
    expect(round.ran).toBe(true)
    expect(round.roster.entities.map(({ kind }) => String(kind))).toEqual(['blaze', 'blaze', 'blaze', 'blaze'])
    expect(new Set(round.roster.entities.map(({ feetPosition }) => `${feetPosition.x},${feetPosition.z}`)).size).toBe(4)
    for (const { feetPosition } of round.roster.entities) {
      expect(Math.abs(feetPosition.x - 8)).toBeLessThanOrEqual(4)
      expect(Math.abs(feetPosition.z - 8)).toBeLessThanOrEqual(4)
    }
  }))

  it.effect('stops at six blazes nearby', () => Effect.gen(function* () {
    const first = yield* runFortressSpawners(fortressStore(), spawnersInput())
    const second = yield* runFortressSpawners(fortressStore(), spawnersInput({ roster: first.roster }))
    const third = yield* runFortressSpawners(fortressStore(), spawnersInput({ roster: second.roster }))
    expect(second.roster.entities).toHaveLength(6)
    expect(third.roster.entities).toHaveLength(6)
  }))

  it.effect('waits out its delay, sleeps out of reach and never runs on peaceful', () => Effect.gen(function* () {
    const asleep = [
      spawnersInput({ lastRunTick: SimulationTick(1000 - SPAWNER_INTERVAL_TICKS + 1) }),
      spawnersInput({ target: at(8, 64, -9) }),
      spawnersInput({ difficulty: 'peaceful' }),
    ]
    for (const input of asleep) {
      const round = yield* runFortressSpawners(fortressStore(), input)
      expect(round.ran).toBe(false)
      expect(round.roster.entities).toEqual([])
    }
    const due = yield* runFortressSpawners(fortressStore(), spawnersInput({ lastRunTick: SimulationTick(1000 - SPAWNER_INTERVAL_TICKS) }))
    expect(due.ran).toBe(true)
  }))

  it.effect('refills blazes while the difficulty population cap is already reached', () => Effect.gen(function* () {
    const crowd = Array.from({ length: 9 }, (_, index) => ({
      id: `z${index}` as never, kind: EntityKind('zombie'), feetPosition: at(100, 64, 100), healthPoints: 20 as never, behaviour: undefined,
    }))
    const round = yield* runFortressSpawners(fortressStore(), spawnersInput({ roster: { entities: crowd, nextSerial: EntitySerial(9) } }))
    expect(round.roster.entities.filter(({ kind }) => kind === EntityKind('blaze'))).toHaveLength(4)
    expect(round.roster.entities).toHaveLength(13)
  }))
})

describe('fortress cells that cannot spawn', () => {
  const search = (options: Parameters<typeof fortressStore>[0]) =>
    searchFortressSpawnCandidates(fortressStore(options), at(-24, 64, 8), NOON, RandomSeed(1))

  it.effect('skips a corridor below the world, without headroom, in bright light or without light', () => Effect.gen(function* () {
    const unlit = Effect.succeed({ _tag: 'ChunkNotLoaded' }) as unknown as ReturnType<ChunkStoreApi['getLight']>
    const bright = Effect.succeed({ _tag: 'Light', block: 15, sky: 0 }) as unknown as ReturnType<ChunkStoreApi['getLight']>
    for (const options of [{ markerY: 1 }, { headroom: BRICK }, { light: unlit }, { light: bright }]) {
      const found = yield* search(options)
      expect(found).toMatchObject({ attempts: [], faults: [], worldFaults: [] })
    }
  }))

  it.effect('reports an unknown ground block and a failed light read', () => Effect.gen(function* () {
    const unknown = yield* search({ ground: 65_535 })
    expect(unknown.attempts).toEqual([])
    expect(unknown.worldFaults.length).toBeGreaterThan(0)
    const failing = yield* search({
      light: Effect.fail({ _tag: 'LightQueueUnderflow' }) as unknown as ReturnType<ChunkStoreApi['getLight']>,
    })
    expect(failing.attempts).toEqual([])
    expect(failing.faults[0]).toMatchObject({ operation: 'ReadLight' })
  }))

  it.effect('fails on an exhausted entity serial', () => Effect.gen(function* () {
    const exhausted = spawnersInput({ roster: { entities: [], nextSerial: EntitySerial(Number.MAX_SAFE_INTEGER) } })
    expect(yield* Effect.flip(runFortressSpawners(fortressStore(), exhausted))).toBeDefined()
  }))
})
