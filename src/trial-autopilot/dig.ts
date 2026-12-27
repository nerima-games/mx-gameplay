/**
 * Staircases and level tunnels one cell at a time: down to look for stone and
 * ore, along to look for lava, up to get back out.
 *
 * The executor only walks onto a floor it has seen and never next to lava, so a
 * step that turns out to have no floor fails there and another heading is tried.
 */
import { BlockAxis, PositionAxis, blockPosition, blockTypeOfId, capabilityOfBlockId, position, propertyOfBlockId, resolvedBlockOfId, satisfiesHarvestTier, type BlockId, type BlockPosition, type ItemType } from '@nerima-games/mc-kernel'
import { Result } from 'effect'
import { EYE_LEVEL_OFFSET } from '../domain/in-memory-player.js'
import { withinBlockReach } from '../domain/interactions/block-reach.js'
import { miningDurationSecsForBlock, miningToolForItem } from '../domain/interactions/mining-progress.js'
import type { AutopilotIntent } from './intent.js'
import type { AutopilotObservation } from './observation.js'

export const HEADINGS = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const
export type Heading = 0 | 1 | 2 | 3
export const oppositeHeading = (heading: Heading): Heading => ((heading + 2) % 4) as Heading

/** Lava pools lie within a body's height of this level, so a staircase goes no deeper. */
export const DIG_FLOOR_Y = 8

/** The fastest first. The better two are kept for the ore only they can mine once they are this worn. */
const PICKAXES = [
  { item: 'diamond_pickaxe', reserve: 40 },
  { item: 'iron_pickaxe', reserve: 40 },
  { item: 'stone_pickaxe', reserve: 0 },
  { item: 'wooden_pickaxe', reserve: 0 },
] as const
/** What nothing is dug through: the bottom of the world, and the frame of a gate and what stands in it. */
const UNCUT: ReadonlyArray<string | undefined> = ['bedrock', 'obsidian', 'nether_portal']
/** Those of the blocks that may be dug away. */
export const cuttable = (blocks: AutopilotObservation['blocks']): AutopilotObservation['blocks'] => blocks.filter(({ block }) => !UNCUT.includes(Result.getOrUndefined(blockTypeOfId(block))))
/** What a gap is closed with. Tools are made of the last. */
export const FILL: ReadonlyArray<ItemType> = ['deepslate', 'dirt', 'netherrack', 'cobblestone']
/** What one stone pickaxe is made of, kept back from the floors laid underground. */
export const PICKAXE_STONES = 3
/** A floor laid across the lava takes about one block a step. */
const FILL_STOCK = 64

/** A column of blocks, or a square of columns counted off the same way. */
export type Column = Readonly<{ x: BlockAxis; z: BlockAxis }>

export type StairStep =
  | Readonly<{ _tag: 'Act'; intent: AutopilotIntent }>
  /** The step cannot be taken this way; try another heading. */
  | Readonly<{ _tag: 'Refused' }>

const cellAt = (x: number, y: number, z: number): BlockPosition => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))

const blockAt = (observation: AutopilotObservation, x: number, y: number, z: number) =>
  observation.blocks.find((found) => found.position.x === x && found.position.y === y && found.position.z === z)?.block

const typeAt = (observation: AutopilotObservation, x: number, y: number, z: number): string | undefined => {
  const block = blockAt(observation, x, y, z)
  return block === undefined ? undefined : Result.getOrUndefined(blockTypeOfId(block))
}

/** Plants and the like are in sight but hold nobody up. */
export const holdsUp = (observation: AutopilotObservation, { x, y, z }: BlockPosition): boolean => {
  const block = blockAt(observation, x, y, z)
  return block !== undefined && Result.getOrThrow(resolvedBlockOfId(block))?.properties.collisionShape !== 'none'
}

/** Whether what is in a cell comes down, like sand, once nothing is under it. */
const isLoose = (observation: AutopilotObservation, x: number, y: number, z: number): boolean => {
  const block = blockAt(observation, x, y, z)
  return block !== undefined && Result.getOrThrow(capabilityOfBlockId(block, 'fallsWhenUnsupported'))
}

