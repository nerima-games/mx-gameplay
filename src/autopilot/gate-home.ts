import { BlockAxis, NonNegativeTickCount, PositionAxis, blockPosition, blockTypeOfId, position, type BlockPosition } from '@nerima-games/mc-kernel'
import { Result } from 'effect'
import type { AutopilotDecision, AutopilotMemory } from './decide.js'
import type { Chore } from './chores.js'
import { fillStep } from './dig.js'
import type { AutopilotIntent } from './intent.js'
import type { AutopilotObservation } from './observation.js'

/** Longer than it takes to go through. */
const PASSING_TICKS = NonNegativeTickCount(100)
const PASSING_ACTIONS = 60
const LIGHTINGS = 3
const GATE_REACH = 3
const WALL_HEIGHTS = [0, 1] as const

type Column = Readonly<{ x: number; z: number }>
type Feet = Readonly<{ x: number; y: number; z: number }>

const same = (a: Column, b: Column): boolean => a.x === b.x && a.z === b.z
const cellOf = (x: number, y: number, z: number): BlockPosition => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))
const go = (memory: AutopilotMemory, intent: AutopilotIntent): AutopilotDecision => ({ _tag: 'Continue', memory, intent })
const stand = ({ x, z }: Column, y: number): AutopilotIntent => ({ _tag: 'Walk', destination: position(PositionAxis(x + 0.5), PositionAxis(y), PositionAxis(z + 0.5)) })

export type WayHome = Readonly<{
  /** Whether the player stands where the gate is gone through. */
  inside: (feet: Feet) => boolean
  approach: Chore
  /** Behind blocks on both faces of the gate, light it again if it has gone out and wait to be taken through. */
  pass: Chore
}>

/** The way back through the gate of the nether that is remembered at a cell. */
export const wayHome = (known: BlockPosition): WayHome => {
  const posts = new Map<string, Column>()
  const tried: Array<Column> = []
  let columns: ReadonlyArray<Column> = [known]
  let across: Column | undefined
  const walls = new Map<Column, Array<BlockPosition>>()
  const floored = new Set<string>()
  let laying: BlockPosition | undefined
  let waited: Column | undefined
  let lightings = 0
  let actions = 0
  const seen = (observation: AutopilotObservation, wanted: string) => observation.blocks
    .filter(({ block, position: at }) => Math.max(Math.abs(at.x - known.x), Math.abs(at.z - known.z)) <= GATE_REACH && Math.abs(at.y - known.y) <= GATE_REACH && Result.getOrUndefined(blockTypeOfId(block)) === wanted)
    .map(({ position: at }) => at)
  const learn = (observation: AutopilotObservation): void => {
    for (const at of seen(observation, 'obsidian')) if (at.y >= known.y && at.y < known.y + 2) posts.set(`${at.x},${at.z}`, at)
    if (across !== undefined) return
    for (const [dx, dz] of [[1, 0], [0, 1]] as const) {
      const post = (sign: number) => [1, 2].find((step) => posts.has(`${known.x + dx * sign * step},${known.z + dz * sign * step}`))
      const before = post(-1), after = post(1)
      if (before === undefined || after === undefined || before + after !== 3) continue
      columns = [0, 1].map((step) => ({ x: known.x + dx * (step + 1 - before), z: known.z + dz * (step + 1 - before) }))
      across = { x: dz, z: dx }
      return
    }
  }
  const inside = (feet: Feet) => Math.abs(Math.floor(feet.y) - known.y) <= 1 && columns.some((column) => same(column, { x: Math.floor(feet.x), z: Math.floor(feet.z) }))
  const over = (memory: AutopilotMemory): AutopilotDecision => ({ _tag: 'GaveUp', memory, reason: 'SearchExhausted' })
  return {
    inside,
    approach: (memory, observation, _lastOutcome, sighted = observation) => {
      learn(sighted)
      const feet = observation.pose.feetPosition
      if (feet.dimension !== 'nether' || inside(feet)) return { _tag: 'Finished', memory }
      const lit = seen(sighted, 'nether_portal')
      const foot = Math.min(known.y, ...lit.map(({ y }) => y))
      const open = lit.find(({ y }) => y === foot) ?? known
      return go(memory, stand(open, foot))
    },
    pass: (memory, observation, lastOutcome) => {
      learn(observation)
      const feet = observation.pose.feetPosition
      if (feet.dimension !== 'nether') return { _tag: 'Finished', memory }
      actions += 1
      if (actions > PASSING_ACTIONS) return over(memory)
      const here = { x: Math.floor(feet.x), z: Math.floor(feet.z) }, y = Math.floor(feet.y)
      const done = lastOutcome?._tag === 'Completed'
      if (waited !== undefined && done) tried.push(waited)
      waited = undefined
      const own = columns.find((column) => same(column, here))
      if (own === undefined) return go(memory, stand(columns[0] ?? known, known.y))
      const sides = across
      const facesOf = (column: Column): Array<BlockPosition> => {
        const begun = walls.get(column)
        if (begun !== undefined || sides === undefined) return begun ?? []
        const faces = [1, -1].flatMap((side) => WALL_HEIGHTS.map((up) => cellOf(column.x + sides.x * side, y + up, column.z + sides.z * side)))
        walls.set(column, faces)
        return faces
      }
      const faces = facesOf(own)
      const lit = seen(observation, 'nether_portal')
      const untried = (column: Column) => !tried.some((other) => same(other, column))
      const wait = () => {
        waited = own
        return go(memory, { _tag: 'Wait', ticks: PASSING_TICKS })
      }
      // From within the gate nothing is seen but what of it is before the eyes, and nothing can be laid past it.
      if (lit.some((at) => same(at, here) && at.y === y + 1)) {
        if (untried(own)) return wait()
        const other = columns.find(untried)
        return other === undefined ? over(memory) : go(memory, stand(other, y))
      }
      // With nothing under it yet, the lowest one needs a floor to go onto.
      const foot = laying === undefined ? '' : `${laying.x},${laying.z}`
      if (laying !== undefined && lastOutcome !== undefined && !done && laying.y === y && !floored.has(foot)) {
        floored.add(foot)
        faces.unshift(cellOf(laying.x, y - 1, laying.z), laying)
      }
      laying = undefined
      const selected = memory.selected?._tag === 'Inventory' ? observation.storage.inventory.slots[memory.selected.slotIndex]?.item : undefined
      const next = faces[0]
      const step = next === undefined ? undefined : fillStep(observation, selected, next, true)
      if (step?._tag === 'Act') {
        if (step.intent._tag === 'Place') laying = faces.shift()
        return go(memory, step.intent)
      }
      // The faces of the other half are out of reach from this one.
      const bare = step?._tag === 'Refused' ? undefined : columns.find((column) => facesOf(column).length > 0)
      if (bare !== undefined) return go(memory, stand(bare, y))
      const open = columns.filter((column) => untried(column) && lit.some((at) => same(at, column) && at.y === y))
      if (open.includes(own)) return wait()
      if (open[0] !== undefined) return go(memory, stand(open[0], y))
      // What is left of a gate keeps it from being lit again, and would only set the player on fire.
      const flint = observation.storage.inventory.slots.findIndex((slot) => slot?.item === 'flint_and_steel')
      if (lit.length > 0 || flint < 0 || lightings >= LIGHTINGS) return over(memory)
      if (selected !== 'flint_and_steel') return go(memory, { _tag: 'Select', location: { _tag: 'Inventory', slotIndex: flint } })
      lightings += 1
      tried.length = 0
      return go(memory, { _tag: 'UseBlock', target: cellOf(here.x, y, here.z) })
    },
  }
}
