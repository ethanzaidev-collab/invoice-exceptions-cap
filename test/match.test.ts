import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as fc from 'fast-check'
import { minorUnits } from '../srv/domain/decimal.js'
import {
  matchInvoice,
  normaliseReference,
  type FindingType,
  type MatchInput,
  type OrderItem,
  type OtherInvoice,
  type ToleranceLimit,
} from '../srv/domain/match.js'
import { expectedMatch } from './match-oracle.js'

const ITEM: OrderItem = {
  purchaseOrder: '4500000001',
  purchaseOrderItem: '00010',
  text: 'Bolt',
  companyCode: 'DE10',
  supplier: '0000100110',
  currency: 'EUR',
  createdByUser: 'PETRA',
  orderedQuantity: '100',
  unit: 'PC',
  netPriceAmount: '10',
  netPriceQuantity: '1',
  taxCode: 'V1',
  goodsReceiptIsExpected: true,
  isDeleted: false,
  receivedQuantity: '100',
  invoicedQuantity: '0',
  pendingQuantity: '0',
}

const TOLERANCES = {
  PP: { absolute: '50', percent: '2' },
  DQ: { absolute: '100', percent: '5' },
  DW: { absolute: '0', percent: null },
  BD: { absolute: '2', percent: null },
  TX: { absolute: '0.05', percent: null },
}

/** An invoice over 100 pieces for 1,000.00 plus 19 % that matches, and whatever is changed about it. */
function given(change: {
  invoice?: Partial<MatchInput['invoice']>
  item?: Partial<OrderItem>
  others?: OtherInvoice[]
  tolerances?: MatchInput['settings']['tolerances']
}): MatchInput {
  return {
    invoice: {
      id: 'R-1',
      companyCode: 'DE10',
      supplier: '0000100110',
      reference: 'TB-1',
      documentDate: '2026-12-01',
      currency: 'EUR',
      grossAmount: '1190.00',
      taxAmount: '190.00',
      lines: [{ item: '000001', purchaseOrder: '4500000001', purchaseOrderItem: '00010', quantity: '100', unit: 'PC', netAmount: '1000.00', taxCode: 'V1' }],
      ...change.invoice,
    },
    orderItems: [{ ...ITEM, ...change.item }],
    otherInvoices: change.others ?? [],
    settings: { tolerances: change.tolerances ?? TOLERANCES, taxRates: { V0: '0', V1: '19', S9: '9' } },
  }
}

/** The same invoice with other quantities and amounts; tax and total follow, so they never get in the way. */
function billing(lines: [quantity: string, netAmount: string][], change: Parameters<typeof given>[0] = {}): MatchInput {
  const cents = (text: string) => BigInt(Math.round(Number(text) * 100))
  const net = lines.reduce((sum, [, amount]) => sum + cents(amount), 0n)
  const tax = (net * 19n + 50n) / 100n
  const euros = (value: bigint) => `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}`
  return given({
    ...change,
    invoice: {
      grossAmount: euros(net + tax),
      taxAmount: euros(tax),
      lines: lines.map(([quantity, netAmount], index) => ({
        item: String(index + 1).padStart(6, '0'),
        purchaseOrder: '4500000001',
        purchaseOrderItem: '00010',
        quantity,
        unit: 'PC',
        netAmount,
        taxCode: 'V1',
      })),
      ...change.invoice,
    },
  })
}

const types = (input: MatchInput): FindingType[] => matchInvoice(input).findings.map((finding) => finding.type)
const only = (input: MatchInput) => {
  const { findings } = matchInvoice(input)
  assert.equal(findings.length, 1, findings.map((finding) => finding.type).join())
  return findings[0]!
}

describe('An invoice that agrees with its order', () => {
  it('has no findings', () => assert.deepEqual(types(given({})), []))
  it('may be cheaper than the order', () => assert.deepEqual(types(billing([['100', '900.00']])), []))
  it('may bill a part of what arrived', () => assert.deepEqual(types(billing([['40', '400.00']])), []))
})

