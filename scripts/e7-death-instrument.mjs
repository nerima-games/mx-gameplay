import { readFileSync, writeFileSync } from 'node:fs'

const edit = (path, changes) => {
  let source = readFileSync(path, 'utf8')
  for (const [before, after] of changes) {
    if (source.split(before).length !== 2) throw new Error(`Expected one match in ${path}: ${before}`)
    source = source.replace(before, after)
  }
  writeFileSync(path, source)
}

edit('apps/progression-bot/entrypoints/run-seed.ts', [
  ["import { PlayerStorageSnapshotSchema, type TimeServiceApi }", "import { PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, type TimeServiceApi }"],
  ["import { GAMEPLAY_PLAYER_STORAGE_OWNER_ID }", "import { GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID }"],
  ["  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {", `  const dealt: unknown[] = []
  const hunger = runtime.state.survivalHunger
  const originalDamage = hunger.damage
  Object.defineProperty(hunger, 'damage', { value: (input: Parameters<typeof originalDamage>[0]) => { dealt.push(input); return originalDamage(input) } })
  const tick: HeadlessRuntime['tick'] = (input) => Effect.gen(function* () {`],
  ["    yield* runtime.tick(input)\n    report(yield* Ref.get(runtime.state.goalProgress), (yield* runtime.observe).tick)", `    const before = yield* runtime.observe
    const tracing = before.tick >= 38288 && before.tick < 40289
    const healthBefore = tracing ? (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints : 0
    const prior = tracing ? (yield* Ref.get(runtime.state.playerDamages)).length : 0
    dealt.length = 0
    yield* runtime.tick(input)
    if (tracing) {
      const frame = yield* runtime.observe
      const vitals = (yield* runtime.state.survivalHunger.snapshot).vitals
      const events = (yield* Ref.get(runtime.state.playerDamages)).slice(prior)
      const hurt = vitals.healthPoints < healthBefore || events.length > 0 || dealt.length > 0
      const position = (yield* runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose.feetPosition
      const roster = hurt ? (yield* runtime.coordinator.snapshot(GAMEPLAY_ENTITIES_OWNER_ID, GameplayEntityRosterSchema)).state.entities.filter((e) => e.dimension === position.dimension && Math.hypot(e.feetPosition.x - position.x, e.feetPosition.y - position.y, e.feetPosition.z - position.z) < 24).map(({ id, kind, feetPosition }) => ({ id, kind, feetPosition })) : []
      write({ type: 'probe-tick', tick: frame.tick, vitals, position, grounded: frame.grounded, input, events, direct: dealt, roster })
    }
    report(yield* Ref.get(runtime.state.goalProgress), (yield* runtime.observe).tick)`],
])

edit('apps/progression-bot/full-run.ts', [
  ["    const optional = EVENING.includes(element)", "    options.note?.({ type: 'probe-element', element, tick: (yield* runtime.observe).tick })\n    const optional = EVENING.includes(element)"],
  ["    const built = yield* constructShelter(runtime, stores.forDimension('overworld'), { finishAfterDusk: true })", "    options.note?.({ type: 'probe-shelter-start', tick: (yield* runtime.observe).tick })\n    const built = yield* constructShelter(runtime, stores.forDimension('overworld'), { finishAfterDusk: true })"],
  ["      health = observation.vitals.healthPoints\n      return interrupt !== undefined", `      if (observation.tick >= 38289 && observation.tick <= 40289) options.note?.({ type: 'probe-interrupt', tick: observation.tick, objective, found, interrupt, answers, everything, eats, resting: { flee: observation.tick < rested, strike: outOfReach(observation), cover: observation.tick < covered }, vitals: observation.vitals, position: observation.pose.feetPosition, visible: observation.distant?.entities, smeltPhase: current.smeltPhase, poisoned: poisoned() })
      health = observation.vitals.healthPoints
      return interrupt !== undefined`],
])

edit('scripts/balance/shelter.ts', [
  ["    yield* runtime.tick(input)\n    if ((yield* drainGameplayEntityStageFaults(runtime.state)).length > 0)", `    const before = yield* runtime.observe
    if (before.tick >= 38288 && before.tick < 40289) console.log(JSON.stringify({ type: 'probe-shelter-step', tick: before.tick, intent, input }))
    yield* runtime.tick(input)
    if ((yield* drainGameplayEntityStageFaults(runtime.state)).length > 0)`],
])

edit('apps/progression-bot/main.ts', [
  ["    const before = cooking?.before ?? memory", `    if (frame.tick >= 38289 && frame.tick <= 40289) console.log(JSON.stringify({ type: 'probe-action', tick: frame.tick, objective, decision, vitals, position: player.state.pose.feetPosition }))
    const before = cooking?.before ?? memory`],
])
