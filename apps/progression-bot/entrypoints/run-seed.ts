/** One bot run on generated terrain, reported as JSON Lines. */
import { parseArgs } from 'node:util'
import { RandomSeed } from '@nerima-games/mc-kernel'
import { ChunkCapacity, generatedDimensionChunkSource, NoiseSeed, type ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { PlayerStorageSnapshotSchema, type TimeServiceApi } from '@nerima-games/mc-sim'
import { Effect, Ref, Result } from 'effect'
import type { MobBehaviour } from '../../../src/domain/entities/mob-frame.js'
import { GOAL_CATALOG, GoalStageId, updateGoalProgress, type GoalProgress } from '../../../src/domain/goal-catalog.js'
import { makeGeneratedWorld } from '../../../src/domain/in-memory-world.js'
import { makeHeadlessBedPort } from '../../../src/headless/bed.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../../../src/headless/runtime.js'
import { ChunkRadius, loadTerrainAround, withTerrainStreaming } from '../../../src/headless/streaming.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../../src/stages/gameplay-owner-registrations.js'
import { inventoryGoals } from '../../../src/stages/goal-observation.js'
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

/** Signals nothing in gameplay observes yet, so a stage that needs one is never timed. */
const UNOBSERVED_SIGNALS: ReadonlySet<string> = new Set([
  'placedCraftingTableOpened', 'animalSeen', 'meatCookedInFurnace', 'morningAfterFirstNight', 'ironSmelted',
  'netherFortressFound', 'enderEyeThrown', 'strongholdFound', 'enderEyeInserted', 'adjacentSolidWalls', 'solidRoof',
])

const untimed = stages
  .filter((stage) => stage.alternatives.every((conditions) => conditions.some((condition) => UNOBSERVED_SIGNALS.has(condition.signal))))
  .map((stage) => stage.id)

type Write = (record: Readonly<Record<string, unknown>>) => void

class RunCut {
  readonly outcome: 'Died' | 'TickLimit'
  constructor(outcome: 'Died' | 'TickLimit') {
    this.outcome = outcome
  }
}

export type RunOutcome = RunCut['outcome'] | Exclude<Effect.Success<ReturnType<typeof runProgressionBot>>['_tag'], 'Stopped'>

/** Run the bot from logs to the objective, running no tick past the limit, and report each stage as the game completes it. */
export const reportRun = (
  runtime: HeadlessRuntime,
  stores: ChunkStoreRegistryApi,
  time: TimeServiceApi,
  { seed, objective, maxTicks }: RunSeedOptions,
  write: Write,
): Effect.Effect<RunOutcome, Effect.Error<ReturnType<typeof runProgressionBot>>> => Effect.gen(function* () {
  const reached = new Set<GoalStageId>()
  const report = (progress: GoalProgress, at: number): void => {
    for (const stage of Object.values(progress).flatMap((done) => [...(done ?? [])])) {
      if (reached.has(stage)) continue
      reached.add(stage)
      write({ type: 'stage', stage, tick: at })
    }
  }
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    if ((yield* runtime.observe).tick >= maxTicks) return yield* Effect.die(new RunCut('TickLimit'))
    yield* runtime.tick(input)
    report(yield* Ref.get(runtime.state.goalProgress), (yield* runtime.observe).tick)
    if ((yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints <= 0) return yield* Effect.die(new RunCut('Died'))
  })
  // Sleeping waits through ticks of its own, so the bed port has to be rebuilt on the limited tick.
  const bed = makeHeadlessBedPort({ coordinator: runtime.coordinator, stores, time, weather: runtime.state.weather, tick })
  const limited: HeadlessRuntime = Object.create(runtime, { tick: { value: tick, enumerable: true }, bed: { value: bed, enumerable: true } })
  // Crafting advances no tick, so an item can be made and used up between two of them.
  const observed = runProgressionBot(limited, stores, { start: GoalStageId('logs'), end: objective }, RandomSeed(seed), (observation) => {
    report(updateGoalProgress(GOAL_CATALOG, {}, observation.goals), observation.tick)
    return false
  })
  const end = yield* observed.pipe(
    Effect.flatMap((result) => result._tag === 'Stopped' ? Effect.die(new Error('the seed runner never asks the bot to stop')) : Effect.succeed({
      outcome: result._tag,
      ...(result._tag === 'GaveUp' ? { reason: result.reason, ...(result.reason === 'ActionFailed' ? { failure: result.outcome } : {}) } : {}),
    })),
    Effect.catchDefect((defect) => defect instanceof RunCut ? Effect.succeed({ outcome: defect.outcome }) : Effect.die(defect)),
  )
  const frame = yield* runtime.observe
  const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
  report(updateGoalProgress(GOAL_CATALOG, yield* Ref.get(runtime.state.goalProgress), inventoryGoals(storage.state)), frame.tick)
  write({
    type: 'result', seed, objective, maxTicks, ...end,
    tick: frame.tick,
    health: (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints,
    position: frame.pose.feetPosition,
    untimed,
  })
  return end.outcome
})

const runSeed = (options: RunSeedOptions, write: Write) => Effect.gen(function* () {
  const { seed } = options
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
  return yield* reportRun(runtime, stores, overworld.time, options, write)
})

if (import.meta.main) {
  const options = parseRunSeedArgs(process.argv.slice(2))
  void Effect.runPromise(runSeed(options, (record) => { process.stdout.write(`${JSON.stringify(record)}\n`) }))
    .then((outcome) => { process.exitCode = outcome === 'Finished' ? 0 : 1 })
}
