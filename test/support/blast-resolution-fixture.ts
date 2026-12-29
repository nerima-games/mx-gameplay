import { Effect } from 'effect'
import { EntityId } from '@nerima-games/mc-sim'
import type { BlockId, BlockPosition, Position } from '@nerima-games/mc-kernel'
import type { BlockStateCodecFailure, LightQueueUnderflowError } from '@nerima-games/mc-worldgen'
import { CREEPER_KIND, resolveBlasts, type BlastResolution, type MobBehaviour } from '../../src/domain/entities/mob-frame'
import { makeChunkStoreDouble, world, type ChunkStoreDouble } from './chunk-store-double'
import { makeEntityManagerDouble } from './entity-manager-double'
import { position } from './coordinate-fixtures'

export const runBlast = (
  blocks: ReadonlyArray<readonly [BlockPosition, BlockId]>,
  loaded: ReadonlyArray<string>,
  power: number = 3,
  center: Position = position(8.5, 64.5, 8.5),
): Effect.Effect<{ store: ChunkStoreDouble; writes: BlockPosition[]; result: BlastResolution }, BlockStateCodecFailure | LightQueueUnderflowError> => Effect.gen(function* () {
  const store = yield* makeChunkStoreDouble(world(blocks), loaded)
  const roster = yield* makeEntityManagerDouble<MobBehaviour>()
  const writes: BlockPosition[] = []
  const api = { ...store.api, setBlock: (...args: Parameters<typeof store.api.setBlock>) => {
    writes.push(args[0])
    return store.api.setBlock(...args)
  } }
  const result = yield* resolveBlasts(roster.api, api, [{
    source: EntityId('test:blast'), kind: CREEPER_KIND, at: center,
    explosion: { source: 'creeper', power },
  }])
  return { store, writes, result }
})
