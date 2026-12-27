import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect } from 'effect'
import type { AutopilotIntent, AutopilotOutcome } from '../../src/trial-autopilot/intent.js'
import { craftHeadless } from '../../src/headless/crafting.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'

export const executeCraftSmelt = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, intent: Extract<AutopilotIntent, { readonly _tag: 'Craft' | 'Smelt' }>): Effect.Effect<AutopilotOutcome> => Effect.gen(function* () {
  const result = intent._tag === 'Craft' ? yield* craftHeadless(runtime, stores, intent) : yield* runtime.furnace.operate(intent)
  switch (result._tag) {
    case 'Crafted':
    case 'Transferred':
    case 'Collected': return { _tag: 'Completed' }
    case 'OutOfReach': return { _tag: 'Failed', reason: 'OutOfReach' }
    case 'MissingIngredients':
    case 'InsufficientItems': return { _tag: 'Failed', reason: 'MissingItems' }
    case 'NoMatch':
    case 'NoRecipe': return { _tag: 'Failed', reason: 'NoRecipe' }
    case 'NoFuel': return { _tag: 'Failed', reason: 'NoFuel' }
    case 'NoRoom': return { _tag: 'Failed', reason: 'NoRoom' }
    case 'Failed': return { _tag: 'Failed', reason: 'Unavailable', cause: result.cause }
    case 'ItemStackFailure': return { _tag: 'Failed', reason: 'Unavailable', cause: result.error }
    case 'StationMissing':
    case 'InvalidInput':
    case 'InvalidCount':
    case 'WrongItem':
    case 'Empty': return { _tag: 'Failed', reason: 'Unavailable' }
    default: return result satisfies never
  }
})
