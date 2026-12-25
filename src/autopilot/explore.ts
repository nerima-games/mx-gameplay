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
import { DIG_FLOOR_Y, HEADINGS, cellBefore, fillStep, headingTowards, oppositeHeading, poolCellOf, stairStep, tunnelEnds, tunnelStep, type Column, type Heading } from './dig.js'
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

/** Stretches along the level one staircase may take to get past what it cannot cut. */
const SHIFT_LIMIT = 16
/** Each stretch is a step longer than the last, up to this: a cave may be wide, and looking under every step breaks the floor. */
const STRETCH_LIMIT = 8
/** Pool squares tunnelled through before the search for ore, or for lava, ends. */
const ORE_CELLS = 4
const LAVA_CELLS = 2
/** From a staircase, a station further off than this is not worth going back to. */
const STATION_RISE = 12
const STATION_RANGE = 16
/** Where nothing further off than this is in sight, there is no open sky. */
const ENCLOSED_RANGE = 16
/** Further down a staircase than this, a wide view is only a cave. */
const SHAFT_DEPTH = 10
/** How far up the first way out of a hollow is cut, and the furthest any is; each is twice as high as the one before. */
const ESCAPE_RISE = 8
const ESCAPE_RISE_LIMIT = 64
/** Lava seen this close is walled off before it runs any nearer. */
const SEAL_RANGE = 4
/** Remembered lava that is still out of sight from here is gone. */
const LAVA_ARRIVAL = 1.5
const FOREVER = SimulationTick(Number.MAX_SAFE_INTEGER)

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
  /** The target being walked to, and how near each one walked to has been, to tell whether that gets anywhere. */
  approach?: Readonly<{ key: ExplorationKey; tried: Readonly<Record<ExplorationKey, Readonly<{ best: ExplorationDistance; misses: ExplorationCount; escaped?: true }>>> }>
  stalled: ExplorationCount
  /** When something was last newly gathered, visited or dug, and the most held of each item: handling the same blocks again is no headway. */
  progress: Readonly<{ mark: ExplorationKey; tick: SimulationTick; most?: Readonly<Record<ExplorationKey, ExplorationCount>> }>
  /** The staircase in use: the level it was begun on, the way it goes down and the steps left along the level. One cut to escape a hollow only goes up to its top. */
  stairs?: Readonly<{ top: BlockAxis; heading: Heading; refused: ExplorationCount; shifts?: ExplorationCount; ahead?: ExplorationCount; escape?: true }>
  lowest?: BlockAxis
  /** The highest level since the lowest one was reached, so that climbing out counts as getting somewhere. */
  highest?: BlockAxis
  /** The level search at the bottom: the squares gone through, the last being the one under way, and the line end made for. */
  tunnel?: Readonly<{ cells: ReadonlyArray<Column>; from: Column; next: ExplorationCount }>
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

const typeOf = (block: Block): string => String(Result.getOrThrow(blockTypeOfId(block.block)))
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
  const feet = observation.pose.feetPosition
  const worthwhile = (cell: BlockPosition) => !below(observation, exploration) || (Math.abs(cell.y - feet.y) <= STATION_RISE && horizontal(feet, cell) <= STATION_RANGE)
  const stations = STATIONS.flatMap(({ type, block }) => {
    const cell = exploration.places[ExplorationKey(`${feet.dimension}:${type}`)]
    return cell === undefined || !worthwhile(cell) || observation.blocks.some((found) => found.block === block) ? [] : [{ position: cell, block }]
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
    // Lava is poured on through the cell it is seen by, so that cell failing rules it out as well.
    blocks: [...observation.blocks, ...stations].filter((block) => !banned(blockKey(block.position)) && (block.block !== LAVA || !banned(blockKey(cellBefore(feet, block.position))))),
    entities: observation.entities.filter((entity) => !banned(entityKey(entity.id))),
  }
}

/** Down a staircase, short of the level it was begun on. */
const below = (observation: AutopilotObservation, exploration: AutopilotExploration): boolean =>
  exploration.stairs !== undefined && Math.floor(observation.pose.feetPosition.y) < exploration.stairs.top

/** The staircase dug on the way down, if there is one. */
const shaftOf = ({ stairs }: AutopilotExploration): AutopilotExploration['stairs'] => stairs?.escape === true ? undefined : stairs

