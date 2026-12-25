import { Effect } from 'effect'
import type { BlockType } from '@nerima-games/mc-kernel'
import type { BlockPosition } from '@nerima-games/mc-kernel'

export const BONE_MEAL_CROPS: ReadonlyArray<BlockType> = ['wheat_crop', 'potato_crop']

export type BoneMealOutcome =
  | { readonly _tag: 'applied'; readonly at: BlockPosition }
  | { readonly _tag: 'mature'; readonly at: BlockPosition }
  | { readonly _tag: 'noGrowth'; readonly at: BlockPosition; readonly block: BlockType }
  | { readonly _tag: 'notCrop'; readonly at: BlockPosition; readonly block: BlockType | undefined }
  | {
      readonly _tag: 'stateUnsupported'
      readonly at: BlockPosition
      readonly block: BlockType | undefined
      readonly operation: 'readState' | 'writeState'
    }
  | {
      readonly _tag: 'stateUnavailable'
      readonly at: BlockPosition
      readonly reason: 'ChunkNotLoaded' | 'OutOfWorld'
    }
  | {
      readonly _tag: 'cropOwnerMismatch'
      readonly at: BlockPosition
      readonly block: BlockType | undefined
      readonly registeredCrop: BlockType | undefined
    }

export const applyBoneMeal = (
  blockAt: (position: BlockPosition) => Effect.Effect<BlockType | undefined>,
  position: BlockPosition,
): Effect.Effect<BoneMealOutcome> =>
  Effect.map(blockAt(position), (block) =>
    BONE_MEAL_CROPS.some((crop) => crop === block)
      ? { _tag: 'applied', at: position }
      : { _tag: 'notCrop', at: position, block },
  )
