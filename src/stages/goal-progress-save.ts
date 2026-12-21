import { SaveSliceIdSchema, SaveVersionSchema } from '@nerima-games/mc-kernel'
import type { SaveSliceRegistration } from '@nerima-games/mc-kernel/domain/save-slices'
import { Effect, Ref, Schema, SchemaParser } from 'effect'
import { GOAL_CATALOG, GoalId, GoalStageId, type GoalProgress } from '../domain/goal-catalog.js'
import type { GameplayFrameState } from './registration-core.js'

const GoalIdSchema = Schema.String.pipe(Schema.brand('GoalId'))
const GoalStageIdSchema = Schema.String.pipe(Schema.brand('GoalStageId'))

export type GoalProgressSave = Readonly<{
  goals: ReadonlyArray<Readonly<{ goal: GoalId; completed: ReadonlyArray<GoalStageId> }>>
}>

const goalProgressSaveSchema = Schema.Struct({
  goals: Schema.Array(Schema.Struct({ goal: GoalIdSchema, completed: Schema.Array(GoalStageIdSchema) })),
}).check(Schema.makeFilter(({ goals }) =>
  new Set(goals.map(({ goal }) => goal)).size === goals.length && goals.every(({ goal, completed }) => {
    const definition = GOAL_CATALOG.find((entry) => entry.id === goal)
    return definition !== undefined && new Set(completed).size === completed.length &&
      completed.every((stage) => definition.stages.some(({ id }) => id === stage))
  })))

export const GoalProgressSaveSchema: Schema.Codec<GoalProgressSave, unknown> =
  Schema.declareConstructor<GoalProgressSave, unknown>()([goalProgressSaveSchema], ([inner]) =>
    (input, _ast, options) => SchemaParser.decodeUnknownEffect(inner)(input, {
      ...options, onExcessProperty: 'error',
    }))

export const goalProgressSaveRegistration = (
  state: GameplayFrameState,
): SaveSliceRegistration<typeof GoalProgressSaveSchema, Schema.SchemaError, never> => ({
  id: Schema.decodeUnknownSync(SaveSliceIdSchema)('goal-progress'),
  version: Schema.decodeUnknownSync(SaveVersionSchema)(1),
  schema: GoalProgressSaveSchema,
  snapshot: Ref.get(state.goalProgress).pipe(Effect.map((progress) => ({
    goals: GOAL_CATALOG.map(({ id, stages }) => ({
      goal: id,
      completed: stages.filter(({ id: stage }) => progress[id]?.has(stage) === true).map(({ id: stage }) => stage),
    })),
  }))),
  restore: (saved) => Schema.decodeUnknownEffect(GoalProgressSaveSchema)(saved).pipe(
    Effect.flatMap(({ goals }) => {
      const progress: GoalProgress = Object.fromEntries(goals.map(({ goal, completed }) => [goal, new Set(completed)]))
      return Ref.set(state.goalProgress, progress)
    }),
  ),
  migrations: [],
})
