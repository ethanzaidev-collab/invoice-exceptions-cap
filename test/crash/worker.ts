/**
 * One process of the application, without the HTTP server: the real services, the real agent, a database file.
 *
 *   setup             deploys the demo data and takes in the invoices named in ONLY
 *   act <json> ...    carries out decisions, one after the other; may be killed on the way (IEC_KILL_AT)
 *   recover <json>    first does what the application does when it starts, takes up what was left behind; then as act
 *
 * The last two end by printing what everybody can see afterwards.
 */
import { createRequire } from 'node:module'
import cds from '@sap/cds'
import { fileURLToPath } from 'node:url'
import { agent } from '../../srv/agent/index.js'
import { checkIncoming } from '../../srv/agent/intake.js'

type Row = Record<string, any>
export type Step =
  | { user: string; invoice: string; action: 'approve' | 'sendBack' | 'analyse'; Note?: string }
  | { user: string; invoice: string; choose: string }
  | { takeIn: true }
  | { update: string; where: object; set: object }

const cdsAny = cds as any
cds.root = fileURLToPath(new URL('../..', import.meta.url))
const { SELECT, UPDATE, DELETE } = cds.ql

const inDb = <T>(work: () => Promise<T>): Promise<T> => cds.tx({ user: cds.User.privileged } as never, work as never) as unknown as Promise<T>

async function connect(): Promise<void> {
  const csn = await cds.load('*')
  cds.model = cdsAny.compile.for.nodejs(csn)
  await cds.connect.to('db')
  await cdsAny.serve('all').from(csn)
}

async function setup(): Promise<void> {
  const csn = await cds.load('*')
  cds.model = cdsAny.compile.for.nodejs(csn)
  const db = await cds.connect.to('db')
  if (db.kind === 'hana') {
    // The tables are there: empty them and put the demo data in, as the service tests do
    const data = createRequire(import.meta.url)('@cap-js/cds-test/lib/data.js') as { reset(db: unknown): Promise<void> }
    await data.reset(db)
  } else await cdsAny.deploy(csn).to(db)
  const only = process.env.ONLY!.split(',')
  await inDb(async () => DELETE.from('ap.IncomingInvoices').where({ ID: { 'not in': only } } as never))
  if (process.env.TAKE_IN === 'no') return
  await checkIncoming(await agent(), 'clara')
}

async function act(steps: Step[]): Promise<void> {
  const service = await cds.connect.to('ExceptionService')
  for (const step of steps) {
    if ('takeIn' in step) {
      await checkIncoming(await agent(), 'clara')
      continue
    }
    if ('update' in step) {
      await inDb(async () => UPDATE.entity(step.update).set(step.set).where(step.where))
      continue
    }
    const users = (cds.env as any).requires.auth.users as Record<string, { roles: string[]; attr: object }>
    const user = new cds.User({ id: step.user, ...users[step.user] } as never)
    const row = (await inDb(async () => SELECT.one.from('ap.InvoiceExceptions').where({ Invoice: step.invoice }))) as Row
    const isChoice = 'choose' in step
    const option = isChoice
      ? ((await inDb(async () => SELECT.one.from('ap.ResolutionOptions').where({ exception_ID: row.ID, action_code: step.choose }))) as Row)
      : null
    await service.tx({ user } as never, ((tx: any) =>
      tx.send({
        event: isChoice ? 'choose' : step.action,
        entity: isChoice ? 'ExceptionService.ResolutionOptions' : 'ExceptionService.Exceptions',
        params: [{ ID: option?.ID ?? row.ID }],
        data: isChoice || step.Note === undefined ? {} : { Note: step.Note },
        headers: { 'if-match': `W/"${row.version}"` },
      })) as never)
  }
}

async function recover(): Promise<void> {
  const { runner } = await agent()
  // The lease of the dead process runs out after two minutes. The test does not wait: it moves the time instead.
  await inDb(async () => UPDATE.entity('ap.AgentRuns').set({ LeaseUntil: '2000-01-01T00:00:00.000Z' }).where('LeaseUntil is not null'))
  await runner.sweep()
}

async function report(): Promise<void> {
  const all = (entity: string): Promise<Row[]> => inDb(async () => (await SELECT.from(entity)) as Row[])
  const exceptions = await all('ap.InvoiceExceptions')
  const byId = new Map(exceptions.map((row) => [row.ID, row.Invoice]))
  const seen = {
    exceptions: exceptions
      .map((row) => [row.Invoice, row.status_code, row.lastDecision, row.proposedAction_code, row.AmountToPost, row.AmountToClaim, row.Rationale, row.ErpDocument, row.ErpCreditMemo].join(' | '))
      .sort(),
    decisions: (await all('ap.Decisions')).map((row) => [byId.get(row.exception_ID), row.sequence, row.kind, row.processedAt ? 'done' : 'open'].join(' | ')).sort(),
    options: (await all('ap.ResolutionOptions')).map((row) => [byId.get(row.exception_ID), row.action_code, row.AmountToPost, row.isProposed].join(' | ')).sort(),
    findings: (await all('ap.Findings')).map((row) => [byId.get(row.exception_ID), row.type_code, row.DifferenceAmount].join(' | ')).sort(),
    audit: (await all('ap.AuditLog')).map((row) => [row.Invoice, row.sequence, row.event, row.actor, row.detail].join(' | ')).sort(),
    documents: (await all('ap.erp.SupplierInvoices')).map((row) => [row.SupplierInvoice, row.SupplierInvoiceIDByInvcgParty, row.InvoiceGrossAmount, row.SupplierInvoiceIsCreditMemo].join(' | ')).sort(),
    items: (await all('ap.erp.SupplierInvoiceItems')).length,
    postings: (await all('ap.erp.PostingRequests')).map((row) => [row.PostingKey, row.SupplierInvoice, row.CreditMemo].join(' | ')).sort(),
    threads: [...new Set((await all('ap.AgentCheckpoints')).map((row) => byId.get(row.threadId)))].sort(),
    failures: (await all('ap.AgentRuns')).filter((row) => row.LastError).length,
  }
  process.stdout.write(`REPORT ${JSON.stringify(seen)}\n`)
}

const [mode, ...rest] = process.argv.slice(2)
if (mode === 'setup') await setup()
else {
  await connect()
  if (mode === 'recover') await recover()
  await act(rest.map((text) => JSON.parse(text) as Step))
  await report()
}
process.exit(0)
