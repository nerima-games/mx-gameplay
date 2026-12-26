import { BlockAxis, NonNegativeTickCount, PositionAxis, blockPosition, blockTypeOfId, position, type BlockPosition } from '@nerima-games/mc-kernel'
import { craftGrid } from '@nerima-games/mc-sim'
import { Result } from 'effect'
import { entityHitboxDimensionsOf } from '../../domain/entities/entity-dimensions.js'
import { GoalStageId } from '../../domain/goal-catalog.js'
import { EYE_LEVEL_OFFSET } from '../../domain/in-memory-player.js'
import { shotTargetWithCandidate } from '../../domain/interactions/bow-shot.js'
import { DEFAULT_MELEE_REACH } from '../../domain/interactions/melee-attack.js'
import type { AutopilotDecision, AutopilotMemory } from '../decide.js'
import { freeFloor } from '../free-floor.js'
import type { AutopilotObservation } from '../observation.js'
import { betterWeapon, standBeside } from './a.js'
import { decideGroupB } from './b.js'

const flintAndSteel = Result.getOrThrow(craftGrid(2, 2, ['iron_ingot', undefined, undefined, 'flint']))
const blazePowder = Result.getOrThrow(craftGrid(1, 1, ['blaze_rod']))
const BLAZE_ROD_GOAL = 7
const ENDER_PEARL_GOAL = 13
const ATTACK_PICKUP_DISTANCE = 1.15
type Mob = AutopilotObservation['entities'][number]
type Cell = readonly [number, number, number]
type Frame = Readonly<{ cells: ReadonlyArray<Cell>; stand: Cell; inside: Cell; ignite: Cell; obsidian: number; distance: number }>
const key = ([x, y, z]: Cell) => `${x},${y},${z}`
const pos = ([x, y, z]: Cell): BlockPosition => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))

const findFrame = (observation: AutopilotObservation): Frame | undefined => {
  const feet = observation.pose.feetPosition
  const y = Math.floor(feet.y)
  const types = new Map(observation.blocks.map((b) => [key([b.position.x, b.position.y, b.position.z]), Result.getOrUndefined(blockTypeOfId(b.block))]))
  const at = (cell: Cell) => types.get(key(cell))
  const solid = (cell: Cell) => { const t = at(cell); return t !== undefined && t !== 'air' && t !== 'water' && t !== 'lava' }
  const candidates: Array<Frame> = []
  for (const axis of ['x', 'z'] as const) for (const side of [-1, 1] as const) {
    const horizontal = Math.floor(axis === 'x' ? feet.x : feet.z)
    const perpendicular = Math.floor(axis === 'x' ? feet.z : feet.x)
    const cell = (h: number, v: number, p: number): Cell => axis === 'x' ? [h, v, p] : [p, v, h]
    for (let h = horizontal - 5; h <= horizontal + 5; h += 1) for (let p = perpendicular - 5; p <= perpendicular + 5; p += 1) {
      const bottom = [cell(h + 1, y - 1, p), cell(h + 2, y - 1, p)]
      const upper = [0, 1, 2].map((dy) => cell(h, y + dy, p)).concat([0, 1, 2].map((dy) => cell(h + 3, y + dy, p)), [cell(h + 1, y + 3, p), cell(h + 2, y + 3, p)])
      const interior = [1, 2].flatMap((dh) => [0, 1, 2].map((dy) => cell(h + dh, y + dy, p)))
      const front = [cell(h + 1, y, p - 2 * side), cell(h + 1, y, p - side)]
      const cells = bottom.concat(upper)
      const inside = cell(h + 1, y, p)
      const isInside = Math.floor(feet.x) === inside[0] && Math.floor(feet.y) === inside[1] && Math.floor(feet.z) === inside[2]
      const seenObsidian = cells.filter((c) => at(c) === 'obsidian').length
      const concealedComplete = isInside && seenObsidian === 9 && at(cell(h, y, p)) === undefined
      if (!bottom.every((c) => solid(c) || (at(c) === undefined && (at([c[0], c[1] - 1, c[2]]) === undefined || solid([c[0], c[1] - 1, c[2]]))))) continue
      if (!upper.every((c) => (at(c) === undefined && (concealedComplete || solid(cell(axis === 'x' ? c[0] : c[2], c[1], p + side)))) || at(c) === 'obsidian')) continue
      if (!interior.every((c) => at(c) === undefined || at(c) === 'nether_portal')) continue
      if (!front.every((c) => at(c) === undefined && at([c[0], c[1] + 1, c[2]]) === undefined && solid([c[0], c[1] - 1, c[2]]))) continue
      const stand = front[0]!
      candidates.push({ cells, stand, inside, ignite: cell(h + 2, y + 1, p), obsidian: concealedComplete ? 10 : seenObsidian, distance: Math.hypot(stand[0] + 0.5 - feet.x, stand[2] + 0.5 - feet.z) })
    }
  }
  return candidates.sort((a, b) => b.obsidian - a.obsidian || a.distance - b.distance)[0]
}

