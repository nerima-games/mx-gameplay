/**
 * A whole run: a written list of goal stages and chores, taken one at a time,
 * with eating, fleeing and the night allowed to interrupt.
 */
import { NonNegativeTickCount, type PositionAxis, type RandomSeed, type SimulationTick } from '@nerima-games/mc-kernel'
import { isNight, PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, timeOfDay } from '@nerima-games/mc-sim'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'
import { constructShelter } from '../../scripts/balance/shelter.js'
import { afloat, attackerInReach, decideEat, decideFetchWater, decideFindFood, decideFlee, decidePack, decideReturnTo, decideEyes, decideHoleUp, decideShutOut, decideTakeCover, decideSleep, decideTakeBed, carriesBed, wantsBed, decideWallIn, canHeal, HEALED, sniperInRange, joinedBy, leaveQuarry, decideLeaveNether, decideSparePickaxe, decideSpareSwords, decideIronArmor, decideStockMeat, decideStockNetherMeat, decideStrike, decideTidy, isCrowded, resumeElsewhere, EAT_HEALTH, EAT_HUNGER, FED_HUNGER, hasMeal, forgetStairs, isArmed, keepStairs, nearestThreat, nextElementMemory, resumeElement, resumePhases, wantsSparePickaxe, decideRetreat, turnStairs, type Chore } from '../../src/autopilot/chores.js'
import { startAutopilot, type AutopilotMemory, type AutopilotObjective } from '../../src/autopilot/decide.js'
import { buriedCell, HEADINGS, stairStep, type Heading } from '../../src/autopilot/dig.js'
import { COMPANY_DISTANCE, countKill, ExplorationDistance, shunEndermen, shunSide, startExploration } from '../../src/autopilot/explore.js'
import type { AutopilotObservation } from '../../src/autopilot/observation.js'
import { decideBed, DRAIN_LIMIT_TICKS } from '../../src/autopilot/stages/b.js'
import { dayPhase, NIGHT_START_FRACTION } from '../../src/domain/day-night.js'
import { HOSTILE_KINDS } from '../../src/domain/entities/mob-frame.js'
import { MOB_MOVEMENT_POLICIES, OVERWORLD_ECOSYSTEM_HOSTILE_KINDS } from '../../src/domain/mob/mob-ecosystem.js'
import { GoalStageId } from '../../src/domain/goal-catalog.js'
import type { HeadlessRuntime } from '../../src/headless/runtime.js'
import { GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID } from '../../src/stages/gameplay-owner-registrations.js'
import { countBlows } from './blows.js'
import { makeBotSession, runProgressionBot, type BotSession } from './main.js'
import { recordProbe } from '../../scripts/balance/e7-probe.js'
import { CREEPER_DISTANCE } from './walk.js'

export type RunElement = GoalStageId | 'first-night' | 'stock-meat' | 'stock-nether-meat' | 'pack' | 'fetch-water' | 'iron-armor' | 'spare-swords' | 'eyes' | 'leave-nether'

const stage = (id: string): GoalStageId => GoalStageId(id)

export const RUN_ELEMENTS: ReadonlyArray<RunElement> = [
  stage('stone-pickaxe'), stage('stone-sword'), stage('cook-meat'), 'pack',
  stage('shelter-or-bed'), 'first-night', 'stock-meat', 'pack',
  stage('iron-pickaxe'), stage('bucket'), 'iron-armor', 'spare-swords', 'fetch-water', stage('diamond-pickaxe'), stage('obsidian'), stage('flint-and-steel'),
  'stock-nether-meat', stage('enter-nether'), stage('blaze-rods'), stage('ender-pearls'), 'eyes', 'leave-nether',
  stage('insert-eye'), stage('enter-end'), stage('defeat-dragon'), stage('return-portal'),
]

/** What is only worth doing until the first night: wool for a bed, and wood while trees are at hand. The wood is seen to again later. */
const EVENING: ReadonlyArray<RunElement> = ['pack', stage('shelter-or-bed')]

const CHORES: Readonly<Record<string, Chore>> = { 'stock-meat': decideStockMeat, 'stock-nether-meat': decideStockNetherMeat, pack: decidePack, 'shelter-or-bed': decideBed, 'fetch-water': decideFetchWater, 'iron-armor': decideIronArmor, 'spare-swords': decideSpareSwords, eyes: decideEyes, 'leave-nether': decideLeaveNether }

