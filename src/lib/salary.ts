/**
 * Salary figures across the database boundary.
 *
 * The salary columns are `BIGINT`, because the stored figure is in the
 * source's own currency and ordinary pay in a low-denomination currency
 * (IDR, VND, COP, KRW) passes the int4 ceiling. The application layer
 * works in `number`, because every consumer of these values — filters,
 * sorts, range comparisons, API responses, JSON — expects one, and
 * `JSON.stringify` throws outright on a `bigint`.
 *
 * So the conversion happens exactly here, at the edge, rather than
 * `bigint` leaking into thirty files that would each have to handle it.
 *
 * ## Why this is safe
 *
 * A JS number represents every integer up to 2^53 - 1 exactly:
 * 9,007,199,254,740,991. The largest salary anyone could state in the
 * weakest circulating currency is many orders of magnitude below that.
 * Above it, `toNumber` throws rather than returning a quietly wrong
 * figure — a salary that is silently off by one is worse than a loud
 * failure, because nothing downstream can tell it is wrong.
 */

/** Largest integer a JS number holds exactly. */
const EXACT_MAX = BigInt(Number.MAX_SAFE_INTEGER);
const EXACT_MIN = -EXACT_MAX;

export class SalaryRangeError extends Error {
  constructor(readonly value: bigint) {
    super(
      `Salary figure ${value} is outside the range a JS number represents exactly (±${Number.MAX_SAFE_INTEGER}).`,
    );
    this.name = "SalaryRangeError";
  }
}

/** A stored salary, as the application layer wants it. */
export function salaryToNumber(value: bigint | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (value > EXACT_MAX || value < EXACT_MIN) throw new SalaryRangeError(value);
  return Number(value);
}

/**
 * An application figure, as the column wants it.
 *
 * Rejects non-integers rather than rounding: a fractional salary reaching
 * this point means an upstream calculation produced something the schema
 * was never meant to hold, and rounding would hide that.
 */
export function salaryToBigInt(
  value: number | bigint | null | undefined,
): bigint | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return value;
  if (!Number.isFinite(value)) {
    throw new TypeError(`Salary figure is not finite: ${value}`);
  }
  if (!Number.isInteger(value)) {
    throw new TypeError(`Salary figure is not an integer: ${value}`);
  }
  if (!Number.isSafeInteger(value)) {
    throw new SalaryRangeError(BigInt(Math.trunc(value)));
  }
  return BigInt(value);
}
