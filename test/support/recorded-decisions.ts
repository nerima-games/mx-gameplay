import { expect } from '@effect/vitest'
import { decideAutopilot } from '../../src/autopilot/decide.js'
import type { AutopilotIntent } from '../../src/autopilot/intent.js'
import type { AutopilotObservation } from '../../src/autopilot/observation.js'
import { DROPPED_ITEM_PICKUP_RADIUS } from '../../src/domain/entities/dropped-item.js'

type Step = Readonly<{ feet: AutopilotObservation['pose']['feetPosition']; entities: AutopilotObservation['entities']; intent: AutopilotIntent | undefined }>
type Spot = Readonly<{ x: number; z: number }>

const between = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.z - b.z)

/** The stage rules, with a record of where the player stood and what was in sight at each decision. */
export const recordDecisions = (): Readonly<{ steps: ReadonlyArray<Step>; decide: typeof decideAutopilot }> => {
  const steps: Array<Step> = []
  const decide: typeof decideAutopilot = (memory, observation, lastOutcome) => {
    const decision = decideAutopilot(memory, observation, lastOutcome)
    steps.push({ feet: observation.pose.feetPosition, entities: observation.entities, intent: decision._tag === 'Continue' ? decision.intent : undefined })
    return decision
  }
  return { steps, decide }
}

/** What is in reach is dealt with on the spot: the player leaves it only after the first blow, only to close in on an animal, and strikes only from where the loot can be picked up. */
export const expectToMoveOnlyAfterPrey = (steps: ReadonlyArray<Step>): void => {
  const firstBlow = steps.findIndex((step) => step.intent?._tag === 'Attack')
  expect(firstBlow).toBeGreaterThanOrEqual(0)
  for (const step of steps.slice(0, firstBlow + 1)) expect(step.feet).toEqual(steps[0]!.feet)
  for (const [index, { feet, entities, intent }] of steps.entries()) {
    if (intent?._tag === 'Attack') {
      const target = entities.find((entity) => entity.id === intent.target)!
      expect(between(feet, target.position)).toBeLessThanOrEqual(DROPPED_ITEM_PICKUP_RADIUS)
    }
    if (intent?._tag === 'Walk') {
      const animals = entities.filter((entity) => entity.kind !== 'dropped_item')
      const nearest = Math.min(...animals.map((entity) => between(feet, entity.position)))
      const prey = animals.find((entity) => between(feet, entity.position) === nearest)!
      expect(between(intent.destination, prey.position)).toBeLessThan(nearest)
      expect(between(steps[index + 1]!.feet, prey.position)).toBeLessThan(nearest)
    }
  }
}
