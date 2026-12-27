/** The last stretch: what reaches the ERP, how often, and what happens if it does not answer. */
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import cds from '@sap/cds'
import { agent, replaceAgent } from '../../srv/agent/index.js'
import { assertReleased, buildGraph, postingRequest } from '../../srv/agent/graph.js'
import { CdsCheckpointSaver } from '../../srv/agent/checkpointer.js'
import { loadFacts } from '../../srv/agent/facts.js'
import { propose } from '../../srv/agent/proposal.js'
import { Runner } from '../../srv/agent/runner.js'
import type { Decision } from '../../srv/agent/store.js'
import { ErpConflict, type ErpPort } from '../../srv/erp/port.js'
import { transaction } from '../../srv/lib/transaction.js'
import { act, db, read, startOver } from './server.js'

/** The real stand-in, with some of its methods replaced. */
async function erpWith(changes: (erp: ErpPort) => Partial<ErpPort>): Promise<ErpPort> {
  const { erp } = await agent()
  const port: ErpPort = {
    readOrderItems: (references) => erp.readOrderItems(references),
    readPostedInvoices: (supplier) => erp.readPostedInvoices(supplier),
    readSupplierName: (supplier) => erp.readSupplierName(supplier),
    findPosting: (key) => erp.findPosting(key),
    postInvoice: (request) => erp.postInvoice(request),
  }
  return { ...port, ...changes(erp) }
}

const documents = async () => (await db.all('ap.erp.SupplierInvoices')).length
const BEFORE = 2

async function setUp() {
  await replaceAgent({ model: null })
  await startOver()
}

describe('The ERP port', () => {
  beforeEach(setUp)

  const requestFor = async (invoice: string) => {
    const { erp } = await agent()
    const facts = await loadFacts(erp, invoice)
    return { erp, request: postingRequest(facts, propose(facts, { category: 'NO_MESSAGE', warnings: [] }, 'POST_WITH_REDUCTION')) }
  }

  it('posts one document for one key, however often and however fast it is asked', async () => {
    const { erp, request } = await requestFor('R-26-0003')
    const answers = await Promise.all(Array.from({ length: 10 }, () => erp.postInvoice(request)))
    assert.equal(new Set(answers.map((answer) => JSON.stringify(answer))).size, 1)
    assert.deepEqual(await erp.findPosting(request.postingKey), answers[0])
    assert.equal(await documents(), BEFORE + 2)
    assert.equal((await db.all('ap.erp.PostingRequests'))[0]!.Requests, 10)
  })
  it('starts over when somebody else was first to use a key, as happens where writers do not wait for each other', async () => {
    let attempts = 0
    const row = { PostingKey: 'race', SupplierInvoice: '1', FiscalYear: '2026', RequestHash: 'x' }
    await db.insert('ap.erp.PostingRequests', row)
    const outcome = await transaction('test', async () => {
      attempts += 1
      if (attempts < 3) await cds.ql.INSERT.into('ap.erp.PostingRequests').entries(row)
      return 'done'
    })
    assert.deepEqual([outcome, attempts], ['done', 3])
    await assert.rejects(
      transaction('test', async () => {
        await cds.ql.INSERT.into('ap.erp.PostingRequests').entries(row)
      }),
      /unique constraint/i
    )
  })
  it('does not take the same key for something else', async () => {
    const { erp, request } = await requestFor('R-26-0003')
    await erp.postInvoice(request)
    await assert.rejects(erp.postInvoice({ ...request, reduction: null }), /already used for something else/)
    assert.equal(await documents(), BEFORE + 2)
  })
  it('posts nothing if the order item was invoiced in the meantime', async () => {
    const { erp, request } = await requestFor('R-26-0003')
    const stale = { ...request, basis: request.basis.map((entry) => ({ ...entry, invoicedQuantity: '1' })) }
    await assert.rejects(erp.postInvoice(stale), ErpConflict)
    assert.equal(await documents(), BEFORE)
    assert.equal(await erp.findPosting(request.postingKey), null)
  })
})