describe('Price', () => {
  it('counts the difference to quantity x order price', () => {
    const finding = only(billing([['100', '1100.00']]))
    assert.deepEqual([finding.type, finding.expected, finding.actual, finding.difference], ['PRICE_VARIANCE', '1000.00', '1100.00', '100.00'])
  })
  it('is within tolerance at the limit and over it one cent later', () => {
    // 2 % of 1,000.00 is 20.00
    assert.deepEqual(types(billing([['100', '1020.00']])), [])
    assert.deepEqual(types(billing([['100', '1020.01']])), ['PRICE_VARIANCE'])
  })
  it('is over as soon as one of the two limits is', () => {
    const big = { orderedQuantity: '10000', receivedQuantity: '10000' }
    // 60.00 on 100,000.00 is far below 2 %, but more than 50.00
    assert.deepEqual(types(billing([['10000', '100050.00']], { item: big })), [])
    assert.deepEqual(types(billing([['10000', '100050.01']], { item: big })), ['PRICE_VARIANCE'])
  })
  it('respects the price unit', () => {
    const per100 = { netPriceAmount: '8.400', netPriceQuantity: '100', orderedQuantity: '5000', receivedQuantity: '5000' }
    assert.deepEqual(types(billing([['5000', '420.00']], { item: per100 })), [])
    assert.equal(only(billing([['5000', '455.00']], { item: per100 })).difference, '35.00')
  })
  it('cannot be split over several lines to stay below the limit', () => {
    // 15.00 too much on each line, 3 % of each and of both together
    assert.deepEqual(types(billing([['50', '515.00'], ['50', '515.00']])), ['PRICE_VARIANCE'])
    const absoluteOnly = { ...TOLERANCES, PP: { absolute: '20', percent: null } }
    assert.deepEqual(types(billing([['50', '515.00'], ['50', '515.00']], { tolerances: absoluteOnly })), ['PRICE_VARIANCE'])
    assert.deepEqual(types(billing([['50', '515.00']], { tolerances: absoluteOnly })), [])
  })
  it('of nothing makes any amount too much', () => {
    const free = { netPriceAmount: '0' }
    assert.deepEqual(types(billing([['100', '0.00']], { item: free })), [])
    assert.deepEqual(types(billing([['100', '0.01']], { item: free })), ['PRICE_VARIANCE'])
  })
})

describe('Quantity', () => {
  it('is measured against receipts minus earlier invoices', () => {
    const finding = only(billing([['60', '600.00']], { item: { receivedQuantity: '80', invoicedQuantity: '40' } }))
    assert.deepEqual([finding.type, finding.expected, finding.actual, finding.difference], ['QUANTITY_VARIANCE', '40 PC', '60 PC', '200.00'])
    assert.equal(finding.moreToCome, true)
  })
  it('counts invoices that matched here and are not posted yet', () => {
    const finding = only(billing([['60', '600.00']], { item: { invoicedQuantity: '30', pendingQuantity: '30' } }))
    assert.deepEqual([finding.expected, finding.difference, finding.moreToCome], ['40 PC', '200.00', false])
  })
  it('is measured against the order if no receipt is expected', () => {
    const service = { goodsReceiptIsExpected: false, receivedQuantity: null }
    assert.deepEqual(types(billing([['100', '1000.00']], { item: service })), [])
    assert.equal(only(billing([['120', '1200.00']], { item: service })).facts.basis, 'ordered')
  })
  it('is within tolerance at the limit and over it a thousandth later', () => {
    // 5 % of 100 pieces, worth 50.00
    assert.deepEqual(types(billing([['105', '1050.00']])), [])
    assert.deepEqual(types(billing([['105.001', '1050.01']])), ['QUANTITY_VARIANCE'])
  })
  it('cannot be split over several lines or several invoices', () => {
    assert.deepEqual(types(billing([['60', '600.00'], ['60', '600.00']])), ['QUANTITY_VARIANCE'])
    // The invoice before took 4 too many; these 4 are within tolerance alone, but not together
    assert.deepEqual(types(billing([['4', '40.00']], { item: { invoicedQuantity: '104' } })), ['QUANTITY_VARIANCE'])
  })
  it('accepts no more than what is open, at the lower price', () => {
    const { lines } = matchInvoice(billing([['60', '660.00'], ['60', '540.00']]))
    assert.deepEqual(lines.map((line) => [line.acceptedQuantity, line.acceptedAmount]), [['60', '600.00'], ['40', '360.00']])
  })
})

