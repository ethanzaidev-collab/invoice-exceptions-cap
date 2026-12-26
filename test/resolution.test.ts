import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Dec } from '../srv/domain/decimal.js'
import type { Finding, FindingType, Invoice, LineResult } from '../srv/domain/match.js'
import { ACTIONS, LETTER_CATEGORIES, optionsFor, posts, suggest, type Action } from '../srv/domain/resolution.js'

/** The table in the README, typed in again: what each finding allows. P = may be posted in full, R = with a reduction. */
const ALLOWED: Record<FindingType, string> = {
  DUPLICATE_INVOICE: 'REJECT',
  POSSIBLE_DUPLICATE: 'P R REJECT RETURN',
  INVALID_LINE: 'RETURN',
  ORDER_REFERENCE_INVALID: 'ASK RETURN',
  CURRENCY_MISMATCH: 'ASK RETURN',
  UNIT_MISMATCH: 'ASK RETURN',
  NO_GOODS_RECEIPT: 'WAIT ASK RETURN',
  QUANTITY_VARIANCE: 'R WAIT ASK RETURN',
  PRICE_VARIANCE: 'P R ASK RETURN',
  TAX_CODE_MISMATCH: 'ASK RETURN',
  TAX_AMOUNT_MISMATCH: 'RETURN',
  TOTAL_MISMATCH: 'RETURN',
}
const SHORT: Record<string, Action> = {
  P: 'POST_AS_INVOICED', R: 'POST_WITH_REDUCTION', WAIT: 'WAIT_FOR_GOODS_RECEIPT', ASK: 'ASK_PURCHASING', RETURN: 'RETURN_TO_SUPPLIER', REJECT: 'REJECT_DUPLICATE',
}
const TYPES = Object.keys(ALLOWED) as FindingType[]

const invoice: Invoice = {
  id: 'R-1', companyCode: 'DE10', supplier: 'S', reference: 'X', documentDate: '2026-12-01', currency: 'EUR',
  grossAmount: '1190.00', taxAmount: '190.00',
  lines: [{ item: '000001', purchaseOrder: 'A', purchaseOrderItem: '10', quantity: '100', unit: 'PC', netAmount: '1000.00', taxCode: 'V1' }],
}
const line = (acceptedQuantity: string, acceptedAmount: string): LineResult => ({
  item: '000001', purchaseOrder: 'A', purchaseOrderItem: '10', text: '', unit: 'PC', orderedQuantity: '100', receivedQuantity: '80', invoicedBefore: '0',
  invoicedQuantity: '100', orderAmount: '900.00', invoicedAmount: '1000.00', acceptedQuantity, acceptedAmount,
})
const finding = (type: FindingType, moreToCome: boolean): Finding => ({
  type, item: null, purchaseOrder: null, purchaseOrderItem: null, expected: '', actual: '', difference: null, toleranceKey: null, moreToCome, facts: {},
})
const RATES = { V1: '19' }

function* everyCombination(): Generator<{ types: FindingType[]; moreToCome: boolean }> {
  for (let bits = 0; bits < 2 ** TYPES.length; bits++)
    for (const moreToCome of [true, false]) yield { types: TYPES.filter((_, index) => bits & (1 << index)), moreToCome }
}

describe('Options, for every combination of findings', () => {
  it('are exactly those the table allows', () => {
    let combinations = 0
    for (const { types, moreToCome } of everyCombination()) {
      combinations += 1
      const actual = optionsFor(invoice, types.map((type) => finding(type, moreToCome)), [line('80', '720.00')], RATES).map((option) => option.action)
      const has = (type: FindingType, short: string) => ALLOWED[type].split(' ').includes(short)
      const expected = types.includes('DUPLICATE_INVOICE')
        ? ['REJECT']
        : types.length === 0
          ? ['P']
          : ['P', 'R', 'WAIT', 'ASK', 'RETURN', 'REJECT'].filter((short) =>
              short === 'P' || short === 'R'
                ? types.every((type) => has(type, short))
                : types.some((type) => has(type, short)) && (short !== 'WAIT' || moreToCome)
            )
      assert.deepEqual([...actual].sort(), expected.map((short) => SHORT[short]!).sort(), `${types.join()} ${moreToCome}`)
    }
    assert.equal(combinations, 8192)
  })

  it('never pay for goods that did not arrive', () => {
    for (const { types, moreToCome } of everyCombination()) {
      if (!types.includes('QUANTITY_VARIANCE') && !types.includes('NO_GOODS_RECEIPT')) continue
      const actions = optionsFor(invoice, types.map((type) => finding(type, moreToCome)), [line('80', '720.00')], RATES)
      assert.ok(!actions.some((option) => option.action === 'POST_AS_INVOICED'))
    }
  })

  it('always contain the suggestion, whatever the message was about', () => {
    for (const { types, moreToCome } of everyCombination()) {
      const findings = types.map((type) => finding(type, moreToCome))
      const options = optionsFor(invoice, findings, [line('80', '720.00')], RATES)
      for (const letter of LETTER_CATEGORIES)
        assert.ok(options.some((option) => option.action === suggest(options, findings, letter)))
    }
  })
})

