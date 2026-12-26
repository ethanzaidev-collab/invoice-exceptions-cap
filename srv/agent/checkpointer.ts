/**
 * LangGraph checkpoints in the CAP database. LangChain's own savers bring a database driver each (SQLite, PostgreSQL,
 * MongoDB, Redis). This one goes through CQL, so the agent's state is in the same database as the exceptions, whichever
 * one CAP is configured for. It has run on SQLite; for SAP HANA only the tables have been generated.
 *
 * npm run test:checkpointer puts it through LangGraph's own conformance suite. One test is left out there, as the
 * suite itself does for LangChain's memory, SQLite and MongoDB savers: checkpoints are stored whole, not as deltas.
 */
import cds from '@sap/cds'
import type { RunnableConfig } from '@langchain/core/runnables'
import {
  BaseCheckpointSaver,
  compareWritesSortKeys,
  copyCheckpoint,
  getCheckpointId,
  maxChannelVersion,
  TASKS,
  WRITES_IDX_MAP,
  writesSortKey,
  type Checkpoint,
  type CheckpointListOptions,
  type CheckpointMetadata,
  type CheckpointPendingWrite,
  type CheckpointTuple,
  type PendingWrite,
} from '@langchain/langgraph-checkpoint'
import { reading, transaction } from '../lib/transaction.js'

const { SELECT, UPSERT, INSERT, DELETE } = cds.ql
const CHECKPOINTS = 'ap.AgentCheckpoints'
const WRITES = 'ap.AgentCheckpointWrites'

interface CheckpointRow {
  threadId: string
  checkpointNs: string
  checkpointId: string
  parentCheckpointId: string | null
  type: string
  checkpoint: string
  metadataType: string
  metadata: string
}

interface WriteRow {
  threadId: string
  checkpointNs: string
  checkpointId: string
  taskId: string
  idx: number
  taskPath: string
  channel: string
  type: string
  value: string
}

