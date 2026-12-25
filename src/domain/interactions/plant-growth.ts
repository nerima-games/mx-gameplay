import {
  AIR_BLOCK_ID,
  BlockAxis,
  BlockStateAgeSchema,
  blockIdOf,
  blockPosition,
  canBlockStaySupported,
  defaultBlockState,
  type BlockId,
  type BlockPosition,
} from '@nerima-games/mc-kernel'
import { Effect, Option, Result, Schema } from 'effect'
import {
  blockStateEdit,
  type BlockStateCell,
  type BlockStateEdit,
  type BlockStateRandomRoll,
  type BlockStateWorldPort,
} from './block-state-rules.js'
import { isCactusBlock } from './place-cactus-sides.js'
import { isMushroomBlock } from './place-mushroom-light.js'
import { isSugarCaneBlock } from './place-sugar-cane-water.js'

type Offset = readonly [dx: number, dy: number, dz: number]

/** Three random ticks for each 4096-block section, twenty times a second. */
const RANDOM_TICKS_PER_SECOND = (3 * 20) / 4096
/** A column plant ages at each random tick and grows when it is past this age. */
const COLUMN_GROWTH_AGE = 15
const COLUMN_MAX_HEIGHT = 3
const MUSHROOM_SPREAD_CHANCE = 1 / 25
const MUSHROOM_LIMIT = 5
const WATER_BLOCK_ID = Option.getOrThrow(blockIdOf('water'))
const RESET_AGE = Schema.decodeUnknownSync(BlockStateAgeSchema)(0)
const NO_EDITS: ReadonlyArray<BlockStateEdit> = []
const SIDES: ReadonlyArray<Offset> = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]
const MUSHROOM_AREA: ReadonlyArray<Offset> = [0, 1, -1].flatMap((dy) =>
  Array.from({ length: 81 }, (_, index): Offset => [index % 9 - 4, dy, Math.floor(index / 9) - 4]))

export const isRandomlyGrowingPlant = (block: BlockId): boolean =>
  isSugarCaneBlock(block) || isCactusBlock(block) || isMushroomBlock(block)

const offsetBy = (from: BlockPosition, [dx, dy, dz]: Offset): BlockPosition =>
  blockPosition(BlockAxis(from.x + dx), BlockAxis(from.y + dy), BlockAxis(from.z + dz))

const blockAt = (port: BlockStateWorldPort, at: BlockPosition): Effect.Effect<BlockId | undefined> =>
  Effect.map(port.read(at), (read) => read._tag === 'Found' ? read.cell.block : undefined)

const growColumn = (
  port: BlockStateWorldPort,
  tip: BlockPosition,
  { block, state }: BlockStateCell,
): Effect.Effect<ReadonlyArray<BlockStateEdit>> => Effect.gen(function* () {
  const above = offsetBy(tip, [0, 1, 0])
  if ((yield* blockAt(port, above)) !== AIR_BLOCK_ID) return NO_EDITS
  let height = 1
  while (height < COLUMN_MAX_HEIGHT && (yield* blockAt(port, offsetBy(tip, [0, -height, 0]))) === block) height += 1
  if (height === COLUMN_MAX_HEIGHT) return NO_EDITS

  const cactus = isCactusBlock(block)
  const centre = cactus ? above : offsetBy(tip, [0, -height, 0])
  const sides = yield* Effect.forEach(SIDES, (side) => blockAt(port, offsetBy(centre, side)))
  const canGrow = cactus
    ? sides.every((side) => side === AIR_BLOCK_ID)
    : sides.includes(WATER_BLOCK_ID)
  return canGrow
    ? [
        { position: above, block, state: Result.getOrThrow(defaultBlockState(block)) },
        { position: tip, block, state: { ...state, age: RESET_AGE } },
      ]
    : NO_EDITS
})

const spreadMushroom = (
  port: BlockStateWorldPort,
  from: BlockPosition,
  mushroom: BlockStateCell,
  choice: number,
): Effect.Effect<ReadonlyArray<BlockStateEdit>> => Effect.gen(function* () {
  const { block } = mushroom
  let target: BlockPosition | undefined
  let mushrooms = 0
  for (const [index, offset] of MUSHROOM_AREA.entries()) {
    const at = offsetBy(from, offset)
    const found = yield* blockAt(port, at)
    if (found === block) mushrooms += 1
    if (index === choice && found === AIR_BLOCK_ID) target = at
  }
  if (target === undefined || mushrooms >= MUSHROOM_LIMIT) return NO_EDITS
  const ground = yield* blockAt(port, offsetBy(target, [0, -1, 0]))
  return ground !== undefined && Result.getOrThrow(canBlockStaySupported(block, ground))
    ? [blockStateEdit(target, mushroom)]
    : NO_EDITS
})

/**
 * What one second does to a sugar cane, cactus or mushroom, usually nothing. The first edit is the new block.
 * The caller handles the light a mushroom needs.
 */
export const plantGrowthEdits = (
  port: BlockStateWorldPort,
  position: BlockPosition,
  roll: BlockStateRandomRoll,
): Effect.Effect<ReadonlyArray<BlockStateEdit>> => Effect.gen(function* () {
  const share = roll / RANDOM_TICKS_PER_SECOND
  if (share >= 1) return NO_EDITS
  const read = yield* port.read(position)
  if (read._tag !== 'Found' || !isRandomlyGrowingPlant(read.cell.block)) return NO_EDITS
  if (isMushroomBlock(read.cell.block)) {
    const choice = Math.floor((share / MUSHROOM_SPREAD_CHANCE) * MUSHROOM_AREA.length)
    return choice < MUSHROOM_AREA.length ? yield* spreadMushroom(port, position, read.cell, choice) : NO_EDITS
  }
  // One roll stands for the whole wait, so the age in the world is only ever written when the plant grows.
  const age = Math.min(COLUMN_GROWTH_AGE, read.cell.state.age ?? 0)
  return share * (COLUMN_GROWTH_AGE + 1 - age) < 1 ? yield* growColumn(port, position, read.cell) : NO_EDITS
})
