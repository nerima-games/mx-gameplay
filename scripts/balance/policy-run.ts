import { ChunkAxis, RandomSeed, chunkCoord } from '@nerima-games/mc-kernel'
import { CHUNK_SIZE_XZ } from '@nerima-games/mc-worldgen'
import { Effect, Ref, Result } from 'effect'
import { makeGeneratedWorld } from '../../src/domain/in-memory-world.js'
import type { MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../../src/headless/runtime.js'
import { timeOfDay } from '@nerima-games/mc-sim'
import { dayPhase } from '../../src/domain/day-night.js'
import { exploreForFirstLog, observeNight } from './observation.js'
import { constructShelter } from './shelter.js'
import { craftWoodenPickaxe } from './crafting.js'
import type { BalanceEffectRunner } from './simulator.js'
import type { Observation, Trial } from './progression.js'
import type { PolicyShard } from './shards.js'
import type { GoalWatch } from './goal-watch.js'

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
    'wooden-pickaxe': unmeasurable(reason), 'stone-tools': unmeasurable(reason),
    'first-cooked-food': unmeasurable(reason), 'first-iron': unmeasurable(reason), bed: unmeasurable(reason),
  },
  nightEndTick: unmeasurable(reason), damageBeforeDusk: unmeasurable(reason),
  shelterDeath: unavailableDeath(reason), exposedDeath: unavailableDeath(reason),
  shelterOrigin: `seed-${seed}-initial`, exposedOrigin: `seed-${seed}-initial`, operations: [],
})

const earlyDamage = (runtime: HeadlessRuntime, reason: string): Effect.Effect<Trial['damageBeforeDusk'], unknown> => Effect.gen(function* () {
  const observed = yield* runtime.observe
  const phase = Result.getOrThrow(dayPhase(timeOfDay(observed.time)))
  if (phase === 'dusk' || phase === 'night') return { status: 'unobserved', reason }
  const damage = yield* Ref.get(runtime.state.playerDamages)
  const value = damage.filter((event) => (event._tag === 'HostileContact' || event._tag === 'Explosion') && event.damage.amount > 0).length
  return { status: 'partial', value, reason }
})

export const SEED_DEADLINE_MS = 900_000

