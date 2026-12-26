import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import cds from '@sap/cds'
import { act, call, choose, db, read, resetData, startOver, type User } from './server.js'

const postings = () => db.all('ap.erp.PostingRequests')

describe('The demo data', () => {
  beforeEach(startOver)

  it('gives one exception for each kind of trouble, with the amounts calculated by hand', async () => {
    const expected: [invoice: string, findings: string, action: string, post: string, claim: string, role: string][] = [
      // 5,000 bolts at 9.10 instead of 8.40 for 100: 35.00 more, 8.3 %
      ['R-26-0001', 'PRICE_VARIANCE', 'ASK_PURCHASING', '0', '0', 'APClerk'],
      ['R-26-0002', 'QUANTITY_VARIANCE', 'WAIT_FOR_GOODS_RECEIPT', '0', '0', 'APClerk'],
      // (400 x 4.85 + 150 x 18.20) x 1.19 = 5,557.30 of 6,217.75
      ['R-26-0003', 'PRICE_VARIANCE', 'POST_WITH_REDUCTION', '5557.3', '660.45', 'APApprover'],
      ['R-26-0004', 'NO_GOODS_RECEIPT', 'ASK_PURCHASING', '0', '0', 'APClerk'],
      // 1,000 of 1,500 cartons are open: 1,000 x 0.62 x 1.09 = 675.80 of 1,013.70
      ['R-26-0005', 'QUANTITY_VARIANCE', 'POST_WITH_REDUCTION', '675.8', '337.9', 'APClerk'],
      ['R-26-0006', 'DUPLICATE_INVOICE,QUANTITY_VARIANCE', 'REJECT_DUPLICATE', '0', '0', 'APClerk'],
      ['R-26-0007', 'TAX_AMOUNT_MISMATCH', 'RETURN_TO_SUPPLIER', '0', '0', 'APClerk'],
      ['R-26-0008', 'CURRENCY_MISMATCH', 'RETURN_TO_SUPPLIER', '0', '0', 'APClerk'],
      // 800 x 5.60 x 1.19 = 5,331.20 of 5,902.40
      ['R-26-0009', 'PRICE_VARIANCE', 'POST_WITH_REDUCTION', '5331.2', '571.2', 'APApprover'],
      // 80 of 100 are open, because R-26-0010 took 120 of 200: 80 x 62.50 x 1.19 = 5,950.00 of 7,437.50
      ['R-26-0011', 'QUANTITY_VARIANCE', 'POST_WITH_REDUCTION', '5950', '1487.5', 'APApprover'],
      ['R-26-0013', 'ORDER_REFERENCE_INVALID', 'ASK_PURCHASING', '0', '0', 'APClerk'],
    ]
    const actual = await Promise.all(
      expected.map(async ([invoice]) => {
        const e = await read(invoice)
        return [invoice, e.findings.map((finding) => finding.type_code).join(), e.proposedAction_code, `${Number(e.AmountToPost)}`, `${Number(e.AmountToClaim)}`, e.ReleaseRole]
      })
    )
    assert.deepEqual(actual, expected)
    const matched = (await db.all('ap.IncomingInvoices', { MatchStatus: 'MATCHED' })).map((row) => row.ID as string)
    assert.deepEqual(matched.sort(), ['R-26-0010', 'R-26-0012'])
  })

  it('is taken in once, however often and by however many it is asked for', async () => {
    await Promise.all([1, 2, 3].map(() => call('clara', 'POST', '/exceptions/checkIncomingInvoices', {})))
    assert.equal((await db.all('ap.InvoiceExceptions')).length, 11)
  })
})

describe('An invoice that cannot be looked at', () => {
  it('does not keep the others from being taken in', async () => {
    await resetData()
    // The stand-in does not convert units, so it refuses to say how much of this order has arrived
    await db.update('ap.erp.GoodsReceiptItems', { PurchaseOrder: '4500001001' }, { EntryUnit: 'KG' })
    const { status, body } = await call('clara', 'POST', '/exceptions/checkIncomingInvoices', {})
    assert.deepEqual([status, body.checked, body.matched, body.exceptions, body.failed], [200, 12, 2, 10, 1])
    assert.equal((await db.all('ap.IncomingInvoices', { ID: 'R-26-0001' }))[0]!.MatchStatus, 'RECEIVED')
  })
})

