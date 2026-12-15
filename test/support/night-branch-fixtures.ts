import { GoalStageId } from '../../src/domain/goal-catalog.js'
import type { AutopilotObjective } from '../../src/autopilot/decide.js'

export const nightBranchObjective: AutopilotObjective = { start: GoalStageId('logs'), end: GoalStageId('logs') }