/** Whether a step up would bring down on the player what is over their head. */
export const looseOverhead = (observation: AutopilotObservation): boolean => {
  const { x, y, z } = observation.pose.feetPosition
  return isLoose(observation, Math.floor(x), Math.floor(y) + 2, Math.floor(z))
}

const isFluid = (type: string | undefined): boolean => type === 'water' || type === 'lava'

/** Opening a cell beside a fluid would let it in. */
const isWet = (observation: AutopilotObservation, cells: ReadonlyArray<readonly [number, number, number]>): boolean =>
  cells.some(([cx, cy, cz]) => [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1]].some(([ox, oy, oz]) => isFluid(typeAt(observation, cx + ox!, cy + oy!, cz + oz!))))

export const floods = (observation: AutopilotObservation, { x, y, z }: BlockPosition): boolean => isWet(observation, [[x, y, z]])

/** Blocks a slot's tool still cuts; one whose wear is not tracked never runs out. */
const usesLeft = (observation: AutopilotObservation, slotIndex: number): number =>
  observation.storage.inventoryDurability[slotIndex]?.current ?? Number.POSITIVE_INFINITY

const pickaxesOf = (observation: AutopilotObservation, kept: boolean) => PICKAXES.flatMap(({ item, reserve }) =>
  observation.storage.inventory.slots.flatMap((slot, slotIndex) => {
    const uses = usesLeft(observation, slotIndex) - (kept ? reserve : 0)
    return slot?.item === item && uses > 0 ? [{ item, slotIndex, uses }] : []
  }))
const usablePickaxes = (observation: AutopilotObservation) => pickaxesOf(observation, true)

/** With this few blocks left to cut, a new pickaxe is made while the old one still can. */
const WORN_USES = 10

/** Whether the pickaxes in hand are nearly used up: all of them, or with `spared` all but the best. */
export const pickaxesWorn = (observation: AutopilotObservation, spared = false): boolean => {
  const uses = usablePickaxes(observation).map((pickaxe) => pickaxe.uses).sort((a, b) => b - a)
  return uses.slice(spared ? 1 : 0).reduce((sum, left) => sum + left, 0) <= WORN_USES
}

const select = (slotIndex: number): StairStep => ({ _tag: 'Act', intent: { _tag: 'Select', location: { _tag: 'Inventory', slotIndex } } })

/** A block that takes this long to cut is given up before it breaks. */
const CUT_LIMIT_SECS = 20

const mines = (item: ItemType, block: BlockId): boolean =>
  satisfiesHarvestTier(Result.getOrThrow(propertyOfBlockId(block, 'harvestTool')), miningToolForItem(item).tier)

/**
 * Take a pickaxe in hand before cutting, so that the block drops and the cut is
 * quick. With `keep`, any pickaxe already in hand that can mine the block will
 * do. Ore that only a pickaxe with little wear left can mine is cut with that
 * one, and with any other where there is none. What would take too long to cut
 * with what is at hand is refused.
 */
export const cut = (observation: AutopilotObservation, selected: ItemType | undefined, keep: boolean, target: BlockPosition): StairStep => {
  const block = blockAt(observation, target.x, target.y, target.z)!
  const usable = usablePickaxes(observation)
  const fit = [usable, pickaxesOf(observation, false)].map((held) => held.filter(({ item }) => mines(item, block))).find((held) => held.length > 0)
  if (fit === undefined && miningDurationSecsForBlock(block, usable[0]?.item ?? null) >= CUT_LIMIT_SECS) return { _tag: 'Refused' }
  const pickaxes = fit ?? usable
  const best = pickaxes[0]
  if (best !== undefined && selected !== best.item && !(keep && pickaxes.some(({ item }) => item === selected))) return select(best.slotIndex)
  return { _tag: 'Act', intent: { _tag: 'Break', target } }
}

export const walk = ({ x, y, z }: BlockPosition): StairStep => ({ _tag: 'Act', intent: { _tag: 'Walk', destination: position(PositionAxis(x + 0.5), PositionAxis(y), PositionAxis(z + 0.5)) } })

