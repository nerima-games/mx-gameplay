import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import { aggregatePolicyShards, type PolicyShard } from './shards.js'
import { progressionStatus } from './progression-status.js'
import { summarizeGoal } from './statistics.js'
import type { OperationRecord } from './progression.js'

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

const policies: ReadonlyArray<Policy> = ['shelter', 'exposed']
const compress = promisify(gzip)
const decompress = promisify(gunzip)
const sha256 = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex')
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const recordPath = (directory: string, { policy, seed }: Job): string => join(directory, 'seeds', policy, `${seed}.json`)
const operationsPath = (directory: string, { policy, seed }: Job): string => join(directory, 'seeds', policy, `${seed}.operations.json.gz`)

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

export const readCampaign = async (directory: string): Promise<CampaignMetadata | undefined> => {
  const text = await readOptional(join(directory, 'campaign.json'))
  return text === undefined ? undefined : JSON.parse(text)
}

export const assertCampaignCode = async (directory: string, code: CodeIdentity, subject: string): Promise<void> => {
  const campaign = await readCampaign(directory)
  if (campaign === undefined) throw new Error('no campaign.json in the output directory')
  const changed = differences(codeKeys, campaign, code)
  if (changed.length > 0) throw new Error(`${subject}: ${changed.join(', ')} differ from campaign.json`)
}

/** The record is written last, so its presence means the run is saved in full. */
export const saveRun = async (directory: string, policy: Policy, entry: TrialEntry, identity: CodeIdentity, metrics: RunMetrics): Promise<void> => {
  const job = { policy, seed: entry.seed }
  await assertCampaignCode(directory, identity, `not saving ${policy} seed ${entry.seed}`)
  // Callers may pass a wider object; only the identity belongs in the record.
  const { commit, version, lockfileSha256, dependencies, nodeVersion, platform, arch, cpus } = identity
  const code: CodeIdentity = { commit, version, lockfileSha256, dependencies, nodeVersion, platform, arch, cpus }
  const operations = JSON.stringify(entry.observation.operations)
  const trial: TrialEntry = { ...entry, observation: { ...entry.observation, operations: [] } }
  await writeAtomically(operationsPath(directory, job), await compress(operations))
  const saved: RunRecord = {
    schemaVersion: 1, ...job, trial,
    outputSha256: sha256(JSON.stringify(trial)), operationsSha256: sha256(operations),
    code,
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

export const readOperations = async (directory: string, saved: RunRecord): Promise<ReadonlyArray<OperationRecord>> => {
  const operations = (await decompress(await readFile(operationsPath(directory, saved)))).toString('utf8')
  if (sha256(operations) !== saved.operationsSha256) throw new Error(`operations hash mismatch: ${saved.policy} seed ${saved.seed}`)
  return JSON.parse(operations)
}

// One record at a time: a full campaign has more records than a process may hold open.
const inOrder = <A, B>(items: ReadonlyArray<A>, map: (item: A) => Promise<B>): Promise<B[]> =>
  items.reduce<Promise<B[]>>((previous, item) => previous.then(async (done) => {
    done.push(await map(item))
    return done
  }), Promise.resolve([]))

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

/** Writes `summary.json` and `status-v1.json` from a campaign with every run saved. */
export const aggregateCampaign = async (directory: string, runId: number, aggregatorCommit: string): Promise<Readonly<{ outputDigest: string }>> => {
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
  // The 20 playthroughs are not produced yet, so goals that need them stay unmeasurable.
  const aggregation = aggregatePolicyShards(start, end, shards, [])
  if (!aggregation.ok) throw new Error(aggregation.error)

  const outputDigest = sha256(runs.map((run) => `${run.policy} ${run.seed} ${run.outputSha256} ${run.operationsSha256}\n`).join(''))
  const startedAt = runs.map((run) => run.startedAt).reduce((a, b) => a < b ? a : b)
  const finishedAt = runs.map((run) => run.finishedAt).reduce((a, b) => a > b ? a : b)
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
  }
  const status = progressionStatus(aggregation.results, { runId, commit, version, startedAt, finishedAt, evidencePath: 'summary.json' })
  await writeAtomically(join(directory, 'summary.json'), `${JSON.stringify(summary)}\n`)
  await writeAtomically(join(directory, 'status-v1.json'), `${JSON.stringify(status, null, 2)}\n`)
  return { outputDigest }
}