describe('An approval', () => {
  beforeEach(startOver)

  it('posts invoice and credit memo, for exactly what was shown', async () => {
    assert.equal((await act('adam', 'R-26-0003', 'approve', { Note: 'ok' })).status, 204)
    const e = await read('R-26-0003')
    assert.equal(e.status_code, 'POSTED')
    const documents = await db.all('ap.erp.SupplierInvoices', { SupplierInvoice: { in: [e.ErpDocument, e.ErpCreditMemo] } })
    const [invoice, credit] = [e.ErpDocument, e.ErpCreditMemo].map((number) => documents.find((row) => row.SupplierInvoice === number)!)
    assert.deepEqual([invoice!.InvoiceGrossAmount, invoice!.SupplierInvoiceIsCreditMemo, credit!.InvoiceGrossAmount, credit!.SupplierInvoiceIsCreditMemo], ['6217.750', null, '660.450', 'X'])
    assert.equal(Number(invoice!.InvoiceGrossAmount) - Number(credit!.InvoiceGrossAmount), Number(e.AmountToPost))
    const items = await db.all('ap.erp.SupplierInvoiceItems', { SupplierInvoice: e.ErpCreditMemo })
    assert.deepEqual(items.map((row) => [row.PurchaseOrderItem, Number(row.QuantityInPurchaseOrderUnit), Number(row.SupplierInvoiceItemAmount)]), [['00020', 0, 555]])
  })

  it('counts once, if it comes twice', async () => {
    const { version } = await read('R-26-0003')
    assert.equal((await act('adam', 'R-26-0003', 'approve', {}, version)).status, 204)
    assert.equal((await act('adam', 'R-26-0003', 'approve', {}, version)).status, 412)
    assert.equal((await act('adam', 'R-26-0003', 'approve')).status, 409)
    const [request] = await postings()
    assert.deepEqual([(await postings()).length, request!.Requests], [1, 1])
  })

  it('counts once, if twenty come at the same moment', async () => {
    const { ID, version } = await read('R-26-0003')
    const answers = await Promise.all(
      Array.from({ length: 20 }, () => call('adam', 'POST', `/exceptions/Exceptions(${ID})/approve`, {}, { 'if-match': `W/"${version}"` }))
    )
    assert.equal(answers.filter((answer) => answer.status === 204).length, 1)
    assert.ok(answers.every((answer) => [204, 409, 412].includes(answer.status)), answers.map((answer) => answer.status).join())
    assert.deepEqual((await postings()).map((row) => row.Requests), [1])
    assert.equal((await read('R-26-0003')).decisions.filter((decision) => decision.kind === 'APPROVE').length, 1)
  })

  it('gives way to another one that got in between reading and writing', async () => {
    // SQLite runs one transaction at a time, other databases do not. This puts the other one in the gap.
    let meanwhile = ''
    cds.db.before('UPDATE', 'ap.InvoiceExceptions', async () => {
      const change = meanwhile
      meanwhile = ''
      if (change) await cds.db.run(`UPDATE ap_InvoiceExceptions SET ${change} WHERE Invoice = 'R-26-0003'`)
    })
    for (const change of ['version = version + 1', "status_code = 'RELEASED'", 'lastDecision = lastDecision + 1']) {
      meanwhile = change
      const answer = await act('adam', 'R-26-0003', 'approve')
      assert.deepEqual([answer.status, meanwhile], [409, ''], change)
    }
    assert.equal((await postings()).length, 0)
    assert.equal((await act('adam', 'R-26-0003', 'approve')).status, 204)
  })

  it('has to name the version it is for', async () => {
    const { ID } = await read('R-26-0003')
    const path = `/exceptions/Exceptions(${ID})/approve`
    assert.equal((await call('adam', 'POST', path, {})).status, 428)
    assert.equal((await call('adam', 'POST', path, {}, { 'if-match': '*' })).status, 428)
    assert.equal((await call('adam', 'POST', path, {}, { 'if-match': 'W/"1"' })).status, 412)
    assert.equal((await postings()).length, 0)
  })

  const refusals: [User, string, number, RegExp][] = [
    ['clara', 'R-26-0003', 403, /needs an approver/],
    ['bruno', 'R-26-0003', 403, /created an order/],
    ['adam', 'R-26-0011', 403, /created an order/],
    ['otto', 'R-26-0003', 403, /No ERP user/],
    ['sven', 'R-26-0003', 403, /Forbidden/],
    ['iris', 'R-26-0003', 403, /Forbidden/],
    ['nina', 'R-26-0003', 403, /lacking required roles/],
  ]
  for (const [user, invoice, status, message] of refusals)
    it(`is refused to ${user} for ${invoice}: ${message.source}`, async () => {
      const answer = await act(user, invoice, 'approve')
      assert.deepEqual([answer.status, message.test(answer.message)], [status, true], answer.message)
      assert.equal((await read(invoice)).status_code, 'DECISION')
      assert.equal((await postings()).length, 0)
    })

  it('of one\'s own proposal is refused, even with both roles', async () => {
    assert.equal((await choose('carla', 'R-26-0002', 'POST_WITH_REDUCTION')).status, 204)
    assert.match((await act('carla', 'R-26-0002', 'approve')).message, /prepared this proposal yourself/)
    assert.equal((await act('adam', 'R-26-0002', 'approve')).status, 204)
    assert.equal((await read('R-26-0002')).status_code, 'POSTED')
  })

  it('within the limit is up to the clerk', async () => {
    assert.equal((await act('clara', 'R-26-0005', 'approve')).status, 204)
    const e = await read('R-26-0005')
    assert.deepEqual([e.status_code, e.decisions.at(-1)?.DecidedAs], ['POSTED', 'APClerk'])
  })

  it('refused is on record for the auditor, and so is one that was given', async () => {
    await act('bruno', 'R-26-0003', 'approve')
    await act('adam', 'R-26-0003', 'approve', { Note: 'fine' })
    const { body } = await call('iris', 'GET', "/audit/AuditLog?$filter=Invoice eq 'R-26-0003'&$orderby=sequence,step")
    const events = body.value.map((row: any) => `${row.event} ${row.actorKind} ${row.actor}`)
    assert.deepEqual(events, [
      'ANALYSE person clara', 'MATCHED code ap-agent', 'MESSAGE_READ code keyword rules (offline)', 'PROPOSED code ap-agent',
      'REFUSED person bruno', 'APPROVE person adam', 'POSTED code ap-agent',
    ])
  })
})

