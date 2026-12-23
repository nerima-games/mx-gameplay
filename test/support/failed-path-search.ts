/**
 * Run the movement planner twice over one world, with and without the record of
 * failed searches, and require the two rosters to stay identical.
 */
import { expect } from '@effect/vitest'
import { EntityHealthPoints, EntitySerial, SimulationTick, blockIdOf, type BlockId, type ChunkCoord } from '@nerima-games/mc-kernel'
import { EntityId, EntityKind } from '@nerima-games/mc-sim'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { Effect, Option, Result } from 'effect'
import { openChunkWindow } from '../../src/domain/chunk-window.js'
import {
  planMobMovementRoster,
  type FailedMobPathSearches,
  type MobRoster,
} from '../../src/domain/entities/mob-frame.js'
import { mobMovementWorldFromChunkWindow, type MobMovementWorldAdapter } from '../../src/domain/entities/mob-movement-world.js'
import { initialEcosystemMobState } from '../../src/domain/mob/mob-ecosystem.js'
import { position } from './coordinate-fixtures.js'

export const STONE_ID: BlockId = Option.getOrThrow(blockIdOf('stone'))
export const AIR_ID: BlockId = Option.getOrThrow(blockIdOf('air'))

/** `vi.mock` wrappers count real searches here. */
export type SearchCounter = { searches: number }

export type Cell = Readonly<{ x: number; y: number; z: number }>

const observation = { target: EntityId('test:player'), looking: new Set<EntityId>(), visible: new Set<EntityId>() }

export const rosterOf = (mobs: ReadonlyArray<Readonly<{ kind: string; feet: Cell; goal: Cell }>>): MobRoster => ({
  entities: mobs.map(({ kind, feet, goal }, index) => ({
    id: EntityId(`mob:${index}`),
    kind: EntityKind(kind),
    feetPosition: position(feet.x + 0.5, feet.y, feet.z + 0.5),
    healthPoints: EntityHealthPoints(10),
    dimension: 'overworld' as const,
    behaviour: { ...initialEcosystemMobState(), movementGoal: position(goal.x + 0.5, goal.y, goal.z + 0.5) },
  })),
  nextSerial: EntitySerial(mobs.length),
})

export type TickSearches = Readonly<{ withRecords: number; without: number }>

export type Lockstep = Readonly<{
  roster: () => MobRoster
  records: () => FailedMobPathSearches
  retarget: (index: number, goal: Cell) => void
  /** One tick on both sides; returns how many searches each side really ran. */
  step: (coords: ReadonlyArray<ChunkCoord>) => Effect.Effect<TickSearches>
}>

export const lockstep = (
  store: ChunkStoreApi,
  initial: MobRoster,
  counter: SearchCounter,
  wrap: (adapter: MobMovementWorldAdapter) => MobMovementWorldAdapter = (adapter) => adapter,
): Lockstep => {
  let remembering = initial
  let searching = initial
  let records: FailedMobPathSearches = new Map()
  let tick = 0
  return {
    roster: () => remembering,
    records: () => records,
    retarget: (index, goal) => {
      const move = (roster: MobRoster): MobRoster => ({
        ...roster,
        entities: roster.entities.map((entity, at) => at !== index || entity.behaviour?._tag !== 'EcosystemMob' ? entity : {
          ...entity,
          behaviour: { ...entity.behaviour, movementGoal: position(goal.x + 0.5, goal.y, goal.z + 0.5) },
        }),
      })
      remembering = move(remembering)
      searching = move(searching)
    },
    step: (coords) => Effect.gen(function* () {
      tick += 1
      const window = yield* openChunkWindow(store, coords)
      const run = (roster: MobRoster, previous: FailedMobPathSearches) => {
        const before = counter.searches
        const planned = Result.getOrThrow(planMobMovementRoster(roster, undefined,
          wrap(mobMovementWorldFromChunkWindow(window)), SimulationTick(tick), 'overworld', observation, previous))
        return { planned, searches: counter.searches - before }
      }
      const withRecords = run(remembering, records)
      const without = run(searching, new Map())
      expect(withRecords.planned.roster).toStrictEqual(without.planned.roster)
      expect(withRecords.planned.faults).toStrictEqual(without.planned.faults)
      remembering = withRecords.planned.roster
      searching = without.planned.roster
      records = withRecords.planned.failedSearches
      return { withRecords: withRecords.searches, without: without.searches }
    }),
  }
}
