import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fixture } from '../../apps/progression-bot/entrypoints/run-seed.js'
import { readPlaythroughs, type CodeIdentity } from '../../scripts/balance/campaign.js'

const code: CodeIdentity = { commit: 'a'.repeat(40), version: '1.0.0', lockfileSha256: 'b', dependencies: {}, nodeVersion: 'v24.0.0', platform: 'linux', arch: 'x64', cpus: 4 }
const seeds = Array.from({ length: 20 }, (_, index) => 200 + index)

describe('runs given a start of their own', () => {
  afterEach(() => { vi.unstubAllEnvs() })

  it.each(['KIT', 'FROM', 'SKIP', 'RULES_FROM'])('are told apart by %s', (name) => {
    for (const other of ['KIT', 'FROM', 'SKIP', 'RULES_FROM']) vi.stubEnv(other, '')
    expect(fixture()).toBe(false)
    vi.stubEnv(name, '1')
    expect(fixture()).toBe(true)
  })

  it('are not taken for one of the 20 playthroughs', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gr3-e-fixture-'))
    try {
      await mkdir(join(directory, 'runs'))
      await writeFile(join(directory, 'playthroughs.json'), JSON.stringify({ schemaVersion: 1, seeds, maxTicks: 240_000, code, executor: 'test', command: 'test', environment: {}, createdAt: '2026-01-01T00:00:00.000Z' }))
      for (const seed of seeds) await writeFile(join(directory, 'runs', `${seed}.json`), JSON.stringify({ type: 'result', fixture: true, seed, through: 'ender-pearls', maxTicks: 60_000, outcome: 'Finished', tick: 1, health: 20, position: { x: 0, y: 64, z: 0 } }))
      await expect(readPlaythroughs(directory, code)).rejects.toThrow('corrupt playthrough record: seed 200')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
