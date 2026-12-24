/**
 * A synchronous `BlockAt` over a fixed set of resident chunks.
 *
 * ---------------------------------------------------------------------------
 * The one problem this file exists to solve
 * ---------------------------------------------------------------------------
 *
 * `@nerima-games/mc-worldgen`'s `detectNetherPortal` takes a SYNCHRONOUS accessor
 * and probes on the order of five hundred cells. Every block read in this repository
 * is an `Effect`. Those two facts do not compose, and there are exactly three
 * ways to make them:
 *
 *   1. READ THE BOX FIRST, cell by cell. Every probe detection can make lies
 *      inside `h in [h0-22, h0+21], y in [y0-22, y0+21]` on each of two planes,
 *      which is 3,872 `getBlock` calls per right-click — paid in full whether
 *      the player clicked a portal frame or a dirt wall. Rejected on cost.
 *   2. RESOLVE BY DEMAND: run detection against a cache, collect the cells it
 *      missed, read those, run it again, repeat. The reads are then proportional
 *      to the answer (about thirty for a real portal, one for a dirt wall), and
 *      the round count is proportional to the DEPTH of the probe chain — up to
 *      five hundred sequential rounds for a click into open sky, because the
 *      interior sweep returns on its first unknown cell. Rejected on complexity:
 *      a fixpoint loop whose bound is an argument about somebody else's control
 *      flow is a bound that stops holding when they change it.
 *   3. FETCH THE CHUNKS, INDEX THE BUFFERS. Nine to sixteen `peek` calls, then
 *      pure array reads. THIS FILE.
 *
 * Three is also what the reference implementation does — `buildBlockAtFromCache`
 * over a 3x3 chunk neighbourhood
 * (`<reference-impl>/packages/app/application/frame/stages/interaction-flint-steel-portal.ts`)
 * — so it is a port rather than an invention, and `@nerima-games/mc-worldgen`'s
 * note on `blockIndex` argues the buffer indexing itself.
 *
 * ---------------------------------------------------------------------------
 * `ChunkNotLoaded` IS NOT AIR, AND THAT SURVIVES THE SHORTCUT
 * ---------------------------------------------------------------------------
 *
 * This is the thing a chunk-buffer read normally throws away, and it is the
 * whole reason `BlockReading` has three cases. It is kept here in two steps:
 *
 *   - `peek` and not `load`. A rule must not force a chunk into residence — that
 *     is a generation decision and it belongs to whoever owns the loaded set —
 *     so an absent chunk stays absent and its cells read `UNREADABLE_BLOCK`.
 *   - `UNREADABLE_BLOCK` is `-1`, which is not a `BlockId` any registry row
 *     carries. It cannot be mistaken for air, for obsidian, or for anything
 *     else, so a consumer that forgets to check the counter still gets a
 *     REFUSAL rather than a fabricated portal in unloaded space. The counter
 *     then lets `./interactions/ignite-portal` say `ChunkNotLoaded` instead of
 *     "there is no frame here", which are different answers to the player.
 *
 * The legacy sentinel also answers a `y` outside the world or a cell missing
 * from a truncated chunk buffer. `readChunkWindowCell` retains the reason for
 * movement and projectile queries that need to distinguish normal world bounds,
 * unloaded chunks, and corrupt buffers. `readBlock` answers AIR for an
 * out-of-range index, so every case is guarded before that call.
 *
 * ---------------------------------------------------------------------------
 * A READ-ONLY REFERENCE, NOT A COPY
 * ---------------------------------------------------------------------------
 *
 * `peek` hands back the resident chunk, not `snapshot`'s detached copy, which
 * would be sixteen chunks of 64KiB memcpy per right-click. mc-worldgen's store
 * publishes a write by REPLACING the changed chunk, so a reference returned
 * earlier never changes under its holder.
 *
 * A CALLER THAT WRITES THROUGH THE STORE MUST THEREFORE OPEN A NEW WINDOW: the
 * one it holds keeps answering from before the write. The same contract lets a
 * consumer compare chunk objects to learn whether a column has been written,
 * unloaded or reloaded between two windows.
 */
