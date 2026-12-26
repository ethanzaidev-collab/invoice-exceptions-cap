import cds from '@sap/cds'
import type { Request } from '@sap/cds'
import { refusalFor, type Decider, type ReleaseRole } from './domain/authority.js'
import { uuidFrom } from './domain/digest.js'
import { agent } from './agent/index.js'
import { checkIncoming } from './agent/intake.js'
import { audit, type Decision } from './agent/store.js'
import { transaction } from './lib/transaction.js'

const { SELECT, INSERT, UPDATE } = cds.ql

type Status = 'NEW' | 'WORKING' | 'DECISION' | 'SENT_BACK' | 'RELEASED' | 'WAITING_GR' | 'PURCHASING'

/** From which status a decision can be taken, and the status until it has been carried out. */
const STEPS: Record<Decision['kind'], { from: Status[]; meanwhile: Status }> = {
  ANALYSE: { from: ['NEW', 'DECISION', 'SENT_BACK', 'WAITING_GR', 'PURCHASING'], meanwhile: 'WORKING' },
  CHOOSE: { from: ['DECISION', 'SENT_BACK'], meanwhile: 'WORKING' },
  APPROVE: { from: ['DECISION'], meanwhile: 'RELEASED' },
  SEND_BACK: { from: ['DECISION'], meanwhile: 'WORKING' },
}

interface ExceptionRow {
  ID: string
  Invoice: string
  CompanyCode: string
  status_code: Status
  version: number
  lastDecision: number
  proposedAction_code: string | null
  ReleaseRole: ReleaseRole | null
  ProposalDigest: string | null
  ProposedBy: string | null
  OrderCreators: string | null
}

interface OptionRow {
  ID: string
  exception_ID: string
  action_code: string
  isProposed: boolean
}

export class ExceptionService extends cds.ApplicationService {
  override async init(): Promise<void> {
    this.on('checkIncomingInvoices', async (req: Request) => {
      const companyCodes = [(req.user.attr as Record<string, string | string[]>).CompanyCode ?? []].flat()
      return checkIncoming(await agent(), req.user.id, companyCodes)
    })

    this.on('analyse', 'Exceptions', async (req: Request) => {
      const row = await this.exceptionOf(req)
      return this.decide(req, row, versionSeen(req), { kind: 'ANALYSE', decidedAs: 'APClerk' })
    })

    this.on('approve', 'Exceptions', async (req: Request) => {
      const row = await this.exceptionOf(req)
      const version = versionSeen(req)
      if (row.status_code !== 'DECISION') return req.reject(409, 'error.notWaiting')
      const decider = await deciderOf(req.user)
      const refusal = refusalFor(decider, proposalOf(row))
      if (refusal) return this.refuse(req, row, refusal)
      const decidedAs = decider.roles.includes('APApprover') ? 'APApprover' : 'APClerk'
      return this.decide(req, row, version, { kind: 'APPROVE', decidedAs, action: row.proposedAction_code, note: req.data.Note })
    })

    this.on('sendBack', 'Exceptions', async (req: Request) => {
      const row = await this.exceptionOf(req)
      const note = String(req.data.Note ?? '').trim()
      if (!note) return req.reject(400, 'error.noteNeeded')
      return this.decide(req, row, versionSeen(req), { kind: 'SEND_BACK', decidedAs: 'APApprover', note })
    })

    this.on('choose', 'ResolutionOptions', async (req: Request) => {
      const option = await SELECT.one.from('ap.ResolutionOptions').where({ ID: keyOf(req) })
      if (!option) return req.reject(409, 'error.notAnOption')
      const row = await SELECT.one.from('ap.InvoiceExceptions').where({ ID: option.exception_ID })
      return this.decide(req, row, row.version, { kind: 'CHOOSE', decidedAs: 'APClerk', action: option.action_code })
    })

    this.after('READ', 'Exceptions', (rows, req) => showWhatIsPossible(rows as object[], req, 'Exceptions'))
    this.after('READ', 'ResolutionOptions', (rows, req) => showWhatIsPossible(rows as object[], req, 'ResolutionOptions'))

    await super.init()
  }

  private async exceptionOf(req: Request): Promise<ExceptionRow> {
    const row = await SELECT.one.from('ap.InvoiceExceptions').where({ ID: keyOf(req) })
    return row ?? req.reject(404)
  }

