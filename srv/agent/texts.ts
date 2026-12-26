/** Turns findings and proposals into sentences. The wording is in _i18n/messages.properties. */
import cds from '@sap/cds'
import type { Finding } from '../domain/match.js'
import { Dec, minorUnits } from '../domain/decimal.js'
import type { LetterCategory } from '../domain/resolution.js'
import type { Facts, Proposal } from './proposal.js'
import { fill } from './language.js'

export function text(key: string, args: Record<string, string> = {}): string {
  const found = cds.i18n.messages.at(key, 'en')
  if (!found) throw new Error(`No text for ${key}`)
  return fill(found, args)
}

const hasText = (key: string): boolean => !!cds.i18n.messages.at(key, 'en')

/** 1234567.5 becomes 1,234,567.50 */
export function amount(value: string, currency: string): string {
  const [whole, fraction] = Dec.of(value).toFixed(minorUnits(currency)).split('.')
  const grouped = whole!.replace(/\B(?=(\d{3})+$)/g, ',')
  return fraction === undefined ? grouped : `${grouped}.${fraction}`
}

/** What is wrong, in a sentence or two. Outsiders are not told the tolerance: they would invoice up to it. */
export function explain(finding: Finding, facts: Facts, audience: 'inside' | 'outside' = 'inside'): string {
  const { currency } = facts.invoice
  const { reason, basis, unknownCode, percent, priceQuantity, unit, otherGross, otherCurrency } = finding.facts
  const variant = reason ?? basis ?? (unknownCode ? 'unknownCode' : undefined)
  const specific = `finding.${finding.type}.${variant}`
  const money = finding.toleranceKey === 'BD' || finding.toleranceKey === 'TX'
  return text(variant && hasText(specific) ? specific : `finding.${finding.type}`, {
    ...finding.facts,
    expected: money && !unknownCode ? amount(finding.expected, currency) : finding.expected,
    actual: money ? amount(finding.actual, currency) : finding.actual,
    difference: finding.difference === null ? '' : amount(finding.difference, currency),
    currency,
    per: priceQuantity === '1' ? `1 ${unit}` : `${priceQuantity} ${unit}`,
    percentText: percent ? ` (${percent} %)` : '',
    otherAmount: otherGross ? `${amount(otherGross, otherCurrency!)} ${otherCurrency}` : '',
    tolerance: finding.toleranceKey && audience === 'inside' ? tolerance(finding.toleranceKey, facts) : '',
  }).trim()
}

/** The two sides of a comparison, as they are shown next to each other. */
export function sides(finding: Finding, facts: Facts): { expected: string; actual: string } {
  const { currency } = facts.invoice
  const isMoney = finding.difference !== null && ['PP', 'BD', 'TX'].includes(finding.toleranceKey ?? '')
  const show = (value: string) => (isMoney ? `${amount(value, currency)} ${currency}` : value)
  return { expected: show(finding.expected), actual: show(finding.actual) }
}

function tolerance(key: NonNullable<Finding['toleranceKey']>, facts: Facts): string {
  const limit = facts.settings.tolerances[key]
  const { currency } = facts.invoice
  if (!limit) return text('tolerance.none', { key })
  const absolute = limit.absolute === null ? null : amount(limit.absolute, currency)
  const percent = limit.percent === null || key === 'DW' || key === 'BD' || key === 'TX' ? null : Dec.of(limit.percent).toString()
  if (absolute !== null && percent !== null) return text('tolerance.both', { key, absolute, percent, currency })
  if (absolute !== null) return text('tolerance.absolute', { key, absolute, currency })
  if (percent !== null) return text('tolerance.percent', { key, percent })
  return text('tolerance.none', { key })
}

export function summary(proposal: Proposal): string {
  if (!proposal.summary) return text('summary.none')
  const first = text(`summary.${proposal.summary.type}`)
  const more = proposal.summary.count - 1
  return more > 0 ? text('summary.more', { first, count: String(more) }) : first
}

export function rationale(
  proposal: Proposal,
  facts: Facts,
  letter: LetterCategory,
  extra: { pickedBy: string | null; changed: boolean }
): string {
  const { currency } = facts.invoice
  const { chosen } = proposal
  const parts = [
    ...(extra.changed ? [text('rationale.changed')] : []),
    text(`rationale.${chosen.action}`, {
      post: amount(chosen.amountToPost, currency),
      claim: amount(chosen.amountToClaim, currency),
      currency,
    }),
  ]
  if (hasText(`rationale.letter.${letter}`)) parts.push(text(`rationale.letter.${letter}`))
  if (extra.pickedBy) parts.push(text('rationale.picked', { user: extra.pickedBy }))
  return parts.join(' ')
}

export function releaseReason(proposal: Proposal, facts: Facts): string {
  const { companyCurrency } = facts
  return text(`release.${proposal.chosen.releaseReason}`, { limit: amount(facts.clerkLimit, companyCurrency), companyCurrency })
}

/** Values for the placeholders a draft may use. */
export function placeholderValues(proposal: Proposal, facts: Facts): Record<string, string> {
  const { invoice } = facts
  const { chosen, findings } = proposal
  const values: Record<string, string> = {
    invoice_reference: invoice.reference,
    supplier: facts.supplierName,
    order: [...new Set(invoice.lines.map((line) => line.purchaseOrder))].join(', '),
    problem: findings.map((finding) => explain(finding, facts, 'outside')).join(' '),
  }
  if (chosen.action === 'POST_WITH_REDUCTION') {
    values.amount_to_post = `${amount(chosen.amountToPost, invoice.currency)} ${invoice.currency}`
    values.amount_to_claim = `${amount(chosen.amountToClaim, invoice.currency)} ${invoice.currency}`
  }
  return values
}
