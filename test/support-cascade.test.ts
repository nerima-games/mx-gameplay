import { describe, expect, it } from "vitest"
import fc from "fast-check"
import { Effect, Option, Result, Schema } from "effect"
import {
  AIR_BLOCK_ID,
  BlockPositionSchema,
  BlockIdSchema,
  ChunkAxis,
  DimensionRevisionSchema,
  WorldIdSchema,
  WorldRevisionSchema,
  blockIdOf,
  chunkCoord
} from "@nerima-games/mc-kernel"
import type { BlockStateValues, BlockType } from "@nerima-games/mc-kernel"
import {
  ChunkCapacity,
  ChunkStoreRegistry,
  ChunkStoreRegistryLayer,
  CHUNK_SIZE_XZ,
  type BlockWriteOutcome,
  type ChunkSource,
  type ChunkStoreApi
} from "@nerima-games/mc-worldgen"
import { emptyBlocks } from "@nerima-games/mc-worldgen/testing"
import { WORLD_HEIGHT } from "./support/chunk-store-double"
import { injectRawBlockId } from "./support/transactional-stage-doubles"
import {
  emptyPlayerStorage,
  itemStack,
  withInventory,
  emptyInventory,
  PlayerStorageSnapshotSchema,
  playerStorageOwnerRegistration,
  ReplicatedOwnerIdSchema,
  WorldCommitCoordinator,
  WorldCommitCoordinatorLayer,
  makeInventoryService,
  type StorageLocation
} from "@nerima-games/mc-sim"
import {
  BreakTransactionFailureSchema,
  BreakTransactionResultSchema,
  breakBlock,
  type BreakTransactionContext
} from "../src/domain/interactions/break-block.js"

const dimension = "overworld" as const
const chunk = chunkCoord(ChunkAxis(0), ChunkAxis(0))
const positionAt = (y: number) => Schema.decodeUnknownSync(BlockPositionSchema)({ x: 4, y, z: 4 })
const blockId = (type: BlockType) => Option.getOrThrow(blockIdOf(type))
const sand = blockId("sand")
const cactus = blockId("cactus")
const door = blockId("door")

const source: ChunkSource = (coord) =>
  Effect.succeed({
    coord,
    blocks: emptyBlocks(),
    biomes: Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, () => "PLAINS" as const)
  })

const decode = Schema.decodeUnknownSync
type BreakTransactionResult = Schema.Schema.Type<typeof BreakTransactionResultSchema>
type CommittedCascade = Extract<BreakTransactionResult, { _tag: "CommittedCascade" }>

const makePlayerStorage = () => {
  const tool = Result.getOrThrow(itemStack("iron_pickaxe", 1))
  const inventory = {
    slots: emptyInventory().slots.map((slot, index) => index === 0 ? tool : slot)
  }
  return decode(PlayerStorageSnapshotSchema)(Result.getOrThrow(withInventory(emptyPlayerStorage(), inventory)))
}

const makeFixture = async () => {
  const registryLayer = ChunkStoreRegistryLayer(() => source, ChunkCapacity(2))
  const registry = await Effect.runPromise(
    Effect.gen(function* () {
      return yield* ChunkStoreRegistry
    }).pipe(Effect.provide(registryLayer))
  )
  const ownerId = decode(ReplicatedOwnerIdSchema)("support-cascade-player")
  const initialStorage = makePlayerStorage()
  const coordinatorLayer = WorldCommitCoordinatorLayer({
    world: decode(WorldIdSchema)("support-cascade-world"),
    owners: [playerStorageOwnerRegistration(ownerId, initialStorage)],
    dimensions: [dimension],
    chunkStores: registry
  })
  const coordinator = await Effect.runPromise(
    Effect.gen(function* () {
      return yield* WorldCommitCoordinator
    }).pipe(Effect.provide(coordinatorLayer))
  )
  const store = registry.forDimension(dimension)
  await Effect.runPromise(store.load(chunk))
  const localInventory = await Effect.runPromise(makeInventoryService(initialStorage.inventory))
  const initialLocalStorage = await Effect.runPromise(localInventory.storageSnapshot)
  const context: BreakTransactionContext = {
    coordinator,
    dimension,
    ownerId,
    toolLocation: { _tag: "Inventory", slotIndex: 0 }
  }

  return {
    coordinator,
    context,
    initialStorage,
    localInventory,
    initialLocalStorage,
    store
  }
}

