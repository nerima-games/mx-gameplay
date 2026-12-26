import { Effect, Option } from 'effect'
import { blockIdOf, type BlockId, type BlockPosition } from '@nerima-games/mc-kernel'
import type { BlockStateCodecFailure, ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { fluidLevelOf, isFluidSource } from '../fluid-frontier.js'

const WATER_BLOCK_ID: BlockId = Option.getOrThrow(blockIdOf('water'))
const KELP_BLOCK_ID: BlockId = Option.getOrThrow(blockIdOf('kelp'))
const SEAGRASS_BLOCK_ID: BlockId = Option.getOrThrow(blockIdOf('seagrass'))

const isWaterPlantBlock = (block: BlockId): boolean =>
  block === KELP_BLOCK_ID || block === SEAGRASS_BLOCK_ID

/** Why kelp or seagrass was refused. `undefined` from the gate means no objection. */
export type WaterPlantRefusal = { readonly _tag: 'NotInWaterSource' }

/**
 * Does the target cell refuse the plant? Kelp and seagrass replace a water
 * source and nothing else; flowing water and unreadable cells are refused.
 * Reads nothing for any other block.
 */
export const waterPlantObjection = (
  store: ChunkStoreApi,
  block: BlockId,
  position: BlockPosition,
): Effect.Effect<WaterPlantRefusal | undefined, BlockStateCodecFailure> =>
  isWaterPlantBlock(block)
    ? Effect.map(store.getBlockWithState(position), (reading): WaterPlantRefusal | undefined =>
        reading._tag === 'Block' && reading.block === WATER_BLOCK_ID && isFluidSource(fluidLevelOf(reading.state))
          ? undefined
          : { _tag: 'NotInWaterSource' },
      )
    : Effect.succeed(undefined)
