import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, EntityHealthPoints, RandomSeed, StackCount, blockIdOf, blockPosition, type BlockId, type ItemType } from '@nerima-games/mc-kernel'
import { EntityKind, itemStack, PlayerServiceSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { runFullRun } from '../../apps/progression-bot/full-run.js'
import { runProgressionBot, traced } from '../../apps/progression-bot/main.js'
import { decidePassGate, decideTakeCover, type Chore } from '../../src/autopilot/chores.js'
import { startAutopilot } from '../../src/autopilot/decide.js'
import { gateKey, startExploration } from '../../src/autopilot/explore.js'
import { wayHome } from '../../src/autopilot/gate-home.js'
import { rules } from '../../src/autopilot/probe-rules.js'
import { initialBehaviourOfKind, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../support/coordinate-fixtures.js'
import { emptySlots } from '../support/inventory-service-double.js'

const id = (type: Parameters<typeof blockIdOf>[0]) => Option.getOrThrow(blockIdOf(type))
const still = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }
const KNOWN = blockPosition(BlockAxis(8), BlockAxis(33), BlockAxis(8))
const ALL = ['8,33', '8,34', '8,35', '9,33', '9,34', '9,35']
const PACK: ReadonlyArray<readonly [ItemType, number]> = [['flint_and_steel', 1], ['cobblestone', 64]]
const insertEye = GoalStageId('insert-eye')

const cellAt = (cell: string) => {
  const [x = 0, y = 0] = cell.split(',').map(Number)
  return blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(8))
}

type Scene = Readonly<{ gone?: ReadonlyArray<string>; ghasts?: ReadonlyArray<readonly [number, number, number]>; at?: readonly [number, number]; healthPoints?: number; hungry?: number; ledge?: boolean; collapses?: boolean; shotOutAt?: number }>

const nether = ({ gone = [], ghasts = [], at: [x0, z0] = [8.5, 12.5], healthPoints = 20, hungry = 0, ledge = false, collapses = false, shotOutAt }: Scene, limit: number) => Effect.gen(function* () {
  const blocks = new Map<string, BlockId>()
  for (let x = -32; x < 48; x += 1) for (let z = -32; z < 48; z += 1) if (!ledge || z >= 8) blocks.set(`${x},32,${z}`, id('netherrack'))
  for (const x of [7, 10]) for (let y = 32; y < 37; y += 1) blocks.set(`${x},${y},8`, id('obsidian'))
  for (const x of [8, 9]) {
    for (const y of [32, 36]) blocks.set(`${x},${y},8`, id('obsidian'))
    for (const y of [33, 34, 35]) if (!gone.includes(`${x},${y}`)) blocks.set(`${x},${y},8`, id('nether_portal'))
  }
  const slots = [...emptySlots()]
  PACK.forEach(([item, count], index) => { slots[index] = Result.getOrThrow(itemStack(item, StackCount(count))) })
  const loaded = [-2, -1, 0, 1, 2].flatMap((x) => [-2, -1, 0, 1, 2].map((z) => `${x},${z}`))
  const world = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'nether', world: { blocks, loaded }, inventory: slots, spawnPose: { feetPosition: position(x0, 33, z0), yawRadians: 0, pitchRadians: 0 } })
  for (const [x, y, z] of ghasts) yield* world.entities.spawn({ kind: EntityKind('ghast'), feetPosition: position(x, y, z), healthPoints: EntityHealthPoints(10), behaviour: initialBehaviourOfKind(EntityKind('ghast')) })
  const above = yield* makeInMemoryWorld<MobBehaviour>()
  const stores = { forDimension: (asked: string) => asked === 'nether' ? world.chunkStore : above.chunkStore }
  const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
  if (healthPoints < 20) yield* real.state.survivalHunger.damage({ amount: 20 - healthPoints, cause: 'generic' })
  for (let sprint = 0; sprint < hungry; sprint += 1) yield* real.state.survivalHunger.submit({ _tag: 'sprint', distance: 40 })
  yield* real.tick(still)
  const seen = { ticks: 0, lowest: healthPoints, blows: [] as Array<number>, collapses: 0 }
  const runtime: HeadlessRuntime = Object.create(real, { tick: { enumerable: true, value: (input: Parameters<HeadlessRuntime['tick']>[0]) => Effect.gen(function* () {
    const before = (yield* Effect.orDie(real.state.survivalHunger.snapshot)).vitals.healthPoints
    yield* real.tick(input)
    seen.ticks += 1
    const now = (yield* Effect.orDie(real.state.survivalHunger.snapshot)).vitals.healthPoints
    if (now < before) seen.blows.push(seen.ticks)
    if (seen.ticks === shotOutAt) yield* Effect.forEach(ALL, (cell) => world.chunkStore.setBlock(cellAt(cell), id('air')))
    // What the gate would do if losing one cell put it out, as it does in the game this one is modelled on.
    if (collapses) {
      const left = yield* Effect.filter(ALL, (cell) => Effect.map(world.chunkStore.getBlock(cellAt(cell)), (read) => read._tag === 'Block' && read.block === id('nether_portal')))
      if (left.length > 0 && left.length < ALL.length) {
        seen.collapses += 1
        yield* Effect.forEach(left, (cell) => world.chunkStore.setBlock(cellAt(cell), id('air')))
      }
    }
    seen.lowest = Math.min(seen.lowest, now)
    if (now <= 0) return yield* Effect.die(new Error(`dead after ${seen.ticks} ticks`))
    if (seen.ticks > limit) return yield* Effect.die(new Error(`still at it after ${limit} ticks with ${now} health left`))
  }) } })
  const pose = Effect.map(real.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema), ({ state }) => state.pose)
  const run = (chore: Chore, exploring = false) => Effect.gen(function* () {
    const start = startAutopilot({ start: insertEye, end: insertEye }, RandomSeed(1))
    const { tick } = yield* real.observe
    const exploration = startExploration({ pose: yield* pose, tick })
    const memory = exploring ? { ...start, exploration: { ...exploration, places: { ...exploration.places, [gateKey('nether')]: KNOWN } } } : start
    return yield* runProgressionBot(runtime, stores, { start: insertEye, end: insertEye }, RandomSeed(1), undefined, { decide: chore, distant: true, memory })
  })
  return { run, seen, pose, runtime, stores }
})

