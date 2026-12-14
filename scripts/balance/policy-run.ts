import { ChunkAxis, RandomSeed, chunkCoord } from '@nerima-games/mc-kernel'
import { Effect } from 'effect'
import { makeGeneratedWorld } from '../../src/domain/in-memory-world.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { exploreForFirstLog, observeNight } from './observation.js'
import { constructShelter } from './shelter.js'
import type { BalanceEffectRunner } from './simulator.js'
import type { Observation, Trial } from './progression.js'
import type { PolicyShard } from './shards.js'

export const collectPolicyShard = async (
  start: number,
  end: number,
  policy: PolicyShard['policy'],
  measure: (seed: number) => Promise<PolicyShard['trials'][number]>,
): Promise<PolicyShard> => {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= end) throw new RangeError('invalid seed range')
  const trials: Array<PolicyShard['trials'][number]> = []
  let pending = Promise.resolve()
  for (let seed = start; seed < end; seed += 1) pending = pending.then(async () => { trials.push(await measure(seed)) })
  await pending
  const complete = Number.isSafeInteger(start) && Number.isSafeInteger(end) && start < end && trials.length === end - start && trials.every((trial, index) => trial.seed === start + index && trial.observation.seed === trial.seed && ['measured', 'failed', 'dead', 'timeout', 'partial'].includes(trial.status))
  return { schemaVersion: 1, policy, start, end, complete, trials }
}

const unmeasurable = (reason: string): Observation<number> => ({ status: 'unmeasurable', reason })
const unavailableDeath = (reason: string): Observation<boolean> => ({ status: 'unmeasurable', reason })
const emptyTrial = (seed: number, reason: string): Trial => ({
  seed, trialId: `seed-${seed}`, complete: false,
  goals: {
    'first-log': unmeasurable(reason), 'first-night': unmeasurable(reason),
    'wooden-pickaxe': unmeasurable('製作の操作口が未着地'), 'stone-tools': unmeasurable('製作の操作口が未着地'),
    'first-cooked-food': unmeasurable('製作の操作口が未着地'), 'first-iron': unmeasurable('製作の操作口が未着地'), bed: unmeasurable('製作の操作口が未着地'),
  },
  nightEndTick: unmeasurable(reason), damageBeforeDusk: unmeasurable(reason),
  shelterDeath: unavailableDeath(reason), exposedDeath: unavailableDeath(reason),
  shelterOrigin: `seed-${seed}-initial`, exposedOrigin: `seed-${seed}-initial`, operations: [],
})

export const measurePolicySeed = async (seed: number, policy: PolicyShard['policy'], runEffect: BalanceEffectRunner): Promise<PolicyShard['trials'][number]> => {
  try {
    return await runEffect(Effect.gen(function* () {
      const world = yield* makeGeneratedWorld<MobBehaviour>({ seed })
      for (let x = -3; x <= 2; x += 1) {
        for (let z = -3; z <= 2; z += 1) yield* Effect.orDie(world.chunkStore.load(chunkCoord(ChunkAxis(x), ChunkAxis(z))))
      }
      const runtime = yield* makeHeadlessRuntime(world, RandomSeed(seed), { forDimension: () => world.chunkStore })
      const exploration = yield* exploreForFirstLog(runtime, world.chunkStore, 600)
      const base = emptyTrial(seed, 'observation incomplete')
      if (exploration.firstLog.status === 'death') {
        return { seed, status: 'dead' as const, observation: { ...base, complete: true, goals: { ...base.goals, 'first-log': exploration.firstLog }, operations: exploration.operations } }
      }
      const shelter = policy === 'shelter' ? yield* constructShelter(runtime, world.chunkStore) : undefined
      if (shelter && shelter.status !== 'closed') {
        const dead = shelter.operations.some((operation) => operation.result === 'dead')
        return { seed, status: dead ? 'dead' as const : 'partial' as const, observation: { ...base, complete: dead, goals: { ...base.goals, 'first-log': exploration.firstLog }, operations: [...exploration.operations, ...shelter.operations] } }
      }
      const night = yield* observeNight(runtime, 22800, shelter?.status === 'closed' ? { store: world.chunkStore, position: shelter.position } : undefined)
      const completed = night.nightEnd.status === 'observed'
      const status = night.died ? 'dead' as const : completed && policy === 'exposed' ? 'measured' as const : 'partial' as const
      const shelterDeath = unavailableDeath(policy === 'shelter' ? 'hostile reachability of shelter not verified' : 'not shelter policy')
      return {
        seed, status,
        observation: {
          ...base, complete: status === 'measured' || status === 'dead',
          goals: { ...base.goals, 'first-log': exploration.firstLog, 'first-night': night.firstNight },
          nightEndTick: night.nightEnd, damageBeforeDusk: night.damageBeforeDusk,
          shelterDeath, exposedDeath: policy === 'exposed' ? night.nightDeath : unavailableDeath('not exposed policy'),
          operations: [...exploration.operations, ...(shelter?.operations ?? []), ...night.operations],
        },
      }
    }))
  } catch (error) {
    const reason = error instanceof Error ? `runtime failed: ${error.name}` : 'runtime failed: unknown error'
    return { seed, status: 'failed', observation: emptyTrial(seed, reason) }
  }
}
