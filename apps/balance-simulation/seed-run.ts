import { ChunkAxis, RandomSeed, blockIdOf, blockTypeOfId, chunkCoord } from '@nerima-games/mc-kernel'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PlayerServiceSnapshotSchema, timeOfDay } from '@nerima-games/mc-sim'
import { CHUNK_HEIGHT, CHUNK_SIZE_XZ, ChunkCapacity, NoiseSeed, blockIndex, readBlock } from '@nerima-games/mc-worldgen'
import { Effect, Option, Result } from 'effect'
import { makeGoalWatch, type GoalWatch } from '../../scripts/balance/goal-watch.js'
import type { Observation, TimedGoal, Trial } from '../../scripts/balance/progression.js'
import type { PolicyShard } from '../../scripts/balance/shards.js'
import { keepStairs, nextElementMemory } from '../../src/autopilot/chores.js'
import type { AutopilotObservation } from '../../src/autopilot/observation.js'
import type { WalkTrace } from '../progression-bot/walk.js'
import { startAutopilot, type AutopilotMemory } from '../../src/autopilot/decide.js'
import { startExploration } from '../../src/autopilot/explore.js'
import type { AutopilotIntent } from '../../src/autopilot/intent.js'
import { decideBed } from '../../src/autopilot/stages/b.js'
import { dayPhase } from '../../src/domain/day-night.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeGeneratedWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../../src/headless/runtime.js'
import { getPlayerMovementSpeedMultiplier } from '../../src/stages/registration-core.js'
import { ChunkRadius, loadTerrainAround, withTerrainStreaming } from '../../src/headless/streaming.js'
import { GAMEPLAY_PLAYER_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { makeBotSession, runProgressionBot } from '../progression-bot/main.js'
import { forkOrigin, runExposedPolicy, runShelterPolicy } from '../progression-bot/night-branches.js'

const idle = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }
const SHEEP_LIMIT = 7000
const DECISION_LIMIT = 20_000
type StopReason = 'death' | 'dusk' | 'sheep-limit'
type StageReason = StopReason | 'search-exhausted' | 'decision-limit' | 'finished' | 'other'
type StageDiagnostic = Readonly<{ stage: string; reason: StageReason; skipped?: true; detail?: string }>
class StopPrefix {
  readonly reason: StopReason
  constructor(reason: StopReason) { this.reason = reason }
}