const goHome = (scene: Scene, limit = 1500) => Effect.gen(function* () {
  rules.on = true
  const from = traced().length
  const { run, seen, pose } = yield* nether(scene, limit)
  const way = wayHome(KNOWN)
  const there = yield* run(way.approach, true)
  const result = there._tag === 'Finished' ? yield* run(way.pass) : there
  if (process.env['SHOW'] === '1') console.log(traced().slice(from).filter((line) => line.includes('->')).map((line) => line.slice(0, 210)).join('\n'))
  return { result: result._tag, dimension: (yield* pose).feetPosition.dimension, seen }
})

/** The whole run from the hunt in the nether on, with nothing left to eat. */
const huntHungry = (scene: Scene) => Effect.gen(function* () {
  rules.on = true
  const { runtime, stores, seen, pose } = yield* nether(scene, 3000)
  const from = traced().length
  const before = process.env['FROM']
  const result = yield* Effect.acquireUseRelease(
    Effect.sync(() => { process.env['FROM'] = 'ender-pearls' }),
    () => runFullRun(runtime, stores, RandomSeed(1), { through: GoalStageId('ender-pearls') }),
    () => Effect.sync(() => { if (before === undefined) delete process.env['FROM']; else process.env['FROM'] = before }),
  )
  const lines = traced().slice(from)
  if (process.env['SHOW'] === '1') console.log(lines.filter((line) => line.includes('->') || line.startsWith('home') || line.startsWith('mode')).map((line) => line.slice(0, 190)).join('\n'))
  return { result, seen, lines, dimension: (yield* pose).feetPosition.dimension }
})

const wentHome = { _tag: 'GaveUp', reason: 'went home for food', element: 'ender-pearls' }

