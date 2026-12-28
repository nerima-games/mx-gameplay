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
  const start = [from.x, from.y, from.z] as const
  const end = [to.x, to.y, to.z] as const
  const cells = end.map(Math.floor)
  let enteringAxis = -1
  let latestEntry = -Infinity
  for (let axis = 0; axis < 3; axis += 1) {
    const first = start[axis]!
    const last = end[axis]!
    if (Math.floor(first) === cells[axis]) continue
    const step = last > first ? 1 : -1
    const boundary = cells[axis]! + (step < 0 ? 1 : 0)
    const entry = (boundary - first) / (last - first)
    if (entry > latestEntry) {
      latestEntry = entry
      enteringAxis = axis
    }
  }
  if (enteringAxis < 0) return undefined
  cells[enteringAxis] = cells[enteringAxis]! - (end[enteringAxis]! > start[enteringAxis]! ? 1 : -1)
  return position(
    yield* PositionAxis.result(cells[0]! + 0.5),
    yield* PositionAxis.result(cells[1]! + 0.5),
    yield* PositionAxis.result(cells[2]! + 0.5),
  )
})
