import type { BlockPosition, EntityId, ItemType, NonNegativeTickCount, Position, StackCount } from '@nerima-games/mc-kernel'
import type { CraftGrid, StorageLocation } from '@nerima-games/mc-sim'

/** A request describes one player action; it does not grant items or move the player directly. */
export type AutopilotIntent =
  | { readonly _tag: 'Walk'; readonly destination: Position }
  | { readonly _tag: 'Look'; readonly target: Position }
  | { readonly _tag: 'Break'; readonly target: BlockPosition }
  | { readonly _tag: 'Place'; readonly target: BlockPosition }
  | { readonly _tag: 'UseItem' }
  | { readonly _tag: 'UseBlock'; readonly target: BlockPosition }
  | { readonly _tag: 'Attack'; readonly target: EntityId }
  | { readonly _tag: 'Craft'; readonly grid: CraftGrid; readonly station?: BlockPosition }
  | { readonly _tag: 'Smelt'; readonly station: BlockPosition; readonly operation: SmeltOperation }
  | { readonly _tag: 'Select'; readonly location: StorageLocation }
  /** Put on the piece of armor held there. Nothing is taken off for it. */
  | { readonly _tag: 'Equip'; readonly location: StorageLocation }
  /** Throw away the whole stack held there, behind the player. */
  | { readonly _tag: 'Drop'; readonly location: StorageLocation }
  | { readonly _tag: 'Wait'; readonly ticks: NonNegativeTickCount }

/** Furnace transfers use the player's inventory; advancement occurs only during runtime ticks. */
export type SmeltOperation =
  | { readonly _tag: 'InsertInput'; readonly item: ItemType; readonly count: StackCount }
  | { readonly _tag: 'InsertFuel'; readonly item: ItemType; readonly count: StackCount }
  | { readonly _tag: 'CollectOutput' }

export type AutopilotOutcome =
  /** `killed` is set by a blow that was the end of an enderman; other mobs are not watched for it. */
  | { readonly _tag: 'Completed'; readonly selected?: StorageLocation; readonly killed?: true }
  | { readonly _tag: 'Failed'; readonly reason: 'Unavailable' | 'OutOfReach' | 'Blocked' | 'MissingItems' | 'NoRecipe' | 'NoFuel' | 'NoRoom'; readonly cause?: unknown }
  | { readonly _tag: 'TimedOut' }
