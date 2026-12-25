import { blockTypeOfId, type BlockPosition, type ItemType, type PositionAxis, type RandomSeed, type StackCount } from '@nerima-games/mc-kernel'
import { Result } from 'effect'
import type { StorageLocation } from '@nerima-games/mc-sim'
import { GoalStageId } from '../domain/goal-catalog.js'
import type { AutopilotExploration } from './explore.js'
import type { AutopilotIntent, AutopilotOutcome } from './intent.js'
import type { AutopilotObservation } from './observation.js'
import { decideGroupA } from './stages/a.js'
import { decideGroupB } from './stages/b.js'
import { decideGroupC } from './stages/c.js'
import { decideGroupD } from './stages/d.js'

export type AutopilotObjective = Readonly<{ start: GoalStageId; end: GoalStageId }>
export type AutopilotMemory = Readonly<{ objective: AutopilotObjective; seed: RandomSeed; selected?: StorageLocation; smeltPhase?: 'fuel' | 'wait' | 'collect'; pour?: Readonly<{ cell: BlockPosition; tick: AutopilotObservation['tick'] }>; eating?: Readonly<{ item: ItemType; count: StackCount }>; nightSeen?: boolean; circled?: boolean; end?: Readonly<{ bearing?: Readonly<{ x: PositionAxis; z: PositionAxis }>; origin?: Readonly<{ x: PositionAxis; z: PositionAxis }>; dragonDefeated?: boolean }>; exploration?: AutopilotExploration }>
export type AutopilotDecision =
  | { readonly _tag: 'Continue'; readonly memory: AutopilotMemory; readonly intent: AutopilotIntent }
  | { readonly _tag: 'Finished'; readonly memory: AutopilotMemory }
  | { readonly _tag: 'GaveUp'; readonly memory: AutopilotMemory; readonly reason: 'UnsupportedObjective' | 'NoVisibleLog' | 'NoVisibleAnimal' | 'NoVisibleStone' | 'NoVisibleOre' | 'NoVisibleFluid' | 'NoVisibleGravel' | 'NoVisibleMob' | 'NoVisibleFortress' | 'NoVisibleStronghold' | 'NoFuel' | 'NoPlacementSpace' | 'NoWalkableFloor' | 'SearchExhausted' }
  | { readonly _tag: 'GaveUp'; readonly memory: AutopilotMemory; readonly reason: 'ActionFailed'; readonly outcome: Exclude<AutopilotOutcome, { readonly _tag: 'Completed' }> }

const groupBEnds: ReadonlyArray<GoalStageId> = ['torch', 'shelter-or-bed', 'morning', 'iron-ore', 'smelt-iron', 'iron-pickaxe', 'bucket', 'diamonds', 'diamond-pickaxe', 'obsidian'].map((end) => GoalStageId(end))
const groupCEnds: ReadonlyArray<GoalStageId> = ['flint-and-steel', 'portal-frame', 'enter-nether', 'nether-fortress', 'defeat-blaze', 'blaze-rods', 'blaze-powder', 'ender-pearls'].map((end) => GoalStageId(end))
const groupDEnds: ReadonlyArray<GoalStageId> = ['ender-eyes', 'throw-eye', 'stronghold', 'insert-eye', 'enter-end', 'defeat-dragon', 'return-portal'].map((end) => GoalStageId(end))

export const startAutopilot = (objective: AutopilotObjective, seed: RandomSeed): AutopilotMemory => ({ objective, seed })

/** Choose the next action from the bounded observation and the preceding result. */
export const decideAutopilot = (memory: AutopilotMemory, observation: AutopilotObservation, lastOutcome: AutopilotOutcome | undefined): AutopilotDecision => {
  if (lastOutcome !== undefined && lastOutcome._tag !== 'Completed') return { _tag: 'GaveUp', memory, reason: 'ActionFailed', outcome: lastOutcome }
  const current = lastOutcome?._tag === 'Completed' && lastOutcome.selected !== undefined ? { ...memory, selected: lastOutcome.selected } : memory
  if ((current.objective.end === 'crafting-table' || current.objective.end === 'wooden-pickaxe' || current.objective.end === 'cobblestone' || current.objective.end === 'stone-pickaxe' || current.objective.end === 'stone-sword' || current.objective.end === 'furnace' || current.objective.end === 'animal' || current.objective.end === 'raw-meat' || current.objective.end === 'cook-meat' || current.objective.end === 'eat-meat') && (current.objective.start === 'logs' || current.objective.start === current.objective.end)) return decideGroupA(current, observation)
  if (groupBEnds.includes(current.objective.end) && (current.objective.start === 'logs' || current.objective.start === current.objective.end)) return decideGroupB(current, observation)
  if (groupCEnds.includes(current.objective.end) && (current.objective.start === 'logs' || current.objective.start === current.objective.end)) return decideGroupC(current, observation)
  if (groupDEnds.includes(current.objective.end) && (current.objective.start === 'logs' || current.objective.start === current.objective.end)) return decideGroupD(current, observation)
  if (memory.objective.start !== 'logs' || memory.objective.end !== 'logs') return { _tag: 'GaveUp', memory, reason: 'UnsupportedObjective' }
  const logs = observation.storage.inventory.slots.reduce((sum, slot) => sum + (slot?.item === 'oak_log' ? slot.count : 0), 0)
  if (logs >= 3) return { _tag: 'Finished', memory }
  const feet = observation.pose.feetPosition
  const log = observation.blocks.filter((block) => Result.getOrUndefined(blockTypeOfId(block.block)) === 'oak_log').sort((a, b) => Math.hypot(a.position.x + 0.5 - feet.x, a.position.y + 0.5 - feet.y, a.position.z + 0.5 - feet.z) - Math.hypot(b.position.x + 0.5 - feet.x, b.position.y + 0.5 - feet.y, b.position.z + 0.5 - feet.z))[0]
  if (log === undefined) return { _tag: 'GaveUp', memory, reason: 'NoVisibleLog' }
  return { _tag: 'Continue', memory, intent: { _tag: 'Break', target: log.position } }
}
