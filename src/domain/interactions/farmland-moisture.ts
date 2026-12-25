import { BlockAxis, blockIdOf, type BlockPosition } from '@nerima-games/mc-kernel'
import { Option } from 'effect'
import { UNREADABLE_BLOCK, type ChunkWindow } from '../chunk-window.js'

const FARMLAND_BLOCK_ID = Option.getOrThrow(blockIdOf('farmland'))
const WATER_BLOCK_ID = Option.getOrThrow(blockIdOf('water'))
const WATER_REACH = 4

export type FarmlandMoisture = 'hydrated' | 'dry' | 'unknown'

/** Whether the farmland under `crop` has water within four blocks, on its own level or the one above. */
export const farmlandMoistureUnder = (window: ChunkWindow, crop: BlockPosition): FarmlandMoisture => {
  const soil = window.blockAt(crop.x, BlockAxis(crop.y - 1), crop.z)
  if (soil === UNREADABLE_BLOCK) return 'unknown'
  if (soil !== FARMLAND_BLOCK_ID) return 'dry'
  let unseen = false
  for (let y = crop.y - 1; y <= crop.y; y += 1) {
    for (let x = crop.x - WATER_REACH; x <= crop.x + WATER_REACH; x += 1) {
      for (let z = crop.z - WATER_REACH; z <= crop.z + WATER_REACH; z += 1) {
        const block = window.blockAt(BlockAxis(x), BlockAxis(y), BlockAxis(z))
        if (block === WATER_BLOCK_ID) return 'hydrated'
        unseen ||= block === UNREADABLE_BLOCK
      }
    }
  }
  return unseen ? 'unknown' : 'dry'
}
