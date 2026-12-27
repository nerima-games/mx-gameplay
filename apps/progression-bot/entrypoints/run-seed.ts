/** One bot run on generated terrain, reported as JSON Lines. */
import { parseArgs } from 'node:util'
import { BlockAxis, blockPosition, blockTypeOfId, RandomSeed, StackCount } from '@nerima-games/mc-kernel'
import { ChunkCapacity, generatedDimensionChunkSource, NoiseSeed, type ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { itemStack, PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, type TimeServiceApi } from '@nerima-games/mc-sim'
import { Effect, Ref, Result } from 'effect'
import type { MobBehaviour } from '../../../src/domain/entities/mob-frame.js'
import { GOAL_CATALOG, GoalStageId, updateGoalProgress, type GoalProgress } from '../../../src/domain/goal-catalog.js'
import { makeGeneratedWorld } from '../../../src/domain/in-memory-world.js'
import { makeHeadlessBedPort } from '../../../src/headless/bed.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../../../src/headless/runtime.js'
import { ChunkRadius, loadTerrainAround, withTerrainStreaming } from '../../../src/headless/streaming.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GameplayEntityRosterSchema, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../../src/stages/gameplay-owner-registrations.js'
import type { AutopilotObservation } from '../../../src/autopilot/observation.js'
import { inventoryGoals } from '../../../src/stages/goal-observation.js'
import { RUN_ELEMENTS, runFullRun, type RunElement } from '../full-run.js'
import { writeFileSync } from 'node:fs'
import { inspect } from 'node:util'
import { runProgressionBot, trace, traced } from '../main.js'

// Measurement only: one stopped at the wall clock limit leaves its trace behind as well.
process.on('SIGTERM', () => { writeFileSync(process.env['TRACE'] ?? 'trace.txt', traced().join('\n')); process.exit(143) })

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
  /** Measurement only: the cells of the gate about the player, and what was going on when one of them changed. */
  const gate = new Map<string, Readonly<{ x: number; y: number; z: number; dimension: string }>>()
  const watchGate = (events: string) => Effect.gen(function* () {
    const { tick: now, pose } = yield* runtime.observe
    const at = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose.feetPosition
    const blockAt = (dimension: string, x: number, y: number, z: number) => Effect.map(stores.forDimension(dimension as Parameters<typeof stores.forDimension>[0]).getBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))), (read) => read._tag === 'Block' ? String(Result.getOrThrow(blockTypeOfId(read.block))) : read._tag)
    for (const [key, cell] of gate) {
      const found = yield* blockAt(cell.dimension, cell.x, cell.y, cell.z)
      if (found === 'nether_portal') continue
      gate.delete(key)
      const doing = traced().findLast((line) => line.startsWith('start '))?.slice(0, 120)
      const roster = (yield* rosterOf).filter(({ kind, dimension, feetPosition: from }) => kind === 'ghast' && dimension === cell.dimension && Math.hypot(from.x - at.x, from.z - at.z) <= 48).length
      trace(`gate ${now} lost ${key} to ${found} feet=${pose.feetPosition.x.toFixed(1)},${pose.feetPosition.y.toFixed(1)},${pose.feetPosition.z.toFixed(1)} left=${gate.size} events=${events} ghasts=${roster} doing=${doing}`)
    }
    if (now % 20 !== 0) return
    for (let dx = -3; dx <= 3; dx += 1) for (let dz = -3; dz <= 3; dz += 1) for (let dy = -1; dy <= 3; dy += 1) {
      const x = Math.floor(at.x) + dx, y = Math.floor(at.y) + dy, z = Math.floor(at.z) + dz
      if (y >= 0 && !gate.has(`${x},${y},${z}`) && (yield* blockAt(at.dimension, x, y, z)) === 'nether_portal') gate.set(`${x},${y},${z}`, { x, y, z, dimension: at.dimension })
    }
  })
  // Falls, drowning and the dragon deal damage without an event, and starving does so out of reach of this.
  const dealt: Array<string> = []
  const hunger = runtime.state.survivalHunger
  const { damage } = hunger
  Object.defineProperty(hunger, 'damage', { value: (input: Parameters<typeof damage>[0]) => { dealt.push(`direct:${input.cause}:${input.amount}`); return damage(input) } })
  let recorded = (yield* Ref.get(runtime.state.playerDamages)).length
  const rosterOf = Effect.map(runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema), (roster) => roster.state.entities)
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    if ((yield* runtime.observe).tick >= maxTicks) return yield* Effect.die(new RunCut('TickLimit'))
    const healthBefore = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
    const poseBefore = (yield* runtime.observe).pose.feetPosition
    const rosterBefore = yield* rosterOf
    dealt.length = 0
    yield* runtime.tick(input)
    const healthAfter = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
    const damages = yield* Ref.get(runtime.state.playerDamages)
    const events = damages.slice(recorded)
    recorded = damages.length
    yield* watchGate(events.map((event) => `${event._tag}:${'kind' in event ? event.kind : event.damage.cause}`).join('+'))
    if (healthAfter < healthBefore || events.length > 0 || dealt.length > 0) {
      const { tick: hurtAt, grounded } = yield* runtime.observe
      const at = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose.feetPosition
      const block = yield* stores.forDimension(at.dimension).getBlock({ x: Math.floor(at.x), y: Math.floor(at.y), z: Math.floor(at.z) } as Parameters<ReturnType<typeof stores.forDimension>['getBlock']>[0])
      const roster = yield* rosterOf
      const causes = [...dealt, ...events.map((event) => {
        const mob = 'source' in event ? rosterBefore.find(({ id }) => id === event.source) ?? roster.find(({ id }) => id === event.source) : undefined
        const from = mob?.feetPosition ?? ('at' in event ? event.at : undefined)
        const where = from === undefined ? '' : `@(${from.x.toFixed(1)},${from.y.toFixed(1)},${from.z.toFixed(1)}) d${Math.hypot(from.x - at.x, from.y - at.y, from.z - at.z).toFixed(1)}`
        return `${event._tag}:${'kind' in event ? event.kind : event.damage.cause}:${event.damage.amount}${where}`
      })]
      const { hungerPoints } = (yield* runtime.state.survivalHunger.snapshot).vitals
      const by = causes.length > 0 ? causes.join(' + ') : hungerPoints === 0 ? 'starvation' : 'UNKNOWN'
      const near = roster
        .map((entity) => ({ kind: entity.kind, away: Math.hypot(entity.feetPosition.x - at.x, entity.feetPosition.y - at.y, entity.feetPosition.z - at.z) })).filter(({ away }) => away < 16).sort((a, b) => a.away - b.away).slice(0, 4)
      trace(`! ${hurtAt} hp${healthBefore}->${healthAfter} ${at.dimension[0]}(${at.x.toFixed(1)},${at.y.toFixed(2)},${at.z.toFixed(1)}) fromY=${poseBefore.y.toFixed(2)} grounded=${grounded} in=${JSON.stringify(block)} near=${near.map(({ kind, away }) => `${kind}@${away.toFixed(1)}`).join()} by=${by}`)
    }
    report(yield* Ref.get(runtime.state.goalProgress), (yield* runtime.observe).tick)
    if ((yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints <= 0) return yield* Effect.die(new RunCut('Died'))
  })
  // Sleeping waits through ticks of its own, so the bed port has to be rebuilt on the limited tick.
  const bed = makeHeadlessBedPort({ coordinator: runtime.coordinator, stores, time, weather: runtime.state.weather, tick })
  const limited: HeadlessRuntime = Object.create(runtime, { tick: { value: tick, enumerable: true }, bed: { value: bed, enumerable: true } })
  // Crafting advances no tick, so an item can be made and used up between two of them.
  const watch = (observation: AutopilotObservation): void => { report(updateGoalProgress(GOAL_CATALOG, {}, observation.goals), observation.tick) }
  const single = runProgressionBot(limited, stores, { start: GoalStageId('logs'), end: objective }, RandomSeed(seed + Number(process.env['SALT'] ?? 0) * 1000), (observation) => {
    watch(observation)
    return false
  }).pipe(Effect.flatMap((result) => result._tag === 'Stopped' ? Effect.die(new Error('the seed runner never asks the bot to stop')) : Effect.succeed({
    outcome: result._tag,
    ...(result._tag === 'GaveUp' ? { reason: result.reason, ...(result.reason === 'ActionFailed' ? { failure: result.outcome } : {}) } : {}),
  })))
  const full = (last: RunElement) => runFullRun(limited, stores, RandomSeed(seed + Number(process.env['SALT'] ?? 0) * 1000), { through: last, note: write, watch }).pipe(Effect.map((result) => ({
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
    type: 'result', ...(fixture() ? { fixture: true } : {}), seed, ...(through === undefined ? { objective } : { through }), maxTicks, ...end,
    tick: frame.tick,
    health: (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints,
    position: frame.pose.feetPosition,
  })
  return end.outcome
})

/** Whether the run was given anything a playthrough does not start with. */
export const fixture = (): boolean => ['KIT', 'FROM', 'SKIP', 'RULES_FROM'].some((name) => (process.env[name] ?? '') !== '')

const runSeed = (options: RunSeedOptions, write: Write) => Effect.gen(function* () {
  const { seed } = options
  const noiseSeed = Result.getOrThrow(NoiseSeed.result(seed))
  const generated = { seed, chunkCapacity: CHUNK_CAPACITY }
  const kit = (process.env['KIT'] ?? '').split(',').filter((entry) => entry !== '').map((entry) => { const [item, count] = entry.split(':'); return Result.getOrThrow(itemStack(item as Parameters<typeof itemStack>[0], StackCount(Number(count)))) })
  const overworld = yield* makeGeneratedWorld<MobBehaviour>({ ...generated, ...(kit.length === 0 ? {} : { inventory: Array.from({ length: 36 }, (_, index) => kit[index]) }) })
  const nether = yield* makeGeneratedWorld<MobBehaviour>({ ...generated, chunkSource: generatedDimensionChunkSource(noiseSeed, 'nether') })
  const end = yield* makeGeneratedWorld<MobBehaviour>({ ...generated, chunkSource: generatedDimensionChunkSource(noiseSeed, 'end') })
  const worlds = { overworld, nether, end }
  const stores: ChunkStoreRegistryApi = { forDimension: (dimension) => worlds[dimension].chunkStore }
  yield* loadTerrainAround(overworld.chunkStore, (yield* overworld.player.pose).feetPosition, RADIUS)
  const runtime = withTerrainStreaming(
    yield* makeHeadlessRuntime(overworld, RandomSeed(seed + Number(process.env['SALT'] ?? 0) * 1000), stores, { worldSeed: noiseSeed }),
    stores,
    { radius: RADIUS },
  )
  return yield* reportRun(runtime, stores, overworld.time, options, write)
})

if (import.meta.main) {
  const options = parseRunSeedArgs(process.argv.slice(2))
  const began = performance.now()
  void Effect.runPromise(runSeed(options, (record) => { process.stdout.write(`${JSON.stringify({ ...record, elapsedMs: Math.round(performance.now() - began) })}\n`) }))
    .then((outcome) => { writeFileSync(process.env['TRACE'] ?? 'trace.txt', traced().join('\n')); process.exitCode = outcome === 'Finished' ? 0 : 1 }, (error: unknown) => {
      // Measurement only: say what came out, and keep the trace.
      writeFileSync(process.env['TRACE'] ?? 'trace.txt', traced().join('\n'))
      console.error('CRASH', inspect(error, { depth: 12, maxArrayLength: 60, showHidden: true }))
      console.error(traced().slice(-12).map((line) => line.slice(0, 400)).join('\n'))
      process.exitCode = 1
    })
}
