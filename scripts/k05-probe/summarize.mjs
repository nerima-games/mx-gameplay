import { readFileSync } from 'node:fs'

for (const path of process.argv.slice(2)) {
  const records = readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const initial = records.find((record) => record.type === 'trace_initial')
  const logs = records.find((record) => record.type === 'stage' && record.stage === 'logs')
  const result = records.find((record) => record.type === 'result')
  if (!initial?.nearest || !logs || result?.outcome !== 'Finished') throw new Error(`incomplete trace: ${path}`)
  const ticks = records.filter((record) => record.type === 'trace_tick' && record.tick < logs.tick)
  if (ticks.length !== logs.tick || ticks.some((tick, index) => tick.tick !== index)) throw new Error(`missing ticks: ${path}`)
  const actions = records.filter((record) => record.type === 'trace_action' && record.start < logs.tick)
  if (actions.length === 0) throw new Error(`missing actions: ${path}`)
  const walking = actions.filter((action) => action.intent._tag === 'Walk')
  let walkTicks = 0, movingTicks = 0, stationaryTicks = 0, awayTicks = 0, distance = 0
  let failedWalkTicks = 0, changedWalkTargets = 0, switchedAfterFailureTicks = 0
  for (const [index, action] of walking.entries()) {
    const target = action.intent.destination
    const runTicks = ticks.filter((tick) => tick.tick >= action.start && tick.tick < action.end)
    walkTicks += runTicks.length
    if (action.outcome._tag !== 'Completed') failedWalkTicks += runTicks.length
    for (const tick of runTicks) {
      const step = Math.hypot(tick.to.x - tick.from.x, tick.to.z - tick.from.z)
      distance += step
      if (step > 0.001) movingTicks++
      else stationaryTicks++
      const before = Math.hypot(target.x - tick.from.x, target.z - tick.from.z)
      const after = Math.hypot(target.x - tick.to.x, target.z - tick.to.z)
      if (after > before + 0.001) awayTicks++
    }
    const next = walking[index + 1]
    if (next && JSON.stringify(next.intent.destination) !== JSON.stringify(target)) {
      changedWalkTargets++
      if (action.outcome._tag !== 'Completed') switchedAfterFailureTicks += runTicks.length
    }
  }
  const byIntent = {}
  for (const action of actions) {
    const tag = action.intent._tag
    byIntent[tag] ??= { count: 0, ticks: 0 }
    byIntent[tag].count++
    byIntent[tag].ticks += Math.min(action.end, logs.tick) - action.start
  }
  console.log(JSON.stringify({ path, initial, logsTick: logs.tick, totalTicks: ticks.length, byIntent, walkTicks, movingTicks, stationaryTicks, awayTicks, distance, failedWalkTicks, changedWalkTargets, switchedAfterFailureTicks }))
  for (const action of actions) console.log(JSON.stringify({ type: 'action', start: action.start, end: action.end, intent: action.intent, from: action.from, to: action.to, outcome: action.outcome }))
}