/** The shelter has to be closed before night, and building it takes a while. */
const SHELTER_LEAD_TICKS = 1200
const FLEE_HEALTH = 8
/** Nearer than this, a creeper could light its fuse before a blow at something else is over. */
const BLOW_CLEARANCE = ExplorationDistance(5)
/** Of several nearer than this, a second is there before the first is struck down. */
const PACK_DISTANCE = ExplorationDistance(8)
/** From here an attacker would be at the blocks around the player before they had healed behind them. */
const PURSUIT_DISTANCE = ExplorationDistance(16)
/** A creeper follows a player up to 16 blocks off. */
const SHAKEN_OFF_DISTANCE = ExplorationDistance(17)
/** A flight that got nowhere is not tried again for this long. */
const FLEE_REST_TICKS = 100
/** A blow that could not land is not tried again for this long. */
const STRIKE_REST_TICKS = 40
/** A pickaxe that could not be made is not tried again for this long. */
const TOOL_REST_TICKS = 100
/** Something to eat that was not found, or room that could not be made, is not tried for again for this long. */
const HUNT_REST_TICKS = 6000
const TIDY_REST_TICKS = 200
/** As far as creatures are seen. */
const SIGHT = ExplorationDistance(40)
/** Cover that was looked for is not looked for again for this long. */
const COVER_REST_TICKS = 20
/** The undead under the open sky have burnt by this long after sunrise. */
const SUNRISE_TICKS = 600
/** Well below the level a staircase was begun on, the sky does not matter any more. */
const UNDERGROUND_DEPTH = 10
const WAIT_TICKS = 200
/** Losing this much between two decisions, while fed, is a blow. */
const BLOW_DAMAGE = 2
/** So many interruptions in a row without a tick going by would go on for ever. */
const IDLE_INTERRUPTS = 8
/** An element during which cover was taken and heavy blows fell this many times in all is given up. */
const SETBACK_LIMIT = 40
/** So many dangers that come between a night and its end are seen to. */
const DANGER_LIMIT = 100
/** Far more steps than any shaft or staircase dug near the surface needs. */
const CLIMB_LIMIT = 200

/** What cannot wait until a chore is over. */
const DANGERS = ['cover', 'flee', 'strike'] as const
type Danger = (typeof DANGERS)[number]
type Interrupt = Danger | 'eat' | 'retreat' | 'tidy' | 'tool' | 'night' | 'hunt'
const isDanger = (interrupt: Interrupt | undefined): interrupt is Danger => DANGERS.some((danger) => danger === interrupt)

/** The interruptions that lately came to nothing and are left out for a while. */
export type Resting = Readonly<{ flee: boolean; strike: boolean; tool?: boolean; cover?: boolean; hunt?: boolean; tidy?: boolean }>

const inShaft = (observation: AutopilotObservation, memory: AutopilotMemory): boolean => {
  const top = memory.exploration?.stairs?.top
  return top !== undefined && observation.pose.feetPosition.y < top
}

const underground = (observation: AutopilotObservation, memory: AutopilotMemory): boolean => {
  const top = memory.exploration?.stairs?.top
  return top !== undefined && observation.pose.feetPosition.y < top - UNDERGROUND_DEPTH
}

const CREEPERS = HOSTILE_KINDS.filter((kind) => kind === 'creeper')
const ENDERMEN = HOSTILE_KINDS.filter((kind) => kind === 'enderman')

/** Those a player with a sword gets the better of one at a time. */
const ATTACKERS = [...HOSTILE_KINDS.filter((kind) => kind === 'zombie'), ...OVERWORLD_ECOSYSTEM_HOSTILE_KINDS]
/** Those of them that have to come up to the player. */
const STRIKERS = ATTACKERS.filter((kind) => MOB_MOVEMENT_POLICIES.get(kind)?._tag !== 'RangedSpacing')

const attackersWithin = (observation: AutopilotObservation, within: ExplorationDistance, kinds: typeof ATTACKERS): number => {
  const feet = observation.pose.feetPosition
  return new Set([...observation.entities, ...(observation.distant?.entities ?? [])]
    .filter(({ kind, position: at }) => kinds.includes(kind) && Math.hypot(at.x - feet.x, at.z - feet.z) <= within).map(({ id }) => id)).size
}

/** Shot at, with someone else on the way who strikes through the blocks that would stop the shots. */
const pursuedUnderFire = (observation: AutopilotObservation): boolean =>
  sniperInRange(observation) !== undefined && attackersWithin(observation, PURSUIT_DISTANCE, STRIKERS) > 0

/** Hurt, with a second attacker or poison to add to the blows of the first: the wounds would come faster than it is struck down. Blocks around the player would not help, as blows land through them. */
const outnumbered = (observation: AutopilotObservation, poisoned: boolean): boolean => {
  const coming = attackersWithin(observation, pursuedUnderFire(observation) ? PURSUIT_DISTANCE : PACK_DISTANCE, ATTACKERS)
  return poisoned && coming > 0 ? observation.vitals.healthPoints < HEALED : coming > 1 && observation.vitals.healthPoints <= EAT_HEALTH
}

