// Measurement only: how a hunt goes on from the state the ground run died from, at once or after hiding.
import { describe, it } from '@effect/vitest'
import { blockIdOf, BlockIdSchema, EntityHealthPoints, EntityKind, InterpolationFraction, RandomSeed, StackCount } from '@nerima-games/mc-kernel'
import { itemStack, PlayerStorageSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { runFullRun } from '../apps/progression-bot/full-run.js'
import { traced } from '../apps/progression-bot/main.js'
import { initialBehaviourOfKind, type MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../src/headless/runtime.js'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GameplayEntityRosterSchema } from '../src/stages/gameplay-owner-registrations.js'
import { position } from './support/coordinate-fixtures.js'
import { enterMob } from './support/late-mob.js'

const block = (name: Parameters<typeof blockIdOf>[0]) => Option.getOrThrow(blockIdOf(name))
const items = (stacks: ReadonlyArray<readonly [Parameters<typeof itemStack>[0], number]>) => stacks.map(([item, count]) => Result.getOrThrow(itemStack(item, StackCount(count))))
const still = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

describe('hiding', () => {
  for (const every of [0, 200, 400]) for (const seed of [1, 2]) it.effect(`attackers every ${every} ticks, seed ${seed}`, () => Effect.gen(function* () {
    const blocks = new Map<string, typeof BlockIdSchema.Type>()
    const loaded: Array<string> = []
    for (let cx = -2; cx < 2; cx += 1) for (let cz = -2; cz < 2; cz += 1) loaded.push(`${cx},${cz}`)
    // Open ground with a rock face along one side.
    for (let x = -32; x < 32; x += 1) for (let z = -32; z < 32; z += 1) for (let y = 60; y <= (z >= 11 ? 68 : 63); y += 1) blocks.set(`${x},${y},${z}`, block('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded }, inventory: items([['stone_pickaxe', 1], ['stone_sword', 1], ['cooked_beef', 1], ['crafting_table', 1], ['oak_log', 32], ['bed', 1]]), spawnPose: { feetPosition: position(0.5, 64, 10.5), yawRadians: 0, pitchRadians: 0 } })
    yield* world.time.setTimeOfDay(InterpolationFraction(0.8))
    const stores = { forDimension: () => world.chunkStore }
    const real = yield* makeHeadlessRuntime(world, RandomSeed(seed), stores)
    const vitals = Effect.map(real.state.survivalHunger.snapshot, (hunger) => hunger.vitals)
    let since = -1
    let least = 20
    let healed: number | undefined
    let died: number | undefined
    let ready = false
    let from = 0
    const prepare = Effect.gen(function* () {
      const { revision, state } = yield* real.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)
      const left = items([['stone_pickaxe', 1], ['stone_sword', 1], ['beef', 3], ['chicken', 1], ['mutton', 1], ['coal', 4], ['cobblestone', 32], ['crafting_table', 1]])
      const slots = state.inventory.slots.map((_, index) => left[index])
      yield* real.coordinator.commit({ expectedRevision: revision, expectedDimensions: [], changes: [{ ownerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: { ...state, inventory: { ...state.inventory, slots } } }] })
      for (let report = 0; report < 60 && (yield* vitals).hungerPoints > 15; report += 1) {
        yield* real.state.survivalHunger.submit({ _tag: 'sprint', distance: 40 })
        for (let tick = 0; tick < 10; tick += 1) yield* real.tick(still)
      }
      yield* world.time.setTimeOfDay(InterpolationFraction(0.3))
      yield* real.state.survivalHunger.damage({ amount: (yield* vitals).healthPoints - 11, cause: 'generic' })
      // The herd is some way off along the rock face.
      for (const [x, z] of [[-24, 4], [-26, 0], [24, 2], [26, -4], [-20, -20], [20, -22]] as const) yield* enterMob(world, real, { kind: EntityKind('cow'), feetPosition: position(x, 64, z), healthPoints: EntityHealthPoints(10), behaviour: initialBehaviourOfKind(EntityKind('cow')) })
    })
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      yield* real.tick(input)
      if (ready && since < 0) { since = 0; yield* Effect.orDie(prepare); from = traced().length }
      if (since < 0) return
      since += 1
      const { healthPoints } = yield* vitals
      least = Math.min(least, healthPoints)
      if (healthPoints >= 20) healed ??= since
      if (since % 200 === 1) {
        const at = (yield* real.observe).pose.feetPosition
        const near = (yield* Effect.orDie(real.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema))).state.entities.map((e) => `${e.kind}:${Math.hypot(e.feetPosition.x - at.x, e.feetPosition.z - at.z).toFixed(1)}/${(e.feetPosition.y - at.y).toFixed(1)}:${e.healthPoints}`)
        console.log(`T ${since} at ${at.x.toFixed(1)},${at.y.toFixed(1)},${at.z.toFixed(1)} hp ${healthPoints} food ${(yield* vitals).hungerPoints} ${near.join(' ')}`)
      }
      if (healthPoints <= 0) died ??= since
      if (every > 0 && since % every === 1 && died === undefined) {
        const { x, z } = (yield* real.observe).pose.feetPosition
        const kind = EntityKind(since % (every * 2) === 1 ? 'zombie_villager' : 'spider')
        const away = x > 0 ? -7 : 7
        yield* enterMob(world, real, { kind, feetPosition: position(Math.floor(x) + away + 0.5, z >= 11 ? 69 : 64, Math.min(Math.floor(z), 9) + 0.5), healthPoints: EntityHealthPoints(kind === 'spider' ? 16 : 20), behaviour: initialBehaviourOfKind(kind) })
      }
    })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
    const result = yield* runFullRun(runtime, stores, RandomSeed(seed), { through: 'stock-meat', note: ({ type, element }) => { ready ||= type === 'element' && element === 'first-night' }, watch: () => { if (since > 2500 || died !== undefined) throw new Error('over') } }).pipe(Effect.catchDefect((defect) => Effect.succeed(String(defect))), Effect.catch((error) => Effect.succeed(String(error))))
    console.log(traced().slice(from).filter((line) => !line.startsWith('roster')).slice(0, 60).map((line) => `A ${line.slice(0, 260)}`).join('\n'))
    console.log(`HIDE=${process.env['GR3E_HIDE'] ?? '0'} HEAD=${process.env['GR3E_HEAD'] ?? '0'} every=${every} seed=${seed} ticks=${since} least=${least} healed=${healed} died=${died} ${JSON.stringify(result)}`)
  }))
})
