import { blockPosition, BlockAxis } from '@nerima-games/mc-kernel'
import { BlockLength } from '@nerima-games/mc-physics'
import { DROPPED_ITEM_KIND, PRIMED_TNT_KIND } from '../domain/entities/mob-frame.js'
import { entityMovementDimensionsOf } from '../domain/entities/entity-dimensions.js'
import { EYE_LEVEL_OFFSET } from '../domain/in-memory-player.js'
import { DEFAULT_BLOCK_REACH } from '../domain/interactions/block-reach.js'
import { blockOverlapsBody } from '../domain/interactions/place-block.js'
import type { AutopilotObservation } from './observation.js'

/** Floor blocks level with the ground under the player whose top is in reach and whose upper cell holds no visible block, mob or part of the player's own column. */
export const freeFloor = ({ pose: { feetPosition: feet }, blocks, entities }: AutopilotObservation): AutopilotObservation['blocks'] => {
  const bodies = entities
    .filter(({ kind }) => kind !== DROPPED_ITEM_KIND && kind !== PRIMED_TNT_KIND)
    .map(({ kind, position }) => {
      const { width, height } = entityMovementDimensionsOf(kind)
      return { feetPosition: position, halfWidth: BlockLength(width / 2), halfHeight: BlockLength(height / 2) }
    })
  return blocks.filter(({ position: { x, y, z } }) => {
    if (y !== Math.floor(feet.y) - 1 || (x === Math.floor(feet.x) && z === Math.floor(feet.z))) return false
    if (Math.hypot(x + 0.5 - feet.x, y + 1 - (feet.y + EYE_LEVEL_OFFSET), z + 0.5 - feet.z) > DEFAULT_BLOCK_REACH) return false
    const above = blockPosition(x, BlockAxis(y + 1), z)
    return !blocks.some(({ position: other }) => other.x === x && other.y === above.y && other.z === z)
      && !bodies.some((body) => blockOverlapsBody(above, body))
  })
}
