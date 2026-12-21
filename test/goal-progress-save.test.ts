import { describe, expect, it } from '@effect/vitest'
import { Effect, Ref, Result, Schema } from 'effect'
import { GOAL_CATALOG, GoalId, GoalStageId, updateGoalProgress } from '../src/domain/goal-catalog.js'
import { getGoalProgressView } from '../src/stages/goal-observation.js'
import { GoalProgressSaveSchema, goalProgressSaveRegistration } from '../src/stages/goal-progress-save.js'
import { makeGameplayFrameState } from '../src/stages/registration-core.js'

const SavedSliceSchema = Schema.Struct({ version: Schema.Number, data: Schema.Unknown })

describe('goal progress save', () => {
  it.effect('round trips all eleven goals and retains events after restoration', () => Effect.gen(function* () {
    const state = yield* makeGameplayFrameState
    const registration = goalProgressSaveRegistration(state)
    const progress = Object.fromEntries(GOAL_CATALOG.map((goal) => [goal.id, new Set(goal.stages.filter((stage) => stage.id !== 'eat-meat').map((stage) => stage.id))]))
    yield* Ref.set(state.goalProgress, updateGoalProgress(GOAL_CATALOG, progress, { cookedMeatEaten: 1 }))
    const saved = yield* registration.snapshot
    const encoded = yield* Schema.encodeUnknownEffect(registration.schema)(saved)
    const wire = JSON.stringify({ version: registration.version, data: encoded })
    const loaded = yield* Schema.decodeUnknownEffect(SavedSliceSchema)(JSON.parse(wire))
    expect(loaded.version).toBe(1)
    const decoded = yield* Schema.decodeUnknownEffect(GoalProgressSaveSchema)(loaded.data)
    const next = yield* makeGameplayFrameState
    yield* goalProgressSaveRegistration(next).restore(decoded)
    for (const goal of GOAL_CATALOG) {
      expect((yield* getGoalProgressView(next, goal.id)).completed).toEqual(goal.stages.map((stage) => stage.id))
    }
    yield* Ref.update(next.goalProgress, (current) => updateGoalProgress(GOAL_CATALOG, current, {}))
    expect((yield* getGoalProgressView(next, 'goal.3')).completed).toContain('eat-meat')
    expect((yield* getGoalProgressView(next, 'goal.8')).completed).toContain('defeat-blaze')
  }))

  it.effect('restores the host-provided versioned empty slice after an earlier snapshot', () => Effect.gen(function* () {
    const state = yield* makeGameplayFrameState
    const registration = goalProgressSaveRegistration(state)
    const before = yield* registration.snapshot
    expect(before.goals.every(({ completed }) => completed.length === 0)).toBe(true)
    yield* registration.restore({ goals: [{ goal: GoalId('goal.3'), completed: [GoalStageId('eat-meat')] }] })
    expect((yield* getGoalProgressView(state, 'goal.3')).completed).toEqual(['eat-meat'])
    const legacy = yield* Schema.decodeUnknownEffect(SavedSliceSchema)(JSON.parse('{"version":1,"data":{"goals":[]}}'))
    expect(legacy.version).toBe(registration.version)
    const empty = yield* Schema.decodeUnknownEffect(registration.schema)(legacy.data)
    yield* registration.restore(empty)
    expect((yield* getGoalProgressView(state, 'goal.3')).completed).toEqual([])
  }))

  it.effect('rejects invalid data without changing progress', () => Effect.gen(function* () {
    const state = yield* makeGameplayFrameState
    const registration = goalProgressSaveRegistration(state)
    yield* registration.restore({ goals: [{ goal: GoalId('goal.3'), completed: [GoalStageId('eat-meat')] }] })
    const invalid: ReadonlyArray<unknown> = [
      { goals: [{ goal: 'goal.999', completed: [] }] },
      { goals: [{ goal: 'goal.3', completed: ['logs'] }] },
      { goals: [{ goal: 'goal.3', completed: ['eat-meat', 'eat-meat'] }] },
      { goals: [{ goal: 'goal.3', completed: [] }, { goal: 'goal.3', completed: [] }] },
      { goals: [{ goal: 'goal.3', completed: [3] }] },
      { goals: [], extra: true },
    ]
    for (const value of invalid) {
      expect(Result.isFailure(Schema.decodeUnknownResult(GoalProgressSaveSchema)(value))).toBe(true)
    }
    const invalidProgress = [
      { goals: [{ goal: GoalId('goal.999'), completed: [] }] },
      { goals: [{ goal: GoalId('goal.3'), completed: [GoalStageId('logs')] }] },
      { goals: [{ goal: GoalId('goal.3'), completed: [GoalStageId('eat-meat'), GoalStageId('eat-meat')] }] },
      { goals: [{ goal: GoalId('goal.3'), completed: [] }, { goal: GoalId('goal.3'), completed: [] }] },
      { goals: [], extra: true },
    ]
    for (const value of invalidProgress) {
      expect(Result.isFailure(yield* Effect.result(registration.restore(value)))).toBe(true)
      expect((yield* getGoalProgressView(state, 'goal.3')).completed).toEqual(['eat-meat'])
    }
  }))
})
