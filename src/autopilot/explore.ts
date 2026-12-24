/**
 * The exploring layer around `decideAutopilot`: it turns "nothing in sight" into
 * a search and a failed action into a bounded retry. A memory without
 * `exploration` gets exactly the inner decision.
 */
import { BlockAxis, PositionAxis, SimulationTick, blockIdOf, blockTypeOfId, position, type BlockPosition } from '@nerima-games/mc-kernel'
import { Brand, Option, Result } from 'effect'
import { DEFAULT_MELEE_REACH } from '../domain/interactions/melee-attack.js'
import { EYE_LEVEL_OFFSET } from '../domain/in-memory-player.js'
import { decideAutopilot, type AutopilotDecision, type AutopilotMemory } from './decide.js'
import { DIG_FLOOR_Y, HEADINGS, oppositeHeading, stairStep, type Heading } from './dig.js'
import type { AutopilotIntent, AutopilotOutcome } from './intent.js'
import type { AutopilotObservation } from './observation.js'

/** Side of the square cells the surface search visits one by one. */
const REGION_SIZE = 16
/** No region whose middle is further than this from where the search began is visited. */
export const SEARCH_RADIUS = 256
/** Failures of one action on one target, or walks towards it that came no nearer, before it is left alone. */
const ATTEMPT_LIMIT = 3
const BAN_TICKS = 600
/** Nothing gathered, visited or dug for this long ends the search. */
const PROGRESS_LIMIT_TICKS = 6000
/** Decisions in a row that advance no tick; a tick limit alone never stops those. */
const STALL_LIMIT = 20
/** The same reach the block actions are checked against. */
const BLOCK_REACH = 5
/** Attacking from this close leaves the drop within pickup range. */
const ATTACK_DISTANCE = 1.5
const ATTACK_STANDOFF = 0.75
/** A distant block is approached to here, where the close observation sees it. */
const BLOCK_STANDOFF = 2

const ANIMALS: ReadonlyArray<string> = ['cow', 'pig', 'chicken', 'sheep']

type Inner = Omit<AutopilotMemory, 'exploration'>
type Point = Readonly<{ x: number; z: number }>
type GaveUpReason = Extract<AutopilotDecision, { readonly _tag: 'GaveUp' }>['reason']
type Block = AutopilotObservation['blocks'][number]

/** Names a region, a target, a remembered station or a state of progress. */
export type ExplorationKey = string & Brand.Brand<'ExplorationKey'>
export const ExplorationKey: Brand.Constructor<ExplorationKey> = Brand.nominal<ExplorationKey>()
export type ExplorationCount = number & Brand.Brand<'ExplorationCount'>
export const ExplorationCount: Brand.Constructor<ExplorationCount> = Brand.nominal<ExplorationCount>()
/** Horizontal distance in blocks. */
export type ExplorationDistance = number & Brand.Brand<'ExplorationDistance'>
export const ExplorationDistance: Brand.Constructor<ExplorationDistance> = Brand.nominal<ExplorationDistance>()

export type AutopilotExploration = Readonly<{
  /** Where the search began. */
  origin: Point
  visited: ReadonlyArray<ExplorationKey>
  /** Stations seen so far, by dimension and type; they can be walked back to. */
  places: Readonly<Record<ExplorationKey, BlockPosition>>
  /** Failed actions per target. */
  failures: Readonly<Record<ExplorationKey, ExplorationCount>>
  /** Targets left out of the observation until the tick given. */
  banned: Readonly<Record<ExplorationKey, SimulationTick>>
  /** The previous decision, with the inner memory from before it was made. */
  last?: Readonly<{ tick: SimulationTick; before: Inner; intent: AutopilotIntent; key?: ExplorationKey }>
  /** The walk this layer is making, to tell whether it gets anywhere. */
  approach?: Readonly<{ key: ExplorationKey; point: Point; best: ExplorationDistance; misses: ExplorationCount }>
  stalled: ExplorationCount
  progress: Readonly<{ mark: ExplorationKey; tick: SimulationTick }>
  /** The staircase in use: the level it was begun on and the way it goes down. */
  stairs?: Readonly<{ top: BlockAxis; heading: Heading; refused: ExplorationCount }>
  lowest?: BlockAxis
  /** How many items the furnace was given in one go. */
  batch?: ExplorationCount
}>

