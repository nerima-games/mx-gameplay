import { maxStackCountForItem, position, PositionAxis, StackCount } from '@nerima-games/mc-kernel'
import type { DroppedItemOwnerSnapshot } from './dropped-item.js'

// Internal module: `src/index.ts` re-exports `dropped-item.ts` wholesale, so the
// delay and merge rules live here to keep the public export list unchanged.

/** Ticks a freshly dropped item stays out of reach of pickup (vanilla default of 10 ticks). */
export const DROPPED_ITEM_PICKUP_DELAY_TICKS = 10

/** Stationary stacks of the same item closer than this (inclusive) merge into one. */
export const DROPPED_ITEM_MERGE_DISTANCE = 0.75

type DroppedItemRecord = DroppedItemOwnerSnapshot['items'][number]

export type DroppedItemMerge = Readonly<{
  sourceId: DroppedItemRecord['id']
  targetId: DroppedItemRecord['id']
  sourceRemaining: boolean
}>

const MERGE_DISTANCE_SQUARED = DROPPED_ITEM_MERGE_DISTANCE * DROPPED_ITEM_MERGE_DISTANCE

// Key-sorted, undefined-free serialisation: two records that are deep-equal
// (ignoring key order and absent-versus-undefined) produce the same string.
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    return `{${Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => Number(left > right) - Number(left < right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(',')}}`
  }
  return `${typeof value}:${JSON.stringify(String(value))}`
}

const stackLimit = ({ behaviour }: DroppedItemRecord): number =>
  behaviour.itemComponents === undefined
    ? maxStackCountForItem(behaviour.item)
    : behaviour.itemComponents.maxStackSize

/**
 * Per-axis speed, in the units of the stored velocity, at or below which a thrown
 * item counts as resting. A landed throw keeps a `velocity` field whose components
 * only shrink by drag (about -3.5e-16 after 80 ticks) and reach exactly 0 after
 * more than a thousand ticks, so exact zero would almost never be seen.
 */
export const DROPPED_ITEM_AT_REST_SPEED = 1e-6

const isAtRest = (velocity: DroppedItemRecord['velocity']): boolean =>
  velocity === undefined ||
  (Math.abs(velocity.x) <= DROPPED_ITEM_AT_REST_SPEED &&
    Math.abs(velocity.y) <= DROPPED_ITEM_AT_REST_SPEED &&
    Math.abs(velocity.z) <= DROPPED_ITEM_AT_REST_SPEED)

// Everything except count, position and pickup delay must be identical for two
// stacks to be the same item. Moving items get no key. Neither do records without
// a dimension (legacy or unknown origin): the owner is shared by every dimension,
// so without it two stacks at the same coordinates cannot be told apart.
const mergeKey = (record: DroppedItemRecord): string | undefined => {
  if (record.dimension === undefined || !isAtRest(record.velocity)) return undefined
  const { behaviour } = record
  return canonical([
    record.dimension, behaviour.item, behaviour.durability, behaviour.customName,
    behaviour.itemComponents, behaviour.enchantments,
  ])
}

const cellOf = (value: number): number => Math.floor(value / DROPPED_ITEM_MERGE_DISTANCE)

const distanceSquared = (left: DroppedItemRecord, right: DroppedItemRecord): number => {
  const dx = left.feetPosition.x - right.feetPosition.x
  const dy = left.feetPosition.y - right.feetPosition.y
  const dz = left.feetPosition.z - right.feetPosition.z
  return dx * dx + dy * dy + dz * dz
}

// An undefined delay means "pickable now", so the other side's delay wins.
const laterEligibleFrame = (left: number | undefined, right: number | undefined): number | undefined =>
  left === undefined ? right : right === undefined ? left : Math.max(left, right)

const withEligibleFrame = (
  behaviour: DroppedItemRecord['behaviour'],
  eligibleFromFrame: number | undefined,
): DroppedItemRecord['behaviour'] => {
  const { eligibleFromFrame: _previous, ...rest } = behaviour
  return eligibleFromFrame === undefined ? rest : { ...rest, eligibleFromFrame }
}

/**
 * Initial owner state of a new session: `eligibleFromFrame` counts ticks of a
 * counter that restarts at 0 with each session, so a stored value would keep the
 * item unpickable for as long as the previous session had run. Records without
 * the field are returned unchanged.
 */
