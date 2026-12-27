/**
 * Taking a nether fortress from its roof, one cell at a time: a pillar up beside
 * a wall, along the roof to where the corridors cross, each corridor shut off
 * from above, and a hole down to where the blazes come out. A blaze shoots
 * nobody this close, so a fight in there costs little.
 */
import { BlockAxis, NonNegativeTickCount, blockPosition, blockTypeOfId, type BlockPosition, type ItemType } from '@nerima-games/mc-kernel'
import { Brand, Result } from 'effect'
import { cut, FILL, fillStep, HEADINGS, oppositeHeading, walk, type Column, type Heading, type StairStep } from './dig.js'
import type { AutopilotObservation } from './observation.js'

/** Corridors are three wide between walls, three high under the roof, and end this far from the crossing. */
const WALL = 2
const ROOF_ABOVE_FLOOR = 5
/** How far off a crossing is known, and how far out from it the edges of its corridors are looked for: far sight meets only some of the blocks of a roof, and is some steps old. */
const CROSSING_RANGE = 8
/** Shut this far out, just past where the blazes come out. */
const SHUT_AT = 5
/** Open cells above and below the one filled are too low for a blaze. */
const SHUT_BELOW_ROOF = 3
const ACROSS = [-1, 1, 0] as const
const SHUT_CELLS = HEADINGS.length * ACROSS.length
/** Clear of what stands about the middle. */
const HOLE = 2
/** What a pillar from the lava shore, the four corridors and the way back up take, with some over. */
export const FORTRESS_STOCK = 40
const SPAWN_WAIT_TICKS = 20

export type FortressCount = number & Brand.Brand<'FortressCount'>
export const FortressCount: Brand.Constructor<FortressCount> = Brand.nominal<FortressCount>()

export type Fortress = Readonly<{
  /** The wall made for. */
  wall: Column
  /** The pillar gone up by, and the level it stands on. */
  foot?: Column
  ground?: BlockAxis
  /** The level of the feet on the roof. */
  roof?: BlockAxis
  /** The way gone along the roof, and whether that is already back from one end. */
  heading?: Heading
  turned?: true
  middle?: Column
  /** Cells filled to shut the corridors. */
  shut: FortressCount
  inside?: true
}>

/** `shuts` marks the block that fills the next cell of the corridors: others are put down to climb by. */
export type FortressStep = Readonly<{ fortress: Fortress; step: StairStep; shuts?: true }>

type Cells = ReadonlyMap<string, string>
const cellKey = (x: number, y: number, z: number): string => `${x},${y},${z}`
const column = (x: number, z: number): Column => ({ x: BlockAxis(x), z: BlockAxis(z) })
const cellAt = (x: number, y: number, z: number): BlockPosition => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))
const wait: StairStep = { _tag: 'Act', intent: { _tag: 'Wait', ticks: NonNegativeTickCount(SPAWN_WAIT_TICKS) } }

const typesOf = ({ blocks }: Pick<AutopilotObservation, 'blocks'>): Cells =>
  new Map(blocks.map(({ position: { x, y, z }, block }) => [cellKey(x, y, z), String(Result.getOrThrow(blockTypeOfId(block)))]))

export const fortressStock = (observation: AutopilotObservation): FortressCount =>
  FortressCount(observation.storage.inventory.slots.reduce((sum, slot) => sum + (slot !== undefined && FILL.includes(slot.item) ? slot.count : 0), 0))

/** Whether the roof can be stepped onto at this level in a column: brick underfoot, and none above, which there is inside a corridor. */
const isRoof = (types: Cells, x: number, y: number, z: number): boolean =>
  types.get(cellKey(x, y - 1, z)) === 'nether_brick' && Array.from({ length: ROOF_ABOVE_FLOOR - 1 }, (_, rise) => rise).every((rise) => types.get(cellKey(x, y + rise, z)) === undefined)

/** Up by one: cut what is overhead, or else jump and lay a block underfoot. */
const rise = (observation: AutopilotObservation, selected: ItemType | undefined, types: Cells, x: number, y: number, z: number): StairStep =>
  types.get(cellKey(x, y + 2, z)) === undefined
    ? fillStep(observation, selected, cellAt(x, y, z), true)
    : cut(observation, selected, false, cellAt(x, y + 2, z))