export const runBalanceSeed = (seed: number, policy: PolicyShard['policy'], onWatch: (watch: GoalWatch) => void, diagnosticsDirectory: string | undefined = process.env['G3_DIAGNOSTICS_DIR']): Effect.Effect<PolicyShard['trials'][number], unknown> => Effect.gen(function* () {
  const deepDirectory = process.env['G3_DEEP_DIAGNOSTICS_DIR']
  if (deepDirectory !== undefined && diagnosticsDirectory === undefined) throw new Error('deep diagnostics require G3_DIAGNOSTICS_DIR')
  const random = RandomSeed(seed)
  const noise = Result.getOrThrow(NoiseSeed.result(seed))
  const world = yield* makeGeneratedWorld<MobBehaviour>({ seed, chunkCapacity: ChunkCapacity(4096) })
  const stores = { forDimension: () => world.chunkStore }
  const radius = ChunkRadius(3)
  yield* loadTerrainAround(world.chunkStore, (yield* world.player.pose).feetPosition, radius)
  const streaming = withTerrainStreaming(yield* makeHeadlessRuntime(world, random, stores, { worldSeed: noise }), stores, { radius })
  const watch = yield* makeGoalWatch(streaming)
  onWatch(watch)
  const initial = yield* watch.runtime.observe
  const first = GoalStageId('stone-pickaxe')
  const player = yield* watch.runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
  let memory: AutopilotMemory = { ...startAutopilot({ start: first, end: first }, random), exploration: startExploration({ pose: player.state.pose, tick: initial.tick }) }
  const session = makeBotSession()
  let sheepDeadline = false
  const stages: StageDiagnostic[] = []
  const walks: unknown[] = []
  const walkTraces: unknown[] = []
  const searches: unknown[] = []
  const ironDecisions: unknown[] = []
  let ironSurvey: unknown
  let ironStageStartTick: number | undefined
  type FallFrame = { tick: number; position: WalkTrace['position']; velocity: WalkTrace['velocity']; speedMultiplier: number; grounded: boolean; input: Parameters<HeadlessRuntime['tick']>[0] }
  const pendingFalls = new Set<FallFrame[]>()
  const recordFalls = (frame: Effect.Success<HeadlessRuntime['observe']>, input: Parameters<HeadlessRuntime['tick']>[0], speedMultiplier: number) => {
    for (const tail of pendingFalls) {
      tail.push({ tick: frame.tick, position: frame.pose.feetPosition, velocity: frame.velocity, speedMultiplier, grounded: frame.grounded, input })
      if (frame.grounded) pendingFalls.delete(tail)
    }
  }
  const ironPositions = (blocks: AutopilotObservation['blocks']) => blocks.filter((block) => String(Result.getOrUndefined(blockTypeOfId(block.block))).includes('iron_ore')).map((block) => block.position)
  const visibleIron = (observation: AutopilotObservation) => [...ironPositions(observation.blocks), ...ironPositions(observation.distant?.blocks ?? [])]
  const reasons: Partial<Record<TimedGoal, string>> = {}
  const cut: HeadlessRuntime = Object.create(watch.runtime, {
    tick: { value: (input: Parameters<HeadlessRuntime['tick']>[0]) => Effect.gen(function* () {
      const fallSpeedMultiplier = pendingFalls.size > 0 ? yield* getPlayerMovementSpeedMultiplier(watch.runtime.state) : undefined
      yield* watch.runtime.tick(input)
      const frame = yield* watch.runtime.observe
      if (pendingFalls.size > 0) recordFalls(frame, input, fallSpeedMultiplier!)
      const phase = Result.getOrThrow(dayPhase(timeOfDay(frame.time)))
      const hp = (yield* watch.runtime.state.survivalHunger.snapshot).vitals.healthPoints
      if (hp <= 0 || phase === 'dusk' || phase === 'night' || (sheepDeadline && frame.tick >= SHEEP_LIMIT)) {
        const reason: StopReason = hp <= 0 ? 'death' : phase === 'dusk' || phase === 'night' ? 'dusk' : 'sheep-limit'
        return yield* Effect.die(new StopPrefix(reason))
      }
    }), enumerable: true },
  })
  const atDusk = () => Effect.map(watch.runtime.observe, (frame) => {
    const phase = Result.getOrThrow(dayPhase(timeOfDay(frame.time)))
    return phase === 'dusk' || phase === 'night'
  })
  const alive = () => Effect.map(watch.runtime.state.survivalHunger.snapshot, ({ vitals }) => vitals.healthPoints > 0)
  const stage = (name: string, goal: TimedGoal, untilSheep: boolean) => Effect.gen(function* () {
    if (!(yield* alive())) {
      if (diagnosticsDirectory !== undefined) stages.push({ stage: name, reason: 'death', skipped: true })
      return
    }
    if (yield* atDusk()) {
      if (diagnosticsDirectory !== undefined) stages.push({ stage: name, reason: 'dusk', skipped: true })
      return
    }
    if (deepDirectory !== undefined && name === 'smelt-iron') ironStageStartTick = (yield* watch.runtime.observe).tick
    const objective = { start: GoalStageId(name), end: GoalStageId(name) }
    memory = keepStairs(memory, nextElementMemory(memory, objective))
    sheepDeadline = untilSheep
    let decisions = 0
    let stopped: StopReason | undefined
    let pendingWalk: Extract<AutopilotIntent, { readonly _tag: 'Walk' }> | undefined
    let pendingTrace: { stage: string; destination: Extract<AutopilotIntent, { readonly _tag: 'Walk' }>['destination']; start: unknown; frames: WalkTrace[] } | undefined
    const result = yield* runProgressionBot(cut, stores, objective, random, (observation) => {
      watch.observe(observation)
      decisions += 1
      return decisions > DECISION_LIMIT || (untilSheep && observation.tick >= SHEEP_LIMIT)
    }, {
      memory, session,
      onAction: (current) => { memory = current },
      ...(diagnosticsDirectory === undefined ? {} : {
        onWalkStart: (intent, start) => { pendingWalk = intent; if (deepDirectory !== undefined) pendingTrace = { stage: name, destination: intent.destination, start, frames: [] } },
        ...(deepDirectory === undefined ? {} : {
          onWalkTrace: (trace: WalkTrace) => { pendingTrace?.frames.push(trace) },
          onSearchExhaustion: (event: import('../../src/autopilot/explore.js').SearchExhaustion) => { searches.push({ stage: name, reason: event.reason, tick: event.observation.tick, position: event.observation.pose.feetPosition, inventory: event.observation.storage.inventory.slots, visibleIron: visibleIron(event.observation), exploration: event.exploration }) },
          onDecision: (intent: AutopilotIntent, observation: AutopilotObservation) => { if (name === 'smelt-iron') ironDecisions.push({ tick: observation.tick, position: observation.pose.feetPosition, intent, inventory: observation.storage.inventory.slots, visibleIron: visibleIron(observation), nearIron: ironPositions(observation.blocks), distantIron: ironPositions(observation.distant?.blocks ?? []) }) },
        }),
        onWalk: ({ intent, outcome, tick, position, velocity, grounded, timeoutReason }) => {
          pendingWalk = undefined
          if (pendingTrace !== undefined) {
            const landingTail: FallFrame[] = []
            if (timeoutReason === 'landing-limit' && !grounded) pendingFalls.add(landingTail)
            walkTraces.push({ ...pendingTrace, end: { tick, position, velocity, grounded, outcome: outcome._tag, ...(timeoutReason === undefined ? {} : { timeoutReason }) }, landingTail })
            pendingTrace = undefined
          }
          walks.push({ stage: name, tick, destination: intent.destination, position, outcome: outcome._tag, ...(outcome._tag === 'Failed' ? { reason: outcome.reason } : {}), ...(timeoutReason === undefined ? {} : { timeoutReason }) })
        },
      }),
      ...(name === 'shelter-or-bed' ? { decide: decideBed } : {}),
    }).pipe(
      Effect.catchDefect((defect) => {
        if (!(defect instanceof StopPrefix)) return Effect.die(defect)
        stopped = defect.reason
        return Effect.succeed(undefined)
      }),
    )
    sheepDeadline = false
    if (deepDirectory !== undefined && name === 'smelt-iron') {
      const frame = yield* watch.runtime.observe
      const centerX = Math.floor(frame.pose.feetPosition.x / CHUNK_SIZE_XZ)
      const centerZ = Math.floor(frame.pose.feetPosition.z / CHUNK_SIZE_XZ)
      const ores = new Set<number>([Option.getOrThrow(blockIdOf('iron_ore')), Option.getOrThrow(blockIdOf('deepslate_iron_ore'))])
      const missing: Array<{ x: number; z: number }> = []
      const examples: Array<{ x: number; y: number; z: number }> = []
      let count = 0
      for (let cx = centerX - 1; cx <= centerX + 1; cx += 1) for (let cz = centerZ - 1; cz <= centerZ + 1; cz += 1) {
        const chunk = yield* world.chunkStore.peek(chunkCoord(ChunkAxis(cx), ChunkAxis(cz)))
        if (chunk === undefined) { missing.push({ x: cx, z: cz }); continue }
        for (let x = 0; x < CHUNK_SIZE_XZ; x += 1) for (let z = 0; z < CHUNK_SIZE_XZ; z += 1) for (let y = 0; y < CHUNK_HEIGHT; y += 1) {
          if (!ores.has(readBlock(chunk.blocks, blockIndex(x, y, z)))) continue
          count += 1
          if (examples.length < 16) examples.push({ x: cx * CHUNK_SIZE_XZ + x, y, z: cz * CHUNK_SIZE_XZ + z })
        }
      }
      ironSurvey = { tick: frame.tick, centerChunk: { x: centerX, z: centerZ }, chunkRadius: 1, missing, count, examples }
    }
    if (result !== undefined) {
      memory = result.memory
      if (result._tag !== 'Finished') reasons[goal] = `${name}: ${result._tag === 'GaveUp' ? result.reason : 'decision or sheep search limit'}`
    } else reasons[goal] = `${name}: interrupted at dusk, death, or sheep search limit`
    if (diagnosticsDirectory !== undefined) {
      if (pendingWalk !== undefined) {
        const frame = yield* watch.runtime.observe
        if (pendingTrace !== undefined) {
          const landingTail: FallFrame[] = []
          if (!frame.grounded) pendingFalls.add(landingTail)
          walkTraces.push({ ...pendingTrace, end: { tick: frame.tick, position: frame.pose.feetPosition, velocity: frame.velocity, grounded: frame.grounded, outcome: 'interrupted', reason: stopped ?? 'other' }, landingTail })
          pendingTrace = undefined
        }
        walks.push({ stage: name, tick: frame.tick, destination: pendingWalk.destination, position: frame.pose.feetPosition, outcome: 'interrupted', reason: stopped ?? 'other' })
      }
      const reason: StageReason = result === undefined ? stopped ?? 'other'
        : result._tag === 'Finished' ? 'finished'
          : result._tag === 'GaveUp' ? result.reason === 'SearchExhausted' ? 'search-exhausted' : 'other'
            : untilSheep && result.observation.tick >= SHEEP_LIMIT ? 'sheep-limit' : 'decision-limit'
      stages.push({ stage: name, reason, ...(result?._tag === 'GaveUp' ? { detail: result.reason } : {}) })
    }
  })
  yield* stage('stone-pickaxe', 'stone-tools', false)
  if (reasons['stone-tools'] !== undefined) {
    reasons['first-log'] = reasons['stone-tools']
    reasons['wooden-pickaxe'] = reasons['stone-tools']
  }
  yield* stage('cook-meat', 'first-cooked-food', false)
  yield* stage('shelter-or-bed', 'bed', true)
  yield* stage('smelt-iron', 'first-iron', false)
  yield* stage('shelter-or-bed', 'bed', false)
  yield* Effect.gen(function* () {
    while ((yield* alive()) && !(yield* atDusk())) yield* cut.tick(idle)
  }).pipe(Effect.catchDefect((defect) => defect instanceof StopPrefix ? Effect.void : Effect.die(defect)))
  const origin = yield* forkOrigin(random, watch.runtime, memory)
  const unavailable = (reason: string): Observation<boolean> => ({ status: 'unobserved', reason })
  const survivedPrefix = yield* alive()
  const branchRuntime: HeadlessRuntime = deepDirectory === undefined || pendingFalls.size === 0 ? watch.runtime : Object.create(watch.runtime, {
    tick: { value: (input: Parameters<HeadlessRuntime['tick']>[0]) => Effect.gen(function* () {
      const fallSpeedMultiplier = pendingFalls.size > 0 ? yield* getPlayerMovementSpeedMultiplier(watch.runtime.state) : undefined
      yield* watch.runtime.tick(input)
      if (pendingFalls.size > 0) recordFalls(yield* watch.runtime.observe, input, fallSpeedMultiplier!)
    }), enumerable: true },
  })
  const branch = survivedPrefix ? yield* (policy === 'shelter' ? runShelterPolicy({ runtime: branchRuntime, stores, store: world.chunkStore }) : runExposedPolicy({ runtime: branchRuntime, stores, store: world.chunkStore })) : undefined
  const report = yield* watch.report('daytime goals stopped at dusk')
  const goals = Object.fromEntries(Object.entries(report.goals).map(([goal, value]) => [goal, value.status === 'exploration-failed' && reasons[goal as TimedGoal] !== undefined ? { ...value, reason: reasons[goal as TimedGoal] } : value])) as Trial['goals']
  const died = !survivedPrefix || (branch?.operations.some((operation) => operation.result === 'dead') ?? false)
  const end = branch?.nightEnd ?? (policy === 'exposed' && branch?.death.status === 'observed' && !branch.death.value
    ? { status: 'observed' as const, value: (yield* watch.runtime.observe).tick }
    : { status: 'unobserved' as const, reason: 'night end not observed' })
  const brokenAt = branch?.shelter?.brokenAt
  const operations = (branch?.operations ?? []).flatMap((operation) => operation.tick === brokenAt ? [operation, { ...operation, intent: 'shelter-seal', result: 'broken' }] : [operation])
  if (diagnosticsDirectory !== undefined) {
    yield* Effect.promise(async () => {
      await mkdir(diagnosticsDirectory, { recursive: true })
      await writeFile(join(diagnosticsDirectory, `${policy}-${seed}.json`), JSON.stringify({ seed, policy, stages, walks }))
      if (deepDirectory !== undefined) {
        await mkdir(deepDirectory, { recursive: true })
        await writeFile(join(deepDirectory, `${policy}-${seed}.json`), JSON.stringify({ seed, policy, walkTraces, searches, ironDecisions, ...(ironStageStartTick === undefined ? {} : { ironStageStartTick }), ...(ironSurvey === undefined ? {} : { ironSurvey }), unlandedCount: pendingFalls.size }))
      }
    })
  }
  return { seed, status: died ? 'dead' as const : end.status === 'observed' || branch?.death.status === 'observed' ? 'measured' as const : 'partial' as const, observation: {
    seed, trialId: `seed-${seed}`, complete: died || end.status === 'observed' || branch?.death.status === 'observed', goals,
    nightEndTick: end, damageBeforeDusk: report.damageBeforeDusk,
    shelterDeath: policy === 'shelter' ? branch?.death ?? unavailable('player died before dusk') : unavailable('not shelter policy'),
    exposedDeath: policy === 'exposed' ? branch?.death ?? unavailable('player died before dusk') : unavailable('not exposed policy'),
    shelterOrigin: origin, exposedOrigin: origin, operations,
  } }
})
