import { InterpolationFraction } from '@nerima-games/mc-kernel'
import { Effect } from 'effect'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { openPlainsWorld } from './plains-flat-source.js'
import type { AutopilotObjective } from '../../src/autopilot/decide.js'

export const seed1Origin: string = 'bot-1-t180-f6403187f101112f'

export const openSeed1EveningWorld: () => ReturnType<typeof openPlainsWorld> = () => Effect.gen(function* () {
  const world = yield* openPlainsWorld(1, { logs: true })
  yield* world.world.time.setTimeOfDay(InterpolationFraction(0.49))
  return world
})

export const nightBranchObjective: AutopilotObjective = { start: GoalStageId('logs'), end: GoalStageId('logs') }