export class CdsCheckpointSaver extends BaseCheckpointSaver {
  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    if (config.configurable?.thread_id === undefined) return undefined
    const { threadId, checkpointNs } = place(config)
    const checkpointId = getCheckpointId(config)
    const row = await reading(() => {
      const query = SELECT.one.from(CHECKPOINTS).where({ threadId, checkpointNs, ...(checkpointId && { checkpointId }) })
      return query.orderBy('checkpointId desc') as unknown as Promise<CheckpointRow | null>
    })
    return row ? this.tupleOf(row) : undefined
  }

  async *list(config: RunnableConfig, options: CheckpointListOptions = {}): AsyncGenerator<CheckpointTuple> {
    const { thread_id, checkpoint_ns, checkpoint_id } = config.configurable ?? {}
    const before = options.before?.configurable?.checkpoint_id as string | undefined
    const where = {
      ...(thread_id !== undefined && { threadId: String(thread_id) }),
      ...(checkpoint_ns !== undefined && { checkpointNs: String(checkpoint_ns) }),
      ...(checkpoint_id && { checkpointId: String(checkpoint_id) }),
    }
    const rows = await reading(async () => {
      const query = SELECT.from(CHECKPOINTS)
      if (Object.keys(where).length) query.where(where)
      return (await query.orderBy('checkpointId desc')) as CheckpointRow[]
    })
    let left = options.limit ?? Infinity
    for (const row of rows) {
      if (left <= 0) return
      if (before && row.checkpointId >= before) continue
      const tuple = await this.tupleOf(row)
      const metadata = (tuple.metadata ?? {}) as Record<string, unknown>
      if (!Object.entries(options.filter ?? {}).every(([key, value]) => metadata[key] === value)) continue
      left -= 1
      yield tuple
    }
  }

  async put(config: RunnableConfig, checkpoint: Checkpoint, metadata: CheckpointMetadata): Promise<RunnableConfig> {
    const { threadId, checkpointNs } = place(config)
    const [type, value] = await this.dump(copyCheckpoint(checkpoint))
    const [metadataType, metadataValue] = await this.dump(metadata)
    await transaction('write checkpoint', () =>
      UPSERT.into(CHECKPOINTS).entries({
        threadId,
        checkpointNs,
        checkpointId: checkpoint.id,
        parentCheckpointId: (config.configurable?.checkpoint_id as string | undefined) ?? null,
        type,
        checkpoint: value,
        metadataType,
        metadata: metadataValue,
      } satisfies CheckpointRow) as unknown as Promise<unknown>
    )
    return configFor(threadId, checkpointNs, checkpoint.id)
  }

  async putWrites(config: RunnableConfig, writes: PendingWrite[], taskId: string, taskPath = ''): Promise<void> {
    const { threadId, checkpointNs } = place(config)
    const checkpointId = getCheckpointId(config)
    if (!checkpointId) throw new Error('Writes belong to a checkpoint, and the config names none')
    const rows: WriteRow[] = []
    for (const [index, [channel, value]] of writes.entries()) {
      const [type, text] = await this.dump(value)
      const idx = WRITES_IDX_MAP[channel] ?? index
      rows.push({ threadId, checkpointNs, checkpointId, taskId, idx, taskPath, channel: channel, type, value: text })
    }
    await transaction('write task results', async () => {
      const where = { threadId, checkpointNs, checkpointId, taskId }
      const existing = new Set(((await SELECT.from(WRITES).columns('idx').where(where)) as WriteRow[]).map((row) => row.idx))
      // A result, once stored, stands. Errors, interrupts and answers have negative numbers and are replaced.
      const fresh = rows.filter((row) => row.idx >= 0 && !existing.has(row.idx))
      const special = rows.filter((row) => row.idx < 0)
      if (fresh.length) await INSERT.into(WRITES).entries(fresh)
      if (special.length) await UPSERT.into(WRITES).entries(special)
    })
  }

  async deleteThread(threadId: string): Promise<void> {
    await transaction('delete thread', () => deleteCheckpointRows(threadId))
  }

  private async tupleOf(row: CheckpointRow): Promise<CheckpointTuple> {
    const { threadId, checkpointNs, checkpointId, parentCheckpointId } = row
    const pendingWrites = await this.writesOf(threadId, checkpointNs, checkpointId)
    const checkpoint = (await this.load(row.type, row.checkpoint)) as Checkpoint
    if (checkpoint.v < 4 && parentCheckpointId) {
      // Older checkpoints left the tasks still to be sent with their parent
      const earlier = await this.writesOf(threadId, checkpointNs, parentCheckpointId)
      checkpoint.channel_values[TASKS] = earlier.filter(([, channel]) => channel === TASKS).map(([, , value]) => value)
      const versions = Object.values(checkpoint.channel_versions)
      checkpoint.channel_versions[TASKS] = versions.length ? maxChannelVersion(...versions) : this.getNextVersion(undefined)
    }
    return {
      config: configFor(threadId, checkpointNs, checkpointId),
      checkpoint,
      metadata: (await this.load(row.metadataType, row.metadata)) as CheckpointMetadata,
      pendingWrites,
      ...(parentCheckpointId && { parentConfig: configFor(threadId, checkpointNs, parentCheckpointId) }),
    }
  }

  private async writesOf(threadId: string, checkpointNs: string, checkpointId: string): Promise<CheckpointPendingWrite[]> {
    const rows = await reading(async () => {
      return (await SELECT.from(WRITES).where({ threadId, checkpointNs, checkpointId })) as WriteRow[]
    })
    rows.sort((a, b) =>
      compareWritesSortKeys(writesSortKey(a.taskPath, a.taskId, a.idx), writesSortKey(b.taskPath, b.taskId, b.idx))
    )
    return Promise.all(
      rows.map(async ({ taskId, channel, type, value }): Promise<CheckpointPendingWrite> => [taskId, channel, await this.load(type, value)])
    )
  }

  /** JSON is kept readable; anything else is stored as base64. */
  private async dump(value: unknown): Promise<[type: string, text: string]> {
    const [type, bytes] = await this.serde.dumpsTyped(value)
    return [type, Buffer.from(bytes).toString(type === 'json' ? 'utf8' : 'base64')]
  }

  private async load(type: string, text: string): Promise<unknown> {
    return this.serde.loadsTyped(type, type === 'json' ? text : new Uint8Array(Buffer.from(text, 'base64')))
  }
}

/** For use inside a transaction that has more to do. */
export async function deleteCheckpointRows(threadId: string): Promise<void> {
  await DELETE.from(WRITES).where({ threadId })
  await DELETE.from(CHECKPOINTS).where({ threadId })
}

function place(config: RunnableConfig): { threadId: string; checkpointNs: string } {
  const threadId = config.configurable?.thread_id as string | undefined
  if (!threadId) throw new Error('A checkpoint needs a thread_id')
  return { threadId, checkpointNs: (config.configurable?.checkpoint_ns as string | undefined) ?? '' }
}

function configFor(thread_id: string, checkpoint_ns: string, checkpoint_id: string): RunnableConfig {
  return { configurable: { thread_id, checkpoint_ns, checkpoint_id } }
}