describe('Goods receipt', () => {
  it('is missed when nothing arrived', () => {
    const finding = only(billing([['100', '1000.00']], { item: { receivedQuantity: null } }))
    assert.deepEqual([finding.type, finding.difference, finding.moreToCome], ['NO_GOODS_RECEIPT', '1000.00', true])
  })
  it('is missed when everything was reversed', () => {
    assert.deepEqual(types(billing([['100', '1000.00']], { item: { receivedQuantity: '0' } })), ['NO_GOODS_RECEIPT'])
  })
  it('can be waived up to a value', () => {
    const waived = { ...TOLERANCES, DW: { absolute: '1000', percent: null } }
    assert.deepEqual(types(billing([['100', '1000.00']], { item: { receivedQuantity: null }, tolerances: waived })), [])
    assert.deepEqual(types(billing([['100', '1000.00']], { item: { receivedQuantity: null, invoicedQuantity: '1' }, tolerances: waived })), ['NO_GOODS_RECEIPT'])
  })
})

describe('Tolerances', () => {
  it('are zero where no row is maintained', () => {
    assert.deepEqual(types(billing([['100', '1000.01']], { tolerances: {} })), ['PRICE_VARIANCE'])
    assert.deepEqual(types(billing([['100.001', '1000.01']], { tolerances: {} })), ['QUANTITY_VARIANCE'])
  })
  it('do not check a limit that is left empty', () => {
    const off = { PP: { absolute: null, percent: null }, DQ: { absolute: null, percent: null } }
    assert.deepEqual(types(billing([['500', '9999.00']], { tolerances: off })), [])
  })
})

describe('Tax and total', () => {
  it('compares the tax with the rates on file', () => {
    assert.deepEqual(types(given({ invoice: { taxAmount: '190.05', grossAmount: '1190.05' } })), [])
    const finding = only(given({ invoice: { taxAmount: '190.06', grossAmount: '1190.06' } }))
    assert.deepEqual([finding.type, finding.expected, finding.difference], ['TAX_AMOUNT_MISMATCH', '190.00', '0.06'])
    assert.equal(only(given({ invoice: { taxAmount: '100.00', grossAmount: '1100.00' } })).difference, '-90.00')
  })
  it('notices another tax code, and one without a rate', () => {
    const line = given({}).invoice.lines[0]!
    const other = given({ invoice: { taxAmount: '90.00', grossAmount: '1090.00', lines: [{ ...line, taxCode: 'S9' }] } })
    assert.deepEqual(types(other), ['TAX_CODE_MISMATCH'])
    assert.deepEqual(types(given({ invoice: { lines: [{ ...line, taxCode: 'ZZ' }] } })), ['TAX_CODE_MISMATCH', 'TAX_AMOUNT_MISMATCH'])
  })
  it('adds up the lines', () => {
    assert.deepEqual(types(given({ invoice: { grossAmount: '1192.00' } })), [])
    assert.equal(only(given({ invoice: { grossAmount: '1192.01' } })).type, 'TOTAL_MISMATCH')
    assert.equal(only(given({ invoice: { grossAmount: '1000.00' } })).difference, '-190.00')
  })
})

