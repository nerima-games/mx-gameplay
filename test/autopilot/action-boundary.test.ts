import { describe, expect, it } from '@effect/vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

describe('progression bot action boundary', () => {
  it('does not grant items or replace player state directly', () => {
    const directory = join(process.cwd(), 'apps/progression-bot')
    const forbidden = /\b(?:coordinator\s*\.\s*commit|moveTo|makeOwnerPlayer|withInventory)\s*\(/g
    let filesScanned = 0
    const inspect = (path: string): Array<string> => readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
      const child = join(path, entry.name)
      if (entry.isDirectory()) return inspect(child)
      if (!/[.][cm]?[jt]sx?$/.test(entry.name)) return []
      filesScanned += 1
      return [...readFileSync(child, 'utf8').matchAll(forbidden)].map((match) => child.concat(': ', match[0]))
    })
    const violations = inspect(directory)
    expect(filesScanned).toBeGreaterThan(0)
    expect(violations).toEqual([])
  })
})
