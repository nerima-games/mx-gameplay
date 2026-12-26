// @ts-nocheck measurement only
import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, EntityHealthPoints, RandomSeed, SimulationTick, StackCount, blockIdOf, blockPosition, type BlockId, type ItemType } from '@nerima-games/mc-kernel'
import { EntityKind, itemStack } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { attackHeadless } from '../../apps/progression-bot/attack.js'
import { countBlows } from '../../apps/progression-bot/blows.js'
import { executeHeadless } from '../../apps/progression-bot/headless-executor.js'
import { fleeFrom } from '../../apps/progression-bot/full-run.js'
import { runProgressionBot } from '../../apps/progression-bot/main.js'
import { walkHeadless } from '../../apps/progression-bot/walk.js'
import { decideLeaveNether, decideTakeCover, type Chore } from '../../src/autopilot/chores.js'
import { startAutopilot } from '../../src/autopilot/decide.js'
import { ExplorationCount, ExplorationKey, startExploration } from '../../src/autopilot/explore.js'
import { hostileMobSnapshot, initialBehaviourOfKind, STEADY_ENDERMAN, type MobBehaviour } from '../../src/domain/entities/mob-frame.js'
import { DroppedItemOwnerSnapshotSchema } from '../../src/domain/entities/dropped-item.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import { makeInMemoryWorld } from '../../src/domain/in-memory-world.js'
import { makeHeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_DROPPED_ITEMS_OWNER_ID, GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GameplayEntityRosterSchema } from '../../src/stages/gameplay-owner-registrations.js'
import { PLAYER_BLAST_ENTITY_ID } from '../../src/stages/registration-core.js'
import { PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { position } from '../support/coordinate-fixtures.js'
import { emptySlots } from '../support/inventory-service-double.js'

const pearls = { start: GoalStageId('ender-pearls'), end: GoalStageId('ender-pearls') }

describe('meeting a creeper on a staircase', () => {
  /** A staircase of seven steps down along x from the surface, with the creeper on the ground above it. */
  const staircase = (step: number, creeperX: number) => Effect.gen(function* () {
    const blocks = new Map<string, BlockId>()
    const stone = Option.getOrThrow(blockIdOf('stone'))
    for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 52; y <= 63; y += 1) blocks.set(`${x},${y},${z}`, stone)
    for (let down = 1; down <= 9; down += 1) for (let up = 0; up < 3; up += 1) blocks.delete(`${5 + down},${64 - down + up},8`)
    const slots = [...emptySlots()]
    slots[0] = Result.getOrThrow(itemStack('cobblestone', StackCount(8)))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded: ['0,0'] }, inventory: slots, spawnPose: { feetPosition: position(5.5 + step, 64 - step, 8.5), yawRadians: 0, pitchRadians: 0 } })
    const creeper = yield* world.entities.spawn({ kind: EntityKind('creeper'), feetPosition: position(creeperX, 64 - Math.max(0, Math.floor(creeperX) - 5), 8.5), healthPoints: EntityHealthPoints(20), behaviour: initialBehaviourOfKind(EntityKind('creeper')) })
    const stores = { forDimension: () => world.chunkStore }
    const real = yield* makeHeadlessRuntime(world, RandomSeed(1), stores)
    const lines: Array<string> = []
    let n = 0
    const runtime: typeof real = Object.create(real, { tick: { enumerable: true, value: (input: Parameters<typeof real.tick>[0]) => Effect.gen(function* () {
      yield* real.tick(input)
      n += 1
      if (n > 70) return
      const at = (yield* real.observe).pose.feetPosition
      const list = (yield* Effect.orDie(real.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))).state.entities
      const hp = (yield* real.state.survivalHunger.snapshot).vitals.healthPoints
      lines.push(`${n} me ${at.x.toFixed(2)},${at.y.toFixed(2)} hp ${hp} ` + list.map((e) => `${e.kind} ${e.feetPosition.x.toFixed(2)},${e.feetPosition.y.toFixed(2)} ${JSON.stringify(e.behaviour).slice(26, 80)}`).join(' '))
    }) } })
    const start = { pose: (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose, tick: (yield* runtime.observe).tick }
    const meal = { start: GoalStageId('cook-meat'), end: GoalStageId('cook-meat') }
    const memory = { ...startAutopilot(meal, RandomSeed(1)), exploration: { ...startExploration(start), stairs: { top: BlockAxis(64), heading: 0 as const, refused: ExplorationCount(0) }, lowest: BlockAxis(55) } }
    let chore: Chore | undefined
    const result = yield* runProgressionBot(runtime, stores, meal, RandomSeed(1), (seen) => seen.tick > 600, { memory, distant: true, decide: (current, seen, ...rest) => { const d = (chore ??= fleeFrom(seen))(current, seen, ...rest); lines.push(`   -> ${d._tag} ${d._tag === 'Continue' ? JSON.stringify(d.intent) : ''}`); return d } })
    yield* Effect.sync(() => console.log(`STEP ${step}\n${lines.join('\n')}`))
    for (let tick = 0; tick < 100; tick += 1) yield* runtime.tick({ movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false })
    const { entities } = (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state
    return { result, health: (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints, alive: entities.some(({ id }) => id === creeper.id) }
  })

  it.effect.each([['on the way up', 5, 6.5], ['at the top', 0, 3.5]] as const)('shuts it out instead of running down to the end, %s', ([, step, x]) => Effect.gen(function* () {
    expect(yield* staircase(step, x)).toEqual({ result: expect.objectContaining({ _tag: 'Finished' }), health: 20, alive: true })
  }))
})
