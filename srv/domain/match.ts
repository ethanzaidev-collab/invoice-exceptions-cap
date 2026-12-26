/**
 * The three-way match: what was ordered, what arrived, what is invoiced. A pure function: no database, no clock,
 * no model. Everything it needs comes in, and everything it finds goes out.
 *
 * The checks follow the idea of the tolerance keys PP, DQ, DW and BD of Logistics Invoice Verification:
 *
 *   PP  invoiced amount - invoiced quantity x order price
 *   DQ  order price x (invoiced quantity - (received - already invoiced)); without a receipt being expected,
 *       ordered takes the place of received
 *   DW  order price x (invoiced quantity + already invoiced), if a receipt is expected and there is none
 *   BD  gross amount - (sum of the lines + tax)
 *
 * A limit is exceeded when the difference is greater than it, not when it is equal. Lines of one invoice that bill
 * the same order item are checked together, so that a difference cannot be split up to stay below the limit.
 */
import { Dec, minorUnits } from './decimal.js'

export interface InvoiceLine {
  item: string
  purchaseOrder: string
  purchaseOrderItem: string
  quantity: string
  unit: string
  netAmount: string
  taxCode: string
}

export interface Invoice {
  id: string
  companyCode: string
  supplier: string
  reference: string
  documentDate: string
  currency: string
  grossAmount: string
  taxAmount: string
  lines: InvoiceLine[]
}

export interface OrderItem {
  purchaseOrder: string
  purchaseOrderItem: string
  text: string
  companyCode: string
  supplier: string
  currency: string
  createdByUser: string
  orderedQuantity: string
  unit: string
  netPriceAmount: string
  netPriceQuantity: string
  taxCode: string | null
  goodsReceiptIsExpected: boolean
  isDeleted: boolean
  /** Receipts minus reversals and returns; null if nothing was ever received */
  receivedQuantity: string | null
  /** Posted invoices minus credit memos */
  invoicedQuantity: string
  /** On invoices that matched here and are not posted yet. They will use up part of the order as well. */
  pendingQuantity: string
}

/** Another invoice of the same supplier: posted, or received here and not turned down. */
export interface OtherInvoice {
  id: string
  companyCode: string
  supplier: string
  reference: string
  documentDate: string | null
  currency: string
  grossAmount: string
}

export type ToleranceKey = 'PP' | 'DQ' | 'DW' | 'BD' | 'TX'

/** null: this limit is not checked. A key that is missing altogether means zero tolerance. */
export interface ToleranceLimit {
  absolute: string | null
  percent: string | null
}

export interface MatchSettings {
  tolerances: Partial<Record<ToleranceKey, ToleranceLimit>>
  /** Tax rate in percent for each tax code */
  taxRates: Record<string, string>
}

export interface MatchInput {
  invoice: Invoice
  orderItems: OrderItem[]
  otherInvoices: OtherInvoice[]
  settings: MatchSettings
}

export type FindingType =
  | 'DUPLICATE_INVOICE'
  | 'POSSIBLE_DUPLICATE'
  | 'INVALID_LINE'
  | 'ORDER_REFERENCE_INVALID'
  | 'CURRENCY_MISMATCH'
  | 'UNIT_MISMATCH'
  | 'NO_GOODS_RECEIPT'
  | 'QUANTITY_VARIANCE'
  | 'PRICE_VARIANCE'
  | 'TAX_CODE_MISMATCH'
  | 'TAX_AMOUNT_MISMATCH'
  | 'TOTAL_MISMATCH'

export interface Finding {
  type: FindingType
  /** First invoice line concerned; null if the finding is about the invoice as a whole */
  item: string | null
  purchaseOrder: string | null
  purchaseOrderItem: string | null
  expected: string
  actual: string
  /** The difference in money, where it has a value */
  difference: string | null
  toleranceKey: ToleranceKey | null
  /** More goods can still arrive for this order item, so waiting makes sense */
  moreToCome: boolean
  /** Facts for the explanation, by name */
  facts: Record<string, string>
}