describe('What cannot be compared at all', () => {
  const cases: [string, Parameters<typeof given>[0], FindingType, string][] = [
    ['an unknown order item', { item: { purchaseOrderItem: '00020' } }, 'ORDER_REFERENCE_INVALID', 'notFound'],
    ['a deleted order item', { item: { isDeleted: true } }, 'ORDER_REFERENCE_INVALID', 'deleted'],
    ['an order of another company code', { item: { companyCode: 'SG10' } }, 'ORDER_REFERENCE_INVALID', 'companyCode'],
    ['an order placed with somebody else', { item: { supplier: '0000100999' } }, 'ORDER_REFERENCE_INVALID', 'supplier'],
    ['another currency', { item: { currency: 'USD' } }, 'CURRENCY_MISMATCH', 'currency'],
    ['another unit', { item: { unit: 'BOX' } }, 'UNIT_MISMATCH', 'unit'],
  ]
  for (const [name, change, type, reason] of cases)
    it(`is ${name}`, () => {
      const result = matchInvoice(given(change))
      assert.deepEqual([result.findings[0]!.type, result.findings[0]!.facts.reason], [type, reason])
      assert.equal(result.findings.length, 1)
      assert.equal(result.lines[0]!.acceptedAmount, '0')
    })
  it('is a line without a quantity, a negative one, or no line at all', () => {
    assert.deepEqual(types(billing([['0', '0.00']])), ['INVALID_LINE'])
    const line = given({}).invoice.lines[0]!
    const negative = given({ invoice: { lines: [{ ...line, quantity: '-100' }] } })
    assert.deepEqual(types(negative), ['INVALID_LINE'])
    assert.deepEqual(types(given({ invoice: { lines: [], grossAmount: '0', taxAmount: '0' } })), ['INVALID_LINE'])
  })
})

describe('Duplicates', () => {
  const other = (change: Partial<OtherInvoice> = {}): OtherInvoice => ({
    id: '5100000001/2026', companyCode: 'DE10', supplier: '0000100110', reference: 'TB-1', documentDate: '2026-11-01', currency: 'EUR', grossAmount: '1190', ...change,
  })
  it('are certain with the same number and amount, however the number is written', () => {
    for (const reference of ['TB-1', 'tb1', 'TB 0001', 'TB/1', ' ＴＢ-1 '])
      assert.deepEqual(types(given({ others: [other({ reference })] })), ['DUPLICATE_INVOICE'], reference)
  })
  it('are possible with the same number and anything else different', () => {
    for (const change of [{ grossAmount: '1190.01' }, { currency: 'USD' }, { companyCode: 'SG10' }])
      assert.deepEqual(types(given({ others: [other(change)] })), ['POSSIBLE_DUPLICATE'])
  })
  it('are not seen in another number or another supplier', () => {
    for (const change of [{ reference: 'TB-2' }, { reference: 'TB-10' }, { supplier: '0000100111' }])
      assert.deepEqual(types(given({ others: [other(change)] })), [])
  })
  it('report the certain one if there are both', () => {
    assert.deepEqual(types(given({ others: [other({ grossAmount: '5' }), other()] })), ['DUPLICATE_INVOICE'])
  })
  it('compare numbers part by part', () => {
    assert.equal(normaliseReference('DC-2026-0871'), normaliseReference('dc 2026/871'))
    assert.notEqual(normaliseReference('INV-100'), normaliseReference('INV-1'))
    assert.equal(normaliseReference('000'), '0')
  })
})