import { Effect, Result } from 'effect'
import {
  BlockAxis,
  BlockId,
  BlockStateIndex,
  BlockStateLength,
  ChunkAxis,
  blockPosition,
  chunkCoord,
  CHUNK_SIZE_XZ,
  type BlockPosition,
  type ChunkCoord,
} from '@nerima-games/mc-kernel'
import { CHUNK_HEIGHT, blockIndex, readBlock, type ChunkStoreApi, type ReadonlyChunk } from '@nerima-games/mc-worldgen'

/** Legacy sentinel for callers whose contract accepts only `BlockId`. */
export const UNREADABLE_BLOCK = -1

export type ChunkWindowCell =
  | Readonly<{ _tag: 'Loaded'; blockId: BlockId }>
  | Readonly<{ _tag: 'Unloaded' }>
  | Readonly<{ _tag: 'AboveWorld' }>
  | Readonly<{ _tag: 'BelowWorld' }>
  | Readonly<{ _tag: 'CorruptBuffer'; index: BlockStateIndex; length: BlockStateLength }>

export type ChunkWindowReadFailure = Readonly<{ _tag: 'ChunkWindowUnavailable' }>

export type ChunkWindow = {
  /** Synchronous reads include the local unreadable sentinel used by gameplay. */
  readonly blockAt: (x: BlockAxis, y: BlockAxis, z: BlockAxis) => BlockId | typeof UNREADABLE_BLOCK
  /**
   * How many probes fell on a cell this window could not answer — an absent
   * chunk, a cell missing from its buffer, or a `y` outside the world.
   *
   * A FUNCTION AND NOT A NUMBER, because it is read AFTER the probing is done
   * and a number would have been captured before any of it happened. A caller
   * uses it to tell "no frame here" from "I could not see", which are different
   * things to tell the player.
   */
  readonly unreadableProbes: () => number
}

const cellReaders = new WeakMap<ChunkWindow, (x: BlockAxis, y: BlockAxis, z: BlockAxis) => ChunkWindowCell>()

const chunkLookups = new WeakMap<ChunkWindow, (coord: ChunkCoord) => ReadonlyChunk | undefined>()

/** The chunk objects a window reads from; `undefined` for a window not opened here. */
export const chunkWindowChunkLookup = (
  window: ChunkWindow,
): ((coord: ChunkCoord) => ReadonlyChunk | undefined) | undefined => chunkLookups.get(window)

/** Read the cell state without collapsing it into the legacy sentinel. */
export const readChunkWindowCell = (
  window: ChunkWindow,
  x: BlockAxis,
  y: BlockAxis,
  z: BlockAxis,
): Result.Result<ChunkWindowCell, ChunkWindowReadFailure> => {
  const readCell = cellReaders.get(window)
  return readCell === undefined
    ? Result.fail({ _tag: 'ChunkWindowUnavailable' })
    : Result.succeed(readCell(x, y, z))
}

/** The chunk a world position lives in. `Math.floor`, so negative x works. */
export const chunkCoordOf = (position: BlockPosition): ChunkCoord =>
  chunkCoord(
    ChunkAxis(Math.floor(position.x / CHUNK_SIZE_XZ)),
    ChunkAxis(Math.floor(position.z / CHUNK_SIZE_XZ)),
  )

/**
 * Every chunk coordinate covering the square `[x-radius, x+radius]` by
 * `[z-radius, z+radius]` around `centre`.
 *
 * A SQUARE, although `detectNetherPortal` only ever probes two PLANES through
 * the centre and therefore only needs an L of chunks. The square is between one
 * and seven extra `peek` calls, each an `O(1)` map lookup that usually misses,
 * and the L-shaped version is arithmetic that has to be right about which axis
 * `fixed` is on — a shape the caller would then have to keep in step with a rule
 * it does not own. The cheap thing to get wrong is not worth the cheaper call.
 *
 * TOTAL: a non-finite centre or radius yields no coordinates, so a window opened
 * on nonsense answers `UNREADABLE_BLOCK` everywhere rather than looping.
 *
 * `centre` takes the plain unbranded shape rather than kernel's `BlockPosition`
 * on purpose: a caller may hand this an arithmetic midpoint (e.g. an arrow's
 * hit point averaged with its origin) that is neither an integer nor, before
 * the check above runs, guaranteed finite — exactly the input kernel's
 * `blockPosition()` constructor would throw on. This function's job is to
 * validate that input, not to receive it pre-validated.
 */