export interface LineResult {
  item: string
  purchaseOrder: string
  purchaseOrderItem: string
  text: string
  unit: string
  orderedQuantity: string | null
  receivedQuantity: string | null
  invoicedBefore: string | null
  invoicedQuantity: string
  /** Invoiced quantity at the order price */
  orderAmount: string | null
  invoicedAmount: string
  /** What can be accepted: the quantity that is open, at the order price or the invoiced one, whichever is lower */
  acceptedQuantity: string
  acceptedAmount: string
}

export interface MatchResult {
  findings: Finding[]
  lines: LineResult[]
}

export function matchInvoice(input: MatchInput): MatchResult {
  const { invoice, settings } = input
  const digits = minorUnits(invoice.currency)
  const orders = new Map(input.orderItems.map((item) => [keyOf(item), item]))
  const findings: Finding[] = [...findDuplicates(input)]
  const lines: LineResult[] = []
  if (invoice.lines.length === 0) findings.push(noLines())

  const groups = new Map<string, InvoiceLine[]>()
  for (const line of invoice.lines) {
    const key = keyOf(line)
    groups.set(key, [...(groups.get(key) ?? []), line])
  }

  for (const [key, group] of groups) {
    const order = orders.get(key)
    const problem = referenceProblem(invoice, group, order)
    if (!order || problem) {
      findings.push(problem!)
      lines.push(...group.map((line) => unmatchedLine(line, order)))
      continue
    }
    findings.push(...checkOrderItem(group, order, settings, digits))
    lines.push(...acceptLines(group, order, digits))
  }

  findings.push(...checkTax(invoice, orders, settings, digits))
  findings.push(...checkTotal(invoice, settings, digits))
  lines.sort((a, b) => (a.item < b.item ? -1 : a.item > b.item ? 1 : 0))
  return { findings, lines }
}

/** Whether a difference is over its tolerance. `base` is what the percentage refers to. */
export function exceedsTolerance(
  difference: Dec,
  base: Dec,
  measured: Dec,
  limit: ToleranceLimit | undefined
): boolean {
  if (!difference.isPositive && !measured.isPositive) return false
  const absolute = limit ? limit.absolute : '0'
  const percent = limit ? limit.percent : '0'
  if (absolute !== null && difference.exceeds(Dec.of(absolute))) return true
  if (percent === null) return false
  // measured / base > percent / 100, without dividing. With nothing to refer to, any excess is infinitely much.
  if (!base.isPositive) return measured.isPositive
  return measured.times(Dec.of('100')).exceeds(Dec.of(percent).times(base))
}

/** References as people type them: "INV-2026-0042", "inv 2026/42" and "INV.2026.42" are the same one. */
export function normaliseReference(reference: string): string {
  const parts = reference.normalize('NFKC').toUpperCase().match(/\p{L}+|\p{N}+/gu) ?? []
  return parts.map((part) => part.replace(/^0+(?=.)/u, '')).join('')
}

function findDuplicates({ invoice, otherInvoices }: MatchInput): Finding[] {
  const reference = normaliseReference(invoice.reference)
  const gross = Dec.of(invoice.grossAmount)
  const same = otherInvoices.filter(
    (other) => other.supplier === invoice.supplier && normaliseReference(other.reference) === reference
  )
  const isCertain = (other: OtherInvoice) =>
    other.companyCode === invoice.companyCode &&
    other.currency === invoice.currency &&
    Dec.of(other.grossAmount).equals(gross)
  const certain = same.find(isCertain)
  const other = certain ?? same[0]
  if (!other) return []
  return [
    {
      type: certain ? 'DUPLICATE_INVOICE' : 'POSSIBLE_DUPLICATE',
      item: null,
      purchaseOrder: null,
      purchaseOrderItem: null,
      expected: other.reference,
      actual: invoice.reference,
      difference: null,
      toleranceKey: null,
      moreToCome: false,
      facts: {
        other: other.id,
        otherReference: other.reference,
        otherCompanyCode: other.companyCode,
        otherGross: other.grossAmount,
        otherCurrency: other.currency,
      },
    },
  ]
}

