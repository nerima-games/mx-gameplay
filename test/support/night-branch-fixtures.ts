import { InterpolationFraction } from '@nerima-games/mc-kernel'
import { Effect } from 'effect'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { openPlainsWorld } from './plains-flat-source.js'
import type { AutopilotObjective } from '../../src/autopilot/decide.js'

export const seed1Origin: string = 'bot-1-t180-a39b28be76294173'

export const openSeed1EveningWorld: () => ReturnType<typeof openPlainsWorld> = () => Effect.gen(function* () {
  // Roll seed 2: with the world's own seed, the night's hostile cap fills with mobs that never
  // notice the player, so standing exposed costs nothing and shows no contrast with a shelter.
  const world = yield* openPlainsWorld(1, { logs: true, runtimeSeed: 2 })
  yield* world.world.time.setTimeOfDay(InterpolationFraction(0.49))
  return world
})

export const nightBranchObjective: AutopilotObjective = { start: GoalStageId('logs'), end: GoalStageId('logs') }
