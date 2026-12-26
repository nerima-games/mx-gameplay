// Measurement only: each change below has to make at least one of its tests fail.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const T = (name) => `test/autopilot/${name}.test.ts`
const [shard, shards] = (process.argv[2] ?? '0/1').split('/').map(Number)
const every = [
  ['e4-a', 'src/autopilot/dig.ts', "  if (isWet(observation, clear)) return { _tag: 'Refused' }\n  const under", '  const under', [T('decisions'), T('dig')]],
  ['e4-b', 'src/autopilot/dig.ts', 'return !holdsUp(observation, nx, y - 1, nz) ? fillStep(observation, selected, floor) : walk(cellAt(nx, y, nz))', 'return walk(cellAt(nx, y, nz))', [T('decisions'), T('dig')]],
  ['e4-c', 'src/autopilot/dig.ts', 'TUNNEL_SPACING = 7', 'TUNNEL_SPACING = 14', [T('decisions'), T('dig')]],
  ['e4-d', 'apps/progression-bot/full-run.ts', "'fetch-water', stage('diamond-pickaxe'),", "stage('diamond-pickaxe'),", [T('chores')]],
  ['e4-e', 'src/autopilot/dig.ts', '<= WORN_USES', '<= -1', [T('decisions'), T('chores')]],
  ['e5-a', 'apps/progression-bot/attack.ts', 'let gone = !staring', 'let gone = true', [T('fight')]],
  ['e5-b', 'apps/progression-bot/attack.ts', 'entityDimensionsOf(found.kind).height / 2', 'entityDimensionsOf(found.kind).eyeHeight', [T('fight')]],
  ['e5-c', 'src/autopilot/explore.ts', 'if (quarry !== undefined && !', 'if (false && quarry !== undefined && !', [T('fight'), T('decisions')]],
  ['e5-d', 'src/autopilot/explore.ts', "'furnace', 'nether_portal'] as const", "'furnace'] as const", [T('decisions'), T('chores')]],
  ['e5-e', 'src/autopilot/explore.ts', 'apart(observation, seenBy(observation, updated))', 'seenBy(observation, updated)', [T('decisions')]],
  ['e5-f', 'apps/progression-bot/full-run.ts', "if (resting.cover !== true && needsCover(observation, memory)) return 'cover'", '', [T('decisions')]],
  ['e5-g', 'src/autopilot/chores.ts', "phase = open === undefined ? 'rest' : 'out'", "phase = 'rest'", [T('decisions')]],
  ['e5-h', 'src/autopilot/explore.ts', 'crossing ? previous.best : next.best', 'crossing ? previous.best : ExplorationDistance(distance)', [T('decisions')]],
  ['e5-i', 'apps/progression-bot/walk.ts', '? NETHER_PITCH : 0', '? 0 : 0', [T('fight')]],
  ['e6-a', 'src/domain/end-portal-travel.ts', 'BlockAxis(76)', 'BlockAxis(60)', ['test/headless-end.test.ts', T('end')]],
  ['e6-b', 'src/headless/end.ts', 'PositionAxis(ground + 1)', 'PositionAxis(64)', ['test/headless-end.test.ts']],
  ['e6-c', 'src/autopilot/explore.ts', '  const { observation, before } = from\n  const found = from.exploration.stronghold', '  const { observation, before } = from\n  if (observation.tick >= 0) return act(from, before, onward)\n  const found = from.exploration.stronghold', [T('decisions'), T('end')]],
  ['e6-d', 'src/autopilot/explore.ts', '{ x: center.x + 0.5, z: center.z + 0.5 + side * (y - PORTAL_FLOOR_Y + PORTAL_CLEARANCE) }', '{ x: center.x + 0.5 + side * (y - PORTAL_FLOOR_Y + PORTAL_CLEARANCE), z: center.z + 0.5 }', [T('decisions'), T('end')]],
  ['e6-e', 'src/autopilot/explore.ts', 'PositionAxis(frame.position.y), PositionAxis(center.z + 0.5))', 'PositionAxis(frame.position.y), PositionAxis(center.z + 2.5))', [T('decisions'), T('end')]],
  ['e4-f', 'src/autopilot/dig.ts', ': fillStep(observation, selected, blockPosition(BlockAxis(nx), BlockAxis(y - 1), BlockAxis(nz)))', ": { _tag: 'Refused' }", [T('decisions'), T('dig')]],
  ['e4-g', 'src/autopilot/explore.ts', 'const { shifts: _shifts, ...deeper } = stairs', 'const deeper = stairs', [T('decisions')]],
  ['e4-h', 'src/autopilot/explore.ts', "last?.intent._tag === 'Select' && last.tick === observation.tick) {", 'false) {', [T('decisions')]],
  ['e4-i', 'src/autopilot/dig.ts', 'EDGE_SIGHT = 0.54', 'EDGE_SIGHT = 0.56', [T('decisions')]],
  ['e4-j', 'src/autopilot/observation.ts', 'level - y < GROUND_EPSILON', 'level === y', [T('bot')]],
  ['e5-j', 'src/autopilot/explore.ts', "\n  return takeStairs(context, 'down', underWay(stairs) ?", "\n  return takeStairs(context, 'down', stairs.refused > 0 ?", [T('decisions')]],
  ['e6b-a', 'apps/progression-bot/full-run.ts', 'decideFlee(CREEPERS, SHAKEN_OFF_DISTANCE)', 'decideFlee(CREEPERS)', [T('decisions')]],
  ['e6b-b', 'apps/progression-bot/walk.ts', '!met.includes(id)', 'false', [T('fight')]],
  ['e6-f', 'src/autopilot/explore.ts', "\n    return takeStairs(context, 'down', underWay(stairs) ?", "\n    return takeStairs(context, 'down', stairs.refused > 0 ?", [T('decisions')]],
  ['e5-k', 'src/autopilot/chores.ts', "return evaded._tag === 'Finished' ?", 'return true ?', [T('decisions')]],
  ['e5-l', 'src/autopilot/explore.ts', 'const deepest = stairs === undefined ? level :', 'const deepest = false ? level :', [T('decisions')]],
  ['e6-g', 'src/autopilot/explore.ts', 'if (frame === undefined || outside)', 'if (frame === undefined)', [T('decisions'), T('end')]],
  ['e6b-c', 'src/autopilot/explore.ts', ' && enclosed(from.observation))) return { climb }', ')) return { climb }', [T('decisions')]],
  ['e5-m', 'src/autopilot/chores.ts', "if (away === undefined) return { _tag: 'GaveUp', memory, reason: 'SearchExhausted' }", "if (away === undefined) return { _tag: 'Finished', memory }", [T('decisions')]],
  ["e5-n", "apps/progression-bot/walk.ts", "(hurt || tick >= WALK_TICK_LIMIT)", "(tick >= WALK_TICK_LIMIT)", [T('fight')]],
  ["e5-o", "apps/progression-bot/attack.ts", "!touching && !hurt && (", "!touching && (", [T('fight')]],
  ["e5-p", "apps/progression-bot/attack.ts", "if (staring && gone && !hurt)", "if (staring && gone)", [T('fight')]],
  ["e5-q", "apps/progression-bot/attack.ts", "    if (yield* struck) return\n", "", [T('fight')]],
  ["e5-r", "apps/progression-bot/blows.ts", ": HEAVY_BLOW - HEALED", ": HEAVY_BLOW", [T('fight')]],
  ["e5-s", "src/autopilot/explore.ts", "soonest === undefined ? exhausted(context) :", "soonest === undefined || nether ? exhausted(context) :", [T('decisions')]],
  ["e5-t", "apps/progression-bot/full-run.ts", "SETBACK_LIMIT = 40", "SETBACK_LIMIT = 41", [T('chores')]],
  ["e5-u", "src/autopilot/explore.ts", "led === undefined || led.startsWith('block:')", "led === undefined", [T('decisions')]],
  ['e5-w', 'test/autopilot/chores.test.ts', '=== 190) visitor = yield* Effect.orDie(arrive)', "=== 190) visitor = (yield* world.entities.spawn({ kind: EntityKind('zombie'), feetPosition: position(6.5, 64, 8.5), healthPoints: EntityHealthPoints(20), behaviour: hostileMobSnapshot(undefined) })).id", [T('chores')]],
  ['e5-x', 'apps/progression-bot/full-run.ts', '(inForce(observation.tick) && nearestThreat(observation, ENDERMEN, COMPANY_DISTANCE) !== undefined) || ', '', [T('decisions')]],
  ['e5-y', 'src/autopilot/chores.ts', 'if (met || !inForce(observation.tick)) {', 'if (true) {', [T('decisions')]],
  ['e5-z', 'apps/progression-bot/full-run.ts', 'decideFlee(ENDERMEN, COMPANY_DISTANCE)', 'decideFlee(ENDERMEN)', [T('decisions')]],
  ['e5-za', 'apps/progression-bot/full-run.ts', 'const step = clear(...seen)', 'const step = further(...seen)', [T('decisions')]],
  ['e5-zb', 'apps/progression-bot/full-run.ts', 'enderman(met) ? shunEndermen', 'false ? shunEndermen', [T('decisions')]],
  ['e5-zc', 'src/autopilot/chores.ts', 'NETHER_MEAT_STOCK = 24', 'NETHER_MEAT_STOCK = 8', [T('decisions')]],
  ['e5-zd', 'src/autopilot/chores.ts', 'FLEE_WALKS = 40', 'FLEE_WALKS = 41', [T('decisions')]],
  ['e5-zf', 'src/autopilot/chores.ts', 'met ||= threat !== undefined', 'met = threat !== undefined', [T('decisions'), T('fight')]],
  ['e5-zg', 'src/autopilot/dig.ts', "'dirt', 'netherrack', 'cobblestone'", "'dirt', 'cobblestone'", [T('decisions')]],
  ['e5-zh', 'src/autopilot/dig.ts', 'FILL_STOCK = 64', 'FILL_STOCK = 63', [T('decisions')]],
  ['e5-zi', 'src/autopilot/dig.ts', 'allowed(at) && !isWet(observation, [[at.x, at.y, at.z]])', 'allowed(at)', [T('decisions')]],
  ['e5-zj', 'src/autopilot/explore.ts', "if (gathering._tag === 'Act') return act({ ...context, exploration: begun }", "if (gathering._tag === 'None') return act({ ...context, exploration: begun }", [T('decisions')]],
  ['e5-zk', 'src/autopilot/explore.ts', 'ExplorationKey(`reach:wall:${cellKey(cell)}`)', 'ExplorationKey(`wall:${cellKey(cell)}`)', [T('decisions')]],
  ['e5-zl', 'src/autopilot/explore.ts', 'if (left === undefined) return restarted', 'return restarted', [T('decisions')]],
  ['e5-zm', 'src/autopilot/explore.ts', 'INTERRUPTION_TICKS = 200', 'INTERRUPTION_TICKS = 20_000', [T('decisions')]],
  ['e5-zn', 'src/autopilot/explore.ts', '...(highest === undefined ? {} : { highest }) }', '}', [T('decisions')]],
  ['e5-zo', 'src/autopilot/explore.ts', 'Math.min(times + 1, ARRIVAL_LIMIT)', 'times + 1', [T('decisions')]],
  ['e5-zp', 'src/autopilot/explore.ts', 'ARRIVAL_LIMIT = 2', 'ARRIVAL_LIMIT = 1', [T('decisions')]],
  ['e5-zq', 'src/autopilot/explore.ts', 'nether && here !== counted.region', 'nether', [T('decisions')]],
  ['e5-ze', 'apps/progression-bot/full-run.ts', "  'stock-nether-meat', stage('enter-nether')", "  'stock-meat', stage('enter-nether')", [T('chores')]],
  ["e5-v", "src/autopilot/explore.ts", "SHUN_TICKS = 1200", "SHUN_TICKS = 600", [T('decisions')]],
  ["e6-h", "src/autopilot/stages/d.ts", "x: entity.position.x - origin.x, z: entity.position.z - origin.z", "x: entity.position.x - feet.x, z: entity.position.z - feet.z", [T('end')]],
  ['e5-zr', 'src/autopilot/explore.ts', 'KILL_LIMIT = 40', 'KILL_LIMIT = 41', [T('decisions')]],
  ['e5-zs', 'src/autopilot/explore.ts', 'reduce<number>((sum, came) => sum + came, kills)', 'reduce<number>((sum, came) => sum + came, 0)', [T('decisions')]],
  ['e5-zt', 'src/autopilot/explore.ts', 'kills: killsAfter(exploration.progress, outcome)', 'kills: killsAfter(exploration.progress, undefined)', [T('decisions')]],
  ['e5-zu', 'apps/progression-bot/attack.ts', 'CHASE_TICKS = 300', 'CHASE_TICKS = 0', [T('fight')]],
  ['e5-zv', 'apps/progression-bot/attack.ts', 'staring && gone ?', 'staring ?', [T('fight')]],
  ['e6c-a', 'src/autopilot/dig.ts', '[nx, y + 1, nz], [nx, y + 2, nz]]', '[nx, y + 2, nz], [nx, y + 1, nz]]', [T('dig')]],
  ['e6c-b', 'src/autopilot/explore.ts', "step.intent._tag === 'Break' && barred(blockKey(step.intent.target)))) {", 'false)) {', [T('decisions')]],
  ['e6d-a', 'apps/progression-bot/attack.ts', 'if (staring && !gone) {', 'if (false && !gone) {', [T('fight')]],
  ['e6d-b', 'src/autopilot/chores.ts', 'NETHER_MEAT_STOCK = 24', 'NETHER_MEAT_STOCK = 23', [T('decisions')]],
  ['e5-zw', 'apps/progression-bot/attack.ts', 'STANCES[blocked] ?? stance', 'STANCES[attempt] ?? stance', [T('fight')]],
  ['e5-zx', 'apps/progression-bot/attack.ts', "sight.success === 'Seen' && !hasJumped(before, target.place())", "sight.success === 'Seen'", [T('fight')]],
  ['e5-zy', 'apps/progression-bot/attack.ts', 'blocked += 1', 'blocked += 0', [T('fight')]],
  ['v4-a', 'apps/progression-bot/full-run.ts', "  if (!resting.strike && strikesFirst(observation)) return 'strike'\n", '', [T('decisions')]],
  ['v4-b', 'apps/progression-bot/full-run.ts', "strikes(seen) ? { _tag: 'Finished', memory }", "false ? { _tag: 'Finished', memory }", [T('decisions'), T('chores')]],
  ['v4-c', 'apps/progression-bot/attack.ts', 'const touching = TOUCHING.includes(found.kind)', 'const touching = false', [T('fight')]],
  ['v4-d', 'apps/progression-bot/full-run.ts', 'BLOW_CLEARANCE = ExplorationDistance(5)', 'BLOW_CLEARANCE = ExplorationDistance(1)', [T('decisions')]],
  ['v7-a', 'src/autopilot/fortress.ts', 'types.get(cellKey(x, y + 2, z)) !== undefined ? -1 :', 'false ? -1 :', [T('fortress')]],
  ['v7-b', 'src/autopilot/fortress.ts', 'new Map([...typesOf(observation.distant ?? { blocks: [] }), ...types])', 'types', [T('fortress')]],
  ['v7-c', 'apps/progression-bot/place.ts', 'off <= CLEAR_DISTANCE', 'off >= 0', [T('fortress')]],
  ['v7-d', 'src/autopilot/fortress.ts', '=== undefined ? walk(cellAt(x, y - 1, z))', "=== 'air' ? walk(cellAt(x, y - 1, z))", [T('fortress')]],
  ['v6-a', 'src/autopilot/chores.ts', "count(observation, 'raw_iron') < short", "count(observation, 'raw_iron') < 1", [T('decisions')]],
  ['v6-b', 'src/autopilot/chores.ts', 'const load = Math.min(count(observation, input), limit)', 'const load = count(observation, input)', [T('decisions')]],
  ['v6-d', 'src/headless/inventory-move.ts', "if (result._tag !== 'Equipped') return { _tag: 'Unavailable' } as const", '', [T('inventory-move')]],
  ['v5-a', 'apps/progression-bot/walk.ts', 'hungerPoints > EAT_HUNGER', 'hungerPoints >= EAT_HUNGER', [T('walk')]],
  ['v5-b', 'apps/progression-bot/walk.ts', "_tag: sprint ? 'sprint' : 'walk'", "_tag: 'sprint'", [T('walk')]],
  ['v5-c', 'src/autopilot/chores.ts', "[...COOKED_MEATS, 'rotten_flesh']", "['rotten_flesh', ...COOKED_MEATS]", [T('decisions')]],
  ['v5-d', 'src/autopilot/explore.ts', "&& !(last.intent._tag === 'Walk' && last.key.startsWith('region:'))", '', [T('decisions')]],
  ['v7-e', 'src/autopilot/fortress.ts', 'if (fortress.shut < SHUT_CELLS) {', 'if (fortress.shut < 1) {', [T('fortress')]],
  ['v7-f', 'src/autopilot/fortress.ts', 'middle === undefined ? foot : roundShut(middle, foot, x, z)', 'foot', [T('fortress')]],
  ['v7-h', 'src/autopilot/explore.ts', "return outOfFortress(given) ?? searchSurface(given, seen, { kinds: ['blaze'] })", 'return outOfFortress(given)', [T('explore')]],
  ['v7-g', 'src/autopilot/fortress.ts', 'if (roof !== undefined && y < roof) return', 'if (roof !== undefined && y < 0) return', [T('fortress')]],
  ['v7-i', 'apps/progression-bot/place.ts', 'onRoof ? LEAN_DISTANCES : []', 'LEAN_DISTANCES', [T('place')]],
  ['v7-j', 'apps/progression-bot/place.ts', 'onRoof ? LEAN_DISTANCES : []', '[]', [T('fortress')]],
  ['v7-k', 'apps/progression-bot/place.ts', ' && intent.target.y < Math.floor(feet.y) - 1\n', '\n', [T('place')]],
  ['v6-e', 'src/autopilot/dig.ts', '[usable, pickaxesOf(observation, false)]', '[usable]', [T('dig')]],
  ['v6-f', 'src/autopilot/dig.ts', '>= CUT_LIMIT_SECS', '>= 99', [T('dig')]],
  ['v6-g', 'src/autopilot/dig.ts', 'filter(({ item }) => mines(item, block))', 'filter(() => true)', [T('dig')]],
  ['v6-h', 'src/autopilot/dig.ts', 'usesLeft(observation, slotIndex) - (kept ? reserve : 0)', 'usesLeft(observation, slotIndex)', [T('dig')]],
  ["v9-a", "apps/progression-bot/full-run.ts", "decideRetreat(interrupted.exploration!.stairs!.heading), { exploring: false })", "decideRetreat(interrupted.exploration!.stairs!.heading), { exploring: false, answers: DANGERS })", [T('dangers')]],
  ["v9-b", "apps/progression-bot/full-run.ts", "attempt(meal, decideSparePickaxe)", "attempt(meal, decideSparePickaxe, { answers: DANGERS })", [T('chores')]],
  ["v9-c", "apps/progression-bot/full-run.ts", " && standing(seen) === missed.at", "", [T('dangers')]],
  ["v9-d", "apps/progression-bot/full-run.ts", "attempt(objective, chore, { exploring })", "attempt(objective, chore, { exploring, answers: DANGERS })", [T('dangers')]],
  ["v9-e", "src/autopilot/chores.ts", "<= EAT_HEALTH ? EMERGENCY_MEATS : []", "<= EAT_HEALTH ? [] : []", [T('dangers')]],
  ["v9-f", "src/autopilot/chores.ts", "<= EAT_HEALTH ? EMERGENCY_MEATS : []", "<= 20 ? EMERGENCY_MEATS : []", [T('decisions')]],
  ["v9-g", "src/autopilot/chores.ts", "[...COOKED_MEATS, ...raw, 'rotten_flesh' as const]", "[...COOKED_MEATS, 'rotten_flesh' as const, ...raw]", [T('decisions')]],
  ["v9-h", "src/autopilot/explore.ts", "!floods(observation, at) && ", "", [T('decisions')]],
  ["v9-i", "src/autopilot/explore.ts", "=> !floods(observation, at) && (exploration.banned[columnKey('tunnel', at)] ?? 0) <= observation.tick", "=> !floods(observation, at)", [T('decisions')]],
  ["v9-j", "src/autopilot/explore.ts", "walls.map((wall) => cut(observation, inHand(context), false, wall.position))", "walls.map((wall) => ({ _tag: 'Act' as const, intent: { _tag: 'Break' as const, target: wall.position } }))", [T('decisions')]],
  ["v9-k", "src/autopilot/explore.ts", "recuts < RECUT_LIMIT", "recuts <= RECUT_LIMIT", [T('decisions')]],
  ["v9-l", "src/autopilot/explore.ts", "const { shifts: _shifts, recuts: _recuts, ...deeper }", "const { shifts: _shifts, ...deeper }", [T('decisions')]],
  ["v9-m", "src/autopilot/explore.ts", " || shifts > 0 || ahead > 0", " || shifts > 0", [T('decisions')]],
  ["v9-n", "src/autopilot/explore.ts", "RECUT_DISTANCE = 32", "RECUT_DISTANCE = 8", [T('decisions')]],
  ["v9-o", "src/headless/runtime.ts", "    yield* Ref.set(sim.sneakIntent, input.sneak)\n", "", ["test/headless-runtime.test.ts"]],
  ["v9-p", "src/headless/runtime.ts", "    yield* Ref.set(sim.sneakIntent, input.sneak)\n", "", [T('place')]],
  ["v9-q", "apps/progression-bot/place.ts", "sneak ? SNEAK_DISTANCES : onRoof", "onRoof", [T('place')]],
  ["v9-r", "apps/progression-bot/place.ts", "...idle, sneak, movement", "...idle, movement", [T('place')]],
  ["v8-k", "src/autopilot/chores.ts", "BACK_STEPS = 4", "BACK_STEPS = 1", [T('fight')]],
  ["v8-l", "src/autopilot/chores.ts", "(steps === 1 || solid(cx, cy - 1, cz))", "true", [T('decisions')]],
  ["v9-t", "apps/progression-bot/place.ts", "SNEAK_DISTANCES = [0.35]", "SNEAK_DISTANCES = [0.6]", [T('place')]],
  ["v4r-a", "apps/progression-bot/headless-executor.ts", "if ((yield* struck) && tick + 1 < intent.ticks) return { _tag: 'TimedOut' } as const", "if (yield* struck) return { _tag: 'Completed' } as const", [T('chores'), T('fight')]],
  ["v4r-b", "apps/progression-bot/headless-executor.ts", "(yield* struck) && tick + 1 < intent.ticks", "(yield* struck)", [T('chores')]],
  ["v4r-c", "apps/progression-bot/main.ts", "memory: cooking?.before ?? memory, observation", "memory, observation", [T('chores')]],
  ["v4r-d", "apps/progression-bot/main.ts", "cooking = cutShort && ", "cooking = false && ", [T('chores')]],
  ['v8-b', 'apps/progression-bot/full-run.ts', 'shut(...seen) ?? away(...seen)', 'away(...seen)', [T('decisions')]],
  ['v8-c', 'apps/progression-bot/full-run.ts', 'shut(...seen) ?? away(...seen)', 'away(...seen)', [T('fight')]],
  ['v8-d', 'src/autopilot/chores.ts', 'if (!walled || crowded || failed) {', 'if (!walled || failed) {', [T('decisions')]],
  ['v8-e', 'src/autopilot/chores.ts', 'if (!walled && !foot) return undefined', 'if (!walled) return undefined', [T('decisions')]],
  ['v8-f', 'src/autopilot/chores.ts', 'SHUT_ACTIONS = 12', 'SHUT_ACTIONS = 13', [T('decisions')]],
  ['v8-g', 'src/autopilot/dig.ts', "candidate === 'cobblestone' && !urgent ? PICKAXE_STONES : 0", '0', [T('decisions')]],
  ['v8-h', 'src/autopilot/dig.ts', 'uses.slice(spared ? 1 : 0)', 'uses.slice(0)', [T('decisions')]],
  ['v8-i', 'src/autopilot/explore.ts', "last.intent._tag !== 'Place' && last.intent._tag !== 'Select') stairs", "last.intent._tag !== 'Place') stairs", [T('decisions')]],
  ['v8-j', 'src/autopilot/explore.ts', "|| barred(step.intent._tag === 'Break' ? blockKey(step.intent.target) : key)) continue", ') continue', [T('decisions')]],
]
const only = (process.argv[3] ?? '').split(',')
const mutants = every.filter(([id], index) => index % shards === shard && only.some((prefix) => id.startsWith(prefix)))
console.log(`shard ${shard} of ${shards}: ${mutants.length} of ${every.length} mutants`)
const testsPassing = (tests) => {
  const run = spawnSync('pnpm', ['exec', 'vitest', 'run', '--testTimeout=60000', ...tests], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' } })
  const lines = (run.stdout + run.stderr).replace(/\x1b\[[0-9;]*m/g, '').split('\n')
  const failed = [...new Set(lines.filter((line) => /^\s*FAIL /.test(line)).map((line) => line.trim()))]
  return { status: run.status, lines, failed }
}
const baseline = testsPassing([...new Set(mutants.flatMap(([, , , , tests]) => tests))])
console.log(`baseline: exit ${baseline.status}`)
for (const line of baseline.status === 0 ? [] : baseline.lines.slice(-200)) console.log(`  ${line}`)
const broken = new Set(baseline.failed)
for (const [id, file, from, to, tests] of mutants) {
  const source = readFileSync(file, 'utf8')
  if (source.split(from).length !== 2) {
    console.log(`mutant ${id}: not applied`)
    continue
  }
  writeFileSync(file, source.replace(from, () => to))
  const { status, lines, failed } = testsPassing(tests)
  writeFileSync(file, source)
  const caught = failed.filter((line) => !broken.has(line))
  console.log(`mutant ${id}: ${caught.length > 0 ? 'killed' : status === 0 ? 'SURVIVED' : 'UNCLEAR'}`)
  for (const line of caught.length > 0 || status === 0 ? caught : lines.slice(-30)) console.log(`  ${line}`)
}
