// Measurement only: each change below has to make at least one of its tests fail.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const T = (name) => `test/autopilot/${name}.test.ts`
const mutants = [
  ['e4-a', 'src/autopilot/dig.ts', "  if (isWet(observation, clear)) return { _tag: 'Refused' }\n  const under", '  const under', [T('decisions'), T('dig')]],
  ['e4-b', 'src/autopilot/dig.ts', 'return !holdsUp(observation, nx, y - 1, nz) ? fillStep(observation, selected, floor) : walk(nx, y, nz)', 'return walk(nx, y, nz)', [T('decisions'), T('dig')]],
  ['e4-c', 'src/autopilot/dig.ts', 'TUNNEL_SPACING = 7', 'TUNNEL_SPACING = 14', [T('decisions'), T('dig')]],
  ['e4-d', 'apps/progression-bot/full-run.ts', "'fetch-water', stage('diamond-pickaxe'),", "stage('diamond-pickaxe'),", [T('chores')]],
  ['e4-e', 'src/autopilot/chores.ts', 'if (pickaxeUses(observation) > WORN_USES', 'if (true || pickaxeUses(observation) > WORN_USES', [T('decisions'), T('chores')]],
  ['e5-a', 'apps/progression-bot/attack.ts', 'let gone = !staring', 'let gone = true', [T('fight')]],
  ['e5-b', 'apps/progression-bot/attack.ts', 'entityDimensionsOf(target.kind).height / 2', 'entityDimensionsOf(target.kind).eyeHeight', [T('fight')]],
  ['e5-c', 'src/autopilot/explore.ts', 'if (quarry !== undefined && !', 'if (false && quarry !== undefined && !', [T('fight'), T('decisions')]],
  ['e5-d', 'src/autopilot/explore.ts', "'furnace', 'nether_portal'] as const", "'furnace'] as const", [T('decisions'), T('chores')]],
  ['e6-a', 'src/domain/end-portal-travel.ts', 'BlockAxis(76)', 'BlockAxis(60)', ['test/headless-end.test.ts', T('end')]],
  ['e6-b', 'src/headless/end.ts', 'PositionAxis(ground + 1)', 'PositionAxis(64)', ['test/headless-end.test.ts']],
  ['e6-c', 'src/autopilot/explore.ts', '  const { observation, before } = from\n  const found = from.exploration.stronghold', '  const { observation, before } = from\n  if (observation.tick >= 0) return act(from, before, onward)\n  const found = from.exploration.stronghold', [T('decisions'), T('end')]],
  ['e6-d', 'src/autopilot/explore.ts', '{ x: center.x + 0.5, z: center.z + 0.5 + side * (y - PORTAL_FLOOR_Y + PORTAL_CLEARANCE) }', '{ x: center.x + 0.5 + side * (y - PORTAL_FLOOR_Y + PORTAL_CLEARANCE), z: center.z + 0.5 }', [T('decisions'), T('end')]],
]
for (const [id, file, from, to, tests] of mutants) {
  const source = readFileSync(file, 'utf8')
  if (source.split(from).length !== 2) {
    console.log(`mutant ${id}: not applied`)
    continue
  }
  writeFileSync(file, source.replace(from, () => to))
  const run = spawnSync('pnpm', ['exec', 'vitest', 'run', '--testTimeout=60000', ...tests], { encoding: 'utf8' })
  writeFileSync(file, source)
  const failed = [...new Set((run.stdout + run.stderr).split('\n').filter((line) => /^\s*FAIL /.test(line)).map((line) => line.trim()))]
  console.log(`mutant ${id}: ${run.status === 0 ? 'SURVIVED' : 'killed'}`)
  for (const line of failed) console.log(`  ${line}`)
}
