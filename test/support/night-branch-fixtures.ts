import { GoalStageId } from '../../src/domain/goal-catalog.js'
import type { AutopilotObjective } from '../../src/autopilot/decide.js'

export const seed1Origin: string = 'bot-1-t180-6909ec0cb8641a84'

export const nightBranchObjective: AutopilotObjective = { start: GoalStageId('logs'), end: GoalStageId('logs') }
