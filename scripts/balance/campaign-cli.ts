import { fork, type ChildProcess } from 'node:child_process'
import { loadavg, release, totalmem } from 'node:os'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { Effect } from 'effect'
import { aggregateCampaign, assertCampaignCode, openCampaign, runCampaign, saveRun, type Job, type Policy } from './campaign.js'
import { readCodeIdentity, readCommit } from './code-identity.js'
import { measurePolicySeed, type SeedRunner } from './policy-run.js'

const usage = `Usage:
  g3.ts run --out <directory> --seed-start <n> --seeds <n> [--jobs <n>]   (jobs defaults to CPUSLOT_N; rerun to resume)
  g3.ts aggregate --out <directory> --run-id <mx-gameplay CI run id of the measured commit> [--bots-out <directory of the 20 playthroughs>]
A saved timeout or failed run is a result and is never measured again; use a new --out to measure again.`

const integer = (name: string, value: string | undefined): number => {
  if (value === undefined || !/^(0|[1-9][0-9]*)$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(`${name} must be a nonnegative integer`)
  return Number(value)
}

const required = (name: string, value: string | undefined): string => {
  if (value === undefined) throw new Error(`missing ${name}`)
  return value
}

const measure = async (root: string, out: string, { policy, seed }: Job, jobs: number, seedRunner: SeedRunner): Promise<void> => {
  const code = await readCodeIdentity(root)
  // saveRun checks again; this one avoids measuring a run that would be refused.
  await assertCampaignCode(out, code, `not measuring ${policy} seed ${seed}`)
  const startedAt = new Date().toISOString()
  const loadStart = loadavg()
  const started = performance.now()
  const entry = await measurePolicySeed(seed, policy, Effect.runPromise, seedRunner)
  await saveRun(out, policy, entry, code, {
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - started),
    // The process peak includes previous runs handled by this worker. Node reports KiB.
    maxRssBytes: process.resourceUsage().maxRSS * 1024,
    loadAverage: { start: loadStart, end: loadavg() },
    jobs,
  })
}

export const workerPool = (script: string, out: string, jobs: number): Readonly<{
  execute: (job: Job, signal: AbortSignal) => Promise<void>
  close: () => void
}> => {
  const idle: ChildProcess[] = []
  const children = new Set<ChildProcess>()
  const completed = new WeakMap<ChildProcess, number>()
  const start = (): ChildProcess => {
    const child = fork(script, ['worker', '--out', out, '--jobs', String(jobs)], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
    children.add(child)
    child.once('close', () => {
      children.delete(child)
      const index = idle.indexOf(child)
      if (index >= 0) idle.splice(index, 1)
    })
    return child
  }
  const execute = (job: Job, signal: AbortSignal): Promise<void> => new Promise((done, fail) => {
    const child = idle.pop() ?? start()
    let failure: Error | undefined
    const cleanup = (): void => { child.off('message', message); child.off('close', close); child.off('error', error); signal.removeEventListener('abort', abort) }
    const error = (cause: Error): void => { failure = cause; child.kill() }
    const close = (code: number | null, killedBy: NodeJS.Signals | null): void => {
      cleanup(); children.delete(child)
      fail(failure ?? new Error(`seed worker ended with ${killedBy ?? `exit code ${code}`}`))
    }
    const abort = (): void => error(new Error('campaign interrupted'))
    const message = (value: unknown): void => {
      if (value !== 'done') return error(new Error('seed worker failed'))
      cleanup()
      const count = (completed.get(child) ?? 0) + 1
      completed.set(child, count)
      if (count === 40) {
        child.once('close', () => done())
        child.kill()
      } else {
        idle.push(child)
        done()
      }
    }
    child.once('message', message); child.once('close', close); child.once('error', error)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    else child.send(job, (cause) => { if (cause) error(cause) })
  })
  return { execute, close: (): void => { for (const child of children) child.kill() } }
}

const policyOf = (value: string | undefined): Policy => {
  if (value !== 'shelter' && value !== 'exposed') throw new Error('--policy must be shelter or exposed')
  return value
}

const run = async (script: string, root: string, argv: ReadonlyArray<string>, seedRunner: SeedRunner): Promise<number> => {
  const { positionals, values } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      out: { type: 'string' }, 'seed-start': { type: 'string' }, seeds: { type: 'string' }, jobs: { type: 'string' },
      'run-id': { type: 'string' }, 'bots-out': { type: 'string' }, policy: { type: 'string' }, seed: { type: 'string' },
    },
  })
  const out = resolve(required('--out', values.out))
  if (positionals[0] === 'worker') {
    const jobs = integer('--jobs', values.jobs)
    if (process.send === undefined) throw new Error('worker requires an IPC channel')
    process.on('message', (value: unknown) => {
      if (typeof value !== 'object' || value === null || !('policy' in value) || !('seed' in value)) throw new Error('invalid worker job')
      const job = value as { policy: string; seed: number }
      void measure(root, out, { policy: policyOf(job.policy), seed: integer('--seed', String(job.seed)) }, jobs, seedRunner)
        .then(() => process.send?.('done'), (error: unknown) => {
          process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`, () => process.exit(1))
        })
    })
    return 0
  }
  if (positionals[0] === 'seed') {
    await measure(root, out, { policy: policyOf(values.policy), seed: integer('--seed', values.seed) }, integer('--jobs', values.jobs), seedRunner)
    return 0
  }
  if (positionals[0] === 'aggregate') {
    const { outputDigest } = await aggregateCampaign(out, integer('--run-id', values['run-id']), await readCommit(root), values['bots-out'] === undefined ? undefined : resolve(values['bots-out']))
    process.stdout.write(`outputDigest ${outputDigest}\n`)
    return 0
  }
  if (positionals[0] !== 'run') throw new Error('expected a command: run or aggregate')

  const start = integer('--seed-start', values['seed-start'])
  const end = start + integer('--seeds', values.seeds)
  const jobs = integer('--jobs (or CPUSLOT_N)', values.jobs ?? process.env['CPUSLOT_N'])
  await openCampaign(out, {
    ...await readCodeIdentity(root),
    start,
    end,
    schemaVersion: 1,
    executor: 'manual local measurement',
    command: `tsx apps/balance-simulation/g3.ts run --seed-start ${start} --seeds ${end - start}`,
    environment: { release: release(), totalMemoryBytes: totalmem() },
    createdAt: new Date().toISOString(),
  })
  const controller = new AbortController()
  const abort = (): void => controller.abort()
  process.once('SIGINT', abort)
  process.once('SIGTERM', abort)
  const pool = workerPool(script, out, jobs)
  let outcome: Awaited<ReturnType<typeof runCampaign>>
  try {
    outcome = await runCampaign(out, { start, end }, jobs, pool.execute, controller.signal)
  } finally {
    pool.close()
    process.off('SIGINT', abort)
    process.off('SIGTERM', abort)
  }
  process.stdout.write(`${JSON.stringify(outcome)}\n`)
  if (outcome.interrupted) return 130
  return outcome.crashed.length === 0 ? 0 : 1
}

export const runCampaignCli = async (script: string, root: string, argv: ReadonlyArray<string>, seedRunner: SeedRunner): Promise<number> => {
  try {
    return await run(script, root, argv, seedRunner)
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${usage}\n`)
    return 2
  }
}