describe('a full run with nothing left to eat in the nether', () => {
  it.effect.each<readonly [string, Scene, number]>([
    ['through the gate it came by', {}, 0],
    ['through a gate that goes out on the way there', { shotOutAt: 10 }, 1],
    ['through a gate that goes out while it waits in it', { shotOutAt: 140 }, 1],
    ['through a gate that is shot out by a ghast', { ghasts: [[8.5, 38, 30.5]], collapses: true }, 1],
    ['past a ghast that has hurt it, without hiding inside the gate', { ghasts: [[8.5, 38, -22.5]], collapses: true, healthPoints: 19, hungry: 20 }, 1],
  ])('goes home %s', ([, scene, least]) => Effect.gen(function* () {
    const { result, dimension, lines, seen } = yield* huntHungry(scene)
    expect(result).toEqual(wentHome)
    expect(dimension).toBe('overworld')
    expect(lines.filter((line) => line.startsWith('start') && line.includes('UseBlock')).length).toBeGreaterThanOrEqual(least)
    expect(seen.lowest).toBeGreaterThan(0)
  }))

  it.effect('says that it found no way home where only the top of the gate is left', () => Effect.gen(function* () {
    const { result, dimension } = yield* huntHungry({ gone: ['8,33', '9,33', '8,34'] })
    expect(result).toEqual({ ...wentHome, reason: 'found no way home: SearchExhausted' })
    expect(dimension).toBe('nether')
  }))
})

describe('the way home through a gate under fire', () => {
  it.effect('waited for ever where the gate it remembers used to be', () => Effect.gen(function* () {
    const { run } = yield* nether({ gone: ALL, at: [8.5, 8.5] }, 400)
    const exit = yield* Effect.exit(run(decidePassGate('overworld', KNOWN), true))
    expect(String(exit)).toContain('still at it after 400 ticks with 20 health left')
  }))

  it.effect.each<readonly [string, Scene]>([
    ['whole', {}],
    ['whole, over a drop behind', { ledge: true }],
    ['with the head of one side gone', { gone: ['8,34'] }],
    ['with the foot of one side gone', { gone: ['8,33'] }],
    ['gone altogether', { gone: ALL }],
    ['whole, with a ghast in front', { ghasts: [[8.5, 38, 30.5]], collapses: true }],
    ['whole, with a ghast on either side', { ghasts: [[8.5, 38, 30.5], [12.5, 38, -14.5]], collapses: true }],
    ['gone altogether, with a ghast on either side', { gone: ALL, ghasts: [[8.5, 38, 30.5], [12.5, 38, -14.5]] }],
  ])('goes through a gate %s', ([, scene]) => Effect.gen(function* () {
    const { dimension, seen, result } = yield* goHome(scene)
    console.log(JSON.stringify({ scene, dimension, result, ticks: seen.ticks, lowest: seen.lowest, blows: seen.blows, collapses: seen.collapses }))
    expect(dimension).toBe('overworld')
  }))

  it.effect('gives up where a fireball leaves the top of the gate standing', () => Effect.gen(function* () {
    const { result, dimension, seen } = yield* goHome({ ghasts: [[8.5, 38, 30.5], [12.5, 38, -14.5]] })
    console.log(JSON.stringify({ result, dimension, ticks: seen.ticks, blows: seen.blows }))
    expect([result, dimension]).toEqual(['GaveUp', 'nether'])
  }))

  it.effect('gives up on a gate of which only the top is left', () => Effect.gen(function* () {
    const { result, dimension, seen } = yield* goHome({ gone: ['8,33', '9,33', '8,34'] })
    expect([result, dimension]).toEqual(['GaveUp', 'nether'])
    expect(seen.lowest).toBe(20)
  }))

  it.effect('hides from a ghast when hurt with nothing to eat', () => Effect.gen(function* () {
    rules.on = true
    const { run, seen } = yield* nether({ at: [24.5, 24.5], healthPoints: 10, hungry: 20, ghasts: [[24.5, 38, 44.5]] }, 1500)
    const result = yield* run(decideTakeCover())
    console.log(JSON.stringify({ result: result._tag, ticks: seen.ticks, lowest: seen.lowest, blows: seen.blows }))
    expect(seen.ticks).toBeGreaterThanOrEqual(200)
    expect(seen.lowest).toBeGreaterThanOrEqual(8)
  }))
})