export const runWithSeedDeadline = async <A>(run: (signal: AbortSignal) => Promise<A>, milliseconds: number): Promise<{ status: 'completed', value: A } | { status: 'timeout' }> => {
  const controller = new AbortController()
  let expired = false
  const timer = setTimeout(() => { expired = true; controller.abort() }, milliseconds)
  try {
    const value = await run(controller.signal)
    return expired ? { status: 'timeout' } : { status: 'completed', value }
  } catch (error) {
    if (expired) return { status: 'timeout' }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export type SeedRunner = (seed: number, policy: PolicyShard['policy'], onWatch: (watch: GoalWatch) => void) => Effect.Effect<PolicyShard['trials'][number], unknown>

export const measurePolicySeed = async (seed: number, policy: PolicyShard['policy'], runEffect: BalanceEffectRunner, runSeed?: SeedRunner): Promise<PolicyShard['trials'][number]> => {
  let liveRuntime: HeadlessRuntime | undefined
  let goalWatch: GoalWatch | undefined
  let knownDamage = 0
  const interruptedTrial = async (reason: string): Promise<Trial> => {
    if (liveRuntime !== undefined) {
      const snapshot = await runEffect(Effect.result(earlyDamage(liveRuntime, reason)))
      if (Result.isSuccess(snapshot) && snapshot.success.status === 'partial') knownDamage = Math.max(knownDamage, snapshot.success.value)
    }
    const base = emptyTrial(seed, reason)
    if (goalWatch !== undefined) {
      const snapshot = await runEffect(Effect.result(goalWatch.report(reason)))
      if (Result.isSuccess(snapshot)) {
        const damage = snapshot.success.damageBeforeDusk
        if ((damage.status === 'observed' || damage.status === 'partial') && damage.value > 0) return { ...base, damageBeforeDusk: { status: 'partial', value: damage.value, reason } }
      }
    }
    return knownDamage > 0 ? { ...base, damageBeforeDusk: { status: 'partial', value: knownDamage, reason } } : base
  }
  try {
    if (runSeed !== undefined) {
      const outcome = await runWithSeedDeadline((signal) => runEffect(runSeed(seed, policy, (watch) => { goalWatch = watch; liveRuntime = watch.runtime }), { signal }), SEED_DEADLINE_MS)
      return outcome.status === 'timeout' ? { seed, status: 'timeout', observation: await interruptedTrial('15 minute observation limit exceeded') } : outcome.value
    }
    const outcome = await runWithSeedDeadline((signal) => runEffect(Effect.gen(function* () {
      const world = yield* makeGeneratedWorld<MobBehaviour>({ seed })
      const spawn = (yield* world.player.pose).feetPosition
      const spawnBlockX = Math.floor(spawn.x)
      const spawnBlockZ = Math.floor(spawn.z)
      const minChunkX = Math.floor((spawnBlockX - 48) / CHUNK_SIZE_XZ)
      const maxChunkX = Math.floor((spawnBlockX + 47) / CHUNK_SIZE_XZ)
      const minChunkZ = Math.floor((spawnBlockZ - 48) / CHUNK_SIZE_XZ)
      const maxChunkZ = Math.floor((spawnBlockZ + 47) / CHUNK_SIZE_XZ)
      for (let x = minChunkX; x <= maxChunkX; x += 1) {
        for (let z = minChunkZ; z <= maxChunkZ; z += 1) yield* Effect.orDie(world.chunkStore.load(chunkCoord(ChunkAxis(x), ChunkAxis(z))))
      }
      const runtime = yield* makeHeadlessRuntime(world, RandomSeed(seed), { forDimension: () => world.chunkStore })
      liveRuntime = runtime
      const exploration = yield* exploreForFirstLog(runtime, world.chunkStore, 600)
      const base = emptyTrial(seed, 'observation incomplete')
      if (exploration.firstLog.status === 'death') {
        return { seed, status: 'dead' as const, observation: { ...base, complete: true, goals: { ...base.goals, 'first-log': exploration.firstLog }, damageBeforeDusk: yield* earlyDamage(runtime, 'player died before dusk'), operations: exploration.operations } }
      }
      const moreWood = exploration.firstLog.status === 'observed' ? yield* exploreForFirstLog(runtime, world.chunkStore, Math.max(0, 3000 - exploration.firstLog.value), 3) : undefined
      if (moreWood?.firstLog.status === 'death') return { seed, status: 'dead' as const, observation: { ...base, complete: true, goals: { ...base.goals, 'first-log': exploration.firstLog, 'wooden-pickaxe': moreWood.firstLog }, damageBeforeDusk: yield* earlyDamage(runtime, 'player died before dusk'), operations: [...exploration.operations, ...moreWood.operations] } }
      const crafting = moreWood?.firstLog.status === 'observed' ? yield* craftWoodenPickaxe(runtime, world.chunkStore) : { goal: unmeasurable('木材の探索・取得が不足'), operations: [] }
      if (crafting.goal.status === 'death') return { seed, status: 'dead' as const, observation: { ...base, complete: true, goals: { ...base.goals, 'first-log': exploration.firstLog, 'wooden-pickaxe': crafting.goal }, damageBeforeDusk: yield* earlyDamage(runtime, 'observation ended before dusk'), operations: [...exploration.operations, ...(moreWood?.operations ?? []), ...crafting.operations] } }
      const shelter = policy === 'shelter' ? yield* constructShelter(runtime, world.chunkStore) : undefined
      if (shelter && shelter.status !== 'closed') {
        const dead = shelter.operations.some((operation) => operation.result === 'dead')
        return { seed, status: dead ? 'dead' as const : 'partial' as const, observation: { ...base, complete: dead, goals: { ...base.goals, 'first-log': exploration.firstLog, 'wooden-pickaxe': crafting.goal }, damageBeforeDusk: yield* earlyDamage(runtime, 'observation ended before dusk'), operations: [...exploration.operations, ...(moreWood?.operations ?? []), ...crafting.operations, ...shelter.operations] } }
      }
      const night = yield* observeNight(runtime, 22800, shelter?.status === 'closed' ? { store: world.chunkStore, position: shelter.position } : undefined, (count) => { knownDamage = count })
      const completed = night.nightEnd.status === 'observed'
      const status = night.died ? 'dead' as const : completed ? 'measured' as const : 'partial' as const
      const shelterDeath = unavailableDeath(policy === 'shelter' ? 'hostile reachability of shelter not verified' : 'not shelter policy')
      return {
        seed, status,
        observation: {
          ...base, complete: status === 'measured' || status === 'dead',
          goals: { ...base.goals, 'first-log': exploration.firstLog, 'wooden-pickaxe': crafting.goal, 'first-night': night.firstNight },
          nightEndTick: night.nightEnd, damageBeforeDusk: night.damageBeforeDusk,
          shelterDeath, exposedDeath: policy === 'exposed' ? night.nightDeath : unavailableDeath('not exposed policy'),
          operations: [...exploration.operations, ...(moreWood?.operations ?? []), ...crafting.operations, ...(shelter?.operations ?? []), ...night.operations],
        },
      }
    }), { signal }), SEED_DEADLINE_MS)
    if (outcome.status === 'timeout') return { seed, status: 'timeout', observation: await interruptedTrial('15 minute observation limit exceeded') }
    return outcome.value
  } catch (error) {
    const reason = error instanceof Error ? `runtime failed: ${error.name}` : 'runtime failed: unknown error'
    return { seed, status: 'failed', observation: await interruptedTrial(reason) }
  }
}