describe('What changes while a proposal waits', () => {
  beforeEach(startOver)

  it('makes the approval void: a corrected order', async () => {
    await db.update('ap.erp.PurchaseOrderItems', { PurchaseOrder: '4500001003', PurchaseOrderItem: '00020' }, { NetPriceAmount: '20.000' })
    assert.equal((await act('adam', 'R-26-0003', 'approve')).status, 204)
    const e = await read('R-26-0003')
    assert.equal(e.status_code, 'DECISION')
    assert.match(e.Rationale, /changed after the approval/)
    // (1,940.00 + 150 x 20.00) x 1.19
    assert.equal(Number(e.AmountToPost), 5878.6)
    assert.equal((await postings()).length, 0)
    assert.equal((await act('adam', 'R-26-0003', 'approve')).status, 204)
    assert.equal((await read('R-26-0003')).status_code, 'POSTED')
  })

  it('makes the approval void: a returned delivery', async () => {
    await db.insert('ap.erp.GoodsReceiptItems', {
      MaterialDocumentYear: '2026', MaterialDocument: '5000009999', MaterialDocumentItem: '0001', GoodsMovementType: '122',
      PurchaseOrder: '4500001003', PurchaseOrderItem: '00010', QuantityInEntryUnit: '400.000', EntryUnit: 'PC',
    })
    await act('adam', 'R-26-0003', 'approve')
    const e = await read('R-26-0003')
    assert.deepEqual([e.status_code, e.findings.map((finding) => finding.type_code).sort()], ['DECISION', ['NO_GOODS_RECEIPT', 'PRICE_VARIANCE']])
    assert.equal((await postings()).length, 0)
  })

  it('makes the approval void: a tolerance or a clerk limit', async () => {
    await db.update('ap.config.CompanyCodes', { CompanyCode: 'SG10' }, { ClerkReleaseLimit: '500.000' })
    await act('clara', 'R-26-0005', 'approve')
    const e = await read('R-26-0005')
    assert.deepEqual([e.status_code, e.ReleaseRole], ['DECISION', 'APApprover'])
    assert.equal((await postings()).length, 0)
  })

  it('lets a parked invoice go on: the goods arrive', async () => {
    await act('clara', 'R-26-0002', 'approve')
    assert.equal((await read('R-26-0002')).status_code, 'WAITING_GR')
    await db.insert('ap.erp.GoodsReceiptItems', {
      MaterialDocumentYear: '2026', MaterialDocument: '5000009998', MaterialDocumentItem: '0001', GoodsMovementType: '101',
      PurchaseOrder: '4500001002', PurchaseOrderItem: '00010', QuantityInEntryUnit: '40.000', EntryUnit: 'PC',
    })
    assert.equal((await act('clara', 'R-26-0002', 'analyse')).status, 204)
    const e = await read('R-26-0002')
    assert.deepEqual([e.status_code, e.findings.length, e.proposedAction_code, Number(e.AmountToPost), e.ReleaseRole], ['DECISION', 0, 'POST_AS_INVOICED', 20848.8, 'APApprover'])
    await act('adam', 'R-26-0002', 'approve')
    assert.equal((await read('R-26-0002')).status_code, 'POSTED')
  })
})

