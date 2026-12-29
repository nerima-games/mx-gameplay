import { PositionAxis, position, type Position } from '@nerima-games/mc-kernel'
import { Brand, Result } from 'effect'

export const blockCenterFromHit = (
  hit: Position,
  normal: Position,
): Result.Result<Position, Brand.BrandError> => Result.gen(function* () {
  const axis = (value: number, direction: number) =>
    PositionAxis.result(Math.floor(value - direction * 0.000001) + Math.sign(direction) + 0.5)
  return position(yield* axis(hit.x, normal.x), yield* axis(hit.y, normal.y), yield* axis(hit.z, normal.z))
})

export const blockCenterBeforeEntry = (
  from: Position,
  to: Position,
): Result.Result<Position | undefined, Brand.BrandError> => Result.gen(function* () {
  const cells = { x: Math.floor(to.x), y: Math.floor(to.y), z: Math.floor(to.z) }
  let enteringAxis: 'x' | 'y' | 'z' | undefined
  let latestEntry = -Infinity
  for (const axis of ['x', 'y', 'z'] as const) {
    const first = from[axis]
    const last = to[axis]
    if (Math.floor(first) === cells[axis]) continue
    const step = last > first ? 1 : -1
    const boundary = cells[axis] + (step < 0 ? 1 : 0)
    const entry = (boundary - first) / (last - first)
    if (entry > latestEntry) {
      latestEntry = entry
      enteringAxis = axis
    }
  }
  if (enteringAxis === undefined) return undefined
  cells[enteringAxis] -= to[enteringAxis] > from[enteringAxis] ? 1 : -1
  return position(
    yield* PositionAxis.result(cells.x + 0.5),
    yield* PositionAxis.result(cells.y + 0.5),
    yield* PositionAxis.result(cells.z + 0.5),
  )
})
