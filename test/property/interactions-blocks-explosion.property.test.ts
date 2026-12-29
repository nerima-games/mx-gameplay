import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { Effect, Option } from 'effect'
import { AIR_BLOCK_ID, blockIdOf } from '@nerima-games/mc-kernel'
import { ExplosionPower, explosionBlockReach } from '@nerima-games/mc-sim'
import { blockPosition, position } from '../support/coordinate-fixtures'
import { runBlast } from '../support/blast-resolution-fixture'

describe('gameplay explosion reach properties', () => {
  it('keeps the block reach monotonic for fractional power', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 8 }), fc.integer({ min: 1, max: 999 }),
      (whole, fractional) =>
        explosionBlockReach(ExplosionPower(whole)) <= explosionBlockReach(ExplosionPower(whole + fractional / 1000)) &&
        explosionBlockReach(ExplosionPower(whole + fractional / 1000)) <= explosionBlockReach(ExplosionPower(whole + 1))))
  })
  it('destroys nearby dirt but does not write beyond the creeper blast reach', async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 4, max: 11 }), async (x) => {
      const near = blockPosition(x, 61, 8)
      const far = blockPosition(x, 58, 8)
      const dirt = Option.getOrThrow(blockIdOf('dirt'))
      const { store, writes, result } = await Effect.runPromise(runBlast(
        [[near, dirt], [far, dirt]], ['0,0'], 3, position(x + 0.5, 64.5, 8.5),
      ))
      expect(await Effect.runPromise(store.blockAt(near))).toBe(AIR_BLOCK_ID)
      expect(await Effect.runPromise(store.blockAt(far))).toBe(dirt)
      expect(writes).not.toContainEqual(far)
      expect(result.disturbed).toContain(`${String(x)},61,8`)
    }), { numRuns: 8 })
  })
})
