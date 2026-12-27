import { describe, expect, it } from '@effect/vitest'
import { EntityHealthPoints, RandomSeed, StackCount, blockIdOf, type BlockId, type ItemType } from '@nerima-games/mc-kernel'
import { EntityKind, itemStack } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { runFullRun } from '../../apps/progression-bot/full-run.js'
import { initialBehaviourOfKind, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../../src/headless/runtime.js'
import { requestStatusEffect } from '../../src/stages/registration-core.js'
import { position } from '../support/coordinate-fixtures.js'
import { emptySlots } from '../support/inventory-service-double.js'

type Stacks = ReadonlyArray<readonly [ItemType, number]>
type Scene = Readonly<{ mobs: ReadonlyArray<readonly [kind: string, x: number, z: number]>; items: Stacks; healthPoints: number; hungry?: number; poisonSecs?: number; walled?: boolean }>

const still = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }
/** Without the withdrawal, each of these is at its worst well before this. */
const SCENE_TICKS = 400

/** A wide cave with two trees in it, and the player hurt between them. */
const cave = ({ mobs, items, healthPoints, hungry = 0, poisonSecs, walled = false }: Scene) => Effect.gen(function* () {
  const blocks = new Map<string, BlockId>()
  const rock = Option.getOrThrow(blockIdOf('stone')), log = Option.getOrThrow(blockIdOf('oak_log'))
  for (let x = -32; x < 32; x += 1) for (let z = -16; z < 32; z += 1) for (const y of [62, 63, 69]) blocks.set(`${x},${y},${z}`, rock)
  for (const [x, z] of [[-6, 4], [-6, 13]]) for (let y = 64; y < 68; y += 1) blocks.set(`${x},${y},${z}`, log)
  if (walled) for (const [x, z] of [[7, 8], [9, 8], [8, 7], [8, 9]]) for (const y of [64, 65]) blocks.set(`${x},${y},${z}`, rock)
  const slots = [...emptySlots()]
  items.forEach(([item, count], index) => { slots[index] = Result.getOrThrow(itemStack(item, StackCount(count))) })
  const loaded = [-2, -1, 0, 1].flatMap((x) => [-1, 0, 1].map((z) => `${x},${z}`))
  const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded }, inventory: slots, spawnPose: { feetPosition: position(8.5, 64, 8.5), yawRadians: 0, pitchRadians: 0 } })
  for (const [kind, x, z] of mobs) yield* world.entities.spawn({ kind: EntityKind(kind), feetPosition: position(x, 64, z), healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind(kind)) })
  const stores = { forDimension: () => world.chunkStore }
  const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
  const seen = { ticks: 0, lowest: 20 }
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
    yield* real.tick(input)
    seen.ticks += 1
    const { healthPoints: now } = (yield* Effect.orDie(real.state.survivalHunger.snapshot)).vitals
    seen.lowest = Math.min(seen.lowest, now)
    if (now <= 0 || seen.ticks >= SCENE_TICKS) return yield* Effect.die('the scene is over')
  })
  yield* real.state.survivalHunger.damage({ amount: 20 - healthPoints, cause: 'generic' })
  for (let sprint = 0; sprint < hungry; sprint += 1) yield* real.state.survivalHunger.submit({ _tag: 'sprint', distance: 40 })
  if (poisonSecs !== undefined) yield* requestStatusEffect(real.state, { type: 'poison', durationSecs: poisonSecs })
  yield* real.tick(still)
  const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
  return { runtime, stores, seen }
})

describe('withdrawing before it comes to blows', () => {
  it.effect.each<readonly [string, Scene, number]>([
    ['poisoned, with two on its heels', { mobs: [['zombie_villager', 16.5, 8.5], ['zombie_villager', 18.5, 9.5]], items: [['stone_sword', 1], ['dirt', 16], ['cooked_beef', 8]], healthPoints: 13, poisonSecs: 45 }, 8],
    ['hurt, with two coming at once', { mobs: [['zombie_villager', 1.5, 7.5], ['zombie', 1.5, 9.5]], items: [['stone_sword', 1], ['dirt', 16], ['cooked_beef', 8]], healthPoints: 10 }, 9],
    ['hurt behind walls, with a witch outside and nothing to eat', { mobs: [['witch', 21.5, 8.5], ['cow', 18.5, 14.5], ['cow', -14.5, 8.5]], items: [['stone_pickaxe', 1], ['dirt', 16]], healthPoints: 10, hungry: 20, walled: true }, 6],
    ['between a witch and two coming at once', { mobs: [['witch', 21.5, 8.5], ['zombie', 0.6, 7.5], ['zombie_villager', 0.6, 9.5]], items: [['stone_sword', 1], ['dirt', 16], ['cooked_beef', 8]], healthPoints: 12 }, 9],
    ['with a witch to one side and two coming at once', { mobs: [['witch', 8.5, 21.5], ['zombie', 0.6, 7.5], ['zombie_villager', 0.6, 9.5]], items: [['stone_sword', 1], ['dirt', 16], ['cooked_beef', 8]], healthPoints: 12 }, 9],
    ['badly hurt, between a witch and one coming', { mobs: [['witch', 21.5, 8.5], ['zombie', 1.5, 7.5]], items: [['stone_sword', 1], ['dirt', 16], ['cooked_beef', 8]], healthPoints: 8 }, 6],
    ['in sight of a witch, with two coming from further off', { mobs: [['witch', 21.5, 8.5], ['zombie', -3.5, 7.5], ['zombie_villager', -3.5, 9.5]], items: [['stone_sword', 1], ['dirt', 16], ['cooked_beef', 8]], healthPoints: 12 }, 9],
  ])('keeps its health up %s', ([, scene, least]) => Effect.gen(function* () {
    const { runtime, stores, seen } = yield* cave(scene)
    yield* Effect.exit(runFullRun(runtime, stores, RandomSeed(1), { through: GoalStageId('stone-pickaxe') }))
    expect(seen.ticks).toBe(SCENE_TICKS)
    expect(seen.lowest).toBeGreaterThanOrEqual(least)
  }))
})
