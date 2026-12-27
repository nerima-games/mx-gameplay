import { BlockAxis, blockPosition, blockTypeOfId, EntityId, EntityKind, NonNegativeTickCount, RandomSeed, WorldPositionSchema } from '@nerima-games/mc-kernel'
import { PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, type WorldCommitCoordinatorError } from '@nerima-games/mc-sim'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Result, Schema } from 'effect'
import { decideAutopilot, startAutopilot, type AutopilotDecision, type AutopilotMemory, type AutopilotObjective } from '../../src/autopilot/decide.js'
import { decideExploring } from '../../src/autopilot/explore.js'
import type { AutopilotOutcome } from '../../src/autopilot/intent.js'
import { observeDistant, observeForAutopilot, type AutopilotObservation } from '../../src/autopilot/observation.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { executeHeadless, makeExecutorState, type ExecutorState } from './headless-executor.js'
import { sniperInRange, HEALED } from '../../src/autopilot/chores.js'
import { guard, Halted, rules } from '../../src/autopilot/probe-rules.js'
import { inventoryGoals } from '../../src/stages/goal-observation.js'

/** Probe only: keep the head and the tail of what was decided. */
const lines: Array<string> = []
export const trace = (line: string): void => { lines.push(line) }
export const traced = (): ReadonlyArray<string> => lines

const endStages: ReadonlyArray<string> = ['ender-eyes', 'throw-eye', 'stronghold', 'insert-eye', 'enter-end', 'defeat-dragon', 'return-portal']

/** Far sight is looked over again after moving this far, or after this long. */
const DISTANT_MOVE = 8
const DISTANT_TICKS = 200

/** What a run made of several objectives carries from one call to the next. */
export type BotSession = {
  readonly executor: ExecutorState
  distant?: Readonly<{ dimension: string; x: number; z: number; tick: number; blocks: NonNullable<AutopilotObservation['distant']>['blocks'] }>
}
export const makeBotSession = (): BotSession => ({ executor: makeExecutorState() })

export type BotOptions = Readonly<{
  /** Start from this memory instead of a fresh one; an `exploration` in it turns the exploring layer on. */
  memory?: AutopilotMemory
  decide?: typeof decideAutopilot
  session?: BotSession
  /** Look into the distance even without the exploring layer. */
  distant?: true
  /** Measurement only: stop an action when a danger comes up in it. */
  guarded?: boolean
  onAction?: (memory: AutopilotMemory) => void
}>

