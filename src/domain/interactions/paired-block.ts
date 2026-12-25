import {
  adjacentBlockPosition,
  blockIdOf,
  type BlockFace,
  type BlockId,
  type BlockPosition,
  type BlockStateValues,
} from '@nerima-games/mc-kernel'
import { Effect, Option, Result } from 'effect'

import type { BlockStateWorldPort } from './block-state-rules.js'
import { isDoorBlock } from './place-door-upper.js'

export type OtherHalf =
  | Readonly<{ _tag: 'None' }>
  | Readonly<{ _tag: 'NotLoaded' }>
  | Readonly<{ _tag: 'Paired'; position: BlockPosition; block: BlockId }>

const BED_BLOCK_ID = Option.getOrThrow(blockIdOf('bed'))

const OPPOSITE = {
  north: 'south', south: 'north', east: 'west', west: 'east', up: 'down', down: 'up',
} as const satisfies Readonly<Record<BlockFace, BlockFace>>

const towardOtherHalf = ({ half, part, facing }: BlockStateValues): BlockFace | undefined => {
  if (half === 'lower') return 'up'
  if (half === 'upper') return 'down'
  if (facing === undefined) return undefined
  return part === 'head' ? OPPOSITE[facing] : facing
}

/** The other half of the door or bed in this cell. Halves that do not point at each other are not a pair. */
export const otherHalfOf = (
  read: BlockStateWorldPort['read'],
  position: BlockPosition,
  block: BlockId,
): Effect.Effect<OtherHalf> =>
  Effect.gen(function* () {
    if (!isDoorBlock(block) && block !== BED_BLOCK_ID) return { _tag: 'None' }
    const own = yield* read(position)
    const direction = own._tag === 'Found' ? towardOtherHalf(own.cell.state) : undefined
    if (direction === undefined) return { _tag: 'None' }
    const otherPosition = Result.getOrThrow(adjacentBlockPosition(position, direction))
    const other = yield* read(otherPosition)
    if (other._tag === 'Unavailable') return { _tag: 'NotLoaded' }
    if (other._tag !== 'Found' || other.cell.block !== block) return { _tag: 'None' }
    return towardOtherHalf(other.cell.state) === OPPOSITE[direction]
      ? { _tag: 'Paired', position: otherPosition, block }
      : { _tag: 'None' }
  })