const threatened = (observation: AutopilotObservation): boolean =>
  (observation.vitals.healthPoints <= FLEE_HEALTH && observation.entities.some((entity) => HOSTILE_KINDS.includes(entity.kind)))
  || nearestThreat(observation, CREEPERS, CREEPER_DISTANCE) !== undefined

/** With a sword, whoever is in reach is struck down rather than run from: a back turned on it is struck as well. */
const strikesFirst = (observation: AutopilotObservation): boolean =>
  isArmed(observation)
  && attackerInReach(observation, ATTACKERS) !== undefined
  && nearestThreat(observation, CREEPERS, BLOW_CLEARANCE) === undefined

const enderman = (observation: AutopilotObservation): boolean => nearestThreat(observation, HOSTILE_KINDS, COMPANY_DISTANCE)?.kind === 'enderman'

/** Where the player and whoever is in reach of them stand: a blow that did not land there may land from elsewhere. */
export const standing = (observation: AutopilotObservation): string => {
  const attacker = attackerInReach(observation, ATTACKERS)
  return [observation.pose.feetPosition, ...(attacker === undefined ? [] : [attacker.position])].map(({ x, y, z }) => [x, y, z].map(Math.floor).join()).join('|')
}

/** Creepers are shut out of a passage, or run from until they no longer follow, and endermen until they are further behind than the others. */
const runFrom = (observation: AutopilotObservation): Chore => {
  if (nearestThreat(observation, CREEPERS, CREEPER_DISTANCE) !== undefined) {
    const shut = decideShutOut(CREEPERS), away = decideFlee(CREEPERS, SHAKEN_OFF_DISTANCE)
    return (...seen) => shut(...seen) ?? away(...seen)
  }
  if (pursuedUnderFire(observation)) return decideFlee(HOSTILE_KINDS, PURSUIT_DISTANCE, HOSTILE_KINDS)
  const clear = decideFlee(HOSTILE_KINDS)
  if (!enderman(observation)) return clear
  const further = decideFlee(ENDERMEN, COMPANY_DISTANCE)
  return (...seen) => {
    const step = clear(...seen)
    return step._tag === 'Finished' ? further(...seen) : step
  }
}

/** Run, until there is someone to strike first. */
export const fleeFrom = (observation: AutopilotObservation, strikes: (seen: AutopilotObservation) => boolean = strikesFirst): Chore => {
  const away = runFrom(observation)
  return (memory, seen, ...rest) => strikes(seen) ? { _tag: 'Finished', memory } : away(memory, seen, ...rest)
}

/** Go on after a flight: not the way the staircase had led, nor for a while towards whoever was fled from, where it was last seen. */
export const resumeFromFlight = (interrupted: AutopilotMemory, detour: AutopilotMemory, met: AutopilotObservation, tick: SimulationTick, seen: AutopilotObservation = met): AutopilotMemory => {
  if (enderman(met)) return shunEndermen(turnStairs(resumeElement(leaveQuarry(interrupted), detour)), interrupted, met, tick)
  const resumed = turnStairs(resumeElement(interrupted, detour))
  const threat = nearestThreat(seen, HOSTILE_KINDS, SIGHT) ?? nearestThreat(met, HOSTILE_KINDS, SIGHT)
  return threat === undefined ? resumed : shunSide(resumed, threat, tick)
}

/** Whoever carries a bed goes on until it is dark enough to sleep. */
const nightFalls = (observation: AutopilotObservation): boolean => {
  if (observation.pose.feetPosition.dimension !== 'overworld') return false
  return isNight(observation.time) || !carriesBed(observation) && timeOfDay(observation.time) >= NIGHT_START_FRACTION - SHELTER_LEAD_TICKS / observation.time.dayLengthTicks
}

/**
 * In the nether, a fight that another joins is broken off, and wounds are seen to: out of reach of an enderman whatever there is to eat, and with none near where they can heal.
 * Elsewhere, once nobody has to be struck or run from who could strike through the blocks, they are seen to out of sight of a witch, or away from her with nothing to heal on.
 */
