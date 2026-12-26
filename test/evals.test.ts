import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { letters, situations } from '../evals/cases.js'
import { isAnswered, scoreDrafts, scoreLetters, type Part } from '../evals/run.js'
import type { Finding, FindingType, Invoice, LineResult } from '../srv/domain/match.js'
import { optionsFor } from '../srv/domain/resolution.js'

describe('The evaluation', () => {
  it('has no letter in both parts, and every kind in the part that counts', () => {
    const texts = (split: 'dev' | 'test') => letters(split).map(({ subject, body }) => `${subject}|${body}`.toLowerCase())
    assert.equal(new Set([...texts('dev'), ...texts('test')]).size, texts('dev').length + texts('test').length)
    assert.equal(new Set(letters('test').flatMap(({ categories }) => categories)).size, 6)
  })

  it('asks for a draft in every situation the rules allow for a single finding', () => {
    const invoice = { currency: 'EUR', grossAmount: '119.00', taxAmount: '19.00', lines: [{ item: '1', quantity: '10', netAmount: '100.00', taxCode: 'V1' }] } as unknown as Invoice
    const lines = [{ item: '1', acceptedQuantity: '5', acceptedAmount: '50.00' }] as unknown as LineResult[]
    const asked = new Map<FindingType, string[]>()
    for (const { findings, action } of situations()) asked.set(findings[0]!, [...(asked.get(findings[0]!) ?? []), action])
    for (const [type, actions] of asked) {
      const allowed = optionsFor(invoice, [{ type, moreToCome: true } as Finding], lines, { V1: '19' }).map(({ action }) => action)
      // Nobody is written to when an invoice is posted as it is. A reduction is worded for the findings that cause one.
      const worded = allowed.filter((action) => action !== 'POST_AS_INVOICED' && !(type === 'POSSIBLE_DUPLICATE' && action === 'POST_WITH_REDUCTION'))
      assert.deepEqual([...actions].sort(), worded.sort(), type)
    }
    assert.equal(asked.size, 12)
  })

  const skip = (part: Part) => (isAnswered(part) ? false : 'the model has not been asked yet')
  for (const split of ['dev', 'test'] as const)
    it(`can score the stored answers: ${split}`, { skip: skip(split) }, async () => {
      assert.equal((await scoreLetters(split)).length, letters(split).length)
    })
  it('can score the stored answers: drafts', { skip: skip('drafts') }, async () => {
    assert.equal((await scoreDrafts()).length, situations().length)
  })
})
