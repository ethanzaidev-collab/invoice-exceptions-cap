/** From facts to a proposal: match, options, amounts, who has to release it. No database and no model in here. */
import { digest } from '../domain/digest.js'
import { minorUnits, Dec } from '../domain/decimal.js'
import { releaseNeed, type ReleaseReason, type ReleaseRole } from '../domain/authority.js'
import { matchInvoice, type Finding, type Invoice, type LineResult, type MatchSettings, type OrderItem, type OtherInvoice } from '../domain/match.js'
import { optionsFor, suggest, type Action, type LetterCategory, type Option } from '../domain/resolution.js'
import type { SupplierMessage, Warning } from './language.js'

export interface Facts {
  invoice: Invoice
  supplierName: string
  orderItems: OrderItem[]
  otherInvoices: OtherInvoice[]
  settings: MatchSettings
  companyCurrency: string
  clerkLimit: string
  messages: SupplierMessage[]
}

export interface OptionWithRelease extends Option {
  releaseRole: ReleaseRole
  releaseReason: ReleaseReason
}

export interface Proposal {
  findings: Finding[]
  lines: LineResult[]
  options: OptionWithRelease[]
  chosen: OptionWithRelease
  /** ERP users who created the orders this invoice refers to */
  orderCreators: string[]
  warnings: (Warning | 'POSSIBLE_DUPLICATE')[]
  summary: { type: Finding['type']; count: number } | null
  /** Largest difference in money, for the list */
  largestDifference: string | null
  digest: string
}

export function propose(
  facts: Facts,
  letter: { category: LetterCategory; warnings: Warning[] },
  wanted: Action | null
): Proposal {
  const { invoice, settings } = facts
  const { findings, lines } = matchInvoice({ ...facts })
  const warnings: Proposal['warnings'] = [...letter.warnings]
  if (findings.some((finding) => finding.type === 'POSSIBLE_DUPLICATE')) warnings.push('POSSIBLE_DUPLICATE')

  const options = optionsFor(invoice, findings, lines, settings.taxRates).map((option) => {
    const { role, reason } = releaseNeed({
      action: option.action,
      amountToPost: option.amountToPost,
      currency: invoice.currency,
      companyCurrency: facts.companyCurrency,
      clerkLimit: facts.clerkLimit,
      hasWarning: warnings.length > 0,
    })
    return { ...option, releaseRole: role, releaseReason: reason }
  })
  const action = options.some((option) => option.action === wanted) ? wanted! : suggest(options, findings, letter.category)
  const chosen = options.find((option) => option.action === action)!
  const orderCreators = [...new Set(facts.orderItems.map((item) => item.createdByUser))].sort()

  return {
    findings,
    lines,
    options,
    chosen,
    orderCreators,
    warnings,
    summary: findings[0] ? { type: findings[0].type, count: findings.length } : null,
    largestDifference: largest(findings, minorUnits(invoice.currency)),
    // Everything an approval rests on. If any of it changes, the approval is for something else.
    digest: digest({ invoice, findings, lines, chosen, orderCreators, warnings }),
  }
}

function largest(findings: Finding[], digits: number): string | null {
  const differences = findings.flatMap((finding) => (finding.difference === null ? [] : [Dec.of(finding.difference)]))
  if (!differences.length) return null
  return differences.reduce((a, b) => (b.abs().exceeds(a.abs()) ? b : a)).toFixed(digits)
}
