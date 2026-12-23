/**
 * ONE RULE, ONE FILE (DN-GP-9): how much of a body an explosion can reach.
 *
 * The sample grid is the reference edition's exposure calculation
 * (https://minecraft.wiki/w/Explosion): `floor(2 * size + 1) + 1` points along
 * each axis of the target's box, centred horizontally and starting at the feet.
 * The answer is the fraction of those points with a clear path to the centre of
 * the blast, and is the `exposure` argument of `./explosion`'s damage curve.
 *
 * What obstructs a path is the caller's to say, because it needs a world.
 */
import { ExplosionExposure, PositionAxis, position, type Position } from '@nerima-games/mc-kernel'
import type { ProjectileEntity } from '@nerima-games/mc-sim'

const axisSamples = (min: number, max: number, centred: boolean): ReadonlyArray<number> => {
  const size = max - min
  const divisions = size * 2 + 1
  const offset = centred ? (1 - Math.floor(divisions) / divisions) / 2 : 0
  return Array.from(
    { length: Math.floor(divisions) + 1 },
    (_, index) => min + (index / divisions) * size + offset,
  )
}

export const explosionExposure = (
  bounds: ProjectileEntity['bounds'],
  isClearToCentre: (sample: Position) => boolean,
): ExplosionExposure => {
  const xs = axisSamples(bounds.minX, bounds.maxX, true)
  const ys = axisSamples(bounds.minY, bounds.maxY, false)
  const zs = axisSamples(bounds.minZ, bounds.maxZ, true)
  let clear = 0
  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        if (isClearToCentre(position(PositionAxis(x), PositionAxis(y), PositionAxis(z)))) clear += 1
      }
    }
  }
  return ExplosionExposure(clear / (xs.length * ys.length * zs.length))
}
