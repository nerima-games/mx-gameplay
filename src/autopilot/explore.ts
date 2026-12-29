/**
 * The exploring layer around `decideAutopilot`: it turns "nothing in sight" into
 * a search and a failed action into a bounded retry. A memory without
 * `exploration` gets exactly the inner decision.
 */
import { BlockAxis, NonNegativeTickCount, PositionAxis, SimulationTick, blockIdOf, blockPosition, blockTypeOfId, position, resolvedBlockOfId, type BlockPosition, type EntityId } from '@nerima-games/mc-kernel'
import { STRONGHOLD_FLOOR_Y } from '@nerima-games/mc-worldgen'
import { Brand, Option, Result } from 'effect'
import { withinBlockReach } from '../domain/interactions/block-reach.js'
import { DEFAULT_MELEE_REACH } from '../domain/interactions/melee-attack.js'
import { betterWeapon } from './stages/a.js'
import { ENDER_EYE_GOAL } from './stages/d.js'
import { decideAutopilot, type AutopilotDecision, type AutopilotMemory } from './decide.js'
import { buriedCell, cut, cuttable, DIG_FLOOR_Y, HEADINGS, cellBefore, fillStep, gatherStep, headingTowards, floods, looseOverhead, oppositeHeading, poolCellOf, roomStep, stairStep, tunnelEnds, tunnelStep, type Column, type Heading } from './dig.js'
import { enterFortress, FORTRESS_STOCK, FortressCount, fortressStock, leaveFortress, type Fortress, type FortressStep } from './fortress.js'
import type { AutopilotIntent, AutopilotOutcome } from './intent.js'
import type { AutopilotObservation } from './observation.js'
import { LOG_TYPES } from './logs.js'

/** Side of the square cells the surface search visits one by one. */
const REGION_SIZE = 16
/** No region whose middle is further than this from where the search began is visited. */
export const SEARCH_RADIUS = 256
/** Failures of one action on one target, or walks towards it that came no nearer, before it is left alone. */
const ATTEMPT_LIMIT = 3
const BAN_TICKS = 600
/** Longer than an enderman stays angry. */
const SHUN_TICKS = 1200
/** Nothing gathered, visited or dug for this long ends the search. */
const PROGRESS_LIMIT_TICKS = 6000
/** Waiting beside a bed gathers nothing, and night is never a day off. */
const NIGHTFALL_LIMIT_TICKS = 24_000
/** An interruption counts towards that for no longer than this: a night is not spent searching. */
const INTERRUPTION_TICKS = 200
/** Below, coming to a region is headway this many times: what is hunted moves, but going to and fro must end. */
const ARRIVAL_LIMIT = 2
/** So many endermen killed in one hunt are headway, whether or not they dropped anything; the search still has to end. */
const KILL_LIMIT = 40
/** Decisions in a row that advance no tick; a tick limit alone never stops those. */
const STALL_LIMIT = 20
/** Attacking from this close leaves the drop within pickup range. */
const ATTACK_DISTANCE = 1.5
const ATTACK_STANDOFF = 0.75
/** A distant block is approached to here, where the close observation sees it. */
const BLOCK_STANDOFF = 2

/** Stretches along the level one staircase may take to get past what it cannot cut. */
const SHIFT_LIMIT = 16
/** After that many it is begun again this far off to one side, and so many times at one level before it is given up. */
const RECUT_DISTANCE = 32
export const RECUT_LIMIT = 3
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
/** How far to go at one level, through walls and over gaps, before trying to walk again. */
const CROSSING = 16
/** Lava seen this close is walled off before it runs any nearer. */
const SEAL_RANGE = 4
/** Remembered lava that is still out of sight from here is gone. */
const LAVA_ARRIVAL = 1.5
const FOREVER = SimulationTick(Number.MAX_SAFE_INTEGER)

/** A gate comes out at the level it was built at, and the ground below lies around this one, just above the lava. Higher up there is nothing to step out onto. */
const GATE_LEVEL = 33
/** A gate no more steps off than this, besides one for each block it lies below, is dug to. */
const GATE_STEPS = 5
/** One wait inside a gate for it to carry the player over. */
const GATE_WAIT_TICKS = 20
/** Underground beneath this level, where the view is closed in as well. */
const SURFACE_LEVEL = 60
/** Rock lies over the next room when it is cut this far from the last. */
const ROOM_STEP = 5
const GATE_STAGES: ReadonlyArray<string> = ['portal-frame', 'enter-nether']
const STRONGHOLD_STAGES: ReadonlyArray<string> = ['stronghold', 'insert-eye', 'enter-end']

/** Mobs are looked for this far from the gate, so that the way back stays short. */
const HUNT_RADIUS = 64
/** Blazes keep to fortresses. One stands somewhere about the middle of about every third square of 256 blocks, and from the middle its walls are in sight. */
const FORTRESS_STRIDE = 256 / REGION_SIZE
const FORTRESS_RADIUS = 560
/** This near the middle of a cell beside the wall, it is climbed. */
const WALL_ARRIVAL = 1.6
const BLAZE_STAGES: ReadonlyArray<string> = ['defeat-blaze', 'blaze-rods', 'blaze-powder']
const QUARRY: ReadonlyArray<string> = ['blaze', 'enderman']

/** The second eye is thrown from about this far off, half aside and half along the way the first one flew. */
const ASIDE_DISTANCE = 100
/** This far off the first bearing, a second one crosses it at a usable angle. */
const ASIDE_OFFSET = 60
/** Bearings closer than a degree cross nowhere in particular. */
const LEAST_CROSSING = Math.sin(Math.PI / 180)
const PORTAL_FLOOR_Y = STRONGHOLD_FLOOR_Y + 1
/** The walls stand six from the middle; the way down ends outside them. */
const PORTAL_CLEARANCE = 7
/** Between the walls and the frames, clear of the lava on the other two sides. */
const PORTAL_APPROACH = 4
const ENTRY_DISTANCE = 2

const ANIMALS: ReadonlyArray<string> = ['cow', 'pig', 'chicken', 'sheep']

type Inner = Omit<AutopilotMemory, 'exploration'>
type Point = Readonly<{ x: number; z: number }>
type GaveUpReason = Extract<AutopilotDecision, { readonly _tag: 'GaveUp' }>['reason']
type Block = AutopilotObservation['blocks'][number]

/** Where an eye was thrown from and the way it flew. */
type Sighting = Readonly<{ origin: Point; bearing: Point }>

