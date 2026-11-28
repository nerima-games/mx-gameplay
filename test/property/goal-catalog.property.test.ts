import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { GOAL_CATALOG, GoalId, GoalStageId, updateGoalProgress } from '../../src/domain/goal-catalog.js'

describe('goal progress properties', () => {
  it('retains shelter and independent goal stages across observations', () => {
    const observation = fc.record({
      adjacentSolidWalls: fc.integer({ min: 0, max: 5 }),
      solidRoof: fc.integer({ min: 0, max: 1 }),
      bed: fc.integer({ min: 0, max: 1 }),
      logs: fc.integer({ min: 0, max: 4 }),
    })
    fc.assert(fc.property(fc.array(observation), (observations) => {
      let progress = updateGoalProgress(GOAL_CATALOG, {}, {})
      let shelter = false
      let logs = false
      for (const value of observations) {
        shelter ||= (value.adjacentSolidWalls >= 4 && value.solidRoof >= 1) || value.bed >= 1
        logs ||= value.logs >= 3
        progress = updateGoalProgress(GOAL_CATALOG, progress, value)
        expect(progress[GoalId('goal.4')]?.has(GoalStageId('shelter-or-bed'))).toBe(shelter)
        expect(progress[GoalId('goal.1')]?.has(GoalStageId('logs'))).toBe(logs)
      }
    }))
  })

  it('retains late-game threshold stages after their highest observed count', () => {
    fc.assert(fc.property(fc.array(fc.integer({ min: 0, max: 15 })), (counts) => {
      let progress = updateGoalProgress(GOAL_CATALOG, {}, {})
      let highest = 0
      for (const count of counts) {
        highest = Math.max(highest, count)
        progress = updateGoalProgress(GOAL_CATALOG, progress, { obsidian: count, blazeRods: count, enderPearls: count })
        expect(progress[GoalId('goal.6')]?.has(GoalStageId('obsidian'))).toBe(highest >= 10)
        expect(progress[GoalId('goal.8')]?.has(GoalStageId('blaze-rods'))).toBe(highest >= 6)
        expect(progress[GoalId('goal.9')]?.has(GoalStageId('ender-pearls'))).toBe(highest >= 12)
      }
    }))
  })

  it('retains the Ender eye stage as the held count decreases', () => {
    fc.assert(fc.property(fc.integer({ min: 12, max: 64 }), (initial) => {
      let progress = updateGoalProgress(GOAL_CATALOG, {}, { enderEyes: initial })
      for (let count = initial; count >= 0; count -= 1) {
        progress = updateGoalProgress(GOAL_CATALOG, progress, { enderEyes: count })
        expect(progress[GoalId('goal.9')]?.has(GoalStageId('ender-eyes'))).toBe(true)
      }
    }))
  })

  it('preserves achieved stages and does not mutate its input', () => {
    fc.assert(fc.property(fc.array(fc.integer({ min: 0, max: 5 })), (counts) => {
      let progress = updateGoalProgress(GOAL_CATALOG, {}, {})
      for (const count of counts) {
        const previous = progress
        const before = [...(previous[GoalId('goal.1')] ?? [])]
        progress = updateGoalProgress(GOAL_CATALOG, previous, { logs: count })
        expect([...(previous[GoalId('goal.1')] ?? [])]).toEqual(before)
        for (const stage of before) expect(progress[GoalId('goal.1')]?.has(stage)).toBe(true)
        expect(progress[GoalId('goal.1')]?.has(GoalStageId('logs'))).toBe(before.includes(GoalStageId('logs')) || count >= 3)
      }
    }))
  })
})
