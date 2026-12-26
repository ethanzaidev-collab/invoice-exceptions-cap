/**
 * What may be done about an invoice, what it would post, and which of it to suggest. All of it follows from the
 * findings; the model has no say in the list or in the amounts.
 */
import { Dec, minorUnits } from './decimal.js'
import { taxOn, type Finding, type FindingType, type Invoice, type LineResult } from './match.js'

export const ACTIONS = [
  'WAIT_FOR_GOODS_RECEIPT',
  'ASK_PURCHASING',
  'POST_WITH_REDUCTION',
  'POST_AS_INVOICED',
  'RETURN_TO_SUPPLIER',
  'REJECT_DUPLICATE',
] as const
export type Action = (typeof ACTIONS)[number]

const POSTING: ReadonlySet<Action> = new Set<Action>(['POST_WITH_REDUCTION', 'POST_AS_INVOICED'])
export const posts = (action: Action): boolean => POSTING.has(action)

/** After these two the invoice stays here and can be looked at again; after the others it is closed. */
const PARKING: ReadonlySet<Action> = new Set<Action>(['WAIT_FOR_GOODS_RECEIPT', 'ASK_PURCHASING'])
export const parks = (action: Action): boolean => PARKING.has(action)

/** What the model may make of a supplier's message. It picks one of these words and nothing else. */
export const LETTER_CATEGORIES = [
  'NO_MESSAGE',
  'PRICE_INCREASE_CLAIMED',
  'ADMITS_ERROR',
  'DELIVERY_ON_ITS_WAY',
  'SAYS_DELIVERED',
  'SENT_AGAIN',
  'OTHER',
] as const
export type LetterCategory = (typeof LETTER_CATEGORIES)[number]

/**
 * For each finding: may money be posted in spite of it, and what else makes sense.
 * Goods that were not received are never paid, whoever approves, so POST_AS_INVOICED is missing there.
 */
const RULES: Record<FindingType, { posting: readonly Action[]; other: readonly Action[] }> = {
  DUPLICATE_INVOICE: { posting: [], other: ['REJECT_DUPLICATE'] },
  POSSIBLE_DUPLICATE: { posting: ['POST_WITH_REDUCTION', 'POST_AS_INVOICED'], other: ['REJECT_DUPLICATE', 'RETURN_TO_SUPPLIER'] },
  INVALID_LINE: { posting: [], other: ['RETURN_TO_SUPPLIER'] },
  ORDER_REFERENCE_INVALID: { posting: [], other: ['ASK_PURCHASING', 'RETURN_TO_SUPPLIER'] },
  CURRENCY_MISMATCH: { posting: [], other: ['ASK_PURCHASING', 'RETURN_TO_SUPPLIER'] },
  UNIT_MISMATCH: { posting: [], other: ['ASK_PURCHASING', 'RETURN_TO_SUPPLIER'] },
  NO_GOODS_RECEIPT: { posting: [], other: ['WAIT_FOR_GOODS_RECEIPT', 'ASK_PURCHASING', 'RETURN_TO_SUPPLIER'] },
  QUANTITY_VARIANCE: { posting: ['POST_WITH_REDUCTION'], other: ['WAIT_FOR_GOODS_RECEIPT', 'ASK_PURCHASING', 'RETURN_TO_SUPPLIER'] },
  PRICE_VARIANCE: { posting: ['POST_WITH_REDUCTION', 'POST_AS_INVOICED'], other: ['ASK_PURCHASING', 'RETURN_TO_SUPPLIER'] },
  TAX_CODE_MISMATCH: { posting: [], other: ['ASK_PURCHASING', 'RETURN_TO_SUPPLIER'] },
  TAX_AMOUNT_MISMATCH: { posting: [], other: ['RETURN_TO_SUPPLIER'] },
  TOTAL_MISMATCH: { posting: [], other: ['RETURN_TO_SUPPLIER'] },
}

export interface Posting {
  /** Gross amount that becomes payable */
  amountToPost: string
  /** Gross amount claimed back with a credit memo; zero unless the invoice is reduced */
  amountToClaim: string
  acceptedTax: string
  /** Quantity and net amount to accept for each invoice line */
  lines: { item: string; quantity: string; netAmount: string }[]
}

export interface Option extends Posting {
  action: Action
}

/**
 * The options for an invoice. Posting needs the consent of every finding; waiting, asking and returning make sense
 * as soon as one finding calls for them. A certain duplicate leaves nothing but its rejection.
 */