describe('Between approval and posting', () => {
  beforeEach(setUp)
  afterEach(() => replaceAgent({ model: null }))

  it('another invoice for the same goods is posted: nothing goes through, and a new proposal is made', async () => {
    let interfered = false
    const erp = await erpWith((real) => ({
      async postInvoice(request) {
        if (!interfered) {
          interfered = true
          await db.insert('ap.erp.SupplierInvoices', { SupplierInvoice: '5105699999', FiscalYear: '2026', CompanyCode: 'DE10', InvoicingParty: '0000100150', SupplierInvoiceIDByInvcgParty: 'SB-X', DocumentCurrency: 'EUR', InvoiceGrossAmount: '2166.000' })
          await db.insert('ap.erp.SupplierInvoiceItems', { SupplierInvoice: '5105699999', FiscalYear: '2026', SupplierInvoiceItem: '000001', PurchaseOrder: '4500001003', PurchaseOrderItem: '00020', SupplierInvoiceItemAmount: '1820.000', QuantityInPurchaseOrderUnit: '100.000', PurchaseOrderQuantityUnit: 'PC' })
        }
        return real.postInvoice(request)
      },
    }))
    await replaceAgent({ model: null, erp })
    await act('adam', 'R-26-0003', 'approve')
    const e = await read('R-26-0003')
    assert.equal(e.status_code, 'DECISION')
    assert.deepEqual(e.findings.map((finding) => finding.type_code).sort(), ['PRICE_VARIANCE', 'QUANTITY_VARIANCE'])
    // 50 of 150 bearings are left: (1,940.00 + 50 x 18.20) x 1.19
    assert.equal(Number(e.AmountToPost), 3391.5)
    assert.equal(await documents(), BEFORE + 1)
  })

  it('the ERP does not answer: the approval is kept, and carried out once it does', async () => {
    let isDown = true
    const erp = await erpWith((real) => ({ postInvoice: (request) => (isDown ? Promise.reject(new Error('ERP not reachable')) : real.postInvoice(request)) }))
    const { runner } = await replaceAgent({ model: null, erp })
    assert.equal((await act('adam', 'R-26-0003', 'approve')).status, 204)
    let e = await read('R-26-0003')
    assert.deepEqual([e.status_code, e.FailedAttempts, e.decisions.at(-1)?.processedAt], ['RELEASED', 1, null])

    await runner.sweep()
    assert.equal((await read('R-26-0003')).FailedAttempts, 1, 'too early for another attempt')
    isDown = false
    await runner.work(e.ID)
    e = await read('R-26-0003')
    assert.deepEqual([e.status_code, e.FailedAttempts, await documents()], ['POSTED', 0, BEFORE + 2])
  })

  it('the order changes while the ERP does not answer: the approval is void', async () => {
    let isDown = true
    const erp = await erpWith((real) => ({ postInvoice: (request) => (isDown ? Promise.reject(new Error('ERP not reachable')) : real.postInvoice(request)) }))
    const { runner } = await replaceAgent({ model: null, erp })
    await act('adam', 'R-26-0003', 'approve')
    await db.update('ap.erp.PurchaseOrderItems', { PurchaseOrder: '4500001003', PurchaseOrderItem: '00020' }, { NetPriceAmount: '20.000' })
    isDown = false
    const { ID } = await read('R-26-0003')
    await runner.work(ID)
    const e = await read('R-26-0003')
    assert.deepEqual([e.status_code, Number(e.AmountToPost), await documents()], ['DECISION', 5878.6, BEFORE])
  })

  it('the ERP posts, but the answer is lost: the second attempt finds the first', async () => {
    let calls = 0
    const erp = await erpWith((real) => ({
      async postInvoice(request) {
        const document = await real.postInvoice(request)
        if (++calls === 1) throw new Error('timeout')
        return document
      },
    }))
    const { runner } = await replaceAgent({ model: null, erp })
    await act('adam', 'R-26-0003', 'approve')
    const { ID } = await read('R-26-0003')
    await runner.work(ID)
    assert.deepEqual([(await read('R-26-0003')).status_code, calls, await documents()], ['POSTED', 1, BEFORE + 2])
  })

  it('only one worker carries out a decision, and another one takes over when its lease has run out', async () => {
    const working = await erpWith(() => ({}))
    const never = await erpWith(() => ({ postInvoice: () => Promise.reject(new Error('ERP not reachable')) }))
    await replaceAgent({ model: null, erp: never })
    await act('adam', 'R-26-0003', 'approve')
    const { ID } = await read('R-26-0003')
    const until = new Date(Date.now() + 60_000).toISOString()
    await db.update('ap.AgentRuns', { exception: ID }, { LeaseOwner: 'somebody else', LeaseUntil: until })

    const graph = buildGraph({ erp: working, model: null, checkpointer: new CdsCheckpointSaver() })
    await new Runner(graph).work(ID)
    assert.equal((await read('R-26-0003')).status_code, 'RELEASED')
    await new Runner(graph, () => Date.now() + 61_000).work(ID)
    assert.deepEqual([(await read('R-26-0003')).status_code, await documents()], ['POSTED', BEFORE + 2])
  })
})

