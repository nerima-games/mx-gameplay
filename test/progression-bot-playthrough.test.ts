import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { InterpolationFraction, RandomSeed, StackCount, blockIdOf, type BlockId } from '@nerima-games/mc-kernel'
import { itemStack } from '@nerima-games/mc-sim'
import { Effect, Option, Ref, Result } from 'effect'
import { expect, it, vi } from 'vitest'
import * as fullRun from '../apps/progression-bot/full-run.js'
import { runPlaythrough } from '../apps/progression-bot/playthrough.js'
import { parsePlaythroughArgs, supervisePlaythrough } from '../apps/progression-bot/entrypoints/run-playthrough.js'
import { createPlaythroughPlan, readPlaythroughs, savePlaythrough, type CodeIdentity, type PlaythroughResult, type RunMetrics } from '../scripts/balance/campaign.js'
import type { MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../src/domain/goal-catalog.js'
import type { AutopilotMemory } from '../src/autopilot/decide.js'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../src/headless/runtime.js'
import { position } from './support/coordinate-fixtures.js'

const code: CodeIdentity = { commit: 'a'.repeat(40), version: '1', lockfileSha256: 'b', dependencies: {}, nodeVersion: 'v24', platform: 'linux', arch: 'x64', cpus: 1 }
const metrics: RunMetrics = { startedAt: 'start', finishedAt: 'end', durationMs: 0, maxRssBytes: 0, loadAverage: { start: [], end: [] }, jobs: 1 }
const missing = { status: 'unobserved' as const, reason: 'not reached' }
const open = (seed: number) => Effect.gen(function* () {
  const blocks = new Map<string, BlockId>()
  const dirt = Option.getOrThrow(blockIdOf('dirt'))
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) blocks.set(`${x},63,${z}`, dirt)
  blocks.set('6,64,7', Option.getOrThrow(blockIdOf('oak_log')))
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(6.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
  const stores = { forDimension: () => world.chunkStore }
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(seed), stores)
  return { runtime, stores, store: world.chunkStore, time: world.time }
})
const openAtDusk = (seed: number) => Effect.gen(function* () {
  const blocks = new Map<string, BlockId>()
  const dirt = Option.getOrThrow(blockIdOf('dirt'))
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 56; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, dirt)
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, inventory: [Result.getOrThrow(itemStack('stone_pickaxe', StackCount(1))), Result.getOrThrow(itemStack('dirt', StackCount(16)))], spawnPose: { feetPosition: position(6.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
  yield* world.time.setTimeOfDay(InterpolationFraction(0.701))
  const stores = { forDimension: () => world.chunkStore }
  const real = yield* makeHeadlessRuntime(world, RandomSeed(seed), stores)
  let ticks = 0
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    yield* real.tick(input)
    ticks += 1
    if (ticks === 1) yield* Effect.orDie(world.time.setTimeOfDay(InterpolationFraction(0.751)))
    if (ticks === 250) yield* Effect.orDie(world.time.setTimeOfDay(InterpolationFraction(0.249)))
  })
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
  return { runtime, stores, store: world.chunkStore, time: world.time }
})
const fixture = (seed: number): PlaythroughResult => ({
  trial: { seed, trialId: `bot-${seed}`, complete: false, goals: { 'first-log': missing, 'wooden-pickaxe': missing, 'stone-tools': missing, 'first-cooked-food': missing, 'first-night': missing, 'first-iron': missing, bed: missing }, nightEndTick: missing, damageBeforeDusk: missing, shelterDeath: missing, exposedDeath: missing, shelterOrigin: 'origin', exposedOrigin: 'origin', operations: [] },
  playthrough: { outcome: 'TickLimit', failure: { element: 'unknown', reason: 'TickLimit' }, forkOrigin: 'origin', tick: 1, health: 20, position: { x: 0, y: 64, z: 0, dimension: 'overworld' }, elements: [], stages: [], durationMs: 0 },
  branches: { shelter: { origin: 'origin', forkTick: 1, death: missing, hostileDamages: 0, durationMs: 0 }, exposed: { origin: 'origin', forkTick: 1, death: missing, hostileDamages: 0, durationMs: 0 } },
})