const held = (observation: AutopilotObservation, item: ItemType): number =>
  observation.storage.inventory.slots.reduce((sum, slot) => sum + (slot?.item === item ? slot.count : 0), 0)

/**
 * The cell at the feet, where the player has to dig when sand has come down on
 * them: the rest comes down into it. The block the eyes are in cannot be aimed at.
 */
export const buriedCell = (observation: AutopilotObservation): BlockPosition | undefined => {
  const feet = observation.pose.feetPosition
  const x = Math.floor(feet.x), y = Math.floor(feet.y), z = Math.floor(feet.z)
  return isLoose(observation, x, y, z) || isLoose(observation, x, y + 1, z) ? cellAt(x, y, z) : undefined
}

/** Put a block of whatever is at hand into an open cell, or refuse for want of one. The stone kept for a pickaxe goes only with `urgent`. */
export const fillStep = (observation: AutopilotObservation, selected: ItemType | undefined, target: BlockPosition, urgent = false): StairStep => {
  const slots = observation.storage.inventory.slots
  const item = FILL.find((candidate) => held(observation, candidate) > (candidate === 'cobblestone' && !urgent ? PICKAXE_STONES : 0))
  if (item === undefined) return { _tag: 'Refused' }
  return selected === item ? { _tag: 'Act', intent: { _tag: 'Place', target } } : select(slots.findIndex((slot) => slot?.item === item))
}

/**
 * Cut the nearest netherrack out of the walls in reach, to lay floors with.
 * Refused with enough at hand, without a pickaxe, which it would not drop for,
 * and where there is none left that is allowed and clear of any fluid. With
 * `ground`, the ground about the player is cut as well, all but what they stand on.
 */
export const gatherStep = (observation: AutopilotObservation, selected: ItemType | undefined, allowed: (cell: BlockPosition) => boolean, ground = false): StairStep => {
  if (FILL.reduce((sum, item) => sum + held(observation, item), 0) >= FILL_STOCK || usablePickaxes(observation).length === 0) return { _tag: 'Refused' }
  const feet = observation.pose.feetPosition
  const y = Math.floor(feet.y)
  const away = ({ position: at }: AutopilotObservation['blocks'][number]) => Math.hypot(at.x + 0.5 - feet.x, at.y + 0.5 - feet.y - EYE_LEVEL_OFFSET, at.z + 0.5 - feet.z)
  const wall = observation.blocks
    .filter(({ block, position: at }) => Result.getOrUndefined(blockTypeOfId(block)) === 'netherrack' && (at.y === y || at.y === y + 1 || ground && at.y === y - 1 && (at.x !== Math.floor(feet.x) || at.z !== Math.floor(feet.z))) && withinBlockReach(feet, at) && allowed(at) && !floods(observation, at))
    .sort((a, b) => away(a) - away(b))[0]?.position
  return wall === undefined ? { _tag: 'Refused' } : cut(observation, selected, true, wall)
}

/** From further back in its cell than this, the player's own floor hides the one two levels down beside it. */
const EDGE_SIGHT = 0.54
/** How far beyond the middle of its cell the player goes to look down over the edge. */
const LEAN = 0.35

/**
 * Cut the next column and step into it, one level lower or higher. Going up, the
 * block level with the eyes goes before the one above it, which it can hide.
 * Where the way down turns out to lead into a cave, the floor cut away is laid
 * again, since what is left standing may have no other hold.
 */
