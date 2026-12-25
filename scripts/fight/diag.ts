import { EntityHealthPoints, RandomSeed, StackCount, blockIdOf, type BlockId, type ItemType } from '@nerima-games/mc-kernel'
import { EntityKind, itemStack, PlayerServiceSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { decideAutopilot, startAutopilot } from '../../src/autopilot/decide.js'
import { startExploration } from '../../src/autopilot/explore.js'
import { hostileMobSnapshot, STEADY_ENDERMAN, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { position } from '../../test/support/coordinate-fixtures.js'
import { emptySlots } from '../../test/support/inventory-service-double.js'
const pearls = { start: GoalStageId('ender-pearls'), end: GoalStageId('ender-pearls') }
const r = (n: number) => Math.round(n * 100) / 100
const fight = (seed: number) => Effect.gen(function* () {
  const blocks = new Map<string, BlockId>()
  const floor = Option.getOrThrow(blockIdOf('netherrack'))
  for (let x = -16; x < 16; x += 1) for (let z = -16; z < 16; z += 1) blocks.set(`${x},63,${z}`, floor)
  const slots = [...emptySlots()]
  const items: ReadonlyArray<readonly [ItemType, number]> = [['stone_sword', 1], ['stone_sword', 1]]
  items.forEach(([item, count], index) => { slots[index] = Result.getOrThrow(itemStack(item, StackCount(count))) })
  const world = yield* makeInMemoryWorld<MobBehaviour>({ dimension: 'nether', world: { blocks, loaded: ['0,0', '-1,0', '0,-1', '-1,-1'] }, inventory: slots, spawnPose: { feetPosition: position(0.5, 64, 6.5), yawRadians: 0, pitchRadians: 0 } })
  const enderman = yield* world.entities.spawn({ kind: EntityKind('enderman'), feetPosition: position(0.5, 64, -2.5), healthPoints: EntityHealthPoints(40), behaviour: hostileMobSnapshot(STEADY_ENDERMAN) })
  const stores = { forDimension: () => world.chunkStore }
  const runtime = yield* makeHeadlessRuntime(world, RandomSeed(seed), stores)
  const roster = Effect.map(runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema), (s) => s.state.entities.find((e) => e.id === enderman.id))
  const lines: string[] = []
  const tick = runtime.tick
  let ticks = 0
  const traced = { ...runtime, tick: (input: Parameters<typeof tick>[0]) => Effect.gen(function* () {
    const out = yield* tick(input)
    ticks += 1
    const e = yield* roster
    const at = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose.feetPosition
    const b = e?.behaviour as { endermanAnger?: { stareTicks: number; expiresAt: number }; movement?: { isGrounded: boolean; body: { vy: number } } } | undefined
    lines.push(`  t${ticks} me ${r(at.x)},${r(at.y)},${r(at.z)} it ${e === undefined ? 'gone' : `${r(e.feetPosition.x)},${r(e.feetPosition.y)},${r(e.feetPosition.z)} hp${e.healthPoints} d${r(Math.hypot(e.feetPosition.x - at.x, e.feetPosition.z - at.z))} anger${b?.endermanAnger?.stareTicks ?? '-'}/${b?.endermanAnger?.expiresAt ?? '-'} g${b?.movement?.isGrounded ?? '-'}`} f${input.movement.forward}`)
    return out
  }) } as typeof runtime
  const start = { pose: (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose, tick: (yield* runtime.observe).tick }
  let last: Readonly<{ x: number; z: number }> | undefined
  let nearest = Number.POSITIVE_INFINITY
  const steps: string[] = []
  const end = yield* runProgressionBot(traced, stores, pearls, RandomSeed(seed), (seen, memory) => {
    const alive = [...seen.entities, ...(seen.distant?.entities ?? [])].find((entity) => entity.id === enderman.id)
    if (alive !== undefined) last = alive.position
    else if (last !== undefined) nearest = Math.min(nearest, Math.hypot(last.x - seen.pose.feetPosition.x, last.z - seen.pose.feetPosition.z))
    const made = memory.exploration?.last
    steps.push(`${seen.tick} hp${seen.vitals.healthPoints} seen=${alive === undefined ? 'no' : 'yes'} after ${made?.key ?? ''} ${made?.intent._tag ?? ''}`)
    lines.push(`# ${steps.at(-1)}`)
    return nearest < 1 || seen.tick > 1500
  }, { memory: { ...startAutopilot(pearls, RandomSeed(seed)), exploration: startExploration(start) }, decide: (memory, seen, outcome, ...rest: []) => { const made = decideAutopilot(memory, seen, outcome, ...rest); lines.push(`# decided ${JSON.stringify(made._tag === 'Continue' ? made.intent : made._tag)}`); return made } })
  const e = yield* roster
  console.log(`seed ${seed}: end ${end._tag}${'reason' in end ? ` ${end.reason}` : ''} ticks ${ticks} enderman ${e === undefined ? 'dead' : `hp${e.healthPoints} at ${r(e.feetPosition.x)},${r(e.feetPosition.y)},${r(e.feetPosition.z)}`} steps ${steps.length}`)
  yield* Effect.promise(() => import('node:fs/promises').then((fs) => fs.writeFile(`traces/fight-${seed}.txt`, lines.join('\n'))))
})
await Effect.runPromise(Effect.forEach([1, 2, 3, 4, 5, 6], (seed) => Effect.catchCause(fight(seed), (cause) => Effect.sync(() => console.log(`seed ${seed} failed`, String(cause)))), { discard: true }))
