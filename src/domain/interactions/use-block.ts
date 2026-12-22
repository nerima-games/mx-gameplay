import { Option } from 'effect'
import type { BlockId, BlockPosition } from '@nerima-games/mc-kernel'
import type { BlockReading } from '@nerima-games/mc-worldgen'
import { blockIdOf } from '@nerima-games/mc-kernel'

const LEVER_BLOCK_ID = Option.getOrUndefined(blockIdOf('lever'))
const CRAFTING_TABLE_BLOCK_ID = Option.getOrUndefined(blockIdOf('crafting_table'))
const REPEATER_BLOCK_ID = Option.getOrUndefined(blockIdOf('repeater'))
const COMPARATOR_BLOCK_ID = Option.getOrUndefined(blockIdOf('comparator'))
const DOOR_BLOCK_IDS = (['door', 'door_open'] as const)
  .map((type) => Option.getOrUndefined(blockIdOf(type)))
  .filter((block): block is BlockId => block !== undefined)

export type BlockUseOutcome =
  | Readonly<{ _tag: 'ToggleLever'; position: BlockPosition }>
  | Readonly<{ _tag: 'ToggleDoor'; position: BlockPosition }>
  | Readonly<{ _tag: 'OpenCraftingTable'; position: BlockPosition }>
  | Readonly<{ _tag: 'CycleRepeaterDelay'; position: BlockPosition }>
  | Readonly<{ _tag: 'ToggleComparatorMode'; position: BlockPosition }>
  | Readonly<{
      _tag: 'NotLever'
      position: BlockPosition
      existing: BlockId
    }>
  | Readonly<{ _tag: 'ChunkNotLoaded'; position: BlockPosition }>
  | Readonly<{ _tag: 'OutOfWorld'; position: BlockPosition }>

export const resolveBlockUse = (
  position: BlockPosition,
  reading: BlockReading,
): BlockUseOutcome => {
  if (reading._tag === 'ChunkNotLoaded') return { _tag: 'ChunkNotLoaded', position }
  if (reading._tag === 'OutOfWorld') return { _tag: 'OutOfWorld', position }
  if (reading.block === LEVER_BLOCK_ID) return { _tag: 'ToggleLever', position }
  if (reading.block === CRAFTING_TABLE_BLOCK_ID) return { _tag: 'OpenCraftingTable', position }
  if (reading.block === REPEATER_BLOCK_ID) return { _tag: 'CycleRepeaterDelay', position }
  if (reading.block === COMPARATOR_BLOCK_ID) return { _tag: 'ToggleComparatorMode', position }
  return DOOR_BLOCK_IDS.includes(reading.block)
    ? { _tag: 'ToggleDoor', position }
    : { _tag: 'NotLever', position, existing: reading.block }
}

export const isSuccessfulBlockUse = (outcome: BlockUseOutcome): boolean =>
  outcome._tag === 'ToggleLever' || outcome._tag === 'OpenCraftingTable' || isBlockStateUse(outcome)

/** Uses that change block state, and so run as a block-state rule. */
export const isBlockStateUse = (
  outcome: BlockUseOutcome,
): outcome is Extract<BlockUseOutcome, { _tag: 'ToggleDoor' | 'CycleRepeaterDelay' | 'ToggleComparatorMode' }> =>
  outcome._tag === 'ToggleDoor' || outcome._tag === 'CycleRepeaterDelay' || outcome._tag === 'ToggleComparatorMode'
