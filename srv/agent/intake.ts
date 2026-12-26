/** Looks at invoices that came in: those that agree with their orders pass, the others become exceptions. */
import cds from '@sap/cds'
import { matchInvoice } from '../domain/match.js'
import { uuidFrom } from '../domain/digest.js'
import { AGENT_USER, reading, transaction } from '../lib/transaction.js'
import type { Agent } from './index.js'
import { loadFacts } from './facts.js'
import { audit } from './store.js'

const { SELECT, INSERT, UPDATE } = cds.ql
const LOG = cds.log('agent')

export interface IntakeResult {
  checked: number
  matched: number
  exceptions: number
  /** Could not be looked at; they stay where they are and are tried again next time */
  failed: number
}

/** `companyCodes` are those the user works for; null stands for all, for the application itself. */
export async function checkIncoming(agent: Agent, userId: string, companyCodes: string[] | null = null): Promise<IntakeResult> {
  const result: IntakeResult = { checked: 0, matched: 0, exceptions: 0, failed: 0 }
  const waiting = await reading(async () => {
    return (await SELECT.from('ap.IncomingInvoices')
      .columns('ID')
      .where({ MatchStatus: 'RECEIVED', ...(companyCodes && { CompanyCode: { in: companyCodes } }) })
      .orderBy('ReceivedAt', 'ID')) as { ID: string }[]
  })
  for (const { ID } of waiting) {
    try {
      const outcome = await takeIn(agent, ID, userId)
      if (!outcome) continue
      result.checked += 1
      result[outcome] += 1
    } catch (error) {
      LOG.error(`Invoice ${ID}:`, error)
      result.failed += 1
    }
  }
  return result
}

/** One invoice. Null if somebody else has taken it in at the same time. */
async function takeIn({ erp, runner }: Agent, invoiceId: string, userId: string): Promise<'matched' | 'exceptions' | null> {
  const facts = await loadFacts(erp, invoiceId)
  const { findings } = matchInvoice(facts)
  const { invoice } = facts
  const subject = { ID: uuidFrom('exception', invoiceId), Invoice: invoiceId, CompanyCode: invoice.companyCode }

  const isMine = await transaction('take in invoice', async () => {
    const affected = await UPDATE.entity('ap.IncomingInvoices')
      .set({ MatchStatus: findings.length ? 'EXCEPTION' : 'MATCHED' })
      .where({ ID: invoiceId, MatchStatus: 'RECEIVED' })
    if (Number(affected) !== 1) return false
    if (!findings.length) {
      await audit(subject, 0, [{ event: 'MATCHED', actorKind: 'code', actor: AGENT_USER, detail: 'no findings' }])
      return true
    }
    await INSERT.into('ap.InvoiceExceptions').entries({
      ID: subject.ID,
      Invoice: invoiceId,
      CompanyCode: invoice.companyCode,
      InvoicingParty: invoice.supplier,
      SupplierName: facts.supplierName,
      SupplierInvoiceIDByInvcgParty: invoice.reference,
      DocumentDate: invoice.documentDate,
      DocumentCurrency: invoice.currency,
      InvoiceGrossAmount: invoice.grossAmount,
      status_code: 'WORKING',
      lastDecision: 1,
    })
    await INSERT.into('ap.Decisions').entries({
      exception_ID: subject.ID,
      sequence: 1,
      kind: 'ANALYSE',
      decidedBy: userId,
      decidedAt: new Date().toISOString(),
      DecidedAs: userId === AGENT_USER ? 'SCHEDULED' : 'APClerk',
    })
    await audit(subject, 1, [{ event: 'ANALYSE', actorKind: userId === AGENT_USER ? 'code' : 'person', actor: userId, detail: 'exception opened' }])
    return true
  })
  if (!isMine) return null
  if (findings.length) await runner.work(subject.ID)
  return findings.length ? 'exceptions' : 'matched'
}
