/**
 * The agent: one LangGraph state graph for each exception, one thread for its whole life.
 *
 *   loadFacts    code    invoice, orders, receipts, earlier postings
 *   readMessage  model   what kind of message did the supplier send?
 *   propose      code    match, allowed actions, amounts, who has to release it
 *   writeDraft   model   wording of the message, with placeholders for every figure
 *   publish      code    puts the proposal in front of a person
 *   awaitPerson  person  interrupt(): analyse again, pick another action, send back, approve
 *   recheck      code    is it still what was approved?
 *   execute      code    posts through the ERP port, once for each invoice
 *   settle       code    closes the exception, or parks it
 *
 * The person's decision is stored before the graph hears of it (srv/exception-service.ts), so the resume value is
 * only the messenger. execute looks at who decided and on what once more before anything is posted.
 */
import { Annotation, END, interrupt, START, StateGraph, type BaseCheckpointSaver } from '@langchain/langgraph'
import { refusalFor } from '../domain/authority.js'
import { Dec } from '../domain/decimal.js'
import { digest } from '../domain/digest.js'
import { parks, posts, type Action } from '../domain/resolution.js'
import { ErpConflict, type ErpPort, type PostedDocument, type PostingLine, type PostingRequest } from '../erp/port.js'
import { loadFacts } from './facts.js'
import { fill, readLetter, writeDraft, type LanguageModel, type LetterReading } from './language.js'
import { propose, type Facts, type Proposal } from './proposal.js'
import { erpUserOf, publishProposal, publishSentBack, settle, type Decision } from './store.js'
import { placeholderValues, text } from './texts.js'

const State = Annotation.Root({
  exceptionId: Annotation<string>(),
  invoiceId: Annotation<string>(),
  /** The last decision this thread has taken in */
  decision: Annotation<Decision>(),
  /** Who had the exception analysed or picked the action. An approver may not be the same person. */
  proposer: Annotation<string>(),
  facts: Annotation<Facts>(),
  letter: Annotation<(LetterReading & { failure?: string; of: string }) | null>(),
  proposal: Annotation<Proposal>(),
  draft: Annotation<{ text: string | null; writtenBy: string; failure?: string }>(),
  /** Action a person picked, and who it was; null while the suggestion stands */
  picked: Annotation<{ action: Action; by: string } | null>(),
  /** The facts were no longer the ones that had been approved */
  changed: Annotation<boolean>(),
  document: Annotation<PostedDocument | null>(),
})

export type AgentState = typeof State.State

export interface Dependencies {
  erp: ErpPort
  model: LanguageModel | null
  checkpointer: BaseCheckpointSaver
}

export function buildGraph({ erp, model, checkpointer }: Dependencies) {
  return new StateGraph(State)
    .addNode('loadFacts', async (state) => ({ facts: await loadFacts(erp, state.invoiceId) }))

    .addNode('readMessage', async ({ facts, letter }) => {
      const of = digest(facts.messages)
      if (letter?.of === of && !letter.failure) return {}
      return { letter: { ...(await readLetter(model, facts.messages)), of } }
    })

    .addNode('propose', ({ facts, letter, picked }) => ({ proposal: propose(facts, letter!, picked?.action ?? null) }))

    .addNode('writeDraft', async ({ facts, proposal }) => {
      const { action } = proposal.chosen
      if (action === 'POST_AS_INVOICED') return { draft: { text: null, writtenBy: 'nobody to write to' } }
      const values = placeholderValues(proposal, facts)
      const findings = [...new Set(proposal.findings.map((finding) => finding.type))]
      const draft = await writeDraft(model, { action, findings, placeholders: Object.keys(values) })
      return { draft: { ...draft, text: draft.text ? fill(draft.text, values) : text(`draft.${action}`, values) } }
    })

    .addNode('publish', async (state) => {
      const { proposal, picked } = state
      await publishProposal({
        ...state,
        letter: state.letter!,
        pickedBy: picked?.action === proposal.chosen.action ? picked.by : null,
      })
      return { changed: false }
    })

    .addNode('awaitPerson', ({ decision: last }) => {
      const decision = interrupt<{ after: number }, Decision>({ after: last.sequence })
      if (decision.sequence !== last.sequence + 1)
        throw new Error(`Decision ${decision.sequence} does not follow decision ${last.sequence}`)
      const picked = decision.kind === 'CHOOSE' ? { action: decision.action!, by: decision.decidedBy } : null
      const isProposing = decision.kind === 'ANALYSE' || decision.kind === 'CHOOSE'
      return { decision, ...(isProposing && { picked, proposer: decision.decidedBy }) }
    })

    .addNode('sendBack', async ({ exceptionId, decision }) => {
      await publishSentBack(exceptionId, decision)
      return {}
    })

    .addNode('recheck', async ({ invoiceId, letter, proposal, decision }) => {
      // Asked first: if the process died after the ERP had posted, the invoice would look like its own duplicate
      const facts = await loadFacts(erp, invoiceId)
      const document = posts(proposal.chosen.action) ? await erp.findPosting(postingKey(facts)) : null
      if (document) return { document }
      const now = propose(facts, letter!, proposal.chosen.action)
      const changed = now.digest !== proposal.digest || decision.proposalDigest !== proposal.digest
      return changed ? { facts, changed } : { document: null }
    })

    .addNode('execute', async ({ facts, proposal, decision, proposer }) => {
      await assertReleased(proposal, decision, proposer)
      if (!posts(proposal.chosen.action)) return { document: null }
      try {
        return { document: await erp.postInvoice(postingRequest(facts, proposal)) }
      } catch (error) {
        if (error instanceof ErpConflict) return { document: null, changed: true }
        throw error
      }
    })

    .addNode('settle', async ({ exceptionId, decision, proposal, document }) => {
      await settle(exceptionId, decision, proposal, document, parks(proposal.chosen.action))
      return { picked: null }
    })

    .addEdge(START, 'loadFacts')
    .addEdge('loadFacts', 'readMessage')
    .addEdge('readMessage', 'propose')
    .addEdge('propose', 'writeDraft')
    .addEdge('writeDraft', 'publish')
    .addEdge('publish', 'awaitPerson')
    .addConditionalEdges(
      'awaitPerson',
      ({ decision }) =>
        ({ ANALYSE: 'loadFacts', CHOOSE: 'propose', SEND_BACK: 'sendBack', APPROVE: 'recheck' })[decision.kind],
      ['loadFacts', 'propose', 'sendBack', 'recheck']
    )
    .addEdge('sendBack', 'awaitPerson')
    .addConditionalEdges(
      'recheck',
      ({ document, changed }) => (document ? 'settle' : changed ? 'readMessage' : 'execute'),
      ['settle', 'readMessage', 'execute']
    )
    .addConditionalEdges('execute', ({ changed }) => (changed ? 'loadFacts' : 'settle'), ['loadFacts', 'settle'])
    .addConditionalEdges(
      'settle',
      ({ proposal }) => (parks(proposal.chosen.action) ? 'awaitPerson' : END),
      ['awaitPerson', END]
    )
    .compile({ checkpointer })
}

