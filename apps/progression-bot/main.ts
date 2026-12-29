import { EntityId, EntityKind, NonNegativeTickCount, RandomSeed, WorldPositionSchema } from '@nerima-games/mc-kernel'
import { PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, type WorldCommitCoordinatorError } from '@nerima-games/mc-sim'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Schema } from 'effect'
import { decideAutopilot, startAutopilot, type AutopilotDecision, type AutopilotMemory, type AutopilotObjective } from '../../src/autopilot/decide.js'
import { decideExploring, type SearchExhaustion } from '../../src/autopilot/explore.js'
import type { AutopilotIntent, AutopilotOutcome } from '../../src/autopilot/intent.js'
import { observeDistant, observeForAutopilot, type AutopilotObservation } from '../../src/autopilot/observation.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { executeHeadless, makeExecutorState, type ExecutorState } from './headless-executor.js'
import { walkHeadless, type WalkTimeoutReason, type WalkTrace } from './walk.js'
import { inventoryGoals } from '../../src/stages/goal-observation.js'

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
  onAction?: (memory: AutopilotMemory) => void
  onWalkStart?: (intent: Extract<AutopilotIntent, { readonly _tag: 'Walk' }>, start: Readonly<{ tick: number; position: Extract<AutopilotIntent, { readonly _tag: 'Walk' }>['destination']; velocity: WalkTrace['velocity']; grounded: boolean }>) => void
  onWalkTrace?: (trace: WalkTrace) => void
  onSearchExhaustion?: (event: SearchExhaustion) => void
  onDecision?: (intent: AutopilotIntent, observation: AutopilotObservation) => void
  onWalk?: (event: Readonly<{
    intent: Extract<AutopilotIntent, { readonly _tag: 'Walk' }>
    outcome: AutopilotOutcome
    tick: number
    position: Extract<AutopilotIntent, { readonly _tag: 'Walk' }>['destination']
    velocity: WalkTrace['velocity']
    grounded: boolean
    timeoutReason?: WalkTimeoutReason
  }>) => void
}>

export const runProgressionBot = (runtime: HeadlessRuntime, stores: ChunkStoreRegistryApi, objective: AutopilotObjective, seed: RandomSeed, until?: (observation: AutopilotObservation, memory: AutopilotMemory) => boolean, options: BotOptions = {}): Effect.Effect<Exclude<AutopilotDecision, { readonly _tag: 'Continue' }> | { readonly _tag: 'Stopped'; readonly memory: AutopilotMemory; readonly observation: AutopilotObservation; readonly lastOutcome: AutopilotOutcome | undefined }, WorldCommitCoordinatorError | Schema.SchemaError | Effect.Error<HeadlessRuntime["state"]["survivalHunger"]["snapshot"]>> => Effect.gen(function* () {
  let memory = options.memory ?? startAutopilot(objective, seed)
  let lastOutcome: AutopilotOutcome | undefined
  /** A furnace wait cut short by a blow; the exploring layer keeps its own. */
  let cooking: Readonly<{ before: AutopilotMemory; done: number }> | undefined
  const session = options.session ?? makeBotSession()
  const decide = options.decide ?? decideAutopilot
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
    const decision: AutopilotDecision = cooking !== undefined ? { _tag: 'Continue', memory, intent: { _tag: 'Wait', ticks: NonNegativeTickCount(cooking.done - frame.tick) } } : memory.exploration === undefined ? decide(memory, observation, lastOutcome) : decideExploring(memory, observation, lastOutcome, decide, options.onSearchExhaustion)
    const before = cooking?.before ?? memory
    memory = decision.memory
    if (decision._tag !== 'Continue') return decision
    options.onAction?.(memory)
    const { intent } = decision
    options.onDecision?.(intent, observation)
    if (intent._tag === 'Walk') options.onWalkStart?.(intent, { tick: frame.tick, position: frame.pose.feetPosition, velocity: frame.velocity, grounded: frame.grounded })
    let timeoutReason: WalkTimeoutReason | undefined
    const outcome = yield* (intent._tag === 'Walk' && options.onWalk !== undefined
      ? walkHeadless(runtime, stores, intent, (reason) => { timeoutReason = reason }, options.onWalkTrace)
      : executeHeadless(runtime, stores, intent, session.executor))
    if (intent._tag === 'Walk' && options.onWalk !== undefined) {
      const after = yield* runtime.observe
      options.onWalk({ intent, outcome, tick: after.tick, position: after.pose.feetPosition, velocity: after.velocity, grounded: after.grounded, ...(timeoutReason === undefined ? {} : { timeoutReason }) })
    }
    if (intent._tag === 'Break' && outcome._tag === 'Completed') delete session.distant
    const cutShort = intent._tag === 'Wait' && outcome._tag === 'TimedOut'
    // A blow is no failure of the wait: the rules look again, and what is in the furnace still needs its time.
    lastOutcome = cutShort ? undefined : outcome
    cooking = cutShort && memory.exploration === undefined && memory.smeltPhase === 'collect' ? { before, done: frame.tick + intent.ticks } : undefined
  }
})