/** Down by one: cut what is underfoot, or once that is gone, off the edge that still holds the body up. */
const lower = (observation: AutopilotObservation, selected: ItemType | undefined, types: Cells, x: number, y: number, z: number): StairStep =>
  types.get(cellKey(x, y - 1, z)) === undefined ? walk(cellAt(x, y - 1, z)) : cut(observation, selected, false, cellAt(x, y - 1, z))

/** The crossing not far from a column of the roof: corridors run off all four ways, and nothing lies between them. */
const crossingNear = (types: Cells, x: number, y: number, z: number): Column | undefined => {
  const roofed = (dx: number, dz: number) => types.get(cellKey(x + dx, y - 1, z + dz)) === 'nether_brick'
  for (let mx = -CROSSING_RANGE; mx <= CROSSING_RANGE; mx += 1) {
    for (let mz = -CROSSING_RANGE; mz <= CROSSING_RANGE; mz += 1) {
      const outs = Array.from({ length: CROSSING_RANGE - WALL }, (_, step) => WALL + 1 + step)
      // A single corridor has no two edges on both sides of any place along it.
      if (HEADINGS.every(([dx, dz]) => [-WALL, WALL].every((side) => outs.some((out) => roofed(mx + dx * out + dz * side, mz + dz * out + dx * side))))) return column(x + mx, z + mz)
    }
  }
  return undefined
}

/** How far the roof goes on from a column one way. */
const run = (types: Cells, x: number, y: number, z: number, [dx, dz]: (typeof HEADINGS)[number]): number => {
  let length = 0
  while (types.get(cellKey(x + dx * (length + 1), y - 1, z + dz * (length + 1))) === 'nether_brick') length += 1
  return length
}

/** Along the middle of the roof to the crossing, turning back once at an end. */
const alongRoof = (fortress: Fortress, types: Cells, x: number, y: number, z: number): FortressStep => {
  const [east, south, west, north] = HEADINGS.map((heading) => run(types, x, y, z, heading)) as [number, number, number, number]
  const wide = east + west > WALL * 2, deep = south + north > WALL * 2
  let heading: Heading = fortress.heading ?? 0
  if (wide !== deep && (heading % 2 === 0) !== wide) heading = wide ? (east >= west ? 0 : 2) : south >= north ? 1 : 3
  const [before, after] = heading % 2 === 0 ? [north, south] : [west, east]
  const [dx, dz] = HEADINGS[heading]
  if (before + after === WALL * 2 && before !== after) {
    const aside = Math.sign(after - before)
    return { fortress: { ...fortress, heading }, step: walk(cellAt(x + (dx === 0 ? aside : 0), y, z + (dz === 0 ? aside : 0))) }
  }
  if (types.get(cellKey(x + dx, y - 1, z + dz)) === 'nether_brick') return { fortress: { ...fortress, heading }, step: walk(cellAt(x + dx, y, z + dz)) }
  if (fortress.turned === true) return { fortress, step: { _tag: 'Refused' } }
  const back = oppositeHeading(heading)
  return { fortress: { ...fortress, heading: back, turned: true }, step: walk(cellAt(x + HEADINGS[back][0], y, z + HEADINGS[back][1])) }
}

/** The next cell of the corridors to be filled, and where on the roof that is done from. */
const shutting = (middle: Column, shut: number) => {
  const [dx, dz] = HEADINGS[Math.floor(shut / ACROSS.length)]!
  const side = ACROSS[shut % ACROSS.length]!
  const at = (out: number) => column(middle.x + dx * out + dz * side, middle.z + dz * out + dx * side)
  return { stand: at(SHUT_AT - 1), over: at(SHUT_AT) }
}

