/**
 * Carries out decisions. The rows in ap.Decisions are the queue: a decision without processedAt is work to do,
 * no matter which process wrote it or whether that process is still alive.
 *
 * One worker at a time works on an exception, under a lease that runs out by itself. If two should ever overlap,
 * because one froze for longer than its lease, the posting key still keeps the ERP at one document.
 */
import { randomUUID } from 'node:crypto'
import cds from '@sap/cds'
import { Command } from '@langchain/langgraph'
import { reading, transaction } from '../lib/transaction.js'
import { deleteCheckpointRows } from './checkpointer.js'
import type { AgentGraph } from './graph.js'
import type { Decision } from './store.js'

const { SELECT, INSERT, UPDATE } = cds.ql
const LOG = cds.log('agent')

/**
 * Long enough for the slowest step, a model call that is cut off after 30 seconds. It is extended after every step.
 * If a process dies, its work waits until the lease has run out.
 */
const LEASE_MS = Number(process.env.IEC_LEASE_SECONDS || 120) * 1000
const RETRY_MS = [5_000, 30_000, 120_000, 600_000, 3_600_000]

export class Runner {
  private readonly id = randomUUID()

  constructor(
    private readonly graph: AgentGraph,
    private readonly now: () => number = Date.now
  ) {}

  /** Works off everything that is open for one exception. Never throws: what fails is kept and tried again later. */
  async work(exceptionId: string, options: { force?: boolean } = {}): Promise<void> {
    try {
      await this.workOff(exceptionId, options.force ?? true)
    } catch (error) {
      LOG.error(`Exception ${exceptionId}:`, error)
    }
  }

  private async workOff(exceptionId: string, force: boolean): Promise<void> {
    for (;;) {
      if (!(await this.nextDecision(exceptionId))) return
      if (!(await this.claim(exceptionId, force))) return
      let done = false
      try {
        for (let next = await this.nextDecision(exceptionId); next; next = await this.nextDecision(exceptionId)) {
          await this.carryOut(exceptionId, next)
        }
        done = true
      } catch (error) {
        LOG.error(`Exception ${exceptionId}:`, error)
        await this.release(exceptionId, String((error as Error)?.message ?? error))
        return
      } finally {
        if (done) await this.release(exceptionId, null)
      }
      // A decision may have come in after the last look and before the lease was given up
    }
  }

  /** Finds work nobody is doing: after a restart, after a failure, after the death of another instance. */
  async sweep(): Promise<number> {
    const open = await reading(async () => {
      return (await SELECT.distinct.from('ap.Decisions').columns('exception_ID').where({ processedAt: null })) as {
        exception_ID: string
      }[]
    })
    for (const { exception_ID } of open) await this.work(exception_ID, { force: false })
    return open.length
  }

  private async carryOut(exceptionId: string, { decision, invoiceId, rowId }: OpenDecision): Promise<void> {
    const config = { configurable: { thread_id: exceptionId }, durability: 'sync' as const, recursionLimit: 40 }
    const drive = async (input: unknown) => {
      for await (const _ of await this.graph.stream(input as never, config)) await this.extendLease(exceptionId)
    }

    let state = await this.graph.getState(config)
    if (!state.config.configurable?.checkpoint_id) {
      if (decision.sequence !== 1) throw new Error(`No thread for decision ${decision.sequence}`)
      await drive({ exceptionId, invoiceId, decision, proposer: decision.decidedBy, picked: null, letter: null, changed: false, document: null })
    } else {
      // Finish what an earlier process left behind before handing over anything new
      if (!isAtRest(state)) await drive(null)
      state = await this.graph.getState(config)
      if ((state.values.decision?.sequence ?? 0) < decision.sequence) await drive(new Command({ resume: decision }))
    }

    state = await this.graph.getState(config)
    if (state.values.decision?.sequence !== decision.sequence || !isAtRest(state))
      throw new Error(`Decision ${decision.sequence} was not carried through`)

    const isFinished = !isWaiting(state)
    await transaction('mark decision as processed', async () => {
      await UPDATE.entity('ap.Decisions').set({ processedAt: new Date(this.now()).toISOString() }).where({ ID: rowId })
      // The decisions and the audit log are the record. The checkpoints have done their work, and they hold the
      // supplier's text, so they go when the exception is closed: in the same step, or a crash could leave them behind.
      if (isFinished) await deleteCheckpointRows(exceptionId)
    })
  }