  /**
   * Stores a decision and changes the status, in the transaction of the request: both or neither. The version in
   * the condition makes the first of two simultaneous decisions the only one. The agent starts after the commit.
   */
  private async decide(
    req: Request,
    row: ExceptionRow,
    version: number,
    what: { kind: Decision['kind']; decidedAs: string; action?: string | null; note?: string | null }
  ): Promise<void> {
    const { from, meanwhile } = STEPS[what.kind]
    if (!from.includes(row.status_code)) return req.reject(409, what.kind === 'ANALYSE' ? 'error.notOpen' : 'error.notWaiting')
    const sequence = row.lastDecision + 1
    const affected = await UPDATE.entity('ap.InvoiceExceptions')
      .set({ status_code: meanwhile, version: { '+=': 1 }, lastDecision: sequence } as never)
      .where({ ID: row.ID, version, lastDecision: row.lastDecision, status_code: { in: from } })
    if (Number(affected) !== 1) return req.reject(409, 'error.overtaken')
    await INSERT.into('ap.Decisions').entries({
      ID: uuidFrom('decision', row.ID, sequence),
      exception_ID: row.ID,
      sequence,
      kind: what.kind,
      action_code: what.action ?? null,
      Note: what.note ?? null,
      decidedBy: req.user.id,
      decidedAt: new Date().toISOString(),
      DecidedAs: what.decidedAs,
      ProposalDigest: what.kind === 'APPROVE' ? row.ProposalDigest : null,
    })
    await audit(row, sequence, [
      {
        event: what.kind,
        actorKind: 'person',
        actor: req.user.id,
        detail: [`as ${what.decidedAs}`, what.action, what.note].filter(Boolean).join(', '),
      },
    ])

    req.on('succeeded', async () => (await agent()).runner.work(row.ID))
  }

  /** Says no, and leaves a record of the attempt once the request's own transaction is gone. */
  private refuse(req: Request, row: ExceptionRow, refusal: string): never {
    req.on('failed', async () => {
      await transaction('record refusal', () =>
        audit(row, row.lastDecision, [
          { event: 'REFUSED', actorKind: 'person', actor: req.user.id, detail: `approve version ${row.version}: ${refusal}` },
        ])
      )
    })
    return req.reject(403, `error.${refusal}`)
  }
}

export default ExceptionService

/** The version the user looked at. A decision has to name it, so that nobody approves what they have not seen. */
function versionSeen(req: Request): number {
  const seen = /^(?:W\/)?"(\d+)"$/.exec(String(req.headers['if-match'] ?? '').trim())
  if (!seen) return req.reject(428, 'error.versionNeeded')
  return Number(seen[1])
}

function keyOf(req: Request): string {
  const last = req.params.at(-1) as string | { ID: string }
  return typeof last === 'string' ? last : last.ID
}

async function deciderOf(user: Request['user']): Promise<Decider> {
  const assignment = await SELECT.one.from('ap.config.UserAssignments').where({ UserID: user.id })
  return {
    id: user.id,
    roles: ['APClerk', 'APApprover'].filter((role) => user.is(role)),
    erpUser: assignment?.ErpUser ?? null,
  }
}

function proposalOf(row: ExceptionRow) {
  return {
    releaseRole: row.ReleaseRole!,
    proposedBy: row.ProposedBy,
    orderCreators: (row.OrderCreators ?? '').split(', ').filter(Boolean),
  }
}

const FLAGS = ['canAnalyse', 'canApprove', 'canSendBack', 'canChoose'] as const

/** Fills the elements that switch the buttons on and off, if they were asked for. The actions do not rely on them. */
async function showWhatIsPossible(rows: object[] | object | null, req: Request, entity: 'Exceptions' | 'ResolutionOptions'): Promise<void> {
  const columns = (req.query as { SELECT?: { columns?: ('*' | { ref?: string[] })[] } }).SELECT?.columns
  const asked = FLAGS.filter(
    (flag) =>
      flag in ((req.target as { elements?: object } | undefined)?.elements ?? {}) &&
      (!columns || columns.some((column) => column === '*' || column.ref?.[0] === flag))
  )
  const targets = [rows ?? []].flat() as Record<string, unknown>[]
  const ids = targets.map((row) => row.ID).filter(Boolean) as string[]
  if (!asked.length || !ids.length) return

  // The columns this depends on are read here, because the client need not have asked for them
  const options =
    entity === 'ResolutionOptions' ? ((await SELECT.from('ap.ResolutionOptions').where({ ID: { in: ids } })) as OptionRow[]) : []
  const optionById = new Map(options.map((option) => [option.ID, option]))
  const exceptionIds = entity === 'Exceptions' ? ids : [...new Set(options.map((option) => option.exception_ID))]
  if (!exceptionIds.length) return
  const exceptions = (await SELECT.from('ap.InvoiceExceptions').where({ ID: { in: exceptionIds } })) as ExceptionRow[]
  const exceptionById = new Map(exceptions.map((row) => [row.ID, row]))
  const decider = await deciderOf(req.user)
  const isClerk = decider.roles.includes('APClerk')
  for (const target of targets) {
    const option = optionById.get(target.ID as string)
    const row = exceptionById.get(option?.exception_ID ?? (target.ID as string))
    if (!row) continue
    const may = {
      canAnalyse: isClerk && STEPS.ANALYSE.from.includes(row.status_code),
      canChoose: isClerk && STEPS.CHOOSE.from.includes(row.status_code) && !option?.isProposed,
      canApprove: row.status_code === 'DECISION' && refusalFor(decider, proposalOf(row)) === null,
      canSendBack: decider.roles.includes('APApprover') && STEPS.SEND_BACK.from.includes(row.status_code),
    }
    for (const flag of asked) target[flag] = may[flag]
  }
}
