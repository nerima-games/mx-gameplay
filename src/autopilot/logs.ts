import { craftGrid } from '@nerima-games/mc-sim'
import { Result } from 'effect'
import type { AutopilotObservation } from './observation.js'

export const LOG_TYPES = ['oak_log', 'spruce_log', 'jungle_log', 'acacia_log'] as const
export type LogType = (typeof LOG_TYPES)[number]

export const isLog = (type: string | undefined): type is LogType =>
  type !== undefined && LOG_TYPES.some((log) => log === type)

export const logCount = (observation: AutopilotObservation): number =>
  observation.storage.inventory.slots.reduce((sum, slot) => sum + (slot !== null && slot !== undefined && isLog(slot.item) ? slot.count : 0), 0)

export const heldLog = (observation: AutopilotObservation): LogType | undefined =>
  LOG_TYPES.find((log) => observation.storage.inventory.slots.some((slot) => slot?.item === log && slot.count > 0))

export const plankGrid = (log: LogType) => Result.getOrThrow(craftGrid(1, 1, [log]))
