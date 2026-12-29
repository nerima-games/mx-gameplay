import { createHash } from 'node:crypto'
import { appendFile, lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import { aggregatePolicyShards, validTrial, type PolicyShard } from './shards.js'
import { progressionStatus } from './progression-status.js'
import { summarizeGoal } from './statistics.js'
import type { Observation, OperationRecord, Trial } from './progression.js'

export type Policy = PolicyShard['policy']
export type TrialEntry = PolicyShard['trials'][number]
export type Job = Readonly<{ policy: Policy; seed: number }>

/** What a measurement depends on. Each run derives it for itself and keeps it in its record. */
export type CodeIdentity = Readonly<{
  commit: string
  version: string
  lockfileSha256: string
  dependencies: Readonly<Record<string, string>>
  nodeVersion: string
  platform: string
  arch: string
  cpus: number
}>

/** Everything that must not change between the sessions of one campaign. */
export type CampaignIdentity = CodeIdentity & Readonly<{ start: number; end: number }>

export type RunMetrics = Readonly<{
  startedAt: string
  finishedAt: string
  durationMs: number
  maxRssBytes: number
  loadAverage: Readonly<{ start: ReadonlyArray<number>; end: ReadonlyArray<number> }>
  jobs: number
}>

export type RunRecord = Readonly<{
  schemaVersion: 1
  policy: Policy
  seed: number
  /** The measured entry with `operations` emptied; they are stored compressed beside this record. */
  trial: TrialEntry
  outputSha256: string
  operationsSha256: string
  code: CodeIdentity
}> & RunMetrics

export type CampaignMetadata = CampaignIdentity & Readonly<{
  schemaVersion: 1
  executor: string
  command: string
  environment: Readonly<Record<string, string | number>>
  createdAt: string
}>

/** Written once, before the first playthrough. */
export type PlaythroughPlan = Readonly<{
  schemaVersion: 1
  /** 20 distinct seeds, chosen before any result is seen and never replaced. */
  seeds: ReadonlyArray<number>
  maxTicks: number
  code: CodeIdentity
  executor: string
  command: string
  environment: Readonly<Record<string, string | number>>
  createdAt: string
}>

export type PlaythroughOutcome = 'Finished' | 'GaveUp' | 'Died' | 'TickLimit' | 'Timeout' | 'Failed'

export type NightBranchSummary = Readonly<{
  origin: string
  forkTick: number
  death: Observation<boolean>
  shelter?: Readonly<{ position: Readonly<{ x: number; y: number; z: number }>; closedAtEnd: boolean; brokenAt?: number }>
  nightEnd?: Observation<number>
  hostileDamages: number
  durationMs: number
}>

export type PlaythroughResult = Readonly<{
  /** `complete` is true only for a `Finished` playthrough. */
  trial: Trial
  playthrough: Readonly<{
    outcome: PlaythroughOutcome
    /** Present unless the outcome is `Finished`. */
    failure?: Readonly<{ element: string; reason: string; detail?: string }>
    forkOrigin: string
    tick: number
    health: number
    position: Readonly<{ x: number; y: number; z: number; dimension: string }>
    elements: ReadonlyArray<Readonly<{ element: string; tick: number; unmet?: true }>>
    stages: ReadonlyArray<Readonly<{ stage: string; tick: number }>>
    durationMs: number
  }>
  branches: Readonly<{ shelter: NightBranchSummary; exposed: NightBranchSummary }>
}>

/** `trial.operations` is empty; the operations are stored compressed beside this record. */
export type PlaythroughRecord = PlaythroughResult & Readonly<{
  schemaVersion: 1
  seed: number
  outputSha256: string
  operationsSha256: string
  code: CodeIdentity
}> & RunMetrics

export type PlaythroughOperations = Readonly<{
  playthrough: ReadonlyArray<OperationRecord>
  shelter: ReadonlyArray<OperationRecord>
  exposed: ReadonlyArray<OperationRecord>
}>

const PLAYTHROUGH_COUNT = 20
const policies: ReadonlyArray<Policy> = ['shelter', 'exposed']
const compress = promisify(gzip)
const decompress = promisify(gunzip)
const sha256 = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex')
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const recordPath = (directory: string, { policy, seed }: Job): string => join(directory, 'seeds', policy, `${seed}.json`)
const operationsPath = (directory: string, { policy, seed }: Job): string => join(directory, 'seeds', policy, `${seed}.operations.json.gz`)
const playthroughPath = (directory: string, seed: number): string => join(directory, 'runs', `${seed}.json`)
const playthroughOperationsPath = (directory: string, seed: number): string => join(directory, 'runs', `${seed}.operations.json.gz`)

const writeAtomically = async (path: string, content: string | Uint8Array): Promise<void> => {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  await writeFile(temporary, content)
  await rename(temporary, path)
}

const readOptional = async (path: string): Promise<string | undefined> => {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (record(error) && error['code'] === 'ENOENT') return undefined
    throw error
  }
}

