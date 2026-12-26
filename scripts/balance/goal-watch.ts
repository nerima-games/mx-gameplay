import { PlayerStorageSnapshotSchema, isNight, timeOfDay } from '@nerima-games/mc-sim'
import { Effect, Ref, Result } from 'effect'
import type { AutopilotObservation } from '../../src/autopilot/observation.js'
import { LOG_TYPES } from '../../src/autopilot/logs.js'
import { dayPhase } from '../../src/domain/day-night.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { countPlayerStorageItem } from './gameplay-harness.js'
import type { Observation, TimedGoal, Trial } from './progression.js'

type ItemGoal = Exclude<TimedGoal, 'first-night'>

const GOAL_ITEMS: Readonly<Record<ItemGoal, ReadonlyArray<string>>> = {
  'first-log': LOG_TYPES,
  'wooden-pickaxe': ['wooden_pickaxe'],
  'stone-tools': ['stone_pickaxe'],
  'first-cooked-food': ['cooked_beef', 'cooked_porkchop', 'cooked_chicken', 'cooked_mutton'],
  'first-iron': ['iron_ingot'],
  bed: ['bed'],
}
const ITEM_GOALS = Object.keys(GOAL_ITEMS) as ReadonlyArray<ItemGoal>

export type GoalWatch = Readonly<{
  /** The watched runtime. Every tick run through it is observed. */
  runtime: HeadlessRuntime
  /** Crafting advances no tick, so an item can be made and used up between two of them. */
  observe: (observation: Pick<AutopilotObservation, 'tick' | 'storage'>) => void
  /** `stopped` says why the goals still missing were not reached. */
  report: (stopped: string) => Effect.Effect<Pick<Trial, 'goals' | 'damageBeforeDusk'>>
}>

export const makeGoalWatch = (runtime: HeadlessRuntime): Effect.Effect<GoalWatch> => Effect.gen(function* () {
  const reached = new Map<TimedGoal, number>()
  let previousNight = isNight((yield* runtime.observe).time)
  let duskSeen = false
  let startedAfterDusk: boolean | undefined
  let damageSeen = 0
  let damageBeforeDusk = 0
  let dead = false
  let diedBeforeDusk = false

  const observe: GoalWatch['observe'] = ({ tick, storage }) => {
    if (dead) return
    for (const goal of ITEM_GOALS) {
      if (!reached.has(goal) && GOAL_ITEMS[goal].some((item) => countPlayerStorageItem(storage, item) > 0)) reached.set(goal, tick)
    }
  }

  const sample = Effect.gen(function* () {
    if (dead) return
    const frame = yield* runtime.observe
    const storage = yield* Effect.orDie(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
    observe({ tick: frame.tick, storage: storage.state })
    const night = isNight(frame.time)
    if (night && !previousNight && !reached.has('first-night')) reached.set('first-night', frame.tick)
    previousNight = night
    const phase = Result.getOrThrow(dayPhase(timeOfDay(frame.time)))
    const dusk = phase === 'dusk' || phase === 'night'
    startedAfterDusk ??= dusk
    duskSeen ||= dusk
    const damages = yield* Ref.get(runtime.state.playerDamages)
    if (!duskSeen) damageBeforeDusk += damages.slice(damageSeen).filter((event) => (event._tag === 'HostileContact' || event._tag === 'Explosion') && event.damage.amount > 0).length
    damageSeen = damages.length
    if ((yield* Effect.orDie(runtime.state.survivalHunger.snapshot)).vitals.healthPoints <= 0) {
      dead = true
      diedBeforeDusk = !duskSeen
    }
  })
  yield* sample

  const watched: HeadlessRuntime = Object.create(runtime, {
    tick: { value: (input: Parameters<HeadlessRuntime['tick']>[0]) => Effect.andThen(runtime.tick(input), sample), enumerable: true },
  })

  const report: GoalWatch['report'] = (stopped) => Effect.map(sample, () => {
    const missing: Observation<number> = diedBeforeDusk
      ? { status: 'death', reason: 'player died before dusk' }
      : { status: 'exploration-failed', reason: stopped }
    const goal = (name: TimedGoal, otherwise: Observation<number> = missing): Observation<number> => {
      const tick = reached.get(name)
      return tick === undefined ? otherwise : { status: 'observed', value: tick }
    }
    return {
      goals: {
        'first-log': goal('first-log'),
        'wooden-pickaxe': goal('wooden-pickaxe'),
        'stone-tools': goal('stone-tools'),
        'first-cooked-food': goal('first-cooked-food'),
        'first-night': goal('first-night', diedBeforeDusk ? missing : { status: 'unobserved', reason: 'night did not begin' }),
        'first-iron': goal('first-iron'),
        bed: goal('bed'),
      },
      damageBeforeDusk: startedAfterDusk
        ? { status: 'unobserved', reason: 'observation started after dusk' }
        : duskSeen
          ? { status: 'observed', value: damageBeforeDusk }
          : { status: 'partial', value: damageBeforeDusk, reason: diedBeforeDusk ? 'player died before dusk' : stopped },
    }
  })

  return { runtime: watched, observe, report }
})
