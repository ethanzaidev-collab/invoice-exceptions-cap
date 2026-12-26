/** Who may decide. Pure functions; the service asks before it writes, and the agent asks again before it posts. */
import { Dec } from './decimal.js'
import { posts, type Action } from './resolution.js'

export type ReleaseRole = 'APClerk' | 'APApprover'

export type ReleaseReason = 'nothingPosted' | 'withinLimit' | 'aboveLimit' | 'foreignCurrency' | 'warning'

export interface ReleaseInput {
  action: Action
  amountToPost: string
  currency: string
  companyCurrency: string
  clerkLimit: string
  hasWarning: boolean
}

/** Money above the clerk's limit needs an approver. So does anything that cannot be compared with the limit. */
export function releaseNeed(input: ReleaseInput): { role: ReleaseRole; reason: ReleaseReason } {
  if (!posts(input.action)) return { role: 'APClerk', reason: 'nothingPosted' }
  if (input.hasWarning) return { role: 'APApprover', reason: 'warning' }
  if (input.currency !== input.companyCurrency) return { role: 'APApprover', reason: 'foreignCurrency' }
  if (Dec.of(input.amountToPost).exceeds(Dec.of(input.clerkLimit))) return { role: 'APApprover', reason: 'aboveLimit' }
  return { role: 'APClerk', reason: 'withinLimit' }
}

export interface Decider {
  id: string
  roles: readonly string[]
  /** ERP user of this person; null if nobody assigned one */
  erpUser: string | null
}

export type Refusal = 'roleMissing' | 'aboveOwnLimit' | 'noErpUser' | 'ownOrder' | 'ownProposal'

/**
 * Whether this person may release this proposal.
 * Separation of duties: never for an order they created themselves, and an approver never for their own proposal.
 */
export function refusalFor(
  decider: Decider,
  proposal: { releaseRole: ReleaseRole; proposedBy: string | null; orderCreators: readonly string[] }
): Refusal | null {
  const isClerk = decider.roles.includes('APClerk')
  const isApprover = decider.roles.includes('APApprover')
  if (!isClerk && !isApprover) return 'roleMissing'
  if (proposal.releaseRole === 'APApprover' && !isApprover) return 'aboveOwnLimit'
  if (!decider.erpUser) return 'noErpUser'
  if (proposal.orderCreators.some((creator) => sameUser(creator, decider.erpUser!))) return 'ownOrder'
  if (proposal.releaseRole === 'APApprover' && proposal.proposedBy !== null && sameUser(proposal.proposedBy, decider.id))
    return 'ownProposal'
  return null
}

function sameUser(a: string, b: string): boolean {
  return a.trim().toUpperCase() === b.trim().toUpperCase()
}
