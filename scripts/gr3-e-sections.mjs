// Measurement only: every section of the way that is measured, a few at a time in one job.
import { spawn } from 'node:child_process'
import { createWriteStream, mkdirSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'

const NETHER = 'obsidian:10,flint_and_steel:1,diamond_pickaxe:1,iron_pickaxe:1,stone_sword:1,stone_sword:1,stone_sword:1,cooked_beef:24,cobblestone:64,crafting_table:1,oak_log:12'
const BEFORE = NETHER.replace('cooked_beef:24', 'cooked_beef:8')
const sections = [
  { seed: 206, from: '', through: 'flint-and-steel', ticks: 140000, salt: 0, skip: '', kit: '' },
  { seed: 212, from: '', through: 'flint-and-steel', ticks: 140000, salt: 0, skip: '', kit: '' },
  { seed: 206, from: 'diamond-pickaxe', through: 'diamond-pickaxe', ticks: 60000, salt: 0, skip: '', kit: 'stone_pickaxe:1,stone_sword:1,crafting_table:1,oak_log:12,cobblestone:32,cooked_beef:8,torch:4,coal:4,iron_pickaxe:1,water_bucket:1' },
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
  // The two that died in run 51761066072, with the rules under trial holding only from just before the first blow.
  { seed: 206, from: 'enter-nether', through: 'ender-pearls', ticks: 60000, salt: 3, skip: 'blaze-rods', kit: BEFORE, rulesFrom: 30490 },
  { seed: 206, from: 'enter-nether', through: 'ender-pearls', ticks: 60000, salt: 5, skip: 'blaze-rods', kit: BEFORE, rulesFrom: 37350 },
  // The same hunt above ground, by night, for comparison.
  { seed: 206, from: 'ender-pearls', through: 'ender-pearls', ticks: 20000, salt: 1, skip: '', kit: NETHER, night: true },
  { seed: 206, from: 'ender-pearls', through: 'ender-pearls', ticks: 20000, salt: 2, skip: '', kit: NETHER, night: true },
  { seed: 212, from: 'ender-pearls', through: 'ender-pearls', ticks: 20000, salt: 1, skip: '', kit: NETHER, night: true },
  { seed: 212, from: 'ender-pearls', through: 'ender-pearls', ticks: 20000, salt: 2, skip: '', kit: NETHER, night: true },
  { seed: 207, from: 'ender-pearls', through: 'ender-pearls', ticks: 20000, salt: 1, skip: '', kit: NETHER, night: true },
]
const directory = process.argv[2] ?? 'traces'
const nameOf = ({ seed, from, through, salt, rulesFrom, night }) => `trace-${seed}-${from}-${through}-${salt}${rulesFrom === undefined ? '' : `-from-${rulesFrom}`}${night === true ? '-night' : ''}`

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
  child.on('close', (code) => {
    log.end()
    console.log(`${name}\texit ${code}\t${((performance.now() - began) / 1000).toFixed(0)}s\t${last.trim().split('\n').at(-1)}`)
    resolve(/"type":"result"/.test(last))
  })
})

const waiting = [...sections]
const reported = []
console.log(`${sections.length} sections, ${availableParallelism()} at a time`)
await Promise.all(Array.from({ length: availableParallelism() }, async () => {
  for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) reported.push(await run(next))
}))
// How a section ended is for the reader; one that ended without a result is a fault of the measurement.
process.exitCode = reported.every(Boolean) ? 0 : 1