describe('Against the second implementation', () => {
  const quantity = (max: number) => fc.integer({ min: 0, max: max * 1000 }).map((n) => (n / 1000).toFixed(3))
  const limit = fc.oneof(
    { weight: 1, arbitrary: fc.constant(undefined) },
    {
      weight: 6,
      arbitrary: fc.record({
        absolute: fc.option(fc.integer({ min: 0, max: 20000 }).map((n) => (n / 100).toFixed(2))),
        percent: fc.option(fc.integer({ min: 0, max: 1500 }).map((n) => (n / 100).toFixed(2))),
      }),
    }
  )
  const scenario = fc
    .record({
      currency: fc.constantFrom('EUR', 'JPY', 'KWD'),
      items: fc.array(
        fc.record({
          ordered: quantity(200),
          received: fc.option(quantity(200)),
          invoiced: quantity(60),
          pending: fc.oneof(fc.constant('0'), quantity(20)),
          price: fc.integer({ min: 0, max: 90000 }).map((n) => (n / 1000).toFixed(3)),
          per: fc.constantFrom('1', '10', '100', '1000'),
          receiptExpected: fc.boolean(),
        }),
        { minLength: 1, maxLength: 3 }
      ),
      lines: fc.array(
        fc.record({
          item: fc.nat(2),
          quantity: fc.integer({ min: 1, max: 150000 }).map((n) => (n / 1000).toFixed(3)),
          // Price on the invoice relative to the order, in thousandths: mostly close to it
          factor: fc.oneof(fc.constant(1000), fc.integer({ min: 900, max: 1200 })),
          extra: fc.integer({ min: -3, max: 3 }),
          taxCode: fc.constantFrom('V0', 'V1', 'S9'),
        }),
        { minLength: 1, maxLength: 5 }
      ),
      tolerances: fc.record({ PP: limit, DQ: limit, DW: limit, BD: limit, TX: limit }),
      taxOff: fc.integer({ min: -30, max: 30 }),
      totalOff: fc.integer({ min: -300, max: 300 }),
    })
    .map(({ currency, items, lines, tolerances, taxOff, totalOff }): MatchInput => {
      const digits = minorUnits(currency)
      const amount = (n: number) => (Math.max(0, n) / 10 ** digits).toFixed(digits)
      const invoiceLines = lines.map((line, index) => {
        const item = items[line.item % items.length]!
        const exact = (Number(line.quantity) * Number(item.price) * line.factor * 10 ** digits) / 1000 / Number(item.per)
        return {
          item: String(index + 1).padStart(6, '0'),
          purchaseOrder: '4500000001',
          purchaseOrderItem: String((line.item % items.length) + 1),
          quantity: line.quantity,
          unit: 'PC',
          netAmount: amount(Math.round(exact) + line.extra),
          taxCode: line.taxCode,
        }
      })
      const net = invoiceLines.reduce((sum, line) => sum + Number(line.netAmount) * 10 ** digits, 0)
      const rates: Record<string, number> = { V0: 0, V1: 19, S9: 9 }
      const tax = invoiceLines.reduce((sum, line) => sum + (Number(line.netAmount) * 10 ** digits * rates[line.taxCode]!) / 100, 0)
      const taxUnits = Math.max(0, Math.round(tax) + taxOff)
      return {
        invoice: {
          id: 'R-1', companyCode: 'DE10', supplier: '0000100110', reference: 'X', documentDate: '2026-12-01', currency,
          grossAmount: amount(Math.round(net) + taxUnits + totalOff),
          taxAmount: amount(taxUnits),
          lines: invoiceLines,
        },
        orderItems: items.map((item, index) => ({
          ...ITEM,
          currency,
          taxCode: null,
          purchaseOrderItem: String(index + 1),
          orderedQuantity: item.ordered,
          receivedQuantity: item.received,
          invoicedQuantity: item.invoiced,
          pendingQuantity: item.pending,
          netPriceAmount: item.price,
          netPriceQuantity: item.per,
          goodsReceiptIsExpected: item.receiptExpected,
        })),
        otherInvoices: [],
        settings: {
          tolerances: Object.fromEntries(Object.entries(tolerances).filter(([, value]) => value)) as Record<string, ToleranceLimit>,
          taxRates: { V0: '0', V1: '19', S9: '9' },
        },
      }
    })

  it('finds the same differences and accepts the same amounts', () => {
    const seen = new Map<string, number>()
    fc.assert(
      fc.property(scenario, (input) => {
        const digits = minorUnits(input.invoice.currency)
        const { findings, lines } = matchInvoice(input)
        const actual = {
          findings: findings
            .map(({ type, purchaseOrder, purchaseOrderItem, difference }) => `${type} ${purchaseOrder ? `${purchaseOrder}/${purchaseOrderItem}` : '-'} ${difference}`)
            .sort(),
          accepted: lines.map((line) => `${line.item} ${Number(line.acceptedQuantity).toFixed(3)} ${Number(line.acceptedAmount).toFixed(digits)}`).sort(),
        }
        for (const { type } of findings) seen.set(type, (seen.get(type) ?? 0) + 1)
        if (!findings.length) seen.set('none', (seen.get('none') ?? 0) + 1)
        assert.deepEqual(actual, expectedMatch(input))
      }),
      { numRuns: 20_000 }
    )
    // The cases must reach both sides of every check, or the agreement would mean little
    for (const type of ['none', 'PRICE_VARIANCE', 'QUANTITY_VARIANCE', 'NO_GOODS_RECEIPT', 'TAX_AMOUNT_MISMATCH', 'TOTAL_MISMATCH'])
      assert.ok((seen.get(type) ?? 0) > 100, `${type}: ${seen.get(type) ?? 0}`)
  })
})