const seedCactusColumn = async (store: ChunkStoreApi, baseY: number, height: number) => {
  const positions = Array.from({ length: height + 1 }, (_, offset) => positionAt(baseY + offset))
  const outcomes: Array<BlockWriteOutcome> = await Effect.runPromise(
    Effect.forEach(
      positions,
      (position, index) => store.setBlock(position, index === 0 ? sand : cactus),
      { concurrency: 1 },
    ),
  )
  expect(outcomes.map(({ _tag }) => _tag)).toEqual(Array.from({ length: height + 1 }, () => "Written"))
  return positions
}

const readBlocks = async (store: ChunkStoreApi, positions: ReadonlyArray<ReturnType<typeof positionAt>>) =>
  Promise.all(positions.map((position) => Effect.runPromise(store.getBlock(position))))

const readOwnerStorage = (coordinator: BreakTransactionContext["coordinator"], ownerId: BreakTransactionContext["ownerId"]) =>
  Effect.runPromise(coordinator.snapshot(ownerId, PlayerStorageSnapshotSchema))

const wallTorch = blockId("redstone_wall_torch")

const assertFiniteBrandedCommit = (result: CommittedCascade) => {
  const worldRevision = decode(WorldRevisionSchema)(result.worldRevision)
  const dimensionRevision = decode(DimensionRevisionSchema)(result.dimensionRevision)
  expect(Number.isFinite(worldRevision)).toBe(true)
  expect(Number.isFinite(dimensionRevision)).toBe(true)
  expect(worldRevision).toBeGreaterThan(0)
  expect(dimensionRevision).toBeGreaterThan(0)
  decode(BlockPositionSchema)(result.primary)
  for (const position of result.removed) decode(BlockPositionSchema)(position)
}

