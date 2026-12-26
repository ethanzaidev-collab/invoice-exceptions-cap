import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as fc from 'fast-check'
import { Dec, minorUnits } from '../srv/domain/decimal.js'

/** A decimal as text, with its value in millionths as a second opinion. */
const decimal = fc
  .record({ units: fc.bigInt(-(10n ** 15n), 10n ** 15n), places: fc.integer({ min: 0, max: 6 }) })
  .map(({ units, places }) => {
    const digits = (units < 0n ? -units : units).toString().padStart(places + 1, '0')
    const text = places ? `${digits.slice(0, -places)}.${digits.slice(-places)}` : digits
    return { text: units < 0n ? `-${text}` : text, millionths: units * 10n ** BigInt(6 - places) }
  })

const millionths = (value: Dec): bigint => {
  const [whole, fraction = ''] = value.abs().toString().split('.')
  const units = BigInt(whole! + fraction.padEnd(6, '0').slice(0, 6))
  return value.compare(Dec.ZERO) < 0 ? -units : units
}

describe('Dec', () => {
  it('adds, subtracts and compares without losing a digit', async () => {
    await fc.assert(
      fc.property(decimal, decimal, (a, b) => {
        const [x, y] = [Dec.of(a.text), Dec.of(b.text)]
        assert.equal(millionths(x.plus(y)), a.millionths + b.millionths)
        assert.equal(millionths(x.minus(y)), a.millionths - b.millionths)
        assert.equal(x.compare(y), a.millionths < b.millionths ? -1 : a.millionths > b.millionths ? 1 : 0)
      }),
      { numRuns: 2000 }
    )
  })

  it('rounds a quotient to the nearest, and halves away from zero', async () => {
    await fc.assert(
      fc.property(decimal, decimal, fc.integer({ min: 0, max: 4 }), (a, b, digits) => {
        fc.pre(b.millionths !== 0n)
        const rounded = Dec.divide(Dec.of(a.text), Dec.of(b.text), digits)
        // |a - rounded x b| <= |b| / (2 x 10^digits); equal only if the rounded value is the larger one
        const rest = Dec.of(a.text).minus(rounded.times(Dec.of(b.text))).abs()
        const twice = rest.times(Dec.of('2')).times(Dec.of(10n ** BigInt(digits)))
        const order = twice.compare(Dec.of(b.text).abs())
        assert.ok(order <= 0, `${a.text} / ${b.text} = ${rounded}`)
        if (order === 0) assert.ok(rounded.abs().times(Dec.of(b.text).abs()).exceeds(Dec.of(a.text).abs()))
      }),
      { numRuns: 2000 }
    )
  })

  it('gets right what floating point gets wrong', () => {
    assert.equal(Dec.of('0.1').plus(Dec.of('0.2')).toString(), '0.3')
    assert.equal(Dec.of('1.005').toFixed(2), '1.01')
    assert.equal(Dec.of('-1.005').toFixed(2), '-1.01')
    assert.equal(Dec.of('9007199254740993.01').plus(Dec.of('0.01')).toString(), '9007199254740993.02')
  })

  it('refuses numbers and anything that is not a plain decimal', () => {
    for (const value of [0.1, 1, NaN, null, undefined, {}]) assert.throws(() => Dec.of(value as never), TypeError)
    for (const value of ['', ' ', '1,5', '1e3', '0x10', '1.', '.5', '--1', 'Infinity', '１２'])
      assert.throws(() => Dec.of(value), TypeError, value)
  })

  it('knows the currencies without cents', () => {
    assert.deepEqual(['EUR', 'JPY', 'KWD', 'XYZ'].map(minorUnits), [2, 0, 3, 2])
  })
})
