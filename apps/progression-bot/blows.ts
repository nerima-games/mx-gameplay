import { Effect, Ref } from 'effect'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { inForce } from '../../src/probe.js'

/** What an enderman takes at a blow, once a second: three of them kill. */
const HEAVY_BLOW = 7
/** What a spider takes, the least of all that strike; hunger takes less at a time. */
const LIGHT_BLOW = 2
/** What may be healed in the tick a blow falls. */
const HEALED = 1

/** Asked once a tick, tells whether a heavy blow, or any blow, has fallen since it was last asked. Health that cannot be read counts as lost. */
export const watchForBlows = (runtime: Pick<HeadlessRuntime, 'state'>, weight: 'Any' | 'Heavy' = 'Heavy'): Effect.Effect<Effect.Effect<boolean>> => Effect.gen(function* () {
  const healthPoints = runtime.state.survivalHunger.snapshot.pipe(Effect.map(({ vitals }): number => vitals.healthPoints), Effect.orElseSucceed(() => 0))
  const least = weight === 'Any' ? LIGHT_BLOW : HEAVY_BLOW - HEALED
  let last = yield* healthPoints
  return Effect.map(Effect.all([healthPoints, Ref.get(runtime.state.tickCount)]), ([now, tick]) => {
    const struck = inForce(tick) && last - now >= least
    last = now
    return struck
  })
})

/** The same runtime, with the heavy blows that fall in its ticks counted. */
export const countBlows = (runtime: HeadlessRuntime): Effect.Effect<Readonly<{ runtime: HeadlessRuntime; blows: () => number }>> => Effect.gen(function* () {
  const struck = yield* watchForBlows(runtime)
  let count = 0
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    yield* runtime.tick(input)
    if (yield* struck) count += 1
  })
  const counted: HeadlessRuntime = Object.create(runtime, { tick: { value: tick, enumerable: true } })
  return { runtime: counted, blows: () => count }
})
