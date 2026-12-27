/**
 * @nerima-games/mx-gameplay — the rules of play.
 *
 * PRE-IMPLEMENTATION FIRST CUT (叩き台). See README.md 現状.
 *
 * mx-gameplay is an EXPERIENCE MODULE: a verb (plan.md §2.3-1). It owns rules —
 * mining and placement, item use, mob behaviour, drops and loot, fluid
 * propagation, vehicles, portals, day/night and weather — and owns no state.
 * Every fact it reads or writes belongs to mc-sim or mc-worldgen; every sound it
 * asks for belongs to mc-audio.
 *
 * It knows nothing of mx-redstone, mx-ui or mx-multiplayer. "Mining puts an item
 * in the inventory" is mx-gameplay writing to mc-sim's InventoryService and
 * mx-ui reading that same service — not an edge between the two.
 *
 * Its public surface is stage registration (`stages/registration.ts`). The
 * domain modules below are visible to tests and previews; the projectile runtime
 * adapter is also exported for gameplay callers that use mc-sim's service. See
 * docs/public-api.md for what is contract and what is merely visible.
 */

export * from './domain/day-night.js'
export * from './domain/bed-sleep.js'
export * from './application/held-tool-observation.js'
export { getSpyglassUse, setUseHeld } from './stages/registration-core.js'
export { requestUseEmptyMap } from './stages/registration-core.js'
export { HeldInventorySlotIndexSchema } from './stages/registration-core.js'
export type { HeldInventorySlotIndex } from './stages/registration-core.js'
export type { MapItemUseResult } from './stages/registration-core.js'
export * from './domain/death-cause.js'
export * from './domain/environmental-contact-damage.js'
export * from './domain/enchantment.js'
export * from './domain/void-damage.js'
export * from './domain/suffocation-damage.js'
export * from './domain/fall-damage.js'
export * from './domain/entities/mob-frame.js'
export { entityHitboxDimensionsOf } from './domain/entities/entity-dimensions.js'
export { mobMovementWorldFromChunkWindow } from './domain/entities/mob-movement-world.js'
export type {
  MobMovementWorldAdapter,
  MobMovementWorldCell,
  MobMovementWorldFailure,
} from './domain/entities/mob-movement-world.js'
export * from './domain/entities/projectile-runtime.js'
export * from './domain/falling-block.js'
export * from './domain/fluid-frontier.js'
export * from './domain/frame-rolls.js'
export * from './domain/goal-catalog.js'
export * from './domain/fire-lifecycle.js'
export { chunkCoordOf, chunkCoordsAround, openChunkWindow, UNREADABLE_BLOCK } from './domain/chunk-window.js'
export type { ChunkWindow } from './domain/chunk-window.js'
export * from './domain/combat/armor.js'
export * from './domain/interactions/block-loot.js'
export * from './domain/interactions/bow-shot.js'
export * from './domain/interactions/draw-bow.js'
export * from './domain/interactions/explosion-crater.js'
export * from './domain/interactions/eat-food.js'
export * from './domain/interactions/fishing.js'
export * from './domain/interactions/advance-furnace.js'
export * from './domain/interactions/ignite-fire.js'
export * from './domain/interactions/ignite-portal.js'
export * from './domain/interactions/portal-settlement.js'
export * from './domain/interactions/ignite-tnt.js'
export * from './domain/interactions/knockback.js'
export * from './domain/interactions/place-block.js'
export * from './domain/interactions/place-from-hotbar-slot.js'
export * from './domain/interactions/break-block.js'
export * from './domain/in-memory-entity-manager.js'
export * from './domain/in-memory-inventory.js'
export * from './domain/in-memory-player.js'
export * from './domain/in-memory-world.js'
export { AutopilotObservationSchema, observeForAutopilot } from './autopilot/observation.js'
export type { AutopilotObservation } from './autopilot/observation.js'
export { decideAutopilot, startAutopilot } from './autopilot/decide.js'
export type { AutopilotDecision, AutopilotMemory, AutopilotObjective } from './autopilot/decide.js'
export type { AutopilotIntent, AutopilotOutcome, SmeltOperation } from './autopilot/intent.js'
export { craftHeadless } from './headless/crafting.js'
export type { HeadlessCraftResult } from './headless/crafting.js'
export type { HeadlessSmeltResult } from './headless/furnace.js'
export { makeHeadlessRuntime } from './headless/runtime.js'
export type { HeadlessInput, HeadlessRuntime } from './headless/runtime.js'
export type { HeadlessEndFailureReason, HeadlessEndPort, HeadlessEndResult, HeadlessEndSnapshot } from './headless/end.js'
export type { HeadlessPortalArrivalFailure } from './headless/portal.js'
export * from './domain/in-memory-vitals.js'
export * from './domain/player-swimming.js'
export * from './domain/interactions/break-progress.js'
export * from './domain/interactions/mining-progress.js'
export * from './domain/interactions/right-click-target.js'
export * from './domain/interactions/till-soil.js'
export * from './domain/interactions/unequip-armor.js'
export * from './domain/interactions/crop-drops.js'
export * from './domain/interactions/interaction-intent.js'
export * from './domain/interactions/plant-crop.js'
export * from './domain/interactions/bone-meal.js'
export { isAnimalFood } from './domain/mob/animal-interaction.js'
// Only the state port a host implements, the request and result shapes it sends
// or drains, and the brand schemas it needs to build those requests. The rule
// functions stay internal to the module.
export {
  BlockStateRandomRollSchema,
  BoneMealCropStagesSchema,
  CropGrowthSpeedLevelSchema,
  BlockObservationSchema,
  EndPortalEyeCountSchema,
  EndPortalEyesObservationSchema,
  observeBlockState,
  observeEndPortalEyes,
  StairHitHeightSchema,
  type BlockIdDecodeFailure,
  type BlockStateCell,
  type BlockStateEdit,
  type BlockStateRandomRoll,
  type BlockStateRead,
  type BlockStateRuleFailure,
  type BlockStateRuleOutcome,
  type BlockStateRuleRequest,
  type BlockStateRuleRequestId,
  type BlockStateRuleResult,
  type BlockStateWorldPort,
  type BlockObservation,
  type BlockObservationEncoded,
  type EndPortalEyeCount,
  type EndPortalEyeCountEncoded,
  type EndPortalEyesObservation,
  type EndPortalEyesObservationEncoded,
  type BlockStateWrite,
  type BoneMealCropStages,
  type CropGrowthSpeedLevel,
  type HorizontalBlockStateFacing,
  type SaplingTreeSpaceResult,
  type SaplingTreeSpaceStatus,
  type StairHitHeight,
} from './domain/interactions/block-state-rules.js'
export * from './domain/interactions/place-cactus-sides.js'
export { CREATIVE_BLOCK_REACH, DEFAULT_BLOCK_REACH, type BlockReach } from './domain/interactions/block-reach.js'
export * from './domain/interactions/melee-attack.js'
export * from './domain/interactions/place-door-upper.js'
export * from './domain/interactions/place-mushroom-light.js'
export * from './domain/interactions/place-sugar-cane-water.js'
export type { WaterPlantRefusal } from './domain/interactions/place-water-plant.js'
export * from './domain/interactions/throw-ender-pearl.js'
export * from './domain/interactions/use-flint-and-steel.js'
export * from './domain/interactions/use-bucket.js'
export * from './domain/mob/creeper-fuse.js'
export * from './domain/entities/dropped-item.js'
export type { DroppedItemMerge } from './domain/entities/dropped-item-merge.js'
export * from './domain/entities/xp-orb.js'
export * from './domain/item-metadata.js'
export * from './domain/boss/wither.js'
export * from './domain/mob/enderman-teleport.js'
export * from './domain/mob/ender-dragon-encounter.js'
export * from './domain/mob/end-crystals.js'
export * from './domain/end-portal-travel.js'
export * from './domain/mob/explosion.js'
export * from './domain/mob/primed-tnt.js'
export * from './domain/mob/hostile-despawn.js'
export * from './domain/mob/hostile-combat.js'
export * from './domain/mob/hostile-spawn.js'
export * from './domain/mob/mob-drop.js'
export * from './domain/mob/mob-ecosystem.js'
export * from './domain/mob/shulker-shell.js'
export * from './domain/vehicle/rail-ascent.js'
export * from './domain/vehicle/rail-shape.js'
export * from './domain/vehicle/vehicle-motion.js'
export * from './domain/vehicle/vehicle-frame.js'
export * from './domain/weather.js'
export * from './domain/weather-gameplay.js'
export * from './domain/villager-trade.js'
export * from './domain/status-effect.js'
export * from './domain/survival-hunger.js'
export * from './domain/brewing.js'
export {
  blockOfPlaceableItem,
  isPlaceableItem,
  itemOfBlock,
  type PlaceableItemType,
} from '@nerima-games/mc-kernel'
export * from './domain/interactions/use-block.js'
export * from './domain/interactions/use-eye-of-ender.js'
export * from './stages/registration.js'
export { getGoalProgressView, GoalProgressViewSchema } from './stages/goal-observation.js'
export type { GoalProgressView, GoalProgressViewEncoded } from './stages/goal-observation.js'
export { GoalProgressSaveSchema, goalProgressSaveRegistration } from './stages/goal-progress-save.js'
export type { GoalProgressSave } from './stages/goal-progress-save.js'
export { GameplayBlockStateWorld } from './stages/gameplay-block-state-world.js'
export type { GameplayBlockStateWorldApi } from './stages/gameplay-block-state-world.js'
export * from './stages/gameplay-owner-registrations.js'
export * from './stages/ender-dragon-encounter-stage.js'
export * from './stages/stage-ids.js'
export * from './stages/targeted-right-click-route.js'
export * from './stages/audio-cues.js'

