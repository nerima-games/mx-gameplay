/** One bot run on generated terrain, reported as JSON Lines. */
import { parseArgs } from 'node:util'
import { RandomSeed } from '@nerima-games/mc-kernel'
import { ChunkCapacity, generatedDimensionChunkSource, NoiseSeed, type ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'
import type { MobBehaviour } from '../../../src/domain/entities/mob-frame.js'
import { GOAL_CATALOG, GoalStageId, type GoalObservation } from '../../../src/domain/goal-catalog.js'
import { makeGeneratedWorld } from '../../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../../src/headless/runtime.js'
import { ChunkRadius, loadTerrainAround, withTerrainStreaming } from '../../../src/headless/streaming.js'
import { runProgressionBot } from '../main.js'

const RADIUS = ChunkRadius(3)
/** The store's default 256 is smaller than the terrain a full run walks over and edits. */
const CHUNK_CAPACITY = ChunkCapacity(4096)

const stages = GOAL_CATALOG.flatMap((goal) => goal.stages)

export type RunSeedOptions = Readonly<{ seed: number; objective: GoalStageId; maxTicks: number }>

export const parseRunSeedArgs = (args: ReadonlyArray<string>): RunSeedOptions => {
  const { values } = parseArgs({ args: [...args], options: { seed: { type: 'string' }, objective: { type: 'string', default: 'return-portal' }, 'max-ticks': { type: 'string' } } })
  const integer = (name: string, text: string | undefined, minimum: number): number => {
    const value = text === undefined || text.trim() === '' ? Number.NaN : Number(text)
    if (!Number.isSafeInteger(value) || value < minimum) throw new Error(`--${name} must be an integer of at least ${minimum}`)
    return value
  }
  const objective = GoalStageId(values.objective)
  if (!stages.some((stage) => stage.id === objective)) throw new Error(`--objective is not a goal stage: ${values.objective}`)
  return { seed: integer('seed', values.seed, 0), objective, maxTicks: integer('max-ticks', values['max-ticks'], 1) }
}

/** Stages the inventory alone can prove; event stages are only visible through the run's result. */
const heldStages = (goals: GoalObservation): ReadonlyArray<GoalStageId> => stages
  .filter((stage) => stage.alternatives.some((conditions) => conditions.every((condition) => condition.kind === 'item' && (goals[condition.signal] ?? 0) >= condition.atLeast)))
  .map((stage) => stage.id)

const runSeed = ({ seed, objective, maxTicks }: RunSeedOptions, write: (record: Readonly<Record<string, unknown>>) => void) => Effect.gen(function* () {
  const noiseSeed = Result.getOrThrow(NoiseSeed.result(seed))
  const generated = { seed, chunkCapacity: CHUNK_CAPACITY }
  const overworld = yield* makeGeneratedWorld<MobBehaviour>(generated)
  const nether = yield* makeGeneratedWorld<MobBehaviour>({ ...generated, chunkSource: generatedDimensionChunkSource(noiseSeed, 'nether') })
  const end = yield* makeGeneratedWorld<MobBehaviour>({ ...generated, chunkSource: generatedDimensionChunkSource(noiseSeed, 'end') })
  const worlds = { overworld, nether, end }
  const stores: ChunkStoreRegistryApi = { forDimension: (dimension) => worlds[dimension].chunkStore }
  yield* loadTerrainAround(overworld.chunkStore, (yield* overworld.player.pose).feetPosition, RADIUS)
  const runtime = withTerrainStreaming(
    yield* makeHeadlessRuntime(overworld, RandomSeed(seed), stores, { worldSeed: noiseSeed }),
    stores,
    { radius: RADIUS },
  )
  const reached = new Set<GoalStageId>()
  let died = false
  const result = yield* runProgressionBot(runtime, stores, { start: GoalStageId('logs'), end: objective }, RandomSeed(seed), (observation) => {
    for (const stage of heldStages(observation.goals)) {
      if (reached.has(stage)) continue
      reached.add(stage)
      write({ type: 'stage', stage, tick: observation.tick })
    }
    died = observation.vitals.healthPoints <= 0
    return died || observation.tick >= maxTicks
  })
  const frame = yield* runtime.observe
  const outcome = result._tag === 'Stopped' ? (died ? 'Died' : 'TickLimit') : result._tag
  write({
    type: 'result', seed, objective, maxTicks, outcome,
    ...(result._tag === 'GaveUp' ? { reason: result.reason, ...(result.reason === 'ActionFailed' ? { failure: result.outcome } : {}) } : {}),
    tick: frame.tick,
    health: (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints,
    position: frame.pose.feetPosition,
  })
  return outcome
})

if (import.meta.main) {
  const options = parseRunSeedArgs(process.argv.slice(2))
  void Effect.runPromise(runSeed(options, (record) => { process.stdout.write(`${JSON.stringify(record)}\n`) }))
    .then((outcome) => { process.exitCode = outcome === 'Finished' ? 0 : 1 })
}
