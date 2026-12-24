import { describe, expect, it } from '@effect/vitest'
import { Effect, Ref } from 'effect'
import * as FastCheck from 'fast-check'
import { blockPositionKeyOf } from '@nerima-games/mc-kernel'
import { cellKey } from '../src/domain/in-memory-world'
import { isBucketCollectTarget } from '../src/domain/interactions/use-bucket'
import { blockPosition } from './support/coordinate-fixtures'
import { floor, id, makeSave, open } from './support/bucket-scene'

const SOURCE = blockPosition(8, 64, 8)
const NEIGHBOUR = blockPosition(9, 64, 8)

const FLUIDS = [
  { fluid: 'water', bucket: 'water_bucket' },
  { fluid: 'lava', bucket: 'lava_bucket' },
] as const

describe('an empty bucket takes sources only', () => {
  for (const { fluid, bucket } of FLUIDS) {
    it.effect(`leaves the ${fluid} flow next to a source in the world and in the frontier`, () =>
      Effect.gen(function* () {
        const scene = yield* open(yield* makeSave(floor()))
        expect((yield* scene.useBucket(SOURCE, bucket))._tag).toBe('Placed')
        yield* scene.tick(300)
        const before = yield* scene.cellsOf(id(fluid))

        expect((yield* scene.useBucket(NEIGHBOUR, 'bucket'))._tag).toBe('WrongTarget')

        yield* scene.tick(1200)
        expect(yield* scene.cellsOf(id(fluid))).toStrictEqual(before)
      }))

    it.effect(`drains every ${fluid} flow when the source is collected after a reload`, () =>
      Effect.gen(function* () {
        const first = yield* open(yield* makeSave(floor()))
        yield* first.useBucket(SOURCE, bucket)
        yield* first.tick(300)
        const saved = yield* first.save

        const reloaded = yield* open(saved)
        expect((yield* reloaded.useBucket(SOURCE, 'bucket'))._tag).toBe('Collected')
        yield* reloaded.tick(1200)
        expect(yield* reloaded.cellsOf(id(fluid))).toStrictEqual([])
      }))
  }
})