describe("breakBlock support cascade transaction", () => {
  it("decodes finite branded results and returns deterministic breadth-first removal order", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 8 }), async (height) => {
        const first = await makeFixture()
        const second = await makeFixture()
        const baseY = 60
        const firstPositions = await seedCactusColumn(first.store, baseY, height)
        const secondPositions = await seedCactusColumn(second.store, baseY, height)
        const primary = firstPositions[0]
        if (primary === undefined) throw new Error("the support position was not generated")

        const firstRaw = await Effect.runPromise(breakBlock(first.store, primary, first.context))
        const secondRaw = await Effect.runPromise(breakBlock(second.store, primary, second.context))
        const firstResult = decode(BreakTransactionResultSchema)(firstRaw)
        const secondResult = decode(BreakTransactionResultSchema)(secondRaw)
        expect(firstResult._tag).toBe("CommittedCascade")
        expect(secondResult._tag).toBe("CommittedCascade")
        if (firstResult._tag !== "CommittedCascade" || secondResult._tag !== "CommittedCascade") return

        assertFiniteBrandedCommit(firstResult)
        assertFiniteBrandedCommit(secondResult)
        expect(secondResult).toEqual(firstResult)
        const expected = firstPositions.map((position) => decode(BlockPositionSchema)(position))
        expect(decode(BlockPositionSchema)(firstResult.primary)).toEqual(expected[0])
        expect(firstResult.removed.map((position) => decode(BlockPositionSchema)(position))).toEqual(expected)
        expect(secondResult.removed).toEqual(firstResult.removed)
        expect(secondResult.yielded).toEqual(firstResult.yielded)

        const firstAfter = await readBlocks(first.store, firstPositions)
        const secondAfter = await readBlocks(second.store, secondPositions)
        expect(firstAfter).toEqual(secondAfter)
        expect(firstAfter.every((reading) => reading._tag === "Block" && reading.block === AIR_BLOCK_ID)).toBe(true)

        const firstStorage = await readOwnerStorage(first.coordinator, first.context.ownerId)
        const secondStorage = await readOwnerStorage(second.coordinator, second.context.ownerId)
        expect(firstStorage.state).toEqual(secondStorage.state)
        expect(firstStorage.revision).toBe(firstResult.worldRevision)
        expect(firstStorage.revision).toBe(1)
        expect(firstResult.dimensionRevision).toBe(1)
        const beforeDurability = first.initialStorage.inventoryDurability[0]
        const afterDurability = firstStorage.state.inventoryDurability[0]
        if (
          beforeDurability === undefined ||
          beforeDurability === null ||
          afterDurability === undefined ||
          afterDurability === null
        ) throw new Error("the generated pickaxe has no durability")
        expect(afterDurability.current).toBe(beforeDurability.current - 1)
        expect(firstStorage.state.inventory.slots[0]?.item).toBe("iron_pickaxe")
        expect(await Effect.runPromise(first.localInventory.storageSnapshot)).toEqual(first.initialLocalStorage)
      }),
      { numRuns: 20, seed: 742019 }
    )
  })

  it("leaves blocks and tool durability unchanged when tool damage is rejected", async () => {
    const fixture = await makeFixture()
    const positions = await seedCactusColumn(fixture.store, 60, 3)
    const primary = positions[0]
    if (primary === undefined) throw new Error("the support position was not generated")
    const beforeBlocks = await readBlocks(fixture.store, positions)
    const beforeStorage = await readOwnerStorage(fixture.coordinator, fixture.context.ownerId)
    const invalidToolContext: BreakTransactionContext = {
      ...fixture.context,
      toolLocation: { _tag: "Inventory", slotIndex: -1 } satisfies StorageLocation
    }

    const raw = await Effect.runPromise(breakBlock(fixture.store, primary, invalidToolContext))
    const result = decode(BreakTransactionResultSchema)(raw)
    expect(result._tag).toBe("TransactionFailure")
    if (result._tag !== "TransactionFailure") return
    const failure = decode(BreakTransactionFailureSchema)(result.failure)
    expect(failure).toEqual({ _tag: "ToolDamageRejected", reason: "InvalidLocation" })

    const afterBlocks = await readBlocks(fixture.store, positions)
    const afterStorage = await readOwnerStorage(fixture.coordinator, fixture.context.ownerId)
    expect(afterBlocks).toEqual(beforeBlocks)
    expect(afterStorage.state).toEqual(beforeStorage.state)
    expect(await Effect.runPromise(fixture.localInventory.storageSnapshot)).toEqual(fixture.initialLocalStorage)
  })

  it("removes the matching upper door half with the lower half", async () => {
    const fixture = await makeFixture()
    const lower = positionAt(60)
    const upper = positionAt(61)
    expect((await Effect.runPromise(fixture.store.setBlock(lower, door)))._tag).toBe("Written")
    expect((await Effect.runPromise(fixture.store.setBlock(upper, door)))._tag).toBe("Written")

    const raw = await Effect.runPromise(breakBlock(fixture.store, lower, fixture.context))
    const result = decode(BreakTransactionResultSchema)(raw)

    expect(result._tag).toBe("CommittedCascade")
    if (result._tag !== "CommittedCascade") return
    expect(result.removed).toEqual([lower, upper])
    expect(await readBlocks(fixture.store, [lower, upper])).toEqual([
      { _tag: "Block", block: AIR_BLOCK_ID },
      { _tag: "Block", block: AIR_BLOCK_ID },
    ])
    const ownerAfter = await readOwnerStorage(fixture.coordinator, fixture.context.ownerId)
    const beforeDurability = fixture.initialStorage.inventoryDurability[0]
    const afterDurability = ownerAfter.state.inventoryDurability[0]
    if (
      beforeDurability === undefined ||
      beforeDurability === null ||
      afterDurability === undefined ||
      afterDurability === null
    ) {
      throw new Error("the iron pickaxe has no durability")
    }
    expect(afterDurability.current).toBe(beforeDurability.current - 1)
    expect(ownerAfter.revision).toBe(1)
    expect(await Effect.runPromise(fixture.localInventory.storageSnapshot)).toEqual(fixture.initialLocalStorage)
  })

  it("breaks a block at the world ceiling when the above observation is out of world", async () => {
    const fixture = await makeFixture()
    const primary = positionAt(WORLD_HEIGHT - 1)
    expect((await Effect.runPromise(fixture.store.setBlock(primary, blockId("dirt"))))._tag).toBe("Written")

    const raw = await Effect.runPromise(breakBlock(fixture.store, primary, fixture.context))
    const result = decode(BreakTransactionResultSchema)(raw)

    expect(result._tag).toBe("CommittedCascade")
    if (result._tag !== "CommittedCascade") return
    expect(result.primary).toEqual(primary)
    expect(result.removed).toEqual([primary])
    expect(await readBlocks(fixture.store, [primary])).toEqual([{ _tag: "Block", block: AIR_BLOCK_ID }])
  })

  it("returns the unregistered primary block as a typed world-data failure", async () => {
    const fixture = await makeFixture()
    const primary = positionAt(60)
    const unknownBlock = decode(BlockIdSchema)(65_535)
    expect((await Effect.runPromise(fixture.store.setBlock(primary, sand)))._tag).toBe("Written")
    await Effect.runPromise(injectRawBlockId(fixture.store, primary, unknownBlock))

    const raw = await Effect.runPromise(breakBlock(fixture.store, primary, fixture.context))
    const result = decode(BreakTransactionResultSchema)(raw)

    expect(result).toMatchObject({
      _tag: "TransactionFailure",
      failure: {
        _tag: "WorldDataFault",
        failure: { _tag: "EntityWorldUnregisteredBlockId", cell: primary, blockId: unknownBlock },
      },
    })
    expect(await readBlocks(fixture.store, [primary])).toEqual([{ _tag: "Block", block: unknownBlock }])
    expect((await readOwnerStorage(fixture.coordinator, fixture.context.ownerId)).revision).toBe(0)
  })

  it("faults a support cascade on an unregistered upper block without removing either cell", async () => {
    const fixture = await makeFixture()
    const primary = positionAt(60)
    const upper = positionAt(61)
    const unknownBlock = decode(BlockIdSchema)(65_535)
    expect((await Effect.runPromise(fixture.store.setBlock(primary, sand)))._tag).toBe("Written")
    expect((await Effect.runPromise(fixture.store.setBlock(upper, sand)))._tag).toBe("Written")
    await Effect.runPromise(injectRawBlockId(fixture.store, upper, unknownBlock))

    const raw = await Effect.runPromise(breakBlock(fixture.store, primary, fixture.context))
    const result = decode(BreakTransactionResultSchema)(raw)

    expect(result).toMatchObject({
      _tag: "TransactionFailure",
      failure: {
        _tag: "WorldDataFault",
        failure: { _tag: "EntityWorldUnregisteredBlockId", cell: upper, blockId: unknownBlock },
      },
    })
    expect(await readBlocks(fixture.store, [primary, upper])).toEqual([
      { _tag: "Block", block: sand },
      { _tag: "Block", block: unknownBlock },
    ])
    expect((await readOwnerStorage(fixture.coordinator, fixture.context.ownerId)).revision).toBe(0)
  })

  it("keeps a supported block above the primary break target", async () => {
    const fixture = await makeFixture()
    const primary = positionAt(60)
    const supportedAbove = positionAt(61)
    expect((await Effect.runPromise(fixture.store.setBlock(primary, blockId("dirt"))))._tag).toBe("Written")
    expect((await Effect.runPromise(fixture.store.setBlock(supportedAbove, blockId("stone"))))._tag).toBe("Written")

    const raw = await Effect.runPromise(breakBlock(fixture.store, primary, fixture.context))
    const result = decode(BreakTransactionResultSchema)(raw)

    expect(result._tag).toBe("CommittedCascade")
    if (result._tag !== "CommittedCascade") return
    expect(result.removed).toEqual([primary])
    expect(await readBlocks(fixture.store, [primary, supportedAbove])).toEqual([
      { _tag: "Block", block: AIR_BLOCK_ID },
      { _tag: "Block", block: blockId("stone") },
    ])
  })

  it("rejects a support cascade when the world revision changes after its primary observation", async () => {
    const fixture = await makeFixture()
    const positions = await seedCactusColumn(fixture.store, 60, 1)
    const primary = positions[0]
    if (primary === undefined) throw new Error("the support position was not generated")
    let observations = 0
    const coordinator: BreakTransactionContext["coordinator"] = {
      ...fixture.coordinator,
      observe: (requestedOwnerId, schema, reads) =>
        fixture.coordinator.observe(requestedOwnerId, schema, reads).pipe(
          Effect.tap(() => {
            observations += 1
            if (observations !== 1) return Effect.void
            return Effect.gen(function* () {
              const expectedRevision = yield* fixture.coordinator.revision
              const expectedDimensionRevision = yield* fixture.coordinator.dimensionRevision(dimension)
              yield* Effect.orDie(fixture.coordinator.commit({
                expectedRevision,
                expectedDimensions: [{ dimension, expectedRevision: expectedDimensionRevision }],
                changes: [{ ownerId: fixture.context.ownerId, state: fixture.initialStorage }],
              }))
            })
          }),
        ),
    }
    const beforeBlocks = await readBlocks(fixture.store, positions)
    const beforeOwner = await readOwnerStorage(fixture.coordinator, fixture.context.ownerId)

    const raw = await Effect.runPromise(breakBlock(fixture.store, primary, {
      ...fixture.context,
      coordinator,
    }))
    const result = decode(BreakTransactionResultSchema)(raw)

    expect(result).toMatchObject({
      _tag: "TransactionFailure",
      failure: { _tag: "ObservationChanged", expectedWorldRevision: 0, actualWorldRevision: 1 },
    })
    expect(observations).toBe(2)
    expect(await readBlocks(fixture.store, positions)).toEqual(beforeBlocks)
    const afterOwner = await readOwnerStorage(fixture.coordinator, fixture.context.ownerId)
    expect(afterOwner.state).toEqual(beforeOwner.state)
    expect(await Effect.runPromise(fixture.localInventory.storageSnapshot)).toEqual(fixture.initialLocalStorage)
  })
})

