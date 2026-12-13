import { NonNegativeTickCount, type Position } from '@nerima-games/mc-kernel'
import type { EntityId, EntityKind } from '@nerima-games/mc-sim'

export type CourtshipCandidate = Readonly<{
  id: EntityId
  kind: EntityKind
  position: Position
  eligible: boolean
}>

export type Courtship = Readonly<{
  first: EntityId
  second: EntityId
  ticks: NonNegativeTickCount
}>

const distance = (a: Position, b: Position): number =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)

export const stepAnimalCourtship = (
  candidates: ReadonlyArray<CourtshipCandidate>,
  previous: ReadonlyArray<Courtship>,
  advance = true,
): Readonly<{ ongoing: ReadonlyArray<Courtship>; completed: ReadonlyArray<Courtship> }> => {
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]))
  const used = new Set<EntityId>()
  const pairs: Courtship[] = []
  for (const pair of previous) {
    const first = byId.get(pair.first)
    const second = byId.get(pair.second)
    if (first === undefined || second === undefined || !first.eligible || !second.eligible ||
      first.kind !== second.kind || used.has(first.id) || used.has(second.id) ||
      distance(first.position, second.position) > 8) continue
    used.add(first.id)
    used.add(second.id)
    pairs.push(pair)
  }
  for (const first of candidates) {
    if (!first.eligible || used.has(first.id)) continue
    const second = candidates.find((candidate) => candidate.eligible && candidate.id !== first.id &&
      !used.has(candidate.id) && candidate.kind === first.kind && distance(first.position, candidate.position) <= 8)
    if (second === undefined) continue
    used.add(first.id)
    used.add(second.id)
    pairs.push({ first: first.id, second: second.id, ticks: NonNegativeTickCount(0) })
  }
  const ongoing: Courtship[] = []
  const completed: Courtship[] = []
  for (const pair of pairs) {
    const next = { ...pair, ticks: NonNegativeTickCount(pair.ticks + Number(advance)) }
    const first = byId.get(pair.first)!
    const second = byId.get(pair.second)!
    if (advance && next.ticks >= 60 && distance(first.position, second.position) < 3) completed.push(next)
    else ongoing.push(next)
  }
  return { ongoing, completed }
}