describe('fluid levels and drainage', () => {
  const RULES = [
    { dimension: 'overworld', fluid: 'water', bucket: 'water_bucket', step: 1, reach: 7 },
    { dimension: 'overworld', fluid: 'lava', bucket: 'lava_bucket', step: 2, reach: 3 },
    { dimension: 'nether', fluid: 'lava', bucket: 'lava_bucket', step: 1, reach: 7 },
  ] as const

  for (const { dimension, fluid, bucket, step, reach } of RULES) {
    it.effect(`writes ${dimension} ${fluid} levels by distance and drains them with the source`, () =>
      Effect.gen(function* () {
        const scene = yield* open(yield* makeSave(floor()), dimension)
        yield* scene.useBucket(SOURCE, bucket)
        yield* scene.tick(600)

        const cells = yield* scene.cellsOf(id(fluid))
        for (const { position, level } of cells) {
          expect(level).toBe((Math.abs(position.x - SOURCE.x) + Math.abs(position.z - SOURCE.z)) * step)
        }
        let diamond = 0
        for (let x = 0; x < 16; x += 1) {
          for (let z = 0; z < 16; z += 1) {
            if (Math.abs(x - SOURCE.x) + Math.abs(z - SOURCE.z) <= reach) diamond += 1
          }
        }
        expect(cells).toHaveLength(diamond)

        expect((yield* scene.useBucket(SOURCE, 'bucket'))._tag).toBe('Collected')
        yield* scene.tick(1200)
        expect(yield* scene.cellsOf(id(fluid))).toStrictEqual([])
        expect(yield* Ref.get(scene.state.fluidFrontier)).toStrictEqual([])
      }))

    it.effect(`writes falling ${dimension} ${fluid} levels from the cell above`, () =>
      Effect.gen(function* () {
        const pillar = [blockPosition(8, 64, 8), blockPosition(8, 65, 8)].map(
          (position) => [position, id('stone')] as const,
        )
        const scene = yield* open(yield* makeSave([...floor(), ...pillar]), dimension)
        yield* scene.useBucket(blockPosition(8, 66, 8), bucket)
        yield* scene.tick(600)

        const levels = new Map(
          (yield* scene.cellsOf(id(fluid))).map(({ position, level }) => [cellKey(position), level]),
        )
        expect([
          blockPosition(8, 66, 8),
          blockPosition(9, 66, 8),
          blockPosition(9, 65, 8),
          blockPosition(9, 64, 8),
          blockPosition(10, 64, 8),
        ].map((position) => levels.get(cellKey(position)))).toStrictEqual([0, step, 8 + step, 8 + step, 2 * step])
      }))
  }

  for (const { fluid, bucket } of FLUIDS) {
    it.effect(`keeps ${fluid} flows uncollectable after a reload`, () =>
      Effect.gen(function* () {
        const first = yield* open(yield* makeSave(floor()))
        yield* first.useBucket(SOURCE, bucket)
        yield* first.tick(300)
        const saved = yield* first.save

        const reloaded = yield* open(saved)
        expect((yield* reloaded.useBucket(NEIGHBOUR, 'bucket'))._tag).toBe('WrongTarget')
      }))
  }

  it.effect('wakes water flows when lava replaces their collected source before the next fluid tick', () =>
    Effect.gen(function* () {
      const scene = yield* open(yield* makeSave(floor()))
      yield* scene.useBucket(SOURCE, 'water_bucket')
      yield* scene.tick(300)

      yield* scene.useBucket(SOURCE, 'bucket')
      expect((yield* scene.useBucket(SOURCE, 'lava_bucket'))._tag).toBe('Placed')
      yield* scene.tick(1200)

      expect(yield* scene.cellsOf(id('water'))).toStrictEqual([])
    }))

  it.effect('turns a reloaded lava source into obsidian and a reloaded flow into cobblestone', () =>
    Effect.gen(function* () {
      const first = yield* open(yield* makeSave(floor()))
      yield* first.useBucket(SOURCE, 'lava_bucket')
      yield* first.tick(300)
      const saved = yield* first.save

      const reloaded = yield* open(saved)
      const front = blockPosition(SOURCE.x + 3, 64, SOURCE.z)
      yield* reloaded.useBucket(blockPosition(front.x + 1, 64, front.z), 'water_bucket')
      yield* reloaded.tick(1)
      expect(yield* reloaded.store.getBlock(front)).toStrictEqual({ _tag: 'Block', block: id('cobblestone') })

      yield* reloaded.useBucket(blockPosition(SOURCE.x, 65, SOURCE.z), 'water_bucket')
      yield* reloaded.tick(1)
      expect(yield* reloaded.store.getBlock(SOURCE)).toStrictEqual({ _tag: 'Block', block: id('obsidian') })
    }))
})

describe('flows at the edge of the loaded chunks', () => {
  it.effect('keeps a flow that an unloaded chunk may feed, after a bounded number of retries', () =>
    Effect.gen(function* () {
      const source = blockPosition(1, 64, 7)
      const edge = blockPosition(0, 64, 7)
      const scene = yield* open(yield* makeSave([...floor(), [source, id('water')]], 'unloaded'))
      yield* Ref.set(scene.state.fluidFrontier, [{ key: blockPositionKeyOf(source), kind: 'water' }])
      yield* scene.tick(100)

      yield* scene.useBucket(source, 'bucket')
      yield* scene.tick(100)

      expect(yield* scene.store.getBlockWithState(edge)).toMatchObject({ block: id('water'), state: { level: 1 } })
      expect(yield* Ref.get(scene.state.fluidFrontier)).toStrictEqual([])
    }))

  it.effect('revisits an unloaded neighbour of a collected source', () =>
    Effect.gen(function* () {
      const source = blockPosition(0, 64, 7)
      const scene = yield* open(yield* makeSave([...floor(), [source, id('water')]], 'unloaded'))

      yield* scene.useBucket(source, 'bucket')
      yield* scene.tick(1)

      expect(yield* Ref.get(scene.state.fluidFrontier)).toStrictEqual([{ key: '-1,64,7', kind: 'water' }])
      yield* scene.tick(1)
      expect(yield* Ref.get(scene.state.fluidFrontier)).toStrictEqual([{ key: '-1,64,7', kind: 'water', deferred: 1 }])
    }))
})

