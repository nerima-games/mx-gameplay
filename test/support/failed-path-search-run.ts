/**
 * A headless run on generated terrain that starts 200 ticks before night falls and
 * ends in it, with the record of failed searches either kept or cleared every tick.
 */
import { ChunkAxis, RandomSeed, chunkCoord } from '@nerima-games/mc-kernel'
import { Effect, Ref } from 'effect'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeGeneratedWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { hashGameplayState } from './state-hash.js'

const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

export type NightRun = Readonly<{ trace: ReadonlyArray<string>; kinds: ReadonlySet<string>; remembered: number; dayTicks: number; nightTicks: number }>

export const runNight = (seed: number, ticks: number, remember: boolean): Effect.Effect<NightRun, unknown> => Effect.gen(function* () {
  const world = yield* makeGeneratedWorld<MobBehaviour>({ seed })
  for (let cx = -3; cx <= 2; cx += 1) {
    for (let cz = -3; cz <= 2; cz += 1) yield* world.chunkStore.load(chunkCoord(ChunkAxis(cx), ChunkAxis(cz)))
  }
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(seed), { forDimension: () => world.chunkStore })
  yield* world.time.restore({ ticks: 17_800, dayLengthTicks: 24_000 })
  const trace: Array<string> = []
  const kinds = new Set<string>()
  let remembered = 0
  let nightTicks = 0
  for (let tick = 0; tick < ticks; tick += 1) {
    if (!remember) yield* Ref.set(runtime.state.failedPathSearches, new Map())
    yield* runtime.tick(idle)
    if (yield* world.time.isNight) nightTicks += 1
    const { state } = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    for (const entity of state.entities) kinds.add(entity.kind)
    remembered = Math.max(remembered, (yield* Ref.get(runtime.state.failedPathSearches)).size)
    trace.push(hashGameplayState({ entities: state.entities, observation: yield* runtime.observe }))
  }
  return { trace, kinds, remembered, dayTicks: ticks - nightTicks, nightTicks }
})
