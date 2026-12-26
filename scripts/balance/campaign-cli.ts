import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { arch, availableParallelism, loadavg, platform, release, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { Effect } from 'effect'
import { aggregateCampaign, assertCampaignCode, openCampaign, runCampaign, saveRun, type CodeIdentity, type Job, type Policy } from './campaign.js'
import { measurePolicySeed, type SeedRunner } from './policy-run.js'

const usage = `Usage:
  g3.ts run --out <directory> --seed-start <n> --seeds <n> [--jobs <n>]   (jobs defaults to CPUSLOT_N; rerun to resume)
  g3.ts aggregate --out <directory> --run-id <mx-gameplay CI run id of the measured commit> [--bots-out <directory of the 20 playthroughs>]
A saved timeout or failed run is a result and is never measured again; use a new --out to measure again.`

const exec = promisify(execFile)

const integer = (name: string, value: string | undefined): number => {
  if (value === undefined || !/^(0|[1-9][0-9]*)$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(`${name} must be a nonnegative integer`)
  return Number(value)
}

const required = (name: string, value: string | undefined): string => {
  if (value === undefined) throw new Error(`missing ${name}`)
  return value
}

const readJson = async (path: string): Promise<{ version: string; dependencies?: Record<string, string> }> => JSON.parse(await readFile(path, 'utf8'))

const readCommit = async (root: string): Promise<string> => {
  const git = async (...args: ReadonlyArray<string>): Promise<string> => (await exec('git', ['-C', root, ...args])).stdout.trim()
  // A jj workspace inside a bare repository has no work tree of its own; this fails there.
  if (await realpath(await git('rev-parse', '--show-toplevel')) !== await realpath(root)) throw new Error('run from a git checkout of the measured commit')
  if (await git('status', '--porcelain', '--untracked-files=no') !== '') throw new Error('the checkout has uncommitted changes')
  return git('rev-parse', 'HEAD')
}

const readCodeIdentity = async (root: string): Promise<CodeIdentity> => {
  const commit = await readCommit(root)
  const manifest = await readJson(join(root, 'package.json'))
  const dependencies = Object.fromEntries(await Promise.all(Object.keys(manifest.dependencies ?? {}).sort().map(
    async (name) => [name, (await readJson(join(root, 'node_modules', name, 'package.json'))).version] as const,
  )))
  return {
    commit, dependencies,
    version: manifest.version,
    lockfileSha256: createHash('sha256').update(await readFile(join(root, 'pnpm-lock.yaml'))).digest('hex'),
    nodeVersion: process.version,
    platform: platform(),
    arch: arch(),
    cpus: availableParallelism(),
  }
}

const measure = async (root: string, out: string, { policy, seed }: Job, jobs: number, seedRunner: SeedRunner): Promise<void> => {
  // Read right after this process loaded the sources, so it describes the code that measures.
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
    // One process per run, so the process peak is the run's peak. Node reports KiB.
    maxRssBytes: process.resourceUsage().maxRSS * 1024,
    loadAverage: { start: loadStart, end: loadavg() },
    jobs,
  })
}

const spawnSeed = (script: string, out: string, jobs: number) => (job: Job, signal: AbortSignal): Promise<void> => new Promise((done, fail) => {
  const args = [...process.execArgv, script, 'seed', '--out', out, '--policy', job.policy, '--seed', String(job.seed), '--jobs', String(jobs)]
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'inherit', 'inherit'], signal })
  child.once('error', fail)
  child.once('exit', (code, killedBy) => code === 0 ? done() : fail(new Error(`seed process ended with ${killedBy ?? `exit code ${code}`}`)))
})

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
  const outcome = await runCampaign(out, { start, end }, jobs, spawnSeed(script, out, jobs), controller.signal)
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
