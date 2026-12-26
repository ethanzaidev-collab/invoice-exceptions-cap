/**
 * What the agent writes to the business tables. Each function is one transaction and can be repeated: after a crash
 * a node may run again. Every write is tied to the decision it carries out, so a repeated one cannot
 * overwrite what somebody decided in the meantime.
 */
import cds from '@sap/cds'
import { uuidFrom } from '../domain/digest.js'
import type { Finding, LineResult } from '../domain/match.js'
import type { PostedDocument } from '../erp/port.js'
import { AGENT_USER, reading, transaction } from '../lib/transaction.js'
import type { Action } from '../domain/resolution.js'
import type { LetterReading } from './language.js'
import type { Facts, Proposal } from './proposal.js'
import { explain, rationale, releaseReason, sides, summary, text } from './texts.js'

const { SELECT, INSERT, UPDATE, DELETE } = cds.ql

export interface Decision {
  sequence: number
  kind: 'ANALYSE' | 'CHOOSE' | 'APPROVE' | 'SEND_BACK'
  action: Action | null
  note: string | null
  decidedBy: string
  decidedAs: string
  proposalDigest: string | null
}

export interface AuditEntry {
  event: string
  actorKind: 'person' | 'code' | 'model'
  actor: string
  detail?: string
}

interface Subject {
  ID: string
  Invoice: string
  CompanyCode: string
}

/** Writes entries that are not there yet. The key follows from what is recorded, so repeating is harmless. */
export async function audit(subject: Subject, sequence: number, entries: AuditEntry[]): Promise<void> {
  const last = await SELECT.one.from('ap.AuditLog').columns('step').where({ exception: subject.ID, sequence }).orderBy('step desc')
  let step = Number(last?.step ?? 0)
  for (const entry of entries) {
    const ID = uuidFrom(subject.ID, sequence, entry.event, entry.detail ?? '')
    if (await SELECT.one.from('ap.AuditLog').columns('ID').where({ ID })) continue
    await INSERT.into('ap.AuditLog').entries({
      ID,
      at: new Date().toISOString(),
      sequence,
      step: ++step,
      exception: subject.ID,
      Invoice: subject.Invoice,
      CompanyCode: subject.CompanyCode,
      event: entry.event,
      actorKind: entry.actorKind,
      actor: entry.actor,
      detail: entry.detail?.slice(0, 2000) ?? null,
    })
  }
}

/** Changes the exception only as long as `decision` is still the last one. */
async function change(exceptionId: string, decision: Decision, values: Record<string, unknown>): Promise<Subject | null> {
  const affected = await UPDATE.entity('ap.InvoiceExceptions')
    .set({ ...values, version: { '+=': 1 } } as never)
    .where({ ID: exceptionId, lastDecision: decision.sequence, closedAt: null })
  if (Number(affected) !== 1) return null
  return (await SELECT.one
    .from('ap.InvoiceExceptions')
    .columns('ID', 'Invoice', 'CompanyCode', 'version')
    .where({ ID: exceptionId })) as Subject
}

export interface Publication {
  exceptionId: string
  decision: Decision
  proposer: string
  facts: Facts
  proposal: Proposal
  letter: LetterReading & { failure?: string }
  draft: { text: string | null; writtenBy: string; failure?: string }
  pickedBy: string | null
  changed: boolean
}

