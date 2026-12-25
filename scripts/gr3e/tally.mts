// Replays "collects pearls without attacking a blaze" and adds up its ticks: node tsx tally.mts <root>
const root = process.argv[2]!
const load = (path: string) => import(`${root}/${path}`)
const { runProgressionBot } = await load('apps/progression-bot/main.ts')
const { decideAutopilot } = await load('src/autopilot/decide.ts')
const { hostileMobSnapshot } = await load('src/domain/entities/mob-frame.ts')
const { makeInMemoryWorld } = await load('src/domain/in-memory-world.ts')
const { makeHeadlessRuntime } = await load('src/headless/runtime.ts')
const { GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema } = await load('src/stages/gameplay-owner-registrations.ts')
const { position } = await load('test/support/coordinate-fixtures.ts')
const { emptySlots } = await load('test/support/inventory-service-double.ts')
import { EntityHealthPoints, RandomSeed, StackCount, blockIdOf } from '@nerima-games/mc-kernel'
import { EntityKind, itemStack } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
const inSight = (x: number, z: number) => {
  const inward = (at: number) => at < 5 ? 1 : -1
  const [dx, dz] = ([[inward(x), 0], [0, inward(z)]] as const).find(([sx, sz]) => [0.5, 1, 1.5, 2].every((s) => Math.floor(x + sx * s) !== 3 || Math.floor(z + sz * s) !== 4))!
  return [x + dx * 2, z + dz * 2] as const
}
const started = performance.now()
await Effect.runPromise(Effect.gen(function* () {
  const blocks = new Map()
  for (let x = -4; x < 14; x += 1) for (let z = -4; z < 14; z += 1) blocks.set(`${x},63,${z}`, Option.getOrThrow(blockIdOf('netherrack')))
  blocks.set('3,64,4', Option.getOrThrow(blockIdOf('nether_brick')))
  const slots = [...emptySlots()]
  ;([['stone_sword', 1], ['ender_pearl', 9]] as const).forEach(([item, count], i) => { slots[i] = Result.getOrThrow(itemStack(item, StackCount(count))) })
  const world = yield* makeInMemoryWorld({ dimension: 'nether', world: { blocks, loaded: ['0,0', '-1,0', '0,-1', '-1,-1'] }, inventory: slots, spawnPose: { feetPosition: position(5.5, 64, 6.5), yawRadians: 0, pitchRadians: 0 } })
  const stores = { forDimension: () => world.chunkStore }
  const spawn = (kind: string, x: number, z: number) => world.entities.spawn({ kind: EntityKind(kind), feetPosition: position(x, 64, z), healthPoints: EntityHealthPoints(kind === 'blaze' ? 20 : 40), behaviour: hostileMobSnapshot(undefined) })
  yield* spawn('blaze', 5.5, 3.5)
  for (const [x, z] of [[2, 4], [8, 4], [2, 7], [8, 7], [3, 9], [7, 9], [1, 2], [5, 2], [9, 2], [1, 5], [5, 9], [9, 5]] as const) yield* spawn('enderman', x + 0.5, z + 0.5)
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
  const spent: Record<string, Array<number>> = {}
  let last: { tag: string; tick: number } | undefined
  const decide = (memory: unknown, observation: { tick: number }, outcome: { _tag: string; reason?: string } | undefined) => {
    const decision = decideAutopilot(memory, observation, outcome)
    if (last !== undefined) (spent[`${last.tag} ${outcome?._tag ?? ''} ${outcome?.reason ?? ''}`] ??= []).push(Number(observation.tick) - last.tick)
    last = decision._tag === 'Continue' ? { tag: decision.intent._tag, tick: Number(observation.tick) } : undefined
    return decision
  }
  const fight = () => runProgressionBot(runtime, stores, { start: 'ender-pearls', end: 'ender-pearls' }, RandomSeed(1), undefined, { decide })
  let result = yield* fight()
  let added = 0
  for (; added < 32 && result._tag === 'GaveUp' && result.reason === 'NoVisibleMob'; added += 1) {
    const roster = yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)
    const { x, z } = (yield* runtime.observe).pose.feetPosition
    const mob = yield* spawn('enderman', ...inSight(x, z))
    const { nextSerial } = yield* world.entities.snapshot
    yield* runtime.coordinator.commit({ expectedRevision: roster.revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_ENTITIES_OWNER_ID, state: { ...roster.state, entities: [...roster.state.entities, { ...mob, dimension: 'nether' }], nextSerial } }] })
    result = yield* fight()
  }
  console.log(result._tag, result.reason ?? '', 'added', added, 'ticks', Number((yield* runtime.observe).tick), 'ms', Math.round(performance.now() - started))
  for (const [tag, list] of Object.entries(spent)) console.log(tag, 'n', list.length, 'sum', list.reduce((a, b) => a + b, 0), JSON.stringify(Object.fromEntries(Object.entries(Object.groupBy(list, (n) => n)).map(([n, all]) => [n, all!.length]))))
}))
