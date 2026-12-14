import { Effect } from 'effect'
import type { AutopilotIntent, AutopilotOutcome } from '../../src/autopilot/intent.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'

/** `UseBlock` is a right click on the target cell; a bed puts the player to sleep. */
export const useBlockHeadless = (runtime: HeadlessRuntime, intent: Extract<AutopilotIntent, { readonly _tag: 'UseBlock' }>): Effect.Effect<AutopilotOutcome> => Effect.gen(function* () {
  const slept = yield* runtime.bed.sleep(intent.target)
  switch (slept._tag) {
    case 'SleepAccepted': return { _tag: 'Completed' } as const
    case 'OutOfReach': return { _tag: 'Failed', reason: 'OutOfReach' } as const
    case 'NotABed': return { _tag: 'Failed', reason: 'Unavailable' } as const
    case 'SleepRejected':
    case 'Interrupted':
    case 'Failed': return { _tag: 'Failed', reason: 'Blocked', cause: slept } as const
    default: return slept satisfies never
  }
})