const codeKeys: ReadonlyArray<keyof CodeIdentity> = ['commit', 'version', 'lockfileSha256', 'dependencies', 'nodeVersion', 'platform', 'arch', 'cpus']

const differences = <K extends keyof CampaignIdentity>(keys: ReadonlyArray<K>, a: Pick<CampaignIdentity, K>, b: Pick<CampaignIdentity, K>): ReadonlyArray<K> =>
  keys.filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]))

export const assertSameCode = (expected: CodeIdentity, actual: CodeIdentity, expectedFile: string, subject: string): void => {
  const changed = differences(codeKeys, expected, actual)
  if (changed.length > 0) throw new Error(`${subject}: ${changed.join(', ')} differ from ${expectedFile}`)
}

// Callers may pass a wider object; only the identity belongs in a record.
const codeOf = ({ commit, version, lockfileSha256, dependencies, nodeVersion, platform, arch, cpus }: CodeIdentity): CodeIdentity =>
  ({ commit, version, lockfileSha256, dependencies, nodeVersion, platform, arch, cpus })

const readCompressed = async (path: string, expectedSha256: string, subject: string): Promise<string> => {
  const content = (await decompress(await readFile(path))).toString('utf8')
  if (sha256(content) !== expectedSha256) throw new Error(`operations hash mismatch: ${subject}`)
  return content
}

export const readCampaign = async (directory: string): Promise<CampaignMetadata | undefined> => {
  const text = await readOptional(join(directory, 'campaign.json'))
  return text === undefined ? undefined : JSON.parse(text)
}

export const assertCampaignCode = async (directory: string, code: CodeIdentity, subject: string): Promise<void> => {
  const campaign = await readCampaign(directory)
  if (campaign === undefined) throw new Error('no campaign.json in the output directory')
  assertSameCode(campaign, code, 'campaign.json', subject)
}

/** The record is written last, so its presence means the run is saved in full. */
export const saveRun = async (directory: string, policy: Policy, entry: TrialEntry, identity: CodeIdentity, metrics: RunMetrics): Promise<void> => {
  const job = { policy, seed: entry.seed }
  await assertCampaignCode(directory, identity, `not saving ${policy} seed ${entry.seed}`)
  const operations = JSON.stringify(entry.observation.operations)
  const trial: TrialEntry = { ...entry, observation: { ...entry.observation, operations: [] } }
  await writeAtomically(operationsPath(directory, job), await compress(operations))
  const saved: RunRecord = {
    schemaVersion: 1, ...job, trial,
    outputSha256: sha256(JSON.stringify(trial)), operationsSha256: sha256(operations),
    code: codeOf(identity),
    ...metrics,
  }
  await writeAtomically(recordPath(directory, job), `${JSON.stringify(saved)}\n`)
}

export const readRun = async (directory: string, job: Job): Promise<RunRecord | undefined> => {
  const text = await readOptional(recordPath(directory, job))
  if (text === undefined) return undefined
  const value: RunRecord = JSON.parse(text)
  if (value.schemaVersion !== 1 || value.policy !== job.policy || value.seed !== job.seed || value.trial.seed !== job.seed || value.outputSha256 !== sha256(JSON.stringify(value.trial))) {
    throw new Error(`corrupt run record: ${job.policy} seed ${job.seed}`)
  }
  await assertCampaignCode(directory, value.code, `record of ${job.policy} seed ${job.seed} was measured with other code`)
  return value
}

export const readOperations = async (directory: string, saved: RunRecord): Promise<ReadonlyArray<OperationRecord>> =>
  JSON.parse(await readCompressed(operationsPath(directory, saved), saved.operationsSha256, `${saved.policy} seed ${saved.seed}`))

// One record at a time: a full campaign has more records than a process may hold open.
const inOrder = <A, B>(items: ReadonlyArray<A>, map: (item: A) => Promise<B>): Promise<B[]> =>
  items.reduce<Promise<B[]>>((previous, item) => previous.then(async (done) => {
    done.push(await map(item))
    return done
  }), Promise.resolve([]))