export const startExploration = (observation: Pick<AutopilotObservation, 'pose' | 'tick'>): AutopilotExploration => ({
  origin: { x: observation.pose.feetPosition.x, z: observation.pose.feetPosition.z },
  visited: [],
  places: {},
  failures: {},
  banned: {},
  stalled: ExplorationCount(0),
  progress: { mark: ExplorationKey(''), tick: observation.tick },
})

const typeOf = (block: Block): string => Result.getOrThrow(blockTypeOfId(block.block)) ?? 'air'
const cellKey = ({ x, y, z }: Readonly<{ x: number; y: number; z: number }>): string => `${x},${y},${z}`
const blockKey = (cell: Readonly<{ x: number; y: number; z: number }>): ExplorationKey => ExplorationKey(`block:${cellKey(cell)}`)
const entityKey = (id: string): ExplorationKey => ExplorationKey(`entity:${id}`)
const regionKey = (dimension: string, rx: number, rz: number): ExplorationKey => ExplorationKey(`region:${dimension}:${rx},${rz}`)

/** What the action is done to, so that the same target failing again is recognised. */
const targetKey = (intent: AutopilotIntent): ExplorationKey | undefined => {
  switch (intent._tag) {
    case 'Attack': return entityKey(intent.target)
    case 'Break':
    case 'UseBlock': return blockKey(intent.target)
    case 'Place': return blockKey({ x: intent.target.x, y: intent.target.y - 1, z: intent.target.z })
    case 'Smelt': return blockKey(intent.station)
    case 'Craft': return intent.station === undefined ? undefined : blockKey(intent.station)
    default: return undefined
  }
}

const withinReach = (observation: AutopilotObservation, cell: BlockPosition): boolean => {
  const feet = observation.pose.feetPosition
  const eyeY = feet.y + EYE_LEVEL_OFFSET
  return Math.hypot(Math.max(cell.x - feet.x, 0, feet.x - (cell.x + 1)), Math.max(cell.y - eyeY, 0, eyeY - (cell.y + 1)), Math.max(cell.z - feet.z, 0, feet.z - (cell.z + 1))) <= BLOCK_REACH
}

/** Leave out the targets that are banned, and add the remembered stations that are out of sight. */
const seenBy = (observation: AutopilotObservation, exploration: AutopilotExploration): AutopilotObservation => {
  const banned = (key: ExplorationKey) => (exploration.banned[key] ?? 0) > observation.tick
  const dimension = observation.pose.feetPosition.dimension
  const stations = Object.entries(exploration.places).flatMap(([name, cell]) => {
    const [at, type] = name.split(':')
    const block = stationIds.get(type!)
    return at !== dimension || block === undefined || observation.blocks.some((found) => found.block === block) ? [] : [{ position: cell, block }]
  })
  const distant = observation.distant === undefined ? {} : {
    distant: {
      blocks: observation.distant.blocks.filter((block) => !banned(blockKey(block.position))),
      entities: observation.distant.entities.filter((entity) => !banned(entityKey(entity.id))),
    },
  }
  return {
    ...observation,
    ...distant,
    blocks: [...observation.blocks, ...stations].filter((block) => !banned(blockKey(block.position))),
    entities: observation.entities.filter((entity) => !banned(entityKey(entity.id))),
  }
}

const STATIONS = ['crafting_table', 'furnace'] as const
const stationIds: ReadonlyMap<string, Block['block']> = new Map(STATIONS.map((type) => [type, Option.getOrThrow(blockIdOf(type))]))

const remember = (exploration: AutopilotExploration, observation: AutopilotObservation): AutopilotExploration['places'] => {
  const dimension = observation.pose.feetPosition.dimension
  const places = { ...exploration.places }
  for (const block of observation.blocks) {
    const type = typeOf(block)
    if (stationIds.has(type)) places[ExplorationKey(`${dimension}:${type}`)] = block.position
  }
  return places
}

const horizontal = (feet: Point, point: Point): number => Math.hypot(point.x - feet.x, point.z - feet.z)

type Context = Readonly<{ observation: AutopilotObservation; exploration: AutopilotExploration; before: Inner }>

const act = ({ observation, exploration, before }: Context, memory: Inner, intent: AutopilotIntent, key = targetKey(intent)): AutopilotDecision => ({
  _tag: 'Continue',
  memory: { ...memory, exploration: { ...exploration, last: { tick: observation.tick, before, intent, ...(key === undefined ? {} : { key }) } } },
  intent,
})

const exhausted = ({ exploration, before }: Context): AutopilotDecision => ({ _tag: 'GaveUp', memory: { ...before, exploration }, reason: 'SearchExhausted' })