describe("the two halves of a door or bed", () => {
  const at = (x: number, y: number, z: number) => decode(BlockPositionSchema)({ x, y, z })
  const stone = blockId("stone")
  const bed = blockId("bed")
  const doorHalf = (half: "lower" | "upper") =>
    ({ block: door, state: { facing: "north", hinge: "left", half, open: false, powered: false } }) as const
  const bedPart = (part: "foot" | "head", facing: "north" | "east" = "east") =>
    ({ block: bed, state: { facing, occupied: false, part } }) as const
  type Cell = Readonly<{ block: typeof door; state?: BlockStateValues }>

  const breakOne = async (
    cells: ReadonlyArray<readonly [ReturnType<typeof positionAt>, Cell]>,
    target: ReturnType<typeof positionAt>,
  ) => {
    const fixture = await makeFixture()
    const written = await Effect.runPromise(Effect.forEach(cells, ([position, { block, state }]) =>
      fixture.store.setBlock(position, block, state)))
    expect(written.map(({ _tag }) => _tag)).toEqual(cells.map(() => "Written"))
    const result = await Effect.runPromise(breakBlock(fixture.store, target, {
      ...fixture.context,
      readBlockState: (position) => Effect.map(Effect.orDie(fixture.store.getBlockWithState(position)), (reading) =>
        reading._tag === "Block"
          ? { _tag: "Found", cell: { block: reading.block, state: reading.state ?? {} } }
          : { _tag: "Unavailable", reason: reading._tag }),
    }))
    const left = await readBlocks(fixture.store, cells.map(([position]) => position))
    return { result, left: left.map((reading) => reading._tag === "Block" ? reading.block : reading._tag) }
  }

  it.each(["lower", "upper"] as const)("removes the whole door when its %s half is broken", async (broken) => {
    const lower = at(4, 60, 4)
    const upper = at(4, 61, 4)
    const { result, left } = await breakOne(
      [[lower, doorHalf("lower")], [upper, doorHalf("upper")]],
      broken === "lower" ? lower : upper,
    )

    expect(result).toMatchObject({
      _tag: "CommittedCascade",
      yielded: door,
      removed: broken === "lower" ? [lower, upper] : [upper, lower],
    })
    expect(left).toEqual([AIR_BLOCK_ID, AIR_BLOCK_ID])
  })

  it.each(["foot", "head"] as const)("removes the whole bed and what stood on it when its %s is broken", async (broken) => {
    const foot = at(4, 60, 4)
    const head = at(5, 60, 4)
    const torches = [at(4, 61, 4), at(5, 61, 4)] as const
    const { result, left } = await breakOne([
      [foot, bedPart("foot")],
      [head, bedPart("head")],
      ...torches.map((position) => [position, { block: blockId("torch") }] as const),
    ], broken === "foot" ? foot : head)

    expect(result).toMatchObject({ _tag: "CommittedCascade", yielded: bed })
    expect(left).toEqual([AIR_BLOCK_ID, AIR_BLOCK_ID, AIR_BLOCK_ID, AIR_BLOCK_ID])
  })

  it.each([
    ["another bed's foot", bedPart("foot")],
    ["a head that faces another way", bedPart("head", "north")],
    ["a different block", { block: stone }],
  ] as const)("breaks a lone foot without touching %s", async (_name, neighbor) => {
    const foot = at(4, 60, 4)
    const { result, left } = await breakOne([[foot, bedPart("foot")], [at(5, 60, 4), neighbor]], foot)

    expect(result).toMatchObject({ _tag: "CommittedCascade", removed: [foot] })
    expect(left).toEqual([AIR_BLOCK_ID, neighbor.block])
  })

  it("refuses to break half a bed whose other half is not loaded", async () => {
    const foot = at(15, 60, 4)
    const { result, left } = await breakOne([[foot, bedPart("foot")]], foot)

    expect(result).toEqual({
      _tag: "TransactionFailure",
      failure: { _tag: "BlockUnavailable", reason: "chunk-not-loaded" },
    })
    expect(left).toEqual([bed])
  })

  it.each([
    ["cannot be read", { _tag: "Unsupported", operation: "readState" }],
    ["has no direction", { _tag: "Found", cell: { block: bed, state: {} } }],
  ] as const)("breaks a bed alone when its state %s", async (_name, reading) => {
    const fixture = await makeFixture()
    const foot = at(4, 60, 4)
    await Effect.runPromise(fixture.store.setBlock(foot, bed))

    expect(await Effect.runPromise(breakBlock(fixture.store, foot, {
      ...fixture.context,
      readBlockState: () => Effect.succeed(reading),
    }))).toMatchObject({ _tag: "CommittedCascade", removed: [foot] })
  })
})