function noLines(): Finding {
  return {
    type: 'INVALID_LINE',
    item: null,
    purchaseOrder: null,
    purchaseOrderItem: null,
    expected: 'at least one line',
    actual: 'none',
    difference: null,
    toleranceKey: null,
    moreToCome: false,
    facts: { reason: 'noLines' },
  }
}

/** Problems that make the comparison itself impossible. Only the first one is reported for an order item. */
function referenceProblem(invoice: Invoice, group: InvoiceLine[], order: OrderItem | undefined): Finding | null {
  const first = group[0]!
  const finding = (type: FindingType, expected: string, actual: string, reason: string): Finding => ({
    type,
    item: first.item,
    purchaseOrder: first.purchaseOrder,
    purchaseOrderItem: first.purchaseOrderItem,
    expected,
    actual,
    difference: null,
    toleranceKey: null,
    moreToCome: false,
    facts: { reason },
  })
  const reference = `${first.purchaseOrder}/${first.purchaseOrderItem}`
  if (!order) return finding('ORDER_REFERENCE_INVALID', 'an order item', reference, 'notFound')
  if (order.isDeleted) return finding('ORDER_REFERENCE_INVALID', 'an open order item', reference, 'deleted')
  if (order.companyCode !== invoice.companyCode)
    return finding('ORDER_REFERENCE_INVALID', order.companyCode, invoice.companyCode, 'companyCode')
  if (order.supplier !== invoice.supplier)
    return finding('ORDER_REFERENCE_INVALID', order.supplier, invoice.supplier, 'supplier')
  if (order.currency !== invoice.currency)
    return finding('CURRENCY_MISMATCH', order.currency, invoice.currency, 'currency')
  const otherUnit = group.find((line) => line.unit !== order.unit)
  if (otherUnit) return finding('UNIT_MISMATCH', order.unit, otherUnit.unit, 'unit')
  const notPositive = group.find((line) => !Dec.of(line.quantity).isPositive || Dec.of(line.netAmount).compare(Dec.ZERO) < 0)
  if (notPositive)
    return finding('INVALID_LINE', 'a quantity above zero and no negative amount', `${notPositive.quantity} ${notPositive.unit}, ${notPositive.netAmount}`, 'quantity')
  return null
}