export const stairStep = (observation: AutopilotObservation, direction: 'down' | 'up', heading: Heading, selected: ItemType | undefined, keep = false): StairStep => {
  const feet = observation.pose.feetPosition
  const x = Math.floor(feet.x), y = Math.floor(feet.y), z = Math.floor(feet.z)
  const [dx, dz] = HEADINGS[heading]
  const nx = x + dx, nz = z + dz
  const clear: ReadonlyArray<readonly [number, number, number]> = direction === 'down'
    ? [[nx, y + 1, nz], [nx, y, nz], [nx, y - 1, nz]]
    : [[x, y + 2, z], [nx, y + 1, nz], [nx, y + 2, nz]]
  if (isWet(observation, clear)) return { _tag: 'Refused' }
  for (const [cx, cy, cz] of clear) {
    const type = typeAt(observation, cx, cy, cz)
    if (UNCUT.includes(type)) return { _tag: 'Refused' }
    if (type !== undefined) return cut(observation, selected, keep, cellAt(cx, cy, cz))
  }
  if (direction === 'down' && isFluid(typeAt(observation, nx, y - 2, nz))) return { _tag: 'Refused' }
  // With the ground underfoot in sight, a floor that is not is missing: the step would lead into a cave.
  if (direction === 'down' && holdsUp(observation, cellAt(x, y - 1, z)) && !holdsUp(observation, cellAt(nx, y - 2, nz))) {
    const back = 0.5 - (feet.x - x - 0.5) * dx - (feet.z - z - 0.5) * dz
    return back > EDGE_SIGHT ? { _tag: 'Act', intent: { _tag: 'Walk', destination: position(PositionAxis(x + 0.5 + dx * LEAN), PositionAxis(y), PositionAxis(z + 0.5 + dz * LEAN)) } }
      : fillStep(observation, selected, blockPosition(BlockAxis(nx), BlockAxis(y - 1), BlockAxis(nz)))
  }
  // Going up needs something to step onto, which the wall above it hides until that is cut.
  if (direction === 'up' && !holdsUp(observation, cellAt(nx, y, nz))) return { _tag: 'Refused' }
  return walk(cellAt(nx, direction === 'down' ? y - 1 : y + 1, nz))
}

/** Cut the next column at this level and step into it, laying a floor where there is none to be seen. */
export const tunnelStep = (observation: AutopilotObservation, heading: Heading, selected: ItemType | undefined): StairStep => {
  const feet = observation.pose.feetPosition
  const y = Math.floor(feet.y)
  const [dx, dz] = HEADINGS[heading]
  const nx = Math.floor(feet.x) + dx, nz = Math.floor(feet.z) + dz
  const clear = [[nx, y + 1, nz], [nx, y, nz]] as const
  if (isWet(observation, clear)) return { _tag: 'Refused' }
  const under = typeAt(observation, nx, y - 1, nz)
  if (isFluid(under) || clear.some(([cx, cy, cz]) => UNCUT.includes(typeAt(observation, cx, cy, cz)))) return { _tag: 'Refused' }
  const blocked = clear.find(([cx, cy, cz]) => typeAt(observation, cx, cy, cz) !== undefined)
  if (blocked !== undefined) return cut(observation, selected, false, cellAt(...blocked))
  const floor = blockPosition(BlockAxis(nx), BlockAxis(y - 1), BlockAxis(nz))
  return !holdsUp(observation, cellAt(nx, y - 1, nz)) ? fillStep(observation, selected, floor) : walk(cellAt(nx, y, nz))
}

/**
 * The next block to cut for a room ahead: four wide, three deep and three high,
 * and one higher over the middle of the far row. That leaves a wall to build a
 * portal against. Refused once nothing is left to cut, or beside a fluid.
 */
export const roomStep = (observation: AutopilotObservation, heading: Heading, selected: ItemType | undefined): StairStep => {
  const feet = observation.pose.feetPosition
  const [dx, dz] = HEADINGS[heading]
  const inRoom = ({ x, y, z }: BlockPosition): boolean => {
    const east = x - Math.floor(feet.x), south = z - Math.floor(feet.z), up = y - Math.floor(feet.y)
    const ahead = east * dx + south * dz
    const across = dx === 0 ? east : south
    if (ahead < 0 || ahead > 2 || up < 0) return false
    return up < 3 ? across >= -1 && across <= 2 : up === 3 && ahead === 2 && (across === 0 || across === 1)
  }
  const away = ({ x, y, z }: BlockPosition) => Math.hypot(x + 0.5 - feet.x, y + 0.5 - feet.y - EYE_LEVEL_OFFSET, z + 0.5 - feet.z)
  const next = cuttable(observation.blocks).filter((block) => inRoom(block.position)).sort((a, b) => away(a.position) - away(b.position))[0]?.position
  return next === undefined || isWet(observation, [[next.x, next.y, next.z]]) ? { _tag: 'Refused' } : cut(observation, selected, false, next)
}

