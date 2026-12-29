import { describe, expect, it } from 'vitest'
import { PositionAxis, position } from '@nerima-games/mc-kernel'
import { Result } from 'effect'
import { blockCenterBeforeEntry, blockCenterFromHit } from '../src/domain/interactions/blast-impact.js'

const at = (x: number, y: number, z: number) => position(PositionAxis(x), PositionAxis(y), PositionAxis(z))

describe('blast block center at impact', () => {
  it('finds the cell before entry in either direction and on the last crossed axis', () => {
    expect(Result.getOrThrow(blockCenterBeforeEntry(at(9.8, 64.5, 8.5), at(8.8, 64.5, 8.5)))).toStrictEqual(at(9.5, 64.5, 8.5))
    expect(Result.getOrThrow(blockCenterBeforeEntry(at(8.1, 64.9, 8.5), at(9.1, 65.9, 8.5)))).toStrictEqual(at(8.5, 65.5, 8.5))
    expect(Result.getOrThrow(blockCenterBeforeEntry(at(8.9, 64.1, 8.5), at(9.9, 65.1, 8.5)))).toStrictEqual(at(9.5, 64.5, 8.5))
    expect(Result.getOrThrow(blockCenterBeforeEntry(at(8.1, 64.1, 8.1), at(8.9, 64.9, 8.9)))).toBeUndefined()
  })
  it('uses the neighboring cell outside an integer-aligned face', () => {
    expect(Result.getOrThrow(blockCenterFromHit(at(9, 64.5, 8.5), at(-1, 0, 0)))).toStrictEqual(at(8.5, 64.5, 8.5))
    expect(Result.getOrThrow(blockCenterFromHit(at(10, 64.5, 8.5), at(1, 0, 0)))).toStrictEqual(at(10.5, 64.5, 8.5))
  })

  it('uses the cell above a lower slab even though the hit is inside its block coordinates', () => {
    expect(Result.getOrThrow(blockCenterFromHit(at(8.5, 64.5, 8.5), at(0, 1, 0)))).toStrictEqual(at(8.5, 65.5, 8.5))
  })
})