export const readPlaythroughPlan = async (directory: string): Promise<PlaythroughPlan> => {
  const text = await readOptional(join(directory, 'playthroughs.json'))
  if (text === undefined) throw new Error('no playthroughs.json in the playthrough directory')
  const plan: PlaythroughPlan = JSON.parse(text)
  if (plan.schemaVersion !== 1 || !Array.isArray(plan.seeds) || plan.seeds.length !== PLAYTHROUGH_COUNT || new Set(plan.seeds).size !== PLAYTHROUGH_COUNT || !plan.seeds.every((seed) => Number.isSafeInteger(seed) && seed >= 0)) {
    throw new Error(`playthroughs.json must have schemaVersion 1 and ${PLAYTHROUGH_COUNT} distinct seeds`)
  }
  return plan
}

export const createPlaythroughPlan = async (directory: string, plan: PlaythroughPlan): Promise<void> => {
  if (plan.seeds.length !== PLAYTHROUGH_COUNT || new Set(plan.seeds).size !== PLAYTHROUGH_COUNT || !plan.seeds.every((seed) => Number.isSafeInteger(seed) && seed >= 0)) throw new Error(`playthroughs.json requires ${PLAYTHROUGH_COUNT} distinct seeds`)
  if (!Number.isSafeInteger(plan.maxTicks) || plan.maxTicks < 1) throw new Error('invalid maxTicks')
  const timeoutMs = plan.environment['timeoutMs']
  if (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1)) throw new Error('invalid timeoutMs')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'playthroughs.json'), `${JSON.stringify(plan, null, 2)}\n`, { flag: 'wx' })
}

const parsePlaythrough = (text: string, seed: number): PlaythroughRecord => {
  try { return JSON.parse(text) } catch { throw new Error(`corrupt playthrough record: seed ${seed}: invalid JSON`) }
}

// Durations are left out, so measuring a seed again gives the same hash.
const playthroughSha256 = ({ trial, playthrough, branches }: PlaythroughResult): string =>
  sha256(JSON.stringify({ trial, playthrough, branches }, (key, value: unknown) => key === 'durationMs' ? undefined : value))

const readPlaythroughText = async (directory: string, seed: number): Promise<string | undefined> => {
  const path = playthroughPath(directory, seed)
  const text = await readOptional(path)
  if (text === undefined && await lstat(path).then(() => true, (error: unknown) => {
    if (record(error) && error['code'] === 'ENOENT') return false
    throw error
  })) throw new Error(`cannot read playthrough record: seed ${seed}`)
  return text
}

/** The record is written last, so its presence means the playthrough is saved in full. */
export const savePlaythrough = async (directory: string, result: PlaythroughResult, operations: PlaythroughOperations, identity: CodeIdentity, metrics: RunMetrics): Promise<void> => {
  const { seed } = result.trial
  const plan = await readPlaythroughPlan(directory)
  if (!plan.seeds.includes(seed)) throw new Error(`not saving playthrough seed ${seed}: it is not in playthroughs.json`)
  assertSameCode(plan.code, identity, 'playthroughs.json', `not saving playthrough seed ${seed}`)
  const content = JSON.stringify(operations)
  const { playthrough, branches } = result
  const saved: PlaythroughResult = { trial: { ...result.trial, operations: [] }, playthrough, branches }
  const existing = await readPlaythroughText(directory, seed)
  if (existing !== undefined) {
    const value = parsePlaythrough(existing, seed)
    const defect = playthroughDefect(value, seed)
    if (defect !== undefined) throw new Error(`corrupt playthrough record: seed ${seed}: ${defect}`)
    assertSameCode(plan.code, value.code, 'playthroughs.json', `playthrough seed ${seed} was measured with other code`)
    await readCompressed(playthroughOperationsPath(directory, seed), value.operationsSha256, `playthrough seed ${seed}`)
    if (value.outputSha256 !== playthroughSha256(saved)) throw new Error(`playthrough seed ${seed} already has a different result`)
  }
  await writeAtomically(playthroughOperationsPath(directory, seed), await compress(content))
  const value: PlaythroughRecord = {
    schemaVersion: 1, seed, ...saved,
    outputSha256: playthroughSha256(saved), operationsSha256: sha256(content),
    code: codeOf(identity),
    ...metrics,
  }
  await writeAtomically(playthroughPath(directory, seed), `${JSON.stringify(value)}\n`)
}