export function optionsFor(
  invoice: Invoice,
  findings: readonly Finding[],
  lines: readonly LineResult[],
  taxRates: Record<string, string>
): Option[] {
  const allowed = new Set<Action>()
  if (findings.some((finding) => finding.type === 'DUPLICATE_INVOICE')) {
    allowed.add('REJECT_DUPLICATE')
  } else if (findings.length === 0) {
    allowed.add('POST_AS_INVOICED')
  } else {
    for (const action of POSTING)
      if (findings.every((finding) => RULES[finding.type].posting.includes(action))) allowed.add(action)
    for (const finding of findings)
      for (const action of RULES[finding.type].other)
        if (action !== 'WAIT_FOR_GOODS_RECEIPT' || finding.moreToCome) allowed.add(action)
  }
  return ACTIONS.filter((action) => allowed.has(action)).flatMap((action) => {
    const posting = postingFor(action, invoice, lines, taxRates)
    // A reduction to nothing, or one that reduces nothing, is not an option
    if (action === 'POST_WITH_REDUCTION' && !(isPositive(posting.amountToPost) && isPositive(posting.amountToClaim)))
      return []
    return [{ action, ...posting }]
  })
}

export function postingFor(
  action: Action,
  invoice: Invoice,
  lines: readonly LineResult[],
  taxRates: Record<string, string>
): Posting {
  const digits = minorUnits(invoice.currency)
  const zero = Dec.ZERO.toFixed(digits)
  if (action === 'POST_AS_INVOICED')
    return {
      amountToPost: Dec.of(invoice.grossAmount).toFixed(digits),
      amountToClaim: zero,
      acceptedTax: Dec.of(invoice.taxAmount).toFixed(digits),
      lines: invoice.lines.map(({ item, quantity, netAmount }) => ({ item, quantity, netAmount })),
    }
  if (action !== 'POST_WITH_REDUCTION')
    return { amountToPost: zero, amountToClaim: zero, acceptedTax: zero, lines: [] }

  const accepted = new Map(lines.map((line) => [line.item, line]))
  const net = Dec.sum(lines.map((line) => Dec.of(line.acceptedAmount)))
  const tax = taxOn(
    invoice.lines.map(({ item, taxCode }) => ({ taxCode, net: Dec.of(accepted.get(item)?.acceptedAmount ?? '0') })),
    taxRates,
    digits
  )
  const payable = net.plus(tax)
  return {
    amountToPost: payable.toFixed(digits),
    amountToClaim: Dec.of(invoice.grossAmount).minus(payable).toFixed(digits),
    acceptedTax: tax.toFixed(digits),
    lines: lines.map((line) => ({
      item: line.item,
      quantity: line.acceptedQuantity,
      netAmount: line.acceptedAmount,
    })),
  }
}

/** What to suggest: the first entry that is allowed. What the supplier wrote can change the order, not the list. */
export function suggest(options: readonly Option[], findings: readonly Finding[], letter: LetterCategory): Action {
  const allowed = new Set(options.map((option) => option.action))
  const has = (type: FindingType) => findings.some((finding) => finding.type === type)
  const preference: Action[] = ['REJECT_DUPLICATE', 'RETURN_TO_SUPPLIER']
  if (findings.length === 0) preference.unshift('POST_AS_INVOICED')
  else if (has('POSSIBLE_DUPLICATE')) preference.unshift('RETURN_TO_SUPPLIER')
  else if (has('NO_GOODS_RECEIPT'))
    // The supplier says it was delivered and nobody booked it in: somebody has to find out
    preference.unshift(...pick(letter === 'SAYS_DELIVERED', 'ASK_PURCHASING', 'WAIT_FOR_GOODS_RECEIPT'))
  else if (has('QUANTITY_VARIANCE'))
    preference.unshift(...pick(letter === 'ADMITS_ERROR', 'POST_WITH_REDUCTION', 'WAIT_FOR_GOODS_RECEIPT'), 'POST_WITH_REDUCTION')
  else if (has('PRICE_VARIANCE'))
    preference.unshift(...pick(letter === 'PRICE_INCREASE_CLAIMED', 'ASK_PURCHASING', 'POST_WITH_REDUCTION'))
  else if (has('ORDER_REFERENCE_INVALID') || has('UNIT_MISMATCH')) preference.unshift('ASK_PURCHASING')
  const first = [...preference, ...ACTIONS].find((action) => allowed.has(action))
  if (!first) throw new Error('No action is allowed for these findings')
  return first
}

function pick(condition: boolean, ifTrue: Action, otherwise: Action): Action[] {
  return condition ? [ifTrue, otherwise] : [otherwise, ifTrue]
}

function isPositive(amount: string): boolean {
  return Dec.of(amount).isPositive
}