export const runProgressionBot = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, objective: AutopilotObjective, seed: RandomSeed, until?: (observation: AutopilotObservation, memory: AutopilotMemory) => boolean, options: BotOptions = {}): Effect.Effect<Exclude<AutopilotDecision, { readonly _tag: 'Continue' }> | { readonly _tag: 'Stopped'; readonly memory: AutopilotMemory; readonly observation: AutopilotObservation; readonly lastOutcome: AutopilotOutcome | undefined }, WorldCommitCoordinatorError | Schema.SchemaError | Effect.Error<HeadlessRuntime["state"]["survivalHunger"]["snapshot"]>> => Effect.gen(function* () {
  let memory = options.memory ?? startAutopilot(objective, seed)
  let lastOutcome: AutopilotOutcome | undefined
  /** A furnace wait cut short by a blow; the exploring layer keeps its own. */
  let cooking: Readonly<{ before: AutopilotMemory; done: number }> | undefined
  const session = options.session ?? makeBotSession()
  const decide = options.decide ?? decideAutopilot
  let rosterAt = 0
  for (;;) {
    const frame = yield* runtime.observe
    const player = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    const storage = yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
    const roster = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    const end = endStages.includes(objective.end) ? yield* runtime.end.snapshot : undefined
    const vitals = (yield* runtime.state.survivalHunger.snapshot).vitals
    const endEntities = end === undefined ? [] : yield* Effect.forEach([
      ...end.eyes.map((eye) => ({ id: eye.id, kind: EntityKind('eye_of_ender'), at: eye.position, dimension: player.state.pose.feetPosition.dimension })),
      ...(end.dragon === undefined ? [] : [{ id: EntityId(end.dragon.id), kind: EntityKind('ender_dragon'), at: end.dragon.position, dimension: 'end' as const }]),
    ], (entity) => Effect.map(Schema.decodeUnknownEffect(WorldPositionSchema)({ ...entity.at, dimension: entity.dimension }), (position) => ({ id: entity.id, kind: entity.kind, position })))
    const entities = [
      ...(yield* Effect.forEach(roster.state.entities, (entity) => Effect.map(Schema.decodeUnknownEffect(WorldPositionSchema)({ ...entity.feetPosition, dimension: entity.dimension }), (position) => ({ id: entity.id, kind: entity.kind, position, behaviour: entity.behaviour })))),
      ...endEntities,
    ]
    const getBlock = stores.forDimension(player.state.pose.feetPosition.dimension).getBlock
    const near = yield* observeForAutopilot({
      tick: frame.tick, pose: player.state.pose, storage: storage.state, vitals, time: frame.time, entities, goals: inventoryGoals(storage.state), getBlock,
    })
    let observation: AutopilotObservation = near
    if (memory.exploration !== undefined || options.distant === true) {
      const { x, z, dimension } = player.state.pose.feetPosition
      const last = session.distant
      const fresh = last !== undefined && last.dimension === dimension && Math.hypot(x - last.x, z - last.z) < DISTANT_MOVE && frame.tick - last.tick < DISTANT_TICKS
      const distant = yield* observeDistant({ pose: player.state.pose, entities, getBlock, ...(fresh ? { blocks: last.blocks } : {}) })
      if (!fresh) session.distant = { dimension, x, z, tick: frame.tick, blocks: distant.blocks }
      observation = { ...near, distant }
    }
    if (until?.(observation, memory)) return { _tag: 'Stopped', memory: cooking?.before ?? memory, observation, lastOutcome }
    // A chore does not take the slot over from the outcome as the stage rules do.
    if (lastOutcome?._tag === 'Completed' && lastOutcome.selected !== undefined) memory = { ...memory, selected: lastOutcome.selected }
    const decision: AutopilotDecision = cooking !== undefined ? { _tag: 'Continue', memory, intent: { _tag: 'Wait', ticks: NonNegativeTickCount(cooking.done - frame.tick) } } : memory.exploration === undefined ? decide(memory, observation, lastOutcome) : decideExploring(memory, observation, lastOutcome, decide)
    const before = cooking?.before ?? memory
    memory = decision.memory
    const at = player.state.pose.feetPosition
    const head = `${frame.tick} ${objective.end} ${at.dimension[0]}(${at.x.toFixed(1)},${at.y.toFixed(1)},${at.z.toFixed(1)}) hp${vitals.healthPoints} f${vitals.hungerPoints}${(observation.distant?.entities ?? []).filter((entity) => !['cow', 'pig', 'chicken', 'sheep'].includes(entity.kind) && Math.hypot(entity.position.x - at.x, entity.position.z - at.z) < 16).map((entity) => ` ${entity.kind}@${Math.hypot(entity.position.x - at.x, entity.position.z - at.z).toFixed(0)}`).join('')}`
    if (at.dimension === 'nether' && frame.tick >= rosterAt) {
      rosterAt = frame.tick + 100
      const seen = new Set((observation.distant?.entities ?? []).map(({ id }) => id))
      trace(`roster ${frame.tick} at ${at.x.toFixed(0)},${at.y.toFixed(0)},${at.z.toFixed(0)}${entities.filter((entity) => entity.position.dimension === at.dimension).map((entity) => {
        const dx = entity.position.x - at.x, dz = entity.position.z - at.z
        return ` ${entity.kind}#${entity.id}:${Math.hypot(dx, dz).toFixed(0)}/${(Math.atan2(dz, dx) * 180 / Math.PI).toFixed(0)}/${(entity.position.y - at.y).toFixed(0)}${seen.has(entity.id) ? '*' : ''}`
      }).join('')}`)
    }
    if (decision._tag !== 'Continue') {
      trace(`${head} ${decision._tag} ${JSON.stringify({ ...decision, memory: { ...decision.memory, exploration: { ...decision.memory.exploration, visited: decision.memory.exploration?.visited.length, last: undefined, banned: Object.keys(decision.memory.exploration?.banned ?? {}).length } } })} held=${storage.state.inventory.slots.flatMap((slot) => slot === undefined ? [] : [`${slot.item}=${slot.count}`]).join()}`)
      return decision
    }
    const { intent } = decision
    options.onAction?.(memory)
    trace(`start ${frame.tick} ${JSON.stringify(intent).replaceAll('"', '')}`)
    const body = player.state.pose.feetPosition
    const pillar: Array<string> = []
    for (let up = -1; up <= 7; up += 1) {
      const cell = yield* getBlock(blockPosition(BlockAxis(Math.floor(body.x)), BlockAxis(Math.floor(body.y + 0.001) + up), BlockAxis(Math.floor(body.z))))
      pillar.push(cell._tag === 'Block' ? cell.block === 0 ? '-' : String(Result.getOrThrow(blockTypeOfId(cell.block))) : '?')
    }
    if (pillar[1] !== '-' && pillar[1] !== 'water' || pillar[2] !== '-' && pillar[2] !== 'water' || pillar.slice(3).some((name) => name === 'sand' || name === 'gravel')) trace(`pillar ${frame.tick} ${[body.x, body.y, body.z].map((value) => value.toFixed(3)).join()} ${pillar.join()} sees=${observation.blocks.length} at=${observation.blocks.filter(({ position: at }) => at.x === Math.floor(body.x) && at.z === Math.floor(body.z)).map(({ position: at, block }) => `${at.y}:${String(Result.getOrThrow(blockTypeOfId(block)))}`).join('/')}`)
    Object.assign(guard, { active: rules.on && options.guarded === true, pending: false, known: vitals.healthPoints < HEALED && sniperInRange(observation) !== undefined })
    const outcome = yield* executeHeadless(runtime, stores, intent, session.executor).pipe(Effect.catchDefect((defect): Effect.Effect<AutopilotOutcome> => defect instanceof Halted ? Effect.succeed({ _tag: 'TimedOut' }) : Effect.die(defect)))
    guard.active = false
    const cutShort = intent._tag === 'Wait' && outcome._tag === 'TimedOut'
    // A blow is no failure of the wait: the rules look again, and what is in the furnace still needs its time.
    lastOutcome = cutShort ? undefined : outcome
    cooking = cutShort && memory.exploration === undefined && memory.smeltPhase === 'collect' ? { before, done: frame.tick + intent.ticks } : undefined
    trace(`${head} ${JSON.stringify(intent).replaceAll('"', '')} -> ${outcome._tag === 'Failed' ? `Failed ${outcome.reason}` : outcome._tag}`)
  }
})
