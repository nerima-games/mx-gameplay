import { expect } from '@effect/vitest'
import { Effect } from 'effect'
import { emptyPlayerStorage, EntityId } from '@nerima-games/mc-sim'
import type { Dimension } from '@nerima-games/mc-worldgen'
import { planDroppedItemPickup, type DroppedItemOwnerSnapshot } from '../../src/domain/entities/dropped-item'

const DELAY_TICKS = 10

/**
 * Asserts that every record spawned on `spawnTick` carries `eligibleFromFrame = spawnTick + 10`
 * and the producer's `dimension` (records without one never merge), and that the real pickup planner refuses each one on the frame before and accepts it on that frame.
 */
export const expectTenTickPickupDelay = (
  snapshot: DroppedItemOwnerSnapshot,
  spawnTick: number,
  expectedRecords: number,
  dimension: Dimension,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    expect(snapshot.items).toHaveLength(expectedRecords)
    for (const record of snapshot.items) {
      expect(record.behaviour.eligibleFromFrame).toBe(spawnTick + DELAY_TICKS)
      expect(record.dimension).toBe(dimension)
      const attempt = (currentFrame: number) => planDroppedItemPickup(
        { actor: EntityId('pickup-delay-actor'), tick: spawnTick, position: record.feetPosition, currentFrame },
        emptyPlayerStorage(),
        { items: [record] },
      )
      expect((yield* attempt(spawnTick + DELAY_TICKS - 1)).planned).toEqual([])
      expect((yield* attempt(spawnTick + DELAY_TICKS)).planned).toHaveLength(1)
    }
  }).pipe(Effect.orDie)