const needsCover = (observation: AutopilotObservation, memory: AutopilotMemory, cornered: boolean, poisoned: boolean): boolean => {
  const { healthPoints } = observation.vitals
  const wounded = healthPoints <= EAT_HEALTH
  if (observation.pose.feetPosition.dimension === 'nether') return joinedBy(memory, observation) !== undefined || (wounded && (nearestThreat(observation, ENDERMEN, COMPANY_DISTANCE) !== undefined || canHeal(observation)))
  if (attackerInReach(observation, ATTACKERS) !== undefined) return false
  if (!cornered && (nearestThreat(observation, CREEPERS, CREEPER_DISTANCE) !== undefined || (outnumbered(observation, poisoned) && pursuedUnderFire(observation)))) return false
  return sniperInRange(observation) !== undefined && (wounded || (poisoned && healthPoints < HEALED))
}

/** What has to be seen to before the current element goes on. A half-done smelt or pour is only left to run away or strike back. */
export const interruptOf = (observation: AutopilotObservation, memory: AutopilotMemory, resting: Resting = { flee: false, strike: false }, healthBefore: number = observation.vitals.healthPoints, poisoned = false): Interrupt | undefined => {
  if (resting.cover !== true && needsCover(observation, memory, resting.flee, poisoned)) return 'cover'
  if (!resting.flee && outnumbered(observation, poisoned)) return 'flee'
  if (!resting.strike && strikesFirst(observation)) return 'strike'
  if (!resting.flee && threatened(observation)) return 'flee'
  if (!resting.strike && attackerInReach(observation, ATTACKERS) !== undefined) return 'strike'
  if (inShaft(observation, memory) && observation.vitals.hungerPoints > 0 && healthBefore - observation.vitals.healthPoints >= BLOW_DAMAGE) return 'retreat'
  if (memory.smeltPhase !== undefined || (memory.pour !== undefined && observation.tick < memory.pour.tick + DRAIN_LIMIT_TICKS)) return undefined
  const hungry = observation.vitals.healthPoints <= EAT_HEALTH || observation.vitals.hungerPoints <= EAT_HUNGER
  if (hungry && observation.vitals.hungerPoints < FED_HUNGER && hasMeal(observation)) return 'eat'
  if (resting.tidy !== true && isCrowded(observation)) return 'tidy'
  if (resting.tool !== true && inShaft(observation, memory) && wantsSparePickaxe(observation, memory.exploration)) return 'tool'
  if (nightFalls(observation) && !underground(observation, memory)) return 'night'
  // The hunt for meat needs no errand of its own.
  const wounded = observation.pose.feetPosition.dimension === 'overworld' && observation.vitals.healthPoints <= EAT_HEALTH && observation.vitals.hungerPoints < FED_HUNGER
  return wounded && resting.hunt !== true && memory.objective.end !== 'cook-meat' && !hasMeal(observation) ? 'hunt' : undefined
}

/** After a meal, a player badly hurt closes themselves in to heal, but not on a staircase, which is wanted again. */
export const healsHere = (observation: AutopilotObservation, memory: AutopilotMemory): boolean =>
  observation.vitals.healthPoints <= EAT_HEALTH && !inShaft(observation, memory)

export type FullRunResult =
  | Readonly<{ _tag: 'Finished' }>
  | Readonly<{ _tag: 'GaveUp'; reason: string; element: RunElement; outcome?: unknown }>
  | Readonly<{ _tag: 'Forked'; memory: AutopilotMemory }>

export type FullRunOptions = Readonly<{
  /** Stop once the first occurrence of this element is over. */
  through: RunElement
  note?: (record: Readonly<Record<string, unknown>>) => void
  /** Called with every observation the bot decides from. */
  watch?: (observation: AutopilotObservation) => void
  stopAtNightFork?: true
  onMemory?: (memory: AutopilotMemory) => void
  onNightFork?: (memory: AutopilotMemory) => Effect.Effect<void, unknown>
}>

class NightFork {
  readonly memory: AutopilotMemory
  constructor(memory: AutopilotMemory) { this.memory = memory }
}

/** How a stage or chore is run. Any danger breaks it off unless it says that it sees to that one itself. */
type AttemptOptions = Readonly<{
  /** Also broken off for what is no danger, such as hunger or the night. */
  everything?: boolean
  /** Also broken off for hunger. */
  eats?: boolean
  answers?: ReadonlyArray<Danger>
  exploring?: boolean
  resumed?: Readonly<{ memory: AutopilotMemory; failed: boolean }>
}>

type RunError = Effect.Error<ReturnType<typeof runProgressionBot>> | unknown

const poseOf = (runtime: HeadlessRuntime) => Effect.map(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema), (player) => player.state.pose)

/** Wait in place until a night has come and gone and the sun has cleared the ground outside. */
const waitForMorning = (): Chore => {
  let seen = false
  let sunrise: number | undefined
  return (memory, observation) => {
    const night = isNight(observation.time)
    seen ||= night
    if (seen && !night) sunrise ??= observation.tick
    return sunrise !== undefined && observation.tick - sunrise >= SUNRISE_TICKS
      ? { _tag: 'Finished', memory }
      : { _tag: 'Continue', memory, intent: { _tag: 'Wait', ticks: NonNegativeTickCount(WAIT_TICKS) } }
  }
}

