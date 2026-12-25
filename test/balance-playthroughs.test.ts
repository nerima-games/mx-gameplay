import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { aggregateCampaign, openCampaign, readPlaythroughs, runCampaign, savePlaythrough, saveRun, type CampaignMetadata, type CodeIdentity, type PlaythroughOperations, type PlaythroughOutcome, type PlaythroughPlan, type PlaythroughRecord, type PlaythroughResult, type RunMetrics } from '../scripts/balance/campaign.js'
import { PROGRESSION_GOALS, type ProgressionResults, type Trial } from '../scripts/balance/progression.js'
import { aggregatePolicyShards, type PolicyShard } from '../scripts/balance/shards.js'

const code: CodeIdentity = { commit: 'a'.repeat(40), version: '1.0.0', lockfileSha256: 'b', dependencies: { effect: '4.0.5' }, nodeVersion: 'v24.0.0', platform: 'linux', arch: 'x64', cpus: 4 }
const otherCode: CodeIdentity = { ...code, commit: 'c'.repeat(40) }
// Seeds that are also in the 10,000, in an order that is not ascending.
const seeds = Array.from({ length: 20 }, (_, index) => 206 - index)
const plan: PlaythroughPlan = { schemaVersion: 1, seeds, maxTicks: 100_000, code, executor: 'test', command: 'test', environment: {}, createdAt: '2026-01-01T00:00:00.000Z' }
const metrics: RunMetrics = { startedAt: '2026-01-02T00:00:00.000Z', finishedAt: '2026-01-02T01:00:00.000Z', durationMs: 3, maxRssBytes: 1024, loadAverage: { start: [1], end: [1] }, jobs: 2 }

const observed = <T>(value: T) => ({ status: 'observed' as const, value })
/** Meets every target; 40% of the exposed nights end in death. */
const passing = (seed: number): Trial => ({
  seed, trialId: `seed-${seed}`, complete: true,
  goals: { 'first-log': observed(600), 'wooden-pickaxe': observed(3000), 'stone-tools': observed(4800), 'first-cooked-food': observed(8400), 'first-night': observed(9600), 'first-iron': observed(18000), bed: observed(15000) },
  nightEndTick: observed(15000), damageBeforeDusk: observed(0), shelterDeath: observed(false), exposedDeath: observed(seed % 5 < 2), shelterOrigin: 'initial', exposedOrigin: 'initial', operations: [],
})
const operation = { tick: 1, intent: 'wait', result: 'moved', position: { x: 0.1, y: 64, z: -0.5 }, health: 20 }
const operations: PlaythroughOperations = { playthrough: [operation], shelter: [], exposed: [] }

const result = (seed: number, outcome: PlaythroughOutcome = 'Finished'): PlaythroughResult => {
  const origin = `bot-${seed}-t9600-0123456789abcdef`
  const trial = passing(seed)
  return {
    trial: { ...trial, trialId: `bot-${seed}`, complete: outcome === 'Finished', shelterOrigin: origin, exposedOrigin: origin, operations: [operation] },
    playthrough: {
      outcome, ...(outcome === 'Finished' ? {} : { failure: { element: 'ender-pearls', reason: 'SearchExhausted' } }),
      forkOrigin: origin, tick: 61_000, health: 14, position: { x: 10.5, y: 70, z: -3.5, dimension: 'overworld' },
      elements: [{ element: 'shelter-or-bed', tick: 9600, unmet: true }], stages: [{ stage: 'logs', tick: 70 }], durationMs: 900_000,
    },
    branches: {
      shelter: { origin, forkTick: 9600, death: trial.shelterDeath, hostileDamages: 0, durationMs: 10 },
      exposed: { origin, forkTick: 9600, death: trial.exposedDeath, hostileDamages: 0, durationMs: 10 },
    },
  }
}

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'g3-playthroughs-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const writePlan = async (value: unknown): Promise<string> => {
  const directory = join(root, 'bots')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'playthroughs.json'), JSON.stringify(value))
  return directory
}
const saveAll = async (change: (value: PlaythroughResult) => PlaythroughResult = (value) => value): Promise<string> => {
  const directory = await writePlan(plan)
  await Promise.all(seeds.map((seed) => savePlaythrough(directory, change(result(seed)), operations, code, metrics)))
  return directory
}
const onSeed = (target: number, value: PlaythroughResult) => (other: PlaythroughResult): PlaythroughResult => other.trial.seed === target ? value : other
const recordPath = (directory: string, seed: number): string => join(directory, 'runs', `${seed}.json`)
const rewrite = async (directory: string, seed: number, change: (value: PlaythroughRecord) => unknown): Promise<void> => {
  const value: PlaythroughRecord = JSON.parse(await readFile(recordPath(directory, seed), 'utf8'))
  await writeFile(recordPath(directory, seed), JSON.stringify(change(value)))
}

