import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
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
        const storage = yield* makeSave(floor())
        const first = yield* open(storage)
        yield* first.useBucket(SOURCE, bucket)
        yield* first.tick(300)
        yield* first.save

        const reloaded = yield* open(storage)
        expect((yield* reloaded.useBucket(SOURCE, 'bucket'))._tag).toBe('Collected')
        yield* reloaded.tick(1200)
        expect(yield* reloaded.cellsOf(id(fluid))).toStrictEqual([])
      }))
  }
})
