import { BlockAxis, blockPosition, blockTypeOfId, type BlockId, type ItemType } from '@nerima-games/mc-kernel'
import { PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { END_PORTAL_BLOCK, STRONGHOLD_FLOOR_Y } from '@nerima-games/mc-worldgen'
import { Effect, Ref, Result } from 'effect'
import { GOAL_CATALOG, GoalStageId, updateGoalProgress, type GoalProgress } from '../domain/goal-catalog.js'
import { EndDragonOwnerSnapshotSchema } from '../domain/mob/end-crystals.js'
import { GAMEPLAY_END_DRAGON_OWNER_ID, GameplayEntityRosterSchema } from './gameplay-owner-registrations.js'
import { inventoryGoals } from './goal-observation.js'
import { GAMEPLAY_STAGE_IDS, readGameplayPlayer, recordGameplayStageFailure } from './registration-core.js'
import type { GameplayFrameState, GameplayStageContext, StageRegistration } from './registration-core.js'

/** Things that happened and leave no state behind to read back. Sources record them; this file says what they complete. */
export type GoalFact = 'NightSeen' | 'EyeThrown' | 'EyeInserted' | `Smelted:${ItemType}`

export const recordGoalFact = (state: GameplayFrameState, fact: GoalFact): Effect.Effect<void> =>
  Ref.update(state.goalFacts, (facts) => facts.has(fact) ? facts : new Set(facts).add(fact))

const COOKED_MEAT: ReadonlyArray<ItemType> = ['cooked_beef', 'cooked_porkchop', 'cooked_chicken', 'cooked_mutton']
const FOOD_ANIMALS: ReadonlySet<string> = new Set(['cow', 'pig', 'chicken', 'sheep'])
const ANIMAL_SIGHT_BLOCKS = 16
/** A stronghold's portal room is 11 blocks wide around a ring of radius 2, so this reaches a frame from anywhere inside. */
const FRAME_SIGHT_BLOCKS = 4
const STRONGHOLD_ROOM_AIR_HEIGHT = 5
/** A fortress corridor is 3 blocks high between a nether brick floor and roof. A bastion uses the same block but has no such pair. */
const FORTRESS_ROOF_ABOVE_FEET = 3
/** Absorbs the float error of a player resting on a block. */
const GROUND_EPSILON = 0.001

const completed = (progress: GoalProgress, stage: string): boolean =>
  Object.values(progress).some((stages) => stages?.has(GoalStageId(stage)) === true)

/** The signals that depend on where the player stands. Each is read only until its stage completes. */
const surroundingSignals = ({ state, commit, store }: GameplayStageContext, progress: GoalProgress) => Effect.gen(function* () {
  const none = { animalSeen: 0, netherFortressFound: 0, strongholdFound: 0 }
  if (commit === undefined) return none
  const player = yield* Effect.result(readGameplayPlayer(commit.coordinator, commit.playerOwnerId))
  if (Result.isFailure(player)) {
    yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player', requestId: 'goal-progress-player', error: player.failure })
    return none
  }
  const feet = player.success.state.pose.feetPosition
  const x = Math.floor(feet.x)
  const y = Math.floor(feet.y + GROUND_EPSILON)
  const z = Math.floor(feet.z)
  const blockAt = (bx: number, by: number, bz: number) => Effect.map(
    store.getBlock(blockPosition(BlockAxis(bx), BlockAxis(by), BlockAxis(bz))),
    (reading): BlockId | undefined => reading._tag === 'Block' ? reading.block : undefined,
  )
  const isNetherBrick = (block: BlockId | undefined) => block !== undefined && Result.getOrUndefined(blockTypeOfId(block)) === 'nether_brick'

  let animalSeen = 0
  if (!completed(progress, 'animal') && commit.entitiesOwnerId !== undefined) {
    const roster = yield* Effect.result(commit.coordinator.snapshot(commit.entitiesOwnerId, GameplayEntityRosterSchema))
    if (Result.isFailure(roster)) {
      yield* recordGameplayStageFailure(state, { _tag: 'Failed', operation: 'OwnerSnapshot', subject: 'Player', requestId: 'goal-progress-animals', error: roster.failure })
    } else {
      animalSeen = roster.success.state.entities.some((entity) => FOOD_ANIMALS.has(entity.kind) && entity.dimension === feet.dimension && entity.healthPoints > 0 &&
        Math.hypot(entity.feetPosition.x - feet.x, entity.feetPosition.y - feet.y, entity.feetPosition.z - feet.z) <= ANIMAL_SIGHT_BLOCKS) ? 1 : 0
    }
  }

  const netherFortressFound = feet.dimension === 'nether' && !completed(progress, 'nether-fortress') &&
    isNetherBrick(yield* blockAt(x, y - 1, z)) && isNetherBrick(yield* blockAt(x, y + FORTRESS_ROOF_ABOVE_FEET, z)) ? 1 : 0

  let strongholdFound = 0
  const frameY = STRONGHOLD_FLOOR_Y + 1
  if (feet.dimension === 'overworld' && !completed(progress, 'stronghold') && y >= frameY && y < frameY + STRONGHOLD_ROOM_AIR_HEIGHT) {
    scan: for (let dx = -FRAME_SIGHT_BLOCKS; dx <= FRAME_SIGHT_BLOCKS; dx += 1) {
      for (let dz = -FRAME_SIGHT_BLOCKS; dz <= FRAME_SIGHT_BLOCKS; dz += 1) {
        const block = yield* blockAt(x + dx, frameY, z + dz)
        if (block === END_PORTAL_BLOCK.FRAME_EMPTY || block === END_PORTAL_BLOCK.FRAME_FILLED) {
          strongholdFound = 1
          break scan
        }
      }
    }
  }
  return { animalSeen, netherFortressFound, strongholdFound }
})

export const makeGoalProgressStage = (context: GameplayStageContext): StageRegistration => {
  const { state, commit, time } = context
  return {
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
      if (yield* time.isNight) yield* recordGoalFact(state, 'NightSeen')
      const facts = yield* Ref.get(state.goalFacts)
      const smelted = new Set([...COOKED_MEAT, 'iron_ingot' as const].filter((item) => facts.has(`Smelted:${item}`)))
      for (const result of itemResults) {
        if ('action' in result && result.action === 'AdvanceFurnace' && result.success && 'plan' in result && result.plan.smeltedCount > 0 &&
          result.plan.after.output !== undefined) smelted.add(result.plan.after.output.item)
      }
      const observations = {
        ...items,
        ...(yield* surroundingSignals(context, yield* Ref.get(state.goalProgress))),
        morningAfterFirstNight: facts.has('NightSeen') && !(yield* time.isNight) ? 1 : 0,
        meatCookedInFurnace: COOKED_MEAT.some((item) => smelted.has(item)) ? 1 : 0,
        ironSmelted: smelted.has('iron_ingot') ? 1 : 0,
        enderEyeThrown: facts.has('EyeThrown') ? 1 : 0,
        enderEyeInserted: facts.has('EyeInserted') ? 1 : 0,
        arrivedInNether: portalTravels.some(({ plan }) => plan.toDimension === 'nether') ? 1 : 0,
        arrivedInEnd: endTravels.some(({ toDimension }) => toDimension === 'end') ? 1 : 0,
        returnedFromEnd: endTravels.some(({ sourceDimension, toDimension }) => sourceDimension === 'end' && toDimension === 'overworld') ? 1 : 0,
        dragonDefeated: dragon.phase === 'dead' ? 1 : 0,
        endCrystalDestroyed,
        placedCraftingTableOpened: blockResults.some((result) => result.success && typeof result.outcome !== 'string' &&
          result.outcome._tag === 'OpenCraftingTable') ? 1 : 0,
        cookedMeatEaten: itemResults.some((result) => 'action' in result && result.action === 'EatFood' && result.success &&
          COOKED_MEAT.includes(result.heldItem)) ? 1 : 0,
        netherPortalLit: itemResults.some((result) => !('action' in result) && result.success && 'outcome' in result &&
          result.outcome._tag === 'Portal' && result.outcome.outcome._tag === 'Lit') ? 1 : 0,
      }
      yield* Ref.update(state.goalProgress, (progress) => updateGoalProgress(GOAL_CATALOG, progress, observations))
    }),
  }
}