describe('20 saved playthroughs in the aggregation', () => {
  const shards = (['shelter', 'exposed'] as const).map((policy): PolicyShard => ({
    schemaVersion: 1, policy, start: 0, end: 10_000, complete: true,
    trials: Array.from({ length: 10_000 }, (_, seed) => ({ seed, status: 'measured', observation: passing(seed) })),
  }))
  const aggregate = async (directory: string): Promise<ProgressionResults> => {
    const playthroughs = await readPlaythroughs(directory, code)
    const aggregation = aggregatePolicyShards(0, 10_000, shards, playthroughs.map(({ trial }) => trial))
    if (!aggregation.ok) throw new Error(aggregation.error)
    return aggregation.results
  }

  it('passes every goal when all 20 finish and meet the targets', async () => {
    const results = await aggregate(await saveAll())
    expect(PROGRESSION_GOALS.filter((goal) => results[goal].verdict !== 'pass')).toEqual([])
  })

  it.each(['GaveUp', 'Died', 'TickLimit', 'Timeout', 'Failed'] as const)('passes no goal when one playthrough ends as %s', async (outcome) => {
    const results = await aggregate(await saveAll(onSeed(200, result(200, outcome))))
    for (const goal of PROGRESSION_GOALS) expect(results[goal]).toEqual({ verdict: 'unmeasurable', reason: 'Incomplete trial' })
  })

  it('fails only the goal that one finished playthrough misses', async () => {
    const late = result(200)
    const results = await aggregate(await saveAll(onSeed(200, { ...late, trial: { ...late.trial, goals: { ...late.trial.goals, 'first-iron': observed(18_001) } } })))
    expect(PROGRESSION_GOALS.filter((goal) => results[goal].verdict !== 'pass')).toEqual(['first-iron'])
    expect(results['first-iron'].verdict).toBe('fail')
  })
})

describe('reading playthroughs', () => {
  it('returns the records in plan order with the operations stored apart', async () => {
    const records = await readPlaythroughs(await saveAll(), code)
    expect(records.map(({ seed }) => seed)).toEqual(seeds)
    expect(records[0]).toMatchObject({ ...metrics, playthrough: result(206).playthrough, branches: result(206).branches, trial: { operations: [] } })
  })

  it('hashes a repeated measurement the same whatever its durations', async () => {
    const directory = await saveAll()
    const [before] = await readPlaythroughs(directory, code)
    const { trial, playthrough, branches } = result(206)
    const slower = { trial, playthrough: { ...playthrough, durationMs: 1 }, branches: { shelter: { ...branches.shelter, durationMs: 2 }, exposed: { ...branches.exposed, durationMs: 3 } } }
    await savePlaythrough(directory, slower, operations, code, { ...metrics, durationMs: 4 })
    const [after] = await readPlaythroughs(directory, code)
    expect(after?.playthrough.durationMs).toBe(1)
    expect(after?.outputSha256).toBe(before?.outputSha256)
  })

  it.each([
    ['19 seeds', { ...plan, seeds: seeds.slice(1) }],
    ['21 seeds', { ...plan, seeds: [...seeds, 1] }],
    ['a repeated seed', { ...plan, seeds: [...seeds.slice(1), 200] }],
    ['a negative seed', { ...plan, seeds: [...seeds.slice(1), -1] }],
    ['another schema version', { ...plan, schemaVersion: 2 }],
  ])('rejects a plan with %s', async (_, value) => {
    await expect(readPlaythroughs(await writePlan(value), code)).rejects.toThrow('20 distinct seeds')
  })

  it('rejects a missing plan and missing records', async () => {
    await expect(readPlaythroughs(root, code)).rejects.toThrow('no playthroughs.json')
    const directory = await saveAll()
    await rm(recordPath(directory, 200))
    await rm(recordPath(directory, 190))
    await expect(readPlaythroughs(directory, code)).rejects.toThrow('2 playthroughs are not saved yet, first: seed 200')
  })

  it.each<[string, (value: PlaythroughRecord) => unknown, string]>([
    ['another schema version', (value) => ({ ...value, schemaVersion: 2 }), 'schemaVersion or seed'],
    ['another seed', (value) => ({ ...value, seed: 199 }), 'schemaVersion or seed'],
    ['the trial of another seed', (value) => ({ ...value, trial: { ...value.trial, seed: 199 } }), 'invalid trial'],
    ['the trial id of a seed run', (value) => ({ ...value, trial: { ...value.trial, trialId: 'seed-200' } }), 'invalid trial'],
    ['a trial without goals', (value) => ({ ...value, trial: { ...value.trial, goals: {} } }), 'invalid trial'],
    ['a failure without a reason', (value) => ({ ...value, trial: { ...value.trial, nightEndTick: { status: 'unobserved' } } }), 'invalid trial'],
    ['an outcome changed after it was saved', (value) => ({ ...value, playthrough: { ...value.playthrough, outcome: 'Died' } }), 'output hash mismatch'],
    ['a branch changed after it was saved', (value) => ({ ...value, branches: { ...value.branches, shelter: value.branches.exposed } }), 'output hash mismatch'],
    ['another operations hash', (value) => ({ ...value, operationsSha256: 'other' }), 'operations hash mismatch: playthrough seed 200'],
    ['other code', (value) => ({ ...value, code: otherCode }), 'playthrough seed 200 was measured with other code: commit differ from campaign.json'],
  ])('rejects a record with %s', async (_, change, message) => {
    const directory = await saveAll()
    await rewrite(directory, 200, change)
    await expect(readPlaythroughs(directory, code)).rejects.toThrow(message)
  })

  const finished = result(200)
  const gaveUp = result(200, 'GaveUp')
  it.each<[string, PlaythroughResult, string]>([
    ['complete but did not finish', { ...gaveUp, trial: { ...gaveUp.trial, complete: true } }, 'complete does not match the outcome'],
    ['finished but not complete', { ...finished, trial: { ...finished.trial, complete: false } }, 'complete does not match the outcome'],
    ['branched from another shelter origin', { ...finished, trial: { ...finished.trial, shelterOrigin: 'other' } }, 'night branches do not start from the playthrough'],
    ['branched from another exposed origin', { ...finished, trial: { ...finished.trial, exposedOrigin: 'other' } }, 'night branches do not start from the playthrough'],
    ['branched twice from another origin', { ...finished, trial: { ...finished.trial, shelterOrigin: 'other', exposedOrigin: 'other' } }, 'night branches do not start from the playthrough'],
  ])('rejects a playthrough that is %s', async (_, value, message) => {
    await expect(readPlaythroughs(await saveAll(onSeed(200, value)), code)).rejects.toThrow(message)
  })

  it('rejects playthroughs of other code than the campaign', async () => {
    await expect(readPlaythroughs(await saveAll(), otherCode)).rejects.toThrow('commit differ from campaign.json')
  })
})