describe('The last look before posting', () => {
  beforeEach(setUp)

  it('is taken for real: a decision written past the service is not carried out', async () => {
    const { runner } = await agent()
    const { ID } = await read('R-26-0003')
    const [row] = await db.all('ap.InvoiceExceptions', { ID })
    // As if somebody with access to the database had released an order of their own
    await db.update('ap.InvoiceExceptions', { ID }, { status_code: 'RELEASED', lastDecision: 2 })
    await db.insert('ap.Decisions', { exception_ID: ID, sequence: 2, kind: 'APPROVE', action_code: 'POST_WITH_REDUCTION', decidedBy: 'bruno', DecidedAs: 'APApprover', decidedAt: new Date().toISOString(), ProposalDigest: row!.ProposalDigest })
    await runner.work(ID)
    const [run] = await db.all('ap.AgentRuns', { exception: ID })
    assert.match(run!.LastError, /ownOrder/)
    assert.equal(await documents(), BEFORE)
  })

  it('stops every approval that is not one, wherever it came from', async () => {
    const { erp } = await agent()
    const proposal = propose(await loadFacts(erp, 'R-26-0003'), { category: 'ADMITS_ERROR', warnings: [] }, null)
    const good: Decision = { sequence: 2, kind: 'APPROVE', action: 'POST_WITH_REDUCTION', note: null, decidedBy: 'adam', decidedAs: 'APApprover', proposalDigest: proposal.digest }
    await assertReleased(proposal, good, 'clara')
    const forged: [Partial<Decision>, string, RegExp][] = [
      [{ kind: 'CHOOSE' }, 'clara', /without an approval/],
      [{ kind: 'ANALYSE' }, 'clara', /without an approval/],
      [{ proposalDigest: null }, 'clara', /another proposal/],
      [{ proposalDigest: 'f'.repeat(64) }, 'clara', /another proposal/],
      [{ decidedAs: 'APClerk' }, 'clara', /aboveOwnLimit/],
      [{ decidedAs: 'SCHEDULED' }, 'clara', /roleMissing/],
      [{ decidedBy: 'bruno' }, 'clara', /ownOrder/],
      [{ decidedBy: 'otto' }, 'clara', /noErpUser/],
      [{ decidedBy: 'nobody' }, 'clara', /noErpUser/],
      [{}, 'adam', /ownProposal/],
    ]
    for (const [change, proposer, message] of forged) await assert.rejects(assertReleased(proposal, { ...good, ...change }, proposer), message)
  })
})