describe('saves written before flows carried a level', () => {
  const POOL = Array.from({ length: 9 }, (_, index) => blockPosition(7 + (index % 3), 64, 7 + Math.floor(index / 3)))

  // mc-worldgen fills v1 and v2 saves with the same default states on load.
  for (const { fluid, bucket } of FLUIDS) {
    it.effect(`treats every ${fluid} cell saved in its default state as a source`, () =>
      Effect.gen(function* () {
        const scene = yield* open(yield* makeSave([...floor(), ...POOL.map((position) => [position, id(fluid)] as const)]))
          yield* scene.tick(100)
          const cells = yield* scene.cellsOf(id(fluid))
          expect(cells).toHaveLength(POOL.length)
          for (const { position } of cells) {
            const reading = yield* scene.store.getBlockWithState(position)
            expect(reading._tag === 'Block' && isBucketCollectTarget(reading.block, reading.state)).toBe(true)
          }

          expect(yield* scene.useBucket(SOURCE, 'bucket')).toMatchObject({ _tag: 'Collected', fluid })
          yield* scene.tick(100)
          expect(yield* scene.cellsOf(id(fluid))).toHaveLength(POOL.length - 1)
          expect(bucket).toBe(`${fluid}_bucket`)
        }))
  }
})

describe('drainage over random terrain', () => {
  // A walled arena, so that no flow reaches an unloaded chunk and stays deferred.
  const interior = FastCheck.integer({ min: 1, max: 14 })
  const terrain = FastCheck.array(
    FastCheck.record({ x: interior, z: interior, height: FastCheck.integer({ min: 1, max: 3 }) }),
    { maxLength: 40 },
  )
  const sources = FastCheck.uniqueArray(FastCheck.record({ x: interior, z: interior }), {
    minLength: 2,
    maxLength: 2,
    selector: ({ x, z }) => `${String(x)},${String(z)}`,
  })

  for (const { fluid, bucket } of FLUIDS) {
    it(
      `leaves no unsupported ${fluid} flow while two sources are removed one at a time`,
      async () => {
        await FastCheck.assert(FastCheck.asyncProperty(terrain, sources, (columns, pair) =>
          Effect.runPromise(Effect.gen(function* () {
          const heights = new Map<string, number>()
          for (const { x, z, height } of columns) heights.set(`${String(x)},${String(z)}`, height)
          for (let edge = 0; edge < 16; edge += 1) {
            for (const key of [`0,${String(edge)}`, `15,${String(edge)}`, `${String(edge)},0`, `${String(edge)},15`]) {
              heights.set(key, 5)
            }
          }
          const solid = [...heights].flatMap(([key, height]) => {
            const [x = 0, z = 0] = key.split(',').map(Number)
            return Array.from({ length: height }, (_, y) => [blockPosition(x, 64 + y, z), id('stone')] as const)
          })
          const scene = yield* open(yield* makeSave([...floor(), ...solid]))
          const positions = pair.map(({ x, z }) =>
            blockPosition(x, 64 + (heights.get(`${String(x)},${String(z)}`) ?? 0), z))

          const settle = Effect.gen(function* () {
            for (let attempt = 0; attempt < 100; attempt += 1) {
              yield* scene.tick(16)
              if ((yield* Ref.get(scene.state.fluidFrontier)).length === 0) break
            }
            expect(yield* Ref.get(scene.state.fluidFrontier)).toStrictEqual([])
            const cells = yield* scene.cellsOf(id(fluid))
            const levels = new Map(cells.map(({ position, level }) => [cellKey(position), Number(level)]))
            const unsupported = cells.filter(({ position: { x, y, z }, level }) =>
              Number(level) !== 0 &&
              !levels.has(cellKey(blockPosition(x, y + 1, z))) &&
              !(Number(level) < 8 && [[x - 1, z], [x + 1, z], [x, z - 1], [x, z + 1]].some(([nx = 0, nz = 0]) => {
                const neighbour = levels.get(cellKey(blockPosition(nx, y, nz)))
                return neighbour !== undefined && neighbour % 8 < Number(level)
              })))
            expect(unsupported).toStrictEqual([])
            return cells
          })

          for (const position of positions) yield* scene.useBucket(position, bucket)
          yield* settle
          for (const position of positions) {
            expect((yield* scene.useBucket(position, 'bucket'))._tag).toBe('Collected')
            yield* settle
          }
          expect(yield* scene.cellsOf(id(fluid))).toStrictEqual([])
          }))), { numRuns: 12 })
      },
      60_000,
    )
  }
})