/** One step of getting into a fortress. Once inside, what is left to do there is to wait for the next blaze. */
export const enterFortress = (observation: AutopilotObservation, fortress: Fortress, selected: ItemType | undefined): FortressStep => {
  const { feetPosition: feet } = observation.pose
  const x = Math.floor(feet.x), y = Math.floor(feet.y), z = Math.floor(feet.z)
  const types = typesOf(observation)
  const beneath = fortress.roof !== undefined && y < fortress.roof
  const about = fortress.middle !== undefined && Math.abs(x - fortress.middle.x) <= HOLE && Math.abs(z - fortress.middle.z) <= HOLE
  if (fortress.inside !== true && beneath && about && fortress.shut >= SHUT_CELLS) return { fortress: { ...fortress, inside: true }, step: wait }
  if (fortress.roof === undefined || (fortress.inside !== true && y < fortress.roof - 1)) {
    const { roof, ...below } = fortress
    // Fallen from the roof into a corridor, the pillar outside is still the way down.
    const climbing = below.foot?.x === x && below.foot.z === z || roof !== undefined && below.ground !== undefined && y > below.ground
    const risen: Fortress = climbing ? below : { ...below, foot: column(x, z), ground: BlockAxis(y) }
    // From within a wall the roof over the corridor beside it is out of sight, but not the brick overhead.
    const heading = types.get(cellKey(x, y + 2, z)) !== undefined ? -1 : HEADINGS.findIndex(([dx, dz]) => isRoof(types, x + dx, y, z + dz))
    if (heading < 0) return { fortress: risen, step: rise(observation, selected, types, x, y, z) }
    const [dx, dz] = HEADINGS[heading]!
    return { fortress: { ...risen, roof: BlockAxis(y), heading: heading as Heading }, step: walk(cellAt(x + dx, y, z + dz)) }
  }
  if (fortress.middle === undefined) {
    // Close by, the edge of each block of a level roof hides the one past the next.
    const roofs: Cells = new Map([...typesOf(observation.distant ?? { blocks: [] }), ...types])
    const middle = crossingNear(roofs, x, y, z)
    return middle === undefined ? alongRoof(fortress, roofs, x, y, z) : enterFortress(observation, { ...fortress, middle }, selected)
  }
  const { middle } = fortress
  if (fortress.inside === true) return { fortress, step: about ? wait : walk(cellAt(middle.x + 1, y, middle.z + 1)) }
  if (fortress.shut < SHUT_CELLS) {
    const { stand, over } = shutting(middle, fortress.shut)
    if (x !== stand.x || z !== stand.z) return { fortress, step: walk(cellAt(stand.x, y, stand.z)) }
    if (types.get(cellKey(over.x, y - 1, over.z)) !== undefined) return { fortress, step: cut(observation, selected, false, cellAt(over.x, y - 1, over.z)) }
    return { fortress, step: fillStep(observation, selected, cellAt(over.x, y - SHUT_BELOW_ROOF, over.z), true), shuts: true }
  }
  const hole = column(middle.x + HOLE, middle.z)
  return { fortress, step: x === hole.x && z === hole.z ? lower(observation, selected, types, x, y, z) : walk(cellAt(hole.x, y, hole.z)) }
}

/** The next column on the way along the roof to the pillar: by the edge of its corridor, which was left whole where the corridor was shut. */
const roundShut = (middle: Column, foot: Column, x: number, z: number): Column => {
  const east = foot.x - middle.x, south = foot.z - middle.z
  const alongX = Math.abs(east) > Math.abs(south)
  const out = Math.sign(alongX ? east : south), edge = (alongX ? south : east) < 0 ? -WALL : WALL
  const [along, across] = alongX ? [(x - middle.x) * out, z - middle.z] : [(z - middle.z) * out, x - middle.x]
  const past = Math.min(SHUT_AT + 1, Math.abs(alongX ? east : south))
  if (along > SHUT_AT || across === edge && along >= past) return foot
  const next = across === edge ? past : Math.max(-HOLE, Math.min(HOLE, along))
  return alongX ? column(middle.x + next * out, middle.z + edge) : column(middle.x + edge, middle.z + next * out)
}

/** One step of getting back to the ground outside, the way in. Undefined once there. */
export const leaveFortress = (observation: AutopilotObservation, fortress: Fortress, selected: ItemType | undefined): FortressStep | undefined => {
  const { feetPosition: feet } = observation.pose
  const x = Math.floor(feet.x), y = Math.floor(feet.y), z = Math.floor(feet.z)
  const { foot, ground, roof, middle } = fortress
  if (foot === undefined || ground === undefined || y <= ground) return undefined
  const types = typesOf(observation)
  if (fortress.inside === true && roof !== undefined && middle !== undefined && y < roof) {
    const hole = column(middle.x + HOLE, middle.z)
    return { fortress, step: x === hole.x && z === hole.z ? rise(observation, selected, types, x, y, z) : walk(cellAt(hole.x, y, hole.z)) }
  }
  const { inside: _inside, ...outside } = fortress
  if (x === foot.x && z === foot.z) return { fortress: outside, step: lower(observation, selected, types, x, y, z) }
  // Fallen in where a corridor was shut.
  if (roof !== undefined && y < roof) return { fortress: outside, step: rise(observation, selected, types, x, y, z) }
  const next = middle === undefined ? foot : roundShut(middle, foot, x, z)
  return { fortress: outside, step: walk(cellAt(next.x, y, next.z)) }
}
