/**
 * Exact decimal numbers on BigInt. Every amount, price, quantity and percentage in this project goes through here;
 * a JavaScript number is refused on the way in, because by then the digits may already be wrong.
 */
export class Dec {
  static readonly ZERO = new Dec(0n, 0)

  private constructor(
    private readonly units: bigint,
    private readonly scale: number
  ) {}

  static of(value: string | bigint | Dec): Dec {
    if (value instanceof Dec) return value
    if (typeof value === 'bigint') return new Dec(value, 0)
    if (typeof value !== 'string') throw new TypeError(`Expected a decimal as a string, got ${typeof value}`)
    const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(value.trim())
    if (!match) throw new TypeError(`Not a decimal number: ${JSON.stringify(value)}`)
    const [, sign, whole, fraction = ''] = match
    const units = BigInt(whole! + fraction)
    return new Dec(sign === '-' ? -units : units, fraction.length)
  }

  static sum(values: Iterable<Dec>): Dec {
    let total = Dec.ZERO
    for (const value of values) total = total.plus(value)
    return total
  }

  static min(a: Dec, b: Dec): Dec {
    return a.compare(b) <= 0 ? a : b
  }

  static max(a: Dec, b: Dec): Dec {
    return a.compare(b) >= 0 ? a : b
  }

  /** numerator / denominator, rounded to `digits` places; a half is rounded away from zero. */
  static divide(numerator: Dec, denominator: Dec, digits: number): Dec {
    if (denominator.units === 0n) throw new RangeError('Division by zero')
    let top = numerator.units * 10n ** BigInt(denominator.scale + digits)
    let bottom = denominator.units * 10n ** BigInt(numerator.scale)
    if (bottom < 0n) [top, bottom] = [-top, -bottom]
    const negative = top < 0n
    if (negative) top = -top
    const rounded = (top * 2n + bottom) / (bottom * 2n)
    return new Dec(negative ? -rounded : rounded, digits)
  }

  plus(other: Dec): Dec {
    const scale = Math.max(this.scale, other.scale)
    return new Dec(this.at(scale) + other.at(scale), scale)
  }

  minus(other: Dec): Dec {
    return this.plus(other.negated())
  }

  times(other: Dec): Dec {
    return new Dec(this.units * other.units, this.scale + other.scale)
  }

  negated(): Dec {
    return new Dec(-this.units, this.scale)
  }

  abs(): Dec {
    return this.units < 0n ? this.negated() : this
  }

  compare(other: Dec): -1 | 0 | 1 {
    const scale = Math.max(this.scale, other.scale)
    const a = this.at(scale)
    const b = other.at(scale)
    return a < b ? -1 : a > b ? 1 : 0
  }

  exceeds(other: Dec): boolean {
    return this.compare(other) > 0
  }

  equals(other: Dec): boolean {
    return this.compare(other) === 0
  }

  get isZero(): boolean {
    return this.units === 0n
  }

  get isPositive(): boolean {
    return this.units > 0n
  }

  /** Exactly `digits` places, for amounts. Rounds half away from zero if there are more. */
  toFixed(digits: number): string {
    const { units, scale } = Dec.divide(this, new Dec(1n, 0), digits)
    return format(units, scale)
  }

  /** As short as possible without losing anything: "12.5", "3", "0.001". */
  toString(): string {
    let { units, scale } = this
    while (scale > 0 && units % 10n === 0n) {
      units /= 10n
      scale -= 1
    }
    return format(units, scale)
  }

  toJSON(): string {
    return this.toString()
  }

  private at(scale: number): bigint {
    return this.units * 10n ** BigInt(scale - this.scale)
  }
}

function format(units: bigint, scale: number): string {
  const digits = (units < 0n ? -units : units).toString().padStart(scale + 1, '0')
  const whole = digits.slice(0, digits.length - scale)
  const text = scale > 0 ? `${whole}.${digits.slice(-scale)}` : whole
  return units < 0n ? `-${text}` : text
}

/** Currencies whose smallest unit is not a hundredth. Anything not listed has two decimal places. */
const MINOR_UNITS: Readonly<Record<string, number>> = {
  BHD: 3, CLP: 0, ISK: 0, JOD: 3, JPY: 0, KRW: 0, KWD: 3, OMR: 3, TND: 3, VND: 0,
}

export function minorUnits(currency: string): number {
  return MINOR_UNITS[currency] ?? 2
}