it('saves an unfinished short playthrough for the campaign reader', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bot-playthrough-'))
  try {
    await mkdir(join(directory, 'runs'))
    const seeds = Array.from({ length: 20 }, (_, index) => index + 1)
    await writeFile(join(directory, 'playthroughs.json'), JSON.stringify({ schemaVersion: 1, seeds, maxTicks: 1, code }))
    await Promise.all(seeds.slice(1).map((seed) => savePlaythrough(directory, fixture(seed), { playthrough: [], shelter: [], exposed: [] }, code, metrics)))
    await Effect.runPromise(runPlaythrough(directory, 1, code, open))
    const record = JSON.parse(await readFile(join(directory, 'runs', '1.json'), 'utf8'))
    const operations = JSON.parse(gunzipSync(await readFile(join(directory, 'runs', '1.operations.json.gz'))).toString('utf8'))
    expect(record.trial.complete).toBe(false)
    expect(record.playthrough.outcome).toBe('TickLimit')
    expect(record.playthrough.position.dimension).toBe('overworld')
    expect(operations.playthrough.length).toBeGreaterThan(0)
    expect(operations.playthrough.map((operation: { tick: number }) => operation.tick)).toEqual([...new Set(operations.playthrough.map((operation: { tick: number }) => operation.tick))].sort((a, b) => Number(a) - Number(b)))
    expect((await readPlaythroughs(directory, code))[0]).toEqual(record)
    const before = await readFile(join(directory, 'runs', '1.json'))
    await Effect.runPromise(runPlaythrough(directory, 1, code, open))
    expect(await readFile(join(directory, 'runs', '1.json'))).toEqual(before)
    const operationsBefore = await readFile(join(directory, 'runs', '1.operations.json.gz'))
    await writeFile(join(directory, 'runs', '1.json'), '{}')
    await expect(Effect.runPromise(runPlaythrough(directory, 1, code, open))).rejects.toThrow('corrupt playthrough record')
    expect(await readFile(join(directory, 'runs', '1.operations.json.gz'))).toEqual(operationsBefore)
    await writeFile(join(directory, 'runs', '1.json'), '{')
    await expect(Effect.runPromise(runPlaythrough(directory, 1, code, open))).rejects.toThrow('seed 1: invalid JSON')
    expect(await readFile(join(directory, 'runs', '1.operations.json.gz'))).toEqual(operationsBefore)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('creates a plan once and preserves the existing file', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bot-plan-'))
  try {
    const plan = { schemaVersion: 1 as const, seeds: Array.from({ length: 20 }, (_, index) => index + 1), maxTicks: 100, code, executor: 'test', command: 'test', environment: { timeoutMs: 10 }, createdAt: 'now' }
    await createPlaythroughPlan(directory, plan)
    const before = await readFile(join(directory, 'playthroughs.json'))
    await expect(createPlaythroughPlan(directory, plan)).rejects.toMatchObject({ code: 'EEXIST' })
    expect(await readFile(join(directory, 'playthroughs.json'))).toEqual(before)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('saves a timeout when the elapsed limit is exceeded at a tick', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bot-timeout-'))
  const slowOpen = (seed: number) => Effect.gen(function* () {
    const world = yield* open(seed)
    yield* Effect.promise(() => new Promise<void>((done) => { setTimeout(done, 10) }))
    return world
  })
  try {
    await writeFile(join(directory, 'playthroughs.json'), JSON.stringify({ schemaVersion: 1, seeds: Array.from({ length: 20 }, (_, index) => index + 1), maxTicks: 20, code, environment: { timeoutMs: 1 } }))
    await Effect.runPromise(runPlaythrough(directory, 1, code, slowOpen))
    const saved = JSON.parse(await readFile(join(directory, 'runs', '1.json'), 'utf8'))
    expect(saved.playthrough.outcome).toBe('Timeout')
    expect(saved.trial.complete).toBe(false)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('records an event stage at the tick where it is reached', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bot-stage-'))
  const openWithEvent = (seed: number) => Effect.gen(function* () {
    const world = yield* open(seed)
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      yield* world.runtime.tick(input)
      if ((yield* world.runtime.observe).tick === 1) yield* Ref.update(world.runtime.state.goalProgress, (progress) => ({ ...progress, 'goal.3': new Set([GoalStageId('cook-meat')]) }))
    })
    return { ...world, runtime: Object.create(world.runtime, { tick: { value: tick, enumerable: true } }) as HeadlessRuntime }
  })
  try {
    await writeFile(join(directory, 'playthroughs.json'), JSON.stringify({ schemaVersion: 1, seeds: Array.from({ length: 20 }, (_, index) => index + 1), maxTicks: 3, code }))
    await Effect.runPromise(runPlaythrough(directory, 1, code, openWithEvent))
    const saved = JSON.parse(await readFile(join(directory, 'runs', '1.json'), 'utf8'))
    expect(saved.playthrough.stages).toContainEqual({ stage: 'cook-meat', tick: 1 })
    expect(saved.playthrough.tick).toBeGreaterThan(1)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('records death as an incomplete playthrough', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bot-death-'))
  const openWithDeath = (seed: number) => Effect.gen(function* () {
    const world = yield* open(seed)
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      yield* world.runtime.tick(input)
      yield* world.runtime.state.survivalHunger.damage({ amount: 20, cause: 'generic' })
    })
    return { ...world, runtime: Object.create(world.runtime, { tick: { value: tick, enumerable: true } }) as HeadlessRuntime }
  })
  try {
    await writeFile(join(directory, 'playthroughs.json'), JSON.stringify({ schemaVersion: 1, seeds: Array.from({ length: 20 }, (_, index) => index + 1), maxTicks: 10, code }))
    await Effect.runPromise(runPlaythrough(directory, 1, code, openWithDeath))
    const saved = JSON.parse(await readFile(join(directory, 'runs', '1.json'), 'utf8'))
    expect(saved.playthrough.outcome).toBe('Died')
    expect(saved.trial.complete).toBe(false)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('records a gave-up playthrough as incomplete', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bot-gave-up-'))
  let opened = 0
  const openInterrupted = (seed: number) => Effect.gen(function* () {
    const world = yield* openAtDusk(seed)
    opened += 1
    const tick: HeadlessRuntime['tick'] = opened > 2 ? () => Effect.die(new Error('branch stopped')) : world.runtime.tick
    return { ...world, runtime: Object.create(world.runtime, { tick: { value: tick, enumerable: true } }) as HeadlessRuntime }
  })
  const original = fullRun.runFullRun
  let memory: AutopilotMemory | undefined
  let calls = 0
  const run = vi.spyOn(fullRun, 'runFullRun').mockImplementation((runtime, stores, seed, options) => {
    calls += 1
    if (calls === 2) return Effect.gen(function* () {
      if (memory === undefined || options.onNightFork === undefined) return yield* Effect.die(new Error('missing fork'))
      yield* Effect.orDie(options.onNightFork(memory))
      return { _tag: 'GaveUp', reason: 'ActionFailed', element: GoalStageId('stone-pickaxe'), outcome: { _tag: 'Failed', reason: 'Blocked' } } as const
    })
    return original(runtime, stores, seed, options).pipe(Effect.tap((result) => Effect.sync(() => { if (calls === 1 && result._tag === 'Forked') memory = result.memory })))
  })
  try {
    await writeFile(join(directory, 'playthroughs.json'), JSON.stringify({ schemaVersion: 1, seeds: Array.from({ length: 20 }, (_, index) => index + 1), maxTicks: 100, code }))
    await Effect.runPromise(runPlaythrough(directory, 1, code, openInterrupted))
    const saved = JSON.parse(await readFile(join(directory, 'runs', '1.json'), 'utf8'))
    expect(saved.playthrough.outcome).toBe('GaveUp')
    expect(saved.trial.complete).toBe(false)
    expect(JSON.parse(saved.playthrough.failure.detail)).toEqual({ _tag: 'Failed', reason: 'Blocked' })
  } finally {
    run.mockRestore()
    await rm(directory, { recursive: true, force: true })
  }
})

it.each([
  { branch: 'shelter', branchOpen: 3, outcome: 'GaveUp' },
  { branch: 'exposed', branchOpen: 4, outcome: 'Finished' },
] as const)('keeps the $outcome playthrough result when the $branch branch times out', async ({ branch, branchOpen, outcome }) => {
  const directory = await mkdtemp(join(tmpdir(), 'bot-branch-timeout-'))
  vi.useFakeTimers({ toFake: ['performance'] })
  let opened = 0
  const openWithTimeout = (seed: number) => Effect.gen(function* () {
    const world = yield* openAtDusk(seed)
    opened += 1
    if (opened === branchOpen) vi.advanceTimersByTime(1_000)
    return world
  })
  const original = fullRun.runFullRun
  let memory: AutopilotMemory | undefined
  let calls = 0
  const run = vi.spyOn(fullRun, 'runFullRun').mockImplementation((runtime, stores, seed, options) => {
    calls += 1
    if (calls === 2) return Effect.gen(function* () {
      if (memory === undefined || options.onNightFork === undefined) return yield* Effect.die(new Error('missing fork'))
      yield* Effect.orDie(options.onNightFork(memory))
      return outcome === 'Finished' ? { _tag: 'Finished' } as const : { _tag: 'GaveUp', reason: 'ActionFailed', element: GoalStageId('stone-pickaxe'), outcome: { _tag: 'Failed', reason: 'Blocked' } } as const
    })
    return original(runtime, stores, seed, options).pipe(Effect.tap((result) => Effect.sync(() => { if (calls === 1 && result._tag === 'Forked') memory = result.memory })))
  })
  try {
    await writeFile(join(directory, 'playthroughs.json'), JSON.stringify({ schemaVersion: 1, seeds: Array.from({ length: 20 }, (_, index) => index + 1), maxTicks: 100, code, environment: { timeoutMs: 100 } }))
    await Effect.runPromise(runPlaythrough(directory, 1, code, openWithTimeout))
    const saved = JSON.parse(await readFile(join(directory, 'runs', '1.json'), 'utf8'))
    expect(saved.playthrough.outcome).toBe(outcome)
    expect(saved.trial.complete).toBe(outcome === 'Finished')
    if (outcome === 'GaveUp') expect(saved.playthrough.failure).toEqual({ element: 'stone-pickaxe', reason: 'ActionFailed', detail: JSON.stringify({ _tag: 'Failed', reason: 'Blocked' }) })
    else expect(saved.playthrough.failure).toBeUndefined()
    expect(saved.branches[branch].death).toEqual({ status: 'unmeasurable', reason: 'time limit exceeded' })
    expect(saved.trial[branch === 'shelter' ? 'shelterDeath' : 'exposedDeath']).toEqual(saved.branches[branch].death)
    if (branch === 'shelter') expect(saved.trial.exposedDeath).toEqual({ status: 'unobserved', reason: 'time limit exceeded before branch was run' })
  } finally {
    run.mockRestore()
    vi.useRealTimers()
    await rm(directory, { recursive: true, force: true })
  }
})

it('keeps the playthrough result when replaying the branch origin times out', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bot-prefix-timeout-'))
  vi.useFakeTimers({ toFake: ['performance'] })
  let opened = 0
  let firstInput: Parameters<HeadlessRuntime['tick']>[0] | undefined
  const openBeforeDusk = (seed: number) => Effect.gen(function* () {
    const world = yield* openAtDusk(seed)
    yield* world.time.setTimeOfDay(InterpolationFraction(0.699))
    opened += 1
    const current = opened
    if (current === 3) vi.advanceTimersByTime(1_000)
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      if (current === 1 && firstInput === undefined) firstInput = input
      yield* world.runtime.tick(input)
    })
    return { ...world, runtime: Object.create(world.runtime, { tick: { value: tick, enumerable: true } }) as HeadlessRuntime }
  })
  const original = fullRun.runFullRun
  let memory: AutopilotMemory | undefined
  let calls = 0
  const run = vi.spyOn(fullRun, 'runFullRun').mockImplementation((runtime, stores, seed, options) => {
    calls += 1
    if (calls === 2) return Effect.gen(function* () {
      if (memory === undefined || firstInput === undefined || options.onNightFork === undefined) return yield* Effect.die(new Error('missing fork'))
      yield* runtime.tick(firstInput)
      yield* Effect.orDie(options.onNightFork(memory))
      return { _tag: 'GaveUp', reason: 'ActionFailed', element: GoalStageId('stone-pickaxe'), outcome: { _tag: 'Failed', reason: 'Blocked' } } as const
    })
    return original(runtime, stores, seed, options).pipe(Effect.tap((result) => Effect.sync(() => { if (calls === 1 && result._tag === 'Forked') memory = result.memory })))
  })
  try {
    await writeFile(join(directory, 'playthroughs.json'), JSON.stringify({ schemaVersion: 1, seeds: Array.from({ length: 20 }, (_, index) => index + 1), maxTicks: 100, code, environment: { timeoutMs: 100 } }))
    await Effect.runPromise(runPlaythrough(directory, 1, code, openBeforeDusk))
    const saved = JSON.parse(await readFile(join(directory, 'runs', '1.json'), 'utf8'))
    expect(saved.playthrough.outcome).toBe('GaveUp')
    expect(saved.playthrough.failure).toEqual({ element: 'stone-pickaxe', reason: 'ActionFailed', detail: JSON.stringify({ _tag: 'Failed', reason: 'Blocked' }) })
    expect(saved.trial.complete).toBe(false)
    expect(saved.trial.shelterDeath).toEqual({ status: 'unobserved', reason: 'time limit exceeded before branch origin' })
    expect(saved.trial.exposedDeath).toEqual({ status: 'unobserved', reason: 'time limit exceeded before branch was run' })
  } finally {
    run.mockRestore()
    vi.useRealTimers()
    await rm(directory, { recursive: true, force: true })
  }
})

it('records each tick once while the playthrough builds a shelter', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bot-shelter-'))
  let opened = 0
  const openWithShelter = (seed: number) => Effect.gen(function* () {
    const blocks = new Map<string, BlockId>()
    const dirt = Option.getOrThrow(blockIdOf('dirt'))
    for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 56; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, dirt)
    const inventory = (['stone_pickaxe', 'stone_sword', 'dirt', 'cooked_beef'] as const).map((item) => Result.getOrThrow(itemStack(item, StackCount(item === 'dirt' ? 16 : 1))))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, inventory, spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
    yield* world.time.setTimeOfDay(InterpolationFraction(0.71))
    const stores = { forDimension: () => world.chunkStore }
    const real = yield* makeHeadlessRuntime(world, RandomSeed(seed), stores)
    opened += 1
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      if (opened > 2) return yield* Effect.die(new Error('branch stopped'))
      yield* real.tick(input)
    })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
    return { runtime, stores, store: world.chunkStore, time: world.time }
  })
  try {
    await writeFile(join(directory, 'playthroughs.json'), JSON.stringify({ schemaVersion: 1, seeds: Array.from({ length: 20 }, (_, index) => index + 1), maxTicks: 40, code }))
    await Effect.runPromise(runPlaythrough(directory, 1, code, openWithShelter))
    const operations: Array<{ tick: number; intent: string; position: { y: number } }> = JSON.parse(gunzipSync(await readFile(join(directory, 'runs', '1.operations.json.gz'))).toString('utf8')).playthrough
    expect(operations.some((operation) => operation.position.y < 64)).toBe(true)
    expect(operations.map((operation) => operation.tick)).toEqual(Array.from({ length: operations.length }, (_, index) => index + 1))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('requires a seed and tick limit for the playthrough entry point', () => {
  expect(parsePlaythroughArgs(['--out', '.', '--seed', '1', '--max-ticks', '1'])).toMatchObject({ seed: 1, maxTicks: 1 })
  expect(() => parsePlaythroughArgs(['--out', '.', '--seed', '1'])).toThrow('invalid --max-ticks')
})

it('records a worker crash before a result is saved', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bot-crash-'))
  try {
    const script = join(directory, 'crash.cjs')
    await writeFile(script, "process.once('message', () => process.exit(7))\n")
    await expect(supervisePlaythrough(script, directory, 1, code)).rejects.toThrow('exit code 7')
    const crash = JSON.parse(await readFile(join(directory, 'crashes.jsonl'), 'utf8'))
    expect(crash).toMatchObject({ seed: 1, failure: 'worker ended with exit code 7' })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('replays the same fork for the playthrough and both night branches', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bot-fork-'))
  try {
    await writeFile(join(directory, 'playthroughs.json'), JSON.stringify({ schemaVersion: 1, seeds: Array.from({ length: 20 }, (_, index) => index + 1), maxTicks: 2, code }))
    await Effect.runPromise(runPlaythrough(directory, 1, code, openAtDusk))
    const saved = JSON.parse(await readFile(join(directory, 'runs', '1.json'), 'utf8'))
    expect(saved.trial.complete).toBe(false)
    expect(saved.trial.shelterOrigin).toBe(saved.playthrough.forkOrigin)
    expect(saved.trial.exposedOrigin).toBe(saved.playthrough.forkOrigin)
    expect(saved.branches.shelter.death).toEqual({ status: 'observed', value: false })
    expect(saved.branches.exposed.death).toEqual({ status: 'observed', value: false })
    expect(saved.branches.shelter.shelter.closedAtEnd).toBe(true)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it.each(['failure', 'defect'] as const)('saves the playthrough when one night branch reports a %s', async (fault) => {
  const directory = await mkdtemp(join(tmpdir(), 'bot-branch-fault-'))
  let opened = 0
  const openWithFault = (seed: number) => Effect.gen(function* () {
    const world = yield* openAtDusk(seed)
    opened += 1
    if (opened !== 3) return world
    const tick: HeadlessRuntime['tick'] = () => (fault === 'failure' ? Effect.fail(new Error('branch fault')) : Effect.die(new Error('branch fault'))) as unknown as ReturnType<HeadlessRuntime['tick']>
    return { ...world, runtime: Object.create(world.runtime, { tick: { value: tick, enumerable: true } }) as HeadlessRuntime }
  })
  try {
    await writeFile(join(directory, 'playthroughs.json'), JSON.stringify({ schemaVersion: 1, seeds: Array.from({ length: 20 }, (_, index) => index + 1), maxTicks: 2, code }))
    await Effect.runPromise(runPlaythrough(directory, 1, code, openWithFault))
    const saved = JSON.parse(await readFile(join(directory, 'runs', '1.json'), 'utf8'))
    expect(saved.trial.complete).toBe(false)
    expect(saved.branches.shelter.death).toMatchObject({ status: 'unmeasurable', reason: 'Error: branch fault' })
    expect(saved.branches.exposed.death).toEqual({ status: 'observed', value: false })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('keeps a failed playthrough instead of replacing it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bot-run-fault-'))
  let opened = 0
  const openWithFault = (seed: number) => Effect.gen(function* () {
    const world = yield* openAtDusk(seed)
    opened += 1
    if (opened !== 2) return world
    const tick: HeadlessRuntime['tick'] = () => Effect.die(new Error('playthrough fault'))
    return { ...world, runtime: Object.create(world.runtime, { tick: { value: tick, enumerable: true } }) as HeadlessRuntime }
  })
  try {
    await writeFile(join(directory, 'playthroughs.json'), JSON.stringify({ schemaVersion: 1, seeds: Array.from({ length: 20 }, (_, index) => index + 1), maxTicks: 2, code }))
    await Effect.runPromise(runPlaythrough(directory, 1, code, openWithFault))
    const path = join(directory, 'runs', '1.json')
    const before = await readFile(path)
    const saved = JSON.parse(before.toString('utf8'))
    expect(saved.playthrough.outcome).toBe('Failed')
    expect(saved.trial.complete).toBe(false)
    await Effect.runPromise(runPlaythrough(directory, 1, code, openAtDusk))
    expect(await readFile(path)).toEqual(before)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