  private async nextDecision(exceptionId: string): Promise<OpenDecision | null> {
    return reading(async () => {
      const row = await SELECT.one
        .from('ap.Decisions')
        .where({ exception_ID: exceptionId, processedAt: null })
        .orderBy('sequence')
      if (!row) return null
      const exception = await SELECT.one.from('ap.InvoiceExceptions').columns('Invoice').where({ ID: exceptionId })
      return {
        rowId: row.ID,
        invoiceId: exception!.Invoice,
        decision: {
          sequence: row.sequence,
          kind: row.kind,
          action: row.action_code ?? null,
          note: row.Note ?? null,
          decidedBy: row.decidedBy,
          decidedAs: row.DecidedAs,
          proposalDigest: row.ProposalDigest ?? null,
        },
      }
    })
  }

  private async claim(exceptionId: string, force: boolean): Promise<boolean> {
    return transaction('claim', async () => {
      const now = new Date(this.now()).toISOString()
      const lease = { LeaseOwner: this.id, LeaseUntil: new Date(this.now() + LEASE_MS).toISOString() }
      const affected = force
        ? await UPDATE.entity('ap.AgentRuns')
            .set(lease)
            .where`exception = ${exceptionId} and (LeaseUntil is null or LeaseUntil < ${now})`
        : await UPDATE.entity('ap.AgentRuns')
            .set(lease)
            .where`exception = ${exceptionId} and (LeaseUntil is null or LeaseUntil < ${now}) and (NextAttempt is null or NextAttempt <= ${now})`
      if (Number(affected) === 1) return true
      if (await SELECT.one.from('ap.AgentRuns').columns('exception').where({ exception: exceptionId })) return false
      await INSERT.into('ap.AgentRuns').entries({ exception: exceptionId, ...lease })
      return true
    })
  }

  private async extendLease(exceptionId: string): Promise<void> {
    await transaction('extend lease', () =>
      UPDATE.entity('ap.AgentRuns')
        .set({ LeaseUntil: new Date(this.now() + LEASE_MS).toISOString() })
        .where({ exception: exceptionId, LeaseOwner: this.id }) as never
    )
  }

  private async release(exceptionId: string, failure: string | null): Promise<void> {
    await transaction('release', async () => {
      const row = await SELECT.one.from('ap.AgentRuns').where({ exception: exceptionId, LeaseOwner: this.id })
      if (!row) return
      const attempts = failure === null ? 0 : row.Attempts + 1
      const pause = RETRY_MS[Math.min(attempts, RETRY_MS.length) - 1]
      await UPDATE.entity('ap.AgentRuns')
        .set({
          LeaseUntil: null,
          Attempts: attempts,
          LastError: failure?.slice(0, 1000) ?? null,
          NextAttempt: failure === null ? null : new Date(this.now() + pause!).toISOString(),
        })
        .where({ exception: exceptionId })
    })
  }
}

interface OpenDecision {
  rowId: string
  invoiceId: string
  decision: Decision
}

/**
 * Waiting for a person, or finished. A thread that still has a task is not finished, even if `next` is empty: that
 * is how it looks when the process died between saving the result of a node and saving the checkpoint after it.
 */
function isAtRest(state: Awaited<ReturnType<AgentGraph['getState']>>): boolean {
  return isWaiting(state) || state.tasks.length === 0
}

/**
 * A task keeps its interrupt after it was answered. If the process died right after the answer had been taken in, the
 * thread looks as if it were still waiting, although the state already shows the answer. `next` tells the difference:
 * a task that has its result is no longer in there.
 */
function isWaiting(state: Awaited<ReturnType<AgentGraph['getState']>>): boolean {
  return state.tasks.some((task) => (task.interrupts?.length ?? 0) > 0 && state.next.includes(task.name))
}
