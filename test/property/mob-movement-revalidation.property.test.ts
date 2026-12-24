import { describe, expect, it } from '@effect/vitest'
import { SimulationTick } from '@nerima-games/mc-kernel'
import { EntityId, MobMovementStateSchema } from '@nerima-games/mc-sim'
import { Effect, Result, Schema } from 'effect'
import fc from 'fast-check'

import { openChunkWindow } from '../../src/domain/chunk-window.js'
import { planMobMovementRoster, type MobBehaviour, type MobRoster } from '../../src/domain/entities/mob-frame.js'
import { mobMovementWorldFromChunkWindow } from '../../src/domain/entities/mob-movement-world.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { initialEcosystemMobState, repairEcosystemMobState, repairMobMovementState } from '../../src/domain/mob/mob-ecosystem.js'
import { chunkCoord } from '../support/coordinate-fixtures.js'
import { STONE_ID, rosterOf } from '../support/failed-path-search.js'

const COLUMNS = ['0,0', '1,0'] as const
const observation = { target: EntityId('test:player'), looking: new Set<EntityId>(), visible: new Set<EntityId>() }
const floor = new Map(Array.from({ length: 32 * 16 }, (_, at) => [`${at % 32},63,${Math.floor(at / 32)}`, STONE_ID] as const))

const cell = fc.record({ x: fc.integer({ min: 0, max: 31 }), y: fc.constant(64), z: fc.integer({ min: 0, max: 15 }) })
const mob = fc.record({ kind: fc.constantFrom('pig', 'zombie', 'spider'), feet: cell, goal: cell })

const validMovement = {
  id: 'mob:0',
  body: { x: 0.5, y: 64.9, z: 0.5, vx: 0, vy: 0, vz: 0 },
  profile: { kind: 'ground', width: 0.6, height: 1.8 },
  goal: { x: 1, y: 64, z: 1 },
  path: [],
  pathIndex: 0,
  stuckTicks: 0,
  isGrounded: true,
}
const corruption = fc.record({
  field: fc.constantFrom(...Object.keys(validMovement)),
  value: fc.constantFrom<unknown>(undefined, null, -1, Number.NaN, 'broken', {}),
})

const direct = (value: unknown) => {
  const decoded = Schema.decodeUnknownResult(MobMovementStateSchema)(value)
  return decoded._tag === 'Success'
    ? Result.succeed(decoded.success)
    : Result.fail({ _tag: 'MobMovementStateRepairFailure' as const })
}

describe('not validating the same mob state twice (property)', () => {
  it('answers like a direct schema decode, for the same object every time', () => {
    fc.assert(fc.property(corruption, ({ field, value }) => {
      for (const state of [structuredClone(validMovement), { ...structuredClone(validMovement), [field]: value }]) {
        const expected = direct(state)
        expect(repairMobMovementState(state)).toStrictEqual(expected)
        expect(repairMobMovementState(state)).toStrictEqual(expected)
      }
    }))
  })

  it('refuses a broken copy of a state that passed, for the same reason', () => {
    expect(Result.isSuccess(repairMobMovementState(validMovement))).toBe(true)
    const broken = { ...validMovement, pathIndex: -1 }
    expect(repairMobMovementState(broken)).toStrictEqual(Result.fail({ _tag: 'MobMovementStateRepairFailure' }))
    expect(repairEcosystemMobState({ ...initialEcosystemMobState(), movement: broken }))
      .toStrictEqual(Result.fail({ _tag: 'EcosystemMobStateRepairFailure', field: 'movement' }))
  })

  it('does not remember a refusal', () => {
    const state: Record<string, unknown> = { ...structuredClone(validMovement), stuckTicks: -1 }
    expect(Result.isFailure(repairMobMovementState(state))).toBe(true)
    state['stuckTicks'] = 0
    expect(Result.isSuccess(repairMobMovementState(state))).toBe(true)
  })

  it('moves a roster exactly as it moves a copy that was never validated', async () => {
    let carried = 0
    await fc.assert(
      fc.asyncProperty(
        fc.array(mob, { minLength: 1, maxLength: 8 }),
        fc.integer({ min: 2, max: 30 }),
        (mobs, ticks) => Effect.runPromise(Effect.gen(function* () {
          const { chunkStore } = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks: floor, loaded: [...COLUMNS] } })
          const window = yield* openChunkWindow(chunkStore, [chunkCoord(0, 0), chunkCoord(1, 0)])
          let roster: MobRoster = rosterOf(mobs)
          for (let tick = 1; tick <= ticks; tick += 1) {
            const plan = (input: MobRoster) => Result.getOrThrow(planMobMovementRoster(input, undefined,
              mobMovementWorldFromChunkWindow(window), SimulationTick(tick), 'overworld', observation))
            const copy = structuredClone(roster)
            const reused = plan(roster)
            const fresh = plan(copy)
            expect(reused.roster).toStrictEqual(fresh.roster)
            expect(reused.faults).toStrictEqual(fresh.faults)
            carried += reused.roster.entities.filter((entity) => JSON.stringify(entity.behaviour).includes('"isGrounded"')).length
            roster = reused.roster
          }
        })),
      ),
      { numRuns: 40 },
    )
    expect(carried).toBeGreaterThan(0)
  }, 120_000)
})