export type AgentGraph = ReturnType<typeof buildGraph>

/** The last look before money moves. It relies on nothing but the stored decision and the proposal itself. */
export async function assertReleased(proposal: Proposal, decision: Decision, proposer: string): Promise<void> {
  if (decision.kind !== 'APPROVE') throw new Error('Nothing is carried out without an approval')
  if (decision.proposalDigest !== proposal.digest) throw new Error('The approval is for another proposal')
  const refusal = refusalFor(
    { id: decision.decidedBy, roles: [decision.decidedAs], erpUser: await erpUserOf(decision.decidedBy) },
    { releaseRole: proposal.chosen.releaseRole, proposedBy: proposer, orderCreators: proposal.orderCreators }
  )
  if (refusal) throw new Error(`The approval is not valid: ${refusal}`)
}

/** One key for one invoice, whatever happens to it in here. */
export function postingKey(facts: Facts): string {
  return `${facts.invoice.companyCode}-${facts.invoice.id}`
}

export function postingRequest(facts: Facts, proposal: Proposal): PostingRequest {
  const { invoice, orderItems } = facts
  const { chosen, lines } = proposal
  const asPosted = (item: string, quantity: string, netAmount: string): PostingLine => {
    const line = invoice.lines.find((candidate) => candidate.item === item)!
    const { purchaseOrder, purchaseOrderItem, taxCode, unit } = line
    return { purchaseOrder, purchaseOrderItem, taxCode, unit, quantity, netAmount }
  }
  return {
    postingKey: postingKey(facts),
    companyCode: invoice.companyCode,
    invoicingParty: invoice.supplier,
    reference: invoice.reference,
    documentDate: invoice.documentDate,
    currency: invoice.currency,
    grossAmount: invoice.grossAmount,
    lines: invoice.lines.map((line) => asPosted(line.item, line.quantity, line.netAmount)),
    reduction:
      chosen.action === 'POST_WITH_REDUCTION'
        ? {
            grossAmount: chosen.amountToClaim,
            lines: lines.flatMap((line) => {
              const quantity = Dec.of(line.invoicedQuantity).minus(Dec.of(line.acceptedQuantity))
              const netAmount = Dec.of(line.invoicedAmount).minus(Dec.of(line.acceptedAmount))
              if (quantity.isZero && netAmount.isZero) return []
              return [asPosted(line.item, quantity.toString(), netAmount.toString())]
            }),
          }
        : null,
    basis: orderItems.map(({ purchaseOrder, purchaseOrderItem, invoicedQuantity }) => ({
      purchaseOrder,
      purchaseOrderItem,
      invoicedQuantity,
    })),
  }
}
