import type { BlockPosition, Position } from '@nerima-games/mc-kernel'
import { EYE_LEVEL_OFFSET } from '../in-memory-player.js'

/** Survival block reach, measured from the player's eye position. Targeting helpers use it unless told otherwise. */
export const DEFAULT_BLOCK_REACH = 4.5

/** Creative block reach, measured from the player's eye position. */
export const CREATIVE_BLOCK_REACH = 5

export type BlockReach = typeof DEFAULT_BLOCK_REACH | typeof CREATIVE_BLOCK_REACH

/** Whether the nearest point of a block is within survival reach of a player standing at `feet`. */
export const withinBlockReach = (feet: Position, target: BlockPosition): boolean => {
  const eyeY = feet.y + EYE_LEVEL_OFFSET
  return Math.hypot(Math.max(target.x - feet.x, 0, feet.x - (target.x + 1)), Math.max(target.y - eyeY, 0, eyeY - (target.y + 1)), Math.max(target.z - feet.z, 0, feet.z - (target.z + 1))) <= DEFAULT_BLOCK_REACH
}
