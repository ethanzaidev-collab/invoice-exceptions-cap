import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { refusalFor, releaseNeed } from '../srv/domain/authority.js'
import { ACTIONS, posts } from '../srv/domain/resolution.js'

describe('Who has to release', () => {
  const base = { amountToPost: '2000.00', currency: 'EUR', companyCurrency: 'EUR', clerkLimit: '2000.000', hasWarning: false }

  it('is a clerk up to the limit and an approver one cent above it', () => {
    assert.deepEqual(releaseNeed({ ...base, action: 'POST_AS_INVOICED' }), { role: 'APClerk', reason: 'withinLimit' })
    assert.deepEqual(releaseNeed({ ...base, action: 'POST_AS_INVOICED', amountToPost: '2000.01' }), { role: 'APApprover', reason: 'aboveLimit' })
  })
  it('is an approver if the amount cannot be compared, or if there is a warning', () => {
    assert.equal(releaseNeed({ ...base, action: 'POST_WITH_REDUCTION', amountToPost: '0.01', currency: 'USD' }).reason, 'foreignCurrency')
    assert.equal(releaseNeed({ ...base, action: 'POST_WITH_REDUCTION', amountToPost: '0.01', hasWarning: true }).reason, 'warning')
  })
  it('is a clerk for whatever posts nothing', () => {
    for (const action of ACTIONS)
      if (!posts(action)) assert.equal(releaseNeed({ ...base, action, amountToPost: '0', hasWarning: true, currency: 'USD' }).role, 'APClerk')
  })
})

describe('Who may release, for every combination', () => {
  it('follows the rules written down here once more', () => {
    let allowed = 0
    let combinations = 0
    for (const roles of [[], ['APAuditor'], ['APClerk'], ['APApprover'], ['APClerk', 'APApprover'], ['APClerk', 'APAuditor']])
      for (const releaseRole of ['APClerk', 'APApprover'] as const)
        for (const erpUser of [null, 'ANNA', 'BEN'])
          for (const orderCreators of [[], ['ANNA'], ['BEN'], ['BEN', 'ANNA']])
            for (const proposedBy of [null, 'anna@example', 'ben@example']) {
              combinations += 1
              const refusal = refusalFor({ id: 'anna@example', roles, erpUser }, { releaseRole, proposedBy, orderCreators })
              const hasPower = roles.includes('APApprover') || (roles.includes('APClerk') && releaseRole === 'APClerk')
              const isOwnOrder = erpUser !== null && orderCreators.includes(erpUser)
              const isOwnProposal = releaseRole === 'APApprover' && proposedBy === 'anna@example'
              const may = hasPower && erpUser !== null && !isOwnOrder && !isOwnProposal
              assert.equal(refusal === null, may, JSON.stringify({ roles, releaseRole, erpUser, orderCreators, proposedBy, refusal }))
              if (may) allowed += 1
            }
    assert.equal(combinations, 432)
    assert.ok(allowed > 0 && allowed < combinations / 2)
  })

  it('does not care how a user name is written', () => {
    const decider = { id: 'Anna@Example', roles: ['APApprover'], erpUser: 'anna' }
    assert.equal(refusalFor(decider, { releaseRole: 'APApprover', proposedBy: null, orderCreators: [' ANNA '] }), 'ownOrder')
    assert.equal(refusalFor(decider, { releaseRole: 'APApprover', proposedBy: 'anna@example', orderCreators: [] }), 'ownProposal')
  })
})
