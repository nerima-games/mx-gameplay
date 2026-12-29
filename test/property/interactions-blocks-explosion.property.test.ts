import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { ExplosionPower, explosionBlockReach } from '@nerima-games/mc-sim'

describe('gameplay explosion reach properties', () => {
  it('keeps the block reach monotonic for fractional power', () => {
    expect(explosionBlockReach(ExplosionPower(1))).toBeCloseTo(1.5, 10)
    expect(explosionBlockReach(ExplosionPower(3))).toBeCloseTo(5.1, 10)
    expect(explosionBlockReach(ExplosionPower(4))).toBeCloseTo(6.9, 10)
    fc.assert(fc.property(fc.integer({ min: 1, max: 8 }), fc.integer({ min: 1, max: 999 }),
      (whole, fractional) =>
        explosionBlockReach(ExplosionPower(whole)) <= explosionBlockReach(ExplosionPower(whole + fractional / 1000)) &&
        explosionBlockReach(ExplosionPower(whole + fractional / 1000)) <= explosionBlockReach(ExplosionPower(whole + 1))))
  })
})