export const chunkCoordsAround = (
  centre: { readonly x: number; readonly y: number; readonly z: number },
  radius: number,
): ReadonlyArray<ChunkCoord> => {
  if (!Number.isFinite(centre.x) || !Number.isFinite(centre.z) || !Number.isFinite(radius) || radius < 0) {
    return []
  }

  const minCx = Math.floor((centre.x - radius) / CHUNK_SIZE_XZ)
  const maxCx = Math.floor((centre.x + radius) / CHUNK_SIZE_XZ)
  const minCz = Math.floor((centre.z - radius) / CHUNK_SIZE_XZ)
  const maxCz = Math.floor((centre.z + radius) / CHUNK_SIZE_XZ)
  if (![minCx, maxCx, minCz, maxCz].every(Number.isSafeInteger)) return []

  const coords: Array<ChunkCoord> = []
  for (let cx = minCx; cx <= maxCx; cx += 1) {
    for (let cz = minCz; cz <= maxCz; cz += 1) {
      coords.push(chunkCoord(ChunkAxis(cx), ChunkAxis(cz)))
    }
  }
  return coords
}

const chunkKey = (coord: ChunkCoord): string => `${String(coord.cx)},${String(coord.cz)}`

/**
 * Chunk-local coordinate. `((n % s) + s) % s` and not `n % s`, because `-1 % 16`
 * is `-1` in JavaScript and a portal one block west of the origin would index
 * backwards out of the buffer — into another column's cells, which `readBlock`
 * would answer with a real byte from the wrong place rather than with a miss.
 */
const localOf = (world: number): number => ((world % CHUNK_SIZE_XZ) + CHUNK_SIZE_XZ) % CHUNK_SIZE_XZ

/**
 * Fetch the named chunks and hand back a synchronous accessor over them.
 *
 * ONE `peek` PER COORDINATE AND NOTHING ELSE. Absent chunks are simply absent
 * from the map; nothing is loaded, generated or written.
 *
 * The accessor is TOTAL over every `(x, y, z)`, including coordinates outside
 * the requested square — they read `UNREADABLE_BLOCK` and are counted, which is
 * what lets a caller notice that it asked for too small a window instead of
 * silently getting a different answer.
 */
export const openChunkWindow = (
  store: ChunkStoreApi,
  coords: ReadonlyArray<ChunkCoord>,
): Effect.Effect<ChunkWindow> =>
  Effect.gen(function* () {
    const chunks = new Map<string, ReadonlyChunk>()
    for (const coord of coords) {
      const chunk = yield* store.peek(coord)
      if (chunk !== undefined) {
        chunks.set(chunkKey(coord), chunk)
      }
    }

    let unreadable = 0

    const cellAt = (x: BlockAxis, y: BlockAxis, z: BlockAxis): ChunkWindowCell => {
      if (y < 0) {
        unreadable += 1
        return { _tag: 'BelowWorld' }
      }
      if (y >= CHUNK_HEIGHT) {
        unreadable += 1
        return { _tag: 'AboveWorld' }
      }

      const coordinate = blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))
      const chunk = chunks.get(chunkKey(chunkCoordOf(coordinate)))
      if (chunk === undefined) {
        unreadable += 1
        return { _tag: 'Unloaded' }
      }

      const index = blockIndex(localOf(x), y, localOf(z))
      if (index >= chunk.blocks.length) {
        unreadable += 1
        return {
          _tag: 'CorruptBuffer',
          index: BlockStateIndex(index),
          length: BlockStateLength(chunk.blocks.length),
        }
      }

      return { _tag: 'Loaded', blockId: BlockId(readBlock(chunk.blocks, index)) }
    }

    const blockAt: ChunkWindow['blockAt'] = (x, y, z) => {
      const cell = cellAt(x, y, z)
      return cell._tag === 'Loaded' ? cell.blockId : UNREADABLE_BLOCK
    }
    const window: ChunkWindow = { blockAt, unreadableProbes: () => unreadable }
    cellReaders.set(window, cellAt)
    chunkLookups.set(window, (coord) => chunks.get(chunkKey(coord)))
    return window
  })
