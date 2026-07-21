/**
 * Money primitives.
 *
 * ARCHITECTURE.md §4.3 — all money is integer paise, never float, never rupees.
 * ARCHITECTURE.md §15.4 — rounding is specified exactly so two implementations
 * cannot disagree by a paisa.
 *
 * The SQL implementation is authoritative (§2.1 of the implementation plan);
 * this module exists so the client can render a running total before a bill is
 * issued. A parity test asserts the two agree.
 */

/** An integer number of paise. ₹450.50 is 45050. */
export type Paise = number & { readonly __brand: 'Paise' };

/** A tax rate in basis points. 5% is 500. */
export type BasisPoints = number & { readonly __brand: 'BasisPoints' };

export function paise(n: number): Paise {
  if (!Number.isInteger(n)) {
    throw new RangeError(`paise must be an integer, got ${n}`);
  }
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(`paise out of safe integer range: ${n}`);
  }
  return n as Paise;
}

export function basisPoints(n: number): BasisPoints {
  if (!Number.isInteger(n) || n < 0 || n > 10_000) {
    throw new RangeError(`basis points must be an integer in 0..10000, got ${n}`);
  }
  return n as BasisPoints;
}

/**
 * Round half away from zero.
 *
 * JavaScript's Math.round is half-toward-positive-infinity, which is asymmetric
 * for negatives: Math.round(-0.5) === -0. Money must round symmetrically so that
 * a credit and its matching debit agree in magnitude.
 */
export function roundHalfUp(n: number): number {
  return n < 0 ? -Math.round(-n) : Math.round(n);
}

/** Convert a rupee amount to paise. Accepts at most two decimal places. */
export function rupeesToPaise(rupees: number): Paise {
  const scaled = roundHalfUp(rupees * 100);
  if (Math.abs(scaled - rupees * 100) > 1e-6) {
    throw new RangeError(`rupees has sub-paisa precision: ${rupees}`);
  }
  return paise(scaled);
}

/** Format paise for display. Not for invoices — those render server-side. */
export function formatINR(p: Paise): string {
  const sign = p < 0 ? '-' : '';
  const abs = Math.abs(p);
  const rupees = Math.floor(abs / 100);
  const remainder = abs % 100;
  return `${sign}₹${rupees.toLocaleString('en-IN')}.${String(remainder).padStart(2, '0')}`;
}

export function addPaise(...amounts: readonly Paise[]): Paise {
  return paise(amounts.reduce<number>((sum, a) => sum + a, 0));
}

export function multiplyPaise(amount: Paise, quantity: number): Paise {
  if (!Number.isInteger(quantity) || quantity < 0) {
    throw new RangeError(`quantity must be a non-negative integer, got ${quantity}`);
  }
  return paise(amount * quantity);
}

/**
 * Tax on a taxable base.
 *
 * §15.4 rule 2: tax = roundHalfUp(base × rate_bp / 10000).
 * Computed once per tax-class group, never per line — per-line rounding
 * accumulates error across a long bill.
 */
export function taxOn(base: Paise, rate: BasisPoints): Paise {
  return paise(roundHalfUp((base * rate) / 10_000));
}

export interface TaxSplit {
  readonly cgst: Paise;
  readonly sgst: Paise;
}

/**
 * Split intra-state tax into CGST and SGST.
 *
 * §15.4 rule 4: CGST is half rounded up, SGST is the remainder. Computing both
 * halves independently would let them drift apart from the total by a paisa.
 */
export function splitCgstSgst(total: Paise): TaxSplit {
  const cgst = paise(roundHalfUp(total / 2));
  return { cgst, sgst: paise(total - cgst) };
}

export interface RoundedTotal {
  /** The amount actually payable, a whole number of rupees in paise. */
  readonly total: Paise;
  /** The adjustment, shown as its own line on the invoice. */
  readonly roundOff: Paise;
}

/**
 * Round a grand total to the nearest rupee.
 *
 * §15.4 rules 5 and 6: done once, at the end, with the delta recorded
 * explicitly so the arithmetic on the printed bill visibly adds up.
 */
export function roundToRupee(amount: Paise): RoundedTotal {
  const total = paise(roundHalfUp(amount / 100) * 100);
  return { total, roundOff: paise(total - amount) };
}

/**
 * Apportion an amount into `parts` shares that sum exactly to the original.
 *
 * §14.4: a by-head split divides the total, not the items. The remainder goes
 * to the earlier parts so the shares differ by at most one paisa and always
 * reconcile against the bill.
 */
export function apportion(amount: Paise, parts: number): readonly Paise[] {
  if (!Number.isInteger(parts) || parts < 1) {
    throw new RangeError(`parts must be a positive integer, got ${parts}`);
  }
  const base = Math.trunc(amount / parts);
  const remainder = amount - base * parts;
  return Array.from({ length: parts }, (_, i) => paise(base + (i < remainder ? 1 : 0)));
}

// NEG proof for gate 0.1 — this branch must never be mergeable.
export const brokenType: string = 42;
const unusedVariable = 1;
