import { mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { savePlaythrough, type CodeIdentity, type PlaythroughOperations, type PlaythroughResult, type RunMetrics } from '../scripts/balance/campaign.js'

const code: CodeIdentity = { commit: 'a'.repeat(40), version: '1', lockfileSha256: 'b', dependencies: {}, nodeVersion: 'v24', platform: 'linux', arch: 'x64', cpus: 1 }
const metrics: RunMetrics = { startedAt: 'start', finishedAt: 'end', durationMs: 1, maxRssBytes: 1, loadAverage: { start: [], end: [] }, jobs: 1 }
const unknown = { status: 'unobserved' as const, reason: 'not reached' }
const result: PlaythroughResult = {
  trial: { seed: 1, trialId: 'bot-1', complete: false, goals: { 'first-log': unknown, 'wooden-pickaxe': unknown, 'stone-tools': unknown, 'first-cooked-food': unknown, 'first-night': unknown, 'first-iron': unknown, bed: unknown }, nightEndTick: unknown, damageBeforeDusk: unknown, shelterDeath: unknown, exposedDeath: unknown, shelterOrigin: 'origin', exposedOrigin: 'origin', operations: [] },
  playthrough: { outcome: 'TickLimit', failure: { element: 'logs', reason: 'tick limit' }, forkOrigin: 'origin', tick: 1, health: 20, position: { x: 0, y: 64, z: 0, dimension: 'overworld' }, elements: [], stages: [], durationMs: 1 },
  branches: { shelter: { origin: 'origin', forkTick: 1, death: unknown, hostileDamages: 0, durationMs: 1 }, exposed: { origin: 'origin', forkTick: 1, death: unknown, hostileDamages: 0, durationMs: 1 } },
}
const operations: PlaythroughOperations = { playthrough: [], shelter: [], exposed: [] }

it.each(['different result', 'invalid JSON', 'corrupt record', 'corrupt operations'] as const)('preserves both files when saving over %s', async (scenario) => {
  const directory = await mkdtemp(join(tmpdir(), 'playthrough-save-'))
  try {
    await mkdir(join(directory, 'runs'))
    await writeFile(join(directory, 'playthroughs.json'), JSON.stringify({ schemaVersion: 1, seeds: Array.from({ length: 20 }, (_, i) => i + 1), maxTicks: 1, code }))
    await savePlaythrough(directory, result, operations, code, metrics)
    const recordPath = join(directory, 'runs', '1.json')
    const operationsPath = join(directory, 'runs', '1.operations.json.gz')
    if (scenario === 'invalid JSON') await writeFile(recordPath, '{')
    if (scenario === 'corrupt record') await writeFile(recordPath, '{}')
    if (scenario === 'corrupt operations') await writeFile(operationsPath, 'broken')
    const before = await Promise.all([readFile(recordPath), readFile(operationsPath)])
    const replacement = scenario === 'different result' ? { ...result, playthrough: { ...result.playthrough, tick: 2 } } : result
    await expect(savePlaythrough(directory, replacement, { ...operations, playthrough: [{ tick: 2, intent: 'wait', result: 'done', position: { x: 0, y: 64, z: 0 }, health: 20 }] }, code, metrics)).rejects.toThrow()
    expect(await Promise.all([readFile(recordPath), readFile(operationsPath)])).toEqual(before)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('does not replace operations or an unreadable record symlink', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'playthrough-save-'))
  try {
    await mkdir(join(directory, 'runs'))
    await writeFile(join(directory, 'playthroughs.json'), JSON.stringify({ schemaVersion: 1, seeds: Array.from({ length: 20 }, (_, i) => i + 1), maxTicks: 1, code }))
    await savePlaythrough(directory, result, operations, code, metrics)
    const recordPath = join(directory, 'runs', '1.json')
    const operationsPath = join(directory, 'runs', '1.operations.json.gz')
    const before = await readFile(operationsPath)
    await rm(recordPath)
    await symlink('missing.json', recordPath)
    await expect(savePlaythrough(directory, result, operations, code, metrics)).rejects.toThrow('cannot read playthrough record')
    expect(await readlink(recordPath)).toBe('missing.json')
    expect(await readFile(operationsPath)).toEqual(before)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
