// Measurement only: going for food hurt, hungry and with nothing to eat, at once or after hiding.
import { describe, it } from '@effect/vitest'
import { blockIdOf, BlockIdSchema, EntityHealthPoints, EntityKind, InterpolationFraction, RandomSeed, StackCount } from '@nerima-games/mc-kernel'
import { itemStack } from '@nerima-games/mc-sim'
import { Effect, Option, Result } from 'effect'
import { runFullRun } from '../apps/progression-bot/full-run.js'
import { traced } from '../apps/progression-bot/main.js'
import { initialBehaviourOfKind, type MobBehaviour } from '../src/domain/entities/mob-frame.js'
import { makeInMemoryWorld } from '../src/domain/in-memory-world.js'
import { makeHeadlessRuntime, type HeadlessRuntime } from '../src/headless/runtime.js'
import { GoalStageId } from '../src/domain/goal-catalog.js'
import { position } from './support/coordinate-fixtures.js'
import { enterMob } from './support/late-mob.js'

const block = (name: Parameters<typeof blockIdOf>[0]) => Option.getOrThrow(blockIdOf(name))
const items = (stacks: ReadonlyArray<readonly [Parameters<typeof itemStack>[0], number]>) => stacks.map(([item, count]) => Result.getOrThrow(itemStack(item, StackCount(count))))
const still = { movement: { forward: 0, strafe: 0 }, jump: false, sneak: false, sprint: false }

describe('hunger', () => {
  for (const every of [0, 200, 400]) for (const seed of [1, 2]) it.effect(`attackers every ${every} ticks, seed ${seed}`, () => Effect.gen(function* () {
    const blocks = new Map<string, typeof BlockIdSchema.Type>()
    const loaded: Array<string> = []
    for (let cx = -3; cx < 3; cx += 1) for (let cz = -2; cz < 2; cz += 1) loaded.push(`${cx},${cz}`)
    // Open ground with a rock face along one side, and the herd some way off along it.
    for (let x = -48; x < 48; x += 1) for (let z = -32; z < 32; z += 1) for (let y = 58; y <= (z >= 11 ? 68 : 63); y += 1) blocks.set(`${x},${y},${z}`, block('stone'))
    const world = yield* makeInMemoryWorld<MobBehaviour>({ world: { blocks, loaded }, inventory: items([['wooden_pickaxe', 1], ['stone_sword', 1], ['crafting_table', 1], ['stick', 8], ['furnace', 1], ['coal', 8], ['dirt', 16]]), spawnPose: { feetPosition: position(0.5, 64, 10.5), yawRadians: 0, pitchRadians: 0 } })
    yield* world.time.setTimeOfDay(InterpolationFraction(0.3))
    const stores = { forDimension: () => world.chunkStore }
    const real = yield* makeHeadlessRuntime(world, RandomSeed(seed), stores)
    const vitals = Effect.map(real.state.survivalHunger.snapshot, (hunger) => hunger.vitals)
    for (let tick = 0; tick < 20; tick += 1) yield* real.tick(still)
    for (let report = 0; report < 80 && (yield* vitals).hungerPoints > 15; report += 1) {
      yield* real.state.survivalHunger.submit({ _tag: 'sprint', distance: 40 })
      for (let tick = 0; tick < 10; tick += 1) yield* real.tick(still)
    }
    yield* real.state.survivalHunger.damage({ amount: (yield* vitals).healthPoints - 11, cause: 'generic' })
    for (const [x, z] of [[-34, 4], [-36, 0], [34, 2], [36, -4], [-30, -20], [30, -22]] as const) yield* enterMob(world, real, { kind: EntityKind('cow'), feetPosition: position(x, 64, z), healthPoints: EntityHealthPoints(10), behaviour: initialBehaviourOfKind(EntityKind('cow')) })
    let since = 0
    let least = 20
    let fed: number | undefined
    let died: number | undefined
    const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {
      yield* real.tick(input)
      since += 1
      const { healthPoints, hungerPoints } = yield* vitals
      least = Math.min(least, healthPoints)
      if (hungerPoints >= 18) fed ??= since
      if (healthPoints <= 0) died ??= since
      if (since % 400 === 1) {
        const at = (yield* real.observe).pose.feetPosition
        console.log(`T ${since} at ${at.x.toFixed(1)},${at.y.toFixed(1)},${at.z.toFixed(1)} hp ${healthPoints} food ${hungerPoints}`)
      }
      if (every > 0 && since % every === 1 && died === undefined) {
        const { x, z } = (yield* real.observe).pose.feetPosition
        const kind = EntityKind(since % (every * 2) === 1 ? 'zombie_villager' : 'spider')
        yield* enterMob(world, real, { kind, feetPosition: position(Math.floor(x) + (x > 0 ? -7 : 7) + 0.5, z >= 11 ? 69 : 64, Math.min(Math.floor(z), 9) + 0.5), healthPoints: EntityHealthPoints(kind === 'spider' ? 16 : 20), behaviour: initialBehaviourOfKind(kind) })
      }
    })
    const runtime: HeadlessRuntime = Object.create(real, { tick: { value: tick, enumerable: true } })
    const result = yield* runFullRun(runtime, stores, RandomSeed(seed), { through: GoalStageId('stone-pickaxe'), watch: () => { if (since > 6000 || died !== undefined) throw new Error('over') } }).pipe(Effect.catchDefect((defect) => Effect.succeed(String(defect))), Effect.catch((error) => Effect.succeed(String(error))))
    console.log(traced().filter((line) => !line.startsWith('roster')).slice(-40).map((line) => `A ${line.slice(0, 260)}`).join('\n'))
    console.log(`HUNT=${process.env['GR3E_HUNT'] ?? 'go'} every=${every} seed=${seed} ticks=${since} least=${least} fed=${fed} died=${died} left=${JSON.stringify(yield* vitals)} ${JSON.stringify(result)}`)
  }))
})