// --- Formerly provisional --------------------------------------------------
// This repository carried six local mirrors for packages that were not yet
// published, and none of their vocabularies were ever re-exported wholesale.
// All six are now deleted; every mirrored symbol is taken directly from its
// real package.
//
//   domain/frame-contract.ts, domain/item-vocabulary.ts,
//   domain/position-key.ts, domain/block-position-key.ts   (W1-M3, kernel)
//   domain/block-vocabulary.ts                              (W1-M4, kernel
//     0.6.0 — capabilityOfBlockId replaces the four renamed predicates,
//     resistsExplosion(id, power) replaces resistsNormalExplosion(id))
//   domain/chunk-store-port.ts                              (W1-M5,
//     @nerima-games/mc-worldgen 0.3.0)
//   domain/portal-frame-port.ts                             (W1-M5,
//     @nerima-games/mc-kernel — its header's original repoint target named
//     mc-worldgen, but by the time of removal mc-worldgen no longer carried
//     the portal-frame family at all; kernel owns it)
//
// Consumers of `StageId`, `DeltaTimeSecs`, `StackCount`, `CameraPoseSnapshot`,
// `ClockPort`, `FrameServices`, `GameModule`, `StageRegistration`, `ItemType`,
// `BlockPositionKey`, `BlockType`, `BlockPosition`, `BlockId`, `ChunkCoord`,
// `AIR_BLOCK_ID`, `blockIdOf`, `blockTypeOfId`, `dropOfBlockId`,
// `capabilityOfBlockId`, `supportRuleOfBlockId`, `detectNetherPortal`,
// `generatePortalLayout` and the rest of the block and portal-frame
// vocabulary take them directly from `@nerima-games/mc-kernel` now;
// `ChunkStore`, `ChunkStoreApi` and the rest of the chunk-store vocabulary
// take them directly from `@nerima-games/mc-worldgen`.
//
// `domain/chunk-window.ts` is re-exported because it is this repository's
// own: the bridge from an `Effect`-shaped store to the synchronous accessor
// kernel's portal rule takes. It named the mirrors in its own header while
// they existed; it needed no change when they were deleted.
//
// `isPlaceableItem` is the narrow exception: gameplay consumers need the guard
// before requesting placement, so the barrel exports that operation without
// republishing kernel's block and item rosters.
//
// None of `ChunkStore`, `EntityManagerApi` or `InventoryServiceApi` is
// re-exported wholesale, because doing so would make them published API of a
// package that does not own them: this repository CALLS mc-worldgen's and
// mc-sim's services, it does not name them for anyone else. Consumers take
// that vocabulary from mc-worldgen and mc-sim directly. Same call, and the
// same reason, as mc-sim's and mc-render's barrels.
//
// `ChunkStore`, `EntityManager`, `EntityManagerApi`, `InventoryService` and
// `InventoryServiceApi` are nonetheless VISIBLE to a consumer, because they
// appear in the type of `makeGameplayStages`. That
// is why they are in the "Supporting declarations" section of `api-lock.md`: not
// exported, but named by an export.
//
// `MobBehaviour` and `repairMobBehaviour` ARE exported, and that is not an
// inconsistency. They are this repository's own — the instantiation of mc-sim's
// behaviour parameter and the repair function mc-sim's load path delegates to —
// and a host has to import them by name in order to build the roster correctly.
// `domain/entities/mob-frame.ts` explains why no compiler can check that it did.