/**
 * Walk towards a point on behalf of `key`. A walk that keeps coming no nearer
 * bans its target, so the caller sees the next one.
 */
const approach = (context: Context, key: ExplorationKey, point: Point): AutopilotDecision => {
  const { observation, exploration, before } = context
  const feet = observation.pose.feetPosition
  const distance = horizontal(feet, point)
  const previous = exploration.approach?.key === key ? exploration.approach : undefined
  const nearer = previous === undefined || distance < previous.best - 1
  const next = { key, point, best: nearer ? ExplorationDistance(distance) : previous.best, misses: ExplorationCount(nearer ? 0 : previous.misses + 1) }
  // A region that cannot be walked to is given up for good, without counting as visited.
  const until = SimulationTick(key.startsWith('region:') ? Number.MAX_SAFE_INTEGER : observation.tick + BAN_TICKS)
  const updated: AutopilotExploration = {
    ...exploration,
    approach: next,
    ...(next.misses >= ATTEMPT_LIMIT ? { banned: { ...exploration.banned, [key]: until } } : {}),
  }
  return act({ ...context, exploration: updated }, before, { _tag: 'Walk', destination: position(PositionAxis(point.x), PositionAxis(feet.y), PositionAxis(point.z)) }, key)
}

const standoff = (feet: Point, target: Point, distance: number): Point => {
  const length = horizontal(feet, target)
  if (length <= distance) return target
  return { x: target.x - (target.x - feet.x) / length * distance, z: target.z - (target.z - feet.z) / length * distance }
}

/** Cut or take one step of a staircase, turning when this heading will not do. */
const takeStairs = (context: Context, direction: 'down' | 'up', stairs: NonNullable<AutopilotExploration['stairs']>): AutopilotDecision => {
  const { observation, before } = context
  const selected = before.selected?._tag === 'Inventory' ? observation.storage.inventory.slots[before.selected.slotIndex]?.item : undefined
  let heading = stairs.heading
  let refused: number = stairs.refused
  for (; refused < HEADINGS.length; refused += 1) {
    // Going up retraces the way down first.
    const taken = direction === 'down' ? heading : oppositeHeading(heading)
    const step = stairStep(observation, direction, taken, selected)
    if (step._tag === 'Act') {
      return act({ ...context, exploration: { ...context.exploration, stairs: { top: stairs.top, heading, refused: ExplorationCount(refused) } } }, before, step.intent, step.intent._tag === 'Walk' ? ExplorationKey(`stairs:${cellKey(step.intent.destination)}`) : undefined)
    }
    heading = ((heading + 1) % HEADINGS.length) as Heading
  }
  return exhausted(context)
}

const dig = (context: Context): AutopilotDecision => {
  const { observation, exploration } = context
  const y = Math.floor(observation.pose.feetPosition.y)
  if (y <= DIG_FLOOR_Y) return exhausted(context)
  return takeStairs(context, 'down', exploration.stairs ?? { top: BlockAxis(y), heading: 0, refused: ExplorationCount(0) })
}

/** Walk to the nearest thing wanted that is seen far off, or else to the nearest region not yet visited. */
const searchSurface = (context: Context, seen: AutopilotObservation, wanted: Readonly<{ blocks?: ReadonlyArray<string>; kinds?: ReadonlyArray<string> }>): AutopilotDecision => {
  const { observation, exploration } = context
  const feet = observation.pose.feetPosition
  // Nothing on the surface can be reached from the bottom of a staircase.
  if (exploration.stairs !== undefined && Math.floor(feet.y) < exploration.stairs.top) return takeStairs(context, 'up', exploration.stairs)
  const entity = (seen.distant?.entities ?? [])
    .filter((found) => wanted.kinds?.includes(found.kind) === true)
    .sort((a, b) => horizontal(feet, a.position) - horizontal(feet, b.position))[0]
  if (entity !== undefined) return approach(context, entityKey(entity.id), standoff(feet, entity.position, ATTACK_STANDOFF))
  const block = (seen.distant?.blocks ?? [])
    .filter((found) => wanted.blocks?.includes(typeOf(found)) === true)
    .map((found) => ({ found, at: { x: found.position.x + 0.5, z: found.position.z + 0.5 } }))
    .filter(({ at }) => horizontal(feet, at) > BLOCK_STANDOFF)
    .sort((a, b) => horizontal(feet, a.at) - horizontal(feet, b.at))[0]
  if (block !== undefined) return approach(context, blockKey(block.found.position), standoff(feet, block.at, BLOCK_STANDOFF))
  const visited = new Set(exploration.visited)
  const middle = (index: number) => (index + 0.5) * REGION_SIZE
  const current = exploration.approach?.key
  let best: Readonly<{ key: ExplorationKey; point: Point; distance: number }> | undefined
  const reach = Math.ceil(SEARCH_RADIUS / REGION_SIZE)
  const originX = Math.floor(exploration.origin.x / REGION_SIZE), originZ = Math.floor(exploration.origin.z / REGION_SIZE)
  for (let rx = originX - reach; rx <= originX + reach; rx += 1) {
    for (let rz = originZ - reach; rz <= originZ + reach; rz += 1) {
      const key = regionKey(feet.dimension, rx, rz)
      const point = { x: middle(rx), z: middle(rz) }
      if (visited.has(key) || (exploration.banned[key] ?? 0) > observation.tick || horizontal(exploration.origin, point) > SEARCH_RADIUS) continue
      // Keep to the region being walked to, or the nearest would change at every step.
      const distance = key === current ? -1 : horizontal(feet, point)
      if (best === undefined || distance < best.distance) best = { key, point, distance }
    }
  }
  return best === undefined ? exhausted(context) : approach(context, best.key, best.point)
}