describe('Amounts', () => {
  const amounts = (lines: LineResult[], ...types: FindingType[]) =>
    Object.fromEntries(
      optionsFor(invoice, types.map((type) => finding(type, true)), lines, RATES).map((option) => [option.action, [option.amountToPost, option.amountToClaim]])
    )

  it('of a reduction are the accepted lines plus their tax, and the rest is claimed back', () => {
    // 80 x 9.00 = 720.00, plus 19 % = 856.80
    assert.deepEqual(amounts([line('80', '720.00')], 'PRICE_VARIANCE', 'QUANTITY_VARIANCE').POST_WITH_REDUCTION, ['856.80', '333.20'])
  })
  it('are zero for everything that posts nothing', () => {
    const all = amounts([line('80', '720.00')], 'PRICE_VARIANCE', 'QUANTITY_VARIANCE')
    for (const action of ACTIONS) if (!posts(action) && all[action]) assert.deepEqual(all[action], ['0.00', '0.00'])
  })
  it('of posting and claiming always add up to the invoice', () => {
    for (const [quantity, net] of [['80', '720.00'], ['100', '900.00'], ['0.001', '0.01'], ['33.333', '299.99']] as const) {
      const [post, claim] = amounts([line(quantity, net)], 'PRICE_VARIANCE').POST_WITH_REDUCTION!
      assert.equal(Dec.of(post!).plus(Dec.of(claim!)).toFixed(2), '1190.00')
    }
  })
  it('leave out a reduction to nothing and one that reduces nothing', () => {
    assert.equal(amounts([line('0', '0')], 'QUANTITY_VARIANCE').POST_WITH_REDUCTION, undefined)
    assert.equal(amounts([line('100', '1000.00')], 'POSSIBLE_DUPLICATE').POST_WITH_REDUCTION, undefined)
  })
})

describe('The suggestion', () => {
  const suggestion = (letter: (typeof LETTER_CATEGORIES)[number], ...types: FindingType[]) => {
    const findings = types.map((type) => finding(type, true))
    return suggest(optionsFor(invoice, findings, [line('80', '720.00')], RATES), findings, letter)
  }
  it('follows the message where two answers make sense', () => {
    assert.equal(suggestion('PRICE_INCREASE_CLAIMED', 'PRICE_VARIANCE'), 'ASK_PURCHASING')
    assert.equal(suggestion('ADMITS_ERROR', 'PRICE_VARIANCE'), 'POST_WITH_REDUCTION')
    assert.equal(suggestion('DELIVERY_ON_ITS_WAY', 'QUANTITY_VARIANCE'), 'WAIT_FOR_GOODS_RECEIPT')
    assert.equal(suggestion('ADMITS_ERROR', 'QUANTITY_VARIANCE'), 'POST_WITH_REDUCTION')
    assert.equal(suggestion('SAYS_DELIVERED', 'NO_GOODS_RECEIPT'), 'ASK_PURCHASING')
    assert.equal(suggestion('NO_MESSAGE', 'NO_GOODS_RECEIPT'), 'WAIT_FOR_GOODS_RECEIPT')
  })
  it('is never the full amount as long as there is a finding', () => {
    for (const { types, moreToCome } of everyCombination()) {
      if (!types.length) continue
      const findings = types.map((type) => finding(type, moreToCome))
      const options = optionsFor(invoice, findings, [line('80', '720.00')], RATES)
      for (const letter of LETTER_CATEGORIES) assert.notEqual(suggest(options, findings, letter), 'POST_AS_INVOICED')
    }
  })
})
