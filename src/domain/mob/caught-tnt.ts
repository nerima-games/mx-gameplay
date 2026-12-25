import type { BlockPosition } from '@nerima-games/mc-kernel'
import { EntityId, type TntServiceSnapshot } from '@nerima-games/mc-sim'
import { Result } from 'effect'

import { rollAt, type FrameRollFailure, type RollBatch } from '../frame-rolls.js'

type PrimedTntRecord = TntServiceSnapshot['tnts'][number]

const TICKS_PER_SEC = 20
const SHORTEST_FUSE_TICKS = 10
const FUSE_TICK_CHOICES = 20

/** TNT a blast reaches burns for 10 to 29 ticks instead of a full fuse. `fuses` holds one roll per cell. */
export const primeCaughtTnt = (
  tnts: ReadonlyArray<PrimedTntRecord>,
  dimension: PrimedTntRecord['dimension'],
  cells: ReadonlyArray<BlockPosition>,
  fuses: RollBatch,
): Result.Result<ReadonlyArray<PrimedTntRecord>, FrameRollFailure> =>
  Result.gen(function* () {
    const taken = new Set<string>(tnts.map(({ id }) => id))
    const caught: PrimedTntRecord[] = []
    let serial = 1
    for (const [index, cell] of cells.entries()) {
      while (taken.has(`gameplay:tnt:caught:${String(serial)}`)) serial += 1
      const roll = yield* rollAt(fuses, index)
      caught.push({
        id: EntityId(`gameplay:tnt:caught:${String(serial)}`),
        dimension,
        center: { x: cell.x + 0.5, y: cell.y + 0.5, z: cell.z + 0.5 },
        state: {
          kind: 'primed',
          remainingFuseSecs: (SHORTEST_FUSE_TICKS + Math.floor(roll * FUSE_TICK_CHOICES)) / TICKS_PER_SEC,
        },
      })
      serial += 1
    }
    return caught
  })
