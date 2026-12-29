import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { arch, availableParallelism, platform } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { CodeIdentity } from './campaign.js'

const exec = promisify(execFile)
const readJson = async (path: string): Promise<{ version: string; dependencies?: Record<string, string> }> => JSON.parse(await readFile(path, 'utf8'))

export const readCommit = async (root: string): Promise<string> => {
  const git = async (...args: ReadonlyArray<string>): Promise<string> => (await exec('git', ['-C', root, ...args])).stdout.trim()
  if (await realpath(await git('rev-parse', '--show-toplevel')) !== await realpath(root)) throw new Error('run from a git checkout of the measured commit')
  if (await git('status', '--porcelain', '--untracked-files=no') !== '') throw new Error('the checkout has uncommitted changes')
  return git('rev-parse', 'HEAD')
}

export const readCodeIdentity = async (root: string): Promise<CodeIdentity> => {
  const commit = await readCommit(root)
  const manifest = await readJson(join(root, 'package.json'))
  const dependencies = Object.fromEntries(await Promise.all(Object.keys(manifest.dependencies ?? {}).sort().map(async (name) => [name, (await readJson(join(root, 'node_modules', name, 'package.json'))).version] as const)))
  return { commit, version: manifest.version, lockfileSha256: createHash('sha256').update(await readFile(join(root, 'pnpm-lock.yaml'))).digest('hex'), dependencies, nodeVersion: process.version, platform: platform(), arch: arch(), cpus: availableParallelism() }
}