export async function publishProposal(publication: Publication): Promise<void> {
  const { exceptionId, decision, facts, proposal, letter, draft } = publication
  const { invoice } = facts
  const { chosen } = proposal
  await transaction('publish proposal', async () => {
    const subject = await change(exceptionId, decision, {
      status_code: 'DECISION',
      SupplierName: facts.supplierName,
      Summary: summary(proposal),
      DifferenceAmount: proposal.largestDifference,
      proposedAction_code: chosen.action,
      AmountToPost: chosen.amountToPost,
      AmountToClaim: chosen.amountToClaim,
      ReleaseRole: chosen.releaseRole,
      ReleaseReason: releaseReason(proposal, facts),
      ProposalDigest: proposal.digest,
      Rationale: rationale(proposal, facts, letter.category, publication),
      DraftMessage: draft.text,
      LetterCategory: letter.category,
      LetterReadBy: letter.readBy,
      Warning: proposal.warnings.map((warning) => text(`warning.${warning}`)).join(' ') || null,
      ProposedBy: publication.proposer,
      OrderCreators: proposal.orderCreators.join(', '),
    })
    if (!subject) return
    const { version } = subject as Subject & { version: number }

    const exception_ID = exceptionId
    for (const entity of ['ap.Findings', 'ap.MatchLines', 'ap.ResolutionOptions'])
      await DELETE.from(entity).where({ exception_ID })
    if (proposal.findings.length)
      await INSERT.into('ap.Findings').entries(
        proposal.findings.map((finding, index) => ({
          exception_ID,
          position: index + 1,
          type_code: finding.type,
          SupplierInvoiceItem: finding.item,
          PurchaseOrder: finding.purchaseOrder,
          PurchaseOrderItem: finding.purchaseOrderItem,
          Expected: sides(finding, facts).expected.slice(0, 60),
          Actual: sides(finding, facts).actual.slice(0, 60),
          DifferenceAmount: finding.difference,
          DocumentCurrency: invoice.currency,
          ToleranceKey: finding.toleranceKey,
          Explanation: explain(finding, facts).slice(0, 500),
        }))
      )
    const NEGATIVE = 1
    const POSITIVE = 3
    const mark = (line: LineResult, about: Finding['type'][]) =>
      proposal.findings.some(
        ({ type, purchaseOrder, purchaseOrderItem }) =>
          about.includes(type) && purchaseOrder === line.purchaseOrder && purchaseOrderItem === line.purchaseOrderItem
      )
        ? NEGATIVE
        : POSITIVE
    if (proposal.lines.length)
      await INSERT.into('ap.MatchLines').entries(
        proposal.lines.map((line) => ({
          exception_ID,
          SupplierInvoiceItem: line.item,
          PurchaseOrder: line.purchaseOrder,
          PurchaseOrderItem: line.purchaseOrderItem,
          ItemText: line.text,
          Unit: line.unit,
          OrderedQuantity: line.orderedQuantity,
          ReceivedQuantity: line.receivedQuantity,
          InvoicedBefore: line.invoicedBefore,
          InvoicedQuantity: line.invoicedQuantity,
          AcceptedQuantity: line.acceptedQuantity,
          OrderAmount: line.orderAmount,
          InvoicedAmount: line.invoicedAmount,
          AcceptedAmount: line.acceptedAmount,
          DocumentCurrency: invoice.currency,
          QuantityCriticality: mark(line, ['QUANTITY_VARIANCE', 'NO_GOODS_RECEIPT', 'UNIT_MISMATCH', 'ORDER_REFERENCE_INVALID', 'INVALID_LINE']),
          AmountCriticality: mark(line, ['PRICE_VARIANCE', 'CURRENCY_MISMATCH', 'ORDER_REFERENCE_INVALID', 'INVALID_LINE']),
        }))
      )
    await INSERT.into('ap.ResolutionOptions').entries(
      proposal.options.map((option, index) => ({
        exception_ID,
        position: index + 1,
        action_code: option.action,
        AmountToPost: option.amountToPost,
        AmountToClaim: option.amountToClaim,
        DocumentCurrency: invoice.currency,
        ReleaseRole: option.releaseRole,
        isProposed: option.action === chosen.action,
        version,
      }))
    )

    const isModel = !letter.readBy.startsWith('keyword') && !letter.readBy.startsWith('nothing')
    await audit(subject, decision.sequence, [
      { event: 'MATCHED', actorKind: 'code', actor: AGENT_USER, detail: `${proposal.findings.map((f) => f.type).join(', ') || 'no findings'}` },
      { event: 'MESSAGE_READ', actorKind: isModel ? 'model' : 'code', actor: letter.readBy, detail: [letter.category, ...letter.warnings].join(', ') },
      ...(letter.failure ? [{ event: 'MODEL_NOT_USED', actorKind: 'code' as const, actor: AGENT_USER, detail: letter.failure }] : []),
      ...(draft.failure ? [{ event: 'DRAFT_NOT_USED', actorKind: 'code' as const, actor: AGENT_USER, detail: draft.failure }] : []),
      {
        event: publication.changed ? 'PROPOSED_AGAIN' : 'PROPOSED',
        actorKind: 'code',
        actor: AGENT_USER,
        detail: `${chosen.action}, ${chosen.amountToPost} ${invoice.currency} to post, needs ${chosen.releaseRole}, proposal ${proposal.digest.slice(0, 12)}`,
      },
    ])
  })
}

export async function publishSentBack(exceptionId: string, decision: Decision): Promise<void> {
  await transaction('publish sent back', async () => {
    await change(exceptionId, decision, {
      status_code: 'SENT_BACK',
      Rationale: text('rationale.sentBack', { user: decision.decidedBy, note: decision.note ?? '' }).slice(0, 1000),
    })
  })
}

const FINAL_STATUS: Record<Action, string> = {
  WAIT_FOR_GOODS_RECEIPT: 'WAITING_GR',
  ASK_PURCHASING: 'PURCHASING',
  POST_WITH_REDUCTION: 'POSTED',
  POST_AS_INVOICED: 'POSTED',
  RETURN_TO_SUPPLIER: 'RETURNED',
  REJECT_DUPLICATE: 'DUPLICATE',
}

export async function settle(
  exceptionId: string,
  decision: Decision,
  proposal: Proposal,
  document: PostedDocument | null,
  stays: boolean
): Promise<void> {
  const { chosen } = proposal
  await transaction('settle', async () => {
    const subject = await change(exceptionId, decision, {
      status_code: FINAL_STATUS[chosen.action],
      ErpDocument: document?.supplierInvoice ?? null,
      ErpFiscalYear: document?.fiscalYear ?? null,
      ErpCreditMemo: document?.creditMemo ?? null,
      closedAt: stays ? null : new Date().toISOString(),
    })
    if (!subject) return
    await DELETE.from('ap.ResolutionOptions').where({ exception_ID: exceptionId })
    await audit(subject, decision.sequence, [
      {
        event: document ? 'POSTED' : stays ? 'PARKED' : 'CLOSED',
        actorKind: 'code',
        actor: AGENT_USER,
        detail: document
          ? `${chosen.action}: invoice ${document.supplierInvoice}/${document.fiscalYear}${document.creditMemo ? `, credit memo ${document.creditMemo}` : ''}`
          : chosen.action,
      },
    ])
  })
}

export async function erpUserOf(userId: string): Promise<string | null> {
  return reading(async () => {
    const row = await SELECT.one.from('ap.config.UserAssignments').where({ UserID: userId })
    return row?.ErpUser ?? null
  })
}