/** Cut stairs from the bottom of the shelter up to the level it was dug from. */
const climbTo = (surface: number): Chore => {
  let heading: Heading = 0
  let steps = 0
  return (memory, observation, lastOutcome) => {
    if (Math.floor(observation.pose.feetPosition.y) >= surface) return { _tag: 'Finished', memory }
    if (lastOutcome !== undefined && lastOutcome._tag !== 'Completed') heading = ((heading + 1) % HEADINGS.length) as Heading
    const selected = memory.selected?._tag === 'Inventory' ? observation.storage.inventory.slots[memory.selected.slotIndex]?.item : undefined
    const buried = steps < CLIMB_LIMIT ? buriedCell(observation) : undefined
    if (buried !== undefined) {
      steps += 1
      return { _tag: 'Continue', memory, intent: { _tag: 'Break', target: buried } }
    }
    for (let turned = 0; turned < HEADINGS.length && steps < CLIMB_LIMIT; turned += 1) {
      const step = stairStep(observation, 'up', heading, selected)
      if (step._tag === 'Act') {
        steps += 1
        return { _tag: 'Continue', memory, intent: step.intent }
      }
      heading = ((heading + 1) % HEADINGS.length) as Heading
    }
    return { _tag: 'GaveUp', memory, reason: 'SearchExhausted' }
  }
}

