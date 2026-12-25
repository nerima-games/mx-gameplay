import { Effect, Ref } from 'effect'
import { DROPPED_ITEM_PICKUP_DELAY_TICKS } from '../../src/domain/entities/dropped-item-merge.js'
import { drainDroppedItemPickupExecutions, requestDroppedItemPickup, type GameplayFrameState } from '../../src/stages/registration-core.js'

/**
 * Ask for what the next tick mines out of `cell`. Fetching it is not modelled: the bot takes the item
 * in the tick that breaks the block, from where it stands and without the pickup delay.
 */
export const takeMined = (runtime: Readonly<{ state: GameplayFrameState }>, cell: Readonly<{ x: number, y: number, z: number }>): Effect.Effect<void> => Effect.gen(function* () {
  const tick = yield* Ref.get(runtime.state.tickCount)
  yield* drainDroppedItemPickupExecutions(runtime.state)
  yield* requestDroppedItemPickup(runtime.state, {
    actor: 'autopilot',
    tick,
    position: { x: cell.x + 0.5, y: cell.y + 0.5, z: cell.z + 0.5 },
    currentFrame: tick + DROPPED_ITEM_PICKUP_DELAY_TICKS,
  })
})