export const withoutPickupDelays = (snapshot: DroppedItemOwnerSnapshot): DroppedItemOwnerSnapshot => ({
  items: snapshot.items.map((record) =>
    Object.hasOwn(record.behaviour, 'eligibleFromFrame')
      ? { ...record, behaviour: withEligibleFrame(record.behaviour, undefined) }
      : record),
})

/**
 * Merges identical stacks of one dimension that are at rest (no velocity, or a velocity
 * within `DROPPED_ITEM_AT_REST_SPEED` per axis, as a landed throw leaves) and lie within `DROPPED_ITEM_MERGE_DISTANCE`
 * of each other. The earlier record in snapshot order is the target and keeps its
 * id; it absorbs later records in snapshot order until it reaches the stack limit,
 * and a partially absorbed record stays behind with the remainder. The target moves
 * to the count-weighted average of its position and the absorbed share's position
 * and takes the later of the two pickup delays; it keeps its own velocity field.
 * Records without a dimension never merge.
 *
 * Returns `undefined` when nothing merged so callers can skip the commit.
 */
export const mergeNearbyDroppedItems = (
  snapshot: DroppedItemOwnerSnapshot,
): (DroppedItemOwnerSnapshot & Readonly<{ merges: ReadonlyArray<DroppedItemMerge> }>) | undefined => {
  const { items } = snapshot
  const keys = items.map(mergeKey)
  // Bucket by item key and a grid cell of the merge distance, so each target only
  // inspects the 27 cells around it instead of every dropped item. Candidates never
  // move before they become targets, so their original cell stays valid.
  const grid = new Map<string, Array<number>>()
  items.forEach((record, index) => {
    const key = keys[index]
    if (key === undefined) return
    const cell = `${key}|${cellOf(record.feetPosition.x)}|${cellOf(record.feetPosition.y)}|${cellOf(record.feetPosition.z)}`
    const bucket = grid.get(cell)
    if (bucket === undefined) grid.set(cell, [index])
    else bucket.push(index)
  })

  const next: Array<DroppedItemRecord | undefined> = [...items]
  const merges: Array<DroppedItemMerge> = []
  items.forEach((_, targetIndex) => {
    const key = keys[targetIndex]
    if (key === undefined) return
    const first = next[targetIndex]
    // An earlier target may already have absorbed this record.
    if (first === undefined) return
    let target: DroppedItemRecord = first
    const limit = stackLimit(target)
    if (target.behaviour.count >= limit) return
    const candidates: Array<number> = []
    const cx = cellOf(target.feetPosition.x)
    const cy = cellOf(target.feetPosition.y)
    const cz = cellOf(target.feetPosition.z)
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          for (const index of grid.get(`${key}|${cx + dx}|${cy + dy}|${cz + dz}`) ?? []) {
            if (index > targetIndex) candidates.push(index)
          }
        }
      }
    }
    candidates.sort((left, right) => left - right)
    for (const index of candidates) {
      if (target.behaviour.count >= limit) break
      const source = next[index]
      // `undefined` here means a different earlier target absorbed it.
      if (source === undefined || distanceSquared(target, source) > MERGE_DISTANCE_SQUARED) continue
      const moved: number = Math.min(limit - target.behaviour.count, source.behaviour.count)
      const total: number = target.behaviour.count + moved
      target = {
        ...target,
        feetPosition: position(
          PositionAxis((target.feetPosition.x * target.behaviour.count + source.feetPosition.x * moved) / total),
          PositionAxis((target.feetPosition.y * target.behaviour.count + source.feetPosition.y * moved) / total),
          PositionAxis((target.feetPosition.z * target.behaviour.count + source.feetPosition.z * moved) / total),
        ),
        behaviour: {
          ...withEligibleFrame(
            target.behaviour,
            laterEligibleFrame(target.behaviour.eligibleFromFrame, source.behaviour.eligibleFromFrame),
          ),
          // `total` is capped by the stack limit that already passed the kernel's bound.
          count: StackCount(total),
        },
      }
      next[index] = moved === source.behaviour.count
        ? undefined
        : { ...source, behaviour: { ...source.behaviour, count: StackCount(source.behaviour.count - moved) } }
      merges.push({ sourceId: source.id, targetId: target.id, sourceRemaining: moved < source.behaviour.count })
    }
    next[targetIndex] = target
  })

  if (merges.length === 0) return undefined
  return { items: next.filter((record) => record !== undefined), merges }
}