describe('Sending back and choosing', () => {
  beforeEach(startOver)

  it('goes to and fro until both agree', async () => {
    assert.equal((await act('adam', 'R-26-0003', 'sendBack', { Note: '  ' })).status, 400)
    assert.equal((await act('adam', 'R-26-0003', 'sendBack', {})).status, 400)
    assert.equal((await act('clara', 'R-26-0003', 'sendBack', { Note: 'x' })).status, 403)
    assert.equal((await act('adam', 'R-26-0003', 'sendBack', { Note: 'Ask purchasing first' })).status, 204)
    assert.equal((await act('adam', 'R-26-0003', 'approve')).status, 409)
    assert.match((await read('R-26-0003')).Rationale, /Sent back by adam: Ask purchasing first/)
    assert.equal((await choose('adam', 'R-26-0003', 'ASK_PURCHASING')).status, 403)
    assert.equal((await choose('clara', 'R-26-0003', 'ASK_PURCHASING')).status, 204)
    assert.equal((await act('clara', 'R-26-0003', 'approve')).status, 204)
    assert.equal((await read('R-26-0003')).status_code, 'PURCHASING')
    assert.equal((await postings()).length, 0)
  })

  it('offers only what the findings allow, and an old row is of no use', async () => {
    const duplicate = await read('R-26-0006')
    assert.deepEqual(duplicate.options.map((option) => option.action_code), ['REJECT_DUPLICATE'])
    const stale = (await read('R-26-0003')).options.find((option) => option.action_code === 'POST_AS_INVOICED')!
    await choose('clara', 'R-26-0003', 'ASK_PURCHASING')
    const answer = await call('clara', 'POST', `/exceptions/ResolutionOptions(${stale.ID})/choose`, {}, { 'if-match': `W/"${stale.version}"` })
    assert.ok([404, 409, 412].includes(answer.status), String(answer.status))
    assert.equal((await read('R-26-0003')).proposedAction_code, 'ASK_PURCHASING')
  })

  it('closes without posting where nothing is to be posted', async () => {
    for (const [invoice, status] of [['R-26-0006', 'DUPLICATE'], ['R-26-0007', 'RETURNED']] as const) {
      await act('clara', invoice, 'approve')
      assert.equal((await read(invoice)).status_code, status)
      for (const action of ['approve', 'analyse', 'sendBack'] as const)
        assert.equal((await act(action === 'sendBack' ? 'adam' : 'clara', invoice, action, action === 'sendBack' ? { Note: 'x' } : {})).status, 409)
    }
    assert.equal((await postings()).length, 0)
  })
})

describe('What the agent leaves behind', () => {
  beforeEach(startOver)
  it('is gone when the exception is closed: checkpoints hold the supplier\'s text', async () => {
    const { ID } = await read('R-26-0003')
    assert.ok((await db.all('ap.AgentCheckpoints', { threadId: ID })).length > 0)
    await act('adam', 'R-26-0003', 'approve')
    assert.equal((await db.all('ap.AgentCheckpoints', { threadId: ID })).length, 0)
    assert.equal((await db.all('ap.AgentCheckpointWrites', { threadId: ID })).length, 0)
  })
  it('does not tell a supplier the tolerances', async () => {
    for (const row of await db.all('ap.InvoiceExceptions')) assert.ok(!/toleran/i.test(row.DraftMessage ?? ''), row.DraftMessage)
  })
})