function checkOrderItem(group: InvoiceLine[], order: OrderItem, settings: MatchSettings, digits: number): Finding[] {
  const findings: Finding[] = []
  const first = group[0]!
  const invoiced = Dec.sum(group.map((line) => Dec.of(line.quantity)))
  const amount = Dec.sum(group.map((line) => Dec.of(line.netAmount)))
  const before = invoicedBefore(order)
  const ordered = Dec.of(order.orderedQuantity)
  const received = Dec.of(order.receivedQuantity ?? '0')
  const atOrderPrice = Dec.sum(group.map((line) => valueAtOrderPrice(Dec.of(line.quantity), order, digits)))
  const common = {
    item: first.item,
    purchaseOrder: order.purchaseOrder,
    purchaseOrderItem: order.purchaseOrderItem,
  }

  if (order.goodsReceiptIsExpected && !received.isPositive) {
    const value = valueAtOrderPrice(invoiced.plus(before), order, digits)
    const limit = settings.tolerances.DW
    if (exceedsTolerance(value, Dec.ZERO, value, limit && { absolute: limit.absolute, percent: null }))
      findings.push({
        ...common,
        type: 'NO_GOODS_RECEIPT',
        expected: `${invoiced} ${order.unit}`,
        actual: `0 ${order.unit}`,
        difference: value.toFixed(digits),
        toleranceKey: 'DW',
        moreToCome: true,
        facts: { invoiced: invoiced.toString(), ordered: ordered.toString(), unit: order.unit },
      })
  } else {
    const basis = order.goodsReceiptIsExpected ? received : ordered
    const open = basis.minus(before)
    const excess = invoiced.minus(open)
    const value = valueAtOrderPrice(excess, order, digits)
    if (exceedsTolerance(value, open, excess, settings.tolerances.DQ))
      findings.push({
        ...common,
        type: 'QUANTITY_VARIANCE',
        expected: `${open} ${order.unit}`,
        actual: `${invoiced} ${order.unit}`,
        difference: value.toFixed(digits),
        toleranceKey: 'DQ',
        moreToCome: order.goodsReceiptIsExpected && ordered.exceeds(received),
        facts: {
          basis: order.goodsReceiptIsExpected ? 'received' : 'ordered',
          basisQuantity: basis.toString(),
          before: before.toString(),
          invoiced: invoiced.toString(),
          open: open.toString(),
          excess: excess.toString(),
          unit: order.unit,
        },
      })
  }

  const variance = amount.minus(atOrderPrice)
  if (exceedsTolerance(variance, atOrderPrice, variance, settings.tolerances.PP))
    findings.push({
      ...common,
      type: 'PRICE_VARIANCE',
      expected: atOrderPrice.toFixed(digits),
      actual: amount.toFixed(digits),
      difference: variance.toFixed(digits),
      toleranceKey: 'PP',
      moreToCome: false,
      facts: {
        orderPrice: Dec.of(order.netPriceAmount).toFixed(Math.max(digits, 2)),
        priceQuantity: Dec.of(order.netPriceQuantity).toString(),
        invoicePrice: Dec.divide(amount.times(Dec.of(order.netPriceQuantity)), invoiced, Math.max(digits, 2)).toFixed(
          Math.max(digits, 2)
        ),
        unit: order.unit,
        percent: atOrderPrice.isPositive
          ? Dec.divide(variance.times(Dec.of('100')), atOrderPrice, 1).toString()
          : '',
      },
    })
  return findings
}

function acceptLines(group: InvoiceLine[], order: OrderItem, digits: number): LineResult[] {
  const received = Dec.of(order.receivedQuantity ?? '0')
  const basis = order.goodsReceiptIsExpected ? received : Dec.of(order.orderedQuantity)
  let open = Dec.max(basis.minus(invoicedBefore(order)), Dec.ZERO)
  return group.map((line) => {
    const quantity = Dec.of(line.quantity)
    const amount = Dec.of(line.netAmount)
    const accepted = Dec.min(quantity, open)
    open = open.minus(accepted)
    const atOrderPrice = valueAtOrderPrice(accepted, order, digits)
    const atInvoicePrice = Dec.divide(amount.times(accepted), quantity, digits)
    return {
      item: line.item,
      purchaseOrder: order.purchaseOrder,
      purchaseOrderItem: order.purchaseOrderItem,
      text: order.text,
      unit: order.unit,
      orderedQuantity: Dec.of(order.orderedQuantity).toString(),
      receivedQuantity: order.goodsReceiptIsExpected ? received.toString() : null,
      invoicedBefore: invoicedBefore(order).toString(),
      invoicedQuantity: quantity.toString(),
      orderAmount: valueAtOrderPrice(quantity, order, digits).toFixed(digits),
      invoicedAmount: amount.toFixed(digits),
      acceptedQuantity: accepted.toString(),
      acceptedAmount: Dec.min(atOrderPrice, atInvoicePrice).toFixed(digits),
    }
  })
}

function unmatchedLine(line: InvoiceLine, order: OrderItem | undefined): LineResult {
  return {
    item: line.item,
    purchaseOrder: line.purchaseOrder,
    purchaseOrderItem: line.purchaseOrderItem,
    text: order?.text ?? '',
    unit: line.unit,
    orderedQuantity: null,
    receivedQuantity: null,
    invoicedBefore: null,
    invoicedQuantity: Dec.of(line.quantity).toString(),
    orderAmount: null,
    invoicedAmount: Dec.of(line.netAmount).toString(),
    acceptedQuantity: '0',
    acceptedAmount: '0',
  }
}