const digsStone = (context: Context, seen: AutopilotObservation): AutopilotDecision => {
  const feet = context.observation.pose.feetPosition
  const x = Math.floor(feet.x), y = Math.floor(feet.y), z = Math.floor(feet.z)
  // Not the block stood on, and close enough that the drop is picked up.
  const below = seen.blocks.find((block) => typeOf(block) === 'stone' && block.position.y === y - 1 && Math.abs(block.position.x - x) + Math.abs(block.position.z - z) === 1)
  return below === undefined ? dig(context) : act(context, context.before, { _tag: 'Break', target: below.position })
}

/** Make somewhere to put a block down: cut a wall beside the player, or else move. */
const makeRoom = (context: Context): AutopilotDecision => {
  const { observation, exploration } = context
  const feet = observation.pose.feetPosition
  const x = Math.floor(feet.x), y = Math.floor(feet.y), z = Math.floor(feet.z)
  const wall = observation.blocks.find((block) => block.position.y === y && Math.abs(block.position.x - x) + Math.abs(block.position.z - z) === 1)
  if (wall !== undefined) return act(context, context.before, { _tag: 'Break', target: wall.position })
  const [dx, dz] = HEADINGS[exploration.visited.length % HEADINGS.length]!
  return approach(context, ExplorationKey(`room:${x},${z}`), { x: x + 0.5 + dx * 2, z: z + 0.5 + dz * 2 })
}

const search = (context: Context, seen: AutopilotObservation, reason: GaveUpReason, gaveUp: AutopilotDecision): AutopilotDecision => {
  const { before, observation } = context
  const count = (item: string) => observation.storage.inventory.slots.reduce((sum, slot) => sum + (slot?.item === item ? slot.count : 0), 0)
  switch (reason) {
    case 'NoVisibleLog': return searchSurface(context, seen, { blocks: ['oak_log'] })
    case 'NoVisibleAnimal': {
      // Only wool is wanted for a bed; any of them will do for meat.
      const end = before.objective.end
      return searchSurface(context, seen, { kinds: end === 'shelter-or-bed' || end === 'morning' ? ['sheep'] : ANIMALS })
    }
    case 'NoVisibleGravel': return searchSurface(context, seen, { blocks: ['gravel'] })
    case 'NoVisibleStone': return digsStone(context, seen)
    case 'NoVisibleOre': return dig(context)
    case 'NoVisibleFluid': return count('water_bucket') > 0 ? gaveUp : searchSurface(context, seen, { blocks: ['water'] })
    case 'NoPlacementSpace':
    case 'NoWalkableFloor': return makeRoom(context)
    default: return gaveUp
  }
}

const reachable = (context: Context, seen: AutopilotObservation, memory: Inner, intent: AutopilotIntent): AutopilotDecision => {
  const feet = context.observation.pose.feetPosition
  if (intent._tag === 'Attack') {
    const target = seen.entities.find((entity) => entity.id === intent.target)
    if (target !== undefined && ANIMALS.includes(target.kind) && horizontal(feet, target.position) > Math.min(ATTACK_DISTANCE, DEFAULT_MELEE_REACH)) {
      return approach(context, entityKey(target.id), standoff(feet, target.position, ATTACK_STANDOFF))
    }
  }
  const station = intent._tag === 'Craft' || intent._tag === 'Smelt' ? intent.station : intent._tag === 'UseBlock' ? intent.target : undefined
  if (station !== undefined && !withinReach(context.observation, station)) {
    return approach(context, blockKey(station), standoff(feet, { x: station.x + 0.5, z: station.z + 0.5 }, BLOCK_STANDOFF))
  }
  return act(context, memory, intent)
}

