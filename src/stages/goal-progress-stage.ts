import { PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Ref, Result } from 'effect'
import { GOAL_CATALOG, updateGoalProgress } from '../domain/goal-catalog.js'
import { EndDragonOwnerSnapshotSchema } from '../domain/mob/end-crystals.js'
import { GAMEPLAY_END_DRAGON_OWNER_ID } from './gameplay-owner-registrations.js'
import { inventoryGoals } from './goal-observation.js'
import { GAMEPLAY_STAGE_IDS, recordGameplayStageFailure } from './registration-core.js'
import type { GameplayStageContext, StageRegistration } from './registration-core.js'

export const makeGoalProgressStage = ({ state, commit }: GameplayStageContext): StageRegistration => ({
  id: GAMEPLAY_STAGE_IDS.goalProgress,
  after: [GAMEPLAY_STAGE_IDS.enderDragon, GAMEPLAY_STAGE_IDS.interactions],
  run: () => Effect.gen(function* () {
    const [portalTravels, endTravels, dragon, itemResults, blockResults] = yield* Effect.all([
      Ref.get(state.portalTravels), Ref.get(state.endPortalTravels), state.enderDragonEncounter.snapshot,
      Ref.get(state.itemUseResults), Ref.get(state.blockUseResults),
    ])
    let items = {}
    let endCrystalDestroyed = 0
    if (commit !== undefined) {
      const storage = yield* Effect.result(commit.coordinator.snapshot(commit.playerStorageOwnerId, PlayerStorageSnapshotSchema))
      if (Result.isFailure(storage)) {
        yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player', requestId: 'goal-progress', error: storage.failure })
      } else {
        items = inventoryGoals(storage.success.state)
      }
      const encounter = yield* Effect.result(commit.coordinator.snapshot(GAMEPLAY_END_DRAGON_OWNER_ID, EndDragonOwnerSnapshotSchema))
      if (Result.isFailure(encounter)) {
        yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player', requestId: 'goal-progress-dragon', error: encounter.failure })
      } else {
        endCrystalDestroyed = encounter.success.state.crystals.some(({ destroyed }) => destroyed) ? 1 : 0
      }
    }
    const observations = {
      ...items,
      arrivedInNether: portalTravels.some(({ plan }) => plan.toDimension === 'nether') ? 1 : 0,
      arrivedInEnd: endTravels.some(({ toDimension }) => toDimension === 'end') ? 1 : 0,
      returnedFromEnd: endTravels.some(({ sourceDimension, toDimension }) => sourceDimension === 'end' && toDimension === 'overworld') ? 1 : 0,
      dragonDefeated: dragon.phase === 'dead' ? 1 : 0,
      endCrystalDestroyed,
      placedCraftingTableOpened: blockResults.some((result) => result.success && typeof result.outcome !== 'string' &&
        result.outcome._tag === 'OpenCraftingTable') ? 1 : 0,
      cookedMeatEaten: itemResults.some((result) => 'action' in result && result.action === 'EatFood' && result.success &&
        ['cooked_beef', 'cooked_porkchop', 'cooked_chicken', 'cooked_mutton'].includes(result.heldItem)) ? 1 : 0,
      netherPortalLit: itemResults.some((result) => !('action' in result) && result.success && 'outcome' in result &&
        result.outcome._tag === 'Portal' && result.outcome.outcome._tag === 'Lit') ? 1 : 0,
    }
    yield* Ref.update(state.goalProgress, (progress) => updateGoalProgress(GOAL_CATALOG, progress, observations))
  }),
})