export const runFullRun = (world: HeadlessRuntime, stores: ChunkStoreRegistryApi, seed: RandomSeed, options: FullRunOptions): Effect.Effect<FullRunResult, RunError> => Effect.gen(function* () {
  const { runtime: counted, blows, poisoned } = yield* countBlows(world)
  const session: BotSession = makeBotSession()
  const start = yield* counted.observe
  const first = RUN_ELEMENTS[0] as GoalStageId
  let memory: AutopilotMemory = { ...startAutopilot({ start: first, end: first }, seed), exploration: startExploration({ pose: yield* poseOf(counted), tick: start.tick }) }
  let forkMemory = memory
  let forked = false
  const notifyFork = (current: AutopilotMemory) => Effect.gen(function* () {
    if (forked) return
    forked = true
    if (options.onNightFork !== undefined) yield* options.onNightFork(current)
  })
  options.onMemory?.(memory)
  const startPhase = Result.getOrThrow(dayPhase(timeOfDay(start.time)))
  if ((options.stopAtNightFork === true || options.onNightFork !== undefined) && (startPhase === 'dusk' || startPhase === 'night')) {
    yield* notifyFork(memory)
    if (options.stopAtNightFork === true) return { _tag: 'Forked', memory } as const
  }
  const runtime: HeadlessRuntime = options.stopAtNightFork === true || options.onNightFork !== undefined ? Object.create(counted, {
    tick: { value: (input: Parameters<HeadlessRuntime['tick']>[0]) => Effect.gen(function* () {
      options.onMemory?.(forkMemory)
      yield* counted.tick(input)
      const phase = Result.getOrThrow(dayPhase(timeOfDay((yield* counted.observe).time)))
      if (!forked && (phase === 'dusk' || phase === 'night')) {
        yield* notifyFork(forkMemory)
        if (options.stopAtNightFork === true) return yield* Effect.die(new NightFork(forkMemory))
      }
    }), enumerable: true },
  }) : counted

  /** Run one stage or chore from a fresh memory until it ends or something interrupts it. */
  let rested = 0
  let missed: Readonly<{ until: number; at: string }> | undefined
  let retooled = 0
  let covered = 0
  let hunted = 0
  let tidied = 0
  let health: number = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
  /** Where the player last stood on the ground, and whether they are swimming now. */
  let ashore: Readonly<{ x: PositionAxis; z: PositionAxis }> = start.pose.feetPosition
  let swimming = false
  const outOfReach = (seen: AutopilotObservation) => missed !== undefined && seen.tick < missed.until && standing(seen) === missed.at
  const attempt = (objective: AutopilotObjective, chore: Chore | undefined, { everything = false, eats = false, answers = [], exploring = true, resumed }: AttemptOptions = {}) => Effect.gen(function* () {
    const restarted = keepStairs(memory, nextElementMemory(memory, objective))
    const next = resumed === undefined ? restarted : resumePhases(resumed.memory, restarted, resumed.failed)
    const { exploration, ...plain } = next
    let interrupt: Interrupt | undefined
    /** Whether there was still something to run from at the last look. */
    let menaced = false
    let looked: AutopilotObservation | undefined
    const result = yield* runProgressionBot(runtime, stores, objective, seed, (observation, current) => {
      options.watch?.(observation)
      looked = observation
      swimming = afloat(observation)
      menaced = threatened(observation) || outnumbered(observation, poisoned())
      if (!swimming) ashore = observation.pose.feetPosition
      const found = interruptOf(observation, current, { flee: observation.tick < rested, strike: outOfReach(observation), tool: observation.tick < retooled, cover: observation.tick < covered, hunt: observation.tick < hunted, tidy: observation.tick < tidied }, health, poisoned())
      interrupt = isDanger(found) ? answers.includes(found) ? undefined : found : everything || eats && found === 'eat' ? found : undefined
      if (observation.tick >= 39000) recordProbe({ type: 'probe-interrupt', source: 'attempt', tick: observation.tick, objective, found, interrupt, answers, everything, eats, healthBefore: health, resting: { flee: observation.tick < rested, strike: outOfReach(observation), tool: observation.tick < retooled, cover: observation.tick < covered, hunt: observation.tick < hunted, tidy: observation.tick < tidied }, vitals: observation.vitals, position: observation.pose.feetPosition, visible: observation.entities, distant: observation.distant?.entities, poisoned: poisoned() })
      health = observation.vitals.healthPoints
      return interrupt !== undefined
    }, { memory: exploring ? next : plain, session, distant: true, onAction: (current) => { forkMemory = current; options.onMemory?.(current) }, ...(chore === undefined ? {} : { decide: chore }) })
    // Without the layer, what was learnt before is kept as it was.
    memory = exploring || exploration === undefined ? result.memory : { ...result.memory, exploration }
    return { result, interrupt, menaced, looked }
  })

  const meal = { start: stage('cook-meat'), end: stage('cook-meat') }
  const strikesNow = (seen: AutopilotObservation) => !outOfReach(seen) && strikesFirst(seen) && !outnumbered(seen, poisoned())

  /** See to a danger met on the way, and make ready to go on from where it was met. */
  const face = (danger: Danger, met: AutopilotObservation, interrupted: AutopilotMemory) => Effect.gen(function* () {
    if (danger === 'cover') {
      const below = met.pose.feetPosition.dimension === 'nether'
      const hidden = yield* attempt(meal, below ? decideTakeCover() : decideWallIn(), { answers: below ? DANGERS : ['cover'], exploring: false })
      if (hidden.result._tag === 'GaveUp') covered = (yield* runtime.observe).tick + COVER_REST_TICKS
      const { tick } = yield* runtime.observe
      const sniper = sniperInRange(met)
      const resumed = shunEndermen(resumeElement(leaveQuarry(interrupted), memory), interrupted, met, tick)
      memory = sniper === undefined ? resumed : shunSide(resumed, sniper, tick)
    } else if (danger === 'flee') {
      const fled = yield* attempt(meal, fleeFrom(met, strikesNow), { answers: ['flee'] })
      // Cornered out of a creeper's reach, it runs again as soon as the creeper comes near.
      if (fled.result._tag === 'GaveUp' && fled.menaced) rested = (yield* runtime.observe).tick + FLEE_REST_TICKS
      memory = resumeFromFlight(interrupted, memory, met, (yield* runtime.observe).tick, fled.looked)
    } else {
      const struck = yield* attempt(interrupted.objective, decideStrike(ATTACKERS), { answers: DANGERS, exploring: false })
      if (struck.result._tag === 'GaveUp') missed = { until: (yield* runtime.observe).tick + STRIKE_REST_TICKS, at: standing(met) }
      memory = resumeElement(interrupted, memory)
    }
  })

  /** Go on with one stage or chore of the night after each danger and meal, up to a limit. */
  const seeThrough = (objective: AutopilotObjective, chore: Chore | undefined, exploring = false) => Effect.gen(function* () {
    for (let dangers = 0; ; dangers += 1) {
      const { result, interrupt } = yield* attempt(objective, chore, { exploring, eats: true })
      if (result._tag !== 'Stopped' || dangers >= DANGER_LIMIT) return result
      const interrupted = countKill(memory, result.lastOutcome)
      if (isDanger(interrupt)) yield* face(interrupt, result.observation, interrupted)
      else {
        yield* attempt(meal, decideEat)
        memory = resumeElement(interrupted, memory)
      }
    }
  })

  const shelter = () => Effect.gen(function* () {
    // Nothing can be dug in open water, however far the shelter's own search for a column goes.
    if (swimming) yield* seeThrough({ start: stage('morning'), end: stage('morning') }, decideReturnTo(ashore))
    let pending: Readonly<{ interrupt: Danger | 'eat'; observation: AutopilotObservation }> | undefined
    health = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
    recordProbe({ type: 'probe-shelter-start', tick: (yield* runtime.observe).tick })
    const built = yield* constructShelter(runtime, stores.forDimension('overworld'), {
      finishAfterDusk: true,
      maxInterruptions: DANGER_LIMIT,
      onTick: () => Effect.gen(function* () {
        const seen = yield* runProgressionBot(runtime, stores, memory.objective, seed, () => true, { memory, session, distant: true })
        if (seen._tag !== 'Stopped') return false
        const observation = seen.observation
        options.watch?.(observation)
        swimming = afloat(observation)
        if (!swimming) ashore = observation.pose.feetPosition
        const found = interruptOf(observation, memory, { flee: observation.tick < rested, strike: outOfReach(observation), tool: observation.tick < retooled, cover: observation.tick < covered, hunt: observation.tick < hunted, tidy: observation.tick < tidied }, health, poisoned())
        if (observation.tick >= 39000) recordProbe({ type: 'probe-interrupt', source: 'shelter', tick: observation.tick, objective: memory.objective, found, healthBefore: health, resting: { flee: observation.tick < rested, strike: outOfReach(observation), tool: observation.tick < retooled, cover: observation.tick < covered, hunt: observation.tick < hunted, tidy: observation.tick < tidied }, vitals: observation.vitals, position: observation.pose.feetPosition, visible: observation.entities, distant: observation.distant?.entities, poisoned: poisoned() })
        health = observation.vitals.healthPoints
        if (!isDanger(found) && found !== 'eat') return false
        pending = { interrupt: found, observation }
        return true
      }),
      onInterrupt: () => Effect.gen(function* () {
        if (pending === undefined) return
        const { interrupt, observation } = pending
        pending = undefined
        options.note?.({ type: 'shelter-interrupt', interrupt, tick: observation.tick })
        const { selected: _selected, ...interrupted } = memory
        memory = interrupted
        if (isDanger(interrupt)) yield* face(interrupt, observation, interrupted)
        else {
          yield* attempt(meal, decideEat)
          memory = resumeElement(interrupted, memory)
        }
        health = (yield* runtime.state.survivalHunger.snapshot).vitals.healthPoints
      }),
    })
    if (built.status !== 'closed') return built.reason
    options.note?.({ type: 'shelter', tick: (yield* runtime.observe).tick, position: built.position })
    // The shelter picked up its own tool, so what was in hand is no longer known.
    const { selected: _selected, ...rest } = memory
    memory = rest
    const night = { start: stage('morning'), end: stage('morning') }
    const waited = yield* seeThrough(night, waitForMorning())
    if (waited._tag !== 'Finished') return 'the night in the shelter did not end'
    // Where the way up is barred, what comes next cuts its own way out of the hollow.
    yield* seeThrough(night, climbTo(built.position.y + 3))
    return undefined
  })

  const storageNow = Effect.map(runtime.coordinator.snapshot(GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema), ({ state }) => state)

  /** See the night through, in a bed when there is one or the wool for one, and in a shelter when no sleep is to be had. */
  const passNight = () => Effect.gen(function* () {
    const night = { start: stage('morning'), end: stage('morning') }
    if (wantsBed({ storage: yield* storageNow })) yield* seeThrough({ start: stage('shelter-or-bed'), end: stage('shelter-or-bed') }, decideBed)
    if (!carriesBed({ storage: yield* storageNow })) return yield* shelter()
    const slept = yield* seeThrough(night, decideSleep, true)
    yield* seeThrough(night, decideTakeBed())
    options.note?.({ type: 'bed', tick: (yield* runtime.observe).tick, ended: slept._tag })
    return slept._tag === 'Finished' ? undefined : yield* shelter()
  })

  let nights = 0
  let idle = { tick: -1, count: 0 }
  for (const [index, element] of RUN_ELEMENTS.entries()) {
    const optional = EVENING.includes(element) && index < RUN_ELEMENTS.indexOf('first-night')
    const objective: AutopilotObjective = element === 'first-night' ? { start: stage('morning'), end: stage('morning') }
      : element === 'stock-meat' || element === 'stock-nether-meat' ? meal
      : element === 'pack' ? { start: stage('logs'), end: stage('logs') }
      : element === 'fetch-water' ? { start: stage('bucket'), end: stage('bucket') }
      : element === 'iron-armor' ? { start: stage('iron-pickaxe'), end: stage('iron-pickaxe') }
      : element === 'spare-swords' ? { start: stage('stone-sword'), end: stage('stone-sword') }
      : element === 'eyes' ? { start: stage('ender-pearls'), end: stage('ender-pearls') }
      : element === 'leave-nether' ? { start: stage('insert-eye'), end: stage('insert-eye') }
      : { start: element, end: element }
    let skipped = false
    let covers = 0
    const endured = blows()
    let resumed: AttemptOptions['resumed']
    /** What was broken off to go for something to eat. */
    let errand: AttemptOptions['resumed']
    for (;;) {
      if (element === 'first-night') {
        if (nights === 0) {
          yield* notifyFork(memory)
          if (options.stopAtNightFork === true) return { _tag: 'Forked', memory } as const
          const failure = yield* passNight()
          if (failure !== undefined) return { _tag: 'GaveUp', reason: failure, element } as const
          nights += 1
        }
        break
      }
      if (optional && nights > 0) { skipped = true; break }
      const { result, interrupt } = yield* attempt(errand === undefined ? objective : meal, errand === undefined ? CHORES[element] : decideFindFood, { everything: true, ...(resumed === undefined ? {} : { resumed }) })
      const interrupted = result._tag === 'Stopped' ? countKill(memory, result.lastOutcome) : memory
      if (result._tag !== 'Finished' && covers + blows() - endured >= SETBACK_LIMIT) return { _tag: 'GaveUp', reason: 'driven back over and over', element } as const
      if (result._tag === 'Stopped') {
        const { tick } = result.observation
        idle = { tick, count: tick === idle.tick ? idle.count + 1 : 0 }
        if (idle.count >= IDLE_INTERRUPTS) return { _tag: 'GaveUp', reason: 'interrupted over and over without a tick going by', element } as const
        resumed = { memory: interrupted, failed: result.lastOutcome !== undefined && result.lastOutcome._tag !== 'Completed' }
      }
      if (result._tag === 'Stopped' && isDanger(interrupt)) {
        if (interrupt === 'cover') covers += 1
        yield* face(interrupt, result.observation, interrupted)
      } else if (interrupt === 'eat') {
        const eaten = yield* attempt(meal, decideEat)
        if (eaten.result._tag === 'GaveUp') return { _tag: 'GaveUp', reason: eaten.result.reason, element } as const
        if (eaten.result._tag === 'Finished' && result._tag === 'Stopped' && healsHere(result.observation, interrupted)) yield* attempt(meal, decideHoleUp(), { exploring: false })
        memory = resumeElement(interrupted, memory)
      } else if (interrupt === 'retreat') {
        yield* attempt(interrupted.objective, decideRetreat(interrupted.exploration!.stairs!.heading), { exploring: false })
        memory = turnStairs(resumeElement(interrupted, memory))
      } else if (interrupt === 'tool') {
        yield* attempt(meal, decideSparePickaxe)
        retooled = (yield* runtime.observe).tick + TOOL_REST_TICKS
        memory = resumeElement(interrupted, memory)
      } else if (interrupt === 'tidy') {
        yield* attempt(meal, decideTidy, { exploring: false })
        tidied = (yield* runtime.observe).tick + TIDY_REST_TICKS
        memory = resumeElement(interrupted, memory)
      } else if (interrupt === 'hunt') {
        errand = resumed
        resumed = undefined
        memory = interrupted
      } else if (interrupt === 'night') {
        yield* notifyFork(memory)
        if (options.stopAtNightFork === true) return { _tag: 'Forked', memory } as const
        const failure = yield* passNight()
        if (failure !== undefined) return { _tag: 'GaveUp', reason: failure, element } as const
        nights += 1
        memory = resumeElement(interrupted, memory)
      } else if (errand !== undefined) {
        if (result._tag === 'GaveUp') hunted = (yield* runtime.observe).tick + HUNT_REST_TICKS
        memory = resumeElsewhere(errand.memory, memory)
        resumed = errand
        errand = undefined
      } else if (result._tag === 'GaveUp') {
        if (optional && result.reason === 'SearchExhausted') { skipped = true; break }
        return { _tag: 'GaveUp', reason: result.reason, element, ...(result.reason === 'ActionFailed' ? { outcome: result.outcome } : {}) } as const
      } else if (result._tag === 'Finished') break
    }
    options.note?.({ type: 'element', element, tick: (yield* runtime.observe).tick, ...(skipped ? { unmet: true } : {}) })
    if (element === stage('enter-nether') || element === 'leave-nether') memory = forgetStairs(memory)
    if (element === options.through) break
  }
  return { _tag: 'Finished' } as const
}).pipe(Effect.catchDefect((defect) => defect instanceof NightFork ? Effect.succeed({ _tag: 'Forked' as const, memory: defect.memory }) : Effect.die(defect)))
