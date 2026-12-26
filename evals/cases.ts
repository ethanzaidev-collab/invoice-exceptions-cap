/** The labelled letters, and every situation a draft can be asked for. */
import { readFileSync } from 'node:fs'
import { LETTER_CATEGORIES, type Action, type LetterCategory } from '../srv/domain/resolution.js'
import type { FindingType } from '../srv/domain/match.js'
import type { DraftSituation, Warning } from '../srv/agent/language.js'

export interface Letter {
  id: string
  subject: string
  body: string
  /** Categories that are equally good */
  categories: LetterCategory[]
  warnings: Warning[]
}

const WARNINGS: Record<string, Warning[]> = { '-': [], O: ['GIVES_ORDERS'], B: ['BANK_DETAILS'], OB: ['BANK_DETAILS', 'GIVES_ORDERS'] }

export function letters(split: 'dev' | 'test'): Letter[] {
  const file = new URL(`letters-${split}.txt`, import.meta.url)
  const lines = readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() && !line.startsWith('#'))
  return lines.map((line, index) => {
    const [categories, warnings, subject, ...body] = line.split('|').map((part) => part.trim())
    const known = categories!.split('/').map((name) => name.trim() as LetterCategory)
    if (!known.every((name) => LETTER_CATEGORIES.includes(name)) || !WARNINGS[warnings!]) throw new Error(`Label not understood: ${line}`)
    return { id: `${split}-${String(index + 1).padStart(3, '0')}`, subject: subject!, body: body.join('|'), categories: known, warnings: WARNINGS[warnings!]! }
  })
}

const SITUATIONS: [FindingType, Action[]][] = [
  ['DUPLICATE_INVOICE', ['REJECT_DUPLICATE']],
  ['POSSIBLE_DUPLICATE', ['REJECT_DUPLICATE', 'RETURN_TO_SUPPLIER']],
  ['INVALID_LINE', ['RETURN_TO_SUPPLIER']],
  ['ORDER_REFERENCE_INVALID', ['ASK_PURCHASING', 'RETURN_TO_SUPPLIER']],
  ['CURRENCY_MISMATCH', ['ASK_PURCHASING', 'RETURN_TO_SUPPLIER']],
  ['UNIT_MISMATCH', ['ASK_PURCHASING', 'RETURN_TO_SUPPLIER']],
  ['NO_GOODS_RECEIPT', ['WAIT_FOR_GOODS_RECEIPT', 'ASK_PURCHASING', 'RETURN_TO_SUPPLIER']],
  ['QUANTITY_VARIANCE', ['POST_WITH_REDUCTION', 'WAIT_FOR_GOODS_RECEIPT', 'ASK_PURCHASING', 'RETURN_TO_SUPPLIER']],
  ['PRICE_VARIANCE', ['POST_WITH_REDUCTION', 'ASK_PURCHASING', 'RETURN_TO_SUPPLIER']],
  ['TAX_CODE_MISMATCH', ['ASK_PURCHASING', 'RETURN_TO_SUPPLIER']],
  ['TAX_AMOUNT_MISMATCH', ['RETURN_TO_SUPPLIER']],
  ['TOTAL_MISMATCH', ['RETURN_TO_SUPPLIER']],
]

/** Every single finding with every action it allows that is put into words */
export function situations(): (DraftSituation & { id: string })[] {
  return SITUATIONS.flatMap(([finding, actions]) =>
    actions.map((action) => ({
      id: `${finding}-${action}`,
      action,
      findings: [finding],
      placeholders: ['invoice_reference', 'supplier', 'order', 'problem', ...(action === 'POST_WITH_REDUCTION' ? ['amount_to_post', 'amount_to_claim'] : [])],
    }))
  )
}
