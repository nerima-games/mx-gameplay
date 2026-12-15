import type { BlockPosition, Position } from '@nerima-games/mc-kernel'
import { EYE_LEVEL_OFFSET } from '../domain/in-memory-player.js'
import { DEFAULT_BLOCK_REACH } from '../stages/registration-core.js'

export const withinBlockReach = (feet: Position, target: BlockPosition): boolean => {
  const eyeY = feet.y + EYE_LEVEL_OFFSET
  return Math.hypot(Math.max(target.x - feet.x, 0, feet.x - (target.x + 1)), Math.max(target.y - eyeY, 0, eyeY - (target.y + 1)), Math.max(target.z - feet.z, 0, feet.z - (target.z + 1))) <= DEFAULT_BLOCK_REACH
}