/** How far past the two ends a way round is looked for. */
const DETOUR = 8

/**
 * The heading of the first step from one column to another over columns that are
 * not blocked, straight along each axis where that is open. Undefined when there
 * is no way within the searched box.
 */
export const headingTowards = (from: Column, to: Column, blocked: (column: Column) => boolean): Heading | undefined => {
  const minX = Math.min(from.x, to.x) - DETOUR, minZ = Math.min(from.z, to.z) - DETOUR
  const width = Math.abs(from.x - to.x) + DETOUR * 2 + 1, depth = Math.abs(from.z - to.z) + DETOUR * 2 + 1
  const indexOf = (x: number, z: number) => (x - minX) * depth + (z - minZ)
  // Searched from the far end, so the first heading that reaches `from` is the step to take.
  const seen = new Uint8Array(width * depth)
  seen[indexOf(to.x, to.z)] = 1
  let front: ReadonlyArray<Column> = [to]
  while (front.length > 0) {
    const next: Array<Column> = []
    for (const column of front) {
      for (let heading = 0; heading < HEADINGS.length; heading += 1) {
        const [dx, dz] = HEADINGS[heading]!
        const x = column.x - dx, z = column.z - dz
        if (x === from.x && z === from.z) return heading as Heading
        if (x < minX || z < minZ || x >= minX + width || z >= minZ + depth || seen[indexOf(x, z)] === 1) continue
        const beside: Column = { x: BlockAxis(x), z: BlockAxis(z) }
        if (blocked(beside)) continue
        seen[indexOf(x, z)] = 1
        next.push(beside)
      }
    }
    front = next
  }
  return undefined
}

/** Every square of this side holds one lava pool, whose middle keeps this far from the edge and which is at least three wide each way from it. */
const POOL_CELL = 64
const POOL_INSET = 6
/** A pool cannot lie between two lines this far apart without touching either. */
export const TUNNEL_SPACING = 7
const LINES = Math.ceil((POOL_CELL - POOL_INSET * 2) / TUNNEL_SPACING)

export const poolCellOf = ({ x, z }: Column): Column => ({ x: BlockAxis(Math.floor(x / POOL_CELL)), z: BlockAxis(Math.floor(z / POOL_CELL)) })

/** The ends of the parallel lines through one pool square, in the order of a single walk from the corner nearest to `from`. */
export const tunnelEnds = (cell: Column, from: Column): ReadonlyArray<Column> => {
  const near = POOL_INSET + 3, far = POOL_CELL - POOL_INSET - 4
  const reversed = from.x - cell.x * POOL_CELL > POOL_CELL / 2
  const mirrored = from.z - cell.z * POOL_CELL > POOL_CELL / 2
  return Array.from({ length: LINES }, (_, line) => {
    const z = BlockAxis(cell.z * POOL_CELL + near + (mirrored ? LINES - 1 - line : line) * TUNNEL_SPACING)
    const along = (line % 2 === 0) === reversed ? [far, near] : [near, far]
    return along.map((x) => ({ x: BlockAxis(cell.x * POOL_CELL + x), z }))
  }).flat()
}

/** The open cell a block in sight is seen through: the one on the face the line from the eyes enters by. */
export const cellBefore = (feet: AutopilotObservation['pose']['feetPosition'], block: BlockPosition): BlockPosition => {
  const dx = block.x + 0.5 - feet.x, dy = block.y + 0.5 - (feet.y + EYE_LEVEL_OFFSET), dz = block.z + 0.5 - feet.z
  const widest = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz))
  if (Math.abs(dy) === widest) return blockPosition(block.x, BlockAxis(block.y - Math.sign(dy)), block.z)
  return Math.abs(dx) === widest ? blockPosition(BlockAxis(block.x - Math.sign(dx)), block.y, block.z) : blockPosition(block.x, block.y, BlockAxis(block.z - Math.sign(dz)))
}