it('saves only planned seeds measured from the planned code', async () => {
  const directory = await writePlan(plan)
  await expect(savePlaythrough(directory, result(1), operations, code, metrics)).rejects.toThrow('not in playthroughs.json')
  await expect(savePlaythrough(directory, result(200), operations, otherCode, metrics)).rejects.toThrow('commit differ from playthroughs.json')
  await expect(readPlaythroughs(directory, code)).rejects.toThrow('20 playthroughs are not saved yet')
})

describe('aggregating a campaign with playthroughs', () => {
  const campaign: CampaignMetadata = { ...code, schemaVersion: 1, start: 0, end: 1, executor: 'test', command: 'test', environment: {}, createdAt: '2026-01-01T00:00:00.000Z' }
  const seedMetrics: RunMetrics = { ...metrics, startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T01:00:00.000Z' }
  const openSaved = async (): Promise<string> => {
    const directory = join(root, 'seeds-out')
    await openCampaign(directory, campaign)
    await runCampaign(directory, campaign, 1, ({ policy, seed }) => saveRun(directory, policy, { seed, status: 'measured', observation: passing(seed) }, code, seedMetrics), new AbortController().signal)
    return directory
  }
  const verdicts = async (directory: string): Promise<Record<string, string>> => {
    const status: { checks: ReadonlyArray<{ id: string; verdict: string }> } = JSON.parse(await readFile(join(directory, 'status-v1.json'), 'utf8'))
    return Object.fromEntries(status.checks.map(({ id, verdict }) => [id, verdict]))
  }

  it('judges the playthroughs and writes them to the summary', async () => {
    const directory = await openSaved()
    const without = await aggregateCampaign(directory, 1, 'd')
    expect((await verdicts(directory))['progression/hostile-damage-before-dusk']).toBe('unmeasurable')

    // Known damage fails its goal even for a campaign of one seed, so it shows that the trials arrive.
    const hurt = result(200)
    const bots = await saveAll(onSeed(200, { ...hurt, trial: { ...hurt.trial, damageBeforeDusk: observed(1) } }))
    const withBots = await aggregateCampaign(directory, 1, 'd', bots)
    expect((await verdicts(directory))['progression/hostile-damage-before-dusk']).toBe('fail')
    expect(withBots.outputDigest).not.toBe(without.outputDigest)
    const summary: unknown = JSON.parse(await readFile(join(directory, 'summary.json'), 'utf8'))
    expect(summary).toMatchObject({ startedAt: seedMetrics.startedAt, finishedAt: metrics.finishedAt, outputDigest: withBots.outputDigest })
    expect(summary).toHaveProperty('playthroughs', await readPlaythroughs(bots, code))
  })

  it('writes nothing when a playthrough is missing', async () => {
    const directory = await openSaved()
    await expect(aggregateCampaign(directory, 1, 'd', await writePlan(plan))).rejects.toThrow('20 playthroughs are not saved yet')
    await expect(readFile(join(directory, 'summary.json'))).rejects.toThrow('ENOENT')
    await expect(readFile(join(directory, 'status-v1.json'))).rejects.toThrow('ENOENT')
  })
})
