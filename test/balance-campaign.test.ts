import { fork, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { arch, availableParallelism, platform, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { aggregateCampaign, openCampaign, readOperations, readRun, runCampaign, saveRun, type CampaignMetadata, type Job, type RunMetrics, type TrialEntry } from '../scripts/balance/campaign.js'
import { workerPool } from '../scripts/balance/campaign-cli.js'

const metadata: CampaignMetadata = {
  schemaVersion: 1, start: 5, end: 9, commit: 'a'.repeat(40), version: '1.0.0', lockfileSha256: 'b', dependencies: { effect: '4.0.5' }, nodeVersion: 'v24.0.0', platform: 'linux', arch: 'x64', cpus: 4,
  executor: 'test', command: 'test', environment: {}, createdAt: '2026-01-01T00:00:00.000Z',
}
const entry = ({ policy, seed }: Job): TrialEntry => {
  const observed = { status: 'observed' as const, value: seed }
  const missing = { status: 'unmeasurable' as const, reason: 'not implemented' }
  return {
    seed, status: 'measured',
    observation: {
      seed, trialId: `seed-${seed}`, complete: true,
      goals: { 'first-log': observed, 'wooden-pickaxe': observed, 'stone-tools': missing, 'first-cooked-food': missing, 'first-night': observed, 'first-iron': missing, bed: missing },
      nightEndTick: observed, damageBeforeDusk: { status: 'observed', value: 0 },
      shelterDeath: missing, exposedDeath: { status: 'observed', value: false },
      shelterOrigin: 'initial', exposedOrigin: 'initial',
      operations: [{ tick: seed, intent: 'wait', result: policy, position: { x: 0.1, y: 64, z: -0.5 }, health: 20 }],
    },
  }
}
let clock = 0
const metrics = (): RunMetrics => {
  clock += 1
  const at = new Date(Date.UTC(2026, 0, 1) + clock * 1000).toISOString()
  return { startedAt: at, finishedAt: at, durationMs: clock, maxRssBytes: clock * 1024, loadAverage: { start: [1], end: [1] }, jobs: 2 }
}
const signal = new AbortController().signal
const recordFile = async (directory: string, { policy, seed }: Job): Promise<string> => {
  await mkdir(join(directory, 'seeds', policy), { recursive: true })
  return join(directory, 'seeds', policy, `${seed}.json`)
}

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'g3-campaign-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const campaign = async (name: string): Promise<string> => {
  const directory = join(root, name)
  await openCampaign(directory, metadata)
  return directory
}
const saving = (directory: string, seen: string[] = []) => async (job: Job): Promise<void> => {
  seen.push(`${job.policy} ${job.seed}`)
  await saveRun(directory, job.policy, entry(job), metadata, metrics())
}
const checks = async (directory: string): Promise<unknown> => {
  const status: { checks: ReadonlyArray<{ id: string; verdict: string; reason: string }> } = JSON.parse(await readFile(join(directory, 'status-v1.json'), 'utf8'))
  return status.checks.map(({ id, verdict, reason }) => ({ id, verdict, reason }))
}

it('resumes an interrupted campaign to the same result as an uninterrupted one', async () => {
  const straight = await campaign('straight')
  await runCampaign(straight, metadata, 2, saving(straight), signal)

  const resumed = await campaign('resumed')
  const controller = new AbortController()
  const first: string[] = []
  const interrupted = await runCampaign(resumed, metadata, 1, async (job) => {
    if (first.length === 3) {
      controller.abort()
      throw new Error('killed')
    }
    await saving(resumed, first)(job)
  }, controller.signal)
  expect(interrupted).toEqual({ total: 8, alreadySaved: 0, saved: 3, crashed: [], interrupted: true })
  await expect(aggregateCampaign(resumed, 1, 'd')).rejects.toThrow('5 runs are not saved yet')

  await openCampaign(resumed, metadata)
  const second: string[] = []
  const completed = await runCampaign(resumed, metadata, 2, saving(resumed, second), signal)
  expect(completed).toEqual({ total: 8, alreadySaved: 3, saved: 5, crashed: [], interrupted: false })
  expect(new Set([...first, ...second]).size).toBe(8)
  expect(first.length + second.length).toBe(8)

  expect(await aggregateCampaign(resumed, 1, 'd')).toEqual(await aggregateCampaign(straight, 1, 'd'))
  expect(await checks(resumed)).toEqual(await checks(straight))
})

it('leaves a crashed run unsaved and measures it in the next session', async () => {
  const directory = await campaign('crash')
  const first = await runCampaign(directory, metadata, 2, async (job) => {
    if (job.policy === 'exposed' && job.seed === 6) throw new Error('out of memory')
    await saving(directory)(job)
  }, signal)
  expect(first).toMatchObject({ saved: 7, crashed: [{ policy: 'exposed', seed: 6 }] })
  expect(await readFile(join(directory, 'crashes.jsonl'), 'utf8')).toContain('out of memory')
  const second: string[] = []
  await runCampaign(directory, metadata, 2, saving(directory, second), signal)
  expect(second).toEqual(['exposed 6'])
})

it('stores operations compressed outside the record and detects a changed file', async () => {
  const directory = await campaign('operations')
  const job = { policy: 'shelter' as const, seed: 5 }
  await saveRun(directory, job.policy, entry(job), metadata, metrics())
  const saved = await readRun(directory, job)
  if (saved === undefined) throw new Error('not saved')
  expect(saved.trial.observation.operations).toEqual([])
  expect(await readOperations(directory, saved)).toEqual(entry(job).observation.operations)
  await expect(readOperations(directory, { ...saved, operationsSha256: 'other' })).rejects.toThrow('hash mismatch')
  await writeFile(join(directory, 'seeds', 'shelter', '5.json'), JSON.stringify({ ...saved, outputSha256: 'other' }))
  await expect(readRun(directory, job)).rejects.toThrow('corrupt run record')
})

it('refuses to resume with another commit or range', async () => {
  const directory = await campaign('identity')
  await expect(openCampaign(directory, { ...metadata, commit: 'c'.repeat(40), end: 10 })).rejects.toThrow('end, commit differ')
})

const otherCommit = { ...metadata, commit: 'c'.repeat(40) }

it('does not save a run measured from other code than the campaign', async () => {
  const directory = await campaign('changed-checkout')
  const job = { policy: 'shelter' as const, seed: 5 }
  await expect(saveRun(directory, job.policy, entry(job), otherCommit, metrics())).rejects.toThrow('commit differ')
  expect(await readRun(directory, job)).toBeUndefined()
})

it('rejects saved records of other code after campaign.json is replaced', async () => {
  const directory = await campaign('replaced')
  await runCampaign(directory, metadata, 2, saving(directory), signal)
  await rm(join(directory, 'campaign.json'))
  await openCampaign(directory, otherCommit)
  await expect(runCampaign(directory, otherCommit, 2, saving(directory), signal)).rejects.toThrow('commit differ')
  await expect(aggregateCampaign(directory, 1, 'd')).rejects.toThrow('commit differ')
})

it('starts no further runs once the campaign itself fails', async () => {
  const directory = await campaign('broken')
  const started: number[] = []
  const running = runCampaign(directory, metadata, 2, async (job) => {
    started.push(job.seed)
    // A record that cannot be trusted makes the coordinator throw.
    if (started.length === 1) await writeFile(await recordFile(directory, job), '{')
    else await new Promise((resolve) => { setTimeout(resolve, 20) })
  }, signal)
  await expect(running).rejects.toThrow(SyntaxError)
  // Long enough for a worker that was not stopped to take the remaining jobs.
  await new Promise((resolve) => { setTimeout(resolve, 500) })
  expect(started).toHaveLength(2)
})

it('reuses a worker and replaces it after a crash', async () => {
  const script = join(root, 'worker.cjs')
  const log = join(root, 'workers')
  await writeFile(script, `const fs = require('node:fs');
process.on('message', job => {
  fs.appendFileSync(process.argv[4], process.pid + ':' + job.seed + '\\n');
  if (job.seed === 7) process.exit(1);
  if (job.seed === 9) return;
  process.send('done');
});`)
  const pool = workerPool(script, log, 1)
  try {
    await pool.execute({ policy: 'shelter', seed: 5 }, signal)
    await pool.execute({ policy: 'exposed', seed: 6 }, signal)
    await expect(pool.execute({ policy: 'shelter', seed: 7 }, signal)).rejects.toThrow('seed worker ended')
    await pool.execute({ policy: 'shelter', seed: 7 + 1 }, signal)
    const rows = (await readFile(log, 'utf8')).trim().split('\n').map((row) => row.split(':'))
    expect(rows.map((row) => row[1])).toEqual(['5', '6', '7', '8'])
    expect(rows[0]?.[0]).toBe(rows[1]?.[0])
    expect(rows[1]?.[0]).toBe(rows[2]?.[0])
    expect(rows[3]?.[0]).not.toBe(rows[2]?.[0])
    const controller = new AbortController()
    const interrupted = pool.execute({ policy: 'exposed', seed: 9 }, controller.signal)
    controller.abort()
    await expect(interrupted).rejects.toThrow('campaign interrupted')
    await Array.from({ length: 41 }, (_, index) => index + 10).reduce<Promise<void>>(
      (previous, seed) => previous.then(() => pool.execute({ policy: 'shelter', seed }, signal)), Promise.resolve(),
    )
    const later = (await readFile(log, 'utf8')).trim().split('\n').slice(-41).map((row) => row.split(':')[0])
    expect(new Set(later.slice(0, 40)).size).toBe(1)
    expect(later[40]).not.toBe(later[39])
  } finally {
    pool.close()
  }
})

it('matches isolated seed processes through the real worker branch and reports worker errors', async () => {
  const project = join(root, 'project')
  const bin = join(root, 'bin')
  const script = join(root, 'entry.mjs')
  await mkdir(project)
  await mkdir(bin)
  await writeFile(join(project, 'package.json'), JSON.stringify({ version: '1.0.0', dependencies: {} }))
  await writeFile(join(project, 'pnpm-lock.yaml'), 'lock')
  await writeFile(join(bin, 'git'), `#!/bin/sh\ncase "$4" in\n  --show-toplevel) printf '%s\\n' "$G3_TEST_ROOT" ;;\n  HEAD) printf '%s\\n' '${'a'.repeat(40)}' ;;\nesac\n`)
  await chmod(join(bin, 'git'), 0o755)
  const cli = new URL('../scripts/balance/campaign-cli.ts', import.meta.url).href
  const loader = import.meta.resolve('tsx/esm/api')
  const effect = import.meta.resolve('effect')
  await writeFile(script, `import { register } from ${JSON.stringify(loader)};
register();
const { runCampaignCli } = await import(${JSON.stringify(cli)});
const { Effect } = await import(${JSON.stringify(effect)});
const template = ${JSON.stringify(entry({ seed: 5, policy: 'shelter' }))};
const runner = (seed, policy) => {
  const result = structuredClone(template);
  result.seed = seed;
  result.observation.seed = seed;
  result.observation.trialId = 'seed-' + seed;
  result.observation.operations[0].tick = seed;
  result.observation.operations[0].result = policy;
  return Effect.succeed(result);
};
runCampaignCli(${JSON.stringify(script)}, ${JSON.stringify(project)}, process.argv.slice(2), runner).then(code => { process.exitCode = code; });`)
  const identity: CampaignMetadata = {
    ...metadata, dependencies: {}, lockfileSha256: createHash('sha256').update('lock').digest('hex'),
    nodeVersion: process.version, platform: platform(), arch: arch(), cpus: availableParallelism(),
  }
  const isolated = join(root, 'isolated')
  const reused = join(root, 'reused')
  await openCampaign(isolated, identity)
  await openCampaign(reused, identity)
  const previousPath = process.env['PATH']
  const previousRoot = process.env['G3_TEST_ROOT']
  process.env['PATH'] = `${bin}${delimiter}${previousPath ?? ''}`
  process.env['G3_TEST_ROOT'] = project
  const pool = workerPool(script, reused, 1)
  try {
    const jobs: Job[] = [{ seed: 5, policy: 'shelter' }, { seed: 5, policy: 'exposed' }]
    await Promise.all(jobs.map(async (job) => {
      const child = spawn(process.execPath, [script, 'seed', '--out', isolated, '--jobs', '1', '--seed', String(job.seed), '--policy', job.policy], { stdio: 'ignore' })
      const [code] = await once(child, 'exit')
      expect(code).toBe(0)
    }))
    await [...jobs].reverse().reduce<Promise<void>>((previous, job) => previous.then(() => pool.execute(job, signal)), Promise.resolve())
    const hashes = await Promise.all(jobs.map(async (job) => {
      const single = await readRun(isolated, job)
      const shared = await readRun(reused, job)
      expect(shared?.outputSha256).toBe(single?.outputSha256)
      expect(shared?.operationsSha256).toBe(single?.operationsSha256)
      expect(single).toBeDefined()
      return single?.operationsSha256
    }))
    expect(new Set(hashes).size).toBe(jobs.length)
    const failed = fork(script, ['worker', '--out', join(root, 'missing'), '--jobs', '1'], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
    let stderr = ''
    failed.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    failed.send({ seed: 5, policy: 'shelter' })
    const [code] = await once(failed, 'close')
    expect(code).toBe(1)
    expect(stderr).toContain('no campaign.json in the output directory')
  } finally {
    pool.close()
    if (previousPath === undefined) delete process.env['PATH']
    else process.env['PATH'] = previousPath
    if (previousRoot === undefined) delete process.env['G3_TEST_ROOT']
    else process.env['G3_TEST_ROOT'] = previousRoot
  }
})
