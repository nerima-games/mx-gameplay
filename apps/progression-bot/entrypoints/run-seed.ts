/** One bot run on generated terrain, reported as JSON Lines. */
import { parseArgs } from 'node:util'
import { blockIdOf, CHUNK_SIZE_XZ, RandomSeed } from '@nerima-games/mc-kernel'
import { blockIndex, CHUNK_HEIGHT, ChunkCapacity, generatedDimensionChunkSource, NoiseSeed, type ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { PlayerStorageSnapshotSchema, type TimeServiceApi } from '@nerima-games/mc-sim'
import { Effect, Option, Ref, Result } from 'effect'
import type { MobBehaviour } from '../../../src/domain/entities/mob-frame.js'
import { GOAL_CATALOG, GoalStageId, updateGoalProgress, type GoalProgress } from '../../../src/domain/goal-catalog.js'
import { makeGeneratedWorld } from '../../../src/domain/in-memory-world.js'
import { makeHeadlessBedPort } from '../../../src/headless/bed.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../../../src/headless/runtime.js'
import { ChunkRadius, loadTerrainAround, withTerrainStreaming } from '../../../src/headless/streaming.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../../src/stages/gameplay-owner-registrations.js'
import type { AutopilotObservation } from '../../../src/autopilot/observation.js'
import { inventoryGoals } from '../../../src/stages/goal-observation.js'
import { RUN_ELEMENTS, runFullRun, type RunElement } from '../full-run.js'
import { runProgressionBot } from '../main.js'

const RADIUS = ChunkRadius(3)
/** The store's default 256 is smaller than the terrain a full run walks over and edits. */
const CHUNK_CAPACITY = ChunkCapacity(4096)

const stages = GOAL_CATALOG.flatMap((goal) => goal.stages)

/** With `through`, the run takes the elements of a full run in order up to that one, and `objective` is not used. */
export type RunSeedOptions = Readonly<{ seed: number; objective: GoalStageId; maxTicks: number; through?: RunElement }>

export const parseRunSeedArgs = (args: ReadonlyArray<string>): RunSeedOptions => {
  const { values } = parseArgs({ args: [...args], options: { seed: { type: 'string' }, objective: { type: 'string', default: 'return-portal' }, through: { type: 'string' }, 'max-ticks': { type: 'string' } } })
  const integer = (name: string, text: string | undefined, minimum: number): number => {
    const value = text === undefined || text.trim() === '' ? Number.NaN : Number(text)
    if (!Number.isSafeInteger(value) || value < minimum) throw new Error(`--${name} must be an integer of at least ${minimum}`)
    return value
  }
  const objective = GoalStageId(values.objective)
  if (!stages.some((stage) => stage.id === objective)) throw new Error(`--objective is not a goal stage: ${values.objective}`)
  const through = RUN_ELEMENTS.find((element) => element === values.through)
  if (values.through !== undefined && through === undefined) throw new Error(`--through is not an element of a full run: ${values.through}`)
  return { seed: integer('seed', values.seed, 0), objective, maxTicks: integer('max-ticks', values['max-ticks'], 1), ...(through === undefined ? {} : { through }) }
}

type Write = (record: Readonly<Record<string, unknown>>) => void

class RunCut {
  readonly outcome: 'Died' | 'TickLimit'
  constructor(outcome: 'Died' | 'TickLimit') {
    this.outcome = outcome
  }
}

export type RunOutcome = RunCut['outcome'] | 'Finished' | 'GaveUp'

/** Run the bot from logs to the objective, running no tick past the limit, and report each stage as the game completes it. */
export const reportRun = (
  runtime: HeadlessRuntime,
  stores: ChunkStoreRegistryApi,
  time: TimeServiceApi,
  { seed, objective, maxTicks, through }: RunSeedOptions,
  write: Write,
): Effect.Effect<RunOutcome, unknown> => Effect.gen(function* () {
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
    const traceBefore = process.env.K05_TRACE === '1' ? yield* runtime.observe : undefined
    yield* runtime.tick(input)
    if (traceBefore !== undefined) {
      const after = yield* runtime.observe
      write({ type: 'trace_tick', tick: traceBefore.tick, input, from: traceBefore.pose.feetPosition, to: after.pose.feetPosition })
    }
    report(yield* Ref.get(runtime.state.goalProgress), (yield* runtime.observe).tick)
    if ((yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints <= 0) return yield* Effect.die(new RunCut('Died'))
  })
  // Sleeping waits through ticks of its own, so the bed port has to be rebuilt on the limited tick.
  const bed = makeHeadlessBedPort({ coordinator: runtime.coordinator, stores, time, weather: runtime.state.weather, tick })
  const limited: HeadlessRuntime = Object.create(runtime, { tick: { value: tick, enumerable: true }, bed: { value: bed, enumerable: true } })
  // Crafting advances no tick, so an item can be made and used up between two of them.
  const watch = (observation: AutopilotObservation): void => { report(updateGoalProgress(GOAL_CATALOG, {}, observation.goals), observation.tick) }
  const single = runProgressionBot(limited, stores, { start: GoalStageId('logs'), end: objective }, RandomSeed(seed), (observation) => {
    watch(observation)
    return false
  }).pipe(Effect.flatMap((result) => result._tag === 'Stopped' ? Effect.die(new Error('the seed runner never asks the bot to stop')) : Effect.succeed({
    outcome: result._tag,
    ...(result._tag === 'GaveUp' ? { reason: result.reason, ...(result.reason === 'ActionFailed' ? { failure: result.outcome } : {}) } : {}),
  })))
  const full = (last: RunElement) => runFullRun(limited, stores, RandomSeed(seed), { through: last, note: write, watch }).pipe(Effect.map((result) => ({
    outcome: result._tag,
    ...(result._tag === 'GaveUp' ? { reason: result.reason, element: result.element, ...(result.outcome === undefined ? {} : { failure: result.outcome }) } : {}),
  })))
  const run: Effect.Effect<Readonly<{ outcome: RunOutcome }>, unknown> = through === undefined ? single : full(through)
  const end = yield* run.pipe(
    Effect.catchDefect((defect) => defect instanceof RunCut ? Effect.succeed({ outcome: defect.outcome }) : Effect.die(defect)),
  )
  const frame = yield* runtime.observe
  const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
  report(updateGoalProgress(GOAL_CATALOG, yield* Ref.get(runtime.state.goalProgress), inventoryGoals(storage.state)), frame.tick)
  write({
    type: 'result', seed, ...(through === undefined ? { objective } : { through }), maxTicks, ...end,
    tick: frame.tick,
    health: (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints,
    position: frame.pose.feetPosition,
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
  if (process.env.K05_TRACE === '1') {
    const origin = (yield* overworld.player.pose).feetPosition
    const ids = new Map((['oak_log', 'spruce_log', 'jungle_log', 'acacia_log'] as const).map((name) => [Number(Option.getOrThrow(blockIdOf(name))), name]))
    let nearest: { x: number; y: number; z: number; type: string; horizontal: number; distance3d: number } | undefined
    let logs = 0
    const coords = yield* overworld.chunkStore.loadedCoords
    for (const coord of coords) {
      const chunk = yield* overworld.chunkStore.peek(coord)
      if (chunk === undefined) continue
      for (let x = 0; x < CHUNK_SIZE_XZ; x++) for (let z = 0; z < CHUNK_SIZE_XZ; z++) for (let y = 0; y < CHUNK_HEIGHT; y++) {
        const type = ids.get(chunk.blocks[blockIndex(x, y, z)] ?? -1)
        if (type === undefined) continue
        logs++
        const wx = coord.cx * CHUNK_SIZE_XZ + x, wz = coord.cz * CHUNK_SIZE_XZ + z
        const horizontal = Math.hypot(wx + 0.5 - origin.x, wz + 0.5 - origin.z)
        const distance3d = Math.hypot(horizontal, y + 0.5 - origin.y)
        if (nearest === undefined || distance3d < nearest.distance3d) nearest = { x: wx, y, z: wz, type, horizontal, distance3d }
      }
    }
    write({ type: 'trace_initial', origin, loadedChunks: coords.length, logBlocks: logs, nearest })
  }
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
