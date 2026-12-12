import { expect, it } from 'vitest'
import { aggregateProgression, PROGRESSION_GOALS } from '../scripts/balance/progression.js'
import { progressionStatus } from '../scripts/balance/progression-status.js'

it('emits all registered IDs without converting missing results to pass', () => {
  const status = progressionStatus(aggregateProgression(0, 10_000, [], []), {
    runId: 1, commit: '0'.repeat(40), version: '0.16.0',
    startedAt: '2026-12-12T00:00:00Z', finishedAt: '2026-12-12T01:00:00Z', evidencePath: 'progression/data.json',
  })
  expect(status.repo).toBe('nerima-games/mx-gameplay')
  expect(status.workflow).toBe('progression')
  expect(status.checks.map((check) => check.id)).toEqual(PROGRESSION_GOALS.map((goal) => `progression/${goal}`))
  expect(status.checks.every((check) => check.verdict === 'unmeasurable' && check.reason.length > 0)).toBe(true)
})