const playthroughDefect = (value: PlaythroughRecord, seed: number): string | undefined => {
  if (value.schemaVersion !== 1 || value.seed !== seed) return 'wrong schemaVersion or seed'
  if (!validTrial(value.trial) || value.trial.seed !== seed || value.trial.trialId !== `bot-${seed}`) return 'invalid trial'
  if (value.outputSha256 !== playthroughSha256(value)) return 'output hash mismatch'
  if (value.trial.complete !== (value.playthrough.outcome === 'Finished')) return 'complete does not match the outcome'
  if (value.trial.shelterOrigin !== value.playthrough.forkOrigin || value.trial.exposedOrigin !== value.playthrough.forkOrigin) return 'night branches do not start from the playthrough'
  return undefined
}

export const readPlaythrough = async (directory: string, seed: number, code: CodeIdentity): Promise<PlaythroughRecord | undefined> => {
  const text = await readPlaythroughText(directory, seed)
  if (text === undefined) return undefined
  const value = parsePlaythrough(text, seed)
  const defect = playthroughDefect(value, seed)
  if (defect !== undefined) throw new Error(`corrupt playthrough record: seed ${seed}: ${defect}`)
  assertSameCode(code, value.code, 'campaign.json', `playthrough seed ${seed} was measured with other code`)
  await readCompressed(playthroughOperationsPath(directory, seed), value.operationsSha256, `playthrough seed ${seed}`)
  return value
}

/** Reads the 20 planned playthroughs in plan order. Throws unless all are saved, intact and measured from `code`. */
export const readPlaythroughs = async (directory: string, code: CodeIdentity): Promise<ReadonlyArray<PlaythroughRecord>> => {
  const plan = await readPlaythroughPlan(directory)
  assertSameCode(code, plan.code, 'campaign.json', 'playthroughs.json was written for other code')
  const missing: number[] = []
  const loaded = await inOrder(plan.seeds, async (seed) => {
    const value = await readPlaythrough(directory, seed, code)
    if (value === undefined) {
      missing.push(seed)
      return []
    }
    return [value]
  })
  if (missing.length > 0) throw new Error(`${missing.length} playthroughs are not saved yet, first: seed ${missing[0]}`)
  return loaded.flat()
}

const campaignJobs = (start: number, end: number): ReadonlyArray<Job> => {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end) throw new RangeError('invalid seed range')
  return Array.from({ length: end - start }, (_, index) => policies.map((policy) => ({ policy, seed: start + index }))).flat()
}

const identityKeys: ReadonlyArray<keyof CampaignIdentity> = ['start', 'end', ...codeKeys]

/** Creates the campaign directory, or checks that a resumed one measures the same code and range. */
export const openCampaign = async (directory: string, metadata: CampaignMetadata): Promise<void> => {
  const existing = await readCampaign(directory)
  if (existing === undefined) return writeAtomically(join(directory, 'campaign.json'), `${JSON.stringify(metadata, null, 2)}\n`)
  const changed = differences(identityKeys, existing, metadata)
  if (changed.length > 0) throw new Error(`cannot resume: ${changed.join(', ')} differ from the saved campaign`)
}

export type CampaignOutcome = Readonly<{
  total: number
  alreadySaved: number
  saved: number
  crashed: ReadonlyArray<Job>
  interrupted: boolean
}>

/**
 * Runs every job that has no saved record, at most `jobs` at a time.
 * `execute` must save the record itself. A run that ends without one is not a result:
 * it is logged to `crashes.jsonl` and measured again by the next session.
 */
export const runCampaign = async (
  directory: string,
  range: Readonly<{ start: number; end: number }>,
  jobs: number,
  execute: (job: Job, signal: AbortSignal) => Promise<void>,
  signal: AbortSignal,
): Promise<CampaignOutcome> => {
  if (!Number.isSafeInteger(jobs) || jobs < 1) throw new RangeError('jobs must be a positive integer')
  const all = campaignJobs(range.start, range.end)
  const unsaved = await inOrder(all, async (job) => await readRun(directory, job) === undefined ? [job] : [])
  const pending = unsaved.flat()
  const crashed: Job[] = []
  let saved = 0
  let next = 0
  const worker = async (): Promise<void> => {
    const job = pending[next++]
    if (job === undefined || signal.aborted) return
    let failure = 'run ended without a saved record'
    try {
      await execute(job, signal)
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    }
    if (await readRun(directory, job) !== undefined) {
      saved += 1
    } else if (!signal.aborted) {
      crashed.push(job)
      await appendFile(join(directory, 'crashes.jsonl'), `${JSON.stringify({ ...job, failure, at: new Date().toISOString() })}\n`)
    }
    return worker()
  }
  const settled = await Promise.allSettled(Array.from({ length: Math.min(jobs, pending.length) }, () => worker().catch((error: unknown) => {
    next = pending.length
    throw error
  })))
  for (const result of settled) if (result.status === 'rejected') throw result.reason
  return { total: all.length, alreadySaved: all.length - pending.length, saved, crashed, interrupted: signal.aborted }
}

