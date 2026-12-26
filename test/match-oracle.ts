/**
 * A second implementation of the match, written from the rules in the README and not from srv/domain/match.ts.
 * It works with fractions instead of decimals and with sums over flat lists instead of groups, so the two are
 * unlikely to share a mistake. It covers price, quantity, missing receipts, tax, total and acceptable amounts.
 */
import type { MatchInput, OrderItem, ToleranceLimit } from '../srv/domain/match.js'

type Fraction = readonly [numerator: bigint, denominator: bigint]

const f = (text: string): Fraction => {
  const negative = text.startsWith('-')
  const [whole, fraction = ''] = text.replace('-', '').split('.')
  const value = BigInt(whole + fraction)
  return [negative ? -value : value, 10n ** BigInt(fraction.length)]
}
const add = (a: Fraction, b: Fraction): Fraction => [a[0] * b[1] + b[0] * a[1], a[1] * b[1]]
const sub = (a: Fraction, b: Fraction): Fraction => add(a, [-b[0], b[1]])
const mul = (a: Fraction, b: Fraction): Fraction => [a[0] * b[0], a[1] * b[1]]
const div = (a: Fraction, b: Fraction): Fraction => (b[0] < 0n ? [-a[0] * b[1], -a[1] * b[0]] : [a[0] * b[1], a[1] * b[0]])
const greater = (a: Fraction, b: Fraction) => a[0] * b[1] > b[0] * a[1]
const smaller = (a: Fraction, b: Fraction): Fraction => (greater(a, b) ? b : a)
const sumOf = (values: Fraction[]) => values.reduce(add, [0n, 1n] as Fraction)
const NOTHING: Fraction = [0n, 1n]

/** Commercial rounding: |x| x 10^digits + 1/2, cut off, sign put back. */
const round = (x: Fraction, digits: number): Fraction => {
  const unit = 10n ** BigInt(digits)
  const magnitude = ((x[0] < 0n ? -x[0] : x[0]) * unit * 2n + x[1]) / (x[1] * 2n)
  return [x[0] < 0n ? -magnitude : magnitude, unit]
}
const show = (x: Fraction, digits: number): string => {
  const [units] = round(x, digits)
  const text = (units < 0n ? -units : units).toString().padStart(digits + 1, '0')
  return (units < 0n ? '-' : '') + (digits ? `${text.slice(0, -digits)}.${text.slice(-digits)}` : text)
}

const DIGITS: Record<string, number> = { EUR: 2, JPY: 0, KWD: 3 }

export interface Expected {
  /** "TYPE order/item difference" */
  findings: string[]
  /** "line quantity amount" */
  accepted: string[]
}

export function expectedMatch({ invoice, orderItems, settings }: MatchInput): Expected {
  const digits = DIGITS[invoice.currency]!
  const findings: string[] = []
  const accepted: string[] = []
  const priced = (item: OrderItem, quantity: Fraction) =>
    round(div(mul(quantity, f(item.netPriceAmount)), f(item.netPriceQuantity)), digits)

  for (const item of orderItems) {
    const lines = invoice.lines.filter(
      (line) => line.purchaseOrder === item.purchaseOrder && line.purchaseOrderItem === item.purchaseOrderItem
    )
    if (!lines.length) continue
    const name = `${item.purchaseOrder}/${item.purchaseOrderItem}`
    const quantity = sumOf(lines.map((line) => f(line.quantity)))
    const amount = sumOf(lines.map((line) => f(line.netAmount)))
    const before = add(f(item.invoicedQuantity), f(item.pendingQuantity))
    const received = f(item.receivedQuantity ?? '0')

    if (item.goodsReceiptIsExpected && !greater(received, NOTHING)) {
      const worth = priced(item, add(quantity, before))
      const limit = settings.tolerances.DW
      if (limit === undefined ? greater(worth, NOTHING) : limit.absolute !== null && greater(worth, f(limit.absolute)))
        findings.push(`NO_GOODS_RECEIPT ${name} ${show(worth, digits)}`)
    } else {
      const open = sub(item.goodsReceiptIsExpected ? received : f(item.orderedQuantity), before)
      const tooMuch = sub(quantity, open)
      const worth = priced(item, tooMuch)
      if (greater(tooMuch, NOTHING) && isOver(settings.tolerances.DQ, worth, tooMuch, open))
        findings.push(`QUANTITY_VARIANCE ${name} ${show(worth, digits)}`)
    }

    const atOrderPrice = sumOf(lines.map((line) => priced(item, f(line.quantity))))
    const dearer = sub(amount, atOrderPrice)
    if (greater(dearer, NOTHING) && isOver(settings.tolerances.PP, dearer, dearer, atOrderPrice))
      findings.push(`PRICE_VARIANCE ${name} ${show(dearer, digits)}`)

    let left = sub(item.goodsReceiptIsExpected ? received : f(item.orderedQuantity), before)
    for (const line of lines) {
      const take = greater(left, NOTHING) ? smaller(f(line.quantity), left) : NOTHING
      left = sub(left, take)
      const own = round(div(mul(f(line.netAmount), take), f(line.quantity)), digits)
      accepted.push(`${line.item} ${show(take, 3)} ${show(smaller(own, priced(item, take)), digits)}`)
    }
  }

  const codes = [...new Set(invoice.lines.map((line) => line.taxCode))]
  const tax = sumOf(
    codes.map((code) => {
      const net = sumOf(invoice.lines.filter((line) => line.taxCode === code).map((line) => f(line.netAmount)))
      return round(div(mul(net, f(settings.taxRates[code]!)), [100n, 1n]), digits)
    })
  )
  const taxGap = sub(f(invoice.taxAmount), tax)
  if (isBeyondRounding(settings.tolerances.TX, taxGap)) findings.push(`TAX_AMOUNT_MISMATCH - ${show(taxGap, digits)}`)
  const parts = add(sumOf(invoice.lines.map((line) => f(line.netAmount))), f(invoice.taxAmount))
  const gap = sub(f(invoice.grossAmount), parts)
  if (isBeyondRounding(settings.tolerances.BD, gap)) findings.push(`TOTAL_MISMATCH - ${show(gap, digits)}`)

  return { findings: findings.sort(), accepted: accepted.sort() }
}

/** Money over the absolute limit, or share over the percentage. No row: every excess counts. */
function isOver(limit: ToleranceLimit | undefined, money: Fraction, part: Fraction, whole: Fraction): boolean {
  if (!limit) return true
  if (limit.absolute !== null && greater(money, f(limit.absolute))) return true
  if (limit.percent === null) return false
  if (!greater(whole, NOTHING)) return true
  return greater(div(mul(part, [100n, 1n]), whole), f(limit.percent))
}

function isBeyondRounding(limit: ToleranceLimit | undefined, gap: Fraction): boolean {
  const size: Fraction = [gap[0] < 0n ? -gap[0] : gap[0], gap[1]]
  if (!limit) return greater(size, NOTHING)
  return limit.absolute !== null && greater(size, f(limit.absolute))
}
