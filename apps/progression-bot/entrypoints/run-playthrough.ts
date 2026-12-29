import { execFile, fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFile, readFile, realpath } from 'node:fs/promises'
import { arch, availableParallelism, platform } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { Effect } from 'effect'
import { readPlaythrough, readPlaythroughPlan, type CodeIdentity } from '../../../scripts/balance/campaign.js'
import { runPlaythrough } from '../playthrough.js'

const exec = promisify(execFile)
const readJson = async (path: string): Promise<{ version: string; dependencies?: Record<string, string> }> => JSON.parse(await readFile(path, 'utf8'))

const identity = async (root: string): Promise<CodeIdentity> => {
  const git = async (...args: string[]): Promise<string> => (await exec('git', ['-C', root, ...args])).stdout.trim()
  if (await realpath(await git('rev-parse', '--show-toplevel')) !== await realpath(root)) throw new Error('run from a git checkout of the measured commit')
  if (await git('status', '--porcelain', '--untracked-files=no') !== '') throw new Error('the checkout has uncommitted changes')
  const manifest = await readJson(join(root, 'package.json'))
  const dependencies = Object.fromEntries(await Promise.all(Object.keys(manifest.dependencies ?? {}).sort().map(async (name) => [name, (await readJson(join(root, 'node_modules', name, 'package.json'))).version] as const)))
  return { commit: await git('rev-parse', 'HEAD'), version: manifest.version, lockfileSha256: createHash('sha256').update(await readFile(join(root, 'pnpm-lock.yaml'))).digest('hex'), dependencies, nodeVersion: process.version, platform: platform(), arch: arch(), cpus: availableParallelism() }
}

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
    void identity(process.cwd()).then((code) => Effect.runPromise(runPlaythrough(directory, seed, code))).then(
      () => { completed = true; process.disconnect?.() },
      (error: unknown) => { completed = true; process.stderr.write(`${String(error)}\n`); process.exitCode = 1; process.disconnect?.() },
    )
  })
}

const main = async (args: string[]): Promise<void> => {
  const { directory, seed, maxTicks } = parsePlaythroughArgs(args)
  if ((await readPlaythroughPlan(directory)).maxTicks !== maxTicks) throw new Error('--max-ticks differs from playthroughs.json')
  const code = await identity(process.cwd())
  await supervisePlaythrough(fileURLToPath(import.meta.url), directory, seed, code)
}

if (import.meta.main) {
  if (process.argv[2] === 'worker') worker()
  else void main(process.argv.slice(2)).catch((error: unknown) => { process.stderr.write(`${String(error)}\n`); process.exitCode = 1 })
}
