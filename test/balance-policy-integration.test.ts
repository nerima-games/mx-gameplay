import { expect, it, vi } from 'vitest'
import { Effect, Option } from 'effect'
import { PositionAxis, blockIdOf, position } from '@nerima-games/mc-kernel'
import { measurePolicySeed } from '../scripts/balance/policy-run.js'

const spawnLoads = vi.hoisted(() => [] as string[])

vi.mock('../src/domain/in-memory-world.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/domain/in-memory-world.js')>()
  return {
    ...actual,
    makeGeneratedWorld: (options: { readonly seed?: number } = {}) => {
      const dirt = Option.getOrThrow(blockIdOf('dirt'))
      const blocks = new Map<string, typeof dirt>()
      for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 59; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, dirt)
      const far = options.seed === 1
      const world = actual.makeInMemoryWorld({ world: { blocks, loaded: ['0,0'] }, spawnPose: { feetPosition: position(PositionAxis(far ? 80.5 : 8.5), PositionAxis(64), PositionAxis(8.5)), yawRadians: 0, pitchRadians: 0 } })
      if (!far) return world
      return Effect.map(world, (generated) => {
        const load = generated.chunkStore.load
        return {
          ...generated,
          chunkStore: {
            ...generated.chunkStore,
            load: (coord: Parameters<typeof load>[0]) =>
              Effect.tap(load(coord), () => Effect.sync(() => { spawnLoads.push(`${coord.cx},${coord.cz}`) })),
          },
        }
      })
    },
  }
})

vi.mock('../scripts/balance/observation.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../scripts/balance/observation.js')>()
  return {
    ...actual,
    exploreForFirstLog: () => Effect.succeed({ firstLog: { status: 'exploration-failed', reason: 'fixture has no logs' }, operations: [] }),
    observeNight: (runtime: Parameters<typeof actual.observeNight>[0], _maxTicks: number, shelter: Parameters<typeof actual.observeNight>[2], onDamage: Parameters<typeof actual.observeNight>[3]) => actual.observeNight(runtime, 1, shelter, onDamage),
  }
})

it('keeps an unfinished shelter trial partial and both death observations unavailable', async () => {
  const trial = await measurePolicySeed(0, 'shelter', Effect.runPromise)
  expect(trial.status).toBe('partial')
  expect(trial.observation.complete).toBe(false)
  expect(trial.observation.nightEndTick.status).toBe('unobserved')
  expect(trial.observation.shelterDeath).toEqual({ status: 'unmeasurable', reason: 'hostile reachability of shelter not verified' })
  expect(trial.observation.exposedDeath).toEqual({ status: 'unmeasurable', reason: 'not exposed policy' })
  expect(trial.observation.operations.some((operation) => operation.intent === 'place')).toBe(true)
})

it('preloads the block window around the generated spawn instead of the origin', async () => {
  spawnLoads.length = 0
  await measurePolicySeed(1, 'shelter', Effect.runPromise)
  expect(spawnLoads.slice(0, 42)).toContain('5,0')
})