describe("wall torches on a broken wall", () => {
  it("removes the torches facing away from the broken cell and keeps the others", async () => {
    const fixture = await makeFixture()
    const at = (x: number, y: number, z: number) => decode(BlockPositionSchema)({ x, y, z })
    const wall = at(4, 64, 4)
    const hanging = [at(4, 64, 3), at(5, 64, 4)]
    const otherWall = at(3, 64, 4)
    await Effect.runPromise(Effect.forEach(
      [[wall, blockId("stone")], ...[...hanging, otherWall].map((position) => [position, wallTorch] as const)] as const,
      ([position, block]) => fixture.store.setBlock(position, block),
      { concurrency: 1 },
    ))
    const facings = new Map([["5,64,4", "east"], ["4,64,3", "north"], ["3,64,4", "east"]] as const)

    const result = await Effect.runPromise(breakBlock(fixture.store, wall, {
      ...fixture.context,
      readBlockState: (position) => Effect.succeed({
        _tag: "Found",
        cell: { block: wallTorch, state: { facing: facings.get(`${position.x},${position.y},${position.z}` as "5,64,4")! } },
      }),
    }))

    expect(result._tag).toBe("CommittedCascade")
    if (result._tag !== "CommittedCascade") return
    expect(result.removed).toStrictEqual([wall, ...hanging])
    expect(await readBlocks(fixture.store, [otherWall])).toMatchObject([{ _tag: "Block", block: wallTorch }])
  })

  it("leaves a wall torch whose facing cannot be read", async () => {
    const fixture = await makeFixture()
    const wall = positionAt(64)
    const torch = decode(BlockPositionSchema)({ x: 5, y: 64, z: 4 })
    await Effect.runPromise(fixture.store.setBlock(wall, blockId("stone")))
    await Effect.runPromise(fixture.store.setBlock(torch, wallTorch))

    const result = await Effect.runPromise(breakBlock(fixture.store, wall, fixture.context))

    expect(result).toMatchObject({ _tag: "CommittedCascade", removed: [wall] })
  })
})

