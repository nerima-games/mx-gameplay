import { Effect, Result } from 'effect'
import type { AutopilotIntent, AutopilotOutcome } from '../../src/autopilot/intent.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'

export const walkHeadless = (runtime: HeadlessRuntime, intent: Extract<AutopilotIntent, { readonly _tag: 'Walk' }>): Effect.Effect<AutopilotOutcome> => Effect.gen(function* () {
  for (let tick = 0; tick < 100; tick += 1) {
    const before = (yield* runtime.observe).pose.feetPosition
    const dx = intent.destination.x - before.x, dz = intent.destination.z - before.z
    if (Math.hypot(dx, dz) < 0.35) return { _tag: 'Completed' }
    const stepped = yield* Effect.result(runtime.tick({ movement: { forward: 1, strafe: 0 }, jump: false, sneak: false, sprint: true, viewpoint: { yawRadians: Math.atan2(-dx, -dz), pitchRadians: 0 } }))
    if (Result.isFailure(stepped)) return { _tag: 'Failed', reason: 'Blocked', cause: stepped.failure }
    const after = (yield* runtime.observe).pose.feetPosition
    const distance = Math.hypot(after.x - before.x, after.z - before.z)
    if (distance > 0) {
      const activity = yield* Effect.result(runtime.state.survivalHunger.submit({ _tag: 'sprint', distance }))
      if (Result.isFailure(activity)) return { _tag: 'Failed', reason: 'Unavailable', cause: activity.failure }
    }
  }
  return { _tag: 'TimedOut' }
})