/** Names a region, a target, a remembered station or a state of progress. */
export type ExplorationKey = string & Brand.Brand<'ExplorationKey'>
export const ExplorationKey: Brand.Constructor<ExplorationKey> = Brand.nominal<ExplorationKey>()
export type ExplorationCount = number & Brand.Brand<'ExplorationCount'>
export const ExplorationCount: Brand.Constructor<ExplorationCount> = Brand.nominal<ExplorationCount>()
/** Horizontal distance in blocks. */
export type ExplorationDistance = number & Brand.Brand<'ExplorationDistance'>
export const ExplorationDistance: Brand.Constructor<ExplorationDistance> = Brand.nominal<ExplorationDistance>()
/** An enderman this near joins a fight with another, and only one can be held off by looking at it. */
export const COMPANY_DISTANCE: ExplorationDistance = ExplorationDistance(16)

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
  /** When something was last newly gathered, visited or dug, and the most held of each item: handling the same blocks again is no headway. After an interruption, also when the last decision before it was made. In the nether, also how often each region has been come to, the one the player is in and how many endermen were killed. */
  progress: Readonly<{ mark: ExplorationKey; tick: SimulationTick; most?: Readonly<Record<ExplorationKey, ExplorationCount>>; left?: SimulationTick; arrivals?: Readonly<Record<ExplorationKey, ExplorationCount>>; region?: ExplorationKey; kills?: ExplorationCount }>
  /** The staircase in use: the level it was begun on, the way it goes down and the steps left along the level. One cut to escape a hollow only goes up to its top. */
  stairs?: Readonly<{ top: BlockAxis; heading: Heading; refused: ExplorationCount; shifts?: ExplorationCount; recuts?: ExplorationCount; ahead?: ExplorationCount; escape?: true }>
  lowest?: BlockAxis
  /** The highest level since the lowest one was reached, so that climbing out counts as getting somewhere. */
  highest?: BlockAxis
  /** The level search at the bottom: the squares gone through, the last being the one under way, and the line end made for. */
  tunnel?: Readonly<{ cells: ReadonlyArray<Column>; from: Column; next: ExplorationCount }>
  /** Where the one last fled from stood; for a while nothing on that side is made for. */
  shunned?: Readonly<{ at: Point; until: SimulationTick }>
  /** The mob last struck and where it stood, to pick up what it drops. */
  quarry?: Readonly<{ id: EntityId; at: Point }>
  /** Where the last room was cut for a portal; it did not do, or the portal would stand. */
  room?: BlockPosition
  /** The first throw of an eye, whether a second one was thrown, the middle of the portal where the two crossed, and whether the way down to it is begun. */
  stronghold?: Readonly<{ first: Sighting; second?: true; center?: Column; dug?: true }>
  /** The fortress being gone into, until the ground outside is reached again. */
  fortress?: Fortress
  /** How many items the furnace was given in one go. */
  batch?: ExplorationCount
  /** When the load in the furnace is done; a wait for it may be cut short. */
  ready?: SimulationTick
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

const killsAfter = ({ kills }: AutopilotExploration['progress'], outcome: AutopilotOutcome | undefined): ExplorationCount =>
  ExplorationCount(Math.min((kills ?? 0) + (outcome?._tag === 'Completed' && outcome.killed === true ? 1 : 0), KILL_LIMIT))

/** Count the kill of a last action that was interrupted before the next decision could. */
export const countKill = (memory: AutopilotMemory, outcome: AutopilotOutcome | undefined): AutopilotMemory => {
  const { exploration } = memory
  return exploration === undefined ? memory : { ...memory, exploration: { ...exploration, progress: { ...exploration.progress, kills: killsAfter(exploration.progress, outcome) } } }
}

/** Go on counting how long there has been no headway where an interruption left off. */
export const resumeProgress = (interrupted: AutopilotExploration, restarted: AutopilotExploration): AutopilotExploration => {
  const { progress, last, highest } = interrupted
  const left = last?.tick ?? progress.left
  if (left === undefined) return restarted
  return { ...restarted, progress: { ...progress, left }, ...(highest === undefined ? {} : { highest }) }
}

const typeOf = (block: Block): string => String(Result.getOrThrow(blockTypeOfId(block.block)))
const cellKey = ({ x, y, z }: Readonly<{ x: number; y: number; z: number }>): string => `${x},${y},${z}`
const blockKey = (cell: Readonly<{ x: number; y: number; z: number }>): ExplorationKey => ExplorationKey(`block:${cellKey(cell)}`)
/** Cutting a wall for something to lay floors with is part of the way across. */
const wallKey = (cell: BlockPosition): ExplorationKey => ExplorationKey(`reach:wall:${cellKey(cell)}`)
const entityKey = (id: string): ExplorationKey => ExplorationKey(`entity:${id}`)
const regionKey = (dimension: string, rx: number, rz: number): ExplorationKey => ExplorationKey(`region:${dimension}:${rx},${rz}`)

/** Stay away for a while from the endermen fled from, from where they stood, and from where the way led that met them, unless that is a gate or a station. */
export const shunEndermen = (memory: AutopilotMemory, interrupted: AutopilotMemory, met: AutopilotObservation, tick: SimulationTick): AutopilotMemory => {
  const { exploration } = memory
  const led = interrupted.exploration?.approach?.key
  const endermen = [...met.entities, ...(met.distant?.entities ?? [])].filter(({ kind }) => kind === 'enderman')
  if (exploration === undefined || endermen.length === 0) return memory
  const keys = [
    ...(led === undefined || led.startsWith('block:') ? [] : [led]),
    ...endermen.flatMap(({ id, position: at }) => [entityKey(id), regionKey(met.pose.feetPosition.dimension, Math.floor(at.x / REGION_SIZE), Math.floor(at.z / REGION_SIZE))]),
  ]
  const until = (key: ExplorationKey) => SimulationTick(Math.max(exploration.banned[key] ?? 0, tick + SHUN_TICKS))
  return { ...memory, exploration: { ...exploration, banned: { ...exploration.banned, ...Object.fromEntries(keys.map((key) => [key, until(key)])) } } }
}

type Mob = AutopilotObservation['entities'][number]

/** Make for nothing on the side of the one fled from for a while. Below there is too little ground for that. */
export const shunSide = (memory: AutopilotMemory, { position: at }: Mob, tick: SimulationTick): AutopilotMemory =>
  memory.exploration === undefined || at.dimension !== 'overworld' ? memory
    : { ...memory, exploration: { ...memory.exploration, shunned: { at: { x: at.x, z: at.z }, until: SimulationTick(tick + SHUN_TICKS) } } }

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