function checkTax(
  invoice: Invoice,
  orders: Map<string, OrderItem>,
  settings: MatchSettings,
  digits: number
): Finding[] {
  const findings: Finding[] = []
  for (const line of invoice.lines) {
    const expected = orders.get(keyOf(line))?.taxCode
    if (expected && expected !== line.taxCode)
      findings.push({
        type: 'TAX_CODE_MISMATCH',
        item: line.item,
        purchaseOrder: line.purchaseOrder,
        purchaseOrderItem: line.purchaseOrderItem,
        expected,
        actual: line.taxCode,
        difference: null,
        toleranceKey: null,
        moreToCome: false,
        facts: {},
      })
  }
  const unknown = invoice.lines.find((line) => settings.taxRates[line.taxCode] === undefined)
  const stated = Dec.of(invoice.taxAmount)
  const expected = unknown ? null : taxOn(invoice.lines.map(taxBase), settings.taxRates, digits)
  if (expected && !exceedsRounding(stated.minus(expected).abs(), settings.tolerances.TX)) return findings
  findings.push({
    type: 'TAX_AMOUNT_MISMATCH',
    item: null,
    purchaseOrder: null,
    purchaseOrderItem: null,
    expected: expected ? expected.toFixed(digits) : `a rate for ${unknown!.taxCode}`,
    actual: stated.toFixed(digits),
    difference: expected ? stated.minus(expected).toFixed(digits) : null,
    toleranceKey: 'TX',
    moreToCome: false,
    facts: expected ? {} : { unknownCode: unknown!.taxCode },
  })
  return findings
}

function checkTotal(invoice: Invoice, settings: MatchSettings, digits: number): Finding[] {
  const parts = Dec.sum(invoice.lines.map((line) => Dec.of(line.netAmount))).plus(Dec.of(invoice.taxAmount))
  const difference = Dec.of(invoice.grossAmount).minus(parts)
  if (!exceedsRounding(difference.abs(), settings.tolerances.BD)) return []
  return [
    {
      type: 'TOTAL_MISMATCH',
      item: null,
      purchaseOrder: null,
      purchaseOrderItem: null,
      expected: parts.toFixed(digits),
      actual: Dec.of(invoice.grossAmount).toFixed(digits),
      difference: difference.toFixed(digits),
      toleranceKey: 'BD',
      moreToCome: false,
      facts: {},
    },
  ]
}

/** TX and BD have an absolute limit only: they are there for rounding, not for a share of the amount. */
function exceedsRounding(difference: Dec, limit: ToleranceLimit | undefined): boolean {
  return exceedsTolerance(difference, Dec.ZERO, difference, limit && { absolute: limit.absolute, percent: null })
}

/** Tax on net amounts: added up for each code first, then rounded once for each code. */
export function taxOn(
  bases: { taxCode: string; net: Dec }[],
  rates: Record<string, string>,
  digits: number
): Dec {
  const byCode = new Map<string, Dec>()
  for (const { taxCode, net } of bases) byCode.set(taxCode, (byCode.get(taxCode) ?? Dec.ZERO).plus(net))
  return Dec.sum(
    [...byCode].map(([code, net]) => {
      const rate = rates[code]
      if (rate === undefined) throw new RangeError(`No rate for tax code ${code}`)
      return Dec.divide(net.times(Dec.of(rate)), Dec.of('100'), digits)
    })
  )
}

function taxBase(line: InvoiceLine): { taxCode: string; net: Dec } {
  return { taxCode: line.taxCode, net: Dec.of(line.netAmount) }
}

function invoicedBefore(order: OrderItem): Dec {
  return Dec.of(order.invoicedQuantity).plus(Dec.of(order.pendingQuantity))
}

function valueAtOrderPrice(quantity: Dec, order: OrderItem, digits: number): Dec {
  return Dec.divide(quantity.times(Dec.of(order.netPriceAmount)), Dec.of(order.netPriceQuantity), digits)
}

function keyOf(line: { purchaseOrder: string; purchaseOrderItem: string }): string {
  return `${line.purchaseOrder}/${line.purchaseOrderItem}`
}