export const decideGroupC = (memory: AutopilotMemory, observation: AutopilotObservation): AutopilotDecision => {
  const feet = observation.pose.feetPosition
  const slots = observation.storage.inventory.slots
  const count = (item: string) => slots.reduce((sum, slot) => sum + (slot?.item === item ? slot.count : 0), 0)
  const selected = memory.selected?._tag === 'Inventory' ? slots[memory.selected.slotIndex]?.item : undefined
  const action = (intent: Extract<AutopilotDecision, { _tag: 'Continue' }>['intent']): AutopilotDecision => ({ _tag: 'Continue', memory, intent })
  const hold = (item: string): AutopilotDecision | undefined => selected === item ? undefined : action({ _tag: 'Select', location: { _tag: 'Inventory', slotIndex: slots.findIndex((s) => s?.item === item) } })
  const finished = (): AutopilotDecision => ({ _tag: 'Finished', memory })
  const prerequisite = (end: string, decide: typeof decideGroupC = decideGroupC): AutopilotDecision => {
    const result = decide({ ...memory, objective: { ...memory.objective, end: GoalStageId(end) } }, observation)
    return { ...result, memory: { ...result.memory, objective: memory.objective } }
  }
  const type = (block: AutopilotObservation['blocks'][number]) => Result.getOrUndefined(blockTypeOfId(block.block))
  const nearest = (name: string) => observation.blocks.filter((b) => type(b) === name).sort((a, b) => Math.hypot(a.position.x + 0.5 - feet.x, a.position.y + 0.5 - feet.y, a.position.z + 0.5 - feet.z) - Math.hypot(b.position.x + 0.5 - feet.x, b.position.y + 0.5 - feet.y, b.position.z + 0.5 - feet.z))[0]
  const walk = ([x, y, z]: Cell) => action({ _tag: 'Walk', destination: position(PositionAxis(x + 0.5), PositionAxis(y), PositionAxis(z + 0.5)) })
  const distanceTo = (mob: Mob) => Math.hypot(mob.position.x - feet.x, mob.position.z - feet.z)
  /** The mob a blow aimed at this one lands on: a nearer one in the line of the blow takes it. */
  const struckBy = (mob: Mob) => shotTargetWithCandidate(
    observation.entities.map(({ id, kind, position: feetPosition, behaviour }) => ({ id, kind, feetPosition, behaviour })),
    position(feet.x, PositionAxis(feet.y + EYE_LEVEL_OFFSET), feet.z),
    { x: mob.position.x - feet.x, y: mob.position.y + entityHitboxDimensionsOf(mob.kind, mob.behaviour).height / 2 - feet.y - EYE_LEVEL_OFFSET, z: mob.position.z - feet.z },
    DEFAULT_MELEE_REACH,
  )?.candidate
  const fightNearest = (kind: 'blaze' | 'enderman'): AutopilotDecision => {
    const mobs = observation.entities.filter((entity) => entity.kind === kind).sort((a, b) => distanceTo(a) - distanceTo(b))
    const closest = mobs[0]
    if (closest === undefined) return { _tag: 'GaveUp', memory, reason: 'NoVisibleMob' }
    if (distanceTo(closest) > ATTACK_PICKUP_DISTANCE) return action({ _tag: 'Walk', destination: standBeside(closest, feet) })
    const { circled, ...settled } = memory
    const mob = mobs.find((entity) => distanceTo(entity) <= ATTACK_PICKUP_DISTANCE && struckBy(entity)?.id === entity.id) ?? closest
    const cover = struckBy(mob)
    // One walk around for each blow, so that a crowd too tight to open up cannot keep the player circling.
    if (cover !== undefined && cover.id !== mob.id && circled !== true) return { _tag: 'Continue', memory: { ...memory, circled: true }, intent: { _tag: 'Walk', destination: standBeside(mob, position(PositionAxis(2 * mob.position.x - cover.feetPosition.x), feet.y, PositionAxis(2 * mob.position.z - cover.feetPosition.z))) } }
    const weapon = betterWeapon(memory, observation)
    return weapon === undefined ? { _tag: 'Continue', memory: settled, intent: { _tag: 'Attack', target: mob.id } } : action({ _tag: 'Select', location: weapon })
  }
  if (memory.objective.end === 'nether-fortress') {
    if (feet.dimension !== 'nether') return prerequisite('enter-nether')
    return nearest('nether_brick') === undefined ? { _tag: 'GaveUp', memory, reason: 'NoVisibleFortress' } : finished()
  }
  if (memory.objective.end === 'defeat-blaze' || memory.objective.end === 'blaze-rods' || memory.objective.end === 'blaze-powder') {
    if (memory.objective.end === 'defeat-blaze' && count('blaze_rod') >= 1) return finished()
    if (memory.objective.end === 'blaze-rods' && count('blaze_rod') >= BLAZE_ROD_GOAL) return finished()
    if (memory.objective.end === 'blaze-powder') {
      if (count('blaze_powder') >= 1) return finished()
      if (count('blaze_rod') >= 1) return action({ _tag: 'Craft', grid: blazePowder })
    }
    if (feet.dimension !== 'nether') return prerequisite('enter-nether')
    return fightNearest('blaze')
  }
  if (memory.objective.end === 'ender-pearls') return count('ender_pearl') >= ENDER_PEARL_GOAL ? finished() : fightNearest('enderman')
  if (memory.objective.end === 'flint-and-steel') {
    if (count('flint_and_steel') > 0) return finished()
    if (count('iron_ingot') === 0) return prerequisite('smelt-iron', decideGroupB)
    if (count('flint') > 0) return action({ _tag: 'Craft', grid: flintAndSteel })
    const gravel = nearest('gravel')
    if (gravel !== undefined) return action({ _tag: 'Break', target: gravel.position })
    if (count('gravel') === 0) return { _tag: 'GaveUp', memory, reason: 'NoVisibleGravel' }
    const support = [...freeFloor(observation)].sort((a, b) => Math.hypot(a.position.x + 0.5 - feet.x, a.position.z + 0.5 - feet.z) - Math.hypot(b.position.x + 0.5 - feet.x, b.position.z + 0.5 - feet.z))[0]
    if (support === undefined) return { _tag: 'GaveUp', memory, reason: 'NoPlacementSpace' }
    return hold('gravel') ?? action({ _tag: 'Place', target: blockPosition(support.position.x, BlockAxis(support.position.y + 1), support.position.z) })
  }
  if (memory.objective.end === 'enter-nether') {
    if (feet.dimension === 'nether') return finished()
    const portal = nearest('nether_portal')
    if (observation.blocks.some((b) => type(b) === 'nether_portal' && b.position.x === Math.floor(feet.x) && b.position.z === Math.floor(feet.z) && (b.position.y === Math.floor(feet.y) || b.position.y === Math.floor(feet.y) + 1))) return action({ _tag: 'Wait', ticks: NonNegativeTickCount(20) })
    if (portal !== undefined) {
      const column = observation.blocks.filter((b) => type(b) === 'nether_portal' && b.position.x === portal.position.x && b.position.z === portal.position.z).sort((a, b) => a.position.y - b.position.y)
      return walk([portal.position.x, column[0]!.position.y, portal.position.z])
    }
    return prerequisite('portal-frame')
  }
  if (feet.dimension === 'nether' || nearest('nether_portal') !== undefined) return finished()
  const frame = findFrame(observation)
  if (frame === undefined) return { _tag: 'GaveUp', memory, reason: 'NoPlacementSpace' }
  if (count('obsidian') < 10 - frame.obsidian) return prerequisite('obsidian', decideGroupB)
  if (count('flint_and_steel') === 0) return prerequisite('flint-and-steel')
  if (Math.hypot(feet.x - (frame.stand[0] + 0.5), feet.z - (frame.stand[2] + 0.5)) > 0.35 && !(Math.floor(feet.x) === frame.inside[0] && Math.floor(feet.z) === frame.inside[2] && frame.obsidian === 10)) return walk(frame.stand)
  const at = (cell: Cell) => observation.blocks.find((b) => b.position.x === cell[0] && b.position.y === cell[1] && b.position.z === cell[2])
  const floor = frame.cells.slice(0, 2).find((c) => { const b = at(c); return b !== undefined && type(b) !== 'obsidian' })
  if (floor !== undefined) {
    const tool = ['diamond_pickaxe', 'iron_pickaxe', 'stone_pickaxe', 'wooden_pickaxe'].find((item) => count(item) > 0)
    return (tool === undefined ? undefined : hold(tool)) ?? action({ _tag: 'Break', target: pos(floor) })
  }
  const empty = frame.obsidian === 10 ? undefined : frame.cells.find((c) => at(c) === undefined)
  if (empty !== undefined) return hold('obsidian') ?? action({ _tag: 'Place', target: pos(empty) })
  if (Math.floor(feet.x) !== frame.inside[0] || Math.floor(feet.y) !== frame.inside[1] || Math.floor(feet.z) !== frame.inside[2]) return walk(frame.inside)
  return hold('flint_and_steel') ?? action({ _tag: 'UseBlock', target: pos(frame.ignite) })
}