/** Leave out the targets that are banned, and add the remembered stations that are out of sight. */
export const seenBy = (observation: AutopilotObservation, exploration: AutopilotExploration): AutopilotObservation => {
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

/** Leave out the endermen that could not be fought one at a time. */
const apart = (observation: AutopilotObservation, seen: AutopilotObservation): AutopilotObservation => {
  const feet = observation.pose.feetPosition
  const endermen = [...observation.entities, ...(observation.distant?.entities ?? [])].filter(({ kind }) => kind === 'enderman')
  const alone = ({ id, kind, position: at }: AutopilotObservation['entities'][number]) => kind !== 'enderman'
    || endermen.every((other) => other.id === id || Math.min(horizontal(at, other.position), horizontal(feet, other.position)) > COMPANY_DISTANCE)
  return { ...seen, entities: seen.entities.filter(alone), ...(seen.distant === undefined ? {} : { distant: { ...seen.distant, entities: seen.distant.entities.filter(alone) } }) }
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

const GATE = Option.getOrThrow(blockIdOf('nether_portal'))
export const gateKey = (dimension: 'overworld' | 'nether' | 'end'): ExplorationKey => ExplorationKey(`${dimension}:nether_portal`)

const STATIONS = (['crafting_table', 'furnace', 'nether_portal'] as const).map((type) => ({ type, block: Option.getOrThrow(blockIdOf(type)) }))

const remember = (exploration: AutopilotExploration, observation: AutopilotObservation): AutopilotExploration['places'] => {
  const dimension = observation.pose.feetPosition.dimension
  const places = { ...exploration.places }
  for (const block of observation.blocks) {
    const station = STATIONS.find((candidate) => candidate.block === block.block)
    const known = block.block === GATE ? places[gateKey(dimension)] : undefined
    // Its foot is where it is entered.
    if (known !== undefined && known.y <= block.position.y && horizontal(known, block.position) < 2) continue
    if (station !== undefined) places[ExplorationKey(`${dimension}:${station.type}`)] = block.position
    if (block.block === LAVA) places[lavaKey(observation)] = block.position
  }
  return places
}

const horizontal = (feet: Point, point: Point): number => Math.hypot(point.x - feet.x, point.z - feet.z)

/** Whether a point lies on the side of the player that is to be kept away from. */
const shuns = ({ pose: { feetPosition: feet }, tick }: AutopilotObservation, { shunned }: AutopilotExploration): (point: Point) => boolean => {
  if (shunned === undefined || shunned.until <= tick || feet.dimension !== 'overworld') return () => false
  const { at } = shunned
  return (point) => (point.x - feet.x) * (at.x - feet.x) + (point.z - feet.z) * (at.z - feet.z) > 0
}

export type SearchExhaustionReason = 'stairs-blocked' | 'tunnel-cell-limit' | 'surface-regions-exhausted' | 'portal-approach-blocked' | 'portal-route-blocked' | 'portal-site-blocked' | 'decision-stall-limit' | 'progress-time-limit'
export type SearchExhaustion = Readonly<{ reason: SearchExhaustionReason; observation: AutopilotObservation; exploration: AutopilotExploration }>
type Context = Readonly<{ observation: AutopilotObservation; exploration: AutopilotExploration; before: Inner; onExhaustion?: (event: SearchExhaustion) => void }>

const act = ({ observation, exploration, before }: Context, memory: Inner, intent: AutopilotIntent, key = targetKey(intent)): AutopilotDecision => ({
  _tag: 'Continue',
  memory: { ...memory, exploration: { ...exploration, last: { tick: observation.tick, before, intent, ...(key === undefined ? {} : { key }) } } },
  intent,
})

const inHand = ({ observation, before }: Context) =>
  before.selected?._tag === 'Inventory' ? observation.storage.inventory.slots[before.selected.slotIndex]?.item : undefined

const exhausted = ({ exploration, before, observation, onExhaustion }: Context, reason: SearchExhaustionReason): AutopilotDecision => {
  onExhaustion?.({ reason, observation, exploration })
  return { _tag: 'GaveUp', memory: { ...before, exploration }, reason: 'SearchExhausted' }
}

const standoff = (feet: Point, target: Point, distance: number): Point => {
  const length = horizontal(feet, target)
  if (length <= distance) return target
  return { x: target.x - (target.x - feet.x) / length * distance, z: target.z - (target.z - feet.z) / length * distance }
}

const blockApproach = (observation: AutopilotObservation, target: Point): Point => {
  const feet = observation.pose.feetPosition
  const original = standoff(feet, target, BLOCK_STANDOFF)
  const blocked = (point: Point) => observation.blocks.some(({ position: cell, block }) =>
    cell.x === Math.floor(point.x) && cell.z === Math.floor(point.z)
    && (cell.y === Math.floor(feet.y) || cell.y === Math.floor(feet.y) + 1)
    && Result.getOrUndefined(resolvedBlockOfId(block))?.properties.collisionShape !== 'none')
  if (!blocked(original)) return original
  const diagonals = Math.SQRT2
  return ([[-2, 0], [2, 0], [0, -2], [0, 2], [-diagonals, -diagonals], [-diagonals, diagonals], [diagonals, -diagonals], [diagonals, diagonals]] as const)
    .map(([x, z]) => ({ x: target.x + x, z: target.z + z }))
    .filter((point) => !blocked(point))
    .sort((a, b) => horizontal(feet, a) - horizontal(feet, b))[0] ?? original
}

/** Whether a staircase is being turned, or has gone along the level to get further down: its heading is then its own. */
const underWay = ({ refused, shifts = ExplorationCount(0), ahead = ExplorationCount(0) }: NonNullable<AutopilotExploration['stairs']>): boolean => refused > 0 || shifts > 0 || ahead > 0

/** Cut or take one step of a staircase, turning when this heading will not do. */
const takeStairs = (context: Context, direction: 'down' | 'up', { ahead = ExplorationCount(0), ...stairs }: NonNullable<AutopilotExploration['stairs']>, keep = false, loose = false): AutopilotDecision => {
  const { observation, before } = context
  const selected = inHand(context)
  const onward = direction === 'down' && ahead > 0 ? tunnelStep(observation, stairs.heading, selected) : undefined
  if (onward?._tag === 'Act') {
    const walks = onward.intent._tag === 'Walk'
    const next = { ...stairs, ahead: ExplorationCount(walks ? ahead - 1 : ahead) }
    return act({ ...context, exploration: { ...context.exploration, stairs: next } }, before, onward.intent, ExplorationKey(`stairs:along:${ahead}`))
  }
  const barred = (key: ExplorationKey) => (context.exploration.banned[key] ?? 0) > observation.tick
  let heading = stairs.heading
  // What lies loose overhead comes down on the player: it is left alone while there is a way on along the level.
  const heaped = !loose && direction === 'up' && looseOverhead(observation)
  let refused: number = heaped ? HEADINGS.length : stairs.refused
  for (; refused < HEADINGS.length; refused += 1) {
    // Going up retraces the way down first.
    const taken = direction === 'down' ? heading : oppositeHeading(heading)
    const step = stairStep(observation, direction, taken, selected, keep)
    const turned = ((heading + 1) % HEADINGS.length) as Heading
    if (step._tag === 'Act' && !(step.intent._tag === 'Break' && barred(blockKey(step.intent.target)))) {
      // Laying the floor again is the last thing done about a heading.
      const next = step.intent._tag === 'Place' ? { ...stairs, heading: turned, refused: ExplorationCount(refused + 1) } : { ...stairs, heading, refused: ExplorationCount(refused) }
      const steps = step.intent._tag === 'Walk' && Math.floor(step.intent.destination.y) !== Math.floor(observation.pose.feetPosition.y)
      return act({ ...context, exploration: { ...context.exploration, stairs: next } }, before, step.intent, steps ? ExplorationKey(`stairs:${cellKey(step.intent.destination)}`) : undefined)
    }
    heading = turned
  }
  // Nothing goes this way from here, so go on from a little further along, turning back only at a dead end.
  const shifts = stairs.shifts ?? 0
  const recuts = stairs.recuts ?? 0
  // Bedrock lies under the whole world, so there is no way past it to look for; and in the open a hollow is already behind.
  const turns = stairs.escape === true || observation.blocks.some((block) => typeOf(block) === 'bedrock') ? [] : [0, 1, 3, 2]
  if (direction === 'down' && shifts >= SHIFT_LIMIT && recuts < RECUT_LIMIT && turns.length > 0) {
    const aside = [1, 3, 2, 0].map((turn) => ((heading + turn) % HEADINGS.length) as Heading).find((side) => tunnelStep(observation, side, selected)._tag === 'Act')
    if (aside !== undefined) return takeStairs(context, direction, { ...stairs, heading: aside, refused: ExplorationCount(0), shifts: ExplorationCount(0), recuts: ExplorationCount(recuts + 1), ahead: ExplorationCount(RECUT_DISTANCE) }, keep)
  }
  for (const turn of turns) {
    const along = ((heading + turn) % HEADINGS.length) as Heading
    const step = tunnelStep(observation, along, selected)
    const { x, y, z } = observation.pose.feetPosition
    const key = ExplorationKey(`stairs:over:${cellKey({ x: Math.floor(x) + HEADINGS[along][0], y: Math.floor(y), z: Math.floor(z) + HEADINGS[along][1] })}`)
    if (step._tag === 'Refused' || shifts >= SHIFT_LIMIT || barred(step.intent._tag === 'Break' ? blockKey(step.intent.target) : key)) continue
    const walks = step.intent._tag === 'Walk'
    const next = { ...stairs, heading: along, refused: ExplorationCount(walks || heaped ? 0 : HEADINGS.length), shifts: ExplorationCount(walks ? shifts + 1 : shifts), ahead: ExplorationCount(walks ? Math.min(shifts, STRETCH_LIMIT) : 0) }
    return act({ ...context, exploration: { ...context.exploration, stairs: next } }, before, step.intent, step.intent._tag === 'Break' ? undefined : key)
  }
  return heaped ? takeStairs(context, direction, { ...stairs, refused: ExplorationCount(0) }, keep, true) : exhausted(context, 'stairs-blocked')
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
  const stretched = key.startsWith(feet.dimension === 'nether' ? 'region:' : 'place:')
  // Past a stretch gone through on the level, walking is given its tries again.
  const next = { ...(stretched ? {} : previous), best: nearer ? ExplorationDistance(distance) : previous.best, misses: ExplorationCount(nearer ? 0 : previous.misses + 1) }
  const hopeless = next.misses >= ATTEMPT_LIMIT
  if (stretched) {
    const crossing = previous?.escaped === true && distance > previous.best - CROSSING
    if (crossing || hopeless) {
      const begun: AutopilotExploration = { ...exploration, approach: { key, tried: { ...tried, [key]: { best: crossing ? previous.best : next.best, misses: ExplorationCount(0), escaped: true } } } }
      const gathering = gatherStep(observation, inHand(context), (cell) => (exploration.banned[wallKey(cell)] ?? 0) <= observation.tick)
      if (gathering._tag === 'Act') return act({ ...context, exploration: begun }, before, gathering.intent, gathering.intent._tag === 'Break' ? wallKey(gathering.intent.target) : ExplorationKey('reach:wall'))
      return advance({ ...context, exploration: begun }, 'reach', { x: BlockAxis(Math.floor(point.x)), z: BlockAxis(Math.floor(point.z)) })
        ?? act({ ...context, exploration: { ...begun, banned: { ...exploration.banned, [key]: FOREVER } } }, before, { _tag: 'Wait', ticks: NonNegativeTickCount(1) })
    }
  } else if (hopeless && key.startsWith('region:') && next.escaped !== true) {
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

/** Both this and the drop fall by one with each stair towards the target. */
const stepsApart = (from: Point, to: Point): number => Math.abs(from.x - to.x) + Math.abs(from.z - to.z)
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

/** Out of the gate the player stands in, which would carry them back through. */
const stepOut = (context: Context): AutopilotDecision | undefined => {
  const { observation, before, exploration } = context
  const here = columnOf(observation)
  const y = Math.floor(observation.pose.feetPosition.y)
  if (!observation.blocks.some(({ block, position: at }) => block === GATE && at.x === here.x && at.y === y && at.z === here.z)) return undefined
  for (const [heading, [dx, dz]] of HEADINGS.entries()) {
    const key = columnKey('reach', { x: here.x + dx, z: here.z + dz })
    const step = (exploration.banned[key] ?? 0) > observation.tick ? undefined : tunnelStep(observation, heading as Heading, inHand(context))
    if (step?._tag === 'Act') return act(context, before, step.intent, key)
  }
  return undefined
}

/** Whether nothing further off is in sight, as in a tunnel. */
const enclosed = ({ pose, distant }: AutopilotObservation): boolean => (distant?.blocks ?? []).every((block) => horizontal(pose.feetPosition, block.position) <= ENCLOSED_RANGE)

/** Whether there is only rock around, in a place no staircase was dug down to. */
const buried = (observation: AutopilotObservation): boolean => {
  const { feetPosition: feet } = observation.pose
  return (feet.dimension === 'nether' || feet.y < SURFACE_LEVEL) && (observation.distant?.blocks ?? []).length > 0 && enclosed(observation)
}

/** Go down to end beside a column at the given level, making the room for the staircase first where it starts too close. */
const descend = (context: Context, target: Column, level: number): AutopilotDecision => {
  const here = columnOf(context.observation)
  const y = Math.floor(context.observation.pose.feetPosition.y)
  const stairs = shaftOf(context.exploration) ?? { top: BlockAxis(y), heading: 0 as Heading, refused: ExplorationCount(0) }
  const inward = headingOf(here, target)
  const room = stepsApart(here, target) > y - level
  return takeStairs(context, 'down', underWay(stairs) ? stairs : { ...stairs, heading: room ? inward : oppositeHeading(inward) })
}

/** Go to a gate that is out of sight, digging down to it from close by where it lies under the ground. */
const toGate = (context: Context, gate: BlockPosition): AutopilotDecision => {
  const feet = context.observation.pose.feetPosition
  const drop = Math.floor(feet.y) - gate.y
  const near = stepsApart(columnOf(context.observation), gate) <= drop + GATE_STEPS
  if (drop > 0 && near) return descend(context, gate, gate.y)
  const step = drop === 0 && near ? advance(context, 'reach', gate) : undefined
  return step ?? approach(context, blockKey(gate), { x: gate.x + 0.5, z: gate.z + 0.5 })
}

/** What the exploring layer decides with no side left out any more. */
const unshunned = (context: Context): Context => {
  const { shunned: _shunned, ...exploration } = context.exploration
  return { ...context, exploration }
}

/** Go along the lines of one pool square after another. */
const tunnel = (context: Context, limit: number): AutopilotDecision => {
  const here = columnOf(context.observation)
  const shunned = shuns(context.observation, context.exploration)
  let search: NonNullable<AutopilotExploration['tunnel']> = context.exploration.tunnel ?? { cells: [poolCellOf(here)], from: here, next: ExplorationCount(0) }
  for (;;) {
    const cell = search.cells[search.cells.length - 1]!
    const ends = tunnelEnds(cell, search.from)
    for (let next = search.next as number; next < ends.length; next += 1) {
      const end = ends[next]!
      if (end.x === here.x && end.z === here.z || shunned(end)) continue
      const step = advance({ ...context, exploration: { ...context.exploration, tunnel: { ...search, next: ExplorationCount(next) } } }, 'tunnel', end)
      if (step !== undefined) return step
    }
    if (search.cells.length >= limit) return context.exploration.shunned === undefined ? exhausted(context, 'tunnel-cell-limit') : tunnel(unshunned(context), limit)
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
  const portal = exploration.stronghold?.center
  // The lava in the portal room keeps to its basins.
  if (portal !== undefined && Math.max(Math.abs(portal.x - here.x), Math.abs(portal.z - here.z)) <= PORTAL_CLEARANCE) return undefined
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
  const y = Math.floor(observation.pose.feetPosition.y)
  if (stairs.escape === true) return y < stairs.top
  if (y < stairs.top - SHAFT_DEPTH) return true
  return enclosed(observation) && ((observation.distant?.blocks ?? []).length > 0 || y < stairs.top)
}

/** The climb out of the staircase or hollow the player is in, or else what is left to know once that is behind them. */
const surface = (from: Context, homeward = false): Readonly<{ climb: AutopilotDecision } | { climb?: never; context: Context }> => {
  const leaving = homeward ? undefined : stepOut(from)
  if (leaving !== undefined) return { climb: leaving }
  const { stairs, lowest: _lowest, highest: _highest, ...above } = from.exploration
  if (stairs !== undefined && sunken(from.observation, stairs)) {
    const climb = takeStairs(from, 'up', stairs)
    // The staircase may have been begun on a hill and come out below it, with nothing higher to climb.
    if (climb._tag === 'Continue' || (stairs.escape !== true && below(from.observation, from.exploration) && enclosed(from.observation))) return { climb }
  }
  const context: Context = { ...from, exploration: above }
  // Not while a way is being cut on the level.
  if (buried(from.observation) && from.exploration.last?.key?.startsWith('reach:') !== true) {
    const climb = takeStairs(context, 'up', { top: BlockAxis(Math.floor(from.observation.pose.feetPosition.y) + ESCAPE_RISE), heading: 0, refused: ExplorationCount(0), escape: true })
    if (climb._tag === 'Continue') return { climb }
  }
  return { context }
}

/** Walk to the nearest thing wanted that is seen far off, or else to the nearest region not yet visited. */
const searchSurface = (from: Context, seen: AutopilotObservation, wanted: Readonly<{ blocks?: ReadonlyArray<string>; kinds?: ReadonlyArray<string> }>): AutopilotDecision => {
  const { observation } = from
  const feet = observation.pose.feetPosition
  // Heading home from below, the gate is where to be.
  const out = surface(from, feet.dimension === 'nether' && wanted.kinds?.length === 0)
  if (out.climb !== undefined) return out.climb
  const { context } = out
  const { exploration } = context
  // The search below began at the gate, not where the one above did.
  const nether = feet.dimension === 'nether'
  const origin: Point = nether ? exploration.places[gateKey('nether')] ?? feet : exploration.origin
  const fortress = nether && wanted.kinds?.includes('blaze') === true
  const radius = fortress ? FORTRESS_RADIUS : nether ? HUNT_RADIUS : SEARCH_RADIUS
  const shunned = shuns(observation, exploration)
  const passedOver = (index: number) => fortress && (index - FORTRESS_STRIDE / 2) % FORTRESS_STRIDE !== 0
  const entity = (seen.distant?.entities ?? [])
    .filter((found) => wanted.kinds?.includes(found.kind) === true && (!nether || horizontal(origin, found.position) <= radius) && !shunned(found.position))
    .sort((a, b) => horizontal(feet, a.position) - horizontal(feet, b.position))[0]
  if (entity !== undefined) return approach(context, entityKey(entity.id), standoff(feet, entity.position, ATTACK_STANDOFF))
  const block = (seen.distant?.blocks ?? [])
    .filter((found) => wanted.blocks?.includes(typeOf(found)) === true)
    .map((found) => ({ found, at: { x: found.position.x + 0.5, z: found.position.z + 0.5 } }))
    .filter(({ at }) => horizontal(feet, at) > BLOCK_STANDOFF && !shunned(at))
    .sort((a, b) => horizontal(feet, a.at) - horizontal(feet, b.at))[0]
  if (block !== undefined) return approach(context, blockKey(block.found.position), blockApproach(observation, block.at))
  const visited = new Set(exploration.visited)
  const middle = (index: number) => (index + 0.5) * REGION_SIZE
  const current = exploration.approach?.key
  let best: Readonly<{ key: ExplorationKey; point: Point; distance: number }> | undefined
  let soonest: Readonly<{ key: ExplorationKey; point: Point; until: SimulationTick }> | undefined
  const reach = Math.ceil(radius / REGION_SIZE)
  const originX = Math.floor(origin.x / REGION_SIZE), originZ = Math.floor(origin.z / REGION_SIZE)
  for (let rx = originX - reach; rx <= originX + reach; rx += 1) {
    if (passedOver(rx)) continue
    for (let rz = originZ - reach; rz <= originZ + reach; rz += 1) {
      if (passedOver(rz)) continue
      const key = regionKey(feet.dimension, rx, rz)
      const point = { x: middle(rx), z: middle(rz) }
      if (visited.has(key) || horizontal(origin, point) > radius || shunned(point)) continue
      const until = exploration.banned[key]
      if (until !== undefined && until > observation.tick) {
        if (nether && until <= observation.tick + SHUN_TICKS && (soonest === undefined || until < soonest.until)) soonest = { key, point, until }
        continue
      }
      // Keep to the region being walked to, or the nearest would change at every step.
      const distance = key === current ? -1 : horizontal(feet, point)
      if (best === undefined || distance < best.distance) best = { key, point, distance }
    }
  }
  if (best !== undefined) return approach(context, best.key, best.point)
  if (exploration.shunned !== undefined) return searchSurface(unshunned(context), seen, wanted)
  // What is hunted below comes to places gone through before.
  if (nether && !fortress && visited.size > 0) return searchSurface({ ...context, exploration: { ...exploration, visited: [] } }, seen, wanted)
  // Rather where endermen were than nowhere.
  return soonest === undefined ? exhausted(context, 'surface-regions-exhausted') : approach(context, soonest.key, soonest.point)
}

/** Where two eyes flew towards, unless they flew side by side or apart. */
export const crossingOf = (first: Sighting, second: Sighting): Column | undefined => {
  const sine = first.bearing.x * second.bearing.z - first.bearing.z * second.bearing.x
  const dx = second.origin.x - first.origin.x, dz = second.origin.z - first.origin.z
  const along = (dx * second.bearing.z - dz * second.bearing.x) / sine
  const alongSecond = (dx * first.bearing.z - dz * first.bearing.x) / sine
  if (Math.abs(sine) < LEAST_CROSSING || along <= 0 || alongSecond <= 0) return undefined
  return { x: BlockAxis(Math.round(first.origin.x + first.bearing.x * along)), z: BlockAxis(Math.round(first.origin.z + first.bearing.z * along)) }
}

/** Go down beside the portal room and in through its wall, from one of the two sides without lava. */
const enterStronghold = (context: Context, stronghold: NonNullable<AutopilotExploration['stronghold']>, center: Column): AutopilotDecision => {
  const { observation, exploration } = context
  const feet = observation.pose.feetPosition
  const here = columnOf(observation)
  const y = Math.floor(feet.y)
  const near = here.z >= center.z ? 1 : -1
  if (stronghold.dug === true) {
    if (y <= PORTAL_FLOOR_Y) return advance(context, 'reach', { x: center.x, z: BlockAxis(center.z + near * PORTAL_APPROACH) }) ?? exhausted(context, 'portal-approach-blocked')
    const stairs = exploration.stairs!
    const inward = headingOf(here, center)
    // One step nearer for each one down; what a detour has used up is made good by going the other way.
    const room = Math.max(Math.abs(here.x - center.x), Math.abs(here.z - center.z)) >= y - PORTAL_FLOOR_Y + PORTAL_CLEARANCE
    return takeStairs(context, 'down', underWay(stairs) ? stairs : { ...stairs, heading: room ? inward : oppositeHeading(inward) })
  }
  let { banned } = exploration
  for (const side of [near, -near]) {
    const key = ExplorationKey(`place:entry${side}`)
    if ((banned[key] ?? 0) > observation.tick) continue
    const point = { x: center.x + 0.5, z: center.z + 0.5 + side * (y - PORTAL_FLOOR_Y + PORTAL_CLEARANCE) }
    if (horizontal(feet, point) > ENTRY_DISTANCE) return approach({ ...context, exploration: { ...exploration, banned } }, key, point)
    const down = takeStairs({ ...context, exploration: { ...exploration, stronghold: { ...stronghold, dug: true } } }, 'down', { top: BlockAxis(y), heading: side > 0 ? 3 : 1, refused: ExplorationCount(0) })
    if (down._tag === 'Continue') return down
    banned = { ...banned, [key]: FOREVER }
  }
  return exhausted(context, 'portal-route-blocked')
}

/** Throw a second eye from aside of the first bearing, and make for where the two cross. */
const seekStronghold = (from: Context, onward: AutopilotIntent): AutopilotDecision => {
  const { observation, before } = from
  const found = from.exploration.stronghold
  // Once the way down is begun, its staircase is not one to climb out of.
  const out = found?.dug === true ? { context: from } : surface(from)
  if (out.climb !== undefined) return out.climb
  const { bearing, ...thrown } = before.end!
  const latest: Sighting = { bearing: bearing!, origin: thrown.origin! }
  const first = found?.first ?? latest
  const center = found?.center ?? (found?.second === true ? crossingOf(first, latest) : undefined)
  const stronghold = { ...found, first, ...(center === undefined ? {} : { center }) }
  const context: Context = { ...out.context, exploration: { ...out.context.exploration, stronghold } }
  if (center !== undefined) return enterStronghold(context, stronghold, center)
  // The second throw has to leave enough for the frames.
  if (found?.second === true || countOf(observation, 'eye_of_ender') < ENDER_EYE_GOAL) return act(context, before, onward)
  const feet = observation.pose.feetPosition
  const { origin } = first
  if (Math.abs((feet.x - origin.x) * first.bearing.z - (feet.z - origin.z) * first.bearing.x) < ASIDE_OFFSET) {
    for (const turn of [1, -1]) {
      const key = ExplorationKey(`place:aside${turn}`)
      if ((context.exploration.banned[key] ?? 0) > observation.tick) continue
      const step = ASIDE_DISTANCE * Math.SQRT1_2
      return approach(context, key, { x: origin.x + (first.bearing.x - turn * first.bearing.z) * step, z: origin.z + (first.bearing.z + turn * first.bearing.x) * step })
    }
  }
  // Without a bearing the stage rules throw the next eye.
  return act({ ...context, exploration: { ...context.exploration, stronghold: { ...stronghold, second: true } } }, { ...before, end: thrown }, { _tag: 'Wait', ticks: NonNegativeTickCount(1) })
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
  // Behind a wall put up against lava there still is some, though it is out of sight.
  const dry = ({ position: at }: Block) => !floods(observation, at) && (exploration.banned[columnKey('tunnel', at)] ?? 0) <= observation.tick
  const walls = cuttable(seen.blocks).filter((block) => !STATIONS.some((station) => station.block === block.block) && block.position.y === y && Math.abs(block.position.x - x) + Math.abs(block.position.z - z) === 1 && dry(block))
  const step = walls.map((wall) => cut(observation, inHand(context), false, wall.position)).find(({ _tag }) => _tag === 'Act')
  if (step?._tag === 'Act') return act(context, context.before, step.intent)
  const [dx, dz] = HEADINGS[exploration.visited.length % HEADINGS.length]!
  const key = ExplorationKey(`room:${x},${z}`)
  // On a ledge there is nowhere to walk to, but a floor can be laid.
  if ((exploration.banned[key] ?? 0) > observation.tick) return advance(context, 'reach', { x: BlockAxis(x + dx * 2), z: BlockAxis(z + dz * 2) }) ?? exhausted(context, 'portal-site-blocked')
  return approach(context, key, { x: x + 0.5 + dx * 2, z: z + 0.5 + dz * 2 })
}

/** Go back below, where the hunt is. */
const enterGate = (context: Context, gate: BlockPosition): AutopilotDecision => {
  const { observation, before } = context
  const { x, y, z } = observation.pose.feetPosition
  const portal = observation.blocks.filter(({ block }) => block === GATE)
  if (portal.some(({ position: at }) => at.x === Math.floor(x) && at.z === Math.floor(z) && (at.y === Math.floor(y) || at.y === Math.floor(y) + 1))) return act(context, before, { _tag: 'Wait', ticks: NonNegativeTickCount(GATE_WAIT_TICKS) })
  if (Math.floor(y) > gate.y || portal.length === 0) return toGate(context, gate)
  return act(context, before, { _tag: 'Walk', destination: position(PositionAxis(gate.x + 0.5), PositionAxis(gate.y), PositionAxis(gate.z + 0.5)) })
}

const countOf = (observation: AutopilotObservation, item: string): number => observation.storage.inventory.slots.reduce((sum, slot) => sum + (slot?.item === item ? slot.count : 0), 0)

/** What a portal takes is at hand, but no gate stands yet and the player is too high up for one. */
const aboveGateLevel = ({ observation, exploration, before }: Context): boolean => {
  const { dimension, y } = observation.pose.feetPosition
  return GATE_STAGES.includes(before.objective.end) && dimension === 'overworld' && Math.floor(y) > GATE_LEVEL && exploration.places[gateKey('overworld')] === undefined && countOf(observation, 'obsidian') >= 10 && countOf(observation, 'flint_and_steel') >= 1
}

/** Down at the level for a gate, cut a room with a wall to build it against, and where that will not do another one deeper down. */
const makeSite = (context: Context, seen: AutopilotObservation): AutopilotDecision => {
  const { exploration } = context
  const { x, z } = columnOf(context.observation)
  const y = Math.floor(context.observation.pose.feetPosition.y)
  const stairs = shaftOf(exploration)
  const { room } = exploration
  if (stairs === undefined || (room === undefined ? y > GATE_LEVEL : Math.max(Math.abs(room.x - x), Math.abs(room.y - y), Math.abs(room.z - z)) < ROOM_STEP)) return dig(context, ORE_CELLS)
  const step = roomStep(seen, stairs.heading, inHand(context))
  return step._tag === 'Act' ? act(context, context.before, step.intent) : dig({ ...context, exploration: { ...exploration, room: blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)) } }, ORE_CELLS)
}

/** A fortress lies whole within its square. One that would not do is left alone for good. */
const fortressKey = ({ x, z }: Point): ExplorationKey => ExplorationKey(`region:fortress:${Math.floor(x / (FORTRESS_STRIDE * REGION_SIZE))},${Math.floor(z / (FORTRESS_STRIDE * REGION_SIZE))}`)
const shutKey = (shut: number): ExplorationKey => ExplorationKey(`shut:${shut}`)

const actOnFortress = (context: Context, { fortress, step, shuts }: FortressStep): AutopilotDecision | undefined => {
  if (step._tag === 'Refused') return undefined
  const key = shuts === true && step.intent._tag === 'Place' ? shutKey(fortress.shut) : targetKey(step.intent) ?? ExplorationKey(`fortress:${step.intent._tag}`)
  return (context.exploration.banned[key] ?? 0) > context.observation.tick ? undefined : act({ ...context, exploration: { ...context.exploration, fortress } }, context.before, step.intent, key)
}

/** Out of the fortress and down to the ground, once there is nothing more to do in there. */
const outOfFortress = (context: Context): AutopilotDecision | undefined => {
  const { fortress } = context.exploration
  const way = fortress === undefined ? undefined : leaveFortress(context.observation, fortress, inHand(context))
  return way === undefined ? undefined : actOnFortress(context, way)
}

/** Go up to the fortress in sight or made for before, and into it. Undefined when there is none that will do. */
const toFortress = (context: Context, seen: AutopilotObservation): AutopilotDecision | undefined => {
  const { observation, exploration } = context
  const feet = observation.pose.feetPosition
  const usable = (wall: Point) => (exploration.banned[fortressKey(wall)] ?? 0) <= observation.tick
  const away = ({ x, z }: Point) => horizontal(feet, { x: x + 0.5, z: z + 0.5 })
  const known = exploration.fortress
  if (known?.foot === undefined) {
    const wall = [...(known === undefined ? [] : [known.wall]), ...(seen.distant?.blocks ?? []).filter((block) => typeOf(block) === 'nether_brick').map(({ position: { x, z } }) => ({ x, z }))]
      .filter(usable).sort((a, b) => away(a) - away(b))[0]
    if (wall === undefined) return undefined
    const fortress: Fortress = { wall, shut: FortressCount(0) }
    const made: Context = { ...context, exploration: { ...exploration, fortress } }
    if (away(wall) > WALL_ARRIVAL) return approach(made, fortressKey(wall), standoff(feet, { x: wall.x + 0.5, z: wall.z + 0.5 }, 1))
    if (fortressStock(observation) < FORTRESS_STOCK) {
      const gathering = gatherStep(observation, inHand(context), (cell) => (exploration.banned[wallKey(cell)] ?? 0) <= observation.tick, true)
      if (gathering._tag === 'Act') return act(made, context.before, gathering.intent, gathering.intent._tag === 'Break' ? wallKey(gathering.intent.target) : ExplorationKey('reach:wall'))
    }
  }
  const fortress = known?.foot === undefined ? { wall: columnOf(observation), shut: FortressCount(0) } : known
  // A cell that will not be filled is left open.
  const shut = fortress.middle !== undefined && (exploration.banned[shutKey(fortress.shut)] ?? 0) > observation.tick ? { ...fortress, shut: FortressCount(fortress.shut + 1) } : fortress
  const entered = actOnFortress(context, enterFortress(observation, shut, inHand(context)))
  if (entered !== undefined) return entered
  const given: Context = { ...context, exploration: { ...exploration, banned: { ...exploration.banned, [fortressKey(fortress.wall)]: FOREVER } } }
  return outOfFortress(given) ?? searchSurface(given, seen, { kinds: ['blaze'] })
}

const search = (context: Context, seen: AutopilotObservation, reason: GaveUpReason, gaveUp: AutopilotDecision): AutopilotDecision => {
  const { before, observation } = context
  switch (reason) {
    case 'NoVisibleLog': return searchSurface(context, seen, { blocks: LOG_TYPES })
    case 'NoVisibleAnimal': {
      // Only wool is wanted for a bed; any of them will do for meat.
      const end = before.objective.end
      return searchSurface(context, seen, { kinds: end === 'shelter-or-bed' || end === 'morning' ? ['sheep'] : ANIMALS })
    }
    case 'NoVisibleMob': {
      const end = before.objective.end
      const gate = context.exploration.places[gateKey('overworld')]
      if (observation.pose.feetPosition.dimension === 'overworld' && gate !== undefined && end !== 'insert-eye') return enterGate(context, gate)
      // With the eyes made, only the way back is looked for.
      if (end === 'insert-eye') return searchSurface(context, seen, { kinds: [] })
      if (end === 'ender-pearls') return searchSurface(context, seen, { kinds: ['enderman'] })
      return (observation.pose.feetPosition.dimension === 'nether' ? toFortress(context, seen) : undefined) ?? searchSurface(context, seen, { kinds: ['blaze'] })
    }
    case 'NoVisibleGravel': return searchSurface(context, seen, { blocks: ['gravel'] })
    case 'NoVisibleStone': return digsStone(context, seen)
    case 'NoVisibleOre': return dig(context, ORE_CELLS)
    case 'NoVisibleFluid':
      if (countOf(observation, 'water_bucket') === 0) return searchSurface(context, seen, { blocks: ['water'] })
      return before.objective.end === 'obsidian' ? digToLava(context) : gaveUp
    case 'NoPlacementSpace': return GATE_STAGES.includes(before.objective.end) ? makeSite(context, seen) : makeRoom(context, seen)
    case 'NoWalkableFloor': return makeRoom(context, seen)
    default: return gaveUp
  }
}

const reachable = (context: Context, seen: AutopilotObservation, memory: Inner, intent: AutopilotIntent): AutopilotDecision => {
  const feet = context.observation.pose.feetPosition
  if (intent._tag === 'Walk' && context.before.objective.end === 'ender-pearls') {
    // Walking up to an enderman means looking away from its eyes, so the attack does the last of the way itself.
    const enderman = seen.entities.find((entity) => entity.kind === 'enderman')
    if (enderman !== undefined) return reachable(context, seen, memory, { _tag: 'Attack', target: enderman.id })
  }
  if (intent._tag === 'Walk' && feet.dimension === 'overworld' && memory.end?.bearing !== undefined && STRONGHOLD_STAGES.includes(context.before.objective.end)) {
    const frame = seen.blocks.find((block) => typeOf(block).startsWith('end_portal_frame'))
    const { center, dug } = context.exploration.stronghold ?? {}
    const here = columnOf(context.observation)
    // Through a hole still too low to pass, the frames are in sight before the way in is cut.
    const outside = dug === true && center !== undefined && Math.max(Math.abs(here.x - center.x), Math.abs(here.z - center.z)) > PORTAL_APPROACH
    if (frame === undefined || outside) return seekStronghold({ ...context, before: memory }, intent)
    // The lava leaves no way round the frames, and each hides another from outside, but from between them all twelve are in sight.
    if (center !== undefined) return act(context, memory, { _tag: 'Walk', destination: position(PositionAxis(center.x + 0.5), PositionAxis(frame.position.y), PositionAxis(center.z + 0.5)) })
  }
  if (intent._tag === 'Attack') {
    const quarry = seen.entities.find((entity) => entity.id === intent.target && QUARRY.includes(entity.kind))
    if (quarry !== undefined) {
      const weapon = betterWeapon(memory, context.observation)
      const exploration = { ...context.exploration, quarry: { id: quarry.id, at: { x: quarry.position.x, z: quarry.position.z } } }
      return act({ ...context, exploration }, memory, weapon === undefined ? intent : { _tag: 'Select', location: weapon })
    }
    const target = seen.entities.find((entity) => entity.id === intent.target)
    if (target !== undefined && ANIMALS.includes(target.kind) && horizontal(feet, target.position) > Math.min(ATTACK_DISTANCE, DEFAULT_MELEE_REACH)) {
      return approach(context, entityKey(target.id), standoff(feet, target.position, ATTACK_STANDOFF))
    }
  }
  if (intent._tag === 'Walk') {
    const gate = context.exploration.places[gateKey(feet.dimension)]
    if (gate !== undefined && Math.floor(intent.destination.x) === gate.x && Math.floor(intent.destination.z) === gate.z && !context.observation.blocks.some((block) => block.block === GATE)) {
      return toGate(context, gate)
    }
    const key = ExplorationKey(`walk:${Math.floor(intent.destination.x)},${Math.floor(intent.destination.z)}`)
    // There is a place for the portal in sight, but no way to it.
    if ((context.exploration.banned[key] ?? 0) > context.observation.tick && GATE_STAGES.includes(memory.objective.end)) return makeSite(context, seen)
    return act(context, memory, intent, key)
  }
  const station = intent._tag === 'Craft' || intent._tag === 'Smelt' ? intent.station : intent._tag === 'UseBlock' ? intent.target : undefined
  if (station !== undefined && !withinBlockReach(feet, station)) {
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
export const decideExploring = (memory: AutopilotMemory, observation: AutopilotObservation, lastOutcome: AutopilotOutcome | undefined, inner: Decide = decideAutopilot, onExhaustion?: (event: SearchExhaustion) => void): AutopilotDecision => {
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
    // Whether a region can be walked to is judged by `approach`, which first looks for a way out from here.
    if (last.key !== undefined && !(last.intent._tag === 'Walk' && last.key.startsWith('region:'))) {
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
  } else if (stairs !== undefined && last?.key?.startsWith('stairs:') === true && last.intent._tag !== 'Place' && last.intent._tag !== 'Select') stairs = { ...stairs, refused: ExplorationCount(0) }
  const feet = observation.pose.feetPosition
  const here = regionKey(feet.dimension, Math.floor(feet.x / REGION_SIZE), Math.floor(feet.z / REGION_SIZE))
  const visited = exploration.visited.includes(here) ? exploration.visited : [...exploration.visited, here]
  const level = Math.floor(feet.y)
  // How deep the last staircase went says nothing about the next.
  const deepest = stairs === undefined ? level : exploration.lowest ?? level
  const lowest = BlockAxis(Math.min(deepest, level))
  // Only a new lowest level starts the count of the climb again: going back down to the last one is no headway.
  const highest = BlockAxis(level < deepest ? level : Math.max(exploration.highest ?? level, level))
  // A step down that was taken clears the headings refused before it, and the stretches gone to find it.
  if (stairs !== undefined && lowest < deepest) {
    const { shifts: _shifts, recuts: _recuts, ...deeper } = stairs
    stairs = { ...deeper, refused: ExplorationCount(0) }
  }
  const held: Record<string, number> = {}
  for (const slot of observation.storage.inventory.slots) if (slot !== undefined) held[slot.item] = (held[slot.item] ?? 0) + slot.count
  const most: Record<ExplorationKey, ExplorationCount> = { ...exploration.progress.most }
  for (const [item, amount] of Object.entries(held)) most[ExplorationKey(item)] = ExplorationCount(Math.max(most[ExplorationKey(item)] ?? 0, amount))
  const gathered = Object.entries(most).map(([item, amount]) => `${item}=${amount}`).join()
  // On the surface the level changes with every hop.
  const depth = stairs === undefined ? '' : `${lowest},${highest}`
  const { left, ...counted } = exploration.progress
  const nether = feet.dimension === 'nether'
  const times = counted.arrivals?.[here] ?? 0
  const arrivals: Readonly<Record<ExplorationKey, ExplorationCount>> = nether && here !== counted.region ? { ...counted.arrivals, [here]: ExplorationCount(Math.min(times + 1, ARRIVAL_LIMIT)) } : counted.arrivals ?? {}
  // Below, the regions are gone through again and again, and the list of them starts anew each time.
  const kills = killsAfter(counted, lastOutcome)
  const ground = nether ? Object.values(arrivals).reduce<number>((sum, came) => sum + came, kills) : visited.length
  const mark = ExplorationKey(`${gathered}|${ground}|${depth}`)
  const away = left === undefined ? 0 : Math.max(0, observation.tick - left - INTERRUPTION_TICKS)
  const progress = { ...(mark === counted.mark ? { ...counted, tick: SimulationTick(counted.tick + away) } : { mark, tick: observation.tick, most }), ...(nether ? { arrivals, region: here, kills } : {}) }
  const stalled = ExplorationCount(last !== undefined && last.tick === observation.tick ? exploration.stalled + 1 : 0)
  const { stairs: _previous, ...rest } = exploration
  const filled = !failed && rest.fortress !== undefined && last?.key === shutKey(rest.fortress.shut) && last.intent._tag === 'Place'
  const updated: AutopilotExploration = {
    ...rest, failures, banned, visited, lowest, highest, progress, stalled, places: remember(exploration, observation), ...(stairs === undefined ? {} : { stairs }),
    ...(filled ? { fortress: { ...rest.fortress!, shut: FortressCount(rest.fortress!.shut + 1) } } : {}),
  }
  const context: Context = { observation, exploration: updated, before: current, ...(onExhaustion === undefined ? {} : { onExhaustion }) }
  if (stalled >= STALL_LIMIT || observation.tick - progress.tick >= (current.objective.end === 'morning' ? NIGHTFALL_LIMIT_TICKS : PROGRESS_LIMIT_TICKS)) return exhausted(context, stalled >= STALL_LIMIT ? 'decision-stall-limit' : 'progress-time-limit')
  const sand = buriedCell(observation)
  if (sand !== undefined && (banned[blockKey(sand)] ?? 0) <= observation.tick) return act(context, current, { _tag: 'Break', target: sand })
  const sealing = seal(context)
  if (sealing !== undefined) return sealing
  const { quarry, ...unburdened } = updated
  if (quarry !== undefined && ![...observation.entities, ...(observation.distant?.entities ?? [])].some((entity) => entity.id === quarry.id)) {
    const at = position(PositionAxis(quarry.at.x), PositionAxis(feet.y), PositionAxis(quarry.at.z))
    return act({ ...context, exploration: unburdened }, current, { _tag: 'Walk', destination: at }, ExplorationKey(`drop:${quarry.id}`))
  }
  if (aboveGateLevel(context)) return dig(context, ORE_CELLS)
  if (current.smeltPhase === 'collect' && updated.ready !== undefined && observation.tick < updated.ready) {
    return act(context, current, { _tag: 'Wait', ticks: NonNegativeTickCount(updated.ready - observation.tick) })
  }
  const seen = apart(observation, seenBy(observation, updated))
  const { fortress } = updated
  if (fortress?.foot !== undefined && fortress.inside !== true || fortress !== undefined && !BLAZE_STAGES.includes(current.objective.end)) {
    const wanted = BLAZE_STAGES.includes(current.objective.end) && (banned[fortressKey(fortress.wall)] ?? 0) <= observation.tick
    const step = wanted ? toFortress(context, seen) : outOfFortress(context)
    if (step !== undefined) return step
    const { fortress: _left, ...outside } = updated
    return decideExploring({ ...current, exploration: { ...outside, stalled: exploration.stalled } }, observation, undefined, inner, onExhaustion)
  }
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
  if (decision._tag === 'Continue') {
    const loaded = decision.intent._tag === 'Wait' && next.smeltPhase === 'collect'
      ? { ...after, exploration: { ...chosen, ready: SimulationTick(observation.tick + decision.intent.ticks) } }
      : after
    return reachable(loaded, seen, next, decision.intent)
  }
  return search(after, seen, decision.reason, { ...decision, memory: { ...decision.memory, exploration: chosen } })
}