type Decide = (memory: AutopilotMemory, observation: AutopilotObservation, lastOutcome: AutopilotOutcome | undefined) => AutopilotDecision

/**
 * Decide as `inner` does, but search where it gives up and retry where an action
 * failed. `inner` defaults to the stage rules; a chore passes its own.
 */
export const decideExploring = (memory: AutopilotMemory, observation: AutopilotObservation, lastOutcome: AutopilotOutcome | undefined, inner: Decide = decideAutopilot): AutopilotDecision => {
  const { exploration, ...kept } = memory
  if (exploration === undefined) return inner(memory, observation, lastOutcome)
  const last = exploration.last
  const selected = lastOutcome?._tag === 'Completed' ? lastOutcome.selected : undefined
  let current: Inner = selected === undefined ? kept : { ...kept, selected }
  let { failures, banned } = exploration
  // A walk that runs out of ticks is simply continued; whether it gets anywhere is judged by `approach`.
  const failed = lastOutcome !== undefined && lastOutcome._tag !== 'Completed' && !(lastOutcome._tag === 'TimedOut' && last?.intent._tag === 'Walk')
  let stairs = exploration.stairs
  if (failed && last !== undefined) {
    // The inner rules advance their phases without waiting for the result.
    current = { ...last.before, ...(current.selected === undefined ? {} : { selected: current.selected }) }
    if (last.key !== undefined) {
      const count = (failures[last.key] ?? 0) + 1
      failures = { ...failures, [last.key]: ExplorationCount(count % ATTEMPT_LIMIT) }
      if (count >= ATTEMPT_LIMIT) banned = { ...banned, [last.key]: SimulationTick(observation.tick + BAN_TICKS) }
      if (last.key.startsWith('stairs:') && stairs !== undefined) stairs = { ...stairs, heading: ((stairs.heading + 1) % HEADINGS.length) as Heading, refused: ExplorationCount(stairs.refused + 1) }
    }
  }
  const feet = observation.pose.feetPosition
  const here = regionKey(feet.dimension, Math.floor(feet.x / REGION_SIZE), Math.floor(feet.z / REGION_SIZE))
  const visited = exploration.visited.includes(here) ? exploration.visited : [...exploration.visited, here]
  const lowest = BlockAxis(Math.min(exploration.lowest ?? Math.floor(feet.y), Math.floor(feet.y)))
  // A step down that was taken clears the headings refused before it.
  if (stairs !== undefined && lowest < (exploration.lowest ?? lowest)) stairs = { ...stairs, refused: ExplorationCount(0) }
  const gathered = observation.storage.inventory.slots.flatMap((slot) => slot === undefined ? [] : [`${slot.item}=${slot.count}`]).join()
  const mark = ExplorationKey(`${gathered}|${visited.length}|${lowest}`)
  const progress = mark === exploration.progress.mark ? exploration.progress : { mark, tick: observation.tick }
  const stalled = ExplorationCount(last !== undefined && last.tick === observation.tick ? exploration.stalled + 1 : 0)
  const { stairs: _previous, ...rest } = exploration
  const updated: AutopilotExploration = { ...rest, failures, banned, visited, lowest, progress, stalled, places: remember(exploration, observation), ...(stairs === undefined ? {} : { stairs }) }
  const context: Context = { observation, exploration: updated, before: current }
  if (stalled >= STALL_LIMIT || observation.tick - progress.tick >= PROGRESS_LIMIT_TICKS) return exhausted(context)
  const seen = seenBy(observation, updated)
  const decision = inner({ ...current, exploration: updated }, seen, undefined)
  const { exploration: chosen = updated, ...next } = decision.memory
  const after: Context = { ...context, exploration: chosen }
  if (decision._tag === 'Finished') return { _tag: 'Finished', memory: { ...next, exploration: chosen } }
  if (decision._tag === 'Continue') return reachable(after, seen, next, decision.intent)
  return search(after, seen, decision.reason, { ...decision, memory: { ...decision.memory, exploration: chosen } })
}