/** The heading that leads most nearly from one point to another. */
const headingOf = (from: Point, to: Point): Heading => {
  const dx = to.x - from.x, dz = to.z - from.z
  if (Math.abs(dx) >= Math.abs(dz)) return dx >= 0 ? 0 : 2
  return dz >= 0 ? 1 : 3
}

const LAVA = Option.getOrThrow(blockIdOf('lava'))
const lavaKey = (observation: AutopilotObservation): ExplorationKey => ExplorationKey(`${observation.pose.feetPosition.dimension}:lava`)

const STATIONS = (['crafting_table', 'furnace'] as const).map((type) => ({ type, block: Option.getOrThrow(blockIdOf(type)) }))

const remember = (exploration: AutopilotExploration, observation: AutopilotObservation): AutopilotExploration['places'] => {
  const dimension = observation.pose.feetPosition.dimension
  const places = { ...exploration.places }
  for (const block of observation.blocks) {
    const station = STATIONS.find((candidate) => candidate.block === block.block)
    if (station !== undefined) places[ExplorationKey(`${dimension}:${station.type}`)] = block.position
    if (block.block === LAVA) places[lavaKey(observation)] = block.position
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

const inHand = ({ observation, before }: Context) =>
  before.selected?._tag === 'Inventory' ? observation.storage.inventory.slots[before.selected.slotIndex]?.item : undefined

const exhausted = ({ exploration, before }: Context): AutopilotDecision => ({ _tag: 'GaveUp', memory: { ...before, exploration }, reason: 'SearchExhausted' })

const standoff = (feet: Point, target: Point, distance: number): Point => {
  const length = horizontal(feet, target)
  if (length <= distance) return target
  return { x: target.x - (target.x - feet.x) / length * distance, z: target.z - (target.z - feet.z) / length * distance }
}

/** Cut or take one step of a staircase, turning when this heading will not do. */
const takeStairs = (context: Context, direction: 'down' | 'up', { ahead = ExplorationCount(0), ...stairs }: NonNullable<AutopilotExploration['stairs']>, keep = false): AutopilotDecision => {
  const { observation, before } = context
  const selected = inHand(context)
  const onward = direction === 'down' && ahead > 0 ? tunnelStep(observation, stairs.heading, selected) : undefined
  if (onward?._tag === 'Act') {
    const walks = onward.intent._tag === 'Walk'
    const next = { ...stairs, ahead: ExplorationCount(walks ? ahead - 1 : ahead) }
    return act({ ...context, exploration: { ...context.exploration, stairs: next } }, before, onward.intent, ExplorationKey(`stairs:along:${ahead}`))
  }
  let heading = stairs.heading
  let refused: number = stairs.refused
  for (; refused < HEADINGS.length; refused += 1) {
    // Going up retraces the way down first.
    const taken = direction === 'down' ? heading : oppositeHeading(heading)
    const step = stairStep(observation, direction, taken, selected, keep)
    const turned = ((heading + 1) % HEADINGS.length) as Heading
    if (step._tag === 'Act') {
      // Laying the floor again is the last thing done about a heading.
      const next = step.intent._tag === 'Place' ? { ...stairs, heading: turned, refused: ExplorationCount(refused + 1) } : { ...stairs, heading, refused: ExplorationCount(refused) }
      const steps = step.intent._tag === 'Walk' && Math.floor(step.intent.destination.y) !== Math.floor(observation.pose.feetPosition.y)
      return act({ ...context, exploration: { ...context.exploration, stairs: next } }, before, step.intent, steps ? ExplorationKey(`stairs:${cellKey(step.intent.destination)}`) : undefined)
    }
    heading = turned
  }
  // Nothing goes this way from here, so go on from a little further along, turning back only at a dead end.
  const shifts = stairs.shifts ?? 0
  // Bedrock lies under the whole world, so there is no way past it to look for; and in the open a hollow is already behind.
  const turns = stairs.escape === true || observation.blocks.some((block) => typeOf(block) === 'bedrock') ? [] : [0, 1, 3, 2]
  for (const turn of turns) {
    const along = ((heading + turn) % HEADINGS.length) as Heading
    const step = tunnelStep(observation, along, selected)
    if (step._tag === 'Refused' || shifts >= SHIFT_LIMIT) continue
    const walks = step.intent._tag === 'Walk'
    const next = { ...stairs, heading: along, refused: ExplorationCount(walks ? 0 : HEADINGS.length), shifts: ExplorationCount(walks ? shifts + 1 : shifts), ahead: ExplorationCount(walks ? Math.min(shifts, STRETCH_LIMIT) : 0) }
    return act({ ...context, exploration: { ...context.exploration, stairs: next } }, before, step.intent, step.intent._tag === 'Break' ? undefined : ExplorationKey(`stairs:${shifts},${along}`))
  }
  return exhausted(context)
}

/**
 * Walk towards a point on behalf of `key`. A walk that keeps coming no nearer
 * bans its target, so the caller sees the next one; before a region is given up,
 * a way out of the hollow the player may stand in is cut towards it.
 */
const approach = (context: Context, key: ExplorationKey, point: Point): AutopilotDecision => {
  const { observation, exploration, before } = context
  const feet = observation.pose.feetPosition
  const distance = horizontal(feet, point)
  const tried = exploration.approach?.tried ?? {}
  const previous = tried[key]
  const nearer = previous === undefined || distance < previous.best - 1
  const next = { ...previous, best: nearer ? ExplorationDistance(distance) : previous.best, misses: ExplorationCount(nearer ? 0 : previous.misses + 1) }
  const hopeless = next.misses >= ATTEMPT_LIMIT
  if (hopeless && key.startsWith('region:') && next.escaped !== true) {
    const begun: AutopilotExploration = { ...exploration, approach: { key, tried: { ...tried, [key]: { ...next, misses: ExplorationCount(0), escaped: true } } } }
    const rise = Math.min(ESCAPE_RISE * 2 ** Object.values(tried).filter(({ escaped }) => escaped).length, ESCAPE_RISE_LIMIT)
    const out = takeStairs({ ...context, exploration: begun }, 'up', { top: BlockAxis(Math.floor(feet.y) + rise), heading: oppositeHeading(headingOf(feet, point)), refused: ExplorationCount(0), escape: true })
    if (out._tag === 'Continue') return out
  }
  // A region that cannot be walked to is given up for good, without counting as visited.
  const until = key.startsWith('region:') ? FOREVER : SimulationTick(observation.tick + BAN_TICKS)
  const updated: AutopilotExploration = {
    ...exploration,
    // Once the ban is over, the target is judged afresh.
    approach: { key, tried: { ...tried, [key]: hopeless ? { ...next, misses: ExplorationCount(0) } : next } },
    ...(hopeless ? { banned: { ...exploration.banned, [key]: until } } : {}),
  }
  return act({ ...context, exploration: updated }, before, { _tag: 'Walk', destination: position(PositionAxis(point.x), PositionAxis(feet.y), PositionAxis(point.z)) }, key)
}

const columnOf = (observation: AutopilotObservation): Column => ({ x: BlockAxis(Math.floor(observation.pose.feetPosition.x)), z: BlockAxis(Math.floor(observation.pose.feetPosition.z)) })
const columnKey = (way: 'tunnel' | 'reach', { x, z }: Point): ExplorationKey => ExplorationKey(`${way}:${x},${z}`)

/** Cut or take one level step towards a column, around whatever cannot be gone through. Undefined when there is no way. */
const advance = (context: Context, way: 'tunnel' | 'reach', target: Column): AutopilotDecision | undefined => {
  const { observation, before } = context
  const from = columnOf(observation)
  let banned = context.exploration.banned
  const barred = (column: Column) => (banned[columnKey(way, column)] ?? 0) > observation.tick
  for (let tried = 0; tried < HEADINGS.length; tried += 1) {
    const heading = barred(target) ? undefined : headingTowards(from, target, barred)
    if (heading === undefined) return undefined
    const step = tunnelStep(observation, heading, inHand(context))
    const key = columnKey(way, { x: from.x + HEADINGS[heading][0], z: from.z + HEADINGS[heading][1] })
    if (step._tag === 'Act') return act({ ...context, exploration: { ...context.exploration, banned } }, before, step.intent, key)
    banned = { ...banned, [key]: SimulationTick(observation.tick + BAN_TICKS) }
  }
  return undefined
}

/** Go along the lines of one pool square after another. */
const tunnel = (context: Context, limit: number): AutopilotDecision => {
  const here = columnOf(context.observation)
  let search: NonNullable<AutopilotExploration['tunnel']> = context.exploration.tunnel ?? { cells: [poolCellOf(here)], from: here, next: ExplorationCount(0) }
  for (;;) {
    const cell = search.cells[search.cells.length - 1]!
    const ends = tunnelEnds(cell, search.from)
    for (let next = search.next as number; next < ends.length; next += 1) {
      const end = ends[next]!
      if (end.x === here.x && end.z === here.z) continue
      const step = advance({ ...context, exploration: { ...context.exploration, tunnel: { ...search, next: ExplorationCount(next) } } }, 'tunnel', end)
      if (step !== undefined) return step
    }
    if (search.cells.length >= limit) return exhausted(context)
    search = { cells: [...search.cells, { x: BlockAxis(cell.x + 1), z: cell.z }], from: here, next: ExplorationCount(0) }
  }
}

const dig = (context: Context, limit: number, keep = false): AutopilotDecision => {
  const { observation, exploration } = context
  const y = Math.floor(observation.pose.feetPosition.y)
  if (y <= DIG_FLOOR_Y) return tunnel(context, limit)
  const stairs = shaftOf(exploration)
  return takeStairs(context, 'down', stairs !== undefined && y <= stairs.top ? stairs : { top: BlockAxis(y), heading: 0, refused: ExplorationCount(0) }, keep)
}

/** With water in hand, go to the lava seen before, or else look for some. */
const digToLava = (context: Context): AutopilotDecision => {
  const { observation, exploration } = context
  const key = lavaKey(observation)
  const lava = exploration.places[key]
  if (lava === undefined || Math.floor(observation.pose.feetPosition.y) > DIG_FLOOR_Y) return dig(context, LAVA_CELLS)
  const step = horizontal(columnOf(observation), lava) <= LAVA_ARRIVAL ? undefined : advance(context, 'reach', lava)
  if (step !== undefined) return step
  const { [key]: _gone, ...places } = exploration.places
  return dig({ ...context, exploration: { ...exploration, places } }, LAVA_CELLS)
}

/** Wall off lava that has come into sight, and never open that way again. */
const seal = (context: Context): AutopilotDecision | undefined => {
  const { observation, exploration, before } = context
  if (!below(observation, exploration) || before.objective.end === 'obsidian') return undefined
  const feet = observation.pose.feetPosition
  const here = columnOf(observation)
  const away = ({ position: at }: Block) => Math.hypot(at.x + 0.5 - feet.x, at.y - feet.y, at.z + 0.5 - feet.z)
  const lava = observation.blocks.filter((block) => block.block === LAVA && away(block) <= SEAL_RANGE).sort((a, b) => away(a) - away(b))[0]
  if (lava === undefined) return undefined
  const cell = cellBefore(feet, lava.position)
  const key = ExplorationKey(`seal:${cellKey(cell)}`)
  if ((exploration.banned[key] ?? 0) > observation.tick || (cell.x === here.x && cell.z === here.z) || observation.blocks.some((block) => cellKey(block.position) === cellKey(cell))) return undefined
  const step = fillStep(observation, inHand(context), cell)
  if (step._tag === 'Refused') return undefined
  if (step.intent._tag !== 'Place') return act(context, before, step.intent)
  const banned = { ...exploration.banned, [columnKey('tunnel', cell)]: FOREVER, [columnKey('tunnel', lava.position)]: FOREVER }
  const { ahead: _ahead, ...stairs } = exploration.stairs!
  const turned = { ...stairs, heading: ((stairs.heading + 1) % HEADINGS.length) as Heading }
  return act({ ...context, exploration: { ...exploration, banned, stairs: turned } }, before, step.intent, key)
}

/** Whether the way to anything on the surface starts with a climb: at the bottom of a staircase, or inside a hill. */
const sunken = (observation: AutopilotObservation, stairs: NonNullable<AutopilotExploration['stairs']>): boolean => {
  const feet = observation.pose.feetPosition
  const y = Math.floor(feet.y)
  if (stairs.escape === true) return y < stairs.top
  if (y < stairs.top - SHAFT_DEPTH) return true
  const blocks = observation.distant?.blocks ?? []
  return blocks.length === 0 ? y < stairs.top : blocks.every((block) => horizontal(feet, block.position) <= ENCLOSED_RANGE)
}

/** Walk to the nearest thing wanted that is seen far off, or else to the nearest region not yet visited. */
const searchSurface = (from: Context, seen: AutopilotObservation, wanted: Readonly<{ blocks?: ReadonlyArray<string>; kinds?: ReadonlyArray<string> }>): AutopilotDecision => {
  const { observation } = from
  const feet = observation.pose.feetPosition
  const { stairs, lowest: _lowest, highest: _highest, ...above } = from.exploration
  if (stairs !== undefined && sunken(observation, stairs)) {
    const climb = takeStairs(from, 'up', stairs)
    if (climb._tag === 'Continue' || (stairs.escape !== true && below(observation, from.exploration))) return climb
  }
  const context: Context = { ...from, exploration: above }
  const { exploration } = context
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
  const beside = seen.blocks.find((block) => typeOf(block) === 'stone' && block.position.y === y - 1 && Math.abs(block.position.x - x) + Math.abs(block.position.z - z) === 1)
  // The stage rules have taken a pickaxe in hand for the stone, and would only take it back.
  return beside === undefined ? dig(context, ORE_CELLS, true) : act(context, context.before, { _tag: 'Break', target: beside.position })
}

/** Make somewhere to put a block down: cut a wall beside the player, or else move. */
const makeRoom = (context: Context, seen: AutopilotObservation): AutopilotDecision => {
  const { observation, exploration } = context
  const feet = observation.pose.feetPosition
  const x = Math.floor(feet.x), y = Math.floor(feet.y), z = Math.floor(feet.z)
  const wall = seen.blocks.find((block) => block.position.y === y && Math.abs(block.position.x - x) + Math.abs(block.position.z - z) === 1)
  if (wall !== undefined) return act(context, context.before, { _tag: 'Break', target: wall.position })
  const [dx, dz] = HEADINGS[exploration.visited.length % HEADINGS.length]!
  const key = ExplorationKey(`room:${x},${z}`)
  // On a ledge there is nowhere to walk to, but a floor can be laid.
  if ((exploration.banned[key] ?? 0) > observation.tick) return advance(context, 'reach', { x: BlockAxis(x + dx * 2), z: BlockAxis(z + dz * 2) }) ?? exhausted(context)
  return approach(context, key, { x: x + 0.5 + dx * 2, z: z + 0.5 + dz * 2 })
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
    case 'NoVisibleOre': return dig(context, ORE_CELLS)
    case 'NoVisibleFluid':
      if (count('water_bucket') === 0) return searchSurface(context, seen, { blocks: ['water'] })
      return before.objective.end === 'obsidian' ? digToLava(context) : gaveUp
    case 'NoPlacementSpace':
    case 'NoWalkableFloor': return makeRoom(context, seen)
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
    const stairs = shaftOf(context.exploration)
    if (stairs !== undefined && Math.floor(feet.y) < station.y && sunken(context.observation, stairs)) return takeStairs(context, 'up', stairs)
    return approach(context, blockKey(station), standoff(feet, { x: station.x + 0.5, z: station.z + 0.5 }, BLOCK_STANDOFF))
  }
  return act(context, memory, intent)
}

/** `sighted` is the observation with the banned targets still in it. */
type Decide = (memory: AutopilotMemory, observation: AutopilotObservation, lastOutcome: AutopilotOutcome | undefined, sighted: AutopilotObservation) => AutopilotDecision

/**
 * Decide as `inner` does, but search where it gives up and retry where an action
 * failed. `inner` defaults to the stage rules; a chore passes its own.
 */
export const decideExploring = (memory: AutopilotMemory, observation: AutopilotObservation, lastOutcome: AutopilotOutcome | undefined, inner: Decide = decideAutopilot): AutopilotDecision => {
  const { exploration, ...kept } = memory
  if (exploration === undefined) return inner(memory, observation, lastOutcome, observation)
  const last = exploration.last
  const selected = lastOutcome?._tag === 'Completed' ? lastOutcome.selected : undefined
  let current: Inner = selected === undefined ? kept : { ...kept, selected }
  let { failures, banned } = exploration
  // A walk that runs out of ticks is simply continued; whether it gets anywhere is judged by `approach`.
  const digging = ['stairs:', 'tunnel:', 'reach:'].some((prefix) => last?.key?.startsWith(prefix) === true)
  // A step counts as taken only on the level it leads to; the walk itself judges by the column alone.
  const short = last?.key?.startsWith('stairs:') === true && last.intent._tag === 'Walk' && Math.abs(Math.floor(last.intent.destination.y) - Math.floor(observation.pose.feetPosition.y)) === 1
  const failed = short || lastOutcome !== undefined && lastOutcome._tag !== 'Completed' && !(lastOutcome._tag === 'TimedOut' && last?.intent._tag === 'Walk' && !digging)
  let stairs = exploration.stairs
  if (failed && last !== undefined) {
    // The inner rules advance their phases without waiting for the result.
    current = { ...last.before, ...(current.selected === undefined ? {} : { selected: current.selected }) }
    if (last.key !== undefined) {
      const count = (failures[last.key] ?? 0) + 1
      // A block that has nothing in sight to be put against will not have it on the next try either.
      const limit = last.intent._tag === 'Place' && (digging || last.key.startsWith('seal:')) ? 1 : ATTEMPT_LIMIT
      failures = { ...failures, [last.key]: ExplorationCount(count % limit) }
      if (count >= limit) banned = { ...banned, [last.key]: SimulationTick(observation.tick + BAN_TICKS) }
      if (last.key.startsWith('stairs:') && stairs !== undefined) {
        const { ahead: _ahead, ...halted } = stairs
        stairs = { ...halted, heading: ((stairs.heading + 1) % HEADINGS.length) as Heading, refused: ExplorationCount(stairs.refused + 1) }
      }
    }
  } else if (stairs !== undefined && last?.key?.startsWith('stairs:') === true && last.intent._tag !== 'Place') stairs = { ...stairs, refused: ExplorationCount(0) }
  const feet = observation.pose.feetPosition
  const here = regionKey(feet.dimension, Math.floor(feet.x / REGION_SIZE), Math.floor(feet.z / REGION_SIZE))
  const visited = exploration.visited.includes(here) ? exploration.visited : [...exploration.visited, here]
  const level = Math.floor(feet.y)
  const lowest = BlockAxis(Math.min(exploration.lowest ?? level, level))
  // Only a new lowest level starts the count of the climb again: going back down to the last one is no headway.
  const highest = BlockAxis(level < (exploration.lowest ?? level) ? level : Math.max(exploration.highest ?? level, level))
  // A step down that was taken clears the headings refused before it, and the stretches gone to find it.
  if (stairs !== undefined && lowest < (exploration.lowest ?? lowest)) {
    const { shifts: _shifts, ...deeper } = stairs
    stairs = { ...deeper, refused: ExplorationCount(0) }
  }
  const held: Record<string, number> = {}
  for (const slot of observation.storage.inventory.slots) if (slot !== undefined) held[slot.item] = (held[slot.item] ?? 0) + slot.count
  const most: Record<ExplorationKey, ExplorationCount> = { ...exploration.progress.most }
  for (const [item, amount] of Object.entries(held)) most[ExplorationKey(item)] = ExplorationCount(Math.max(most[ExplorationKey(item)] ?? 0, amount))
  const gathered = Object.entries(most).map(([item, amount]) => `${item}=${amount}`).join()
  // On the surface the level changes with every hop.
  const depth = stairs === undefined ? '' : `${lowest},${highest}`
  const mark = ExplorationKey(`${gathered}|${visited.length}|${depth}`)
  const progress = mark === exploration.progress.mark ? exploration.progress : { mark, tick: observation.tick, most }
  const stalled = ExplorationCount(last !== undefined && last.tick === observation.tick ? exploration.stalled + 1 : 0)
  const { stairs: _previous, ...rest } = exploration
  const updated: AutopilotExploration = { ...rest, failures, banned, visited, lowest, highest, progress, stalled, places: remember(exploration, observation), ...(stairs === undefined ? {} : { stairs }) }
  const context: Context = { observation, exploration: updated, before: current }
  if (stalled >= STALL_LIMIT || observation.tick - progress.tick >= PROGRESS_LIMIT_TICKS) return exhausted(context)
  const sealing = seal(context)
  if (sealing !== undefined) return sealing
  const seen = seenBy(observation, updated)
  const remembered: AutopilotMemory = { ...current, exploration: updated }
  let decision = inner(remembered, seen, undefined, observation)
  if (decision._tag === 'Continue' && decision.intent._tag === 'Select' && last?.intent._tag === 'Select' && last.tick === observation.tick) {
    // The search took something else in hand for its next step; going back and forth would take no time, and so never end.
    const satisfied = inner({ ...remembered, selected: decision.intent.location }, seen, undefined, observation)
    if (satisfied._tag === 'GaveUp') decision = { ...satisfied, memory: remembered }
  }
  const { exploration: chosen = updated, ...next } = decision.memory
  const after: Context = { ...context, exploration: chosen }
  if (decision._tag === 'Finished') return { _tag: 'Finished', memory: { ...next, exploration: chosen } }
  if (decision._tag === 'Continue') return reachable(after, seen, next, decision.intent)
  return search(after, seen, decision.reason, { ...decision, memory: { ...decision.memory, exploration: chosen } })
}
