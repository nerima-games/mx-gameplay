import { describe, it } from 'vitest'
import fc from 'fast-check'
import { ExplosionPower, explosionBlockReach } from '@nerima-games/mc-sim'

describe('explosion crater properties', () => {
  it('keeps the block reach monotonic for fractional power', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 8 }),
        fc.integer({ min: 1, max: 999 }),
        (wholePower, fractionalThousandths) =>
          explosionBlockReach(ExplosionPower(wholePower)) <= explosionBlockReach(ExplosionPower(wholePower + fractionalThousandths / 1000)) &&
          explosionBlockReach(ExplosionPower(wholePower + fractionalThousandths / 1000)) <= explosionBlockReach(ExplosionPower(wholePower + 1)),
      ),
    )
  })
})
