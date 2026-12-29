import { fork } from 'node:child_process'
import { appendFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { Effect } from 'effect'
import { assertSameCode, createPlaythroughPlan, readPlaythrough, readPlaythroughPlan, type CodeIdentity } from '../../../scripts/balance/campaign.js'
import { readCodeIdentity } from '../../../scripts/balance/code-identity.js'
import { runPlaythrough } from '../playthrough.js'

export const parsePlaythroughArgs = (args: string[]): Readonly<{ directory: string; seed: number; maxTicks: number }> => {
  const { values } = parseArgs({ args, options: { out: { type: 'string' }, seed: { type: 'string' }, 'max-ticks': { type: 'string' } } })
  const integer = (value: string | undefined, name: string, minimum: number): number => {
    if (value === undefined || !/^(0|[1-9][0-9]*)$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < minimum) throw new Error(`invalid --${name}`)
    return Number(value)
  }
  if (values.out === undefined) throw new Error('missing --out')
  const directory = resolve(values.out)
  const seed = integer(values.seed, 'seed', 0)
  const maxTicks = integer(values['max-ticks'], 'max-ticks', 1)
  return { directory, seed, maxTicks }
}

export const supervisePlaythrough = async (script: string, directory: string, seed: number, code: CodeIdentity): Promise<void> => {
  if (await readPlaythrough(directory, seed, code) !== undefined) return
  const child = fork(script, ['worker'], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
  const interrupt = (): void => { child.kill('SIGINT') }
  const terminate = (): void => { child.kill('SIGTERM') }
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', terminate)
  let failure: string | undefined
  try {
    failure = await new Promise<string | undefined>((done) => {
      let error: string | undefined
      child.once('error', (cause) => { error = cause.message })
      child.once('close', (exitCode, signal) => { done(error ?? (exitCode === 0 ? undefined : `worker ended with ${signal ?? `exit code ${exitCode}`}`)) })
      child.send({ directory, seed }, (cause) => { if (cause) { error = cause.message; child.kill() } })
    })
  } finally {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', terminate)
  }
  if (await readPlaythrough(directory, seed, code) !== undefined) return
  const reason = failure ?? 'worker ended without a saved record'
  await appendFile(join(directory, 'crashes.jsonl'), `${JSON.stringify({ seed, failure: reason, at: new Date().toISOString() })}\n`)
  throw new Error(reason)
}

const worker = (): void => {
  if (process.send === undefined) throw new Error('worker requires an IPC channel')
  let completed = false
  process.once('disconnect', () => { if (!completed) process.exit(1) })
  process.once('message', (value: unknown) => {
    if (typeof value !== 'object' || value === null || !('directory' in value) || typeof value.directory !== 'string' || !('seed' in value) || typeof value.seed !== 'number' || !Number.isSafeInteger(value.seed) || value.seed < 0) throw new Error('invalid worker job')
    const { directory, seed } = value
    void readCodeIdentity(process.cwd()).then((code) => Effect.runPromise(runPlaythrough(directory, seed, code))).then(
      () => { completed = true; process.disconnect?.() },
      (error: unknown) => { completed = true; process.stderr.write(`${String(error)}\n`); process.exitCode = 1; process.disconnect?.() },
    )
  })
}

const main = async (args: string[]): Promise<void> => {
  const { directory, seed, maxTicks } = parsePlaythroughArgs(args)
  const plan = await readPlaythroughPlan(directory)
  if (plan.maxTicks !== maxTicks) throw new Error('--max-ticks differs from playthroughs.json')
  const code = await readCodeIdentity(process.cwd())
  assertSameCode(plan.code, code, 'playthroughs.json', 'cannot start playthrough')
  if (!plan.seeds.includes(seed)) throw new Error(`seed ${seed} is not in playthroughs.json`)
  await supervisePlaythrough(fileURLToPath(import.meta.url), directory, seed, code)
}

const initialize = async (args: string[]): Promise<void> => {
  const { values } = parseArgs({ args, options: { out: { type: 'string' }, seeds: { type: 'string' }, 'max-ticks': { type: 'string' }, 'timeout-ms': { type: 'string' } } })
  const number = (value: string | undefined, name: string, minimum: number): number => {
    if (value === undefined || !/^(0|[1-9][0-9]*)$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < minimum) throw new Error(`invalid --${name}`)
    return Number(value)
  }
  if (values.out === undefined || values.seeds === undefined) throw new Error('missing --out or --seeds')
  const seeds = values.seeds.split(',').map((value) => number(value, 'seeds', 0))
  const maxTicks = number(values['max-ticks'], 'max-ticks', 1)
  const timeout = values['timeout-ms'] === undefined ? undefined : number(values['timeout-ms'], 'timeout-ms', 1)
  const code = await readCodeIdentity(process.cwd())
  await createPlaythroughPlan(resolve(values.out), { schemaVersion: 1, seeds, maxTicks, code, executor: 'progression-bot', command: 'run-playthrough', environment: timeout === undefined ? {} : { timeoutMs: timeout }, createdAt: new Date().toISOString() })
}

if (import.meta.main) {
  if (process.argv[2] === 'worker') worker()
  else if (process.argv[2] === 'init') void initialize(process.argv.slice(3)).catch((error: unknown) => { process.stderr.write(`${String(error)}\n`); process.exitCode = 1 })
  else void main(process.argv.slice(2)).catch((error: unknown) => { process.stderr.write(`${String(error)}\n`); process.exitCode = 1 })
}
