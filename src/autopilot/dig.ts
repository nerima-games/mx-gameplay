/**
 * Staircases one cell at a time: down to look for stone and ore, up to get back out.
 *
 * The executor only walks onto a floor it has seen and never next to lava, so a
 * step that turns out to have no floor fails there and another heading is tried.
 */
import { BlockAxis, PositionAxis, blockPosition, blockTypeOfId, position, type ItemType } from '@nerima-games/mc-kernel'
import { Result } from 'effect'
import type { AutopilotIntent } from './intent.js'
import type { AutopilotObservation } from './observation.js'

export const HEADINGS = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const
export type Heading = 0 | 1 | 2 | 3
export const oppositeHeading = (heading: Heading): Heading => ((heading + 2) % 4) as Heading

/** Lava pools lie within a body's height of this level, so a staircase goes no deeper. */
export const DIG_FLOOR_Y = 8

const PICKAXES = ['iron_pickaxe', 'stone_pickaxe', 'wooden_pickaxe', 'diamond_pickaxe'] as const

export type StairStep =
  | Readonly<{ _tag: 'Act'; intent: AutopilotIntent }>
  /** The step cannot be taken this way; try another heading. */
  | Readonly<{ _tag: 'Refused' }>

const typeAt = (observation: AutopilotObservation, x: number, y: number, z: number): string | undefined => {
  const block = observation.blocks.find((found) => found.position.x === x && found.position.y === y && found.position.z === z)
  return block === undefined ? undefined : Result.getOrUndefined(blockTypeOfId(block.block))
}

const isFluid = (type: string | undefined): boolean => type === 'water' || type === 'lava'

/** Take the pickaxe in hand before cutting, so that the block drops and the cut is quick. */
const cut = (observation: AutopilotObservation, selected: ItemType | undefined, x: number, y: number, z: number): StairStep => {
  const slots = observation.storage.inventory.slots
  const tool = PICKAXES.find((item) => slots.some((slot) => slot?.item === item))
  if (tool !== undefined && selected !== tool) return { _tag: 'Act', intent: { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: slots.findIndex((slot) => slot?.item === tool) } } }
  return { _tag: 'Act', intent: { _tag: 'Break', target: blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)) } }
}

const walk = (x: number, y: number, z: number): StairStep => ({ _tag: 'Act', intent: { _tag: 'Walk', destination: position(PositionAxis(x), PositionAxis(y), PositionAxis(z)) } })

/**
 * A walk arrives within 0.35 of its destination on horizontal distance alone, while the body,
 * 0.3 to each side, still rests on the step above until its middle is 0.3 into the next column.
 * Aiming this far past the middle makes both true at once; aiming further clears the gap.
 */
const DESCENT_OVERSHOOT = 0.16

/** Cut the next column from the head down and step into it, one level lower or higher. */
export const stairStep = (observation: AutopilotObservation, direction: 'down' | 'up', heading: Heading, selected: ItemType | undefined): StairStep => {
  const feet = observation.pose.feetPosition
  const x = Math.floor(feet.x), y = Math.floor(feet.y), z = Math.floor(feet.z)
  const [dx, dz] = HEADINGS[heading]
  const nx = x + dx, nz = z + dz
  // A walk can arrive while the body still hangs over the step above; land before cutting on.
  const support = Math.floor(feet.y - 0.001)
  if (typeAt(observation, x, support, z) === undefined) return walk(x + 0.5 + dx * DESCENT_OVERSHOOT, support, z + 0.5 + dz * DESCENT_OVERSHOOT)
  const clear: ReadonlyArray<readonly [number, number, number]> = direction === 'down'
    ? [[nx, y + 1, nz], [nx, y, nz], [nx, y - 1, nz]]
    : [[x, y + 2, z], [nx, y + 2, nz], [nx, y + 1, nz]]
  // Opening a cell beside a fluid would let it in.
  const wet = clear.some(([cx, cy, cz]) => [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1]].some(([ox, oy, oz]) => isFluid(typeAt(observation, cx + ox!, cy + oy!, cz + oz!))))
  if (wet) return { _tag: 'Refused' }
  // Going up needs something to step onto.
  if (direction === 'up' && typeAt(observation, nx, y, nz) === undefined) return { _tag: 'Refused' }
  for (const [cx, cy, cz] of clear) {
    const type = typeAt(observation, cx, cy, cz)
    if (type === 'bedrock') return { _tag: 'Refused' }
    if (type !== undefined) return cut(observation, selected, cx, cy, cz)
  }
  return direction === 'down'
    ? walk(nx + 0.5 + dx * DESCENT_OVERSHOOT, y - 1, nz + 0.5 + dz * DESCENT_OVERSHOOT)
    : walk(nx + 0.5, y + 1, nz + 0.5)
}
