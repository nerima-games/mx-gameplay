// Measurement only: every section of the way that is measured, a few at a time in one job.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, mkdirSync, readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'

const NETHER = 'obsidian:10,flint_and_steel:1,diamond_pickaxe:1,iron_pickaxe:1,stone_sword:1,stone_sword:1,stone_sword:1,cooked_beef:24,cobblestone:64,crafting_table:1,oak_log:12'
const sections = [
  { seed: 206, from: '', through: 'flint-and-steel', ticks: 140000, salt: 0, skip: '', kit: '' },
  { seed: 212, from: '', through: 'flint-and-steel', ticks: 140000, salt: 0, skip: '', kit: '' },
  { seed: 206, from: 'diamond-pickaxe', through: 'diamond-pickaxe', ticks: 60000, salt: 0, skip: '', kit: 'stone_pickaxe:1,stone_sword:1,crafting_table:1,oak_log:12,cobblestone:32,cooked_beef:8,torch:4,coal:4,iron_pickaxe:1,water_bucket:1' },
  { seed: 206, from: 'iron-armor', through: 'iron-armor', ticks: 40000, salt: 0, skip: '', kit: 'stone_pickaxe:1,stone_sword:1,crafting_table:1,oak_log:12,cobblestone:32,cooked_beef:8,torch:4,coal:4,iron_pickaxe:1,water_bucket:1' },
  { seed: 206, from: 'obsidian', through: 'flint-and-steel', ticks: 60000, salt: 0, skip: '', kit: 'stone_pickaxe:1,stone_sword:1,crafting_table:1,oak_log:12,cobblestone:32,cooked_beef:8,torch:4,coal:4,iron_pickaxe:1,water_bucket:1,diamond_pickaxe:1' },
  { seed: 212, from: 'obsidian', through: 'flint-and-steel', ticks: 60000, salt: 0, skip: '', kit: 'stone_pickaxe:1,stone_sword:1,crafting_table:1,oak_log:12,cobblestone:32,cooked_beef:8,torch:4,coal:4,iron_pickaxe:1,water_bucket:1,diamond_pickaxe:1' },
  { seed: 206, from: 'enter-nether', through: 'ender-pearls', ticks: 60000, salt: 1, skip: 'blaze-rods', kit: NETHER },
  { seed: 206, from: 'enter-nether', through: 'ender-pearls', ticks: 60000, salt: 2, skip: 'blaze-rods', kit: NETHER },
  { seed: 206, from: 'enter-nether', through: 'ender-pearls', ticks: 60000, salt: 3, skip: 'blaze-rods', kit: NETHER },
  { seed: 206, from: 'enter-nether', through: 'ender-pearls', ticks: 60000, salt: 4, skip: 'blaze-rods', kit: NETHER },
  { seed: 206, from: 'enter-nether', through: 'ender-pearls', ticks: 60000, salt: 5, skip: 'blaze-rods', kit: NETHER },
  { seed: 206, from: 'insert-eye', through: 'enter-end', ticks: 60000, salt: 0, skip: '', kit: 'eye_of_ender:14,diamond_pickaxe:1,iron_pickaxe:1,stone_pickaxe:1,stone_sword:1,iron_sword:1,cooked_beef:16,cobblestone:64,crafting_table:1,oak_log:12' },
  // The way to the fortress, which the sections above leave out.
  { seed: 206, from: 'enter-nether', through: 'blaze-rods', ticks: 60000, salt: 1, skip: '', kit: NETHER },
]
// Measurement only: the deaths of run 52082990039 again, under the rules on trial from a tick shortly before them, and the nether under them throughout.
const trial = [[0, 26000], [1, 44900], [2, 25200], [6, 26000], [7, 22000], [8, 22000], [9, 4000], [10, 20000], [6, 0], [7, 0], [8, 0], [9, 0], [10, 0]].map(([index, rulesFrom]) => ({ ...sections[index], rulesFrom }))
const directory = process.argv[2] ?? 'traces'
// The whole way from nothing, twice over: the two have to come out the same.
const WHOLE = { seed: 206, from: '', through: 'return-portal', ticks: 240000, salt: 0, skip: '', kit: '' }
const chosen = process.argv[3]?.startsWith('only:') ? [trial[Number(process.argv[3].slice(5))]] : process.argv[3] === 'sand' ? sections.filter(({ seed, from }) => seed === 206 && from === 'obsidian') : process.argv[3] === 'crash' ? sections.filter(({ seed, from }) => seed === 212 && (from === 'obsidian' || from === '')) : process.argv[3] === 'full' ? [{ ...WHOLE, copy: 1 }, { ...WHOLE, copy: 2 }] : process.argv[3] === 'ground' ? sections.filter(({ from }) => from !== 'enter-nether' && from !== 'insert-eye') : sections
const WALL_CLOCK_MS = 60 * 60 * 1000
const nameOf = ({ seed, from, through, salt, rulesFrom, night, copy }) => `${copy === undefined ? '' : `full-${copy}-`}trace-${seed}-${from}-${through}-${salt}${rulesFrom === undefined ? '' : `-from-${rulesFrom}`}${night === true ? '-night' : ''}`

const run = (section) => new Promise((resolve) => {
  const { seed, from, through, ticks, salt, skip, kit, rulesFrom, night } = section
  const name = nameOf(section)
  const out = join(directory, name)
  mkdirSync(out, { recursive: true })
  const log = createWriteStream(join(out, 'out.jsonl'))
  const began = performance.now()
  let last = ''
  const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'apps/progression-bot/entrypoints/run-seed.ts', '--seed', String(seed), '--through', through, '--max-ticks', String(ticks)], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, FROM: from, KIT: kit, SKIP: skip, SALT: String(salt), RULES_FROM: rulesFrom === undefined ? '' : String(rulesFrom), NIGHT_HUNT: night === true ? '1' : '', TRACE: join(out, 'trace.txt') },
  })
  child.stdout.on('data', (chunk) => { log.write(chunk); last = (last + chunk).slice(-4000) })
  child.stderr.on('data', (chunk) => { log.write(chunk); last = (last + chunk).slice(-4000) })
  const limit = setTimeout(() => { console.log(`${name}\tstopped at the wall clock limit`); child.kill() }, WALL_CLOCK_MS)
  child.on('close', (code) => {
    clearTimeout(limit)
    log.end(() => { console.log(`${name}\tsha256 ${createHash('sha256').update(readFileSync(join(out, 'out.jsonl'))).digest('hex')}`) })
    console.log(`${name}\texit ${code}\t${((performance.now() - began) / 1000).toFixed(0)}s\t${last.trim().split('\n').at(-1)}`)
    resolve(/"type":"result"/.test(last))
  })
})

const waiting = [...chosen]
const reported = []
console.log(`${chosen.length} sections, ${availableParallelism()} at a time`)
await Promise.all(Array.from({ length: availableParallelism() }, async () => {
  for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) reported.push(await run(next))
}))
// How a section ended is for the reader; one that ended without a result is a fault of the measurement.
process.exitCode = reported.every(Boolean) ? 0 : 1