describe("failures while looking for wall torches", () => {
  it.each(["ObservationFailed", "ObservationChanged", "ObservationIncomplete"] as const)(
    "returns %s from the third observation",
    async (tag) => {
      const fixture = await makeFixture()
      const wall = positionAt(64)
      await Effect.runPromise(fixture.store.setBlock(wall, blockId("stone")))
      let observations = 0
      const coordinator: BreakTransactionContext["coordinator"] = {
        ...fixture.coordinator,
        observe: (requestedOwnerId, schema, reads) =>
          fixture.coordinator.observe(requestedOwnerId, schema, reads).pipe(
            Effect.flatMap((snapshot) => {
              observations += 1
              if (observations !== 3) return Effect.succeed(snapshot)
              if (tag === "ObservationFailed") return Effect.fail("unreadable" as never)
              const altered = tag === "ObservationChanged" ? { revision: 999 as never } : { blocks: [] }
              return Effect.succeed(Object.assign({}, snapshot, altered))
            }),
          ),
      }

      const result = await Effect.runPromise(breakBlock(fixture.store, wall, {
        ...fixture.context,
        coordinator,
        readBlockState: () => Effect.succeed({ _tag: "Unavailable" as const, reason: "ChunkNotLoaded" as const }),
      }))

      expect(result).toMatchObject({ _tag: "TransactionFailure", failure: { _tag: tag } })
    },
  )
})
