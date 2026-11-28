import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { GOAL_CATALOG, updateGoalProgress } from '../../src/domain/goal-catalog.js'

describe('goal progress properties', () => {
  it('preserves achieved stages and does not mutate its input', () => {
    fc.assert(fc.property(fc.array(fc.integer({ min: 0, max: 5 })), (counts) => {
      let progress = updateGoalProgress(GOAL_CATALOG, {}, {})
      for (const count of counts) {
        const previous = progress
        const before = [...(previous['goal.1'] ?? [])]
        progress = updateGoalProgress(GOAL_CATALOG, previous, { logs: count })
        expect([...(previous['goal.1'] ?? [])]).toEqual(before)
        for (const stage of before) expect(progress['goal.1']?.has(stage)).toBe(true)
        expect(progress['goal.1']?.has('logs')).toBe(before.includes('logs') || count >= 3)
      }
    }))
  })
})
