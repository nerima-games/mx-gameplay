import { blockTypeOfId, type RandomSeed } from '@nerima-games/mc-kernel'
import { Result } from 'effect'
import type { GoalStageId } from '../domain/goal-catalog.js'
import type { AutopilotIntent, AutopilotOutcome } from './intent.js'
import type { AutopilotObservation } from './observation.js'

export type AutopilotObjective = Readonly<{ start: GoalStageId; end: GoalStageId }>
export type AutopilotMemory = Readonly<{ objective: AutopilotObjective; seed: RandomSeed }>
export type AutopilotDecision =
  | { readonly _tag: 'Continue'; readonly memory: AutopilotMemory; readonly intent: AutopilotIntent }
  | { readonly _tag: 'Finished'; readonly memory: AutopilotMemory }
  | { readonly _tag: 'GaveUp'; readonly memory: AutopilotMemory; readonly reason: 'UnsupportedObjective' | 'NoVisibleLog' }
  | { readonly _tag: 'GaveUp'; readonly memory: AutopilotMemory; readonly reason: 'ActionFailed'; readonly outcome: Exclude<AutopilotOutcome, { readonly _tag: 'Completed' }> }

export const startAutopilot = (objective: AutopilotObjective, seed: RandomSeed): AutopilotMemory => ({ objective, seed })

/** Choose the next action from the bounded observation and the preceding result. */
export const decideAutopilot = (memory: AutopilotMemory, observation: AutopilotObservation, lastOutcome: AutopilotOutcome | undefined): AutopilotDecision => {
  if (lastOutcome !== undefined && lastOutcome._tag !== 'Completed') return { _tag: 'GaveUp', memory, reason: 'ActionFailed', outcome: lastOutcome }
  if (memory.objective.start !== 'logs' || memory.objective.end !== 'logs') return { _tag: 'GaveUp', memory, reason: 'UnsupportedObjective' }
  const logs = observation.storage.inventory.slots.reduce((sum, slot) => sum + (slot?.item === 'oak_log' ? slot.count : 0), 0)
  if (logs >= 3) return { _tag: 'Finished', memory }
  const log = observation.blocks.find((block) => Result.getOrUndefined(blockTypeOfId(block.block)) === 'oak_log')
  if (log === undefined) return { _tag: 'GaveUp', memory, reason: 'NoVisibleLog' }
  return { _tag: 'Continue', memory, intent: { _tag: 'Break', target: log.position } }
}