const distribution = (values: ReadonlyArray<number>): Readonly<{ median: number | null; p90: number | null; max: number }> => {
  const summary = summarizeGoal(values.map((value) => ({ status: 'measured', value })), { kind: 'max', threshold: 0 })
  if (!summary.ok) throw new Error(`summary failed: ${summary.error.kind}`)
  return { median: summary.value.median, p90: summary.value.p90, max: values.reduce((a, b) => Math.max(a, b), 0) }
}

type RunSummary = Omit<RunRecord, 'trial'> & Readonly<{ status: TrialEntry['status']; failureReason?: string }>

/**
 * Writes `summary.json` and `status-v1.json` from a campaign with every run saved.
 * Without `playthroughDirectory` there are no playthroughs, and no goal can pass.
 */
export const aggregateCampaign = async (directory: string, runId: number, aggregatorCommit: string, playthroughDirectory?: string): Promise<Readonly<{ outputDigest: string }>> => {
  if (!Number.isSafeInteger(runId) || runId < 1) throw new RangeError('run id must be a positive integer')
  const campaign = await readCampaign(directory)
  if (campaign === undefined) throw new Error('no campaign.json in the output directory')
  const { start, end, commit, version } = campaign
  const entries: Record<Policy, TrialEntry[]> = { shelter: [], exposed: [] }
  const runs: RunSummary[] = []
  const missing: Job[] = []
  const loaded = await inOrder(campaignJobs(start, end), async (job) => {
    const saved = await readRun(directory, job)
    if (saved !== undefined) await readOperations(directory, saved)
    return { job, saved }
  })
  for (const { job, saved } of loaded) {
    if (saved === undefined) {
      missing.push(job)
      continue
    }
    const { trial, ...run } = saved
    const night = trial.observation.nightEndTick
    entries[job.policy].push(trial)
    runs.push({ ...run, status: trial.status, ...(trial.status !== 'measured' && night.status !== 'observed' ? { failureReason: night.reason } : {}) })
  }
  const first = missing[0]
  if (first !== undefined) throw new Error(`${missing.length} runs are not saved yet, first: ${first.policy} seed ${first.seed}`)

  const shards: ReadonlyArray<PolicyShard> = policies.map((policy) => ({ schemaVersion: 1, policy, start, end, complete: true, trials: entries[policy] }))
  const playthroughs = playthroughDirectory === undefined ? [] : await readPlaythroughs(playthroughDirectory, campaign)
  const aggregation = aggregatePolicyShards(start, end, shards, playthroughs.map(({ trial }) => trial))
  if (!aggregation.ok) throw new Error(aggregation.error)

  const outputDigest = sha256([
    ...runs.map((run) => `${run.policy} ${run.seed} ${run.outputSha256} ${run.operationsSha256}\n`),
    ...playthroughs.map((run) => `playthrough ${run.seed} ${run.outputSha256} ${run.operationsSha256}\n`),
  ].join(''))
  const measured: ReadonlyArray<RunMetrics> = [...runs, ...playthroughs]
  const startedAt = measured.map((run) => run.startedAt).reduce((a, b) => a < b ? a : b)
  const finishedAt = measured.map((run) => run.finishedAt).reduce((a, b) => a > b ? a : b)
  const summary = {
    schemaVersion: 1,
    campaign,
    aggregatorCommit,
    startedAt,
    finishedAt,
    outputDigest,
    results: aggregation.results,
    durationMs: distribution(runs.map((run) => run.durationMs)),
    maxRssBytes: distribution(runs.map((run) => run.maxRssBytes)),
    runs,
    playthroughs,
  }
  const status = progressionStatus(aggregation.results, { runId, commit, version, startedAt, finishedAt, evidencePath: 'summary.json' })
  await writeAtomically(join(directory, 'summary.json'), `${JSON.stringify(summary)}\n`)
  await writeAtomically(join(directory, 'status-v1.json'), `${JSON.stringify(status, null, 2)}\n`)
  return { outputDigest }
}
